# Evidence-gated operational design

*A working description of the method behind Nercy. Status: method and implementation; not yet validated on live businesses (see "Limitations").*

Alternative titles considered: **"Trust-first operational design"** (friendlier, less precise) and **"Provenance-first process simulation"** (narrower: covers the bookkeeping, not the field loop).

## 1. What this is, and what it is not

Nercy is an open tool for designing the operations of a small business. At its core is an ordinary discrete-event simulation (DES) of a process: arrivals, steps, people, shifts, routing, queues, money. Nothing about that core is new.

The method described here is about a different question: **when is a simulation tool allowed to tell a business owner what to do?** Small businesses rarely have clean data. Most model inputs start as guesses. A simulator will happily turn guesses into a confident-looking number. The method is a set of rules, enforced in code and tests, that keep the tool's language no stronger than its evidence.

Almost every ingredient is established practice in some discipline: uncertainty pedigree (NUSAP), model credibility assessment (NASA-STD-7009, PCMM), value of information (health economics), hold-out validation (simulation V&V, process mining), proper scoring of forecasts, workaround research, statistical process control. What we have not found described elsewhere is their combination into one executable contract for an operational-design tool, and a few specific constructions noted below. We did not run a systematic review; "not found" means not found in a targeted search.

## 2. The carrier: every number has an origin

Each input of a model carries a mark: its source class (measurement, event log, interview, document, expert, assumption, industry prior, unset) and, where known, a range. Each number in a command's output must carry either an interval or a stated reason why it is a legitimate point (an exact count, an echo of an input), plus its source.

This is the NUSAP idea (a number travels with its spread and pedigree) and matches what NASA-STD-7009 asks for under "input pedigree". Our contribution is only in enforcement. A guard test walks every numeric leaf of every command's JSON output and fails if a number is covered neither by a recognised provenance shape nor by a whitelist entry with a written reason. Known gaps are listed explicitly rather than silently tolerated.

What the guard does not prove, and says so in its own header: that the interval is correct (only that it exists), that the source is named correctly, or anything about numbers embedded in prose.

The same marks feed everything below. That reuse is the point: one notion of "measured" drives the output contract, the value-of-information ranking, the recommendation gate, the field task sheet, the priors and the drift monitor.

## 3. The recommendation gate

Searching over combinations of levers (hiring, shifts, dispatch rules, automation) produces a "best" variant. The tool may call it a **recommendation** only if two conditions hold:

1. **The model was checked against the past.** A backtest on a held-out part of the event log matched at least a configured share of compared indicators, with a minimum number of indicators. A backtest on the same data the model was built from does not count. No log means the gate is closed.
2. **The conclusion rests mostly on measured inputs.** Each live input is perturbed; its weight is how much the *leader's gain over the baseline* moves. The share of that weight belonging to measured inputs must reach a threshold.

Otherwise the same variants are printed as **hypotheses to test**. Independently of the gate, a variant whose verdict flips within the range of a single unmeasured input is labelled "rests on assumption X", not recommended.

Thresholds live in a config file, are printed in the output, and have a floor in code so the gate cannot be switched off by setting them to zero. Finalists from screening are re-evaluated on a fresh random seed, a standard guard against the optimizer's curse.

*Prior art.* Hold-out validation is textbook (Sargent). Combining evidence strength with sensitivity is the NUSAP diagnostic diagram; a 2015 NASA workshop presentation argues for using input sensitivity in credibility scoring. GRADE ties the strength of a clinical recommendation to evidence quality. What we did not find is a binary gate on the *wording* of a simulation tool's output, with influence measured on the decision margin rather than on the metric.

*Limits.* The default thresholds (0.7 measured share, 0.8 backtest match) are judgment calls, not calibrated values. One-at-a-time perturbation ignores interactions. The backtest's "match" criterion is itself a tolerance someone chose.

## 4. Value of information as a stopping rule for fieldwork

Given a decision between variants, the tool computes, for each unmeasured input, whether learning it could change the choice (EVPPI), how many observations would narrow it enough to settle the question, and the joint value of knowing everything (EVPI). When the joint value falls below the materiality threshold, the output says that further measurement does not pay. When a single input can flip the conclusion, the output says the conclusion rests on that one assumption.

This is value-of-information analysis as practised in health economics (Strong, Oakley & Brennan; Heath et al.), and the simulation literature has studied when to collect more input data versus run more replications. We claim no new method. The transfer is to a setting where "data collection" means a person with a stopwatch in a workshop, and the particulars are modest: a five-point grid over a triangular range instead of a full probabilistic sensitivity analysis, and a decision rule based on "significantly and materially better" rather than maximum expected utility. Inputs without a stated range get an assumed ±25 %, labelled as our assumption.

## 5. Closing the loop: the method-free field sheet

The ranking from section 4 is turned into a task sheet for whoever is on site. Each item says, in plain words: the question, whom to ask (a role), what to time and how, how many times, and the answer format. The sheet contains no model, formulas, parameter values or internal identifiers. Every line passes the same leak filter as the client-facing page; a question that cannot be phrased without leaking goes to the analyst's "not asked" list with the reason.

Answers return on a fixed form keyed by sheet and question number. Import binds each answer to the model input it came from, replaces the value, attaches a 95 % interval and a source ("field measurement, date, N observations"). If fewer observations were collected than requested, the value and range update but the input is *not* promoted to "measured", so it keeps counting against the gate. Re-importing the same form is idempotent.

The pieces are familiar (time study forms, data-collection plans, elicitation protocols, VOI-driven research prioritisation). We have not seen them joined into one loop inside a simulation tool, nor a test that the client-facing artefact does not expose the method. The latter is product engineering rather than science, but it is what allows a consultant to hand out the sheet.

## 6. Workarounds: track, do not forbid, and price the ban

Staff routinely bypass official procedure. The method models a workaround as what it is: a route through the process taken with some probability, with its own duration and a risk price ("with probability p, a loss of c"). The output gives two figures: what the workaround costs as it stands, and **what banning it would cost**. The ban is a second simulation run on the same random seeds in which the bypass share moves back onto the official route (loading it), while a stated "leak" share continues outside the system, carrying the same risk but now unobserved. If the leak share is not given, the result is labelled as the best case for the ban.

Workaround theory (Alter), typologies and detection in event logs (Outmazgin & Soffer; the SWORD patterns), and the qualitative choice "prevent, redesign, adopt or ignore" (Beerepoot & van de Weerd) are established. A branch with a probability and a cost is routine in simulation. What we did not find is the counterfactual price of the ban with an explicit term for work that leaves observation. It is technically simple; the value is in asking the question in numbers.

## 7. A forecast ledger for the model itself

Before a change is made, the model's forecast for a future window is written to an append-only file. Each record stores the wall-clock registration time, a sequence number and the hash of the previous record; edits, deletions and reordering are detected. After the window closes, the actual value from the log is scored.

A hit means the actual fell inside the record's **predictive interval for a window of that length** (quantiles of the same metric over same-length windows in the model run), not inside the confidence interval of the mean, which almost never contains a single window's outcome. Several rules exist to prevent self-deception: one forecast per metric and window; back-dated records are stored but excluded from the track record; tautological or very wide intervals do not count; the model must also beat a naive baseline built only from history before the window.

Hash-chained logs, pre-registration, interval scoring and calibration are all established, and ready-made hash-chained prediction ledgers exist. Comparing a simulation's prediction with the outcome after implementation is known in the V&V literature as solution validation, and is reported to be rarely done. Our step is to make it routine inside the tool.

*Limit.* Without an external anchor, the chain does not detect truncation of the tail or wholesale rewriting. The tool prints the head hash so it can be handed to the client with the forecast; anchoring it externally is the user's job.

## 8. A language model that may not supply numbers

A conversational entry point lets an owner describe a question in words. The language model's role is restricted to assembling a plan of existing commands. A deterministic validator then checks the plan: commands and flags must be on an allow-list; every number must cite a source and be literally present there (the user's utterance, a path in the model file, or a path in a previous step's output, verified before that step runs); step and lever identifiers must exist in the model; output paths are assigned by the executor. A number that fails is removed and becomes a question to the user. The model's retelling of results is checked the same way against the command's JSON output.

Language models driving deterministic solvers are common, and numeric claim verification has been formalised (for example, Proof-Carrying Numbers). The differences here are engineering choices: every number in the text is scanned, not only those the model chose to tag; failures are withheld rather than merely unmarked; and inputs to the engine are validated as well as outputs. Literal matching is deliberately strict ("90 %" does not license 0.9), which costs convenience.

## 9. Supporting practices (known, listed for completeness)

- **Per-step cost of variability.** Re-run with one step's spread removed, on common random numbers, and report the paired difference with an interval; best/average/worst scenarios over sampled "worlds" of unmeasured inputs. A standard what-if in the spirit of Kingman's formula and Factory Physics.
- **Draft model from an event log**, validated on a held-out part, with each parameter marked "from data" or "assumption". Process-mining tools such as Simod do the discovery more thoroughly.
- **Industry priors.** A range for an unmeasured input from other calibrated cases in the same industry, published only with at least three real cases (synthetic cases never count), built only from those cases' measurements, and always overridden by a local measurement. With three cases the range is labelled with its honest coverage, (N − 1)/(N + 1) = 50 %. Three is a low bar compared with reference-class practice.
- **Drift monitoring.** Each log window is placed within the distribution of same-length windows from the model run, converted to a z-score, corrected for lag-1 autocorrelation and fed to a two-sided CUSUM. Recalibration is only ever a proposal written to a new file with a before/after record.
- **An AI agent as a step resource** with speed, spread, escalation share, handoff time, rework share and cost per call. Its parameters are assumptions by default and therefore count against the gate.
- **Refusal with a reason.** A formula is used only when its conditions hold; otherwise the command refuses in words.
- **Engineering.** Bit-exact locks on published case numbers, mutation testing of analytical conditions, and new semantics that are off unless a model opts in.

## 10. Limitations

- **No live validation yet.** By the project's own criteria, none of its end goals is met on a real business at the time of writing: the forecast ledger holds no live forecasts, no industry meets the priors gate, drift detection and field sheets have been exercised only on synthetic cases. This document describes a method and its implementation, not evidence that it improves decisions.
- **The gate guards wording, not truth.** A model can pass a backtest and still be wrong about a changed process. Hold-out agreement on the current process says little about a redesigned one.
- **Marks are entered by people.** The tool cannot verify that an input labelled "measurement" was measured.
- **Thresholds are conventions.** Materiality, the measured share, the default ±25 % range and the three-case rule are defaults, not derived quantities.
- **Scope.** The method assumes a process that can be expressed as a queueing network with resources and routing. What the engine cannot express is listed per case rather than approximated.
- **Novelty claims are bounded** by a non-systematic literature search.

## 11. Selected references

Funtowicz & Ravetz (1990) *Uncertainty and Quality in Science for Policy*; van der Sluijs et al. (2005) Risk Analysis 25(2); NASA-STD-7009; Oberkampf, Pilch & Trucano (2007) PCMM; Sargent (2013) J. Simulation 7; Song, Nelson & Pegden (2014) WSC; Howard (1966) IEEE Trans. SSC; Strong, Oakley & Brennan (2014) Med. Decis. Making 34; Heath, Manolopoulou & Baio (2017); Ungredda, Pearce & Branke (2020) arXiv:2006.00643; Smith & Winkler (2006) Management Science 52; Gneiting & Raftery (2007) JASA 102(477):359–378 (interval score: §6.2, eq. 43); Nosek et al. (2018) PNAS 115; Haber & Stornetta (1991) J. Cryptology 3; Alter (2014) CAIS 34, Article 55:1041–1066, doi:10.17705/1CAIS.03455; Beerepoot & van de Weerd (2018) ECIS; Outmazgin & Soffer (2016) SoSyM 15; Camargo, Dumas & González-Rojas (2020) Decision Support Systems 134; Chapela-Campa et al. (2023) BPM; Bose et al. (2014) IEEE TNNLS; Maaradji et al. (2017) IEEE TKDE; Page (1954) Biometrika 41; Flyvbjerg (2008); Hopp & Spearman, *Factory Physics*; Solatorio (2025) arXiv:2509.06902; Jia & Harman (2011) IEEE TSE 37; Hook & Kelly (2009) CiSE 11.


## 12. Application: where an AI agent belongs in a process

The rules above apply directly to one decision that many businesses face now: on which step, if any, to place an AI agent. An agent's parameters are assumptions before a pilot, so by section 3 a placement can only be a hypothesis until they are measured, and by section 7 its expected effect on the whole process is registered before deployment and scored after it.

The companion document [The Nercy Method](method/README.md), "Process before agent", describes this application. It starts not with the agent but with what the work rests on. Every performer has kuse (how it tires, gets embarrassed, makes mistakes), and some of them are asobi: useful to the work although no instruction mentions them. Tasks move to the agent; asobi does not. The order of work is: boundaries; exceptions and the map of work, as a loop; finding the asobi, which since version 4 of the method runs as collection (role interviews, the work chat, documents), a premortem as the wide first pass, the outgoing check of everything switched off or changed, and functions with a confirmation level and a weight; event forecasts with a probability and a judge who is not the author, recorded before deciding; for each asobi or function, handing it to another person, building it into the process as a mod, or keeping the person, each with a breakage signal; placement by matching; control without attention. In the spirit of section 7, a premortem reason that found a trace becomes a forecast written before the change and scored by someone other than its author; event forecasts are not in the ledger of section 7 yet. Along the way it uses four classes of step (formalize first, rule or script, agent candidate, no gain) and the check for overproduction (an agent's output against the capacity of the people who approve it), and it states its prior work and limitations. "Process before technology" is old advice; the companion's claim is only that it can be calculated for a specific process before the investment. Like the rest of this document, it has not been validated on live businesses. See also [terms](method/terms.md), [finding asobi and choosing mods](method/shadow-properties.md) and the [principles](method/principles.md).
