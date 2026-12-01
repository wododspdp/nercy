# Changes to the method

*Part of [the Nercy Method](../../archive/docs/method/README.md).* Each change to the steps or the terms names the case that forced it. A change with no case is marked "editorial, no case". Rule: [validation.md](../../archive/docs/method/validation.md#change-log-rule).

## v5 — 01 Dec 2026

**Forced by tests of v4 on two private businesses** (not named, types not published). v4 was compared with the simplest baseline — a premortem, the same agent asked "a month later things are worse: name the reasons" — and with its own thresholds. v4 did not beat the baseline:

| Test | v4 | Simplest baseline |
|---|---|---|
| T3, blind discovery (business A, answer key of 43 functions) | 13.5 and 9.5 | premortem 15.5 |
| T9, thin input, business A | 23 | premortem 17 |
| T9, thin input, business B | 16.5 | premortem 17.5 |
| T2, chat signals against known roles | 35 % | threshold 70 % |

v4 won in one test (T9, business A) and lost in the other three. **Why.** (1) The v4 steps are what a strong agent does by itself anyway: a guide to thinking adds little to a model that already thinks. (2) The bottleneck is information, not reasoning. (3) The hidden work of systems — what a robot writes, whom a watchdog alarms, on whose login an integration runs — is seen by nobody: it is not in the chat. Where v4 did win is where the tool did the work: reading a large chat, and the outgoing check.

**What changed.** The method moves from "a guide to thinking" to "a guide to getting the data": the tool opens up the systems read-only, finds indirect signs of breakage, and the agent turns them into questions to people and decisions.

1. **Signs of breakage, P1–P12**, each with a rule, a threshold as a parameter, the data it needs, a question and a check of the fix. → [signals.md](signals.md), [templates/signal-card.md](templates/signal-card.md).
2. **Depth first.** Rules only for P1 (a single recipient of alarms) and P7 (an account on a person) until the full cycle card → question → answer → fix → rescan works; the other signs report "no data" or "skeleton". → [signals.md](signals.md).
3. **What counts is what is resolved.** A finding without the owner's decision = 0. `fixed` only after a rescan; an accepted risk only with who decided, why, when to review; two shares, never summed. → [signals.md](signals.md#statuses-and-what-counts).
4. **Blind zones first.** Every report opens with what was not looked at. → `cards.md`.
5. **Sources are untrusted input.** Text from chats and CRMs is data, escaped in reports. → [signals.md](signals.md#source-text-is-data).
6. **Knowledge out of heads** is written as a [knowledge card](templates/knowledge-card.md) and verified by a second person doing the work by it.
7. **The agent protocol** is rewritten around this cycle (modes A and B); the v4 steps stay as the [model loop](../agent/model-loop.md). → [AGENTS.md](../../AGENTS.md).

8. **One common schema, adapters outside the core** (stage 2). The signs read one schema of five entities — automation, performer, account, recipient of a signal, event — and an adapter manifest that says what was read and what was **not** read; the unread is a blind zone. `ops connect` checks every adapter's output before it reaches the signs. Editorial, from the project decision of 01.12.2026; no new case.
9. **Severity is derived, not assigned.** From the volume through the point as a share of the whole flow, a precedent and money without a rule; unknown when the volume is unknown, and then the card asks for it. → [signals.md](signals.md#the-severity-rule). Thresholds proposed in the project and frozen in the parameters before any run.
10. **Questions are ranked by the number of cards an answer closes.** → [AGENTS.md](../../AGENTS.md).

These tests are not evidence that v5 works. The proof is planned on a third business that the author does not know from the inside, with an answer key made by someone else; the rules are frozen before that run.

## v4 — 30 Nov 2026

**Forced by blind control runs on two private processes** (not named, types not published). Runs without access to the interviews were compared with an answer key built from them. They show what the steps see and miss; they are not evidence that the method predicts (see [validation.md](../../archive/docs/method/validation.md#3-blind-control-runs)).

1. **Informal functions live in heads and chats.** 25 of the 43 functions in the answer key were known only from interviews; no run found them in the documents. Added: collection as an explicit part of step 3 (3a): a short interview per role touched, with a [role interview](../../archive/docs/method/templates/role-interview.md) template of eight questions asked for the last concrete case; reading an export of the work chat; documents as the declared work. Consent and minimisation rules for the chat. → README step 3a, [people.md](../../archive/docs/method/people.md#the-work-chat-and-the-role-interviews).
2. **The switched-off container.** Every run saw a webhook receiver as an incoming flow; no run asked what it wrote out by itself (a field in the deals of the CRM, read by others). Added: the mandatory **outgoing check** (3c) for everything switched off, changed or handed over (a service, a container, a person, a bot): what it writes, sends or changes, where, which field, who reads it, who notices if it stops. Added: a declared function still needs a decision when its performer is switched off. Template: [outgoing check](../../archive/docs/method/templates/outgoing-check.md). → README step 3c, [terms.md](../../archive/docs/method/terms.md#outgoing-check), [decisions.md](../../archive/docs/method/decisions.md).
3. **A three-minute premortem named mechanisms about as well as the method.** Added: the premortem as the first, wide pass (3b); the method is the second phase: each reason is checked for traces and broken into functions (role, step, what it does, confirmation); a reason with no case and no trace is marked "from words" and gets no decision. Added to the validation protocol: the premortem as a baseline. → README step 3b, [terms.md](../../archive/docs/method/terms.md#premortem), [validation.md](../../archive/docs/method/validation.md#3-blind-control-runs).
4. **Functions get a confirmation level and a weight.** Confirmation: trace / case / from words. Weight: high / medium / low / unknown, written with what confirms it (an open criticism: the method did not say how much the outcome depends on a function). → README step 3d, [terms.md](../../archive/docs/method/terms.md#function), [templates/asobi-card.md](../../archive/docs/method/templates/asobi-card.md).
5. **Forecasts and decisions made checkable by someone else.** Event forecasts carry an event, a date, a probability and a judge who is not the author, and are recorded before anything is decided. Every decision carries a breakage signal. → README steps 4–5, [templates/forecast-record.md](../../archive/docs/method/templates/forecast-record.md), [decisions.md](../../archive/docs/method/decisions.md).
6. **The answer to a change question has a fixed form**: the [task card](../../archive/docs/method/templates/task-card.md) in seven points (materials, functions, confirmation, what stops, what does not break, decision and breakage signal, what is missing). → README "The order of an analysis".

## Sources — 30 Nov 2026

**Editorial, no case.** No step or term changed.

- Citations checked against primary sources: the substitution myth is credited to Dekker & Woods (2002); Merton is cited by the 1968 edition, ch. III; Alter's definition of a workaround is stated and the method's narrower use is marked; details added for Gneiting & Raftery, Alter, Bainbridge and Hollnagel.
- Positioning: "On whose shoulders" extended with Organ (OCB), Hopp & Spearman (variability buffering), Feigh & Pritchett, coactive design, IAEA knowledge loss risk management, Hyrum's law, Bansal et al. (2019), Ma et al. (2024) and IMPRINT.

## v3 — 28 Nov 2026

**Forced by a retrospective pilot on a real process (private).** One coder, after the fact; it is not evidence for the method (see [validation.md](../../archive/docs/method/validation.md#testing-the-method-itself)). The business is not named.

1. **Workaround and asobi blur.** A task someone took on themselves benefited both the person and the process, and still spoiled the data. Added: the *workaround of a system defect* (the system lacks a legitimate way). Added: the *abuse point*, where visibility alone is not enough and a restriction or ban is right (the workaround pays the person more than it serves the process, or hides other work). The default stays "make visible, do not forbid". → [terms.md](../../archive/docs/method/terms.md#workaround), [decisions.md](../../archive/docs/method/decisions.md#before-the-table-holes-and-workarounds), [people.md](../../archive/docs/method/people.md).
2. **Test question 3 separates "no effect observed" from "effect not measured".** The second is an *untested candidate*, not a habit. "Medium" by a model counts only if the conclusion survives a sensitivity check of the assumption that drives it; if the verdict flips, it stays weak. → [terms.md](../../archive/docs/method/terms.md#the-asobi-test), README step 3c–3d.
3. **Most findings were actions and decision rights, not traits; some carriers were groups.** An asobi may be an action, a habit or a decision right of a carrier; the carrier may be a person, a group or a role. A hole has two kinds: a *knowledge hole* and a *structural hole* (nobody is at the place when needed). → [terms.md](../../archive/docs/method/terms.md#hole), README step 3b, 3e.
4. **"Strong" by absence was rarely available and often confounded** (season, unreliable presence records). A natural experiment counts as strong only with a comparable period and reliable presence data; otherwise medium at best. The protocol says plainly that most findings will be medium or weak, and that this is fine if labelled. → README step 3c, [terms.md](../../archive/docs/method/terms.md#the-asobi-test).
5. **The pilot was retrospective with one coder.** Used only as the reason for the inter-rater test and pre-registered forecasts. → [validation.md](../../archive/docs/method/validation.md#testing-the-method-itself).

## v2 — 28 Nov 2026

**Editorial, no case.** The author's new five-step text, with seven proposed fixes not yet decided by the author (listed under "Open for the author" in [README.md](../../archive/docs/method/README.md#open-for-the-author)).

- Seven steps merged into five: boundaries; map of work (old exceptions + map); find asobi; placement (old decide + placement); forecast and control.
- New terms: transfer, workaround, hole, protective and generative asobi; the four-question asobi test; the negative outcome.
- The decision per asobi is now transfer / mod / keep the person; "accept the risk knowingly" kept only as "accept the loss knowingly", the last row of the decision table.
- Added: depth levels, decision table, asobi-risk scale, templates, safety and consent rules, success metrics, scope limits, re-check triggers, the validation protocol, this log.
- Positioning: "On whose shoulders" extended with Hollnagel, Trist and Bamforth, Cherns, Polanyi, Nonaka, Klein, Dekker, the Sternins, Selvini Palazzoli et al.; "What is new in Nercy" stated.

## v1 — up to 28 Nov 2026

The seven-step order of work. No change log was kept before v2.
