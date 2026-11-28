#!/usr/bin/env bash
# Records the ops start / ops next examples. Run from the repository root: bash docs/agent/examples/record.sh
# The starter workspace is created in a temporary directory (relative name founder-ws, so no absolute paths leak into
# the outputs); the case runs use small fixed run settings so they are reproducible and quick.
set -eu
ROOT=$(pwd)
E=$ROOT/docs/agent/examples
OPS="$ROOT/node_modules/.bin/tsx $ROOT/scripts/ops-run.ts"
T=$(mktemp -d)
( cd "$T"
  $OPS start founder-ws > "$E/start.txt"
  # a second start refuses and writes nothing
  $OPS start founder-ws >> "$E/start.txt" 2>/dev/null || echo "(код выхода $?)" >> "$E/start.txt"
  $OPS next founder-ws --R 2 --seed 1 --warmup 50 --horizon 300 > "$E/next-starter.txt" 2>/dev/null
  cp founder-ws/out/next.json "$E/next-starter.json" )
rm -rf "$T"
$OPS next docs/cases/clinic/model.json --R 5 --seed 1 --warmup 1000 --horizon 8000 --out "$E/next-clinic.json" > "$E/next-clinic.txt" 2>/dev/null
$OPS next docs/cases/ai-placement/ --exception VIP --R 5 --seed 1 --warmup 100 --horizon 1100 --out "$E/next-ai-placement.json" > "$E/next-ai-placement.txt" 2>/dev/null
echo "готово: $E"
