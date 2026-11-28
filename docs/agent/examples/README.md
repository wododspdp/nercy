# Recorded `ops start` / `ops next` runs

Produced by `bash docs/agent/examples/record.sh` (from the repository root). Formula and fields: `docs/agent/next.md`.

| File | Run |
|---|---|
| `start.txt` | `ops start founder-ws`, then the same again — the second call refuses and writes nothing |
| `next-starter.txt`, `next-starter.json` | `ops next founder-ws` on the fresh starter: low score, no findings (the numbers are not set), quests that say what to ask the founder |
| `next-clinic.txt`, `next-clinic.json` | `ops next docs/cases/clinic/model.json --R 5 --seed 1 --warmup 1000 --horizon 8000` |
| `next-ai-placement.txt`, `next-ai-placement.json` | `ops next docs/cases/ai-placement/ --exception VIP --R 5 --seed 1 --warmup 100 --horizon 1100` |

The case models are synthetic (`docs/cases/*/README.md`); every number in `sticksOut` names the agent-fit field it was
copied from.
