# Interview question bank

Short, plain questions, one decision each. Ask in the founder's language, in this order, and only the questions the current step needs. After each answer: write the field, label the number (`parameters["<path>"]`, `sources[].kind: "interview"`, `status: "assumed"` unless the founder shows data), add a line to `sources.md`. If the founder does not know: `status: "gap"`, write the `question` and `askWhom` (who would know), and move on.

Ask for an example from the last week or month whenever you can. "Last Tuesday" beats "usually".

Field names follow [contract/recipes.md](../../contract/recipes.md) and [contract/dictionary.md](../../contract/dictionary.md).

## 0. Warm-up: the whole thing in one breath

| Ask | Maps to |
|---|---|
| What does a customer (or an order, a request) go through, from first contact to done? Just the names of the stages. | `model.stations[]` ids and `label`s, `source.route` |
| What is one unit of work here: a customer, an order, a call, a ticket? | what an arrival means (note in `journal.md`) |
| Do you think in minutes, hours or days for this? | `model.timeUnit`, `costs.unitsPerWeek` |

## 1. Boundaries: inputs and outputs

| Ask | Maps to |
|---|---|
| How many new ones come in on a normal day? On the busiest day? | `source.lambda` (per time unit), `source.profile` if it differs by hour or day |
| Do they come evenly, or in bursts? | `source.cv` (< 1 even, 1 random, > 1 bursts) |
| In which hours do they come? Do you close at night or on weekends? | `source.profile`, `model.calendar` |
| Are they booked in advance? Do people come late or not at all? | `source.appointment.lateness`; no-shows as an exit edge with `tag` |
| For step X: what must be there before work can start? | input standard (note in `journal.md`) |
| For step X: what counts as done, so the next step can take it? | output standard (note in `journal.md`) |
| How often does step X send work back because something was missing? | an edge back with `prob` (returns) |
| Who fixes a bad input quietly instead of sending it back? | silent repair: `journal.md`, candidate for the exception flow |

## 2. Exceptions: one visible flow

| Ask | Maps to |
|---|---|
| Which cases are handled differently from the normal path? Name the kinds. | `source.classes[]` with `share` |
| For that kind: where does it go instead? | routing by class: `probByClass` on edges |
| Does it jump the queue? | `classes[].priority`, `preemption` on the step |
| Who allows the exception, and why? | `informalPaths[]` or `journal.md` (reason, owner) |
| How does it usually end? | exit edges with `tag` |
| What does it bring you? What would you lose if you said no to it? | `costs`, revenue per class; question for `ops agent-fit --exception <class>` |
| Where do people work around the process because the official way is too slow? | `informalPaths[]`; do not forbid it, make it visible |

## 3. Map of work

| Ask | Maps to |
|---|---|
| Who does step X? How many people at the same time? | `servers`, or `staffedBy: "pool"` with `resources[]` and `skills` |
| In which hours are they there? Lunch break? | `staffing` (steps, `period`), `staffing.breaks` |
| Does one person work on several steps? | `resources[].skills` across steps |
| How long does step X take for one item, typically? The quickest and the slowest you remember? | `serviceMean`; the spread → `serviceCv`; the range → a `range` value in `parameters` |
| Does step X need a room, a machine, a vehicle that is shared? How many? | `model.assets[]` with `capacity`, `needs` on the step |
| How long do customers wait before they give up? | `source.patienceMean` or the step's own `patienceMean` |
| Who approves before work goes on? How many can they approve in a day? | the approval as its own step with its capacity |
| Where does work pile up and wait? | the founder's view of the bottleneck; compare with `ops explain` |
| Is anything delivered or carried between steps? How long does it travel? | `transits[]` (`meanTime`, `cv`) |
| What does an hour of each role cost? What does one item bring? | `resources[].rate`, `costs`, `costs.currency` |
| Do you have an export from your CRM, POS, booking system or a log? | ask for the file in `data/`; then `ops import` / `ops draft` |

## 4. Placement, with the shadow-property check

Ask for each step that might change its performer (a rule, a script, a bot, an agent, a new person).

| Ask | Maps to |
|---|---|
| Is step X the same every time, or does it need judgment? | rule or script vs. agent candidate; check with `ops agent-fit` |
| If it is a rule, is it written down anywhere? | "formalize first" if not |
| What happens when the person on step X is ill, on holiday, or has left? | shadow property: tacit knowledge; `journal.md` |
| What stops being done towards the end of a shift? What happens to it the next morning? | fatigue as a limit |
| Who finds other people's mistakes, and when? | fresh look, background presence |
| Which step is never done by two at once? Why? | non-copyability; a resource of capacity 1 |
| What would be awkward to do here in front of a colleague or a customer? | shame, the witness (log cannot see this) |
| What do people give up on because it is "too much hassle"? | effort as a filter |
| When there is a dispute about what happened, what do people point to? | the indisputable artifact |
| Do different people decide the same case differently? | difference, independent errors |
| If a bot did step X: how much faster would it be, how often would it hand over to a person? | `ops agent-step --speed --escalate` — labelled assumptions with `--range` until a pilot |
| Who would approve what the bot produces, and how many per day can they take? | the approver's capacity; the overproduction check in `ops agent-fit` |

The full catalog behind these questions: [docs/method/shadow-properties.md](../../docs/method/shadow-properties.md). For every step that changes its performer, record in `journal.md`: the property, every function it performed, the outcome (keep / externalize / accept the loss / substitution is better) and, if externalized, its owner and how you will check it.

## 5. Control without attention

| Ask | Maps to |
|---|---|
| Which checks stop the work by themselves, and which only remind someone? | `journal.md`; controls that act on the world vs. on attention |
| Which approvals are now just a click? | approval step; candidate for "review by risk" |
| Where does a mistake in one step become the input of the next with no check in between? | an entry-control variant on the next step |
| Who actually reads the reports they get? | `journal.md` |
| Could the person doing step X get the information they need without going through the system that records the work? | "ignorance as a design tool": propose routing the information through the record |

## Closing a round

| Ask | Maps to |
|---|---|
| Here is what the picture says now (one finding, with its interval). Does that match what you see? | a "conflict" label if it does not: `status: "conflict"`, `statements` |
| The next thing that would change the picture most is X. Can you tell me, or who can? | the top `missing` item from `ops next` |
