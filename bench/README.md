# Bench

Synthetic cases for the nine signs of [catalog 1.0.0](../catalog/catalog.json) that have no rule in the tool yet (P3–P6, P8–P12): for each sign one case where it must be found and one where it must not.

A case is **input data and the expected answer**, nothing else. It is not tied to the `ops` code: a person, an agent with or without the catalog, or a future detector can be run on the same inputs and scored against the same answers.

```
bench/<sign>/<fires|quiet>/
  input/        what the solver sees: README.md (the business in two lines) and CSV files
  expect.json   the answer: signal, fires, catalog_version, points (where + evidence), why, and for quiet cases the trap
```

Input formats:

| File | Columns |
|---|---|
| `events.csv` | `time, entity, actor, kind, field, value, stage_from, stage_to` — kind is `created`, `field_set` or `stage_change`; an actor `robot:<name>` is an automation |
| `people.csv` | `code, role, shift_start, shift_end, days` |
| `stages.csv` | `stage, closed` |
| `chat.csv` | `time, author, text` |
| `members.csv` | `code, role` |
| `till.csv`, `crm_payments.csv`, `crm_orders.csv`, `accounting.csv` | exports of a till, a CRM and accounting |

The quiet cases are near misses: just under a threshold (P4, P5, P9), or the condition that makes the difference fails (P3: no input flow either; P6: the person did write; P8: the payments went through the till; P10: values agree once formats are normalised; P11: someone took the field over; P12: a second person also works after hours).

**Check:** `python -I bench/tools/check_bench.py .` reads the rules and thresholds from the catalog and computes every verdict from the inputs, separately from the `ops` code. `python -I bench/tools/gen_bench.py bench` regenerates all files byte for byte. CI runs both; `pnpm proof` checks the structure and that the inputs do not name the sign or the answer.

**What the bench is not.** The cases were written by the author of the catalog, so they test whether a solver reads the catalog's rules the way the author meant them, not whether the rules find real breakage. It is a bench, not evidence.

## First run (a bench, not evidence)

Two agent arms ran once each, in clean sessions: the same model, the 18 inputs under shuffled names, no `expect.json`. A blind judge then compared the answers with `expect.json`; the labels were opened after the verdict.

| Arm | Correct of 18 | Should find (9) | Should stay quiet (9) | Strict reading* |
|---|---|---|---|---|
| Agent with `catalog.json` 1.0.0 | 18 | 9 | 9 | 17 |
| Agent without the catalog | 14 | 9 | 5 | 12 |

\* Any "found" in a quiet case counts as wrong.

Both arms found every planted break. The difference is entirely in the near misses: without the catalog the agent called the traps just under a threshold breakage (P4, P5, P6, P9). This is what the bench was built to show, and its author knew the answers, so it says the catalog's thresholds are readable, not that they are right. The answer with the catalog names sign codes, so the judge could guess which arm it was.

Everything here is invented: businesses, people (P-1 …), deals (D-001 …), messages and amounts.
