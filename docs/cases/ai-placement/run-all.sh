#!/usr/bin/env bash
# Case "Where to put an AI agent" — a run through the CLI. Run from the repository root: bash docs/cases/ai-placement/run-all.sh
# Seed 1, R = 5, warm-up 100 h, horizon 1100 h — the outputs are deterministic (locked by apps/web/src/cli/ops-agent-fit.test.ts).
set -u
D=docs/cases/ai-placement
O=$D/out
W="--R 5 --seed 1 --warmup 100 --horizon 1100"
OPS="npx tsx scripts/ops-run.ts"
mkdir -p "$O"
node $D/build-net.mjs
$OPS validate  $D/model.json --out $O/validate.json
$OPS explain   $D/model.json --out $O/explain.json $W
# the main part: a class for every step; step 0 "boundaries"; the price of the "special client" exception (the text goes to stderr)
$OPS agent-fit $D/model.json --exception VIP --out $O/agent-fit.json $W 2> $O/agent-fit.txt
# gate demonstration: four steps and the flow are "read off the ticket system" (the same numbers, tagged "measured")
$OPS agent-fit $D/model-measured.json --exception VIP --out $O/agent-fit-measured.json $W 2> $O/agent-fit-measured.txt
echo "готово: $O"
