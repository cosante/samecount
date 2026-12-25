# bins: a price-bin pool in Blood

A pool of two tokens whose liquidity sits in price bins: the price is constant inside a bin, one bin is
active, the fee rises with volatility, and liquidity goes in as Spot, Curve or Bid-Ask. One core
(`core/`) runs as a Solana program (`sol/`), an Arbitrum Stylus module (`stylus/`) and a native
program for the bot (`native/`), so `quote` gives a bot the number the chain will give it for the same
pool state and time (the fee depends on the time).

Blood 0.0.22 is pre-alpha with known gaps in its ownership checker. Nothing here is audited. It has run
only in litesvm and a mock Stylus host. Test networks only, no real money. Known open problems, worst
first: `ATTACKS.md`.

    sh bins/check.sh        # from : build, model check, differential test, attacks, costs

## Where each formula comes from

Documents (read 25 December 2026; formulas only, no code of either project was read or copied):

- **LB**: Trader Joe, "Liquidity Book" whitepaper,
  https://github.com/lfj-gg/LB-Whitepaper (the PDF in that repository).
- **DLMM**: Meteora, "DLMM Formulas", https://docs.meteora.ag/core-products/dlmm/formulas.md, and
  "DLMM Strategies and Use Cases", .../dlmm/strategies-and-use-cases.md.

| Rule | Source | Ours differs |
|---|---|---|
| P_i = (1 + bin_step/10000)^i, Q64.64, ids offset by 2^23 | LB 3.2; DLMM "Bin Price" | a pool's prices are the first bin's price times the ratio, bin by bin, rounded down |
| L = P·x + y; swaps inside a bin at P; out rounded down, in rounded up | LB 2.2, 4.2; DLMM "Bin Liquidity", "Swap Amounts" | |
| base fee = base_factor · bin_step · 10 (1e-9) | DLMM "Base Fee"; LB 4.3.1 | power factor left out |
| variable fee = ceil(A · (va·bin_step)^2 / 1e11), total capped at 10% | DLMM "Variable Fee", "Total Trading Fee"; LB 4.3.2 | |
| va = min(vr + \|ir − id\|·10000, max); filter and decay periods | LB 4.3.3 (eq. 4.11–4.13); DLMM time table | |
| fee inside an amount, or on top of it | DLMM "Fee Amounts" | the fee stays in the bin and compounds into its shares |
| shares = floor(L_in · supply / L_bin); withdrawal pro rata, floored | DLMM "Liquidity Shares", "Withdrawal Amounts"; LB 3.3 | counted in whole Y units; 1000 shares of a first deposit are locked (Uniswap v2 whitepaper 3.4). DLMM instead asks 2^64 (Q64.64) per position and bin |
| after a deposit a bin is worth at most 2^63 units of Y and 2^63 of X | ours: reserves are u64 | without it a filled bin refused every large swap through it |
| composition fee on an unbalanced deposit into the active bin | LB 4.4; DLMM "Composition Fee" | we charge delta·f/(1−f), the swap's own fee, not delta·f·(1+f) |
| Spot, Curve, Bid-Ask | names and descriptions: DLMM strategies | no document gives weights: 1, r+1−d, d+1 are ours |

## How it is proven

**Model checking** (`model/model_tests.blood`, `pkg/verify`): the real core on 3 bins, 2 owners, fixed
amounts; every order of add, remove, swap and waiting, to the depth shown. Checked: money is conserved
in X and in Y; a bin's supply is the owners' shares plus the locked ones; bins above the active one hold
only X and below only Y; no bin's value per share falls; adding and taking out at once is never a cheaper
swap than a swap (within 2 units of each token); `quote` equals the swap that follows; an owner who
trades against passive liquidity and ends with no shares never ends ahead.

| Run | Result | States | Steps |
|---|---|---|---|
| two owners, fees, depth 5 | proved | 2,318,394 | 3,752,236 |
| two owners, no fees (rounding only), depth 5 | proved | 1,245,138 | 2,460,970 |
| one owner against passive liquidity, depth 7 | proved | 4,880,487 | 7,680,781 |
| mutant: composition fee removed | violated: `add(actor 1, bin 1, x)` | | |
| mutant: no fee, swap pays 1 unit too much | violated: `swap(actor 1, x for y, 700)` | | |

"Proved" means every state reachable within that depth and with those amounts, not every pool.
72 s wall, 2.6 GB peak memory: `/usr/bin/time -l python3 bins/model/run.py --dev --show-output --engine native --timeout 900 -k bins_model`.

**Differential test** (`test/diff.mjs`): random instructions, valid and invalid, through a BigInt
reference written from the same documents and through the three builds. After every instruction the
refusal code, the results, active bin, volatility, all 32 bins and the caller's shares are equal; on both
chains the pool's token balances equal the sum of the bins.

| Build | Instructions | Done | Refused (same code as the reference) | Differences |
|---|---|---|---|---|
| native | 900,000 | 619,996 | 280,004 | 0 |
| Stylus (mock host) | 120,000 | 91,016 | 28,984 | 0 |
| Solana (litesvm, SPL Token) | 12,000 | 8,895 | 3,105 | 0 |

`node bins/test/diff.mjs 3000 400 40 300` (91 to 131 s on this Mac). The reference was changed by one unit once, on
purpose, and the test failed at instruction 8 of the first sequence.

**Attacks** (`test/attacks.mjs`, 36 checks):

| Threat | What stops it |
|---|---|
| removing another owner's shares | position holds pool and owner (107); Stylus keys shares by caller (206) |
| swapping or withdrawing without a signature; opening another's position account | signer checks (105) |
| own token account in place of a vault; a fake token program | stored vault keys (102, 109); token program key (110) |
| a pool whose creator can still close or empty a vault | vault must belong to the pool's address, with no delegate and no close authority (107, 109) |
| two vaults of one mint; opening a pool twice | mint compare (109); tag (113) |
| a token that calls back during a transfer (Stylus) | lock in storage, state written before the transfers (302) |
| a failing transfer | the whole call reverts (304) |
| a bad price for the trader or provider | least output (207), accepted range of the active bin |
| a function that should only read, writing | does not compile: `load` declares `sol.Reads` alone |
| share-price inflation by the first provider | 1000 locked shares |
| opening somebody else's pool account; a wallet posing as the vaults' authority | pool signs (105); program address check (109) |
| a vault with a delegate or frozen (forged data) | vault check (109) |
| a position of another pool; a pool or position owned by another program | stored pool key (109); owner check (107) |
| reopening a position to take it over | tag (113) |
| a token address without code, from which every transfer seems to succeed (Stylus) | code size check at initialise (306) |
| a token that answers false; ether sent along; one token twice (Stylus) | 304, 305, 303 |
| filling a bin close to u64 so that swaps through it overflow | bin value cap (205) |

On 25 December each of these checks was removed in a copy and the test went red, with one exception:
the position tag, which the stored pool key already covers. The model checker does not see a fee
rounded down by one unit (inside its 2 unit allowance); the differential test does.

## Costs

`node bins/test/measure.mjs`. Bin step 25, 32 bins, two classic SPL tokens. Compute units include the
token transfers; the default limit is 200,000, and all of these stay under it. Storage counts are calls of
the host functions on the mock, not gas; Stylus ink and gas are **not measured**.

| Instruction | Solana compute units | Bins crossed | Stylus storage reads | writes |
|---|---|---|---|---|
| open a pool (32 prices) | 77,159 | | | |
| add, 1 bin (active) | 12,967 | | 11 | 6 |
| add, 9 bins | 29,038 | | 20 | 22 |
| add, 32 bins | 81,200 | | 51 | 68 |
| swap inside one bin | 11,941 | 0 | 42 | 36 |
| swap | 20,670 | 3 | 42 | 36 |
| swap | 62,173 | 18 | 42 | 36 |
| remove, 1 bin | 10,013 | | 43 | 37 |
| remove, 32 bins | 33,468 | | 74 | 68 |

| Build | Bytes | After brotli (11) |
|---|---|---|
| Solana program | 60,648 | 14,237 |
| Stylus module | 30,455 | 10,537 (passes `tool/stylus_check.py`) |
| native replay program | 168,051 | 49,999 |

No comparison with a Rust implementation was made, so nothing is claimed about speed.

## Using it

A bot adds `bins` and `num` as path dependencies, fills a `bins.Pool` from the pool account and calls
`bins.quote(pool, x_for_y, amount, now)`. `native/main.blood` is an example that replays instructions
from stdin. Instruction and calldata layouts are at the top of `sol/program.blood` and
`stylus/program.blood`.

## Missing

- No run on a validator or a Stylus node; no `cargo stylus check`, activation, ink or gas figure.
- Amounts are u64. For an ERC-20 with 18 decimals a bin holds at most 9.2 tokens: unusable for those.
- Stylus `initialise` has no access control: whoever calls it first sets tokens and price.
- A pool is a fixed window of 32 bins. No bin arrays, no moving the window: a price that reaches the edge
  stops there with a partial fill.
- No protocol fee, no separate fee claim (fees compound), no rewards, no limit orders, no closing of
  pools or positions.
- Solana: classic SPL Token only, not Token-2022. No program-derived position addresses.
- Stylus: own little-endian calldata, not the Solidity ABI; no events; tokens that take a fee on
  transfer or rebase would break the accounting.
  A swap writes every bin that has shares, changed or not. Each share count takes a storage slot of its own.
- The model checker does not cover the shapes or a 32-bin pool; only the differential test does.
- The reference and the core were written by the same author from the same documents: a misreading
  would be in both.
