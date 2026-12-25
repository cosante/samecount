# maker: a paper-trading market maker in Blood

Quotes SOL/USDC into the two pools of this repository, `clmm/` and `bins/`, from the public trade
prints of Binance, Bybit and OKX. The simulated venue is the pool code itself: the same Blood source
the chain programs are built from, on memory instead of an account. No key, no network call, no order
ever leaves the program. It is research code: Blood is pre-alpha with known gaps in its ownership
checker, nothing here is audited, and the results below are a model, not a track record.

## Start

```sh
cd samecount
python3 -I maker/data/fetch.py 2026-12-10 2026-12-23   # public files, about 48 MB converted
python3 tool/build.py maker --for native
cd maker
./out/maker run    data/sol-2026-12-23.bin out/day.mkj 2 clmm   # one day, writes a journal
./out/maker replay out/day.mkj                                  # same decisions, byte for byte
./out/maker bench  data/sol-2026-12-10.bin                      # price to quote, nanoseconds
./runs.sh        # the walk-forward tables, about 40 minutes
./test.sh        # 15 tests
./refusal.sh     # the compiler refusing a clock read inside the decision
```

`data/SHA256SUMS` holds the hashes of the 14 day files the numbers below came from.
After `fetch.py`, `data/raw/` can be deleted.

## What happens each second

price records -> fair price -> risk officer -> quote -> order to the pool -> traders hit it -> journal

- **Fair price** (`market.blood`): median of the venues that traded in the last 15 s.
- **Risk officer** (`engine.blood`): pulls both ranges when fewer than two venues are fresh, when they
  disagree by over 0.3 %, when time jumps (30 s pause), or when one-second volatility passes 0.2 %.
  Stops for good when the clock runs backwards, or when the result falls $100 (1 % of capital) behind
  holding the coins or behind its own best point.
- **Quoting** (`engine.blood`), distances from the fair price, inventory-aware:
  - `fixed`: constant half spread (baseline).
  - `avellaneda-stoikov`: Avellaneda and Stoikov, "High-frequency trading in a limit order book",
    Quantitative Finance 8(3), 2008.
  - `glft`: Gueant, Lehalle, Fernandez-Tapia, "Dealing with the inventory risk", Mathematics and
    Financial Economics 7, 2013 (closed-form approximation), fill intensity fitted to the first 3 days.
  - `glft+floor`: a rule of ours, a half spread never below some standard deviations of the move during
    our latency. Motivated by loss-versus-rebalancing (Milionis, Moallemi, Roughgarden, Zhang, 2022);
    it is not their formula.
  - `passive-wide`: one +-5 % range with all the money (baseline).
- **Placement** (`venue_clmm.blood`, `venue_bins.blood`): ranges of ticks in the CLMM (1 bp ticks),
  runs of 10 bp bins in the bin pool, never across the pool price.

## Rights and replay

`decide` has no `needs` row, so the compiler does not let it read a clock, a file, the network or a
random number (`refusal.sh` puts a clock read in and shows the refusal, `service_wiring`). Everything
it decides therefore follows from the settings and the observations, and both are in the journal:
`replay` recomputes every decision and compares the bytes. The journal holds observations and
decisions, not the pool's internal state.

`decide` carries a contract, `ensures { d => d.reason == OK || d.quote == NO_QUOTE }`, checked on
every call. The whole program asks for files, arguments and output only, not for the network.

## How it is proven

| What | How | Result |
|---|---|---|
| Stopped means nothing quoted | `pkg/verify` model check over the engine's own state: 8 market and clock events per step, depth 7 (`./test.sh -k "model check" --show-output`) | 84,352 states, 175,424 steps, no violation. Bounded, not a proof for longer sequences |
| The check can fail | the officer's "stopped stays stopped" line removed by hand | violation found after 1 step |
| Decision cannot read a clock | `./refusal.sh` | build refused |
| Pool never short, our ranges worth what we said | 600 s of random trading on each venue, seeds 0..15 (`./test.sh --seeds 0:16 -k venue`) | 16/16 on both |
| Replay, and tampering is found | 600 s on each venue, one bit flipped in one decision | 0 differ; after the flip exactly that entry differs |
| Replay on real data | `run` then `replay`, 23 December, both venues | 86,400 of 86,400 identical |
| Walk-forward repeats | `clmm-base` and `bins-base` rerun after a rebuild | output files identical |
| Officer's reasons, skew, ln/exp/sqrt | unit tests | pass (15 tests in all) |

## Price to quote

From the 40-byte price record to the finished quote, on an Apple M3, load average about 3,
`maker bench`, two days (10 and 18 December), nanoseconds. "new ranges" includes turning both prices
into ticks and both sizes into liquidity with `clmm/`'s maths, what a transaction would carry. It does
not include receiving or parsing a venue's message, signing or sending. The timer steps in 42 ns.

| Strategy | every second p50 / p99 | new ranges p50 / p99 |
|---|---|---|
| fixed | 125 / 3,417 to 4,417 | 3,333 to 4,209 / 3,750 to 4,917 |
| avellaneda-stoikov | 167 / 3,458 to 3,875 | 3,333 to 3,750 / 3,667 to 4,125 |
| glft | 250 to 291 / 3,542 to 3,916 | 3,458 to 3,791 / 3,833 to 4,209 |
| glft+floor | 250 to 292 / 3,583 to 4,000 | 3,458 to 3,833 / 3,792 to 4,167 |
| passive-wide | 83 / 126 | 3,583 to 3,875 / 4,083 to 4,417 (only 10 and 18 samples) |

The largest single sample of the two days was 31.7 microseconds.

## Backtest

14 days of SOL, 10 to 23 December 2026. Settings are chosen on three days and traded on the fourth,
moving a day at a time, so 11 days are out of sample (13 to 23 December). Every day restarts with
$10,000, half in SOL. "vs hold" is the end value minus holding the starting coins, after costs; it
includes pool fees. "price" is vs hold minus fees plus costs: what inventory and being picked off did.

The world, all of it assumed: our orders land 1 s after the price they used; a transaction costs
$0.002; the pool charges 0.04 %; arbitrageurs move the pool to the fair price's fee edge every second;
other takers send `share` of the venues' real taker volume of that second, while the pool is within
0.09 % of fair; everyone else's liquidity is $2,000,000 over +-10 %.

### Base world (share 2 %)

| CLMM | vs hold | fees | tx cost | price | days up of 11 | days stopped | training showed, per day |
|---|---|---|---|---|---|---|---|
| fixed | 68.72 | 336.29 | 91.37 | -176.20 | 6 | 5 | 34.29 |
| avellaneda-stoikov | 11.10 | 2,087.29 | 175.12 | -1,901.07 | 7 | 7 | 60.03 |
| glft | **-237.82** | 1,627.06 | 206.26 | -1,658.62 | 6 | 7 | 49.85 |
| glft+floor | **-135.52** | 317.91 | 93.85 | -359.58 | 6 | 8 | 52.74 |
| passive-wide | 84.53 | 587.00 | 1.17 | -501.30 | 7 | 2 | 11.69 |

| Bins | vs hold | fees | tx cost | price | days up of 11 | days stopped | training showed, per day |
|---|---|---|---|---|---|---|---|
| fixed | 510.41 | 734.44 | 34.20 | -189.83 | 8 | 4 | 84.83 |
| avellaneda-stoikov | 843.98 | 908.82 | 35.97 | -28.87 | 9 | 4 | 91.18 |
| glft | 776.71 | 878.67 | 35.16 | -66.80 | 9 | 4 | 86.94 |
| glft+floor | 252.13 | 513.40 | 128.03 | -133.24 | 6 | 7 | 62.69 |
| passive-wide | **-114.75** | 799.72 | 0.95 | -913.52 | 5 | 7 | -2.95 |

### The same, with one assumption changed (vs hold, dollars over 11 days)

| | CLMM share 0 | CLMM share 0.5 % | CLMM latency 3 s | Bins share 0 | Bins share 0.5 % | Bins latency 3 s |
|---|---|---|---|---|---|---|
| fixed | -173.12 | -163.68 | 40.21 | -12.28 | -50.94 | 238.95 |
| avellaneda-stoikov | -952.59 | -464.78 | -136.62 | -347.51 | 1.87 | 412.81 |
| glft | -403.97 | -426.34 | -154.73 | -197.11 | 93.21 | 199.38 |
| glft+floor | -149.45 | -151.75 | -378.41 | -184.88 | -120.45 | 29.73 |
| passive-wide | -81.33 | -39.01 | 84.48 | -415.86 | -321.28 | -117.89 |

### What this says

- **Against arbitrageurs alone, every strategy on both venues loses.** Any profit above is paid by the
  assumed takers. With a quarter of the base share, nearly everything still loses.
- **On the CLMM no quoting model is shown to work.** In the base world the formulas earn large fees
  and give more back in price; fixed, Avellaneda-Stoikov and passive end slightly up, too little over 11
  days to tell from zero.
- **Training flatters.** On the CLMM the chosen settings showed $12 to $60 a day in training; out of
  sample they made between -$22 and +$8 a day.
- **The bin pool's gains should not be read as money.** A bin trades at one price, so a taker buying
  and selling in the same second pays two fees with no price impact, and arbitrageurs only move when
  fair crosses a 10 bp step. The model sends both sides every second. A real router has other places to
  go. This has not been checked against real DLMM fills.
- The loss limit stops many days. It is part of the strategy and is included in the numbers.

One change was made after seeing a first run: that run (5 s staleness limit, and a stand-in pool of
ours before `clmm/` existed) ended fixed 19.42, avellaneda-stoikov -84.66, glft -288.71, glft+floor
-30.77, passive -34.00. It showed 5 % of seconds as stale because these venues often print no SOL
trade for several seconds, so the limit became 15 s (0.08 % stale) and the pool became `clmm/`. The
grids were not tuned on results.

Output of every run, day by day with the chosen settings: `results/*.txt`.

## Missing

- No live feed: it reads recorded files. No HTTP or WebSocket client, no signing, no transaction
  building. Paper only, on purpose.
- The bot's pool arithmetic is the same source as the chain programs, but this folder does not replay
  the bot's operations against the built Solana or Stylus program. See `clmm/` and `bins/` for what
  they check there.
- Fair price is last trades, not order books, so no micro-price and no queue position. No forecast of
  drift, no hedge on another venue.
- One-second steps; a Solana slot is 0.4 s. No priority-fee auction, no failed transactions, no
  other market maker reacting to us, no sandwiching.
- The bin venue reopens the pool when the price nears the edge of its 32 bins, which a real pool does
  not; its variable fee is off.
- 14 days of one pair is a small sample. No confidence intervals.
- `tool/build.py` cannot build a manifest with `test_deps`, so `test.sh` stages the tests itself.

No third-party code is in this folder; `clmm/` carries Raydium's licence.
