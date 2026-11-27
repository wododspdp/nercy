# NTS Part 2 — Model package

Schema: [schemas/model-package.schema.json](schemas/model-package.schema.json),
[schemas/parameter-mark.schema.json](schemas/parameter-mark.schema.json).

## 1. What it is

The model package is the strict machine input of an engine: a process model **plus the provenance of every number in
it**. An agent, an importer, or a human assembles the package; the engine validates it and computes. NTS standardizes
the trust layer of the package — marks, evidence, assumptions, hashes, versions. The process model itself (`model`) is
opaque to NTS.

## 2. Structure

```json
{
  "kind": "nts/model-package",
  "contractVersion": "1.0.0",
  "manifest":   { "packageId": "…", "createdAt": "…", "hashes": { "model": "sha256:…", "parameters": "sha256:…" } },
  "model":      { "timeUnit": "minute", "…": "process model, engine-specific" },
  "parameters": { "<path of a model number>": { "value": …, "basis": …, "status": …, "confidence": … } },
  "assumptions": [ { "id": "a1", "text": "…", "paths": ["…"], "origin": "human" } ],
  "evidence":   [ { "id": "e1", "kind": "log", "title": "…", "date": "2026-10-01", "hash": "sha256:…" } ],
  "eventLog":   { "format": "ocel-2.0", "ref": "events.json", "events": 18234, "quality": { "origin": "recorded" } }
}
```

- NTS-2-1. REQUIRED members: `kind`, `contractVersion`, `manifest`, `model`, `parameters`, `assumptions`. `assumptions` MAY be empty but MUST be present: "no assumptions" is a statement the author makes, not a default.
- NTS-2-2. `model` MUST declare its time unit. A producer MUST refuse (Part 3) to convert between model time and wall-clock time when the unit is not recorded, or MUST warn that a unit was assumed and name it.
- NTS-2-3. Every numeric input of `model` MUST be addressable by a stable, human-readable **path** string (for example `source.lambda`, `S1.serviceMean`, `S1.to.S2`). Paths are the keys of `parameters`, and the same paths are used in gate results (Part 4), VOI reports (Part 5), and exemption registries.
- NTS-2-4. If two model elements cannot be told apart by a path (for example two edges between the same pair of nodes), that number cannot be marked; the producer MUST say why rather than attach the mark to an arbitrary one.

## 3. Parameter marks

A mark describes one input. It is description, not physics: changing a mark MUST NOT change computed results.

- NTS-2-5. REQUIRED members: `value`, `basis`, `status`, `confidence`.
  - `value` — `{"kind":"point","value":x}`, `{"kind":"range","min":a,"likely":x,"max":b}` (at least one of `min`/`max`), `{"kind":"dist","shape":…,"mean":…,"cv":…}`, or `null`.
  - `basis` — one of `measured`, `log`, `stated`, `assumed`, `prior`, `default` (Part 1, §3). `statedAs` MAY refine `stated`: `interview`, `document`, `expert`, `vendor_promise`.
  - `status` — `confirmed`, `conflict`, `gap`, `assumed`. Status is independent of basis: a `stated` number can be `confirmed`; two sources can be in `conflict`.
  - `confidence` — `draft`, `confirmed`, `decided` (§4).
- NTS-2-6. Gap rule: `value` is `null` **if and only if** `status` is `gap`; a gap has `confidence: draft`. A gap SHOULD carry `question` (what to ask) and `askWhom` (a role). A number that stands in the model only so that it computes, and that nobody named, is a gap — it MUST NOT be presented as an assumption somebody made.
- NTS-2-7. Consistency rule: when `value` is a point or a range, the number in `model` at that path MUST equal `value.value` / `value.likely`. A mismatch is an **error**: the package says two different things.
- NTS-2-8. An input without a mark MUST be reported by the validator with the input's path. In 0.1 this MAY be a warning; such an input is treated as `basis: default` for every gate.
- NTS-2-9. `sources[]` — structured sources: `kind` (`observation`, `interview`, `document`, `system`, `analytics`, `log`), `note`, `role`, `date`. A hand-entered source MUST name a role or a note ("who / where from"); an empty source confirms nothing and MUST be rejected. Source kind `log` MUST be written only by a log import, never by hand.
- NTS-2-10. `measuredAtValue`, `sampleSize`, `date`, `evidence[]` (ids into the package's `evidence` list) SHOULD be filled for `measured` and `log`. Staleness: Part 1, NTS-1-18.
- NTS-2-11. `trail[]` — when an automated step (a variant, a calibration, an optimization lever) changes a number, it MUST append `{step, note, from, to, was}` where `was` is the mark before the step. A number changed by fitting is no longer "measured as entered"; the trail keeps that visible.
- NTS-2-12. A mark with `basis: prior` or `rangeBasis: prior` MUST carry `prior` `{class, cases, coverage?, synthetic?}` and MUST NOT identify the cases it was built from (Part 4, NTS-4-19).

## 4. Confidence

- NTS-2-13. `decided` is set only by a human, explicitly. It applies to the number it was set on; after the number is edited it no longer applies.
- NTS-2-14. `confirmed` is derived, never typed in: the input has a `log` source that still applies, **or** at least two sources of different kinds that are not attributed to the same role (role comparison ignores case and surrounding whitespace). Two notes from one person are one source.
- NTS-2-15. Everything else is `draft`. A gap is always `draft`, whatever sources are listed.

## 5. Evidence, assumptions, hashes

- NTS-2-16. `evidence[]` entries have a stable `id`, a `kind`, and SHOULD carry a `sha256:` hash of the underlying file. Marks reference evidence by id; a reference to a missing id is an error.
- NTS-2-17. `assumptions[]` hold modelling assumptions that are not a single number ("the queue before the shift is normal"). Each has `id`, `text`, optionally the `paths` it concerns, and `origin` (`human`, `agent`, `log-import`, `migration`).
- NTS-2-18. `manifest.hashes` holds content hashes of `model`, `parameters`, and (if present) the event log. A validator MUST recompute them and report a mismatch ("part edited after assembly"). The hash algorithm is named in the value (`sha256:…`); `sha256` MUST be supported. The serialization hashed MUST be documented by the producer.
- NTS-2-19. `eventLog.quality.origin` distinguishes `recorded` from `reconstructed` timestamps. Numbers estimated from reconstructed events MUST NOT be marked `log`.
- NTS-2-20. `manifest.anonymized` states whether personal data has been removed. Marks and sources carry roles, not names (NTS-1-5), independently of this flag.

## 6. Validation

A package is checked in two layers, both reported through the envelope (Part 3):

1. **Shape** — JSON Schema. Catches missing members, wrong types, forbidden combinations (gap with a value, value `null` without gap).
2. **Meaning** — a linter with stable codes. At minimum:

| Check | Level |
|---|---|
| Input without a mark (NTS-2-8) | warn |
| Gap (NTS-2-6) | warn, with the question |
| Number in `model` ≠ number in its mark (NTS-2-7) | error |
| Manifest hash ≠ content (NTS-2-18) | warn |
| Money or wall-clock conversion requested but time unit unknown (NTS-2-2) | error / refusal |

- NTS-2-21. A validator MUST report **all** findings it can, not only the first, each with a code, a path, a text, and SHOULD give a hint.

## 7. Versions and migrations

- NTS-2-22. `contractVersion` is semver. An engine MUST reject a package whose major version it does not implement (README, NTS-0-5).
- NTS-2-23. The contract changes only with a migration. A migrated package MUST record `manifest.migratedFrom` `{kind, version, migratedAt?, notes?}`.
- NTS-2-24. **Lossless.** Migration forward and back MUST return the same model (deep equality and equal model hash), so results of existing models do not change.
- NTS-2-25. **Honest meaning.** The live members of a migrated mark (`basis`, `status`, `confidence`, `sources`) MUST state what is true *now*, not what the old file literally said: a number edited after its measurement migrates as `assumed`, without the evidence about the previous value. The raw legacy mark MAY be kept in a clearly separate service member for the round trip; consumers MUST NOT read meaning from it.
- NTS-2-26. Migration MUST be deterministic: timestamps and identifiers are supplied by the caller, not generated inside.

## 8. Implementation status (Nercy)

- **Structure, gap rule, consistency rule, hashes, linter codes, migrations: implemented** (`contract/package.schema.json`, linter, migration with a round-trip test).
- **Vocabulary differs — mapping required.** The reference package uses `kind: "ops-architect/model-package"`, the mark member is called `source` with values `measurement`, `log`, `interview`, `document`, `expert`, `assumed`, `vendor_promise`, `unset`, `reconstructed`; NTS normalizes these to `basis` (+ `statedAs`). Table in [schemas/README.md](schemas/README.md). The reference implementation does not yet read or write the normalized names.
- **NTS-2-8: partial by design.** A missing mark is a warning, not an error; a package with unmarked inputs still computes. Gates treat such inputs as not measured.
- **NTS-2-12 (`prior` object): partial.** A prior applied to an input is stored as an `assumed` mark with a range and a source note that starts with a fixed prefix and states class and number of cases; consumers recognise it by that prefix. There is no structured `prior` member and no `rangeBasis` member in the package (range basis appears only in VOI and risk outputs, as `mark` / `default` / `prior`).
- **NTS-2-18: partial.** Engine-side hashes use a non-cryptographic 64-bit hash of a canonical JSON form (`fnv64:`); `sha256:` is used for external files. A stale hash is a warning.
- **NTS-2-16: partial.** Evidence entries and references validate by shape; several members intended for a future evidence collector (multiple statements per parameter, conflict resolution, expiry) are reserved in the schema and not read by the engine.
