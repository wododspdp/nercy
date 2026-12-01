# The model loop (v4 steps)

Moved from AGENTS.md on 01.12.2026 when the agent protocol became v5 (the data diagnostic: connect → scan → signals → answers → rescan). These steps are unchanged and still apply when the founder wants a model of the work flow: "what if", the bottleneck, where an agent fits by numbers. Paths in commands are relative to the repository root, as before.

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

Ask in the order of the five steps. The order is the method: the outside of a step before its inside, what the work rests on before who does it, the fit of a performer before its price. The question bank, with what each answer maps to in the package, is in [skills/nercy/interview.md](../../archive/skills/nercy/interview.md). The terms are in [docs/method/terms.md](../../archive/docs/method/terms.md): **kuse** are a performer's properties (how it tires, gets embarrassed, makes mistakes); an **asobi** is a kuse, an action or a decision right of a carrier (a person, a group or a role) that is useful to the work although no instruction mentions it; a **mod** is a change to how the process is built that gives back what an asobi did; a **transfer** moves an asobi to another living carrier; a **workaround** benefits the person but not the process; a **hole** is a gap in knowledge, or a place where nobody is when needed. Tasks move to an agent; asobi does not.

Say which depth you are working at (express 1–2 h, standard 1–3 days, full 2–4 weeks) and claim only what that depth allows ([docs/method/README.md](../../archive/docs/method/README.md#depth-levels)). Follow the safety and consent rules in [docs/method/people.md](../../archive/docs/method/people.md) before you ask anyone about their work. Use the templates in [docs/method/templates/](../../archive/docs/method/templates/asobi-card.md); fill them in the workspace, never in this repository.

1. **Boundaries.** What comes into the business, what goes out, and for each step: what is a valid input, what is a finished output, who silently repairs bad inputs. → `model.source`, `model.stations[]` (ids, labels, `out`), returns as edges back.
2. **Map of work.** Who does what, in which hours, how long it takes, where work waits, who approves. → `servers`, `staffing`, `resources[]` with `skills`, `serviceMean`/`serviceCv`, approval as its own step. With it, the exceptions: workarounds and special cases are not forbidden; they must be visible. Who allowed it, why, where did the item go, how did it end. → classes with their own routes (`source.classes`, `probByClass`), tagged exits (`tag`), `informalPaths[]`. Go round (map ⇄ exceptions) until the price of the exceptions stops changing.
3. **Find the asobi.** For each step or component that might change its performer, be switched off or be handed over, in this order. **(a) Collect**: one short interview per role the change touches, including the roles that read its output ([role interview](../../archive/docs/method/templates/role-interview.md): what do you do beyond the instruction, what breaks if you are away a week, who notices, where is it visible in the records, the last concrete case); the work chat export, with consent; the documents. `ops intake` ([INTERFACE.md](INTERFACE.md#ops-intake--evidence-of-informal-functions)) gives the interview script per role and turns the answers and a Telegram chat export into `evidence.json`, each claim with its level (said / case / record). Documents alone miss most of it. **(b) Premortem**: "the change was made, a month later things are worse: name the reasons"; write them all down, unsorted; each is a place to look, not a finding. **(c) Outgoing check** for everything switched off, changed or handed over (a service, a container, a bot, a person): what it writes, sends or changes by itself, where, which field, who reads it, who notices if it stops ([outgoing check](../../archive/docs/method/templates/outgoing-check.md)); "nobody mentioned anything" is "not checked". **(d) Functions**: check every premortem reason and outgoing row for traces, break it into functions (role, step, what it does), give each a confirmation level (trace / case / from words) and a weight (high / medium / low / unknown, with what confirms it); a function "from words" gets no decision, only a question. Then, as before: collect candidates without judging (deviations in the log, absences, channels past the system, rules that failed, different people in one role, case interviews, "who would notice first if they stopped?", "what stops first if we work strictly by the instruction?"); understand each from the inside; confirm it (strong only with a comparable period and reliable presence data; medium by a model only if it survives a sensitivity check; weak from words); apply the four-question asobi test; sort into hole / asobi / workaround. "No asobi found, the place is replaceable" is a valid result, recorded as a forecast; not while an outgoing check in scope is "not checked". The interview is in [docs/method/shadow-properties.md](../../archive/docs/method/shadow-properties.md#the-interview). → role interviews, outgoing checks, one [asobi card](../../archive/docs/method/templates/asobi-card.md) per candidate, in the workspace; `journal.md`.
4. **Placement.** For each step, and each mod that needs a performer: match what it needs against the kuse of each candidate (rule, script, agent, person); among those that fit, take the most verifiable; price decides last. The agent where it is stronger, a script where a script is enough, order first where there is no order. For each asobi, by the table in [docs/method/decisions.md](../../archive/docs/method/decisions.md): transfer it while the carrier is near; build a mod (a rule, a restriction that hides information, a script, an agent, a physical change); or keep the person. Take functions in order of weight; a function switched off with its performer is decided like an asobi. Every decision has an owner, an outcome to verify it by, and a **breakage signal** (what shows it broke, where, who sees it, how soon, without anyone watching); missing any of them: the step is not ready. State the asobi-risk of each role with its components. → `journal.md`, `assumptions[]`, `ops agent-fit`, `ops agent-step`; a mod the model can express (an entry control, a WIP limit) as a variant for `ops compare`.
5. **Forecast and control.** Right after step 3, before deciding, record an event forecast for each premortem reason that found a trace: the event, the date, your probability, and a judge who is not you ([forecast record](../../archive/docs/method/templates/forecast-record.md), in the workspace; registered with `ops judge add`, resolved by the judge with `ops judge resolve`). Before the re-placement, record a forecast for each decision (model forecasts: `ops forecast record`); the judge checks it after (`ops forecast check` for model forecasts). Assume nobody is watching: which controls act on the world, which only on attention; which approvals have become a gesture; whether switching a mod off stops anything. → forecast records; notes in `journal.md`; one [task card](../../archive/docs/method/templates/task-card.md) per change question (materials, functions, confirmation, what stops, what does not break, decision and breakage signal, what is missing); the [founder summary](../../archive/docs/method/templates/founder-summary.md).

**Ignorance as a design tool.** When you design a mod, check whether the path to the information a performer needs can run through the system that records the work (the warehouse worker who does not know the cell has to open the database, and records the work on the way). Propose it to the founder as an option; it is a design choice, not a number.

### 3. Write the package

Translate the answers using [contract/recipes.md](../../contract/recipes.md): every recipe is "the founder says … → this field". Field names are in [contract/dictionary.md](../../contract/dictionary.md). For every number you write into `model`:

- add a label in `parameters["<path>"]` with `value`, `source`, `sources[]` (`kind`: `observation`, `system`, `log`, `document`, `interview`, `analytics`), `status` and `confidence`;
- a number the founder said in words is `interview`, `status: "assumed"` — never `measurement`;
- a number nobody knows is a **gap**: `value: null`, `status: "gap"`, `question`, `askWhom`. Do not fill it with a plausible value;
- append one line to `sources.md` in the founder's own words ("Anna, front desk, 3 Nov: about 40 calls a day, more on Mondays").

The label is an object, and `value` is an object too, never a bare number: `{"kind": "point", "value": 2}` or `{"kind": "range", "min": 0.1, "likely": 0.15, "max": 0.25}`. The point value (or `likely`) must equal the number in `model`. The top-level `source` has its own vocabulary (`log`, `measurement`, `interview`, `document`, `expert`, `assumed`, `unset`, …) and no `system`: a number from a CRM export is `source: "log"` with `sources: [{"kind": "system"}]`. A gap still needs an engine placeholder in `model`; list it in `assumptions[]` as a placeholder and never quote it. Copy the shapes from the worked example in [contract/recipes.md](../../contract/recipes.md#sources-of-numbers-and-confidence-источники-чисел-и-уверенность) or from the valid package [contract/examples/valid/labelled-numbers.json](../../contract/examples/valid/labelled-numbers.json).

When the founder drops a file into `data/`, prefer data to words: `ops import`, `ops draft`, `ops discover`, `ops calibrate-journal` (see the README command table). The column mapping for `ops import` is in [docs/reference/import-adapters.md](../reference/import-adapters.md).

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
