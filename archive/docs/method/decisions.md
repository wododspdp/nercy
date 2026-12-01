# Decisions per asobi and the asobi-risk of a role

*Part of [the Nercy Method](README.md), step 4. Status: a decision procedure written by reasoning; not tested on a live process.*

Step 3 ends with a sorted list: holes, asobi, workarounds, and the declared functions of performers that are switched off. This document says what to do with each, and how to state the risk a role carries. Terms: [terms.md](terms.md).

**Which functions get a decision.** A function at "from words" (no case, no trace) gets none; it goes to the gaps with the question that would raise it. The others are decided in order of weight, highest first ([terms.md](terms.md#function)). A declared function of a performer that is switched off is decided by the same table as an asobi: nothing else carries it.

## Before the table: holes and workarounds

| Item | Handling |
|---|---|
| **Knowledge hole** (does not know, or judges wrongly) | Give the information or the feedback. Not a decision about performers. Re-check after the next pass. |
| **Structural hole** (nobody is at the place when needed) | A placement: decide who or what is there, by the matching of step 4. |
| **Workaround of a system defect** (the system lacks a legitimate way) | Fix the system so the legitimate way exists and leaves a record. Until then, record the workaround as an exception. It may serve both the person and the process and still spoil the data. |
| **Workaround** (benefit to the person, not to the process) | Make it visible (an exception with a reason and an owner). First remove the benefit of holding on: share the knowledge, change what is rewarded, remove the reason the shortcut pays. Then decide again: it may turn out to be an asobi, a hole, or nothing. Never use it to punish ([people.md](people.md)). |
| **Holding on to knowledge** | A workaround of a special kind. Apply the opening test of step 3d: pass the knowledge on and see if the benefit stays with the other person. If it does, record it in the system. |

**When visibility is not enough.** The default is "make visible, do not forbid". A restriction or a ban is right at an **abuse point**:

- the workaround pays the person more than it serves the process; or
- it hides other work (it is a cover under which something else goes unrecorded).

Then choose the restriction by the same durable-to-fragile order as a mod, price the ban before imposing it (P20), and record it as a forecast: what work may leave the system because of the ban.

## The decision table

For each asobi, read the rows from the top. The first row whose sign holds gives the default.

| # | Sign | Default decision | Notes |
|---|---|---|---|
| 1 | The function rests on shame, face, responsibility by name, a witness, or consent | **Keep a person** in the place (the same or another) | A mod can support it, not replace it. |
| 2 | The function can be checked from the input or the output | **Mod**: first a rule, a restriction or a physical change; then a script; then an agent | Choose by the durable-to-fragile order ([shadow-properties.md](shadow-properties.md#rules-for-mods-that-hold)). |
| 3 | The carrier is leaving, and a successor can work alongside | **Transfer**, while the carrier is still near | Set a date; the transfer is done when the successor carries the function without the old carrier. |
| 4 | None of the above, and the carrier is still there (staying, or leaving with no successor yet) | **Keep the person** in the place, and look for a mod or a second carrier. If they are leaving: find a successor now and start a transfer while they are near | Raises the asobi-risk of the role until a second carrier or a mod exists. |
| 5 | None of the above, the carrier is gone and no mod is possible | **Accept the loss knowingly** | Who decided, what is lost, recorded as a forecast of what will break. Kept from version 1; open for the author. |

Every decision has an **owner**, an **outcome** by which it is checked, and a **breakage signal**: what shows that it broke, where, who sees it, how soon, without someone watching. It goes into a forecast record in step 5, with a judge who is not the author. Without an owner, an outcome or a breakage signal, the step is not ready.

**Where the breakage signal comes from.** The outgoing check names who reads what the old performer wrote. If a reader would notice within days, name that reader as the signal. If nobody would notice, or only after a month, build the signal: a check that stops the work or raises an alarm when the field stays empty or the message does not come. Prefer a signal that acts on the world over one that needs attention (the same durable-to-fragile order as mods).

## Tie-break rules

When two signs hold at once:

1. **Irreversible, legal, safety or money step.** Keep the person until a mod has been checked by outcome. Run the mod alongside the person first; remove the person from the place only after the forecast came true.
2. **Mod and transfer both possible.** Prefer the mod if it can be checked from input or output: a transfer creates a new single carrier, and the asobi can leave again with them. Use the transfer as a bridge while the mod is built.
3. **Mod and keep the person both possible** (row 1 and row 2 together). Keep the person; add the mod as support. A mod that checks the output does not give back shame or a name.
4. **Several asobi on one person, with different decisions.** Decide per asobi first. Decide the place of the person last, by what remains. If anything remains that rests on a human kuse, the person stays in that place; the rest of their work can move. The place is replaceable, not the person.
5. **The asobi is generative.** A mod rarely gives back growth. Prefer keeping the person or a transfer, or build a separate path for the growth outside the flow of work (see "Where masters come from" in [README.md](README.md)).
6. **The asobi is only "medium".** Decide, but write the forecast so that it can fail visibly, and set an early check date.
7. **High weight, low confirmation.** A function of high weight that rests on a case but no trace: decide, keep the old carrier or the old component in place until the trace is found or the forecast is checked, and put finding the trace first among the gaps.
8. **Price decides last**, only among the options that fit and can be checked.

## Asobi-risk of a role

The asobi-risk is an **ordinal level**, not a percentage. It is always printed together with the components it is made of. It is an **estimate** built from the asobi cards; the tool does not compute it yet.

**Components** (count from the asobi cards of the role):

| Component | Count |
|---|---|
| A | asobi on the role (passed the test, at least medium) |
| B | of A, without a second carrier |
| C | of A, confirmed strong |
| D | of A, with a decision that has an owner and an outcome |
| E | the largest number of asobi on one carrier (a person, a group or a role) that have neither a second carrier nor a decision |
| K | open candidates: failed only test 4 (still weak), or untested (test 3: effect not measured) |

**Levels.** Take the highest level whose rule holds. At express depth no level is set; the role sheet lists candidates only.

| Level | Rule |
|---|---|
| **none** | A = 0 **and** K = 0, at standard or full depth. This is the negative outcome, recorded as a forecast. With A = 0 and K > 0 the level is **not set**: the candidates must be checked first. |
| **low** | A > 0, and every asobi has a second carrier or a decision. |
| **medium** | At least one asobi without a second carrier and without a decision. |
| **high** | E ≥ 2 (several asobi on one carrier, none with a second carrier or a decision), or one such asobi on an irreversible, legal, safety or money step. |

Two notes are added to every level:

- **Strength.** "C of A strong." If C = 0, the level is marked "estimate from model and words".
- **Candidates.** "K candidates not yet checked." Many candidates mean the level may rise.

**Printed form.** One line per role:

> *Front desk: asobi-risk **medium** (estimate). 3 asobi; 2 without a second carrier, 1 of them with a decision; 0 strong, 3 medium; at most 1 undecided on one person. 4 candidates not checked.*

This form is used in the [role sheet](templates/role-sheet.md) and the [founder summary](templates/founder-summary.md). No number is more precise than its components.
