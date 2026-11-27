# NTS 0.1 — Conformance

Part A is the checklist any producer fills in. Part B is the filled-in statement of the reference implementation
(Nercy), with the module and test that carries each rule. Part C lists what the reference implementation does **not**
meet.

Status words: **yes** — implemented and locked by a test; **partial** — implemented with the limitation described;
**no** — not implemented.

---

## Part A — Checklist

### Level 1 — Provenance of numbers

| # | Requirement | Rules |
|---|---|---|
| 1.1 | One envelope for every operation; status / code / errors / result combinations hold | NTS-3-1…3-4 |
| 1.2 | Refusal with a coded reason instead of a number when a precondition fails; partial refusals are structured | NTS-3-5…3-8 |
| 1.3 | Issues carry code, level, path, text; everything that weakens the conclusion is a warning in the envelope | NTS-3-9…3-11 |
| 1.4 | `meta` identifies tool, engine, contract, and what is needed to reproduce | NTS-3-12, 3-13 |
| 1.5 | A published result schema per operation; neutral enum tokens | NTS-3-14, 3-15 |
| 1.6 | Every output number has an interval or a point reason, and a basis | NTS-1-1…1-10 |
| 1.7 | Basis vocabulary and strength order; weak log evidence is not "measured" | NTS-1-11 |
| 1.8 | Staleness: evidence is bound to a value | NTS-1-18 |
| 1.9 | Exemption registry: every row has a reason; gaps have a tracker reference; wide patterns are pinned | NTS-1-14…1-16 |
| 1.10 | Guard runs over every operation on realistic inputs and blocks the release | NTS-1-12, 1-13, 1-19…1-21 |
| 1.11 | Numbers in text are derived from structured numbers, with intervals | NTS-1-17 |
| 1.12 | Model package: required members, paths, time unit | NTS-2-1…2-4 |
| 1.13 | Marks: value / basis / status / confidence; gap rule; consistency rule | NTS-2-5…2-8 |
| 1.14 | Sources, evidence, trail | NTS-2-9…2-11, 2-16 |
| 1.15 | Confidence is derived (`confirmed`) or set by a human (`decided`) | NTS-2-13…2-15 |
| 1.16 | Manifest hashes are verified | NTS-2-18 |
| 1.17 | Two-layer validation with stable codes, all findings reported | NTS-2-21 |
| 1.18 | Versioning; lossless, honest, deterministic migration | NTS-0-4, 0-5, NTS-2-22…2-26 |
| 1.19 | Level 1 (strict): zero `gap` rows | README §4.1 |

### Level 2 — Recommendation gates

| # | Requirement | Rules |
|---|---|---|
| 2.1 | `recommended` only behind the gate; gates evaluated by code | NTS-4-1, 4-2 |
| 2.2 | Condition A: backtest on a holdout, minimum rows, minimum score | NTS-4-3…4-5 |
| 2.3 | Condition B: influence-weighted measured share; unknown influence counted against the producer | NTS-4-6…4-8 |
| 2.4 | Thresholds required, floor 0.5, echoed; broken configuration closes the gate | NTS-4-9 |
| 2.5 | Structured gate result; no recommendation wording when closed | NTS-4-10 |
| 2.6 | Option statuses; "better" = distinguishable, material, not bought by losses | NTS-4-11, 4-12, 4-14 |
| 2.7 | Fresh-sample re-evaluation of selected options; unchecked options listed | NTS-4-13, 4-15 |
| 2.8 | Prior gate: ≥ N real cases, synthetic not counted, measured-only, prior < measurement, no case identities | NTS-4-16…4-20 |
| 2.9 | Twin gate: evidence only after a declared date; published drift rule; recalibration never overwrites | NTS-4-21…4-24 |
| 2.10 | VOI report: per-input EVPPI, measure-first, exclusions with reasons, method | NTS-5-1…5-7 |
| 2.11 | Sample size only under stated conditions; otherwise a refusal | NTS-5-8…5-10 |
| 2.12 | Stop rule with "not proven" distinct from "stop"; threshold disclosed | NTS-5-11…5-13 |
| 2.13 | LLM boundary: admissible sources; plan validator; retelling validator; fallback | NTS-7-1…7-19 |

### Level 3 — Forecast accountability

| # | Requirement | Rules |
|---|---|---|
| 3.1 | Append-only JSON Lines registry; chain verified before append | NTS-6-1…6-3 |
| 3.2 | Record members; registrar clock; retro rule; predictive interval | NTS-6-5…6-7 |
| 3.3 | One forecast per window per population; no edits | NTS-6-8, 6-9 |
| 3.4 | Canonical serialization, `hash`, `prev`, `seq`; verification | NTS-6-4, 6-10…6-12 |
| 3.5 | Head published and anchored with an independent party | NTS-6-13 |
| 3.6 | Per-record verdicts; never score an open window | NTS-6-14, 6-15 |
| 3.7 | Eligibility buckets; volume mismatch is a miss; uninformative intervals excluded | NTS-6-16…6-18 |
| 3.8 | Hit rate, calibration, bias | NTS-6-19…6-21 |
| 3.9 | Skill against a naive baseline | NTS-6-22 |
| 3.10 | Brier score for binary-event registries (OPTIONAL) | NTS-6-23 |
| 3.11 | Published acceptance criterion and its current state | NTS-6-24 |

---

## Part B — Reference implementation statement (Nercy)

- **NTS version:** 0.1 (draft). **Claim:** Level 1 with declared gaps; Level 2 for the gated search, priors, twin, value-of-information, and conversational operations, with the limitations of Part C; Level 3 mechanics implemented, acceptance criterion not claimed as met.
- **Snapshot:** this repository, initial public snapshot (0.1.0-alpha). Paths below are relative to the repository root; `web/` abbreviates `apps/web/src/`.
- **How this statement was produced:** by reading the modules and tests named below. The test suite was **not executed** for this statement; "locked by a test" means a test asserting the rule exists in the named file, not that a run was observed. Two things were executed: JSON Schema validation of the normalized schemas against the examples in `examples/` and against the 11 reference output examples, and one validation of a minimal envelope against the reference output schema (Part C, item 3).

### Level 1

| # | Status | Module | Test |
|---|---|---|---|
| 1.1 | yes | `web/cli/envelope.ts`; `contract/output.schema.json` | `web/contract/output-schema.test.ts`, `web/contract/examples-output.test.ts` |
| 1.2 | yes | refusals built with `envelope('refused', …)` across `web/cli/ops-*.ts`; per-item refusals in `web/logic/voi.ts`, `web/logic/search.ts`, `web/logic/industry-priors.ts` | `web/cli/ops-forecast-registry.test.ts`, `web/cli/ops-twin.test.ts`, `web/logic/voi.test.ts`, `web/cli/ops-priors.test.ts` |
| 1.3 | partial (C-3) | `web/cli/envelope.ts` (`issue`, `warnIssue`); linter codes in `web/contract/lint.ts` | `web/contract/lint.test.ts` |
| 1.4 | partial (C-4) | `opsMeta` in `web/cli/envelope.ts` | `web/contract/output-schema.test.ts` |
| 1.5 | partial (C-5) | `contract/output.schema.json` `allOf` by `meta.tool` | `web/contract/output-schema.test.ts`, `web/contract/output-schema-u1.test.ts` |
| 1.6 | partial (C-1, C-2) | recognised forms: `autoCover` in `web/contract/provenance-guard.ts`; canonical form: `contract/output.schema.json` `$defs/provNum` | `web/contract/provenance-guard.test.ts` |
| 1.7 | yes | `originOf`, `markJournalNumbers`, weak-log rule in `web/logic/origin.ts`; `isMeasured` in `web/logic/search.ts` | `web/logic/origin.test.ts` |
| 1.8 | yes | `markStale`, `markedNumber` in `web/logic/param-marks.ts`; `originOf` in `web/logic/origin.ts` | `web/logic/origin.test.ts`, `web/logic/param-marks.test.ts` |
| 1.9 | yes | `web/contract/provenance-whitelist.ts` (source-code table) | `web/contract/provenance-guard.test.ts` ("every row has a reason") |
| 1.10 | yes | `guardDoc` in `web/contract/provenance-guard.ts`; run matrix and operation list in `web/contract/provenance-runs.ts` | `web/contract/provenance-guard.test.ts` (all operations, three cases for the heavy ones), `web/contract/provenance-guard.slow.test.ts` (all cases) |
| 1.11 | no (C-6) | — | — |
| 1.12 | yes | `contract/package.schema.json`; `web/contract/validate.ts` | `web/contract/validate.test.ts`; `contract/examples/valid`, `contract/examples/invalid` |
| 1.13 | partial (C-7) | `contract/package.schema.json` `$defs/parameterMark`; `L007_PARAM_NO_SOURCE`, `L012_PARAM_GAP`, `L013_PARAM_MISMATCH` in `web/contract/lint.ts` | `web/contract/lint.test.ts`, `web/contract/validate.test.ts` |
| 1.14 | partial (C-8) | `sourceProblem`, `handSourceProblem`, `addSource` in `web/logic/param-marks.ts`; `web/logic/mark-trail.ts` | `web/logic/source-marks.test.ts`, `web/logic/param-marks.test.ts` |
| 1.15 | yes | `confidenceOf` in `web/logic/vars/values.ts`; `withDecided` in `web/logic/param-marks.ts` | `web/logic/origin.test.ts`, `web/logic/decision-marks.test.ts` |
| 1.16 | partial (C-9) | `L017_HASH_STALE` in `web/contract/lint.ts` | `web/contract/lint.test.ts` |
| 1.17 | yes | `web/contract/validate.ts` (shape), `web/contract/lint.ts` (meaning, codes `L000`…`L043`) | `web/contract/lint.test.ts`, `web/cli/ops-validate.test.ts` |
| 1.18 | yes | `web/contract/migrate.ts` | `web/contract/migrate.test.ts`, `web/cli/ops-migrate.test.ts` |
| 1.19 | **no** (C-1) | — | — |

### Level 2

| # | Status | Module | Test |
|---|---|---|---|
| 2.1 | partial (C-10) | `searchGate`, `classifyFinal` in `web/logic/search.ts`; `web/cli/ops-search.ts` | `web/cli/ops-search.test.ts` |
| 2.2 | partial (C-11) | `web/logic/backtest.ts`, `web/logic/holdout.ts`; gate evidence assembled in `web/cli/ops-search.ts` | `web/logic/backtest.test.ts`, `web/logic/holdout.test.ts`, `web/cli/ops-search.test.ts` |
| 2.3 | partial (C-12) | `influenceOf` in `web/logic/search.ts` | `web/cli/ops-search.test.ts` |
| 2.4 | yes | `parseGateConfig`, `GATE_FLOOR` in `web/logic/search.ts`; `contract/search-gate.json` | `web/cli/ops-search.test.ts` |
| 2.5 | yes | `GateResult` in `web/logic/search.ts`; `searchText` in `web/cli/ops-search.ts` | `web/cli/ops-search.test.ts` (no recommendation wording when the gate is closed) |
| 2.6 | yes | `classifyFinal` in `web/logic/search.ts`; `materialVerdict` in `web/logic/scenarios.ts`; `web/logic/materiality.ts` | `web/cli/ops-search.test.ts` |
| 2.7 | yes | screening and fresh-seed finalists in `web/logic/search.ts` / `web/cli/ops-search.ts`; `notChecked` | `web/cli/ops-search.test.ts` |
| 2.8 | partial (C-13) | `industryGate`, `priorFor`, `applyPriors` in `web/logic/industry-priors.ts`; thresholds in `web/logic/priors-config.ts`; `web/cli/ops-priors.ts` | `web/cli/ops-priors.test.ts` |
| 2.9 | partial (C-14) | `web/logic/twin.ts` (windows, band, CUSUM); `web/cli/ops-twin.ts` (gate, recalibration to a new file, migration record) | `web/cli/ops-twin.test.ts` |
| 2.10 | partial (C-15) | `valueOfInformation` in `web/logic/voi.ts`; `contract/output.schema.json` `$defs/voi` | `web/logic/voi.test.ts`, `web/cli/ops-voi.test.ts` |
| 2.11 | yes | `sampleSizeFor` in `web/logic/voi.ts` | `web/logic/voi.test.ts` |
| 2.12 | yes | `voiStop` in `web/logic/voi.ts` | `web/logic/voi.test.ts` |
| 2.13 | partial (C-16) | `web/logic/ask-plan.ts` (plan validator), `web/logic/ask-retell.ts` (retelling validator), `web/logic/ask-numbers.ts` (extractor), `web/logic/ask-catalog.ts` (allowlist), `web/logic/ask-llm.ts` (providers), `web/cli/ops-ask.ts` | `web/cli/ops-ask.test.ts`, `web/logic/ask-retell.test.ts`; recorded corpus `web/cli/__fixtures__/ask/corpus.json` |

### Level 3

| # | Status | Module | Test |
|---|---|---|---|
| 3.1 | yes | `readRegistry` and the record path in `web/cli/ops-forecast.ts` (atomic write, refuses a broken file) | `web/cli/ops-forecast-registry.test.ts`, `web/cli/ops-forecast.test.ts` |
| 3.2 | yes | record assembly in `web/cli/ops-forecast.ts`; `predInterval`, `RETRO_GRACE_SEC`, `PRED_LEVEL` in `web/cli/forecast-registry.ts` | `web/cli/ops-forecast-registry.test.ts` |
| 3.3 | yes | `reregistration`, `journalPopulation` in `web/cli/forecast-registry.ts` | `web/cli/ops-forecast-registry.test.ts` |
| 3.4 | partial (C-17) | `recordHash`, `lineHash`, `verifyChain` in `web/cli/forecast-registry.ts` | `web/cli/ops-forecast-registry.test.ts` |
| 3.5 | partial (C-18) | head in `trackRecord`; same-machine anchor (`--state`) in `web/cli/ops-twin.ts` | `web/cli/ops-twin.test.ts` |
| 3.6 | yes | check path in `web/cli/ops-forecast.ts` | `web/cli/ops-forecast.test.ts`, `web/cli/ops-forecast-metrics.test.ts` |
| 3.7 | partial (C-19) | `trackRecord`, `informative`, `volumeMismatch`, `MIN_WINDOW_VISITS` in `web/cli/forecast-registry.ts` | `web/cli/ops-forecast-registry.test.ts` |
| 3.8 | yes | `trackRecord`, `wilsonCi`, `inPred` in `web/cli/forecast-registry.ts` | `web/cli/ops-forecast-registry.test.ts` |
| 3.9 | yes | `intervalScore`, `naiveBase`, and the skill block of `trackRecord` in `web/cli/forecast-registry.ts` | `web/cli/ops-forecast-registry.test.ts` |
| 3.10 | no (C-20) | — | — |
| 3.11 | partial (C-21) | `FINAL_MIN_N`, `FINAL_MIN_HIT`, `final` in `web/cli/forecast-registry.ts` | `web/cli/ops-forecast-registry.test.ts` |

### Thresholds in force

| Threshold | Value | Where |
|---|---|---|
| Gate: minimum measured share | 0.7 (floor 0.5) | `contract/search-gate.json`, `GATE_FLOOR` |
| Gate: backtest minimum score / rows / holdout | 0.8 / 3 / required | `contract/search-gate.json` |
| Influence band | ±25 % | `contract/search-gate.json` |
| Backtest: indicator tolerance; minimum observations per indicator | 15 % (or half the model's interval width, if larger); 20 | `web/logic/backtest.ts` |
| Holdout share (later part of the log) | 0.25 default, 0.05…0.5 allowed | `web/logic/holdout.ts` |
| Materiality | 5 % of the baseline mean | `web/logic/materiality.ts` |
| Default range for an input without one | ±25 % | `VOI_DEFAULT_REL` in `web/logic/voi.ts` |
| Prior gate: real cases per class; cases where the number is measured | 3; 3 | `web/logic/priors-config.ts` |
| Weak dispersion estimate from a log | fewer than 100 records | `CV_MIN_N` in `web/logic/origin.ts` |
| Staleness tolerance | relative 10⁻³ | `sameJournalNumber` in `web/logic/origin.ts` |
| Predictive interval: level; minimum model windows | 0.8; 10 | `web/cli/forecast-registry.ts` |
| Retro clock grace | 60 s | `web/cli/forecast-registry.ts` |
| Uninformative interval; minimum observations per window | width ≥ 0.5 or degenerate at 0 / 1; 5 | `web/cli/forecast-registry.ts` |
| Volume mismatch | outside ×2 of the model median and beyond 3·√median | `web/cli/forecast-registry.ts` |
| Acceptance criterion | ≥ 10 scored forecasts, hit rate ≥ 0.7, not `wide`, skill `better` | `web/cli/forecast-registry.ts` |
| Forecast match tolerance (per-record verdict) | 30 % of the forecast | `MATCH_TOL` in `web/cli/ops-forecast.ts` |
| Drift: default window; default false-alarm level | 7 days; 0.05 per analysis | `web/cli/ops-twin.ts` |

---

## Part C — Where the reference implementation falls short

**C-1. Level 1 (strict) is not met: 91 declared gaps.** The exemption registry holds 312 rows in source, of which 91 are `gap`; the rest are `input` 112, `count` 47, `shape` 24, `meta` 18, `exact` 11, `part` 9. Some source rows are written once for two operations that share a result shape, so the effective row count is somewhat higher. Gap groups: metrics of a plain simulation run (cycle-time quantiles, throughput, per-step, per-resource, per-class figures, and counters averaged over replications) without an interval; money figures as points; decompositions without intervals; the per-alternative mean in comparisons; value-of-information quantities; log-derived estimates with n but no interval; formula-based modules that do not propagate input ranges; a few single thresholds and shares.

**C-2. The canonical number form is defined but not emitted.** `$defs/provNum` exists and the guard recognises it; production outputs use compact forms, which carry an interval but no per-number basis. `interval.kind` and `interval.method` do not exist as members.

**C-3. Warning codes outside the schema's pattern.** Operations emit `W_…` warning codes (rejected retelling, needs-an-answer, not-confirmed, cancelled, lab, one-page report, priors). The reference output schema's issue-code pattern does not admit the `W_` prefix. A minimal `ok` envelope with a `W_RETELL_REJECTED` warning was checked against `contract/output.schema.json` and is rejected; the same envelope with an `E_…` warning code is accepted. Either the pattern or the codes need to change. Found while writing this specification; not previously listed.

**C-4. `meta.trustSpec` is not emitted.**

**C-5. Typed results for 14 of 44 operations.** The search-with-gate, twin, priors, and conversational results — the ones Level 2 rests on — have no schema in `contract/output.schema.json`; their shapes are fixed by code and tests only. Some result enumerations are natural-language words rather than neutral tokens.

**C-6. Numbers in text are outside the guard.** Report text, Markdown, and HTML pages are not parsed. Only the conversational retelling has a number validator.

**C-7. An unmarked input is a warning.** A package with unmarked inputs computes; gates treat such inputs as not measured. Vocabulary of the mark differs from NTS (`source` vs `basis`; mapping in `schemas/README.md`).

**C-8. Evidence references are checked by shape only.** No meaning check that a mark's `evidence[]` ids exist in the package's evidence list was found in the linter. Members for multiple statements per parameter and conflict resolution are reserved, not read.

**C-9. Engine hashes are non-cryptographic.** Model and parameter hashes in the manifest are a 64-bit FNV hash of a canonical JSON form; a stale hash is a warning. SHA-256 is used for external files, forecast records, and recalibration records.

**C-10. The gate guards one operation.** The plain comparison and the older optimization operation can name a better or best option without Condition A and Condition B. The test that locks "no recommendation wording when the gate is closed" checks the word root of the product's working language only.

**C-11. Holdout is by time split inside the operation.** There is no proof that a model assembled outside the pipeline did not see the later part of the log.

**C-12. Measured share is understated on some models.** Unmeasured inputs that cannot be moved one at a time (branch shares of a multi-exit step; zero-valued inputs) receive the largest weight. Conservative: the gate can stay closed unnecessarily; it does not open wrongly.

**C-13. A prior is not a structured mark.** It is stored as an `assumed` mark with a range and a note with a fixed prefix; consumers detect it by the prefix. Class and case count are in the note text.

**C-14. The twin gate is a declaration.** The deployment date is supplied by the operator; the code cannot verify that a log is live. False-alarm control is per single analysis (repeated runs on a growing log inflate it); the expected band ignores uncertainty of the model's parameters; windows that are not whole weeks can misalign with weekly profiles.

**C-15. VOI numbers have no noise interval,** and the method is a coarse approximation (5-point grid, 16 joint samples, at most 8 inputs in the grid, 4 bisection steps). The limits are disclosed in the output and force "not proven" rather than "stop".

**C-16. LLM path: validator proven on recorded outputs; no live-model evaluation.** Direct numbers are matched by value, so a coincidentally equal number passes. Number-word detection covers one language.

**C-17. Canonical serialization is by construction.** Writer and verifier use the same host-language JSON serializer; there is no independent canonicalizer and no cross-language test vectors in the repository (three vectors are provided in `examples/`).

**C-18. Anchoring is manual.** The head is printed and returned; the only automatic anchor is a state file on the same machine. A truncated tail is otherwise undetectable.

**C-19. Proportion metrics only.** The forecast registry supports metrics that are shares in 0…1; "uninformative" and "low volume" constants are tuned to that; the population used by the re-registration rule is derived from step names rather than declared.

**C-20. No Brier score.** Implemented scores: interval hit rate with a Wilson interval, calibration verdict, bias, and interval score against a naive baseline.

**C-21. The acceptance criterion is implemented; no claim is made that it is met** on live client data.
