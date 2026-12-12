/**
 * `talise mcp` talise_send (audit ai-6): `confirm` is a flag the model sets
 * itself, so a send only goes through for the same amount and recipient a dry
 * run returned first, once. The plan is always shown before money moves.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  executeSend: vi.fn(async (_api: unknown, _s: unknown, a: { recipient: string; amount: number }) => ({
    digest: "D1",
    to: a.recipient,
    recipient: "bob",
    suiscan: "https://suiscan.xyz/mainnet/tx/D1",
  })),
}));

vi.mock("../src/config.ts", () => ({ requireSession: () => ({ address: "0x" + "a".repeat(64) }) }));
vi.mock("../src/http.ts", () => ({ makeApi: () => ({}) }));
vi.mock("../src/intents.ts", () => ({
  executeSend: h.executeSend,
  resolveRecipient: async (_api: unknown, q: string) => ({ address: q === "@eve" ? "0x" + "e".repeat(64) : "0x" + "b".repeat(64), label: q }),
}));

const { TOOLS } = await import("../src/mcp.ts");
const send = TOOLS.find((t) => t.name === "talise_send")!;
const call = (args: Record<string, unknown>) => send.handler(args, "https://app.talise.io");

beforeEach(() => {
  h.executeSend.mockClear();
});

describe("talise_send", () => {
  it("refuses confirm:true with no dry run first", async () => {
    await expect(call({ amount: 900, recipient: "@bob", confirm: true })).rejects.toThrow(/without confirm first/);
    expect(h.executeSend).not.toHaveBeenCalled();
  });

  it("sends once after a dry run for the same amount and recipient", async () => {
    expect(await call({ amount: 5, recipient: "@bob" })).toMatchObject({ dryRun: true });
    expect(h.executeSend).not.toHaveBeenCalled();
    expect(await call({ amount: 5, recipient: "@bob", confirm: true })).toMatchObject({ sent: true, digest: "D1" });
    // The plan is single use.
    await expect(call({ amount: 5, recipient: "@bob", confirm: true })).rejects.toThrow(/without confirm first/);
    expect(h.executeSend).toHaveBeenCalledTimes(1);
  });

  it("doesn't let a dry run cover another amount or recipient", async () => {
    await call({ amount: 5, recipient: "@bob" });
    await expect(call({ amount: 500, recipient: "@bob", confirm: true })).rejects.toThrow(/without confirm first/);
    await expect(call({ amount: 5, recipient: "@eve", confirm: true })).rejects.toThrow(/without confirm first/);
    expect(h.executeSend).not.toHaveBeenCalled();
  });
});
