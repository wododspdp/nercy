# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/) (pre-1.0: breaking changes may happen in minor versions).

## [0.2.0-alpha] - 2026-12-01

### Method v4
- Step order: collect (role interviews, the work chat, documents) → premortem → outgoing check → functions with a confirmation level and a weight → event forecasts in a registry (judge ≠ author) → decisions with a breakage signal. Forced by blind control runs on two private processes (see docs/method/CHANGES.md); those runs are not validation, and on one of the two processes the method was not better than a plain task map.
- New templates: role interview, outgoing check, task card.

### Tools
- `ops intake`: interview script per role; interview answers and a Telegram Desktop chat export → `evidence.json` (people as codes, quotes only on request and masked; each claim as said / case / record).
- `ops judge`: registry of judgment forecasts (`add`, `resolve`, `verify`, `score`, `anchor`); an append-only hash chain compatible with Python `json.dumps(sort_keys=True, ensure_ascii=False)`; the judge may not be the author; Brier score against opponents on the same events.
- `ops control`: blind control cases for the tool itself (`pack` with a hint detector, `seal` into the judge registry, `score`, `verdict`: works / does not work / cannot say).
- `--lang en` (or `NERCY_LANG`) for start, next, view, import, discover, apply-fit, backtest, readiness --voi, migrate, draft, intake, judge, control; default Russian unchanged.

## [0.1.1-alpha] - 2026-11-28

### Method v3
- The Nercy Method as a 5-step protocol: boundaries; map of work with exceptions; find the asobi (4-question test); placement with a decision per asobi (transfer / mod / keep the person); forecast and control.
- New terms: transfer, workaround, hole; protective and generative asobi. Negative outcome "no asobi found" recorded as a forecast.
- New docs: decisions.md, people.md (safety and consent), validation.md (metrics, scope, re-check triggers, validation protocol), CHANGES.md (method change log), templates/ (asobi card, role sheet, forecast record, founder summary), docs/ru/method.md.
- "On whose shoulders": sources checked and marked.

## [0.1.0-alpha] - 2026-11-28

Initial public release.

### Founder's-agent loop
- `AGENTS.md` and `skills/nercy/`: a founder gives their AI agent the repository link; the agent interviews them following the Nercy Method and runs the tools.
- `ops start <dir>`: creates a founder workspace (`nercy.json`, `model.json`, `sources.md`, `journal.md`, `data/`, `out/`); never overwrites.
- `ops next`: one "where are we" report — completeness score 0–100, what sticks out, what is missing (ranked, with the question to ask the founder), claims that cannot be made yet, next quests; with `--log`, the check against the past row by row.
- `ops view`: local read-only picture of the process; each number coloured measured / assumed / gap.
- `apps/mcp`: MCP server (stdio) exposing the same commands as tools.
- Milestone-only exports (`ops import --spans`): time between marks, labelled as waiting included.
- `ops agent-fit`: physical steps are never agent candidates; a verdict that rests on a placeholder number says "cannot say yet" and names the number.

### Method and manifesto
- Manifesto and terms: kuse, asobi, mod (`MANIFESTO.md`, `docs/method/terms.md`, Russian in `docs/ru/`).
- The Nercy Method rewritten around finding asobi and choosing mods; catalog of 28 kuse.

### Simulation engine (`packages/core`)
- Discrete-event simulation with seeded RNG, one stream per replication; same seed gives byte-identical output.
- Arrivals: rate and variability, piecewise time-of-day/week profiles, customer classes with priority, appointments with empirical lateness and no-shows.
- Stations: service-time distributions, servers, per-class and per-station times, priorities and preemption, queue-until-shift.
- People: shared pools with skills, shifts and breaks, presence probability, weighted dispatch, per-performer speed.
- Assets (rooms, equipment) with capacity and breakdowns; transits with batching, schedules and external parties; fork/join.
- Customer patience and abandonment, rework loops, routing probabilities by class and tag.
- AI agent as a step resource: speed, variability, parallel slots, escalation, hand-off, rework, cost, working hours.
- Event budget guard against runaway models.

### Model contract (`contract/`)
- Model package schema 1.0.0 with `parameters` carrying source, status, confidence and ranges.
- Single output envelope `{status, code, meta, errors[], warnings[], result}` for all commands; canonical number-with-provenance shape.
- Linter with coded warnings and hints; blocking codes for overload and uncovered shifts.
- Migration from legacy 0.x networks without changing numbers.
- Schemas for inventory, project (CPM/PERT), B2B funnel and staff-dynamics inputs.

### Data → model
- `import`: raw exports to a common event journal with a data-quality report.
- `discover`, `apply-fit`, `log`, `calibrate`, `calibrate-journal`, `backtest` with time-based holdout.
- `draft`: the whole chain in one command.

### Analysis
- `run`, `sweep`, `scenes`, `explain` (bottleneck, wait causes, levers), `report` and `--onepager`.
- `compare` with paired comparison, materiality threshold and robustness to input ranges (single and joint).
- `variant`, `directions`, `agent-step`, `slow`, `optimize`, `search`, `risks`, `money`, `lab`.
- Side modules: `inventory`, `project`, `funnel`, `staff-dynamics`.

### Trust layer
- Provenance guard over all command outputs, with an explicit whitelist of point values and known gaps.
- Recommendation gate for `search` (backtest + measured share), priors gate (≥ 3 real cases; prior never overrides a measurement), twin gate (post-deployment window only).
- Value of information per decision (`readiness --voi`) with observation counts and a stop rule.
- Hash-chained forecast registry with track record (`forecast record` / `check`).
- Live twin with CUSUM drift detection and recalibration into a new file with a migration record.
- `ask`: natural-language front end where every number in the LLM's plan and retelling is checked by code.
- Field questions and answers (`field-questions` / `field-answers`) that bring measurements back with source and interval.

### Cases and docs
- Synthetic cases: clinic, autoservice, restaurant, warehouse + last-mile delivery, make-to-order manufacturing, B2B sales, synthetic event log. Each has sources for every number, a list of known gaps and recorded outputs.

### Known limitations
- CLI output text is in Russian; English output is in progress.
- Code comments partly in Russian; large modules not yet split.
- License not final.
