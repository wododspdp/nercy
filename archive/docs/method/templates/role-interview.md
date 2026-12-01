# Role interview

*Template. Step 3a of [the Nercy Method](../README.md): the short interview, one per role touched by the change. Copy into the founder's workspace, never into this repository. Write "no data" where nothing is known.*

**Why it exists.** In the blind control runs of 30 Nov 2026 most of the functions in the answer key were known only from interviews; nobody found them in the documents ([CHANGES.md](../../../../docs/method/CHANGES.md#v4--30-nov-2026)). Documents describe the declared work. What people do beyond it lives in their heads and in their chats. This interview is the cheapest way to get it on paper.

**Whom to ask.** Every role the change touches: the role that changes its performer, the roles that hand work to it, and the roles that **read what it produces** (they notice first when something stops). One person per role is the minimum; two in the same role is better (they differ, and the difference is a candidate).

**Before you ask.** Follow [people.md](../people.md): say what the interview is for, what will be written, who reads it, and that findings never punish. Ask about cases, not faults. Name roles, not people, in anything that leaves the workspace.

**How.** One sitting, the questions below in this order, no more than eight. Ask for the last concrete case every time: "last Tuesday" beats "usually". Write the answer in the person's own words. Do not judge or sort during the interview; sorting is step 3e.

```markdown
## Role interview: <role>

- Interview id: <I-001>
- Date: <YYYY-MM-DD>   Interviewer: <who>   Depth: express / standard / full
- Role: <role>; person: <named only with consent, otherwise "person 1 of the role">
- Consent per people.md given: yes / no / declined (if declined: record the gap, do not infer)
- Change in question: <what is being switched off, changed or handed over>

### Questions
1. What do you do beyond the instruction or the regulation? Things nobody asked for in writing.
2. What would break if you were away for a week? What would stop, what would pile up, what would go wrong later?
3. Who would notice first, and how? (a client, a colleague, a report, a number)
4. Where is it visible in the records? (a field in the CRM, a chat message, a log, a spreadsheet, a document; or "nowhere")
5. Give the last concrete case. When was it, what happened, how did it end?
6. What do you yourself write, send or change that someone else reads? (the outgoing side of a person: see outgoing-check.md)
7. What do you fix quietly when it comes in wrong, instead of sending it back?
8. Who else can do this when you are not there?

### What came out
One row per thing the person does that the work may rest on. These rows become functions (step 3d).

| # | What they do (their words) | Step | Last case (date) | Where it is visible (pointer) or "nowhere" | Who notices if it stops | Second carrier | Confirmation now |
|---|---|---|---|---|---|---|---|
| 1 | | | | | | | from words / case / trace |

- Things said about **other** people's work: record them as "from words" on that role's sheet, never as a finding about that person.
- What the person asked not to be written: <nothing, or "withheld" and the gap it leaves>.
```

**After the interview.** For each row with a pointer ("it is in the CRM field X"), look for the trace in the records and raise the row to "trace" with the pointer, or leave it at "case". A row with no case and no trace stays "from words" and gets no decision ([terms.md](../terms.md#function)).
