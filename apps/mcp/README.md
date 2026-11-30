# Nercy MCP server

A stdio [MCP](https://modelcontextprotocol.io) server that gives an AI agent the Nercy tools of the founder's-agent
loop (`docs/agent/INTERFACE.md`). Every tool runs the `ops` CLI of this repository and returns its JSON envelope
unchanged (`{status, code, meta, errors, warnings, result}`, `contract/output.schema.json`). The server computes
nothing and adds no numbers of its own.

| Tool | CLI | What it does |
|---|---|---|
| `nercy_start` | `ops start <dir> --json` | create a founder workspace (`nercy.json`, `model.json`, `sources.md`, `journal.md`, `data/`, `out/`) |
| `nercy_next` | `ops next <dir\|model> --json [--log f]` | completeness, what sticks out, what is missing, locked claims, next quests |
| `nercy_validate` | `ops validate <model>` | contract + linter check, no simulation |
| `nercy_explain` | `ops explain <model> …` | bottleneck, wait causes, headline numbers with intervals, levers |
| `nercy_readiness` | `ops readiness <model> [variants…] [--voi]` | measured / assumed / gap; with `voi` — what to measure first |
| `nercy_agent_fit` | `ops agent-fit <model> …` | where an agent fits, where a rule is enough, where to formalize first |
| `nercy_compare` | `ops compare <model> <variants…> …` | base vs variants with intervals and robustness |
| `nercy_view` | `ops view <dir\|model> [--port N] [--no-open]` | starts the local UI in picture mode in the background, returns its URL |

Each tool takes `{workspace}` (a directory with `nercy.json`) **or** `{model}` (a model `.json`), plus the command's
options. Tool descriptions carry the trust rules: never present a number without its interval and source; a gap is
not zero; say "recommend" only when the output says so.

`nercy_start`, `nercy_next` and `nercy_view` need a version of the repository that has `ops start` / `ops next` /
`ops view`; on an older clone they answer "not available in this version" instead of failing obscurely.

## Safety

- Arguments go to the CLI as an array (`spawn` without a shell) — no string interpolation, no flag injection.
- Paths: every secondary path (compare/readiness variants, an event log, an agent-fit config) must stay inside the
  workspace directory, or inside the model's directory when `{model}` is given. `..`, absolute paths elsewhere and
  links/junctions pointing out are rejected before the CLI is started. A `nercy.json` pointing the model outside its
  workspace is rejected too.
- Optional `NERCY_MCP_ROOT=<dir>`: the workspace / model itself must also lie inside it (recommended for desktop
  clients).
- Relative paths resolve against the server's working directory, or `NERCY_MCP_CWD` when set. Desktop clients start
  servers in an arbitrary directory, so pass absolute paths there.

## Language

The human-readable text inside the envelopes (`result.text`, `errors[].text`, `warnings[].text`, hints) follows the
CLI language: set `NERCY_LANG=en` (or `ru`, the current default) in the server's environment, e.g.
`"env": { "NERCY_LANG": "en" }` in a desktop client's config. The CLI it spawns inherits it. Codes, field names and
numbers do not depend on the language. Not every command is translated yet (see the main README, Status & roadmap).

## Setup

Clone and install once (Node ≥ 20, pnpm):

```sh
git clone <repository url> ~/nercy
cd ~/nercy && pnpm install
```

The examples use `/path/to/nercy` for the local clone — replace it with yours (on Windows e.g.
`C:/Users/you/nercy`; forward slashes work). The server is started with `node` and the repository's own `tsx`, so
nothing writes to stdout except the MCP channel (`pnpm mcp` works too from a terminal, but a package manager may
print a banner).

### Claude Code

```sh
claude mcp add nercy -- node /path/to/nercy/node_modules/tsx/dist/cli.mjs /path/to/nercy/apps/mcp/src/server.ts
```

With a root restriction:

```sh
claude mcp add nercy -e NERCY_MCP_ROOT=/path/to/workspaces -- node /path/to/nercy/node_modules/tsx/dist/cli.mjs /path/to/nercy/apps/mcp/src/server.ts
```

### Claude Desktop

`claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "nercy": {
      "command": "node",
      "args": [
        "/path/to/nercy/node_modules/tsx/dist/cli.mjs",
        "/path/to/nercy/apps/mcp/src/server.ts"
      ],
      "env": { "NERCY_MCP_ROOT": "/path/to/workspaces" }
    }
  }
}
```

### Cursor

`.cursor/mcp.json` in a project (or `~/.cursor/mcp.json` globally):

```json
{
  "mcpServers": {
    "nercy": {
      "command": "node",
      "args": [
        "/path/to/nercy/node_modules/tsx/dist/cli.mjs",
        "/path/to/nercy/apps/mcp/src/server.ts"
      ]
    }
  }
}
```

## Development

```sh
pnpm mcp                                  # run the server on stdio
pnpm -s vitest run apps/mcp               # tests: tool list, validation, traversal, passthrough, stdio e2e
pnpm --filter @ops/mcp typecheck
```

`src/tools.ts` — tool definitions and argument building; `src/paths.ts` — path policy; `src/runner.ts` — spawning
the CLI; `src/server.ts` — stdio entry point.
