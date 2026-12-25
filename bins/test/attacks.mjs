// The threat table of bins/README.md, one attack per row, on the built Solana program and Stylus
// module; then the rights check: a write in a function that only reads must not compile.
//   node bins/test/attacks.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import * as k from "@solana/kit";
import { setUp } from "./diff.mjs";
import { u64, signs, writes, reads, authorityOf, TOKEN } from "./solana.mjs";
import { ZERO_ID } from "./reference.mjs";
import { chain, CONTRACT } from "./stylus-host.mjs";

const here = (p) => new URL(p, import.meta.url).pathname;
const NOW = 1_700_000_000n;
const settings = {
  params: { binStep: 25n, baseFactor: 5000n, varControl: 40000n, filter: 30n, decay: 600n, reduction: 5000n, maxVa: 350000n },
  base: ZERO_ID - 16n, active: ZERO_ID,
};
const bytes = (a) => Buffer.from(k.getAddressEncoder().encode(a));
let passed = 0;
const check = async (name, run) => { await run(); passed += 1; console.log("ok", name); };
const add = (lo, hi, x, y) => Buffer.concat([Buffer.from([2, lo, hi, 0]), u64(x), u64(y), u64(0), u64(31)]);
const remove = (lo, hi) => Buffer.concat([Buffer.from([3, lo, hi, 0]), u64(10000), u64(0), u64(0)]);
const swap = (xForY, amount, min = 0n) => Buffer.concat([Buffer.from([4, xForY ? 1 : 0]), u64(amount), u64(min)]);

// ---------------------------------------------------------------- Solana
const on = await setUp(settings, 2, NOW, 10n ** 12n);
const { sol } = on;
const [alice, mallory] = on.owners;
await sol.mustSend([on.instruction(0, add(8, 24, 10n ** 9n, 10n ** 9n))]);
const refused = async (instruction, code, what) => {
  const before = [sol.data(on.pool.address), sol.balance(on.vaults[0]), sol.balance(on.vaults[1])];
  const r = await sol.send([instruction]);
  assert.equal(r.code, code, `${what}: ${r.logs.join(" | ")}`);
  assert.deepEqual([sol.data(on.pool.address), sol.balance(on.vaults[0]), sol.balance(on.vaults[1])], before, `${what}: nothing moved`);
};
const altered = (who, data, at, meta) => {
  const good = on.instruction(who, data);
  return { ...good, accounts: good.accounts.map((a, i) => (i === at ? meta : a)) };
};

await check("someone else's position is refused", () =>
  refused(altered(1, remove(8, 24), 2, writes(alice.position.address)), 107, "foreign position"));
await check("a swap without the owner's signature is refused", () =>
  refused(altered(0, swap(true, 1000n), 0, writes(alice.wallet.address)), 105, "unsigned"));
await check("a withdrawal without the owner's signature is refused", () => {
  const good = on.instruction(0, remove(8, 24));
  const accounts = good.accounts.map((a, i) => (i === 0 ? writes(alice.wallet.address) : i === 5 || i === 6 ? writes(mallory.accounts[i - 5]) : a));
  return refused({ ...good, accounts }, 105, "unsigned withdrawal");
});
await check("a position account that does not sign cannot be opened by somebody else", async () => {
  const position = await sol.account(328, sol.program);
  const r = await sol.send([sol.ix([signs(mallory.wallet), reads(on.pool.address), writes(position.address)], Buffer.from([1]))]);
  assert.equal(r.code, 105, r.logs.join(" | "));
});
await check("another token account in place of a vault is refused", () =>
  refused(altered(1, swap(true, 1000n), 2, writes(mallory.accounts[0])), 102, "vault twice"));
await check("an outside account in place of a vault is refused", async () => {
  const other = await sol.tokenAccount(on.mints[0], mallory.wallet.address);
  await refused(altered(1, swap(true, 1000n), 2, writes(other)), 109, "wrong vault");
});
await check("a program posing as the token program is refused", () =>
  refused(altered(0, swap(true, 1000n), 7, reads("11111111111111111111111111111111")), 110, "fake token program"));
await check("a swap under the asked minimum is refused", () => refused(on.instruction(0, swap(true, 1000n, 1001n * 10n)), 207, "min out"));
await check("an open pool cannot be opened again", () => refused(on.openPool, 113, "reopen"));

// Opening a pool with vaults someone else still holds a right over.
async function openWith(makeVault, code, what) {
  const pool = await sol.account(1472, sol.program);
  const [authority, bump] = await authorityOf(sol.program, pool.address);
  const vaults = await makeVault(authority);
  const data = Buffer.concat([Buffer.from([0]), u64(25n | (5000n << 16n) | (5000n << 32n)), u64(30n | (600n << 16n)),
    u64(40000n | (350000n << 32n)), u64(settings.base), u64(settings.active), Buffer.from([bump])]);
  const r = await sol.send([sol.ix([signs(alice.wallet), signs(pool), reads(vaults[0]), reads(vaults[1]), reads(authority)], data)]);
  assert.equal(r.code, code, `${what}: ${r.logs.join(" | ")}`);
}
const setAuthority = (account, kind, next) => ({
  programAddress: TOKEN,
  accounts: [writes(account), { address: mallory.wallet.address, role: k.AccountRole.READONLY_SIGNER, signer: mallory.wallet }],
  data: new Uint8Array(Buffer.concat([Buffer.from([6, kind, 1]), bytes(next)])),
});
await check("a vault the attacker may still close is refused", () =>
  openWith(async (authority) => {
    const vault = await sol.tokenAccount(on.mints[0], mallory.wallet.address);
    await sol.mustSend([setAuthority(vault, 3, mallory.wallet.address)]);
    await sol.mustSend([setAuthority(vault, 2, authority)]);
    return [vault, await sol.tokenAccount(on.mints[1], authority)];
  }, 109, "close authority"));
await check("a vault owned by the attacker is refused", () =>
  openWith(async (authority) => [await sol.tokenAccount(on.mints[0], mallory.wallet.address), await sol.tokenAccount(on.mints[1], authority)], 107, "owner"));
await check("two vaults of the same mint are refused", () =>
  openWith(async (authority) => [await sol.tokenAccount(on.mints[0], authority), await sol.tokenAccount(on.mints[0], authority)], 109, "same mint"));
// ---------------------------------------------------------------- Solana: the checks one at a time
const DATA = (address) => sol.data(address);
/** An account as no transaction could make it: what a check has to stand against if a runtime or a token program ever did. */
const forge = (address, data, programAddress = TOKEN) =>
  sol.svm.setAccount({ address, data: new Uint8Array(data), executable: false, lamports: k.lamports(50_000_000n), programAddress, space: BigInt(data.length) });
const freshKey = async () => (await k.generateKeyPairSigner()).address;
const openData = (bump) => Buffer.concat([Buffer.from([0]), u64(25n | (5000n << 16n) | (5000n << 32n)), u64(30n | (600n << 16n)),
  u64(40000n | (350000n << 32n)), u64(settings.base), u64(settings.active), Buffer.from([bump])]);

await check("a pool account that does not sign cannot be opened by somebody else", async () => {
  const pool = await sol.account(1472, sol.program);
  const [authority, bump] = await authorityOf(sol.program, pool.address);
  const vaults = [await sol.tokenAccount(on.mints[0], authority), await sol.tokenAccount(on.mints[1], authority)];
  const r = await sol.send([sol.ix([signs(mallory.wallet), writes(pool.address), reads(vaults[0]), reads(vaults[1]), reads(authority)], openData(bump))]);
  assert.equal(r.code, 105, r.logs.join(" | "));
});
await check("a wallet passed as the authority, with the vaults it owns, is refused", async () => {
  const pool = await sol.account(1472, sol.program);
  const [, bump] = await authorityOf(sol.program, pool.address);
  const vaults = [await sol.tokenAccount(on.mints[0], alice.wallet.address), await sol.tokenAccount(on.mints[1], alice.wallet.address)];
  const r = await sol.send([sol.ix([signs(mallory.wallet), signs(pool), reads(vaults[0]), reads(vaults[1]), reads(alice.wallet.address)], openData(bump))]);
  assert.equal(r.code, 109, r.logs.join(" | "));
});
for (const [what, at] of [["a delegate", 72], ["a frozen state", 108]]) {
  await check(`a vault with ${what} is refused`, () =>
    openWith(async (authority) => {
      const vault = await sol.tokenAccount(on.mints[0], authority);
      const data = Buffer.from(DATA(vault));
      data[at] = at === 72 ? 1 : 2;
      forge(vault, data);
      return [vault, await sol.tokenAccount(on.mints[1], authority)];
    }, 109, what));
}
await check("a position of one pool cannot be used on another", async () => {
  const pool = await sol.account(1472, sol.program);
  const [authority, bump] = await authorityOf(sol.program, pool.address);
  const vaults = [await sol.tokenAccount(on.mints[0], authority), await sol.tokenAccount(on.mints[1], authority)];
  await sol.mustSend([sol.ix([signs(alice.wallet), signs(pool), reads(vaults[0]), reads(vaults[1]), reads(authority)], openData(bump))]);
  const r = await sol.send([sol.ix([signs(alice.wallet), writes(pool.address), writes(alice.position.address), writes(vaults[0]), writes(vaults[1]),
    writes(alice.accounts[0]), writes(alice.accounts[1]), reads(authority), reads(TOKEN)], remove(8, 24))]);
  assert.equal(r.code, 109, r.logs.join(" | "));
});
await check("a look-alike position owned by another program is refused", async () => {
  const fake = await freshKey();
  forge(fake, DATA(alice.position.address), "11111111111111111111111111111111");
  await refused(altered(0, remove(8, 24), 2, writes(fake)), 107, "forged position");
});
await check("a look-alike pool owned by another program is refused", async () => {
  const fake = await freshKey();
  forge(fake, DATA(on.pool.address), "11111111111111111111111111111111");
  await refused(altered(0, swap(true, 1000n), 1, writes(fake)), 107, "forged pool");
});
await check("the holder of a position account's key cannot open it again and take it", async () => {
  const r = await sol.send([sol.ix([signs(mallory.wallet), reads(on.pool.address), signs(alice.position)], Buffer.from([1]))]);
  assert.equal(r.code, 113, r.logs.join(" | "));
});
await check("a withdrawal under the asked minimum is refused", () =>
  refused(on.instruction(0, Buffer.concat([Buffer.from([3, 8, 24, 0]), u64(10000), u64(1n << 62n), u64(0)])), 207, "least X"));

await check("after all of it, the first provider takes their part out", async () => {
  const before = sol.balance(alice.accounts[0]);
  await sol.mustSend([on.instruction(0, remove(8, 24))]);
  assert.ok(sol.balance(alice.accounts[0]) > before);
});

// ---------------------------------------------------------------- Stylus
const tokens = [Buffer.alloc(20, 0x11), Buffer.alloc(20, 0x22)];
const evm = chain(here("../stylus/out/stylus.wasm"), tokens);
evm.state.time = NOW;
const a = Buffer.alloc(20, 0xa1), m = Buffer.alloc(20, 0xbb);
for (const t of tokens) evm.mint(t, a, 10n ** 12n);
const initialise = Buffer.concat([Buffer.from([0]), ...tokens,
  ...Object.values(settings.params).map(u64), u64(settings.base), u64(settings.active)]);
const code = (r) => { assert.equal(r.trap, undefined, r.trap); return r.status === 0 ? 0 : Number(r.result.readBigUInt64BE(0)); };
const state = () => evm.send(a, [5]).result.toString("hex");

await check("stylus: nothing works before the pool is initialised", () => assert.equal(code(evm.send(a, swap(true, 1n))), 300));
await check("stylus: it is initialised once", () => {
  assert.equal(code(evm.send(a, initialise)), 0);
  assert.equal(code(evm.send(m, initialise)), 301);
});
await check("stylus: short and unknown calldata are refused", () => {
  for (const data of [[], [9], [4, 1], [2, 0, 1], Buffer.alloc(114)]) assert.equal(code(evm.send(a, data)), 303);
});
await check("stylus: a token that calls back during a transfer finds the pool locked", () => {
  assert.equal(code(evm.send(a, add(8, 24, 10n ** 9n, 10n ** 9n))), 0);
  const inner = [];
  evm.state.beforeTransfer = () => {
    evm.state.beforeTransfer = null;
    inner.push(code(evm.send(a, swap(true, 1000n))), code(evm.send(a, remove(8, 24))));
  };
  assert.equal(code(evm.send(a, swap(false, 1000n))), 0);
  assert.deepEqual(inner, [302, 302]);
});
await check("stylus: a transfer that fails reverts the whole call", () => {
  for (const t of tokens) evm.mint(t, m, 10n);
  const before = [state(), evm.balanceOf(tokens[0], CONTRACT), evm.balanceOf(tokens[1], CONTRACT)];
  assert.equal(code(evm.send(m, swap(true, 1000n))), 304);
  assert.deepEqual([state(), evm.balanceOf(tokens[0], CONTRACT), evm.balanceOf(tokens[1], CONTRACT)], before);
});
await check("stylus: one owner cannot remove another's shares", () => assert.equal(code(evm.send(m, remove(8, 24))), 206));

for (const [what, data] of [["a deposit", add(8, 24, 1000000n, 1000000n)], ["a withdrawal", Buffer.concat([Buffer.from([3, 8, 24, 0]), u64(1), u64(0), u64(0)])]]) {
  await check(`stylus: the pool is locked during ${what} as well`, () => {
    const inner = [];
    evm.state.beforeTransfer = () => {
      evm.state.beforeTransfer = null;
      inner.push(code(evm.send(a, swap(true, 1000n))));
    };
    assert.equal(code(evm.send(a, data)), 0);
    assert.deepEqual(inner, [302]);
  });
}
await check("stylus: ether sent along is refused", () => {
  evm.state.value = 1n;
  assert.equal(code(evm.send(a, swap(true, 1000n))), 305);
  evm.state.value = 0n;
});
await check("stylus: a token that answers false reverts the call", () => {
  const before = state();
  evm.state.answerFalse = true;
  assert.equal(code(evm.send(a, swap(true, 1000n))), 304);
  evm.state.answerFalse = false;
  assert.equal(state(), before);
});
const fresh = (x, y) => {
  const other = chain(here("../stylus/out/stylus.wasm"), tokens);
  other.state.time = NOW;
  return [other, code(other.send(a, Buffer.concat([Buffer.from([0]), x, y,
    ...Object.values(settings.params).map(u64), u64(settings.base), u64(settings.active)])))];
};
await check("stylus: the two tokens must differ", () => assert.equal(fresh(tokens[0], tokens[0])[1], 303));
await check("stylus: a token address without code is refused (every transfer from it would seem to succeed)", () => {
  assert.equal(fresh(tokens[0], Buffer.alloc(20, 0x33))[1], 306);
  assert.equal(fresh(Buffer.alloc(20, 0x33), tokens[1])[1], 306);
});
await check("stylus: a huge deposit cannot fill a bin so that swaps through it overflow", () => {
  const [other] = fresh(tokens[0], tokens[1]);
  const whale = Buffer.alloc(20, 0xee), max = (1n << 64n) - 1n;
  for (const t of tokens) { other.mint(t, a, 10n ** 12n); other.mint(t, whale, max); }
  // 1,000 units of Y and an X reserve 1,001 under the u64 limit, in the active bin, before anybody else.
  const filled = code(other.send(whale, add(16, 16, max - 1001n, 1000n)));
  assert.equal(code(other.send(a, add(8, 24, 10n ** 9n, 10n ** 9n))), 0);
  assert.equal(code(other.send(a, swap(true, 10n ** 6n))), 0, "a swap of X through the active bin");
  assert.equal(filled, 205, "the deposit that would have blocked it");
});

// ---------------------------------------------------------------- the rights
await check("a write in load, which declares only Reads, does not compile", () => {
  const copy = here("../_rights");
  rmSync(copy, { recursive: true, force: true });
  cpSync(here("../sol"), copy, { recursive: true, filter: (p) => !p.endsWith("/out") });
  const source = `${copy}/state.blood`;
  const changed = readFileSync(source, "utf8").replace("    pool.base = sol.Reads.u64(a, 64)", "    sol.Writes.set_u64(a, 64, 0u64)\n    pool.base = sol.Reads.u64(a, 64)");
  assert.ok(changed.includes("set_u64(a, 64, 0u64)"), "load changed shape: update this test");
  writeFileSync(source, changed);
  const r = spawnSync("python3", [here("../../tool/build.py"), copy, "--for", "sbf"], { encoding: "utf8" });
  rmSync(copy, { recursive: true, force: true });
  rmSync(here("../../.build/bins-_rights-sbf"), { recursive: true, force: true });
  assert.ok(r.status !== 0 && /service_wiring/.test(r.stderr), r.stdout + r.stderr);
});
console.log(`${passed} checks passed (litesvm and a mock Stylus host, not a validator or a Stylus node)`);
