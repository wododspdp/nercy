# Case "Where to put an AI agent" (ai-placement)

A synthetic service desk: 20 requests per hour, a first line of three people, one senior who approves every reply, and
a small complaints desk. `ops agent-fit` classifies every step: *formalize the process first*, *a rule or a script is
enough*, *agent candidate*, *an agent will not pay off*. The case shows all four classes, and the trap: an agent on the
first line raises throughput by 18 %, but the queue simply moves to the senior approver (overproduction: parallel
production, sequential approval). Before the classes comes step 0, "boundaries": standardizing the input of the
complaints desk gives the process more than an agent on the raw input.

**Synthetic.** Every number in the model is an assumption of the case author (the table `N` in `build-net.mjs`), not a
measurement and not client data. Time is in hours. The model is written by the case producer:
`node docs/cases/ai-placement/build-net.mjs` → `model.json` (every number is tagged "assumption" with a range) and
`model-measured.json` (a demonstration of the gate, see below).

## The process

| Step | What happens there | People | Time, h | Spread cv |
|---|---|---|---|---|
| SORT — triage | read the subject, pick a queue (the route follows the request type) | 1 | 0.02 | 0.2 |
| ANSWER — reply to a routine question | the first line; the client waits ~1.5 h and leaves | 3 | 0.25 | 0.8 |
| APPROVE — approval by the senior | every reply; 5 % is sent back for rework | 1 | 0.07 | 0.7 |
| CLAIM — complaint handling | 25 % goes back "for clarification" (the request is incomplete), three almost even branches, a bypass "settled over the phone" | 2 | 0.6 | 1.6 |
| DOCS — issuing documents | | 1 | 0.2 | 0.6 |

The flow is 20 requests/h: routine 75 %, the "special client" VIP 5 % (answered out of turn), complaints 8 %, documents
12 %. Routine and VIP requests add up to 16/h against a first-line capacity of 12/h: the line is overloaded and a
quarter of the requests is lost.

## Running it

```bash
bash docs/cases/ai-placement/run-all.sh      # from the repository root; outputs go to out/
```

The main output is `out/agent-fit.txt` (text) and `out/agent-fit.json` (envelope). The CLI prints its text in Russian.
Seed 1, 5 replications, window 100…1100 h; the intervals are 95 % over replications. The case is locked by
`apps/web/src/cli/ops-agent-fit.test.ts`.

## What the case shows

Base: throughput 15.09 [14.99; 15.2] per hour, losses 24.5 % [23.9; 25.1], mean lead time 1.617 h [1.533; 1.7].

**Step 0. Boundaries (before the classes).**
- The input of complaint handling is non-standard: 25 % of the requests go back for clarification. "Input standard +
  input check" (returns × 0.25 — an assumption) takes 0.27 h [0.21; 0.34] off the mean lead time; an agent on the same
  step without the input standard takes off 0.13 h [0.06; 0.21]. The difference in favour of the input standard is
  0.14 h [0.12; 0.15].
- Exceptions are scattered: three bypasses from three steps, one of them without a named reason. The recommendation is
  a single exception flow; it is not computed by a run (see GAPS).
- The price of the "special client" exception (VIP, 5 % of the flow): it brings in 0.94 requests/h [0.90; 0.97]
  (revenue 281 ₽/h [270; 292]), but the rest of the flow loses 0.82 requests/h [0.79; 0.85] and waits 0.14 h longer
  [0.11; 0.17]. There is no verdict — the options are a surcharge, moving the client to the standard class, or dropping
  the exception.

**Step classes.**

| Step | Class | Why | Gain for the process |
|---|---|---|---|
| ANSWER | agent candidate | the main constraint, the work needs judgment (cv 0.8), the step's work is 4.2 person-units | throughput +2.75/h [2.67; 2.84], losses −13.8 pp [13.4; 14.2] |
| CLAIM | formalize first (the cause is the input) | returns 25 %, cv 1.6, three even branches without a rule, bypass 6 % | lead time −0.27 h [0.21; 0.34] from the input standard |
| APPROVE | agent candidate | a lead-time constraint, cv 0.7 | lead time −0.10 h [0.10; 0.11], throughput +0.19/h [0.18; 0.21]; at the "escalation 40 %" edge the gain disappears |
| SORT | a rule or script is enough | cv 0.2, the route is set by the request type, not a constraint | the outcome does not change; an agent gives no more than a script |
| DOCS | an agent will not pay off | not a constraint and will not become one (shown by a probe) | the outcome does not change |

**The "agent on the first line" trap.** An agent in place of the people on the ANSWER step raises throughput by 18 %,
but the queue moves to the senior: 1.3 → 11.8 requests [11.3; 12.2], approval utilization 0.98, and 12.3 % of what is
handed over does not wait for approval. The agent can hand over 26 replies/h [13; 52] (assumptions), the senior lets
14.3 through — 1.8 times fewer. The variant "WIP limit of 3 in front of approval": the senior's queue is 2.6 instead of
11.8, "stale" requests 3.0 % instead of 12.3 %, and the queue in front of the agent and at the people handling its
escalations goes 0.26 → 2.85 [2.69; 3.02] — it becomes visible where it arises. The outcome against the variant
without the limit is MIXED, and the command says so: lead time −0.23 h [0.21; 0.25], but throughput −0.22/h
[0.15; 0.29], losses +1.1 pp [0.8; 1.5] and profit is worse. The limit does not cure overproduction for free — it makes
its price visible; what follows is a choice among the measures listed in the output (risk-based sampling review,
quality rules at the input, unloading the approver).

**The gate.** A step's key numbers are its time, spread, number of people, input flow, the exit shares at a fork, and
the same numbers of the main constraint (the class rests on the "constraint" probe). In `model.json` all of these are
assumptions, so every class is marked "ГИПОТЕЗА" (hypothesis) and the output names what to measure.
`model-measured.json` carries the same numbers tagged "measured" for the flow and four steps (in the case scenario they
are read off the ticket system; the numbers themselves are synthetic): there only complaint handling remains a
hypothesis (`out/agent-fit-measured.txt`).

## Files

- `build-net.mjs` — the model producer; `model.json`, `model-measured.json` — its output.
- `run-all.sh` — the run; `out/` — the outputs (`validate`, `explain`, `agent-fit`, `agent-fit-measured`).
- `GAPS.md` — what the case and the command cannot do.
