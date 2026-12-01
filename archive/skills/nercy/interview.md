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

## 2. Map of work, with its exceptions

### 2a. Exceptions: one visible flow

| Ask | Maps to |
|---|---|
| Which cases are handled differently from the normal path? Name the kinds. | `source.classes[]` with `share` |
| For that kind: where does it go instead? | routing by class: `probByClass` on edges |
| Does it jump the queue? | `classes[].priority`, `preemption` on the step |
| Who allows the exception, and why? | `informalPaths[]` or `journal.md` (reason, owner) |
| How does it usually end? | exit edges with `tag` |
| What does it bring you? What would you lose if you said no to it? | `costs`, revenue per class; question for `ops agent-fit --exception <class>` |
| Where do people work around the process because the official way is too slow? | `informalPaths[]`; do not forbid it, make it visible |

### 2b. Map of work

Go round 2a ⇄ 2b until the price of the exceptions stops changing.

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

## 3. Finding asobi

Ask for each step that might change its performer (a rule, a script, a bot, an agent, a new person). People do not name their asobi; ask about absences, delays and awkwardness, with an example from the last month. Before you ask a person about their own work, follow [docs/method/people.md](../../docs/method/people.md): tell them what is recorded, that findings never punish, and that the place is replaceable, not the person.

Four moves, in this order: collect, premortem, outgoing check, functions. The first three are wide and cheap.

### 3a. Collect: role interviews, the work chat, documents

Documents describe the declared work; most informal functions are only in heads and chats. Interview **every role the change touches**, including the roles that read what it produces, with the [role interview](../../docs/method/templates/role-interview.md). Ask each question for the last concrete case.

| Ask (each role) | Maps to |
|---|---|
| What do you do beyond the instruction or the regulation? | candidate function; role interview row |
| What would break if you were away for a week? | candidate function; what stops |
| Who would notice first, and how? | the reader; later the breakage signal |
| Where is it visible in the records: a CRM field, a chat, a log, a document? | the pointer that raises it to "trace" |
| Give the last concrete case. When, what happened, how did it end? | confirmation "case" |
| What do you yourself write, send or change that someone else reads? | the outgoing side of a person (3c) |
| What do you fix quietly when it comes in wrong? | silent repair; exception flow |
| Who else can do this when you are not there? | second carrier |

| Ask (the founder) | Maps to |
|---|---|
| Is there a chat where this work is coordinated? Can we export a recent period, with the team's consent? | the work chat export in `data/` ([people.md](../../docs/method/people.md#the-work-chat-and-the-role-interviews)) |
| Which documents describe this work: instructions, regulations, settings? | the declared work (test 2) |

Read the chat for requests past the system, reminders and nudges, corrections, one person answering for others, unanswered questions, things done "as always". Point to messages by date, never by author.

### 3b. Premortem

| Ask (the founder, and anyone who knows the work) | Maps to |
|---|---|
| Imagine the change was made. A month later things are worse. What are the reasons? Name as many as you can. | the premortem list, unsorted; each reason is a place to look, not a finding |

For each reason: look for a trace in what was collected, break it into functions (who, at which step, does what). A reason with no case and no trace stays "from words" and gets no decision. A reason that names a person is rewritten as a function of a role.

### 3c. Outgoing check

For everything switched off, changed or handed over: a service, a container, a script, a bot, a rule, an agent, a person. Use the [outgoing check](../../docs/method/templates/outgoing-check.md). Look at the records as well as asking: configuration, the target system's change history, outgoing call logs, sent messages.

| Ask | Maps to |
|---|---|
| What does it write into another system: a CRM field, a table, a spreadsheet, a status? | outgoing row → function |
| What does it send: messages, emails, notifications, reports? | outgoing row → function |
| What does it change, assign, close or delete by itself? On what schedule or trigger? | outgoing row → function |
| Who or what reads that? Who would notice it stopped, and after how long? | the reader; breakage signal needed where nobody would notice soon |

"Nobody mentioned anything" is "not checked", not an empty list.

### Candidates from all of 3a–3c, without judging

| Ask | Maps to |
|---|---|
| Who would be the first to notice if this person stopped doing it? | circular question; candidate asobi |
| If everyone worked strictly by the instruction, what would stop first? | candidate asobi |
| Where does work go past the system: a call, a chat, a favour? | channel past the system; `informalPaths[]` |
| Which rule did not work, or worked the opposite way? | candidate asobi or workaround |
| Do two people in the same role get different results? Who does better, and how? | positive deviance; candidate asobi |
| Who may say "no" here, and does? | decision right as a candidate asobi |

| Ask | Maps to |
|---|---|
| What happens when the person on step X is ill, on holiday, or has left? Do you have the dates, and a similar period to compare with? | absence; strong only with a comparable period and reliable presence data; `journal.md` |
| What stops being done towards the end of a shift? What happens to it the next morning? | fatigue as a limit |
| Who finds other people's mistakes, and when? | fresh look, background presence |
| Which step is never done by two at once? Why? | non-copyability; a resource of capacity 1 |
| What would be awkward to do here in front of a colleague or a customer? | shame, the witness (log cannot see this) |
| What do people give up on because it is "too much hassle"? | effort as a filter |
| When there is a dispute about what happened, what do people point to? | the indisputable artifact |
| Do different people decide the same case differently? | difference, independent errors |

The full list of kuse behind these questions, and the working table: [docs/method/shadow-properties.md](../../docs/method/shadow-properties.md).

### 3d–3e. Functions: understand, confirm, test, weigh, sort

| Ask (yourself, or the founder) | Maps to |
|---|---|
| Is there a trace of this in the records? A recent case? Or only words? | confirmation level: trace / case / from words; "from words" gets no decision |
| How much does the outcome depend on it, and what shows that? | weight: high / medium / low / unknown, with what confirms it |
| Is this something the system does, and is the system being switched off? | a declared function that still needs a decision |
| From their side, why does this make sense? Do they not know, judge wrongly, gain something we missed, or see something we do not? | knowledge hole / asobi / workaround |
| Is anybody at this place when it is needed? | structural hole |
| Did we look for the effect and see none, or did we not measure it? | habit vs. untested candidate |
| If the model says it matters: does the verdict hold when the driving assumption is varied across its range? | medium only if it holds; otherwise weak |
| If we pass the knowledge on, does the benefit stay with the other person? | the opening test: knowledge, record it in the system |
| Does this workaround pay the person more than it serves the process, or hide other work? | abuse point: a restriction may be right; otherwise make it visible |

Write one [asobi card](../../docs/method/templates/asobi-card.md) per candidate in the workspace. "No asobi found" is a valid result at standard or full depth, recorded as a forecast.

## 4. Placement

### 4a. For each asobi: transfer, a mod, or keep the person

The decision table and tie-breaks: [docs/method/decisions.md](../../docs/method/decisions.md).

| Ask | Maps to |
|---|---|
| Does this need a person, or only what a person happened to do here? Does it rest on shame, a name, a witness, consent? | keep the person vs. a mod; `journal.md` |
| Is the carrier leaving? Is there someone who can work alongside them now? | transfer, while the carrier is near |
| Could a simple rule give it back: a second signature, a question always asked? | a mod: rule without code |
| Could we hide something instead of adding something, so the work has to go through the record? | a mod: restriction ("ignorance as a design tool") |
| Could a script or a bot refuse to go on until the thing is there? | a mod: script; a check at the step's entry |
| Is there something a hard rule cannot catch, that someone or something should look at? | a mod: agent, or a person |
| Would moving a thing, changing a form or adding a stop do it? | a mod: physical change |
| Who would own it, and how would we see that it works? | owner and outcome; no owner → the step is not ready |
| How would anyone notice that it broke, without watching: what shows it, where, who sees it, how soon? | the breakage signal; none → the step is not ready |
| If nothing else is possible and we accept the loss: who decides, and what would tell us it matters? | the last row of the decision table; `assumptions[]`, `journal.md`, a forecast |

For every asobi, record on its card: every function it performed, the decision (transfer / mod / keep the person / loss accepted (the last row of the decision table) / not an asobi, substitution is better) and, for a mod, its kind, owner and how you will check it. Then state the asobi-risk of each role with its components ([role sheet](../../docs/method/templates/role-sheet.md)).

### 4b. Matching

| Ask | Maps to |
|---|---|
| Is step X the same every time, or does it need judgment? | rule or script vs. agent candidate; check with `ops agent-fit` |
| If it is a rule, is it written down anywhere? | "formalize first" if not |
| Who must answer for step X by name? Who must not see what? | the kuse the step needs |
| If a bot did step X: how much faster would it be, how often would it hand over to a person? | `ops agent-step --speed --escalate` — labelled assumptions with `--range` until a pilot |
| Who would approve what the bot produces, and how many per day can they take? | the approver's capacity; the overproduction check in `ops agent-fit` |
| Who checks the bot's work, and is it a different kind of checker? | origin of the checker; `journal.md` |

## 5. Forecast and control

| Ask | Maps to |
|---|---|
| For each premortem reason with a trace, before deciding: what exactly would happen, by when, and how likely is it (0 to 1)? Who, other than us, will judge whether it happened? | an event forecast: event, date, probability, judge ≠ author, registered with `ops judge add` ([forecast record](../../docs/method/templates/forecast-record.md) lists the fields) |
| Before we change it: what do we expect to break or stall, and what will the transfer or the mod give back? | a [forecast record](../../docs/method/templates/forecast-record.md); `ops forecast record` for a model forecast |
| Which number will show it, where does it come from, and what is it now? | metric, source, baseline |
| When do we check? (2–4 weeks after, a comparable period) | check date; `ops forecast check`; for an event forecast the judge sets the outcome with `ops judge resolve` |

### Control without attention

| Ask | Maps to |
|---|---|
| Which checks stop the work by themselves, and which only remind someone? | `journal.md`; controls that act on the world vs. on attention |
| Which approvals are now just a click? | approval step; candidate for "review by risk" |
| Where does a mistake in one step become the input of the next with no check in between? | an entry-control variant on the next step |
| Who actually reads the reports they get? | `journal.md` |
| Could the person doing step X get the information they need without going through the system that records the work? | "ignorance as a design tool": propose routing the information through the record |
| If a mod we built stopped working, would anything stop, or would nobody notice? | `journal.md`; a mod must stop the process when switched off |

Answer each change question with a [task card](../../docs/method/templates/task-card.md): materials, functions, confirmation, what stops, what does not break, decision and breakage signal, what is missing.

## Closing a round

| Ask | Maps to |
|---|---|
| Here is what the picture says now (one finding, with its interval). Does that match what you see? | a "conflict" label if it does not: `status: "conflict"`, `statements` |
| The next thing that would change the picture most is X. Can you tell me, or who can? | the top `missing` item from `ops next` |
