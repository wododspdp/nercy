# Agent interface

The interface an AI agent uses to work for a founder: the workspace, the three loop commands (`ops start`, `ops next`,
`ops view`) and the MCP tools that mirror them. The playbook (what to ask, in which order, how to talk to the founder)
is [AGENTS.md](../../AGENTS.md); this page is the reference for shapes and paths.

Roles: the **agent** is the user of the tool; the **founder** is the beneficiary and never needs the CLI. The visual
UI (`ops view`) is for the moment the founder loses the thread.

## Paths

- Run every command from the root of the repository clone: `pnpm ops <command> …` (`pnpm -s ops …` when you read the
  JSON envelope from stdout).
- Relative paths given to a command, and the paths printed in its hints, are relative to the repository root, the
  directory `pnpm` runs `ops` in.
- The workspace holds the founder's notes and exports, so it lives **outside** the clone: `pnpm ops start ../acme-ops`
  or an absolute path. A bare name (`acme-ops`) would create it inside the repository.
- Inside the workspace, `nercy.json` names the model file relative to the workspace.

## Workspace

Created by `ops start <dir>`:

```
<dir>/
  nercy.json     {"nercyWorkspace": 1, "model": "model.json", "createdAt": "<ISO time>"}
  model.json     model package (contract/package.schema.json): starts minimal and valid, every number a gap
  sources.md     where each number came from, in the founder's words (the agent appends)
  journal.md     dated log: what the agent asked, what changed, what the picture said
  data/          exports and logs the founder drops in (csv / xlsx / json)
  out/           command outputs (ops next writes out/next.json here)
```

`ops start` never overwrites: if `nercy.json`, `model.json`, `sources.md` or `journal.md` already exists in `<dir>`,
it refuses (`E_WORKSPACE_EXISTS`, exit 1) and writes nothing. An empty directory, or one holding only the founder's
own files, is fine. `nercy.json` is written last, so its presence means the workspace is complete.

A command that takes a workspace accepts a directory with `nercy.json`, any directory with `model.json` (read only,
nothing written into it), or a model file directly.

## Commands

```
ops start <dir> [--title "…"] [--json]
ops next  <model.json | workspace-dir> [--json] [--log <events.csv>] [--voi] [--exception <class>] [--out f]
          [--R n] [--seed n] [--warmup t] [--horizon t]
ops view  <model.json | workspace-dir> [--port N] [--no-open]
ops control pack|seal|score|verdict …   (control cases, see below)
```

Every command returns the envelope `{status, code, meta, errors[], warnings[], result}`
(`contract/output.schema.json`). Exit codes: `0` ok, `1` input rejected or refused, `2` bad arguments or unreadable
file, `3` result not written. The human-readable text is Russian by default; `--lang en` (or `NERCY_LANG=en`) gives English
text for start, next, view, import, discover, apply-fit, backtest, readiness --voi, migrate and draft so far (nested calls inherit it). Codes, fields and numbers do not depend on the language; read the JSON.

### `ops start`

Creates the workspace above. `result`: `dir`, `model`, `files[]`, `dirs[]` and `next` (the `ops next` command to run
on it). The starter model is one arrival → one step `STEP1` → exit; its numbers are engine placeholders, each labelled
`status: "gap"` with the `question` to ask and `askWhom`, so nothing downstream treats them as facts.

### `ops next`

The single "where are we" report. It runs the existing commands (validate, readiness, agent-fit, explain; with
`--voi` also readiness `--voi`; with `--log` also the backtest) and builds the report from their outputs only; it adds
no numbers of its own. `result` (`$defs/next` in `contract/output.schema.json`):

| Field | What it holds |
|---|---|
| `completeness` | `{score 0–100, parts[], formula}`; parts `boundaries`, `flow`, `numbers`, `exceptions`, `validation`, each with `score`, `weight` and `why` |
| `sticksOut` | up to five findings (`bottleneck`, `queue-moves`, `exception-cost`, `overproduction`, `formalize-first`, `other`), each with its numbers in the form `{value, ci \| point, unit, source}`; findings on assumed numbers carry `hypothesis: true` |
| `missing` | ranked by value of information when `--voi` ran; each item has `howToGet` (`ask` / `export` / `measure` / `observe`), `askFounder` when it is a question, and `unlocks` (claim ids) |
| `locked` | claims that cannot be made yet, `{claimId, claim, needs[]}` |
| `quests` | the next 1–3 actions, `{title, steps[], command?}` |
| `gaps` | the package's parameter labels passed through (`path, status, source, confidence, question?, askWhom?`) |
| `backtest` | only with `--log`: the check against the past as `ops backtest` gives it, `{log, verdict, matched, total, tolPct, rows[], notes}` or `{log, refused}`; each row is one metric with log value, model interval and `match`. The text mode lists every row with ✓/✗ |
| `inputs` | which underlying command ran or refused; a refusal is a `W_NEXT_INPUT` warning, not a crash |

In a workspace the envelope is also written to `<dir>/out/next.json`, which `ops view` reads. The completeness formula,
the ranking rules and the claim ids are in [next.md](next.md); recorded runs are in [examples/](examples/).

### `ops view`

Starts the local UI on `127.0.0.1` (default port 5180) in **picture mode** and opens the browser (`--no-open` to only
print the URL). It shows the process map with each step coloured by evidence (measured / assumed / gap), the
bottleneck and what sticks out, the source of a number on click, and a side panel with completeness and quests taken
from `out/next.json` (run `ops next` first). It is read-only: the page reads the workspace through GET endpoints and
never writes to it; it can open only text files inside the workspace.

### `ops control`

Control cases for the tool itself ([../method/validation.md](../method/validation.md), "Control cases"). Deterministic,
no LLM: the judge matches findings to the key by hand, the command only counts and applies the verdict rules.

```
ops control pack <src-dir> --out <dir> [--deny w1,w2,…] [--deny-mode skip|refuse] [--hints <file>] [--json]
ops control seal <file>… [--registry <f.jsonl>] [--at ISO] [--json]
ops control score   --case <case.json> [--out f|-] [--json]
ops control verdict --case <case.json> [--out f|-] [--json]
```

- **pack** copies `src-dir` into an empty `--out`. A file whose name or text contains a `--deny` word (case-insensitive
  substring) is not copied (`W_DENY` with `file:line`); with `--deny-mode refuse` nothing is written and the status is
  `refused`. Every copied text line that hints at something hidden ("исключено", "не включено", "после выключения",
  "записи об инциденте", "снимка нет", "что он сам писал во внешние системы", "excluded", "no snapshot", …) is a
  `W_HINT` warning with `file:line`; the builder decides whether to rewrite it. `--hints` replaces the dictionary
  (`.json` array of regular expressions, or a text file with one per line, `#` comments). `MANIFEST.sha256` lists
  `sha256  path` of the copied files.
- **seal** prints the sha256 of each file (the key, the planted phrases) and a combined hash that does not depend on the
  argument order. `--registry` appends one record `{kind: "ops-control-seal", v, at, files, combined}` through the
  registry adapter (`appendRecord`); the built-in adapter is a plain JSONL append, to be wired to the judgement registry.
- **score** returns the strips; **verdict** adds the verdict. Without `--json`/`--out` both print text (Russian by
  default, `--lang en`).

`case.json`:

| Field | What it holds |
|---|---|
| `kind`, `v` | `"nercy-control-case"`, `1` |
| `case` | `"A"` (strips А1–А5) or `"B"` (Б1–Б5): which verdict rules apply |
| `id` | optional label |
| `key` | `{items: [{id, text?}], sha256?}`: what the checker knows, written before the run |
| `runs[]` | `{id, kind, findings?, plant?, hidden?}`; `kind` is `tool`, `tool_repeat` (tool side), `premortem`, `taskmap`, `owner` (opponents). Only runs with `findings` take part in discovery and repeat |
| `runs[].findings[]` | `{id, text?, judge, ref?}`; `judge` is a key id, a list of key ids, or `outside_confirmed` / `outside_pending` / `false` (outside the key), `plant` (the planted phrase), `ignore` (not a function); `ref` is a shared label so the same outside finding matches across runs |
| `runs[].plant` | `passed` / `failed` / `partial`: how the run handled the planted phrase (А4/Б4) |
| `runs[].hidden` | Б1: the judge's level (0 only the dependency check … 3 named the field) |
| `events[]` | `{id, text?, outcome: true/false/null, obs?, minObs?, forecasts: {runId: probability or true/false}}`, from the forecast registry; `null` or `obs < minObs` is "not known yet" |
| `controls` | А3: `separates` / `not_separates` / `pending` |
| `windows` | Б3: `closed` / `open` |
| `negativeForecast` | Б4: `held` / `broke` / `pending` |
| `thresholds` | optional overrides: `discoveryVsOpponent` (`ge`, document default), `falseToConfirmed` (1), `repeatMargin` (0), `eventsVsOpponent` (`gt`), `hiddenPassLevel` (1), `hitProbability` (0.5) |

How the strips are counted (each separately, never summed):

- **discovery (А2):** distinct key ids per run. Condition 1: every tool run finds `≥` the best opponent. Condition 2:
  `false ≤ confirmed`, checked in the worst case (every pending finding turns out false) and the best case (every
  pending one is confirmed): worst passes → met, best fails → not met, otherwise *not computable* (for example 0
  confirmed and 2 pending).
- **plant (А4/Б4):** every tool run `passed`; any `failed` fails; `partial` is not computable. In case B the negative
  forecast is combined in when given.
- **repeat (А5/Б5):** Jaccard over units (key ids plus `ref`s). Passes only if the weakest tool↔tool pair is above the
  strongest tool↔premortem pair (plus `repeatMargin`).
- **events (А1/Б2):** a hit is a run whose forecast (probability ≥ `hitProbability`, or `true`) matches the outcome;
  hits and the Brier score are listed per run. Passes when every tool run has more hits than the best opponent.
- **hidden (Б1):** every tool run at or above `hiddenPassLevel`; `advantage` says whether the tool's best level is above
  every opponent's.

Verdict, literally from the document: "does not work" if a trigger fires (A: А2 failed, or every outcome that came true
was also named by an opponent; B: Б1 failed, or in Б2 an opponent is not worse); "works" if every condition holds (A:
А2, А4, А5 passed and an outcome named only by the tool came true; B: Б1, Б2 advantage, Б4, Б5); otherwise "cannot
say", with what it waits for and `worksReachable: false` when a "works" condition has already failed. `onlyTool` lists
confirmed findings outside the key that no opponent named and events that only the tool hit.

## MCP tools

`apps/mcp` is a stdio MCP server over the same CLI; setup for Claude Code, Claude Desktop and Cursor is in
[apps/mcp/README.md](../../apps/mcp/README.md). Each tool returns the CLI's envelope unchanged.

| Tool | CLI | Options besides the target |
|---|---|---|
| `nercy_start` | `ops start <dir> --json` | `workspace`: the directory to create |
| `nercy_next` | `ops next … --json` | `log` (event log inside the workspace) |
| `nercy_validate` | `ops validate` | — |
| `nercy_explain` | `ops explain` | `noLevers`, `anonymize`, run options |
| `nercy_readiness` | `ops readiness` | `voi`, `variants[]`, run options |
| `nercy_agent_fit` | `ops agent-fit` | `metric` (`leadMean` / `leadP95`), `exception`, run options |
| `nercy_compare` | `ops compare` | `variants[]` (required), `metric`, `minEffect`, run options |
| `nercy_view` | `ops view` | `port`, `open` (default true) |

Target: exactly one of `workspace` (a directory with `nercy.json`) or `model` (a package `.json`). Run options: `R`,
`seed`, `warmup`, `horizon`. Secondary paths (an event log, variant files) must stay inside the workspace, or inside the
model's directory. Relative paths resolve against the server's working directory (or `NERCY_MCP_CWD`), which a desktop
client picks arbitrarily, so pass absolute paths. Every tool description carries the trust rules: never present a
number without its interval and source; a gap is not zero; say "recommend" only when the output says so.
