# Validation: metrics, scope, re-checks, and testing the method

*Part of [the Nercy Method](README.md). Status: the protocol is written; no results exist.*

This document answers four questions. How do we know a placement worked? When should the method not be used? When must its findings be re-checked? How will the method itself be tested?

## Success metrics

A placement worked if these move the right way against the forecast. Each metric needs a baseline from before the change, with its source and interval, and a comparable period for the check.

| Metric | How to measure | Where it comes from |
|---|---|---|
| **Errors and rework** | Share of items returned, corrected or redone after a step, per week | Returns as edges back in the model; the log or export (status changes, reopened items); a count by hand if neither exists |
| **Recovery time after a key person's absence** | Time from the start of an absence until the step's error rate and waiting time are back to their usual level | The log, with presence data (rota, leave calendar). Needs reliable presence records; otherwise "no data" |
| **Flow and time through the process** | Throughput per period; mean and spread of time from entry to exit | `ops run` / `ops explain` on the model; the log via `ops import` |
| **Silent input repairs by the agent** | Count per week of items where the agent fixed an input instead of returning it | The exception flow of step 2 (every silent repair is a record); planned counter in the tool. Until it exists, a sample check by hand |
| **Share of forecasts that came true** | Forecasts checked "came true" divided by all checked; "cannot say" reported separately. Event forecasts with a probability are also scored against their probabilities; the judge is not the author | The forecast registry (`ops forecast check`) for model forecasts; `ops judge score` for event forecasts (judgments) |
| **Breakage signals that fired** | For each decision: did its breakage signal fire when the decision broke, and did anything break without the signal firing | Forecast checks; the decision list |

A metric without a baseline is a gap, not a zero.

## When not to use the method

The method is not needed, or does harm, when:

- **the process has one person** and no handover: there is nobody to compare and nothing to transfer; the question is about that person's own work;
- **the flow is purely digital, with no people** in it: there are kuse of scripts and agents, but the interview has nobody to ask; use ordinary testing and monitoring;
- **there is a crisis**, and order must come first: steps 1 and 2 only, and the asobi search later;
- **there is no access to people for interviews**, or the founder does not accept the rules in [people.md](people.md): the asobi search cannot run, and any result would rest on hidden data;
- **the value of the agent is outside flow** (quality, night coverage, a new service): the method prices time, throughput and money in an existing process, and says nothing about the rest.

## Re-check triggers

Asobi change. A finding is valid for a carrier, a performer and a volume. Re-check the asobi cards and the asobi-risk of a role when:

1. **the carrier changes**: the person leaves, joins, or moves to another place;
2. **the agent changes version**: a new model, a new prompt or new tools. Its kuse may be different;
3. **the flow grows N times**: by default N = 2. A filter that held at one volume may not hold at another. N is a convention;
4. **a forecast fails**: re-check the cards it was based on, and see whether the failure shows a fault in the method (then an entry in [CHANGES.md](../../../docs/method/CHANGES.md)).

Plus a **quarterly review**: once a quarter, go through every role sheet in scope, mark which cards are still valid, and check forecasts that came due.

## Testing the method itself

**The method has not been validated.** This section is the protocol for doing it. It states no results.

**Why it is needed.** The uses so far on real processes were a private retrospective pilot with one coder and blind control runs on two private processes against an answer key (30 Nov 2026). A retrospective case with one coder shows nothing about whether the method predicts, or whether two people would find the same asobi; the blind runs show what the steps see and miss, not whether forecasts come true. They are the reason for the protocol below, not evidence for the method. The lessons it forced are in [CHANGES.md](../../../docs/method/CHANGES.md).

### 1. Pre-registered forecasts

- **3–5 live processes**, each where a performer is about to change.
- For each, the method runs at standard or full depth **before** the change.
- Every decision per asobi, and every negative outcome, is recorded as a forecast ([templates/forecast-record.md](templates/forecast-record.md)) in the registry, before the change.
- Each forecast names its metric, source, baseline, expected value, comparable period, the condition under which it fails, and a check date **2–4 weeks** after the change.
- At the check date, the forecast is checked against the facts. "Cannot say" is reported as such, not dropped.
- A forecast that is a judgment rather than a model output (a person's or an agent's probability on a yes/no event) goes into the judgment registry with `ops judge add`: the event, its deadline, the probability, the minimum number of observations, and a judge who is not the author. Failure is the negation of the event, with no zone in between. Competing estimates of the same event (the ordinary task mapping, a premortem, the owner) are recorded with it as opponents. The judge records the outcome with `ops judge resolve`; `ops judge score` compares author and opponents by the Brier score on the same events; `ops judge anchor` gives the hash to store outside the registry ([INTERFACE.md](../../../docs/agent/INTERFACE.md#ops-judge)).

### 2. Inter-rater test

- **Two people** (or two agents of different origin) search for asobi on the **same process**, independently: separate interviews or the same recorded material, no contact until both lists are closed.
- **Before the test**, they agree the matching rule: two findings match if they name the same carrier, the same point and at least one common function.
- Report: the number of findings on each list, the number that match, and the findings on only one list. Report raw counts. Any agreement statistic is computed from those counts and shown with them.
- A low match is a result about the method's definitions, and goes into [CHANGES.md](../../../docs/method/CHANGES.md).

### 3. Blind control runs

- One or more runs (people or agents of different origin) analyse a process **without access to the interviews**, from the documents, logs and, where consented, the work chat. An answer key is built separately from the interviews and closed before the runs.
- Report, for the key and for each run: the number of functions, and **by source**: found in documents, in the chat, in logs, known only from interviews.
- Run a **premortem** as a baseline on the same process and score it against the same key. What the method finds beyond the premortem is its added value on that case; an equal showing is reported as such.
- Report raw counts and the matching rule, as in the inter-rater test. A run is a result about what the method's steps see, not about whether its forecasts come true.

### 4. Case protocol

For each case, write down before the start:

- the scope (step 1), the depth level, who runs it;
- consent under [people.md](people.md);
- which data exists: log fields, presence records, comparable periods;
- what an ordinary task mapping would conclude (written by someone else, or before the asobi search), so that the method's added value can be seen;
- what a premortem names (step 3b, written before the rest of step 3), so that the added value over the cheapest wide pass can be seen;

and after the check:

- the honest table: one row per forecast, with what was forecast, what happened, came true / failed / cannot say, and whether the method or the data was at fault.

### 4. Control cases

A control case runs the tool blind on a package of materials against a key the checker wrote and dated before the run,
next to opponents on the same package (task mapping, a 30-minute premortem, the owner's answer). Strips are counted
separately: found from the key versus the best opponent, false findings versus confirmed ones, a planted phrase with
no trace, the overlap of two tool runs versus the tool and the premortem, and event outcomes from the forecast
registry. `ops control` builds the blind package (stop words, lines that hint at what was hidden, `MANIFEST.sha256`),
seals the key, and turns the judge's matches (`case.json`) into the strips and a verdict of works / does not work /
cannot say, the same way for every business. The format is in [../agent/INTERFACE.md](../../../docs/agent/INTERFACE.md). The
command only counts; matching a finding to the key stays the judge's call.

### What counts as a result

Only checked forecasts, inter-rater counts and blind-run counts from this protocol. Retrospective cases, synthetic cases and examples in these documents are illustrations.

## Change log rule

Every change to the steps or the terms of the method names the case that forced it, in [CHANGES.md](../../../docs/method/CHANGES.md). A change without a case is marked "editorial, no case". This keeps the method from drifting by taste.
