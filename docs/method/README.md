# The Nercy Method: process before agent

*By Dmitry Nercy. Status: a method and a partial implementation in the open project Nercy. It has been exercised on synthetic cases only and has not been validated on a live business (see "Limits").*

People and agents do not replace each other. Every performer (a person, a rule, a script, an agent) has its place. People tire, feel shame, remember faces and cannot be copied. Scripts never tire and never bargain. Agents never get saturated, quietly patch a dirty input, and get copied, mistake included. These are not strengths or weaknesses. They are the properties the work rests on.

When AI does not pay off, the cause is rarely the AI. It is put in someone else's place. A person's work is read as a list of tasks, and no one sees what was resting on them. The tasks move to the agent; what was held quietly is gone. From the outside everything works. The order is not there.

The method makes those places visible. Boundaries and exceptions come first, then the map of work, then placement: each performer where its properties hold the order. Among those that fit, the most verifiable. Price decides last.

As long as the beneficiary is a human, the right place is not learned on its own. It is designed.

This text is the working-out of the [Nercy manifesto](../../MANIFESTO.md): not replacement, placement.

**What the method is against.** Not agents and not people. Its opponent is *replacement thinking*: reading a person's work as a list of tasks and not seeing what rested on that person. Replacement thinking fails in both directions. It puts an agent where a human property was holding the order, and it keeps a person where a rule would carry the step better.

**This is a method in favour of agents.** An agent dropped into an undefined process fails for reasons that have nothing to do with the agent, and the failure is then counted against agents in general. The failures described here are placement failures. Placing agents where they pay protects their reputation and the reputation of the people who build them.

Companion documents:

- [shadow-properties.md](shadow-properties.md): shadow properties in three levels, the working table, the rules for externalizing them, the interview.
- [shadow-properties-catalog.md](shadow-properties-catalog.md): the full catalog of 28 properties, for high-stakes substitutions.
- [principles.md](principles.md): the principles, each with its strength and source. The engineering detail lives there.
- [../methodology.md](../methodology.md): when a simulation tool may call a result a recommendation. This method inherits those rules.

## How to read this document

Three labels are used for what the tool can and cannot do:

- **computed today**: printed by `ops agent-fit` in the current code, shown in the worked example below;
- **planned**: decided by the author, not implemented yet;
- **interview**: cannot be read from an event log; someone has to ask or observe.

Everything `ops agent-fit` prints is subject to the gate from [../methodology.md](../methodology.md): a result built on assumed inputs is printed as a hypothesis, with the list of numbers to measure. Before a pilot, an agent's speed, escalation share and rework share are assumptions by construction, so "put an agent on step X" can only ever be a hypothesis at that point.

## The procedure

Five steps. The order is the method: process before technology, the outside of a step before its inside, and the fit of a performer before its price.

**Steps 2 and 3 are a loop, not a sequence.** Exceptions change the map of work, and the map shows new exceptions. Go round (exceptions ⇄ map of work) until the price of the exceptions stops changing from one pass to the next. Then move on to placement.

```
1 boundaries → [ 2 exceptions ⇄ 3 map of work ] → 4 placement → 5 control
                 until the exception price stops changing
```

### Step 1. Boundaries: inputs and outputs first

**Purpose.** A step with a dirty input looks chaotic, or looks like an agent candidate, until the input is fixed. A person who receives a bad input usually notices and asks. An agent usually patches it quietly and produces a plausible output, faster and in parallel, so the input problem disappears from view. That is a property of the performer, not a fault, and the process has to be built for it. So the standard of what enters and what leaves each step is set before anyone looks inside the step.

**Questions.**

- What counts as a valid input for this step, and who checks it at the entry?
- What counts as a finished output? (The output standard of one step is the input standard of the next.)
- Who silently repairs a bad input instead of returning it?

**Computed today.** The share of items a step sends back; which steps have a non-standard input; a variant "input standard plus entry control" run against the base on the same random seeds; and a direct comparison of that variant with "an agent on the raw input".

**Planned.** A counter of silent input repairs per step. Every silent repair, by a person or an agent, becomes a record in the exception flow of step 2. A growing counter means "fix the input".

**Interview.** What exactly gets repaired silently. By definition it is not in the log until the repair becomes a record. Also the share of items that arrive incomplete, and clarifications made "in words" between two steps.

### Step 2. Exceptions: one visible, formalized flow

**Purpose.** Workarounds and special cases are not forbidden. If they exist, they must be formalized and visible: a reason, an owner who decided, where the item went, how it ended. An invisible exception can be neither priced nor cancelled, and an agent placed in a process with invisible exceptions learns from rules nobody can see.

Every exception has a price. A special order adds variability to shared queues, and more variability at the same utilization means longer waiting for every other item. The margin of the special order is visible at the moment of the deal. Its cost is spread thinly over all other orders and appears on no invoice.

**Questions.**

- Who allowed this departure, why, where did the item go, how did it end?
- What does this exception bring, and what does it cost the rest of the flow?
- What would forbidding it cost, including the work that would leave the system unobserved?

**Computed today.** Whether exceptions are scattered (how many exception routes, from how many steps, how many without a named reason); branches that split almost evenly with no rule; and the **price of an exception**: what an exception class brings and what it costs everyone else in throughput, waiting and losses, from a with-and-without run on the same seeds. The tool gives no verdict here. It lists the options: a surcharge no smaller than the cost to the rest of the flow, conversion into a standard class, or declining.

**Not computed.** The gain from merging scattered exceptions into one flow. The exception step has no service time or owner in the model, and the tool refuses to invent them.

**Interview.** The reason for each exception and who sold it to the customer. Exceptions settled "in words" that never reach the log.

**Back to this step from step 3.** After the map of work is drawn, the exception list is read again: the map usually shows routes nobody had called exceptions, and pricing an exception usually changes where the constraint sits. The loop ends when another pass leaves the exception price within its interval. Today this loop is run by hand, by rerunning the command; the stopping rule is a convention of the method and is not computed.

### Step 3. Map of work

**Purpose.** Agents produce in parallel; people approve in sequence. An agent is never saturated: it has no "enough" of its own, so its output has no ceiling, and the queue moves to whoever accepts the work. If the two are not sized against each other, the result is overproduction: drafts, replies and proposals pile up in front of the person who has to accept them, age while they wait, and get redone or dropped. Approval is therefore a separate step with its own capacity.

The share of work that cannot be parallelized limits what any number of performers can add. The sequential share is `s = critical path / total work`: the work that has to happen one thing after another, divided by all the work. With `n` performers the speed-up cannot exceed `1 / (s + (1 − s) / n)`, and however many performers are added it never passes `1 / s` (Amdahl, 1967; Brooks made the organizational version of the argument in 1975; both are standard references that we did not re-open).

The rule that follows: **if parallel work cannot give even ×2, use one performer or a checkpoint.** A ceiling of `1 / s` that does not exceed ×2 means `s ≥ 0.5`: half the work or more is sequential. In that case adding performers buys little and costs coordination, so the step is given to one performer, or a checkpoint is inserted to cut the sequential chain. ×2 is the default and is configurable: a required speed-up of `k` gives the threshold `s ≥ 1 / k`. Kyle Mathews applied this to AI agents in February 2026 ("Amdahl's Law for AI Agents"): the speed-up is bounded by `1/H`, where `H` is the share of work that needs human judgment, and the reviewing human is a single server in a queue. We use his formulation with credit. What we add is the application to approvals in a business process and the intent to compute `s` from the process model.

**Questions.**

- Where is the constraint? Which part of the work does not parallelize?
- How many items can the approving person accept per day?
- Is this step judgment, or an unwritten rule? (A log shows both as spread.)

**Computed today.** The main constraint (by probing "this step three times faster" and reading the whole-process result). Four classes of step, in a fixed order of tests:

| Class | Meaning | What to do |
|---|---|---|
| formalize first | no stable way of doing the step yet; often the cause is the input | boundaries, exception flow, then a rule; no agent yet |
| rule or script | the step is deterministic | a rule, a form, a routing table, a script |
| agent candidate | the process around the step is formalized, the step is the constraint, the work needs judgment | simulate, pilot, forecast, then deploy |
| no gain | an agent would work, but the process would not notice | nothing; record where the queue would have moved |

And the **overproduction check**: the agent's possible output rate against the capacity of the approving step, the queue in front of the approver before and after, the share of produced work that goes stale, and a WIP-limit variant.

**Planned.** The sequential share `s = critical path / total work`, the speed-up ceiling `1 / (s + (1 − s) / n)` with its limit `1 / s`, and the ×2 rule above with a configurable target. None of this is computed today.

**Interview.** Telling judgment from a missing rule.

### Step 4. Placement

**Purpose.** Match each step with a performer. Placement is a matching, in three moves, in this order:

1. **Properties.** The properties the step needs are matched with the properties of the performer. A step that needs someone to answer for it by name needs punishability. A step that must give the same answer every time needs a rule. A step that must not see a fact needs a performer that can be kept ignorant of it.
2. **Verifiability.** Among the performers that fit, take the most verifiable: the one whose work is easiest to check by its outcome. A rule or a script is usually more verifiable than an agent, and that is the only reason it often comes first.
3. **Price.** Price decides last, among performers that fit and can be checked.

A human is not "the last and most expensive resort". A human is the performer whose properties the step needs. The same holds for an agent: it belongs where its properties (speed, patience with volume, being held in ignorance by construction) are what the step needs.

Value moves from having the resource to knowing where to apply it.

"Start with the simplest thing that works" is a consensus among practitioners. Here it lives inside move 2, as a rule of thumb: simpler performers are usually more verifiable. It is not the ordering principle, because an order by price puts the human at the end as a cost.

**The shadow-property check is part of this step.** The map of work answers "what is done at this step". It does not see what nobody did as an action: the performer got tired, was the only one, walked past, cared about their own name, went on holiday. Replace the performer and the declared work continues, while that part disappears without a signal. We call such a side property a *shadow property* (defined in [shadow-properties.md](shadow-properties.md); it does not mean "unsanctioned", as in "shadow AI").

Before any substitution, for each step that changes its performer, ask: **which property of the current performer, in this setting, holds the order in place?** The check has four outcomes:

1. keep the performer;
2. externalize the property: build it explicitly, as a constraint, a limit, a record;
3. accept the loss knowingly;
4. the property was a defect, and the substitution is better.

The check can cancel the substitution. A step with no owner for the explicit support, or no outcome by which to verify it, is not ready.

**The check has three levels**, so that it costs as much as the decision is worth:

- **Six families, for the founder.** *Body* (the performer tires and gets full), *Place* (they are physically there), *Uniqueness and lifetime* (there is one of them; they do not know everything; they grow in the work), *Stake* (the outcome touches them), *Multitude* (different people decide differently), *Thing and ritual* (the work lives in an object or a ceremony). One plain question per family.
- **Lead properties, checked by default.** One or two per family, which the agent running the check goes through without being asked: saturation; presence ("walked past and noticed"); non-copyability and ignorance; shame; diversity and disagreement; the cost of ritual (friction).
- **The full catalog of 28 properties**, for high-stakes substitutions: [shadow-properties-catalog.md](shadow-properties-catalog.md).

The families, the questions and the lead properties are set out in [shadow-properties.md](shadow-properties.md).

**Agents have shadow properties too.** The check runs in both directions: what the old performer took away, and what the new one brings. Three properties of an agent that a process starts resting on without anyone deciding so:

- **It is copied together with its mistake.** Copies fail together, so a check of one copy by another is not an independent check. Diversify the task across performers in time: a checker of a different origin, a handover, a checkpoint.
- **It is never saturated.** Output has no ceiling, and the queue moves to whoever accepts the work. This is the overproduction of step 3.
- **It quietly patches a dirty input.** It proceeds confidently, and the input problem disappears from view. Every silent input fix must be logged into the single exception flow of step 2; a growing counter means "fix the input".

These are stated in the same tone as a person's fatigue or shame. They are not flaws. In the right place each of them is what makes an agent worth having.

**Questions.**

- Which properties does this step need, and which performer has them?
- Among the performers that fit, whose work is easiest to verify by its outcome?
- Does the performer have capabilities this step does not need? (Removing a capability is stronger than guarding it.)
- Who owns the stop condition? It should live outside the performer.
- Do the performer and its checker differ in origin?

**Computed today.** The comparison of placements on the same random seeds: an agent on a step against the base, a script against an agent, with the agent's numbers as labelled assumptions with ranges, and a statement of whether the verdict holds at each end of each range.

**Planned / proposed.** A shadow-property report per step: candidates from the log (working pauses, shift curves, who initiates returns, implicit uniqueness of a resource, worn approvals) and an explicit list of what the log cannot see. None of this is implemented. Today the check is a checklist and an interview.

**Not computed.** The matching itself. Today the tool compares placements that a person proposes; it does not derive the needed properties of a step or rank performers by verifiability.

**Interview.** The twelve questions in [shadow-properties.md](shadow-properties.md). People do not name shadow properties; to them it is "how it has always been". The questions are therefore about absences, delays and awkwardness, each answered with an example from the last month.

### Step 5. Control without attention

**Purpose.** Assume the human is hardly watching. Control is built around what the person is busy with and shows only what is needed for the decision. Work is divided between person and agent, not re-checked by one after the other.

Five constructions:

1. **Provenance.** Every number carries an interval and a source, enforced by a test-time guard.
2. **Gated recommendation.** The tool judges forecasts, not people: the word "recommend" appears only when the model has passed a backtest on held-out data and rests mostly on measured inputs. Otherwise the output is a hypothesis. The tool has a blind spot of its own; see "The tool is a performer too" below.
3. **Diverse checks.** A second checker of the same origin repeats the first one's error, and copies of one agent fail together. Prefer a different mechanism over more of the same one.
4. **Built-in misunderstanding signals.** Not trained into people or agents, but built into the system: an input that fails its schema stops the step and the system asks a question; a statement without a source is marked as an assumption; zero questions where questions are normal triggers a sample check; people who do not complain are surveyed and compared with those who do.
5. **The number of attempts is part of the result.** "Passed on the seventh attempt" and "passed" are different statements. A check should be repeatable, so that a rerun without a change of approach gives the same refusal.

**Questions.**

- Which controls act on the world, and which act on someone's attention?
- Which approvals have already become a gesture?
- Where does the error of one step become the input of the next without a checkpoint?

**Computed today.** Provenance and the gate (items 1 and 2), for every command.

**Planned.** The misunderstanding signals, marked by the author as "we are trying this". Attempts per item, the origin of the checker, and the length of a chain without a checkpoint are proposals.

**Interview.** Who actually reads what they are shown.

## Worked example: a synthetic service desk

**This case is synthetic.** Every number in the model, including all step times, is an assumption of the case author, not a measurement and not client data. It illustrates the mechanics and proves nothing about real businesses. Accordingly the tool prints every class below as a hypothesis ("measured 0 of N key numbers") and names what to measure.

The process: 20 requests per hour; a sorting step; a first line of three people answering typical questions; one senior person who approves every answer; a small claims desk; a documents desk. Run settings: seed 1, 5 replications, window 100 to 1100 hours; intervals are 95 % over replications. The CLI text is currently Russian; the numbers below are quoted from the real output of `ops agent-fit` and the meaning is translated.

**Base.** Throughput 15.09 per hour [14.99; 15.2], 24.5 % of requests lost [23.91; 25.1], mean time through the process 1.617 h [1.533; 1.7]. The first line is the main constraint.

**Step 1, boundaries.** The claims desk sends 25 % of its items back for clarification. Two variants on that step:

| Variant | Change in mean time through the process |
|---|---|
| Input standard plus entry control (returns 25 % → 6.25 %, an assumed effect) | −0.2711 h [−0.3355; −0.2068], −16.8 % |
| An agent on the raw input | −0.1329 h [−0.2102; −0.05566], −8.2 % |

The input standard beats the agent on raw input; the paired difference is 0.1382 h [0.1222; 0.1543] in favour of the standard. The claims step is classified "formalize first", with the cause named as the input.

**Step 2, exceptions.** Three exception routes from three steps, one with no named reason: scattered. The price of the "VIP" exception (5 % of the flow, answered out of turn): it brings 0.937 requests per hour [0.9009; 0.9731], and it costs the rest of the flow 0.82 requests per hour [0.7859; 0.8541], 0.1422 h of extra time each [0.1099; 0.1745], and 3.364 percentage points of losses for the whole flow [3.166; 3.562]. No verdict is given, only the three options.

**Step 3, the trap.** An agent on the first line looks like the obvious move, and for the process as a whole it is an improvement: throughput +2.753 per hour [2.668; 2.837], which is +18.24 %, and losses down by 13.78 points. But the queue moved to the senior approver: from 1.311 items [1.232; 1.39] to 11.75 [11.33; 12.17]. Under the assumed agent numbers the agent can deliver 26.19 answers per hour [13.1; 52.38]; the approver clears 14.29 [11.9; 17.86], 1.833 times less. 12.3 % of submitted answers [11.95; 12.65] go stale waiting for approval.

A WIP limit of 3 in front of the approver brings the approver's queue to 2.598 [2.573; 2.623] and stale work to 2.967 %. The queue reappears upstream, where it is created (0.2628 → 2.854). Against the variant without the limit the tool's verdict is **mixed**, and it says so: mean time −0.2285 h, but throughput −0.2184 per hour, losses +1.124 points, and profit worse. The limit does not cure overproduction for free. It makes its price visible; the remaining remedies are review by risk, quality rules at the entry, and unloading the approver.

**Classes.** First-line answers: agent candidate. Claims: formalize first. Approval: agent candidate, but the verdict flips to "indistinguishable from base" if the escalation share is 0.4, so that number is the first thing for a pilot to measure. Sorting: a rule or script is enough, and an agent gives the process no more than a script. Documents: no gain.

## The tool is a performer too

The tool that runs this method is itself a performer, and it has a shadow property of its own: **it sees only what is recorded.** Work done around the system (a phone call, a favour, a fix made in passing) does not exist for it. A tool that forgets this will report "no problems found" about exactly the work it cannot see.

The method answers in four parts.

1. **The judge judges forecasts, not people.** The tool's verdicts are about a model and a prediction: this change, in this process, is expected to give this result. It does not rate performers.
2. **The judge of the judge is reality.** Every forecast goes into the forecast registry (`ops forecast record` / `ops forecast check`): written down **before** the change, checked against what happened **after**. The registry is an append-only, hash-chained file, so a forecast cannot be quietly adjusted once the outcome is known.
3. **The blind spot is reduced by design.** Ignorance as a design tool (next section) routes the path to the needed information through the system, so that more of the work leaves a record. Bypasses are allowed, but they are formalized and visible: they enter the record as exceptions, with a reason and an owner (step 2).
4. **What stays invisible is stated as a gap.** The tool lists what it could not see as open items, never as "no risks found".

In one line: **impartial about what it sees, honest about what it does not, checked by reality through the forecast registry.**

The registry and the gate exist in code today. No live forecast about an agent placement has been registered yet (see "Limits").

## Ignorance as a design tool

Information can be routed so that the visible path to it runs through the system that records the work.

The author's example comes from a fulfilment warehouse. If the customer tells the worker which cell the parcel is in, the worker goes straight to the cell and enters nothing in the database. If the customer does not know the cell, the worker has to open the database to find it, and records the work on the way. Nothing was forbidden and nobody was trained. The worker's ignorance of the cell is what makes the record happen.

The principle: **the path to the needed information passes through the system that records the work.** Show what is needed for the decision, but not a shortcut around the record.

This fits with "show only what is needed" from step 5: the question in both cases is what a performer should see, and the answer is designed, not left to chance. It applies to agents directly, and often more easily than to people, because an agent's access to information can be set by construction. An instruction to "disregard" a fact does not work as isolation, for people or for agents; a wall does.

Nearest relatives, which we credit and do not claim to improve on: **blind receiving** and blind counts in warehouse and audit practice (the receiver is not shown the expected quantity, so the count is really made); **forcing functions** (Norman, cited from memory); **poka-yoke** (Shingo; see "On whose shoulders"). In blind receiving the aim is an independent count; here the aim is to make the recording system the only path to the information. In our review of 28 Nov 2026 we did not find this used as a design principle for processes with agents.

## Where masters come from

A master used to grow on the apprentice's rough work: the trainee was needed as a second pair of hands, and learning was a by-product of that need. When the rough work goes to a performer that does it better than a novice, the result improves at once and the supply of masters stops, with a delay equal to the length of an apprenticeship (Beane, 2019; see "Development in the work" in [shadow-properties.md](shadow-properties.md)).

The method's position is not to hold the skill by the old means, by keeping rough work with people for the sake of training. **The skill must be trained on other material and in other settings**, outside the flow of work. How to do that well is open; the research we found documents the problem and gives no tested design.

## It is not jobs that disappear, it is places

A job is a bundle of places: points in a process where a particular property of a performer holds the order. When a new performer arrives, some of those places move and some stay, and the job is redrawn along that line. Take the accountant. The postings go to the machine: they are deterministic, and a rule carries them better. The place "sign and answer to the tax authority" stays with a person, because it rests on punishability (the Stake family): a penalty that lands on this particular person and cannot be passed on. The forecast registry checks places inside concrete processes: this step, this performer, this predicted result, written before and checked after. Any claim about the labour market as a whole is an inference from that data and is stated as an inference. Today the registry holds no live placements, so the accountant is an illustration of the reasoning, not a finding.

## Why not let the model figure it out

The strongest objection to step 1 is Ethan Mollick's essay "The Bitter Lesson versus The Garbage Can" (July 2025). Companies spend months mapping messy processes before deploying AI; what if that is backwards, and it is enough to define a good outcome and let the agent find the path? He leaves the question open. It deserves a direct answer.

The bitter lesson (Sutton, 2019) holds where millions of trials can be run against a fixed and verifiable reward: games, code with tests. In a business the reward is the reaction of people, and three things change.

1. **Trials are few and costly.** There is no replay on customers and staff. Each attempt spends real trust and money.
2. **The environment reacts to the experiment.** Observation changes behaviour (the Hawthorne studies). A measure that becomes a target stops measuring (Goodhart; Campbell). A regularity found under one policy shifts when the policy leans on it (the Lucas critique).
3. **The most effective mechanics are pushed to extremes and break.** An optimizer takes whatever works and drives it until it no longer does.

So as long as the beneficiary is a human, the boundaries of the process are set by design and not learned. Mollick's argument concerns how an agent reaches an outcome. Steps 1, 2 and 4 concern what must stay true around the agent, whichever path it takes.

**The honest boundary.** Where the beneficiary is not a human, machine to machine with a verifiable reward, Mollick may be right, and the design effort there can be lighter. This is the author's position, not an experimental result. Of the references in this section we read Mollick's essay in full; the others are standard and were not re-opened.

## On whose shoulders

Four debts are large enough to name before anything else.

- **Lisanne Bainbridge, "Ironies of Automation"** (*Automatica*, vol. 19, no. 6, 1983, pp. 775–779). Automating a process can expand the problems of the human operator instead of removing them: the person is left with the tasks the designer could not automate, and with monitoring, which people do poorly. Step 5 ("the human is hardly watching") and the point about atrophying skill stand on this paper.
- **Shigeo Shingo, poka-yoke** (*Zero Quality Control: Source Inspection and the Poka-Yoke System*, English edition 1986). Make the error impossible or immediately visible at its source, by the construction of the work and not by asking for attention. Step 1 (control at the entry) and the rule "what acts on the world holds; what acts on attention wears out" are in this line.
- **Lean and the Theory of Constraints.** From Lean (Ohno and the Toyota Production System; Womack & Jones): overproduction is a waste, work in progress is limited, and a problem is made visible instead of being absorbed. From Goldratt (*The Goal*, 1984): the throughput of the whole is set by its constraint, and an improvement anywhere else changes nothing. Step 3 is these two ideas applied to agents and approvers.
- **Chesterton's fence** (G. K. Chesterton, *The Thing*, 1929, the chapter "The Drift from Domesticity"). A reformer finds a fence or gate across a road, sees no use for it and wants it cleared away; the answer is that he may clear it away only once he can say what its use is. **This is the closest relative of shadow properties, and the shadow-property check is the same principle.** What Nercy adds is narrow and practical:
  1. a **systematic check before a substitution**: one question per step that changes its performer, with a catalog of the fences that are usually there and an interview for finding them, including the ones nobody built on purpose;
  2. the **price of an exception**: a number for what an arrangement brings and what it costs everyone else, so that "keep the fence" and "remove it" can be compared;
  3. making both a **tool output**, with provenance and a gate on its own wording, so the check does not depend on someone remembering to ask.

Bainbridge's and Shingo's publication details and the source of Chesterton's passage were confirmed by search on 28 Nov 2026; the full texts were not re-read for this document, and the summaries above are ours. The Lean and Goldratt references are standard and were not re-opened.

## What is ours and what is not

Almost every ingredient is established. The list of ancestors is long, and we would rather name them before a reader does.

**Ancestors.**

- Chesterton (1929): the fence. See above.
- Merton (1949): mechanisms have latent functions nobody intended or acknowledges.
- Woods and colleagues (Sarter, Woods & Billings 1997; Dekker & Woods 2002): the "substitution myth". Putting a machine in a person's place does not leave the rest of the system unchanged.
- Bainbridge (1983): the ironies of automation. See above.
- Surden (2007): latent structural constraints. Protections that rested on cost vanish silently when technology removes the cost, and should be identified and replaced explicitly.
- Sellen & Harper (2002): practices rest on the properties of paper; a replacement must reproduce the properties, not the look.
- Latour (1988, 1992): norms delegated to things, such as the door-closer and the speed bump.
- HSE CHIS7 (2003): a formal check before organizational change, mapping tasks and individuals from the old organization to the new.
- Hollnagel: work as imagined versus work as done.
- Hammer (1990): do not automate a broken process. Goldratt: throughput is set by the constraint.
- Wilson & Perumal (2009): complexity costs, on which the price of an exception builds.

Our research notes opened HSE CHIS7 in full; Merton, Woods, Surden, Sellen & Harper and Latour were checked through abstracts or reliable secondary accounts; Bainbridge's publication details were confirmed by search; Hollnagel is cited from memory. Hammer, Goldratt and Wilson & Perumal are carried over from the project's existing methodology documents.

**Recent neighbours (2025–2026).**

- Mathews, "Amdahl's Law for AI Agents" (2026): the formula of step 3.
- Jansen, Lean Enterprise Institute (2026): jidoka, poka-yoke and review-debt limits for coding agents. Steps 3 and 5 in Lean language, for software.
- adyog WebPulse, "AI Agents Are Testing Limits Built on Human Slowness" (2026), and Tallam in CIO.com (2026), who calls the same thing an "accidental safety property". Both describe controls that silently rested on human slowness, boredom and fatigue. The first even gives a four-step method for friction. This is the closest prior statement of the shadow-property idea for agents.
- Winter (2026): six questions about decision rights before an agent acts.
- "Automation Auditor" (aicompetence.org, 2026): a six-step procedure with a "standardize first" outcome, close in form to our steps 1, 2 and 4.
- Microsoft's "Core business process transformation pattern" (2026): redesign before you automate.
- Calvanese, Dumas and colleagues, "Agentic BPM: A Research Manifesto" (2026), and Yang and colleagues on agentic process mining (2026): the academic umbrella, read by abstract only.
- Garicano, Li & Wu (2026): jobs as bundles of tasks that are costly to separate; read by abstract only.

**What we claim.** In our review of 28 Nov 2026 we did not find these assembled elsewhere:

1. **The assembly** of known ideas into one ordered procedure for placing AI agents in a business process.
2. **The extended catalog of shadow properties.** The principle is Chesterton's fence, and slowness, fatigue, boredom and friction were already described for agents in 2026. Shame and the witness, non-copyability, physical presence, the fresh look, turnover, saturation and ignorance we did not find as one working list, nor applied to replacing a performer inside a business process.
3. **Ignorance as routing**, as a general design device for processes with agents. The mechanism itself is known from blind receiving.
4. **The price of an exception** as a number assigned to each exception before the decision.
5. **An executable tool** that computes part of this from a process model and event logs, with provenance and a gate on its own wording.

That review was targeted, not systematic. It ran in English-language search, did not reach paid reports or books, and found no German or Japanese sources on Lean and AI, which is a gap in the search and not evidence of absence. The field is converging from several sides right now. If any of the five turns out to be described elsewhere, the claim should be withdrawn and the reference added. None of this is a claim to a new science; it is an assembly and a tool.

## Limits

- **No live validation.** No registered live forecasts for agent placements exist. Everything here is a working hypothesis and a procedure.
- **No prospective case.** "This mechanism had a carrier" is always confirmable in hindsight. To be more than a vocabulary, the method needs at least one case where the question, asked before a substitution, predicted a loss that an ordinary task mapping missed. The forecast registry exists for recording such a prediction beforehand.
- **Steps 4 and 5 are mostly checklist today.** Boundaries, exceptions, exception price, overproduction and the four classes are computed. The matching of step 4, the shadow-property check at all three levels, the sequential share with the ×2 rule, the stopping rule of the exceptions ⇄ map loop, and the misunderstanding signals are not.
- **The tool sees only what is recorded.** Its verdicts cover the recorded part of the work. The registry checks its forecasts; nothing checks what never entered a record, except the interview.
- **The agent's own shadow properties are reasoning,** drawn from how agents are built and from analogies in other fields, not from measurements on live processes.
- **The labour-market paragraph is an inference** with no registry data behind it yet.
- **Thresholds are conventions** until calibrated on real logs.
- **A property belongs to a performer in a setting.** Shame, presence and irreplaceability are relations between a performer and its surroundings (Latour's objection). The question is useful; as an ontology it is exposed.
- **The catalog could decay into an arbitrary list** of "people are better at X" (the objection of Dekker and Woods to such lists). Our answer so far: rows are split where they fail separately.
- **Value outside flow is out of scope.** An agent may be worth having for quality, night coverage or a new service. The method prices time, throughput and money in an existing process and says nothing about the rest.
