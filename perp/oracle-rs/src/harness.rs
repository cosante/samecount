//! Records in, upstream's answers out. The layout is the one in probe/shared/eval.blood.
use crate::error::DriftResult;
use crate::math::casting::Cast;
use crate::math::margin::{
    calculate_margin_requirement_and_total_collateral_and_liability_info, calculate_size_discount_asset_weight,
    calculate_size_premium_liability_weight, MarginRequirementType,
};
use crate::math::{funding, liquidation, oracle, orders};
use crate::state::margin_calculation::MarginContext;
use crate::state::oracle::{OraclePriceData, OracleSource};
use crate::state::oracle_map::OracleMap;
use crate::state::perp_market::{ContractTier, MarketStatus, PerpMarket};
use crate::state::perp_market_map::PerpMarketMap;
use crate::state::spot_market::{AssetTier, SpotBalanceType, SpotMarket};
use crate::state::spot_market_map::SpotMarketMap;
use crate::state::state::ValidityGuardRails;
use crate::state::user::{PerpPosition, SpotPosition, User};
use crate::MarketType;

pub const IN: usize = 224;
pub const OUT: usize = 40;

struct Words<'a>(&'a [u64], usize);
impl Words<'_> {
    fn u(&mut self) -> u64 {
        self.1 += 1;
        self.0[self.1 - 1]
    }
    fn i(&mut self) -> i64 {
        self.u() as i64
    }
    fn b(&mut self) -> bool {
        self.u() != 0
    }
    fn i128(&mut self) -> i128 {
        let hi = self.u() as u128;
        let lo = self.u() as u128;
        (hi << 64 | lo) as i128
    }
    fn u128(&mut self) -> u128 {
        self.i128() as u128
    }
}

/// A number as sign, high and low words, the way the Blood side writes it.
fn signed(v: i128) -> [u64; 3] {
    let m = v.unsigned_abs();
    [(v < 0) as u64, (m >> 64) as u64, m as u64]
}
fn unsigned(v: u128) -> [u64; 3] {
    [0, (v >> 64) as u64, v as u64]
}

fn margin_type(v: u64) -> MarginRequirementType {
    match v {
        0 => MarginRequirementType::Initial,
        1 => MarginRequirementType::Fill,
        _ => MarginRequirementType::Maintenance,
    }
}

fn guard(w: &mut Words) -> ValidityGuardRails {
    ValidityGuardRails {
        slots_before_stale_for_amm: w.i(),
        slots_before_stale_for_margin: w.i(),
        confidence_interval_max_size: w.u(),
        too_volatile_ratio: w.i(),
    }
}

struct Reported {
    data: OraclePriceData,
    twap: i64,
    twap5: i64,
    source: OracleSource,
}

fn reported(w: &mut Words) -> Reported {
    let data = OraclePriceData {
        price: w.i(),
        confidence: w.u(),
        delay: w.i(),
        has_sufficient_number_of_data_points: w.b(),
        sequence_id: None,
    };
    let (twap, twap5) = (w.i(), w.i());
    let source = if w.b() { OracleSource::PythStableCoinPull } else { OracleSource::PythPull };
    Reported { data, twap, twap5, source }
}

fn spot_market(w: &mut Words) -> (SpotMarket, Reported) {
    let mut m = SpotMarket {
        decimals: w.u() as u32,
        initial_asset_weight: w.u() as u32,
        maintenance_asset_weight: w.u() as u32,
        initial_liability_weight: w.u() as u32,
        maintenance_liability_weight: w.u() as u32,
        imf_factor: w.u() as u32,
        scale_initial_asset_weight_start: w.u(),
        deposit_balance: w.u() as u128,
        cumulative_deposit_interest: w.u() as u128,
        cumulative_borrow_interest: w.u() as u128,
        asset_tier: match w.u() {
            0 => AssetTier::Collateral,
            1 => AssetTier::Protected,
            2 => AssetTier::Cross,
            3 => AssetTier::Isolated,
            _ => AssetTier::Unlisted,
        },
        ..Default::default()
    };
    let o = reported(w);
    m.market_index = w.u() as u16;
    m.historical_oracle_data.last_oracle_price_twap = o.twap;
    m.historical_oracle_data.last_oracle_price_twap_5min = o.twap5;
    (m, o)
}

fn tier(v: u64) -> ContractTier {
    match v {
        0 => ContractTier::A,
        1 => ContractTier::B,
        2 => ContractTier::C,
        3 => ContractTier::Speculative,
        4 => ContractTier::HighlySpeculative,
        _ => ContractTier::Isolated,
    }
}

fn perp_market(w: &mut Words) -> (PerpMarket, Reported) {
    let mut m = PerpMarket {
        status: if w.b() { MarketStatus::Settlement } else { MarketStatus::Active },
        expiry_price: w.i(),
        contract_tier: tier(w.u()),
        margin_ratio_initial: w.u() as u32,
        margin_ratio_maintenance: w.u() as u32,
        imf_factor: w.u() as u32,
        unrealized_pnl_initial_asset_weight: w.u() as u32,
        unrealized_pnl_maintenance_asset_weight: w.u() as u32,
        unrealized_pnl_imf_factor: w.u() as u32,
        unrealized_pnl_max_imbalance: w.u(),
        ..Default::default()
    };
    m.amm.net_user_pnl = w.i() as i128;
    m.amm.cumulative_funding_rate_long = w.i() as i128;
    m.amm.cumulative_funding_rate_short = w.i() as i128;
    m.liquidator_fee = w.u() as u32;
    let _if_fee = w.u();
    let _step = w.u();
    m.amm.oracle_slot_delay_override = w.i() as i8;
    m.amm.oracle_low_risk_slot_delay_override = w.i() as i8;
    let o = reported(w);
    m.quote_spot_market_index = w.u() as u16;
    m.amm.historical_oracle_data.last_oracle_price_twap = o.twap;
    m.amm.historical_oracle_data.last_oracle_price_twap_5min = o.twap5;
    m.amm.historical_oracle_data.last_oracle_price = o.data.price;
    (m, o)
}

fn margin(w: &mut Words) -> DriftResult<Vec<u64>> {
    let kind = margin_type(w.u());
    let strict = w.b();
    let buffer = w.u() as u32;
    let user_ratio = w.u() as u32;
    let rails = guard(w);
    let mut spot = Vec::new();
    let mut perp = Vec::new();
    let mut map = OracleMap { spot: Vec::new(), perp: Vec::new(), guard: rails };
    for i in 0..3 {
        let (m, o) = spot_market(w);
        assert_eq!(m.market_index, i);
        spot.push(m);
        map.spot.push((o.data, o.source));
    }
    for i in 0..4 {
        let (mut m, o) = perp_market(w);
        m.market_index = i;
        perp.push(m);
        map.perp.push((o.data, o.source));
    }
    let mut user = User { max_margin_ratio: user_ratio, ..Default::default() };
    for i in 0..3 {
        user.spot_positions.push(SpotPosition {
            scaled_balance: w.u(),
            balance_type: if w.b() { SpotBalanceType::Borrow } else { SpotBalanceType::Deposit },
            open_bids: w.i(),
            open_asks: w.i(),
            open_orders: w.u() as u8,
            market_index: i,
        });
    }
    for i in 0..4 {
        user.perp_positions.push(PerpPosition {
            base_asset_amount: w.i(),
            quote_asset_amount: w.i(),
            last_cumulative_funding_rate: w.i(),
            open_bids: w.i(),
            open_asks: w.i(),
            open_orders: w.u() as u8,
            max_margin_ratio: w.u() as u16,
            market_index: i,
            isolated_position_scaled_balance: 0,
        });
    }
    let mut context = MarginContext::standard(kind).strict(strict);
    context.margin_buffer = buffer as u128;
    let c = calculate_margin_requirement_and_total_collateral_and_liability_info(
        &user,
        &PerpMarketMap(perp),
        &SpotMarketMap(spot),
        &mut map,
        context,
    )?;
    let (collateral_buffer, requirement_plus_buffer) = c.buffer_parts();
    let mut out = Vec::new();
    out.extend(signed(c.total_collateral));
    out.extend(signed(collateral_buffer));
    out.extend(unsigned(c.margin_requirement));
    out.extend(unsigned(requirement_plus_buffer));
    out.extend(unsigned(c.total_perp_liability_value));
    out.push(c.num_spot_liabilities as u64);
    out.push(c.num_perp_liabilities as u64);
    out.push(c.all_deposit_oracles_valid as u64);
    out.push(c.all_liability_oracles_valid as u64);
    out.push(c.meets_margin_requirement() as u64);
    out.extend(unsigned(c.get_cross_free_collateral()?));
    out.extend(unsigned(if buffer > 0 { c.cross_margin_margin_shortage()? } else { 0 }));
    Ok(out)
}

fn funding_charge(w: &mut Words) -> DriftResult<Vec<u64>> {
    let rate = w.i128();
    let mut m = PerpMarket::default();
    m.amm.base_asset_amount_with_amm = w.i128();
    m.amm.base_asset_amount_long = w.i128();
    m.amm.base_asset_amount_short = w.i128();
    m.amm.total_fee_minus_distributions = w.i128();
    m.amm.total_exchange_fee = w.u128();
    m.amm.total_liquidation_fee = w.u128();
    m.amm.total_fee_withdrawn = w.u128();
    m.amm.net_revenue_since_last_funding = w.i();
    let (long, short, imbalance) = funding::calculate_funding_rate_long_short(&mut m, rate)?;
    let mut out = Vec::new();
    out.extend(signed(long));
    out.extend(signed(short));
    out.extend(signed(imbalance));
    out.extend(signed(m.amm.total_fee_minus_distributions));
    out.extend(signed(m.amm.net_revenue_since_last_funding as i128));
    Ok(out)
}

fn funding_owed(w: &mut Words) -> DriftResult<Vec<u64>> {
    let mark = w.u();
    let oracle_twap = w.i();
    let period = w.i();
    let mut m = PerpMarket { contract_tier: tier(w.u()), ..Default::default() };
    m.amm.funding_period = period;
    let rate = crate::funding_rate::upstream_funding_rate(m, mark, oracle_twap)?;
    let cumulative = w.i128();
    let position = PerpPosition { base_asset_amount: w.i(), last_cumulative_funding_rate: w.i(), ..Default::default() };
    let payment = funding::calculate_funding_payment(cumulative, &position)?;
    let (delta, base) = (w.i128(), w.i128());
    m.market_index = 0;
    let quote = funding::calculate_funding_payment_in_quote_precision(delta, base)?;
    let mut out = Vec::new();
    out.extend(signed(rate as i128));
    out.extend(signed(payment as i128));
    out.extend(signed(quote));
    Ok(out)
}

fn liquidations(w: &mut Words) -> DriftResult<Vec<u64>> {
    let which = w.u();
    let mut out = Vec::new();
    match which {
        0 => {
            let (shortage, ratio, fee, if_fee, price, quote) = (w.u128(), w.u() as u32, w.u() as u32, w.u() as u32, w.i(), w.i());
            out.push(liquidation::calculate_base_asset_amount_to_cover_margin_shortage(shortage, ratio, fee, if_fee, price, quote)?);
        }
        1 => {
            let (shortage, base, ratio, fee, price, quote, max) =
                (w.u128(), w.u(), w.u() as u32, w.u() as u32, w.i(), w.i(), w.u() as u32);
            out.push(liquidation::calculate_perp_if_fee(shortage, base, ratio, fee, price, quote, max)? as u64);
        }
        2 => {
            let (shortage, slot, last, initial, duration, freed) = (w.u128(), w.u(), w.u(), w.u(), w.u(), w.u());
            let user = User { last_active_slot: last, liquidation_margin_freed: freed, ..Default::default() };
            out.extend(unsigned(liquidation::calculate_max_pct_to_liquidate(&user, shortage, slot, initial as u128, duration as u128)?));
        }
        3 => {
            let (base, max, last, slot) = (w.u() as u32, w.u() as u32, w.u(), w.u());
            out.push(liquidation::get_liquidation_fee(base, max, last, slot)? as u64);
        }
        4 => {
            let (amount, step) = (w.u(), w.u());
            out.push(orders::standardize_base_asset_amount(amount, step)?);
            out.push(orders::standardize_base_asset_amount_ceil(amount, step)?);
        }
        5 => {
            let loss = w.i128();
            let mut m = PerpMarket::default();
            m.amm.base_asset_amount_long = w.i128();
            m.amm.base_asset_amount_short = w.i128();
            out.extend(signed(liquidation::calculate_funding_rate_deltas_to_resolve_bankruptcy(loss, &m)?));
        }
        _ => {
            let m = PerpMarket { liquidator_fee: w.u() as u32, margin_ratio_maintenance: w.u() as u32, ..Default::default() };
            out.push(m.get_max_liquidation_fee()? as u64);
        }
    }
    Ok(out)
}

fn oracles(w: &mut Words) -> DriftResult<Vec<u64>> {
    let rails = guard(w);
    let o = reported(w);
    let multiplier = w.u();
    let (delay_override, low_override) = (w.i() as i8, w.i() as i8);
    let found = oracle::oracle_validity(
        MarketType::Perp, 0, o.twap, &o.data, &rails, multiplier, &o.source, oracle::LogMode::None, delay_override, low_override,
    )?;
    let rank = match found {
        oracle::OracleValidity::NonPositive => 0,
        oracle::OracleValidity::TooVolatile => 1,
        oracle::OracleValidity::TooUncertain => 2,
        oracle::OracleValidity::StaleForMargin => 3,
        oracle::OracleValidity::InsufficientDataPoints => 4,
        oracle::OracleValidity::StaleForAMM { .. } => 5,
        oracle::OracleValidity::Valid => 6,
    };
    let mut out = vec![rank];
    use oracle::DriftAction::*;
    for action in [MarginCalc, Liquidate, UpdateFunding, SettlePnl, FillOrderMatch] {
        out.push(oracle::is_oracle_valid_for_action(found, Some(action))? as u64);
    }
    let (price, twap5, max) = (w.i(), w.i(), w.i());
    out.push(orders::is_oracle_too_divergent_with_twap_5min(price, twap5, max)? as u64);
    Ok(out)
}

fn weights(w: &mut Words) -> DriftResult<Vec<u64>> {
    let (size, imf, weight, spot, bounded) = (w.u128(), w.u() as u32, w.u() as u32, w.b(), w.b());
    let precision = if spot { 10_000u128 } else { 10_000u128.cast()? };
    Ok(vec![
        calculate_size_premium_liability_weight(size, imf, weight, precision, bounded)? as u64,
        calculate_size_discount_asset_weight(size, imf, weight)? as u64,
    ])
}

pub fn eval(record: &[u64]) -> DriftResult<Vec<u64>> {
    let w = &mut Words(record, 0);
    match w.u() {
        1 => margin(w),
        2 => funding_charge(w),
        3 => funding_owed(w),
        4 => liquidations(w),
        5 => oracles(w),
        _ => weights(w),
    }
}
