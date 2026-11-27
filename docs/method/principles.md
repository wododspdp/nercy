# Principles

*By Dmitry Nercy. Part of [the Nercy Method](README.md).*

Two lists: the author's principles, attributed as **Nercy principle**, and principles derived from the research behind the method, each with its reference.

**Strength** says how well a principle is supported by what the research found. It is not a rating of the decision itself.

- **strong**: several independent sources from different fields, and the mechanism is understood;
- **medium**: one or two sources, or the transfer to agents needs caveats;
- **speculative**: reasoning without empirical data.

Source tags are the same as in [shadow-properties.md](shadow-properties.md): [verified], [partial], (unverified), [Nercy reasoning]. No principle here has been tested on a live process with an agent.

## Nercy principles

| # | Principle | Strength | Support |
|---|---|---|---|
| P1 | **Process before technology.** Redesign the process, then choose the tool. | strong | Hammer (1990); Lean practice. Old advice; the method only makes it calculable. |
| P2 | **Inputs and outputs before the inside.** Standardize and control what enters and leaves a step before repairing the step. | medium | The method's own construction; quality at the source (Deming, Shingo) (unverified). Shown on a synthetic case only. |
| P3 | **Exceptions go into one visible, formalized flow.** Workarounds are not forbidden; if one exists, it must be visible, with a reason, an owner and an outcome. | medium | Workaround research (Alter, 2014); the price of a ban in [../methodology.md](../methodology.md). |
| P4 | **Every exception has a price.** The cost of complexity eats what the exception earned; show the price when the deal is made. | medium | Wilson & Perumal (2009); computed by `ops agent-fit` as a with-and-without run. |
| P5 | **Production is parallel, approval is sequential.** Unsized, this gives overproduction. Approval is a separate step with its own capacity. | strong | Mathews (2026) [verified]; Jansen, LEI (2026) [verified]; induced demand on roads (Duranton & Turner, 2011) [verified]. |
| P6 | **The serial share limits the gain from more performers.** `1 / (s + (1 − s) / n)`; above `s = 0.5`, one performer or a checkpoint. | strong for the formula; the 0.5 threshold is a convention | Amdahl (1967), Brooks (1975) (unverified); Mathews (2026) [verified]. |
| P7 | **Ladder of performers:** rule → script → cheap agent → strong agent → human. Take the simplest that carries the step. | medium | Practitioner consensus on "simplest first"; in the synthetic case an agent gave the process no more than a script on the sorting step. |
| P8 | **Value moves from the resource to knowing where to apply it.** | medium | A token that can be made for free stops being currency (the Diablo II in-game economy) [verified]; Galdin & Silbert (2025) [verified]. |
| P9 | **The human is hardly watching.** Build control around what the person is busy with; show only what the decision needs. | strong | Alert override rates near 90 % (van der Sijs et al., 2006; Bryant et al., 2014) [verified]; Bainbridge (1983) (unverified). |
| P10 | **Divide work, do not re-check it.** Separate what the person does from what the agent does. | strong | Sagan (2004) on redundancy [verified]; Koyama et al. (2020) on double checks [verified]. |
| P11 | **An impartial judge.** Every number has a provenance; a recommendation passes a gate; a script guards against tampering. | medium | [../methodology.md](../methodology.md); enforced in code by the provenance guard. |
| P12 | **Diverse checks over more of the same.** | strong | The 1970 corn blight [verified]; Schindler et al. (2010) [verified]; Sagan (2004) [verified]. |
| P13 | **Misunderstanding signals are built into the system,** not trained into people or agents: schema failure stops the step; an unsourced statement is an assumption; zero questions triggers a sample check. | medium | Training and reminders sit at the bottom of the ISMP hierarchy [verified]. The construction itself is untested; the author's status for it is "we are trying this". |
| P14 | **A silent repair of an input is an exception.** It goes into the exception flow; a growing counter means "fix the input". | medium | Suppressing small fires stores up a large one (US Forest Service history) [verified]; "lower the water to show the rocks" (Ohno) (unverified). |
| P15 | **Ask those who do not complain,** and compare them with those who do. | medium | Observation selection [Nercy reasoning]; not separately checked. |
| P16 | **Do not hold an atrophying skill by the old means.** Strengthen the alternative: "the human only fires; another mechanism checks the targets". | medium | Bainbridge (1983) (unverified); a vigilance device becomes a routine gesture [verified]. |
| P17 | **Skill development moves out of the flow of work** into a separate setting, on other material. | speculative | Beane (2019) [verified] documents the problem; no tested solution was found. |
| P18 | **Break error chains with checkpoints.** With per-step success `p`, a chain of `n` steps succeeds with `p^n`; diversify the task across owners in time. | strong for the arithmetic | Handover as a check, not only a loss (Cooper et al., 1982) [partial]. |
| P19 | **Ignorance is a design tool.** The path to the needed information passes through the system that records the work. Show what the decision needs, not a shortcut around the record. | medium | The author's fulfilment example; blind receiving [partial]; Steblay et al. (2006) [verified] on why instruction is not isolation. |
| P20 | **Track, do not forbid.** A ban pushes work out of the system where nobody sees it; price the ban before imposing it. | medium | Alter (2014); the electronic logging mandate [verified from a press release]. |
| P21 | **Shared synchronization points** are part of system design: performers who never meet at a common point drift apart. | speculative | [Nercy reasoning]. |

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
| R12 | **A script is honest, an agent is deceptive** about a missing property: the script plainly lacks it, while the agent has something similar with the opposite sign, so a substitution looks successful for longer. | speculative | [Nercy reasoning]. The "inverted" entries of the catalog are estimates. |
| R13 | **More layers is not safer.** Layers of defence are not independent, and they add complexity of their own. | strong | Sagan (2004) [verified]; Koyama et al. (2020) [verified]. |
| R14 | **Removed friction moves the jam to the last non-copyable link,** the person who accepts. Compute that person's capacity before removing the effort. | strong | Duranton & Turner (2011) [verified]; Lee, Padmanabhan & Whang (1997) [verified]; the synthetic case in [README.md](README.md). |
| R15 | **Isolating information is easier for an agent than for a person,** if it is done by construction and not by instruction. One of the places where substitution is better. | medium | Steblay et al. (2006) [verified]. |
| R16 | **Copies do not give independence.** A debate between instances of one model does not leave the limits of what the first one knows. | medium | The 1970 corn blight as the general mechanism [verified]; for models, [Nercy reasoning]. |
| R17 | **Human performers refuse; that refusal was load-bearing.** A dishonest instruction was carried out by people in 42 % of cases and by machines in 93 %. Put the refusal into the system as a constraint. | medium | Köbis et al. (Nature, 2025) [verified]. |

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
- **P16 and P17.** If agents take the rough work, where masters come from is unanswered.
- **P13** is a design not yet built. Its strength should be revised after the first implementation.
