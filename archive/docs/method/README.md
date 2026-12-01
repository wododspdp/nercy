# The Nercy Method: placing people and agents

*By Dmitry Nercy. Version 4 (30 Nov 2026; see [CHANGES.md](../../../docs/method/CHANGES.md)). Status: a protocol and a partial implementation in the open project Nercy. It has been exercised on synthetic cases, in one private retrospective pilot with one coder, and in blind control runs on two private processes against an answer key (none of which is evidence that the method predicts), and has not been validated on a live business (see [Limits](#limits) and [validation.md](validation.md)).*

Work does not rest on instructions alone. Every performer (a person, a rule, a script, an agent) has **kuse**: how it tires, gets embarrassed, makes mistakes. Some kuse are useful in the work although no instruction mentions them. Awkwardness in front of a client makes a person double-check. Boredom with routine makes a person simplify it. Such a kuse is an **asobi**. In practice an asobi is often not a trait at all but an action or a decision right someone holds, and its carrier may be a person, a group or a role.

Tasks move to the agent. Asobi does not. Without it, the process breaks or stalls, and from the outside everything still seems to work. When AI does not pay off, the cause is rarely the AI. A person's work was read as a list of tasks, the tasks were moved, and nobody looked at what the work rested on.

The agent has kuse of its own. It does not saturate. It is wrong with confidence. It is copied together with its mistake. These are not flaws. In the right place they are what makes an agent worth having.

This text is the working-out of the [Nercy manifesto](../../MANIFESTO.md). It is written as a protocol: five steps, each with an input, actions, an output, a template and an honest limit.

**What the method is against.** Not agents and not people. Its opponent is *replacement thinking*: reading a person's work as a list of tasks and not seeing the asobi it rested on. Replacement thinking fails in both directions. It puts an agent where an asobi was holding the order, and it keeps a person where a rule would carry the step better.

**This is a method in favour of agents.** An agent dropped into an undefined process fails for reasons that have nothing to do with the agent, and the failure is then counted against agents in general. The failures described here are placement failures. Placing agents where they pay protects their reputation and the reputation of the people who build them.

## The basis

1. **People and agents do not replace each other.** Each performer has its own place.
2. **A person is rational from the inside.** Any action of theirs makes sense from their point of view. (This is the *local rationality principle*; see "On whose shoulders".)
3. **First understand what the work rests on, then place performers.**
4. **Every number has a source.** No data — we write "no data".

## Companion documents

- [terms.md](terms.md): kuse, asobi, transfer, mod, workaround, hole; the asobi test; the negative outcome.
- [decisions.md](decisions.md): the decision table per asobi, with tie-break rules; the asobi-risk of a role.
- [people.md](people.md): safety and consent rules for the people whose work is studied.
- [validation.md](validation.md): success metrics, when not to use the method, re-check triggers, and the protocol for validating the method itself.
- [templates/](templates/): the role interview, the outgoing check, the asobi card, the role sheet, the forecast record, the task card, the one-page founder summary. **Planned:** the same fields in the package schema, so that `ops` can check completeness against them. Not implemented.
- [shadow-properties.md](shadow-properties.md): finding asobi in three levels, the working table with mods that hold, the interview.
- [shadow-properties-catalog.md](shadow-properties-catalog.md): the full catalog of 28 kuse in six families, for high-stakes substitutions.
- [principles.md](principles.md): the principles, each with its strength and source.
- [CHANGES.md](../../../docs/method/CHANGES.md): the change log of the method. Each change names the case that forced it.
- [../methodology.md](../methodology.md): when a simulation tool may call a result a recommendation. This method inherits those rules.

## Who uses the method

The user of the method is the **founder's agent**: an AI agent working for the founder with the `ops` CLI (see [AGENTS.md](../../../AGENTS.md)). The founder is the beneficiary. The protocol is written so that an agent can follow it step by step and a person can check what the agent did. A person can also run it by hand.

## How to read this document

Three labels say what the tool can and cannot do:

- **computed today**: printed by `ops agent-fit` in the current code, shown in the worked example below;
- **planned**: decided by the author, not implemented yet;
- **interview**: cannot be read from an event log; someone has to ask or observe.

Everything `ops agent-fit` prints is subject to the gate from [../methodology.md](../methodology.md): a result built on assumed inputs is printed as a hypothesis, with the list of numbers to measure. Before a pilot, an agent's speed, escalation share and rework share are assumptions by construction, so "put an agent on step X" can only ever be a hypothesis at that point.

## The protocol at a glance

```
1 boundaries → 2 map of work ⟲ → 3 find asobi → 4 placement → 5 forecast and control
                (until the price     collect                   per function:         forecast before
                 of exceptions       → premortem               transfer / mod /      (event, date,
                 stops changing)     → outgoing check          keep the person,      probability,
                                     → functions: confirmation + breakage signal     judge ≠ author),
                                       and weight                                    check after
                                     → sort
```

**The order of an analysis.** Inside the five steps, every change question ("can we switch off X", "can we give step Y to an agent") is answered by six moves, in this order. The first three are wide and cheap; the method proper is the second phase.

| # | Move | Where | Output |
|---|---|---|---|
| 1 | **Collect**: a short interview per role, the work chat, the documents | 3a (it also feeds steps 1–2) | [role interviews](templates/role-interview.md); material list with what was not available |
| 2 | **Premortem**: "the change was made, a month later things are worse: name the reasons" | 3b | a list of reasons, not yet findings |
| 3 | **Outgoing check**: what everything switched off, changed or handed over writes, sends or changes by itself, and who notices if it stops | 3c | [outgoing checks](templates/outgoing-check.md) |
| 4 | **Functions**: each reason and each outgoing row checked for traces, broken into functions (role, step, what it does), each with a confirmation level and a weight; "from words" gets no decision | 3d–3e | the function table |
| 5 | **Forecasts in the registry**: event, date, probability, a judge who is not the author; written before anything is decided (event forecasts: `ops judge add`; the judge resolves them with `ops judge resolve`, `ops judge score` compares with the opponents) | 5, recorded now | [forecast records](templates/forecast-record.md) |
| 6 | **Decisions and breakage signals**: per function, transfer / mod / keep the person, each with an owner, an outcome and a way to notice that it broke | 4, then 5 | decisions, signals, their own forecasts |

The answer to the question is one [task card](templates/task-card.md) in seven points.

The order is the method: process before technology, the outside of a step before its inside, what the work rests on before who does it, the fit of a performer before its price.

| Manifesto | Step |
|---|---|
| "I start not with the agent, but with what the work rests on." | 3. Find asobi |
| "One thing I hand to another person. Another I build into the process itself." | 4. Placement: the decision per asobi |
| "I put the agent where it is stronger. Where a script is enough, I put a script." | 4. Placement: matching |
| "Where there is no order, I bring order first." | 1–2, and the class "formalize first" |
| "Every number has a source. No data — I write 'no data'." | every step; enforced by the trust rules |

## Depth levels

The method runs at three depths. Each has its own output and its own limit on what it may claim. Pick the depth by the stakes of the decision, and say which depth was used in every output.

| Level | Time | What is done | Output | May claim | May not claim |
|---|---|---|---|---|---|
| **Express** | 1–2 hours | Step 1; collection at its smallest (one role interview per role touched, the documents at hand); a premortem; the outgoing check of what is switched off or changed; three questions of step 3 (who notices first if they stop; what stops first under work-to-instruction; what changes when they are away); a list of candidates | Boundaries of the step; premortem reasons; outgoing lists; a candidate list; "what to check" | "These are candidates. This is what to check next." | That an asobi exists or does not exist. That a place is replaceable. Any decision per asobi. |
| **Standard** | 1–3 days | Steps 1–4, and the forecast records of step 5 (written, not yet checked): all role interviews and the work chat, the map of work with priced exceptions, the journal, functions with confirmation and weight, asobi confirmed at least "medium", decisions per function with breakage signals | Task cards, asobi cards, role sheets with asobi-risk, the decision list, forecast records | "This asobi passed the test at this strength. This is the decision and its owner." | That a decision works. That a placement will pay. That a negative outcome was right (it is a forecast until checked). |
| **Full** | 2–4 weeks | All five steps: measurements, comparison of absence periods with similar periods, forecasts recorded before the change and checked after | Everything above, plus forecast records and their checks | "This forecast was recorded on date X and came true / failed." | Anything beyond the processes and periods measured. A general claim about the method. |

Express never gives the right to claim. It gives a list of what to check.

---

## Step 1. Boundaries

**Purpose.** Decide what is about to be given to an agent, and put the input and output of that work in order. Without an input standard an agent will not help. A person who receives a bad input usually notices and asks. An agent usually patches it quietly and produces a plausible output, faster and in parallel, so the input problem disappears from view. That is a kuse of the performer, not a fault, and the process has to be built for it.

**Input.** The founder's intent: which role or step they want to give to an agent, and why.

**Actions.**

1. Name the scope: the role, the steps, the performer today.
2. For each step: what is a valid input, who checks it at the entry.
3. What is a finished output. (The output standard of one step is the input standard of the next.)
4. Who silently repairs a bad input instead of returning it.

**Output.** A list of steps in scope, each with an input standard, an output standard and the known silent repairs.

**Template.** The "Boundaries" section of the [role sheet](templates/role-sheet.md).

**Computed today.** The share of items a step sends back; which steps have a non-standard input; a variant "input standard plus entry control" run against the base on the same random seeds; a direct comparison of that variant with "an agent on the raw input".

**Planned.** A counter of silent input repairs per step. Every silent repair, by a person or an agent, becomes a record in the exception flow of step 2. A growing counter means "fix the input".

**Interview.** What exactly gets repaired silently. By definition it is not in the log until the repair becomes a record.

**Honest limit.** The boundaries come from what people say and what the log shows. Silent repairs are, by definition, the part nobody reports. A clean boundary on paper is a hypothesis until the input counter or the journal shows it.

## Step 2. Map of work

**Purpose.** See the steps, the queues and the exceptions as they are done, not as they are imagined. Every exception is visible and has a price for the rest of the flow. Workarounds are not forbidden; they are made visible.

**Input.** The output of step 1; exports and logs if they exist; the interview.

**Actions.**

1. Draw the steps, who does each, in which hours, how long it takes, where work waits, who approves.
2. List the exceptions. For each: who allowed it, why, where the item went, how it ended.
3. Price each exception: what it brings, and what it costs the rest of the flow in throughput, waiting and losses.
4. Record workarounds as exceptions with a reason and an owner. Do not forbid them; the one exception is an abuse point (step 3e; [people.md](people.md)).
5. Find the constraint, and size approval against production (below).
6. Repeat 1–5. The map shows routes nobody called exceptions, and pricing an exception can move the constraint. Stop when the price of the exceptions stops changing from one pass to the next.

**Exceptions have a price.** A special order adds variability to shared queues. More variability at the same utilization means longer waiting for every other item. The margin of the special order is visible at the moment of the deal. Its cost is spread thinly over all other orders and appears on no invoice.

**Production is parallel, approval is sequential.** An agent is never saturated: its output has no ceiling, and the queue moves to whoever accepts the work. If the two are not sized against each other, drafts and replies pile up in front of the approver, age while they wait, and get redone or dropped. Approval is a separate step with its own capacity.

**Output.** The map of work; the exception list with a price per exception class; the constraint; the overproduction check; the classes of step:

| Class | Meaning | What to do |
|---|---|---|
| formalize first | no stable way of doing the step yet; often the cause is the input | boundaries, exception flow, then a rule; no agent yet |
| rule or script | the step is deterministic | a rule, a form, a routing table, a script |
| agent candidate | the process around the step is formalized, the step is the constraint, the work needs judgment | find its asobi (step 3), place (step 4), forecast (step 5) |
| no gain | an agent would work, but the process would not notice | nothing; record where the queue would have moved |

**Template.** The "Map and exceptions" section of the [role sheet](templates/role-sheet.md); the workspace `model.json` and `journal.md` (see [AGENTS.md](../../../AGENTS.md)).

**Computed today.** Whether exceptions are scattered; branches that split almost evenly with no rule; the price of an exception from a with-and-without run on the same seeds (the tool lists options: a surcharge no smaller than the cost to the rest of the flow, conversion into a standard class, or declining; it gives no verdict); the main constraint; the four classes; the overproduction check (agent output rate against approver capacity, the queue in front of the approver, stale work, a WIP-limit variant).

**Not computed.** The gain from merging scattered exceptions into one flow. The stopping rule of the loop is a convention; today the loop is run by hand by rerunning the command.

**Interview.** The reason for each exception and who sold it to the customer. Exceptions settled "in words". Telling judgment from an unwritten rule (a log shows both as spread).

**Honest limit.** The map covers recorded work and what people tell. Work done around the system shows up only as far as people report it. The stop rule "price stops changing" is a convention, not a proof of completeness.

## Step 3. Find the asobi

**Purpose.** The map answers "what is done at this step". It does not see what nobody did as an action: the performer got tired, was the only one, walked past, cared about their own name, went on holiday. Nor does it see what a component writes out by itself. Those are what the work rests on. Replace or switch off the performer and the declared work continues, while the function disappears without a signal.

**Input.** The map of work; the steps and components that may change, be switched off or be handed over; access to the people who do the work, under the rules of [people.md](people.md).

Step 3 has five parts, in this order. The first three are wide and cheap; the fourth is narrow and costly. Only the last one sorts; no decision about performers is made here.

### 3a. Collect: role interviews, the work chat, documents

Documents describe the declared work. What people do beyond it lives in their heads and in their chats. In the blind control runs of 30 Nov 2026, 25 of the 43 functions in the answer key were known only from interviews, and no run found them in the documents ([CHANGES.md](../../../docs/method/CHANGES.md#v4--30-nov-2026)). So collection is an explicit step with three sources, not a by-product of the map.

1. **Role interviews.** One short interview per role the change touches: the role that changes, the roles that hand it work, and the roles that read what it produces. Five to eight questions, each asked for the last concrete case: what do you do beyond the instruction; what breaks if you are away for a week; who notices first; where is it visible in the records; what do you write or send that others read. Template: [role interview](templates/role-interview.md).
2. **The work chat.** An export of the chat where the work is coordinated (a messenger group, a channel, a shared thread), for a recent period, with the consent required by [people.md](people.md). Read it for: requests that go past the system ("can you quickly…"); reminders and nudges (someone keeps the deadline); corrections ("not that one, the other"); one person answering for others; questions nobody answers; things done "as always" that no document mentions. Each becomes a candidate with a pointer to the message (a date, not a name).
3. **Documents.** Instructions, regulations, contracts, system settings, the exports and logs of steps 1–2. They give the declared work: what every candidate is compared against (test 2 in 3d).

Then collect candidates from all three, without judging them. Further sources:

- deviations from the imagined process in the journal or log;
- absences: what changes when the person is on holiday;
- channels that run past the system;
- rules that did not work, or worked the opposite way;
- different people in the same role (who does better, and how);
- circular questions: "who would be the first to notice if they stopped doing this?";
- "if we worked strictly by the instruction, what would stop first?";
- an agent understudy, if an agent already exists: run it alongside and see where it diverges.

The families, the lead kuse and the twelve interview questions are in [shadow-properties.md](shadow-properties.md#the-interview). Depth follows the stakes: six families for the founder, lead kuse by default, the full catalog for high-stakes substitutions.

**The search runs in both directions:** what the old performer's asobi held, and what the new performer's kuse will bring (the agent's kuse are listed under step 4).

### 3b. Premortem: the wide first pass

Before any candidate is examined, run a premortem. Ask the founder, and anyone who knows the work: **"The change was made. A month later things are worse. Name the reasons."** Write every reason down, without arguing and without sorting. A few minutes are enough; the point is breadth, not depth.

In the blind control runs of 30 Nov 2026 a premortem of about three minutes named mechanisms about as well as the full method did ([CHANGES.md](../../../docs/method/CHANGES.md#v4--30-nov-2026)). That is why it comes first: it is the cheapest wide coverage there is. What it lacks is checking, and the rest of step 3 supplies it:

1. for each reason, look for **traces** in the collected material (an interview case, a chat message, a log entry, a field, a document);
2. break each reason into **functions** (3d): which role, at which step, does what, with what confirmation;
3. a reason with no trace and no case stays **"from words"**: it is listed, with the question that would find a trace, and gets **no decision**.

A premortem reason is not a finding. It is a list of places to look. The technique is Gary Klein's ("Performing a project premortem", *Harvard Business Review*, 2007; cited from memory, not re-opened).

### 3c. The outgoing check

For everything that is switched off, changed or handed over (a service, a container, a script, a bot, a rule, an agent, a person), list **what it writes, sends or changes by itself**: where, in which field or channel, who reads it, and who would notice, and when, if it stopped.

The incoming side (what feeds a component) says what the component needs. Only the outgoing side says who needs the component. In the blind control runs of 30 Nov 2026 every run saw a webhook receiver as an incoming flow, and none asked what it wrote out; it also filled a field in the deals of the CRM that others read ([CHANGES.md](../../../docs/method/CHANGES.md#v4--30-nov-2026)).

The check is mandatory for every component in scope. "Nobody mentioned anything" is not an empty list; it is "not checked". Look at the records, not only at people: the component's code or configuration, the target system's change history, the logs of outgoing calls, the messages a bot sent. For a person, the outgoing side comes from questions 6–7 of the role interview and the records. Template: [outgoing check](templates/outgoing-check.md). Every row becomes a function in 3d.

### 3d. Functions: understand, confirm, test, weigh

Everything collected (candidates, premortem reasons, outgoing rows) is broken into **functions**: a carrier (a role, a group, a component), at a step, does something the work rests on. A candidate asobi usually has several functions; a mod gives back one. Terms: [terms.md](terms.md#function).

**Understand from the inside.** For each candidate, assume the person is rational from the inside. The behaviour is one of four cases:

1. they do not know something;
2. they know, but judge it wrongly;
3. we misread what they gain;
4. we do not see something hidden.

Cases 1 and 2 point to a **knowledge hole**. Cases 3 and 4 point to a possible asobi or a **workaround**. A third thing shows up here too: a **structural hole**, where nobody is at the place when needed. It is found from the map and from absences, not from one person's behaviour.

**Confirmation level of a function: is it actually done?**

| Level | What counts | What follows |
|---|---|---|
| **trace** | Seen in the records: a log entry, a field and its change history, a chat message, a document. Written with a pointer. | May be decided (step 4). |
| **case** | A named recent case from the carrier or a witness ("last Tuesday…"), no trace found yet. | May be decided; look for the trace. |
| **from words** | A general statement, a premortem reason, or what someone says about another person's work; no case and no trace. | **No decision.** Listed with the question that would raise it. |

**Strength of the effect: does the outcome change without it?**

| Strength | What counts |
|---|---|
| **strong** | A natural experiment: the carrier's absence gives a shift in the data, **compared with a similar period** (same season, same holidays, similar volume), **and** the presence data is reliable (who was actually there, on which days). Missing either condition: medium at best. |
| **medium** | In the model the function is removed, and the consequences diverge from the base, **and the conclusion survives a sensitivity check**: vary the assumption that drives it across its range; if the verdict flips, it stays weak. Or: a shift in the data that lacks a comparable period or reliable presence data. |
| **weak** | Only from words, or a model result that flips under the sensitivity check. Recorded as an assumption. |

**Expect medium and weak.** Strong confirmation is rarely available: absences are confounded by season, and presence records are often unreliable. Most findings will be medium or weak. That is fine as long as each is labelled with its strength.

**Weight: how much does the outcome depend on it?** Every function gets a weight, **high / medium / low / unknown**, written with what it is confirmed by: the strength of the effect above, and its basis (a data shift, a model variant with its sensitivity check, the consequences named in cases, or "estimate from words"). A weight is an ordinal estimate, never more certain than its basis. "Unknown" is a valid weight and a gap. Weight sets the order of work in step 4: high-weight functions are decided first, and a high weight resting on words is the first thing to confirm.

**The opening test.** The knowledge is passed on, and the benefit stays with the other person. Then it was knowledge, not an asobi of this person. Record it in the system (a rule, a note, a field), and close the candidate.

**The asobi test.** A candidate becomes an asobi only if all four hold:

1. it is an action, a habit, a decision right or a property of a **specific carrier** (a person, a group or a role) **at a specific point** of the process;
2. it is **not** in the instruction and not in the system;
3. without it the outcome **observably changes**: an error, a delay, a lost client, growth. "No effect observed" and "effect not measured" are different answers;
4. the change is confirmed at least **"medium"**.

Fails (3) because no effect was observed when it was looked for: a habit, not an asobi. Fails (3) because the effect was not measured: an **untested candidate**, not a habit. Fails (4): it stays a candidate. Details in [terms.md](terms.md#the-asobi-test).

**A declared function still needs a decision when its performer is switched off.** A function that fails test 2 (it is in the system, like the field a container writes) moves with the task only if the task moves. When the component is switched off rather than replaced, nothing carries the function, and it goes to step 4 like an asobi.

**The negative outcome.** The method must be able to say "no asobi found; the place is replaceable". This is recorded as a forecast (step 5): "after the re-placement nothing breaks or stalls on this step". If something breaks, the method was wrong, and the error goes into [CHANGES.md](../../../docs/method/CHANGES.md). A negative outcome is not allowed at express depth (see "Depth levels"), nor while the outgoing check of a component in scope is "not checked".

### 3e. Sort

| What it is | What follows |
|---|---|
| **knowledge hole**: someone does not know, or judges wrongly | information or feedback; not an asobi decision |
| **structural hole**: nobody is at the place when needed | a placement question for step 4: who or what should be there |
| **asobi**: passed the test | protective (it catches errors) or generative (it gives growth); goes to step 4 |
| **declared function of a performer that is switched off** (from 3c) | goes to step 4: who or what carries it now, or accept the loss knowingly |
| **from words**: no case, no trace | no decision; listed in the gaps with the question that would raise it |
| **workaround**, or holding on to knowledge | make it visible; first remove the benefit of holding on, then review the role |
| **workaround of a system defect**: the system lacks a way to do something legitimate | fix the system so the legitimate way exists; the workaround may benefit both the person and the process and still spoil the data |

**Visible, not forbidden, with one exception.** The default for every workaround is to make it visible, not to forbid it. Visibility alone is not enough at an **abuse point**: the workaround starts to pay the person more than it serves the process, or it hides other work. There a restriction or a ban is right. Rules: [decisions.md](decisions.md#before-the-table-holes-and-workarounds).

**Output.** The collected material, and what was not available; the premortem reasons, each with its traces; the outgoing list of every component in scope; the function table (carrier, step, what it does, confirmation level, weight and what confirms it); the asobi list for each step in scope, each with its carrier, point, kind, all its functions, its strength of confirmation, and its test result; the candidate list; the holes and workarounds with what follows.

**Template.** The [role interview](templates/role-interview.md), one per role; the [outgoing check](templates/outgoing-check.md), one per component; the [asobi card](templates/asobi-card.md), one per candidate; points 1–3 of the [task card](templates/task-card.md).

**Computed today.** Nothing. Collection, the premortem and the outgoing check are interview and reading work. Some model variants can serve as "medium" confirmation of an effect: remove the function in the model and compare on the same seeds.

**Planned / proposed.** Candidates per step from the log: working pauses, shift curves, who initiates returns, implicit uniqueness of a resource, worn approvals, the effect of an absence. Reading a chat export for the patterns of 3a. Listing a component's writes from its configuration. None is implemented.

**Honest limit.** An asobi can always be found in hindsight. The test makes the claim checkable, not true. Without a comparable period and reliable presence data, "strong" is not available. A model-based "medium" is only as good as its sensitivity check. A premortem names what people can imagine; what nobody imagines is found, if at all, by the outgoing check and the records. A chat holds what people wrote, not what they did. What people hide is not found; the safety rules exist to reduce hiding, not to remove it.

## Step 4. Placement

**Purpose.** Match each step with a performer, and decide for each asobi what happens to it.

**Input.** The map of work (step 2); the function table and the asobi cards (step 3); the forecasts already recorded from the premortem (step 5).

### 4a. Match performers to steps

Three moves, in this order:

1. **Kuse.** The kuse the step needs, including the asobi kept or given back, are matched with the kuse of the performer. A step that needs someone to answer for it by name needs punishability. A step that must give the same answer every time needs a rule. A step that must not see a fact needs a performer that can be kept ignorant of it.
2. **Verifiability.** Among the performers that fit, take the most verifiable: the one whose work is easiest to check by its outcome. A rule or a script is usually more verifiable than an agent, and that is the only reason it often comes first.
3. **Price.** Price decides last, among performers that fit and can be checked.

A human is not "the last and most expensive resort". A human is the performer whose kuse the step needs. The same holds for an agent: it belongs where its kuse are what the step needs.

**If parallel work cannot give even ×2, use one performer or a checkpoint.** The sequential share is `s = critical path / total work`. With `n` performers the speed-up cannot exceed `1 / (s + (1 − s) / n)`, and never passes `1 / s` (Amdahl, 1967; Brooks, 1975; standard references we did not re-open). `1 / s ≤ 2` means `s ≥ 0.5`. ×2 is the default; a required speed-up `k` gives the threshold `s ≥ 1 / k`. Kyle Mathews applied this to AI agents in February 2026 ("Amdahl's Law for AI Agents"); we use his formulation with credit.

### 4b. Decide for each asobi

For each asobi, and for each declared function of a performer that is switched off, one of three. Take the functions in order of weight, highest first. A function at "from words" gets no decision until it has a case or a trace.

1. **Transfer**: the asobi moves to another living carrier, while the old carrier is still near.
2. **Mod**: a change to the process that gives back the function of the asobi. Kinds: a rule, a restriction (information is taken away), a script, an agent, a physical change (move the rack, change the form, add a stop).
3. **Keep the person** in the place where the asobi works.

The decision table, with tie-break rules, is in [decisions.md](decisions.md). A mod with no owner, or no outcome to verify it by, is not a mod yet, and the step is not ready.

**Every decision has a breakage signal.** Say how anyone will notice that the decision broke, without someone watching: what shows it (an empty field, a queue, a message that stops coming, a number), where, who sees it, and how soon. The outgoing check names the readers who would notice; where nobody would notice, or only after a month, the signal has to be built (a check that stops the work or raises an alarm when the field stays empty). A decision without a breakage signal is not ready, like a mod without an owner.

**Without asobi, the place is replaceable, not the person.** The person is moved to where their kuse works. This is a commitment to re-placement, not to dismissal (see [people.md](people.md)).

**Mods that hold.** From durable to fragile: remove the capability → a constraint at the resource → a default delay before the irreversible step → a signal on deviation → enforced absence with a handover → an independent blind check → a request for confirmation → a right that has to be exercised → training and reminders. What acts on the world holds; what acts on attention wears out. Rules: [shadow-properties.md](shadow-properties.md#rules-for-mods-that-hold).

### 4c. Asobi-risk of the role

For each role, the asobi-risk is an ordinal level (none / low / medium / high), always printed with what it is made of: how many asobi, how many without a second carrier, how many confirmed strongly, how many with a decision. Several asobi on one person is a separate risk. It is an estimate, not a measurement. Definition: [decisions.md](decisions.md#asobi-risk-of-a-role).

### The agent's kuse

Three to check for every agent placement:

- **It is copied together with its mistake.** Copies fail together, so a check of one copy by another is not an independent check. Use a checker of a different origin, a handover, a checkpoint.
- **It is never saturated.** Output has no ceiling, and the queue moves to whoever accepts the work (the overproduction of step 2).
- **It quietly patches a dirty input.** Every silent input fix must be logged into the exception flow of step 2; a growing counter means "fix the input".

These are stated in the same tone as a person's fatigue or shame.

**Output.** A placement per step; a decision per asobi and per function, with its owner, the outcome by which it is checked, and its breakage signal; the asobi-risk per role; the list of actions: where a transfer, where a mod, where a script, where order first.

**Template.** The "Decision" section of the [asobi card](templates/asobi-card.md); point 6 of the [task card](templates/task-card.md); the "Asobi-risk" section of the [role sheet](templates/role-sheet.md).

**Computed today.** Comparison of placements on the same random seeds: an agent on a step against the base, a script against an agent, an entry control, a WIP limit. The agent's numbers are labelled assumptions with ranges, and the tool says whether the verdict holds at each end of each range.

**Not computed.** The matching itself; the decision per asobi; the asobi-risk; the sequential share and the ×2 rule.

**Honest limit.** A decision is a judgment until step 5 checks it. A mod gives back one function; an asobi usually had several, so every function is written down first. The matching is done by a person or an agent, not by the tool.

## Step 5. Forecast and control

**Purpose.** Make the method checkable by reality, and build control that does not depend on someone watching.

**Input.** The premortem reasons that found a trace (step 3), before step 4; the decisions of step 4, after it.

**Actions.**

1. **Before anything is decided**, record the forecasts of the change as proposed: for each premortem reason that found a trace, one observable **event**, a **date** by which it happens or not, the author's **probability**, and a **judge who is not the author** (named now, able to see the source of the event). A forecast without a named judge is not recorded. Register each one with `ops judge add`.
2. **Before the re-placement**, record a forecast for each decision: what will break or stall without the asobi, what each transfer and each mod will give back, and its breakage signal. Also record negative outcomes ("no asobi; nothing breaks"). Model forecasts of a metric go through `ops forecast record`; event forecasts go into the judgment registry with `ops judge add` (the [forecast record](templates/forecast-record.md) lists the fields to think through); a registered forecast is never edited, a correction is a new record.
3. **After**, the judge checks against the facts at the agreed date. Model forecasts: `ops forecast check`. Event forecasts: the judge sets the outcome with `ops judge resolve` (yes / no / cannot say); `ops judge score` compares the author's probabilities with the opponents'.
4. **Control without attention.** Assume the human is hardly watching. Divide the work so that a re-check is not needed. Show only what the decision needs.
5. **The forecast registry checks the method itself.** A failed forecast is an entry in [CHANGES.md](../../../docs/method/CHANGES.md) if it shows a fault in the steps or the terms.
6. Set the re-check triggers (see [validation.md](validation.md#re-check-triggers)).

Five constructions of control without attention:

1. **Provenance.** Every number carries an interval and a source, enforced by a test-time guard.
2. **Gated recommendation.** The word "recommend" appears only when the model has passed a backtest on held-out data and rests mostly on measured inputs.
3. **Diverse checks.** A second checker of the same origin repeats the first one's error. Prefer a different mechanism over more of the same.
4. **Built-in misunderstanding signals.** An input that fails its schema stops the step; a statement without a source is marked as an assumption; zero questions where questions are normal triggers a sample check; people who do not complain are surveyed and compared with those who do.
5. **The number of attempts is part of the result.** "Passed on the seventh attempt" and "passed" are different statements.

**Output.** Forecast records with their judges; their checks; the re-check triggers; the [task card](templates/task-card.md); the [founder summary](templates/founder-summary.md).

**Template.** The [forecast record](templates/forecast-record.md); the [founder summary](templates/founder-summary.md).

**Computed today.** The forecast registry (append-only, hash-chained: a forecast cannot be quietly adjusted once the outcome is known); the judgment registry for event forecasts with a probability and a judge (`ops judge add` / `resolve` / `score`, the author's Brier score against the opponents'); provenance and the gate for every command.

**Planned.** The misunderstanding signals ("we are trying this"); attempts per item, the origin of the checker, the length of a chain without a checkpoint.

**Honest limit.** No live forecast about an agent placement has been registered yet. A forecast that came true on one process says nothing about another.

## What the founder gets

- a task card per change question: what will stop, what will not break, the decision and the breakage signal for each function, what is missing;
- the map of asobi on the map of the process;
- the asobi-risk of each role;
- the list of actions: where a transfer, where a mod, where a script, where order first;
- the gaps: what is missing before anything can be claimed.

The map of asobi and the asobi-risk are outputs of the method today, written by hand in the templates. The tool does not compute them yet; that is planned for later versions. The one-page form: [templates/founder-summary.md](templates/founder-summary.md).

---

## Worked example: a synthetic service desk

**This case is synthetic.** Every number in the model, including all step times, is an assumption of the case author, not a measurement and not client data. It illustrates the mechanics and proves nothing about real businesses. Accordingly the tool prints every class below as a hypothesis ("measured 0 of N key numbers") and names what to measure.

The example covers steps 1 and 2, plus model comparisons that belong to step 4 (an entry control, a WIP limit, an agent on a step). Finding asobi (step 3) and the decision per asobi are interview work, and a synthetic case has nobody to ask.

The process: 20 requests per hour; a sorting step; a first line of three people answering typical questions; one senior person who approves every answer; a small claims desk; a documents desk. Run settings: seed 1, 5 replications, window 100 to 1100 hours; intervals are 95 % over replications. The CLI text is currently Russian; the numbers below are quoted from the real output of `ops agent-fit` and the meaning is translated.

**Base.** Throughput 15.09 per hour [14.99; 15.2], 24.5 % of requests lost [23.91; 25.1], mean time through the process 1.617 h [1.533; 1.7]. The first line is the main constraint.

**Step 1, boundaries.** The claims desk sends 25 % of its items back for clarification. Two variants on that step:

| Variant | Change in mean time through the process |
|---|---|
| Input standard plus entry control (returns 25 % → 6.25 %, an assumed effect) | −0.2711 h [−0.3355; −0.2068], −16.8 % |
| An agent on the raw input | −0.1329 h [−0.2102; −0.05566], −8.2 % |

The input standard beats the agent on raw input; the paired difference is 0.1382 h [0.1222; 0.1543] in favour of the standard. The claims step is classified "formalize first", with the cause named as the input. Where there is no order, order comes first.

**Step 2, exceptions.** Three exception routes from three steps, one with no named reason: scattered. The price of the "VIP" exception (5 % of the flow, answered out of turn): it brings 0.937 requests per hour [0.9009; 0.9731], and it costs the rest of the flow 0.82 requests per hour [0.7859; 0.8541], 0.1422 h of extra time each [0.1099; 0.1745], and 3.364 percentage points of losses for the whole flow [3.166; 3.562]. No verdict is given, only the three options.

**Step 2, the trap.** An agent on the first line looks like the obvious move, and for the process as a whole it is an improvement: throughput +2.753 per hour [2.668; 2.837], which is +18.24 %, and losses down by 13.78 points. But the queue moved to the senior approver: from 1.311 items [1.232; 1.39] to 11.75 [11.33; 12.17]. Under the assumed agent numbers the agent can deliver 26.19 answers per hour [13.1; 52.38]; the approver clears 14.29 [11.9; 17.86], 1.833 times less. 12.3 % of submitted answers [11.95; 12.65] go stale waiting for approval. In the base, the first line's limited capacity also rationed what reached the approver; the agent has no such ceiling.

A WIP limit of 3 in front of the approver, a mod of the rule kind, brings the approver's queue to 2.598 [2.573; 2.623] and stale work to 2.967 %. The queue reappears upstream, where it is created (0.2628 → 2.854). Against the variant without the limit the tool's verdict is **mixed**, and it says so: mean time −0.2285 h, but throughput −0.2184 per hour, losses +1.124 points, and profit worse. The limit does not cure overproduction for free. It makes its price visible; the remaining remedies are review by risk, quality rules at the entry, and unloading the approver.

**Classes.** First-line answers: agent candidate. Claims: formalize first. Approval: agent candidate, but the verdict flips to "indistinguishable from base" if the escalation share is 0.4, so that number is the first thing for a pilot to measure. Sorting: a rule or script is enough, and an agent gives the process no more than a script. Documents: no gain.

## The tool is a performer too

The tool that runs this method is itself a performer, and it has a kuse of its own: **it sees only what is recorded.** Work done around the system (a phone call, a favour, a fix made in passing) does not exist for it. A tool that forgets this will report "no problems found" about exactly the work it cannot see. Most asobi live in that unrecorded part, which is why step 3 is an interview.

The method answers in four parts.

1. **The judge judges forecasts, not people.** The tool's verdicts are about a model and a prediction. It does not rate performers.
2. **The judge of the judge is reality.** Every forecast goes into a registry, model forecasts through `ops forecast record` / `ops forecast check`, event forecasts through `ops judge add` / `ops judge resolve`: written down **before** the change, checked against what happened **after**.
3. **The blind spot is reduced by design.** Ignorance as a design tool (next section) routes the path to the needed information through the system, so that more of the work leaves a record. Workarounds are allowed, but they are formalized and visible (step 2).
4. **What stays invisible is stated as a gap.** The tool lists what it could not see as open items, never as "no risks found".

In one line: **impartial about what it sees, honest about what it does not, checked by reality through the forecast registry.**

## Ignorance as a design tool

The restriction is the kind of mod most often overlooked, because it adds nothing. Information can be routed so that the visible path to it runs through the system that records the work.

The author's example comes from a fulfilment warehouse. If the customer tells the worker which cell the parcel is in, the worker goes straight to the cell and enters nothing in the database. If the customer does not know the cell, the worker has to open the database to find it, and records the work on the way. Nothing was forbidden and nobody was trained. The worker's ignorance of the cell is what makes the record happen.

The principle: **the path to the needed information passes through the system that records the work.** Show what is needed for the decision, but not a shortcut around the record. It applies to agents directly, and often more easily than to people, because an agent's access to information can be set by construction. An instruction to "disregard" a fact does not work as isolation, for people or for agents; a wall does.

Nearest relatives, which we credit and do not claim to improve on: **blind receiving** and blind counts in warehouse and audit practice; **forcing functions** (Norman, cited from memory); **poka-yoke** (Shingo; see "On whose shoulders"). In blind receiving the aim is an independent count; here the aim is to make the recording system the only path to the information. In our review of 28 Nov 2026 we did not find this used as a design principle for processes with agents.

## Where masters come from

A master used to grow on the apprentice's rough work: the trainee was needed as a second pair of hands, and learning was a by-product of that need. That by-product is a generative asobi of the novice. When the rough work goes to a performer that does it better than a novice, the result improves at once and the supply of masters stops, with a delay equal to the length of an apprenticeship (Beane, 2019; see "Development in the work" in [shadow-properties.md](shadow-properties.md)).

The method's position is not to hold the skill by the old means. **The skill must be trained on other material and in other settings**, outside the flow of work. How to do that well is open; the research we found documents the problem and gives no tested design.

## It is not jobs that disappear, it is places

A job is a bundle of places: points in a process where an asobi of a performer holds the order. When a new performer arrives, some of those places move and some stay, and the job is redrawn along that line. Take the accountant. The postings go to the machine: they are deterministic, and a rule carries them better. The place "sign and answer to the tax authority" stays with a person, because it rests on punishability (the Stake family). The forecast registry checks places inside concrete processes. Any claim about the labour market as a whole is an inference from that data and is stated as an inference. Today the registry holds no live placements, so the accountant is an illustration of the reasoning, not a finding.

## Why not let the model figure it out

The strongest objection to step 1 is Ethan Mollick's essay "The Bitter Lesson versus The Garbage Can" (July 2025). Companies spend months mapping messy processes before deploying AI; what if that is backwards, and it is enough to define a good outcome and let the agent find the path? He leaves the question open. It deserves a direct answer.

The bitter lesson (Sutton, 2019) holds where millions of trials can be run against a fixed and verifiable reward: games, code with tests. In a business the reward is the reaction of people, and three things change.

1. **Trials are few and costly.** There is no replay on customers and staff.
2. **The environment reacts to the experiment.** Observation changes behaviour (the Hawthorne studies). A measure that becomes a target stops measuring (Goodhart; Campbell). A regularity found under one policy shifts when the policy leans on it (the Lucas critique).
3. **The most effective mechanics are pushed to extremes and break.**

So as long as the beneficiary is a human, the boundaries of the process are set by design and not learned. Mollick's argument concerns how an agent reaches an outcome. Steps 1–4 concern what must stay true around the agent, whichever path it takes: the asobi it does not carry are given back by design.

**The honest boundary.** Where the beneficiary is not a human, machine to machine with a verifiable reward, Mollick may be right, and the design effort there can be lighter. This is the author's position, not an experimental result. Of the references in this section we read Mollick's essay in full; the others are standard and were not re-opened.

## On whose shoulders

The asobi idea is close to ideas described long ago. We say so first.

**Four large debts** (from the first version of this document):

- **Lisanne Bainbridge, "Ironies of Automation"** (*Automatica*, vol. 19, no. 6, 1983, pp. 775–779). Automating a process can expand the problems of the human operator instead of removing them. Step 5 ("the human is hardly watching") and the point about atrophying skill stand on this paper.
- **Shigeo Shingo, poka-yoke** (*Zero Quality Control: Source Inspection and the Poka-Yoke System*, English edition 1986). Make the error impossible or immediately visible at its source, by the construction of the work. Step 1 (control at the entry), the restriction and physical kinds of mod, and "what acts on the world holds" are in this line. A poka-yoke is a mod of the restriction or physical kind.
- **Lean and the Theory of Constraints.** Overproduction is a waste, work in progress is limited, a problem is made visible (Ohno; Womack & Jones). The throughput of the whole is set by its constraint (Goldratt, *The Goal*, 1984). Step 2 is these ideas applied to agents and approvers.
- **Chesterton's fence** (G. K. Chesterton, *The Thing*, 1929). Do not clear away a fence until you can say what its use is. This is the closest relative of the asobi check.

Bainbridge's and Shingo's publication details and the source of Chesterton's passage were confirmed by search on 28 Nov 2026. The Lean and Goldratt references are standard and were not re-opened.

**The near relatives of the protocol.** Each was checked by web search on 28 Nov 2026 for author, work and year. Tags follow [shadow-properties.md](shadow-properties.md#source-tags): **[verified]** means the publication details and the main idea were confirmed, usually from a catalogue record, an abstract or a reliable secondary account; the full texts were not re-read. The summaries are ours.

| Idea | Source | What we take | Tag |
|---|---|---|---|
| Work-as-imagined vs work-as-done; Safety-II (study what goes right, not only what goes wrong) | Erik Hollnagel, *Safety-I and Safety-II: The Past and Future of Safety Management*, Ashgate, 2014, ISBN 978-1-4724-2308-5 | Step 3a collects deviations from the imagined process. A protective asobi is a useful deviation. | [verified] |
| FRAM: performance varies, and variability is the source of both success and failure | Erik Hollnagel, *FRAM: The Functional Resonance Analysis Method*, Ashgate, 2012, ISBN 978-1-4094-4551-7 | An asobi is described by its functions, not by its form; a mod gives back a function. | [verified] |
| Socio-technical systems: the social and the technical are designed together | E. L. Trist and K. W. Bamforth, "Some social and psychological consequences of the longwall method of coal-getting", *Human Relations* 4(1), 1951, pp. 3–38 | A change of technology removes social functions nobody listed. This is the oldest form of "asobi do not transfer". | [verified] |
| Principles of socio-technical design, including minimal critical specification | Albert Cherns, "The principles of sociotechnical design", *Human Relations* 29(8), 1976, pp. 783–792 | Specify only what is critical; leave the rest to those who do the work. This is why workarounds are made visible, not forbidden. | [verified] |
| Tacit knowledge: "we can know more than we can tell" | Michael Polanyi, *The Tacit Dimension*, 1966 | People do not name their asobi; the search asks about cases, not about the job. | [verified] |
| SECI: tacit and explicit knowledge convert into each other | Ikujiro Nonaka, "A dynamic theory of organizational knowledge creation", *Organization Science* 5(1), 1994, pp. 14–37; I. Nonaka and H. Takeuchi, *The Knowledge-Creating Company*, Oxford University Press, 1995 | The opening test of step 3d: if passed knowledge keeps its benefit with another person, it was knowledge (externalised), not an asobi. | [verified] |
| Cognitive Task Analysis; the Critical Decision Method (interviews about concrete incidents) | G. A. Klein, R. Calderwood and D. MacGregor, "Critical decision method for eliciting knowledge", *IEEE Transactions on Systems, Man, and Cybernetics* 19(3), 1989, pp. 462–472; B. Crandall, G. Klein and R. R. Hoffman, *Working Minds: A Practitioner's Guide to Cognitive Task Analysis*, MIT Press, 2006 | Interviews by cases ("last Tuesday"), not by "describe your job". | [verified] |
| Local rationality: people do what makes sense to them at the time, given their goals, attention and knowledge | Sidney Dekker, *The Field Guide to Understanding 'Human Error'*, Ashgate (2006; 3rd ed. 2014). Secondary sources trace the principle to Herbert Simon (1969), which we did not check. | The basis ("a person is rational from the inside") and step 3d. | [verified] for Dekker; (unverified) for Simon |
| Positive deviance: a few people in a group solve the same problem better with the same resources | Richard Pascale, Jerry Sternin and Monique Sternin, *The Power of Positive Deviance*, Harvard Business Press, 2010; the Sternins' work in Vietnam with Save the Children from the early 1990s | Step 3a source "different people in the same role". A generative asobi is often found this way. | [verified] |
| Premortem: imagine the plan has failed and name the reasons | Gary Klein, "Performing a project premortem", *Harvard Business Review*, 2007 | Step 3b: the wide first pass, before the method checks each reason for traces. | (unverified) |
| Circular questions | M. Selvini Palazzoli, L. Boscolo, G. Cecchin and G. Prata, "Hypothesizing–circularity–neutrality: three guidelines for the conductor of the session", *Family Process* 19(1), 1980, pp. 3–12 | The question "who would be the first to notice if they stopped doing this?" is a circular question in this sense. | [verified] |

**Further near relatives** (added after a prior-art review on 30 Nov 2026). These describe parts of the method under other names; the method should be read as applying them, not as discovering them. Publication details were checked against Crossref, arXiv or the publisher's PDF on 30 Nov 2026; the summaries are ours.

| Idea | Source | What it covers in Nercy | Tag |
|---|---|---|---|
| Organizational citizenship behaviour: discretionary behaviour beyond the formal role, not recognized by the reward system, that keeps the organization working | Dennis W. Organ, *Organizational Citizenship Behavior: The Good Soldier Syndrome*, Lexington Books, 1988 | The first half of the asobi definition: useful to the work although no instruction mentions it. What the method adds is the carrier, the point in the process and the test of effect. | [verified] |
| Variability buffering: variability in a production system is buffered by some combination of inventory, capacity and time | W. J. Hopp and M. L. Spearman, *Factory Physics*, 3rd ed., McGraw-Hill, 2008 | An asobi often acts as a buffer of capacity or flexibility in human form; removing it moves the cost of variability to stock, waiting or losses. | [verified] |
| Function allocation is a design decision, and allocating functions creates new coordination work | K. M. Feigh and A. R. Pritchett, "Requirements for effective function allocation: a critical review", *Journal of Cognitive Engineering and Decision Making* 8(1), 2014, pp. 23–32 | Step 4: a decision per function, not per job. | [verified] |
| Coactive design: allocating tasks is not enough; the interdependence between human and machine must be designed | M. Johnson, J. M. Bradshaw, P. J. Feltovich et al., "Coactive design: designing support for interdependence in joint activity", *Journal of Human-Robot Interaction* 3(1), 2014, pp. 43–69, doi:10.5898/JHRI.3.1.Johnson | A caution for step 4: a decision per asobi can cut a practice whose parts depend on each other. | [verified] |
| Knowledge loss risk: for each employee, an attrition risk factor (expected leaving date) combined with a position risk factor (criticality of knowledge and skills), then a transfer plan | IAEA, *Knowledge Loss Risk Management in Nuclear Organizations*, Nuclear Energy Series NG-T-6.11, Vienna, 2017 | Step 4c, the asobi-risk of a role, and the decision rows for a leaving carrier. The method's object is a function of a carrier rather than a position. | [verified] |
| Hyrum's law: with enough users of an interface, all observable behaviours of the system will be depended on by somebody | Hyrum Wright, hyrumslaw.com; also in T. Winters, T. Manshreck and H. Wright, *Software Engineering at Google*, O'Reilly, 2020 | An agent's asobi: behaviour nobody ordered that a neighbouring step or a person relies on. | [verified] for hyrumslaw.com |
| An update that improves a model's accuracy can still break a human–AI team that relied on the old behaviour | G. Bansal, B. Nushi, E. Kamar, D. S. Weld, W. S. Lasecki and E. Horvitz, "Updates in human-AI teams: understanding and addressing the performance/compatibility tradeoff", *AAAI* 33, 2019, pp. 2429–2437, doi:10.1609/aaai.v33i01.33012429 | The re-check trigger "the agent changes version" in [validation.md](validation.md#re-check-triggers): a new version is a change of carrier. | [verified] |
| Regression testing for evolving LLM APIs: version the model and the prompt, test by data slices, allow for non-determinism | W. Ma, C. Yang and C. Kästner, "(Why) Is My Prompt Getting Worse? Rethinking Regression Testing for Evolving LLM APIs", CAIN 2024, arXiv:2311.11123 | How the agent's asobi cards can become regression cases checked at each version change. | [verified] |
| Performer properties as parameters of a discrete-event simulation of human work (IMPRINT, US Army Research Laboratory) | C. Samms, "Improved Performance Research Integration Tool (IMPRINT): human performance modeling for improved system design", *Proceedings of the HFES Annual Meeting* 54(7), 2010, pp. 624–625 | The tool's treatment of a performer's kuse as parameters of a step, which IMPRINT has done for people for decades. | [verified] |

## What is new in Nercy

Against this background, Nercy adds four things. Each is a claim that can be withdrawn if a reader shows it is described elsewhere.

1. **Agents have kuse too, and asobi do not transfer with tasks.** The literature above is about people and machines in general. Nercy states the agent's kuse in the same terms as a person's (never saturated, wrong with confidence, copied with its mistake, patching a dirty input), and checks before every substitution which asobi the new performer will not carry.
2. **A decision per asobi.** Not "keep the fence" or "remove it", but one of three for each asobi: transfer, mod, or keep the person, with a decision table and tie-break rules ([decisions.md](decisions.md)).
3. **Number honesty and a forecast registry.** Every number has a source and an interval; a recommendation passes a gate; every placement and every negative outcome is a forecast written before and checked after, in an append-only registry. The method can be wrong, and the error is visible.
4. **The user of the method is the founder's agent.** The protocol is written for an AI agent to run on the founder's behalf, with the `ops` tool, so that the method itself is a place where an agent works under the rules it describes.

## What is ours and what is not

Almost every ingredient is established. The list of ancestors is long, and we would rather name them before a reader does.

**Ancestors (from the first version).**

- Chesterton (1929): the fence.
- Merton, *Social Theory and Social Structure* (1st ed. 1949; enlarged ed. 1968, ch. III, "Manifest and Latent Functions"): mechanisms have latent functions nobody intended or acknowledges.
- Dekker & Woods, "MABA-MABA or Abracadabra? Progress on human–automation co-ordination" (*Cognition, Technology & Work* 4(4), 2002, pp. 240–244): the "substitution myth". Putting a machine in a person's place does not leave the rest of the system unchanged. The related work of Sarter, Woods & Billings (1997) is on "automation surprises", not on the substitution myth itself.
- Bainbridge (1983): the ironies of automation.
- Surden (2007): latent structural constraints. Protections that rested on cost vanish silently when technology removes the cost.
- Sellen & Harper (2002): practices rest on the properties of paper; a replacement must reproduce the properties, not the look.
- Latour (1988, 1992): norms delegated to things, such as the door-closer and the speed bump.
- HSE CHIS7 (2003): a formal check before organizational change, mapping tasks and individuals from the old organization to the new.
- Hammer (1990): do not automate a broken process. Goldratt: throughput is set by the constraint.
- Wilson & Perumal (2009): complexity costs, on which the price of an exception builds.

Our research notes opened HSE CHIS7 in full; Merton, Woods, Surden, Sellen & Harper and Latour were checked through abstracts or reliable secondary accounts. Hammer, Goldratt and Wilson & Perumal are carried over from the project's existing methodology documents. Hollnagel is now in the table above.

**Recent neighbours (2025–2026).**

- Mathews, "Amdahl's Law for AI Agents" (2026): the formula of step 4.
- Jansen, Lean Enterprise Institute (2026): jidoka, poka-yoke and review-debt limits for coding agents.
- adyog WebPulse, "AI Agents Are Testing Limits Built on Human Slowness" (2026), and Tallam in CIO.com (2026), who calls the same thing an "accidental safety property". This is the closest prior statement of the asobi idea for agents.
- Winter (2026): six questions about decision rights before an agent acts.
- "Automation Auditor" (aicompetence.org, 2026): a six-step procedure with a "standardize first" outcome.
- Microsoft's "Core business process transformation pattern" (2026): redesign before you automate.
- Calvanese, Dumas and colleagues, "Agentic BPM: A Research Manifesto" (2026), and Yang and colleagues on agentic process mining (2026), read by abstract only.
- Garicano, Li & Wu (2026): jobs as bundles of tasks that are costly to separate; read by abstract only.

**What we claim.** In our review of 28 Nov 2026 we did not find these assembled elsewhere:

1. **The assembly** of known ideas into one ordered protocol for placing AI agents in a business process, with a decision per asobi.
2. **The extended catalog of kuse,** including the agent's, applied to replacing a performer inside a business process.
3. **Ignorance as routing**, as a general design device for processes with agents.
4. **The price of an exception** as a number assigned to each exception before the decision.
5. **An executable tool** that computes part of this from a process model and event logs, with provenance, a gate on its own wording, and a forecast registry.

That review was targeted, not systematic. It ran in English-language search, did not reach paid reports or books, and found no German or Japanese sources on Lean and AI, which is a gap in the search and not evidence of absence. If any of the five turns out to be described elsewhere, the claim should be withdrawn and the reference added. None of this is a claim to a new science; it is an assembly and a tool.

## Limits

- **No live validation.** No registered live forecasts for agent placements exist. The uses on real processes so far were a private retrospective pilot with one coder, which forced v3, and blind control runs on two private processes, which forced v4 ([CHANGES.md](../../../docs/method/CHANGES.md)); neither is evidence for the method. The validation protocol is written ([validation.md](validation.md)); no results exist.
- **No inter-rater test.** Whether two people find the same asobi on the same process is unknown.
- **The blind control runs are not validation.** On 30 Nov 2026 runs without access to the interviews were compared with an answer key built from them, on two private processes. They showed where the method was blind (functions known only from interviews; the outgoing side of a component) and that a short premortem named mechanisms about as well; they forced v4 ([CHANGES.md](../../../docs/method/CHANGES.md)). They say nothing about whether the method predicts. The premortem's equal showing is also a standing question to the method: what it adds beyond a premortem has to be shown case by case ([validation.md](validation.md#4-case-protocol)).
- **No prospective case.** "This mechanism had a carrier" is always confirmable in hindsight. The method needs at least one case where the asobi question, asked before a substitution, predicted a loss that an ordinary task mapping missed.
- **Steps 3 to 5 are mostly checklist today.** Boundaries, exceptions, exception price, overproduction and the four classes are computed. The asobi search, the decision per asobi, the asobi-risk, the matching, the sequential share with the ×2 rule, the stopping rule of the map loop, and the misunderstanding signals are not.
- **The tool sees only what is recorded.**
- **The agent's own kuse are reasoning,** drawn from how agents are built and from analogies, not from measurements on live processes.
- **The depth levels' times (1–2 hours, 1–3 days, 2–4 weeks) are the author's estimates,** not measured.
- **Thresholds are conventions** until calibrated on real logs.
- **A kuse belongs to a performer in a setting** (Latour's objection). The question is useful; as an ontology it is exposed.
- **The catalog could decay into an arbitrary list** (the objection of Dekker and Woods to such lists). Our answer so far: rows are split where they fail separately.
- **Value outside flow is out of scope.** An agent may be worth having for quality, night coverage or a new service. The method prices time, throughput and money in an existing process.
- **When not to use the method:** see [validation.md](validation.md#when-not-to-use-the-method).

## Open for the author

Version 2 applies seven editorial fixes proposed to the author on 28 Nov 2026. The author has not decided on them. Each can be reverted.

1. **"Decide" appeared twice.** In step 3 the last part is now "Sort" (hole / asobi / workaround). The decision about performers is only in step 4 (transfer / mod / keep the person).
2. **The physical change is back among the kinds of mod** in step 4 (move the rack, change the form, add a stop).
3. **The asobi-risk of a role is defined** as an ordinal level with visible components, marked "estimate" ([decisions.md](decisions.md#asobi-risk-of-a-role)). The alternative was to describe it in words only.
4. **"Absence gives a shift in the data" counts as strong only against a similar period** (season, holidays, volume). Without one it is medium.
5. **Step 5 says "before the re-placement"**, not "before the replacement".
6. **"A person is rational from the inside" is linked to local rationality** (Sidney Dekker), checked by search.
7. **"What the founder gets":** the map of asobi and the asobi-risk are outputs of the method today; in the tool they come in later versions.

Version 3 adds lessons from a private retrospective pilot on a real process, and version 4 lessons from blind control runs (see [CHANGES.md](../../../docs/method/CHANGES.md)). They are not editorial and are not in this list.

Two further choices were made while writing, also open:

8. **"Accept the loss knowingly"**, an option of version 1, is kept only as the last row of the decision table in [decisions.md](decisions.md), recorded as a forecast. Version 2 of the author's text has three options only.
9. **The seven steps of version 1 are merged into five.** Old 2 (exceptions) and 3 (map) are now step 2; old 5 (decide) and 6 (placement) are now step 4; old 7 (control) is part of step 5. Principles keep their numbers; their step references were updated ([principles.md](principles.md)).
