#!/usr/bin/env python3
"""Writes oracle-rs/gen/ from velocity-exchange/protocol-v2 (Apache-2.0) at a pinned commit.

Nothing upstream is kept in this repository. Whole files are copied as they are; single functions are cut
out by name, their text unchanged. The only edits: `use anchor_lang` lines, Anchor/Borsh derive names,
and two accessors appended to margin_calculation.rs for two private totals. src/main.rs supplies the
types those functions read, holding only the fields they read.
"""
import re
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
UP = HERE.parent / ".upstream"
COMMIT = "13e8e9b8d614f3b62e3a65a8c372c819e6529aeb"
SRC = UP / "programs/drift/src"
OUT = HERE / "gen"

if not UP.is_dir():
    run = lambda *a, **k: subprocess.run(a, check=True, **k)
    run("git", "clone", "--filter=blob:none", "--sparse", "https://github.com/velocity-exchange/protocol-v2", str(UP))
    run("git", "sparse-checkout", "set", "programs/drift/src", cwd=UP)
    run("git", "checkout", "-q", COMMIT, cwd=UP)
head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=UP, capture_output=True, text=True).stdout.strip()
if head != COMMIT:
    sys.exit(f"upstream is at {head}, expected {COMMIT}")


def clean(text):
    text = re.sub(r"^(//!|#!\[).*\n", "", text, flags=re.M)
    text = re.sub(r"^use (anchor_lang|borsh)[^;]*;\n", "", text, flags=re.M)
    return re.sub(r"\b(AnchorSerialize|AnchorDeserialize|BorshSerialize|BorshDeserialize)\b,?[ \t]*", "", text)


def whole(path, to=None):
    text = (SRC / path).read_text()
    text = re.split(r"^#\[cfg\(test\)\]\nmod \w+ ?\{", text, flags=re.M)[0]
    text = re.sub(r"^#\[cfg\(test\)\]\nmod \w+;\n", "", text, flags=re.M)
    (OUT / (to or Path(path).name)).write_text(clean(text))


def braces(text, start):
    """The end of the block whose first `{` is at or after `start`; strings and comments skipped."""
    depth, i = 0, start
    while i < len(text):
        c = text[i]
        if text.startswith("//", i):
            i = text.index("\n", i)
            continue
        if c == '"':
            i += 1
            while text[i] != '"':
                i += 2 if text[i] == "\\" else 1
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    raise SystemExit("unbalanced braces")


def item(path, head):
    """One item (fn, enum, struct, impl) by the regex of its first line, with its attributes."""
    text = (SRC / path).read_text()
    found = list(re.finditer(rf"^[ \t]*{head}", text, flags=re.M))
    if len(found) != 1:
        raise SystemExit(f"{path}: {len(found)} matches for {head}")
    start = found[0].start()
    lines = text[:start].rstrip("\n").split("\n")
    attributes = []
    while lines:
        line = lines[-1].strip()
        if line.startswith(("///", "#[")) and not line.endswith("("):
            attributes.insert(0, lines.pop())
        elif line == ")]":
            while not lines[-1].strip().startswith("#["):
                attributes.insert(0, lines.pop())
            attributes.insert(0, lines.pop())
        else:
            break
    body = text[start:braces(text, start)]
    return clean("\n".join(attributes) + "\n" + body) + "\n"


def cut(to, path, *heads, wrap=None):
    body = "".join(item(path, h) for h in heads)
    if wrap:
        body = f"{wrap} {{\n{body}}}\n"
    with open(OUT / to, "a") as f:
        f.write(f"// from programs/drift/src/{path}\n{body}")


OUT.mkdir(exist_ok=True)
for old in OUT.glob("*.rs"):
    old.unlink()
for path in ["math/safe_math.rs", "math/casting.rs", "math/ceil_div.rs", "math/floor_div.rs", "math/bn.rs",
             "math/constants.rs", "math/safe_unwrap.rs", "math/funding.rs", "state/margin_calculation.rs"]:
    whole(path)
with open(OUT / "margin_calculation.rs", "a") as f:
    f.write("\nimpl MarginCalculation {\n    pub fn buffer_parts(&self) -> (i128, u128) {\n"
            "        (self.total_collateral_buffer, self.margin_requirement_plus_buffer)\n    }\n}\n")

cut("margin.rs", "math/margin.rs", r"pub enum MarginRequirementType", r"pub fn calculate_size_premium_liability_weight\(",
    r"pub fn calc_high_leverage_mode_initial_margin_ratio_from_size\(", r"pub fn calculate_size_discount_asset_weight\(",
    r"pub fn calculate_perp_position_value_and_pnl\(",
    r"pub fn calculate_margin_requirement_and_total_collateral_and_liability_info\(")
cut("spot_balance.rs", "math/spot_balance.rs", r"pub fn get_token_amount\(", r"pub fn get_signed_token_amount\(",
    r"pub fn get_strict_token_value\(", r"pub fn get_token_value\(")
cut("oracle_math.rs", "math/oracle.rs", r"pub enum OracleValidity", r"pub enum DriftAction", r"pub enum LogMode",
    r"pub fn is_oracle_valid_for_action\(", r"pub fn oracle_validity\(")
cut("oracle_math.rs", "math/oracle.rs", r"impl OracleValidity")
cut("oracle_math.rs", "math/oracle.rs", r"impl fmt::Display for OracleValidity")
cut("state_oracle.rs", "state/oracle.rs", r"pub struct StrictOraclePrice", r"impl StrictOraclePrice \{(?=\n    pub fn new)",
    r"pub struct OraclePriceData", r"pub enum OracleSource")
cut("perp_types.rs", "state/perp_market.rs", r"pub enum MarketStatus", r"pub enum ContractType", r"pub enum ContractTier",
    r"impl ContractTier")
cut("perp_impl.rs", "state/perp_market.rs", r"pub fn get_max_confidence_interval_multiplier\(",
    r"pub fn get_max_price_divergence_for_funding_rate\(", r"pub fn is_high_leverage_mode_enabled\(",
    r"pub fn get_margin_ratio\(", r"pub fn get_base_liquidator_fee\(", r"pub fn get_max_liquidation_fee\(",
    r"pub fn get_unrealized_asset_weight\(", wrap="impl PerpMarket")
cut("spot_types.rs", "state/spot_market.rs", r"pub enum SpotBalanceType", r"pub enum AssetTier")
cut("spot_impl.rs", "state/spot_market.rs", r"pub fn get_max_confidence_interval_multiplier\(", r"pub fn get_asset_weight\(",
    r"pub fn get_scaled_initial_asset_weight\(", r"pub fn get_liability_weight\(", r"pub fn get_deposits\(",
    wrap="impl SpotMarket")
cut("user.rs", "state/user.rs", r"pub struct OrderFillSimulation", r"impl OrderFillSimulation")
text = (SRC / "state/user.rs").read_text()


def methods(owner, names):
    """Methods of one `impl` in user.rs, since two impls there have methods of the same names."""
    start = text.index(f"\nimpl {owner} {{")
    block = text[start:braces(text, start)]
    out = []
    for name in names:
        found = re.search(rf"^    pub fn {name}\(", block, flags=re.M)
        if not found:
            raise SystemExit(f"{owner}.{name} not found")
        out.append(block[found.start():braces(block, found.start())])
    with open(OUT / "user.rs", "a") as f:
        f.write(f"// from programs/drift/src/state/user.rs\nimpl {owner} {{\n" + "\n".join(out) + "\n}\n")


methods("SpotPosition", ["is_available", "has_open_order", "margin_requirement_for_open_orders", "get_signed_token_amount",
                         "get_worst_case_fill_simulation", "simulate_fills_both_sides", "is_borrow"])
methods("PerpPosition", ["is_available", "is_open_position", "has_open_order", "margin_requirement_for_open_orders",
                         "has_unsettled_pnl", "worst_case_liability_value"])
cut("position.rs", "math/position.rs", r"pub fn calculate_base_asset_value_with_oracle_price\(",
    r"pub fn calculate_perp_liability_value\(", r"pub fn calculate_base_asset_value_and_pnl_with_oracle_price\(")
cut("repeg.rs", "math/repeg.rs", r"pub fn calculate_fee_pool\(", r"pub fn get_total_fee_lower_bound\(")
grace = re.search(r"^pub const LIQUIDATION_FEE_ADJUST_GRACE_PERIOD_SLOTS.*$", (SRC / "math/liquidation.rs").read_text(), re.M)[0]
(OUT / "liquidation.rs").write_text(grace + "\n")
cut("liquidation.rs", "math/liquidation.rs", r"pub fn calculate_base_asset_amount_to_cover_margin_shortage\(",
    r"pub fn calculate_max_pct_to_liquidate\(", r"pub fn calculate_perp_if_fee\(", r"pub fn get_liquidation_fee\(",
    r"pub fn calculate_funding_rate_deltas_to_resolve_bankruptcy\(")
cut("orders.rs", "math/orders.rs", r"pub fn standardize_base_asset_amount\(", r"pub fn standardize_base_asset_amount_ceil\(",
    r"pub fn is_oracle_too_divergent_with_twap_5min\(")
cut("validation.rs", "validation/position.rs", r"pub fn validate_spot_position\(")

# The lines of controller/funding.rs that turn two time-weighted prices into a rate, as a function.
text = (SRC / "controller/funding.rs").read_text()
a = text.index("        let period_adjustment = (24_i128)")
b = text.index(".cast::<i64>()?;\n", text.index("let funding_rate = clamped_price_spread")) + len(".cast::<i64>()?;\n")
(OUT / "funding_rate.rs").write_text(
    "// from programs/drift/src/controller/funding.rs, the body of update_funding_rate\n"
    "pub fn upstream_funding_rate(market: PerpMarket, mid_price_twap: u64, oracle_price_twap: i64) -> DriftResult<i64> {\n"
    + text[a:b] + "    Ok(funding_rate)\n}\n")
print(f"gen/: {sum(len(p.read_text().splitlines()) for p in OUT.glob('*.rs'))} lines of upstream at {COMMIT[:12]}")
