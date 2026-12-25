// Compute units of one mul_div on Solana, by size of the operands. node num/test/cost.mjs
import { LiteSVM } from "litesvm";
import * as k from "@solana/kit";
const svm = new LiteSVM();
const payer = await k.generateKeyPairSigner(), program = await k.generateKeyPairSigner(); // throw-away keys
svm.addProgramFromFile(program.address, new URL("../probe/cost_sbf/out/cost_sbf.so", import.meta.url).pathname);
svm.airdrop(payer.address, k.lamports(1_000_000_000n));
const M = 0xffffffffffffffffn;
async function units(a, b, d, wide) {
  const data = Buffer.alloc(32);
  [a, b, d, wide].forEach((v, i) => data.writeBigUInt64LE(v, i * 8));
  const msg = k.pipe(
    k.createTransactionMessage({ version: 0 }),
    (m) => k.setTransactionMessageFeePayerSigner(payer, m),
    (m) => svm.setTransactionMessageLifetimeUsingLatestBlockhash(m),
    (m) => k.appendTransactionMessageInstructions([{ programAddress: program.address, data: new Uint8Array(data) }], m),
  );
  const r = svm.sendTransaction(await k.signTransactionMessageWithSigners(msg));
  svm.expireBlockhash();
  const meta = r.meta ? r.meta() : r;
  return Number(meta.computeUnitsConsumed());
}
console.log("compute units, whole program (entry, one mul_div, exit)");
console.log("  divide by zero (product, then refused):", await units(1n, 1n, 0n, 0n));
console.log("  64 x 64 / 64 bit:  ", await units(123456789012345n, 987654321098765n, 1_000_000_007n, 0n));
console.log("  u64::MAX operands: ", await units(M, M, M - 1n, 0n));
console.log("  192 x 128 / 128 bit:", await units(M, M, M - 1n, M - 2n));
