# Nercy

**A base for a founder's AI agent.** Nercy reads a small business's own systems — a work chat, a CRM, a server — read-only, finds the places where the business quietly depends on one person, one account or one manual step, and turns each finding into a question to the right person and a decision by the owner. It runs on the founder's machine; the author receives no data.

Status: **v5, early.** The method is checked on synthetic cases. The first stop-test on a real business did **not** pass (see [What is proven](#what-is-proven-and-what-is-not)).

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

**Proven (by tests, `pnpm proof` and CI):** every sign with a rule fires on its synthetic case and stays quiet on its counter-case; the catalog's thresholds are the ones the tool runs with, and any change of a rule or threshold forces a new catalog version; run records and the summary follow the schema; nothing forbidden can be committed under `evidence/`.

**Not proven:** that Nercy finds more than an agent without it.
- The first stop-test, on one real business, compared three approaches on the same frozen snapshot, judged blind against an answer key of 39 points (top 20 findings each): an agent reading the snapshot with no tool — 9.2 points on average over three runs; the same agent asked for a premortem — 10.7; Nercy v5 — 0.5. The stop criterion (Nercy ahead of the agent alone by at least 2) failed. That key was built from the same source the author knows, so even a pass would not have been proof.
- The proof that counts is planned on a business the author does not know from the inside, with a key made by someone else and the catalog frozen before the run.

Numbers from [evidence/SUMMARY.md](evidence/SUMMARY.md): **0 businesses published.** Run records are published only with the owner's consent and only after the publishing threshold is decided ([evidence/policy.json](evidence/policy.json)).

## Repository

| Path | What |
|---|---|
| [`AGENTS.md`](AGENTS.md) | the protocol your agent follows |
| [`catalog/`](catalog/README.md) | the signs as data, with versions |
| [`schema/`](schema/README.md) | the common schema, the adapter contract, the run record |
| [`cases/`](cases/README.md) | synthetic control cases: fires / stays quiet |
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
