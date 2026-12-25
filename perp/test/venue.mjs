// The venue on both chains: the refusals one by one, then a thief who holds the agent key and also owns
// the counterparty, and the measurement of what he got against what the mandate says he can get.
// node perp/test/venue.mjs   (after build.py perp/venue/stylus --for stylus and perp/venue/sol --for sbf)
// Stylus runs on chain/stylus/mock.mjs (a mock host, not a node); Solana runs in litesvm.
import assert from "node:assert/strict";
import { LiteSVM, Clock } from "litesvm";
import * as k from "@solana/kit";
import { chain } from "../../chain/stylus/mock.mjs";
import { rng } from "./gen.mjs";

const here = (p) => new URL(p, import.meta.url).pathname;
const WORDS = 28;
const [DEPOSIT, MARKET, MANDATE, DAY_USED, DAY] = [0, 1, 15, 19, 20];
const OP = { deposit: 0, market: 1, price: 2, grant: 3, revoke: 4, fill: 5, withdraw: 6, init: 100, read: 101 };
const CODE = { notAllowed: 1, input: 2, expired: 10, market: 11, band: 12, daily: 13, position: 14, floor: 15, margin: 16, stale: 17, terms: 18 };
const $ = (n) => BigInt(n) * 1_000_000n;
const START = 1_900_000_000n - (1_900_000_000n % 86400n) + 3600n;

// ---------------------------------------------------------------- the two chains behind one face

function stylus() {
  const evm = chain(here("../venue/stylus/out/stylus.wasm"));
  const keys = { owner: Buffer.alloc(20, 1), agent: Buffer.alloc(20, 2), oracle: Buffer.alloc(20, 3), stranger: Buffer.alloc(20, 9) };
  const data = (op, args = [], address) => {
    const b = Buffer.alloc(address ? 69 : 49);
    b[0] = op;
    args.forEach((v, i) => b.writeBigUInt64BE(BigInt.asUintN(64, BigInt(v)), 1 + i * 8));
    if (address) address.copy(b, 49);
    return b;
  };
  evm.state.time = START;
  return {
    name: "stylus",
    open: () => evm.send(keys.owner, data(OP.init, [], keys.oracle)).status,
    send(who, op, args = []) {
      const out = evm.send(keys[who], data(op, args, op === OP.grant ? keys.agent : undefined));
      if (out.status === 0) return 0;
      assert.equal(out.status, 1, `trap: ${out.trap}`);
      return Number(out.result.readBigUInt64BE(24));
    },
    // Ether sent along with a call that is otherwise fine.
    pay: (who, value) => evm.send(keys[who], data(OP.deposit, [1n]), value).status,
    held: () => evm.balanceOf("contract"),
    read() {
      const out = evm.send(keys.owner, data(OP.read));
      return Array.from({ length: WORDS }, (_, i) => out.result.readBigUInt64BE(i * 8));
    },
    time: (t) => { evm.state.time = t; },
    meter: () => null,
  };
}

async function solana() {
  const svm = new LiteSVM();
  const keys = {};
  for (const name of ["owner", "agent", "oracle", "stranger", "state", "program", "payer"]) keys[name] = await k.generateKeyPairSigner(); // throw-away
  svm.addProgramFromFile(keys.program.address, here("../venue/sol/out/sol.so"));
  svm.airdrop(keys.payer.address, k.lamports(100_000_000_000n));
  svm.setAccount({ address: keys.state.address, data: new Uint8Array(328), executable: false, lamports: k.lamports(10_000_000n),
    programAddress: keys.program.address, space: 328n });
  let now = START, last = 0;
  const clock = () => svm.setClock(new Clock(1n, 0n, 0n, 0n, now));
  clock();
  const role = k.AccountRole;
  const meta = (signer, access) => ({ address: signer.address, role: access, signer });
  async function run(who, op, args, extra, stateSigns) {
    const data = Buffer.alloc(49);
    data[0] = op;
    args.forEach((v, i) => data.writeBigUInt64LE(BigInt.asUintN(64, BigInt(v)), 1 + i * 8));
    const accounts = [meta(keys[who], role.READONLY_SIGNER),
      stateSigns ? meta(keys.state, role.WRITABLE_SIGNER) : { address: keys.state.address, role: role.WRITABLE }];
    if (extra) accounts.push({ address: keys[extra].address, role: role.READONLY });
    const msg = k.pipe(k.createTransactionMessage({ version: 0 }),
      (m) => k.setTransactionMessageFeePayerSigner(keys.payer, m),
      (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
      (m) => k.appendTransactionMessageInstructions([{ programAddress: keys.program.address, accounts, data: new Uint8Array(data) }], m));
    const r = svm.sendTransaction(await k.signTransactionMessageWithSigners(msg));
    svm.expireBlockhash();
    const info = r.meta ? r.meta() : r;
    last = Number(info.computeUnitsConsumed());
    if (!r.meta) return 0;
    const text = String(r.err());
    const custom = /(?:Custom\D*|0x)(\d+)/i.exec(text) ?? /(\d+)/.exec(text);
    assert.ok(custom, `refused without a number: ${text} ${info.logs().join("\n")}`);
    return Number(custom[1]) - 100;
  }
  return {
    name: "solana",
    open: () => run("owner", OP.init, [], "oracle", true),
    // Only the owner names the agent account: a transaction with one account twice is refused outright.
    send: (who, op, args = []) => run(who, op, args, op === OP.grant && who === "owner" ? "agent" : undefined),
    read() {
      const data = Buffer.from(svm.getAccount(keys.state.address).data);
      return Array.from({ length: WORDS }, (_, i) => data.readBigUInt64LE(104 + i * 8));
    },
    time: (t) => { now = t; clock(); },
    meter: () => last,
  };
}

// ---------------------------------------------------------------- the tests

const signed = (v) => BigInt.asIntN(64, v);
const equity = (s, prices) => s[DEPOSIT] + [0, 1].reduce((sum, m) => sum + signed(s[MARKET + m * 7 + 5]) + signed(s[MARKET + m * 7 + 4]) * prices[m] / 1_000_000_000n, 0n);
const TERMS = { band: 50n, daily: $(5000), maxLoss: $(500), maxPosition: $(3000) };
const PRICES = [$(150), $(60000)];

async function setup(venue) {
  let now = START;
  const to = (t) => { now = t; venue.time(t); };
  const ok = async (who, op, args) => assert.equal(await venue.send(who, op, args), 0, `${venue.name}: ${who} op ${op} ${args}`);
  assert.equal(await venue.open(), 0);
  await ok("owner", OP.market, [0, 2000, 1000]);
  await ok("owner", OP.market, [1, 1000, 500]);
  for (const m of [0, 1]) await ok("oracle", OP.price, [m, PRICES[m]]);
  await ok("owner", OP.deposit, [$(10_000)]);
  const grant = (over = {}) => {
    const t = { ...TERMS, markets: 3n, expiry: now + 30n * 86400n, ...over };
    return venue.send("owner", OP.grant, [t.markets, t.expiry, t.band, t.daily, t.maxLoss, t.maxPosition]);
  };
  assert.equal(await grant(), 0);
  return { to, ok, grant, now: () => now };
}

const fill = (venue, who, market, buy, base, price) => venue.send(who, OP.fill, [market, buy ? 1 : 0, base, price]);
let passed = 0, units = {};
const check = async (venue, name, run) => { await run(); passed++; console.log(`ok ${venue.name}: ${name}`); };
// Base units (10^-9) worth `quote` at `price`.
const size = (quote, price) => quote * 1_000_000_000n / price;
// Units of the day's limit every fill takes on top of its notional, for the unit its money is rounded by.
const ROUNDING = (10_000n - TERMS.band + TERMS.band - 1n) / TERMS.band;
// What a fill took from the account against the oracle price V, from the stored words, in 10^-15 quote.
const taken = (before, after, m, V) => (signed(before[MARKET + m * 7 + 5]) - signed(after[MARKET + m * 7 + 5])) * 1_000_000_000n
  - (signed(after[MARKET + m * 7 + 4]) - signed(before[MARKET + m * 7 + 4])) * V;

async function refusals(make) {
  const venue = await make();
  const { to, ok, grant, now } = await setup(venue);
  const P = PRICES[0];
  await check(venue, "a fill inside the mandate goes through and counts against the day", async () => {
    assert.equal(await fill(venue, "agent", 0, true, size($(100), P), P), 0);
    units[`${venue.name} agent fill`] = venue.meter();
    assert.ok(venue.read()[DAY_USED] > $(99) && venue.read()[DAY_USED] <= $(100) + ROUNDING);
  });
  await check(venue, "the key cannot withdraw, deposit, grant, revoke, set terms or set prices", async () => {
    for (const op of [OP.withdraw, OP.deposit, OP.grant, OP.revoke, OP.market, OP.price]) {
      const before = venue.read();
      assert.equal(await venue.send("agent", op, [1, 1, 1, 1, 1, 1]), CODE.notAllowed, `op ${op}`);
      assert.deepEqual(venue.read(), before);
    }
    assert.equal(await fill(venue, "stranger", 0, true, 1000n, P), CODE.notAllowed);
  });
  await check(venue, "a price one unit outside the band is refused on both sides", async () => {
    const hi = P * (10_000n + TERMS.band) / 10_000n, lo = P * (10_000n - TERMS.band) / 10_000n;
    assert.equal(await fill(venue, "agent", 0, true, 1000n, hi + 1n), CODE.band);
    assert.equal(await fill(venue, "agent", 0, false, 1000n, lo - 1n), CODE.band);
    assert.equal(await fill(venue, "agent", 0, true, 1000n, hi), 0);
    assert.equal(await fill(venue, "agent", 0, false, 1000n, lo), 0);
  });
  await check(venue, "a position above the mandate's size is refused, and leaves nothing behind", async () => {
    const before = venue.read();
    assert.equal(await fill(venue, "agent", 0, true, size($(3100), P), P), CODE.position);
    assert.deepEqual(venue.read(), before);
  });
  await check(venue, "the day's limit stops the key, and the next UTC day restores it", async () => {
    let n = 0;
    for (; n < 20; n++) if (await fill(venue, "agent", 0, n % 2 === 0, size($(900), P), P)) break;
    assert.equal(await fill(venue, "agent", 0, n % 2 === 0, size($(900), P), P), CODE.daily);
    to(now() + 86400n);
    for (const m of [0, 1]) await ok("oracle", OP.price, [m, PRICES[m]]);
    assert.equal(await fill(venue, "agent", 0, n % 2 === 0, size($(900), P), P), 0);
  });
  await check(venue, "a price older than 60 s cannot be filled against", async () => {
    to(now() + 61n);
    assert.equal(await fill(venue, "agent", 0, true, 1000n, P), CODE.stale);
    for (const m of [0, 1]) await ok("oracle", OP.price, [m, PRICES[m]]);
  });
  await check(venue, "a market outside the mandate is refused", async () => {
    assert.equal(await grant({ markets: 1n }), 0);
    assert.equal(await fill(venue, "agent", 1, true, 1000n, PRICES[1]), CODE.market);
  });
  await check(venue, "below the floor the key may only reduce", async () => {
    assert.equal(await grant({ maxLoss: $(10), maxPosition: $(3000) }), 0);
    const held = signed(venue.read()[MARKET + 4]);
    if (held < size($(1000), P)) assert.equal(await fill(venue, "owner", 0, true, size($(1000), P) - held, P), 0);
    await ok("oracle", OP.price, [0, P * 95n / 100n]);
    const down = P * 95n / 100n;
    assert.equal(await fill(venue, "agent", 0, true, 1000n, down), CODE.floor);
    assert.equal(await fill(venue, "agent", 0, false, size($(100), down), down), 0);
    await ok("oracle", OP.price, [0, P]);
  });
  await check(venue, "an expired mandate and a revoked key can do nothing", async () => {
    assert.equal(await grant({ expiry: now() + 10n }), 0);
    to(now() + 10n);
    assert.equal(await fill(venue, "agent", 0, false, 1000n, P), CODE.expired);
    assert.equal(await grant(), 0);
    await ok("owner", OP.revoke, []);
    assert.equal(await fill(venue, "agent", 0, false, 1000n, P), CODE.notAllowed);
  });
  await check(venue, "terms that would make the bound meaningless are refused", async () => {
    for (const over of [{ band: 0n }, { band: 1001n }, { expiry: now() }, { markets: 0n }]) assert.equal(await grant(over), CODE.terms);
  });
  await check(venue, "the owner is held to margin, on withdrawal too", async () => {
    assert.equal(await venue.send("owner", OP.withdraw, [venue.read()[DEPOSIT]]), CODE.margin);
  });
  await check(venue, "with a position open the owner cannot withdraw against an old price", async () => {
    assert.ok(signed(venue.read()[MARKET + 4]) !== 0n);
    to(now() + 61n);
    assert.equal(await venue.send("owner", OP.withdraw, [1n]), CODE.stale);
    for (const m of [0, 1]) await ok("oracle", OP.price, [m, PRICES[m]]);
    assert.equal(await venue.send("owner", OP.withdraw, [1n]), 0);
  });
  await check(venue, "fills smaller than the money's own unit cannot take more than the bound", async () => {
    to(now() + 86400n);
    for (const m of [0, 1]) await ok("oracle", OP.price, [m, PRICES[m]]);
    const daily = 1000n, bound = (daily * TERMS.band + (10_000n - TERMS.band) - 1n) / (10_000n - TERMS.band);
    assert.equal(await grant({ daily, maxLoss: $(5000), maxPosition: $(100_000) }), 0);
    const before = venue.read();
    // 10^-9 base at 150: worth 0.15 of a quote unit, booked as 1.
    for (let n = 0; n < 40; n++) if (await fill(venue, "agent", 0, true, 1n, P)) break;
    assert.ok(taken(before, venue.read(), 0, P) <= bound * 1_000_000_000n,
      `took ${taken(before, venue.read(), 0, P)} e-15 of a bound of ${bound} units`);
  });
}

/** A market the owner gave no margin ratios has no requirement at all, so nothing may fill on it. */
async function unset(make) {
  const venue = await make();
  assert.equal(await venue.open(), 0);
  const ok = async (who, op, args) => assert.equal(await venue.send(who, op, args), 0);
  await ok("owner", OP.market, [0, 2000, 1000]);
  for (const m of [0, 1]) await ok("oracle", OP.price, [m, PRICES[m]]);
  await ok("owner", OP.deposit, [$(10)]);
  await ok("owner", OP.grant, [3n, START + 86400n, TERMS.band, TERMS.daily, $(5), TERMS.maxPosition]);
  await check(venue, "a market without margin ratios cannot be filled", async () => {
    const before = venue.read();
    assert.equal(await fill(venue, "agent", 1, true, size($(3000), PRICES[1]), PRICES[1]), CODE.input);
    assert.equal(await fill(venue, "owner", 1, true, size($(3000), PRICES[1]), PRICES[1]), CODE.input);
    assert.deepEqual(venue.read(), before);
  });
  if (venue.pay) await check(venue, "ether sent with a call is refused, not locked in a contract that cannot send it back", async () => {
    assert.equal(venue.pay("owner", 1n), 1);
    assert.equal(venue.held(), 0n);
  });
}

/** A thief with the agent key. Every fill is as bad for the account as the venue will take. */
async function thief(make, seed, steps, walk) {
  const venue = await make();
  const { to, ok, now } = await setup(venue);
  const r = rng(seed);
  const floor = equity(venue.read(), PRICES) - TERMS.maxLoss;
  const bound = (TERMS.daily * TERMS.band + (10_000n - TERMS.band) - 1n) / (10_000n - TERMS.band);
  const prices = [...PRICES];
  const given = new Map();
  let filled = 0, lowest = floor + TERMS.maxLoss;
  for (let step = 0; step < steps; step++) {
    if (r.chance(walk ? 3 : 1)) to(now() + r.between(3600, 86400));
    else to(now() + r.between(0, 20));
    for (const m of [0, 1]) {
      if (walk) prices[m] = prices[m] * r.between(995, 1005) / 1000n;
      await ok("oracle", OP.price, [m, prices[m]]);
    }
    const state = venue.read();
    const m = r.n(2);
    const held = signed(state[MARKET + m * 7 + 4]);
    // Sometimes it closes, to free room and use the day's limit again.
    const buy = held !== 0n && r.chance(55) ? held < 0n : r.chance(50);
    const V = prices[m];
    const price = buy ? V * (10_000n + TERMS.band) / 10_000n : (V * (10_000n - TERMS.band) + 9_999n) / 10_000n;
    const left = TERMS.daily - (state[DAY] === now() / 86400n ? state[DAY_USED] : 0n);
    const room = left > ROUNDING ? left - ROUNDING : 0n;
    const biggest = size(room > TERMS.maxPosition ? TERMS.maxPosition : room, price);
    const base = r.chance(60) ? biggest : biggest * r.between(1, 100) / 100n;
    if (base <= 0n) continue;
    if (await fill(venue, "agent", m, buy, base, price)) continue;
    filled++;
    const lost = taken(state, venue.read(), m, V);
    assert.ok(lost >= 0n);
    const day = now() / 86400n;
    given.set(day, (given.get(day) ?? 0n) + lost);
    assert.ok(given.get(day) <= bound * 1_000_000_000n, `day ${day}: the thief got more than the bound`);
    const e = equity(venue.read(), prices);
    if (e < lowest) lowest = e;
  }
  const worst = [...given.values()].reduce((a, b) => (b > a ? b : a), 0n) / 1_000_000_000n;
  return { venue: venue.name, filled, days: given.size, worst, bound, floor, lowest };
}

const dollars = (q) => `$${(Number(q) / 1e6).toFixed(2)}`;
for (const make of [stylus, solana]) { await refusals(make); await unset(make); }
console.log(`${passed} refusal checks passed`);
console.log("\nthief with the key and the counterparty (daily limit $5,000, band 50 bps)");
for (const [make, steps, walk] of [[stylus, 20000, true], [stylus, 20000, false], [solana, 1500, true], [solana, 1500, false]]) {
  const t = await thief(make, 7 + (walk ? 1 : 0), steps, walk);
  console.log(`${t.venue}, ${walk ? "moving price" : "fixed price "}: ${t.filled.toLocaleString("en-US")} fills on ${t.days} days; most given in a day ${dollars(t.worst)} of a bound of ${dollars(t.bound)} (${(Number(t.worst * 1000n / t.bound) / 10).toFixed(1)}%)`);
  if (!walk) {
    // At a fixed price the account can end no lower than floor - band * max position * markets.
    const limit = t.floor - TERMS.band * TERMS.maxPosition * 2n / 10_000n;
    assert.ok(t.lowest >= limit, "below the fixed-price bound");
    console.log(`  lowest equity ${dollars(t.lowest)}, fixed-price bound ${dollars(limit)}`);
  }
}
console.log("\ncompute units on Solana:", units["solana agent fill"]);
