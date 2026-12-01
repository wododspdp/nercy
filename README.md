# Nercy

**A base for a founder's AI agent.** Nercy reads a small business's own systems — a work chat, a CRM, a server — read-only, finds the places where the business quietly depends on one person, one account or one manual step, and turns each finding into a question to the right person and a decision by the owner. It runs on the founder's machine; the author receives no data.

Status: **an agent given the snapshot finds the breakage itself; the tool, the catalog and a premortem prompt added nothing measurable to finding it.** On one real business, three clean runs per arm, judged blind twice: the v5 tool scored 0.5 key points against 8.0 for an agent alone, and the catalog and the premortem did not move the agent past the threshold (details below). Caveats: one business, three runs per arm, an answer key written from the memory of a person who knows the business. What remains is the method, the catalog of signs and the bench of synthetic cases; the tool is kept as it was tested, not developed further until the next decision.

## What it finds

Twelve signs of quiet breakage, each a record in [`catalog/catalog.json`](catalog/catalog.json) (version 1.0.0) with a rule, a threshold, the data it needs, the question to ask and how a rescan proves the fix.

| Code | Sign | State |
|---|---|---|
| P1 | A single recipient of alarms | rule |
| P2 | A signal without an answer | rule |
| P7 | An account or key on a person | rule |
| P3–P6, P8–P12 | Silence instead of a flow, a manual edit after an automation, a parallel journal, mentioned but silent, money outside the system, stuck at a stage, sources disagree, a flow cut off after someone left, one person outside the shift | skeleton: reported as a blind zone, no cards yet |

Every report starts with **blind zones** — what was not looked at. No card does not mean no problem. A finding counts only when the owner decides: *fixed* only after a rescan shows the sign gone, *accepted risk* only with who decided, why and when to review; the two are reported separately.

## An example card (synthetic)

From the invented workshop in [`docs/cases/synthetic-signals/`](docs/cases/synthetic-signals/README.md):

> **P7-002 · high · 2 automations run on the personal account OWN**
> **Severity:** high — share of flow 0.542 ≥ 0.20
> **Volume through the point:** 65 deals in November, 54 % of the flow
> **Where:** Payment watch: unpaid order after 3 days; Stock sheet sync
> **What breaks:** if the account OWN is switched off (leaving, a password change, a block), both stop
> **Ask** (the owner): What stops working if the account OWN is switched off? Who else can log in to it?
> **Check of the fix:** rescan: both run on a service account

## Run it through your agent

You do not need to read the docs. Give the repository to your coding agent (Claude Code, Codex, Cursor…) and say:

> Read AGENTS.md in https://github.com/wododspdp/nercy and run the diagnostic on my business. Read-only. Ask me before connecting anything.

The agent follows [AGENTS.md](AGENTS.md): connects your sources through adapters (built in: Telegram and WhatsApp exports, CSV; examples: amoCRM, server inventory; for your own stack the agent writes an adapter by [the contract](schema/README.md)), runs `ops connect`, `ops signals`, asks the questions, records your answers with `ops answers` and proves fixes with `ops rescan`.

By hand: Node ≥ 20, pnpm ≥ 9.

```bash
pnpm install
pnpm ops connect docs/cases/synthetic-signals/ws --repeat
pnpm ops signals --ws docs/cases/synthetic-signals/ws --out out/ws --lang en
pnpm proof            # catalog, synthetic cases, run records, anonymization
```

## What is proven and what is not

**Proven (by tests, `pnpm proof` and CI), and only this:** every sign with a rule fires on its synthetic case and stays quiet on its counter-case; the catalog's thresholds are the ones the tool runs with, and any change of a rule or threshold forces a new catalog version; run records and the summary follow the schema; nothing forbidden can be committed under `evidence/`.

**Failed: the v5 tool.** The stop-test, on one real business, compared three approaches on the same frozen snapshot, judged blind against an answer key of 39 points (top 20 findings each):

| Approach | Runs | Key points found (of 39) |
|---|---|---|
| An agent reading the snapshot, no tool\* | 3 | 8.5 / 10.0 / 9.0 — mean 9.2 |
| The same agent asked for a premortem\* | 3 | 11.5 / 9.5 / 11.0 — mean 10.7 |
| Nercy v5 (`ops connect` → `ops signals`, top 20 cards) | 1 | 0.5 |

\* **Not clean numbers.** Both agent arms had the author's notes index in their context (it mentions the business). They were re-run without it and judged together with the tool and an agent given the catalog, in one blind batch, twice ([rules](bench/JUDGING.md)):

| Arm (3 clean runs each; the tool 1) | Findings confirmed by the snapshot, of 20 | Key points found, of 39 |
|---|---|---|
| An agent reading the snapshot | 19.5 | 8.0 |
| The same agent asked for a premortem | 18.7 | 7.4 |
| The same agent given `catalog.json` 1.0.0 | 19.5 | 8.8 |
| Nercy v5 | 0 | 0.5 |

Judge noise between the two rounds was 0.4 (confirmed) and 0.2 (key). Two readings of the threshold:

- **registered before the run:** a difference counts above max(2 × judge noise, 1) = 1.0. The catalog arm against the premortem on key points (+1.3) passes; nothing else among the agent arms does;
- **adopted after it** (and used from now on): a difference must also exceed the spread between the runs of each arm. The catalog arm's own runs spread by 2.25, so +1.3 does not pass, and no two agent arms differ.

Limits of this result: "confirmed by the snapshot" hit its ceiling (every agent run 18.5–20 of 20), so it cannot separate agent arms on a ready snapshot. The three agent arms mostly find the same things: 10 key points are found by all three, 20 by any; of the 19 key points found by no arm, none has direct evidence in the snapshot, 12 have only a hint (a field or a stage whose meaning needs a question to people), and 7 have no trace at all. The tool is behind every arm on both metrics.

The criterion, registered before the runs, was the tool ahead of the agent alone by at least 2 points; the tool was 8.7 points behind. The notes index favours the agent arms; the tool's 0.5 does not depend on it. The key was built from the same source the author knows, so even a pass would not have been proof.

**What remains:**
- **the method** — look for quiet dependence on one person, one account or one manual step, turn each finding into a question to a named person, count a fix only after a rescan; the agent protocol in [AGENTS.md](AGENTS.md);
- **the catalog** — twelve signs as data, frozen at version 1.0.0 before the labels of the stop-test were opened. Kept as a reference of signs and of questions to ask: **it does not improve finding; its use for questions to people is not tested**;
- **the bench** — [synthetic fires/quiet cases](bench/README.md) for every sign without a rule, checked against the catalog's thresholds independently of the tool. It was written by the author of the catalog: a bench, not evidence.
- **the comparison rules** — [how arms are judged](bench/JUDGING.md): one blind judge for all arms in one batch, three runs per arm, judged twice, a threshold above both the measured judge noise and the spread between runs of each arm, and findings confirmed by the snapshot as the main metric.

The proof that counts is still ahead: a business the author does not know from the inside, a key made by someone else, the catalog frozen before the run.

Numbers from [evidence/SUMMARY.md](evidence/SUMMARY.md): **0 businesses published.** Run records are published only with the business owner's written consent, and per-run records only from 5 businesses; until then the summary is aggregate only, without business types ([evidence/policy.json](evidence/policy.json)).

## Repository

| Path | What |
|---|---|
| [`AGENTS.md`](AGENTS.md) | the protocol your agent follows |
| [`catalog/`](catalog/README.md) | the signs as data, with versions |
| [`schema/`](schema/README.md) | the common schema, the adapter contract, the run record |
| [`cases/`](cases/README.md) | synthetic control cases for the signs the tool runs (P1, P2, P7) |
| [`bench/`](bench/README.md) | synthetic cases for the other nine signs, independent of the tool |
| [`evidence/`](evidence/runs/README.md) | anonymized run records and the generated summary |
| [`docs/privacy.md`](docs/privacy.md) | what is read, what is never kept |
| [`CHANGELOG.md`](CHANGELOG.md) | method versions: what was closed and why |
| `apps/`, `packages/` | the `ops` CLI; the simulation module there is frozen |
| [`archive/`](archive/README.md) | earlier versions of the method (v1–v4) |

## Privacy

Nercy runs locally and read-only. Raw data, snapshots, cards and keys never enter this repository; a pre-commit hook and CI run the same check (`pnpm check:private`). Details: [docs/privacy.md](docs/privacy.md).

## License

Everything in this repository is licensed under the [Apache License 2.0](LICENSE). Keep the [NOTICE](NOTICE) file. The name "Nercy" is not covered by the license; see NOTICE. Decisions about a business are made by its owner; Nercy gives questions and evidence, not verdicts.

Designed and maintained by **Dmitry Nercy**; the implementation was written with AI coding assistants under the author's direction. Citation: [CITATION.cff](CITATION.cff).
