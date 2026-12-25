// node clmm/sbf/raydium.mjs <raydium_clmm.so>
// The same ladder of swaps on Raydium's own program (built from its source at the pinned commit) and
// on ours, in litesvm with the real SPL token program: the amounts must be equal, the compute units
// are what they are. Needs out/vectors.json and out/raydium-accounts.json from the oracle.
import { LiteSVM } from "litesvm";
import * as k from "@solana/kit";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const TOKEN = k.address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const BUDGET = k.address("ComputeBudget111111111111111111111111111111");
const at = (p) => new URL(p, import.meta.url);
const vectors = JSON.parse(readFileSync(at("../out/vectors.json")));
const dump = JSON.parse(readFileSync(at("../out/raydium-accounts.json")));
const ladder = vectors[vectors.length - 1];
const bytes = (h) => Uint8Array.from(Buffer.from(h, "hex"));
const address = (h) => k.getAddressDecoder().decode(typeof h === "string" ? bytes(h) : h);
const encoder = k.getAddressEncoder();
const le = (n, size) => Array.from({ length: size }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
const W = k.AccountRole.WRITABLE, WS = k.AccountRole.WRITABLE_SIGNER, R = k.AccountRole.READONLY;

const svm = new LiteSVM();
const program = address(dump.program);
svm.addProgramFromFile(program, process.argv[2]);
// Raydium asks that the chain's time be past the pool's opening time (0 here).
const clock = svm.getClock();
clock.unixTimestamp = 1_700_000_000n;
svm.setClock(clock);
const user = await k.generateKeyPairSigner(); // a throw-away key of a simulated chain
svm.airdrop(user.address, k.lamports(10_000_000_000n));
const put = (a, data, owner) =>
  svm.setAccount({ address: a, data: new Uint8Array(data), executable: false, lamports: k.lamports(1_000_000_000n), programAddress: owner, space: BigInt(data.length) });
const named = {};
for (const a of dump.accounts) {
  named[a.name] = address(a.address);
  put(named[a.name], bytes(a.data), program);
}
const mints = [address(new Uint8Array(32).fill(1)), address(new Uint8Array(32).fill(2))];
for (const m of mints) put(m, [...le(0, 36), ...le(0, 8), 6, 1, ...le(0, 36)], TOKEN);
const tokenAccount = (a, mint, owner, amount) =>
  put(a, [...encoder.encode(mint), ...encoder.encode(owner), ...le(amount, 8), ...le(0, 36), 1, ...le(0, 12), ...le(0, 8), ...le(0, 36)], TOKEN);
const vaults = [address(new Uint8Array(32).fill(102)), address(new Uint8Array(32).fill(103))];
const wallets = [address(new Uint8Array(32).fill(104)), address(new Uint8Array(32).fill(105))];
for (const t of [0, 1]) {
  tokenAccount(vaults[t], mints[t], named.pool, dump.vault[t]);
  tokenAccount(wallets[t], mints[t], user.address, 1n << 62n);
}
const balance = (a) => Buffer.from(svm.getAccount(a).data).readBigUInt64LE(64);
const tickNow = () => Buffer.from(svm.getAccount(named.pool).data).readInt32LE(8 + 1 + 32 * 7 + 2 + 2 + 16 + 16);
const starts = dump.accounts.filter((a) => a.name.startsWith("array ")).map((a) => Number(a.name.slice(6))).sort((a, b) => a - b);
const discriminator = [...createHash("sha256").update("global:swap").digest().subarray(0, 8)];

const units = [];
for (const x of ladder.actions.filter((a) => a.kind === 4)) {
  const zeroForOne = !!(x.flags & 1), baseInput = !!(x.flags & 2);
  const [i, o] = zeroForOne ? [0, 1] : [1, 0];
  const current = Math.floor(tickNow() / 3600) * 3600;
  const arrays = zeroForOne ? starts.filter((s) => s <= current).reverse() : starts.filter((s) => s >= current);
  const accounts = [
    { address: user.address, role: WS, signer: user }, { address: named.config, role: R }, { address: named.pool, role: W },
    { address: wallets[i], role: W }, { address: wallets[o], role: W }, { address: vaults[i], role: W }, { address: vaults[o], role: W },
    { address: named.observation, role: W }, { address: TOKEN, role: R },
    ...arrays.map((s) => ({ address: named[`array ${s}`], role: W })),
  ];
  const data = new Uint8Array([...discriminator, ...le(x.amount, 8), ...le(x.b0, 8), ...le(x.size, 16), baseInput ? 1 : 0]);
  const limit = { programAddress: BUDGET, accounts: [], data: new Uint8Array([2, ...le(1_400_000, 4)]) };
  const before = [balance(wallets[0]), balance(wallets[1])];
  const msg = k.pipe(
    k.createTransactionMessage({ version: 0 }),
    (m) => k.setTransactionMessageFeePayerSigner(user, m),
    (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
    (m) => k.appendTransactionMessageInstructions([limit, { programAddress: program, accounts, data }], m),
  );
  const r = svm.sendTransaction(await k.signTransactionMessageWithSigners(msg));
  svm.expireBlockhash();
  const meta = r.meta ? r.meta() : r;
  assert.ok(!r.meta, `Raydium refused: ${meta.logs().join(" | ")}`);
  const moved = [balance(wallets[0]) - before[0], balance(wallets[1]) - before[1]];
  const out = x.out.map(BigInt);
  assert.deepEqual(moved, zeroForOne ? [-out[0], out[1]] : [out[0], -out[1]], `amounts of ${JSON.stringify(x)}`);
  units.push({ ticks: x.ticks, units: Number(meta.computeUnitsConsumed()) - 150 });
}

const ours = JSON.parse(readFileSync(at("out/units.json"))).ladder;
assert.equal(ours.length, units.length);
console.log(`${units.length} swaps: Raydium's program moved the same amounts as the vectors`);
console.log("ticks crossed | Raydium's program | Blood pool | compute units");
units.forEach((u, n) => {
  assert.equal(ours[n].ticks, u.ticks);
  console.log(`  ${String(u.ticks).padStart(2)} | ${u.units} | ${ours[n].units}`);
});
