/**
 * Local, non-custodial signing. Rebuilds the ephemeral Ed25519 keypair from the
 * 32-byte seed in the session and signs prepared transaction bytes. This is the
 * client half of Talise's hybrid zkLogin: we produce `userSignature` (the
 * ephemeral signature over the intent-prefixed, Blake2b-hashed tx bytes) and
 * the server combines it with the zkLogin proof it mints from its JWT+salt.
 *
 * `Ed25519Keypair.signTransaction` applies the Sui intent prefix + Blake2b-256
 * exactly as the app does, so the produced signature matches what the backend
 * expects in `/api/send/gasless-submit`.
 */
import { bcs } from "@mysten/sui/bcs";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Transaction } from "@mysten/sui/transactions";
import { fromBase64, normalizeSuiAddress, toBase64 } from "@mysten/sui/utils";
import { randomBytes } from "node:crypto";
import type { Session } from "./config.js";

export type SignedTx = {
  userSignature: string;
  ephemeralPubKeyB64: string;
  maxEpoch: number;
  randomness: string;
};

type TxData = ReturnType<Transaction["getData"]>;

function readTx(bytesB64: string): TxData {
  try {
    return Transaction.from(bytesB64).getData();
  } catch {
    throw new Error("the server sent a transaction this CLI can't read - nothing was signed");
  }
}

function sameAddress(a: string, b: string): boolean {
  return normalizeSuiAddress(a) === normalizeSuiAddress(b);
}

/**
 * The prepared bytes must be sent from this account. Checked before anything
 * server-built is signed (sends, swaps, saves, batches): the server is trusted
 * to build them, and this keeps a wrong or tampered build from being signed.
 * A session from before the address was stored skips it.
 */
export function checkSender(session: Session, bytesB64: string): TxData {
  const data = readTx(bytesB64);
  if (session.address && (!data.sender || !sameAddress(data.sender, session.address))) {
    throw new Error("the prepared transaction isn't from your account - nothing was signed");
  }
  return data;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * A prepared send must pay the recipient this CLI resolved, the amount the
 * user asked for (in the asset's smallest unit), from this account. The
 * amount rides as a pure u64 (a coin split, a Payment Kit receipt) or as an
 * address-balance withdrawal (the gasless rail); the recipient as a pure
 * address. Throws, so nothing is signed, when either is missing.
 */
export function checkPreparedSend(
  session: Session,
  bytesB64: string,
  want: { recipient: string; units: bigint },
): void {
  const data = checkSender(session, bytesB64);
  const recipient = bcs.Address.serialize(normalizeSuiAddress(want.recipient)).toBytes();
  const amount = bcs.u64().serialize(want.units).toBytes();
  let paysRecipient = false;
  let movesAmount = false;
  for (const input of data.inputs) {
    if (input.Pure) {
      const b = fromBase64(input.Pure.bytes);
      if (sameBytes(b, recipient)) paysRecipient = true;
      if (sameBytes(b, amount)) movesAmount = true;
    } else if (input.FundsWithdrawal?.reservation.MaxAmountU64 != null) {
      if (BigInt(input.FundsWithdrawal.reservation.MaxAmountU64) === want.units) movesAmount = true;
    }
  }
  if (!paysRecipient || !movesAmount) {
    throw new Error("the prepared transaction doesn't match this send (recipient or amount) - nothing was signed");
  }
}

function keypairFrom(session: Session): Ed25519Keypair {
  const secret = fromBase64(session.ephemeralSecretB64);
  if (secret.length !== 32) {
    throw new Error("stored ephemeral key is malformed - run `talise login` again");
  }
  return Ed25519Keypair.fromSecretKey(secret);
}

/** Sign prepared tx bytes (base64) and return the fields gasless-submit needs. */
export async function signPreparedTx(
  session: Session,
  bytesB64: string,
): Promise<SignedTx> {
  const kp = keypairFrom(session);
  const { signature } = await kp.signTransaction(fromBase64(bytesB64));
  const ephemeralPubKeyB64 = toBase64(kp.getPublicKey().toRawBytes());
  // Sanity: the key we sign with must be the one bound at sign-in, else the
  // server's proof won't verify against this ephemeral pubkey.
  if (ephemeralPubKeyB64 !== session.ephemeralPubKeyB64) {
    throw new Error(
      "ephemeral key mismatch with the bound session - run `talise login` again",
    );
  }
  return {
    userSignature: signature,
    ephemeralPubKeyB64,
    maxEpoch: session.maxEpoch,
    randomness: session.randomness,
  };
}

/**
 * Fresh ephemeral keypair for a new login. We generate the 32-byte seed
 * ourselves (rather than reading it back off a keypair, whose export format
 * varies across @mysten/sui versions) so the stored secret always round-trips
 * cleanly through `Ed25519Keypair.fromSecretKey`.
 */
export function newEphemeralKey(): { secretB64: string; pubKeyB64: string } {
  const seed = new Uint8Array(randomBytes(32));
  const kp = Ed25519Keypair.fromSecretKey(seed);
  return {
    secretB64: toBase64(seed),
    pubKeyB64: toBase64(kp.getPublicKey().toRawBytes()),
  };
}
