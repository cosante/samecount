#!/bin/sh
# walk.sh <name> <clmm|bins> <latency-s> <share-ppm> <fee-ppm> <tx-cost-micro>  ->  results/<name>.txt
cd "$(dirname "$0")" || exit 1
name=$1; shift
mkdir -p results
nice -n 10 ./out/maker walk "$@" data/sol-2026-12-??.bin | cat > "results/$name.txt"
