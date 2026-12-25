# What still works against the pool

Found by a second pass on 25 December 2026, worst first. Local simulators only. What was repaired is at
the end.

## 1. Thirty-two units close the pool to new liquidity (not repaired)
Anyone opens 32 positions of liquidity 1, each on two ticks of its own, above the price. All 32 slots
and all 64 ticks of the list are then taken. Run against `native/`: the 32 positions cost 32 base units
of token 0 and nothing of token 1; after that an honest `open` in slot 0 answers 215 (SlotTaken) and
slot 32 answers 213 (NoPosition). Only the attacker can free them. Existing owners can still add,
remove and collect, and swaps go on.

Reproduce: spacing 60, price at tick 0, for `slot` in 0..32: `open(slot, (100+slot)*60,
(200+slot)*60, liquidity 1)`. It needs a smallest position worth something (or rent paid per position)
and ticks and positions in accounts of their own. A minimum alone only raises the price of the attack.

## 2. The creator of a pool chooses everything (not repaired)
- Solana: anyone creates a pool with any fee up to 999,999 millionths and any mints. A mint with a
  freeze authority can freeze the vault. Whoever joins must read the pool's account and both mints.
- Stylus: one contract is one pool and the first `create` sets price, fees and tokens. Deploy and
  create are two transactions, so a stranger can create first (the deployer can only deploy again).
  A hostile or upgradeable token takes what it likes from a pool that holds it.

## 3. Tokens that change balances by themselves (not repaired)
The pool counts the amount it asked for, not what arrived. With a token that takes a fee on transfer,
or one that shrinks balances, the count is higher than the vault and the last to leave is not paid.
Possible on Stylus with any such ERC-20; the Solana side takes only the old SPL token program, which
has neither.

## 4. Fees of the protocol and the fund can never be taken out (not repaired)
There is no instruction for it. They are counted and stay in the vaults for good.

## 5. A crowded tick list makes swaps dear (not measured to the end)
A swap over 12 initialised ticks used 117,318 compute units, about 8,000 per tick. From that, a swap
over more than about 20 ticks passes Solana's default budget of 200,000, and whoever fills the list (1)
decides how many there are: clients must ask for a higher budget. 64 ticks in one swap was not run on
chain (`oracle/tests/pool.rs`, `a_full_pool`, runs a full list natively). Stylus gas: not measured at all.

## 6. No deadline on Stylus
A swap carries a bound on the amount and no expiry.

## Where the proofs are weaker than they look
- Removing `require_owner(state)` or the check of the authority's address leaves the tests green: the
  runtime and the token program refuse the same attacks, so no test can tell. Read them by eye.
- The guard "the vault does not hold that much" is never reached by the tests; removing it leaves them
  green. It is the last line if the maths is ever wrong.
- Refusal numbers are not compared with Raydium's: only that both refuse.
- `sbf/raydium.mjs` was run with the `raydium_clmm.so` already in `out/`; this pass did not rebuild it.
- Raydium's harness cannot hold ticks at the ends of the price range (bitmap extension), so the check
  for partial fills there is tested on our pool alone.

## Repaired in this pass (each with a test that failed before)
1. A swap could take the input and give nothing (a dust amount all eaten by the fee). Raydium's
   instruction refuses it; ours did not. 211,215 of the random actions of the pool test are such calls.
2. Without a price limit an exact-output swap could stop at the end of the price range and give less
   than asked. Raydium's instruction refuses it. Both checks are now `exact_swap` (217, 218), used by
   the chain programs and the native library; `swap` stays Raydium's `swap_internal`.
3. Stylus: a pool could be made on an address without code, to which every transfer "succeeds", or on
   one token twice. Now 303.
4. Native library: a trap returned 0, which this ABI called success, so a bot would read a failed call
   as done and keep half-written words. Success is now 1, and tick words out of range are refused (210)
   instead of trapping.
5. The Solana attack tests passed with the check of the vaults' addresses removed (a deposit into the
   attacker's own account, credited by the pool), and with the check of the two mints removed; the
   Stylus ones passed with the refusal of sent ether removed. Tests added for all three.

No difference from Raydium's maths was found, also with other seeds and more cases:
`CLMM_SEED=5000000 CLMM_CASES=10000000 CLMM_SEQUENCES=60000 CLMM_ACTIONS=200 oracle/run.sh`
(10,000,000 `compute_swap` cases; 60,000 pools, 3,607,474 swaps equal).
