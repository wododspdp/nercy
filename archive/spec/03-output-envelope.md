# NTS Part 3 — Output envelope

Schema: [schemas/output-envelope.schema.json](schemas/output-envelope.schema.json).

## 1. One envelope for everything

- NTS-3-1. Every machine-readable output of a producer — success, rejected input, refusal, failure — MUST be a single JSON object of this shape:

```json
{
  "status": "ok | invalid | refused | error",
  "code": 0,
  "meta": { "tool": "…", "engine": "…", "contract": "…" },
  "errors": [],
  "warnings": [],
  "result": {}
}
```

- NTS-3-2. There MUST be exactly one envelope format per producer. Alternative "legacy" or "raw" output modes for the same operation are not conforming.

## 2. Status

| `status` | Meaning | `code` | `errors` | `result` |
|---|---|---|---|---|
| `ok` | Computed | 0 | empty | REQUIRED |
| `invalid` | The input was rejected: it violates the contract or its meaning checks | 1 | ≥ 1 | absent |
| `refused` | The input is valid, but the producer declines to compute, and says why | 1 | ≥ 1 | absent |
| `error` | The operation could not run: bad arguments, unreadable file, internal failure | 2 | ≥ 1 | absent |

- NTS-3-3. The combinations in the table are normative and are enforced by the schema.
- NTS-3-4. `code` MUST equal the process exit code where there is a process. If the result could not be written at all, no envelope exists and the process MUST exit with a distinct non-zero code (reference value: 3). A producer MAY define further exit codes for interactive states (for example "confirmation needed, nothing was run") and MUST document them.

## 3. Refusal is a first-class result

A refusal is the producer protecting the reader from a number that would look like an answer and is not one.

- NTS-3-5. A producer MUST refuse rather than output a number when a stated precondition of the method does not hold. Examples that MUST be refusals, not zeros, not warnings on top of a number:
  - no data in the window; an empty log;
  - a required unit is unknown and cannot be assumed safely;
  - a formula's conditions are not met (sample-size formulas, Part 5);
  - a gate's configuration is missing or unreadable (Part 4);
  - a forecast for an already registered window (Part 6); a broken registry chain.
- NTS-3-6. A refusal MUST carry at least one error with a stable `code` and a `text` that states the reason in terms of the user's input, and SHOULD carry a `hint` saying what would make the computation possible.
- NTS-3-7. Refusal MAY be partial: an `ok` envelope whose `result` contains per-item refusals (an item with `refused: "<reason>"` and a `null` value), or lists of `excluded` / `notChecked` items, each with a reason. A partial refusal MUST be visible in the structured result, not only in text. An item MUST NOT be silently dropped.
- NTS-3-8. Consumers MUST NOT treat `refused` as a malfunction. User interfaces SHOULD present the reason and the hint as the answer.

## 4. Issues

- NTS-3-9. Each element of `errors` and `warnings` is `{code, level, path, text, hint?, paramId?}`:
  - `code` — stable machine code. Meaning-check findings: `L<3 digits>_<NAME>`; other issues: `E_<NAME>`; codes that only ever occur as warnings MAY use `W_<NAME>`. Codes are part of the producer's public interface: a code MUST NOT change meaning; retired codes MUST NOT be reused.
  - `level` — `error` in `errors`, `warn` in `warnings`.
  - `path` — where in the input the issue is, starting with `/`; `/` alone means the whole input.
  - `text` — non-empty human-readable reason.
  - `paramId` — the model path of the number concerned (Part 2, NTS-2-3), when there is one.
- NTS-3-10. Anything that weakens the conclusion but does not prevent computing MUST appear in `warnings` of the same envelope: an assumed unit, a truncated search, a gate that is not proven, a default that was applied because the user gave none. A warning MUST NOT be only in logs or on stderr.
- NTS-3-11. Issue texts MUST NOT echo unvalidated input values that may contain secrets.

## 5. Meta

- NTS-3-12. `meta` MUST contain `tool` (stable id of the operation), `engine` (engine version), and `contract` (version of the model-package contract implemented). It SHOULD contain `trustSpec` (the NTS version claimed) and everything needed to reproduce the result: input file names, content hashes, seed, number of replications, time window, budgets.
- NTS-3-13. Given the same inputs and the same `meta`, a producer SHOULD return the same `result` (determinism by seed). If an operation is not reproducible, `meta` MUST say so.

## 6. Result

- NTS-3-14. The shape of `result` is specific to `meta.tool`. A producer MUST publish a schema for the `result` of every operation it claims conformance for, keyed by `meta.tool`.
- NTS-3-15. Numbers in `result` obey Part 1. Enumerated members of `result` (verdicts, statuses, kinds) MUST be language-neutral machine tokens; localized wording belongs in separate text members.
- NTS-3-16. Human-readable renderings (`text`, `markdown`) MAY be included in `result`. They MUST be derivable from the structured members of the same result and MUST NOT state a stronger conclusion than the structured members do (Part 4, NTS-4-10).

## 7. Implementation status (Nercy)

- **NTS-3-1…3-13: implemented, except as noted below.** One envelope for all hub operations; `status`/`code`/`errors`/`result` combinations enforced by `contract/output.schema.json`; exit code 3 when the result cannot be written; the conversational entry uses exit code 4 for "an answer or confirmation is needed, nothing was run".
- **NTS-3-9 (issue codes): defect found while writing this specification.** Several operations emit warning codes with a `W_` prefix (rejected retelling, "needs an answer", one-page-report and lab warnings, skipped priors). The reference output schema's code pattern admits only `L…_`, `R…_`, and `E_` prefixes, so an envelope carrying such a warning does **not** validate against `contract/output.schema.json` (checked with a JSON Schema validator on a minimal envelope). The normalized NTS schema admits `W_`; the reference schema or the codes need to be aligned.
- **NTS-3-12 (`trustSpec`): not emitted.** `meta` carries `tool`, `engine`, `contract` and run parameters, but no NTS version.
- **NTS-3-14: partial.** The output schema enumerates 44 `meta.tool` values but defines a typed `result` for 14 of them. Results of the search-with-gate, twin, priors, and conversational operations are validated only as "an object"; their shapes are defined by the code and tests.
- **NTS-3-15: partial.** Some enumerations in results are natural-language words rather than neutral tokens (for example the per-alternative verdict in the VOI report and the search-mode label). Statuses of gated options (`recommended`, `hypothesis`, …) and forecast verdicts are neutral tokens.
- **NTS-3-7: implemented** in the operations reviewed for this specification (VOI sample-size refusals per item, `excluded` with a kind and reason, `notChecked` with a reason in the search, per-item status in prior application).
