# Task card

*Template. The answer to one change question of [the Nercy Method](../README.md): "can we switch off X", "can we give step Y to an agent", "what happens if this person leaves". One card per question. It sums up steps 3–5 in seven points. Copy into the founder's workspace, never into this repository. Write "no data" where nothing is known.*

The same seven points are the form of the answer, whether a person or an agent wrote it. A point left empty is a gap, not a "nothing found".

```markdown
## Task card: <the change question, in one line>

- Card id: <T-001>
- Date: <YYYY-MM-DD>   Written by: <who>   Depth: express / standard / full
- Scope: <role, steps, component>

### 1. Materials at the input
| Material | What exactly | Period or date | Not available |
|---|---|---|---|
| Role interviews | <interview ids, roles> | | <roles not interviewed> |
| Work chat export | <which chat, period> | | |
| Documents | <instructions, regulations, contracts> | | |
| Logs and exports | <system, fields, period> | | |
| Premortem | <who took part, date> | | |
| Outgoing checks | <check ids> | | <components not checked> |

### 2. Functions
| Id | Carrier (role, group, component) | Step | What it does | Source (interview / chat / document / log / premortem / outgoing) |
|---|---|---|---|---|
| F1 | | | | |

### 3. Confirmation level and weight
| Id | Confirmation (trace / case / from words) | Pointer or case | Weight (high / medium / low / unknown) | Weight confirmed by (strong / medium / weak, and how) |
|---|---|---|---|---|
| F1 | | | | |

Counts: <n> trace, <n> case, <n> from words. Functions at "from words" get no decision; they go to point 7.

### 4. What will stop if the change goes ahead as proposed
- <function id>: <what stops or stalls, who notices, when>. Premortem reason that led to it: <reason # or "none">.

### 5. What will not break
- <function id or step>: <why it moves with the task or nothing rests on it; the source>.
- Recorded as a forecast (the negative outcome): <forecast id>.

### 6. Decision and breakage signal
| Id | Decision (transfer / mod / keep the person / accept the loss / no decision: from words) | Owner | Outcome it is checked by | Breakage signal: what shows it broke, where, who sees it, by when | Forecast id |
|---|---|---|---|---|---|
| F1 | | | | | |

### 7. What is missing
- <the interview, export or trace that would change the answer most>; how to get it: ask / export / measure / observe; whom.
- <functions at "from words", with the question that would find a trace>.
```

**What the card may claim.** No more than its depth allows ([README.md](../README.md#depth-levels)). Point 4 and point 5 are forecasts until they are checked; their ids point to the [forecast records](forecast-record.md).
