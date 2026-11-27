# Nercy manifesto

People and agents do not replace each other.  
Every performer — a person, a rule, a script, an agent — has its place.

People tire, feel shame, remember faces, and cannot be copied.  
Scripts never tire and never bargain.  
Agents never get saturated, quietly patch a dirty input,  
and get copied — mistake included.  
These are not strengths or weaknesses.  
They are the properties the work rests on.

When AI does not pay off, the cause is rarely the AI.  
It is put in someone else's place.  
A person's work is read as a list of tasks,  
and no one sees what was resting on them.  
The tasks moved to the agent. What was held quietly is gone.  
From the outside everything works. The order is not there.

As long as the beneficiary is a human,  
the right place is not learned on its own. It is designed.

First boundaries and exceptions.  
Then the map of the work.  
Then placement: each performer where its properties hold the order.  
Among those that fit — the most verifiable.  
Price decides last.

Nercy makes these places visible.  
Every number comes with its source. Every forecast is written down before.  
What we do not know, we say.

It is not jobs that disappear. It is places.  
Whoever sees the places keeps what was resting on them.

**Not replacement — placement.**

*Russian version: [docs/ru/manifesto.md](docs/ru/manifesto.md). The method behind it: [docs/method/](docs/method/README.md).*

---

# The trust rules

A simulator is only as useful as the trust you can put in its numbers. These are the rules Nercy holds itself to. Each rule below states what it is, why it exists, and where the code enforces it. A rule that only lives in a code review is a wish; we try to turn each one into a test that fails when the rule is broken.

Paths are relative to the repository root. `apps/web/src` is abbreviated as `web/`.

Each rule also lists **limits**: things the enforcement does *not* prove. Read those too.

---

## 1. Every number has an interval and a source

**Rule.** Every number in command output either has an interval next to it, or a stated reason why it is a point (exact count from data, echo of an input, metadata, part of a number whose interval is shown nearby), and a named source.

**Why.** A bare "p95 = 51 h" invites more trust than the data supports. With "51 h, 95 % CI [x; y], from 5 replications of a model whose step times are assumptions", the reader can judge for themselves.

**How it is enforced.**
- `web/contract/provenance-guard.ts` walks every numeric leaf of an output envelope and accepts it only if it matches a known provenance form. Accepted forms: sibling `…Ci` / `…Lo`+`…Hi`, an object `{value|mean, lo, hi}` or `{…, ci}`, or the canonical `provNum` shape `{value, ci | point, source}` defined in `contract/output.schema.json`.
- `web/contract/provenance-whitelist.ts` lists legitimate point values, each with a reason, and **known gaps** as `kind: 'gap'` entries. A new output number that is neither covered nor whitelisted fails the guard. When a gap is closed, the guard fails until its whitelist line is removed.
- Tests: `web/contract/provenance-guard.test.ts` and `provenance-guard.slow.test.ts` (runs real commands).

**Limits.** The guard checks that an interval *exists*, not that it is *correct*. It matches the interval to the number by name, and it does not parse numbers inside free text (Markdown/HTML pages, report sentences).

## 2. Assumptions stay labelled all the way to the output

**Rule.** Every model parameter carries a source label (measured, from a log, from an interview, assumed, unset) and an optional range. A model whose decisive numbers are assumptions is reported as **not confident**.

**Why.** Assumed numbers that pass through a simulator come out looking like results. The label must survive the trip.

**How it is enforced.**
- `parameters` in `contract/package.schema.json` carry `source`, `status`, `confidence`, an optional range and a note.
- `web/logic/origin.ts` is the single place that answers "where did this number come from", merging labels and log-derived estimates (`originOf`). Test: `web/logic/origin.test.ts`.
- `ops readiness` emits `R001_NOT_CONFIDENT` for each unmeasured decisive number and `confident: false` overall. The synthetic clinic case (`docs/cases/clinic/out/readiness.json`) shows this for every step time.

**Limits.** Labels are only as honest as the person who wrote the model. Schedules without labels are listed as `unchecked`; they do not block a result.

## 3. "Better" means significant *and* material

**Rule.** A variant is called better than the base only if the difference is statistically distinguishable (paired comparison on common random numbers) **and** larger than a materiality threshold (default 5 % of the base). The conclusion is then checked against the input ranges, one at a time and in combination. Anything that could not be checked is listed.

**Why.** With enough replications, a 0.6 % improvement becomes "significant", but nobody should hire a doctor because of it. A conclusion that flips when one assumption moves inside its own range is fragile, and the reader should be told.

**How it is enforced.**
- `web/logic/materiality.ts` (`COMPARE_MIN_EFFECT_PCT = 5`, overridable with `--min-effect`).
- `web/logic/robustness.ts`: single and joint range-end checks, with a `notChecked` list naming each number that has no range. Tests: `web/logic/robustness*.test.ts`, `web/cli/ops-compare-variant-ranges.test.ts`.

**Limits.** Robustness is only checked over ranges the model declares. Numbers without a range are reported as not checked; no default range is invented for them.

## 4. Recommendations pass a gate, or they are hypotheses

**Rule.** The word "recommend" appears only when a gate is passed. Otherwise the output presents variants as hypotheses and states which gate failed and why.

**Why.** A lever search on an uncalibrated model will always find *something*. Without a gate, the search output is just the model's assumptions handed back as advice.

**How it is enforced.**
- **Search gate.** `ops search` (`web/cli/ops-search.ts`, `web/logic/search.ts`) recommends only if the model passed a backtest on a held-out part of the log and the influence-weighted share of measured inputs is at least the threshold. Thresholds live in `contract/search-gate.json` (`minMeasuredShare: 0.7`, `backtest.minScore: 0.8`, `minRows: 3`, `requireHoldout: true`) and are printed in the output; a custom config with a threshold below a hard floor (`GATE_FLOOR = 0.5`) is rejected, and the gate stays closed. Test: `web/cli/ops-search.test.ts`.
- **Priors gate.** Industry priors (`web/logic/industry-priors.ts`, `web/cli/ops-priors.ts`) are produced only from at least 3 **real** calibrated cases of an industry. Synthetic cases do not count. Only measured values from those cases go into the range, and a prior never overrides a measurement, a log estimate or an interview answer about *this* business. The output states that a 3-case range covers the next business with about 50 % probability. Test: `web/cli/ops-priors.test.ts`.
- **Twin gate.** `ops twin` (`web/cli/ops-twin.ts`, `web/logic/twin.ts`) only treats journal windows after `--since` (the go-live or last calibration date) as evidence. Without it, the output is marked as not post-deployment evidence. Recalibration is only proposed: it is written to a *new* file with a migration record, and the existing model is never overwritten. Test: `web/cli/ops-twin.test.ts`.

**Limits.** Whether a journal is truly "live" is declared by the user through `--since`; the code cannot know it.

## 5. Measure what can change the decision

**Rule.** Before asking anyone to collect more data, Nercy computes which unmeasured number could actually change the recommended option. It also estimates how many observations would settle it, and when further measurement stops paying off.

**Why.** "Measure everything" is not a plan. Many uncertain numbers move the result without changing the decision.

**How it is enforced.** `web/logic/voi.ts` (`ops readiness --voi`). Each unmeasured number is screened at both ends of its range, and EVPPI is computed on a grid only where the decision flips and the paired difference is significant. Observation counts come only from formulas whose conditions hold (means, rates, proportions); otherwise the output gives a refusal with a reason. Joint EVPI below the materiality threshold gives the result "stop measuring". A number with no range gets an explicit, labelled ±25 % assumption (`VOI_DEFAULT_REL`). Tests: `web/cli/ops-voi.test.ts`, `web/cli/ops-onepager-voi.test.ts`.

**Limits.** VOI is computed over the variants you supply, or the levers in the model. It does not invent new options.

## 6. Validate on data the model was not built from

**Rule.** When a model is built from a log, the log is split by time: numbers come from the earlier part, and the check uses the later part.

**Why.** A model checked against the same data it was fitted on will look good no matter what.

**How it is enforced.** `--holdout` on `log`, `discover`, `calibrate` and `backtest` (`web/logic/holdout.ts`, `web/logic/backtest.ts`). The held-out share must be between 0.05 and 0.5 (default 0.25). Tests: `web/cli/ops-holdout.test.ts`, `web/cli/ops-backtest.test.ts`.

**Limits.** A time split protects against fitting to the test data, not against a process that has changed since. Drift is the twin's job (rule 4).

## 7. Forecasts are registered before the fact

**Rule.** A forecast is written into an append-only registry before its window starts, and scored against the data afterwards. The registry keeps a track record: the hit rate of the 80 % predictive interval.

**Why.** Backtests can be tuned after the fact. A registered forecast cannot.

**How it is enforced.** `web/cli/forecast-registry.ts` (`ops forecast record` / `check`):
- Each entry stores the real registration time, a sequence number, and the hash of the previous entry, so an edit or an insertion back in time breaks the chain.
- A second forecast for an overlapping window of the same metric is refused.
- Forecasts whose window started before registration are marked `retro` and excluded from the track record.
- Uninformative intervals (width ≥ 0.5 of a share, or degenerate [0; 0] / [1; 1]) are excluded.
- The stated bar is at least 10 scored forecasts with a hit rate of at least 70 %.

Test: `web/cli/ops-forecast-registry.test.ts`.

**Limits.** The hash chain cannot detect a tail that was deleted entirely, because there is no external anchor yet. `check` prints the registry head (`seq`, `hash`) so it can be handed to a third party. A public registry is on the roadmap.

## 8. The LLM does not supply numbers

**Rule.** All numbers come from deterministic code. An LLM may turn a question into a plan and retell the result, but every number it writes is checked by code.

**Why.** LLMs produce plausible numbers easily, and nothing in the prompt can prevent it. Only a check after the LLM can.

**How it is enforced.** `ops ask` (`web/cli/ops-ask.ts`):
- The plan may contain only whitelisted commands and flags (`web/logic/ask-catalog.ts`), and is validated by `web/logic/ask-plan.ts` plus the command's real argument parser.
- Every number in the plan must appear literally in the user's question, the model, or a previous step's output (`web/logic/ask-numbers.ts`).
- Steps run through the same CLI hub, and only after confirmation.
- The retelling is checked by `web/logic/ask-retell.ts`: every number must come from the JSON output, with its interval. A rejected retelling is not shown; a code-generated summary replaces it.

Tests: `web/cli/ops-ask.test.ts`, `web/logic/ask-retell.test.ts`.

**Limits.** The check covers numbers, not wording. A retelling can still put emphasis in misleading places.

## 9. Existing numbers do not change silently

**Rule.** The same model and seed give byte-identical output. A change to the engine must not move the numbers of existing models unless that is the stated purpose of the change. New mechanics are off by default.

**Why.** If an upgrade quietly shifts last month's p95, nobody can compare decisions over time.

**How it is enforced.**
- A seeded RNG with one stream per replication (`packages/core/src/rng.ts`). No wall-clock time is written to outputs.
- Determinism tests: `packages/core/src/determinism.test.ts`.
- Bit-for-bit locks on the synthetic cases (`web/contract/cases-universality.test.ts` and related case lock tests).
- Mutation testing scripts in `tools/` check that the locks actually catch changes.

**Limits.** Locks cover the shipped cases and templates. A model shape that none of them exercises is not protected.
