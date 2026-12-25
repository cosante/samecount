// The costs in bins/README.md: compute units on litesvm, storage reads and writes on the mock Stylus
// host, program sizes. node bins/test/measure.mjs
import assert from "node:assert/strict";
import { statSync, readFileSync } from "node:fs";
import { brotliCompressSync, constants } from "node:zlib";
import { setUp } from "./diff.mjs";
import { u64 } from "./solana.mjs";
import { ZERO_ID } from "./reference.mjs";
import { chain } from "./stylus-host.mjs";

const here = (p) => new URL(p, import.meta.url).pathname;
const NOW = 1_700_000_000n;
const settings = {
  params: { binStep: 25n, baseFactor: 5000n, varControl: 40000n, filter: 30n, decay: 600n, reduction: 5000n, maxVa: 350000n },
  base: ZERO_ID - 16n, active: ZERO_ID,
};
const add = (lo, hi, x, y) => Buffer.concat([Buffer.from([2, lo, hi, 0]), u64(x), u64(y), u64(0), u64(31)]);
const remove = (lo, hi) => Buffer.concat([Buffer.from([3, lo, hi, 0]), u64(10000), u64(0), u64(0)]);
const swap = (xForY, amount) => Buffer.concat([Buffer.from([4, xForY ? 1 : 0]), u64(amount), u64(0)]);
const E9 = 10n ** 9n;
// [name, instruction]; the bins a swap crosses are read back from the pool
const steps = [
  ["add, 1 bin (the active one)", add(16, 16, E9, E9)],
  ["add, 9 bins", add(12, 20, E9, E9)],
  ["add, 32 bins", add(0, 31, 16n * E9, 16n * E9)],
  ["swap inside one bin", swap(true, 1000n)],
  ["swap, small to the left", swap(true, 5n * E9)],
  ["swap, large to the right", swap(false, 40n * E9)],
  ["remove, 1 bin", remove(16, 16)],
  ["remove, 32 bins", remove(0, 31)],
];

const on = await setUp(settings, 1, NOW, 10n ** 15n);
const tokens = [Buffer.alloc(20, 0x11), Buffer.alloc(20, 0x22)];
const evm = chain(here("../stylus/out/stylus.wasm"), tokens);
evm.state.time = NOW;
const owner = Buffer.alloc(20, 0xa1);
for (const t of tokens) evm.mint(t, owner, 10n ** 15n);
assert.equal(evm.send(owner, Buffer.concat([Buffer.from([0]), ...tokens,
  ...Object.values(settings.params).map(u64), u64(settings.base), u64(settings.active)])).status, 0);

console.log(`open a pool (32 prices): ${on.openUnits} compute units`);
console.log("instruction | Solana compute units | bins crossed | Stylus storage reads | writes");
const rows = [];
for (const [name, data] of steps) {
  const activeBefore = on.state(0)[0];
  const units = (await on.sol.mustSend([on.instruction(0, data)])).units;
  const moved = on.state(0)[0] - activeBefore;
  const [loads, stores] = [evm.state.loads, evm.state.stores];
  assert.equal(evm.send(owner, data).status, 0, name);
  console.log(`${name} | ${units} | ${data[0] === 4 ? (moved < 0n ? -moved : moved) : "-"} | ${evm.state.loads - loads} | ${evm.state.stores - stores}`);
}
for (const [name, file] of [["Solana program", "../sol/out/sol.so"], ["Stylus module", "../stylus/out/stylus.wasm"], ["native bot", "../native/out/native"]]) {
  const size = statSync(here(file)).size;
  const small = brotliCompressSync(readFileSync(here(file)), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
  console.log(`${name}: ${size} bytes, ${small} after brotli`);
}
