# NTS 0.1 — Examples

Illustrative documents for the normalized schemas. All figures are invented; they do not describe any real business.

| File | Schema | Expectation |
|---|---|---|
| `provenanced-numbers.valid.json` | `provenanced-number` | every element validates |
| `provenanced-numbers.invalid.json` | `provenanced-number` | every `doc` is rejected; `why` says which rule it breaks |
| `envelope-ok-gate-closed.json`, `envelope-ok-gate-passed.json` | `output-envelope`; `result.gate` → `gates#/$defs/gateResult`; `result.options[]` → `gates#/$defs/option` | validate |
| `envelope-refused.json`, `envelope-error.json` | `output-envelope` | validate |
| `envelopes.invalid.json` | `output-envelope` | every `doc` is rejected |
| `model-package.valid.json` | `model-package` (marks → `parameter-mark`) | validates; shows `log`, `measured`, prior range, `stated`, and a gap |
| `parameter-marks.invalid.json` | `parameter-mark` | every `doc` is rejected |
| `gate-config.valid.json`, `gate-configs.invalid.json` | `gates#/$defs/gateConfig` | valid / rejected (threshold under the floor, missing thresholds) |
| `gate-results.invalid.json` | `gates#/$defs/gateResult` | rejected (closed without a reason; passed with reasons) |
| `prior-gate.refused.json` | `gates#/$defs/priorGateResult` | validates: 2 real cases of 3, synthetic not counted |
| `twin-gate.not-after-rollout.json` | `gates#/$defs/twinGateResult` | validates |
| `voi-report.valid.json`, `voi-reports.invalid.json` | `voi-report` | valid / rejected |
| `forecast-registry.valid.jsonl` | each line → `forecast-record` | validates; the chain verifies; record 3 is `retro` |
| `forecast-registry.tampered.jsonl` | — | chain verification MUST fail at line 2: "record edited after registration" |
| `forecast-registry.reordered.jsonl` | — | chain verification MUST fail at line 1: "line inserted, removed, or reordered" |
| `track-record.valid.json` | `track-record` | validates; `head` equals the head of the valid registry |
| `exemption-registry.valid.json`, `exemption-registries.invalid.json` | `exemption-registry` | valid / rejected |
| `llm-plan.valid.json`, `llm-plans.invalid.json` | `llm-plan` | valid / rejected |

The three registry files are test vectors for Part 6, §4: the hashes in `forecast-registry.valid.jsonl` were computed
by the rule of NTS-6-4 / NTS-6-10, and the head is
`{"seq": 3, "hash": "15a694490ce3bd8951b98bdf6eb3cae342038447ddbc33d340c5598935bda6aa"}`.

`../../tools/build-examples.cjs` regenerates these files and checks every expectation above
(`node build-examples.cjs <specDir> <path to an ajv 8 package>`). Last run: 10 schemas, 30 valid examples accepted,
30 invalid examples rejected, 0 failures.
