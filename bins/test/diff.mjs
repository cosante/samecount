// The differential test: the same random instructions through the BigInt reference, the native
// program, the Stylus module and the Solana program; every number of the pool compared after every
// instruction, and on the two chains the token balances too.
//   node bins/test/diff.mjs [nativeSequences] [stylusSequences] [solanaSequences] [instructions]
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import * as k from "@solana/kit";
import { random, settings, draw, expect, view, open } from "./ops.mjs";
import { chain, CONTRACT } from "./stylus-host.mjs";
import { solana, u64, signs, writes, reads, authorityOf, TOKEN } from "./solana.mjs";

const [NATIVE = 3000, STYLUS = 200, SOLANA = 20, LENGTH = 300] = process.argv.slice(2).map(Number);
const here = (p) => new URL(p, import.meta.url).pathname;
const START = 1_700_000_000n;
const OWNERS = 3, FUNDS = 1n << 61n;
const tally = {};
const count = (target, code) => {
  tally[target] ??= { instructions: 0, done: 0, refused: {} };
  tally[target].instructions += 1;
  if (code === 0) tally[target].done += 1;
  else tally[target].refused[code] = (tally[target].refused[code] ?? 0) + 1;
};
const initData = (s) => [s.params.binStep, s.params.baseFactor, s.params.varControl, s.params.filter, s.params.decay, s.params.reduction, s.params.maxVa, s.base, s.active].map(u64);
const sum = (pool, side) => pool.bins.reduce((a, b) => a + b[side], 0n);
const later = (r) => r.pick([0n, 0n, 1n, 29n, 30n, 31n, 599n, 600n, 601n, 100000n]);

function native(seed) {
  const r = random(seed), s = settings(r);
  let now = START, pool = open(s.params, s.base, s.active, now);
  const records = [], expected = [];
  const record = (who, data) => {
    const b = Buffer.alloc(136);
    b.writeBigUInt64LE(now, 0);
    b[8] = who;
    data.copy(b, 16);
    records.push(b);
  };
  record(0, Buffer.concat([Buffer.alloc(41), ...initData(s)]));
  expected.push([0n, 0n, 0n, ...view(pool, 0)]);
  for (let i = 0; i < LENGTH; i++) {
    now += later(r);
    const op = draw(r, pool, OWNERS, { huge: true });
    const want = expect(pool, op, now);
    pool = want.pool;
    record(op.who, op.data);
    expected.push([BigInt(want.code), ...want.results, ...view(pool, op.who)]);
    count("native", want.code);
  }
  const run = spawnSync(here("../native/out/native"), { input: Buffer.concat(records), maxBuffer: 1 << 26 });
  assert.equal(run.status, 0, `native exited ${run.status} ${run.stderr}`);
  assert.equal(run.stdout.length, expected.length * 136 * 8, `seed ${seed}: answer length`);
  expected.forEach((words, i) => {
    const got = words.map((_, w) => run.stdout.readBigUInt64LE((i * 136 + w) * 8));
    assert.deepEqual(got, words, `native, seed ${seed}, instruction ${i}`);
  });
}

function stylus(seed) {
  const r = random(seed), s = settings(r);
  const tokens = [Buffer.alloc(20, 0x11), Buffer.alloc(20, 0x22)];
  const evm = chain(here("../stylus/out/stylus.wasm"), tokens);
  const owners = Array.from({ length: OWNERS }, (_, i) => Buffer.alloc(20, 0xa0 + i));
  for (const o of owners) for (const t of tokens) evm.mint(t, o, FUNDS);
  let now = START, pool = open(s.params, s.base, s.active, now);
  evm.state.time = now;
  const started = evm.send(owners[0], Buffer.concat([Buffer.from([0]), ...tokens, ...initData(s)]));
  assert.equal(started.status, 0, `initialise: ${started.result.toString("hex")} ${started.trap ?? ""}`);
  const flows = owners.map(() => [0n, 0n]);
  for (let i = 0; i < LENGTH; i++) {
    now += later(r);
    evm.state.time = now;
    const op = draw(r, pool, OWNERS);
    const want = expect(pool, op, now);
    pool = want.pool;
    if (want.code === 0) {
      const [a, b] = want.results, flow = flows[op.who];
      if (op.tag === 2) { flow[0] -= a; flow[1] -= b; }
      else if (op.tag === 3) { flow[0] += a; flow[1] += b; }
      else if (op.xForY) { flow[0] -= a; flow[1] += b; }
      else { flow[1] -= a; flow[0] += b; }
    }
    const at = `stylus, seed ${seed}, instruction ${i}`;
    const out = evm.send(owners[op.who], op.data);
    assert.equal(out.trap, undefined, `${at}: ${out.trap}`);
    const code = out.status === 0 ? 0 : Number(out.result.readBigUInt64BE(0));
    assert.equal(code, want.code, `${at}: code`);
    const state = evm.send(owners[op.who], [5]);
    assert.equal(state.status, 0, `${at}: state`);
    const words = view(pool, op.who);
    assert.deepEqual(words.map((_, w) => state.result.readBigUInt64BE(w * 8)), words, at);
    assert.equal(evm.balanceOf(tokens[0], CONTRACT), sum(pool, "x"), `${at}: the contract holds the bins' X`);
    assert.equal(evm.balanceOf(tokens[1], CONTRACT), sum(pool, "y"), `${at}: the contract holds the bins' Y`);
    assert.equal(evm.balanceOf(tokens[0], owners[op.who]), FUNDS + flows[op.who][0], `${at}: owner's X`);
    assert.equal(evm.balanceOf(tokens[1], owners[op.who]), FUNDS + flows[op.who][1], `${at}: owner's Y`);
    count("stylus", code);
  }
}

export async function setUp(s, ownersCount, now, funds) {
  const sol = await solana(here("../sol/out/sol.so"));
  sol.setTime(now);
  const pool = await sol.account(1472, sol.program);
  const [authority, bump] = await authorityOf(sol.program, pool.address);
  const mints = [await sol.mint(), await sol.mint()];
  const vaults = [await sol.tokenAccount(mints[0], authority), await sol.tokenAccount(mints[1], authority)];
  const owners = [];
  for (let i = 0; i < ownersCount; i++) {
    const wallet = await k.generateKeyPairSigner();
    sol.svm.airdrop(wallet.address, k.lamports(1_000_000_000n));
    const accounts = [await sol.tokenAccount(mints[0], wallet.address, funds), await sol.tokenAccount(mints[1], wallet.address, funds)];
    const position = await sol.account(328, sol.program);
    owners.push({ wallet, accounts, position });
  }
  const p = s.params;
  const data = Buffer.concat([
    Buffer.from([0]), u64(p.binStep | (p.baseFactor << 16n) | (p.reduction << 32n)), u64(p.filter | (p.decay << 16n)),
    u64(p.varControl | (p.maxVa << 32n)), u64(s.base), u64(s.active), Buffer.from([bump]),
  ]);
  const openPool = sol.ix([signs(owners[0].wallet), signs(pool), reads(vaults[0]), reads(vaults[1]), reads(authority)], data);
  const opened = await sol.mustSend([openPool]);
  for (const o of owners) {
    await sol.mustSend([sol.ix([signs(o.wallet), reads(pool.address), signs(o.position)], Buffer.from([1]))]);
  }
  const instruction = (who, data) => {
    const o = owners[who];
    const head = [signs(o.wallet), writes(pool.address)];
    const money = [writes(vaults[0]), writes(vaults[1]), writes(o.accounts[0]), writes(o.accounts[1])];
    const position = writes(o.position.address);
    if (data[0] === 2) return sol.ix([...head, position, ...money, reads(TOKEN)], data);
    if (data[0] === 3) return sol.ix([...head, position, ...money, reads(authority), reads(TOKEN)], data);
    return sol.ix([...head, ...money, reads(authority), reads(TOKEN)], data);
  };
  const state = (who) => {
    const d = sol.data(pool.address), w = (i) => d.readBigUInt64LE(i * 8);
    const owned = sol.data(owners[who].position.address);
    return [
      w(10), w(11), w(12), w(13), w(14),
      ...Array.from({ length: 32 }, (_, b) => [w(24 + 5 * b + 2), w(24 + 5 * b + 3), w(24 + 5 * b + 4)]).flat(),
      ...Array.from({ length: 32 }, (_, b) => owned.readBigUInt64LE(72 + 8 * b)),
    ];
  };
  return { sol, pool, authority, bump, mints, vaults, owners, instruction, state, openPool, openUnits: opened.units };
}

async function solanaSequence(seed) {
  const r = random(seed), s = settings(r);
  let now = START, pool = open(s.params, s.base, s.active, now);
  const on = await setUp(s, OWNERS, now, FUNDS);
  for (let i = 0; i < LENGTH; i++) {
    now += later(r);
    on.sol.setTime(now);
    const op = draw(r, pool, OWNERS);
    const want = expect(pool, op, now);
    pool = want.pool;
    const at = `solana, seed ${seed}, instruction ${i}`;
    const out = await on.sol.send([on.instruction(op.who, op.data)]);
    assert.equal(out.code, want.code, `${at}: code\n${out.logs.join("\n")}`);
    assert.deepEqual(on.state(op.who), view(pool, op.who), at);
    assert.equal(on.sol.balance(on.vaults[0]), sum(pool, "x"), `${at}: vault X`);
    assert.equal(on.sol.balance(on.vaults[1]), sum(pool, "y"), `${at}: vault Y`);
    count("solana", out.code);
  }
}

if (process.argv[1] === here("./diff.mjs")) {
  const began = Date.now();
  const report = (name) => console.log(name, JSON.stringify(tally[name]), `${((Date.now() - began) / 1000).toFixed(0)} s`);
  for (let i = 0; i < NATIVE; i++) native(i);
  report("native");
  for (let i = 0; i < STYLUS; i++) stylus(1_000_000 + i);
  report("stylus");
  for (let i = 0; i < SOLANA; i++) await solanaSequence(2_000_000 + i);
  report("solana");
  console.log("no difference from the reference in any number after any instruction");
}
