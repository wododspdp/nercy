# NTS Part 6 — Forecast registry

Schemas: [schemas/forecast-record.schema.json](schemas/forecast-record.schema.json),
[schemas/track-record.schema.json](schemas/track-record.schema.json).

## 1. Principle

A model earns trust by being right about things it said **before** they happened, in a record nobody could adjust
afterwards. A track record assembled after the fact is a story.

## 2. The registry file

- NTS-6-1. A registry is a UTF-8 text file, one JSON object per line (JSON Lines), `\n` line endings, no byte-order mark. Blank lines are ignored. The file is **append-only**: a conforming writer only ever adds lines at the end.
- NTS-6-2. One registry holds forecasts of one metric family against one source of facts. Different metrics on the same observations belong in separate registries (separate track records).
- NTS-6-3. A writer MUST verify the whole chain (§4) before appending and MUST refuse to append to a broken registry. Appends MUST be atomic (a reader never sees a partial line).

## 3. The record

REQUIRED members (schema: `forecast-record`):

| Member | Meaning |
|---|---|
| `kind`, `v` | Record type and format version |
| `id` | Unique within the registry |
| `metric` | Machine id of the forecast quantity |
| `value`, `lo`, `hi` | Point forecast and the confidence interval of the forecast mean (`level`, default 0.95) |
| `recordedAt`, `horizonDays`, `checkAfter` | The forecast window: start, length, end |
| `model` `{file, sha256}` | Which model made the forecast — by content hash |
| `run` | Everything needed to reproduce the number (seed, replications, warm-up, horizon) |
| `registeredAt` | Wall-clock time of registration |
| `retro` | `true` if the window started before registration |
| `seq`, `prev`, `hash` | Chain members (§4) |

and, REQUIRED for a record to be scored:

| Member | Meaning |
|---|---|
| `pred` `{level, lo, hi, windows?, windowLen?, medianN?}` | **Predictive** interval for the one window that will be observed |

- NTS-6-5. `registeredAt` MUST be taken from the registrar's clock at the moment of writing. It MUST NOT be settable by the caller. The window start (`recordedAt`) MAY be set by the caller.
- NTS-6-6. **Retro rule.** If the window starts earlier than `registeredAt` minus a small clock grace (reference: 60 s), the record MUST be written with `retro: true`. Retro records are allowed (they are backtests) and are **never** scored.
- NTS-6-7. **Predictive interval.** `lo..hi` describes uncertainty of the forecast mean and will almost never contain the fact of a single window. A scored forecast MUST carry `pred`: an interval for the fact of one window of this length, including the sampling noise of a window (reference method: empirical quantiles of the metric over windows of the same length in the model's runs, at least 10 windows; reference level 0.8). If it cannot be computed the record is written without `pred`, with a warning, and is not scored.
- NTS-6-8. **One forecast per window.** A writer MUST refuse to register a forecast whose window overlaps the window of an existing registered, non-retro record on an overlapping observation population — whatever the threshold, the measure variant, or the model. Track records treat forecasts as independent trials; two forecasts on shared observations in shared time are one bet written twice, and let the author keep the convenient one. Overlap is decided on the parsed population (`population`), not on the spelling of `metric`.
- NTS-6-9. A record is never edited or deleted. A wrong forecast stays; that is the point.

## 4. The hash chain

### 4.1 Canonical serialization

- NTS-6-4. The canonical serialization of a record is its JSON text with:
  - no insignificant whitespace;
  - members in the order in which the writer placed them (order is **preserved, not sorted**);
  - numbers, strings and literals serialized as in RFC 8785 §3.2.2 (ECMAScript `JSON.stringify` primitives: shortest round-trip number form, minimal string escaping, lowercase `\u` hex);
  - UTF-8 encoding.

  Member names MUST NOT be strings that look like non-negative integers (some JSON libraries reorder such keys). `hash` MUST be the last member of the record. The line stored in the file MUST be exactly the canonical serialization of the full record.

A verifier that cannot preserve member order when parsing MAY compute the hash input textually: the stored line with
the trailing `,"hash":"<64 hex>"` removed before the closing `}`.

### 4.2 Members

- NTS-6-10. `hash` = lowercase hex SHA-256 of the canonical serialization of the record **without** the `hash` member.
- NTS-6-11. `prev` = the `hash` of the previous non-blank line; `null` for the first line. `seq` = the 1-based position of the line among non-blank lines.
- A registry MAY contain legacy lines written before chaining was introduced (no `hash`). Such a line's link value is the SHA-256 of its exact line text; it is thereby protected by the next chained record. Legacy lines are "unregistered" and never scored.

### 4.3 Verification

For each non-blank line *i* (1-based), in order:

1. parse the line; a line that is not a JSON object → the registry is broken;
2. if the record has `hash`: recompute it (NTS-6-10) — mismatch → "record edited after registration";
3. `prev` MUST equal the link value of line *i − 1* — mismatch → "line inserted, removed, or reordered";
4. `seq` MUST equal *i*;
5. the **head** is `{seq, hash}` of the last chained record.

- NTS-6-12. A checker MUST verify the chain before scoring and MUST refuse to score a broken registry, naming the line and the reason.
- NTS-6-13. **Anchoring.** A chain detects edits, insertions, and deletions in the middle. It does **not** detect a tail that was truncated or a file that was rewritten from scratch. Therefore every check MUST output the head, and the producer MUST hand the head to a party that does not control the file (the client, a public log, a timestamping service) at or soon after registration. A track record published without a head that a third party could have held is unanchored and MUST be described as such.

## 5. Checking a forecast

A check compares each record with the facts of its window, taken from a log.

- NTS-6-14. Per-record verdict: `early` (the window has not closed — never scored, never guessed), `no-data` (no observation with a known outcome in the window), `incomparable` (the log does not measure the forecast quantity), otherwise `match` / `miss` by a published tolerance. Each record reports `observed`, `observations`, `inPred` (bounds inclusive), `error` = observed − forecast, `registered`, `retro`.
- NTS-6-15. If the facts come from a log that has its own integrity mechanism, the checker MUST verify it first and refuse on failure.

## 6. Track record

### 6.1 What is scored

- NTS-6-16. A record is **scored** only if all hold: it is registered (has a valid `hash`); not `retro`; its window is closed; the window has data; the quantity is comparable; it has `pred`; `pred` is informative (§6.2); the window has at least a published minimum of observations (reference: 5). Every unscored record MUST be counted in exactly one bucket of `excluded` (`unregistered`, `retro`, `early`, `incomparable`, `noData`, `noPred`, `uninformative`, `lowVolume`). `total = n + Σ excluded`.
- NTS-6-17. **Volume mismatch is a miss, not an exclusion.** If the number of observations in the window is far from what the model expected (reference: outside [median/2, median×2] **and** more than 3·√median away), the model failed to describe the window. The record is scored as a miss even if the metric happens to fall inside `pred`, and is counted in `volumeMismatch`. Excluding it would hide a model error.

### 6.2 Informative intervals

- NTS-6-18. An interval that would "hit" for almost any outcome says nothing about the model. A `pred` MUST be excluded as `uninformative` when it is wider than a published fraction of the metric's possible range, or degenerate at a boundary where the outcome is known in advance. (Reference, for metrics that are proportions in 0…1: width ≥ 0.5; or `[0, 0]` / `[1, 1]`.)

### 6.3 Scores

REQUIRED:

- NTS-6-19. **Interval hit rate.** `hits` = scored records with the fact inside `pred` and no volume mismatch; `hitRate = hits / n`, with a 95 % Wilson interval `hitCi`.
- NTS-6-20. **Calibration.** `nominal` = mean `pred.level` of scored records; `coverage = hitRate`; `below` / `above` = facts under / over the interval. Verdict: `too-few` if n is under the published minimum (reference: 10); `consistent` if `nominal` lies inside `hitCi`; `narrow` if coverage is below nominal (the model is over-confident; `above > below` suggests it under-forecasts); `wide` if coverage is above nominal (hits obtained by caution); `none` if n = 0.
- NTS-6-21. **Bias.** Mean of (observed − forecast) with a 95 % t-interval, and the mean absolute error.
- NTS-6-22. **Skill against a naive baseline.** Calibration alone can be met by an honest but useless wide interval. The producer MUST also compare itself with what the reader would have said without the model. Reference method: the *interval score* of a central interval of level 1 − α,
  `IS = (hi − lo) + (2/α)·max(0, lo − x) + (2/α)·max(0, x − hi)` (lower is better; Gneiting & Raftery, 2007, *JASA* 102(477), §6.2, eq. 43; a proper score),
  for the model's `pred` and for a naive "same as before" interval (the metric's historical value before the window, with the sampling noise of a window of the expected size), averaged over the scored windows where a baseline exists. Verdict `better` / `worse`; `not-checked` when fewer than the published minimum of windows have a baseline. `not-checked` is not `better`.

OPTIONAL:

- NTS-6-23. **Brier score.** For registries whose forecasts are probabilities of a binary event, the producer SHOULD additionally report the mean Brier score, `mean((p − o)²)` with o ∈ {0, 1}, and the Brier score of the naive base rate. For interval forecasts of a continuous quantity the interval score of NTS-6-22 is the proper score; a Brier score MUST NOT be reported for them.

### 6.4 Acceptance criterion

- NTS-6-24. A producer claiming Level 3 MUST publish its acceptance criterion in advance and report `final {minN, minHitRate, passed, text}`. A criterion MUST require all of: a minimum number of scored forecasts; a minimum hit rate; calibration not `wide`; skill verdict `better`. Reference: `minN = 10`, `minHitRate = 0.7`. Until the criterion is met the producer says "not met" and why (for example "4 scored forecasts out of 10 required").

## 7. Implementation status (Nercy)

- **§2–§6 (file format, record, chain, re-registration, retro, predictive interval, eligibility buckets, volume mismatch, hit rate, calibration, bias, interval-score skill, acceptance criterion): implemented.**
- **NTS-6-4 (canonical serialization): implemented by construction, not by specification.** The reference writer serializes with the host language's JSON serializer and puts `hash` last; the verifier re-serializes the parsed record. This equals the rule above for every record the writer produces, but there is no independent canonicalizer and there are no cross-language test vectors yet. See README, open issue 1.
- **NTS-6-13 (anchoring): partial.** Every check prints and returns the head. The only automatic anchor is a state file kept by the twin operation **on the same machine**, which detects a truncated or rewritten tail between two of its own runs. Nothing hands the head to an independent party automatically; that is left to the operator.
- **NTS-6-5: implemented** (`registeredAt` from the system clock; the window start is a separate caller-settable member). The system clock itself is trusted; there is no external timestamp.
- **NTS-6-18 and metric generality: partial.** Only proportion-type metrics are supported (share of items whose wait or response exceeds a threshold at named steps). The constants for "uninformative" and "low volume" are tuned to proportions. The record has no generic `population` member: the population is derived from step lists in the record. `level` of `lo..hi` is not stored (always 0.95).
- **NTS-6-23 (Brier): not implemented.** The implemented scores are interval hit rate, calibration, bias, and interval score against a naive baseline.
- **NTS-6-24: the criterion is implemented; whether it is met is an empirical fact about a particular registry**, reported by each check. At the time of writing the reference implementation makes no claim that the criterion is met on live client data.
