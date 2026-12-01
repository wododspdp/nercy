# Architecture

This document is a map for someone opening the repository for the first time. It describes the layout, the data flow, the model format and the tests. For the trust rules and where they are enforced, see [MANIFESTO.md](MANIFESTO.md).

> Readability note: many source comments are still in Russian, and several modules are large (the simulator core is one file of several thousand lines). Splitting modules and translating comments is ongoing work. The map below is meant to be accurate *now*, before that work is done.

## Repository map

pnpm workspace (`pnpm-workspace.yaml`: `packages/*`, `apps/*`), TypeScript, ES modules.

| Path | What lives there |
|---|---|
| `packages/core` | The DES engine. Pure TypeScript, no DOM. `sim.ts` (event loop, stations, pools, shifts, assets, transits, patience, breakdowns), `rng.ts` (seeded RNG), `distribution.ts`/`dist.ts` (service-time distributions), `replicate.ts` (replications), `staffing.ts`, `resources.ts`, `assets.ts`. |
| `packages/analytic` | Closed-form references and statistics: queueing formulas (M/M/c, Erlang-A, Kingman, priority, fork/join), inventory, LP, Markov, SPC/CUSUM, forecasting, TOC, tolerances. Used for cross-checks and overlays, and as test oracles for the engine. |
| `packages/solver` | Approximation, screening, fitting and a problem bank built on `core` + `analytic`. |
| `packages/tasks` | Task DSL (zod schemas) and curated problem packs for the training/UI side. |
| `apps/web/src/cli` | The `ops` CLI. `ops-run.ts` is the hub (argument parsing, `OPS_USAGE`, dispatch); larger commands have their own `ops-<name>.ts`. `envelope.ts` builds the common output envelope. |
| `apps/web/src/logic` | Domain logic shared by the CLI and the UI: model import (`sandbox.ts`), comparison (`scenarios.ts`, `materiality.ts`, `robustness.ts`), search, VOI, twin, priors, holdout/backtest, calibration, import adapters, `ask-*` (LLM plan and retelling checks). |
| `apps/web/src/contract` | Model-package validation (`validate.ts`, against `contract/package.schema.json`), the linter (`lint*.ts`), migration 0.x → 1.0 (`migrate.ts`), and the provenance guard (`provenance-guard.ts` + whitelist). |
| `apps/web/src` (rest) | React + Vite visual designer (canvas, stores, workers). The CLI uses the same store (`sandbox-store.ts`) as the UI's "run" button, so the CLI and the UI run the same code. |
| `apps/proxy` | Optional Fastify server for LLM calls used by the UI's explanation features. The engine does not need it. |
| `contract/` | JSON Schemas: `package.schema.json` (model package), `output.schema.json` (CLI envelope), plus `funnel`, `inventory`, `project`, `staff-dynamics` inputs, `search-gate.json` (gate thresholds), `dictionary.md`, `recipes.md` (how to express real-world process facts in the format), `examples/valid` and `examples/invalid`. |
| `docs/cases/` | Synthetic cases (clinic, autoservice, restaurant, warehouse-delivery, manufacturing, b2b-sales, synthetic-log). Each has a `README.md` with a source table for every number, a `GAPS.md` listing what the model gets wrong or cannot express, a `run-all.sh`, and recorded outputs in `out/`. |
| `docs/priors/cards/` | Example prior cards per industry (input format for `ops priors build`). They are synthetic, so they do not pass the priors gate. |
| `docs/reference/` | Reference material (currently in Russian): import adapters and their rules, event-log import checks, and a corpus of operations-management results (Little, Kingman, …) checked against primary sources. The corpus is the only allowed source for reference data in `packages/tasks`. |
| `scripts/` | `ops-run.ts` (CLI entry point used by `pnpm ops`), `test-full.ts` (memory-budgeted full test run), benchmarks, synthetic log generator. |
| `tools/` | Mutation-testing scripts and cross-validation helpers. |

## Data flow

```mermaid
flowchart LR
  raw[Raw export / CSV / journal] -->|ops import| ev[Common event journal]
  ev -->|ops discover --holdout| draft[Draft model]
  draft -->|ops apply-fit / log / calibrate| pkg[Model package 1.0]
  hand[Hand-written model] --> pkg
  pkg -->|ops validate / readiness| chk{Valid? Confident?}
  chk --> sim[ops run / explain]
  chk --> cmp[ops variant → compare]
  chk --> srch[ops search / optimize]
  chk --> risk[ops risks / money]
  ev -->|ops backtest| srch
  pkg -->|readiness --voi| voi[What to measure next]
  voi -->|field-questions / field-answers| pkg
  sim --> rep[ops report / --onepager / lab]
  cmp --> rep
  srch --> rep
  pkg -->|forecast record| reg[(Forecast registry)]
  ev -->|forecast check / twin| reg
  ev -->|ops twin --recal-out| pkg2[New model file + migration record]
```

`ops draft` runs the import → discover → apply-fit → validate → backtest → readiness chain in one command and writes every intermediate file into a directory.

Inside a single run:

1. The CLI parses arguments strictly. Unknown flags, duplicates and values like `30abc` are argument errors (exit 2); they are never silently replaced by defaults.
2. The package is validated against the schema, then linted (codes `L0xx`). Blocking codes (overload, shifts that cannot cover the flow) stop the run with `status: invalid`.
3. The package is converted to the engine's network config (`logic/sandbox.ts` → `toNetworkCfg`).
4. Replications run with one RNG stream each, either in a worker pool or synchronously, with the same numbers either way. An event budget guards against runaway models.
5. Results are aggregated with confidence intervals across replications and wrapped in the envelope `{status, code, meta, errors[], warnings[], result}`. `meta` records engine and contract versions, seed, replications, window and a network hash, and no wall-clock time, so equal inputs give equal bytes.
6. The file is written atomically (temp file + rename). Human-readable notes go to stderr.

## Model format

- **Input:** `contract/package.schema.json` (JSON Schema 2020-12), contract version `1.0.0`. Top level: `kind`, `contractVersion`, `manifest` (id, title, hashes, anonymized flag), `model`, `parameters`, `assumptions`.
  - `model`: `timeUnit`, `source` (arrival rate, variability, time-of-day profile, classes with priority/appointments), `stations` (service time, servers, staffing, pool, needed assets, outgoing edges with probabilities by class or tag), `resources` (people, skills, shifts, breaks), `assets`, `transits` (travel/batch/external), `departments`, `costs`, `levers` (named changes used by `variant`, `optimize`, `search`).
  - `parameters`: keyed by path (for example `THER.serviceMean`), each with value, `source`, `status`, `confidence`, optional range and note. This is where provenance starts.
  - `assumptions`: free-text assumptions with origin.
- **Schema checks form, not meaning.** Branch probabilities, reachability, load ≥ 1, a parameter without a source, or a mismatch between `model` and `parameters` are found by the linter, with codes and hints.
- **Versioning:** contract changes come with an automatic migration (`ops migrate`, `contract/migrate.ts`); numbers do not change during migration.
- **Output:** `contract/output.schema.json`. One envelope for all commands. `status` is one of `ok`, `invalid` (input rejected), `refused` (input valid, but the result cannot be computed honestly, for example a gate or budget), `error` (arguments, unreadable file). `$defs/provNum` is the canonical "number with provenance" shape.

## Tests

- **Runner:** vitest. `pnpm test` runs all `*.test.ts` in `packages/*` and `apps/*`, except perf (`pnpm test:perf`) and slow (`*.slow.test.ts`, `pnpm test:slow`) tests. Files are ordered most expensive first by a custom sequencer.
- **Size:** the suite has several hundred test files and thousands of tests, and many of them run real simulations. Some single files take close to a minute. Plan for a long run on a laptop.
- **Memory budget:** `pnpm test:full` (`scripts/test-full.ts`, budgets in `vitest.budget.ts`) runs a light stage with limited workers and heap, then the known memory-heavy files one at a time. It fails if any file exceeds its stage budget. Use it on machines with limited RAM. It is not part of CI.
- **Bit-for-bit locks:** case outputs recorded in `docs/cases/*/out` must be reproduced exactly by the CLI, and the same seed must give identical bytes (`apps/web/src/contract/cases-universality.test.ts`, `packages/core/src/determinism.test.ts`, template locks).
- **Analytic cross-checks:** engine results are compared to closed-form queueing results where these exist (M/M/1, M/M/c, Little, Kingman, priority conservation).
- **Mutation testing:** scripts in `tools/mutate-*` change guarded conditions one at a time and confirm that the relevant locks fail. Mutation runs only mean something on a green baseline.
- **Provenance guard:** runs over command outputs in the regular suite (a subset of cases) and in the slow suite (all cases, heavy commands).

## Where to start reading

1. `contract/recipes.md` and `contract/package.schema.json`: what a model *is*.
2. `docs/cases/clinic/README.md` and `model.json`: one complete model, with a source for every number.
3. `apps/web/src/cli/ops-run.ts`: the CLI hub. `OPS_USAGE` at the top lists every command; dispatch shows which file implements each one.
4. `apps/web/src/cli/envelope.ts`: the output envelope every command returns.
5. `apps/web/src/logic/sandbox.ts`: how a package becomes an engine network.
6. `packages/core/src/sim.ts` (with `rng.ts`, `replicate.ts`): the engine. It is large; start from the exported config types and the run entry point.
7. `apps/web/src/logic/scenarios.ts` + `robustness.ts` + `apps/web/src/contract/provenance-guard.ts`: how comparisons are judged and how output numbers are policed.
