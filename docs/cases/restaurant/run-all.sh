#!/usr/bin/env bash
# Runs the case through the CLI (commands follow the run table in the README). Run from the repository root: bash docs/cases/restaurant/run-all.sh
# Seed 1, R = 5, warm-up 1000 h, horizon 8000 h — the outputs are deterministic (locked by apps/web/src/contract/cases-universality.test.ts).
# out/run-pool-close23.json — a historical early version of the model, not rebuilt.
set -u
D=docs/cases/restaurant
O=$D/out
W="--R 5 --seed 1 --warmup 1000 --horizon 8000"
OPS="npx tsx scripts/ops-run.ts"
mkdir -p "$O"
(cd $D && python build-model.py model.json && python build-model.py out/variant-patience.json patience)
$OPS validate  $D/model.json --out $O/validate.json
$OPS readiness $D/model.json --out $O/readiness.json
$OPS run       $D/model.json --out $O/run.json $W
$OPS explain   $D/model.json --out $O/explain.json $W
$OPS report    $D/model.json --out $O/report.json $W
for L in cook4 courier3 waiter_lunch; do $OPS variant $D/model.json --levers $L --out $O/variant-$L.json; done
$OPS compare   $D/model.json $O/variant-cook4.json $O/variant-courier3.json $O/variant-waiter_lunch.json $O/variant-patience.json --metric leadP95 --out $O/compare.json $W
$OPS run       $O/variant-patience.json --out $O/run-patience.json $W
