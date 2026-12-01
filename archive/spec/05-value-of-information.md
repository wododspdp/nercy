# NTS Part 5 — Value of information

Schema: [schemas/voi-report.schema.json](schemas/voi-report.schema.json).

## 1. Why it is part of the output

A closed gate (Part 4) says "not enough is measured". The reader's next question is "what do I measure, how much of
it, and when can I stop?". A producer at Level 2 answers it in the output, for the decision at hand — not "which input
moves the metric most", but "which measurement could **change the choice**, and what it costs not to know".

## 2. Definitions

- **Decision** — the rule that picks among the alternatives. It MUST be the same rule the producer uses to recommend (Part 4, NTS-4-12): an alternative is chosen only if it is better than the baseline distinguishably and materially; among such, the best; otherwise "keep the baseline".
- **Candidate** — a live, unmeasured input (basis not `measured` / `log`) with a range. The range is the declared one; failing that a prior (Part 4, §4); failing that the default band (reference ±25 %), labelled `rangeBasis: default`.
- **EVPPI** of an input — the expected loss, in units of the metric, of deciding now versus deciding after learning that one input, the others staying as modelled.
- **Joint EVPI** — the same with all ranges varied at once.

## 3. Requirements on the report

- NTS-5-1. The report MUST state the metric, its unit and direction, the decision currently taken, the materiality threshold, the default band, and the run parameters needed to reproduce it.
- NTS-5-2. For each candidate (`items[]`): `path`, `value`, `lo`, `hi`, `rangeBasis`, `evppi`, `switchShare`, the `threshold` at which the recommendation flips (or `null`), a `sample` object (§4), and `why` in words.
- NTS-5-3. An input whose range does not change the recommendation at either edge has `evppi = 0`. The report MAY still show how far it moves the metric, but MUST keep that separate ("moves the result, not the decision") and MUST NOT rank it for measurement.
- NTS-5-4. A change of recommendation counts toward EVPPI only where the difference between alternatives is distinguishable from run noise. Differences inside the noise contribute 0 — and trigger NTS-5-11.
- NTS-5-5. `measureFirst` is the path with the largest EVPPI, or `null` when no measurement can change the choice or when there is no decision to make.
- NTS-5-6. Every input left out MUST be listed in `excluded[]` with a `kind` and a reason: `measured` (already measured), `dead` (has no effect in the model), `structural` (a design choice, not an estimate), `unmovable` (empty range, or an edge that cannot be evaluated), `limit` (dropped by a computation limit), `metric` (does not act on this metric). Nothing is dropped silently.
- NTS-5-7. The report MUST include `method[]`: how ranges were sampled, how many points, how many replications, which approximations were used.

## 4. How many observations

- NTS-5-8. `sample.n` is the number of observations after which the measurement's own confidence interval is narrower than the distance from the current value to the decision threshold. `sample.unit` says what one observation is. `sample.formula` names the formula; `sample.conditions[]` lists the conditions under which it is valid **and which of its inputs are themselves assumptions** (for example an assumed dispersion).
- NTS-5-9. A sample-size formula MUST be applied only when its conditions hold (reference set: mean of a duration; arrival rate from inter-arrival intervals; a proportion by the binomial approximation with n·p and n·(1 − p) not below 10; heavy-tailed durations not below n = 30). Otherwise `n` is `null` and `refused` gives the reason. A number produced outside the conditions is worse than no number.
- NTS-5-10. `n = 0` means "no measurement needed: the choice does not change anywhere in the range". An `n` beyond a published practical maximum (reference: 10 000) MUST be reported as "cannot be resolved by measurement", not as a target.

## 5. Stop rule

- NTS-5-11. `stop: {stop, why, threshold?}`. `stop: true` — "further measurement does not pay off" — MAY be asserted only when one of the following holds:
  1. there is no live unmeasured input left;
  2. no input, alone or jointly, changes the recommendation anywhere in its range;
  3. the joint EVPI is not above the materiality threshold.

  In every other case `stop` is `false`, and `why` MUST say which: there is something worth measuring (and what); or **"not proven"** — the recommendation changes inside the range but the difference is within run noise (raise replications); some inputs that change the choice were not evaluated because of a limit; the sampling grid missed a switch found by a finer probe; there is no decision (a single alternative), so value of information is undefined.
- NTS-5-12. `stop.threshold` MUST state the materiality threshold used: its value in metric units, as a percentage of the baseline mean, and where it came from (an explicit argument or the producer's configured default).
- NTS-5-13. "Not proven" MUST NOT be collapsed into "stop". A producer that cannot show that measuring is unnecessary says so.

## 6. Relation to the gates

- The measured / unmeasured split is the same in VOI, in the recommendation gate, and in readiness reports (Part 1 definition; one function, not three).
- `heaviestUnmeasured[]` of a closed gate (Part 4) says what weighs most on the conclusion; `measureFirst` says what could change the choice. They can differ. A producer SHOULD show both when the gate is closed.
- When a measurement arrives, the input's basis becomes `measured` or `log`; it leaves the candidates, and any prior on it is dropped (NTS-4-17).

## 7. Implementation status (Nercy)

- **NTS-5-1…5-13: implemented** in the readiness operation's value-of-information mode, including per-item sample-size refusals and the "not proven" branches of the stop rule.
- **Provenance of the VOI numbers themselves: partial (Part 1).** `evppi`, `switchShare`, the per-alternative mean and the joint EVPI are reported as points, without an interval for run noise. They are listed as `gap` rows in the exemption registry. The stop rule compensates partly by refusing to stop when the switch is inside the noise (NTS-5-4, NTS-5-11).
- **Approximation limits, disclosed in `method`:** EVPPI is computed on a small equiprobable grid (5 points of a triangular min / likely / max distribution); the joint EVPI uses 16 joint samples; at most 8 inputs that change the choice enter the grid (the rest are `excluded` with kind `limit`, and then `stop` cannot be asserted); the flip threshold is located by 4 bisection steps. A switch strictly inside a range while both edges agree is found only by an optional finer probe.
- **NTS-3-15: partial.** The per-alternative verdict in this report is a natural-language word, not a neutral token; `rangeBasis` uses `mark` where NTS says `declared`.
- **A second, older heuristic coexists.** A "what to measure" ranking by spread × source weight is still present in another part of the output; it answers "what moves the result", not "what changes the decision", and is itself listed as a gap.
