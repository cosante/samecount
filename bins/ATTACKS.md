# Open problems, worst first

Found on 25 December 2026. All numbers are from litesvm, the mock Stylus host or the BigInt reference.
Nothing here ran on a validator or a Stylus node.

## 1. Stylus: whoever calls `initialise` first owns the pool's settings

No access control (`stylus/program.blood`, `initialise`). Between activation and the deployer's call
anybody can set the two tokens (any two contracts) and the starting price. The deployer's own call then
reverts with 301; a provider who does not check the settings deposits into the attacker's pool.
Reproduce: `test/attacks.mjs`, "it is initialised once", with the order of the two callers swapped.
Way out: deploy and initialise in one transaction through a factory, or bake the deployer's address in.
Solana is not affected: the pool account signs its own opening.

## 2. Stylus: 18-decimal tokens do not fit

Amounts are u64 and a bin is now capped at 2^63 raw units: 9.2 tokens of an 18-decimal ERC-20 per bin.
Most ERC-20 tokens have 18 decimals. Nothing is lost (deposits are refused with 205), the pool is just
unusable for them. Needs wider amounts or per-token scaling in the core. SPL supply is u64, so Solana
is not affected.

## 3. A deposit has no least-shares bound

`add` checks only the range of the active bin. A front-runner can swap inside the active bin, without
moving it, so that a balanced deposit becomes one-sided and pays the composition fee to the providers
already there (mostly the front-runner). The loss is at most the fee rate (10% cap) on the converted
part. Measured with `test/reference.mjs` (step 25, base factor 5000, no volatility): 1,000,000 X and
1,000,000 Y are worth 1,999,997 right after a quiet deposit and 1,998,749 after a front-run swap of
999,000,000 Y. Way out: a `min_shares` or `max_fee` argument.

## 4. Dust moves the price through empty bins and raises the next fee

With liquidity only 16 bins below, selling 3 units of X moved the active bin by -16 and left a fee rate
of 7,650,000 (0.765%, from 0.125%) for the next trader. A swap every few seconds also keeps the
volatility reference from resetting. Both follow from the Liquidity Book rules the core implements.

## 5. Sums across bins can exceed u64

A swap or a full-range withdrawal whose total over several bins passes u64 is refused (205). A smaller
swap, or removing fewer bins at once, works. Only reachable with amounts above 2^63.

## 6. What the proofs do not cover

- The mock Stylus host is not the EVM: before this round it answered "failed" for a call to an address
  without code, where the chain answers success. That hid a real hole (see below).
- `measure.mjs` costs are for one price near 1. At prices far from 1, opening a pool took up to 148,209
  compute units and a 31-bin swap up to 115,307 (all under 200,000; measured before the bin cap).
- The model checker uses 3 bins and small amounts, so it cannot see any u64 limit.

## Fixed in this round (each has a test that was red before)

- Stylus: a pool could be initialised with a token address without code. `transferFrom` on it
  "succeeds", so a provider could book shares against nothing and withdraw real tokens if the token
  appeared at that address later. Now refused with 306.
- Stylus: one provider could leave a bin's X reserve just under u64 (with 1,000 units of Y in it), and
  every X-for-Y swap larger than those 1,000 units then failed with 205 until the provider left. A bin
  is now capped at 2^63.
- Tests: 16 checks of the programs could be deleted with `attacks.mjs` staying green (position bound to
  pool, pool and position owner, vault delegate and state, pool signature, authority address, position
  reopening, withdrawal minimum, owner signature on a withdrawal (without it anybody empties any
  position), position signature, lock during add and during remove, payable, false return, equal
  tokens). Each has its own attack now.
