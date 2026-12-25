// The chain's side: the same operations sent to the built Solana program (clmm/sbf/out/sbf.so) in
// litesvm with the real SPL token program. Amounts are read from the token balances, not from the
// program's answer, and the expected answers in vectors.json are never read.
import { LiteSVM } from "litesvm";
import * as k from "@solana/kit";
import { readFileSync, writeFileSync } from "node:fs";

const at = (p) => new URL(p, import.meta.url);
const TOKEN = k.address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const BUDGET = k.address("ComputeBudget111111111111111111111111111111");
const W = k.AccountRole.WRITABLE, WS = k.AccountRole.WRITABLE_SIGNER, R = k.AccountRole.READONLY;
const le = (n, size) => Array.from({ length: size }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 0xffn));
const key = (a) => [...k.getAddressEncoder().encode(a)];
const v = JSON.parse(readFileSync(at("../../../clmm/out/vectors.json"))).at(-1);

const svm = new LiteSVM();
const program = await k.generateKeyPairSigner(); // throw-away keys of a simulated chain
svm.addProgramFromFile(program.address, at("../../../clmm/sbf/out/sbf.so").pathname);
const [admin, user, state] = await Promise.all([1, 2, 3].map(() => k.generateKeyPairSigner()));
for (const s of [admin, user]) svm.airdrop(s.address, k.lamports(10_000_000_000n));
const put = (address, data, owner) =>
  svm.setAccount({ address, data: new Uint8Array(data), executable: false, lamports: k.lamports(1_000_000_000n), programAddress: owner, space: BigInt(data.length) });
const fresh = async () => (await k.generateKeyPairSigner()).address;
const read = (a) => Uint8Array.from(svm.getAccount(a).data);
const balance = (a) => Buffer.from(read(a)).readBigUInt64LE(64);
const mint = async () => {
  const a = await fresh();
  put(a, [...le(0, 36), ...le(0, 8), 6, 1, ...le(0, 36)], TOKEN);
  return a;
};
const tokenAccount = async (m, owner, amount) => {
  const a = await fresh();
  put(a, [...key(m), ...key(owner), ...le(amount, 8), ...le(0, 36), 1, ...le(0, 12), ...le(0, 8), ...le(0, 36)], TOKEN);
  return a;
};
put(state.address, new Array(8968).fill(0), program.address);
const [authority, bump] = await k.getProgramDerivedAddress({ programAddress: program.address, seeds: ["auth", k.getAddressEncoder().encode(state.address)] });
const mints = [await mint(), await mint()];
const vaults = [await tokenAccount(mints[0], authority, 0), await tokenAccount(mints[1], authority, 0)];
const wallets = [await tokenAccount(mints[0], user.address, 1n << 62n), await tokenAccount(mints[1], user.address, 1n << 62n)];

async function send(payer, ix) {
  const limit = { programAddress: BUDGET, accounts: [], data: new Uint8Array([2, ...le(1_400_000, 4)]) };
  const msg = k.pipe(
    k.createTransactionMessage({ version: 0 }),
    (m) => k.setTransactionMessageFeePayerSigner(payer, m),
    (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
    (m) => k.appendTransactionMessageInstructions([limit, ix], m),
  );
  const r = svm.sendTransaction(await k.signTransactionMessageWithSigners(msg));
  svm.expireBlockhash();
  if (r.meta) throw new Error(r.meta().logs().join(" | "));
  return Number(r.computeUnitsConsumed()) - 150; // the budget instruction's own units
}

function hash(data) {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < 1112; i++) {
    if (i >= 664 && (i - 664) % 14 < 4) continue; // owner words
    for (let b = 0; b < 8; b++) h = ((h ^ BigInt(data[i * 8 + b])) * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h;
}

await send(admin, {
  programAddress: program.address,
  accounts: [
    { address: admin.address, role: WS, signer: admin }, { address: state.address, role: WS, signer: state },
    { address: vaults[0], role: R }, { address: vaults[1], role: R }, { address: authority, role: R },
  ],
  data: new Uint8Array([0, ...le(v.spacing, 8), ...le(v.fee, 8), ...le(v.protocol, 8), ...le(v.fund, 8), v.feeOn, ...le(v.price, 16), bump]),
});
const swaps = [];
for (const x of v.actions) {
  const data = x.kind === 1
    ? [1, x.slot, ...le(x.lower, 8), ...le(x.upper, 8), ...le(x.size, 16), ...le(x.b0, 8), ...le(x.b1, 8)]
    : [4, x.flags, ...le(x.amount, 8), ...le(x.size, 16), ...le(x.b0, 8)];
  const before = wallets.map(balance);
  const units = await send(user, {
    programAddress: program.address,
    accounts: [
      { address: user.address, role: WS, signer: user }, { address: state.address, role: W },
      { address: wallets[0], role: W }, { address: wallets[1], role: W },
      { address: vaults[0], role: W }, { address: vaults[1], role: W },
      { address: TOKEN, role: R }, { address: authority, role: R },
    ],
    data: new Uint8Array(data),
  });
  if (x.kind !== 4) continue;
  const moved = wallets.map((w, i) => { const d = balance(w) - before[i]; return String(d < 0n ? -d : d); });
  swaps.push({ amounts: moved, hash: String(hash(read(state.address))), units });
}
writeFileSync(at("chain.json"), JSON.stringify(swaps, null, 1) + "\n");
console.log(`chain: ${swaps.length} swaps`);
