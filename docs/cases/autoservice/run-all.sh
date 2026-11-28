#!/usr/bin/env bash
# Runs the case through the CLI (commands follow the run table in the README). Run from the repository root: bash docs/cases/autoservice/run-all.sh
# Seed 1, R = 5, warm-up 1000 h, horizon 8000 h — the outputs are deterministic (locked by apps/web/src/contract/cases-universality.test.ts).
set -u
D=docs/cases/autoservice
O=$D/out
W="--R 5 --seed 1 --warmup 1000 --horizon 8000"
OPS="npx tsx scripts/ops-run.ts"
mkdir -p "$O"
$OPS validate  $D/model.json --out $O/validate.json
$OPS readiness $D/model.json --out $O/readiness.json
$OPS run       $D/model.json --out $O/run.json $W
$OPS explain   $D/model.json --out $O/explain.json $W
$OPS report    $D/model.json --out $O/report.json $W
for L in hire_mech late_shift; do $OPS variant $D/model.json --levers $L --out $O/variant-$L.json; done
# variant-faster_parts-manual.json — a hand-written variant (cannot be expressed by a lever, see README)
$OPS compare   $D/model.json $O/variant-hire_mech.json $O/variant-late_shift.json $O/variant-faster_parts-manual.json --metric leadP95 --out $O/compare.json $W
