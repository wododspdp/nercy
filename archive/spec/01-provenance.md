# NTS Part 1 — Provenance of numbers

Schema: [schemas/provenanced-number.schema.json](schemas/provenanced-number.schema.json),
[schemas/exemption-registry.schema.json](schemas/exemption-registry.schema.json).

## 1. The rule

> **No number without an interval or a reason.**
> Every number a producer outputs carries either an interval, or an explicit reason why a bare point is legitimate —
> and a basis that says what the number rests on.

A number that is an estimate and is printed as a bare point is, for NTS purposes, a defect. It may exist — but only
listed, with a reason and a tracker reference, in a published registry (§6).

## 2. The provenanced number

The canonical form is a JSON object:

```json
{
  "value": 12.4,
  "unit": "min",
  "interval": { "lo": 10.9, "hi": 14.1, "level": 0.95, "kind": "confidence", "method": "t-interval over 20 replications" },
  "basis": "computed",
  "source": { "ref": "simulation of model sha256:3f1c…; inputs 71 % measured" }
}
```

- NTS-1-1. `value` MUST be a JSON number, or one of the strings `"NaN"`, `"Infinity"`, `"-Infinity"`. A producer MUST NOT write `0`, `null`, or an empty string to mean "no data".
- NTS-1-2. Exactly one of `interval` and `point` MUST be present.
- NTS-1-3. `basis` MUST be present and MUST be one of the values of §3.
- NTS-1-4. `source` MUST be present when `basis` is `measured`, `log`, `stated`, `prior`, or `computed`. It says *from what* in a form a reader can follow: a file, a log, a model path, an evidence id. It SHOULD carry `n` (observations) for `measured` and `log`.
- NTS-1-5. `source.role` names a role ("dispatcher", "warehouse"), never a person. Source text MUST NOT contain secrets; producers SHOULD reject source notes that look like credentials.

### 2.1 Interval

- NTS-1-6. `interval` is `{lo, hi}` with `lo ≤ hi`, plus:
  - `level` — nominal coverage in (0, 1). SHOULD be present. If absent, the producer's documented default applies and MUST be documented.
  - `kind` — `confidence` (uncertainty of an estimate), `prediction` (where one future observation will fall), or `range` (plausible min–max of an input; no coverage claim unless `level` is given). SHOULD be present whenever it is not `confidence`.
  - `method` — how the interval was obtained. SHOULD be present; MAY instead be given once per result in a `method` text array that covers all intervals of that result.
- NTS-1-7. `interval: null` is permitted and means *the producer could not compute an interval* (e.g. fewer than two replications). It is a disclosed absence. Consumers MUST treat the number as having unknown uncertainty, never as exact. Producers SHOULD add a warning to the envelope when a headline number has a null interval.
- NTS-1-8. An interval of zero width obtained from data (e.g. three identical observations) MUST NOT be presented as "measured exactly"; it is degenerate, and the number's basis for gate purposes is `assumed` (see NTS-1-11).
- NTS-1-9. A confidence interval of a mean and a predictive interval for a single observation are different things and MUST NOT share one member. A forecast that will be compared with one observed window MUST carry a predictive interval (Part 6).

### 2.2 Legitimate point

- NTS-1-10. `point` gives the reason a bare point is legitimate. Allowed values:

| `point` | Meaning | Example |
|---|---|---|
| `exact` | Exact figure taken from data, no estimation involved | sum of invoice lines in the log |
| `count` | Counter of observed items | number of rows read from a file |
| `input` | Echo of an input or a setting | seed, number of replications, a threshold the user passed |
| `definition` | True by definition | a unit conversion, a fixed threshold of the method |

A counter *averaged over simulation replications* is an estimate, not a `count`. It needs an interval.

## 3. Basis vocabulary

| `basis` | Meaning | Counts as measured |
|---|---|---|
| `measured` | Direct measurement of this subject (observation, timing, system readout) | yes |
| `log` | Estimated from an event log of this subject, with n and an interval | yes |
| `stated` | Claimed about this subject by a person or a document: interview, policy document, expert estimate, vendor promise | no |
| `assumed` | An assumption. Nobody measured it; somebody chose it | no |
| `prior` | Borrowed from other cases of the same reference class (Part 4, §4) | no |
| `default` | Placeholder supplied by the system so that the model computes; nobody named it | no |
| `computed` | Derived by the engine; `source.ref` says from what | — (outputs only) |
| `input` | Echo of a command input | — (outputs only) |

- NTS-1-11. Strength order for inputs: `measured` = `log` > `stated` > `prior` > `assumed` > `default`. A weaker basis MUST NOT overwrite a stronger one (Part 4, NTS-4-17). Log evidence is downgraded to `assumed` when it is weak:
  the interval is degenerate; the interval of a strictly positive quantity includes zero; or a dispersion parameter (coefficient of variation) is estimated from fewer than a producer-published minimum of observations (reference value: 100).
- An input's **range** (min–max) has its own origin, `rangeBasis`: `declared` (given together with the number), `prior`, or `default` (a system-wide relative band, reference value ±25 %, applied because no range was given). A `default` range is itself an assumption and MUST be labelled as such wherever it is used.

### 3.1 Staleness

- NTS-1-18. Evidence is about a specific value. A mark with basis `measured` or `log` SHOULD record the value the evidence refers to (`measuredAtValue`). If the number in the model later differs from it (reference tolerance: relative difference > 10⁻³), the evidence no longer applies: the producer MUST treat the basis as `assumed`, MUST NOT count the listed sources toward confidence, and SHOULD tell the reader ("edited after measurement: was X, now Y").

## 4. Where the rule applies

- NTS-1-12. The rule applies to **every numeric leaf** of an envelope: `result`, and also `meta`, `code`, `errors`, `warnings`.
- Numbers in `meta` and `code` are normally `input`/`meta` points and are covered by registry rows (§6), not by per-number objects.
- NTS-1-17. Numbers embedded in human-readable strings (report text, Markdown, HTML) SHOULD be generated from provenanced numbers of the same envelope and SHOULD keep the interval next to the value. In 0.1 they are outside the machine guard; a producer MUST say so in its conformance statement.

## 5. Recognised compact forms

Wrapping every number into an object is verbose. A producer MAY use the following compact forms; a guard MUST
recognise them as "has an interval". `K` is the member name of the number.

| Form | Shape | Covers |
|---|---|---|
| Sibling interval | `K` next to `KCi` / `KCI` / `KInterval` / `KRange`, the sibling being `{lo, hi}`, `[lo, hi]`, or `null` | `K` |
| Sibling bounds | `K` next to `KLo` and `KHi` | `K` |
| Sibling half-width / error | `K` next to `KHalf`, `KHalfWidth`, `KSe`, or `KSd` | `K` |
| Value object | an object with a value member (`value`, `mean`, `estimate`, `median`, `share`, `rate`, `total`, `forecast`, …) and `lo`+`hi`, or a `ci` member | the value member |
| Mean ± spread | an object with `mean` and `sd` or `se` (not a histogram description) | `mean`, and the spread itself |
| Difference with bounds | `diff` next to `ciLo` and `ciHi` | `diff` only — not other numbers of the same row |
| Interval bounds | `lo` / `hi` / `low` / `high` / `lower` / `upper` inside an interval-named container or next to a value member | the bounds themselves |

- NTS-1-13. A compact form covers **only** the number it is attached to. A row `{mean, diff, ciLo, ciHi}` has an interval for `diff`; `mean` is uncovered.
- A compact form carries no `basis`. Its basis is then defined per member in the producer's result schema or documentation. Producers SHOULD use the canonical object (§2) for headline numbers and for every newly added output number.

## 6. Exemption registry (allowlist with reasons)

A number that has neither the canonical form nor a compact form MUST be listed in the producer's exemption registry.

- NTS-1-14. Each row has: `tool` (which operation; `*` = any), `path` (a normalized path pattern), `kind`, and `why` — a non-empty reason specific to the row. Rows MUST NOT repeat.
- Kinds: `exact`, `count`, `input`, `definition` (as in §2.2), plus
  - `meta` — service value (exit code, version, budget, sequence number);
  - `shape` — description of a distribution or series (histogram bins, raw per-replication values, a timeline): the spread is visible from the form itself;
  - `part` — part of a number whose interval is given one level up (a decomposition of a total that has an interval);
  - `gap` — **known defect**: an estimate published without an interval. A `gap` row MUST carry `issue`, a reference to a public tracker entry. It is not a legitimate point.
- NTS-1-15. A pattern with `**` (any depth) MUST list in `only` the exact paths it is allowed to cover. A new number appearing under a wide pattern MUST be reported by the guard, not silently absorbed.
- NTS-1-16. The registry MUST be published with the conformance statement, together with the count of `gap` rows.

### 6.1 Path normalization

Array indices become `[]`. Member names that are data keys (ids of steps, people, parameters) become `*`. Fixed
member names of the schema stay as they are. Example: `.result.perStep[].wait`, `.result.byPerson.*.load`.
In a pattern, `*` matches one segment and `**` any number of segments.

## 7. The guard

The guard is a mechanical check a producer runs over its own outputs.

Algorithm, for one envelope produced by operation `tool`:

1. Enumerate all numeric leaves with their normalized path.
2. For each leaf: if it is covered by the canonical form or a compact form → covered.
3. Otherwise, if a registry row matches (`tool`, path, and `only` if present) → covered by that row, with its kind and reason.
4. Otherwise → **uncovered**: the guard fails and names the operation, the path, and a sample value.
5. If every number matched by a `gap` row is now covered by a form (step 2), the gap has been closed: the guard fails with "remove the row" so the registry cannot rot.

Requirements:

- NTS-1-19. The guard MUST run over **every** operation the producer exposes, on realistic inputs (real or realistic cases, not a hand-made minimal document). An operation with no guard run MUST fail the guard unless it is listed as exempt with a reason.
- NTS-1-20. The guard MUST be part of the release gate: an uncovered number blocks the release.
- NTS-1-21. The producer MUST state what the guard does not prove. At minimum: it proves that an interval is *present*, not that it is *correct*; it does not prove the basis is named truthfully; compact forms are matched by member name, not by meaning.

## 8. Implementation status (Nercy)

- **NTS-1-1…1-10 (canonical form): partial.** The canonical object exists in the output schema (`$defs/provNum`: `value`, `ci` | `point`, `level`, `source{kind, from}`) and the guard recognises it, but no production output emits it yet; all current outputs use compact forms (§5). `interval.kind` and `interval.method` are not members: the method is given once per result in `method[]` text arrays, and predictive intervals live in a separately named member (`pred`). Mapping of vocabularies is in [schemas/README.md](schemas/README.md).
- **NTS-1-3 (basis on every output number): partial.** Compact forms carry no basis; the basis of most output numbers is implied by the operation ("computed by simulation from the model") rather than stated per number.
- **NTS-1-12…1-16, 1-19, 1-20 (guard and registry): implemented.** All hub operations are run on the bundled cases; the registry has a reason on every row; wide patterns need `only`; closed gaps fail the guard.
- **Level 1 (strict): not met.** The registry holds 91 `gap` source rows (several expand to more than one operation). The largest groups: per-step and headline metrics of a plain simulation run reported as means over replications without an interval; money figures as points; decompositions (wait causes, time shares, per-department and per-role figures); the per-alternative mean in comparisons (the interval is on the difference only); value-of-information quantities (EVPPI, switch share) without a run-noise interval; estimates from logs that report n but no interval; formula-based modules that propagate no input ranges.
- **NTS-1-17 (numbers in text): not covered.** Report text, Markdown and HTML pages are outside the guard. The LLM retelling path has its own validator (Part 7).
- **NTS-1-18 (staleness): implemented** for inputs (a `measured` number edited afterwards is reported as assumed and loses its sources).
