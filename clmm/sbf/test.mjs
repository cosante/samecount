// node clmm/sbf/test.mjs   (after tool/build.py clmm/sbf --for sbf and the oracle, which writes out/vectors.json)
// The pool program in litesvm with the real SPL token program: every vector is replayed, the pool's
// words and both token balances must be exactly the ones Raydium's code gives.
import { LiteSVM } from "litesvm";
import * as k from "@solana/kit";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const SYSTEM = k.address("11111111111111111111111111111111");
const TOKEN = k.address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const BUDGET = k.address("ComputeBudget111111111111111111111111111111");
const so = new URL("out/sbf.so", import.meta.url).pathname;
const vectors = JSON.parse(readFileSync(new URL("../out/vectors.json", import.meta.url)));
const svm = new LiteSVM();
const encoder = k.getAddressEncoder();
const key = (a) => [...encoder.encode(a)];
const le = (n, bytes) => Array.from({ length: bytes }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
const u64 = (n) => le(n, 8);
const W = k.AccountRole.WRITABLE, WS = k.AccountRole.WRITABLE_SIGNER, R = k.AccountRole.READONLY;

const program = await k.generateKeyPairSigner(); // throw-away keys of a simulated chain
svm.addProgramFromFile(program.address, so);
const person = async () => {
  const s = await k.generateKeyPairSigner();
  svm.airdrop(s.address, k.lamports(10_000_000_000n));
  return s;
};

async function send(payer, instructions) {
  const limit = { programAddress: BUDGET, accounts: [], data: new Uint8Array([2, ...le(1_400_000, 4)]) };
  const msg = k.pipe(
    k.createTransactionMessage({ version: 0 }),
    (m) => k.setTransactionMessageFeePayerSigner(payer, m),
    (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
    (m) => k.appendTransactionMessageInstructions([limit, ...instructions], m),
  );
  const r = svm.sendTransaction(await k.signTransactionMessageWithSigners(msg));
  svm.expireBlockhash();
  const meta = r.meta ? r.meta() : r;
  // The budget instruction costs 150 units of its own.
  return { failed: !!r.meta, error: r.meta ? String(r.err()) : "", logs: meta.logs(), units: Number(meta.computeUnitsConsumed()) - 150 };
}

const put = (address, data, owner) =>
  svm.setAccount({ address, data: new Uint8Array(data), executable: false, lamports: k.lamports(1_000_000_000n), programAddress: owner, space: BigInt(data.length) });
const read = (address) => Uint8Array.from(svm.getAccount(address).data);
const fresh = async () => (await k.generateKeyPairSigner()).address;

async function mint() {
  const address = await fresh();
  put(address, [...le(0, 36), ...u64(0), 6, 1, ...le(0, 36)], TOKEN);
  return address;
}
async function tokenAccount(mintAddress, owner, amount) {
  const address = await fresh();
  put(address, [...key(mintAddress), ...key(owner), ...u64(amount), ...le(0, 36), 1, ...le(0, 12), ...u64(0), ...le(0, 36)], TOKEN);
  return address;
}
const balance = (a) => Buffer.from(read(a)).readBigUInt64LE(64);

const STATE_LEN = 8968;
const WORDS = 1112;
function hash(data) {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < WORDS; i++) {
    if (i >= 664 && (i - 664) % 14 < 4) continue; // owner words
    for (let b = 0; b < 8; b++) h = ((h ^ BigInt(data[i * 8 + b])) * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h;
}

const RICH = 1n << 62n;
async function makePool(v) {
  const admin = await person();
  const user = await person();
  const state = await k.generateKeyPairSigner();
  put(state.address, new Array(STATE_LEN).fill(0), program.address);
  const [authority, bump] = await k.getProgramDerivedAddress({ programAddress: program.address, seeds: ["auth", encoder.encode(state.address)] });
  const mints = [await mint(), await mint()];
  const vaults = [await tokenAccount(mints[0], authority, 0), await tokenAccount(mints[1], authority, 0)];
  const wallets = [await tokenAccount(mints[0], user.address, RICH), await tokenAccount(mints[1], user.address, RICH)];
  const data = [0, ...u64(v.spacing), ...u64(v.fee), ...u64(v.protocol), ...u64(v.fund), v.feeOn, ...le(v.price, 16), bump];
  const init = (vaultList = vaults) => ({
    programAddress: program.address,
    accounts: [
      { address: admin.address, role: WS, signer: admin },
      { address: state.address, role: WS, signer: state },
      { address: vaultList[0], role: R }, { address: vaultList[1], role: R }, { address: authority, role: R },
    ],
    data: new Uint8Array(data),
  });
  return { admin, user, state, authority, mints, vaults, wallets, init };
}

function operation(p, data, over = {}) {
  const a = { user: p.user, userRole: WS, state: p.state.address, wallets: p.wallets, vaults: p.vaults, token: TOKEN, authority: p.authority, ...over };
  return {
    programAddress: program.address,
    accounts: [
      a.userRole === WS ? { address: a.user.address, role: WS, signer: a.user } : { address: a.user.address, role: W },
      { address: a.state, role: W },
      { address: a.wallets[0], role: W }, { address: a.wallets[1], role: W },
      { address: a.vaults[0], role: W }, { address: a.vaults[1], role: W },
      { address: a.token, role: R }, { address: a.authority, role: R },
    ],
    data: new Uint8Array(data),
  };
}

const encode = (x) => {
  if (x.kind === 1) return [1, x.slot, ...u64(x.lower), ...u64(x.upper), ...le(x.size, 16), ...u64(x.b0), ...u64(x.b1)];
  if (x.kind === 2) return [2, x.slot, ...le(x.size, 16), ...u64(x.b0), ...u64(x.b1)];
  if (x.kind === 3) return [3, x.slot, ...le(x.size, 16), ...u64(x.b0), ...u64(x.b1)];
  return [4, x.flags, ...u64(x.amount), ...le(x.size, 16), ...u64(x.b0)];
};

const names = { 1: "open", 2: "add", 3: "remove or collect", 4: "swap" };
const units = {};
const swaps = {};
const ladder = []; // the last pool's swaps, for raydium.mjs
let replayed = 0, refusedAlike = 0;
for (const v of vectors) {
  const p = await makePool(v);
  const opened = await send(p.admin, [p.init()]);
  assert.ok(!opened.failed, `init: ${opened.logs.join(" | ")}`);
  (units.init ??= []).push(opened.units);
  assert.equal(hash(read(p.state.address)), BigInt(v.start), "a new pool's words");
  for (const [i, x] of v.actions.entries()) {
    const before = [balance(p.wallets[0]), balance(p.wallets[1])];
    const r = await send(p.user, [operation(p, encode(x))]);
    const what = `action ${i} ${JSON.stringify(x)}: ${r.error} ${r.logs.join(" | ")}`;
    if (x.code) {
      assert.ok(r.failed, what);
      assert.ok(r.logs.some((l) => l.includes(`custom program error: 0x${x.code.toString(16)}`)), what);
      refusedAlike++;
    } else {
      assert.ok(!r.failed, what);
      const moved = [balance(p.wallets[0]) - before[0], balance(p.wallets[1]) - before[1]];
      const o = x.out.map(BigInt);
      const expected = x.kind === 3 ? [o[0] + o[2], o[1] + o[3]]
        : x.kind === 4 ? (x.flags & 1 ? [-o[0], o[1]] : [o[0], -o[1]])
        : [-o[0], -o[1]];
      assert.deepEqual(moved, expected, what);
      (units[names[x.kind]] ??= []).push(r.units);
      if (x.kind === 4) (swaps[x.ticks] ??= []).push(r.units);
      if (x.kind === 4 && v === vectors.at(-1)) ladder.push({ ticks: x.ticks, units: r.units });
    }
    assert.equal(hash(read(p.state.address)), BigInt(x.hash), `the pool's words after ${what}`);
    replayed++;
  }
}
console.log(`replayed ${replayed} actions on ${vectors.length} pools, ${refusedAlike} of them refused with the same number as native`);

// Attacks. Each must be refused and leave the pool and the vaults as they were.
const v = vectors[0];
const p = await makePool(v);
const thief = await person();
const thiefVaults = [await tokenAccount(p.mints[0], thief.address, 0), await tokenAccount(p.mints[1], thief.address, 0)];
assert.ok((await send(p.admin, [p.init(thiefVaults)])).failed, "init with vaults the pool does not own");
// The same vault with one right left to somebody else: the delegate (at byte 72) or the close authority (129).
for (const [what, at] of [["a delegate", 72], ["a close authority", 129]]) {
  const address = await fresh();
  const data = read(p.vaults[0]);
  data.set([1, 0, 0, 0, ...key(thief.address)], at);
  put(address, [...data], TOKEN);
  assert.ok((await send(p.admin, [p.init([address, p.vaults[1]])])).failed, `init with a vault that has ${what}`);
}
assert.ok((await send(p.admin, [p.init([p.vaults[0], await tokenAccount(p.mints[0], p.authority, 0)])])).failed, "init with two vaults of one mint");
assert.ok(!(await send(p.admin, [p.init()])).failed, "init");
assert.ok((await send(p.admin, [p.init()])).failed, "init twice");
const open = v.actions[0];
assert.ok(!(await send(p.user, [operation(p, encode(open))])).failed, "open");
const snapshot = () => [hash(read(p.state.address)), balance(p.vaults[0]), balance(p.vaults[1]), balance(p.wallets[0]), balance(p.wallets[1])].join();
const thiefWallets = [await tokenAccount(p.mints[0], thief.address, RICH), await tokenAccount(p.mints[1], thief.address, RICH)];
const remove = [3, open.slot, ...le(open.size, 16), ...u64(0), ...u64(0)];
const attacks = {
  "another user removes the position": [thief, operation(p, remove, { user: thief, wallets: thiefWallets })],
  "the owner does not sign": [thief, operation(p, remove, { userRole: W })],
  "a vault is replaced": [p.user, operation(p, remove, { vaults: [thiefVaults[0], p.vaults[1]] })],
  "a wrong authority": [p.user, operation(p, remove, { authority: thief.address })],
  "a program that is not the token program": [p.user, operation(p, remove, { token: SYSTEM })],
  "a state the program does not own": [p.user, operation(p, remove, { state: p.wallets[0] })],
  "a swap below its minimum": [p.user, operation(p, [4, 3, ...u64(1_000_000), ...le(0, 16), ...u64(1n << 60n)])],
  "an unknown instruction": [p.user, operation(p, [9, 0])],
  // Money going in: an own account in a vault's place would keep the deposit and still be credited.
  "a deposit into the attacker's account for vault 0": [p.user, operation(p, encode({ ...open, slot: 20 }), { vaults: [thiefVaults[0], p.vaults[1]] })],
  "a deposit into the attacker's account for vault 1": [p.user, operation(p, encode({ ...open, slot: 20 }), { vaults: [p.vaults[0], thiefVaults[1]] })],
  "a swap that pays the attacker's account": [p.user, operation(p, [4, 3, ...u64(1_000_000), ...le(0, 16), ...u64(0)], { vaults: [thiefVaults[0], p.vaults[1]] })],
  "a swap that takes the input and gives nothing": [p.user, operation(p, [4, 3, ...u64(1), ...le(0, 16), ...u64(0)])],
};
for (const [name, [payer, ix]] of Object.entries(attacks)) {
  const before = snapshot();
  const r = await send(payer, [ix]);
  assert.ok(r.failed, `${name}: should have been refused`);
  assert.equal(snapshot(), before, name);
}
console.log(`${Object.keys(attacks).length + 5} attacks refused`);

const stat = (a) => ({ n: a.length, min: Math.min(...a), median: [...a].sort((x, y) => x - y)[a.length >> 1], max: Math.max(...a) });
console.log("compute units");
for (const [name, a] of Object.entries(units)) console.log(`  ${name.padEnd(18)}`, JSON.stringify(stat(a)));
console.log("compute units of a swap, by initialised ticks crossed");
for (const [ticks, a] of Object.entries(swaps).sort((a, b) => a[0] - b[0])) console.log(`  ${String(ticks).padStart(2)}`, JSON.stringify(stat(a)));
writeFileSync(new URL("out/units.json", import.meta.url), JSON.stringify({ units, swaps, ladder }));
