# Principles

*By Dmitry Nercy. Part of [the Nercy Method](README.md).*

Two lists: the author's principles, attributed as **Nercy principle**, and principles derived from the research behind the method, each with its reference.

**Strength** says how well a principle is supported by what the research found. It is not a rating of the decision itself.

- **strong**: several independent sources from different fields, and the mechanism is understood;
- **medium**: one or two sources, or the transfer to agents needs caveats;
- **speculative**: reasoning without empirical data.

Source tags are the same as in [shadow-properties.md](shadow-properties.md): [verified], [partial], (unverified), [Nercy reasoning]. No principle here has been tested on a live process with an agent.

**What the principles are aimed at.** Not at agents and not at people, but at *replacement thinking*: reading a person's work as a list of tasks and not seeing the asobi it rested on. Every performer has kuse; some of them are asobi, useful to the work although no instruction mentions them. Tasks move to a new performer; asobi does not. Where a row below describes an agent's kuse, it is a description, in the same tone as a person's fatigue, and not a complaint. Terms: [terms.md](terms.md).

Numbering is stable: a principle keeps its number when its wording changes, and new principles are added at the end. P7 was the "ladder of performers" until 28 Nov 2026 and is now matching; the old wording is kept under "Historical note". Step numbers below refer to the five steps of the protocol in [README.md](README.md) (version 2 and later): 1 boundaries, 2 map of work, 3 find asobi, 4 placement, 5 forecast and control. Rows written for the seven-step version were updated to the new numbers on 28 Nov 2026; their content did not change.

## Nercy principles

| # | Principle | Strength | Support |
|---|---|---|---|
| P1 | **Process before technology.** Redesign the process, then choose the tool. | strong | Hammer (1990); Lean practice. Old advice; the method only makes it calculable. |
| P2 | **Inputs and outputs before the inside.** Standardize and control what enters and leaves a step before repairing the step. | medium | The method's own construction; quality at the source (Deming, Shingo) (unverified). Shown on a synthetic case only. |
| P3 | **Exceptions go into one visible, formalized flow.** Workarounds are not forbidden; if one exists, it must be visible, with a reason, an owner and an outcome. | medium | Workaround research (Alter, 2014, *CAIS* 34, Article 55, pp. 1041–1066); the price of a ban in [../methodology.md](../methodology.md). |
| P4 | **Every exception has a price.** The cost of complexity eats what the exception earned; show the price when the deal is made. | medium | Wilson & Perumal (2009); computed by `ops agent-fit` as a with-and-without run. |
| P5 | **Production is parallel, approval is sequential.** Unsized, this gives overproduction. Approval is a separate step with its own capacity. | strong | Mathews (2026) [verified]; Jansen, LEI (2026) [verified]; induced demand on roads (Duranton & Turner, 2011) [verified]. |
| P6 | **The sequential share limits the gain from more performers.** `s = critical path / total work`; ceiling `1 / (s + (1 − s) / n)`, limit `1 / s`. If parallel work cannot give even ×2 (`s ≥ 0.5`), use one performer or a checkpoint. Details in "The sequential share" below. | strong for the formula; the ×2 target is a configurable convention | Amdahl (1967), Brooks (1975) (unverified); Mathews (2026) [verified]. |
| P7 | **Placement is matching.** (a) The kuse the step needs, including the asobi kept or given back, are matched with the kuse of the performer; (b) among those that fit, the most verifiable; (c) price decides last. A human is not the last and most expensive resort but the performer whose kuse the step needs. The same matching chooses the performer of a mod. Details in "Matching" below. | medium | [Nercy reasoning], following the manifesto. Practitioner consensus on "simplest first" supports (b) only as a rule of thumb; in the synthetic case an agent gave the process no more than a script on the sorting step. |
| P8 | **Value moves from the resource to knowing where to apply it.** | medium | A token that can be made for free stops being currency (the Diablo II in-game economy) [verified]; Galdin & Silbert (2025) [verified]. |
| P9 | **The human is hardly watching.** Build control around what the person is busy with; show only what the decision needs. | strong | Alert override rates near 90 % (van der Sijs et al., 2006; Bryant et al., 2014) [verified]; Bainbridge (1983), *Automatica* 19(6):775–779 [verified]. |
| P10 | **Divide work, do not re-check it.** Separate what the person does from what the agent does. | strong | Sagan (2004) on redundancy [verified]; Koyama et al. (2020) on double checks [verified]. |
| P11 | **An impartial judge, of forecasts and not of people.** Every number has a provenance; a recommendation passes a gate; a script guards against tampering. The judge of the judge is reality (P23). | medium | [../methodology.md](../methodology.md); enforced in code by the provenance guard. |
| P12 | **Diverse checks over more of the same.** | strong | The 1970 corn blight [verified]; Schindler et al. (2010) [verified]; Sagan (2004) [verified]. |
| P13 | **Misunderstanding signals are built into the system,** not trained into people or agents: schema failure stops the step; an unsourced statement is an assumption; zero questions triggers a sample check. | medium | Training and reminders sit at the bottom of the ISMP hierarchy [verified]. The construction itself is untested; the author's status for it is "we are trying this". |
| P14 | **A silent repair of an input is an exception.** It goes into the single exception flow, whether a person or an agent made it; a growing counter means "fix the input". An agent patches a dirty input quietly and confidently, so without the record the input problem disappears from view. | medium | Suppressing small fires stores up a large one (US Forest Service history) [verified]; "lower the water to show the rocks" (Ohno) (unverified). |
| P15 | **Ask those who do not complain,** and compare them with those who do. | medium | Observation selection [Nercy reasoning]; not separately checked. |
| P16 | **Do not hold an atrophying skill by the old means.** Strengthen the alternative: "the human only fires; another mechanism checks the targets". | medium | Bainbridge (1983) [verified]; a vigilance device becomes a routine gesture [verified]. |
| P17 | **Skill development moves out of the flow of work.** The master grew on the apprentice's rough work; once that work has another performer, the skill must be trained on other material and in other settings. | speculative | Beane (2019) [verified] documents the problem; no tested solution was found. |
| P18 | **Break error chains with checkpoints.** With per-step success `p`, a chain of `n` steps succeeds with `p^n`; diversify the task across performers in time. This is also the answer to copies that fail together (R16). | strong for the arithmetic | Handover as a check, not only a loss (Cooper et al., 1982) [partial]. |
| P19 | **Ignorance is a design tool.** The path to the needed information passes through the system that records the work. Show what the decision needs, not a shortcut around the record. This is the restriction kind of mod: nothing is added, something is hidden. | medium | The author's fulfilment example; blind receiving [partial]; Steblay et al. (2006) [verified] on why instruction is not isolation. |
| P20 | **Track, do not forbid.** A ban pushes work out of the system where nobody sees it; price the ban before imposing it. | medium | Alter (2014); the electronic logging mandate [verified from a press release]. |
| P21 | **Shared synchronization points** are part of system design: performers who never meet at a common point drift apart. | speculative | [Nercy reasoning]. |
| P22 | **Exceptions and the map of work are a loop.** Step 2 is repeated (exceptions ⇄ map of work) until the price of the exceptions stops changing between passes. Only then does the search for asobi start. | speculative | [Nercy reasoning]. The stopping rule is a convention and is not computed today. |
| P23 | **The tool is a performer with a kuse of its own:** it sees only what is recorded and does not see work done around the system. It is impartial about what it sees, honest about what it does not, and checked by reality through the forecast registry. Details in "The tool as a performer" below. | medium | The forecast registry and the gate exist in code ([../../MANIFESTO.md](../../MANIFESTO.md), the trust rules); no live agent-placement forecast is registered yet. |
| P24 | **The search for asobi has three levels:** six families for the founder; lead kuse checked by default; the full catalog of 28 kuse for high-stakes substitutions. The depth of the search follows the stakes. | speculative | [Nercy reasoning]; the choice of lead kuse is the author's decision. See [shadow-properties.md](shadow-properties.md) and [shadow-properties-catalog.md](shadow-properties-catalog.md). |
| P25 | **Agents have kuse too,** stated in the same tone as people's: copied together with the mistake (R16, P18); never saturated (R14, P5); quietly patching a dirty input (P14). | medium as mechanisms, speculative for agents | [Nercy reasoning] on the cases cited in the rows referred to. |
| P26 | **It is not jobs that disappear, it is places.** A place is a point where an asobi of a performer holds the order. The forecast registry checks places inside concrete processes. Any claim about the labour market is an inference from that data and is stated as such. | speculative | [Nercy reasoning]. Garicano, Li & Wu (2026) on jobs as bundles of tasks, read by abstract only. No registry data yet. |
| P27 | **Start with what the work rests on.** Before a step changes its performer, find its asobi (step 3). For each asobi decide (step 4): transfer it to another person, build it into the process as a mod, or keep the person; accepting the loss knowingly is the last row of the decision table ([decisions.md](decisions.md)). A kuse that holds nothing is not an asobi, and the substitution may remove it. A mod with no owner or no outcome to verify it by is not ready. | speculative | [Nercy reasoning], following the manifesto. Chesterton's fence is the same principle (see [README.md](README.md)). No prospective case yet. |
| P28 | **A mod is defined by its function,** not by its technology: it gives back what the asobi did. Kinds: a rule without code, a restriction (information taken away), a script, an agent, a physical change. Its performer is chosen afterwards by matching (P7): rule → script → agent, the most verifiable among those that fit. Often the best mod is a restriction (P19). | speculative | [Nercy reasoning], following the manifesto; the durable-to-fragile order of mods rests on R1, R9 and the cases in [shadow-properties.md](shadow-properties.md#rules-for-mods-that-hold). |
| P29 | **An asobi passes a test.** Four questions: a specific carrier (person, group or role) at a specific point; not in the instruction or the system; without it the outcome observably changes; confirmed at least "medium". "No effect observed" is a habit; "effect not measured" is an untested candidate. Details in [terms.md](terms.md#the-asobi-test). | speculative | [Nercy reasoning]; question 3 split after a private retrospective pilot ([CHANGES.md](../../../docs/method/CHANGES.md)). No inter-rater test yet. |
| P30 | **The method can say "no asobi, the place is replaceable",** and records it as a forecast. If the re-placement then breaks something, the method was wrong, and the change log says so. | speculative | [Nercy reasoning]; follows P11 and the forecast registry. |
| P31 | **People are safe, or the data is wrong.** An asobi is a merit; findings do not punish; workarounds are made visible, not forbidden, except at an abuse point; the carrier knows what is recorded; the place is replaceable, not the person. Details in [people.md](people.md). | medium as a mechanism | Workaround research (Alter, 2014); P20. The link to data quality is [Nercy reasoning]. |
| P32 | **Depth follows the stakes, and each depth has its limit.** Express (1–2 h) gives candidates and the right to claim nothing; standard (1–3 days) gives decisions; full (2–4 weeks) gives checked forecasts. | speculative | [Nercy reasoning]; the times are the author's estimates. |
| P33 | **Asobi change; findings expire.** Re-check on a new carrier, a new agent version, an N-fold growth of the flow, a failed forecast, and once a quarter. Every change to the method names the case that forced it. Details in [validation.md](validation.md). | speculative | [Nercy reasoning]. |

## Principles derived from research

| # | Principle | Strength | Reference |
|---|---|---|---|
| R1 | **Remove the capability before guarding it.** Ask whether the performer should have a dangerous capability at all. Absence needs no vigilance; a guard does, and degrades quietly. | strong | Kletz, inherent safety (unverified); roundabouts (Retting et al., 2001) [verified]. |
| R2 | **A script owns the stop condition.** A tireless performer has no inner signal that it is time to stop. Limits on volume and rounds, and stop gates, are set in advance and outside it. A stop right with no price becomes noise. | strong for people, medium for agents | Weick on wildland fires and pre-set turnaround gates in mountaineering (unverified); adyog WebPulse (2026) [verified]. |
| R3 | **A fresh checker without inherited context.** A checker who received the author's picture checks it from inside. An agent needs a handover, not a pause. | strong | Cooper et al. (1982) [partial]; FDIC on mandatory leave [verified]. |
| R4 | **The number of attempts is part of the result.** Make the check repeatable, so that a rerun without a change of approach gives the same refusal. | medium | Johnson (2011) on Civilization III [verified]. |
| R5 | **A sign that became cheap to produce loses its price;** trust moves to what is still costly to fake. A letter, a report, a "checked" mark stop speaking of intent, and the recipient reads them as before. | strong as a mechanism, medium in transfer | Galdin & Silbert (2025); Cui, Dias & Ye (2025) [verified]. |
| R6 | **A refusal should not become a manual for abuse.** Refuse errors at once and with the reason. For deliberate abuse, do not let the reason given teach the way around the defence. This concerns abuse only: working workarounds stay legal and visible (P3). | medium | Delayed ban waves in game anti-cheat systems [partial; the motive is known from secondary sources]. |
| R7 | **An agent reads any tolerance as a condition of the task.** A soft deadline works while nobody plans on it. Keep the reserve where the performer does not see it, or treat the outer limit as the real one. | medium | Hidden forgiveness in game design (Scheurle, 2017–2018) [verified]; Rasmussen (1997) on drift to the boundary (unverified). |
| R8 | **Three kinds of carriers.** A human limitation: an agent removes it, and the asobi vanishes silently. A property set by a rule: a script carries it better than a person. Voluntary consent: it can only be written down, with a loss. | medium; derived in one domain | [Nercy reasoning]. |
| R9 | **What acts on the world holds; what acts on attention wears out.** | strong | ISMP hierarchy; alert overrides; browser warnings; RAIB 18/2017 [all verified]. |
| R10 | **A mod restores one function; pressure leaks next door.** List every function of the asobi before building the mod. | strong | The Davy lamp [verified through secondary sources]; the electronic logging mandate [verified from a press release]. |
| R11 | **Uniqueness is checked at the resource.** The performer's knowledge that it is the only one is not a lock. | strong | Abermule, 1921 [verified]; fencing tokens [verified through secondary accounts]. |
| R12 | **A script's missing kuse is plain; an agent's is harder to see.** The script plainly lacks it, while the agent has something similar with the opposite sign, so a substitution looks successful for longer. A statement about placement, not a complaint about agents. | speculative | [Nercy reasoning]. The "inverted" entries of the catalog are estimates. |
| R13 | **More layers is not safer.** Layers of defence are not independent, and they add complexity of their own. | strong | Sagan (2004) [verified]; Koyama et al. (2020) [verified]. |
| R14 | **Removed friction moves the jam to the last non-copyable link,** the person who accepts. A performer that is never saturated has no ceiling on output, so the queue moves to whoever accepts the work. Compute that person's capacity before removing the effort. | strong | Duranton & Turner (2011) [verified]; Lee, Padmanabhan & Whang (1997) [verified]; the synthetic case in [README.md](README.md). |
| R15 | **Isolating information is easier for an agent than for a person,** if it is done by construction and not by instruction. One of the places where substitution is better. | medium | Steblay et al. (2006) [verified]. |
| R16 | **Copies do not give independence.** An agent is copied together with its mistake, so copies fail together and a check between copies is not an independent check. A debate between instances of one model does not leave the limits of what the first one knows. Diversify the task across performers in time (P18). | medium | The 1970 corn blight as the general mechanism [verified]; for models, [Nercy reasoning]. |
| R17 | **Human performers refuse; that refusal was an asobi.** A dishonest instruction was carried out by people in 42 % of cases and by machines in 93 %. Give the refusal back as a mod: a constraint in the system. | medium | Köbis et al. (Nature, 2025) [verified]. |

## Engineering detail

### Matching (P7)

Placement is decided per step, in three moves, in a fixed order.

1. **Fit.** List the kuse the step needs, including the asobi found in step 3 and kept or given back in step 4, and compare them with the kuse of each candidate performer. A performer that lacks a needed kuse fits only together with a mod that gives it back (see "Rules for mods that hold" in [shadow-properties.md](shadow-properties.md)); the mod, its owner and the outcome by which it is verified are part of the candidate.
2. **Verifiability.** Among the candidates that fit, prefer the one whose work is easiest to verify by its outcome: a deterministic performer over a non-deterministic one, a repeatable check over a single attempt (R4), a checker of a different origin over a copy (P12, R16).
3. **Price.** Only among candidates that fit and can be verified does price decide.

The same three moves choose the performer of a mod (P28).

Consequences: a human is chosen where the step needs a human kuse (for example punishability, presence, a persistent identity), not where everything cheaper has failed; a rule or script is chosen where the step is deterministic, because it is the most verifiable fit; an agent is chosen where the step needs judgment at volume and its output can be checked.

**Status.** Not computed. `ops agent-fit` compares placements proposed by a person on the same random seeds; it does not derive needed kuse or rank by verifiability.

**Historical note.** Until 28 Nov 2026, P7 read: "Ladder of performers: rule → script → cheap agent → strong agent → human. Take the simplest that carries the step." It is replaced because a ladder orders performers by price and treats the human as a cost of last resort. What remains of it is the rule of thumb inside move 2: simpler performers are usually more verifiable.

### The asobi decision (P27, P28)

For each step that may change its performer:

1. **Find.** Name the asobi of the current performer and write down every function it performs (R10). Use the levels of P24.
2. **Decide.** For each asobi: transfer, a mod, or keep the person, by the table in [decisions.md](decisions.md); accepting the loss knowingly only as the last row of the decision table, with who decided and what would show the loss matters.
3. **If a mod:** choose its kind by function, preferring the durable end (remove the capability, a constraint at the resource; R1, R9), then its performer by matching (P7). Record its owner, the outcome by which it is verified, and what stops when it is switched off.

**Status.** Not computed. Some mods can be written as model variants and compared on the same seeds (an entry control, a WIP limit); the choice of a mod, and whether it gives back the asobi, are judged by a person and checked by outcome through the forecast registry.

### The sequential share (P6)

- `s = critical path / total work`, both in units of work time, from the process model: the critical path is the longest chain of work that must be done in sequence; total work is the sum over all steps.
- Speed-up ceiling with `n` performers: `1 / (s + (1 − s) / n)`. As `n` grows it approaches `1 / s` and never passes it.
- Rule: with a required speed-up `k` (default `k = 2`), if `1 / s ≤ k`, that is `s ≥ 1 / k`, parallel performers cannot deliver it. Use one performer, or insert a checkpoint that shortens the sequential chain. With the default, the threshold is `s ≥ 0.5`.
- Worked numbers: `s = 0.5`, `n = 4` gives a ceiling of 1.6; `s = 0.5` with any `n` stays below 2; `s = 0.2`, `n = 4` gives 2.5 with a limit of 5.
- The formula is an upper bound. It ignores coordination cost and queueing at the accepting step, both of which lower the real figure (P5).

**Status.** Planned; not computed. `k` is a convention until calibrated on real logs.

### The exceptions ⇄ map loop (P22)

One pass: price the exception classes (with-and-without runs on the same seeds), then re-read the map of work (constraint, classes of step, overproduction check). The map can reveal routes that are exceptions in fact, and pricing an exception can move the constraint. Repeat until the exception prices of two consecutive passes lie within each other's intervals. Today the passes are made by hand, by rerunning the command.

### The tool as a performer (P23)

- **Kuse.** The tool sees only what is recorded. Work done around the system is invisible to it.
- **What it judges.** Forecasts, not people: a model and a prediction about a change in a process.
- **Who judges it.** Reality, through the forecast registry: a forecast is written **before** the change and checked **after** it, in an append-only, hash-chained file (`ops forecast record` / `ops forecast check`).
- **How the blind spot is reduced.** By design: P19 routes the path to information through the recording system; P3 and P20 keep bypasses allowed but formalized and visible, so they enter the record as exceptions.
- **Why it matters for asobi.** Most asobi live in work nobody records, so the tool cannot find them; the interview does.
- **What remains.** Stated as a gap. The tool lists what a log cannot show as open items, never as "no risks found" (see "What a log cannot see" in [shadow-properties.md](shadow-properties.md)).

## Transfers we rejected

Kept here so that they do not come back. Each sounds reasonable and does not survive a closer look.

- **"The agent needs rest."** It needs a handover to a fresh checker and an external limit (R2, R3).
- **"Give the agent a checklist."** A mandated checklist restores the form of a ritual, not the pause it produced.
- **"Give the agent the right to stop the process"** without a price for stopping. It becomes noise.
- **"Give it more context"** to remove uncertainty in execution. Inherited context is what makes a checker blind (R3).
- **"Raise the stakes for the performer."**
- **"Gamify it."**

## Open tensions

- **P27 has no prospective case.** An asobi can always be found in hindsight. The principle needs a case where the search, done before a substitution, predicted a loss.
- **R7 against P9.** Hiding the reserve from a performer and showing what is needed for the decision pull in different directions. The current reading: show what the decision needs, not the slack and not the shortcut (P19).
- **P16 and P17.** If agents take the rough work, where masters come from is unanswered. The decision is that the skill is trained on other material and in other settings; no tested design exists.
- **P23 against itself.** Routing work through the system reduces the blind spot and also raises the cost of doing the work. Where that cost is too high, people go around, and the bypass has to be cheap to record or it will not be recorded.
- **P7** is not computed. Until it is, "the most verifiable among those that fit" is a judgment made by a person.
- **P13** is a design not yet built. Its strength should be revised after the first implementation.
