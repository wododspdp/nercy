# NTS Part 7 — The LLM boundary

Schema: [schemas/llm-plan.schema.json](schemas/llm-plan.schema.json).

## 1. The rule

> **A language model is not a source of numbers.**
> It may choose which computation to run and may put the result into words. It does not compute, estimate, round
> into existence, or supply any number that reaches the user or the engine.

The rule is not kept by asking the model nicely. It is kept by a deterministic validator that runs **after** the model
and that the model cannot influence.

- NTS-7-1. Every number that enters a computation or is shown to the user MUST be traceable to an admissible source (§2) by a check performed in code. A prompt instruction is not a control.
- NTS-7-2. No gate, verdict, status, interval, or score defined in Parts 1–6 may be produced, evaluated, or altered by a language model.

## 2. Admissible sources of a number

| Source | Check |
|---|---|
| `utterance` — the user's own words (the request, or an answer to a clarifying question) | The number appears **literally** in the text as a standalone number |
| `model` — the model package | The value at the given path equals the number |
| `output` — the result of an earlier step of the same plan | The value at the given path of that step's envelope equals the number; checked immediately before the dependent step runs |

- NTS-7-3. "Literally" means the same number as written: a substring is not a match (300 does not license 30); the sign is part of the number; digits inside an identifier (`step3`), a date, or a time are not numbers the user gave. A conversion ("90 %" → 0.9, "twice" → 2) is **not** literal: the validator MUST NOT accept it silently — the argument is dropped and the user is asked.
- NTS-7-4. A number in the model's plan with no source, or whose source does not check out, MUST NOT be passed on. The corresponding argument is removed and the user is asked for the value. The validator MUST NOT substitute a default in its place.
- NTS-7-5. Admissible sources are closed: the model's general knowledge, "typical" values, and numbers from earlier conversations are not sources. Industry priors enter only through the prior gate (Part 4, §4), applied by code.

## 3. Planning: from words to commands

- NTS-7-6. The model outputs a **plan** in a fixed structured format (schema: `llm-plan`): a list of steps, each naming a command, file references, and flags; or questions to the user; or a refusal. It does not output results.
- NTS-7-7. Commands and flags MUST come from a published **allowlist**. An unknown command or flag rejects the whole plan. The allowlist MUST be a subset of what the producer's real command interface accepts, and each planned step MUST additionally pass the real argument parser of that command.
- NTS-7-8. Identifiers (of steps, resources, levers) MUST exist in the model. File references MUST be files the user supplied or outputs of earlier steps. Output locations are assigned by the executor; a plan that names an output path is rejected.
- NTS-7-9. The validated plan — with the source of each number — MUST be shown to the user, and executed only on confirmation (or an explicit pre-authorization). Execution uses the same entry point as a direct invocation: the same code, the same envelopes, the same gates.
- NTS-7-10. Free text written by the model for the user at the planning stage (questions, the reason for a refusal) MUST be shown only if it contains no number that is absent from the user's words.

## 4. Retelling: from results to words

- NTS-7-11. The model retells **only** the `result` of the envelopes of executed steps. `meta` (versions, seeds, replication counts) is not a conclusion and is not a source for the retelling.
- NTS-7-12. Numbers SHOULD be written by the model as references to a path in a step's result; the executor substitutes the value **together with its interval** when the result has one next to it. The interval then cannot be lost.
- NTS-7-13. Every number the model writes directly MUST match a numeric leaf of the results (allowing rounding to the number of decimals written, and percent ↔ fraction). A number with no match rejects the retelling.
- NTS-7-14. A number whose result has an interval MUST appear with that interval. A retelling that states it bare is rejected ("interval lost").
- NTS-7-15. Numbers the extractor cannot verify — written as words or multipliers ("twice", "a third", "half"), or with non-ASCII digits — reject the retelling: in model-written text they are computed or invented numbers.
- NTS-7-16. A rejected retelling MUST NOT be shown. The user receives instead a summary assembled by code from the structured result. The envelope MUST record that the retelling was rejected and why.
- NTS-7-17. The retelling MUST NOT strengthen a conclusion: a `hypothesis` is not retold as a recommendation, a refusal is not retold as a result (Part 4, NTS-4-10; Part 3, NTS-3-16).

## 5. The number extractor

Both checks rest on one deterministic extractor of numbers from text. A producer MUST publish its rules. Reference rules:

- decimal separator: point or comma; thousands separator: a space (including no-break spaces) followed by exactly three digits;
- a minus is a sign only when not preceded by a digit or letter (`12–21` is a range of two positive numbers);
- `12.11.2026` and `9:00` are a date and a time: their parts are not standalone numbers;
- digits glued to letters: in the **user's** text they are part of an identifier and not a source; in **model-written** text they are numbers (so the model cannot hide one in `3x`), unless the whole word is an identifier that occurs in the result;
- a `%` directly after a number marks a percentage.

## 6. Provider independence

- NTS-7-18. The language model is a replaceable provider behind a narrow interface (text in, text out). The validator MUST be testable without any live model, by replaying recorded model outputs — including adversarial ones (invented numbers, unknown commands, lost intervals).
- NTS-7-19. Credentials for the provider MUST come from the environment or a secret store, MUST NOT be written to outputs or logs, and a missing credential MUST yield a clear refusal, not a silent fallback.

## 7. Implementation status (Nercy)

- **NTS-7-1…7-19: implemented** in the conversational entry (plan validator, deferred check of `output` sources, retelling validator with reference substitution, code-built fallback summary, allowlisted command catalogue locked to the real usage text, stub provider for tests).
- **Evidence level: validator proven on recorded outputs; live-model quality not measured.** The validator and executor are tested on a corpus of recorded model responses over the bundled cases, including refusals and "needs an answer" branches. No evaluation with a live model on real user requests has been run. What is established is that a wrong number cannot pass; how often a real model produces a *useful* plan or retelling is unknown.
- **NTS-7-13: inherent limit.** Matching is by value. A model-written number that coincides with some unrelated number in the result passes the check even if it is attached to the wrong thing in the sentence. Reference substitution (NTS-7-12) avoids this; direct numbers do not.
- **NTS-7-15: language coverage partial.** The list of number words is implemented for the product's working language only; other languages need their own lists.
- **NTS-7-2 scope.** The conversational entry is the only place a language model is in the loop. All gates, intervals, and scores of Parts 1–6 are computed by deterministic, seeded code.
