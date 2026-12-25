# Attacks on perp/, open ones, worst first

Review of 25 December 2026. What was repaired is at the end. Nothing here holds money: the venue has no
custody, so "loses" means the stored account. Each needs both chains built (`sh perp/check.sh`).
Where to reproduce: "venue" means after `setup()` in `test/venue.mjs` (two markets at 150 and 60,000,
deposit 10,000, band 50 bps, $5,000 a day), seen the same on Stylus (mock host) and Solana (litesvm).

1. **Profit is locked for good.** No instruction settles profit into the deposit and `withdraw` pays
   only from it. Venue: owner buys $5,000, oracle doubles the price, `withdraw(deposit + 1)` returns 2
   (bad input).
2. **The floor and the fixed-price bound do not cover positions the owner built.** Reductions skip the
   position cap and the floor. Venue: owner buys $30,000, grants with `max_loss = 0`, the key sells up
   to $4,999 a day at the band's edge for 10 days: the account ends $149.97 under the floor (149,970,006
   units), where `band * max_position * markets` is $30. The daily bound still holds.
3. **A new grant restarts the day's limit.** `grant` and `revoke` clear `used`, so a day in which the
   owner re-grants to the same stolen key gives it two bounds. Venue: fill until refusal 13 (5 fills of
   $900), grant again, 5 more fills go through.
4. **The bound is against the oracle price, not the market.** A price up to 60 s old can be filled, so
   a thief who sees the market move first gets the move on top of the band, limited by `max_position`
   and the daily limit. Not run: there is no market here.
5. **The mandate does not bound open positions.** Up to `max_position` per market is exposed to the
   market, funding and liquidation fees after the thief is done; two days' limits can be spent around
   00:00 UTC (stated in README.md).
6. **`plan` is not `liquidate_perp`.** By reading upstream's controller, not run against it: upstream
   first cancels the market's orders (which may end the liquidation), refuses an oracle invalid for
   liquidation or too far from its five-minute average, and takes the insurance cut from this market's
   share of the shortage, where `plan` uses the whole shortage (a smaller cut with several positions).
7. **Wrapping arithmetic upstream.** With `overflow-checks` off, as upstream's release profile leaves
   it, 1,619 of 2,400,000 boundary cases differ; ours refuses in all of them. Reproduce: in
   `oracle-rs/Cargo.toml` set it to false, build, `node perp/test/edge.mjs 100 1`.
8. **Liquidation price within a few units, not to the unit.** With open orders the rounding of two
   divisions makes health flicker at the crossing: scanning 400 units inside each returned price over
   150 generated accounts found unhealthy prices up to 4 units (10^-6) in.
9. **Stylus: the first caller of `init` owns the contract** (stated in README.md). Deploy and `init`
   are two transactions.

Not tested at all: a Stylus node (gas, ink, activation), a Solana validator, the compiler's ownership
checker (pre-alpha with known gaps) and the Nitro rules behind `tool/stylus_check.py`.

## Repaired in this review (each with a test that failed first)

| What | Test |
|---|---|
| Fills worth a fraction of a unit were booked as a whole one: 40 fills took 34 units of a bound of 6 (limit 1,000 units); with that limit the loss could reach 85% of it, not 0.5% | venue.mjs, "fills smaller than the money's own unit" |
| `plan` liquidated, and charged, an account that still met maintenance (short only of the buffer) | plan_tests.blood |
| A market with a price and no margin ratios had no requirement at all: the key or owner could open any size up to the mandate's | venue.mjs, "a market without margin ratios" |
| The owner could withdraw against a price of any age with a position open | venue.mjs, "cannot withdraw against an old price" |
| The Stylus venue accepted ether it has no right to send back | venue.mjs, "ether sent with a call is refused" |
| `plan` took more than `liquidator_max` when it was not a whole step (2.0 for 1.5 asked) | plan_tests.blood |
| `validity` trapped (crashing the native bot) where upstream saturates `slots_stale_margin * 3` | oracle_tests.blood, edge.mjs |
| The thief test measured his gain from the price he asked, not from the account, so it could not see the first row | venue.mjs `taken` |
| The rights test tried the Stylus contract only | rights.py, four cases |

## Claims checked and not broken

- `sh perp/check.sh` passes from a fresh clone of upstream. Planted faults in `core/` turn the
  differential red (9 of 10 in the random cases, 10 of 10 with `edge.mjs`); granting the Solana program
  `sol.Tokens` turns `rights.py` red.
- A nested `provide` of the raw Stylus host inside `run` is refused by the compiler.
- Licences: `LICENSE-APACHE` is byte for byte upstream's and upstream has no NOTICE; the blood-token
  licence matches fe1ea2d7; litesvm, @solana/kit and @noble/hashes are MIT. No upstream Rust is tracked.
- Meteora: tracked files were searched for the SDK's type and function names (`LbPair`, `BinArray`,
  `VariableParameters`, `active_id` and others) and none was found; `bins/` cites the published formulas.
  A name search cannot prove that nothing was paraphrased.
