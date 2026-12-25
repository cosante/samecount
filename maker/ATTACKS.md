# Attacks on maker/

A second review pass, 25 December 2026. The bot is paper only: no key, no
network, no order leaves it, so nothing here steals money today. What is listed is what would mislead a
reader of its numbers, or what would cost money if the decision code were wired to a real venue.
Commands run from `maker/`.

## Open, worst first

1. **The compiler does not keep a clock out of the decision.** In Blood 0.0.22 `std.perf.now_ns()`,
   `std.perf.thread_id()`, `std.perf.heap_bytes()`, `std.perf.HwCounters.open()` and `dbg` need no
   `needs` row, so a function with none can read the time and behave differently on replay. Smallest
   example, `blood check` answers `ok`:
   ```
   fn pure(x: u64) -> u64 { x + std.perf.now_ns() % 2 }
   ```
   `refusal.sh` now refuses these names in the decision's sources by a text check. That is not the
   type system: an alias, a new intrinsic or a dependency other than `num/` gets past it. It matters
   beyond this folder for the claim "a function's rights stand in its type". See also
   `BLOOD-BUGS.md`.
2. **A pull that is lost is never sent again.** `decide` sets `send` only when the ranges it remembers
   differ, so after a stop it says "pull" once. The paper venue never drops a transaction; a chain
   does, and the old ranges would then stand for good. A live bot needs the pool's actual positions in
   `Obs` and must resend until they are gone. Read: `engine.blood`, `send: bool = s.quote != NO_QUOTE`.
3. **A stop pulls the ranges and keeps the inventory.** After `LOSS` or `CLOCK` the bot still holds up
   to about $4,000 of SOL (four lots) with no hedge and no exit. The $100 limit bounds neither.
4. **Replay checks decisions against the journal's own observations, nothing else.** The journal is not
   authenticated. Cut at an entry boundary it answers `100 decisions, all identical`; a flipped taker
   volume (which `decide` does not read) is not seen. The sha256 printed by `run` is the only guard and
   has to be kept somewhere else. Reproduce: `head -c $((196+122*100)) out/day.mkj > out/cut.mkj`,
   then `./out/maker replay out/cut.mkj`.
5. **A journal can crash `replay`.** The settings are read from its header unchecked: `lot = 0` (the
   eight bytes at offset 60) ends in `blood trap: division_by_zero in maker.decide`. The same settings
   given to `decide` by a caller would do the same: nothing validates `Config`.
6. **SOL at $1,000 or more stops the program.** `sqrt_q64` returns 0 and `bin_of` breaks the contract
   of `ln_e9`. A day file with 1200000000 in the price columns: `run` on `clmm` reports a refused pool
   operation, on `bins` it traps with `requires_violation`. The limit is in the venues, not in `decide`.
7. **Transaction costs are counted, not spent.** They are taken off the result and off `Obs.usdc`, but
   the simulated wallet still holds the money and can quote it. At most the day's costs (about $20).
8. **`walk` accepts a latency it does not simulate.** 0 runs as 1 and anything over 15 as 15, while the
   header prints the number given.

## Model assumptions that decide the sign of the result

Not faults in the code; they are why the profit figures are not money. See README.md.

- Every profit disappears when the assumed ordinary takers do (`*-arb-only.txt`).
- The arbitrageur acts once a second and only to the fee edge. Real ones act every slot.
- Every transaction lands, in order, after exactly the set latency.

## Found and repaired, each with a test or check that was red before

| What was wrong | Effect | Now |
|---|---|---|
| Both "after random trading" venue tests ended with the bot stopped by the loss limit and nothing in the pool: the CLMM one in 16 of 16 seeds | "ranges worth what we said" compared nothing with nothing on the CLMM | loss limit off in these tests, and they assert that the bot runs and something of ours is in the pool |
| 11 of 20 planted faults left all 15 tests green (latency ignored, transaction costs free, fees dropped, rounding up our own holdings, no volatility stop, no warm-up, no best-point stop, ...) | the tests did not hold the numbers the README reports | `mutants.py`: all 20 go red |
| Re-centring the bin pool pulled our ranges and re-quoted them, refilled, before arbitrageurs could take them | bins results too high: fixed spread 510 against 371 dollars in the base world | arbitrage first, then each bin's content moves to the bin of the same price; test `re-centring the bins ...` |
| The officer moved its best point, its variance and its permanent loss stop on a price it would not quote on | one venue printing alone while the others were silent ended the day for good | only two or more venues that agree count; test `a price no other venue confirms ...` |
| `glft_slope` multiplied `2 * a * 1e12` in 64 bits | an integer trap inside `decide` from about nine fills a second of fitted intensity | 256-bit; test `a steep fill intensity ...` |
| `run ... 7` ran the fixed strategy and called it `passive-wide` | a wrong label on a result | refused; test `a strategy that does not exist ...` |

## Tried and held

- `run` then `replay`, 23 December, both venues: 86,400 of 86,400 identical.
- `bins-base` and `clmm-base` of the code as delivered, rerun: byte for byte the committed files.
- 23 December fetched again: same sha256 as `data/SHA256SUMS`; Bybit and OKX rows are in time order,
  so "last price of the second" is what it says.
- The model check catches a removed "stopped stays stopped" line after 1 step.
- The pool is `clmm/core` and `bins/core` themselves; no second copy of a pool is left in this folder.
- No Meteora code or package in the tracked files: `bins/` names its published documentation only.
- `tool/LICENSE.blood-token` is identical to the upstream file at `fe1ea2d7`; litesvm, @solana/kit and
  @noble/hashes say MIT; Blood's LICENSE is MIT.
