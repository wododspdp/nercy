#!/usr/bin/env bash
# Runs the case through the CLI. Run from the repository root: bash docs/cases/b2b-sales/run-all.sh
# Network: warm-up 8 weeks, horizon 34 weeks (a 26-week window), 5 replications, seed 1. funnel uses its own window (in meta).
set -u
D=docs/cases/b2b-sales
O=$D/out
W="--R 5 --seed 1 --warmup 1344 --horizon 5712"
mkdir -p "$O"
node $D/build-net.mjs
npx tsx scripts/ops-run.ts validate  $D/net.json --out $O/validate.json
npx tsx scripts/ops-run.ts readiness $D/net.json --out $O/readiness.json
npx tsx scripts/ops-run.ts run       $D/net.json --out $O/run.json $W
npx tsx scripts/ops-run.ts run       $D/net-nopatience.json --out $O/run-nopatience.json $W
npx tsx scripts/ops-run.ts funnel    $D/funnel.json --out $O/funnel.json --R 5 --seed 1
npx tsx scripts/ops-run.ts explain   $D/net.json --out $O/explain.json $W
npx tsx scripts/ops-run.ts report    $D/net.json --out $O/report.json $W --date 25.11.2026
for L in ae4 sdr3 prop_tpl; do npx tsx scripts/ops-run.ts variant $D/net.json --levers $L --out $D/net-$L.json; done
V="$D/net-nopatience.json $D/net-daily-meeting.json $D/net-ae4.json $D/net-sdr3.json $D/net-prop_tpl.json"
npx tsx scripts/ops-run.ts compare   $D/net.json $V --metric lossShare --out $O/compare-loss.json $W
npx tsx scripts/ops-run.ts compare   $D/net.json $V --metric leadMean  --out $O/compare-mean.json $W
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));require("fs").writeFileSync(process.argv[2],r.result.markdown)' $O/report.json $O/report.md
