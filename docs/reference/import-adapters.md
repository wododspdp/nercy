# Importing a client's raw data: `ops import`

Code: `apps/web/src/logic/import-adapters.ts` (mapping, rules, report), `logic/import-rentprog.ts` (the RentProg
adapter), `cli/ops-import.ts` (the command). Tests: `cli/ops-import.test.ts`; fixtures (synthetic) are in
`cli/__fixtures__/import/`.

```
ops import <export> --adapter rentprog|csv|bot [--map <mapping.json>] [--tz zone] [--spans] --out <journal.csv> [--report <report.json>|-]
ops discover <journal.csv> --out <draft.json> --holdout
```

The result is the common event journal (`event-journal.ts`). `ops discover`, `log`, `backtest` and
`calibrate-journal` read it. The data-quality report comes in the envelope (`result.report`). If the import is
refused, no journal is written, and a journal already on disk is not overwritten.

Adapters: `csv` (a CSV or JSON export, described by `--map`), `rentprog` (RentProg bookings, see below), `bot` (the
shift-bot journal in JSONL; it needs no `--map`, because the bot's task kind already is the journal step).

## The journal it writes

One row is one visit of a request to a step. The column names are Russian and are read by code, so they are
identifiers, not text to translate:

| Column | Meaning |
|---|---|
| `заявка` | request id |
| `класс` | request type (class) |
| `этап` | step |
| `исполнитель` | performer |
| `поступление` | arrived at the step |
| `взято в работу` | work started ("taken") |
| `завершено` | finished |
| `длительность` | work without pauses, seconds, if the source knows the pauses; empty means finished − taken |
| `исход` | outcome: empty, `выполнено` or `done` means the work was done; anything else means the visit ended without work (the wait counts, the work does not) |
| `восстановлено` | which times are not a measurement (entered after the fact, a manual mark): `поступление`, `взято`, `завершено` comma-separated, or `да` for all of them |

Without a "taken" time (`start` in the mapping) the work and the wait at a step cannot be told apart: the import
warns, and `ops discover` puts a placeholder for the work time.

## Mapping (JSON)

| Key | Meaning |
|---|---|
| `case` | the request id field (required) |
| `cls` | the request type field |
| `step`, `arrival`, `start?`, `end?`, `by?` | "row = event" layout: the field with the step name, and the fields for arrived / taken / finished / performer |
| `steps: [{name, arrival, start?, end?, by?}]` | "row = request" layout: each step has its own fields. A step with no time at all was not visited by the request |
| `outcome` + `outcomeMap: {value: "done"\|"not-done"}` | the outcome. Without the map the import is refused: outcome words are never guessed |
| `time.format` | `iso` · `number` (+ `unit`: sec/min/hour/ms) · a pattern built from `YYYY MM DD HH H mm ss`; parts written together (`YYYYMMDDHHmm`) take two digits each, and `H` written together is refused. A list of formats is allowed |
| `time.tz` | the time zone for times that carry none: `UTC`, `+04:00`, an IANA name (`Europe/Moscow`). The `--tz` flag overrides it |
| `domain: {field: [values]}` | allowed values. Any other value drops the row |
| `exclude: [{all: [{field, in}], reason}]` | an intentional exclusion (for example, a cancellation); checked before `domain`. Not an error: the request's other steps stay |
| `when.end: [{field, in}]` | "finished" counts as a fact only under these conditions; otherwise the visit is not finished |
| `planned: [arrival\|start\|end]` | planned times. They go into the journal marked "restored", and calibration does not use them |
| `dropPartialCases` | default `true`: a request with a step dropped for a data error is dropped as a whole |
| `spans` | milestone mode (same as `--spans`), only with `steps`: see "Milestone exports" below |

An unknown mapping key refuses the import, so that a typo cannot silently switch a rule off.

Example (synthetic clinic system export, one row per visit to a step; the field names are the export's own column
headers, here in Russian): [`apps/web/src/cli/__fixtures__/import/clinic-visits.map.json`](../../apps/web/src/cli/__fixtures__/import/clinic-visits.map.json)

```json
{
  "case": "Номер визита",
  "cls": "Тип",
  "step": "Этап",
  "arrival": "Пришёл",
  "start": "Начало",
  "end": "Конец",
  "by": "Врач",
  "outcome": "Статус",
  "outcomeMap": { "Принят": "done", "Ушёл без приёма": "not-done" },
  "exclude": [{ "all": [{ "field": "Статус", "in": ["Отменён"] }], "reason": "визит отменён" }],
  "time": { "format": "DD.MM.YYYY HH:mm", "tz": "Europe/Moscow" }
}
```

## Refused as a whole

The import is refused as a whole when:

- the mapping is not valid;
- a mapping field is missing from the CSV header, or from every JSON record;
- a column name occurs twice in the header;
- a time carries no zone and no zone is given;
- not a single event came out.

## Dropped rows

A dropped row goes into the report with a reason code, the file line number (or the JSON record number) and a text.

| Code | Reason |
|---|---|
| `format` | the format did not let the row be read: an unclosed quote, shifted columns, a record that is not an object. Whose request it is cannot be told, so the report warns loudly |
| `no-case` / `no-step` / `no-arrival` / `no-steps` | no request id, step or arrival; no step filled in |
| `bad-time` | no format reads the time, including a date that does not exist (31-02) |
| `ambiguous-time` | the formats read one value differently (03.04: DD.MM or MM.DD) |
| `dst-gap` / `dst-overlap` | the local time does not exist because of a clock change, or it happened twice |
| `start-before-arrival` / `end-before-start` / `end-before-arrival` | time runs backwards |
| `out-of-domain` | the value is not in `domain`, or the outcome is not in `outcomeMap` |
| `conflict-duplicate` | rows contradict each other: in "row = event", the same step with the same arrival and different content; in "row = request", the same step of a request in different rows (a different arrival too). All such rows and their exact duplicates are dropped |
| `partial-case` | another step of this request was dropped |

A row whose events are all already present with the same content is an exact duplicate: one copy stays, and the
report counts the duplicates. The `next` hint in the envelope gives `ops discover … --tz N` for a zone with a whole-hour
offset (the journal is in UTC). The rows always add up: `rows.total = used + rejected + excluded`. The report also
holds:

- missing values: taken, finished, performer, type, "not a fact by `when.end`";
- the zone: which one was applied, how many times were converted, how many carried their own zone;
- the period covered;
- unused columns;
- the adapter's assumptions and questions;
- `daily`: jobs per day and per weekday (see "Jobs per day" below).

## Milestone exports: `spans` / `--spans`

Many small-business exports (CRM, shop systems) hold only **milestone timestamps** per job: received, first reply,
approved, assembled, delivered. There is no "taken into work" time, so work and waiting cannot be separated. Without
`start`, `ops import` warns and `ops discover` leaves every step time as a gap.

With `"spans": true` in the mapping (or `--spans` on the command line) and the wide layout (`steps`):

- every step **without** its own `start` gets start := its `arrival`. Point each step's `arrival` at the previous
  step's `end` column (the previous milestone of the same job); if it does not, the report warns;
- the start is written as restored (`восстановлено: взято` in the journal). The step time is therefore the **time
  between marks, waiting included** — an upper bound on work, never pure service time. `calibrate-journal` does not
  take it as a measurement; `ops discover` marks such a step's `serviceMean`/`serviceCv`/`servers` as `assumed` with
  the wording "время между отметками, ожидание включено (не чистая работа)", flags the step `between: true` and prints
  the same wording in its text;
- **zero-length rule**: a step whose mark equals the previous mark (`end = arrival`, e.g. a standard order with
  `approved_at = first_reply_at` because it needs no approval) is **not visited**: no event is written, so it creates
  no edge. The job's **first** recorded step is the exception: it is kept as a visit shorter than the marks'
  resolution, because dropping it would invent a second entry. The report gives the counts
  (`report.spans.skipped` per step, `report.spans.entryZero`);
- steps that do have a `start` column keep it and stay measured.

Without `spans`, the "no `start`" warning names this option and counts the zero-length marks per step.

## Jobs per day

`report.daily` (and two text lines) count jobs from the data only: a job is counted once, on the **local day of its
earliest arrival**, in the zone applied to the export (`tz.applied`; none — UTC). Every day from the first to the last
job day is listed; a day without jobs inside the period is `0`. Per weekday: number of such days, total, min, max and
mean per day. This lets an agent check a founder's "20–30 a day, 40 on Fridays" against the export instead of
estimating it.

## RentProg

The format is taken from the client of the public RentProg API (OpenAPI v1.4.0). `all_bookings` returns an array of
bookings: `id`, `state`, `active/in_rent/ride`, `start_date/end_date` as `DD-MM-YYYY H:mm`, without a zone. The
customer's personal data does not reach the journal: only the mapping fields are taken from a record.

The default mapping is `RENTPROG_MAPPING`:

- a booking is a request;
- there is one step, "rental", from `start_date` to `end_date`;
- a cancellation (`state` «Отмена» or «Отказ клиента») is excluded;
- a booking that was not handed over (`in_rent` and `ride` are both false) is excluded;
- "finished" is set only when `ride = true`;
- all times are planned.

`--tz` is required. Your own layout goes in `--map`; it replaces the default mapping as a whole.

⚠ **No live export has been seen; the format is checked only against the documentation and the client code.** Three
questions are open, and the report prints them:

1. Which time zone the dates are in.
2. Whether the dates are the booking plan or the actual hand-over and return.
3. Whether the export holds the time the booking was created.
