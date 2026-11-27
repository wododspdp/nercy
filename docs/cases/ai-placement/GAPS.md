# Gaps of the ai-placement case and of the `ops agent-fit` command

The case is synthetic: every number is an assumption of the case author. Below is what the tool cannot do yet.

| Gap | What is done instead |
|---|---|
| "Risk-based sampling review" as a measure against overproduction is not computed by a run | it is named in the list of measures; only "WIP limit" against "no limit" is computed |
| Overproduction is checked only at the direct successors of the agent's step | more distant steps show up as "the queue moved to step X" |
| The WIP limit is a blocking buffer in front of the approver; a pull system (a signal upstream) is not modelled | when the blocking limit deadlocks, the variant is honestly left uncomputed |
| "A single exception flow" is a recommendation without a run: the exception step has no time and no owner in the model | the signs of scattered exceptions are computed from the model; no gain is made up |
| The mismatch between the journal and the model (transitions outside the scheme) is not computed in `ops agent-fit` | it is named under "what to measure" with a pointer to `ops discover` / `ops backtest` |
| The price of an exception: the class is named by a person (`--exception`), the only variant is "without the class", and revenue is the same for all types | the output has no verdict, only options; margin by type is in `ops money` |
| Spread from a mix of types at the input cannot be expressed by a twin | the recommendation "split the types into separate queues" comes without a run |
| The price of an agent call is not set by default, so the profit of a variant with an agent is overstated | time, throughput and losses do not depend on the price; money is not shown in the "script or agent" comparison |

## Specifics of the case itself

- **The model is not reconstructed from a journal.** The path "`ops visits` → journal → `ops log --template`" does not
  work on this network: the waits "with the lawyer / with the technical department" (roads) do not get into the visit
  journal, parallel exits tagged as bypasses merge, and the route by request type is lost. So `model.json` is written
  by `build-net.mjs` directly, and the tags say "assumption".
- **`model-measured.json` is a demonstration of the gate**, not measurements: the same synthetic numbers tagged
  "measured".
- **VIP priority** is set by the class's priority number; the price of the exception is the sum of the load on the
  overloaded line and the out-of-turn service — the two are not separated.
- **The effect of the input standard** (returns × 0.25) and of the procedure (cv → 0.6, rework × 0.5) are assumptions
  of the config `contract/agent-fit.json`, not promises.
