# clmm: Raydium's concentrated-liquidity pool, written in Blood

One pool, written once (`core/`), used three ways: a C library for a bot (`native/`), a Solana program
(`sbf/`) and an Arbitrum Stylus module (`stylus/`). Its answers are Raydium's to the unit, checked
against Raydium's own code.

Blood is pre-alpha (0.0.25) with known gaps in its ownership checker. Nothing here is audited. Local
simulators only; no real money.

## What it does
- tick to square-root price and back, price moves from amounts, amounts from liquidity
- swap step and swap loop (exact input or output, price limit, crossing ticks, fee taken from the input or
  from one chosen token, protocol and fund shares); the chain programs add the two checks Raydium's swap
  instruction makes (both amounts move; no partial fill without a price limit)
- fee growth per unit of liquidity, open, add, remove, collect

The whole pool asks for one right, `needs { clmm.Store }`: read and write its own words. It cannot
move money, call a program or see who is asking, and the compiler holds it to that. Transfers happen in
the two chain files, only for the amounts the pool returned.

The pool is one array of 64-bit words (1,112 of them; 64 ticks, 32 positions), the same layout in
memory, in a Solana account and in Stylus storage, which is why one hash can compare all three.

## How it is proven
`./prove.sh` runs all of it (about 700 MB of disk while it runs). Numbers of the run of 25 December 2026:

| What | Result |
|---|---|
| Every tick from MIN-2 to MAX+2, and the tick of every price, price-1, price+1 (`oracle/tests/math.rs`) | 3,549,089 equal answers, 7 refused by both |
| `compute_swap`, 2,000,000 random and edge inputs | 1,609,995 equal answers, 390,005 refused by both |
| Tick at any price, 1,000,000 inputs | 872,717 equal, 127,283 refused by both |
| Token amounts (3 functions), next price (2), liquidity and signed amounts (2): 600,000 / 600,000 / 500,000 inputs | 1,471,165 / 634,843 / 621,703 equal, the rest refused by both |
| 20,000 pools, up to 120 actions each (`oracle/tests/pool.rs`), price, tick, liquidity, fee growth, protocol and fund fees, every tick and position compared after every action | 449,485 opens, 107,727 adds, 94,777 removes or collects, 697,915 swaps equal (606,922 initialised ticks crossed, 45 in one swap at most); 823,003 actions refused by both (211,215 of them swaps that would give nothing); no difference. One more test fills all 32 slots and 64 ticks |
| Property tests with shrinking, 20,000 sequences each (`oracle/tests/invariants.rs`) | nothing comes out that did not go in; the pool is never short; every position can leave; fees paid to providers are at most the fees charged, and short of them by less than one unit per swap step and settlement; a swap there and back never gains. Five more tests in the same file pin refusals (no trap, no partial fill, no swap for nothing) |
| 514 actions replayed on the Solana program in litesvm with the SPL token program (`sbf/test.mjs`) | pool words and both wallet balances equal after every action; 26 refusals with the same number; 17 attacks refused |
| The same 514 on the Stylus module on a mock host (`stylus/test.mjs`) | the same; 11 attacks refused |
| The same ladder of 10 swaps on Raydium's own program in litesvm (`sbf/raydium.mjs`) | Raydium's program moved exactly the same amounts |

"Refused by both" means Raydium's code returns an error or panics and ours returns a refusal; the two
kinds of refusal are not matched against each other.

A check of the check: rounding one fee down instead of up made `compute_swap` and the pool sequences fail.

In the comparisons, Raydium's math, `swap_internal`, ticks, `modify_position` and position accounting run
unchanged. The account handling around them (`oracle/src/ray.rs`) is ours, written after
`open_position.rs` and `decrease_liquidity.rs`.

## Measurements
Compute units of a whole instruction (budget instruction taken off), SPL transfers included, Blood 0.0.25
(28 December 2026; Raydium's column below was measured on 25 December):

| Instruction | runs | min | median | max |
|---|---|---|---|---|
| create | 4 | 7,288 | 7,288 | 7,288 |
| open | 66 | 11,283 | 19,378 | 37,820 |
| add | 38 | 13,471 | 17,734 | 19,545 |
| remove or collect | 42 | 7,901 | 17,719 | 34,295 |
| swap | 342 | 18,796 | 22,728 | 118,010 |

The same swaps, same pool state, on both programs:

| Initialised ticks crossed | Raydium's program | Blood pool |
|---|---|---|
| 2 | 41,680 / 49,060 | 28,458 / 34,987 |
| 3 | 55,071 / 56,762 | 41,346 / 43,334 |
| 5 | 70,556 / 72,169 | 57,852 / 59,767 |
| 9 | 101,218 / 102,509 | 91,948 / 92,933 |
| 12 | 124,008 / 125,361 | 116,566 / 118,010 |

This is not a like-for-like race. Raydium's program also checks Anchor accounts, writes a price oracle,
emits events and carries dynamic fees, limit orders and rewards; ours does none of that. The gap shrinks
as ticks are crossed (13,200 to 14,100 units at 2 ticks, 7,300 to 7,400 at 12), so per tick ours costs more.

| Size | bytes |
|---|---|
| `sbf.so` | 78,656 |
| Raydium's `raydium_clmm.so` (all its features) | 1,282,520 |
| `stylus.wasm` | 39,635; 12,809 after brotli (Stylus' limit is 24,576) |

Raydium's program was built from commit 7eb1844 with `cargo-build-sbf --tools-version v1.57`; prove.sh
runs the comparison when `RAYDIUM_SO` points at it.

## What is missing
- Raydium's limit orders, dynamic fee, rewards, token-2022, price oracle and position NFTs.
- Raydium keeps ticks in arrays found by a bitmap and has no limit on them; here one pool account holds
  64 initialised ticks and 32 positions. This is the main thing between this and a real pool.
- No instruction to take out protocol and fund fees (they are counted and stay in the vaults).
- Anyone may create a pool with any fees; there is no shared fee configuration or admin.
- Solana: litesvm only, no validator. Stylus: a mock host; no `cargo stylus check`, Nitro node,
  activation or ink figure. Storage use on Stylus is not optimised (a slot is loaded for every word).
- Stylus calldata is not the EVM ABI. One contract is one pool, and whoever calls create first sets it,
  tokens included: deploy and create are not one step.
- Nothing stops one user from filling the 32 positions or 64 ticks with dust and blocking others.
- Tokens that take a fee on transfer or change balances by themselves break the pool's own count.
- The C library answers 1 when done, the refusal's number, or 0 after a trap. It has no friendlier wrapper for a bot yet; no bot was built.
- No security review or audit.

## Attacks
ATTACKS.md lists what still works against the pool, worst first. Read it before any use: 32 base units
are enough to close a pool to new liquidity.

## Files
`core/` the pool; `sbf/`, `stylus/` chain programs and their replays; `native/` C ABI;
`oracle/` the Rust comparison with Raydium's crate. Compiler notes: BLOOD-BUGS.md.
Licences: THIRD_PARTY_NOTICES.md.
