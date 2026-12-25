//! The other side of the differential test: velocity-exchange/protocol-v2's own functions (gen/, written
//! by gen.py) behind the same records the Blood programs read. This file holds only the types those
//! functions read, with only the fields they read, and the decoding.
#![allow(dead_code, unused_imports, unused_macros, clippy::all)]

use std::io::{Read, Write};

#[macro_export]
macro_rules! msg {
    ($($t:tt)*) => {
        if false {
            let _ = format_args!($($t)*);
        }
    };
}

#[macro_export]
macro_rules! validate {
    ($assert:expr, $err:expr) => {{
        if ($assert) {
            Ok(())
        } else {
            let e: $crate::error::ErrorCode = $err;
            Err(e)
        }
    }};
    ($assert:expr, $err:expr, $($arg:tt)+) => {{
        if ($assert) {
            Ok(())
        } else {
            $crate::msg!($($arg)+);
            let e: $crate::error::ErrorCode = $err;
            Err(e)
        }
    }};
}

#[macro_export]
macro_rules! math_error {
    () => {{
        || $crate::error::ErrorCode::MathError
    }};
}

mod solana_program {
    pub mod native_token {
        pub const LAMPORTS_PER_SOL: u64 = 1_000_000_000;
    }
}

mod error {
    pub type DriftResult<T = ()> = Result<T, ErrorCode>;
    #[derive(Debug, Clone, Copy, PartialEq)]
    pub enum ErrorCode {
        MathError,
        BnConversionError,
        CastingFailure,
        DefaultError,
        FailedUnwrap,
        InvalidMarginRatio,
        InvalidMarginCalculation,
        InvalidOracle,
        InvalidPoolId,
        InvalidSpotPositionDetected,
        InvalidFundingProfitability,
        CantResolvePerpBankruptcy,
        OracleNonPositive,
        OracleTooVolatile,
        OracleTooUncertain,
        OracleStaleForMargin,
        OracleInsufficientDataPoints,
        OracleStaleForAMM,
        InvalidOracleForSettlePnl,
    }
    impl std::fmt::Display for ErrorCode {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "{self:?}")
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum MarketType {
    #[default]
    Spot,
    Perp,
}
impl std::fmt::Display for MarketType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{self:?}")
    }
}

mod math {
    pub mod safe_math {
        include!("../gen/safe_math.rs");
    }
    pub mod casting {
        include!("../gen/casting.rs");
    }
    pub mod ceil_div {
        include!("../gen/ceil_div.rs");
    }
    pub mod floor_div {
        include!("../gen/floor_div.rs");
    }
    pub mod bn {
        include!("../gen/bn.rs");
    }
    pub mod constants {
        use crate::solana_program;
        include!("../gen/constants.rs");
    }
    pub mod safe_unwrap {
        include!("../gen/safe_unwrap.rs");
    }
    pub mod funding {
        include!("../gen/funding.rs");
    }
    pub mod repeg {
        use crate::error::DriftResult;
        use crate::math::casting::Cast;
        use crate::math::constants::*;
        use crate::math::safe_math::SafeMath;
        use crate::state::perp_market::PerpMarket;
        include!("../gen/repeg.rs");
    }
    /// The three functions below are not under test: fuel points do not exist here, the venue's own
    /// open profit is an input, and the margin-ratio shortcut for high leverage is never taken.
    pub mod fuel {
        use crate::error::DriftResult;
        pub fn calculate_perp_fuel_bonus<M>(_: &M, _: i128, _: i64) -> DriftResult<u64> {
            unreachable!("no fuel")
        }
        pub fn calculate_spot_fuel_bonus<M>(_: &M, _: i128, _: i64) -> DriftResult<u64> {
            unreachable!("no fuel")
        }
    }
    pub mod amm {
        use crate::error::DriftResult;
        use crate::state::perp_market::AMM;
        pub fn calculate_net_user_pnl(amm: &AMM, _price: i64) -> DriftResult<i128> {
            Ok(amm.net_user_pnl)
        }
    }
    pub mod helpers {
        pub fn get_proportion_u128(_: u128, _: u128, _: u128) -> crate::error::DriftResult<u128> {
            unreachable!("no high leverage mode")
        }
    }
    pub mod oracle {
        use crate::error::{DriftResult, ErrorCode};
        use crate::math::casting::Cast;
        use crate::math::constants::BID_ASK_SPREAD_PRECISION;
        use crate::math::safe_math::SafeMath;
        use crate::state::oracle::{OraclePriceData, OracleSource};
        use crate::state::state::ValidityGuardRails;
        use crate::MarketType;
        use std::convert::TryFrom;
        use std::fmt;
        include!("../gen/oracle_math.rs");
    }
    pub mod spot_balance {
        use crate::error::{DriftResult, ErrorCode};
        use crate::math::casting::Cast;
        use crate::math::safe_math::{SafeDivFloor, SafeMath};
        use crate::state::oracle::StrictOraclePrice;
        use crate::state::spot_market::{SpotBalanceType, SpotMarket};
        include!("../gen/spot_balance.rs");
    }
    pub mod position {
        use crate::error::DriftResult;
        use crate::math::casting::Cast;
        use crate::math::constants::*;
        use crate::math::safe_math::SafeMath;
        use crate::state::perp_market::ContractType;
        use crate::state::user::PerpPosition;
        include!("../gen/position.rs");
    }
    pub mod margin {
        use crate::error::{DriftResult, ErrorCode};
        use crate::math::casting::Cast;
        use crate::math::constants::*;
        use crate::math::funding::calculate_funding_payment;
        use crate::math::helpers::get_proportion_u128;
        use crate::math::oracle::{is_oracle_valid_for_action, DriftAction, LogMode};
        use crate::math::position::calculate_base_asset_value_and_pnl_with_oracle_price;
        use crate::math::safe_math::SafeMath;
        use crate::math::spot_balance::{get_strict_token_value, get_token_amount, get_token_value};
        use crate::state::margin_calculation::{MarginCalculation, MarginContext, MarketIdentifier};
        use crate::state::oracle::{OraclePriceData, StrictOraclePrice};
        use crate::state::oracle_map::OracleMap;
        use crate::state::perp_market::{ContractTier, MarketStatus, PerpMarket};
        use crate::state::perp_market_map::PerpMarketMap;
        use crate::state::spot_market::{AssetTier, SpotBalanceType};
        use crate::state::spot_market_map::SpotMarketMap;
        use crate::state::user::{OrderFillSimulation, PerpPosition, User};
        use crate::{msg, validate, validation, MarketType};
        use num_integer::Roots;
        use std::cmp::{max, min, Ordering};
        include!("../gen/margin.rs");
    }
    pub mod liquidation {
        use crate::error::{DriftResult, ErrorCode};
        use crate::math::casting::Cast;
        use crate::math::constants::*;
        use crate::math::safe_math::SafeMath;
        use crate::state::perp_market::PerpMarket;
        use crate::state::user::User;
        use crate::{msg, validate};
        include!("../gen/liquidation.rs");
    }
    pub mod orders {
        use crate::error::{DriftResult, ErrorCode};
        use crate::math::casting::Cast;
        use crate::math::constants::*;
        use crate::math::safe_math::SafeMath;
        use crate::{math_error, msg};
        include!("../gen/orders.rs");
    }
}

mod validation {
    pub mod position {
        use crate::error::{DriftResult, ErrorCode};
        use crate::math::constants::MAX_OPEN_ORDERS;
        use crate::state::user::SpotPosition;
        use crate::{msg, validate};
        include!("../gen/validation.rs");
    }
}

mod state {
    pub mod state {
        #[derive(Clone, Copy)]
        pub struct ValidityGuardRails {
            pub slots_before_stale_for_amm: i64,
            pub slots_before_stale_for_margin: i64,
            pub confidence_interval_max_size: u64,
            pub too_volatile_ratio: i64,
        }
    }
    pub mod oracle {
        use crate::error::{DriftResult, ErrorCode};
        use crate::{msg, validate};
        include!("../gen/state_oracle.rs");
    }
    pub mod margin_calculation {
        include!("../gen/margin_calculation.rs");
    }
    pub mod spot_market {
        use crate::error::{DriftResult, ErrorCode};
        use crate::math::casting::Cast;
        use crate::math::constants::*;
        use crate::math::margin::{
            calculate_size_discount_asset_weight, calculate_size_premium_liability_weight, MarginRequirementType,
        };
        use crate::math::safe_math::SafeMath;
        use crate::math::spot_balance::{get_token_amount, get_token_value};
        include!("../gen/spot_types.rs");
        #[derive(Default, Clone)]
        pub struct History {
            pub last_oracle_price_twap: i64,
            pub last_oracle_price_twap_5min: i64,
        }
        #[derive(Default, Clone)]
        pub struct SpotMarket {
            pub market_index: u16,
            pub pool_id: u8,
            pub decimals: u32,
            pub initial_asset_weight: u32,
            pub maintenance_asset_weight: u32,
            pub initial_liability_weight: u32,
            pub maintenance_liability_weight: u32,
            pub imf_factor: u32,
            pub scale_initial_asset_weight_start: u64,
            pub deposit_balance: u128,
            pub cumulative_deposit_interest: u128,
            pub cumulative_borrow_interest: u128,
            pub asset_tier: AssetTier,
            pub historical_oracle_data: History,
            pub fuel_boost_deposits: u8,
            pub fuel_boost_borrows: u8,
        }
        impl SpotMarket {
            pub fn oracle_id(&self) -> (u8, u16) {
                (0, self.market_index)
            }
        }
        include!("../gen/spot_impl.rs");
    }
    pub mod perp_market {
        use crate::error::{DriftResult, ErrorCode};
        use crate::math::amm;
        use crate::math::casting::Cast;
        use crate::math::constants::*;
        use crate::math::margin::{
            calc_high_leverage_mode_initial_margin_ratio_from_size, calculate_size_discount_asset_weight,
            calculate_size_premium_liability_weight, MarginRequirementType,
        };
        use crate::math::safe_math::SafeMath;
        use crate::state::spot_market::{AssetTier, History};
        include!("../gen/perp_types.rs");
        #[derive(Default, Clone, Copy)]
        pub struct PerpHistory {
            pub last_oracle_price: i64,
            pub last_oracle_price_twap: i64,
            pub last_oracle_price_twap_5min: i64,
        }
        #[derive(Default, Clone, Copy)]
        pub struct AMM {
            pub historical_oracle_data: PerpHistory,
            pub net_user_pnl: i128,
            pub funding_period: i64,
            pub cumulative_funding_rate_long: i128,
            pub cumulative_funding_rate_short: i128,
            pub oracle_slot_delay_override: i8,
            pub oracle_low_risk_slot_delay_override: i8,
            pub base_asset_amount_with_amm: i128,
            pub base_asset_amount_long: i128,
            pub base_asset_amount_short: i128,
            pub total_fee_minus_distributions: i128,
            pub total_exchange_fee: u128,
            pub total_liquidation_fee: u128,
            pub total_fee_withdrawn: u128,
            pub net_revenue_since_last_funding: i64,
        }
        #[derive(Default, Clone, Copy)]
        pub struct PerpMarket {
            pub amm: AMM,
            pub market_index: u16,
            pub pool_id: u8,
            pub quote_spot_market_index: u16,
            pub status: MarketStatus,
            pub contract_type: ContractType,
            pub contract_tier: ContractTier,
            pub expiry_price: i64,
            pub margin_ratio_initial: u32,
            pub margin_ratio_maintenance: u32,
            pub high_leverage_margin_ratio_initial: u16,
            pub high_leverage_margin_ratio_maintenance: u16,
            pub imf_factor: u32,
            pub unrealized_pnl_initial_asset_weight: u32,
            pub unrealized_pnl_maintenance_asset_weight: u32,
            pub unrealized_pnl_imf_factor: u32,
            pub unrealized_pnl_max_imbalance: u64,
            pub liquidator_fee: u32,
            pub fuel_boost_position: u8,
        }
        impl PerpMarket {
            pub fn oracle_id(&self) -> (u8, u16) {
                (1, self.market_index)
            }
        }
        include!("../gen/perp_impl.rs");
    }
    pub mod user {
        use crate::error::{DriftResult, ErrorCode};
        use crate::math::casting::Cast;
        use crate::math::constants::*;
        use crate::math::margin::MarginRequirementType;
        use crate::math::position::calculate_perp_liability_value;
        use crate::math::safe_math::SafeMath;
        use crate::math::spot_balance::{
            get_signed_token_amount, get_strict_token_value, get_token_amount, get_token_value,
        };
        use crate::state::oracle::StrictOraclePrice;
        use crate::state::perp_market::ContractType;
        use crate::state::spot_market::{SpotBalanceType, SpotMarket};
        use std::ops::Neg;
        #[derive(Default, Clone, Copy)]
        pub struct SpotPosition {
            pub scaled_balance: u64,
            pub open_bids: i64,
            pub open_asks: i64,
            pub market_index: u16,
            pub balance_type: SpotBalanceType,
            pub open_orders: u8,
        }
        #[derive(Default, Clone, Copy)]
        pub struct PerpPosition {
            pub last_cumulative_funding_rate: i64,
            pub base_asset_amount: i64,
            pub quote_asset_amount: i64,
            pub open_bids: i64,
            pub open_asks: i64,
            pub open_orders: u8,
            pub max_margin_ratio: u16,
            pub market_index: u16,
            pub isolated_position_scaled_balance: u64,
        }
        impl PerpPosition {
            pub fn is_isolated(&self) -> bool {
                false
            }
            pub fn is_being_liquidated(&self) -> bool {
                false
            }
        }
        #[derive(Default, Clone)]
        pub struct User {
            pub spot_positions: Vec<SpotPosition>,
            pub perp_positions: Vec<PerpPosition>,
            pub pool_id: u8,
            pub max_margin_ratio: u32,
            pub last_active_slot: u64,
            pub liquidation_margin_freed: u64,
        }
        impl User {
            pub fn is_high_leverage_mode(&self, _: MarginRequirementType) -> bool {
                false
            }
            pub fn get_fuel_bonus_numerator(&self, _: i64) -> DriftResult<i64> {
                Ok(0)
            }
        }
        include!("../gen/user.rs");
    }
    pub mod perp_market_map {
        use crate::error::DriftResult;
        use crate::state::perp_market::PerpMarket;
        pub struct PerpMarketMap(pub Vec<PerpMarket>);
        impl PerpMarketMap {
            pub fn get_ref(&self, i: &u16) -> DriftResult<&PerpMarket> {
                Ok(&self.0[*i as usize])
            }
        }
    }
    pub mod spot_market_map {
        use crate::error::DriftResult;
        use crate::state::spot_market::SpotMarket;
        pub struct SpotMarketMap(pub Vec<SpotMarket>);
        impl SpotMarketMap {
            pub fn get_ref(&self, i: &u16) -> DriftResult<&SpotMarket> {
                Ok(&self.0[*i as usize])
            }
        }
    }
    pub mod oracle_map {
        use crate::error::DriftResult;
        use crate::math::oracle::{oracle_validity, LogMode, OracleValidity};
        use crate::state::oracle::{OraclePriceData, OracleSource};
        use crate::state::state::ValidityGuardRails;
        use crate::MarketType;
        /// Holds what each oracle reported and asks upstream's `oracle_validity` about it.
        pub struct OracleMap {
            pub spot: Vec<(OraclePriceData, OracleSource)>,
            pub perp: Vec<(OraclePriceData, OracleSource)>,
            pub guard: ValidityGuardRails,
        }
        impl OracleMap {
            pub fn get_price_data(&mut self, id: &(u8, u16)) -> DriftResult<&OraclePriceData> {
                let list = if id.0 == 0 { &self.spot } else { &self.perp };
                Ok(&list[id.1 as usize].0)
            }
            #[allow(clippy::too_many_arguments)]
            pub fn get_price_data_and_validity(
                &mut self,
                market_type: MarketType,
                market_index: u16,
                id: &(u8, u16),
                last_twap: i64,
                multiplier: u64,
                delay_override: i8,
                low_risk_override: i8,
                log: Option<LogMode>,
            ) -> DriftResult<(&OraclePriceData, OracleValidity)> {
                let list = if id.0 == 0 { &self.spot } else { &self.perp };
                let (data, source) = &list[id.1 as usize];
                let validity = oracle_validity(
                    market_type, market_index, last_twap, data, &self.guard, multiplier, source,
                    log.unwrap_or(LogMode::None), delay_override, low_risk_override,
                )?;
                Ok((data, validity))
            }
        }
    }
}

mod funding_rate {
    use crate::error::DriftResult;
    use crate::math::casting::Cast;
    use crate::math::constants::*;
    use crate::math::safe_math::SafeMath;
    use crate::state::perp_market::PerpMarket;
    use std::cmp::max;
    include!("../gen/funding_rate.rs");
}

mod harness;

fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    let mut input = std::io::stdin().lock();
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    let mut record = vec![0u8; harness::IN * 8];
    loop {
        if input.read_exact(&mut record).is_err() {
            break;
        }
        let words: Vec<u64> = record.chunks_exact(8).map(|c| u64::from_le_bytes(c.try_into().unwrap())).collect();
        // A panic is an overflow upstream does not check; it refuses the transaction like any error.
        let answer = std::panic::catch_unwind(|| harness::eval(&words)).unwrap_or(Err(error::ErrorCode::MathError));
        let mut words_out = vec![0u64; harness::OUT];
        match answer {
            Ok(values) => words_out[1..1 + values.len()].copy_from_slice(&values),
            Err(_) => words_out[0] = 1,
        }
        for w in words_out {
            out.write_all(&w.to_le_bytes()).unwrap();
        }
    }
}
