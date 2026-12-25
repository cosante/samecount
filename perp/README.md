# perp: the margin and funding maths of a perpetuals venue, in Blood

One core (`core/`) that runs natively (the bot), as an Arbitrum Stylus module and as a Solana program.
Blood 0.0.22 is **pre-alpha with known gaps in its ownership checker**. Nothing here is audited.
Local simulators only.

    sh perp/check.sh      # from : fetches upstream, builds everything, runs every test below

## What it does

- Cross margin: collateral with weights and size discounts, borrows, open orders, unrealised profit,
  initial, fill and maintenance requirement, the liquidation buffer.
- Funding: the hourly rate from two time-weighted prices, the cap when the venue would pay more than a
  third of its fee pool, what a position owes.
- Liquidation: the fee, the insurance cut, how much may be taken now, one partial liquidation (`plan`),
  and the two prices at which an account falls under maintenance (`liquidation_prices`).
- Oracle guards: not positive, too volatile, too uncertain, stale; which actions each state allows.
- **The agent mandate** (`core/mandate.blood`): a key that trades for you, checked in the same
  transaction: markets, expiry, a price band around the oracle, a notional limit per UTC day, a largest
  position, a collateral floor. A stolen key with its own counterparty can hand over at most
  `daily_limit * band / (1 - band)` a day against the oracle price, on any price path. At $5,000 a day
  and 0.5% that is **$25.13**. Each fill also takes `ceil((1-band)/band)` units (10^-6) of the limit,
  which pays for the unit its money is rounded by; without it, fills of a fraction of a unit beat the
  bound many times over. Its limits are in [ATTACKS.md](ATTACKS.md).
- **A venue** (`venue/`): one account as 28 words, with owner, agent and oracle keys, as a Stylus
  contract and a Solana program. Neither asks for the right to send value or call anything, so the
  compiler refuses a transfer or a call written into them.

Ported from [velocity-exchange/protocol-v2](https://github.com/velocity-exchange/protocol-v2) (Drift's
former public code, Apache-2.0), commit `13e8e9b`; see `NOTICE`. The mandate, `liquidation_prices` and
the venue are new here. Agent limits exist elsewhere (the Novation project gives an agent a risk
budget); no search was made for this exact bound, so no claim of being first.

## How it is proven

**Against upstream's own functions.** `oracle-rs/gen.py` cuts them out of upstream's source, text
unchanged apart from import and derive lines (two accessors added), and compiles them against small
types holding the fields they read. Same seeded random inputs on both sides; answers must be equal byte
for byte, and where one side refuses the other must too. Refusal reason codes are not compared.

| What | Cases | Differences |
|---|---|---|
| account margin, native (3 collateral and 4 perp positions) | 1,200,000 (about 895,000 answered, the rest refused by both) | 0 |
| funding, liquidation maths, oracle guards, size weights, native | 1,500,000 | 0 |
| all of the above through the Stylus module (mock host) | 120,000 | 0 |
| all of the above through the Solana program (litesvm) | 120,000 | 0 |

It found two faults in our port before reaching zero: a refusal where upstream answers for a negative
divergence limit, and for an open-ask of the smallest 64-bit integer.

`test/edge.mjs` repeats the comparison with words replaced by the constants the maths compares against
or copied from another field: 2,400,000 cases (seed 1), 0 differences. It found a third fault: a stable
feed's tripled staleness limit trapped where upstream saturates. It also catches a planted `<=` for `<`
at the 50-unit shortage, which the random cases miss.

The oracle is built with `overflow-checks = true`. Upstream's own release profile does not set it, and
with it off 1,619 of those 2,400,000 cases differ: in each, ours refuses where upstream's arithmetic
wraps (oracle guards, size weights, bankruptcy rate, absurd inputs).

**What upstream has no function for** (`core/liquidation_tests.blood`, seeds 0..49):
- Liquidation price: 10,000 random accounts. Healthy at the price found, not one unit beyond it; at 20
  further random prices each, healthy exactly between the two. A one-unit error planted in the search
  is caught.
- With open orders the divisions' rounding makes health flicker for a few price units (10^-6) at the
  crossing; 4 was the largest seen.
- Partial liquidation: 20,000 random accounts. Never takes more than is held, keeps the step size, and
  for a solvent account whose margin ratio exceeds the fees does not widen the shortage.

- `plan` as liquidate_perp does: nothing for an account that meets maintenance unless a liquidation is
  under way, and never more than the liquidator asked for, in whole steps (`core/plan_tests.blood`).

**The mandate, attacked** (`test/venue.mjs`): 29 refusal checks over both chains, then a thief who has
the agent key and picks the worst price the venue will take on every fill; what he got is read from the
stored account. Most given away in one day: $25.13 of a bound of $25.13 (99.9%) on each chain, at a
fixed and at a moving oracle price. At a fixed price, with no position above `max_position`, the account
ended no lower than `floor - band * max_position * markets`.

**Rights** (`test/rights.py`): a transfer and a call written into the Stylus contract and into the
Solana program are all refused by the compiler (`service_wiring`). The entry point is where rights are
granted: review it.

## Measurements

Solana compute units (litesvm 1.6, the whole program: read 1,792 bytes, compute, write 320), over the
answered cases of `test/chains.mjs`:

| | median | 99th percentile | largest |
|---|---|---|---|
| account margin, 7 positions | 26,277 | 45,821 | 65,369 |
| funding charge | 5,418 | 8,064 | 9,424 |
| funding rate and payment | 5,870 | 6,352 | 6,808 |
| liquidation maths | 4,908 | 7,279 | 9,000 |
| oracle guards | 5,241 | 5,303 | 5,345 |
| size weights | 7,820 | 15,482 | 17,590 |

One agent fill on the venue (margin computed before and after, mandate, state written): **17,028 CU**.

| Build (`tool/build.py`) | Bytes | After brotli |
|---|---|---|
| venue, Stylus | 27,729 | 11,098 |
| venue, Solana | 55,928 | |
| whole core behind the test probe, Stylus | 42,986 | 16,532 |
| whole core behind the test probe, Solana | 88,512 | |

No comparison with upstream's compute units was made, so nothing is claimed about speed against it.
Stylus gas and ink: unknown.

## What is missing

- The venue is a gate, not an exchange: no token custody (the deposit is a number the owner sets), no
  matching and no other side of a fill, so money is not conserved across accounts. Its oracle is a key,
  not a price feed. No funding crank, no third-party liquidation, no settling of profit (only the
  deposit can ever be withdrawn). On Stylus the first caller of `init`
  becomes the owner.
- The mandate does not bound the market moving on positions a thief leaves open (at most
  `max_position` per market), funding or liquidation fees on them, or a wrong oracle. The day is a UTC
  day: two days' limits can be spent around midnight.
- Not ported: isolated positions, high leverage mode, prediction markets, pools, LP shares, spot
  liquidation, the bankruptcy procedure (only its funding-rate formula), the AMM and its price averages.
- `plan` is our composition of ported functions; upstream's `liquidate_perp` was not run against it. It
  cancels no orders and applies no oracle guard.
- The margin differential replaces upstream's account loaders, fuel points and the market's open-profit
  total (an input here). Inputs are random, not taken from a live venue.
- No Stylus node, activation or `cargo stylus check`; no Solana validator. Calldata is not Ethereum ABI.
- Blood has no 128-bit type: `core/wide.blood` supplies one with the range checks of Rust's types.
