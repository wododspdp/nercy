# Outgoing check

*Template. Step 3c of [the Nercy Method](../README.md). One check per component that is switched off, changed or handed over: a service, a container, a script, a bot, a rule, an agent, a person. Copy into the founder's workspace, never into this repository. Write "no data" where nothing is known.*

**Why it exists.** In the blind control runs of 30 Nov 2026 every run saw a webhook receiver as an **incoming** flow: something sends it events. No run asked what that component **itself writes out**. It also wrote a field into the deals of the CRM, and others read that field. Switching it off would have stopped the field silently ([CHANGES.md](../../../../docs/method/CHANGES.md#v4--30-nov-2026)). The incoming side says what the component needs. Only the outgoing side says who needs the component.

**The rule.** Before anything is switched off, changed or handed over, list what it writes, sends or changes by itself, where, in which field, who reads it, and who would notice if it stopped. A component whose outgoing list is empty "because nobody mentioned anything" has not been checked: write "not checked" and the gap.

```markdown
## Outgoing check: <component>

- Check id: <O-001>
- Date: <YYYY-MM-DD>   Checked by: <who>
- Component: <service / container / script / bot / rule / agent / person>: <name or role>
- Change: switched off / changed / handed over to <whom or what>
- Sources looked at: <code or configuration, the target system's change history, logs of outgoing calls, sent messages, the role interview; list what was NOT available>

### Questions (answer each; "no" needs a source, not a guess)
1. Does it write into another system? (a CRM field, a database table, a spreadsheet, a file, a status)
2. Does it send anything? (chat or messenger messages, email, SMS, notifications, reports)
3. Does it change, assign, close or delete anything? (statuses, owners, tasks, deals)
4. Does it run on a schedule or a trigger? (cron, reminder, "every morning", "after each payment")
5. Does it call anything outward? (an outgoing webhook, an API, another bot)
6. For a person: what do they pass on by word of mouth, in a chat, on paper?
7. Who or what downstream reads it? (people, reports, dashboards, other bots, the accountant, the client)
8. Who would notice that it stopped: in a day, a week, a month, never?

### What it writes, sends or changes
| # | What | Where (system, object) | Field or channel | When (trigger, schedule) | Who reads it | Who notices if it stops, and when | Trace (where to verify) |
|---|---|---|---|---|---|---|---|
| 1 | | | | | | | |

### After the check
- Each row becomes a function (step 3d) with the component as its carrier. Confirmation: "trace" if the write was seen in the records, "case" if someone named a recent case, otherwise "from words".
- A row where nobody notices, or notices only after a month, needs a **breakage signal** in step 4: something that shows the field or message stopped, without someone watching.
- A row whose reader is unknown: find the reader before the change; "nobody reads it" is a finding only with a source.
```

**Where to look, not only whom to ask.** The component's code or configuration (what it writes and calls); the target system's change history (which user or integration last changed the field); the logs of outgoing calls; the messages a bot sent. A person does not list what they do by habit, so for a person this check is questions 6 and 7 of the [role interview](role-interview.md) plus the records.
