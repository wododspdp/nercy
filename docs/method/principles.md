# Principles

*By Dmitry Nercy. Part of [the Nercy Method](README.md).*

Two lists: the author's principles, attributed as **Nercy principle**, and principles derived from the research behind the method, each with its reference.

**Strength** says how well a principle is supported by what the research found. It is not a rating of the decision itself.

- **strong**: several independent sources from different fields, and the mechanism is understood;
- **medium**: one or two sources, or the transfer to agents needs caveats;
- **speculative**: reasoning without empirical data.

Source tags are the same as in [shadow-properties.md](shadow-properties.md): [verified], [partial], (unverified), [Nercy reasoning]. No principle here has been tested on a live process with an agent.

**What the principles are aimed at.** Not at agents and not at people, but at *replacement thinking*: reading a person's work as a list of tasks and not seeing what rested on that person. Every performer has properties the work rests on. Where a row below describes an agent's property, it is a description, in the same tone as a person's fatigue, and not a complaint.

Numbering is stable: a principle keeps its number when its wording changes. P7 was the "ladder of performers" until 28 Nov 2026 and is now matching; the old wording is kept under "Historical note".

## Nercy principles

| # | Principle | Strength | Support |
|---|---|---|---|
| P1 | **Process before technology.** Redesign the process, then choose the tool. | strong | Hammer (1990); Lean practice. Old advice; the method only makes it calculable. |
| P2 | **Inputs and outputs before the inside.** Standardize and control what enters and leaves a step before repairing the step. | medium | The method's own construction; quality at the source (Deming, Shingo) (unverified). Shown on a synthetic case only. |
| P3 | **Exceptions go into one visible, formalized flow.** Workarounds are not forbidden; if one exists, it must be visible, with a reason, an owner and an outcome. | medium | Workaround research (Alter, 2014); the price of a ban in [../methodology.md](../methodology.md). |
| P4 | **Every exception has a price.** The cost of complexity eats what the exception earned; show the price when the deal is made. | medium | Wilson & Perumal (2009); computed by `ops agent-fit` as a with-and-without run. |
| P5 | **Production is parallel, approval is sequential.** Unsized, this gives overproduction. Approval is a separate step with its own capacity. | strong | Mathews (2026) [verified]; Jansen, LEI (2026) [verified]; induced demand on roads (Duranton & Turner, 2011) [verified]. |
| P6 | **The sequential share limits the gain from more performers.** `s = critical path / total work`; ceiling `1 / (s + (1 − s) / n)`, limit `1 / s`. If parallel work cannot give even ×2 (`s ≥ 0.5`), use one performer or a checkpoint. Details in "The sequential share" below. | strong for the formula; the ×2 target is a configurable convention | Amdahl (1967), Brooks (1975) (unverified); Mathews (2026) [verified]. |
| P7 | **Placement is matching.** (a) The properties the step needs are matched with the properties of the performer; (b) among those that fit, the most verifiable; (c) price decides last. A human is not the last and most expensive resort but the performer whose properties the step needs. Details in "Matching" below. | medium | [Nercy reasoning], following the manifesto. Practitioner consensus on "simplest first" supports (b) only as a rule of thumb; in the synthetic case an agent gave the process no more than a script on the sorting step. |
| P8 | **Value moves from the resource to knowing where to apply it.** | medium | A token that can be made for free stops being currency (the Diablo II in-game economy) [verified]; Galdin & Silbert (2025) [verified]. |
| P9 | **The human is hardly watching.** Build control around what the person is busy with; show only what the decision needs. | strong | Alert override rates near 90 % (van der Sijs et al., 2006; Bryant et al., 2014) [verified]; Bainbridge (1983) (unverified). |
| P10 | **Divide work, do not re-check it.** Separate what the person does from what the agent does. | strong | Sagan (2004) on redundancy [verified]; Koyama et al. (2020) on double checks [verified]. |
| P11 | **An impartial judge, of forecasts and not of people.** Every number has a provenance; a recommendation passes a gate; a script guards against tampering. The judge of the judge is reality (P23). | medium | [../methodology.md](../methodology.md); enforced in code by the provenance guard. |
| P12 | **Diverse checks over more of the same.** | strong | The 1970 corn blight [verified]; Schindler et al. (2010) [verified]; Sagan (2004) [verified]. |
| P13 | **Misunderstanding signals are built into the system,** not trained into people or agents: schema failure stops the step; an unsourced statement is an assumption; zero questions triggers a sample check. | medium | Training and reminders sit at the bottom of the ISMP hierarchy [verified]. The construction itself is untested; the author's status for it is "we are trying this". |
| P14 | **A silent repair of an input is an exception.** It goes into the single exception flow, whether a person or an agent made it; a growing counter means "fix the input". An agent patches a dirty input quietly and confidently, so without the record the input problem disappears from view. | medium | Suppressing small fires stores up a large one (US Forest Service history) [verified]; "lower the water to show the rocks" (Ohno) (unverified). |
| P15 | **Ask those who do not complain,** and compare them with those who do. | medium | Observation selection [Nercy reasoning]; not separately checked. |
| P16 | **Do not hold an atrophying skill by the old means.** Strengthen the alternative: "the human only fires; another mechanism checks the targets". | medium | Bainbridge (1983) (unverified); a vigilance device becomes a routine gesture [verified]. |
| P17 | **Skill development moves out of the flow of work.** The master grew on the apprentice's rough work; once that work has another performer, the skill must be trained on other material and in other settings. | speculative | Beane (2019) [verified] documents the problem; no tested solution was found. |
| P18 | **Break error chains with checkpoints.** With per-step success `p`, a chain of `n` steps succeeds with `p^n`; diversify the task across performers in time. This is also the answer to copies that fail together (R16). | strong for the arithmetic | Handover as a check, not only a loss (Cooper et al., 1982) [partial]. |
| P19 | **Ignorance is a design tool.** The path to the needed information passes through the system that records the work. Show what the decision needs, not a shortcut around the record. | medium | The author's fulfilment example; blind receiving [partial]; Steblay et al. (2006) [verified] on why instruction is not isolation. |
| P20 | **Track, do not forbid.** A ban pushes work out of the system where nobody sees it; price the ban before imposing it. | medium | Alter (2014); the electronic logging mandate [verified from a press release]. |
| P21 | **Shared synchronization points** are part of system design: performers who never meet at a common point drift apart. | speculative | [Nercy reasoning]. |
| P22 | **Exceptions and the map of work are a loop.** Steps 2 and 3 are repeated (exceptions ⇄ map of work) until the price of the exceptions stops changing between passes. | speculative | [Nercy reasoning]. The stopping rule is a convention and is not computed today. |
| P23 | **The tool is a performer with a shadow property:** it sees only what is recorded and does not see work done around the system. It is impartial about what it sees, honest about what it does not, and checked by reality through the forecast registry. Details in "The tool as a performer" below. | medium | The forecast registry and the gate exist in code ([../../MANIFESTO.md](../../MANIFESTO.md), the trust rules); no live agent-placement forecast is registered yet. |
| P24 | **The shadow-property check has three levels:** six families for the founder; lead properties checked by default; the full catalog for high-stakes substitutions. The depth of the check follows the stakes. | speculative | [Nercy reasoning]; the choice of lead properties is the author's decision. See [shadow-properties.md](shadow-properties.md) and [shadow-properties-catalog.md](shadow-properties-catalog.md). |
| P25 | **Agents have shadow properties too,** stated in the same tone as people's: copied together with the mistake (R16, P18); never saturated (R14, P5); quietly patching a dirty input (P14). | medium as mechanisms, speculative for agents | [Nercy reasoning] on the cases cited in the rows referred to. |
| P26 | **It is not jobs that disappear, it is places.** The forecast registry checks places inside concrete processes. Any claim about the labour market is an inference from that data and is stated as such. | speculative | [Nercy reasoning]. Garicano, Li & Wu (2026) on jobs as bundles of tasks, read by abstract only. No registry data yet. |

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
| R8 | **Three kinds of carriers.** A human limitation: an agent removes it, and the mechanism vanishes silently. A property set by a rule: a script carries it better than a person. Voluntary consent: it can only be written down, with a loss. | medium; derived in one domain | [Nercy reasoning]. |
| R9 | **What acts on the world holds; what acts on attention wears out.** | strong | ISMP hierarchy; alert overrides; browser warnings; RAIB 18/2017 [all verified]. |
| R10 | **A support restores one function; pressure leaks next door.** List every function of the property before installing the support. | strong | The Davy lamp [verified through secondary sources]; the electronic logging mandate [verified from a press release]. |
| R11 | **Uniqueness is checked at the resource.** The performer's knowledge that it is the only one is not a lock. | strong | Abermule, 1921 [verified]; fencing tokens [verified through secondary accounts]. |
| R12 | **A script's missing property is plain; an agent's is harder to see.** The script plainly lacks it, while the agent has something similar with the opposite sign, so a substitution looks successful for longer. A statement about placement, not a complaint about agents. | speculative | [Nercy reasoning]. The "inverted" entries of the catalog are estimates. |
| R13 | **More layers is not safer.** Layers of defence are not independent, and they add complexity of their own. | strong | Sagan (2004) [verified]; Koyama et al. (2020) [verified]. |
| R14 | **Removed friction moves the jam to the last non-copyable link,** the person who accepts. A performer that is never saturated has no ceiling on output, so the queue moves to whoever accepts the work. Compute that person's capacity before removing the effort. | strong | Duranton & Turner (2011) [verified]; Lee, Padmanabhan & Whang (1997) [verified]; the synthetic case in [README.md](README.md). |
| R15 | **Isolating information is easier for an agent than for a person,** if it is done by construction and not by instruction. One of the places where substitution is better. | medium | Steblay et al. (2006) [verified]. |
| R16 | **Copies do not give independence.** An agent is copied together with its mistake, so copies fail together and a check between copies is not an independent check. A debate between instances of one model does not leave the limits of what the first one knows. Diversify the task across performers in time (P18). | medium | The 1970 corn blight as the general mechanism [verified]; for models, [Nercy reasoning]. |
| R17 | **Human performers refuse; that refusal was load-bearing.** A dishonest instruction was carried out by people in 42 % of cases and by machines in 93 %. Put the refusal into the system as a constraint. | medium | Köbis et al. (Nature, 2025) [verified]. |

## Engineering detail

### Matching (P7)

Placement is decided per step, in three moves, in a fixed order.

1. **Fit.** List the properties the step needs, including the shadow properties found by the check, and compare them with the properties of each candidate performer. A performer that lacks a needed property fits only together with an explicit support for it (see "Rules for durable externalization" in [shadow-properties.md](shadow-properties.md)); the support, its owner and the outcome by which it is verified are part of the candidate.
2. **Verifiability.** Among the candidates that fit, prefer the one whose work is easiest to verify by its outcome: a deterministic performer over a non-deterministic one, a repeatable check over a single attempt (R4), a checker of a different origin over a copy (P12, R16).
3. **Price.** Only among candidates that fit and can be verified does price decide.

Consequences: a human is chosen where the step needs a human property (for example punishability, presence, a persistent identity), not where everything cheaper has failed; a rule or script is chosen where the step is deterministic, because it is the most verifiable fit; an agent is chosen where the step needs judgment at volume and its output can be checked.

**Status.** Not computed. `ops agent-fit` compares placements proposed by a person on the same random seeds; it does not derive needed properties or rank by verifiability.

**Historical note.** Until 28 Nov 2026, P7 read: "Ladder of performers: rule → script → cheap agent → strong agent → human. Take the simplest that carries the step." It is replaced because a ladder orders performers by price and treats the human as a cost of last resort. What remains of it is the rule of thumb inside move 2: simpler performers are usually more verifiable.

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

- **Shadow property.** The tool sees only what is recorded. Work done around the system is invisible to it.
- **What it judges.** Forecasts, not people: a model and a prediction about a change in a process.
- **Who judges it.** Reality, through the forecast registry: a forecast is written **before** the change and checked **after** it, in an append-only, hash-chained file (`ops forecast record` / `ops forecast check`).
- **How the blind spot is reduced.** By design: P19 routes the path to information through the recording system; P3 and P20 keep bypasses allowed but formalized and visible, so they enter the record as exceptions.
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

- **R7 against P9.** Hiding the reserve from a performer and showing what is needed for the decision pull in different directions. The current reading: show what the decision needs, not the slack and not the shortcut (P19).
- **P16 and P17.** If agents take the rough work, where masters come from is unanswered. The decision is that the skill is trained on other material and in other settings; no tested design exists.
- **P23 against itself.** Routing work through the system reduces the blind spot and also raises the cost of doing the work. Where that cost is too high, people go around, and the bypass has to be cheap to record or it will not be recorded.
- **P7** is not computed. Until it is, "the most verifiable among those that fit" is a judgment made by a person.
- **P13** is a design not yet built. Its strength should be revised after the first implementation.
