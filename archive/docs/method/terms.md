# Terms

The method uses a few words of its own. Two are borrowed from Japanese because English had no single word for them. The protocol that uses them is in [README.md](README.md).

## Kuse (癖, "habit, quirk")

The properties of a performer: how it tires, gets embarrassed, makes mistakes. A person has one set, an agent another, a script a third. Kuse are neither strengths nor weaknesses; they are what the work rests on.

A person tires, is embarrassed, cannot be copied. An agent does not saturate, is wrong with confidence, and is copied together with its mistake.

## Asobi (遊び, "play, slack")

A kuse that, at a specific point of the process, is useful to the work although no instruction mentions it. Awkwardness in front of a client makes a person double-check. Boredom with routine makes a person simplify it.

In practice an asobi is often not a trait. It can be an **action** (a task someone took on themselves), a **habit**, or a **decision right** (someone who may say "no" and does). Its carrier can be a person, a **group** or a **role**.

Tasks move to a new performer; asobi does not move with them. Without it, the process breaks or stalls.

An asobi has two kinds:

- **protective**: it catches errors or stops harm (the double-check out of awkwardness; the clerk who ends an endless argument by getting tired);
- **generative**: it gives growth (the simplification out of boredom; the novice who becomes a master on rough work).

The kind matters for the forecast. A lost protective asobi shows up as errors, often late. A lost generative asobi shows up as growth that does not happen, which is harder to see.

## The asobi test

A **candidate** becomes an asobi only if all four hold:

1. it is an action, a habit, a decision right or a property of a **specific carrier** (a person, a group or a role) **at a specific point** of the process;
2. it is **not** in the instruction and not in the system;
3. without it the outcome **observably changes**: an error, a delay, a lost client, growth;
4. the change is confirmed at least **"medium"**.

| Fails | It is |
|---|---|
| (1) | a general statement about people or agents; make it specific or drop it |
| (2) | part of the declared work; it moves with the task and needs no decision, **unless the performer is switched off** and nothing takes the task (then it is decided like an asobi; see [Function](#function)) |
| (3), no effect observed when it was looked for | a habit, not an asobi |
| (3), the effect was not measured | an **untested candidate**, not a habit |
| (4) | still a candidate |

Strength of confirmation:

- **strong**: a natural experiment. The carrier's absence gives a shift in the data, compared with a similar period (season, holidays, volume), and the presence data is reliable. Missing either: medium at best;
- **medium**: in the model the asobi is removed and the consequences diverge, and the conclusion survives a sensitivity check (vary the assumption that drives it; if the verdict flips, it stays weak); or a shift in the data that lacks a comparable period or reliable presence data;
- **weak**: from words only, or a model result that flips under the sensitivity check; recorded as an assumption.

Most findings will be medium or weak. That is fine as long as each is labelled.

**The opening test.** The knowledge is passed on, and the benefit stays with the other person. Then it was knowledge, not an asobi of this carrier. It is recorded in the system and the candidate is closed.

## The negative outcome

"**No asobi found; the place is replaceable.**" The method must be able to give this result. It is recorded as a forecast: "after the re-placement, nothing breaks or stalls on this step", with a check date. If something breaks, the method was wrong, and the error goes into [CHANGES.md](../../../docs/method/CHANGES.md) when it shows a fault in the steps or the terms.

A negative outcome is allowed at standard or full depth, not at express depth (see "Depth levels" in [README.md](README.md)). It says the place is replaceable, not the person ([people.md](people.md)).

## Carrier

The performer in whom an asobi lives: a person, a group, a role, an agent, a rule, an object. An asobi has one carrier at a time unless it has been transferred or doubled.

## Function

What a carrier (a role, a group, a component) does at a step that the work rests on: one row of "who, at which step, does what". An asobi is described by its functions, usually several; a mod gives back one. A component switched off has functions too: what it writes, sends or changes by itself (see the outgoing check below).

Every function is written with two marks.

**Confirmation level: is it actually done?**

| Level | What counts |
|---|---|
| **trace** | seen in the records (a log entry, a field and its change history, a chat message, a document), with a pointer |
| **case** | a named recent case from the carrier or a witness, no trace found yet |
| **from words** | a general statement, a premortem reason, or what someone says about another person's work; no case, no trace |

A function at "from words" gets **no decision**. It is listed in the gaps with the question that would raise it. This is how hearsay is kept from turning into a decision.

**Weight: how much does the outcome depend on it?** An ordinal estimate, **high / medium / low / unknown**, always written with what confirms it: the strength of the effect (strong / medium / weak, as in the asobi test) and its basis (a data shift, a model variant with a sensitivity check, the consequences named in cases, or "estimate from words"). A weight is never more certain than its basis. "Unknown" is a valid weight and a gap. Weight orders the decisions: highest first.

The confirmation level says the function exists; the strength says its absence changes the outcome; the weight says by how much. They are three different questions and are not merged into one score.

**A declared function still needs a decision when its performer is switched off.** A function that is in the system (it fails test 2 of the asobi test) moves with the task only if the task moves. When the performer is switched off rather than replaced, nothing carries it.

## Premortem

A short exercise run first, before the method checks anything: "the change was made; a month later things are worse; name the reasons." Every reason is written down without arguing. A reason is not a finding; it is a place to look for traces. Each reason is then broken into functions, and a reason with no case and no trace stays "from words". The technique is Gary Klein's (2007; see "On whose shoulders" in [README.md](README.md)).

## Outgoing check

For anything switched off, changed or handed over (a service, a container, a script, a bot, a rule, an agent, a person): what it writes, sends or changes by itself, where, in which field or channel, who reads it, and who would notice if it stopped. The incoming side of a component says what it needs; only the outgoing side says who needs it. "Nobody mentioned anything" is "not checked", not an empty list. Template: [templates/outgoing-check.md](templates/outgoing-check.md).

## Breakage signal

How anyone will notice that a decision broke, without someone watching: what shows it, where, who sees it, how soon. Every decision of step 4 has one. A decision without a breakage signal is not ready.

## Transfer

The asobi moves to another **living carrier**, while the old carrier is still near. The new carrier works alongside and takes it over. A transfer keeps the asobi in a person; it does not turn it into a rule.

## Mod

A change to the process that gives back the function of an asobi. Automation is only one way to make one.

| Kind | Example |
|---|---|
| A rule without code | Two people sign; a question the client must always be asked. |
| A restriction: information is taken away | The cell number shows only after the scan. Nothing is automated here; something is hidden. |
| A script | The bot does not close the intake until there is a photo for every item on the list. |
| An agent | It checks what does not fit a hard rule. |
| A physical change | Move the rack, change the form, add a stop. |

A mod is defined by its function: it gives back what the asobi did. The performer for a mod is chosen afterwards, by the same matching: among those that fit, the most verifiable; price last. Often the best mod is not automation but a restriction; this is how ignorance as a tool works (see [README.md](README.md)). A mod with no owner, or no outcome to verify it by, is not a mod yet.

## Workaround

An action that benefits the person but not the process: a shortcut that saves the person effort and costs the flow, or holding on to knowledge so that nobody else can do the work. A workaround is not forbidden. It is made visible as an exception with a reason and an owner. The decision about it comes after the benefit of holding on is removed (see [decisions.md](decisions.md)).

Not every deviation is a workaround. A deviation that benefits the process is a candidate asobi. The line blurs: a task someone takes on themselves can benefit both the person and the process and still spoil the data.

This use is narrower than the research term. Alter (2014, *Communications of the AIS* 34, Article 55, pp. 1041–1066, doi:10.17705/1CAIS.03455) defines a workaround by its goal, not as a deviation from a prescribed method: a goal-driven adaptation, improvisation or other change made to overcome, bypass or minimize the impact of obstacles. That definition is neutral about whose benefit it serves; a workaround in this method is the subtype that benefits the person but not the process.

**Workaround of a system defect.** The system lacks a way to do something legitimate, so people do it around the system. The answer is to fix the system, so that the legitimate way exists and is recorded.

**Abuse point.** The default is to make a workaround visible, not to forbid it. Visibility alone is not enough when the workaround starts to pay the person more than it serves the process, or when it hides other work. At an abuse point a restriction or a ban is right. Rules: [decisions.md](decisions.md#before-the-table-holes-and-workarounds).

## Hole

A gap that is neither an asobi nor a workaround. Two kinds:

- **knowledge hole**: someone does not know something, or judges it wrongly. Closed with information or feedback, not with a decision about performers;
- **structural hole**: nobody is at the place when needed. Closed by placement (step 4): someone or something is put there.

## Place

A point in a process where an asobi of a performer holds the order. A job is a bundle of places. Without asobi, the place is replaceable, not the person.

## Re-placement

Moving a performer to another place, so that their kuse works where it is needed. The method's word for what happens after a placement change. It is not dismissal.

## Asobi-risk

The ordinal level of risk a role carries through its asobi (none / low / medium / high), always shown with its components. Defined in [decisions.md](decisions.md#asobi-risk-of-a-role).

## Earlier names

Earlier drafts called kuse "shadow properties" and the place where work rests on an asobi a "root". The file names `shadow-properties.md` and `shadow-properties-catalog.md` are kept so that links do not break. Version 1 of the method had a third decision, "accept the risk knowingly"; from version 2 it is kept only as "accept the loss knowingly", the last row of the decision table (see [decisions.md](decisions.md)).

How the method finds asobi: the interview and the working table in [shadow-properties.md](shadow-properties.md). The catalog of 28 kuse in six families: [shadow-properties-catalog.md](shadow-properties-catalog.md).
