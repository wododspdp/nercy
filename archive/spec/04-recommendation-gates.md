# NTS Part 4 — Recommendation gates

Schema: [schemas/gates.schema.json](schemas/gates.schema.json).

## 1. Principle

An optimizer will always name a "best" option. Whether the model behind it deserves belief is a different question,
and it has to be answered in code, before the word "recommend" is used.

- NTS-4-1. A producer MAY label an option `recommended` **only if** the recommendation gate (§2) has passed for the model and decision at hand. Otherwise the strongest label available is `hypothesis`.
- NTS-4-2. Gates are evaluated by deterministic code. A language model MUST NOT evaluate, summarize away, or override a gate (Part 7).

## 2. The recommendation gate

The gate passes if and only if **both** conditions hold.

### 2.1 Condition A — the model reproduces the past on data it has not seen

- NTS-4-3. The producer runs a **backtest**: indicators observed in a log (for example cycle-time quantiles, per-step waits, throughput) are compared with the same indicators predicted by the model for the same window. Each indicator gets a match / no-match verdict by a published tolerance; the score is `matched / total`.
- NTS-4-4. The backtest MUST be on a **holdout**: the log is split by time; the model's numbers are estimated from the earlier part and compared against the later part. A backtest on the same data the model was built from proves nothing and MUST NOT open the gate. (`requireHoldout` MUST be `true` at Level 2.)
- NTS-4-5. Condition A holds when `total ≥ minRows` **and** `score ≥ minScore` **and** the holdout was used. Indicators with too few observations MUST NOT be counted in `total`. No log at all means Condition A fails ("the model has not been checked against the past").

### 2.2 Condition B — the conclusion rests on measured inputs

- NTS-4-6. The producer computes the **influence** of each live input on the conclusion: the input is moved to both edges of a band (reference: ±25 % relative; shares clipped to 0…1; integer capacities by at least ±1) and the change in the leader's gain over the baseline is recorded. The absolute change is the input's weight. Weight is about influence on the conclusion and is computed the same way for measured and unmeasured inputs.
- NTS-4-7. **Measured share** = Σ weights of measured inputs / Σ all weights, where "measured" is exactly Part 1's definition (basis `measured` or `log`, not stale). Condition B holds when `measuredShare ≥ minMeasuredShare`.
- NTS-4-8. Unknown influence is counted against the producer: an unmeasured input whose edge could not be evaluated, or which was not reached within a computation budget, MUST be assigned the largest observed weight (so the measured share is a lower bound). It MUST NOT be dropped from the denominator. If no input moves the conclusion at all, the measured share is undefined and Condition B fails.
- Inputs excluded from the influence calculation (no effect in the model; structural design choices; not acting on the chosen metric) MUST be listed with a reason.

### 2.3 Thresholds

- NTS-4-9. Thresholds (`minMeasuredShare`, `backtest.minScore`, `backtest.minRows`, `requireHoldout`) are configuration. They MUST all be present; a missing, unreadable, or invalid configuration **closes** the gate. `minMeasuredShare` and `minScore` MUST NOT be configurable below **0.5**. The thresholds applied MUST be echoed in the gate result. Reference values: `minMeasuredShare 0.7`, `minScore 0.8`, `minRows 3`, `requireHoldout true`.

### 2.4 Gate result

- NTS-4-10. The gate result is part of the structured output: `passed`, `reasons[]` (empty iff passed), `threshold`, `backtest` evidence, `measuredShare`, and `heaviestUnmeasured[]` — the unmeasured inputs with the largest weights, i.e. what to measure for the gate to open. When the gate is closed, human-readable text produced by the system MUST NOT contain recommendation wording ("recommend", "best choice", or equivalents in any language); it presents the options as hypotheses to test and gives the reasons.

## 3. Status of an option

| `status` | Condition |
|---|---|
| `no-gain` | Not better than the baseline (see NTS-4-12) |
| `on-assumption` | Better, but the verdict flips somewhere inside the range of an input (alone, in pairs, or all ranges at once), or an edge could not be checked — regardless of the gate |
| `hypothesis` | Better, robust to the ranges, gate **closed** |
| `recommended` | Better, robust, gate **passed**, and it is the best such option |
| `alternative` | Better, robust, gate passed, smaller gain than the recommended one |

- NTS-4-11. At most one option is `recommended`.
- NTS-4-12. "Better" means: the difference to the baseline is statistically distinguishable (its interval excludes zero) **and** material (it exceeds a published materiality threshold; reference: 5 % of the baseline mean) **and** it is not bought by losing work (if the metric is computed over items that were served, the share of abandoned / rejected items MUST be compared too; a gain obtained by more items leaving is a `trade-off`, not `better`).
- NTS-4-13. **No winner's curse.** Options selected by a screening run MUST be re-evaluated on fresh random numbers before their effect is reported. The selection run and the reported estimate MUST NOT be the same sample.
- NTS-4-14. An `on-assumption` status MUST name the input(s) the verdict hangs on and whether each is measured ("on the precision of the measurement of X") or not ("on the assumption X").
- NTS-4-15. Options that were not evaluated (budget exhausted, invalid combination) MUST be listed as not checked, with a reason. "Best of what was checked" MUST NOT be presented as "best".

## 4. The prior gate

A prior is a range (and optionally a typical value) for an unmeasured input, taken from other cases of the same
reference class (for example the same industry and the same type of step).

- NTS-4-16. A prior for a class MAY be applied only if the class has at least `minCases` **real** cases (reference: 3), and the particular number was **measured** in at least `minMeasuredCases` of them (reference: 3). Assumptions of other cases MUST NOT enter a prior. **Synthetic cases do not count** toward either threshold. A producer MAY allow synthetic cases for demonstration; everything derived from them MUST be labelled synthetic and is not evidence.
- The thresholds live in the producer's configuration, not in the prior store: a data file MUST NOT be able to lower them.
- NTS-4-17. **Prior < measurement.** A prior MUST NOT be applied to an input whose basis is `measured` or `log`, nor to an input `stated` about this subject, nor to an input that already has its own declared range. A later measurement replaces the prior. A prior MUST NOT move a number that is constrained together with its neighbours (for example one branch share among several); it MAY only supply the range.
- NTS-4-18. Each case has one vote per number (for example the median over its steps of that type), so a large case does not outweigh a small one. The mapping from model elements to class types MUST be an explicit human label; it MUST NOT be inferred from names.
- NTS-4-19. The prior's range MUST be described for what it is — the spread **between** businesses — together with its stated coverage for a new member of the class (for a min–max range over N exchangeable cases: (N − 1)/(N + 1); 50 % for N = 3). The mark written into the user's model MUST NOT identify the other cases; it states the class and the number of cases only.
- NTS-4-20. If the gate is not met, no number receives a prior, and each candidate input is reported as refused with the gate's reason ("2 cases in class X out of 3 required").

## 5. The twin gate

A "twin" compares a live log, window by window, with what the model expects, raises drift alarms, and proposes
recalibration.

- NTS-4-21. Drift evidence counts only on windows **after** a declared instant `since` (deployment or last calibration). Windows before it may have been used to fit the model, so agreement there is circular. Without a declared `since` the producer MAY still run the comparison but MUST mark the result (`afterRollout: false`), MUST emit a warning, and MUST NOT present alarms — or their absence — as evidence that the model tracks reality.
- NTS-4-22. The expected band for a window MUST come from windows of the same length in the model (sampling noise of a window, not only uncertainty of a mean). The drift rule and its false-alarm control MUST be published in the result's `method` (the family-wise false-alarm level, and over what it is controlled). An unfinished last window MUST NOT be compared.
- NTS-4-23. Recalibration is a **proposal**. The producer MUST NOT overwrite the existing model. A recalibrated model is written only on request, to a new file, together with a migration record: what changed (was / now / interval / source), content hashes of the old model, the new model, and the log, which windows were used, and how the main conclusions changed. Inputs changed from a log are marked `log` with n.
- NTS-4-24. A drift found in a quantity that is a consequence rather than an input (for example waiting time) MUST NOT be "fixed" by fitting; it is reported as not recalibrated, with the reason.

## 6. Implementation status (Nercy)

- **§2–§3 (recommendation gate, statuses, fresh-seed re-evaluation, lower-bound rule, config floor 0.5, no recommendation wording when closed): implemented** in the search operation and locked by tests.
- **Scope: partial.** The gate guards the search operation. Other operations that rank or compare options do not require Condition A and Condition B: the plain comparison applies the statistical and materiality rules of NTS-4-12 only, and the older optimization operation still names a best option without asking whether the model can be believed.
- **NTS-4-7: known inaccuracy, conservative.** Unmeasured inputs that cannot be moved one at a time — branch shares of a step with several exits, and inputs whose value is zero (a relative band around zero is empty) — fall under the lower-bound rule and receive the largest weight, whatever their real influence. On models with many such inputs the measured share is grossly understated. The error is on the cautious side: the gate may stay closed when it could open; it does not open when it should stay closed. The fix (moving branch shares jointly with renormalization, an absolute band for zeros) is not implemented.
- **NTS-4-4: partial.** The holdout flag is established by the operation itself running the backtest with a time split. The split is by time on one log; there is no check that the model file was in fact built only from the earlier part if it was assembled outside the pipeline.
- **§4 (prior gate): implemented**, including thresholds in code rather than data, synthetic cases not counted, and measured / stated / own-range inputs left untouched. NTS-4-19 identity rule is implemented; the structured `prior` member is not (see Part 2).
- **§5 (twin gate): partial.** `since` is supplied by the operator: the code cannot know whether a log is live or when deployment happened, so the gate is a disclosed declaration, not a proof. The false-alarm level is controlled per single analysis of a log; with repeated runs over a growing log the overall false-alarm risk is higher than nominal. The expected band does not include uncertainty of the model's own parameters. Windows that are not a whole number of weeks can misalign with weekly arrival profiles (a warning is emitted).
