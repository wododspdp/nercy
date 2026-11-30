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
```

Every command returns the envelope `{status, code, meta, errors[], warnings[], result}`
(`contract/output.schema.json`). Exit codes: `0` ok, `1` input rejected or refused, `2` bad arguments or unreadable
file, `3` result not written. The human-readable text is Russian by default; `--lang en` (or `NERCY_LANG=en`) gives English
text for start, next, view, import, discover, apply-fit, backtest, readiness --voi, migrate, draft and judge so far (nested calls inherit it). Codes, fields and numbers do not depend on the language; read the JSON.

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

### `ops judge`

The registry of judgments: forecasts made by a person or an agent on a yes/no event ("the share of handovers closed in
the bot on 11.12 is below 80 %, p = 0.85"), as opposed to the model forecasts of `ops forecast`. It is a separate
command because the file is the method's own registry format, which Python scripts also write and check; mixing it with
the model-forecast registry would break one of the two formats.

```
ops judge add <registry.jsonl> --id k --text "…" --event "…" --deadline YYYY-MM-DD --p 0..1 --author a --judge j
              --min-n n [--opponent taskmap|premortem|owner[:name]=p]…
ops judge resolve <registry.jsonl> --id k --outcome yes|no|undecidable --basis "…" --judge j [--n observations]
ops judge verify <registry.jsonl>
ops judge score <registry.jsonl> [--today YYYY-MM-DD]
ops judge anchor <registry.jsonl>
```

The file is JSONL and only grows. Each record has `seq`, `kind`, `registered_at`, `prev_hash` (64 zeros for the first)
and `hash` = sha256 of Python `json.dumps(record without hash, ensure_ascii=False, sort_keys=True)`, so a file written
by either side verifies on the other. `verify` checks any record kind and never writes; `add` and `resolve` refuse to
append to a broken file, write to a temp file, check that the new text starts with the old one byte for byte, then
rename.

Rules, each a refusal (`status: "refused"`, exit 1): the judge is not the author (`E_JUDGE_IS_AUTHOR`, at `add` and at
`resolve`); there is no separate failure condition, failure is the negation of the event (`E_JUDGE_DEAD_ZONE`);
`yes`/`no` needs `--n` ≥ `min_n`, otherwise only `undecidable` (`E_JUDGE_N`); one outcome per judgment
(`E_JUDGE_RESOLVED`); a deadline already past is not a forecast (`E_JUDGE_RETRO`). An opponent gives its own
probability for the same event; `score` gives the Brier score per author and, for each opponent, against the author on
the same decided events, with counts of decided, undecidable and unresolved judgments and `W_JUDGE_SMALL_SAMPLE` below
10 decided events. `anchor` prints the head and the file's sha256 for you to store outside the registry; it sends
nothing.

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
