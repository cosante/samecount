// The differential test: random cases against BigInt, through the native program, the Stylus module and
// the Solana program. node num/test/diff.mjs [nativeCases] [stylusCases] [sbfCases]
import { spawnSync } from "node:child_process";
import { LiteSVM } from "litesvm";
import * as k from "@solana/kit";
import { chain } from "../../chain/stylus/mock.mjs";

const [NATIVE = 1_200_000, STYLUS = 1_200_000, SBF = 20_000] = process.argv.slice(2).map(Number);
const here = (p) => new URL(p, import.meta.url).pathname;
const MAX = (1n << 256n) - 1n;

let seed = 0x9e3779b97f4a7c15n; // fixed, so a failure can be run again
const next = () => { // splitmix64
  seed = BigInt.asUintN(64, seed + 0x9e3779b97f4a7c15n);
  let z = seed;
  z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
  z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
  return Number(BigInt.asUintN(32, z ^ (z >> 31n)));
};
// Digits at the edges find the rare branches of long division far more often than random ones do.
const EDGES = [0, 1, 2, 0x7fffffff, 0x80000000, 0x80000001, 0xfffffffe, 0xffffffff];
function operand() {
  const digits = next() % 9, edged = next() % 3 === 0;
  let v = 0n;
  for (let i = 0; i < digits; i++) v = (v << 32n) | BigInt(edged ? EDGES[next() % 8] : next());
  return next() % 4 === 0 ? v >> BigInt(next() % 32) : v;
}

function isqrt(n) {
  if (n < 2n) return n;
  let x = 1n << BigInt((n.toString(2).length + 1) >> 1);
  for (;;) { const y = (x + n / x) >> 1n; if (y >= x) return x; x = y; }
}
const fits = (v) => (v > MAX ? [1, 0n] : [0, v]);
const by = (d, f) => (d === 0n ? [3, 0n] : fits(f()));
const truth = [
  (a, b) => fits(a + b),
  (a, b) => (a < b ? [2, 0n] : [0, a - b]),
  (a, b) => fits(a * b),
  (a, b) => by(b, () => a / b),
  (a, b, d) => by(d, () => (a * b) / d),
  (a, b, d) => by(d, () => (a * b + d - 1n) / d),
  (a) => [0, isqrt(a)],
  (a, b) => by(b, () => a % b),
];

function put(buffer, at, v) { for (let i = 0; i < 4; i++) buffer.writeBigUInt64LE(BigInt.asUintN(64, v >> BigInt(64 * i)), at + 8 * i); }
function get(buffer, at) { let v = 0n; for (let i = 3; i >= 0; i--) v = (v << 64n) | buffer.readBigUInt64LE(at + 8 * i); return v; }

function batch(n) {
  const input = Buffer.alloc(n * 97), expected = [];
  for (let i = 0; i < n; i++) {
    const op = next() % 8, a = operand(), b = operand(), d = operand();
    input[i * 97] = op;
    put(input, i * 97 + 1, a); put(input, i * 97 + 33, b); put(input, i * 97 + 65, d);
    expected.push([op, a, b, d, ...truth[op](a, b, d)]);
  }
  return { input, expected };
}

const seen = {};
function compare(target, output, expected) {
  if (output.length !== expected.length * 33) throw new Error(`${target}: ${output.length} bytes for ${expected.length} cases`);
  expected.forEach(([op, a, b, d, status, value], i) => {
    const gotStatus = output[i * 33], got = get(output, i * 33 + 1);
    if (gotStatus !== status || got !== value) {
      throw new Error(`${target}: op ${op} a=${a} b=${b} d=${d}: got ${gotStatus} ${got}, BigInt says ${status} ${value}`);
    }
    seen[status] = (seen[status] ?? 0) + 1;
  });
}

async function run(target, total, size, execute) {
  const started = Date.now();
  for (let done = 0; done < total; done += size) {
    const { input, expected } = batch(Math.min(size, total - done));
    compare(target, await execute(input), expected);
  }
  console.log(`${target}: ${total.toLocaleString("en-US")} random cases equal BigInt (${((Date.now() - started) / 1000).toFixed(0)} s)`);
}

await run("native", NATIVE, 100_000, (input) => {
  const r = spawnSync(here("../probe/native/out/native"), { input, maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`native exited ${r.status}: ${r.stderr}`);
  return r.stdout;
});

const evm = chain(here("../probe/stylus/out/stylus.wasm"));
await run("stylus", STYLUS, 64, (input) => {
  const r = evm.send(Buffer.alloc(20), input);
  if (r.status !== 0) throw new Error(`stylus: ${r.status} ${r.trap ?? ""}`);
  return r.result;
});

const svm = new LiteSVM();
const payer = await k.generateKeyPairSigner(), program = await k.generateKeyPairSigner(); // throw-away keys
svm.addProgramFromFile(program.address, here("../probe/sbf/out/sbf.so"));
svm.airdrop(payer.address, k.lamports(10_000_000_000n));
await run("sbf", SBF, 10, async (input) => {
  const limit = Buffer.alloc(5); limit[0] = 2; limit.writeUInt32LE(1_400_000, 1);
  const msg = k.pipe(
    k.createTransactionMessage({ version: 0 }),
    (m) => k.setTransactionMessageFeePayerSigner(payer, m),
    (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
    (m) => k.appendTransactionMessageInstructions([
      { programAddress: k.address("ComputeBudget111111111111111111111111111111"), data: new Uint8Array(limit) },
      { programAddress: program.address, data: new Uint8Array(input) },
    ], m),
  );
  const r = svm.sendTransaction(await k.signTransactionMessageWithSigners(msg));
  svm.expireBlockhash();
  if (r.meta) throw new Error(`sbf: ${r.err()} ${r.meta().logs().join(" | ")}`);
  return Buffer.from(r.returnData().data());
});
console.log("statuses seen (0 ok, 1 overflow, 2 underflow, 3 divide by zero):", seen);
