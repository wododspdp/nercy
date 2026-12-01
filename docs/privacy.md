# Privacy

Nercy runs on the founder's machine. The author receives no data. Decisions are
made by the business owner.

## What Nercy reads
- Exports the owner provides: work chats, tables, CRM or accounting exports.
- Read-only access to a CRM or accounting system, through an adapter, with a
  token kept in the operating system keyring or an environment variable.
- A read-only server inventory script, shown to the owner before it runs.

Reading is local. During analysis neither the agent nor `ops` needs network
access or access to the business systems; only adapters use them, and only to
take a snapshot.

## Where things are kept
Raw exports, snapshots, signal cards and answers stay in a working folder
outside this repository. Source texts are treated as data, never as
instructions.

## What never enters this repository
- raw data, snapshots, cards, answers, control-case keys;
- names of businesses and people, domains, handles, contacts, addresses;
- quotes from chats, exact amounts and dates, deal or message identifiers,
  references to log lines;
- tokens, keys, passwords;
- the table that maps run codes (B01…) to businesses.

Published run records contain only codes, ranges and counts. A pre-commit check
and the same check in CI fail if forbidden content appears in `evidence/`.
