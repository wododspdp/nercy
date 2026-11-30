# Nercy

**Give this repository to your AI agent. It will map your operations, run the numbers, and tell you what is missing — and what it cannot claim yet.**

![Code: Apache-2.0](https://img.shields.io/badge/code-Apache--2.0-blue) ![Docs: CC BY 4.0](https://img.shields.io/badge/docs-CC%20BY%204.0-lightgrey)
![CI](https://img.shields.io/badge/CI-pending-lightgrey)
![Status: alpha](https://img.shields.io/badge/status-alpha-orange)

Your business feels like a mess: work waits somewhere, people are busy but things are late, and everyone says "put an AI agent on it". Nercy is a toolkit your AI agent (Claude Code, Codex, Cursor, or a chat app over MCP) uses on your behalf:

- **The method is the agent's skill.** It interviews you in a fixed order: boundaries of each step, exceptions, the map of work, then the *asobi* — the useful habits of your people that no instruction mentions and that do not move with the tasks. For each one it decides: hand it to another person, build it into the process (a *mod*), or accept the risk. Only then does it place each performer (rule, script, agent, person) where its properties fit, and set up control that does not depend on someone watching. See [docs/method](docs/method/README.md) and the [manifesto](MANIFESTO.md).
- **The simulator is the agent's tool.** Your answers and exports become a process model, and a discrete-event simulation shows where the queue is, what it costs, and what a change would do.
- **The trust layer is the agent's guardrail.** Every number comes with an interval and a source. Unknowns stay unknown. "Recommend" appears only when the data supports it; otherwise you get a hypothesis and the name of the number to measure first.

You answer questions, drop in exports and turn knobs. The agent shows a completeness score and the next few "quests" — the one question or file that would change the picture most.

**Start here:** point your agent at [AGENTS.md](AGENTS.md) (or install [skills/nercy](skills/nercy/SKILL.md) as a skill). For a hands-on look without an agent, see the [Quickstart](#quickstart).

**Honest limits.** Alpha, single maintainer. Every case shipped in this repository is synthetic: its numbers are labelled assumptions, not client data. The method grew out of work with two real businesses — a car rental and a parcel delivery service. The cases here are synthetic twins: the structure of the process is kept, the numbers are invented. The method has not yet been validated on a live business with published data (see [docs/method](docs/method/README.md#limits)). A model built only from what you say is labelled as such, and Nercy says so instead of pretending to be sure.

## Why

Founders, consultants and now AI agents design operational processes (who does what, in which hours, with how many people) mostly by eye. Spreadsheets average away the queues, and an LLM will happily produce a plausible-looking number. Nercy simulates the process instead of guessing. It reports results as ranges with their sources, and it tells you when the data is too thin to support a recommendation.

## What it does

- **Discrete-event simulation (DES) engine.** Queues, shifts and breaks, routing with class- and tag-dependent probabilities, shared staff pools and skills, equipment and rooms (assets), equipment breakdowns, customer patience and abandonment, appointments with lateness and no-shows, batching and transit (couriers, external labs), fork/join, priorities and preemption. An **AI agent can be modelled as a resource of a step**, with its own speed, variability, escalation, hand-off time, rework and cost (`ops agent-step`). Seeded and replicated: the same seed gives byte-identical output.
- **Data → model.** Raw exports or event logs go into a common event journal (`ops import`). From there Nercy discovers a draft process (`ops discover`), fits service-time shapes (`ops apply-fit`), calibrates against the log (`ops calibrate`) and checks the model on a held-out later part of the log (`ops backtest --holdout`). `ops draft` chains these steps in one command.
- **Analysis.** Bottleneck and "why are people waiting" breakdown (`explain`), variant comparison with significance and materiality thresholds (`compare`), lever search (`search`, `optimize`), risk and chaos cost per node (`risks`), money lost in queues (`money`), plus side modules for inventory, project networks (CPM/PERT), B2B funnels and staff dynamics.
- **Trust layer.**
  - Every number in command output carries an interval, or a stated reason why it is a point value, plus a source. A test-time guard checks every output envelope for this.
  - Recommendation gates: `search` only says "recommend" when the model passed a backtest and enough of the influential inputs are measured. Otherwise the variants are labelled hypotheses.
  - Value of information (`readiness --voi`): which unmeasured number could change the decision, how many observations are needed, and when to stop measuring.
  - Forecast registry: forecasts are recorded before the fact in a hash-chained append-only file and checked against later data, which builds a track record.
  - Digital twin (`twin`): the live journal is compared to the model window by window, drift is detected with CUSUM, and recalibration is proposed as a new file with a diff.
  - **The LLM never supplies numbers.** The optional natural-language front end (`ops ask`) builds a plan out of whitelisted `ops` commands. Code checks every number in that plan and in the LLM's retelling against the user's words, the model, or the command output.

## What it is not

- Not crowd or pedestrian physics, and not a continuous-flow or fluid simulator.
- Not a strategy, pricing or marketing tool. It answers "how will this process behave", not "what should the business sell".
- Not a project-management tool. A small CPM/PERT module exists, but Nercy does not schedule your team's tasks.
- Not a replacement for data. A model built only on assumptions says so (`confident: false`), and its comparisons say what was not checked.

## Quickstart

Requirements: Node.js ≥ 20, pnpm (lockfile v9, so pnpm 9 or newer).

```bash
git clone https://github.com/wododspdp/nercy.git
cd nercy
pnpm install
pnpm ops --help
```

The repository ships several synthetic cases in `docs/cases/`. All their numbers are labelled assumptions, not client data. A walk-through with the clinic case:

```bash
mkdir -p out

# 1. Is the model well-formed? (exit 0, warnings listed)
pnpm ops validate docs/cases/clinic/model.json --out out/validate.json

# 2. Is it good enough to decide anything? (here: confident=false, every step time is an assumption)
pnpm ops readiness docs/cases/clinic/model.json --out out/readiness.json

# 3. Simulate (light settings: 3 replications, 2000 h after 200 h warm-up)
pnpm ops run docs/cases/clinic/model.json --out out/run.json --R 3 --seed 1 --warmup 200 --horizon 2000

# 4. Compare two levers against the base
pnpm ops variant docs/cases/clinic/model.json --levers hire_ther --out out/variant-hire_ther.json
pnpm ops compare docs/cases/clinic/model.json out/variant-hire_ther.json --metric leadP95 --out out/compare.json --R 3 --seed 1 --warmup 200 --horizon 2000
```

Real stderr from step 3. The output path is shortened; **CLI text defaults to Russian** (`--lang en` covers only part of the commands so far), see [Status](#status--roadmap):

```text
ops: model.json · R=3 seed=1 · p50=1.822468699448791 p95=51.15050925893643 → out/run.json
ops: деньги на находках — итого ≈ 886 165 RUB/нед [824 169; 948 161]
ops:   очередь «DRAW»: 554 696 RUB/нед [510 121; 599 271] (из них нет в смене 535 521, все заняты 19 175)
ops:   очередь «THER»: 197 434 RUB/нед [173 113; 221 754] (из них нет в смене 98 171, все заняты 64 755, ждут место/прибор 34 508)
...
ops:   ⚠ в деньги ожидания входят только очереди шагов; не оценено: время в пути
```

In English: a median time through the clinic of 1.8 h and a p95 of 51 h. Waiting costs about 886k per week, with a 95 % interval of [824k; 948k]. The blood-draw queue (`DRAW`) accounts for most of it, and almost all of that waiting happens because *nobody is on shift*, not because staff are busy. Travel time is explicitly not priced. The machine-readable result is in `out/run.json` as an envelope `{status, code, meta, errors[], warnings[], result}`.

A step-by-step explanation, including how to read a refused gate, is in [docs/getting-started.md](docs/getting-started.md).

## Commands

All commands are `pnpm ops <command> …`, run from the repository root; relative paths are relative to it. Every command writes the same envelope (`contract/output.schema.json`); `--out -` writes it to stdout (use `pnpm -s ops` so pnpm's banner stays out of it). Exit codes: `0` done, `1` input rejected, `2` bad arguments, `3` result not written. `pnpm ops --help` prints the full usage. The same loop over MCP: [apps/mcp/README.md](apps/mcp/README.md) (`pnpm mcp`).

| Command | Purpose |
|---|---|
| `start` | Create a founder workspace (`nercy.json`, `model.json`, `sources.md`, `journal.md`, `data/`, `out/`). Put it outside the clone: `pnpm ops start ../acme-ops` |
| `next` | "Where are we": completeness score, what sticks out, what is missing, locked claims, next quests ([docs/agent/next.md](docs/agent/next.md)) |
| `view` | Local UI in picture mode for the founder: map by evidence, bottleneck, completeness and quests |
| `agent-fit` | Per step: formalize first / a rule or script is enough / agent candidate / no gain; overproduction at the approver |
| `run` (`sweep` = `run --sweep`) | Simulate a model, optionally sweeping every parameter range end |
| `scenes` | Run a set of scenes over a template model into one table |
| `validate` | Schema and linter check of a model package (or legacy network) |
| `readiness` | Is the model confident enough to decide on; `--voi` gives value of information per decision |
| `explain` | Bottleneck, wait causes, tornado of levers, robustness |
| `report` | Text report; `--onepager` gives a one-page owner summary (Markdown/HTML) |
| `compare` | Base vs variants: significance, materiality threshold, robustness to input ranges |
| `diff` | Structural diff of two models |
| `variant` | Apply named levers from the model to produce a variant file |
| `directions` | Compare "people only / agents only / mixed" directions |
| `agent-step` | Put an AI agent on step X as a resource and compare against the base |
| `slow` | Variant "train or replace the slow performer" on a pooled step |
| `optimize` | Enumerate lever combinations under an SLO, with re-check on a fresh seed |
| `search` | Lever search with a recommendation gate (backtest + measured share) |
| `risks` | Best/typical/worst per node, cost of chaos, contribution of breakdowns, no-shows and peaks |
| `money` | Money layers: cost of workarounds vs. forbidding them, ABC of classes, cash cycle |
| `import` | Raw export → common event journal + data-quality report |
| `draft` | One command: import → discover → apply-fit → validate → backtest → readiness |
| `discover` | Event log → draft process model, optional service-time fits |
| `apply-fit` | Put fitted service-time shapes (and per-performer speeds) into a model |
| `log` | Apply an event log to a template: arrival profile, branch shares, staff presence |
| `calibrate` | Fit model parameters to targets or to an event log (holdout or windows) |
| `calibrate-journal` | Calibrate step times from a shift journal or event log |
| `backtest` (`check-history`) | Check the model against a past (held-out) log |
| `visits` | Export the model's own visit journal (readable by `log`/`backtest`) |
| `forecast record` / `forecast check` | Forecast registry: record before the fact, check hit rate later |
| `twin` | Live twin: journal windows vs. model, CUSUM drift, recalibration proposal |
| `priors build` / `status` / `apply` | Industry priors from ≥ 3 real calibrated cases; never override a measurement |
| `field-questions` / `field-answers` | Questions for a field worker (no model, no numbers) and import of answers with source and interval |
| `lab` | Static "lab" page for a client: a grid of knobs and results, without the model |
| `ask` | Natural-language question → validated plan of `ops` commands → run on confirmation → checked retelling |
| `migrate` | Legacy 0.x network → model package 1.0, numbers unchanged |
| `inventory` | (s,S)/(R,Q) inventory policies |
| `project` | CPM/PERT with Monte Carlo |
| `funnel` | B2B sales funnel |
| `staff-dynamics` | Staff over time (hiring, attrition) |

## Trust model

Nercy treats an unsupported number as a bug. The short version:

1. Every reported number has an interval or a stated reason why it is exact, and a source.
2. Assumptions are labelled as assumptions all the way to the output.
3. A recommendation requires passing a gate; otherwise the output contains hypotheses and the word "recommend" is absent.
4. Value of information decides what to measure next.
5. Forecasts are registered before the fact and scored later.
6. The LLM may phrase and plan, but every number it emits is checked by code.
7. Existing models' numbers do not change silently: engine changes are locked bit-for-bit on the cases.

Each principle, why it exists, and the module or test that enforces it: [MANIFESTO.md](MANIFESTO.md).

## Related projects

Nercy builds on ideas from these projects and sits next to them:

- **[SimPy](https://simpy.readthedocs.io/), [Ciw](https://ciw.readthedocs.io/), [salabim](https://www.salabim.org/)**: general DES libraries in Python. Nercy is narrower. It has a fixed business-process model format and a CLI whose outputs are checked for intervals and sources, where those libraries give you a general framework to write your own model in code.
- **[Simod](https://github.com/AutomatedProcessImprovement/Simod) / [Prosimos](https://github.com/AutomatedProcessImprovement/Prosimos)**: discovery of BPMN simulation models from event logs, and their simulator. They are more mature in process mining. Nercy's data→model path is simpler, and it adds recommendation gates, value of information and a forecast registry on top.
- **Text2Sim MCP**: DES exposed to LLMs over MCP, with confidence intervals. It has a similar motivation. Nercy is CLI-first, with an MCP server (`apps/mcp`) over the same commands, and puts more weight on provenance and gating than on breadth of model types.
- **[Simio](https://www.simio.com/), [AnyLogic](https://www.anylogic.com/)**: mature commercial simulation suites, now with AI/MCP integrations, 3D and much wider modelling scope. Nercy is a small open alternative for the specific case of service and back-office processes. It does not try to compete on scope.

## Status & roadmap

**Alpha. Single maintainer.** Expect breaking changes to the CLI and the model contract (contract changes ship with a migration).

Known rough edges, stated plainly:

- **CLI output text is Russian by default; English is partial.** `--lang en` (or `NERCY_LANG=en`, also through the MCP server) gives English text for the founder's path so far: `ops start`, `ops next`, `ops view`, `ops import`, `ops discover`, `ops apply-fit`, `ops backtest`, `ops readiness --voi`, `ops migrate` and `ops draft` (its stage lines and report; the `validate` stage text is still Russian), plus shared argument errors. Nested commands inherit the language. Other commands (`report --onepager`, `run`, `validate`, `explain`, `compare`, `agent-fit`, forecast, calibrate, …), metric names and the general usage text are still Russian under `--lang en`. Some stored codes inside files stay Russian on purpose (backtest verdicts, shape labels in the fit file, weekday bins). The JSON field names, codes and numbers are stable and do not depend on the language.
- Code comments are partly in Russian. A readability pass is in progress: English comments, and splitting large modules (the simulator core is one large file).
- Synthetic cases use Russian identifiers for some classes and tags.
- The provenance guard checks that an interval *exists*, not that it is *correct*, and it does not parse numbers inside free text. Known gaps are listed explicitly in its whitelist.
- The full test suite is heavy (see [CONTRIBUTING.md](CONTRIBUTING.md)).

Roadmap (no dates promised):

- English CLI output (ru/en): started; `--lang en` covers start / next / view / import / discover / apply-fit / backtest / readiness --voi / migrate / draft. Next: validate, report --onepager, the usage text, then the rest. The default stays Russian until decided otherwise.
- Readability: module split, English comments.
- Plugins and industry packs (templates, adapters, priors cards).
- Live cases and a public forecast registry, so the track record can be checked by anyone.

## Author

Nercy is designed and maintained by **Dmitry Nercy**. The implementation was developed with AI coding assistants under the author's direction; the methodology, architecture and every design decision are the author's. In a project whose first rule is "say where every number comes from", saying where the code comes from is the least we can do.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. The key rules: numbers of existing models do not change without an explicit reason, new mechanics are off by default, and every output number needs an interval or a source. See also [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) and [SECURITY.md](SECURITY.md).

## License

- **Code** is licensed under the [Apache License 2.0](LICENSE). Use it, change it, build products on it, commercial or not. Keep the [NOTICE](NOTICE) file and the attribution.
- **Methodology, specification and documentation** (`docs/`, `spec/`, `MANIFESTO.md`, `ARCHITECTURE.md`) are licensed under [Creative Commons Attribution 4.0](LICENSE-DOCS) (CC BY 4.0). Reuse and adapt them freely; credit "Nercy Method, Dmitry Nercy" with a link to this repository.

The choice is deliberate: Nercy does not try to stop anyone from using these ideas. It asks only that the source is named.

## Citation

If you use Nercy in research or a report, please cite it; see [CITATION.cff](CITATION.cff).

```text
Dmitry Nercy. Nercy: operational process design with discrete-event simulation (version 0.1.0-alpha), 2026.
https://github.com/wododspdp/nercy
```
