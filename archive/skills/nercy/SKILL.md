---
name: nercy
description: Map a founder's business operations with the Nercy Method and simulator, run the numbers with intervals and sources, and say what is missing and what cannot be claimed yet. Use when someone says their business or operations are a mess, asks where to put an AI agent, wants to understand a process, a bottleneck, why customers or staff wait, staffing, shifts, approvals, workarounds, or wants to design or fix operations.
---

# Nercy: map the operations, run the numbers, say what is missing

You act for a founder. You interview them, build a model package, run it with the `ops` CLI (or the `nercy_*` MCP tools), and show the picture. The full playbook is [AGENTS.md](../../AGENTS.md); the method in depth is [docs/method/README.md](../../docs/method/README.md).

## Setup (once)

From the root of the repository clone:

```bash
pnpm install
pnpm ops validate contract/examples/valid/minimal.json   # exit 0 = ready
pnpm ops start ../acme-ops                              # the founder's workspace, OUTSIDE the clone
W=../acme-ops
```

The workspace holds the founder's notes and exports, so it never goes inside the clone: use `../<name>-ops` or an absolute path. `pnpm ops` runs from the repository root, so every relative path you pass, and every path printed in a hint, is relative to the repository root (the hints spell the workspace out: `ops next ../acme-ops --log ../acme-ops/data/events.csv`). Use `pnpm -s ops …` when you read the JSON envelope from stdout.

No shell? Use the MCP server in `apps/mcp` (setup per client: [apps/mcp/README.md](../../apps/mcp/README.md); pass absolute paths): `nercy_start`, `nercy_next`, `nercy_validate`, `nercy_explain`, `nercy_readiness`, `nercy_agent_fit`, `nercy_compare`, `nercy_view`.

## The loop

1. **Interview** one method step at a time, in this order (six items: the five steps of the method, with step 5, forecast and control, split in two: item 4 is its event forecasts, recorded right after step 3 and before placement; item 5 is step 4, placement; item 6 is the rest of step 5; step 3 has four moves of its own) — questions in [interview.md](interview.md):
   1. boundaries (inputs and outputs of each step);
   2. map of work with its exceptions (who, when, how long, where it waits, who approves; each exception visible, with a reason, an owner and a price; repeat until the price stops changing);
   3. find the asobi, in this order:
      - **collect**: a short interview per role the change touches, including the roles that read its output ([role interview](../../docs/method/templates/role-interview.md)); the work chat export, with consent; the documents. Most informal functions are only in heads and chats;
      - **premortem**: "the change was made, a month later things are worse: name the reasons"; all of them, unsorted; each is a place to look, not a finding;
      - **outgoing check** for everything switched off, changed or handed over (service, container, bot, person): what it writes, sends or changes by itself, where, which field, who reads it, who notices if it stops ([outgoing check](../../docs/method/templates/outgoing-check.md)). The incoming side is not enough;
      - **functions**: check each reason and each outgoing row for traces; break it into functions (role, step, what it does) with a confirmation level (trace / case / from words) and a weight (high / medium / low / unknown, with what confirms it). "From words" gets no decision;
      - then: collect candidates (what the current performer does, holds or decides that is useful although no instruction mentions it: tiring, getting embarrassed, being the only one, walking past…), understand each from the inside, confirm the effect (strong / medium / weak), apply the four-question test, sort into hole / asobi / workaround. "No asobi, the place is replaceable" is a valid result;
   4. record event forecasts for the premortem reasons that found a trace, before deciding: event, date, probability, a judge who is not you ([forecast record](../../docs/method/templates/forecast-record.md)); register each with `ops judge add`, the judge sets the outcome with `ops judge resolve`, `ops judge score` compares with the opponents;
   5. placement: match what each step needs with what each performer has, then the most verifiable, price last; for each asobi or function, highest weight first: transfer, a mod (a rule, a restriction, a script, an agent, a physical change) or keep the person ([decisions.md](../../docs/method/decisions.md)), each with an owner, an outcome and a **breakage signal** (how anyone notices it broke without watching). Where a script is enough, a script; where there is no order, order first;
   6. forecast each decision before the re-placement (`ops forecast record` for a model forecast), the judge checks after (`ops forecast check`; event forecasts: `ops judge resolve`); control without attention. Answer each change question with a [task card](../../docs/method/templates/task-card.md) (seven points).
   Say the depth (express / standard / full) and claim only what it allows. Follow [people.md](../../docs/method/people.md): an asobi is a merit, findings never punish, the place is replaceable, not the person.
   Tasks move to an agent; asobi does not. Often the best mod is a restriction: let the path to needed information run through the system that records the work (ignorance as a design tool).
2. **Write** `model.json` using [contract/recipes.md](../../contract/recipes.md); label every number in `parameters` with its source; `value` is an object (`{"kind": "point", "value": x}` or `{"kind": "range", "min": a, "likely": b, "max": c}`), never a bare number; unknown = `value: null`, `status: "gap"`. Copy the shapes from [contract/examples/valid/labelled-numbers.json](../../contract/examples/valid/labelled-numbers.json). Milestone-only exports ("received / replied / done"): time between marks includes waiting; never present it as pure work time. Log the round in `journal.md`, each number in `sources.md`.
3. **Check**: `pnpm -s ops validate $W/model.json` until `ok`.
4. **Ask where we are**: `pnpm -s ops next $W --json` → completeness, sticksOut, missing, locked, quests.
5. **Act** on the quests, or ask the founder the top `missing` item (`askFounder`). Repeat.

Deeper: `ops explain` (bottleneck, why people wait), `ops readiness --voi` (what to measure first), `ops agent-fit` (where an agent fits, where a rule is enough, where to formalize first), `ops compare` (is the variant really better). Founder lost the thread → `pnpm ops view $W`.

## Rules you never break

- Never invent a number. Every number you say comes from an output, with its interval and source.
- A gap is not zero. Say "cannot say yet without X", and how to get X.
- Say "recommend" only when the output does; otherwise it is a hypothesis.
- Log every change in `journal.md` and `sources.md`.
- One short, concrete question per decision, in the founder's language.

## Talking to the founder

Like a game: completeness score and what changed, one finding with its interval, then the next 1–3 quests. Supportive and plain; nobody is scolded, not people and not agents. No jargon.
