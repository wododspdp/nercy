# Dictionary of contract 1.0.0 entities

Shared by the engine and every tool that builds packages: do not invent your own. The field name in the schema is given in brackets.

## Package
- **Model package** (`kind: ops-architect/model-package`) — the model + parameter labels + a journal (optional) + evidence + assumptions + a manifest.
- **Manifest** (`manifest`) — id, date, generator, engine version, hashes of the parts (`sha256:`), what it was migrated from, the data period (`period`, before/after cut), whether it is anonymized (`anonymized`).

## Model (`model`)
- **Time unit** (`timeUnit`: minute / hour / day) — required; money depends on it.
- **Source** (`source`) — the flow of requests: rate `lambda`, spread `cv`, shape, route, patience, request types (`classes`).
- **Step** (`stations[]`) — service time (`serviceMean`, `serviceCv`, shape), the number of performers (`servers`) or a shared pool (`staffedBy: pool`), exits (`out`).
  - **AI agent on a step** (`agent`) — replacement (`replace`: time ÷ speed) or assistance (`assist`: the agent takes subtasks); price per call, rework share, escalation share and the human step it escalates to.
  - **Subtask** (`subtasks[]`) — a share of the step's time (Σ = 1), its kind, who can do it (human / agent / either), `fit` — the share of cases the agent handles.
  - **Agent fit** (`agentFit`) — kind of input, cost of an error, whether rules exist, bypass share (`bypassShare` acts in assist mode; the rest is reserved), physical work (`physical`: `true` — delivering, carrying, assembling by hand, a software agent cannot do it, `ops agent-fit` gives the class "physical step" and never "agent candidate"; `false` — information work; absent — unknown, and `ops agent-fit` does not call the step a candidate until `physical` or `inputKind` is set). Not physics.
- **Edge** (`edge`) — where to (`to`, `SINK` = exit), share (`prob`), repeats, shares by type and tag.
- **Performer** (`resources[]`) — skills with speeds; type `human` / `agent` (reserved); an agent has an `agent` block with a version.
- **Department** (`departments[]`) — an organisational unit of the process; the list is set by the user: `id`, `title`; a step's department is `stations[].department`, a person's home department `resources[].department`. Not physics. Not to be confused with the direction `business[].branch` (a domain of the business map).
- **Role income** (`departments[].income`, `resources[].income`) — monthly salary `base`, role bonus `roleBonusPct` (percent), piece-rate part `piece[]` per action on a step. **Source role** (`drawnFrom`) — the department people are taken from for the role. Not physics: report, explain and linter only.
- **Fork / join / transit** (`forks`, `joins`, `transits`) — parallel branches, their join, travel time (batches, trips).
- **Money** (`costs`), **levers** (`levers`), **calibration targets** (`calibration`), **optimization** (`optimize`), **claims** (`claims`).

## Parameter label (`parameters[path]`)
The path is the same as in the constructor file: `source.lambda`, `S1.serviceMean`, `S1.to.S2`. The path is the stable id of the parameter.
- **Value** (`value`): always an object, never a bare number — a point `{"kind": "point", "value": x}` / "min–likely–max" `{"kind": "range", "min": a, "likely": b, "max": c}` (one of `min`/`max` may be left out) / a distribution `{"kind": "dist", "shape": …, "mean": m, "cv": c}`; `null` only for a gap. The point value (or `likely`) must equal the number in `model` (`L013_PARAM_MISMATCH`). Example: [contract/examples/valid/labelled-numbers.json](examples/valid/labelled-numbers.json).
- **Source** (`source`): measurement (`measurement`), log (`log`), interview, document, expert estimate (`expert`), assumed (`assumed`), vendor promise (`vendor_promise`, needs `vendor`), reconstructed (`reconstructed`), unset (`unset`). This is the main kind of the label; it has no `system` and no `observation`. The detailed kinds are in **sources** (`sources[]`: `{kind, note?, role?, date?}`, `kind` one of `observation`, `system`, `log`, `document`, `interview`, `analytics`), and they map to `source` as `system` → `log`, `observation` → `measurement`, `analytics` → `expert`, the rest by the same name.
- **Status** (`status`): confirmed (`confirmed`) / conflict (`conflict` — needs `statements` or `resolution`) / gap (`gap` — value `null`, a `question` and whom to ask, `askWhom`) / assumed (`assumed`).
- **Confidence** (`confidence`): draft / confirmed / decided.
- **Claim type** (`claimType`): said (`said`) / seen in data (`seen_in_data`) / measured (`measured`) / document (`document`). **Sample size** (`sampleSize`).
- **Date** (`date`), **expiry** (`expiresAt`), **agent version** (`agentVersion` — requires `date` and `expiresAt`).
- **Evidence** (`evidence[]` — ids from the package's `evidence`), **confirmed by** (`confirmedBy`).
- **Composite block** (`blocks[]`) — a node built from engine primitives without code: `{id, version, entry, nodes: station[]}`; node edges go to nodes of the block, `SINK` or `@exit`. A use — `model.blockUses[]`: `{id, block, version, out}`; the use is referenced like a step. Before checks and runs a block is expanded: node → step `use/node` (at the end of `stations`), an edge to `@exit` with share p → the use's exits with shares p·q, references to the use → `use/entry`. Labels are ordinary paths `use/node.serviceMean`. Codes: `L018_BLOCK_UNKNOWN` (no such block/version), `L019_BLOCK_BROKEN` (entry, edges, @exit, duplicates, Σ of exits), `L020_BLOCK_ID_CLASH` (name taken). A 0.x constructor file knows no blocks — it receives the expanded model.
- **Trail** (`trail[]`) — the steps of a chain that changed a number: `step` (`variant` / `calibration` / `lever`), `note` (what was done), `from` → `to`, `was` — the label BEFORE the step (kind, sources, range, "decided"). A changed number is "assumed", without "decided" and without the old number's sources (they are in `was`); untouched numbers are not changed by a step.
- **Statements** (`statements[]`, reserved) — several versions of a number: formally / in practice; **resolution** (`resolution`) — who, why.

## Other
- **Journal** (`eventLog`) — OCEL 2.0 by reference or inline; quality: recorded / reconstructed.
- **Evidence** (`evidence[]`) — id from the collecting tool, kind, date, hash. The raw material stays in that tool.
- **Assumption** (`assumptions[]`) — text, which paths it concerns, who introduced it (log import / migration / person / agent).
- **Informal path** (`informalPaths[]`, reserved) — how people work around the process, and the decision: formalize / cut off / accept the risk / not decided yet (`undecided` — the founder has not chosen; `ops validate` warns `L044_INFORMAL_UNDECIDED`, `ops next` asks).
- **Report** (`report.solutionSeller`, reserved) — who sells the solution and how they relate to the model's author.
- **View** (`view`) — layout and the "People" layer; not part of the model hash.
