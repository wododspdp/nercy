# Signs of breakage (P1–P12)

*Part of [the Nercy Method](README.md), v5. The tool: `ops signals` ([INTERFACE.md](../agent/INTERFACE.md#v5-diagnostic-connect-scan-signals-rescan-answers)). Why v5: [CHANGES.md](CHANGES.md#v5--01-dec-2026).*

A **sign** is an indirect trace in the data that something holds on one person, one account or one manual action, or is already quietly broken. A sign is **a reason to ask, not a conclusion**: each one becomes a [signal card](templates/signal-card.md) with the evidence, what breaks, whom to ask and about what, and how a rescan will show the fix.

**Rules are frozen before a check.** The catalog and the thresholds below are fixed before a run and changed only by a record in the registry. Every threshold is a parameter (`ops signals --params f.json`, e.g. `{"P1": {"maxPersons": 2}}`); the defaults live in `apps/web/src/logic/signals/params.ts` and are copied into every `signals.json`, so two runs with different thresholds are flagged by `ops rescan` (`W_RESCAN_PARAMS`).

**Signs do not know about systems.** The detectors read only the normalised formats — `automation_map` (`contract/automation-map.schema.json`), `manual_map` (`contract/manual-map.schema.json`) and `evidence.json` from `ops intake`. What a robot in a particular CRM or a crontab line on a particular server means is the adapter's job; the adapter writes the normalised map.

**Depth first (decision of 01.12.2026).** Only **P1** and **P7** have rules now. The full cycle — card → question → answer → fix → rescan — is built and tested on them before any new sign or source. Every other sign is reported in the coverage of each run: `no_data` (`E_SIGNAL_NO_DATA`: the data it needs is not given) or `skeleton` (`W_SIGNAL_SKELETON`: the data is given, the rule comes later). Neither gives cards, and both are listed under **blind zones** at the top of `cards.md`: no card is not no problem.

## The catalog

| Code | Sign | Rule | Threshold (default) | Data | Question | Check of the fix | State |
|---|---|---|---|---|---|---|---|
| P1 | A single recipient of alarms | a live automation alarms ≤ `maxPersons` people and no work chat (including: nobody at all) | `maxPersons` 1 | scan | "Who learns of a failure of <X> when <recipient> is away? The last case?" | rescan: ≥ `maxPersons`+1 recipients, one of them a work chat | **rule** |
| P2 | A signal without an answer | ≥ N signals of a bot or system in the period, share of answers < threshold | `minSignals` 10, `maxReplyShare` 0.2 | intake (chat) | "Who has to react to <signal>? The last case?" | the share of answers grows | skeleton |
| P3 | Silence instead of a flow | a field or event stops while its input flow goes on | `silentDays` 7 | trace | "<Field> is empty since <date>. Who or what did it?" | the flow is back | no data until trace |
| P4 | A manual edit after an automation | a robot sets a value → a person changes it within T | `windowHours` 24, `minShare` 0.2 | trace | "Why does <role> edit <field> after the robot?" | the share of edits falls | no data until trace |
| P5 | A parallel journal | tagged or templated posts duplicate the system's records | `minPosts` 10, `minWeeks` 2 | intake (chat) | "Who reads these posts and what do they check by them?" | the reader moved to the system | skeleton |
| P6 | Mentioned but silent | mentioned ≥ N times, own messages ≈ 0 | `minMentions` 5, `maxOwn` 0 | intake (chat) | "What does <code> do, if nobody sees it?" | the function is written down | skeleton |
| P7 | An account or key on a person | an automation or integration runs on a personal account | `highAt` 2, `includeUnknown` true | scan | "What stops working if the account <X> is switched off? Who else can log in?" | rescan: moved to a service account | **rule** |
| P8 | Money outside the system | personal cards, "own money", cash without the till | `minMentions` 3 | intake, cash | "Whose accounts does the company's money go through?" | the channel is in the books | no data |
| P9 | Stuck at a stage | time at a stage > threshold for a share of deals | `stageDays` 7, `minShare` 0.2 | trace | "Who pulls the stuck ones out, and how often?" | the share of stuck falls | no data until trace |
| P10 | Sources disagree | one entity in two sources with different values | `minMismatches` 1 | exports of two sources | "Which source is right, and who reconciles?" | fewer mismatches | no data |
| P11 | A flow cut off after someone left | a person's activity → 0, their topics or clients unanswered | `minActions` 10, `silentDays` 14, `minOrphans` 1 | trace (and chat) | "What did <who left> do that nobody does now?" | the flow has a holder | skeleton |
| P12 | One person outside the shift | regular work of one person outside the hours | `minActions` 10, `minOffShare` 0.3 | trace | "Who stands in for <person> in this work?" | ≥ 2 performers | no data until trace |

## P1 in detail

- **Fires:** for every automation that is not `disabled`, with ≤ `maxPersons` distinct person recipients and no `chat` recipient. An automation with no recipients at all fires too ("nobody learns that it failed").
- **Severity:** `high` for a `watch` (a watchdog whose only job is to alarm); `low` when the only recipients are `unknown` (not identified — ask first); otherwise `medium`.
- **Evidence:** the recipients as read by the scan, plus the adapter's own evidence (`source`, `ref`, `fact`).
- **No placement.** P1 is a setting (add a work chat), not manual work; it gets no script / agent / person recommendation.

## P7 in detail

- **Fires:** one card per personal account that runs at least one live automation. `service` is never a card. `unknown` accounts give one `low` card for all of them ("whose account is it?"); `includeUnknown: false` turns it off.
- **Severity:** `high` when the account runs ≥ `highAt` automations or any `watch`; otherwise `medium`.
- **No placement.** Moving to a service account is a setting.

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
