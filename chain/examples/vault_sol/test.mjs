// node chain/examples/vault_sol/test.mjs  (after tool/build.py chain/examples/vault_sol --for sbf)
import { LiteSVM } from "litesvm";
import * as k from "@solana/kit";
import assert from "node:assert/strict";

const SYSTEM = k.address("11111111111111111111111111111111");
const TOKEN = k.address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const so = new URL("out/vault_sol.so", import.meta.url).pathname;
const svm = new LiteSVM();
const program = await k.generateKeyPairSigner(); // throw-away keys of a simulated chain
svm.addProgramFromFile(program.address, so);

const person = async () => {
  const s = await k.generateKeyPairSigner();
  svm.airdrop(s.address, k.lamports(1_000_000_000n));
  return s;
};
const lamports = (a) => BigInt(svm.getBalance(a) ?? 0n);
const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n), true); return [...b]; };
const W = k.AccountRole.WRITABLE, S = k.AccountRole.WRITABLE_SIGNER, R = k.AccountRole.READONLY;

async function send(payer, instructions) {
  const msg = k.pipe(
    k.createTransactionMessage({ version: 0 }),
    (m) => k.setTransactionMessageFeePayerSigner(payer, m),
    (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
    (m) => k.appendTransactionMessageInstructions(instructions, m),
  );
  const r = svm.sendTransaction(await k.signTransactionMessageWithSigners(msg));
  svm.expireBlockhash();
  const meta = r.meta ? r.meta() : r;
  return { failed: !!r.meta, error: r.meta ? String(r.err()) : "", logs: meta.logs(), units: Number(meta.computeUnitsConsumed()) };
}

async function stateAccount(payer, space = 48, owner = program.address) {
  const state = await k.generateKeyPairSigner();
  const data = new Uint8Array([0, 0, 0, 0, ...u64(2_000_000), ...u64(space), ...k.getAddressEncoder().encode(owner)]);
  const create = {
    programAddress: SYSTEM,
    accounts: [{ address: payer.address, role: S, signer: payer }, { address: state.address, role: S, signer: state }],
    data,
  };
  const [purse, bump] = await k.getProgramDerivedAddress({
    programAddress: program.address,
    seeds: ["purse", k.getAddressEncoder().encode(state.address)],
  });
  assert.equal((await send(payer, [create])).failed, false, "create the state account");
  return { state, purse, bump };
}

// accounts: owner, state, purse, system program
function ix({ owner, state, purse, data, signOwner = true, signState = false, system = SYSTEM }) {
  return {
    programAddress: program.address,
    accounts: [
      signOwner ? { address: owner.address, role: S, signer: owner } : { address: owner.address, role: W },
      signState ? { address: state.address, role: S, signer: state } : { address: state.address, role: W },
      { address: purse, role: W },
      { address: system, role: R },
    ],
    data: new Uint8Array(data),
  };
}

let units = {};
let passed = 0;
async function check(name, run) {
  await run();
  passed += 1;
  console.log("ok", name);
}
async function refused(payer, instruction, code, what) {
  const r = await send(payer, [instruction]);
  assert.ok(r.failed, `${what}: should have been refused`);
  if (code !== undefined) {
    assert.ok(r.logs.some((l) => l.includes(`custom program error: 0x${code.toString(16)}`)), `${what}: ${r.logs.join(" | ")}`);
  }
  return r;
}

const alice = await person();
const mallory = await person();
const vault = await stateAccount(alice);
const base = { owner: alice, state: vault.state, purse: vault.purse };
const deposit = (n) => [1, ...u64(n), vault.bump];
const withdraw = (n) => [2, ...u64(n), vault.bump];

await check("open, deposit, withdraw move exactly the amounts", async () => {
  let r = await send(alice, [ix({ ...base, data: [0], signState: true })]);
  assert.equal(r.failed, false, r.logs.join("\n"));
  units.open = r.units;
  r = await send(alice, [ix({ ...base, data: deposit(50_000_000) })]);
  assert.equal(r.failed, false, r.logs.join("\n"));
  units.deposit = r.units;
  assert.equal(lamports(vault.purse), 50_000_000n);
  r = await send(alice, [ix({ ...base, data: withdraw(20_000_000) })]);
  assert.equal(r.failed, false, r.logs.join("\n"));
  units.withdraw = r.units;
  assert.equal(lamports(vault.purse), 30_000_000n);
});

await check("more than the balance is refused", () => refused(alice, ix({ ...base, data: withdraw(30_000_001) }), 111, "overdraw"));
await check("someone else cannot withdraw (wrong owner)", () =>
  refused(mallory, ix({ ...base, owner: mallory, data: withdraw(1) }), 107, "wrong owner"));
await check("a state account of another program is refused (wrong owner)", async () => {
  const foreign = await stateAccount(mallory, 48, SYSTEM);
  await refused(mallory, ix({ owner: mallory, state: foreign.state, purse: foreign.purse, data: [0], signState: true }), 107, "foreign");
});
await check("no signature, no withdrawal (missing signature)", () =>
  refused(mallory, ix({ ...base, signOwner: false, data: withdraw(1) }), 105, "unsigned"));
await check("the same account twice is refused", () =>
  refused(alice, ix({ ...base, purse: alice.address, data: withdraw(1) }), 102, "duplicate"));
await check("short instruction data is refused", () => refused(alice, ix({ ...base, data: [2, 1, 0] }), 103, "short data"));
await check("empty instruction data is refused", () => refused(alice, ix({ ...base, data: [] }), 103, "empty data"));
await check("a too small state account is refused", async () => {
  const small = await stateAccount(alice, 40);
  await refused(alice, ix({ owner: alice, state: small.state, purse: small.purse, data: [0], signState: true }), 108, "small state");
});
await check("an opened vault cannot be opened again", () =>
  refused(alice, ix({ ...base, data: [0], signState: true }), 113, "reopen"));
await check("another purse is refused", async () => {
  const other = await stateAccount(alice);
  await refused(alice, ix({ ...base, purse: other.purse, data: withdraw(1) }), 109, "wrong purse");
});
await check("a program posing as the system program is refused", () =>
  refused(alice, ix({ ...base, system: TOKEN, data: deposit(1) }), 110, "fake system program"));
await check("the money is still all there", () => assert.equal(lamports(vault.purse), 30_000_000n));

console.log(`${passed} checks passed; compute units`, units);
