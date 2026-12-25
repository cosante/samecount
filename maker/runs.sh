#!/bin/sh
# Every walk-forward run of the README's tables, one after another.
cd "$(dirname "$0")" || exit 1
#       name           venue latency share fee tx-cost
./walk.sh clmm-base     clmm  1  20000 400 2000
./walk.sh bins-base     bins  1  20000 400 2000
./walk.sh clmm-arb-only clmm  1      0 400 2000
./walk.sh clmm-latency3 clmm  3  20000 400 2000
./walk.sh clmm-share5k  clmm  1   5000 400 2000
./walk.sh bins-arb-only bins  1      0 400 2000
./walk.sh bins-latency3 bins  3  20000 400 2000
./walk.sh bins-share5k  bins  1   5000 400 2000
