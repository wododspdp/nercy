# Founder's-agent loop — interface (v0.2 plan)

Goal: a founder with a messy business gives their AI agent (Claude Code, Codex, Cursor, Claude Desktop, ChatGPT…) the link to this repository. The agent reads `AGENTS.md`, sets itself up, interviews the founder following the Nercy Method, builds a model package, runs it, and shows **the picture**: what the numbers say, what sticks out, what is missing, and what cannot be claimed yet without which data. The founder only answers, connects data and turns knobs. It should feel like a game: a completeness score and the next quests.

Roles: the **agent** is the user of the tool; the **founder** is the beneficiary. The founder never needs the CLI. The visual UI exists for the moment the founder loses the thread.

## Pieces and owners (parallel work, one worktree each)

| ID | Piece | Location |
|---|---|---|
| W-skill | `AGENTS.md` (repo root), `skills/nercy/SKILL.md`, README top rewrite, cleanup of `apps/demo/public/llms.txt` and `contract/README.md` | docs only |
| W-next | `ops start` and `ops next` commands | `apps/web/src/cli/ops-next.ts`, `ops-start.ts`, tests |
| W-mcp | MCP server (stdio) | `apps/mcp/` |
| W-view | `ops view` + "picture" mode in the React UI | `apps/web/src/cli/ops-view.ts`, UI components |

## Shared contracts (all pieces must use exactly these names)

### Founder workspace (created by `ops start <dir>`)
```
<dir>/
  nercy.json          # {"nercyWorkspace": 1, "model": "model.json", "createdAt": ISO}
  model.json          # model package, contract/package.schema.json (starts minimal, valid)
  sources.md          # where each number came from, in the founder's words (agent appends)
  journal.md          # dated log of what the agent asked, what changed, what the picture said
  data/               # exports/logs the founder drops in (csv/xlsx/json)
  out/                # command outputs
```
`ops start` never overwrites an existing workspace (refuse with a clear message).

### `ops next <model.json|workspace-dir> [--json] [--log <events>]`
Single "where are we" report. Envelope via existing `envelope.ts`, command name `next`. `result` fields:
- `completeness`: `{score: 0..100, parts: [{id, label, score, weight, why}]}` — parts at least: `boundaries` (steps have described inputs/outputs), `flow` (steps, routing, arrivals described), `numbers` (share of parameters with a source; measured counts more than assumed), `exceptions` (exception flow described and priced), `validation` (validate+lint clean; backtest done if a log exists). Deterministic, documented formula.
- `sticksOut`: top ≤5 findings `{kind: "bottleneck"|"queue-moves"|"exception-cost"|"overproduction"|"formalize-first"|"other", step?, text, numbers: [{value, ci?, unit, source}]}` — only from existing engine/agent-fit/readiness outputs, never invented.
- `missing`: ranked `{what, why, valueOfInformation?, howToGet: "ask"|"export"|"measure"|"observe", askFounder?: string, unlocks: [claimId]}` — use `readiness --voi` where available.
- `locked`: claims that cannot be made yet `{claimId, claim, needs: [what]}` (e.g. "recommend agent on step X" needs measured service time and input standard).
- `quests`: 1–3 next actions for the agent, each `{title, steps: [...], command?}`, phrased so the agent can act or ask the founder directly.
- `gaps`: passthrough of contract gap statuses.
- `backtest` (only with `--log`): the check against the past as `ops backtest` gives it — `{log, verdict, matched, total, tolPct, rows: [{metric, label, log, n, model, lo, hi, diffPct, match, lowN?}], notes}`, or `{log, refused}`. The text mode lists every row with ✓/✗, so the agent sees which metric did not match.
Text mode: a short human summary (same language as the rest of the CLI) ending with the quests.

### `ops view <model.json|workspace-dir> [--port N] [--no-open]`
Starts the local UI with the model loaded in **picture mode**: process map; each step coloured by evidence (measured / assumed / gap); bottlenecks and "sticks out" highlighted; clicking a number shows its source; a side panel shows completeness and quests (same data as `ops next --json`). Read-only by default; editing knobs is allowed but writes only to a copy until the agent saves.

### MCP tools (apps/mcp, stdio, `@modelcontextprotocol/sdk`)
`nercy_start`, `nercy_next`, `nercy_validate`, `nercy_explain`, `nercy_readiness`, `nercy_agent_fit`, `nercy_compare`, `nercy_view`. Each takes `{workspace}` or `{model}` plus the command's options, returns the same JSON envelope as the CLI (`--json`). Tool descriptions carry the trust rules: never present a number without its interval and source; a gap is not zero; "recommend" only when the output says so.

## Rules for all pieces
- The LLM never supplies numbers (existing principle). New code only reads engine/readiness/agent-fit/lint outputs.
- Code, identifiers, docs, comments in English. Never add real client data; cases are synthetic.
- Tests next to code (vitest). `pnpm -s test:full` must stay green; test count must not drop.
- Heavy runs only through the queue: one at a time (the full suite takes about 35 minutes).
