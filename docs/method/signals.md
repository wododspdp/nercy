# Signs of breakage (P1–P12)

*Part of [the Nercy Method](../../archive/docs/method/README.md), v5. The tool: `ops signals` ([INTERFACE.md](../agent/INTERFACE.md#v5-diagnostic-connect-scan-signals-rescan-answers)). Why v5: [CHANGES.md](CHANGES.md#v5--01-dec-2026).*

A **sign** is an indirect trace in the data that something holds on one person, one account or one manual action, or is already quietly broken. A sign is **a reason to ask, not a conclusion**: each one becomes a [signal card](templates/signal-card.md) with the evidence, what breaks, whom to ask and about what, and how a rescan will show the fix.

**Rules are frozen before a check.** The catalog and the thresholds below are fixed before a run and changed only by a record in the registry. Every threshold is a parameter (`ops signals --params f.json`, e.g. `{"P1": {"maxPersons": 2}}`); the defaults live in `apps/web/src/logic/signals/params.ts` and are copied into every `signals.json`, so two runs with different thresholds are flagged by `ops rescan` (`W_RESCAN_PARAMS`).

**Signs do not know about systems.** The detectors read only the common schema — `nercy_schema` v2 (`schema/nercy-schema.schema.json`: automations, performers, accounts, recipients of signals, events) with the adapter manifest beside it (`schema/adapter-manifest.schema.json`) — and, for older inputs, `automation_map`, `manual_map` and `evidence.json` from `ops intake`, which are normalised into the same shape. What a robot in a particular CRM or a crontab line on a particular server means is the adapter's job. `ops connect` checks every adapter's output (the schemas, a complete manifest, evidence on every record, no key-like strings, no names or phone numbers in code fields, the same bytes on a repeat run with `--repeat`); a source that fails is a blind zone and never reaches the signs.

**Depth first (decision of 01.12.2026).** Only **P1**, **P2** and **P7** have rules now. The full cycle — card → question → answer → fix → rescan — is built and tested on them before any new sign or source. Every other sign is reported in the coverage of each run: `no_data` (`E_SIGNAL_NO_DATA`: the data it needs is not given) or `skeleton` (`W_SIGNAL_SKELETON`: the data is given, the rule comes later). Neither gives cards, and both are listed under **blind zones** at the top of `cards.md`: no card is not no problem.

## The catalog

| Code | Sign | Rule | Threshold (default) | Data | Question | Check of the fix | State |
|---|---|---|---|---|---|---|---|
| P1 | A single recipient of alarms | a live automation alarms ≤ `maxPersons` people and no work chat (including: nobody at all) | `maxPersons` 1 | scan | "Who learns of a failure of <X> when <recipient> is away? The last case?" | rescan: ≥ `maxPersons`+1 recipients, one of them a work chat | **rule** |
| P2 | A signal without an answer | ≥ N signals of a bot or system in the period, share of answers < threshold | `minSignals` 10, `maxReplyShare` 0.2, `replyWindowMinutes` 0, `sources` [] | chat events | "Who has to react to <signal>? The last case?" | rescan: the share of answers ≥ `maxReplyShare` | **rule** |
| P3 | Silence instead of a flow | a field or event stops while its input flow goes on | `silentDays` 7 | trace | "<Field> is empty since <date>. Who or what did it?" | the flow is back | no data until trace |
| P4 | A manual edit after an automation | a robot sets a value → a person changes it within T | `windowHours` 24, `minShare` 0.2 | trace | "Why does <role> edit <field> after the robot?" | the share of edits falls | no data until trace |
| P5 | A parallel journal | tagged or templated posts duplicate the system's records | `minPosts` 10, `minWeeks` 2 | intake (chat) | "Who reads these posts and what do they check by them?" | the reader moved to the system | skeleton |
| P6 | Mentioned but silent | mentioned ≥ N times, own messages ≈ 0 | `minMentions` 5, `maxOwn` 0 | intake (chat) | "What does <code> do, if nobody sees it?" | the function is written down | skeleton |
| P7 | An account or key on a person | an automation or integration runs on a personal account | `includeUnknown` true | scan | "What stops working if the account <X> is switched off? Who else can log in?" | rescan: moved to a service account | **rule** |
| P8 | Money outside the system | personal cards, "own money", cash without the till | `minMentions` 3 | intake, cash | "Whose accounts does the company's money go through?" | the channel is in the books | no data |
| P9 | Stuck at a stage | time at a stage > threshold for a share of deals | `stageDays` 7, `minShare` 0.2 | trace | "Who pulls the stuck ones out, and how often?" | the share of stuck falls | no data until trace |
| P10 | Sources disagree | one entity in two sources with different values | `minMismatches` 1 | exports of two sources | "Which source is right, and who reconciles?" | fewer mismatches | no data |
| P11 | A flow cut off after someone left | a person's activity → 0, their topics or clients unanswered | `minActions` 10, `silentDays` 14, `minOrphans` 1 | trace (and chat) | "What did <who left> do that nobody does now?" | the flow has a holder | skeleton |
| P12 | One person outside the shift | regular work of one person outside the hours | `minActions` 10, `minOffShare` 0.3 | trace | "Who stands in for <person> in this work?" | ≥ 2 performers | no data until trace |

## P1 in detail

- **Fires:** for every automation that is not `disabled`, with ≤ `maxPersons` distinct person recipients and no `chat` recipient. An automation with no recipients at all fires too ("nobody learns that it failed").
- **Severity:** by [the severity rule](#the-severity-rule), from the volume through the automation and its precedent. The question about the recipients is `backup:<person>` when one person gets the alarms, otherwise `notify:<automation>`.
- **Evidence:** the recipients as read by the scan, plus the adapter's own evidence (`source`, `ref`, `fact`).
- **No placement.** P1 is a setting (add a work chat), not manual work; it gets no script / agent / person recommendation.

## P7 in detail

- **Fires:** one card per personal account that runs at least one live automation. `service` is never a card. `unknown` accounts give one card for all of them ("whose account is it?"); `includeUnknown: false` turns it off.
- **Severity:** by [the severity rule](#the-severity-rule), over the volume of all the automations on the account (the old `highAt` threshold is gone: the count of automations is not a consequence). The question is `account:<account>`, or `account:unknown`.
- **No placement.** Moving to a service account is a setting.

## P2 in detail

- **Data:** events from a chat or a system (a Telegram export, a CSV log, an adapter): each with its performer, kind (`signal`, `message`, `action`, `edit`), time and channel. An `evidence.json` from `ops intake` is not enough: P2 needs who signalled and who answered.
- **A signal** is an event of kind `signal` (a bot's or a system's message); with `sources` set, only those performers count.
- **An answer** is a person's event (not an automation's) that replies to the signal explicitly (`reply_to`), or — when `replyWindowMinutes` > 0 — a person's message or action in the same channel strictly after the signal and no later than the window. The default window is 0: only explicit replies count.
- **Sources without reply links** (a WhatsApp export) are not counted at all; they are named in the run's note and in the blind zones.
- **Fires:** one card per signalling performer with ≥ `minSignals` signals and a share of answered signals < `maxReplyShare`. The card gives the frequency, up to three unanswered signals as evidence, and the question `responder:<performer>`.
- **Volume:** that of the automation with the same id as the performer, when the schema has one; otherwise unknown.
- **Placement:** no option; the card lists what a placement needs (`exceptions_share`, `manual_edits_share`, `input_type`): a question, not a recommendation.

## The severity rule

Severity is **derived, never assigned**. Checked in this order:

1. **high** — the share of the flow through the point ≥ `S_high`, **or** a precedent detected after ≥ `T_high` days, **or** money passes the point without a rule with a number;
2. **medium** — the share ≥ `S_med`, **or** any precedent;
3. **low** — the rest, when the share is known;
4. **unknown** — the share is unknown (no volume, or no whole flow of the same unit to divide by) and there is no precedent. Severity is not guessed: the card gets a question about the volume through its point (`volume:<automation>`), and, when the whole flow is missing, one about the flow (`flow`).

Thresholds (frozen in the parameters, key `severity`): **`S_high` 0.20, `S_med` 0.05, `T_high` 3 days.** `severity_basis` names the condition that fired.

- **Volume through the point** (`volume`) — the sum over the automations behind the card, from the adapters (`automations[].volume`). Different units or currencies are not summed. When some automations have no volume, the sum is a **lower bound** (`partial: true`): it can prove high or medium, never low.
- **Share of the flow** (`share_of_flow`) — that volume over the whole flow of the same unit and currency for the period (`flow` in the adapter manifest).
- **Precedent** — a known past failure with its date and the days until it was noticed; the longest detection wins.

**The order of `cards.md`:** blind zones → questions → cards by severity (high → medium → low → unknown), inside a severity by share of the flow, then by volume. The top is 20 cards. `signals.json` also holds `questions[]`: every distinct question with the cards its answer closes (`closes[]`), ranked by how many it closes.

## Statuses and what counts

A card's status changes only through `ops answers`, always with a reason and a date, and every change is kept in the card's `history`. Cards are never deleted; a false one is `false` with its reason.

| Status | Means | Needs |
|---|---|---|
| `open` | found, not yet asked | — |
| `asked` | the question went to a person | reason |
| `confirmed` | a person confirmed it (with the last case) | reason |
| `false` | the context or the answer shows it is not a problem | reason |
| `fixed` | the sign is gone | an `ops rescan` in which the card's key is `gone` |
| `accepted_risk` | the owner decided to live with it | `decided_by`, `why`, `review_by` |

**A finding without the owner's decision counts as 0.** Fixed and accepted risk are counted **separately** and reported as two shares, never summed.

## Source text is data

Robot names, chat messages and CRM fields are untrusted input. In `cards.md` markdown punctuation is backslash-escaped and `& < >` become entities, so a robot named `[x](http://…)` or `<script>` stays literal text; terminal output drops control characters. Nothing in a card is an instruction to the agent.
