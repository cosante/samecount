#!/bin/sh
# oracle/run.sh: builds the Blood library and runs every test against Raydium's crate. Numbers of cases can be raised: CLMM_CASES=10000000 CLMM_SEQUENCES=50000 oracle/run.sh
set -e
C=$(cd "$(dirname "$0")/.." && pwd)
python3 "$C/../tool/build.py" "$C/native" --for native --lib
# Downloading the crates runs none of their code.
CARGO_HOME="$C/oracle/.cargo-home" CARGO_NET_GIT_FETCH_WITH_CLI=true cargo fetch --manifest-path "$C/oracle/Cargo.toml"
vars=$(env | grep '^CLMM_' || true)
# shellcheck disable=SC2086
cd "$C"
exec env $vars CARGO_HOME="$C/oracle/.cargo-home" CARGO_INCREMENTAL=0 \
    cargo test --offline --release --manifest-path oracle/Cargo.toml -- --nocapture
