# NTS 0.1 — Schemas

JSON Schema draft 2020-12. The `$id` base `https://github.com/wododspdp/nercy/trust-spec/0.1/` is an identifier (TBD-2 in the main README);
resolve the files locally.

| File | Defines | Part |
|---|---|---|
| `provenanced-number.schema.json` | Canonical number: `value`, `interval` \| `point`, `basis`, `source` | 1 |
| `exemption-registry.schema.json` | Allowlist of bare numbers, each with a reason; `gap` rows with a tracker reference | 1 |
| `parameter-mark.schema.json` | Mark of one model input | 2 |
| `model-package.schema.json` | Package: manifest, opaque model, marks, assumptions, evidence, event log | 2 |
| `output-envelope.schema.json` | Envelope: `status`, `code`, `meta`, `errors`, `warnings`, `result` | 3 |
| `gates.schema.json` | `$defs`: `gateConfig`, `backtestEvidence`, `gateResult`, `optionStatus`, `option`, `priorGateResult`, `twinGateResult` | 4 |
| `voi-report.schema.json` | Value-of-information report | 5 |
| `forecast-record.schema.json` | One line of a forecast registry | 6 |
| `track-record.schema.json` | Forecast checks and track record | 6 |
| `llm-plan.schema.json` | Plan a language model may hand to the executor; admissible number sources | 7 |

## Why normalized schemas instead of copies

The reference implementation's schemas (`contract/package.schema.json`, about 74 kB, and `contract/output.schema.json`,
about 142 kB) are faithful to one product: they describe a specific queueing-network model, enumerate 44 product
commands in `meta.tool`, type the results of specific reports, and carry migration-service members and descriptions
in the product's working language. Copying them would standardize a product, not a trust layer.

The schemas here keep only what another system must share to be comparable, and rename members where the reference
name is product-specific or ambiguous. They are **not** a drop-in replacement for the reference schemas: a reference
document needs the mapping below to validate against them, except for the envelope, which validates as is (the 11
reference output examples in `contract/examples/output/` were checked against `output-envelope.schema.json`).

## Mapping to the reference implementation

### Output envelope

| NTS | Reference (`contract/output.schema.json`) | Note |
|---|---|---|
| `status`, `code`, `errors`, `warnings`, `result` | same | identical rules |
| `meta.tool` (any stable string) | `meta.tool` — closed enum of 44 command names | NTS does not fix the list |
| `meta.engine`, `meta.contract` | same | |
| `meta.trustSpec` | — | not emitted |
| issue `code` pattern `^(L\d{3}\|R\d{3}\|E\|W)_…` | `^(L\d{3}\|E\|R\d{3})_[A-Z_]+$\|^E_[A-Z]+$` | reference pattern rejects the `W_` codes the code emits — see Part 3 status |

### Provenanced number

| NTS | Reference (`$defs/provNum`) |
|---|---|
| `value` | `value` |
| `interval` `{lo, hi, level, kind, method}` | `ci` `{lo, hi}` or `null`; `level` is a sibling of `ci`; no `kind`, no `method` |
| `point`: `exact` `count` `input` `definition` | `point`: same four values |
| `basis: measured` | `source.kind: measured` |
| `basis: log` | `source.kind: journal` |
| `basis: assumed` | `source.kind: assumption` |
| `basis: computed` | `source.kind: computed` |
| `basis: input` | `source.kind: input` |
| `basis: stated`, `prior`, `default` | — (not distinguished on output numbers) |
| `source.ref` | `source.from` |
| `source.n`, `date`, `role`, `note` | — |

Compact forms (Part 1, §5) are the reference guard's recognition rules, taken from `provenance-guard.ts` as they are.

### Exemption registry

| NTS | Reference (`provenance-whitelist.ts`, a source-code table, not a JSON file) |
|---|---|
| `tool` | `cmd` (command name without the product prefix) |
| `path`, `why`, `only` | same |
| `kind`: `exact` `count` `input` `meta` `shape` `part` `gap` | same |
| `kind: definition` | — (such numbers are filed under `input` or `meta`) |
| `issue` | `b` — internal backlog number; optional `owner` |

### Parameter mark and package

| NTS | Reference (`contract/package.schema.json`) |
|---|---|
| `kind` (any) | `kind: "ops-architect/model-package"` |
| `contractVersion` (semver) | `contractVersion`, major 1 |
| mark `basis: measured` | mark `source: measurement` |
| `basis: log` | `source: log` |
| `basis: stated` + `statedAs: interview \| document \| expert \| vendor_promise` | `source: interview \| document \| expert \| vendor_promise` |
| `basis: assumed` | `source: assumed`; also `source: reconstructed` (restored by a collector) |
| `basis: default` (with `status: gap`) | `source: unset` |
| `basis: prior` + `prior {class, cases, coverage, synthetic}` | `source: assumed` + a range + a note with a fixed prefix stating class and number of cases |
| `rangeBasis: declared \| prior \| default` | not in the package; in VOI / risk outputs as `rangeBasis` / `basis`: `mark \| prior \| default` |
| `status`, `confidence`, `sources[]`, `evidence[]`, `date`, `sampleSize`, `measuredAtValue`, `question`, `askWhom`, `trail[]` | same names |
| — | `legacy0x` (raw pre-contract mark kept for a lossless round trip), `statements`, `resolution`, `expiresAt`, `agentVersion`, `claimType`, `confirmedBy` — reserved or service members, not part of NTS 0.1 |
| `manifest`, `assumptions`, `evidence`, `eventLog` | same structure |
| `manifest.hashes.*`: `<alg>:<hex>` | `sha256:<64 hex>` or `fnv64:<16 hex>` |
| `model` (opaque, `timeUnit` required) | fully typed queueing-network model (`source`, `stations`, `resources`, routing, calendars, levers, …) |

The pre-contract editor format uses a third vocabulary for the same thing (`tag`: `measured` / `assumed` / `interview` /
`gap`); the reference migration maps it to the package vocabulary.

### Gates

| NTS | Reference |
|---|---|
| `gateConfig` | `contract/search-gate.json` (`kind: "ops-search-gate"`, `version: 1`), which also carries search budgets |
| `gateResult` | `result.gate` of the search operation — same member names |
| `optionStatus` | `result.final[].status` — same five tokens |
| `option.effect` (provenanced number) | flat members `diff`, `ciLo`, `ciHi` on the row |
| `priorGateResult` | gate object of the priors operations; `class` ↔ `industry`, `syntheticUsed` ↔ `synthetic_used` |
| `twinGateResult` | `result.gate` of the twin operation — same member names |

### VOI report

| NTS | Reference (`$defs/voi`) |
|---|---|
| `replications` | `R` |
| `items[].rangeBasis: declared` | `mark` |
| `items[].basis` | `tag`: `measured` / `interview` / `assumed` / `gap` / `null` |
| `decision`, `measureFirst`, `joint`, `stop`, `excluded`, `sample` | same names |
| — | `alternatives[]`, `spreadOrder`, `grid`, `edges`, `interiorSwitch`, `text` — additional reference members |

### Forecast record and track record

| NTS | Reference (`$defs/forecastRecord`, `$defs/forecastCheck`) |
|---|---|
| `kind` (any, constant per registry) | `kind: "ops-forecast"` |
| `metric` (opaque id) | constrained pattern: `<wait\|response>><threshold><unit>@<steps>` or a preset |
| `population[]` | derived from `steps` / `journalSteps` |
| `value`, `lo`, `hi` | same; always proportions in 0…1 |
| `level` | — (always 0.95) |
| `pred`, `recordedAt`, `horizonDays`, `checkAfter`, `model`, `run`, `registeredAt`, `retro`, `seq`, `prev`, `hash` | same names |
| — | `thresholdH`, `measure`, `perRep`, `steps`, `journalSteps`, `modelUnit`, `thresholdModel` — metric-specific members |
| check `observed`, `observations` | `measured.share`, `measured.counted` |
| `trackRecord.*` | same names; no `brier` |

### LLM plan

| NTS | Reference (`logic/ask-plan.ts`, plan format constant) |
|---|---|
| `steps[].cmd`, `args`, `flags{value, from}`, `questions`, `refuse` | same |
| `from.kind`: `utterance` / `model` / `output` | same |
