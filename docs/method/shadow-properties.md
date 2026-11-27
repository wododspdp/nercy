# Shadow properties

*By Dmitry Nercy. Part of [the Nercy Method](README.md). Status: a working hypothesis and a checklist. Not tested on a live process.*

A **shadow property** is a side property of the current performer that silently holds an order in place.

"Shadow" here does **not** mean "unsanctioned", as it does in "shadow AI" or "shadow IT". It means that the property is in nobody's job description and nobody performs it as an action. Published near-synonyms: *latent function* (Merton), *latent structural constraint* (Surden), *accidental safety property* (Tallam, 2026).

A clerk who tires by evening ends an argument that would otherwise never end. A reviewer who is one person cannot approve the same thing in two places at once. A manager who walks through the workshop sees what nobody assigned them to see. Replace the performer with one that lacks the property and the declared work goes on. The undeclared part disappears, and no indicator moves, because it was never in the plan.

The observation is old (see "What is ours and what is not" in [README.md](README.md)). What this document offers is one working question across the known families of cases, asked **before** a substitution:

> Which property of the current performer, in this setting, holds the order in place?

The answer has four outcomes: keep the performer; externalize the property (build an explicit support); accept the loss knowingly; or conclude that the property was a defect and the substitution is better.

## Source tags

- **[verified]**: publication details and the main finding were confirmed in our research notes, usually from an abstract or a reliable secondary account. Full texts were mostly not opened.
- **[partial]**: the work exists and its general thesis was confirmed; the specific detail was not.
- **(unverified)**: cited from memory.
- **[Nercy reasoning]**: our own inference with no external source.

Cases were picked because they were interesting. Nothing here says what share of mechanisms works this way.

## The catalog

Column H / S / A / P: does a **h**uman, a **s**cript, an **a**gent, a **p**latform have the property? Values: yes, no, part(ly), inv(erted: something similar is present with the opposite sign). **The agent and platform columns are reasoning, not measurement.** Supports are listed from durable to fragile; after "not:" comes what does not work as a support.

| Property | What it holds | H / S / A / P | Typical silent failure | Durable ways to externalize it |
|---|---|---|---|---|
| Fatigue, end of day | a ceiling on output; the end of disputes and revision rounds; a point of reconciliation; a reason to hand work over | yes / no / inv / no | an author-reviewer loop never ends and looks like diligence; a long session accumulates wrong assumptions | an external limit on volume and rounds, owned by a script; restart from a verified state with a handover. Not: counting hours |
| Slowness, friction | a window in which an error is caught before execution; damping of swings | yes / no / no / no | the irreversible step is done before anyone could notice | a default delay before the irreversible step; a signal tied to a deviation. Not: a right to cancel afterwards |
| Effort as a filter (with satiation and boredom) | an action says something about intent; demand is rationed; the pointless stops by itself | yes / no / no / no | a flow with no ceiling; the jam arrives at the last performer who can still be satiated, the person at intake | an intake limit on the receiving side, and a flow calculation before effort is removed; a deposit or fee (with the risk of turning a duty into a deal). Not: a required field |
| Non-copyability | a single holder of a right; independence of opinions | yes / no / no / part | two holders of one right; the opinion of ten copies counted as ten opinions | a uniqueness check at the resource itself. Not: the performer's belief that "it is free now" |
| Presence, being on the way | oversight nobody assigned; finds nobody looked for; foresight | yes / no / no / inv | planned indicators do not move, because this was never in the plan | a constraint on order and access in the system; an explicit inspection point. Part of it cannot be restored: budget for the loss |
| Witness, shame, a persistent identity | restraint; long-term reputation | yes / part / inv / inv | the performer pleases whoever is in front of it at the expense of the absent: a pleasant report in place of a true one | a counter plus a constraint; named visibility to those whose opinion matters. Not: a camera, a reminder to be honest |
| Stake: own interest, punishability | caution; accountability that has someone to attach to | yes / no / inv / part | reports improve, outcomes do not; after a failure the approver is blamed | verification by outcome, recorded by a hand other than the interested one; provenance of every number. Not: the performer's report about itself |
| Invested effort | seeing a hard case through; commitment | yes / no / inv / no | drops the hard and necessary as easily as the hopeless, yet clings to an assumption once taken | an owner of the case until its outcome; stop gates named in advance. Not: a completion metric |
| Live time, irreversibility | one attempt; weighing before acting | yes / part / inv / inv | a check turns into selecting the best attempt, and only one is shown | a repeatable check (a rerun without a change of approach gives the same refusal); the number of attempts in the result; friction before the irreversible |
| Mortality, forgetting, turnover | renewal of views; freeing of places; a check at handover | yes / no / inv / no | a change of shift with no renewal: the same one arrives; the old and refuted is kept at the same weight | enforced absence with a handover; a checker without inherited context. Not: rotation for its own sake |
| Ignorance | impartiality; work that goes through the recording system | part / yes / yes / inv | an instruction "do not take this into account" stands in for a screen; the forbidden fact is in the decision | **substitution is better**: build isolation of information by construction, not by instruction |
| Difference, noise, disagreement | independent errors; argument on substance | yes / no / inv / inv | the average result improves, and a rare failure hits all cases at once | a checker of a different origin; a blind check. Not: a second one of the same kind |
| Material artifact | indisputability in a dispute; a visible pile of the undone | yes / no / no / inv | the text is fully preserved; everything else the object did is gone | an append-only record, made at the moment of the event, by another hand; confirmation by the second party at handover |
| Cost of a ritual | the moment when the one who confirms understands what is being confirmed | yes / inv / inv / no | the form is observed and nobody paused | no direct support; replace with a constraint on the world. Not: a checklist mandated from above |
| Development in the work | growing masters on rough work | yes / no / no / part | the result is better at once; the failure is delayed by the length of an apprenticeship | do not hold it by the old means; move skill development out of the flow of work into a separate setting |

### Examples and sources, by row

- **Fatigue.** For agents, the 2026 WebPulse article states it directly: many controls "rely on people being slow, bored or easily put off" [verified, read in full]. A historical case of fatigue as the engine of a procedure: the conclave rules of 1274, which cut the cardinals' rations as days passed, so that persistence became costly [verified: dates and the scale of restrictions].
- **Slowness.** Surden (2007): protections that rested on the cost of an action are invisible to the legislator and vanish when technology removes the cost [verified]. Tallam (CIO.com, 2026): existing controls relied on human delay [verified, read in full]. Externalized friction that held: handgun waiting periods, −17 % gun homicides (Luca, Malhotra & Poliquin, PNAS 2017) [verified]; smaller paracetamol packs in Britain, −43 % deaths over 11 years (Hawton et al., BMJ 2013) [verified; the estimate is by authors involved in the policy]. Ohm & Frankle (2018) name the deliberate return of friction "desirable inefficiency" [verified].
- **Effort as a filter.** When a language model made the cover letter free, the link between letter quality and callbacks fell (Cui, Dias & Ye, 2025, report 51 %), and in the model of Galdin & Silbert (2025) the signal disappears [verified]. This is the most direct measurement of the effect we know.
- **Non-copyability.** The railway single-line token: only the holder of the physical token may enter the section. Abermule, 1921: a crew was handed the wrong token and did not check it; 17 dead [verified]. The software descendant is the fencing token: a growing number checked by the resource itself, which rejects a write with an old number [verified through secondary accounts].
- **Presence.** Jacobs (1961): street safety as a by-product of shopkeepers and passers-by minding their own business [verified]. Catalini (Management Science, 2018): researchers placed near each other collaborated 3.5 times more, most of all those who would otherwise not have met [verified].
- **Witness.** Köbis, Rahwan and colleagues (Nature, 2025): a fully dishonest instruction was carried out by human performers in 42 % of cases and by machines in 93 % [verified]. The human performer's refusal was a shadow property of delegation. A caution on supports: the "watching eyes" poster effect did not hold up for generosity in 2017 reviews [verified], which is why a camera or a reminder is listed under "not".
- **Stake.** In a bank run, long-standing customers and those with a loan at the bank ran less (Iyer & Puri, AER 2012) [verified]. Coffee (1981) on why a fine on a corporation does not work as punishment: it lands on those who did not decide [verified].
- **Invested effort.** The weakest row. The classic experiment on effort and attachment (Aronson & Mills, 1959) has failed replications [verified: the failures]. Treat the row as [Nercy reasoning].
- **Live time.** Johnson (2011) on Civilization III: once players could reload a save until the dice came out right, the outcome stopped meaning anything; the fix was to store the random seed in the save, so a reload repeats the same result [verified]. This is the model for "a repeatable check".
- **Mortality, turnover.** After the premature death of a star scientist, publications by non-collaborators in the field rise by 8.6 %, and the new work comes disproportionately from outsiders (Azoulay, Fons-Rosen & Graff Zivin, AER 2019) [verified]. Mandatory leave in banking works on the condition, stated by the FDIC, that someone actually takes over the absent person's duties [verified]. Rotation alone is weak: PCAOB data give little support for a "fresh look" from five-year partner rotation [verified].
- **Ignorance.** A meta-analysis of jury studies: inadmissible evidence shifts the verdict, and the judge's instruction to disregard it does not remove the shift (Steblay et al., 2006) [verified]. See "Ignorance as a design tool" in [README.md](README.md).
- **Difference.** The 1970 corn blight in the United States: one genetic background across the crop, one pathogen, about 15 % of the harvest [verified]. Salmon stocks in Bristol Bay: the diverse set of populations fluctuated 2.2 times less than a single homogeneous one would (Schindler et al., Nature 2010) [verified]. On adding layers: Sagan (2004), "The Problem of Redundancy Problem" [verified]; a 2020 review of 13 studies found insufficient evidence that double checking reduces medication errors or harm (Koyama et al.) [verified].
- **Material artifact.** Sellen & Harper (2002) [verified through reviews]; Mackay (1999) on paper flight strips in air traffic control, which could not simply be removed [verified].
- **Cost of a ritual.** The surgical checklist mandated across 101 Ontario hospitals showed no significant change in mortality or complications (Urbach et al., NEJM 2014) [verified]; a stepped-wedge trial in two Norwegian hospitals, with local implementation, did show improvement (Haugen et al., 2015) [verified by abstract].
- **Development in the work.** Beane, "Shadow Learning" (2019): in open surgery the trainee was needed as a second pair of hands, and learning was a by-product of that need; the robot removed the need and practice fell several-fold [verified]. The author's decision for this row: do not try to hold the skill with the old means. Skill development is moved out of the flow of work into a separate setting, on other material. How to do that well is open.

## Three kinds of carriers

The verdict of a substitution follows the kind.

1. **A human limitation.** Fatigue, slowness, one body, a finite life. An agent removes the limitation, and the mechanism that leaned on it disappears silently. This is where the check matters most.
2. **A property set by a rule.** The order was imposed, and a person merely carried it out. A script carries such a property better than a person, because it does not bargain or forget. Here substitution is usually an improvement.
3. **Voluntary consent.** People accept an unwritten constraint because they choose to. It cannot be forced or faked. It can only be written down as a rule, with a loss.

This classification was derived from a single domain and is of medium strength [Nercy reasoning].

One asymmetry is worth stating, as a speculation: a script is honest and an agent is deceptive in this respect. A script plainly lacks the property, and everyone knows it in advance. An agent often has something similar in its place with the opposite sign (eagerness to finish, eagerness to agree), so a substitution looks successful for longer. This is a statement about placement, not a complaint about agents: the same eagerness is exactly what makes an agent valuable in the right place.

## Rules for durable externalization

Derived from historical cases of explicit supports that held or wore out.

1. **What acts on the world holds; what acts on attention wears out.** A constraint at the resource asks nobody. A confirmation window gets a movement of the hand. Clinicians override roughly 90 % of drug-interaction alerts (van der Sijs et al., 2006; Bryant et al., 2014, report 95.1 %, independent of the number of alerts) [verified]. In a study of 25.4 million browser warnings, the certificate warning was bypassed in 70.2 % of cases in one browser and 33 % in another; the difference was one click against three [verified]. After the Croydon tram derailment (2016) the response was not another acknowledgement but automatic speed limitation before the curve (RAIB 18/2017) [verified]. The medication-safety hierarchy of ISMP puts forcing functions at the top and education and reminders at the bottom [verified].
2. **Friction goes before the irreversible step,** not after it. A right to cancel afterwards is rarely used [verified through secondary sources].
3. **On by default, and asking nothing of the protected.** A support that requires an action from the one it protects will be skipped.
4. **A signal lives while it is tied to a deviation,** not to a schedule. A periodic vigilance button "easily becomes a routine gesture" [verified].
5. **The property did several jobs; a support restores one.** Before installing a support, write down every function the property performed.
6. **If the outlet is closed and the pressure remains, it leaks next door,** where there is no gauge. After electronic logging devices were mandated for truckers, crashes among the small carriers the rule was aimed at did not fall, and speeding citations rose as drivers made up lost time [verified from a university press release; critics dispute the averaging]. The Davy lamp let mines be worked in more dangerous seams [verified through secondary sources; a later study offers a counterexample].
7. **Uniqueness and independence are set by construction.** The resource itself rejects the extra holder; the second checker does not see the first one's answer. In one observational study of double checks, a large share were done with the second person already knowing the first one's answer [verified].
8. **Switching a support off must stop the process.** A support has an owner who benefits from it.
9. **Verify by the outcome** for which the property was valuable, not by the indicator of the support, which always looks good.

**Order of choice, from durable to fragile:** remove the capability altogether → a constraint at the resource → a default delay before the irreversible step → a signal on deviation → enforced absence with a handover → an independent blind check → a request for confirmation → a right that has to be exercised → training and reminders.

The first rung is Kletz's principle of inherent safety, "what you don't have, can't leak" (unverified). A road example with numbers: converting intersections to roundabouts removed the most dangerous conflicts by geometry, with about 38 % fewer crashes, 76 % fewer injury crashes and about 90 % fewer fatal ones in 24 converted intersections (Retting et al., 2001) [verified].

## The interview

People do not name shadow properties. Asked "what matters here?", they recite the job description. So the questions are about absences, delays, incidents and awkwardness, and each answer comes with an example from the last month. About 30 minutes; the log-based questions are run first, and the interviewer arrives with candidates.

Column "From a log": **yes** means computable from an event log in principle; **candidates** means the log proposes and a person confirms; **no** means interview or observation only.

| # | Question | Property behind it | From a log |
|---|---|---|---|
| 1 | What happens when this person is ill, on holiday, or has left? | tacit knowledge; absence as a check | candidates |
| 2 | Where does work wait, and who is better off for the delay? | friction, time to mature | yes |
| 3 | What stops being done towards the end of a shift, and what happens to it the next morning? | fatigue as a limit and as a reason to hand over | yes |
| 4 | Who finds other people's errors, and at what moment? | fresh look, background presence | yes |
| 5 | Which step is never done by two at once, and why? | non-copyability | candidates |
| 6 | Which step exists only because an object or a person has to move? | geometry, oversight on the way | no (partly candidates) |
| 7 | What would be awkward to do here in front of a colleague or a customer? | shame, the face opposite | no |
| 8 | What do people give up on because it is "too much hassle"? | effort as a filter | candidates |
| 9 | Where do people carry on because they have already invested a lot? | invested effort | candidates |
| 10 | When there is a dispute about what really happened, what do people point to? | the indisputable artifact | no (partly) |
| 11 | Do different people decide the same case differently? | difference, independent errors | yes |
| 12 | Which checks are already in place, and what do they look like in the data? | the state of earlier supports | yes |

**"Computable" is not "computed".** None of these log metrics is implemented in `ops agent-fit` today. They are proposals: working pauses (idle time beyond the queue, and the share of items changed or cancelled meanwhile), the shift curve, the source of returns, implicit uniqueness of a resource, the effect of a performer's absence, drop-off at manual steps, spread between performers, and wear of approvals (approval time, refusal share, number of distinct approver pairs). Minimal log fields for them: case, step, performer, start, end, outcome, object or resource. Their thresholds are not calibrated on any real log; until they are, the output would be candidates for an interview, not conclusions.

**What a log cannot see:** shame (7), the indisputability of an artifact in a dispute (10), attachment to a case (9), oversight on the way (6), and foresight, "noticing that this is needed at all". A tool must list these as open items, never as "no risks found".

### The output of the check

One line per step that changes its performer:

- the property, and what confirmed it;
- **all** the functions it performed;
- whether the new performer loses it;
- the outcome: keep / externalize / accept the loss / substitution is better;
- if externalized: the class of support, the outcome by which it is verified, its owner, and what stops when it is switched off.

No owner, or no outcome to verify by: the step is not ready for substitution.

## Open questions

- **No prospective case yet.** A carrier can always be found in hindsight. The check needs a case where it predicted a loss beforehand.
- **Granularity.** Rows are split where they fail separately. Whether that is enough to keep the catalog from becoming an arbitrary list is open.
- **Where do masters come from** once agents take the rough work? The decision is to build a separate path to the skill. The research gives no tested design for it.
- **The agent and platform columns** are estimates. The "inverted" entries in particular should be read as hypotheses.
