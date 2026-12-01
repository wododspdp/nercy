# Nercy Trust Spec (NTS) v0.1

**Status:** Draft 0.1 — extracted from a working implementation, not yet reviewed by a second implementer.
**Audience:** authors of systems that compute numbers and recommendations about business processes
(simulators, planners, analytics engines, AI agents) and the people who must decide whether to believe them.

## 1. Purpose

A system that outputs "average wait will drop to 12 minutes — hire a second operator" asks the reader for trust.
NTS defines what such a system has to put **in its machine-readable output** so that the trust can be checked
instead of granted:

1. every number says how uncertain it is and what it rests on;
2. the word "recommend" is earned by passing explicit, published gates — otherwise the output is a "hypothesis";
3. forecasts are registered before the fact in a tamper-evident log and scored against what happened;
4. a language model may talk about numbers but is never their source.

NTS is language-independent. It specifies JSON document shapes, vocabularies, and checkable rules. It does not
specify how to simulate, optimize, or estimate — only how to disclose what was done and how much it can be relied on.

## 2. Scope

In scope:

| Part | Document | Subject |
|---|---|---|
| 1 | [01-provenance.md](01-provenance.md) | The provenanced number: value, interval, basis, source; legitimate points; the guard |
| 2 | [02-model-package.md](02-model-package.md) | The model package: inputs with marks, evidence, assumptions, hashes, migrations |
| 3 | [03-output-envelope.md](03-output-envelope.md) | The output envelope; refusal with a reason as a first-class result |
| 4 | [04-recommendation-gates.md](04-recommendation-gates.md) | When a system MAY say "recommend"; prior gate; twin gate |
| 5 | [05-value-of-information.md](05-value-of-information.md) | What to measure first, how much, when to stop |
| 6 | [06-forecast-registry.md](06-forecast-registry.md) | Append-only hash-chained forecast registry and scoring |
| 7 | [07-llm-boundary.md](07-llm-boundary.md) | The LLM is not a source of numbers; the number validator |
| — | [schemas/](schemas/README.md) | Normalized JSON Schemas (draft 2020-12) and their mapping to the reference implementation |
| — | [examples/](examples/) | Valid and invalid sample documents |
| — | [conformance.md](conformance.md) | Checklist; how the reference implementation meets each item; honest gaps |

Out of scope: the semantics of the process model itself (queues, resources, routing), statistical methods
beyond what must be disclosed, user interfaces, transport, authentication, and the correctness of any particular engine.
NTS makes a claim *checkable*; it does not make it *true*.

## 3. Conventions

The key words **MUST**, **MUST NOT**, **REQUIRED**, **SHALL**, **SHALL NOT**, **SHOULD**, **SHOULD NOT**,
**RECOMMENDED**, **MAY**, and **OPTIONAL** are to be interpreted as described in RFC 2119 and RFC 8174 when, and only
when, they appear in all capitals.

Terms:

- **Producer** — the system that emits NTS documents. **Consumer** — whoever reads them (a person, a UI, another system, an auditor).
- **Envelope** — the single JSON document a producer emits per operation (Part 3).
- **Input** — a number of the model (a parameter). **Output number** — a numeric leaf of an envelope's `result`.
- **Measured** — an input whose basis is `measured` or `log`. Nothing else counts as measured anywhere in NTS.
- **Holdout** — a part of the observed data, cut by time, that was not used to build or fit the model.
- **Refusal** — a deliberate "I will not compute this, because …" (Part 3). A refusal is a result, not a failure.

Rules are numbered `NTS-<part>-<n>` and are referenced from [conformance.md](conformance.md).

Each part ends with **Implementation status** notes. They describe, without softening, where the reference
implementation (Nercy) falls short of the rule as written. A conforming producer MUST publish the same kind of statement
(see §4.4).

## 4. Conformance levels

Levels are cumulative. A producer claims a level per operation set ("all operations", or a named list).

### 4.1 Level 1 — Provenance of numbers

The producer:

- emits every machine-readable output in the envelope of Part 3;
- satisfies Part 1: no output number without an interval or an explicit reason for a point, and a basis;
- accepts and emits inputs with marks as in Part 2 (or documents an equivalent mapping);
- runs a provenance guard (Part 1, §6–§7) over every operation as part of its release process and publishes its exemption registry.

**Level 1 (strict)** additionally requires zero `gap` rows in the exemption registry. A producer with `gap` rows
claims "Level 1 with N declared gaps" and MUST state N.

### 4.2 Level 2 — Recommendation gates

Level 1, plus:

- recommendations are gated as in Part 4 (backtest on a holdout **and** influence-weighted share of measured inputs);
- outputs that fail a gate are labelled `hypothesis` / `on-assumption` and human-readable text does not use recommendation wording;
- priors from other cases obey the prior gate; drift claims obey the twin gate;
- a value-of-information report (Part 5) is available for decisions between alternatives;
- if a language model is in the loop, Part 7 holds.

### 4.3 Level 3 — Forecast accountability

Level 2, plus:

- forecasts are registered before the fact in a hash-chained append-only registry (Part 6);
- the producer publishes a track record computed by the rules of Part 6, including the registry head;
- the producer states its own acceptance criterion and whether it is currently met. "Not yet — n forecasts scored out of the required m" is a conforming answer; silence is not.

### 4.4 Conformance statement

A producer claiming any level MUST publish a statement containing: NTS version; level; operations covered; the
exemption registry (or its location); the number of `gap` rows; gate thresholds in force; every rule it meets only
partially, with a description. The statement of the reference implementation is [conformance.md](conformance.md).

## 5. Versioning and migrations

- NTS-0-1. The specification is versioned with Semantic Versioning 2.0.0. While the major version is 0, minor versions MAY break compatibility; each such break MUST be listed in a changelog with a migration note.
- NTS-0-2. Schemas carry the version in their `$id` (`…/trust-spec/<major>.<minor>/…`). Patch releases MUST NOT change what validates.
- NTS-0-3. From 1.0.0 on: adding OPTIONAL members or enum values that consumers may ignore is a minor change; removing or renaming members, tightening validation, or changing the meaning of a member or of a gate is a major change.
- NTS-0-4. A format that persists (model package, forecast registry, exemption registry) MUST change only together with a migration: documents of the previous version are converted automatically, and the conversion is recorded in the document (`manifest.migratedFrom`, Part 2). A migration MUST be lossless for the numbers of the model: results computed from the migrated document equal results computed from the original.
- NTS-0-5. A consumer MUST reject a persisted document whose major version it does not know, with a reason; it MUST NOT guess.
- NTS-0-6. A forecast registry is never migrated in place: rewriting records breaks the chain (Part 6). A new record version is introduced by appending records with a higher `v`; verifiers keep the ability to verify older records.
- NTS-0-7. Gate thresholds are configuration, not part of the specification version, but NTS fixes their floors (Part 4). Changing a floor is a major change.

## 6. Licensing — TBD (owner decision required)

Recommended, not yet decided:

| Asset | Recommended license | Why |
|---|---|---|
| Specification text (`*.md`) | CC BY 4.0 | Anyone may implement, quote, translate, and adapt with attribution |
| JSON Schemas and examples (`schemas/`, `examples/`) | Apache-2.0 | Permissive for inclusion in software; explicit patent grant |
| The name "Nercy Trust Spec" and any conformance mark | Reserved; usage policy to be written | So that "NTS Level 2" keeps meaning what this document says |

**TBD-1:** confirm the two licenses. **TBD-2:** confirm the canonical base URI for schema `$id`s (the drafts use
`https://github.com/wododspdp/nercy/trust-spec/0.1/` as an identifier; it does not need to resolve). **TBD-3:** decide who may issue
changes (single maintainer vs. open change process) before a second implementer is invited.

## 7. Open issues in 0.1

1. The canonical serialization used for registry hashing preserves member order (Part 6, NTS-6-4). Moving to RFC 8785 (sorted keys) would be cleaner but breaks existing chains; deferred.
2. Sibling-interval forms (Part 1, §5) are recognised by member-name convention. They carry an interval but no explicit basis; the canonical object form does. A later version is expected to deprecate the conventions.
3. Numbers inside human-readable strings are outside the guard (Part 1, NTS-1-17).
4. The forecast scoring rules were developed on proportion-type metrics (values in 0…1); constants such as the "uninformative interval" width need generalising for unbounded quantities (Part 6, §7).
5. No test vectors yet beyond the examples in `examples/`; a conformance test suite is future work.
