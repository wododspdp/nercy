#!/usr/bin/env bash
# Runs the case through the CLI. Run from the repository root: bash docs/cases/manufacturing/run-all.sh
# Window: warm-up 2 weeks, horizon 12 weeks (in hours), 5 replications, seed 1 — the outputs are deterministic.
set -u
D=docs/cases/manufacturing
O=$D/out
W="--R 5 --seed 1 --warmup 336 --horizon 2016"
mkdir -p "$O"
node $D/build-net.mjs
npx tsx scripts/ops-run.ts validate  $D/net.json            --out $O/validate.json
npx tsx scripts/ops-run.ts readiness $D/net.json            --out $O/readiness.json
npx tsx scripts/ops-run.ts run       $D/net.json            --out $O/run.json $W
# as intended (a rush order preempts cutting): validate accepts it, run refuses
npx tsx scripts/ops-run.ts validate  $D/net-preempt.json    --out $O/validate-preempt.json
npx tsx scripts/ops-run.ts run       $D/net-preempt.json    --out $O/run-preempt.json $W
npx tsx scripts/ops-run.ts explain   $D/net.json            --out $O/explain.json $W
npx tsx scripts/ops-run.ts report    $D/net.json            --out $O/report.json $W --date 25.11.2026
for L in asm5 cut_fast; do npx tsx scripts/ops-run.ts variant $D/net.json --levers $L --out $D/net-$L.json; done
V="$D/net-stock.json $D/net-saturday.json $D/net-asm5.json $D/net-cut_fast.json"
npx tsx scripts/ops-run.ts compare   $D/net.json $V --metric leadP95  --out $O/compare-p95.json  $W
npx tsx scripts/ops-run.ts compare   $D/net.json $V --metric leadMean --out $O/compare-mean.json $W
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));require("fs").writeFileSync(process.argv[2],r.result.markdown)' $O/report.json $O/report.md
