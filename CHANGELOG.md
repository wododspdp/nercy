# Changelog

Two parts. **Method versions** — what the method finds and how, what was closed and why, including removed signals; every change of a rule or a threshold bumps the catalog version (`catalog/catalog.json`, `catalog/versions.json`, checked by `pnpm proof`). **Tool** — changes to the `ops` command line, below. The reasoning behind each method version, with the case that forced it: [docs/method/CHANGES.md](docs/method/CHANGES.md).

# Method versions

## Catalog 1.0.0 — method v5 — 2026-12-01

**What it is.** A base for the founder's agent: a minimum standard any business needs, and twelve signs of quiet breakage (P1–P12) that the tool computes from the business's own systems, read-only. Each sign is a record in `catalog/catalog.json`: code, rule, threshold, data, question, check of the fix, whether a placement (script / agent / person with a stand-in) is recommended.

**Rules now (depth first).** P1 a single recipient of alarms, P2 a signal without an answer, P7 an account or key on a person. The other nine are skeletons: the data they need is known, the rule is not built, and every report lists them as blind zones. No card does not mean no problem.

**Severity is derived, not assigned:** high from a share of the flow ≥ 20 %, or a past failure found after ≥ 3 days, or money through the point without a rule; medium from ≥ 5 % or any past failure; unknown when the volume is not known (then a question is asked).

**What counts is what is resolved.** A finding without the owner's decision counts as zero. `fixed` only when a rescan shows the sign gone; `accepted_risk` only with who decided, why and when to review. The two shares are reported separately.

**Closed and why.**
- *v4 "a guide to thinking"* — on two private businesses it did not beat the simplest baseline, a premortem by the same agent (won 1 of 4 tests). The bottleneck was information, not reasoning; hidden work of systems is not in the chat. Replaced by signs computed from the data.
- *Weights and confirmation levels on every function* — removed; severity lives only on cards that need a decision.
- *Guessing roles from chat signals in `ops intake`* — 35 % against known roles where 70 % was the bar. The role signals (tagged posts, mentions) are candidates for removal if `intake` loses to an agent reading the same chat; until then they are not developed.
- *Business-type profiles and templates* — postponed: a type template is a hypothesis until it is checked on three businesses of the type.
- *The simulation module* (draft, run, compare) — frozen: not developed and not removed until the owner decides; it takes part in no stage and has no opponent. Its code stays in `apps/` and `packages/` because the v5 commands share that code; its documents moved to `archive/`.

**Removed signals.** None in 1.0.0. A sign that loses to an agent without the tool on the same data is removed, with the reason recorded here.

**Not proven yet.** The tests above are not evidence that v5 works. The stop-test on one real business did not pass: judged blind against a key of 39 points, top 20 findings each, the agent alone scored 9.2 on average over three runs, the agent asked for a premortem 10.7, the tool 0.5 (the criterion was the tool ahead of the agent alone by at least 2). By the criterion the plan is reviewed before anything else is built; the proof is planned on a third business the author does not know from the inside, with an answer key made by someone else and the catalog frozen before the run. Published results: [evidence/SUMMARY.md](evidence/SUMMARY.md).

## Method v4 — 2026-11-30
Outgoing check for anything switched off, changed or handed over; the premortem as the first wide pass; confirmation levels and weights on functions; forecasts with a judge who is not the author. Forced by blind control runs on two private processes. Superseded by v5.

## Method v3 — 2026-11-28
Workaround of a system defect and the abuse point; "no effect observed" separated from "effect not measured". Forced by a retrospective pilot on one private process.

## Method v2 — 2026-11-28
Five steps instead of seven; the asobi test; the decision table; validation protocol. Editorial, no case.

## Method v1 — up to 2026-11-28
The seven-step order of work.

# Tool

## [Unreleased]

### v5 diagnostic, stage 2: the common schema, adapters, P2, severity by rule
- Contracts: `nercy-schema` (version 2: automations, performers, accounts, recipients of signals, events) and `adapter-manifest` (period, read, not read, volume, masking, the volume through the point and the whole flow); `connect` version 2 (sources with adapters; version 1 unchanged); `signals` and `signal-card` version 2.
- `ops connect`: runs adapters and checks every output — the schemas, a complete manifest, evidence on every record, no key-like strings, no e-mails or phone numbers, no names in code fields, `--repeat` byte check; a source that fails loses its output and never reaches `signals`.
- Adapters: built-in `telegram_json`, `whatsapp_txt`, `csv` (by a description of the columns); repository examples [adapters/amocrm/](adapters/amocrm/adapter.ts) and [adapters/inventory/](adapters/inventory/adapter.ts) (configs, cron, compose, scheduled tasks), with synthetic fixtures only.
- `ops signals`: `--ws <dir>` reads a workspace's checked adapter outputs, `--date`, top 20 by default. P2 (a signal without an answer) has a rule. Severity is derived, never assigned: share of the flow ≥ 0.20, a precedent found after ≥ 3 days, or money without a rule → high; share ≥ 0.05 or any precedent → medium; a known share → low; otherwise unknown with a question about the volume (`severity` key of the parameters; `severity_basis`). Cards carry `volume`, `precedent`, `dates`, `placement`. `signals.json` gains `blind[]` and `questions[]` (each with the cards its answer closes, ranked by how many); `cards.md` opens with blind zones, then questions, then cards. P7 lost its `highAt` threshold.
- Docs: AGENTS.md protocol (blind zones first, questions by the cards they close, the agent never deletes a card), signals.md (P2, the severity rule), INTERFACE.md; the synthetic case gains a version-2 workspace.

### v5 diagnostic, stage 1 (depth first: P1 and P7)
- `ops connect <dir>`: checks the sources of `<dir>/connect.json` (`schema/connect.schema.json`) against their adapter's contract — `connected` / `missing` / `invalid` / `unchecked` — and which signs can run; writes only its own block of `sources.md`; paths outside the workspace → `E_CONNECT_PATH`.
- `ops scan`: checks and normalises an `automation_map` (`schema/automation-map.schema.json`), a file or a folder.
- `ops signals`: signs P1–P12 over the normalised formats → `signals.json` (`schema/signals.schema.json`, cards per `schema/signal-card.schema.json`) and `cards.md`. Rules for P1 (a single recipient of alarms) and P7 (an account on a person); the rest report `E_SIGNAL_NO_DATA` or `W_SIGNAL_SKELETON`. `cards.md` opens with blind zones; source text is escaped as data. Thresholds via `--params`.
- `ops rescan`: what disappeared and appeared between two runs, by stable `key`; a sign that did not run is `unchecked`, never `gone`.
- `ops answers`: people's answers change card statuses (`open | asked | confirmed | false | fixed | accepted_risk`) only with a reason and a date, kept in `history`; cards are never deleted; `fixed` only with an `ops rescan` showing the sign gone; `accepted_risk` needs `decided_by`, `why`, `review_by`. Fixed and accepted-risk shares reported separately.
- Contracts: `automation-map`, `manual-map`, `signal-card`, `signals`, `knowledge-card`, `connect` schemas; `meta.tool` in `output.schema.json` gains the five commands.
- Docs: [docs/method/signals.md](docs/method/signals.md) (catalog), signal-card and knowledge-card templates, AGENTS.md rewritten for the v5 protocol (the v4 steps moved to [docs/agent/model-loop.md](docs/agent/model-loop.md)), INTERFACE.md, CHANGES.md "v5 — why", synthetic case [docs/cases/synthetic-signals/](docs/cases/synthetic-signals/README.md).

Gaps found when the tool was first applied forward to two live businesses (01.12).

### `ops judge`
- `add`: `--window-start`, `--measure`, `--undecided-rule`, `--case`, `--judge-access yes|no|unknown`, `--text-file` (text from a file; `%` survives Windows `cmd`); new keys are written only when given, Python-compatible. `result.seq`; `W_JUDGE_EXTREME_P` for `--p 0` / `--p 1`; `W_JUDGE_WINDOW_OPEN`.
- `oppose`: a later opponent as its own `opponent_forecast` record, only before the window opens (or the deadline) and before the outcome.
- `resolve` before the window start warns `W_JUDGE_EARLY`, the same code as before the deadline.
- `score`: later opponents scored against the author on the shared events only; `--case`, `--case-prefix` and `byCase` keep two businesses apart (`W_JUDGE_MIXED_CASES`); `judgeAccess` with the open judgments at risk of "cannot say" (`W_JUDGE_ACCESS`).
- `ops judge --help` and `ops judge <sub> --help` print the judge usage, not the general one.

### `ops intake`
- Telegram forum groups: a reply to the topic-creation message is the topic, not a reply; each message has its topic; `S_TOPICS` and `topics[]`; the reply network uses real replies only.
- `S_TAGGED_POSTS`: hashtag posts per person and ISO week, top tags (`--tags`); such posts are not counted as commitments or assignments.
- Hub: share ≥ max(`--hub-share`, 2 / people in replies) or top-k by replies received (`--hub-top`, default 2); absolute numbers in the item. A chat where nobody reached 40 % of replies now has a hub.
- `interviews`: `record` only for a reference to a primary record (`msg:id`, a link, `file:line`), otherwise `case`; optional `source` column, `secondary` lowers a claim to `said`.

### `ops intake chat` — after the first forward check on live chats (T2: 35 % of signals matched the known roles, the bar is 70 %)
- Fixed: `--tags` compares in lower case with ё = е (`--tags приём` lost every `#прием`).
- Fixed: `--tags` changed other signals. A message with any hashtag (a post-act) is now left out of commitments and assignments whether its tag is listed or not; `--tags` filters `S_TAGGED_POSTS` only. Output change: such a post no longer counts as `S_COMMITMENT` / `S_ASSIGNMENT` under `--tags`.
- Node, two measures (`S_HUB` kept as it was): `S_ADDRESSED` (replies + @-mentions received, share, distinct people, place), `S_ANSWERS_OTHERS` (replies sent, share, distinct people, place) and `S_EXPERT` (answers ≥ 2 different people; top `--hub-top` by replies sent, or ≥ the hub threshold).
- `S_MONEY` / `S_ASSIGNMENT`: `share` of the person's own messages, `rank` / `rankTotal` by that share among people with at least `--min-msgs` (20) messages, `ranked: false` below it.
- Money dictionary as data (`logic/intake-money.ts`): currency codes and words (USD, GEL, EUR, RUB, лари / лар, евро, доллар, `$ € ₾`), депозит, залог, сумма, оплачено / оплатил, нал / безнал, перевод, numbers next to a currency; dictionary entries fold ё to е, `=word` is a whole word; `--money-words <file>` adds entries.
- Bots (name ending in "bot", or mostly `via_bot`): counts kept, left out of every ranking, `people[].bot`, `W_INTAKE_BOT`. A non-bot sender with more than half of the messages: `people[].shared`, `W_INTAKE_SHARED_ACCOUNT`.
- `--work-hours` / `--work-days` (the old `--hours` / `--days` still work); `W_INTAKE_HOURS_DEFAULT` when the days are left at the default and more than 30 % of messages fall on days off.
- Forums: the `topic_id` / `MessageActionTopicCreate` format is read too (a topic opened before the window is still a topic); `W_INTAKE_FORUM_NO_SERVICE` when more than half of the replies point outside the export.
- `S_MENTIONS`: who is @-mentioned and by whom (`text_entities` `mention` through the roles file, `mention_name` through `user_id`); `W_INTAKE_MENTION_UNMAPPED`.

### Docs
- `docs/agent/INTERFACE.md`: the new judge and intake fields; a Windows note on `%` in arguments through `pnpm ops`.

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
