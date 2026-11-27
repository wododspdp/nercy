#!/usr/bin/env bash
# Прогон кейса через CLI. Запуск из корня репозитория: bash docs/cases/warehouse-delivery/run-all.sh
# Окно: разогрев 1 неделя, горизонт 5 недель (часы), 5 повторов, сид 1 — выходы детерминированы.
set -u
D=docs/cases/warehouse-delivery
O=$D/out
W="--R 5 --seed 1 --warmup 168 --horizon 840"
mkdir -p "$O"
node $D/build-net.mjs
npx tsx scripts/ops-run.ts validate  $D/net.json            --out $O/validate.json
npx tsx scripts/ops-run.ts readiness $D/net.json            --out $O/readiness.json
npx tsx scripts/ops-run.ts run       $D/net.json            --out $O/run.json $W
npx tsx scripts/ops-run.ts explain   $D/net.json            --out $O/explain.json $W
npx tsx scripts/ops-run.ts report    $D/net.json            --out $O/report.json $W --date 25.11.2026
npx tsx scripts/ops-run.ts variant   $D/net.json --levers night3 --out $D/net-night3.json
npx tsx scripts/ops-run.ts compare   $D/net.json $D/net-3waves.json $D/net-am7.json $D/net-night3.json --metric leadP95  --out $O/compare-p95.json  $W
npx tsx scripts/ops-run.ts compare   $D/net.json $D/net-3waves.json $D/net-am7.json $D/net-night3.json --metric leadMean --out $O/compare-mean.json $W
node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));require("fs").writeFileSync(process.argv[2],r.result.markdown)' $O/report.json $O/report.md
