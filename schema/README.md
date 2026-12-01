# Schema

What an adapter writes and what a run record may contain.

| File | What |
|---|---|
| `nercy-schema.schema.json` | the common schema v2: automations, performers, accounts, recipients, events — every record with evidence |
| `adapter-manifest.schema.json` | the adapter contract: source, adapter version, period, what was read and **what was not** (it becomes a blind zone), volume, masking, the flow of the business |
| `connect.schema.json` | `connect.json`: which sources a workspace has and through which adapter |
| `automation-map.schema.json`, `manual-map.schema.json` | v1 input formats, still accepted and normalised into the common schema |
| `signal-card.schema.json`, `signals.schema.json` | a card and a run of `ops signals` |
| `knowledge-card.schema.json` | knowledge written out of a head, checked by a second person doing the work by it |
| `run-record.schema.json` | an anonymized record of one run on one business, for `evidence/runs/` |

An adapter for your own stack is written by your agent against `nercy-schema` and `adapter-manifest`; `ops connect` checks it (schema, a complete manifest, evidence on every record, no key-like strings, no names or phones in code fields, the same bytes on a repeat run). A source that fails does not reach `ops signals`. Examples: `adapters/amocrm/`, `adapters/inventory/` (synthetic fixtures only).

The contracts of the frozen simulation commands stay in `contract/`.
