// The pool on litesvm with real SPL token accounts. Keys are thrown away with the process.
import { LiteSVM, Clock } from "litesvm";
import * as k from "@solana/kit";
import assert from "node:assert/strict";

export const SYSTEM = k.address("11111111111111111111111111111111");
export const TOKEN = k.address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const BUDGET = k.address("ComputeBudget111111111111111111111111111111");
const W = k.AccountRole.WRITABLE, R = k.AccountRole.READONLY;
export const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const bytes = (a) => Buffer.from(k.getAddressEncoder().encode(a));
export const signs = (s) => ({ address: s.address, role: k.AccountRole.WRITABLE_SIGNER, signer: s });
export const writes = (address) => ({ address, role: W });
export const reads = (address) => ({ address, role: R });

export async function solana(so) {
  const svm = new LiteSVM();
  const program = await k.generateKeyPairSigner();
  svm.addProgramFromFile(program.address, so);
  const payer = await k.generateKeyPairSigner();
  svm.airdrop(payer.address, k.lamports(1_000_000_000_000n));

  async function send(instructions) {
    const budget = { programAddress: BUDGET, data: new Uint8Array(Buffer.concat([Buffer.from([2]), u32(1_400_000)])) };
    const message = k.pipe(
      k.createTransactionMessage({ version: 0 }),
      (m) => k.setTransactionMessageFeePayerSigner(payer, m),
      (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
      (m) => k.appendTransactionMessageInstructions([budget, ...instructions], m),
    );
    const r = svm.sendTransaction(await k.signTransactionMessageWithSigners(message));
    svm.expireBlockhash();
    const meta = r.meta ? r.meta() : r;
    const logs = meta.logs();
    let code = 0;
    if (r.meta) {
      const custom = logs.join("\n").match(/custom program error: 0x([0-9a-f]+)/);
      code = custom ? parseInt(custom[1], 16) : -1;
    }
    // The budget instruction costs 150 units of its own.
    return { code, logs, units: Number(meta.computeUnitsConsumed()) - 150 };
  }

  async function mustSend(instructions) {
    const r = await send(instructions);
    assert.equal(r.code, 0, r.logs.join("\n"));
    return r;
  }

  async function account(space, owner) {
    const signer = await k.generateKeyPairSigner();
    const data = Buffer.concat([u32(0), u64(50_000_000), u64(space), bytes(owner)]);
    await mustSend([{ programAddress: SYSTEM, accounts: [signs(payer), signs(signer)], data: new Uint8Array(data) }]);
    return signer;
  }

  async function mint() {
    const m = await account(82, TOKEN);
    const data = Buffer.concat([Buffer.from([20, 6]), bytes(payer.address), Buffer.from([0])]);
    await mustSend([{ programAddress: TOKEN, accounts: [writes(m.address)], data: new Uint8Array(data) }]);
    return m.address;
  }

  async function tokenAccount(of, owner, amount = 0n) {
    const a = await account(165, TOKEN);
    const init = Buffer.concat([Buffer.from([18]), bytes(owner)]);
    await mustSend([{ programAddress: TOKEN, accounts: [writes(a.address), reads(of)], data: new Uint8Array(init) }]);
    if (amount) {
      const data = Buffer.concat([Buffer.from([7]), u64(amount)]);
      await mustSend([{ programAddress: TOKEN, accounts: [writes(of), writes(a.address), { ...signs(payer), role: k.AccountRole.READONLY_SIGNER }], data: new Uint8Array(data) }]);
    }
    return a.address;
  }

  const data = (address) => Buffer.from(svm.getAccount(address).data);
  const balance = (address) => data(address).readBigUInt64LE(64);
  const setTime = (t) => {
    const c = svm.getClock();
    c.unixTimestamp = t;
    svm.setClock(c);
  };
  const ix = (accounts, instructionData) => ({ programAddress: program.address, accounts, data: new Uint8Array(instructionData) });
  return { svm, program: program.address, payer, send, mustSend, account, mint, tokenAccount, data, balance, setTime, ix };
}

export async function authorityOf(program, pool) {
  return k.getProgramDerivedAddress({ programAddress: program, seeds: ["auth", k.getAddressEncoder().encode(pool)] });
}
