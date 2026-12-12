/**
 * The CLI checks server-prepared bytes before it signs them (audit ai-10):
 * a send must pay the recipient the CLI resolved, the amount asked for, from
 * this account; any other prepared transaction must at least be from this
 * account. Bytes are built offline here with the same SDK.
 */
import { describe, expect, it } from "vitest";
import { Transaction } from "@mysten/sui/transactions";
import { checkPreparedSend, checkSender } from "../src/signer.ts";
import type { Session } from "../src/config.ts";

const ME = "0x" + "a".repeat(64);
const BOB = "0x" + "b".repeat(64);
const EVE = "0x" + "e".repeat(64);
const USDSUI = "0x44f838219cf67b058f3b37907b655f226153c18e33dfcd0da559a844fea9b1c1::usdsui::USDSUI";

const session = { address: ME } as Session;

/** A gasless-rail send: the amount is an address-balance withdrawal. */
async function gasless(opts: { sender?: string; to?: string; units?: bigint } = {}): Promise<string> {
  const tx = new Transaction();
  tx.setSender(opts.sender ?? ME);
  tx.moveCall({
    target: "0x2::balance::send_funds",
    typeArguments: [USDSUI],
    arguments: [tx.withdrawal({ amount: opts.units ?? 5_000_000n, type: USDSUI }), tx.pure.address(opts.to ?? BOB)],
  });
  tx.setGasPrice(0n);
  tx.setGasBudget(0n);
  tx.setGasPayment([]);
  tx.setExpiration({ Epoch: 1 });
  return tx.build().then((b) => Buffer.from(b).toString("base64"));
}

/** A receipt-style send: the amount is a pure u64. */
async function receipt(opts: { to?: string; units?: bigint } = {}): Promise<string> {
  const tx = new Transaction();
  tx.setSender(ME);
  tx.moveCall({
    target: "0x2::coin::zero_like",
    arguments: [tx.pure.u64(opts.units ?? 5_000_000n), tx.pure.address(opts.to ?? BOB)],
  });
  tx.setGasPrice(1000n);
  tx.setGasBudget(10_000_000n);
  tx.setGasPayment([]);
  tx.setExpiration({ Epoch: 1 });
  return tx.build().then((b) => Buffer.from(b).toString("base64"));
}

describe("checkPreparedSend", () => {
  it("accepts a send that pays the resolved recipient the asked amount", async () => {
    expect(() => checkPreparedSend(session, "", { recipient: BOB, units: 1n })).toThrow(/can't read/);
    const ok = await gasless();
    expect(() => checkPreparedSend(session, ok, { recipient: BOB, units: 5_000_000n })).not.toThrow();
    const pure = await receipt();
    expect(() => checkPreparedSend(session, pure, { recipient: BOB, units: 5_000_000n })).not.toThrow();
  });

  it("refuses another recipient, another amount, or another sender", async () => {
    await expect(gasless({ to: EVE }).then((b) => checkPreparedSend(session, b, { recipient: BOB, units: 5_000_000n }))).rejects.toThrow(
      /recipient or amount/,
    );
    await expect(gasless({ units: 900_000_000n }).then((b) => checkPreparedSend(session, b, { recipient: BOB, units: 5_000_000n }))).rejects.toThrow(
      /recipient or amount/,
    );
    await expect(receipt({ units: 6_000_000n }).then((b) => checkPreparedSend(session, b, { recipient: BOB, units: 5_000_000n }))).rejects.toThrow(
      /recipient or amount/,
    );
    await expect(gasless({ sender: EVE }).then((b) => checkPreparedSend(session, b, { recipient: BOB, units: 5_000_000n }))).rejects.toThrow(
      /isn't from your account/,
    );
  });
});

describe("checkSender", () => {
  it("refuses bytes from another account, and skips the check for a session with no stored address", async () => {
    const theirs = await gasless({ sender: EVE });
    expect(() => checkSender(session, theirs)).toThrow(/isn't from your account/);
    expect(() => checkSender({} as Session, theirs)).not.toThrow();
    const mine = await gasless();
    expect(() => checkSender(session, mine)).not.toThrow();
  });
});
