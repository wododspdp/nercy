# Agent interface

The interface an AI agent uses to work for a founder: the workspace, the three loop commands (`ops start`, `ops next`,
`ops view`) and the MCP tools that mirror them. The playbook (what to ask, in which order, how to talk to the founder)
is [AGENTS.md](../../AGENTS.md); this page is the reference for shapes and paths.

Roles: the **agent** is the user of the tool; the **founder** is the beneficiary and never needs the CLI. The visual
UI (`ops view`) is for the moment the founder loses the thread.

## Paths

- Run every command from the root of the repository clone: `pnpm ops <command> …` (`pnpm -s ops …` when you read the
  JSON envelope from stdout).
- Relative paths given to a command, and the paths printed in its hints, are relative to the repository root, the
  directory `pnpm` runs `ops` in.
- The workspace holds the founder's notes and exports, so it lives **outside** the clone: `pnpm ops start ../acme-ops`
  or an absolute path. A bare name (`acme-ops`) would create it inside the repository.
- Inside the workspace, `nercy.json` names the model file relative to the workspace.

## Workspace

Created by `ops start <dir>`:

```
<dir>/
  nercy.json     {"nercyWorkspace": 1, "model": "model.json", "createdAt": "<ISO time>"}
  model.json     model package (contract/package.schema.json): starts minimal and valid, every number a gap
  sources.md     where each number came from, in the founder's words (the agent appends)
  journal.md     dated log: what the agent asked, what changed, what the picture said
  data/          exports and logs the founder drops in (csv / xlsx / json)
  out/           command outputs (ops next writes out/next.json here)
```

`ops start` never overwrites: if `nercy.json`, `model.json`, `sources.md` or `journal.md` already exists in `<dir>`,
it refuses (`E_WORKSPACE_EXISTS`, exit 1) and writes nothing. An empty directory, or one holding only the founder's
own files, is fine. `nercy.json` is written last, so its presence means the workspace is complete.

A command that takes a workspace accepts a directory with `nercy.json`, any directory with `model.json` (read only,
nothing written into it), or a model file directly.

## Commands

```
ops start <dir> [--title "…"] [--json]
ops next  <model.json | workspace-dir> [--json] [--log <events.csv>] [--voi] [--exception <class>] [--out f]
          [--R n] [--seed n] [--warmup t] [--horizon t]
ops view  <model.json | workspace-dir> [--port N] [--no-open]
ops control pack|seal|score|verdict …   (control cases, see below)
ops connect <dir> [--json]                                   (v5, see below)
ops scan    --in <automation_map.json | folder> [--out map.json] [--json]
ops signals [--scan <map|folder>] [--trace <manual_map.json>] [--intake <evidence.json>]… [--params p.json] [--top 10] [--out <dir>] [--json]
ops rescan  --before <signals.json> --after <signals.json> [--out f] [--json]
ops answers --signals <signals.json> --form <answers.csv|json> [--rescan <rescan.json>] [--top 10] [--out <dir>] [--json]
```

Every command returns the envelope `{status, code, meta, errors[], warnings[], result}`
(`contract/output.schema.json`). Exit codes: `0` ok, `1` input rejected or refused, `2` bad arguments or unreadable
file, `3` result not written. The human-readable text is Russian by default; `--lang en` (or `NERCY_LANG=en`) gives English
text for start, next, view, import, discover, apply-fit, backtest, readiness --voi, migrate, draft, intake and judge so far (nested calls inherit it). Codes, fields and numbers do not depend on the language; read the JSON.

### `ops start`

Creates the workspace above. `result`: `dir`, `model`, `files[]`, `dirs[]` and `next` (the `ops next` command to run
on it). The starter model is one arrival → one step `STEP1` → exit; its numbers are engine placeholders, each labelled
`status: "gap"` with the `question` to ask and `askWhom`, so nothing downstream treats them as facts.

### `ops next`

The single "where are we" report. It runs the existing commands (validate, readiness, agent-fit, explain; with
`--voi` also readiness `--voi`; with `--log` also the backtest) and builds the report from their outputs only; it adds
no numbers of its own. `result` (`$defs/next` in `contract/output.schema.json`):

| Field | What it holds |
|---|---|
| `completeness` | `{score 0–100, parts[], formula}`; parts `boundaries`, `flow`, `numbers`, `exceptions`, `validation`, each with `score`, `weight` and `why` |
| `sticksOut` | up to five findings (`bottleneck`, `queue-moves`, `exception-cost`, `overproduction`, `formalize-first`, `other`), each with its numbers in the form `{value, ci \| point, unit, source}`; findings on assumed numbers carry `hypothesis: true` |
| `missing` | ranked by value of information when `--voi` ran; each item has `howToGet` (`ask` / `export` / `measure` / `observe`), `askFounder` when it is a question, and `unlocks` (claim ids) |
| `locked` | claims that cannot be made yet, `{claimId, claim, needs[]}` |
| `quests` | the next 1–3 actions, `{title, steps[], command?}` |
| `gaps` | the package's parameter labels passed through (`path, status, source, confidence, question?, askWhom?`) |
| `backtest` | only with `--log`: the check against the past as `ops backtest` gives it, `{log, verdict, matched, total, tolPct, rows[], notes}` or `{log, refused}`; each row is one metric with log value, model interval and `match`. The text mode lists every row with ✓/✗ |
| `inputs` | which underlying command ran or refused; a refusal is a `W_NEXT_INPUT` warning, not a crash |

In a workspace the envelope is also written to `<dir>/out/next.json`, which `ops view` reads. The completeness formula,
the ranking rules and the claim ids are in [next.md](next.md); recorded runs are in [examples/](examples/).

### `ops view`

Starts the local UI on `127.0.0.1` (default port 5180) in **picture mode** and opens the browser (`--no-open` to only
print the URL). It shows the process map with each step coloured by evidence (measured / assumed / gap), the
bottleneck and what sticks out, the source of a number on click, and a side panel with completeness and quests taken
from `out/next.json` (run `ops next` first). It is read-only: the page reads the workspace through GET endpoints and
never writes to it; it can open only text files inside the workspace.

### `ops intake` — evidence of informal functions

Most informal functions of employees are known only from interviews and work chats, not from documents. `ops intake`
collects that evidence deterministically (no LLM); you, or a person, then name the functions from the package. Keep the
inputs and outputs in the workspace (`data/`, `out/`): they hold the founder's people and messages.

```
ops intake interview-script --roles <roles.json|csv> [--md script.md] [--form answers.csv] [--title "…"] [--date …] [--out f]
ops intake interviews <answers.csv> [--out evidence.json]
ops intake chat <result.json> [--roles <roles.json|csv>] [--out evidence.json] [--work-hours 9-18] [--work-days 1-5]
                [--dict dict.json] [--money-words words.txt] [--quotes] [--max-refs n] [--hub-share p] [--hub-top k]
                [--tags t1,t2] [--min-msgs 20]
```

`--hours` / `--days` are the old names of `--work-hours` / `--work-days` and still work; give one spelling, not both.

**Roles file** (shared by `interview-script` and `chat`). JSON `{"roles": [{"role": "desk", "title": "Front desk",
"people": [{"code": "A1", "chat": ["user101", "Ann Lee"]}, "A2"]}]}`, or CSV with columns `role` (required), `title`,
`person_code`, `chat` (identifiers separated by `|`), one row per person. A code is letters, digits, `_ . -` without
spaces, unique; `chat` lists the person's Telegram `from_id` and/or display name. Names live only in this file.

**`interview-script`**: a short interview per role (questions `Q1`–`Q7`: what you do beyond the procedure; what breaks
if you are away a week; who notices and how soon; where it shows in records; the last concrete case with a date; who
else does it; how often and how long) and an empty answer form with columns
`role,person_code,question_id,answer,case_date,evidence_ref` (one row per person × question). `result`: `questions[]`,
`roles[]`, `formRows`, `markdown`, `form`; `--md` / `--form` write them as files.

**`interviews`**: the filled form → claims. Level: `record` when `evidence_ref` (several refs separated by `|`) holds
at least one reference to a primary record: a message `msg:<id>`, a link (`https://…`, `www.…`, `t.me/…`) or a file /
journal and a line (`journal.csv:45`, `log:12-14`); a reference of another kind ("seen in the shift chat") gives `case`
with a note (warning `E_INTAKE_WEAK_REF` with the count); without a reference, `case` when `case_date` is a real date
(`YYYY-MM-DD` or `DD.MM.YYYY`), else `said`. An optional column `source` (`self` | `secondary`) says whether the
carrier answered: `secondary` (an answer about someone else's work) lowers the claim to `said` with a note, whatever
its date or reference (`E_INTAKE_SECONDARY`); any other value is treated as `secondary` (`E_INTAKE_SOURCE`). The item
then has `answerSource`. A `said` claim has
`decisionGrade: false` and a note: no decision is made on it (warning `E_INTAKE_SAID` with the count). Rows with an
empty answer count as unanswered; a row without role / person_code / question_id, or with a name instead of a code, is
skipped (`E_INTAKE_ROW`); an unreadable date is a warning (`E_INTAKE_DATE`) and the claim counts as undated. The
answers go into `evidence.json` as written, names and phone numbers included (warning `W_INTAKE_VERBATIM`).

**`chat`**: a Telegram Desktop export of one chat (chat → Export chat history → JSON → `result.json`). Per participant:

| Signal | `value` | Rule |
|---|---|---|
| `S_MESSAGES` | messages | every message with a sender (service messages are skipped) |
| `S_OFF_HOURS` | messages outside working hours, `share` of all | outside `start ≤ hour < end` (`--hours`, default 9-18; `22-6` wraps midnight, and the hours after midnight belong to the day the shift started) or not on `--days` (ISO 1 = Monday, default 1-5); the export's local time. When `--work-days` is not given and more than 30 % of the dated messages fall on days off, `W_INTAKE_HOURS_DEFAULT`: the default hours do not fit the chat (a business that works 7 days), and everyone would look "off-hours"; set `--work-days` / `--work-hours` |
| `S_PHOTOS` / `S_FILES` | photos / other media and files | `photo`; `file` or `media_type` (stickers and animations excluded) |
| `S_REPLIES_TO` / `S_REPLIED_BY` | replies sent / received, `partners[]` | `reply_to_message_id` to another participant's message in the export; self-replies and replies to messages outside the export are not edges; in a forum group a "reply" to the topic-creation message is the topic, not a reply |
| `S_HUB` | distinct people who reply to them, `share`, `received`, `repliesTotal`, `rank`, `by` | at least 2 different people reply to them, and either those replies are ≥ max(`--hub-share` (0.4), 2 / people in the reply network) of all replies (`by: "share"`) or they are in the top `--hub-top` (2; 0 turns it off; ties share a place) by replies received (`by: "top"`); the statement gives the absolute numbers ("3 of 9") |
| `S_ADDRESSED` | "addressed": replies received + @-mentions received; `share` of all replies + mentions, `received`, `mentioned`, `distinct` (people who address them), `rank` | the measure "who people turn to". `S_HUB` is kept as it was (replies received only) |
| `S_ANSWERS_OTHERS` | "answers others": replies sent to other people's messages; `share` of all replies, `distinct` (people answered), `repliesTotal`, `rank`, `partners[]` | the measure "who answers". Same edges as `S_REPLIES_TO`, with the share, the place and the number of different addressees |
| `S_EXPERT` | the expert node: different people answered, `sent`, `share`, `repliesTotal`, `rank`, `by` | answers at least 2 different people, and either is in the top `--hub-top` by replies sent among such people (`by: "top"`) or sends ≥ the hub threshold share of all replies (`by: "share"`). A person who mostly asks gets `S_HUB` (others reply to them), not `S_EXPERT` |
| `S_COMMITMENT` / `S_ASSIGNMENT` / `S_MONEY` | matching messages; for `S_ASSIGNMENT` and `S_MONEY` also `share` (of the person's own messages), `rank` by that share (1 = highest, ties share a place) and `rankTotal` among people with at least `--min-msgs` (20) messages; with fewer messages `ranked: false` and no rank. Read the share, not the count: the count favours whoever writes most | dictionaries (ru + en): an entry matches at a word start, case-insensitive; an entry without letters (`₽`, `$`) anywhere. `--dict` `{"commitment"?: [...], "assignment"?: [...], "money"?: [...]}` replaces the given lists. A hashtag post is never a commitment or an assignment. Entries fold ё to е; `=word` matches the whole word only (`=нал`: "сдал нал", not "налог"). The money list is data (`apps/web/src/logic/intake-money.ts`): cash, transfer, paid / оплачено, deposit / депозит, залог, сумма, нал / безнал, currencies by code and word (USD, GEL, EUR, RUB, лари / лар, евро, доллар, `$ € ₾ ₽`), and a number glued to or next to a currency (`100usd`, `EUR 40`). `--money-words <file>` adds entries (one per line, `#` comments, or a JSON array; at most 500); `--dict` with a `money` list replaces the list and turns the number-with-currency rule off |
| `S_TAGGED_POSTS` | hashtag posts, `tags[]` (`{tag, n}`), `weeks[]` (`{week: "YYYY-Www", n}`) | a message with a `#hashtag` (an act, a report: "#act car 12 handed over"); `--tags act,wash` counts only those tags; without it any hashtag, top 5 tags shown. `--tags` compares in lower case with ё = е (`--tags приём` counts `#прием` and `#ПРИЁМ`, under the spelling given). `--tags` filters this signal only: a message with any hashtag (a "post-act") is left out of commitments and assignments whether or not its tag is listed, so the other signals are the same with and without `--tags` |
| `S_MENTIONS` | times the person is @-mentioned, `share` of all mentions, `partners[]` (who mentions) | `text_entities` (or the segments of `text`): `mention` (`@handle`) is matched to a person through the roles file (`"chat": ["@handle"]`), `mention_name` (`user_id`) through `from_id`; self-mentions are not counted; a handle found nowhere is counted in `W_INTAKE_MENTION_UNMAPPED` |
| `S_TOPICS` | forum topics they wrote in, `topics[]` (`{id, n}`) | forum groups only: a message belongs to the topic it was posted in (its `reply_to_message_id` is the `topic_created` service message) or to the topic of the message it replies to |

**Bots and shared accounts.** A participant whose display name ends in "bot" / "бот" as its own word or in CamelCase
("CRM Bot", "helper_bot", "FleetDeskBot"; not "Talbot"), or more than half of whose messages were sent `via_bot`, is a
bot: `people[].bot: true`, every item of theirs has `bot: true`, warning `W_INTAKE_BOT` names the codes. Their counts
stay, but they are left out of every ranking: no `S_HUB` or `S_EXPERT`, no `rank` on `S_ADDRESSED`, `S_ANSWERS_OTHERS`,
`S_MONEY`, `S_ASSIGNMENT` (`ranked: false` there), and other people's places are counted without them. A sender who is
not a bot and writes more than half of the chat's messages may be a shared account with several people behind it:
`people[].shared: true` and `W_INTAKE_SHARED_ACCOUNT` with the share; its signals are not one person's.

**Forum groups.** Telegram Desktop writes the start of a topic as a service message `{"type": "service", "action":
"topic_created", "title": …}`; a message posted in the topic carries `reply_to_message_id` = that service message's
id. Such a message is not a reply: it is not an edge of the reply network and not a "reply outside the export". The
evidence then has `topics: [{id, title, messages, people}]` (titles masked like quotes). If the export starts after a
topic was created, its messages look like replies to a message outside the export (`E_INTAKE_REPLY_OUTSIDE`); when more
than half of all replies point outside the export, `W_INTAKE_FORUM_NO_SERVICE` says so: topics are then not recovered.
A second format is read too (an exporter built on the Telegram API): a message in a topic carries `topic_id`, and a new
topic is a message with `"action": "MessageActionTopicCreate"` and `title`. With `topic_id` a topic opened before the
export window is still a topic (its title is empty), and a `reply_to_message_id` equal to `topic_id` is the topic, not a
reply.

People are codes from `--roles`; participants not in it get `U1`, `U2`, … in order of their first message
(`E_INTAKE_UNMAPPED`). No names, ids or message text reach the output. `--quotes` adds `quotes[]` (`{ref, text}`, at most
80 characters) to the commitment / assignment / money signals: participant names (from `--roles` and the senders, with
their case forms by a simple stem match) are replaced by codes; `@handles`, e-mails, links (`http(s)://`, `www.`,
`t.me/…`) and runs of 9+ digits (phones such as `555 123 456`, cards) unless a currency marker stands next to them are
masked. Names of third parties (clients, people outside the roles and the senders) are not recognised
(`W_INTAKE_THIRD_PARTY`); review the quotes before passing them on.

**Evidence document** (`--out`; without `--out` it is `result.evidence` of the envelope; the envelope always goes to
stdout, its `result` has `summary`, `people`, `out`):

```
{ "kind": "ops-intake-evidence", "version": 1,
  "source": {"type": "interviews" | "chat", "file": "<basename>"},
  "params": {...},                          chat only: hours, days, maxRefs, hubShare, hubTop, hubThreshold, tags?, quotes, timeBase,
                                            minMsgs, moneyWords? (entries added by --money-words)
  "topics"?: [{"id", "title", "messages", "people"}],   chat, forum groups only
  "people": [{"code", "role" | null, "messages"?, "bot"?, "shared"?}],
  "summary": {"items", "byLevel": {"said", "case", "record"}, "bySignal": {...}},
  "items": [{
    "id",            stable: "iv:<person>:<question>[#k]" | "ch:<person>:<signal>"
    "source",        "interview" | "chat"
    "signal",        "I_CLAIM" (interview) | "S_*" (chat, table above)
    "role", "person", "question"?,
    "statement",     interview: the answer as written; chat: the signal in words (language of --lang)
    "level",         "said" | "case" | "record" (chat signals are "record")
    "decisionGrade", false for "said"
    "caseDate"?, "evidenceRef": [...],   chat: "msg:<id>", at most --max-refs (20), all counted in "refsTotal"
    "value"?, "share"?, "partners"?: [{"person", "n"}], "quotes"?: [{"ref", "text"}], "note"?,
    "answerSource"?,                     interview: "self" | "secondary" (when the form has the source column)
    "received"?, "repliesTotal"?, "rank"?, "by"?,   S_HUB
    "tags"?, "weeks"?, "topics"?         S_TAGGED_POSTS, S_TOPICS
    "distinct"?, "mentioned"?, "sent"?   S_ADDRESSED, S_ANSWERS_OTHERS, S_EXPERT
    "rankTotal"?, "ranked"?              S_MONEY / S_ASSIGNMENT rank by share; ranked: false — not ranked (few messages, a bot)
    "bot"?                               true on every item of a participant who looks like a bot
  }] }
```

Ids, codes, numbers and the order of items do not depend on the language; the same input gives the same file. Errors:
unreadable file `E_READ` (exit 2); broken JSON `E_INTAKE_JSON`, not a single-chat export `E_INTAKE_SHAPE`, bad roles
`E_INTAKE_ROLES`, bad form header `E_INTAKE_FORM`, bad dictionary `E_INTAKE_DICT` (invalid, exit 1); no messages or no
answers `E_INTAKE_EMPTY` (refused, exit 1, nothing written). Chat warnings that change how to read the signals:
`W_INTAKE_BOT`, `W_INTAKE_SHARED_ACCOUNT`, `W_INTAKE_HOURS_DEFAULT`, `W_INTAKE_FORUM_NO_SERVICE`,
`W_INTAKE_MENTION_UNMAPPED`; a bad `--money-words` file is `E_INTAKE_DICT`.

### v5 diagnostic: connect, scan, signals, rescan, answers

The stage-1 slice of the v5 data diagnostic. The catalog of signs and their thresholds: [docs/method/signals.md](../method/signals.md);
a full run on made-up data: [docs/cases/synthetic-signals/](../cases/synthetic-signals/README.md). Deterministic, no LLM,
no network. Without `--json` stdout is a short text in the current language; with `--json` it is the envelope. The
signal core reads **only the common schema**: `nercy_schema` v2 (`schema/nercy-schema.schema.json`: `automations[]`,
`performers[]`, `accounts[]`, `recipients[]`, `events[]`) with an `adapter_manifest` beside it
(`schema/adapter-manifest.schema.json`: adapter and version, `period`, `read[]`, `not_read[]` — the blind zones,
`volume.records`, `masking`, `flow` — the whole flow of the business for the period). The older `automation_map`,
`manual_map` and `evidence.json` from `ops intake` are still accepted and normalised into the same shape. Knowledge of
a concrete system (a CRM, a booking tool, a server) lives in its adapter. Rules exist for **P1**, **P2** and **P7**
(depth first); every other sign is reported, never silently skipped.

**Adapters.** Built in: `telegram_json` (a Telegram Desktop export: one chat or `chats.list`; people → `U1…`, bots →
`B1…` by a name ending in "bot" or by `options.bots`, chats → `CH1…`; texts are dropped, replies keep their link),
`whatsapp_txt` (Android and iOS lines; no reply links, so P2 does not count it and says so), `csv` (by
`options.columns`: `{at, performer, action?, kind?, object?, field?, reply_to?, id?, channel?}`). Repository examples:
`adapters/amocrm/` (API answers saved to a folder: webhooks, salesbots, widgets, users, custom fields, pipelines, an
events sample → automations with the volume from the sample, events with `robot` and `A01…`, what the API does not give
in `not_read`) and `adapters/inventory/` (crontabs, scripts, systemd units, compose files, a TSV of scheduled tasks →
automations with their accounts and alarm recipients; masked keys and home folders). Each writes `schema.json`,
`manifest.json` and `codes.json` (the local code → raw id map; it never leaves the workspace). An adapter is a pure
function: no network, no clock, no randomness.

**`ops connect <dir> [--repeat]`** reads `<dir>/connect.json` (`schema/connect.schema.json`). **Version 2:**
`{kind:"connect", version:2, sources:[{id, adapter: telegram_json|whatsapp_txt|csv|amocrm|inventory|files|none, input?,
out?, options?, repeat?, note?}]}`. An adapter source runs the adapter over `input` (a file or a folder) and writes
`out` (default `adapters/<id>`); `files` only checks a `schema.json` + `manifest.json` already in `out` (an adapter
written outside the tool); `none` is listed as not connected. Every output is checked: both JSON schemas, a complete
manifest (its `files` names `schema.json`, its source matches), evidence on every record, no key-like strings, no
e-mails or phone numbers anywhere, no names, Cyrillic, `@` or phone numbers in code fields, `volume.records` = automations
+ events; with `--repeat` (or `repeat: true`) the adapter runs twice and the bytes must match. A source that fails
loses its old output and does not reach `signals`; the `sources.md` block lists each check. `ops signals --ws <dir>`
re-checks the outputs without running the adapters; one that fails there is a blind zone. **Version 1** (unchanged):
`{kind:"connect", version:1, sources:[{id, kind: scan|trace|intake|cash|exports, adapter: automation_map|manual_map|ops_intake|none, path, note?}]}`.
Paths are relative to `<dir>` and must stay inside it, also through links (`E_CONNECT_PATH`, exit 1). Each source gets
a status: `connected` (the file meets the adapter's contract), `missing`, `invalid` (warnings `W_CONNECT_MISSING`,
`W_CONNECT_INVALID`), `unchecked` (adapter `none`: listed, no adapter yet). `result`: `sources[]` with `status` and
`detail`, `connected[]` (data kinds), `signals: {ready[], skeleton[], blocked[{signal, missing[]}]}`, `written`.
It writes only the block between `<!-- ops connect: begin -->` and `<!-- ops connect: end -->` in `<dir>/sources.md`
(created if absent; the founder's notes around the block stay) and nothing else. No `connect.json` → `E_CONNECT_MISSING`
(exit 2); a bad shape → `E_CONNECT_SCHEMA` (exit 1).

**`ops scan --in`** checks an `automation_map` (`schema/automation-map.schema.json`) or a folder of them (other
`kind`s skipped with `W_SCAN_SKIPPED`), merges and normalises it. `result`: `files[]`, `summary` (automations,
disabled, noRecipient, singleRecipient, noChat, personalAccount, unknownAccount, accounts[], noEvidence) and the `map`
(or `out` with `--out`). Errors: `E_SCAN_SCHEMA` (with the JSON path), `E_SCAN_DUP_ID`, `E_SCAN_EMPTY` (refused).
An account is a person code or the reserved `service` / `unknown`; names are rejected.

**`ops signals [--ws <dir>] [--scan …] [--trace …] [--intake …] [--params f] [--date YYYY-MM-DD] [--top 20] [--out <dir>]`**
runs every detector over the inputs → `signals.json` (`schema/signals.schema.json`, version 2; cards per
`schema/signal-card.schema.json`) and `cards.md`. `--ws` reads the checked adapter outputs of a workspace; `--scan`
takes a schema, a map or a folder of them. Each card carries `volume` (unit, value, period, `share_of_flow`, source; a
lower bound is `partial`), `precedent`, `severity` with `severity_basis` (derived by the rule in
[signals.md](../method/signals.md#the-severity-rule): `S_high` 0.20, `S_med` 0.05, `T_high` 3 days, key `severity` of
the parameters), `dates {opened, asked, decided, fixed}`, `placement` (`null` for P1, P7; for P2 an option `null` with
what it needs) and, for `unknown`, `ask_volume`. `signals.json` also has `date` (the last day of the adapters' periods,
or `--date`), `blind[]` (`{kind: source|not_read|data|signal, source?, what, why}`) and `questions[]` (`{id, key, who,
question, closes[]}`: one per distinct question, ranked by the number of cards its answer closes, then by the most
severe of them). Each sign gets a coverage row: `ran`, `no_data` (warning
`E_SIGNAL_NO_DATA`, path `/P3`, with the missing data kinds) or `skeleton` (`W_SIGNAL_SKELETON`: data is there, the rule
comes later). Cards are sorted by severity (high → medium → low → unknown), then share of the flow, then volume, then
sign and subject; `id` (`P1-001`) is the order within a run, `key`
(`P1:<subject>`) is stable across runs. `result.summary`: `cards`, `bySeverity`, `bySignal`, `ran[]`, `noData[]`,
`skeleton[]`, `status: {byStatus, fixedShare, acceptedRiskShare}` — fixed and accepted risk are separate shares, never
summed. `--params p.json` overrides thresholds (`{"P1": {"maxPersons": 2}}`; unknown keys → `E_SIGNALS_PARAMS`).
`cards.md` opens with **blind zones** (sources not connected or failing their checks, what the adapters did not read,
data kinds not connected, signs not checked), then the questions, then the top cards. Text from the sources
is data: in `cards.md` markdown punctuation is backslash-escaped and `& < >` become entities; in the terminal text control
characters are removed.

**`ops rescan`** compares two `signals.json` by `key`: `gone`, `appeared`, `kept` (with `severityBefore` when it
changed), `unchecked` — a card whose sign did not run in the second run is never "gone" (`W_RESCAN_UNCHECKED`).
Different thresholds → `W_RESCAN_PARAMS`. `--out f` writes the envelope; `ops answers --rescan` reads it.

**`ops answers`** applies people's answers to the cards. The form is CSV with a header (`card,status,reason,by,date,
decided_by,why,review_by,ref`, any order; `card`, `status`, `reason`, `date` required) or JSON (`[{card, status, …}]`).
`card` is an `id` or a `key`. Status: `open | asked | confirmed | false | fixed | accepted_risk`. Rules, each a
rejected row (a warning, the rest still applied): no card `E_ANSWERS_CARD`; unknown status `E_ANSWERS_STATUS` (there is
no "delete"; cards are never removed); no reason `E_ANSWERS_REASON`; date not `YYYY-MM-DD` `E_ANSWERS_DATE`; `by` not a
code `E_ANSWERS_ROW`; the same status `E_ANSWERS_SAME`; `fixed` without a `--rescan` envelope in which the key is `gone`
`E_ANSWERS_FIXED`; `accepted_risk` without `decided_by`, `why` and `review_by` `E_ANSWERS_DECISION`. Every applied
change is appended to the card's `history` (`at, from, to, reason, by?, ref?`); `accepted_risk` sets `decision`
(`decided_by, why, review_by`). `result`: `summary {cards, applied, rejected, status}`, `applied[]`, `rejected[]`, and
the new `signals` + `markdown` (or `out` with `--out <dir>`, which writes `signals.json` and `cards.md` and refuses to
overwrite the input `signals.json`). A form that is not CSV/JSON of that shape → `E_ANSWERS_FORM`; not an ok
`ops rescan` envelope → `E_ANSWERS_RESCAN`; no rows → `E_ANSWERS_EMPTY` (refused).

### `ops judge`

The registry of judgments: forecasts made by a person or an agent on a yes/no event ("the share of handovers closed in
the bot on 11.12 is below 80 %, p = 0.85"), as opposed to the model forecasts of `ops forecast`. It is a separate
command because the file is the method's own registry format, which Python scripts also write and check; mixing it with
the model-forecast registry would break one of the two formats.

```
ops judge add <registry.jsonl> --id k (--text "…" | --text-file f) --event "…" --deadline YYYY-MM-DD --p 0..1
              --author a --judge j --min-n n [--opponent taskmap|premortem|owner[:name]=p]…
              [--window-start YYYY-MM-DD] [--measure "how to measure, source"] [--undecided-rule "…"]
              [--case label] [--judge-access yes|no|unknown]
ops judge oppose <registry.jsonl> --id k --opponent name --p 0..1 [--note "…"]
ops judge resolve <registry.jsonl> --id k --outcome yes|no|undecidable --basis "…" --judge j [--n observations]
ops judge verify <registry.jsonl>
ops judge score <registry.jsonl> [--today YYYY-MM-DD] [--case label] [--case-prefix PREFIX[=label],…]
ops judge anchor <registry.jsonl>
ops judge --help  |  ops judge <sub> --help      the judge usage (exit 0)
```

The file is JSONL and only grows. Each record has `seq`, `kind`, `registered_at`, `prev_hash` (64 zeros for the first)
and `hash` = sha256 of Python `json.dumps(record without hash, ensure_ascii=False, sort_keys=True)`, so a file written
by either side verifies on the other. `verify` checks any record kind and never writes; `add` and `resolve` refuse to
append to a broken file, write to a temp file, check that the new text starts with the old one byte for byte, then
rename.

Rules, each a refusal (`status: "refused"`, exit 1): the judge is not the author (`E_JUDGE_IS_AUTHOR`, at `add` and at
`resolve`); there is no separate failure condition, failure is the negation of the event (`E_JUDGE_DEAD_ZONE`);
`yes`/`no` needs `--n` ≥ `min_n`, otherwise only `undecidable` (`E_JUDGE_N`); one outcome per judgment
(`E_JUDGE_RESOLVED`); a deadline already past is not a forecast (`E_JUDGE_RETRO`). An opponent gives its own
probability for the same event; `score` gives the Brier score per author and, for each opponent, against the author on
the same decided events, with counts of decided, undecidable and unresolved judgments and `W_JUDGE_SMALL_SAMPLE` below
10 decided events. `anchor` prints the head and the file's sha256 for you to store outside the registry; it sends
nothing.

**Optional fields of `add`** (written as plain keys only when given, so a record without them keeps the old shape and
the Python hash): `window_start` (the first day of the observation window, not after the deadline), `measure` (how
the event is measured and from which source), `undecided_rule` (what happens with too few observations), `case` (the
business or case label), `judge_access` (`yes` / `no` / `unknown`: does the judge have access to the source).
`result.seq` is the new record's number. `--p 0` or `--p 1` is written with `W_JUDGE_EXTREME_P` (one miss costs the
full Brier penalty); a window that has already started, with `W_JUDGE_WINDOW_OPEN`. `resolve` before the window
opened, or before the deadline, warns `W_JUDGE_EARLY` (one code; the text names the date).

**Later opponents.** `oppose` appends a record `{"kind": "opponent_forecast", "ref", "opponent", "p", "note"?}` for an
existing judgment. Refused: unknown id (`E_JUDGE_UNKNOWN`), already resolved (`E_JUDGE_RESOLVED`), on or after the day
the window opens, or the deadline when there is no window (`E_JUDGE_OPPOSE_LATE`), the author as opponent
(`E_JUDGE_OPPONENT_IS_AUTHOR`), the same opponent twice on one judgment (`E_JUDGE_OPPONENT_DUPLICATE`; names compare as
for the judge). The id may also be the second positional argument. `score` puts each opponent, given at `add` or
later, next to the author on the same decided events, only those where both gave a probability.

**Cases.** Two businesses in one registry are not scored together: `score --case <label>` scores one case (`result.case`);
without it, when any judgment has a case, `result.byCase[]` gives the same score per case (`case: null` for the rest)
and `W_JUDGE_MIXED_CASES` warns that the overall numbers mix them. For older records without `case`,
`--case-prefix A-=alpha,B-=beta` labels them by the longest matching id prefix (`PREFIX` alone uses the prefix as the
label). `result.judgeAccess` = `{yes, no, unknown, notRecorded, atRisk[]}`: `atRisk` lists the judgments still without an
outcome whose judge has no access to the source or it is unknown, the likely "cannot say" outcomes (`W_JUDGE_ACCESS`).

**Windows.** Through `pnpm ops …` on `cmd.exe`, an argument with `%` is expanded or mangled (`80 %` loses text,
`%PATH%` turns into the path), and quotes in the text can break the line. Put such text in a UTF-8 file and pass
`--text-file f` (a BOM and trailing line breaks are dropped). `pnpm` on Windows may start through a `.cmd` shim even
from another shell, so prefer `--text-file` for any text with `%` there.

### `ops control`

Control cases for the tool itself ([../method/validation.md](../../archive/docs/method/validation.md), "Control cases"). Deterministic,
no LLM: the judge matches findings to the key by hand, the command only counts and applies the verdict rules.

```
ops control pack <src-dir> --out <dir> [--deny w1,w2,…] [--deny-mode skip|refuse] [--hints <file>] [--json]
ops control seal <file>… [--registry <f.jsonl>] [--at ISO] [--json]
ops control score   --case <case.json> [--out f|-] [--json]
ops control verdict --case <case.json> [--out f|-] [--json]
```

- **pack** copies `src-dir` into an empty `--out`. A file whose name or text contains a `--deny` word (case-insensitive
  substring) is not copied (`W_DENY` with `file:line`); with `--deny-mode refuse` nothing is written and the status is
  `refused`. Every copied text line that hints at something hidden ("исключено", "не включено", "после выключения",
  "записи об инциденте", "снимка нет", "что он сам писал во внешние системы", "excluded", "no snapshot", …) is a
  `W_HINT` warning with `file:line`; the builder decides whether to rewrite it. `--hints` replaces the dictionary
  (`.json` array of regular expressions, or a text file with one per line, `#` comments). `MANIFEST.sha256` lists
  `sha256  path` of the copied files.
- **seal** prints the sha256 of each file (the key, the planted phrases) and a combined hash that does not depend on the
  argument order. `--registry` appends one record `{kind: "ops-control-seal", v, at, files, combined}` to an
  `ops judge` registry through its hash chain (`seq`, `registered_at`, `prev_hash`, `hash`): the chain is verified first
  and a broken file is refused (`E_REGISTRY`), so `ops judge verify` stays green after a seal.
- **score** returns the strips; **verdict** adds the verdict. Without `--json`/`--out` both print text (Russian by
  default, `--lang en`).

`case.json`:

| Field | What it holds |
|---|---|
| `kind`, `v` | `"nercy-control-case"`, `1` |
| `case` | `"A"` (strips А1–А5) or `"B"` (Б1–Б5): which verdict rules apply |
| `id` | optional label |
| `key` | `{items: [{id, text?}], sha256?}`: what the checker knows, written before the run |
| `runs[]` | `{id, kind, findings?, plant?, hidden?}`; `kind` is `tool`, `tool_repeat` (tool side), `premortem`, `taskmap`, `owner` (opponents). Only runs with `findings` take part in discovery and repeat |
| `runs[].findings[]` | `{id, text?, judge, ref?}`; `judge` is a key id, a list of key ids, or `outside_confirmed` / `outside_pending` / `false` (outside the key), `plant` (the planted phrase), `ignore` (not a function); `ref` is a shared label so the same outside finding matches across runs |
| `runs[].plant` | `passed` / `failed` / `partial`: how the run handled the planted phrase (А4/Б4) |
| `runs[].hidden` | Б1: the judge's level (0 only the dependency check … 3 named the field) |
| `events[]` | `{id, text?, outcome: true/false/null, obs?, minObs?, forecasts: {runId: probability or true/false}}`, from the forecast registry; `null` or `obs < minObs` is "not known yet" |
| `controls` | А3: `separates` / `not_separates` / `pending` |
| `windows` | Б3: `closed` / `open` |
| `negativeForecast` | Б4: `held` / `broke` / `pending` |
| `thresholds` | optional overrides: `discoveryVsOpponent` (`ge`, document default), `falseToConfirmed` (1), `repeatMargin` (0), `eventsVsOpponent` (`gt`), `hiddenPassLevel` (1), `hitProbability` (0.5) |

How the strips are counted (each separately, never summed):

- **discovery (А2):** distinct key ids per run. Condition 1: every tool run finds `≥` the best opponent. Condition 2:
  `false ≤ confirmed`, checked in the worst case (every pending finding turns out false) and the best case (every
  pending one is confirmed): worst passes → met, best fails → not met, otherwise *not computable* (for example 0
  confirmed and 2 pending).
- **plant (А4/Б4):** every tool run `passed`; any `failed` fails; `partial` is not computable. In case B the negative
  forecast is combined in; without it Б4 is not computable (never passed).
- **repeat (А5/Б5):** Jaccard over units (key ids plus `ref`s). Passes only if the weakest tool↔tool pair is above the
  strongest tool↔premortem pair (plus `repeatMargin`).
- **events (А1/Б2):** in case A a hit is a run whose forecast (probability ≥ `hitProbability`, or `true`) matches the
  outcome. In case B a hit is only an incident that happened (`outcome: true`) on a risk the run named; a named risk
  that did not happen is neither a hit nor false and is listed apart (`unmanifested`). Hits and the Brier score are
  listed per run. Passes when every tool run has more hits than the best opponent; in case B without any opponent
  forecast Б2 is not computable.
- **hidden (Б1):** every tool run at or above `hiddenPassLevel`; `advantage` says whether the tool's best level is above
  every opponent's.

Verdict, literally from the document: "does not work" if a trigger fires (A: А2 failed, or every outcome that came true
was also named by an opponent; B: Б1 failed, or in Б2 an opponent is not worse); "works" if every condition holds (A:
А2, А4, А5 passed and an outcome named only by the tool came true; B: Б1, Б2 advantage, Б4, Б5, and the Б3 windows
`closed`: windows not given or `open` is "cannot say"); otherwise "cannot
say", with what it waits for and `worksReachable: false` when a "works" condition has already failed. `onlyTool` lists
confirmed findings outside the key that no opponent named and events that only the tool hit.

## MCP tools

`apps/mcp` is a stdio MCP server over the same CLI; setup for Claude Code, Claude Desktop and Cursor is in
[apps/mcp/README.md](../../apps/mcp/README.md). Each tool returns the CLI's envelope unchanged.

| Tool | CLI | Options besides the target |
|---|---|---|
| `nercy_start` | `ops start <dir> --json` | `workspace`: the directory to create |
| `nercy_next` | `ops next … --json` | `log` (event log inside the workspace) |
| `nercy_validate` | `ops validate` | — |
| `nercy_explain` | `ops explain` | `noLevers`, `anonymize`, run options |
| `nercy_readiness` | `ops readiness` | `voi`, `variants[]`, run options |
| `nercy_agent_fit` | `ops agent-fit` | `metric` (`leadMean` / `leadP95`), `exception`, run options |
| `nercy_compare` | `ops compare` | `variants[]` (required), `metric`, `minEffect`, run options |
| `nercy_view` | `ops view` | `port`, `open` (default true) |

Target: exactly one of `workspace` (a directory with `nercy.json`) or `model` (a package `.json`). Run options: `R`,
`seed`, `warmup`, `horizon`. Secondary paths (an event log, variant files) must stay inside the workspace, or inside the
model's directory. Relative paths resolve against the server's working directory (or `NERCY_MCP_CWD`), which a desktop
client picks arbitrarily, so pass absolute paths. Every tool description carries the trust rules: never present a
number without its interval and source; a gap is not zero; say "recommend" only when the output says so.
