# `ops start` and `ops next` — the founder's workspace and the "where are we" report

Part of the founder's-agent loop (`docs/agent/INTERFACE.md`). The agent runs these; the founder only answers.

```
ops start <dir> [--title "…"] [--json]
ops next  <model.json | workspace-dir> [--json] [--log <events.csv>] [--voi] [--exception <class>] [--out f]
          [--R n] [--seed n] [--warmup t] [--horizon t]
```

## `ops start`

Creates `nercy.json`, `model.json`, `sources.md`, `journal.md`, `data/`, `out/` (layout in INTERFACE.md).
`model.json` is a minimal **valid** package: one arrival → one step `STEP1` → exit. Its values are engine
placeholders; **every** number is marked `status: "gap"` with the question to ask the founder (`question`, `askWhom`).
So nothing downstream treats them as facts: readiness says "not set", `ops next` shows no findings from them.

It never overwrites: if any of `nercy.json`, `model.json`, `sources.md`, `journal.md` already exists in `<dir>`, the
command refuses (`status: refused`, code 1, `E_WORKSPACE_EXISTS`) and writes nothing. An existing empty directory, or
one holding only the founder's own files (exports), is fine. `nercy.json` is written last — its presence means the
workspace is complete.

## `ops next`

Input: a model file, a workspace (a directory with `nercy.json`; the model is its `model` field), or any directory with
`model.json` (read, but nothing is written into it). Runs the existing commands and passes their outputs to the pure
function `buildNextReport` (`apps/web/src/logic/next-report.ts`, reused by the UI and MCP):

| Input | Used for |
|---|---|
| `ops validate` (lint) | validation part; "fix the model" quest |
| `ops readiness` | numbers part, flow arrivals, the "missing" core list, the `answer-confident` claim |
| `ops agent-fit` (`--exception` passes through) | boundaries exits, exceptions part, all `sticksOut`, step claims, ranking by step rank |
| `ops explain --no-levers` | bottleneck fallback when agent-fit refuses |
| `ops readiness --voi` (only with `--voi`, it costs a set of runs) | ranks `missing` first by EVPPI, fills `valueOfInformation` |
| `ops backtest --log` (only with `--log`) | validation part, `forecast` and `recommend-variant` claims; its rows (what matched, what did not) go to `result.backtest` and the text |

A refusal of any of them is not a crash: it is listed in `result.inputs` and as a `W_NEXT_INPUT` warning, and the
parts that need it score 0 with the reason.

Output: without `--json` — a short human summary (Russian by default; English with `--lang en` or `NERCY_LANG=en`) ending with the quests; with
`--json` — the envelope, command `ops next` (schema: `contract/output.schema.json` `$defs/next`). In a workspace the
envelope is also written to `<dir>/out/next.json`.

### The completeness formula

Deterministic: counts and marks of the model and the outputs above, no run noise except where a part reads a run
output (agent-fit `routeByData` and exception routes are read from the model, not from a simulation).

```
score = round( Σ_part weight_part · mean(checks_part) )         (weights sum to 100)
part.score = round(100 · mean(checks))                           (shown per part; the total uses unrounded means)
```

| Part | Weight | Checks (each 0…1) |
|---|---|---|
| `boundaries` | 15 | **labels** — share of steps with a label different from the id · **input-kind** — share of steps with `agentFit.inputKind` · **exits** — share of steps whose exits are one edge or set by data (agent-fit `signals.routeByData`: class / condition / window on every forward edge); 0 if agent-fit refused |
| `flow` | 20 | **arrivals** — entry flow `source.lambda` set (> 0, mark not `gap`) · **routing** — share of steps with a path to the exit · **steps** — 1 for ≥ 3 steps, 0.5 for 2, 0 for 1 (one step is a placeholder, not a process) |
| `numbers` | 35 | **sourced** — Σ w·credit / Σ w over readiness `params`; credit by mark: measured (incl. journal) 1, interview 0.5, assumed 0.2, gap / no mark 0; an unmarked class flow `class.<id>.lambda` documented in `assumptions[]` (its `paths` name it, `class.<id>.profile`, `source.lambda` or `source.profile`) counts as assumed (0.2) and is reported as "описано в assumptions[]", not "без метки"; w = 2 for core numbers (step times, entry flow, presence, class time — readiness `core`), 1 otherwise |
| `exceptions` | 10 | **described** — at least one exception made visible: an exception route (agent-fit `exceptions.routes`: small branch without a rule or declared bypass), an `informalPaths[]` entry, a class-specific exit (`probByClass` / `classes` on an edge), a step with `preemption`, a class more important than the least important one (`priority`) · **reasons** — 1 − noReason / (routes + informal paths + class exits + preemption steps + priority classes): only routes can lack a reason (an informal path has its description, a class rule is the class); 0 with nothing to check · **priced** — 1 if the exception price was computed (`--exception <class>`), else the share of routes that are declared bypasses with `risks` in `costs.bypass` |
| `validation` | 20 | **lint** — 1 clean, 0.5 warnings only, 0 errors · **backtest** — 1 verdict «похоже», 0.5 «частично», 0 otherwise or no journal |

The weights and credits are choices of the method (constants `NEXT_WEIGHTS`, `NUMBER_CREDIT`, `CORE_WEIGHT`), not
measurements; the formula string is printed in `result.completeness.formula`. Without a journal the validation part
cannot exceed 50: a model that was never compared with the past is not "validated".

Worked example — the `ops start` starter: boundaries (0 + 0 + 1)/3 = 33, flow (0 + 1 + 0)/3 = 33, numbers 0,
exceptions 0, validation (0.5 + 0)/2 = 25 → (15·⅓ + 20·⅓ + 0 + 0 + 20·¼)/100 → **17**.

### What sticks out

At most five findings, the bottleneck first, the rest by agent-fit's gain score. Kinds and where they come from:

| Kind | Source (agent-fit field) |
|---|---|
| `bottleneck` | `topConstraint`: the step's `load` band and the `constraint.probe` delta (speed the step up ×probeSpeed) |
| `overproduction` | `steps[].agent.overproduction[]` with `status: active` — the queue growth band at the approver |
| `queue-moves` | `steps[].agent.variants[].queueMoved` (not already reported as overproduction) |
| `formalize-first` | flagged `boundaries[]` with a better gain (input standard), `formalize-first` steps with a better gain |
| `exception-cost` | `exceptionPrice` (`--exception <class>`): the class share and the others' lead-time delta |
| `other` | scattered exceptions: route counts |

Every number is in the `provNum` form plus a unit: `{value, ci: {lo, hi} | point: "input"|"count", unit, source: {kind, from}}`,
where `from` names the output field. Nothing is computed here. A finding is **not shown** when the numbers it rests on
are not set: entry flow `gap` → no findings at all; a step whose time is `gap` → no findings about that step. Findings
on assumed numbers carry `hypothesis: true`.

### Missing, locked, quests

`missing` is ranked: (1) numbers with EVPPI > 0 from `--voi`, in VOI order; (2) readiness core numbers not measured —
entry flow, then the bottleneck step's time, then by agent-fit step rank; (3) structure the founder must describe —
`steps` (fewer than 3 or unlabelled), `exceptions` (none in the model), `inputKind`, `log` (no journal), `money` (no
revenue / cost of delay), `nature` (steps agent-fit cannot class until the founder says whether the work is physical
or information work — `agentFit.physical`), `informal-decision` (informal paths with `decision: "undecided"`),
`pilot:<step>` for agent candidates. A number with a `conflict` mark and `statements` is asked first after the VOI items
(`howToGet: ask`, `askFounder`: "Основатель говорит 1 ч; данные (…) показывают 0,85 ч — что верно?"), and its current
state in `locked` is "противоречие", never the source kind. An unmarked class flow documented in `assumptions[]` is not
asked for again (it needs a mark, named in `locked`). Each item has `howToGet` (ask / export / measure /
observe), `askFounder` (the package mark's `question` when present) and `unlocks` — the claims it is a need of.

`locked` lists claims that cannot be made yet with what they need: `answer-confident`, `bottleneck:<step>`,
`fit:<step>` (agent-fit class while the step is a hypothesis; for an `undetermined` step the claim is "годится ли для
ИИ-агента" with agent-fit's `needs` — a `gap` number or `nature:<step>`; `physical` and `no-gain` steps make no claim),
`agent:<step>` (only for an agent candidate; always needs a pilot — agent numbers
are assumptions of `contract/agent-fit.json`), `money`, `forecast`, `exception-cost`, `recommend-variant` (models with
levers). A claim whose needs are all met is simply absent.

`quests` — at most three, in this order of priority: fix lint errors; interview the founder about structure; get the
numbers (with the `ops import … → ops next --log` command when an export is the way); compare with the past; translate
into money. Paths in a quest's `command` are relative to the directory `ops` runs in (the repository root) and spell
the workspace out, e.g. `ops next ../acme-ops --log ../acme-ops/data/events.csv`.

`gaps` passes through the package's parameter marks (`path, status, source, confidence, question?, askWhom?`).

Recorded runs: `docs/agent/examples/`.
