# How to describe a process: recipes for an agent

The owner's words → package fields. Every fragment is taken from a package that passes `ops validate`. Times are in units of `model.timeUnit` (hours below).

> CLI hints (currently in Russian) point to sections of this file by their Russian titles, for example `contract/recipes.md «Рычаги»`. Each heading below keeps that original title in brackets so the hint can be found.

## Arrivals (Приход заявок)

| The owner says | Field |
|---|---|
| "on average 4 cars an hour" | `source.lambda: 4` |
| "they come more evenly than random" / "in bursts" | `source.cv` — spread of the gaps between arrivals: 1 — random (Poisson), < 1 — more even, > 1 — in bursts |
| "we take them from 8 to 19, nobody at night" | `source.profile` — rate by hour of the day (below) |
| "by appointment, but they are late" | `source.appointment.lateness` (below) |

```json
"source": {
  "lambda": 4, "cv": 0.7,
  "profile": { "kind": "piecewise", "after": "repeat",
               "steps": [ { "until": 8, "rate": 0 }, { "until": 19, "rate": 4 }, { "until": 24, "rate": 0 } ] },
  "appointment": { "lateness": { "kind": "empirical",
                                 "points": [ [0, -0.5], [0.5, 0.1], [1, 1] ] } }
}
```

- **Profile.** `steps` — levels up to hour `until` (from the previous level); `rate` — requests per hour on that level;
  `after: "repeat"` — repeat the period (24 h — a day; 168 — a week "day × hour"). With a profile, the profile generates
  the flow; `lambda` is a reference, and a "measured λ" is checked against the **mean of the profile** over the period.
- **Lateness (Опоздания).** `points` — quantiles `[share, hours]`: negative — came before the appointment. The flow
  generates the appointment time T, arrival = max(0, T + lateness). The run measures "lateness against plan"
  (`result.appointment` of `ops run`): from T to the end of the first step. "How long they wait after the appointment
  time until the doctor" — `"measureAt": { "station": "DOC", "at": "start" }` (both fields required; `at`: `start` — start
  of the step, `end` — end). The appointment shape (`measureAt`, the kind of `lateness` and its fields: `mean`; for
  `lognormal` also `cv`; for `empirical` — `points`) is checked by `ops validate` exactly as by `ops run`: what the run
  rejects, the check rejects too (`L000_SHAPE` with a path).

## Step (Шаг)

```json
{ "id": "LIFT", "label": "Repair on the lift", "serviceMean": 1.5, "serviceCv": 0.8, "servers": 3,
  "staffing": { "period": 24, "steps": [ { "until": 8, "servers": 0 }, { "until": 20, "servers": 3 }, { "until": 24, "servers": 0 } ] },
  "out": [ { "to": "WASH", "prob": 1 } ] }
```

- `serviceMean` — mean time per request; `serviceCv` — spread (1 — exponential, 0 — constant).
- `servers` — how many people work the step at the same time. Without `staffing` — around the clock.
- **Shifts** — `staffing`: levels "up to hour `until` — `servers` people", `period` as in the profile. After the last
  level there are **no** people — close the period explicitly. "They work from 8 to 20" — three levels, as above; set
  `servers` to the maximum of the levels.
- **"Lunch from 13 to 14"** — `staffing.breaks: [ { "from": 13, "to": 14 } ]` as one entry; do not split the levels.
  During the break `servers` people are on shift (default 0; "they lunch in turns, one stays" — `"servers": 1`). Exactly
  the same as manual levels "until 13 / 13–14 / after". A break lies inside the levels (not after the last one), breaks do
  not overlap. A pool person has the same `breaks` in their `staffing` (`servers` 0 or 1). A lunch with no people is also
  absent from that hour's payroll.
- **"Whoever came before closing, we serve"** — `"finishQueue": true` on the step: when the shift ends and people are
  waiting, the leaving staff stay and clear the queue, then leave (night arrivals wait for the morning). Without the field,
  someone arriving at the end of a shift waits for the next shift. Only for a step with its own people and shifts (or with
  a calendar); on a pool step, or together with a "+people" rule on this step — refused. Overtime counts in the step's
  capacity (the denominator of utilization), not yet in payroll.

## AI agent on a step (ИИ-агент на шаге)

| The owner says | Field |
|---|---|
| "a bot answers the first line, four times faster, up to 3 dialogues at once" | `"agent": { "speed": 4 }`, `servers: 3` |
| "a check catches 10 % of the bot's answers — it redoes them" | `"agent": { "reworkShare": 0.1 }` |
| "the bot hands 20 % over to people" | `"agent": { "escalateShare": 0.2, "escalateTo": "L2" }` |
| "a model call costs 2 cents" | `"agent": { "costPerCall": 0.02 }` |
| "the agent writes the draft, a person decides" | `"agent": { "mode": "assist", "speed": 5 }` + `subtasks` |

```json
{ "id": "L1", "label": "First line (bot)", "serviceMean": 0.2, "serviceCv": 1, "servers": 3,
  "agent": { "speed": 4, "costPerCall": 0.02, "reworkShare": 0.1, "escalateShare": 0.2, "escalateTo": "L2", "version": "assumed" },
  "out": [ { "to": "SINK", "prob": 1 } ] }
```

- **Replacement** (no `mode`, or `"replace"`) — the agent does the step: step time `serviceMean ÷ speed`; `servers` — how
  many tasks the agent handles at once. The agent slot in payroll uses the step's `rate`; without a rate — 0 (set a
  subscription as a rate).
- Shares are **per pass** of the step: `reworkShare` — an error caught by a check → rework on the same step (flow into
  the step λ ÷ (1 − q)); `escalateShare` → a branch to the human step `escalateTo` (flow there p·λ ÷ (1 − q)). The
  remainder 1 − q − p is split among the previous exits in the previous proportions. The sum q + p < 1.
- **Assistance** (`"mode": "assist"`) — people run the step, the agent takes subtasks `subtasks` with `"executor": "agent"`
  or `"either"`; a subtask's `fit` — the share of cases the agent handles (otherwise a person does it). Step time ×
  (1 − Σ timeShare·fit·(1 − 1/speed)). `agentFit.bypassShare` — the share of cases "the person does it the old way".
  Exact — the mean; the spread is the step's.
- `subtasks[].timeShare` — shares of the step's time, summing to 1 (otherwise `L023_SUBTASKS_NOT_ONE`). Without an
  agent, subtasks are a description and do not change the physics. Agent errors — `L024_AGENT_BROKEN`.
- Money: `costPerCall` × passes of the step (with rework) — in profit (`ops compare --metric profit`, row `agentCost`).
- Comparing "people / agent / hybrid" — three files in `ops compare`: without `agent`; with `agent`; with `agent` and
  `escalateShare`.
- Not supported (check error): an agent on a step served by a pool of people (for that — "Agent in a pool next to people"
  below), together with an approval or a briefing, rework and escalation on a step with repeats on an edge, an agent on
  the entry step when classes have their own times.

## Agent in a pool next to people (Агент в пуле рядом с людьми)

| The owner says | Field |
|---|---|
| "on the first line there is a bot and two operators, the bot is four times faster" | step `"staffedBy": "pool"`; in `resources` an agent `"executorType": "agent"`, `"skills": { "L1": 4 }` |
| "30 % of what the bot takes it hands to people" | `"agent": { "escalateShare": 0.3, "escalateTo": "L2" }` |
| "a check catches 10 % of the bot's answers — rework" | `"agent": { "reworkShare": 0.1 }` |
| "the bot first, people when the bot is busy" | on the step `"dispatch": { "mode": "priority", "order": ["bot", "op1", "op2"] }` |
| "simple ones to the bot, complex ones to people" | request types + routing by type to two steps (`edge.classes`), "Request types with different routes" |

```json
"resources": [
  { "id": "op1", "skills": { "L1": 1 }, "rate": 0.5 },
  { "id": "bot", "skills": { "L1": 4 }, "executorType": "agent",
    "agent": { "escalateShare": 0.3, "escalateTo": "L2", "costPerCall": 0.02, "version": "assumed" } }
]
```

- The agent's speed is `skills` (step time ÷ speed), as for a person. Shares are **per pass the agent handled**:
  `reworkShare` — back into this step's queue (a free performer takes it by the dispatch rule); `escalateShare` — to the
  step `escalateTo` (a step without the agent); the remainder — the step's previous route. Passes by people do not
  escalate. The sum < 1.
- Money: `costPerCall` × passes taken by the agent — in `agentCost`; the agent's payroll without `rate` — 0.
- In the result the agent has `escalated` and `reworked` (passes over the window) next to `served`.
- To compare "people only / agents only / mixed" from one model — `ops directions <file>` (common envelope).
- Errors — `L025_POOL_AGENT_BROKEN`. An `agent` block on a person without `executorType: "agent"` is an error.

## Agent on step X: ops agent-step (Агент на шаг X: ops agent-step)

"What happens if we give reception / lead qualification / customer replies to a bot?" — without editing the network by hand:

```
ops agent-step model.json --step REG --speed 3 --escalate 0.25 --handoff 0.03 --cost 15 --range escalate=0.1..0.5
  [--cv 0.3] [--parallel 5] [--rework 0.05] [--slot-rate r] [--people n] [--measured speed] [--metric leadP95]
  [--variant-out variant.json]
```

| The owner says | Flag |
|---|---|
| "the bot is three times faster than the administrator" | `--speed 3` (step time ÷ 3) |
| "the bot's time is almost always the same" | `--cv 0.2` (its own time shape; without the flag — as for the step's people) |
| "the licence allows 5 dialogues at once" | `--parallel 5` (without the flag — as many as there were people) |
| "the bot hands a quarter over to people" | `--escalate 0.25` → step "X — people" (the same people, shifts, rates) |
| "a person needs 2 minutes to catch up after the bot" | `--handoff 0.033` (in model units; added to the person's time on a handed-over request) |
| "a check returns 5 % of the bot's answers" | `--rework 0.05` (the agent redoes them) |
| "a call costs 15 ₽", "a subscription is 3,000 ₽/month per slot" | `--cost 15`, `--slot-rate 4.11` (per ONE slot and model time unit; multiplied by `--parallel`) |
| "we keep one person for escalations" | `--people 1` (only for a step with its own people) |
| "we measured the speed in a pilot" | `--measured speed` (the agent's other numbers are assumptions) |

- The comparison uses the same `ops compare` (the base is the model as is): by the time metric (`--metric`, default
  leadP95) and, if the model has prices (`costs` / rates), by profit. Verdict: "deploy / do not deploy / trade-off / no
  agent needed here" + "ASSUMED: the agent's numbers are not measured (…)" until `--measured` is given; no people's
  rates — "money at a training rate".
- `--slot-rate` — the rate of ONE agent slot per model time unit (like `rate` for a person); payroll gets
  `--slot-rate × --parallel × window`. Example (model in hours, `unitsPerWeek: 168`): a licence of 3,000 ₽/month per
  stream, 5 streams → `--parallel 5 --slot-rate 4.11` (3,000 ÷ 730 h ≈ 4.11 ₽/h per slot; per month 5 × 3,000 = 15,000 ₽).
  One subscription for all (not per slot) — divide by `--parallel`: 15,000 ₽/month for 5 streams → `--slot-rate 4.11`.
- `perRequest` — per request of the step by formula (condition q + p < 1): solved by the agent (1 − q − p)/(1 − q), by
  people p/(1 − q), passes 1/(1 − q), people's time and call cost per request.
- `--range key=min..max` (speed, cv, parallel, escalate, handoff, rework, cost) — the verdict at each end, one at a
  time; if it changes — "measure first: …". Without ranges — "not checked".
- The agent works without shifts; pool people for whom step X was their only work (and there are no escalations) leave
  the model — their payroll is removed, and `assumptions` says so. The agent's numbers go into the variant labelled
  "assumed"/"measurement" (with a range).
- Refusal (`refused`, E_AGENT_STEP): the step needs a physical resource (`needs`), the step has an approval/briefing, an
  agent is already there, a pool agent is already on the step (→ `ops directions`). Not modelled: uncaught agent errors,
  provider outages and limits, mixed agent+people dispatch on one step with different time shapes (→ `ops directions`).

## Where to put an AI agent: ops agent-fit (Куда ставить ИИ-агента: ops agent-fit)

Each step of the model gets a class with reasons and numbers: "formalize the process first" / "a rule or script is
enough" / "agent candidate" / "the agent will not pay off". Before the classes comes step 0, "boundaries": step inputs
(returns, a mix of types), exceptions (scattered or one flow), the price of an exception. A candidate gets an
"agent on the step" run and an overproduction check at the approver (with a "WIP limit" variant). Thresholds and
assumptions — `contract/agent-fit.json`.

```bash
ops agent-fit model.json                         # step classes; text to stderr, envelope to stdout
ops agent-fit model.json --exception VIP         # + price of an exception: what the class brings and what it costs everyone else
ops agent-fit model.json --config my-thresholds.json --R 10 --out fit.json
```

The agent's numbers (speed, escalations, rework) are assumptions with ranges until there is a pilot. Key numbers of a
step without a "measurement" label → the class is marked "hypothesis" and the tool names what to measure. Case:
`docs/cases/ai-placement/`.

| The owner says | Field / what agent-fit does |
|---|---|
| "the couriers deliver", "the florists assemble by hand" | `agentFit: { "physical": true }` — class "physical step — not for a software agent", never "agent candidate" |
| "it is all chats, documents, the ticket system" | `agentFit: { "physical": false }` (or `inputKind`) — only then can the step be called an agent candidate |
| a WhatsApp / Telegram chat, a web form, e-mail | `inputKind: "digital"`; a phone call — `"voice"`; a paper form — `"paper"` |

- **No verdict on a placeholder.** When the class would rest on a number whose label is `gap` (the engine needs a
  number, the label says nobody knows it), the step gets "cannot say yet" (`undetermined`) and `needs[]` names the
  numbers. What each class rests on: candidate — entry flow, the step's time and spread, the main constraint's time;
  "will not pay off" — entry flow and the step's time; "rule or script" — the step's spread; "formalize first" — the
  numbers of the signs that fired (one sign on set numbers keeps the class).
- **Nothing said about the kind of work** (no `physical`, no `inputKind`) — a would-be candidate is "cannot say yet"
  with `needs: nature:<step>`; `ops next` asks the founder.
- **Money.** Profit is shown only when the model has a price (`costs.revenuePerUnit`, `costOfDelayPerUnitTime`, …) or
  a rate of its own; `unitsPerWeek` alone is not money. With own prices, a note names the prices that are still the
  trainer's training ones.

## Calendar: holidays and closed days (Календарь: праздники и закрытые дни)

| The owner says | Field |
|---|---|
| "we are closed on the holiday on the 3rd" | `model.calendar.closedDays: [2]` — day number from the start of the run, 0 is the first |
| "we do not work on Sundays" (4-week run, starting on a Monday) | `closedDays: [6, 13, 20, 27]` |
| "cleaning day until lunch" | `model.calendar.closed: [ [72, 84] ]` — interval [from, to) in hours from the start |

```json
"calendar": { "closedDays": [6, 13], "closed": [ [72, 84] ] }
```

- On top of the weekly arrival profile and shifts: in closed time there are **0** arrivals and **0** people on every step
  and for every pool person; started work is finished (as at the end of a shift). Flow points that fall into closed time
  are dropped — the other arrivals are the same as without the calendar.
- `day` — the length of a day in model units (default 24; for minutes — `1440`). Days and intervals can be combined —
  overlaps are merged. An empty calendar is refused (the field would mean nothing).
- **Urgent ones interrupt ordinary ones** — `preemption` on the step (needs `source.classes` with different
  `priority`, 1 is more important):
  - without the field — **the urgent one waits**: it goes first in the queue but does not touch started work;
  - `"resume"` — **interrupt and resume**: the ordinary one later finishes the remainder ("put the wrench down, came back");
  - `"repeat"` — **interrupt and restart**: the ordinary one starts the same work again, what was done is lost
    ("the paint was stripped — paint from scratch"). The amount of work is the same as before, not a new draw.
  - `preemptionSetup` — **the price of an interruption in time**: a changeover each time the interrupted one comes back (h).
  - On a step served by a pool of people (`staffedBy: "pool"`) preemption is not supported — a check error.

```json
{ "id": "PAINT", "serviceMean": 2, "serviceCv": 0.3, "servers": 1, "preemption": "repeat", "preemptionSetup": 0.25,
  "out": [ { "to": "SINK", "prob": 1 } ] }
```

  Run: `preemptions` — how many times it was interrupted, `preemptLost` — step time wasted (discarded attempts +
  changeovers; already inside utilization).
- **Shared resources** (a room, a machine, a vehicle, a lift) — `model.assets` + `needs` on the step. A step starts work
  only when the performer AND one place of each resource in `needs` are free (seized at once — "holding the doctor,
  waiting for the room" does not happen); everything is released together when the request leaves the step. One room for
  two steps — both list it in `needs`: it is given out in order of arrival. "3 mechanics, 2 lifts":

```json
"assets": [ { "id": "lift", "capacity": 2,
  "schedule": { "period": 24, "steps": [ { "until": 8, "servers": 0 }, { "until": 20, "servers": 2 }, { "until": 24, "servers": 0 } ] } } ],
"stations": [ { "id": "LIFT", "servers": 3, "needs": ["lift"], "serviceMean": 1.5, "serviceCv": 0.8, "out": [ { "to": "WASH", "prob": 1 } ] } ]
```

  `capacity` — how many requests the resource holds at once; `schedule` — like shifts (`servers` = places available, no
  more than `capacity`; after the last level — closed). A resource that no step needs is an error. Among the waiting
  causes there is a separate share "waiting for a resource" (performer free, no place).
- **Breakdowns and maintenance of a resource** — `failure: { up: {kind, mean}, down: {kind, mean} }` (`up.mean` — MTBF,
  `down.mean` — MTTR; calendar hours) and `maintenance: { period, windows: [[from, to]] }`. A broken resource takes no
  new work, started work freezes and is finished after the repair; in a maintenance window no new work starts, started
  work is finished. "The lift breaks once every 2 weeks for half a day, maintenance on Sundays":
  `"failure": { "up": { "kind": "exponential", "mean": 336 }, "down": { "kind": "exponential", "mean": 12 } },
  "maintenance": { "period": 168, "windows": [[144, 168]] }`. Check: availability A = MTBF/(MTBF+MTTR), utilization
  grows as ρ/A.
- **A resource held over a stretch of the path** — a dentist's chair, a car-service bay, a restaurant table is taken at
  one step and held over several steps. `keep` on the seizing step (the resource must be in its `needs`) — the request
  carries it away from the step; `release` on the step that ends the stretch — gives it back when leaving. If the request
  leaves earlier (exit, refusal, impatience, DLQ), it releases everything itself. While it holds the resource, steps
  along the way seize nothing: take what the stretch needs at the seizing step at once (`needs` + `keep` there). Refused
  before the run, with a reason: a step on the stretch with `needs` ("holding one, waiting for another"), a loop back to
  the seizing step (including rework by a pool agent), agent escalation to a step with `needs`, a split while holding,
  `release` without `keep`, `keep` and `release` of one resource on one step, a batching transit without
  `timeout`/`period` on the stretch, a step with a finite buffer right after the release (also via a transit or a split)
  that needs the released resource. "A patient in the chair: seating → wait 20 min for the anaesthetic → treatment":

```json
"assets": [ { "id": "chair", "capacity": 3 } ],
"stations": [ { "id": "SEAT", "servers": 4, "needs": ["chair"], "keep": ["chair"], "serviceMean": 0.1, "serviceCv": 1, "out": [ { "to": "WAIT", "prob": 1 } ] },
              { "id": "CURE", "servers": 2, "release": ["chair"], "serviceMean": 0.5, "serviceCv": 1, "out": [ { "to": "SINK", "prob": 1 } ] } ],
"transits": [ { "id": "WAIT", "meanTime": 0.33, "cv": 0.5, "out": [ { "to": "CURE", "prob": 1 } ] } ]
```

  Check (Erlang B is insensitive to the shape): a seizing step with `inputCap: 0` — the loss share = B(c, λ·E[holding])
  for any spread of the stretch time; waiting for the chair with exponential holding ≈ M/M/c. Resource occupancy
  `assets[].usedMean` = λ·(time from seizure to release), including waiting on the steps of the stretch.
- **A buffer before a step, and blocking** — `inputCap` on the step: how many requests may **wait** before it (no field —
  any number; `0` — no queue: free — takes it, busy — does not).
  - On the first step: no place — the request is **lost** (`dropped` in the run: "could not get through", "went to the
    competitor").
  - Between steps: the next one is full — the previous one **stops with finished work in hand** (blocking after
    service): it takes no new work until the next one accepts; the earliest blocked one is accepted first. Share —
    `blockedShare` of the step. "A one-car wash: while it is busy, the mechanic with a finished car stands at the lift".
  - A pool person in blocking is **busy** (standing counts in their utilization); a room / lift from `needs` is also held
    until the request leaves. If the next step needs the same room, the room goes with the request; if someone is already
    waiting there, the oldest waiting one takes it, and the newcomer queues behind. A pool person who can also do the
    next step does not stand but carries on with the work.
  - Check: two steps with one performer each, `inputCap: 0` between them, the first always has work — throughput
    μ2·(r + r²)/(1 + r + r²), r = μ1/μ2 (when equal — ⅔·μ). To check against the formula — `"shape": "gamma"` with cv 1
    (exactly exponential; without the field the spread is lognormal).

```json
{ "id": "PREP", "serviceMean": 0.77, "serviceCv": 1, "servers": 1, "inputCap": 2, "out": [ { "to": "WASH", "prob": 1 } ] },
{ "id": "WASH", "serviceMean": 1.25, "serviceCv": 1, "servers": 1, "inputCap": 0, "out": [ { "to": "SINK", "prob": 1 } ] }
```

## Zero buffer in a cycle (Буфер 0 в круге)

Steps with finite buffers (`inputCap`) that pass work to each other in a cycle can **get stuck for good**: each holds a
finished request and waits for a place at the next one, and the next one waits for it. Example (corpus network No. 243):
`N0` (pool, person `R0`) → `N1` (own ×2, `inputCap: 0`) → `N2` (pool, `inputCap: 0`, only `R0` can do it). `R0` holds
work finished for `N1`, both servers of `N1` hold work finished for `N2` and wait for `R0` — nobody can move. Two own
stations without buffers that send work back to each other — the same thing.

- Linter (no run) — warning `L030_ZERO_BUFFER_CYCLE`: who holds, whom they wait for, which steps have a finite buffer,
  and the lever. This is a **possible** deadlock: the run gets stuck only if everyone in the cycle holds finished work at
  the same time.
- Run, if the deadlock happened — warning `E_DEADLOCK` in `warnings` of `ops run` / `explain` / `report` (in how many
  replications, the steps, the moment) and the field `deadlock` in the engine result.
- **The measured lever — remove the buffer limit (`inputCap` empty) on ONE step of the cycle, any one**: on the corpus
  networks there is no deadlock after that on any seed. Buffer +1 does **not** rule the deadlock out (Nos. 27, 564, 760
  get stuck with it too). If "no place" is physics (one wash bay, one lift), do not remove the limit; break the cycle
  instead: give the holder a skill for the target step (a pool person with the skill carries on), or remove the return.
- A shift on a step does not break the cycle: in the morning the same server that holds the finished work comes back.
- `L031_POOL_ZERO_BUFFER_SHARED` — not a deadlock but a slow flow: a pool step without a buffer that a pool step feeds,
  the holder has no skill for the target, and the target's person also runs the source step and has a shift (`staffing`;
  without a shift the effect is almost zero — waiting at `A` 0.02 → 0.005 h — and there is no finding). The finished work
  waits for that person behind the whole source queue; a queue builds up overnight (example network: the bot escalates to
  `B`, `h` runs `A` and `B`, shift 9–18 — buffer at `B` 0 → 1 → empty: the bot handled 2578 → 4488 → 6086 requests,
  waiting at `A` 7.26 → 3.54 → 0.03 h). Lever: a buffer at the target (`inputCap ≥ 1`, better empty) or a skill for the
  target for the holder.
- `L032_FORK_ZERO_BUFFER_HANDS` — a fork that **never splits**: every branch without a buffer must start at the moment
  of the split (its own person / hand, its own server), and there are fewer people who can do such branches than branches
  (one person for two pool branches with `inputCap: 0`). Flow through the fork is zero; the run reports a deadlock
  (`E_DEADLOCK`; with the source going straight into the fork — "the source drops every request"). Lever: a buffer on a
  branch or a second person with the skill.

## Patience: at the source, and a step's own (Терпение: у источника и своё у шага)

- `source.patienceMean` — the total waiting BUDGET for the whole path (spent in all queues, blocking, repeat pauses).
- **A step's own patience** — `patienceMean` on a step: how long a customer is willing to wait IN THAT step's queue
  ("at the desk — 10 min, for the mechanic — 2 days"). Exponential, a new draw on each visit; waiting there does not spend
  the total budget. Those who leave — `abandoned` of the step. A single step with its own patience (Poisson arrivals,
  cv 1, no buffer) — the Erlang A reference (M/M/c+M) in the card, an exact value.

```json
{ "id": "DESK", "serviceMean": 0.05, "serviceCv": 1, "servers": 1, "patienceMean": 0.17, "out": [ { "to": "MASTER", "prob": 1 } ] },
{ "id": "MASTER", "serviceMean": 3, "serviceCv": 1, "servers": 2, "patienceMean": 48, "out": [ { "to": "SINK", "prob": 1 } ] }
```

## Parallel branches with a transit (Параллельные ветки с дорогой)

A branch of a fork (`forks[].branches`) may start with a station or a transit and go through transits up to the barrier:
"cutting in parallel with waiting 72 h for fittings from the supplier" — `branches: ["CUT", "BUY"]`,
`BUY → SUPPLY (transit) → JOIN`, or directly `branches: ["CUT", "SUPPLY"]`. A branch that can reach the exit through a
transit, bypassing the barrier, is refused before the run; one transit cannot start two branches (nested forks). Check:
two branches without queues — the join time is E[max] (for exp(a) and exp(b) — a + b − ab/(a + b)).

## Branches, no-shows, refusals (Развилки, неявки, отказы)

- Exit shares — `out: [{to, prob}]`, summing to 1. The end of the process — `"to": "SINK"`; `tag` — why it left.
- **"Every fifth one does not show up / cancels"** — a branch from the first step, **not** a reduced flow: otherwise the
  first step looks underloaded and the no-show share disappears from the report.

```json
"out": [ { "to": "LIFT", "prob": 0.8 }, { "to": "SINK", "prob": 0.2, "tag": "no-show / cancelled" } ]
```

## Request types with different routes (Типы заявок с разным маршрутом)

"Scoring approves 60 % of the simple ones, complex ones always go to a person" — classes at the source and **class
shares on the edge** (`probByClass`), not two edges to one step with a `classes` list (then the shares would sum to 2 and
`ops validate` would refuse). The common `prob` is the mixture over class shares; for each class the shares over a node's
edges sum to 1. Zero — the edge is closed to that class.

```json
"source": { "lambda": 2.5, "cv": 1, "classes": [ { "id": "simple", "share": 0.7, "priority": 2 },
                                                  { "id": "complex", "share": 0.3, "priority": 1 } ] },
"out": [ { "to": "SINK",   "prob": 0.42, "probByClass": { "simple": 0.6, "complex": 0 }, "tag": "approved automatically" },
         { "to": "MANUAL", "prob": 0.58, "probByClass": { "simple": 0.4, "complex": 1 } } ]
```

The whole thing — template `biz-bank` (`apps/web/src/logic/business-templates.ts`).

## Levers: what the owner wants to try (Рычаги)

`model.levers: [{ id, label?, cost, ops[] }]`, `cost` — **per week** (in `costs.currency`). Operations:

| Operation | What it does |
|---|---|
| `{ "set": "LIFT.serviceMean", "value": 1.2 }` | set the number at the path |
| `{ "scale": "source.lambda", "by": 1.2 }` | multiply the number at the path |
| `{ "hire": { "id": "new1", "like": "p1", "hours": [[9, 18]], "daily": true } }` | hire a person modelled on one from `resources` (every day 9–18) |
| `{ "resource": "p1", "hours": [[18, 22]], "daily": true, "mode": "present" }` | a person's hours: `present` — on site, `onCall` — on call (`response`, h) |

**Hours of the week or of the day.** Without `daily`, the `hours` windows are hours of the WEEK 0–168 from Monday
00:00: `[[9, 18]]` — Monday 9–18 only, `[[33, 42]]` — Tuesday 9–18. With `"daily": true` the windows are hours of the
DAY 0–24, repeated on all 7 days: `[[9, 18]]` — every day 9–18, `[[21, 24], [0, 9]]` (or `[[21, 9]]`) — every night
21–09. Week windows lying entirely within 0–24 without `daily` — warning `L043_LEVER_WEEK_HOURS` from `ops validate`.
`ops variant` prints how each person's hours changed.

**"On call" REPLACES the shift, it is not added to it.** `mode: "onCall"` on hours where the person was on site turns
those hours into on-call duty: the person is no longer on site there. If you need on-call only OUTSIDE the shift, set
windows outside its hours. `ops variant` names the replacement in words.

**Daily schedule (cycle 24).** The hours lever also works on a schedule with a 24 cycle (and any cycle that fits a week a
whole number of times): with `daily` the schedule stays daily; week windows without `daily` make it weekly.

The path is as in `parameters`: `<step>.serviceMean | serviceCv | servers`, `<step>.to.<target>` (a share),
`source.lambda`, `source.cv`, `person.<id>.rate`; transits — `<transit>.meanTime | cv`, places —
`asset.<id>.capacity` ("a 4th lift", an integer; does not apply to a resource with a `schedule` — refused with a reason,
change the levels instead) and `<transit>.capacity` (if a capacity is set), patience — `source.patienceMean`,
`<step>.patienceMean` (if set). The same paths are the source labels in `parameters`. Each edit is exactly one of the four
forms above, without extra fields: `{ "set": …, "to": … }` instead of `"value"` is a shape error `L000_SHAPE` from
`ops validate` (path `/model/levers/<i>/ops/<k>`). A path that does not exist in THIS model, a person or hiring template
not in the model, a repeated lever `id` — `L022_LEVER_BROKEN`; the text lists this model's paths. To check the effect:
`ops variant <package> --levers <id> --out v.json` — the output shows "numbers changed" and "hours changed"; both empty =
the lever touched nothing.

**`<step>.servers` — only for a step with its own servers and no shifts.** On a step with shifts (`staffing`) the
number of people by hour comes from the shift levels; a pool step (`staffedBy: "pool"`) has no servers of its own:
editing `servers` there changes no physics, so it is `L022_LEVER_BROKEN` (and a refusal of `ops variant`/`optimize`) with
a reason. Change pool people by hiring or by a person's hours; change a step's shift levels by editing the model (there
is no lever for them yet).

## Departments (Отделы)

Several departments in one model, with work flowing from one to another. You set the list of departments yourself —
there is no built-in one:

```json
"departments": [{ "id": "branch", "title": "Branch" }, { "id": "senior", "title": "Senior" }],
"stations": [{ "id": "R_ACT", "department": "branch", … }, { "id": "R_SENIOR", "department": "senior", … }],
"resources": [{ "id": "line1", "department": "branch", "skills": { … } }]
```

- `stations[].department` — the step's department; `resources[].department` — the person's "home department" (by their
  skills they may also work in others). A department is not physics: run numbers and the model hash do not change.
- Do not confuse it with `business[].branch` — a domain of the business map (an unknown one is replaced by "system").
- `ops report` — section "Departments and handoffs"; `ops explain` and `ops report` — `result.departments`: a request's
  time in a department per pass (waiting + work) and its share of the pass time; utilization of the department's people;
  handoffs "A → B" per week, waiting at the receiving department's entry and time at the seam, the three seams with the
  largest losses; the share of a person's working time in other departments. Computed from the visit journal of the same
  replications (method in `method[]`). Without `costs.unitsPerWeek`, handoffs are per model time unit, not per week.
- Whose department owns what is not a step (default): a **transit** (`transits`) and a **join** without a department —
  their time counts at the handoff "at the seam" and in total "outside steps"; an **approval** — the approver's
  department (if the approver has no home department — the step's); a **briefing** and an **agent** — the step's
  department. `transits[].department` (optional) gives travel time to the transit's department: in `departments[]` it
  has `transits` and `transitPerPass` (included in `timePerPass`), if the path step → transit → step is unambiguous (one
  such transit, no direct edge); otherwise still "at the seam". Handoffs are counted as without the field; the run and
  the hash do not change.
- Warnings `L026_DEPARTMENT`: a department of a step, transit or person that is not in the list, a person without a
  department, a step without a department, an empty department, a repeated `id`. They do not block a run.

## Role motivation (Мотивация ролей)

A role nobody wants is a common cause of a bottleneck: the senior must sit in the office and is taken off sales, while
the bonus is smaller than the lost sales. Describe role income, and the report compares the needed role with its source
role:

```json
"departments": [
  { "id": "branch", "title": "Branch", "income": { "base": 1000, "piece": [{ "step": "ISSUE", "pctOfValue": 20, "value": 55, "share": 0.5 }] } },
  { "id": "senior", "title": "Senior", "drawnFrom": "branch", "requires": { "presence": 1, "offSteps": ["ISSUE"] },
    "income": { "base": 1000, "roleBonusPct": 15 } }
]
```

- Income is **per month** (a month = 52/12 weeks; a default, confirm with the owner): `base × (1 + roleBonusPct/100)` +
  Σ requests taken on a step (run journal) × (`perItem` | `value × pctOfValue/100`) × `share`. The piece-rate part needs
  `costs.unitsPerWeek`. `roleBonusPct` and `pctOfValue` are percent (15 — "+15 %"), `share` and `presence` are shares.
- `resources[].income` — a person's own income, overrides their role's income.
- Mode 1 (income given): `L041_ROLE_POORER` when the role's income is below the source role's; the "Role motivation"
  section shows the gap, lost sales (`offSteps`), which bonus would even it out, the price of waiting at the role
  (request-hours at the entry; in money — `costs.waitPerHour["*"]`), presence against `requires.presence`, three levers.
- Mode 2 (no income): `L042_ROLE_INCOME_HYPOTHESIS` — a **hypothesis**, when the role has ≥ 2 symptoms: its steps are done
  by people from other departments; presence below `requires.presence` (or 50 %); the longest waiting among departments.
- Motivation does not change the run: numbers, hash and the other parts of the report stay the same. The description is
  checked by `L040_INCOME`.

## Money and time (Деньги и время)

- `costs.unitsPerWeek` — how many model time units are in a week (hours → 168). Needed so that a lever's `cost` and the
  report's money are on the same scale.
- `costs.perPreemption` — the price of **one** interruption (a defect, a changeover, an unhappy customer). In the
  report's money — the row "interruptions at «step»" = price × interruptions per week. Without `preemption` on steps the
  price is not applied (the report notes say so).

## Sources of numbers and confidence (Источники чисел и уверенность)

Every number of the model has a label in `parameters[path]`: `value`, the main kind `source`, `sources[]`, `status`
and `confidence` (`value`, `source`, `status` and `confidence` are required). The path is the number's place in `model`:
`source.lambda`, `<step>.serviceMean`, `<step>.servers`, `<step>.to.<next>`.

**Two fields, two vocabularies.** `sources[].kind` says where each piece of evidence came from (table below). The
top-level `source` is the label's main kind and has its own enum: `measurement`, `log`, `interview`, `document`,
`expert`, `assumed`, `vendor_promise`, `reconstructed`, `unset`. There is no `source: "system"`: a number from a
business-system export is `sources: [{"kind": "system", …}]` with `source: "log"`.

| `sources[].kind` | When |
|---|---|
| `observation` | timing, a measurement with your own eyes |
| `system` | an export from a business system (clinic system, till, CRM) |
| `log` | an event log parsed by `ops log` |
| `document` | a regulation, a shift rota, a booking grid |
| `interview` | from a person's words (the owner, an employee) |
| `analytics` | a calculation, an expert estimate |

**Confirmed** (`confidence: confirmed`) — if there is a `log` **or** two sources of **different kinds** not from the same
role (`role`). One source is a draft. `ops readiness` is confident when the flow and the time of each step are confirmed
(`R001_NOT_CONFIDENT` names the number that lacks a second source). The main kind `source` is the strongest of
`sources[]`, mapped kind → `source`: `log` or `system` → `log` > `observation` → `measurement` > `document` → `document`
> `analytics` → `expert` > `interview` → `interview`; without sources — `assumed`; a gap — `unset`.

**A labelled package, ready to copy.** [contract/examples/valid/labelled-numbers.json](examples/valid/labelled-numbers.json)
is a valid synthetic package (`ops validate` → `ok`, three `L012_PARAM_GAP` warnings for its gaps) with one label of
each kind. The shapes, in short — `value` is always an object, never a bare number:

```json
"parameters": {
  "source.lambda": {
    "value": { "kind": "point", "value": 2 },
    "source": "log", "sources": [{ "kind": "log", "note": "ops import of the order export, data/events.csv" }],
    "status": "confirmed", "confidence": "confirmed", "claimType": "seen_in_data"
  },
  "source.cv": {
    "value": { "kind": "point", "value": 1.2 },
    "source": "log", "sources": [{ "kind": "system", "note": "CRM order list, counted by hour" }],
    "status": "confirmed", "confidence": "draft", "claimType": "seen_in_data"
  },
  "intake.serviceMean": {
    "value": { "kind": "range", "min": 0.1, "likely": 0.15, "max": 0.25 },
    "source": "interview", "sources": [{ "kind": "interview", "role": "front desk", "date": "2026-11-28" }],
    "status": "assumed", "confidence": "draft", "claimType": "said"
  },
  "repair.serviceMean": {
    "value": null, "source": "unset", "status": "gap", "confidence": "draft",
    "question": "How long does the repair itself take for one order?", "askWhom": "workshop lead"
  }
},
"assumptions": [
  { "id": "placeholders", "text": "repair.serviceMean is an engine placeholder, not a fact: the label says gap.",
    "paths": ["repair.serviceMean"], "origin": "agent" }
]
```

- The point `value` (or the range's `likely`) must equal the number in `model` (`L013_PARAM_MISMATCH`); a range may
  leave out one of `min` / `max`.
- A gap has `value: null`, but `model` still needs a number for the engine. Keep the placeholder (the `ops start`
  starter does the same), list its path in an `assumptions[]` entry that says it is a placeholder, and never quote it
  to the founder. `ops readiness` and `ops next` treat a `gap` label as unknown; a run still uses the placeholder, so
  any output that rests on it is not a finding (check its list of unmeasured numbers).
- `claimType`: `said`, `seen_in_data`, `measured`, `document`.

**Which `status` to set.** `confirmed` — the number is confirmed by sources (measurement, system, log); `assumed` —
accepted without a check (then the report says "assumed", even if the source is a measurement); `gap` — there is no
number. `readiness` computes confidence from `sources[]` (the rule above), not from the `confidence` field.

**What cannot be labelled.** Labels go on numbers at the paths above. The arrival profile (`profile`), shifts
(`staffing`) and lateness (`lateness`) are not numbers at a path: write where they come from in `assumptions[]`
(`{id, text, paths, origin}`). A class with its own profile is the exception: its flow can be labelled at
`class.<id>.lambda` (the value is the profile's mean). Until it is, an assumption whose `paths` name
`class.<id>.lambda` or the entry flow (`source.lambda`) documents it: `ops next` says "described in assumptions[]",
not "no label". A step whose hours the owner did not name has no `staffing` (around the clock); that is an
assumption too.

**Money.** `costs.currency` is optional; without the business's own rates, the report's money is computed at training
prices (readiness says so).

## Comparison metrics (Метрики сравнения)

`ops compare … --metric`: `leadMean` · `leadP95` (default) · `throughput` · `wip` · `lossShare` · `profit` ·
`appointment`.

- **`appointment`** — "how long they wait after the appointment time": the mean lateness against plan
  (`result.appointment` of `ops run`) over all appointment groups, weighted by the number measured; less is better. The
  measuring point is `measureAt` (without it — the end of the first step, i.e. reception, not the doctor: for "how long
  they wait for the doctor" set `{ "station": "DOC", "at": "start" }`). A model without appointment arrivals — `refused` /
  `E_COMPARE`.

**Customers who left.** Lead time, p95, number in the system and waiting relative to the appointment are computed over
those WHO WAITED: a variant where more people leave looks faster. For these metrics the `compare` row carries `loss` (loss
share, the difference with the base and its 95 % interval — paired differences on the same replications) and
`verdictWithLosses`: `trade-off` if "better" was bought by people leaving (or "worse" because those who used to leave now
waited), by losses if there is no difference in time; material from 1 percentage point. The `verdict` field is unchanged.
To decide the trade-off — `--metric profit` (prices) or `--metric lossShare`.

**`validate` ⊇ `run` refusals.** `validate` tries the engine itself on a short window: a combination the engine rejects at
start (preemption + shared resources and the like) is `L100_MODEL_ERROR` "the engine will reject the run: …".

## What `ops variant` writes (Что пишет `ops variant`)

On a package 1.0 — **a package 1.0** (`ops-architect/model-package`): untouched numbers, assumptions, time unit as in
the input; changed numbers carry a trail (`trail`) in `parameters`. On a 0.x constructor file — a 0.x file. The format is
named in the output: the line "format: …" and `result.format` (`package` | `sandbox-net-0.x`) in the envelope (stdout).
A variant is accepted by `validate`, `run`, `compare`, `report`, `calibrate`, `optimize`. A variant is the new "as is":
the applied levers are removed from `levers` (otherwise a hire "already exists" — L022), their trail is in the labels of
the changed numbers; the remaining levers are what can still be done. The variant's `optimize.budget` is NOT reduced by
the price of the applied levers — the next `optimize` on the variant counts the budget anew (reduce it yourself).

## Calibration from a shift-bot journal (Калибровка по журналу бота «Смена»)

A shift bot's journal is JSONL with a hash chain: each record has `n`, `ts` (seconds, server time), `ev`, `prev`,
`hash`. A task is `ev: "task"` with `kind`, `state`, `who`, `approval`.

```
ops calibrate-journal journal.jsonl --model net.json --tz 4 --out report.json --net-out proposal.json
```

1. **The chain comes first.** A broken one (a retroactive edit, a deleted or inserted line, a splice) — `refused` /
   `E_CHAIN` with the line number; no numbers, the model is not touched.
2. **Times by kind:** waiting = from the task's birth in the queue (`pool`/`new`/`accepted`) to the first
   `traveling`/`started`; work = from there to `done` minus pauses (`paused` → resumption), if the moment of taking it is
   visible (`notdone`/`skipped`/`declined`/`transferred` — not). Median, p90, n, and by hour of day (`--tz` — hours from
   UTC; e.g. UTC+4 → 4). The bot reuses task numbers — opened after closed = a new cycle.
   Tasks the bot created already in progress (its own task `self_start`, a trip/service) — in work, with no waiting.
   The birth is visible after the first daily `anchor` for all tasks except carried-over ones (id ending in "↻N";
   copies "↻N*" — a refusal into the pool, "↻N→" — a transfer — are today's); before the anchor — only for the first
   `pool` record and `self_start`. Start unknown — `kinds[].bornBefore`: not counted in waiting; counted in work if the
   first record is in the queue (taking is visible — carried over in the queue, `accepted` before the anchor); the first
   record already in work — `kinds[].takeUnknown`, neither waiting nor work. No anchor in the journal at all —
   `E_NO_ANCHOR` with an explanation. A transfer (`transferred`) closes the source's cycle (the "→" copy continues the
   work). Taken and not closed by the end — `kinds[].openAtEnd` + `E_OPEN_AT_END` (work time may be understated).
3. **Kind → step:** `--map "intake=P,handover=V"`, otherwise the step with the same id or label (case-insensitive,
   ё = е). No match — `E_UNMATCHED`: times are computed but do not go into the model.
4. **The edit:** a step with ≥ 20 closed jobs — `serviceMean` = the mean, `serviceCv` = s/mean, label "measurement, log";
   fewer — `E_LOW_DATA` "not enough data", the number is not touched; all durations 0 — `E_ZERO_DATA`, not touched either.
   `serviceMean` is in the model's unit (`costs.unitsPerWeek`: 168 — h, 10080 — min, 7 — days, 1 — weeks;
   `result.modelUnit`); a different one — `refused`/`E_TIME_UNIT`; not recorded — hour with `E_TIME_UNIT`, and `--write`
   is not applied. Without `--write` the model **does not change**: the diff is `result.changes`, the proposed network —
   `--net-out`. `--write` rewrites a constructor file atomically; a package 1.0 is not rewritten (`E_WRITE`) — edit it by
   the diff. People (`people`) and layers (`layers`) are carried over; if the import dropped something (`E_IMPORT` "model
   not loaded in full"), `--write` refuses (`E_WRITE`) and `--net-out` is written for comparison; import notes (`E_IMPORT`
   "while loading the model": labels without their number and the like) do not block the write.
5. **The senior:** `result.senior` — the share of approval requests without an answer for > 30 min (request — `approval`
   became `pending`; answer — `approval_decided` or approved/rejected; a record without `approval` after `pending` — a
   withdrawal).
6. **Does it look like shifts?** Before editing, look at `people`, `period`, the hours: 1–3 people, night hours, "work"
   of 17 h — that is a bot test run, not a shift; do not carry such numbers into the model.

## Common event journal: any business (Общий журнал событий: любой бизнес)

The bot journal is just one **adapter**. There is one calibrator, and it reads the common event journal — CSV, one row =
one visit of a request to a stage. The column names are exact and currently Russian:

```
заявка,класс,этап,исполнитель,поступление,взято в работу,завершено,длительность,исход,восстановлено
```

(request, class, stage, performer, arrived, taken into work, finished, duration, outcome, restored.)

The same columns are read by `ops log` / `discover` / `backtest` (times in ISO). A clinic system, a restaurant POS, a
warehouse WMS, a CRM — export into these columns, not a new calibrator.

```
ops calibrate-journal events.csv --model net.json [--map stage=step] [--with-restored] [--net-out f] [--write]
ops calibrate-journal journal.jsonl --model net.json --events-out events.csv   # bot journal → common journal
```

- Input format by the first character: `{` — a bot journal (chain), otherwise CSV. A time without a date — `refused` /
  `E_TIME`.
- `длительность` (duration, seconds) — work without pauses (the bot writes it if there were pauses); empty — finished −
  taken.
- `исход` (outcome) — empty / «выполнено» / done — the work was done; anything else (refusal, notdone, transferred) —
  waiting counts, work does not.
- `восстановлено` (restored) — which times are not measured: «поступление», «взято», «завершено», comma-separated, «да»
  (yes) — all. Such times do not go into the number (`E_RESTORED`); with `--with-restored` they do, but the number's label
  is "assumed" with the source "k of them restored (not measured)", `changes[].restored = k`. The bot adapter marks as
  restored the arrival of tasks whose birth in the queue is not visible, and the taking if it is not visible.
- The report has the same fields as for the bot (`kinds`, `changes`, `lowData`), without `chain`/`senior`;
  `meta.source: "events"`.

### Calibration targets from a log: `ops calibrate --log`

`calibrate-journal` puts MEASUREMENTS (work time) into the model. `ops calibrate --log` is different: it fits
ASSUMPTIONS (numbers with a range, not measured) so that the model reproduces what the log shows. Targets come from the
log by code, not by hand:

```
ops calibrate net.json --log events.csv --holdout 0.25 --out r.json [--net-out fit.json]
ops calibrate net.json --log events.csv --windows 4 [--test-windows 2,4] --out r.json
ops calibrate net.json --log events.csv --holdout 0.25 --share "Senior@decision,approval" --out r.json
```

- Targets (in the model's unit, `costs.unitsPerWeek`; not recorded — `refused`/`E_TIME_UNIT`, as with `--write`):
  `<step>.wq` — mean waiting (taken − arrived); `leadP50`/`leadP95` — lead time of a finished request;
  `share.<person>@<steps>` — the share of visits taken by that person (`--share`, several separated by ";"). Stage and
  person are matched by id or label.
- A target's tolerance is the 95 % interval from the sample: mean — 1.96·s/√n; quantile — order statistics; share —
  Wilson. And no narrower than the batch-means interval (neighbouring waits in a queue are correlated; the iid formula
  understates it several-fold under load). Fewer than 20 observations, or restored times — not a target, with the reason
  in `E_TARGET`. What was excluded is reported with a count: visits without "taken" (open at the end / closed without
  being taken), "taken" before "arrived", unfinished requests. Requests still open at the end of the log in the held-out
  part — `E_CENSORED` (the longest ones are missing from the window's numbers: wq/lead understated).
- Log targets replace the same-named ones in `net.calibration`; the model's other targets stay (a warning).
- `--holdout d` — targets from the early part, the check on the last share. `--windows k` — k windows of equal length (a
  request belongs to the window of its first arrival); targets from the pool of training windows, the check on each
  held-out window (by default the last) separately. Without a held-out part — `E_NO_HOLDOUT`: a check on the same data
  proves nothing.
- Result: `result.journal` — `windows[]` (bounds, role, number of requests, target values per window), `targets[]` (with
  `n` and source), `atypical[]`, `check[]` (per held-out window: log ± tolerance against the model, matched / total; the
  match rule is the same as for calibration).
- **An atypical window** — a training window whose value is further from the median of windows than the window's
  tolerance + the median of tolerances: `E_ATYPICAL`. The median, not the pool: the pool is pulled towards the outlier and
  hides it. The decision is a person's (hold the window out with `--test-windows`, or accept that the process changed).
- **A performer's share → dispatch weight.** `--share "Boris@Assembly"` gives a share target from the `исполнитель`
  (performer) column; `--fit-weight "S@B=0.2:6"` (step@person=min:max, several separated by ";") allows fitting the
  weight `dispatch.weights` of a step with `dispatch: {mode: "weighted"}`. A pool person without a weight has 1 (as in
  the engine). The range is given by the flag only: the weight's path is not labelled in `net.params`, a fitted weight has
  no label and no trail (a warning) — the value is visible in the report's `params[]` and in `--net-out`. The flag also
  works without a log (the `share.…` target from `net.calibration`).
- One window shorter than several "relaxation times" of the queue wanders on its own (ρ = 0.75, 20 days: ±25 %) — a miss
  on one window does not refute the model yet; look at all held-out windows.

## Forecast ahead and check (Прогноз вперёд и проверка)

One forecast before the window, the check after it. Metrics: `senior-unanswered-30m` (share of the senior's decisions
without an answer for > 30 min; in the model — waiting at the senior's step > 0.5 h) and `senior-response-30m` (waiting
+ the decision itself > 0.5 h — exactly what the log measures as "request → decision"; more precise for checking against
the log).

```
ops forecast record net.json --metric senior-response-30m --horizon-days 7 --forecasts forecasts.jsonl
ops forecast check forecasts.jsonl journal.jsonl            # after 7 days
```

- **The metric is a common template** for any business: `<wait|response>><threshold><m|h|d>@<step[,step…]|approval>`.
  `wait>15m@intake` — the share of intake visits with waiting > 15 min; `response>2h@order,assembly` — the share of
  visits to these steps finished later than 2 h after arrival. The senior's metrics are presets:
  `senior-unanswered-30m` = `wait>30m@approval`, `senior-response-30m` = `response>30m@approval`. Steps in the metric and
  `--step` — one or the other.
- The check log is a bot journal (chain) or a common event journal (CSV, ISO times). Presets on a bot journal go by
  approval requests; the template goes by stage visits with the same id or step label (`journalSteps` in the record), a
  bot journal through the adapter (stage = task kind). Someone who left without being taken (outcome ≠ done) is treated
  like a withdrawn request: "> threshold" if they waited longer, otherwise not counted. Restored times do not go into the
  check (the row's text).
- The senior's step in the model is the hidden approval steps (`approval` on steps); if there are none — `--step <id>`
  (otherwise `E_NO_STEP`).
- The value is the mean over replications, the interval a 95 % t-interval; the record holds the date, horizon, model hash
  (sha256), seed and window.
- The forecasts file is append-only (atomic); a broken one is not appended to (`E_FORECASTS`).
- `check`: the log's chain → requests that arrived in the window [date; date + horizon) → verdict `match` (|log −
  forecast| ≤ 30 % of the forecast), `miss` (→ recalibrate), `early` (the log has not reached the end of the window yet),
  `no-data`, `incomparable` (a `senior-unanswered-30m` forecast: the log measures request → decision, only
  `senior-response-30m` is checked). A miss whose tolerance overlaps the log's 95 % interval (Wilson) — `noise.withinNoise`
  + `E_NOISE`: by the rule it is a miss, but one window with a small n does not prove a model error.
- The 0.5 h threshold is converted into the model's unit (`costs.unitsPerWeek`; the record has `modelUnit`,
  `thresholdModel`); an unknown unit — `E_TIME_UNIT`.

### Forecast registry and track record (Реестр прогнозов и track record)

Trust in a model is not one match but a history of forecasts recorded BEFORE the fact. The forecasts file is the
client's registry (keep it next to the project: `client/forecasts.jsonl`), append-only.

```
ops forecast record net.json --metric response>30m@approval --horizon-days 7 --forecasts client/forecasts.jsonl
ops forecast check client/forecasts.jsonl journal.csv       # after the window: hits + track record
```

- **Recording.** The window starts at the moment of recording (without `--at`). The record holds: the model (sha256), the
  metric, the forecast, the 95 % t-interval of the mean (`lo..hi`), the **80 % prediction interval of the window's actual
  value** (`pred`: quantiles of shares over windows of the same length in the model run, replications × windows; needs
  ≥ 10 windows — otherwise `E_PRED_SHORT`, and the forecast does not count), `registeredAt` (the recording clock), `seq`,
  `prev` (hash of the previous line), `hash` (sha256 of the record). An edit, insertion, deletion or reordering of a line
  breaks the chain; `check` and `record` refuse with the record number (`E_FORECASTS`). A tail deleted in full is not
  caught by the chain — hand the registry head (`trackRecord.head`) to the client together with the forecast.
- **No backdating.** `--at` earlier than the recording clock (60 s tolerance) — the record is `retro: true` (a
  backtest): it does not go into the track record and does not block an honest forecast. A second record on an
  overlapping window with OVERLAPPING steps — `E_REREGISTER`, whatever the model, metric, threshold and unit (`30m` /
  `0.5h` / `30мин`, `wait` next to `response`, `--step a` next to `a,b`): one window — one forecast on the visits,
  otherwise n inflates and the convenient variant is chosen after the fact. Another metric on the same visits — a separate
  registry.
- **The miss metric is the business's.** Template `<wait|response>><threshold>@<steps>`; without `--metric` the metric
  of the registry's last record is used, and in an empty registry — `response>30m@approval` ("answer later than 30 min"
  on approval steps) with warning `E_DEFAULT_METRIC`. Those who left before the threshold — `withdrawnEarly` (not counted,
  not late), after the threshold — "later than threshold".
- **The check.** A row has `inPred` (the window's actual value inside `pred`, bounds inclusive), `error` (actual −
  forecast); the verdict ±30 % as before. `trackRecord` — over registered, non-backdated records with a closed window,
  data and `pred`: hits with a 95 % Wilson interval, calibration (80 % intervals should catch ~80 %: `consistent`; fewer —
  `narrow` with a direction, more — `wide`; < 10 forecasts — `too-few`), bias (mean actual − forecast, 95 % t-interval,
  mean |error|), **the final criterion**: ≥ 10 counted forecasts and hit rate ≥ 70 % — `final.passed` and a log line.
- **Not counted:** an uninformative interval — width ≥ 0.5 of a share, or degenerate [0; 0] / [1; 1] (the outcome is
  known in advance); fewer than 5 visits with a known outcome in the window. **A counted miss:** the log window's volume is
  not comparable with the model (outside ×2 of the median visits of the model window and further than 3·√median) — the
  model did not describe the flow. "Wide" intervals (`wide`) do not pass the final. A window is checked when the log has
  reached the end of the window + threshold. Those who left from impatience in the model (`eventLogLeft`) follow the
  log's rule.
- **Accuracy, not only calibration:** an honest 80 % interval of any width catches ~80 %, so the final also requires "the
  model is more accurate than a naive forecast": the mean interval score (width + 10 × the actual's distance outside the
  interval) of the model is smaller than that of the "as before" baseline — the metric's share in the log before the
  window, with the window's sampling noise. The baseline exists if the history before the window is ≥ the window length
  and has ≥ 20 visits; fewer than 10 windows with a baseline — "not checked", the final is not passed.
- **Assumptions of the check, stated out loud:** window volume and the naive baseline ignore the day of the week and the
  season (a weekend window against a weekday model — "not comparable"); windows are treated as independent; the forecast
  is repeated over the log population that `check` compares (approvals without their own steps — all of the senior's
  requests; template — id ∪ step labels).

## A page for the owner (Страница для собственника)

```
ops report model.json --onepager --vs variant.json="Fourth mechanic" --md page.md --html page.html --date 26.11.2026
```

- One A4 page in the business owner's language: what hurts, what we propose, what it rests on, what we will check. Print
  from the browser (`page.html` → "Print → PDF").
- Give a variant a name (`--vs file=Name`), otherwise the file's title, the lever labels from `ops variant` or "Variant N"
  are used (warning `W_ONEPAGER_NAME`).
- "What to measure first" with variants is by decision: which number could change the choice, how many observations are
  enough, and when further measuring does not pay off. A long computation (`W_ONEPAGER_VOI`) — reduce `--R`/`--horizon`
  or raise `--voi-budget`.
- A lever variant with a person in its label is named by the action: "Workshop: shift 12–21".
- Money only at the business's own prices (`costs`): the simulator's training prices never reach the page. `--metric
  profit` without the business's own prices — the comparison is by waiting time, the page says "money not assessed — no
  business prices", the envelope has `W_ONEPAGER_MONEY`.
- Durations in minutes/hours/days only if the time unit is set (`costs.unitsPerWeek`).
- Record a forecast for checking in advance (`ops forecast record`) and pass the file with `--forecasts`.
- Names are never printed: people appear as roles; a name is recognised in any form (case forms, surname alone,
  initials, Latin script, "Marina's department"); a contractor is "Contractor". Business labels (steps, departments,
  company, variant names) are allow-listed: the stop-list of terms (whole words) does not touch them. If a line is still
  removed (an internal id, a term, a name), the section shows a note "Part of this section is hidden…" and never goes
  empty; the envelope has `W_ONEPAGER_LEAK` — rename the step.

## Command output (Вывод команд)

Without `--out`, `validate`, `explain`, `compare`, `diff`, `report`, `readiness` write the envelope to stdout; `--out -`
means stdout for every command. The older commands (`run`, `variant`, `optimize`, …) write the same envelope
(`contract/output.schema.json`) — there is one output format; `--legacy` and `--envelope` were removed and are an argument
error. Exit code = the envelope's `code`: 0 ok · 1 invalid/refused · 2 error (arguments, file cannot be read) · 3 not
written.

## The agent's order of work (Порядок работы агента)

1. `ops validate` → fix by `hint` until `ok`.
2. `ops readiness` → add the sources that `R001` points to.
3. `ops run`, `ops explain` (bottleneck and causes of waiting).
4. `ops variant --levers …` → `ops compare <base> <variant>` (what the lever gave) → `ops report` (labels and trails) →
   `ops report --onepager --vs …` (the page for the owner).

With a founder in the loop, the full playbook — workspace, `ops next`, interview — is in [AGENTS.md](../AGENTS.md).
