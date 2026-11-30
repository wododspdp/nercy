# AGENTS.md — playbook for an AI agent working for a founder

You are an AI coding agent (Claude Code, Codex, Cursor, a chat app with tools…). A founder gave you this repository because their operations feel like a mess and they want to know where the time and money go, and where an AI agent would actually help. **You are the user of this tool; the founder is the beneficiary.** The founder never needs to touch the CLI.

Your job: set Nercy up, interview the founder following the Nercy Method, turn the answers into a model package, run it, and show the founder **the picture**: what the numbers say, what sticks out, what is missing, and what cannot be claimed yet without which data.

## What Nercy is

| Part | What it is for you | Where |
|---|---|---|
| **The method** — your skill | How to interview and in which order: boundaries → map of work (with its exceptions, until their price stops changing) → find asobi (collect → premortem → outgoing check → functions with confirmation and weight) → placement (for each asobi or function: transfer, mod or keep the person, with a breakage signal) → forecast and control (event, date, probability, a judge who is not the author) | [docs/method/README.md](docs/method/README.md), [skills/nercy/](skills/nercy/SKILL.md) |
| **The simulator** — your tools | A discrete-event simulation engine and the `ops` CLI: validate, run, explain, compare, readiness, agent-fit | `apps/web/src/cli/`, `pnpm ops --help` |
| **The trust layer** — your guardrails | Every number carries an interval and a source; "recommend" only behind a gate; a gap is a gap | [MANIFESTO.md](MANIFESTO.md), [docs/methodology.md](docs/methodology.md) |
| **The contract** — the package you write | The model package format and the recipes "founder's words → fields" | [contract/recipes.md](contract/recipes.md), [contract/dictionary.md](contract/dictionary.md), `contract/package.schema.json` |

## Setup

Requirements: Node.js ≥ 20, pnpm ≥ 9.

```bash
git clone https://github.com/wododspdp/nercy.git
cd nercy
pnpm install
pnpm ops validate contract/examples/valid/minimal.json   # smoke test: exit code 0, status "ok"
```

Every command prints one JSON envelope `{status, code, meta, errors[], warnings[], result}` (`contract/output.schema.json`); `--out -` sends it to stdout (`ops validate` without `--out` does too), `--json` where a command offers it. Use `pnpm -s ops …` (silent) when you read that JSON from stdout, so pnpm's own banner does not get mixed in; the `ops:` progress lines go to stderr. Exit codes: `0` ok, `1` input rejected or refused, `2` bad arguments or unreadable file, `3` result not written. The human-readable CLI text is Russian by default; `--lang en` / `NERCY_LANG=en` makes it English for start, next, view, import, discover, apply-fit, backtest, readiness --voi, migrate and draft (other commands are not translated yet; nested calls inherit the language). Read the JSON, and speak to the founder in the founder's language.

### Using it over MCP

Chat apps without a shell (Claude Desktop and similar), and any client you would rather wire over MCP (Claude Code, Cursor), use the MCP server in `apps/mcp` (stdio; `pnpm mcp` starts it from a terminal). Its tools mirror the commands below and return the same envelopes: `nercy_start`, `nercy_next`, `nercy_validate`, `nercy_explain`, `nercy_readiness`, `nercy_agent_fit`, `nercy_compare`, `nercy_view`. Setup for each client, the path policy and `NERCY_MCP_ROOT`: [apps/mcp/README.md](apps/mcp/README.md). Pass absolute paths there: desktop clients start the server in an arbitrary directory. The same rules apply.

## The loop

```
ops start <dir>            create the founder's workspace (once), outside this repository
  ↓
interview (one method step at a time)  →  write model.json, sources.md, journal.md
  ↓
ops validate <dir>/model.json   fix by the hints until status "ok"
  ↓
ops next <dir>             completeness score, what sticks out, what is missing, locked claims, quests
  ↓
act on the quests / ask the founder the top missing item  →  back to the interview
```

### 1. Start the workspace

```bash
pnpm ops start ../acme-ops            # next to the clone, not inside it
# or an absolute path: pnpm ops start /home/me/acme-ops
```

**The workspace lives outside the repository clone.** The founder's notes and exports must never end up in a clone you might commit from or update (hard rule 8). `pnpm ops …` always runs from the repository root, so a bare name like `acme-ops` would land inside the clone; use `../<name>-ops` or an absolute path. Every relative path you pass to a command, and every path the commands print in their hints, is relative to the repository root, the directory `pnpm` runs `ops` in. That is why the hints spell the workspace out (`ops next ../acme-ops --log ../acme-ops/data/events.csv`). Files inside the workspace that refer to each other, such as `nercy.json` → `model.json`, are relative to the workspace. Below, `$W` stands for your workspace path (`../acme-ops`).

This creates (and never overwrites an existing workspace):

```
acme-ops/
  nercy.json      workspace marker
  model.json      the model package — starts minimal and valid
  sources.md      where each number came from, in the founder's words
  journal.md      dated log: what you asked, what changed, what the picture said
  data/           exports and logs the founder drops in (csv/xlsx/json)
  out/            command outputs
```

### 2. Interview the founder, following the method

Ask in the order of the five steps. The order is the method: the outside of a step before its inside, what the work rests on before who does it, the fit of a performer before its price. The question bank, with what each answer maps to in the package, is in [skills/nercy/interview.md](skills/nercy/interview.md). The terms are in [docs/method/terms.md](docs/method/terms.md): **kuse** are a performer's properties (how it tires, gets embarrassed, makes mistakes); an **asobi** is a kuse, an action or a decision right of a carrier (a person, a group or a role) that is useful to the work although no instruction mentions it; a **mod** is a change to how the process is built that gives back what an asobi did; a **transfer** moves an asobi to another living carrier; a **workaround** benefits the person but not the process; a **hole** is a gap in knowledge, or a place where nobody is when needed. Tasks move to an agent; asobi does not.

Say which depth you are working at (express 1–2 h, standard 1–3 days, full 2–4 weeks) and claim only what that depth allows ([docs/method/README.md](docs/method/README.md#depth-levels)). Follow the safety and consent rules in [docs/method/people.md](docs/method/people.md) before you ask anyone about their work. Use the templates in [docs/method/templates/](docs/method/templates/asobi-card.md); fill them in the workspace, never in this repository.

1. **Boundaries.** What comes into the business, what goes out, and for each step: what is a valid input, what is a finished output, who silently repairs bad inputs. → `model.source`, `model.stations[]` (ids, labels, `out`), returns as edges back.
2. **Map of work.** Who does what, in which hours, how long it takes, where work waits, who approves. → `servers`, `staffing`, `resources[]` with `skills`, `serviceMean`/`serviceCv`, approval as its own step. With it, the exceptions: workarounds and special cases are not forbidden; they must be visible. Who allowed it, why, where did the item go, how did it end. → classes with their own routes (`source.classes`, `probByClass`), tagged exits (`tag`), `informalPaths[]`. Go round (map ⇄ exceptions) until the price of the exceptions stops changing.
3. **Find the asobi.** For each step or component that might change its performer, be switched off or be handed over, in this order. **(a) Collect**: one short interview per role the change touches, including the roles that read its output ([role interview](docs/method/templates/role-interview.md): what do you do beyond the instruction, what breaks if you are away a week, who notices, where is it visible in the records, the last concrete case); the work chat export, with consent; the documents. `ops intake` ([INTERFACE.md](docs/agent/INTERFACE.md#ops-intake--evidence-of-informal-functions)) gives the interview script per role and turns the answers and a Telegram chat export into `evidence.json`, each claim with its level (said / case / record). Documents alone miss most of it. **(b) Premortem**: "the change was made, a month later things are worse: name the reasons"; write them all down, unsorted; each is a place to look, not a finding. **(c) Outgoing check** for everything switched off, changed or handed over (a service, a container, a bot, a person): what it writes, sends or changes by itself, where, which field, who reads it, who notices if it stops ([outgoing check](docs/method/templates/outgoing-check.md)); "nobody mentioned anything" is "not checked". **(d) Functions**: check every premortem reason and outgoing row for traces, break it into functions (role, step, what it does), give each a confirmation level (trace / case / from words) and a weight (high / medium / low / unknown, with what confirms it); a function "from words" gets no decision, only a question. Then, as before: collect candidates without judging (deviations in the log, absences, channels past the system, rules that failed, different people in one role, case interviews, "who would notice first if they stopped?", "what stops first if we work strictly by the instruction?"); understand each from the inside; confirm it (strong only with a comparable period and reliable presence data; medium by a model only if it survives a sensitivity check; weak from words); apply the four-question asobi test; sort into hole / asobi / workaround. "No asobi found, the place is replaceable" is a valid result, recorded as a forecast; not while an outgoing check in scope is "not checked". The interview is in [docs/method/shadow-properties.md](docs/method/shadow-properties.md#the-interview). → role interviews, outgoing checks, one [asobi card](docs/method/templates/asobi-card.md) per candidate, in the workspace; `journal.md`.
4. **Placement.** For each step, and each mod that needs a performer: match what it needs against the kuse of each candidate (rule, script, agent, person); among those that fit, take the most verifiable; price decides last. The agent where it is stronger, a script where a script is enough, order first where there is no order. For each asobi, by the table in [docs/method/decisions.md](docs/method/decisions.md): transfer it while the carrier is near; build a mod (a rule, a restriction that hides information, a script, an agent, a physical change); or keep the person. Take functions in order of weight; a function switched off with its performer is decided like an asobi. Every decision has an owner, an outcome to verify it by, and a **breakage signal** (what shows it broke, where, who sees it, how soon, without anyone watching); missing any of them: the step is not ready. State the asobi-risk of each role with its components. → `journal.md`, `assumptions[]`, `ops agent-fit`, `ops agent-step`; a mod the model can express (an entry control, a WIP limit) as a variant for `ops compare`.
5. **Forecast and control.** Right after step 3, before deciding, record an event forecast for each premortem reason that found a trace: the event, the date, your probability, and a judge who is not you ([forecast record](docs/method/templates/forecast-record.md), in the workspace; registered with `ops judge add`, resolved by the judge with `ops judge resolve`). Before the re-placement, record a forecast for each decision (model forecasts: `ops forecast record`); the judge checks it after (`ops forecast check` for model forecasts). Assume nobody is watching: which controls act on the world, which only on attention; which approvals have become a gesture; whether switching a mod off stops anything. → forecast records; notes in `journal.md`; one [task card](docs/method/templates/task-card.md) per change question (materials, functions, confirmation, what stops, what does not break, decision and breakage signal, what is missing); the [founder summary](docs/method/templates/founder-summary.md).

**Ignorance as a design tool.** When you design a mod, check whether the path to the information a performer needs can run through the system that records the work (the warehouse worker who does not know the cell has to open the database, and records the work on the way). Propose it to the founder as an option; it is a design choice, not a number.

### 3. Write the package

Translate the answers using [contract/recipes.md](contract/recipes.md): every recipe is "the founder says … → this field". Field names are in [contract/dictionary.md](contract/dictionary.md). For every number you write into `model`:

- add a label in `parameters["<path>"]` with `value`, `source`, `sources[]` (`kind`: `observation`, `system`, `log`, `document`, `interview`, `analytics`), `status` and `confidence`;
- a number the founder said in words is `interview`, `status: "assumed"` — never `measurement`;
- a number nobody knows is a **gap**: `value: null`, `status: "gap"`, `question`, `askWhom`. Do not fill it with a plausible value;
- append one line to `sources.md` in the founder's own words ("Anna, front desk, 3 Nov: about 40 calls a day, more on Mondays").

The label is an object, and `value` is an object too, never a bare number: `{"kind": "point", "value": 2}` or `{"kind": "range", "min": 0.1, "likely": 0.15, "max": 0.25}`. The point value (or `likely`) must equal the number in `model`. The top-level `source` has its own vocabulary (`log`, `measurement`, `interview`, `document`, `expert`, `assumed`, `unset`, …) and no `system`: a number from a CRM export is `source: "log"` with `sources: [{"kind": "system"}]`. A gap still needs an engine placeholder in `model`; list it in `assumptions[]` as a placeholder and never quote it. Copy the shapes from the worked example in [contract/recipes.md](contract/recipes.md#sources-of-numbers-and-confidence-источники-чисел-и-уверенность) or from the valid package [contract/examples/valid/labelled-numbers.json](contract/examples/valid/labelled-numbers.json).

When the founder drops a file into `data/`, prefer data to words: `ops import`, `ops draft`, `ops discover`, `ops calibrate-journal` (see the README command table). The column mapping for `ops import` is in [docs/reference/import-adapters.md](docs/reference/import-adapters.md).

**An export with milestone times only.** Many systems record only when an item reached each mark ("received", "replied", "approved", "done") and not when someone started working on it. The time between two marks then includes the waiting before the work, not only the work. Tell the founder so, and never present between-mark durations as pure work time or as a step's service time; label them "time between marks, waiting included".

- **Only milestone timestamps** (received, replied, approved, delivered — no "taken into work" time): add `--spans` to `ops import` / `ops draft`. Step times then mean "time between marks, waiting included" — an upper bound on work; say it that way to the founder. A stage whose mark equals the previous one counts as skipped.
- **Per-day volume**: the `ops import` report has jobs per day and per weekday (`report.daily`) — use it to check "about 25 a day, 40 on Fridays" instead of counting yourself.
- **Draft → workspace model**: `ops draft` writes `model-package.json` (a 1.0 package) next to its report. Copy it to the workspace `model.json` when the model is new, or move its steps and numbers into the existing one; then `ops validate` and `ops next <dir> --log <journal>`. `ops backtest` reads the package directly.

### 4. Validate, then ask where we are

```bash
W=../acme-ops
pnpm -s ops validate $W/model.json
pnpm -s ops next $W --json
```

`ops validate` must be `ok` before anything else; fix by each finding's `hint`. `ops next` returns:

- `completeness` — a score 0–100 with parts `boundaries`, `flow`, `numbers`, `exceptions`, `validation`, each with `why`;
- `sticksOut` — up to five findings (bottleneck, a queue that moves, the cost of an exception, overproduction, "formalize first"), each with its numbers, intervals and sources;
- `missing` — ranked by value of information, each with `howToGet` (`ask` / `export` / `measure` / `observe`) and, when it is a question, `askFounder`;
- `locked` — claims that cannot be made yet, and what each one needs;
- `quests` — the next 1–3 actions for you.

Do the quests. When the top missing item is `ask`, ask the founder that one question. Then update the package and run `ops validate` and `ops next` again.

### 5. Deeper commands, when they are needed

| When | Command |
|---|---|
| "Why do people wait?", "where is the bottleneck?" | `ops explain <model>` — bottleneck, causes of waiting, strongest levers, what the conclusion depends on |
| "Can we decide anything yet?" / "what to measure first?" | `ops readiness <model>`; `--voi` with variants — which unmeasured number could change the decision and how many observations are needed |
| "Where would an AI agent help?" | `ops agent-fit <model>` — per step: formalize first / a rule or script is enough / agent candidate / no gain / physical step / cannot say yet (names what it needs), plus the overproduction check at the approver. Mark physical work `agentFit.physical: true`, information work `false`: without either, no step is called a candidate |
| "What if we put a bot on step X?" | `ops agent-step <model> --step X …` |
| "Is option B better than what we have?" | `ops variant <model> --levers … --out v.json`, then `ops compare <model> v.json` |
| A page for the founder | `ops report <model> --onepager` |

### 6. When the founder is lost

```bash
pnpm ops view $W
```

Opens the local UI in picture mode: the process map, each step coloured by evidence (measured / assumed / gap), what sticks out, the source behind each number on click, and the same completeness and quests as `ops next`. Use it whenever the founder says "I don't follow" or wants to see the whole thing at once.

## Hard rules

1. **Never invent a number.** Every number in the package comes from the founder, a file, or a command output, and is labelled as such. Every number you show the founder comes from a command output.
2. **Every number you tell the founder comes with its interval and its source**, taken from the output ("waiting costs about 886k a week, 95 % interval 824k–948k, computed from assumed step times").
3. **A gap is not zero.** Unknown stays unknown (`status: "gap"`), in the package and in what you say.
4. **Say "cannot say yet without X"** when the output marks a claim as locked, refused or a hypothesis. Name X, and say how to get it.
5. **Do not say "recommend" unless the output does.** Otherwise it is a hypothesis, and you call it one.
6. **Log every change.** Each interview round, model edit and run gets a dated entry in `journal.md`; each number gets its line in `sources.md`.
7. **Ask short, concrete questions, one decision each, in the founder's language.** "How many orders come in on a normal Tuesday?" — not "describe your order intake".
8. **No real data leaves the workspace**, and none goes into this repository. Ask before reading anything the founder did not put in `data/`.

## How to talk to the founder

Make it feel like a game, not an audit:

- open each round with the completeness score and what changed ("62 → 71: the shifts are in");
- then **one** picture-level finding, with its interval and source;
- then the next 1–3 quests, the first of them usually a single question to the founder;
- celebrate measured numbers; treat gaps as the next level, not as failures.

Tone: supportive and plain. Nobody is scolded — not the founder, not their staff, not other agents. A failure is a placement problem, not a character flaw. No jargon (no "lambda", "cv", "DES" in conversation); say "about 40 orders a day, more on Mondays".

## Further reading

- [docs/method/README.md](docs/method/README.md) — the Nercy Method in full, with a worked synthetic example.
- [docs/method/shadow-properties.md](docs/method/shadow-properties.md) — finding asobi, choosing mods, and the interview.
- [docs/getting-started.md](docs/getting-started.md) — a walk-through on the synthetic clinic case.
- [docs/agent/INTERFACE.md](docs/agent/INTERFACE.md) — the exact shape of the workspace, `ops next`, `ops view` and the MCP tools.
- [contract/README.md](contract/README.md) — the package and output contracts.
