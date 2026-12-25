# Third-party code in clmm/

- raydium-io/raydium-clmm, Apache-2.0, commit 7eb1844e23285189be168f7735ef558fba802c36. Licence:
  core/LICENSE.raydium-clmm. Ported to Blood: libraries/tick_math.rs (core/tick_math.blood),
  sqrt_price_math.rs, liquidity_math.rs, full_math.rs (core/price_math.blood, core/words.blood),
  swap_math.rs (core/swap_math.blood), states/tick_array.rs (core/ticks.blood), instructions/swap.rs,
  open_position.rs, increase_liquidity.rs, decrease_liquidity.rs, states/personal_position.rs
  (core/pool.blood), error.rs (core/fault.blood). Each file says what was changed. The same crate is
  linked unchanged by oracle/ for the comparison; its source is downloaded, not stored here.
  oracle/src/ray.rs and core/operate.blood (`exact_swap`) are written after the checks of those
  instructions, including `exact_internal` in instructions/swap.rs.
- OffchainLabs/stylus-sdk-rs (MIT or Apache-2.0): the name and signature of one host function,
  `account_code_size`, declared in stylus/program.blood. No code taken.
