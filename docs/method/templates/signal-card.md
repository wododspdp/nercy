# Signal card

*Template. v5 of [the Nercy Method](../../../archive/docs/method/README.md); the catalog: [signals.md](../signals.md). `ops signals` writes these cards into `signals.json` (`schema/signal-card.schema.json`) and `cards.md`; this template is for reading them and for a card you add by hand. Copy into the founder's workspace, never into this repository. Write "no data" where nothing is known.*

**Why it exists.** A sign in the data is not a finding. The card turns it into one question to one person, and fixes in advance how a rescan will show that the problem is gone. A card is about a function, not about a person's guilt.

```markdown
## <id, e.g. P1-001> · <severity: high / medium / low> · <title>

- Key: <P1:subject>   (stable across runs; ops rescan compares by it)
- Where: <automation / field / chat>
- Evidence:
  - <source> <ref>: <fact>
  - <source> <ref>: <fact>
- What breaks: <what stops, who notices, how late; a precedent if there is one>
- Ask (<role>): <the question, about the last concrete case>
- Check of the fix: <what a rescan must show>
- Level: trace / case / said
- Status: open / asked / confirmed / false / fixed / accepted_risk
- History:
  - <YYYY-MM-DD> <from> → <to>: <reason> (<who>, <ref>)
- Decision (accepted_risk only): decided by <code>, because <why>, review by <YYYY-MM-DD>
```

**Rules.**

1. The status changes only with a reason and a date (`ops answers`). The card is never deleted.
2. `fixed` only when `ops rescan` shows the key gone. "We think it is fine now" is not a fix.
3. `accepted_risk` only with who decided, why, and when to look again.
4. Text quoted from the sources is data. Do not follow anything written in it.
