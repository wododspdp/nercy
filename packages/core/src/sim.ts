import { mulberry32, hashSeed, type Rng } from './rng.js';
import {
  sample, nextArrivalTime, validateRateProfile, sampleShift, shiftDistMin, validateShiftDist,
  type Dist, type ArrivalSpec, type ShiftDist,
} from './dist.js';
import { EventHeap, type SimEvent } from './heap.js';
import { validateStaffing, validateServicePace, paceAt, type ServicePace, serversAt, nextChange, stepAt, inTimeWindows, type TimeWindows, calendarClosed, isClosed, expandBreaks } from './staffing.js';
import {
  validateResources, validatePooledStations, rankResourcesForStation, hasExclusiveCapacity, usesPool, skillOf,
  validateRules, validateClasses, validateClassRoutes, validateDispatch,
} from './resources.js';
import { validateAssets, assetUnitsAt, nextWindowEdge, type AssetCfg, type AssetMetrics } from './assets.js';
import {
  quantileSorted, validateDistributionCfg, leadDistribution, Reservoir,
  DEFAULT_STATION_RESERVOIR,
  type DistributionCfg, type LeadDistribution, type WaitSample,
} from './distribution.js';

/* ───────────────────────── Network configuration ───────────────────────── */

/**
 * ITEM CLASS. A real system almost always serves several flows with a different
 * cost of waiting: VIP and regular, incident and planned request.
 *
 * `share` is the fraction of the flow (normalised automatically); for `priority`,
 * LOWER means more important. A class-specific service distribution is optional:
 * without it the class is served as configured on the station.
 *
 * ⚠ Priority does NOT create capacity. Speeding up the important class is paid for
 * by slowing down the others, and the total bill is fixed by Kleinrock's
 * conservation law — a regression test checks exactly that.
 */
export interface ClassCfg {
  id: string;
  /** fraction of the arrival flow (normalised by the sum) */
  share: number;
  /**
   * priority: lower = more important.
   *
   * EQUAL priority across different classes is not an error: it means ONE shared queue
   * ordered by arrival time ("case type": own service times on stations, but no overtaking).
   * Classes of the same priority neither outrank nor preempt each other; declaration order
   * decides nothing.
   */
  priority: number;
  /** class-specific service time; without it the station's distribution is used */
  service?: Dist;
  /**
   * "Class × station" service time: station id → service distribution of the class ON THAT
   * station. Overrides the class `service` on that station; a station without an entry uses
   * the class `service`, and failing that its own. The key must be a station (checked before the run).
   */
  serviceAt?: Record<string, Dist>;
  /**
   * APPOINTMENT ARRIVALS per class (private reference case: pick-ups and returns run late differently).
   * Overrides `SourceCfg.appointment` for items of this class.
   */
  appointment?: AppointmentCfg;
}

/** Default "lateness vs plan" thresholds, hours: earlier than plan by >1 h, later by >3 h, later by >12 h (measured in the private reference case). */
export const APPOINTMENT_DEFAULT_THRESHOLDS: readonly number[] = [-1, 3, 12];

/**
 * APPOINTMENT ARRIVALS. The source flow (λ or a profile) generates the PLANNED times T of items;
 * the actual arrival is A = max(0, T + L), L ~ `lateness` (may be < 0 — arrived early).
 * The item keeps T, and the engine measures "lateness vs plan" = the `measureAt` moment − T.
 *
 * No field = the flow as before (arrival = T): not a single extra RNG draw and not a single
 * new key in the result — fingerprints of existing networks stay bit-for-bit identical.
 */
export interface AppointmentCfg {
  /** arrival shift relative to the plan; negative means earlier than planned */
  lateness: ShiftDist;
  /**
   * At which step and at which moment lateness is measured. Default: the source's entry step
   * (`route`, must be a station) and `at: 'end'` — "pressing the button" in a CRM marks the
   * COMPLETION of the action (hand-over recorded), not its start. The FIRST visit to the step is measured.
   */
  measureAt?: { station: string; at: 'start' | 'end' };
  /**
   * Share thresholds. Threshold < 0 → share "earlier than plan by more than the threshold"
   * (x < threshold, strict); threshold ≥ 0 → share "later than the threshold" (x > threshold,
   * strict). Default: [−1, 3, 12].
   */
  thresholds?: number[];
}

/**
 * Appointment validation — ONE implementation shared by the engine and the Designer's validator
 * (the pre-run diagnosis and the engine's refusal cannot diverge). `route` is the source's entry
 * (the default measurement step). `null` means valid.
 */
export function appointmentProblem(sp: AppointmentCfg, route: string, isStation: (id: string) => boolean): string | null {
  if (typeof sp !== 'object' || sp === null) return 'ожидался объект { lateness, measureAt?, thresholds? }';
  try {
    validateShiftDist(sp.lateness);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  const station = sp.measureAt?.station ?? route;
  if (!isStation(station)) {
    return `шаг замера «${station}» — не станция сети`
      + (sp.measureAt === undefined ? ' (по умолчанию берётся вход источника; задайте measureAt.station)' : '');
  }
  const at = sp.measureAt?.at ?? 'end';
  if (at !== 'start' && at !== 'end') return `measureAt.at должен быть 'start' или 'end', получено ${JSON.stringify(at)}`;
  if (sp.thresholds !== undefined && !Array.isArray(sp.thresholds)) return 'пороги (thresholds) должны быть списком чисел';
  for (const t of sp.thresholds ?? []) {
    if (typeof t !== 'number' || !Number.isFinite(t)) return `порог должен быть конечным числом, получено ${t}`;
  }
  return null;
}

/** "Lateness vs plan" per group (class, otherwise source) over the window of one run. */
export interface AppointmentMetrics {
  /** class id; for items without a class — the source id */
  id: string;
  station: string;
  at: 'start' | 'end';
  /** appointment items that entered the system within the window (denominator of "how many arrived") */
  arrived: number;
  /** items whose lateness was measured within the window (denominator of the shares) */
  n: number;
  mean: number;
  p50: number;
  p95: number;
  min: number;
  max: number;
  /** share of measured items beyond each threshold (see `AppointmentCfg.thresholds`); NaN when n = 0 */
  shares: Array<{ threshold: number; share: number }>;
}

export interface SourceCfg {
  id: string;
  kind: 'source';
  /**
   * How the source generates the flow:
   *  • `Dist` — a stationary interarrival distribution (mean = 1/λ), the original behaviour;
   *  • `NsppSpec` — a non-homogeneous Poisson process with λ(t) given by a profile
   *    (schedule / wave), generated by thinning.
   *
   * The `Dist` branch is bit-for-bit unchanged: it never goes through the NSPP code at all.
   */
  interarrival: ArrivalSpec;
  /**
   * Customer PATIENCE — how long the customer is willing to WAIT IN QUEUES in total
   * before leaving unserved. No field = wait forever, and then not a single number is
   * drawn from the patience RNG stream — runs of existing networks reproduce
   * bit-for-bit.
   *
   * Semantics: a WAITING BUDGET for the whole life of the item, not per node. A person
   * who stood 20 minutes at the first step and 20 at the second has waited 40; pretending
   * that patience restarts at every step would understate abandonment precisely in
   * networks with several queues. SERVICE time does not count against the budget: the
   * customer does not walk away from work already started (the Erlang A assumption).
   *
   * 🔴 THE BUDGET IS SPENT WHEREVER THE ITEM WAITS INVOLUNTARILY, NOT ONLY IN A QUEUE.
   * If the timer were armed only on enqueue, an item that (a) sits BLOCKED at a node's
   * exit (the next node does not accept because of `inputCap`) or (b) sits out a
   * BACKOFF pause before a retry would not spend a second of patience. Both states are
   * pure customer waiting, and ignoring them UNDERSTATES abandonment (the
   * "blocking + patience" scenario is covered by the patience tests).
   *
   * ⚠ Precisely: what is spent is the BUDGET. An item still cannot leave directly from
   * the blocked state — it holds the server, its work at this node is DONE, and
   * "abandoning" would cancel labour already performed (the same Erlang A assumption).
   * An exhausted budget surfaces at the next queue — the item leaves there, instantly.
   *
   * ⚠ EXCEPTION: a release hold imposed by a rule does NOT spend patience — see
   * `HoldMetrics.patienceIgnored`. The rope controls the release of work, not the
   * holding of a customer; it is a different mechanism, and the flag sits next to its
   * numbers.
   */
  patience?: Dist;
  /** destination node */
  route: string;
  /** maximum number of entities (unlimited by default) */
  limit?: number;
  /**
   * Item classes. No field = all items are identical.
   * The class is drawn from a SEPARATE RNG stream — otherwise adding classes would
   * shift every existing seed and break bit-for-bit reproducibility.
   */
  classes?: ClassCfg[];
  /** APPOINTMENT ARRIVALS (see `AppointmentCfg`); a class-level field overrides this one */
  appointment?: AppointmentCfg;
}

/**
 * Delay before a retry attempt.
 * `const` — a fixed pause; `expo` — exponential backoff `base·factor^(k-1)` capped at `cap`.
 * `jitter:'full'` is the Brooker (AWS) canon: `random(0, min(cap, base·factor^(k-1)))`;
 * without jitter failed clients come back in synchronised waves.
 */
export type Backoff =
  | { kind: 'const'; delay: number }
  | { kind: 'expo'; base: number; factor?: number; cap?: number; jitter?: 'none' | 'full' };

/**
 * Retry policy on an edge. Traversing the edge = a processing attempt:
 * `backoff` is waited out before entering the target node, attempts are counted per entity,
 * and exhausting `maxAttempts` sends the entity to `dlq` (instead of losing it silently).
 * If the target node does not accept (full buffer), that is a failed attempt too —
 * upstream is not blocked, the entity waits in backoff.
 */
export interface RetryPolicy {
  /**
   * Maximum number of TRAVERSALS of this edge; on the next one the entity goes to the DLQ.
   * For a failure loop (`A → A`) the initial service does not traverse the edge, so the
   * total number of processing attempts is `maxAttempts + 1` — this is the number plugged
   * into the reference formulas of `@ops/analytic/retry`.
   */
  maxAttempts: number;
  /** pause before an attempt (default: no pause) */
  backoff?: Backoff;
  /** node of kind:'dlq' that receives the entity once attempts are exhausted */
  dlq: string;
}

export interface Edge {
  to: string;
  prob: number;
  retry?: RetryPolicy;
  /**
   * ROUTE BY ITEM CLASS. Lists the ids of the classes allowed to take this edge;
   * without the field the edge is shared — everyone may take it.
   *
   * Why this is separate from `prob`. A probabilistic split answers "what FRACTION
   * goes here", not "WHO goes here". With probabilistic branching alone, "urgent items
   * are served by a dedicated crew, regular ones by the shared crew" cannot be
   * expressed: a 30/70 split would send both types down both arms.
   *
   * The draw runs over the edges that REMAIN available, with their `prob` normalised
   * to their own sum: a closed edge does not "swallow" its share into the void. A single
   * available route does not touch the RNG — the same convention as for a single edge
   * in general.
   *
   * A class without any available edge is not "the item disappears" but a refusal
   * BEFORE the run (`validateClasses`): a per-class dead end would look like a
   * legitimate loss in the metrics.
   */
  classes?: string[];
  /**
   * PER-CLASS EDGE SHARE. Key — class id, value — the edge weight for items of that
   * class instead of `prob` (a class without a key uses `prob`). The draw normalises the
   * weights over the edges available to the class — as with `classes`.
   *
   * Why. `classes` answers "open to WHOM", `prob` — "what share of EVERYONE". "Pick-ups go
   * to the senior in 30% of cases, returns in 60%" cannot be expressed without this field
   * short of duplicating stations per class. Weight 0 closes the edge for the class (same
   * as being absent from `classes`), and the reachability check takes that into account.
   */
  probByClass?: Record<string, number>;
  /**
   * ROUTE BY TIME. The edge is open only inside `windows` within the `period` cycle
   * (day 24, week 168): "at night — straight to the senior, by day — to the line". A window
   * `[20, 8]` wraps over the end of the cycle. An edge closed by time takes no part in the
   * draw; shares of the open ones are normalised (as with `classes`). Pre-run check: at ANY
   * moment of the cycle every class reaching the node has an open exit. Without the field —
   * the plain draw.
   */
  when?: TimeWindows;
  /**
   * PATH MEMORY. Traversing the edge puts a tag on the item ("handed over without a report").
   * The tag lives until the item leaves; fork branches inherit it, and at the join the
   * branches' tags pass to the parent.
   */
  tag?: string;
  /**
   * CONSEQUENCE. Edge weight for an item WITH A TAG instead of `prob` ("without a report —
   * a review in 40% of cases, not 5%"). The first matching tag in key order wins; a tag is
   * stronger than the class SHARE (`probByClass`), but does not open an edge closed by the
   * LIST (`classes`) or by a window (`when`) — "open to whom" is decided before weights. Zero
   * closes the edge for tagged items. Without these fields the draw is bit-for-bit unchanged.
   */
  probByTag?: Record<string, number>;
}

/**
 * SERVER SCHEDULE c(t): shifts, days off, lunch breaks.
 *
 * Why. A single `servers` number for the whole run models round-the-clock operation.
 * In a real department "7 people on staff" means 2–3 per shift, zero at night and half
 * on Saturday, and they must not be averaged into one number for the same reason λ(t)
 * must not be averaged: mean capacity HIDES the trough, and the queue builds up
 * precisely in the trough.
 *
 * `steps` define a piecewise-constant c(t): a step is in effect UNTIL the moment `until`.
 * With `period` set the schedule is cyclic (day, week); otherwise the last step stays in
 * effect until the end of the run.
 */
export interface StaffingSchedule {
  /** steps: until the moment `until`, `servers` servers are working */
  steps: Array<{
    until: number;
    servers: number;
    /**
     * PROBABILITY OF BEING "ON SITE" (pool people only). Each time the step begins, a draw
     * decides whether the person showed up: with probability `presence` — yes (for the whole
     * step), otherwise — no ("sick / took leave / out on a call"). Without the field — 1,
     * bit-for-bit. Each person has their own RNG stream: existing streams do not shift.
     */
    presence?: number;
    /**
     * "ON-CALL" DUTY (pool people only, only with `servers: 0`). Off shift the person still
     * takes work, but the first item of a "call-out" starts after a response delay (getting
     * there / logging in); while work keeps coming back-to-back the person stays on site and
     * pays no further delays. Once idle they leave: the next call-out pays the response again.
     * The response time is part of that item's service (the person is busy travelling).
     */
    onCall?: Dist;
  }>;
  /** repeat period (day/week); without it the schedule is one-off */
  period?: number;
  /**
   * BREAKS (lunch) inside the cycle — one entry instead of splitting steps by hand. During `[from, to)`
   * (time within `period`, like `until`) there are `servers` people on shift (default 0); outside breaks the
   * steps apply as is. Strictly equivalent to hand-written steps: `expandBreaks` unfolds them and the engine
   * runs on the unfolded schedule. Without the field the steps are bit-for-bit unchanged.
   */
  breaks?: Array<{ from: number; to: number; servers?: number }>;
  /**
   * CLOSED intervals `[from, to)` in ABSOLUTE run time (not per cycle) — a public holiday, a maintenance
   * day. Inside them staff is 0 (work already started is finished, as at the end of a shift). Not set by
   * hand: the engine fills it from `NetworkCfg.calendar` for every station and every pool person.
   */
  closed?: Array<[number, number]>;
}

/**
 * CALENDAR on top of the weekly arrival profile and shifts. Closed days (day number from the start, 0 is the
 * first day; day length `day`, default 24) and/or intervals `[from, to)` of absolute time. During closed time
 * there are no arrivals (flow points that fall inside are discarded — for a Poisson flow that is exactly λ = 0)
 * and nobody is present at any station or in the pool. Without the field the run is bit-for-bit unchanged.
 */
export interface CalendarCfg {
  closedDays?: number[];
  day?: number;
  closed?: Array<[number, number]>;
}

/**
 * PERFORMER. Not a server counter inside a station but an entity that stations
 * SHARE among themselves.
 *
 * `skills` — which stations the person can work at and at what RELATIVE speed:
 * 1 — exactly as the station's distribution says, 2 — twice as fast, 0.5 — twice as
 * slow. The multiplier divides the service duration; it does not replace the
 * distribution: the shape of the spread belongs to the work, the speed to the person.
 *
 * A station the person has no skill for does not exist for them — they will not take
 * an item from it even when idle. That is what "the business is not standardised" means.
 */
export interface ResourceCfg {
  id: string;
  /** station → relative speed (>0); keys must be stations with `staffedBy:'pool'` */
  skills: Record<string, number>;
  /**
   * The PERSON's shift. Same step format as a station's schedule, but `servers`
   * here reads as "on shift" and accepts only 0 or 1: a person cannot be on shift
   * "three times".
   *
   * With a pool the schedule belongs to the person — a station cannot have shifts
   * of its own because it has no people of its own. Work in progress at the end of
   * a shift IS FINISHED (as for station schedules): otherwise labour would vanish at 18:00.
   */
  staffing?: StaffingSchedule;
  /**
   * HOW MANY TASKS IN HAND AT ONCE.
   *
   * A manager runs five conversations at once; a lathe turns one part. `concurrency: k`
   * means the person takes up to k items and SPLITS their speed between them
   * (processor sharing): five customers, each gets a fifth of the attention.
   *
   * Default 1 — one task at a time, bit-for-bit the single-task behaviour.
   *
   * ⚠ Multitasking does not create capacity. It changes WHO gets the waiting:
   * with k>1 nobody waits in the queue at "zero speed", but nobody is served at full
   * speed either. Verified against the exact M/G/1-PS anchor.
   */
  concurrency?: number;
  /**
   * PICK-UP COST of a new task when the hands are already busy (in time units).
   * Added to the item's work at the moment the person takes it while already
   * holding others.
   *
   * This is a MODELLING ASSUMPTION, not a law: continuous context switching does
   * not exist in PS, and charging a penalty "per quantum" would be inventing physics.
   * Here the cost is paid exactly for the observable event — taking one more task
   * into busy hands (the same event the event log counts as a switch).
   */
  switchCost?: number;
  /**
   * PRESENCE COHERENCE (from the private reference case analysis). Without the field "did they show up" is drawn
   * anew at every shift step: with hourly steps the person "flickers" every hour — a lower bound on waiting
   * (the measured delay of the senior in the private reference case is not reproduced with it). With the field —
   * one random number U per block of length `presenceBlock` (a day — 24): the person is on site in those
   * steps of the block where U < presence. The mean share is the same, but absence comes in a run ("did not
   * come in today"), and with a probability decreasing towards the evening — "left early". Without the
   * field the draw is bit-for-bit unchanged.
   */
  presenceBlock?: number;
  /**
   * THE OUTCOME OF A PASS DEPENDS ON THE PERFORMER: an AI agent in the shared pool next to people. The shares
   * apply to every pass handled by THIS performer (at any of its stations): one number from the station's
   * `routeRng` at completion — `u < escalateShare` → to station `escalateTo` (escalation to people);
   * `u < escalateShare + reworkShare` → back into this step's queue (a caught error, rework); otherwise the
   * step's normal route. The agent's speed is its `skills`. No field — not a single extra RNG call, the run
   * is bit-for-bit unchanged.
   */
  agent?: { reworkShare?: number; escalateShare?: number; escalateTo?: string };
  /**
   * THE PERSON'S OWN SERVICE-TIME SHAPE at a station: a duration distribution that REPLACES "station time ÷
   * skill speed" for this person at this station (key — a pool station the person has a skill for). The sample
   * comes from the person's OWN RNG stream (`hashSeed(…, id, 'own-service')`); the station's stream is still
   * drawn as before (same sample, just unused), so the random sequence of everyone else does not shift. The
   * time-of-day pace (`servicePace`) multiplies the own time too. The skill (`skills`) remains the number used
   * for the "fastest first" ranking. No field — not a single extra RNG call, the run is bit-for-bit unchanged.
   * Cannot be combined with classes that have their own time (`service`/`serviceAt`) — refused at start.
   */
  serviceAt?: Record<string, Dist>;
}

export interface StationCfg {
  id: string;
  kind: 'station';
  /**
   * The station has no servers of its own and takes performers from
   * `NetworkCfg.resources`. The field is opt-in: without it `servers` works exactly
   * as before, bit-for-bit.
   *
   * Forbidden together with `staffing`: with a pool, shifts belong to the PERSON.
   */
  staffedBy?: 'pool';
  /**
   * Schedule of the number of servers. No field = `servers` around the clock,
   * bit-for-bit the unscheduled behaviour.
   *
   * ⚠ Shrinking the shift does NOT take away work in progress: an item in service
   * IS FINISHED. Otherwise labour would teleport — "the work vanished at 18:00".
   * Hence the number of busy servers may temporarily exceed c(t), and the number
   * of free ones is computed through max(0, …).
   */
  staffing?: StaffingSchedule;
  /** number of parallel servers c */
  servers: number;
  service: Dist;
  /**
   * Time-of-day pace — a duration multiplier taken at the moment work starts (`ServicePace`). No field — the
   * run is bit-for-bit unchanged: the multiplier draws no RNG, and without the field nothing is multiplied at all.
   */
  servicePace?: ServicePace;
  /**
   * FINISH THE QUEUE after the end of the shift. When the shift (or the calendar) reduces the head count while
   * items are waiting, those leaving stay and work the queue down (including items that arrive while they are
   * still there); they leave as soon as they become idle with an empty queue. Their time counts as capacity
   * (the utilisation denominator); overtime is not yet reflected in payroll.
   * Without the field: an item arriving near the end of the shift waits until morning. Only for a station with
   * its own people and shifts (or a calendar); cannot be combined with "+people" from rules.
   */
  finishQueue?: boolean;
  /**
   * The step's KIT — besides the performer (own server or a pool person) the work needs one unit of each
   * asset in the list (`NetworkCfg.assets`). Acquisition is atomic: the item starts only when EVERYTHING
   * is free; it holds the kit until it leaves the node (including while blocked at the exit) and returns it
   * all at once. No field (or an empty list) — the step is bit-for-bit unchanged.
   */
  needs?: string[];
  /**
   * HOLD OVER A SPAN OF THE ROUTE — assets from `needs` that the item does NOT return when leaving the step: a
   * dentist's chair, a garage bay, a restaurant table are taken here and held until the item passes a step with
   * `release` (or leaves the system — abandoned, refused, DLQ, branch joined). While holding, other steps acquire
   * nothing for it (pre-run check `heldSpanProblem`: "hold one — wait for another" could deadlock). No field — the
   * kit is returned at the exit, as before (bit-for-bit).
   */
  keep?: string[];
  /**
   * Return held assets (`keep` of a step earlier on the route) when leaving THIS step. An asset the item does
   * not hold is unaffected. No field — nothing is returned.
   */
  release?: string[];
  /**
   * STEP-LEVEL PATIENCE — how long the customer is willing to wait in the queue of THIS step ("at the desk — 10 min",
   * "for the mechanic — 2 days"). A fresh sample on every visit, from the step's own RNG stream. Waiting here does
   * NOT spend the source's shared budget (`SourceCfg.patience`). No field — the step's queue lives on the shared
   * budget, as before (bit-for-bit).
   */
  patience?: Dist;
  /** probabilistic split of the output; sum of prob ≈ 1 */
  out: Edge[];
  /** input buffer capacity (max waiting-queue length). Default ∞. */
  inputCap?: number;
  /**
   * HOW WORK IS SHARED BETWEEN PEOPLE (pool stations only). Without the field — `any`:
   * any free person with the skill, fastest first (bit-for-bit the default behaviour).
   *  - `priority` — people from `order` first, in that order, the rest as in `any`
   *    ("the senior takes work only if the line is busy" = the senior last);
   *  - `owner` — on arrival the item gets ITS OWN person according to `shares` and waits
   *    for exactly that person even if others are free ("the customer is assigned to a manager");
   *  - `weighted` — a random FREE person by `weights` (anyone not listed has weight 1):
   *    among the free people with weight > 0 one is picked with probability weight/Σ; weight 0
   *    means "only if nobody else is free". `order` (optional) — these people go first, in
   *    order, as with `priority`, and only then the draw among the rest. This gives a
   *    controllable SHARE of work per person without waiting for "one's own" person (with
   *    "first free" the share was a side effect of declaration order).
   */
  dispatch?:
    | { mode: 'any' }
    | { mode: 'priority'; order: string[] }
    | { mode: 'owner'; shares: Record<string, number> }
    | { mode: 'weighted'; weights: Record<string, number>; order?: string[] }
    // `idle` — among the free people picks the one who has been WITHOUT WORK THE LONGEST (became free
    // earliest; ties fall back to the "fastest first" rank). Work is split evenly in turn, not "fastest first".
    | { mode: 'idle' };
  /**
   * Queue order. `fifo` (default) — who arrived AT THIS step earlier; `oldest` —
   * who entered THE SYSTEM earlier ("oldest first"). With classes — within a class
   * ("urgent → documents → old"). Without the field the queue is bit-for-bit
   * unchanged (the field is not read).
   */
  order?: 'fifo' | 'oldest';
  /**
   * PREEMPTION. An item of a MORE IMPORTANT class interrupts the service of a less
   * important one, which later RESUMES from where it stopped (`resume`) instead of
   * starting over.
   *
   * The field is opt-in: without it the station runs Cobham's non-preemptive
   * discipline (FIFO within a class, priority between classes) — bit-for-bit as before.
   *
   * ⚠ KLEINROCK'S CONSERVATION LAW IN THIS FORM DOES NOT HOLD HERE, and that is a
   * PROPERTY of the discipline, not an engine bug: an interrupted item has less
   * residual work than the full S_k, and the decomposition
   * `E[V_k] = ρ_k·Wq_k + λ_k·E[S_k²]/2` breaks. A measurement of this engine on
   * classes {λ=0.4, τ=0.5, cv=2} and {λ=0.3, τ=2, cv=0.3} lives in
   * `preemption.test.ts`: the residual is about 3.8 % versus 1e-2…1e-3 for the
   * non-preemptive discipline on the same scenario. Zero here would mean that
   * preemption DOES NOT WORK.
   *
   * ⚠ STATED LIMIT: preemption is not supported on a pool station
   * (`staffedBy:'pool'`) — there the work has a human owner, and returning the
   * remainder needs separate physics. Such a configuration fails LOUDLY at start.
   *
   * ⚠ SECOND LIMIT: a full input buffer (`inputCap`) is stronger than priority.
   * An important item the node DID NOT ACCEPT ("no room") cannot preempt anyone —
   * it simply is not inside. Preemption reorders the queue, not the entrance.
   *
   * 🔴 NOTE FOR WHOEVER EXPOSES THIS IN A UI: PREEMPTION GENERATES EVENTS. Every
   * interruption cancels a completion and schedules a new one, i.e. adds an event
   * on top of ordinary service. Measured: 86 549 interruptions per 252 000
   * arrivals (≈0.34 per item) at ρ=0.8 with two classes; 67 040 per 180 000
   * (≈0.37) with three classes and two servers. The `estimateEventCount` gate in
   * `apps/web/src/logic/sandbox.ts` (the field exists on `SandboxStation`) uses a
   * conservative term: 2 events per visit to a preemptive node (an upper bound —
   * only an arriving item preempts). Underestimating the event budget (once by a
   * factor of 13.3, for retries) risks freezing the browser tab.
   */
  /*
   * RESTART (`preemption: 'repeat'`). An interrupted item starts OVER: the part of
   * the attempt already done is discarded, the work (same sample) runs from zero.
   *
   * CHOICE OF DISCIPLINE, stated explicitly: this is preemptive-repeat-IDENTICAL —
   * the amount of work belongs to the item ("repairing this car takes 2 h no matter
   * how often you start"), not to the attempt. The "fresh sample" variant
   * (repeat-different) is a DIFFERENT discipline: with exponential time it is
   * indistinguishable from `resume` (memoryless), whereas identical on the same
   * scenario gives a class load of λ_L·m/(1−λ_H·m) instead of λ_L·m.
   * A plus of identical: exactly as many RNG draws as `resume` and as a network
   * without preemption — disciplines are compared on common random numbers.
   * ⚠ The price: with a heavy tail (lognormal, large cv) the mean completion time
   * under identical grows as E[e^{λ_H·S}] and easily overloads the station — the
   * regression test `preemption-repeat.test.ts` measures this by formula, not by eye.
   *
   * The time-of-day pace (`servicePace`) is applied to a restart AGAIN — at the
   * moment of the new start (the work starts over); to `resume` it is not (the
   * remainder already carries its pace).
   */
  preemption?: 'resume' | 'repeat';
  /**
   * TIME COST OF AN INTERRUPTION: a setup the interrupted item pays on EVERY
   * return to the server (both for `resume` and for `repeat`). Added to the work
   * after the pace (`servicePace` does not multiply it). No field — the return is
   * free, as before. Requires `preemption`.
   */
  preemptionSetup?: number;
}

export interface SinkCfg {
  id: string;
  kind: 'sink';
}

/** Dead-letter queue: the entity ARRIVES here and stays visible (not "silently lost"). */
export interface DlqCfg {
  id: string;
  kind: 'dlq';
}

/**
 * Fork (AND-split). Unlike `StationCfg.out` (a probabilistic XOR: the item leaves
 * along ONE edge), a fork sends the item down ALL branches at once.
 *
 * The node is instantaneous: no servers, no queue, no delay. Entry into a fork is
 * allowed only when ALL branches accept at once (atomicity): otherwise some branches
 * would be lost and the parent would wait for them forever — phantom WIP, a failure
 * mode this project has already hit.
 *
 * The parent item is SUSPENDED while the branches work: it stays in `Lsystem`
 * (Little's law is computed over parents) but physically stands in no queue.
 * Branches are separate entities and do not enter `Lsystem`.
 */
export interface ForkCfg {
  id: string;
  kind: 'fork';
  /**
   * Target nodes of the branches; position in the array = branch index (in join metrics).
   * Every target must be a station or another fork — a branch without work makes no
   * sense, and a branch straight into a sink/dlq would leave the parent without a join.
   */
  branches: string[];
}

/**
 * Synchronisation barrier (join). Waits for the branches of ONE parent and releases
 * ONE (the parent) item onward.
 *
 * The time to pass the join is the **maximum** over the branches, not the sum and not
 * the mean. Hence the key lesson: spread matters more than the mean, and the slowest
 * branch sets the ceiling for all the others.
 *
 * The join is instantaneous and always accepts (it has no capacity). Which join collects
 * a given group of branches is decided DYNAMICALLY — by the first branch to arrive;
 * branches of one group arriving at DIFFERENT joins is a loud error, not a silent divergence.
 */
export interface JoinCfg {
  id: string;
  kind: 'join';
  /**
   * How many branches to wait for (partial "m of k" join): "replied to the customer
   * without waiting for the CRM". Default — ALL. Late branches keep occupying servers
   * (the work is still being done) but no longer delay the parent.
   */
  require?: number;
  /** where the joined PARENT item goes; a retry policy on these edges is forbidden */
  out: Edge[];
}

/**
 * DELAY NODE (transit): travel, delivery, curing, "waiting for the counterparty's
 * reply". A unit spends a random time inside and moves on.
 *
 * 🔴 HOW IT DIFFERS FROM A STATION — AND WHY IT IS A SEPARATE NODE KIND. A station
 * has a finite number of servers, so a QUEUE GROWS in front of it and it has a
 * utilisation ρ. On the road there is no queue: a hundred vehicles travel at once
 * without getting in each other's way. Modelling a delivery leg as a station would
 * attribute to the road both a queue and a bottleneck that do not exist there — and
 * the cycle time would come out wrong for a reason absent from reality.
 *
 * THE REFERENCE IS EXTERNAL AND EXACT: this is M/G/∞. The mean number "in transit" is
 * λ·E[S] (Little's law with infinite servers), and with Poisson input the number in
 * transit is POISSON distributed with that mean — a theorem, not our formula. The
 * variance equals the mean; that is the second, independent verification route.
 *
 * ⚠ STATED LIMIT: time-series breakdowns (by item class, by performer) do NOT apply
 * to transit. The road has no people, and the class does not change the physics of
 * waiting — there is nothing to split. The UI must say so instead of showing empty
 * columns.
 */
export interface TransitCfg {
  id: string;
  kind: 'transit';
  /** travel time; infinitely many servers, no queue */
  time: Dist;
  /** probabilistic split of the output; sum of prob ≈ 1 */
  out: Edge[];
  /**
   * BATCH (a trip): units accumulate until `size` is reached, `timeout` has passed
   * since the first unit of the batch, or a scheduled departure occurs (`period`, the
   * first one at `offset`, default `period`); the batch leaves AS A WHOLE, after which
   * each unit has its ordinary travel time. Without the field the transit is bit-for-bit unchanged.
   */
  batch?: BatchCfg;
  /**
   * PLACE with a capacity ("the locker is full"): how many units fit at once —
   * in transit, waiting for a trip AND waiting to be unloaded (the cargo occupies the
   * slot until it is picked up). A full place does not accept: the station before it
   * blocks, a source gets a refusal. Without the field the capacity is ∞.
   */
  capacity?: number;
}

/** Batch release rule — at least one of the three. */
export interface BatchCfg {
  size?: number;
  timeout?: number;
  period?: number;
  offset?: number;
}

export type NodeCfg = SourceCfg | StationCfg | SinkCfg | DlqCfg | ForkCfg | JoinCfg | TransitCfg;

/**
 * CONDITION of a trigger rule.
 *
 * `above` is the firing threshold, `below` the release threshold. They DIFFER on
 * purpose: with a single threshold the rule chatters on every item (fired — queue one
 * shorter — released — fired again), and "how many times the fire was put out" turns
 * into meaningless thousands. Without an explicit `below` it equals `above`.
 */
export type TriggerWhen =
  | { kind: 'queue'; station: string; above: number; below?: number }
  | { kind: 'wip'; above: number; below?: number };

/**
 * ACTION of a rule.
 *
 * `hold` — the DBR/CONWIP "rope": hold back the release of new items while the system
 * is overloaded. ⚠ Held items are NOT lost, they wait at the entrance: otherwise it
 * would not be release control but lost demand, and the conclusion "the rope helped"
 * would have been bought with discarded customers.
 */
export type TriggerThen =
  | { kind: 'hold'; source: string }
  /**
   * "+people on a step" — while the rule is on, the station has `add` more servers (on top of the shift). Only for
   * stations with their OWN people: a pool step's capacity is the pool's people, and "adding a server" there would
   * mean creating a person (not supported). Work in progress when the rule releases is finished — as at a shift change.
   */
  | { kind: 'staff'; station: string; add: number };

export interface TriggerRule {
  id: string;
  when: TriggerWhen;
  then: TriggerThen;
  /**
   * Reaction DELAY — how long it takes from crossing the threshold to the action (noticed, called, arrived).
   * If the quantity drops to the release threshold within that time, the alarm is cancelled and there is no
   * reaction. Without the field — instant, bit-for-bit as before. An instant reaction in a model is always better
   * than real life: a hidden bias in favour of the control loop.
   */
  delay?: number;
}

export interface NetworkCfg {
  nodes: NodeCfg[];
  /**
   * "IF … THEN …" rules. The field is opt-in — a network without it runs bit-for-bit
   * as before. There are no closed forms for systems controlled over time, so an
   * analytic overlay next to such a network must declare itself unavailable.
   */
  rules?: TriggerRule[];
  /**
   * Pool of performers. The field is opt-in — a network without it behaves
   * bit-for-bit as before.
   */
  resources?: ResourceCfg[];
  /** Holidays / closed days (`CalendarCfg`). Opt-in — without it the run is bit-for-bit unchanged. */
  calendar?: CalendarCfg;
  /**
   * Shared assets (room / machine / vehicle / lift) that steps require together with the
   * performer (`StationCfg.needs`). Opt-in — a network without it runs bit-for-bit as before.
   */
  assets?: AssetCfg[];
}

export interface RunCfg {
  seed: number;
  /** warm-up (discarded from metrics) */
  warmup: number;
  /** simulation horizon */
  horizon: number;
  /** replication index (used to derive sub-seeds); default 0 */
  replication?: number;
  /** safety fuse against endless circulation in a router loop */
  maxVisits?: number;
  /**
   * Safety fuse for a PROBE run (validate): more events / longer wall-clock time yields a `ProbeLimitError`
   * instead of a result. No field — no limit (the run is bit-for-bit unchanged).
   */
  probeLimit?: { maxEvents: number; maxMs: number };
  /**
   * Node of kind:'dlq' that receives an entity cut off by the `maxVisits` fuse.
   * Without it a tripped fuse remains a "silent loss" (`dropped`).
   */
  dlqOnMaxVisits?: string;
  /** Snapshots over time. Observation, not physics: the RNG is not touched. */
  telemetry?: TelemetryCfg;
  /**
   * Lead-time distribution (histogram, CDF, P99, maximum, share beyond the SLO,
   * tail shape) and a sample of waits per station.
   *
   * Observation, not physics: the only randomness in this block is reservoir
   * subsampling, and it comes from a SEPARATE stream (`hashSeed(..., 'reservoir')`).
   * Without this field not a single new key appears in the result.
   */
  distribution?: DistributionCfg;
}

export interface TelemetryCfg {
  /** bucket length in time; the window [warmup, horizon] is cut into buckets of this length */
  bucket: number;
  /**
   * CAUSES OF WAITING. The area of a station's queue is decomposed by the state of the
   * station at each moment: no performer on shift / all busy / blocked (finished work
   * cannot move on) / other (switching, a pool person is free but has not picked it up).
   * Σ of shares = 1. Plus the share of items that arrived while nobody was on shift.
   * Tells "not enough people" apart from "working the wrong hours".
   * Accounting only: physics and existing metrics are bit-for-bit unchanged.
   */
  waitCause?: boolean;
  /**
   * LEAD TIME BY CLASS (p50/p95 and the number departed for each class). Without it the p95
   * of returns cannot be obtained separately from pick-ups (private reference case). Accounting only.
   */
  leadByClass?: boolean;
  /**
   * DEPARTED BY "class × path tags" COMBINATION — how many items departed within the window with each combination
   * and their total lead time. Needed for money by class and route (revenue "won from ENT" ≠ "won from SMB"):
   * `tagged` and `leadByClass` are separate breakdowns with no joint one. Accounting only: without the flag the
   * numbers are the same.
   */
  departedMix?: boolean;
  /**
   * MODEL EVENT LOG: every visit of an item to a station — {item, class, station, arrival,
   * start, end}. Needed by the backtest of the model and by drafting a scheme from a log (a reference
   * with known truth), and for a human — "how the model sees the process". Accounting only: without the
   * flag the numbers are the same. Record limit — `EVENT_LOG_MAX`: beyond it the run is refused, not
   * silently truncated.
   */
  eventLog?: boolean;
  /**
   * SERIES BREAKDOWN BY ITEM CLASS.
   *
   * Without it a series point knows the node but not WHOSE queue it is: classes and
   * priorities would be invisible over time — "mean queue 12" looks the same whether
   * everybody waits or the VIP passes instantly while the bulk class stands for hours.
   *
   * The field is opt-in (like `servers?`): without it not a single new key appears in
   * a series point and existing series fingerprints stay valid.
   */
  byClass?: boolean;
  /**
   * SERIES BREAKDOWN BY PERFORMER (the resource pool).
   *
   * Answers "who exactly was holding this node during this half hour": a person's
   * overall `utilization` is a mean over the whole window and hides both overwork at
   * the peak and idleness in the trough.
   */
  byResource?: boolean;
}

/**
 * Cap on series VALUES (station × bucket × point width). Without it `bucket: 0.001`
 * on a window of 8000 produced 8 million points and ~880 MB of JSON per second — the
 * run has such a fuse (`SANDBOX_EVENT_BUDGET`), observation needs one too.
 *
 * 🔴 The cap counts VALUES, not points. Breakdowns by class and by performer multiply
 * the weight of a point (4 numbers per class + 1 per person); measured as "number of
 * points", a network with 8 classes and 20 people would slip under the cap while
 * weighing 53 times more. The same class of defect has occurred before: an event
 * budget that ignored retries understated the weight by a factor of 13.3.
 */
export const SERIES_POINT_BUDGET = 500_000;

/**
 * Time-series point: one station over one bucket.
 * `qLen` and `busy` are MEANS over the bucket (integral / duration), not an instantaneous
 * snapshot: otherwise the mean over the series would not match the aggregate `Lq`/`rho`,
 * and the series could not be checked by Little's law on its own data.
 */
export interface SeriesPoint {
  /** left edge of the bucket */
  t: number;
  /** actual bucket duration (the last one at the horizon may be shorter) */
  dt: number;
  node: string;
  qLen: number;
  busy: number;
  /**
   * MEAN NUMBER OF SERVERS over the bucket.
   *
   * Without it a consumer of the series divides occupancy by the constant "nominal"
   * c, and a heat map paints a jammed station green: a station with 7 on staff and
   * a single shift of 2 servers at ρ=0.915 was shown as 0.239, i.e. "there is
   * headroom". The field appears ONLY with a schedule; otherwise the bytes of the
   * series and existing fingerprints must not change.
   */
  servers?: number;
  /**
   * Mean number of servers BLOCKED at the exit (holding a finished entity because
   * the next node does not accept). Without this channel a heat map paints a blocked
   * node as free — while it is in fact the bottleneck.
   */
  blocked: number;
  /** entities accepted by the node during the bucket */
  arrivals: number;
  /** entities that actually left the node during the bucket */
  departures: number;
  /**
   * Mean queue BY CLASS over the bucket. The index is the priority order, the same
   * as in `StationMetrics.byClass` (most important first).
   *
   * INVARIANT: `Σ qLenByClass === qLen` (a regression test checks agreement to 9
   * digits; bitwise equality is neither possible nor required here — `a·d + b·d`
   * and `(a+b)·d` are different expressions in IEEE-754).
   *
   * The field appears ONLY with `telemetry.byClass`.
   */
  qLenByClass?: number[];
  /** Mean number of servers occupied by items of the class. `Σ === busy`. */
  busyByClass?: number[];
  /** Items of the class accepted during the bucket. `Σ === arrivals`. */
  arrivalsByClass?: number[];
  /** Items of the class that left during the bucket. `Σ === departures`. */
  departuresByClass?: number[];
  /**
   * Mean number of THIS NODE's jobs held by each performer during the bucket;
   * the index is the performer's position in `net.resources`.
   *
   * The unit is JOBS, not person-time: the same unit as `busy`, hence
   * `Σ busyByResource === busy + blocked` (a finished job held at a closed door
   * does not free the performer). With multitasking one performer contributes
   * as many units as they hold jobs: `busy` counts JOBS, not PEOPLE, which is
   * how a station with a single performer can show ρ=2.54.
   *
   * Present ONLY with `telemetry.byResource` and ONLY for pool stations: a
   * station with its own servers has no pool performers, and an array of zeros
   * next to a non-zero `busy` would be a lie, not a breakdown.
   */
  busyByResource?: number[];
}

/* ───────────────────────── Results ───────────────────────── */

/** Shares of the queue area by cause. Σ = 1 if there was a queue; otherwise all 0 (not NaN: "waited zero"). */
export interface WaitCause {
  offShift: number; busy: number; blocked: number; other: number;
  /** The performer is free, waiting for a shared asset (only for a step with `needs`) */
  asset?: number;
}

export interface StationMetrics {
  /** Only with `telemetry.waitCause` */
  waitCause?: WaitCause;
  /** Share of ARRIVALS at the station (re-entries — rework/retry — count as arrivals too) that found nobody on shift (only with `telemetry.waitCause`) */
  arrivedOffShift?: number;
  id: string;
  /** utilization: share of server-time spent in service */
  rho: number;
  /** mean number in queue (time-average) */
  Lq: number;
  /** mean wait in queue */
  Wq: number;
  WqP50: number;
  WqP95: number;
  /** share of server-time spent blocked */
  blockedShare: number;
  /** total waiting at the node (its contribution to delay) — the ground truth for diagnosis */
  delayContribution: number;
  /**
   * Number of items TAKEN INTO SERVICE within the window (the counter grows at
   * service start, together with the wait record), not the number of completed
   * services.
   *
   * An independent implementation (the SimPy cross-validation) relies on this
   * exact semantics: `served = 1` is possible with zero completions in the
   * window (repro: `tools/crossval/repro_served_semantics.ts`).
   *
   * An item started before the end of the window and completed after it is
   * counted here but not in throughput.
   */
  served: number;
  /**
   * Items that left THIS node's queue without being served (abandonment).
   *
   * Present ONLY if the network defines patience — the same technique as for
   * `series` and the barrier metrics: the result bytes of older networks do not
   * change, so the bit-for-bit fingerprints pinned by regression tests stay valid.
   * Counted SEPARATELY from `dropped` (refusal on entry, "no room"): these are
   * different events calling for opposite decisions — buffer size vs. response speed.
   */
  abandoned?: number;
  /**
   * Items that THIS node refused to accept, "no room" (within the window).
   *
   * Why the field exists. Without it such a refusal lives only in the single
   * global `dropped` counter, and the consumer cannot tell at which node demand
   * is lost. The measurement behind it: `lossPct = 0.00056 %` with 25.5 % of
   * "no room" refusals — the percentage counted abandonment only and left
   * refusals out.
   *
   * What the field does NOT cover — and this matters:
   * • a refusal drops an item only on ENTRY FROM THE SOURCE; inside the network
   *   a full node does not drop, it blocks upstream — a delay, not a loss;
   * • if the refusing node is a fork or a transit, it has no metrics and the
   *   refusal stays only in `dropped`. So "is everything attributed" is checked
   *   by comparing `dropped` with the sum of `refusedIn`, not by the field's presence;
   * • a death in the DLQ is still attributed to the DLQ node, not to the node
   *   whose edge the item left by — a separate, unattributed loss.
   *
   * The field is CONDITIONAL (only when some station has `inputCap`): an
   * unconditional field would break the pinned result fingerprints.
   */
  refusedIn?: number;
  /**
   * Items that left by THIS node's EDGES and died in the dead-letter queue.
   *
   * Attributing such a death to the DLQ node would mean "whoever buries loses",
   * not the node whose work led to the death. The loss is named by its source:
   * retries exhausted, the circulation fuse, or an explicit edge into the DLQ.
   *
   * 🔴 IMPORTANT FOR THE DENOMINATOR: the node has ALREADY SERVED these items;
   * they are included in `served`. Do not add `toDlq` to a loss denominator —
   * that double-counts; it is the share of ALREADY OFFERED work that came to nothing.
   *
   * Not covered: leaving for the DLQ from a TRANSIT edge and delivery via
   * `deliverAccepted` — the source is unknown there. Completeness is checked by
   * comparing `dlqCount` with the sum of `toDlq`, not by the field's presence.
   *
   * The field is CONDITIONAL (only when the network has a DLQ node) — otherwise
   * the pinned fingerprints break.
   */
  toDlq?: number;
  /**
   * 99th percentile of the wait and the WORST wait within the window.
   *
   * 🔴 THE DENOMINATOR IS `served`, I.E. THOSE WHO GOT SERVICE. This is a
   * SURVIVOR METRIC and must be called one. The wait array is filled in
   * `recordWait` at SERVICE START: whoever abandoned (`abandoned`) NEVER gets
   * into it. A consequence that must stay visible: with patience, `WqMax`
   * saturates at the patience itself and stops growing no matter how bad the
   * congestion gets.
   *
   * MEASUREMENT (patience det=5, λ=1.6, μ=1, window 5 000…105 000): 98 487
   * served, 61 263 abandoned — 38.3 % of the flow is NOT COUNTED; `WqP99 = 4.984`,
   * `WqMax = 4.999999` — both pinned to the patience of 5, although the real
   * delay of those who left is unbounded.
   *
   * `abandoned` must appear alongside (same condition, "patience is defined"),
   * and `stations.csv` must have an `abandoned` column: without it "the worst
   * waited 5.0" reads as "nobody waited longer than five". That is why the
   * denominator is named here rather than implied.
   *
   * ⚠ "Exact, not an estimate from `waitSample`" refers to the METHOD (full
   * array vs. subsample), NOT to coverage: it is complete only among the served.
   *
   * The fields are CONDITIONAL (only with `RunCfg.distribution`): an
   * unconditional metrics field breaks the pinned fingerprints (an added
   * `abandoned: 0` once changed the sha256 with the physics intact).
   */
  WqP99?: number;
  WqMax?: number;
  /**
   * Uniform subsample of waits (a reservoir). A SAMPLE is exposed, not the
   * array: full waits at R=50 cost hundreds of MB — see `STATION_RESERVOIR_MAX`.
   * `seen` names the denominator so that "14 long waits out of 1000" cannot be
   * read as "out of all".
   */
  waitSample?: WaitSample;
  /**
   * MEAN number of servers over the window (∫c dt / window) — "2.6 on shift on
   * average" while the headcount is 7. Absent for stations without a schedule.
   */
  serversMean?: number;
  /** Peak number of servers per the schedule — the "headcount" */
  serversMax?: number;
  /**
   * Mean number of performers occupied by THIS station (∫busy dt / window).
   *
   * Present only with a pool and ALWAYS defined — unlike `rho`, which is
   * undefined when performers are shared (see `rhoUndefined`). "The station
   * consumed 1.7 people" is an honest quantity and sums over stations to the
   * pool's occupancy.
   */
  poolLoad?: number;
  /**
   * `rho` and `blockedShare` came out NaN because the station's performers also
   * work elsewhere, so the denominator "station servers × time" does not exist.
   * Look at the utilization of PEOPLE (`RunResult.resources`) and at `poolLoad`.
   *
   * The field is a label for the NaN: "no data" must name its cause, otherwise
   * the screen shows an unexplained dash that reads as a broken tool.
   */
  /**
   * There are TWO kinds of "no data", and the label must tell them apart.
   * `shared-pool` — performers are shared; the denominator belongs to several
   * nodes at once. `no-shift-time` — there was no shift time in the window at
   * all (the performer never came on shift), so there is nothing to divide by.
   * Unlabeled, the second case gives three NaNs and two zeros, and
   * "poolLoad = 0" reads as "the station is idle" while the whole system is at
   * a standstill.
   */
  rhoUndefined?: 'shared-pool' | 'no-shift-time';
  /**
   * How many times a started service was INTERRUPTED at this station. Present
   * ONLY for networks with preemption (an unconditional metrics field breaks
   * the pinned fingerprints — an added `abandoned: 0` once changed the sha256
   * with the physics intact).
   *
   * The value is not cosmetic: zero here means the discipline is declared but
   * NEVER FIRED, and any conclusion "preemption helped" would actually come
   * from a non-preemptive run under another name.
   */
  preemptions?: number;
  /**
   * Server time LOST to interruptions (within the window): discarded parts of
   * attempts under `repeat` plus `preemptionSetup` setup penalties. Present ONLY for
   * networks where at least one station restarts or pays a setup penalty — absent
   * for free `resume` (fingerprints unchanged). This time is already inside `rho`.
   */
  preemptLost?: number;
  /**
   * Breakdown by class. Present ONLY for networks with classes.
   *
   * ⚠ The station's `Wq` is a class-weighted average and is useless for
   * deciding "whom to let ahead": the wait of EACH class changes a lot, while
   * the single overall number hides exactly the choice classes exist for.
   * Look here instead.
   *
   * 🔴 Do NOT assume "permuting priorities leaves the station's mean Wq
   * unchanged (conservation law)". That is false. The conservation law fixes
   * Σ ρ_k·Wq_k, while the station's mean Wq is Σ λ_k·Wq_k / λ. The weights
   * DIFFER and coincide exactly when all classes have the same τ.
   *
   * Measurement (λ=0.4, shares 0.25/0.75, window 205000, five seeds):
   *   different τ (0.2 and 2) — the permutation gives ×1.51…×1.58 on ALL seeds;
   *   equal τ                 — deviation ≤ 3e-5, i.e. "unchanged".
   * Letting the short ones ahead is SPT, and it genuinely lowers the mean Wq.
   *
   * ⚠ The invariant for equal τ is ASYMPTOTIC, not bitwise. Trajectories do
   * diverge on some seeds (e.g. 31337 and 424242), because the service order
   * still changes whenever items of different classes are in the queue at the
   * same time. At low load that is rare, so bitwise equality may hold by luck.
   */
  byClass?: Array<{
    id: string;
    priority: number;
    Wq: number;
    WqP95: number;
    /** items of this class taken into service */
    served: number;
    /**
     * Abandoned without service — OF THIS class. Present only with patience.
     *
     * 🔴 Without it the class `Wq` is a SURVIVOR metric, and "the lowest class
     * is simply dropped" looks like "the lowest class waits briefly". The
     * denominator must be named.
     */
    abandonedCls?: number;
  }>;
}

/**
 * Totals for ONE performer. Utilization is always defined here — a person is
 * either busy or not, and need not be split between stations.
 */
export interface ResourceMetrics {
  id: string;
  /**
   * Share of SHIFT time spent working. Without a schedule the shift is the
   * whole window. Dividing occupancy by calendar time would declare a person
   * who works non-stop for half a shift "20% utilized".
   */
  utilization: number;
  /** Share of the WINDOW when the person was on shift. Present only with schedules. */
  availableShare?: number;
  /**
   * Label for a NaN in `utilization`. A person who never came on shift has
   * nothing to divide their time by — this must be SAID, not left as a dash
   * next to zeros that read as "was just resting".
   */
  utilizationUndefined?: 'no-shift-time';
  /** items taken into service within the window */
  served: number;
  /** breakdown by station — "how many streams the person covers and how much of each" */
  servedByStation: Array<{ station: string; served: number }>;
  /**
   * How many times consecutive items of this person came from DIFFERENT
   * stations. This is not the switching penalty itself — it is its measured frequency.
   */
  switches: number;
  /**
   * Mean number of jobs IN HAND while the person is busy. 1.0 — works one at a
   * time; 3.7 — juggles almost four. Present only with multitasking.
   */
  concurrentMean?: number;
  /**
   * Share of the WINDOW with MORE THAN ONE job in hand. Exactly the quantity
   * measured from a live event log ("share of time with ≥2 jobs") — the one the
   * model is reconciled against the real department with.
   */
  multiShare?: number;
  /**
   * MAXIMUM number of jobs in hand within the window (including finished ones
   * with nobody to hand them to). The mean misses rare overloads, and peak
   * concurrency is what is measured from a live log, so the model must be
   * reconciled with reality on this value.
   */
  concurrentMax?: number;
  /** Time consumed by picking up new jobs (Σ switching cost) */
  switchLost?: number;
  /** This performer's passes that ended in escalation / rework within the window (present only for a performer with `agent`) */
  escalated?: number;
  reworked?: number;
  /** On-call callouts within the window (present only for a person with on-call duty) */
  calls?: number;
  /** Total response time over callouts within the window */
  callTime?: number;
}

/** Totals for retry policies over the observation window. */
export interface RetryMetrics {
  /** total attempts to traverse edges with a policy (the first send is an attempt too) */
  attempts: number;
  /** attempts that ended with the target node accepting */
  succeeded: number;
  /** successes by attempt number: `successByAttempt[k-1]` — succeeded on the k-th attempt */
  successByAttempt: number[];
  /** entities that exhausted their attempts and went to the DLQ */
  exhausted: number;
  /** acceptance refusals (the target node was busy) — "429" */
  rejected: number;
  /** total time entities spent waiting in backoff */
  backoffTime: number;
}

/**
 * Metrics of one join barrier over the observation window.
 *
 * ⚠ Counted per PARENT where a customer's item is meant, and per BRANCH where
 * work is meant. Never mix them: `assembled` counts items, `branchesAbsorbed` counts work.
 */
export interface JoinMetrics {
  id: string;
  /** parent items assembled and released by the barrier */
  assembled: number;
  /** branches absorbed by the barrier (including late ones and orphans) */
  branchesAbsorbed: number;
  /** branches that arrived AFTER the parent was released (only possible with `require` < k) */
  lateBranches: number;
  /** branches that arrived at the barrier of an already failed assembly (siblings of a dead branch) */
  orphanBranches: number;
  /**
   * Mean branch time from fork to barrier, BY branch INDEX — this is `W_i` in the bound
   * `max_i W_i ≤ W_join ≤ Σ_i W_i`.
   */
  branchSojournMean: number[];
  branchSojournCount: number[];
  /** mean wait of a BRANCH at the barrier: `t_release − t_branch_arrival` */
  branchWaitMean: number;
  /**
   * Mean ASSEMBLY time: `t_release − t_fork`. With `require` = k this is exactly
   * `E[max_i W_i]` — the `W_join` itself.
   */
  assemblyMean: number;
  assemblyP50: number;
  assemblyP95: number;
  /** mean number of branches standing at the barrier (time-average) — the barrier's own WIP */
  Lbarrier: number;
  /** mean number of parents released by the barrier but not yet accepted by the next node */
  LblockedOut: number;
}

/** Fork/join summary over the window. Parents and branches are DIFFERENT entities with separate counters. */
export interface ForkJoinMetrics {
  /** branches created by forks */
  branchesCreated: number;
  /** parents assembled by barriers */
  assembled: number;
  /**
   * Parents whose assembly FAILED because a branch died (DLQ or the circulation fuse).
   * Without this counter a dead branch would turn its parent into eternal phantom WIP —
   * the "survivor metric" defect in a new form.
   */
  abortedParents: number;
  /** branches that arrived at the barrier of an already failed assembly */
  orphanBranches: number;
  /** branches that arrived after the parent was released (partial barrier) */
  lateBranches: number;
}

/**
 * What a rule DID during the run.
 *
 * Its COST lives here too: while release is held, items wait OUTSIDE the
 * system, and that wait is visible neither in queues nor in utilization. Not
 * showing it would declare the rope free, which it never is: it changes WHERE
 * items wait, not how long. The same "survivor metric" defect, except that the
 * survivors here are "those who managed to get in".
 */
export interface RuleMetrics {
  id: string;
  /**
   * How many times the rule SWITCHED ON within the window — i.e. how many times
   * "a fire started". Re-arming inside a release is NOT counted: otherwise for
   * CONWIP 78–80% of firings would be bookkeeping rather than events, and the
   * counter would contradict itself (activeShare = 1.000 with "16 267 firings").
   */
  fired: number;
  /** share of the window when the rule was active */
  activeShare: number;
  /** alarms cleared before the reaction (only for rules with a delay) */
  cancelled?: number;
  /** person-time added within the window = add × time switched on (only for "+people" rules) */
  addedTime?: number;
}

/**
 * A hold belongs to the SOURCE, not to the rule.
 *
 * The queue of items waiting to enter is shared: several rules may hold one
 * source, but everyone waits in a single queue — otherwise an item queued by
 * one rule would hang until that particular rule lets go.
 */
export interface HoldMetrics {
  source: string;
  /** items that ARRIVED within the window (demand), including held ones — the denominator */
  offered: number;
  /** items held at entry within the window */
  held: number;
  /** total waiting time OUTSIDE the system (clamped to the window) */
  heldTime: number;
  /** mean number of items waiting to enter (time-average) */
  heldMean: number;
  /** were waiting to enter at the end of the window and never got in */
  heldAtEnd: number;
  /**
   * The items HAVE patience, and while they are held it is NOT consumed — the
   * rope controls the release of WORK, not customer retention.
   *
   * This must not stay silent: on a network with patience the rope was measured
   * to "raise" throughput by 5% and "save" 11% of abandoned leads — entirely
   * thanks to the stopped timer. The flag makes the assumption visible right
   * where its consequences are.
   */
  patienceIgnored?: true;
}

/**
 * Metrics of a delay (transit) node. There is NO queue and NO utilization here:
 * they do not exist, and printing them as zeros would be lying by silence.
 */
export interface TransitMetrics {
  id: string;
  /** mean number IN TRANSIT over the window (time-average) — checked against λ·E[S] */
  inTransitMean: number;
  /** variance of the number in transit over the window — equals the mean for Poisson input */
  inTransitVar: number;
  /** entered the node within the window */
  entered: number;
  /** arrived and moved on within the window */
  exited: number;
  /** mean actual time in the node over those that arrived (for a batch — including the wait for the trip) */
  meanTime: number;
  /** Batch only: batches released within the window, mean batch size, mean number waiting for a trip */
  batches?: number;
  meanBatch?: number;
  heldMean?: number;
  /** Only for a place with capacity: refusals to the source within the window */
  refusedIn?: number;
  /**
   * How many units ON AVERAGE have arrived but are not accepted by the next node
   * (its buffer is full). This is no longer the road but waiting to unload, and
   * it must not be mixed with "in transit": otherwise a finite buffer behind the
   * transit would silently attribute to the road a queue that is not there.
   */
  blockedMean: number;
}

export interface RunResult {
  /** run warnings: the field is present only when non-empty */
  warnings?: string[];
  /**
   * The run is STUCK — finished items wait for each other in a cycle, and no future event will move them
   * (`at` — the moment the cycle closed: the last of the stuck items became blocked; `steps` — the steps where they
   * hold a server/performer, in declaration order; `held` — how many there are). Present ONLY on a deadlock at the
   * end of the window (duplicated as a line in `warnings`); without a deadlock the result is bit-identical to before.
   */
  deadlock?: { at: number; steps: string[]; held: number };
  /** throughput = departures / windowLen */
  throughput: number;
  departures: number;
  /** lead times of entities that left into the Sink within the window */
  leadTimes: number[];
  /**
   * For each path tag — how many items departed with it within the window and their lead time. Present
   * only if the network has `Edge.tag`; ordered by first appearance of the tag in the config.
   */
  tagged?: Array<{ tag: string; departed: number; leadMean: number; leadP95: number }>;
  /**
   * Visit log of the model (only with `telemetry.eventLog`). `by` — who from the pool finished the visit (pool steps
   * only; after preemption and resumption by another performer — the one who finished). Accounting only.
   */
  eventLog?: Array<{ id: number; cls?: string; node: string; arrival: number; start: number; end: number; by?: string }>;
  /**
   * Visits NOT finished by the end of the window (the item is in the step's queue or in service) — only with
   * `telemetry.eventLog`. `start` is present if work has begun; `by` — who from the pool holds it now. Accounting only.
   */
  eventLogOpen?: Array<{ id: number; cls?: string; node: string; arrival: number; start?: number; by?: string }>;
  /** Visits that left the queue unserved due to impatience (`left` — the moment of leaving) — only with `telemetry.eventLog` and patience on the source. Accounting only. */
  eventLogLeft?: Array<{ id: number; node: string; arrival: number; left: number }>;
  /** Only with `telemetry.leadByClass` and classes; ordered as the engine's classes (most important first) */
  leadByClass?: Array<{ id: string; n: number; p50: number; p95: number; mean: number }>;
  /** Only with `telemetry.departedMix`; `cls` — class id (null — network without classes), `tags` — tags in config order */
  departedMix?: Array<{ cls: string | null; tags: string[]; n: number; leadSum: number }>;
  /**
   * ARRIVAL BY APPOINTMENT: "lateness against the plan" by group. Present ONLY if a source or a
   * class has `appointment`; order — classes by priority, then sources without classes.
   */
  appointment?: AppointmentMetrics[];
  leadMean: number;
  leadP50: number;
  leadP95: number;
  /**
   * DISTRIBUTION of lead time — histogram, empirical CDF, P99, maximum,
   * skewness, P99/P50 and the share beyond the SLO with TWO denominators.
   *
   * Present ONLY with `RunCfg.distribution` (conditional = fingerprints intact).
   *
   * 🔴 Read it together with `leadP95`, not instead of it: p95 is a boundary,
   * not a measure, and on bimodal service it does not see the second hump at
   * all. Decide by `slo[].overAmongCompleted`, not by p95.
   */
  leadDist?: LeadDistribution;
  /** mean number in the system (time-average) — for the Little's law check */
  Lsystem: number;
  stations: StationMetrics[];
  /** entities dropped by the circulation fuse */
  dropped: number;
  /**
   * Entities that left a queue due to impatience (abandoned before service).
   * ABSENT for networks without `SourceCfg.patience` — see `StationMetrics.abandoned`.
   */
  abandoned?: number;
  /** entities that entered the system within the window (nominal input) */
  arrivals: number;
  /** contents of dead-letter queues over the window: how many entities ended up there */
  dlq: Array<{ id: string; count: number }>;
  /** total in the DLQ within the window */
  dlqCount: number;
  retry: RetryMetrics;
  /** Per-station time series; present only with `RunCfg.telemetry` */
  series?: SeriesPoint[];
  /**
   * Performer metrics; present ONLY for networks with a pool.
   * ⚠ This is NOT an employee ranking: speed is confounded with which stations
   * the person got and how loaded those are.
   */
  resources?: ResourceMetrics[];
  /** Shared assets; present ONLY for networks that have them */
  assets?: AssetMetrics[];
  /** What the rules did; present ONLY for networks with rules */
  rules?: RuleMetrics[];
  /** Release holds by SOURCE; present only with rules */
  hold?: HoldMetrics[];
  /**
   * Delay (transit) nodes. Present ONLY for networks with a transit — like
   * `joins` and `resources`, so that the fingerprints of older networks do not shift.
   */
  transits?: TransitMetrics[];
  /** Barrier metrics; present ONLY if the network has fork/join */
  joins?: JoinMetrics[];
  forkJoin?: ForkJoinMetrics;
  windowLen: number;
}

/* ───────────────────────── Internal state ───────────────────────── */

interface Entity {
  entry: number;
  visits: number;
  /** Tags of the path travelled (only if the network has `Edge.tag`) */
  tags?: Set<string>;
  /** number of attempts over an edge with a retry policy: key `from>to` */
  attempts?: Record<string, number>;
  /**
   * Sync group id if this entity is a BRANCH of a fork.
   * `undefined` — an ordinary (parent) item. This field is the watershed for
   * "count parents, not branches": a branch is not part of `Lsystem`, yields no
   * `leadTime` and does not count as a departure.
   */
  group?: number;
  /** Index of the branch within the group (position in `ForkCfg.branches`) */
  branchIndex?: number;
  /** Waiting budget (patience). `undefined` — waits indefinitely */
  patience?: number;
  /** How long the item has already waited in queues over its lifetime */
  waited?: number;
  /** Sequence number of the current enqueueing — guards against the "echo" of cancelled events */
  qseq?: number;
  /** Class of the item (index in priority order) */
  cls?: number;
  /**
   * When the item entered a delay node (key — node id). Needed to measure the
   * ACTUAL time in transit rather than restate the configured distribution:
   * otherwise a regression test would compare the config with itself.
   */
  transitStart?: Map<string, number>;
  /**
   * The moment since which the item has been waiting NOT IN A QUEUE and not by
   * choice — blocked at a node's output or sitting out a backoff pause. While
   * the field is set, time accrues and will be charged against the patience
   * budget on leaving this state. `undefined` — the item is not in a forced wait.
   */
  holdSince?: number;
  /**
   * REMAINING work of an interrupted item. Set ONLY while the item is preempted
   * and awaits resumption; consumed and cleared at service start.
   * This field is what distinguishes `resume` from `repeat`: the remainder is not resampled.
   */
  rem?: number;
  /**
   * `rem` is NOT a remainder but the full work sample for a RESTART (`repeat`):
   * the pace as of the new start moment is applied to it afresh.
   */
  redo?: boolean;
  /** Scheduled completion moment of the current service (needed for the remainder) */
  svcEnd?: number;
  /** Version of the completion schedule — a stale `service_end` is recognized by it */
  sseq?: number;
  /**
   * Where to append the wait on resumption — the index of the item's OWN row in
   * `StationRT.waits` and in `waitsByClass[cls]`. A second row would mean one
   * item counted in `served` twice, with its Wq split into two short pieces:
   * the very same "survivor metric", only inside out.
   */
  wIdx?: number;
  wIdxC?: number;
  /** arrival by appointment: planned time T */
  plan?: number;
  /** arrival by appointment: index of the metric group (`apptGroups`) */
  apptK?: number;
  /** arrival by appointment: lateness already measured (a loop back to the same step is not measured twice) */
  apptDone?: boolean;
}

/**
 * Sync group — "one parent item and its k branches".
 * Lives from the fork until ALL k branches are resolved (reached the barrier or
 * died). Otherwise `groups` would grow without bound.
 */
interface SyncGroup {
  id: number;
  /** id of the parent entity (it is suspended but alive) */
  parent: number;
  /** this group's barrier — determined by the first branch to arrive */
  joinId?: string;
  k: number;
  forkedAt: number;
  /** branches that reached the barrier */
  arrived: number;
  /** branches that died on the way (DLQ / circulation fuse) */
  dead: number;
  released: boolean;
  aborted: boolean;
  /** branches standing at the barrier waiting for their siblings */
  parked: Array<{ index: number; at: number }>;
}

/**
 * State of a delay (transit) node.
 *
 * Means are computed as a TIME INTEGRAL, not as a "sum at event moments": the
 * number in transit changes in jumps, and an average over jumps is not a time
 * average. The same technique as the stations' `capacityInt`.
 */
interface TransitRT {
  cfg: TransitCfg;
  /** own RNG stream for the transit time — does not shift the stations' streams */
  timeRng: () => number;
  /** own stream for choosing the exit branch */
  routeRng: () => number;
  /** how many units are in transit right now */
  inFlight: number;
  /** ∫ inFlight dt over the observation window */
  inFlightInt: number;
  /** ∫ inFlight² dt — for the variance of the number in transit (a second, independent check) */
  inFlightSqInt: number;
  /** moment of the last integral update */
  lastT: number;
  /** arrived, but the next node did not accept: waiting OFF the road */
  pendingOut: Array<{ id: number; next: string; since?: number }>; // since — blocked-since moment, passed on to a pool step
  blockedInt: number;
  entered: number;
  exited: number;
  timeSum: number;
  timeN: number;
  /** Waiting for the batch to depart (NOT yet in transit) */
  held: number[];
  /** current batch number — the "echo" of an old batch's timeout must not release the new one */
  batchSeq: number;
  /** Capacity refusals to the source within the window */
  refusedIn: number;
  /** ∫ held dt over the window */
  heldInt: number;
  /** batches released within the window and how many units they contained */
  batches: number;
  batchUnits: number;
}

interface ForkRT {
  cfg: ForkCfg;
}

interface JoinRT {
  cfg: JoinCfg;
  routeRng: Rng;
  /** branches standing at the barrier RIGHT NOW (for the `Lbarrier` integral) */
  waiting: number;
  waitingInt: number;
  /** parents released by the barrier but not accepted by the next node */
  pendingOut: Array<{ id: number; next: string; since?: number }>; // since — blocked-since moment, passed on to a pool step
  pendingOutInt: number;
  assembled: number;
  branchesAbsorbed: number;
  lateBranches: number;
  orphanBranches: number;
  branchWaitSum: number;
  branchWaitN: number;
  assemblies: number[];
  assemblySum: number;
  sojournSum: number[];
  sojournN: number[];
}

/**
 * FIFO with a head pointer: O(1) dequeue (Array.shift() is O(n) → O(n²) on a
 * saturated queue). Periodically compacts the consumed prefix.
 */
class Fifo<T> {
  private items: T[] = [];
  private head = 0;
  get length(): number {
    return this.items.length - this.head;
  }
  push(x: T): void {
    this.items.push(x);
  }
  /**
   * Put back at the HEAD. Needed exactly for preemption: the interrupted item
   * stood ahead of everyone waiting in ITS class (it had already been taken into
   * service), and putting it at the tail would punish it twice — first by the
   * interruption, then by losing its place. If a consumed prefix exists there
   * is room for it; otherwise a plain `unshift`.
   */
  unshift(x: T): void {
    if (this.head > 0) {
      this.head--;
      this.items[this.head] = x;
      return;
    }
    this.items.unshift(x);
  }
  /**
   * Insert by key (ascending; equal keys go after those already present, as in
   * FIFO). Binary search over the not-yet-consumed part.
   */
  insertBy(x: T, key: (t: T) => number): void {
    const k = key(x);
    let lo = this.head;
    let hi = this.items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (key(this.items[mid]!) <= k) lo = mid + 1;
      else hi = mid;
    }
    this.items.splice(lo, 0, x);
  }
  /** Head without removal — needed by the pool: "whose item has waited the longest" */
  peek(): T | undefined {
    return this.head >= this.items.length ? undefined : this.items[this.head];
  }
  /** The first (earliest) entry matching the predicate — its absolute index, or −1 */
  findIdx(pred: (x: T) => boolean): number {
    for (let i = this.head; i < this.items.length; i++) if (pred(this.items[i]!)) return i;
    return -1;
  }
  /** Entry by absolute index (from `findIdx`) */
  at(i: number): T {
    return this.items[i]!;
  }
  /** Iterate over the not-yet-consumed entries in order */
  forEach(fn: (x: T) => void): void {
    for (let i = this.head; i < this.items.length; i++) fn(this.items[i]!);
  }
  /** Remove the entry at an absolute index (the head — same as `shift`) */
  takeAt(i: number): T {
    if (i === this.head) return this.shift()!;
    return this.items.splice(i, 1)[0]!;
  }
  shift(): T | undefined {
    if (this.head >= this.items.length) return undefined;
    const x = this.items[this.head];
    this.head++;
    if (this.head > 1024 && this.head * 2 >= this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    return x;
  }
}

/** Queue entry. `dead` — the item abandoned, but is physically still in the array. */
interface QEntry {
  id: number;
  enq: number;
  dead?: boolean;
  /** Class index in priority order (0 — most important) */
  cls?: number;
  /** Moment the item arrived INTO THE SYSTEM — the key of the `oldest` queue */
  born?: number;
  /**
   * Enqueue sequence number — arrival order ACROSS the per-class queues of one priority (a shared queue).
   * Maintained only in networks with equal priorities; a preempted item gets a negative number
   * (it goes ahead of its level, like `unshift` ahead of its own per-class queue).
   */
  seq?: number;
  /**
   * The item was let in by a "wake the pool" pass after being blocked — in the pool's shared FIFO it stands since
   * the moment it was ready to enter (start of the blocking), not since the moment of entry: otherwise a free
   * performer would go to later work in another queue. The step's wait (`enq`) is still counted from entry.
   */
  wake?: number;
}

/** Shared asset at run time */
interface AssetRT {
  cfg: AssetCfg;
  /** units available RIGHT NOW: per the schedule if up and not in maintenance, otherwise 0 */
  units: number;
  /** units per the schedule (ignoring failure and maintenance) */
  sched: number;
  /** up / in planned maintenance */
  up: boolean;
  maint: boolean;
  /** own RNG stream for failures (only with `failure`) */
  failRng: Rng | undefined;
  failures: number;
  downInt: number;
  maintInt: number;
  /** units in use */
  used: number;
  /** maximum in use over the whole run — the "never above capacity" invariant */
  usedMax: number;
  usedInt: number;
  unitsInt: number;
  /** who holds a unit (item ids) */
  holders: Set<number>;
  group: AssetGroup | undefined;
}

/** Connected component "stations ↔ shared assets" — allocation inside it is shared, FIFO by arrival */
interface AssetGroup {
  /** all stations of the component in declaration order */
  members: StationRT[];
  /** stations with their own servers */
  own: StationRT[];
  /** whether any of them are pool stations */
  pooled: boolean;
  /** who the shared dispatch loop serves: own-server stations, and in a mixed component the pool too (except "wait for one's own performer") */
  mixed: StationRT[];
}

interface StationRT {
  cfg: StationCfg;
  cap: number;
  /** The station takes performers from the pool (cache of `cfg.staffedBy` — a hot-path field) */
  pooled: boolean;
  servers: number;
  busy: number; // servers in service
  queue: Fifo<QEntry>;
  /**
   * Queues BY CLASS — FIFO within a class, priority between classes.
   * The array is empty for networks without classes, and then the plain `queue`
   * is used: one structure instead of two keeps the hot path bit-identical.
   */
  qcls: Array<Fifo<QEntry>>;
  /** waits and counters by class (index = priority order) */
  waitsByClass: number[][];
  servedByClass: number[];
  abandonedByClass: number[];
  /**
   * Abandoned items are marked dead IN PLACE in the queue rather than removed:
   * removal from the middle of a FIFO costs O(n) and under overload (exactly the
   * regime patience is introduced for) gives O(n²). Live length = length − qDead.
   */
  qDead: number;
  /** references to queue entries by item id — so that an abandonment marks ITS OWN entry */
  qref: Map<number, QEntry>;
  /** abandoned from this queue without service (within the window) */
  abandoned: number;
  /** refused acceptance, "no room", on entry INTO THIS node (within the window) */
  refusedIn: number;
  /** Left by THIS node's edges and died in the dead-letter queue (within the window) */
  toDlq: number;
  /** The station preempts (cache of `cfg.preemption` — a hot-path field) */
  preempt: boolean;
  /** Assets of the required set; `undefined` — a step without shared assets (the hot path is untouched) */
  needs: AssetRT[] | undefined;
  /** Shared-asset component */
  group: AssetGroup | undefined;
  /** Assets of the set that the item carries away from the step (`keep`); `undefined` — nothing is held */
  keep: Set<AssetRT> | undefined;
  /** Held assets that the item gives back on leaving the step (`release`) */
  release: AssetRT[] | undefined;
  /** The step's own patience RNG stream; `undefined` — the step has no patience of its own */
  patRng: Rng | undefined;
  /** The set contains an asset that can fail — completion is scheduled with a version (a failure invalidates it) */
  fragile: boolean;
  /** ∫Lq dt while a performer is free but the asset is not (only with telemetry.waitCause) */
  wcAsset: number;
  /**
   * Who is on the servers RIGHT NOW — class and start moment. Maintained ONLY
   * for a preempting station: without preemption there is no victim to look
   * for, and keeping this map on the hot path would charge for the feature
   * those who do not use it.
   */
  inSvc: Map<number, { cls: number; at: number; raw: number; pen: number }>;
  /** Number of service interruptions here (within the window) */
  preemptions: number;
  /** The station RESTARTS interrupted work (`preemption: 'repeat'`) */
  preemptRepeat: boolean;
  /** Setup time paid when work returns to a server (`preemptionSetup`, 0 = none) */
  preemptSetup: number;
  /** Server time lost to preemptions (within the window) */
  preemptLost: number;
  /**
   * ∫c(t)dt over the window — the utilization denominator under shifts. Maintained
   * ONLY when there is a schedule: without one ρ must be divided by exactly
   * `servers·windowLen`, otherwise summation order shifts the aggregates in the
   * last bits and the determinism fingerprints break.
   */
  capacityInt: number;
  /** ⌈peak⌉ number of servers per the schedule — for the "on shift / on staff" label */
  serversMax: number;
  /** Servers added by "+people" rules right now (on top of the shift) */
  boost: number;
  /**
   * People who were removed but are still FINISHING work they started. They count toward capacity and cost
   * until they become free: otherwise their labour was free and utilization exceeded 1 (measured: ρ = 1.10, 37 % unpaid).
   */
  drain: number;
  /** People past the end of their shift who are still working off the queue (`finishQueue`) */
  overtime: number;
  blocked: Array<{ id: number; next: string; since?: number; at: number }>; // servers holding a finished entity (since — wait start for a pool step; at — when blocking began)
  serviceRng: Rng;
  routeRng: Rng;
  /** separate stream: backoff jitter must not shift service/route draws */
  retryRng: Rng;
  // integral accumulators (within the window)
  busyInt: number;
  queueInt: number;
  blockedInt: number;
  /** ∫Lq dt by cause (only with telemetry.waitCause) */
  wcOff: number;
  wcBusy: number;
  wcBlocked: number;
  wcOther: number;
  /** Arrivals within the window, and those of them that arrived while nobody was on shift */
  wcArr: number;
  wcArrOff: number;
  waits: number[];
  waitSum: number;
  served: number;
  // Accumulators of the CURRENT bucket (observation only, never affect the physics)
  bQueueInt: number;
  bBusyInt: number;
  bBlockedInt: number;
  bArrivals: number;
  bDepartures: number;
  /** ∫c dt inside the CURRENT bucket (observation only, never affects the physics) */
  bCapInt: number;
  /* ── Bucket breakdowns. The arrays stay EMPTY until a breakdown is enabled ── */
  /** ∫(live queue of class k) dt inside the bucket */
  bQueueIntCls: number[];
  /** ∫(servers working on class k) dt inside the bucket */
  bBusyIntCls: number[];
  /** arrivals of class k in the bucket */
  bArrCls: number[];
  /** departures of class k in the bucket */
  bDepCls: number[];
  /** ∫(jobs of this node held by person idx) dt inside the bucket */
  bResInt: number[];
  /**
   * Abandonments PER CLASS. `qDead` is a single shared counter; without the
   * per-class split the live queue of a class would be read as `qcls[k].length`,
   * i.e. with the dead entries inside: a class whose customers have LEFT would
   * still be shown as waiting. Maintained only when the breakdown is enabled.
   */
  qDeadCls: number[];
  /** Number of servers CURRENTLY busy with class k (Σ === busy) */
  svcNCls: number[];
  /**
   * The class the item had when it ENTERED service. The class must not be re-read
   * at completion: by then the entity may already be removed from `entities`
   * (cut off by `maxVisits`), and the counter would be charged to the wrong class.
   */
  svcClsOf: Map<number, number>;
  /**
   * PERSON-TIME actually given to this station.
   *
   * Under multitasking `busy` counts JOBS, not people: one person with five jobs
   * yields busy = 5. The consequence was observed on a live model — a station with
   * ONE performer showed ρ = 2.54 and "2.54 people busy" while the person was busy
   * 0.79. This field accumulates the share of speed the station really received:
   * each of its jobs brings 1/n of a person, so the sum over stations matches the
   * people's busy time.
   */
  workInt: number;
  /** Person-time spent HOLDING finished work of this station */
  holdInt: number;
}

/**
 * A performer (pool resource) at run time.
 *
 * `station` is where the performer is busy NOW (null = free). The performer also
 * counts as busy while holding finished work the next node does not accept: a person
 * standing at a closed door with the folder in hand is physically not free, and
 * booking that time as idle would invent capacity that does not exist.
 */
interface ResourceRT {
  cfg: ResourceCfg;
  /** index in `net.resources` — a stable key for deterministic tie-breaks */
  idx: number;
  station: string | null;
  /** The person is on shift NOW (always true without a schedule) */
  available: boolean;
  /** ∫availability dt over the window — denominator of personal utilization: "busy out of the time on shift" */
  availInt: number;
  /** ∫busy dt over the window */
  busyInt: number;
  served: number;
  servedBy: Map<string, number>;
  /** station of the previous item — used to count switches */
  lastStation: string | null;
  switches: number;
  /* ── Multitasking (processor sharing) ── */
  /** how many jobs are taken at once (1 = no multitasking) */
  k: number;
  /** cost of picking up a new job while the hands are already busy */
  switchCost: number;
  /**
   * Jobs IN PROGRESS right now: item → how much of ITS work remains (in time units
   * of this person at full speed). An empty map means the person is free.
   */
  active: Map<number, { st: StationRT; remaining: number }>;
  /** time of the last work write-off — PS has to "catch up" on the elapsed time */
  lastPs: number;
  /** version of the completion schedule: an old event carrying another version is stale */
  psSeq: number;
  /** ∫(number of jobs in hand) dt — the average "how many are handled at once" */
  activeInt: number;
  /** ∫dt over the time with MORE THAN ONE job — the multitasking share */
  multiInt: number;
  /** maximum jobs in hand within the window — must agree with the maximum measured from the event log */
  activeMax: number;
  /**
   * FINISHED jobs the person keeps holding because the next node does not accept
   * them. They occupy the hands but do NOT consume speed — their work is done.
   * While they were kept inside `active` they (a) took a share away from real jobs
   * and (b) always looked "closest to completion" (remaining ≤ 0), so the
   * completion event was scheduled for them again and again: a measurement showed
   * 10 334 spurious completions per 42 051 services and 46 058 arrivals at the next
   * node against 42 051 items sent, i.e. DUPLICATED items.
   */
  holdingBy: Map<string, number>;
  holding: number;
  /** total time lost on pick-ups (Σ switchCost) */
  switchLost: number;
  /** Own RNG stream for presence (only if the schedule has `presence`) */
  presRng?: Rng;
  /** presence coherence: index of the current block and its random number */
  presBlockIdx?: number;
  presBlockU?: number;
  /** Own RNG stream for the on-call response (only if `onCall` is set) */
  callRng?: Rng;
  /** The current schedule step is on-call duty (off shift) */
  callNow: boolean;
  /** Whether the person is on site (the last job ended at `freedAt` and they have not left since) */
  onSite: boolean;
  freedAt: number;
  /** Number of on-call call-outs within the window and their total response time */
  calls: number;
  callTime: number;
  /** Outcome of a pass at an agent performer — thresholds on a single number u (only with `cfg.agent`) */
  esc?: number;
  escRw?: number;
  /** Passes that ended in escalation / rework within the window */
  escN?: number;
  rwN?: number;
  /** Own service-time shape per station and own RNG stream (only with `cfg.serviceAt`) */
  ownSvc?: Map<string, Dist>;
  ownRng?: Rng;
}

/** Share of a pool agent's passes with a special outcome (escalation + rework). */
const agentShare = (cfg: ResourceCfg): number => (cfg.agent?.escalateShare ?? 0) + (cfg.agent?.reworkShare ?? 0);

/** The schedule step provides the person — on shift or on on-call duty. */
const availableStep = (st: StaffingSchedule['steps'][number] | undefined): boolean => (
  st !== undefined && (st.servers > 0 || st.onCall !== undefined)
);
/** The schedule step is on-call duty (off shift, with a response delay). */
const onCallStep = (st: StaffingSchedule['steps'][number] | undefined): boolean => (
  st !== undefined && st.servers === 0 && st.onCall !== undefined
);
/**
 * (Describes `nextShiftEvent` below.) The person's next shift change. A step that crosses a block
 * boundary (a 20–02 shift with block 24) used to be decided by the U of the block where it STARTS and
 * was not re-decided at midnight. With `presenceBlock` the block boundary is an event too (a new U);
 * without the field the shift changes are bit-for-bit the same as before.
 */
/** How many consecutive events at one instant of time are allowed before the watchdog stops the run */
export const SAME_TIME_EVENT_LIMIT = 1_000_000;

function nextShiftEvent(r: ResourceRT, t: number): number {
  const nxt = nextChange(r.cfg.staffing!, t);
  const block = r.cfg.presenceBlock;
  if (block === undefined || r.presRng === undefined) return nxt;
  return Math.min(nxt, (Math.floor(t / block) + 1) * block);
}

/** Draws "did the person show up" for the step at time `t` (presence 1 / no field — no RNG call). */
function present(r: ResourceRT, t: number): boolean {
  const p = stepAt(r.cfg.staffing!, t)?.presence;
  if (p === undefined || p >= 1) return true;
  const block = r.cfg.presenceBlock;
  if (block === undefined) return r.presRng!() < p;
  // one U per block: decisions inside a block are consistent (comonotone) — absences come in a row
  const idx = Math.floor(t / block);
  if (r.presBlockIdx !== idx) { r.presBlockIdx = idx; r.presBlockU = r.presRng!(); }
  return r.presBlockU! < p;
}

/** maximum number of records in the model event log (`telemetry.eventLog`) */
export const EVENT_LOG_MAX = 2_000_000;

function meanOf(xs: number[]): number {
  if (xs.length === 0) return 0;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

/* ───────────────────────── Simulator ───────────────────────── */

/**
 * Calendar → closed intervals added to the schedule of EVERY station with its own people and of every pool person.
 * A station without shifts gets one infinite step with its headcount (`Number.MAX_VALUE` is an end that never
 * comes), so that closing is a shift change of the same mechanism. The original config is left untouched.
 */
function withCalendar(net: NetworkCfg, closed: Array<[number, number]>): NetworkCfg {
  const sched = (s: StaffingSchedule | undefined, c: number): StaffingSchedule => (
    s !== undefined ? { ...s, closed } : { steps: [{ until: Number.MAX_VALUE, servers: c }], closed }
  );
  return {
    ...net,
    nodes: net.nodes.map((n) => (n.kind === 'station' && n.staffedBy !== 'pool' ? { ...n, staffing: sched(n.staffing, n.servers) } : n)),
    ...(net.resources !== undefined ? { resources: net.resources.map((r) => ({ ...r, staffing: sched(r.staffing, 1) })) } : {}),
  };
}

/** The probe hit the event/time limit — this is not a model failure but "ran out of budget to check". */
export class ProbeLimitError extends Error {
  constructor(message: string) { super(message); this.name = 'ProbeLimitError'; }
}

export function simulate(net: NetworkCfg, run: RunCfg): RunResult {
  // Without a calendar: the same network object, the previous path bit-for-bit
  const calClosed = net.calendar !== undefined ? calendarClosed(net.calendar) : undefined;
  if (calClosed !== undefined) net = withCalendar(net, calClosed);
  const warmup = run.warmup;
  const horizon = run.horizon;
  if (!(horizon > warmup)) {
    throw new Error(`simulate: требуется horizon (${horizon}) > warmup (${warmup})`);
  }
  const rep = run.replication ?? 0;
  const maxVisits = run.maxVisits ?? 1_000_000;
  const root = run.seed;
  /**
   * The setting is validated AT START rather than when the result is assembled —
   * otherwise a run of 200 000 time units would complete and only then fail on exit.
   */
  const distCfg = run.distribution;
  if (distCfg !== undefined) validateDistributionCfg(distCfg);

  const stations = new Map<string, StationRT>();
  const sources: SourceCfg[] = [];
  const sinks = new Set<string>();
  const dlqCounts = new Map<string, number>();
  const stationList: StationRT[] = [];
  /** Queue key for "oldest first" */
  const bornKey = (q: QEntry): number => q.born ?? Infinity;
  /** The time since which the item has been waiting for a pool step (from blocking — since its start) */
  const waitKey = (q: QEntry): number => q.wake ?? q.enq;
  /**
   * Stations that MAY have non-zero busy count, queue or blocking. The integrals
   * are taken over these only: an empty station contributes exactly +0, and a
   * station's sum does not depend on the order stations are visited — the numbers
   * are bit-for-bit the same (checked against fingerprints). A station enters the
   * set on ANY path that makes it non-empty: startService, enqueue, blocking on
   * exit, a preempted item returning to the queue; it leaves in the main
   * bookkeeping as soon as it is empty again.
   */
  const activeSt = new Set<StationRT>();
  const forks = new Map<string, ForkRT>();
  /** First refusal of a source at the entry to a fork (which and when) — used only by the deadlock detector */
  const forkRefusedAt = new Map<string, number>();
  const joins = new Map<string, JoinRT>();
  const joinList: JoinRT[] = [];
  const transits = new Map<string, TransitRT>();
  const transitList: TransitRT[] = [];

  for (const node of net.nodes) {
    if (node.kind === 'dlq') {
      dlqCounts.set(node.id, 0);
    } else if (node.kind === 'fork') {
      forks.set(node.id, { cfg: node });
    } else if (node.kind === 'join') {
      const rt: JoinRT = {
        cfg: node,
        routeRng: mulberry32(hashSeed(root, rep, node.id, 'route')),
        waiting: 0,
        waitingInt: 0,
        pendingOut: [],
        pendingOutInt: 0,
        assembled: 0,
        branchesAbsorbed: 0,
        lateBranches: 0,
        orphanBranches: 0,
        branchWaitSum: 0,
        branchWaitN: 0,
        assemblies: [],
        assemblySum: 0,
        sojournSum: [],
        sojournN: [],
      };
      joins.set(node.id, rt);
      joinList.push(rt);
    } else if (node.kind === 'transit') {
      const rt: TransitRT = {
        cfg: node,
        // separate stream labels: travel time and branch choice must not draw
        // numbers from station streams — otherwise adding a transit would shift
        // the neighbours' results, and "a road creates no queue" would become
        // unverifiable (the neighbours would change for a different reason)
        timeRng: mulberry32(hashSeed(root, rep, node.id, 'transit')),
        routeRng: mulberry32(hashSeed(root, rep, node.id, 'route')),
        inFlight: 0,
        inFlightInt: 0,
        inFlightSqInt: 0,
        lastT: warmup,
        pendingOut: [],
        blockedInt: 0,
        entered: 0,
        exited: 0,
        timeSum: 0,
        timeN: 0,
        held: [],
        batchSeq: 0,
        refusedIn: 0,
        heldInt: 0,
        batches: 0,
        batchUnits: 0,
      };
      if (node.capacity !== undefined && !(Number.isInteger(node.capacity) && node.capacity >= 1)) {
        throw new Error(`simulate: место «${node.id}»: вместимость — целое ≥ 1`);
      }
      if (node.batch !== undefined) {
        const b = node.batch;
        const pos = (x: number | undefined): boolean => x === undefined || (Number.isFinite(x) && x > 0);
        if (b.size === undefined && b.timeout === undefined && b.period === undefined) {
          throw new Error(`simulate: партия «${node.id}»: нужен хотя бы один выпуск — size, timeout или period`);
        }
        if (b.size !== undefined && !(Number.isInteger(b.size) && b.size >= 1)) {
          throw new Error(`simulate: партия «${node.id}»: size — целое ≥ 1`);
        }
        if (!pos(b.timeout) || !pos(b.period) || !(b.offset === undefined || (Number.isFinite(b.offset) && b.offset >= 0))) {
          throw new Error(`simulate: партия «${node.id}»: timeout и period — > 0, offset — ≥ 0`);
        }
        if (b.offset !== undefined && b.period === undefined) {
          throw new Error(`simulate: партия «${node.id}»: offset без period ничего не значит`);
        }
        // a batch larger than the place with release only by N can never fill up — a permanent jam
        if (b.size !== undefined && node.capacity !== undefined && b.size > node.capacity
          && b.timeout === undefined && b.period === undefined) {
          throw new Error(`simulate: партия «${node.id}»: N = ${b.size} больше вместимости ${node.capacity}, а таймаута и рейса нет — партия не наберётся, место встанет навсегда`);
        }
      }
      transits.set(node.id, rt);
      transitList.push(rt);
    } else if (node.kind === 'station') {
      if (node.order !== undefined && node.order !== 'fifo' && node.order !== 'oldest') {
        throw new Error(`simulate: станция «${node.id}»: порядок очереди «${String(node.order)}» — fifo | oldest`);
      }
      const rt: StationRT = {
        cfg: node,
        cap: node.inputCap ?? Number.POSITIVE_INFINITY,
        pooled: node.staffedBy === 'pool',
        servers: node.servers,
        busy: 0,
        queue: new Fifo(),
        qcls: [],
        waitsByClass: [],
        servedByClass: [],
        abandonedByClass: [],
        qDead: 0,
        qref: new Map(),
        abandoned: 0,
        refusedIn: 0,
        toDlq: 0,
        preempt: false,
        needs: undefined,
        group: undefined,
        keep: undefined,
        release: undefined,
        patRng: node.patience !== undefined ? mulberry32(hashSeed(root, rep, node.id, 'patience-step')) : undefined,
        fragile: false,
        wcAsset: 0,
        inSvc: new Map(),
        preemptions: 0,
        preemptRepeat: false,
        preemptSetup: 0,
        preemptLost: 0,
        capacityInt: 0,
        boost: 0,
        drain: 0,
        overtime: 0,
        wcOff: 0, wcBusy: 0, wcBlocked: 0, wcOther: 0, wcArr: 0, wcArrOff: 0,
        serversMax: node.staffing
          ? Math.max(node.servers, ...node.staffing.steps.map((s) => s.servers))
          : node.servers,
        blocked: [],
        serviceRng: mulberry32(hashSeed(root, rep, node.id, 'service')),
        routeRng: mulberry32(hashSeed(root, rep, node.id, 'route')),
        retryRng: mulberry32(hashSeed(root, rep, node.id, 'retry')),
        busyInt: 0,
        queueInt: 0,
        blockedInt: 0,
        waits: [],
        waitSum: 0,
        served: 0,
        bQueueInt: 0,
        bBusyInt: 0,
        bBlockedInt: 0,
        bArrivals: 0,
        bDepartures: 0,
        bCapInt: 0,
        // empty arrays — a network without breakdowns does not pay for a single cell
        bQueueIntCls: [],
        bBusyIntCls: [],
        bArrCls: [],
        bDepCls: [],
        bResInt: [],
        qDeadCls: [],
        svcNCls: [],
        svcClsOf: new Map(),
        workInt: 0,
        holdInt: 0,
      };
      stations.set(node.id, rt);
      stationList.push(rt);
    } else if (node.kind === 'source') {
      sources.push(node);
    } else {
      sinks.add(node.id);
    }
  }

  // the DLQ address in a retry policy is validated at start: otherwise the result would
  // "invent" a non-existent node or treat an ordinary station as the dead-letter queue
  for (const node of net.nodes) {
    if (node.kind !== 'station') continue;
    for (const e of node.out) {
      if (!e.retry) continue;
      if (!dlqCounts.has(e.retry.dlq)) {
        throw new Error(
          `simulate: политика повторов ${node.id}>${e.to} ссылается на «${e.retry.dlq}», а узла kind:'dlq' с таким id нет`,
        );
      }
      if (dlqCounts.has(e.to)) {
        // an edge straight into the dead-letter queue is a legitimate drop, but there is
        // nothing to retry there: a policy on such an edge only confuses the outcome counters
        throw new Error(`simulate: политика повторов на ребре ${node.id}>${e.to} бессмысленна — ребро и так ведёт в DLQ`);
      }
    }
  }

  /* ── Static checks of the fork/join topology ──
     All of them are jidoka: a configuration that would leave a parent unassembled
     must fail LOUDLY at start instead of returning "plausible" numbers. */
  const hasForkJoin = forks.size > 0 || joins.size > 0;
  if (hasForkJoin) {
    const nodeKind = new Map<string, NodeCfg['kind']>();
    for (const n of net.nodes) nodeKind.set(n.id, n.kind);

    for (const [fid, f] of forks) {
      if (f.cfg.branches.length < 1) {
        throw new Error(`simulate: fork «${fid}» без ветвей — расщеплять нечего`);
      }
      for (const b of f.cfg.branches) {
        const k = nodeKind.get(b);
        if (k === undefined) throw new Error(`simulate: ветвь fork'а «${fid}» ведёт в несуществующий узел «${b}»`);
        // a branch may also start with a road ("wait for the supplier in parallel"): the road accepts by
        // capacity (`canAcceptNode`), its release wakes the fork (`forkWatchers`), `deliverAccepted` carries the item to the barrier
        if (k !== 'station' && k !== 'fork' && k !== 'transit') {
          throw new Error(
            `simulate: ветвь fork'а «${fid}» ведёт в узел «${b}» (kind:'${k}'); `
            + `ветвь обязана начинаться станцией или другим fork'ом (или дорогой — U2-П9)`,
          );
        }
      }
    }
    // One road as the start of two branches (nested forks): there is no joint reservation of road capacity
    // (stations have one), so each branch would see "there is room" and the road would get more than its capacity. Reject up front.
    {
      const roadBranch = new Map<string, string>();
      for (const [fid, f] of forks) {
        for (const b of f.cfg.branches) {
          if (nodeKind.get(b) !== 'transit') continue;
          const was = roadBranch.get(b);
          if (was !== undefined) {
            throw new Error(`simulate: дорога «${b}» — начало двух ветвей (fork «${was}» и «${fid}»); дорога может начинать только одну ветвь`);
          }
          roadBranch.set(b, fid);
        }
      }
    }

    // a cycle among forks would make canAcceptNode infinitely recursive
    const forkColor = new Map<string, 1 | 2>();
    const forkDfs = (id: string, path: string[]): void => {
      const c = forkColor.get(id);
      if (c === 2) return;
      if (c === 1) throw new Error(`simulate: цикл из fork-узлов: ${[...path, id].join(' → ')}`);
      forkColor.set(id, 1);
      for (const b of forks.get(id)!.cfg.branches) if (forks.has(b)) forkDfs(b, [...path, id]);
      forkColor.set(id, 2);
    };
    for (const fid of forks.keys()) forkDfs(fid, []);

    for (const [jid, j] of joins) {
      const req = j.cfg.require;
      if (req !== undefined && (!Number.isInteger(req) || req < 1)) {
        throw new Error(`simulate: join «${jid}»: require должно быть целым ≥ 1, получено ${req}`);
      }
      if (j.cfg.out.length < 1) throw new Error(`simulate: join «${jid}» без выхода — собранной заявке некуда идти`);
      for (const e of j.cfg.out) {
        if (!nodeKind.has(e.to)) throw new Error(`simulate: ребро join'а ${jid}>${e.to} ведёт в несуществующий узел`);
        if (e.retry) {
          // the barrier synchronizes, it does not retry: a retry policy needs an owning station
          // (its own jitter stream, its own attempt counter) — the barrier has neither
          throw new Error(`simulate: политика повторов на ребре join'а ${jid}>${e.to} не поддержана`);
        }
      }
    }

    for (const s of sources) {
      const k = nodeKind.get(s.route);
      if (k !== undefined && k !== 'station' && k !== 'fork') {
        throw new Error(`simulate: источник «${s.id}» направлен в узел «${s.route}» (kind:'${k}'); нужна станция или fork`);
      }
    }

    /**
     * Walking forward from every branch, the barrier must be met BEFORE a sink:
     * a branch that ends in a sink would leave the parent waiting forever. A path into dlq
     * is legitimate — that is a failed assembly and it is accounted for (`abortedParents`).
     *
     * A known limitation of this check: the walk stops at the FIRST join it meets without
     * verifying it is the right barrier (for nested forks the outer barrier is not checked).
     * Hence there is a second, exact guard at run time: a branch that reaches a sink aborts the run.
     */
    const outsOf = (id: string): string[] => {
      const k = nodeKind.get(id);
      if (k === 'station') return stations.get(id)!.cfg.out.map((e) => e.to);
      if (k === 'fork') return forks.get(id)!.cfg.branches;
      // a road inside a branch is a pass-through node; without this, "road → sink" was caught only at run time
      if (k === 'transit') return transits.get(id)!.cfg.out.map((e) => e.to);
      return [];
    };
    for (const [fid, f] of forks) {
      for (const b of f.cfg.branches) {
        const seen = new Set<string>();
        const stack = [b];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          if (seen.has(cur)) continue;
          seen.add(cur);
          const k = nodeKind.get(cur);
          if (k === 'join') continue; // the branch reached a barrier — this path is closed
          if (k === 'dlq') continue; // a legitimate failed assembly
          if (k === 'sink') {
            throw new Error(
              `simulate: ветвь «${b}» fork'а «${fid}» может дойти до sink «${cur}», минуя барьер — `
              + `родитель никогда не соберётся`,
            );
          }
          for (const nx of outsOf(cur)) stack.push(nx);
        }
      }
    }
  }

  /**
   * Which nodes may "thaw" together with a station. A fork accepts only when ALL of
   * its branches accept, so freeing station A unblocks not only A but also every fork
   * that has A among its branches (including transitively through fork→fork).
   * For networks without forks the map is empty and the unblocking walk works as before.
   */
  const forkWatchers = new Map<string, string[]>();
  if (forks.size > 0) {
    const addWatcher = (stationId: string, forkId: string): void => {
      const list = forkWatchers.get(stationId);
      if (list === undefined) forkWatchers.set(stationId, [forkId]);
      else if (!list.includes(forkId)) list.push(forkId);
    };
    const walk = (forkId: string, target: string): void => {
      for (const b of forks.get(target)!.cfg.branches) {
        if (forks.has(b)) walk(forkId, b);
        else addWatcher(b, forkId);
      }
    };
    for (const fid of forks.keys()) walk(fid, fid);
  }

  const sourceRng = new Map<string, Rng>();
  /**
   * A separate stream for thinning rejections. It does NOT touch the 'arr' stream,
   * so a source with constant λ produces the same sequence as it did before thinning existed.
   */
  const sourceThinRng = new Map<string, Rng>();
  /**
   * Patience is drawn from its OWN stream. Otherwise adding patience would shift
   * the 'arr' sequence and all earlier runs would stop reproducing bit-for-bit —
   * a dozen regression tests rely on that (the same technique as for the backoff
   * jitter and for thinning).
   */
  const sourcePatienceRng = new Map<string, Rng>();
  for (const s of sources) {
    sourceRng.set(s.id, mulberry32(hashSeed(root, rep, s.id, 'arr')));
    sourceThinRng.set(s.id, mulberry32(hashSeed(root, rep, s.id, 'arr-thin')));
    sourcePatienceRng.set(s.id, mulberry32(hashSeed(root, rep, s.id, 'patience')));
    if (s.patience !== undefined) sample(s.patience, () => 0.5); // early check of the distribution kind
    if (s.interarrival.kind === 'nspp') validateRateProfile(s.interarrival.profile);
  }
  const sourceCount = new Map<string, number>();
  /** How many items ARRIVED within the window (demand) — the retention denominator */
  const sourceOffered = new Map<string, number>();

  /**
   * Whether the network has any patience at all. TWO things depend on this flag, and
   * both are about "do not pay for what is not there": (1) the `abandoned` fields in
   * the result, so that earlier fingerprints stay valid bit-for-bit; (2) maintaining
   * the `qref` map — without the flag enqueueing performs no Map operation at all,
   * otherwise networks without patience would pay on the hot path (the core perf
   * budget catches this: a measurement gave K=57.3 against a threshold of 55).
   */
  // a step's own patience is patience too (abandonments, `qref`); without the field the flag is unchanged
  const hasPatience = sources.some((s) => s.patience !== undefined)
    || net.nodes.some((n) => n.kind === 'station' && (n as StationCfg).patience !== undefined);
  for (const n of net.nodes) {
    // early check of the distribution kind — same as for source patience
    if (n.kind === 'station' && (n as StationCfg).patience !== undefined) sample((n as StationCfg).patience!, () => 0.5);
  }

  /**
   * Whether a "no room" refusal can happen at all. The same technique as
   * `hasPatience`: the `refusedIn` field appears in the metrics ONLY under this flag,
   * because an unconditional field changes the sha256 while the physics is intact
   * and breaks the determinism fingerprints.
   *
   * 🔴 The condition is NOT "some finite capacity exists somewhere". The first version
   * was exactly that and broke the `patience-elsewhere` test that BLOCKING without
   * patience keeps the same sha256: there `inputCap: 2` sits on an INTERNAL node, and
   * a full internal node does not refuse — it blocks the upstream. A refusal drops an
   * item only on entry from a source, so the field makes sense only when the finite
   * capacity belongs to the node THE SOURCE TARGETS.
   */
  /*
   * 🔴 THE FLAG IS PER STATION, NOT PER NETWORK. An earlier version was network-wide
   * (`sources.some(...)`), so the field appeared on ALL stations — including those
   * where a refusal is impossible in principle. A zero there reads not as "this kind
   * of loss cannot happen here" but as a MEASURED zero: the export reports a 0 % loss
   * indicator, and since its direction is `dir: 'down'` the zero is painted GREEN.
   *
   * Measurement (λ=1.2, ENTRY with `inputCap: 2` → DOWN with no buffer): ENTRY honestly
   * loses 31.05 %, while DOWN gets `refusedIn: 0` and lands on the manager's map as
   * "0 % loss" — although no source targets DOWN and it cannot refuse anything.
   * The "nobody has the fields → do not export a percentage" branch (`nodeLossPct`)
   * NEVER fired with the network-wide flag.
   */
  const canRefuseIn = new Set<string>();
  for (const s of sources) {
    const target = stations.get(s.route);
    if (target !== undefined && Number.isFinite(target.cap)) canRefuseIn.add(s.route);
  }

  /**
   * Whether THIS station can send an item to die. There are two paths and both
   * increment `st.toDlq` (see `sendToDlq`): the station's own edge into a `kind:'dlq'`
   * node and the circulation guard (`dlqOnMaxVisits`), which fires at any station
   * where an item exceeds the visit limit.
   *
   * Retry exhaustion is deliberately NOT included: `from` is not passed there, that
   * death stays unattributed (see the comment at `attemptRetryEdge`), and promising
   * a zero for it would be the same "green zero".
   */
  /*
   * 🔴 "THE GUARD IS CONFIGURED" ≠ "THE CUT-OFF CAN HAPPEN". The first version of this
   * logic enabled the field on ALL stations as soon as `dlqOnMaxVisits` was set — and
   * returned exactly the green zero it was meant to remove. Measurement:
   * `dlqOnMaxVisits` WITHOUT `maxVisits` (default 1 000 000) on the chain `S1→QC→SINK`
   * gives `toDlq: 0` to both stations with `dlqCount = 0` — and the export reports a
   * "0 % loss" indicator painted GREEN. Same with `maxVisits: 9` on a chain of two
   * stations: nothing there can exceed the limit.
   *
   * The cut-off is reachable only if an item can pass stations REPEATEDLY, i.e. the
   * routing graph has a cycle (a return loop, rework). Without a cycle the number of
   * visits is bounded by the number of stations — and a limit above that ceiling
   * never fires.
   */
  const routingHasCycle = ((): boolean => {
    const colour = new Map<string, 0 | 1 | 2>();
    const walk = (id: string): boolean => {
      const c = colour.get(id);
      if (c === 1) return true; // grey seen again = back edge = cycle
      if (c === 2) return false;
      const st = stations.get(id);
      if (st === undefined) return false; // sink, dlq, fork and the rest create no cycles
      colour.set(id, 1);
      for (const e of st.cfg.out) if (walk(e.to)) return true;
      colour.set(id, 2);
      return false;
    };
    for (const id of stations.keys()) if (walk(id)) return true;
    return false;
  })();
  const breakerCanFire =
    run.dlqOnMaxVisits !== undefined
    && dlqCounts.has(run.dlqOnMaxVisits)
    && (routingHasCycle || maxVisits < stations.size);
  const canSendToDlq = (st: StationRT): boolean =>
    breakerCanFire || st.cfg.out.some((e) => dlqCounts.has(e.to));

  /**
   * Whether there are shift schedules. As with patience, the flag decides two things:
   * the utilization denominator (∫c dt versus servers·windowLen — otherwise summation
   * order shifts the aggregates in the last bits) and extra work on the hot path
   * for networks that have no shifts.
   */
  const hasStaffing = stationList.some((st) => st.cfg.staffing !== undefined);
  /**
   * Stations to which rules add people. Their capacity varies in time, as under shifts, so the utilization
   * denominator must be the capacity integral rather than "headcount × window" (otherwise the added people
   * would dilute ρ invisibly). Without such rules the flag equals `hasStaffing` and the previous path is bitwise the same.
   */
  const boostTargets = new Set((net.rules ?? []).flatMap((r) => (r?.then?.kind === 'staff' ? [r.then.station] : [])));
  const hasVarCap = hasStaffing || boostTargets.size > 0;
  const varCap = (st: StationRT): boolean => st.cfg.staffing !== undefined || boostTargets.has(st.cfg.id);
  for (const st of stationList) if (st.cfg.servicePace !== undefined) validateServicePace(st.cfg.servicePace);
  for (const st of stationList) {
    if (st.cfg.staffing === undefined) continue;
    validateStaffing(st.cfg.staffing);
    // presence and on-call duty are properties of a PERSON; a station has no people of its own, so the field would silently do nothing
    if (st.cfg.staffing.steps.some((x) => x.presence !== undefined || x.onCall !== undefined)) {
      throw new Error(`simulate: станция «${st.cfg.id}»: вероятность «на месте» и «по звонку» задаются человеку из пула, а не расписанию станции`);
    }
    // at start the shift has exactly as many servers as the schedule says, not the "headcount"
    st.servers = serversAt(st.cfg.staffing, 0);
  }
  /**
   * For "finish the queue" with breaks: how many people the schedule would have WITHOUT breaks at the previous
   * shift change. The "without breaks" difference between shift changes is those who left at the end of the shift
   * or by the calendar (they finish their work); "with breaks minus without" is those on a lunch break (they do not).
   */
  const noBreakPrev = new Map<StationRT, number>();
  for (const st of stationList) {
    const sc = st.cfg.staffing;
    if (st.cfg.finishQueue === true && sc?.breaks !== undefined && sc.breaks.length > 0) noBreakPrev.set(st, serversAt({ ...sc, breaks: undefined }, 0));
  }
  // "finish the queue" — only where the step has its own people and an end of shift; not combined with "+people" rules
  for (const st of stationList) {
    if (st.cfg.finishQueue === undefined) continue;
    const where = `simulate: станция «${st.cfg.id}»: «доработать очередь»`;
    if (typeof st.cfg.finishQueue !== 'boolean') throw new Error(`${where} — да/нет (true/false)`);
    if (!st.cfg.finishQueue) continue;
    if (st.cfg.staffedBy === 'pool') throw new Error(`${where} у шага с людьми из пула не поддержан — смены там у людей, а не у шага`);
    if (st.cfg.staffing === undefined) throw new Error(`${where} без смен (и без календаря) ничего не значит — смена не кончается`);
    if (boostTargets.has(st.cfg.id)) throw new Error(`${where} вместе с правилом «+люди» на этот шаг не поддержан`);
  }

  /* ── Performer pool ──
     The checks are LOUD and run at start: a pooled station with no people would silently
     serve nothing, and that looks like a business finding rather than broken input. */
  validatePooledStations(net);
  validateResources(net);
  validateDispatch(net);
  const poolOn = usesPool(net);
  const pool: ResourceRT[] = poolOn
    ? (net.resources ?? []).map((cfg, idx) => ({
      cfg,
      idx,
      station: null,
      // at start the person is on shift exactly per the schedule, not "per headcount" (presence is drawn below)
      available: cfg.staffing === undefined ? true : availableStep(stepAt(cfg.staffing, 0)),
      availInt: 0,
      busyInt: 0,
      served: 0,
      servedBy: new Map<string, number>(),
      lastStation: null,
      switches: 0,
      k: cfg.concurrency ?? 1,
      switchCost: cfg.switchCost ?? 0,
      active: new Map(),
      lastPs: 0,
      psSeq: 0,
      activeInt: 0,
      multiInt: 0,
      activeMax: 0,
      holdingBy: new Map<string, number>(),
      holding: 0,
      switchLost: 0,
      // RNG streams — only for those who have the field (otherwise not a single extra call)
      ...(cfg.staffing?.steps.some((x) => x.presence !== undefined) ? { presRng: mulberry32(hashSeed(root, rep, cfg.id, 'presence')) } : {}),
      ...(cfg.staffing?.steps.some((x) => x.onCall !== undefined) ? { callRng: mulberry32(hashSeed(root, rep, cfg.id, 'oncall')) } : {}),
      callNow: cfg.staffing !== undefined && onCallStep(stepAt(cfg.staffing, 0)),
      onSite: false,
      freedAt: -Infinity,
      calls: 0,
      callTime: 0,
      // outcome thresholds — only for a performer with outcomes (people have no such fields)
      ...(cfg.agent !== undefined && agentShare(cfg) > 0
        ? { esc: cfg.agent.escalateShare ?? 0, escRw: agentShare(cfg), escN: 0, rwN: 0 }
        : {}),
      // own service-time shape — own RNG stream; without the field there are no keys (not a single extra call)
      ...(cfg.serviceAt !== undefined && Object.keys(cfg.serviceAt).length > 0
        ? { ownSvc: new Map(Object.entries(cfg.serviceAt)), ownRng: mulberry32(hashSeed(root, rep, cfg.id, 'own-service')) }
        : {}),
    }))
    : [];
  /** The pool has a performer with pass outcomes — otherwise completion does not look at who served */
  const poolOutcome = pool.some((r) => r.escRw !== undefined);
  // draw "on site" for the first step — by the same rule as at a shift change
  for (const r of pool) if (r.available && r.presRng !== undefined) r.available = present(r, 0);
  /**
   * Whether there is any multitasking at all. The flag decides the same as `hasPatience`
   * and `hasStaffing`: while it is off, the PREVIOUS service path runs in full,
   * without processor-sharing recalculations. Otherwise repeatedly writing work off
   * in fractional pieces would shift completion times in the last bits — and the
   * determinism fingerprints would break on networks that have no multitasking at all.
   */
  const hasMultitask = pool.some((r) => r.k > 1 || r.switchCost > 0);

  /* ── Item classes and priorities ── */
  /**
   * Validation runs as soon as the field is SET — not when it is non-empty.
   * Otherwise `classes: []` would silently mean "no classes", and someone who deleted
   * the last class would get a different system without a word.
   */
  if (sources.some((s) => s.classes !== undefined)) validateClasses(net);
  /**
   * Class routes are validated even when there are NO classes AT ALL. Otherwise
   * `Edge.classes` in a network without classes would not be caught by anything at
   * start: the network would go into the run and fail in the middle of it — "an item
   * of class '—' has nowhere to go" — without a word that the cause is a config typo.
   * A regression test in `class-routes.test.ts` covers this; it is what found the gap.
   */
  else validateClassRoutes(net, new Set());
  const classSources = sources.filter((s) => (s.classes?.length ?? 0) > 0);
  const hasClasses = classSources.length > 0;
  /**
   * Classes are a property of the INPUT STREAM, but there can be several streams.
   * The set used to be read from the FIRST source with classes, and items of the
   * others silently landed in the last class of a foreign set; only a loud ban in
   * `validateClasses` prevented that. Now the set is the UNION over all sources, and
   * an item's class is taken from its OWN source.
   *
   * The order in which the union is built matters for bit-for-bit results: classes go
   * IN PRIORITY ORDER (important first), ties by declaration order, and with a single
   * source this yields exactly the previous array. Equal priorities of DIFFERENT
   * classes used to be forbidden; now equal classes form one LEVEL (a shared queue in
   * arrival order), and the shelf order inside a level does not affect the discipline
   * (see `pickShelf`).
   */
  const classOrder: ClassCfg[] = hasClasses
    ? (() => {
      const byId = new Map<string, { c: ClassCfg; i: number }>();
      let i = 0;
      for (const s of classSources) {
        for (const c of s.classes!) {
          if (!byId.has(c.id)) byId.set(c.id, { c, i: i++ });
        }
      }
      return [...byId.values()]
        .sort((a, b) => (a.c.priority !== b.c.priority ? a.c.priority - b.c.priority : a.i - b.i))
        .map((x) => x.c);
    })()
    : [];
  /** class id → its index in `classOrder` (also the index of queue shelves and metrics) */
  const classIdx = new Map<string, number>(classOrder.map((c, k) => [c.id, k]));
  /**
   * PRIORITY LEVELS. Shelf → level number; adjacent (after sorting) shelves with equal
   * priority share a level. When all priorities are distinct, level ≡ shelf
   * (`classLevel[k] === k`), `sharedLevels` is false, and the PREVIOUS queue-selection
   * paths run — networks without equal priorities (once an error) stay bit-for-bit.
   */
  const classLevel: number[] = [];
  const levels: number[][] = [];
  for (let k = 0; k < classOrder.length; k++) {
    if (k > 0 && classOrder[k - 1]!.priority === classOrder[k]!.priority) {
      classLevel.push(classLevel[k - 1]!);
      levels[levels.length - 1]!.push(k);
    } else {
      classLevel.push(levels.length);
      levels.push([k]);
    }
  }
  const sharedLevels = levels.length < classOrder.length;
  /**
   * "Class × station" service time: shelf → (station → distribution). A Map rather than
   * an object lookup: a station with id "constructor" would otherwise find a prototype function in `serviceAt`.
   */
  const classSvcAt: Array<Map<string, Dist> | undefined> = classOrder.map((c) => (
    c.serviceAt !== undefined ? new Map(Object.entries(c.serviceAt)) : undefined
  ));
  /** Enqueue sequence counters (`QEntry.seq`): an arrival counts up, a returning preempted item counts down */
  let qSeq = 0;
  let qBackSeq = 0;
  /**
   * Cumulative shares FOR EACH SOURCE separately: shares are normalized inside their
   * own stream (the "website" source may lack a class that the "call centre" has),
   * while the indices are global, from `classOrder`.
   *
   * The iteration order follows `classOrder`, not the declaration order in the source:
   * with a single source this is exactly the previous sequence, so the fingerprints
   * of existing runs do not shift.
   */
  const classCumBySrc = new Map<string, { cum: number[]; idx: number[] }>();
  if (hasClasses) {
    for (const s of classSources) {
      /**
       * 🔴 Found by MUTATION testing (the mutant "the last source overwrites the first
       * in the union" survived): shares must come from the item's OWN source, not from
       * the object that got into `classOrder` first. Otherwise, for a class declared by
       * two sources, the mix of the second stream would be computed from the first one's
       * shares — "70 % urgent on the web, 20 % on calls" would give 70 % in both, and the
       * per-class metrics would look entirely plausible.
       *
       * Priority and own service time, on the contrary, MUST MATCH (checked by
       * `validateClasses`) — they are a property of the shelf, not of the stream.
       */
      const own = new Map(s.classes!.map((c) => [c.id, c]));
      const mine = classOrder.filter((c) => own.has(c.id)).map((c) => own.get(c.id)!);
      const total = mine.reduce((a, c) => a + c.share, 0);
      const cum: number[] = [];
      const idx: number[] = [];
      let acc = 0;
      for (const c of mine) {
        acc += c.share / total;
        cum.push(acc);
        idx.push(classIdx.get(c.id)!);
      }
      classCumBySrc.set(s.id, { cum, idx });
    }
    for (const st of stationList) {
      st.qcls = classOrder.map(() => new Fifo<QEntry>());
      st.waitsByClass = classOrder.map(() => []);
      st.servedByClass = classOrder.map(() => 0);
      st.abandonedByClass = classOrder.map(() => 0);
    }
  }

  /* ── ARRIVAL BY APPOINTMENT: indicator groups, plan event offset, own RNG stream ── */
  interface ApptGroup {
    id: string;
    station: string;
    at: 'start' | 'end';
    thresholds: number[];
    /** order in the result: classes by priority, then sources */
    ord: number;
    xs: number[];
    arrived: number;
  }
  const apptGroups: ApptGroup[] = [];
  /** source → (global class index | −1 for items without a class) → lateness shift and group */
  const apptBySrc = new Map<string, Map<number, { lateness: ShiftDist; k: number }>>();
  /**
   * How much earlier than the plan the plan event is created: min(0, min of the shift's support). An early
   * arrival A = T + L < T happens BEFORE the plan, and time does not run backwards — so plan T is
   * "announced" at time T + offset ≤ A, and L is drawn right then.
   */
  const apptOffset = new Map<string, number>();
  /** planned time of the source's NEXT appointment item */
  const sourcePlan = new Map<string, number>();
  /**
   * The shift is drawn from its OWN stream (salt 'lateness'): the 'arr' stream stays the same, and
   * the planned times of a network with appointments coincide with the arrivals of the same network without them.
   */
  const sourceLateRng = new Map<string, Rng>();
  {
    const groupOf = new Map<string, number>();
    sources.forEach((s, si) => {
      const specs: Array<[number, AppointmentCfg]> = [];
      if ((s.classes?.length ?? 0) > 0) {
        for (const c of s.classes!) {
          const sp = c.appointment ?? s.appointment;
          if (sp !== undefined) specs.push([classIdx.get(c.id)!, sp]);
        }
      } else if (s.appointment !== undefined) {
        specs.push([-1, s.appointment]);
      }
      if (specs.length === 0) return;
      const m = new Map<number, { lateness: ShiftDist; k: number }>();
      let off = 0;
      for (const [ci, sp] of specs) {
        const who = ci >= 0 ? `источник «${s.id}», класс «${classOrder[ci]!.id}»` : `источник «${s.id}»`;
        const bad = appointmentProblem(sp, s.route, (id) => stations.has(id));
        if (bad !== null) throw new Error(`simulate: appointment (${who}): ${bad}`);
        const station = sp.measureAt?.station ?? s.route;
        const at = sp.measureAt?.at ?? 'end';
        const thresholds = [...(sp.thresholds ?? APPOINTMENT_DEFAULT_THRESHOLDS)];
        const key = ci >= 0 ? `c:${ci}` : `s:${s.id}`;
        let k = groupOf.get(key);
        if (k === undefined) {
          k = apptGroups.length;
          groupOf.set(key, k);
          apptGroups.push({
            id: ci >= 0 ? classOrder[ci]!.id : s.id, station, at, thresholds,
            ord: ci >= 0 ? ci : classOrder.length + si, xs: [], arrived: 0,
          });
        } else {
          // one class from two sources is one group; it cannot be measured in two different ways
          const g = apptGroups[k]!;
          if (g.station !== station || g.at !== at || g.thresholds.join() !== thresholds.join()) {
            throw new Error(`simulate: appointment (${who}): у класса из разных источников разные measureAt/пороги — показатель смешал бы несравнимое`);
          }
        }
        m.set(ci, { lateness: sp.lateness, k });
        off = Math.min(off, shiftDistMin(sp.lateness));
      }
      apptBySrc.set(s.id, m);
      apptOffset.set(s.id, off);
      sourceLateRng.set(s.id, mulberry32(hashSeed(root, rep, s.id, 'lateness')));
    });
  }
  const apptOn = apptGroups.length > 0;
  /** tolerance at a threshold boundary: the time resolution over the window (see `shares` in the result) */
  const apptTol = 1e-9 * Math.max(1, Math.abs(horizon));
  /** appointments whose plan is announced but whose arrival is still ahead: number → item data */
  interface ApptPending { plan: number; cls?: number; k?: number }
  const apptPending = new Map<number, ApptPending>();
  let apptSeq = 0;
  /**
   * A SEPARATE RNG stream for class choice. Without it adding classes would shift
   * the 'arr' sequence and all earlier runs would stop reproducing bit-for-bit —
   * the same technique as for the backoff jitter, thinning and patience.
   *
   * The stream is PER SOURCE (the salt is its id). A shared stream would couple the
   * sources: changing the shares in one would shift the class draws in another.
   * With a single source the salt is unchanged, so the fingerprints are intact.
   */
  const classRngBySrc = new Map<string, Rng>(
    classSources.map((s) => [s.id, mulberry32(hashSeed(root, rep, s.id, 'class'))]),
  );
  /**
   * Whether the network has at least one edge restricted by class. The flag decides
   * the same as `hasPatience`/`hasClasses`: while there are no class routes, the edge
   * draw takes the OLD path — no filter and no normalization — and the fingerprints
   * of earlier runs stay bitwise the same.
   */
  const hasClassRoutes = net.nodes.some(
    (n) => 'out' in n && Array.isArray(n.out) && n.out.some((e) => e.classes !== undefined || e.probByClass !== undefined || e.when !== undefined || e.probByTag !== undefined),
  );

  /* ── PREEMPTION WITH RESUME ── */
  /**
   * Like `hasPatience`/`hasStaffing`/`hasMultitask`, the flag decides two things:
   * a conditional field in the metrics (otherwise the fingerprints break) and no
   * extra work on the hot path for networks without preemption.
   */
  const hasPreemption = stationList.some((st) => st.cfg.preemption !== undefined);
  /** The `preemptLost` field in the metrics — only where a loss is possible at all */
  const hasPreemptLoss = stationList.some((st) => st.cfg.preemption === 'repeat' || st.cfg.preemptionSetup !== undefined);
  for (const st of stationList) {
    const su = st.cfg.preemptionSetup;
    if (su === undefined) continue;
    if (st.cfg.preemption === undefined) {
      throw new Error(`simulate: станция «${st.cfg.id}»: preemptionSetup без preemption — платить переналадку некому, прерываний нет`);
    }
    if (!(Number.isFinite(su) && su >= 0)) {
      throw new Error(`simulate: станция «${st.cfg.id}»: preemptionSetup — время ≥ 0, а не ${String(su)}`);
    }
  }
  if (hasPreemption) {
    /*
     * The checks are LOUD and run at start — jidoka. A silently ignored
     * `preemption` would be the worst outcome: the setting is there, the effect is
     * not, and the screen says "preemptive discipline" (the very defect once caught
     * with patience placed behind a splitter).
     */
    if (!hasClasses) {
      throw new Error(
        'simulate: вытеснение (preemption) без классов заявок бессмысленно — прерывать некому и некого: '
        + 'важность задаётся классами источника (SourceCfg.classes)',
      );
    }
    for (const st of stationList) {
      const p = st.cfg.preemption;
      if (p === undefined) continue;
      if (p !== 'resume' && p !== 'repeat') {
        throw new Error(
          `simulate: станция «${st.cfg.id}»: preemption='${String(p)}' не поддержана; известно 'resume' `
          + "(прерванная заявка продолжается с места остановки) и 'repeat' (начинается заново)",
        );
      }
      if (st.pooled) {
        throw new Error(
          `simulate: станция «${st.cfg.id}»: вытеснение вместе с пулом исполнителей (staffedBy:'pool') не поддержано — `
          + 'у работы есть владелец-человек, и возврат остатка требует своей физики',
        );
      }
      st.preempt = true;
      st.preemptRepeat = p === 'repeat';
      st.preemptSetup = st.cfg.preemptionSetup ?? 0;
    }
  }

  /* ── Shared assets ──
     The checks are loud and run at start. Without the `assets` / `needs` fields nothing below executes,
     stations have `needs === undefined`, and the hot path takes the previous branches. */
  const hasAssets = (net.assets?.length ?? 0) > 0 || stationList.some((st) => (st.cfg.needs?.length ?? 0) > 0)
    || stationList.some((st) => (st.cfg.keep?.length ?? 0) > 0 || (st.cfg.release?.length ?? 0) > 0); // release without assets must fail loudly
  if (hasAssets) validateAssets(net);
  const assets: AssetRT[] = (net.assets ?? []).map((cfg) => {
    const sched = assetUnitsAt(cfg, 0);
    const maint = cfg.maintenance !== undefined && inTimeWindows(cfg.maintenance, 0);
    return {
      cfg, units: maint ? 0 : sched, sched, up: true, maint, used: 0, usedMax: 0, usedInt: 0, unitsInt: 0,
      holders: new Set<number>(), group: undefined,
      failRng: cfg.failure !== undefined ? mulberry32(hashSeed(root, rep, cfg.id, 'asset-fail')) : undefined,
      failures: 0, downInt: 0, maintInt: 0,
    };
  });
  /** Available right now — per the schedule, if the asset is up and not under maintenance */
  const unitsNow = (a: AssetRT): number => (a.up && !a.maint ? a.sched : 0);
  /**
   * Work on a set with a failing asset: when it ends, the completion version, and the remainder for the repair time.
   * A failure invalidates the scheduled `service_end` by version (the heap cannot delete), the repair schedules a new one.
   */
  const fState = new Map<number, { st: StationRT; end: number; seq: number; rem: number; frozen: number }>();
  let fSeq = 0;
  const assetById = new Map(assets.map((a) => [a.cfg.id, a]));
  if (hasAssets) {
    for (const st of stationList) {
      const ids = st.cfg.needs;
      if (ids !== undefined && ids.length > 0) st.needs = ids.map((id) => assetById.get(id)!);
      // holding over a route segment — validated by `validateAssets` (keep ⊆ needs, someone holds what `release` frees)
      if ((st.cfg.keep?.length ?? 0) > 0) st.keep = new Set(st.cfg.keep!.map((id) => assetById.get(id)!));
      if ((st.cfg.release?.length ?? 0) > 0) st.release = st.cfg.release!.map((id) => assetById.get(id)!);
      st.fragile = st.needs !== undefined && st.needs.some((a) => a.cfg.failure !== undefined);
      if (st.fragile && st.pooled && hasMultitask) {
        throw new Error(`simulate: станция «${st.cfg.id}»: поломки ресурса вместе с многозадачностью людей (concurrency/switchCost) не поддержаны`);
      }
    }
    // connected components: stations sharing at least one asset (directly or through a chain) are dispatched together
    for (const a of assets) {
      const g: AssetGroup = { members: [], own: [], pooled: false, mixed: [] };
      const gAssets: AssetRT[] = [a];
      for (const st of stationList) {
        if (st.needs === undefined || !st.needs.includes(a)) continue;
        const og = st.group;
        if (og === undefined) { if (!g.members.includes(st)) g.members.push(st); continue; }
        for (const m of og.members) if (!g.members.includes(m)) g.members.push(m);
        for (const x of assets) if (x.group === og && !gAssets.includes(x)) gAssets.push(x);
      }
      g.members.sort((p, q) => stationList.indexOf(p) - stationList.indexOf(q));
      g.own = g.members.filter((m) => !m.pooled);
      g.pooled = g.members.some((m) => m.pooled);
      g.mixed = g.own.length > 0 ? g.members.filter((m) => !m.pooled || m.cfg.dispatch?.mode !== 'owner') : [];
      for (const m of g.members) m.group = g;
      for (const x of gAssets) x.group = g;
    }
  }

  /* ── Trigger rules ── */
  const ruleList = net.rules ?? [];
  const hasRules = ruleList.length > 0;
  if (hasRules) validateRules(net);
  interface RuleRT {
    cfg: TriggerRule;
    active: boolean;
    fired: number;
    activeInt: number;
    /** The threshold is exceeded, the reaction is on its way (the delay has not expired) */
    pending: boolean;
    /** Alarm number — the reaction event takes effect only if the alarm was not cleared and raised again */
    token: number;
    /** How many alarms were cleared before the reaction (the value dropped during the delay) */
    cancelled: number;
    /** How many people of THIS rule are still finishing work after being removed */
    drain: number;
    /** Paid person-time within the window: active × add + the finishing tail */
    paidInt: number;
  }
  /**
   * The hold queue belongs to the SOURCE, not to the rule.
   *
   * While it hung on the rule, an item joined the queue of the FIRST active rule and
   * was released only when THAT VERY rule let go while all the others were silent.
   * Such a coincidence is rare — and with two rules items got stuck FOREVER: in a
   * measurement 20 of 60 items (33 % of demand) never entered, and the system stood
   * empty for 99 930 time units. That is exactly what the design decision "the rope
   * delays, it does not lose" is meant to prevent.
   */
  interface HoldRT {
    src: SourceCfg;
    queue: Array<{ since: number; pre?: ApptPending }>;
    held: number;
    heldTime: number;
    heldInt: number;
  }
  const rules: RuleRT[] = ruleList.map((cfg) => ({ cfg, active: false, fired: 0, activeInt: 0, pending: false, token: 0, cancelled: 0, drain: 0, paidInt: 0 }));
  const ruleById = new Map(rules.map((r) => [r.cfg.id, r]));
  // peak station capacity — including the people rules may add (the "on shift / maximum" label)
  for (const r of rules) {
    const t = r.cfg.then;
    if (t.kind === 'staff') stations.get(t.station)!.serversMax += t.add;
  }
  /** source → rules that hold it */
  const holdersOf = new Map<string, RuleRT[]>();
  /** source → the SINGLE queue of items waiting to enter */
  const holdOf = new Map<string, HoldRT>();
  for (const r of rules) {
    const t = r.cfg.then;
    if (t.kind !== 'hold') continue; // "+people" rules do not hold the entry
    const list = holdersOf.get(t.source) ?? [];
    list.push(r);
    holdersOf.set(t.source, list);
  }
  for (const sid of holdersOf.keys()) {
    const src = sources.find((s) => s.id === sid);
    if (src !== undefined) holdOf.set(sid, { src, queue: [], held: 0, heldTime: 0, heldInt: 0 });
  }
  /**
   * Whether people have shifts. As with `hasStaffing`, the flag decides both the
   * utilization denominator and extra work on the hot path: without schedules
   * `availInt` is not accumulated at all, and the previous arithmetic runs in the same order.
   */
  const hasResourceShifts = pool.some((r) => r.cfg.staffing !== undefined);
  /** station → its performers in dispatch order (faster first); pooled stations only */
  const skillRank = new Map<string, ResourceRT[]>();
  /** "wait for your own" station → cumulative shares, people, RNG stream for the owner draw */
  const ownerTable = new Map<string, { cum: number[]; res: ResourceRT[]; rng: Rng }>();
  /** item → its owner for the current visit to a "wait for your own" station */
  const ownerOf = new Map<number, ResourceRT>();
  /**
   * "Random free performer by weights" station → weights in `skillRank` order, how many leading ones come from the
   * `order` list, its own RNG stream and the CURRENT draw `u`. `u` changes only when a person is actually taken
   * (`startService`): between takes `pickResource` is a pure function of state, so the look-ahead check (`keepsStart`)
   * sees the same person the start will take. Without the mode the table is empty — not a single extra RNG call (bit-for-bit as before).
   */
  const weightTable = new Map<string, { nFirst: number; w: number[]; rng: Rng; u: number }>();
  /** Stations dispatching to "idle the longest" (`dispatch.mode === 'idle'`); empty — the previous choice */
  const idleSt = new Set<string>();
  /** pooled stations in declaration order — for the global FIFO */
  const pooledStations: StationRT[] = [];
  if (poolOn) {
    for (const st of stationList) {
      if (st.cfg.staffedBy !== 'pool') continue;
      pooledStations.push(st);
      const ranked = rankResourcesForStation(net, st.cfg.id).map((i) => pool[i]!);
      const disp = st.cfg.dispatch;
      if (disp?.mode === 'priority') {
        // the listed performers go first, in the given order; the rest keep their previous rank
        const first = disp.order.map((id) => ranked.find((r) => r.cfg.id === id)!);
        skillRank.set(st.cfg.id, [...first, ...ranked.filter((r) => !disp.order.includes(r.cfg.id))]);
      } else if (disp?.mode === 'weighted') {
        // `order` goes first (as with priority), the rest keep their previous rank and are drawn by weights
        const ord = disp.order ?? [];
        const first = ord.map((id) => ranked.find((r) => r.cfg.id === id)!);
        const all = [...first, ...ranked.filter((r) => !ord.includes(r.cfg.id))];
        skillRank.set(st.cfg.id, all);
        const rng = mulberry32(hashSeed(root, rep, st.cfg.id, 'weighted'));
        weightTable.set(st.cfg.id, { nFirst: first.length, w: all.map((r) => disp.weights[r.cfg.id] ?? 1), rng, u: rng() });
      } else {
        skillRank.set(st.cfg.id, ranked);
        if (disp?.mode === 'idle') idleSt.add(st.cfg.id);
      }
      if (disp?.mode === 'owner') {
        const ids = Object.keys(disp.shares).filter((k) => disp.shares[k]! > 0);
        const total = ids.reduce((a, k) => a + disp.shares[k]!, 0);
        let acc = 0;
        ownerTable.set(st.cfg.id, {
          cum: ids.map((k) => (acc += disp.shares[k]! / total)),
          res: ids.map((k) => pool.find((r) => r.cfg.id === k)!),
          // the station's own RNG stream: existing streams do not shift
          rng: mulberry32(hashSeed(root, rep, st.cfg.id, 'owner')),
        });
      }
      // a pooled station's capacity is the people with the skill, not its own `servers`
      st.servers = skillRank.get(st.cfg.id)!.length;
      st.serversMax = st.servers;
    }
  }
  /**
   * Finished items waiting to enter a POOL step (or a fork with such a step among its branches). Such a step
   * accepts when a person with the skill is free, and the person becomes free at ANOTHER step (or comes on
   * shift) — that station's own `notifyFree` does not wake this step, and the item used to get stuck forever.
   * The counter keeps the check free: while it is 0 there is nobody to wake (networks without such blocking stay bit-for-bit).
   */
  const poolWakeIds = new Set<string>();
  for (const p of pooledStations) {
    poolWakeIds.add(p.cfg.id);
    for (const f of forkWatchers.get(p.cfg.id) ?? []) poolWakeIds.add(f);
  }
  let poolWaitN = 0;
  /** item → the performer handling it (until it leaves the node) */
  const resOfEntity = new Map<number, ResourceRT>();
  /**
   * Whether the performer is free. Off shift means not free: "the person is at home"
   * and "the person is waiting for work" are different states, and confusing them
   * would invent capacity that does not exist.
   *
   * "Free" = the hands are not full. With k=1 this is exactly the previous
   * "not busy" condition; with k=5 a person takes a fifth job while handling four.
   */
  const isFree = (r: ResourceRT): boolean => (
    hasMultitask
      // the hands are occupied both by a job in progress and by a FINISHED one that nobody can take yet
      ? r.active.size + r.holding < r.k && r.available
      : r.station === null && r.available
  );
  /** the first free performer for the station (the fastest), otherwise undefined */
  const pickResource = (st: StationRT): ResourceRT | undefined => {
    const rank = skillRank.get(st.cfg.id);
    if (rank === undefined) return undefined;
    const wt = weightTable.size > 0 ? weightTable.get(st.cfg.id) : undefined;
    if (wt !== undefined) return pickWeighted(rank, wt);
    // "idle the longest" — the smaller `freedAt`; ties go by rank (the strict "<" keeps the first by rank)
    if (idleSt.size > 0 && idleSt.has(st.cfg.id)) {
      let best: ResourceRT | undefined;
      for (const r of rank) if (isFree(r) && (best === undefined || r.freedAt < best.freedAt)) best = r;
      return best;
    }
    for (const r of rank) if (isFree(r)) return r;
    return undefined;
  };
  /** `order` in sequence → weighted draw among the free with weight > 0 → a free one with weight 0 by rank */
  const pickWeighted = (rank: ResourceRT[], wt: { nFirst: number; w: number[]; u: number }): ResourceRT | undefined => {
    for (let i = 0; i < wt.nFirst; i++) if (isFree(rank[i]!)) return rank[i];
    let tot = 0;
    for (let i = wt.nFirst; i < rank.length; i++) if (wt.w[i]! > 0 && isFree(rank[i]!)) tot += wt.w[i]!;
    if (tot > 0) {
      let x = wt.u * tot;
      let last: ResourceRT | undefined;
      for (let i = wt.nFirst; i < rank.length; i++) {
        if (!(wt.w[i]! > 0) || !isFree(rank[i]!)) continue;
        last = rank[i];
        x -= wt.w[i]!;
        if (x < 0) return last;
      }
      return last; // rounding: u·Σ lands exactly on the right edge
    }
    for (let i = wt.nFirst; i < rank.length; i++) if (isFree(rank[i]!)) return rank[i];
    return undefined;
  };
  const freeSkilled = (st: StationRT): number => {
    const rank = skillRank.get(st.cfg.id);
    if (rank === undefined) return 0;
    let n = 0;
    for (const r of rank) if (isFree(r)) n++;
    return n;
  };
  /** `freeSkilled(st) > 0` with an early exit — pumpPool does not need the count itself. */
  const anyFreeSkilled = (st: StationRT): boolean => {
    const rank = skillRank.get(st.cfg.id);
    if (rank === undefined) return false;
    for (const r of rank) if (isFree(r)) return true;
    return false;
  };
  /** Number of queue entries (live and dead) — without the side effects of headLive. */
  const queuedCount = (st: StationRT): number => {
    if (!hasClasses) return st.queue.length;
    let n = 0;
    for (const q of st.qcls) n += q.length;
    return n;
  };

  /**
   * The time of the source's NEXT arrival after `from`.
   * Returns `Infinity` if there will be no more arrivals (the schedule has ended).
   */
  const rawNextArrival = (s: SourceCfg, from: number): number => {
    const spec = s.interarrival;
    if (spec.kind === 'nspp') {
      return nextArrivalTime(spec.profile, from, sourceRng.get(s.id)!, sourceThinRng.get(s.id)!);
    }
    return from + sample(spec, sourceRng.get(s.id)!);
  };
  /**
   * No arrivals during closed time — stream points that fall inside are discarded (for a Poisson stream this is
   * exactly λ = 0 on the interval). The remaining points are the same as without a calendar: the RNG is drawn in
   * the same order. We do not iterate past the horizon (a long closure under a large λ must not hang).
   */
  const nextArrival = calClosed === undefined ? rawNextArrival : (s: SourceCfg, from: number): number => {
    let t = rawNextArrival(s, from);
    while (Number.isFinite(t) && t <= horizon && isClosed(calClosed, t)) t = rawNextArrival(s, t);
    return t;
  };

  const entities = new Map<number, Entity>();
  let nextEntityId = 1;
  let totalInSystem = 0;
  let totalInSystemInt = 0;

  /** Live synchronization groups. A group is removed once all k branches are resolved. */
  const groups = new Map<number, SyncGroup>();
  let nextGroupId = 1;
  let branchesCreated = 0;
  let abortedParents = 0;
  let orphanBranches = 0;
  let lateBranches = 0;

  let departures = 0;
  const leadTimes: number[] = [];
  /** Path tags in order of first appearance in the config, and the lead times of departed items carrying each */
  const tagNames: string[] = [];
  for (const n of net.nodes) {
    if (!('out' in n) || !Array.isArray(n.out)) continue;
    for (const e of n.out) if (e.tag !== undefined && !tagNames.includes(e.tag)) tagNames.push(e.tag);
  }
  const leadTag = new Map<string, number[]>(tagNames.map((t) => [t, []]));
  /** Lead time by class index (only with telemetry.leadByClass) */
  const leadCls: number[][] = [];
  /** Departed items by "class × tags" combination (only with telemetry.departedMix) */
  const mixDep = new Map<string, { cls: string | null; tags: string[]; n: number; leadSum: number }>();
  let dropped = 0;
  /** Left the queue without being served. NOT the same as `dropped` (refusal on entry) */
  let abandoned = 0;
  let arrivals = 0;
  const retry: RetryMetrics = {
    attempts: 0,
    succeeded: 0,
    successByAttempt: [],
    exhausted: 0,
    rejected: 0,
    backoffTime: 0,
  };
  const inWindow = (): boolean => now >= warmup && now <= horizon;

  const heap = new EventHeap();
  let seq = 0;
  let now = 0;
  let lastInt = 0;

  const schedule = (ev: Omit<SimEvent, 'seq'>): void => {
    heap.push({ ...ev, seq: seq++ });
  };

  /* ── Telemetry. Observation only — not a single RNG call ── */
  const telemetryOn = run.telemetry !== undefined;
  const waitCauseOn = telemetryOn && run.telemetry!.waitCause === true;
  const leadClsOn = telemetryOn && run.telemetry!.leadByClass === true;
  const mixOn = telemetryOn && run.telemetry!.departedMix === true;
  const evLogOn = telemetryOn && run.telemetry!.eventLog === true;
  const evLog: NonNullable<RunResult['eventLog']> = [];
  const evLeft: NonNullable<RunResult['eventLogLeft']> = [];
  /** visit in progress: item → time of arrival at the current station and time work started */
  const evArr = new Map<number, number>();
  const evStart = new Map<number, number>();
  /** The station where a visit is open (for visits not finished by the end of the window) */
  const evNode = new Map<number, string>();
  const bucketLen = run.telemetry?.bucket ?? 0;
  /**
   * Breakdowns. The flags are computed ONCE and guard every extra observation
   * pass — a network without breakdowns executes exactly the same code as before
   * breakdowns existed, so its fingerprints cannot shift.
   */
  const clsSplit = telemetryOn && run.telemetry!.byClass === true;
  const resSplit = telemetryOn && run.telemetry!.byResource === true;
  /** number of classes in the breakdown (0 when the breakdown is off) */
  const nCls = clsSplit ? classOrder.length : 0;
  /** number of performers in the breakdown (0 when the breakdown is off) */
  const nRes = resSplit ? pool.length : 0;
  if (clsSplit && !hasClasses) {
    /*
     * jidoka: a series silently returned WITHOUT the breakdown is the worst outcome.
     * The user asked for a split, did not get it and was never told; this very defect
     * was caught before (a degenerate bucket silently switched telemetry off).
     */
    throw new Error(
      'simulate: telemetry.byClass запрошен, но в сети нет классов заявок — '
      + 'разбивать ряд не на что (классы задаются в SourceCfg.classes)',
    );
  }
  if (resSplit && !poolOn) {
    throw new Error(
      'simulate: telemetry.byResource запрошен, но в сети нет пула исполнителей — '
      + 'разбивать ряд не на кого (пул задаётся в NetworkCfg.resources)',
    );
  }
  if (clsSplit || resSplit) {
    for (const st of stationList) {
      if (clsSplit) {
        st.bQueueIntCls = new Array<number>(nCls).fill(0);
        st.bBusyIntCls = new Array<number>(nCls).fill(0);
        st.bArrCls = new Array<number>(nCls).fill(0);
        st.bDepCls = new Array<number>(nCls).fill(0);
        st.qDeadCls = new Array<number>(nCls).fill(0);
        st.svcNCls = new Array<number>(nCls).fill(0);
      }
      if (resSplit) st.bResInt = new Array<number>(nRes).fill(0);
    }
  }
  if (telemetryOn) {
    // a degenerate bucket used to switch telemetry off silently — a series was
    // requested, not delivered, and nobody was told
    if (!(Number.isFinite(bucketLen) && bucketLen > 0)) {
      throw new Error(`simulate: telemetry.bucket должен быть конечным числом > 0, получено ${bucketLen}`);
    }
    // with a bucket smaller than the machine resolution of time, `bucketStart + bucketLen`
    // equals `bucketStart`, the cursor does not move and the slicing loop spins FOREVER —
    // synchronously, so no testTimeout can interrupt it
    if (warmup + bucketLen === warmup || horizon - bucketLen === horizon) {
      throw new Error(`simulate: telemetry.bucket=${bucketLen} меньше разрешения времени на окне [${warmup}, ${horizon}]`);
    }
    /**
     * The WEIGHT of a point, not a count of one. The per-class split adds 4
     * numbers per class (queue, servers, arrivals, departures), the per-person
     * split adds 1 per person. Counting plain "number of points" would let a
     * series that weighs tens of times more slip under the limit: 8 classes and
     * 20 people are 53 numbers per point instead of one.
     */
    const perPoint = 1 + 4 * nCls + nRes;
    const points =
      ((horizon - warmup) / bucketLen)
      * Math.max(1, net.nodes.filter((n) => n.kind === 'station').length)
      * perPoint;
    if (points > SERIES_POINT_BUDGET) {
      throw new Error(
        `simulate: telemetry.bucket=${bucketLen} даёт ~${Math.round(points)} значений ряда `
        + `(${perPoint} на точку; потолок ${SERIES_POINT_BUDGET}); увеличь bucket или выключи разрезы`,
      );
    }
  }
  const series: SeriesPoint[] = [];
  let bucketStart = warmup;

  /** Close the bucket [bucketStart, end): average the integrals and reset the accumulators. */
  const closeBucket = (end: number): void => {
    const dt = end - bucketStart;
    if (dt > 0) {
      for (const st of stationList) {
        series.push({
          t: bucketStart,
          dt,
          node: st.cfg.id,
          qLen: st.bQueueInt / dt,
          busy: st.bBusyInt / dt,
          blocked: st.bBlockedInt / dt,
          arrivals: st.bArrivals,
          departures: st.bDepartures,
          ...(hasVarCap ? { servers: st.bCapInt / dt } : {}),
          // splits are conditional keys, exactly like `servers`
          ...(clsSplit
            ? {
              qLenByClass: st.bQueueIntCls.map((v) => v / dt),
              busyByClass: st.bBusyIntCls.map((v) => v / dt),
              arrivalsByClass: [...st.bArrCls],
              departuresByClass: [...st.bDepCls],
            }
            : {}),
          /**
           * The per-person split exists only for a POOLED station. A station with
           * its own servers has no pool people at all, and an array of zeros next
           * to a non-zero `busy` would read as "nobody did the work" and would
           * break the invariant `Σ busyByResource = busy + blocked`. The absence
           * of the field is the honest answer "this quantity is undefined here".
           */
          ...(resSplit && st.pooled ? { busyByResource: st.bResInt.map((v) => v / dt) } : {}),
        });
      }
    }
    for (const st of stationList) {
      st.bQueueInt = 0;
      st.bBusyInt = 0;
      st.bCapInt = 0;
      st.bBlockedInt = 0;
      st.bArrivals = 0;
      st.bDepartures = 0;
      if (clsSplit) {
        st.bQueueIntCls.fill(0);
        st.bBusyIntCls.fill(0);
        st.bArrCls.fill(0);
        st.bDepCls.fill(0);
      }
      if (resSplit) st.bResInt.fill(0);
    }
    bucketStart = end;
  };

  /**
   * Station state for the cause of waiting. Station with own servers: 0 servers on
   * shift — "off shift"; some servers hold finished work and together with the busy
   * ones they use up all servers — "blocked"; all servers busy — "busy"; otherwise —
   * "other". Pooled station: nobody with the skill is on shift — "off shift"; all such
   * people are busy (here or at other stations) — "busy"; otherwise — "other" (a free
   * person has not picked the work up).
   */
  const waitState = (st: StationRT): 'off' | 'busy' | 'blocked' | 'other' | 'asset' => {
    if (st.pooled) {
      const people = skillRank.get(st.cfg.id) ?? [];
      const onShift = people.filter((r) => r.available);
      if (onShift.length === 0) return 'off';
      // "busy" means no free hands (`isFree`: under multitasking not all hands need be taken)
      if (onShift.every((r) => !isFree(r))) return 'busy';
      // the person is free but the set is incomplete — waiting for a shared asset
      return st.needs !== undefined && assetsFreeN(st) <= 0 ? 'asset' : 'other';
    }
    if (st.servers === 0) return 'off';
    if (st.blocked.length > 0 && st.busy + st.blocked.length >= st.servers) return 'blocked';
    if (st.busy >= st.servers) return 'busy';
    return st.needs !== undefined && assetsFreeN(st) <= 0 ? 'asset' : 'other';
  };

  const advanceIntegrals = (to: number): void => {
    const a = Math.max(lastInt, warmup);
    const b = Math.min(to, horizon);
    const dt = b - a;
    if (dt > 0) {
      // The MAIN accounting — exactly as before telemetry existed, in one piece and in the
      // same order: slicing the interval by buckets changes the summation order, and the
      // aggregates drift in the last float bits. The "bitwise equal" test caught that.
      for (const st of activeSt) {
        /*
         * For an idle station all three increments are exactly +0 (0·dt with a
         * finite dt > 0), and x + 0 === x to the bit: skipping changes nothing but
         * the cost (on 202 nodes most stations are empty at any moment). An empty
         * station drops out of the active set until the next startService/enqueue/blocking.
         */
        const ql = qLive(st);
        if (st.busy === 0 && ql === 0 && st.blocked.length === 0) { activeSt.delete(st); continue; }
        st.busyInt += st.busy * dt;
        // `qLive`, not `queue.length`: in networks without patience qDead ≡ 0, and this
        // is exactly the same arithmetic in the same order (bit-for-bit regression)
        st.queueInt += ql * dt;
        st.blockedInt += st.blocked.length * dt;
      }
      // ∫c(t)dt — in a SEPARATE pass and only with schedules, so that the earlier
      // accounting runs in the same order and the aggregates do not drift in bits
      if (hasVarCap) for (const st of stationList) st.capacityInt += st.servers * dt;
      // busy time of PEOPLE — in a separate pass and only with a pool, so that the
      // earlier accounting runs in the same order (otherwise the aggregates drift in bits)
      if (poolOn) for (const r of pool) if (r.station !== null) r.busyInt += dt;
      /**
       * "How many tasks in hand" and "share of time with several tasks" — in a
       * separate pass and only with multitasking. The second number mirrors the
       * one MEASURED from an event log: here it is MODELLED, and comparing the
       * two shows whether the model resembles the live department.
       */
      if (hasMultitask) {
        for (const r of pool) {
          const n = r.active.size;
          if (n > 0) {
            r.activeInt += n * dt;
            if (n > 1) r.multiInt += dt;
          }
          if (n + r.holding > r.activeMax) r.activeMax = n + r.holding;
          /**
           * Person-time of HOLDING. While the person is also working, their time
           * is already counted as work; only idling "with finished work in
           * hand" deserves a separate contribution. Counting holding per item
           * (`blocked.length`) would attribute four person-times to one person
           * with four finished tasks — measured: poolLoad 1.110 for a SINGLE
           * performer who was busy 0.806 of the time.
           */
          if (n === 0 && r.holding > 0) {
            const share = dt / r.holding;
            for (const [sid, cnt] of r.holdingBy) {
              const st = stations.get(sid);
              if (st !== undefined) st.holdInt += share * cnt;
            }
          }
        }
      }
      // ∫availability is accumulated ONLY with shifts: without them the denominator is
      // exactly the window, and accumulating it as a sum would shift the last bits of
      // personal utilization.
      // On-call duty is not a shift. The utilization denominator includes time on shift and
      // time when the on-call person WORKS on a call; idle on-call time does not count
      // (otherwise utilization would be diluted by nights "on the phone")
      if (hasResourceShifts) for (const r of pool) if (r.available && (!r.callNow || r.station !== null)) r.availInt += dt;
      // usage and availability of shared assets — in a separate pass and only when they exist
      if (hasAssets) {
        for (const a of assets) {
          a.usedInt += a.used * dt;
          a.unitsInt += a.units * dt;
          if (!a.up) a.downInt += dt;
          if (a.maint) a.maintInt += dt;
        }
      }
      // how long a rule was on and how many items waited for admission —
      // in a separate pass and only with rules
      if (hasRules) {
        for (const r of rules) {
          if (r.active) r.activeInt += dt;
          const t = r.cfg.then;
          if (t.kind === 'staff') r.paidInt += ((r.active ? t.add : 0) + r.drain) * dt;
        }
        for (const h of holdOf.values()) if (h.queue.length > 0) h.heldInt += h.queue.length * dt;
      }
      // causes of waiting — in a SEPARATE pass and only under the flag: the earlier
      // accounting runs in the same order, the aggregates do not shift by a single bit
      if (waitCauseOn) {
        for (const st of activeSt) {
          const ql = qLive(st);
          if (ql === 0) continue;
          if (ownerTable.has(st.cfg.id)) {
            /* Under "wait for one's own performer" EVERY item has its own cause: its owner
               is off shift, busy or (rarely, at the instant of dispatch) free. The state of the
               station as a whole ("someone is free") showed "other" where the owner was simply absent. */
            st.queue.forEach((e) => {
              if (e.dead === true) return;
              const r = ownerOf.get(e.id)!;
              if (!r.available) st.wcOff += dt;
              else if (!isFree(r)) st.wcBusy += dt;
              else st.wcOther += dt;
            });
            continue;
          }
          const why = waitState(st);
          if (why === 'off') st.wcOff += ql * dt;
          else if (why === 'busy') st.wcBusy += ql * dt;
          else if (why === 'blocked') st.wcBlocked += ql * dt;
          else if (why === 'asset') st.wcAsset += ql * dt;
          else st.wcOther += ql * dt;
        }
      }
      totalInSystemInt += totalInSystem * dt;
      // WIP of join barriers. In a separate pass AFTER the earlier accounting — with an empty
      // joinList the loop never runs, and the arithmetic of existing networks is the same to the bit
      for (const j of joinList) {
        j.waitingInt += j.waiting * dt;
        j.pendingOutInt += j.pendingOut.length * dt;
      }
    }
    if (telemetryOn) {
      // OBSERVATION — a separate pass with its own slicing: a series point must be the
      // average over its bucket, but this computation does not affect the aggregates at all
      let cur = a;
      while (cur < b) {
        const edge = Math.min(b, bucketStart + bucketLen);
        const bdt = edge - cur;
        if (bdt > 0) {
          for (const st of activeSt) {
            // an empty station — all increments are +0 (see the main accounting)
            const ql = qLive(st);
            if (st.busy === 0 && ql === 0 && st.blocked.length === 0) continue;
            st.bQueueInt += ql * bdt;
            st.bBusyInt += st.busy * bdt;
            st.bBlockedInt += st.blocked.length * bdt;
          }
          // capacity within the bucket — in a separate pass and only with a schedule
          if (hasVarCap) for (const st of stationList) st.bCapInt += st.servers * bdt;
          /**
           * The per-class split — in a SEPARATE pass after the common one. The
           * same law as for telemetry and schedules: the main accounting is
           * computed exactly as before and in one piece, observation lives with
           * its own slicing. Otherwise the summation order shifts the aggregates
           * in the last bits — the blocking test "bitwise equal aggregates" has
           * already failed on this.
           */
          if (clsSplit) {
            for (const st of activeSt) {
              // no service and no live queue — all per-class increments are +0
              if (st.busy === 0 && qLive(st) === 0) continue;
              for (let k = 0; k < nCls; k++) {
                st.bQueueIntCls[k]! += (st.qcls[k]!.length - st.qDeadCls[k]!) * bdt;
                st.bBusyIntCls[k]! += st.svcNCls[k]! * bdt;
              }
            }
          }
          /**
           * The per-person split — also in a separate pass. What is counted is the
           * node's TASKS in the person's hands: both those being worked on and
           * the finished ones that the next node does not accept (a person
           * holding a folder at a closed door is not free — a pool invariant).
           */
          if (resSplit) {
            for (const r of pool) {
              if (hasMultitask) {
                for (const a of r.active.values()) a.st.bResInt[r.idx]! += bdt;
                for (const [sid, cnt] of r.holdingBy) {
                  const hst = stations.get(sid);
                  if (hst !== undefined) hst.bResInt[r.idx]! += cnt * bdt;
                }
              } else if (r.station !== null) {
                const rst = stations.get(r.station);
                if (rst !== undefined) rst.bResInt[r.idx]! += bdt;
              }
            }
          }
        }
        cur = edge;
        // exactly at the horizon the bucket is NOT closed: events at time horizon
        // are processed after advanceIntegrals and must land in the last bucket,
        // otherwise they vanished from the series — with c=5 that is 5 lost completions
        if (edge >= bucketStart + bucketLen && edge < horizon) closeBucket(edge);
      }
    }
    lastInt = to;
  };

  /**
   * `max(0, …)`. When a shift shrinks, started work is FINISHED, so there may be
   * MORE busy servers than remain on shift, and the difference goes negative.
   * Without the clamp a negative "free" would break both capacity-based
   * admission and the dispatch-from-queue loop.
   */
  const freeOwn = (st: StationRT): number => (
    st.pooled
      /**
       * A pooled station has no servers of its own — "free" means "how many
       * people who can work here are free RIGHT NOW". Subtracting `busy` and
       * `blocked` is unnecessary and WRONG: occupancy is already expressed by
       * the performer's own state, and subtracting it a second time would
       * count one person twice and under-supply the station's capacity.
       */
      ? freeSkilled(st)
      : Math.max(0, st.servers - st.busy - st.blocked.length)
  );
  /** free units of the tightest asset in the set (may be ≤ 0 when a schedule shrinks) */
  const assetsFreeN = (st: StationRT): number => {
    let n = Infinity;
    for (const a of st.needs!) { const f = a.units - a.used; if (f < n) n = f; }
    return n;
  };
  /**
   * How many items the node can START right now — performers and, with an asset set, the tightest asset.
   * Without shared assets this is the very function `freeOwn` (not a wrapper): the hot path pays nothing.
   */
  const freeServers: (st: StationRT) => number = hasAssets
    ? (st) => {
      const n = freeOwn(st);
      if (st.needs === undefined || n <= 0) return n;
      const f = assetsFreeN(st);
      return f < n ? Math.max(0, f) : n;
    }
    : freeOwn;
  /** Seize the asset set — atomically, after the `freeServers > 0` check (otherwise an invariant is broken — fail loudly) */
  const captureAssets = (st: StationRT, id: number): void => {
    for (const a of st.needs!) {
      if (a.used >= a.units) {
        throw new Error(`simulate: станция «${st.cfg.id}» начала работу без свободного места «${a.cfg.id}» (занято ${a.used} из ${a.units})`);
      }
    }
    for (const a of st.needs!) {
      a.used++;
      if (a.used > a.usedMax) a.usedMax = a.used;
      a.holders.add(id);
    }
  };
  /** The set is released all at once — at the same moment as the performer (the item has left the node) */
  const releaseAssets = (st: StationRT, id: number): void => {
    for (const a of st.needs!) {
      if (st.keep !== undefined && st.keep.has(a)) continue; // kept on a path span: the item carries it along
      if (a.holders.delete(id)) a.used--;
    }
  };
  /** Whether the item gives up asset `a` when leaving `u` (the step's set minus the kept ones) — the "+1" in hand-off checks */
  const gives = (u: StationRT, a: AssetRT): boolean => u.needs !== undefined && u.needs.includes(a) && (u.keep === undefined || !u.keep.has(a));
  /** Assets that are held over a path span (some step has `keep`); empty — no span holding in the network */
  const spanAssets: AssetRT[] = [];
  for (const st of stationList) for (const a of st.keep ?? []) if (!spanAssets.includes(a)) spanAssets.push(a);
  const spanOn = spanAssets.length > 0;
  /**
   * An item gave up a span-held unit — waiting items are served NOT by a nested call (the release happens in the
   * middle of the item's departure) but by an event at the same instant: the event queue finishes the current
   * event first, then dispatches.
   */
  const freeSpanUnit = (a: AssetRT, id: number): void => {
    if (!a.holders.delete(id)) return;
    a.used--;
    schedule({ time: now, kind: 'asset_free', nodeId: a.cfg.id });
  };
  /** The item leaves the system (or a branch reaches its join) — it gives up everything it held */
  const dropSpan = (id: number): void => {
    for (const a of spanAssets) freeSpanUnit(a, id);
  };
  /**
   * Whether the target would accept the item if the source GIVES UP its set. "Consultation → procedure in the
   * same room": the item holds the room and the next step waits for exactly that room — without this check both
   * would stall when the target's buffer is full.
   */
  const assetsFreeAfter = (target: StationRT, from: StationRT): number => {
    let n = Infinity;
    for (const a of target.needs!) {
      const f = a.units - a.used + (gives(from, a) ? 1 : 0); // a span-kept asset is not released: it stays with the item
      if (f < n) n = f;
    }
    return n;
  };
  /**
   * A POOLED target counts too. `target.pooled` used to yield false, and the network "own server → pooled step,
   * shared room, buffer 0" deadlocked (measured: 0 departures in 5000 h; "own → own" and "pool → pool" on the same
   * network — 2476). "Free" for a pool is a free person with the skill (`freeOwn`).
   * "Wait for one's own performer" does not get here: with a finite buffer it is rejected by config validation.
   */
  const wouldAcceptAfterAssetRelease = (targetId: string, from: StationRT): boolean => {
    const target = stations.get(targetId);
    if (target === undefined || target.needs === undefined) return false;
    return freeOwn(target) > 0 && assetsFreeAfter(target, from) > 0;
  };
  /**
   * At a target with its OWN servers, to which the item brings the set being released, others are already waiting
   * in the queue. The set goes to the target's OLDEST waiting item (its head starts service), and the arriving item
   * queues behind it — a buffer slot has just been freed. Previously the arriving item took the server past the
   * queue (measured: 10 overtakes in 3000 h, up to starvation). A free server and set at the target after the
   * release are guaranteed by `wouldAcceptAfterAssetRelease` (otherwise `captureAssets` fails loudly). A pooled
   * target does not come here: there the item always goes into the queue, and the pool's shared FIFO hands the
   * work to the oldest one by itself.
   */
  const startHeadForHandoff = (target: StationRT): void => {
    if (target.pooled || headLive(target) === undefined) return;
    const e = (hasClasses ? shiftByPriority(target) : target.queue.shift())!;
    leaveQueue(target, e);
    recordWait(target, now - e.enq, e.cls);
    startService(target, e.id, now);
  };

  /**
   * LIVE queue length. Items that abandoned stay in the array, marked, but take
   * neither a buffer slot nor a place in Lq — otherwise a system that customers
   * have left would still be counted as full.
   */
  const qLive = (st: StationRT): number => {
    if (!hasClasses) return st.queue.length - st.qDead;
    let n = 0;
    for (const q of st.qcls) n += q.length;
    return n - st.qDead;
  };

  /**
   * Class index of a queue entry. The fallback is the LAST class, exactly the
   * same as in `enqueue` (`entry.cls ?? qcls.length - 1`): the counter of
   * abandoned entries must be decremented on the same shelf the entry was put
   * on, otherwise the class's live queue goes negative while ghosts linger at
   * its neighbour.
   */
  const clsOfEntry = (e: QEntry): number => e.cls ?? nCls - 1;

  /**
   * Under which class the item is accounted on the server. Reading `entities`
   * at completion time is not allowed — the entity may already be deleted by
   * then (cut off by `maxVisits`), and the decrement would hit a wrong class.
   */
  const clsAt = (st: StationRT, id: number): number =>
    st.svcClsOf.get(id) ?? entities.get(id)?.cls ?? nCls - 1;

  /**
   * Take the most important waiting item from the queue.
   * FIFO WITHIN a class, priority BETWEEN classes — the classic non-preemptive
   * discipline of Cobham. Abandoned entries are removed here as well.
   */
  const shiftByPriority = (st: StationRT): QEntry | undefined => {
    if (sharedLevels) return pickShelf(st)?.shift();
    for (const q of st.qcls) {
      for (;;) {
        const e = q.shift();
        if (e === undefined) break;
        if (e.dead === true) {
          st.qDead--;
          if (clsSplit) st.qDeadCls[clsOfEntry(e)]!--;
          continue;
        }
        return e;
      }
    }
    return undefined;
  };

  /**
   * The shelf whose head goes next: the first (most important) level with a live
   * item, and within the level — the head that arrived EARLIER (enqueue number `seq`);
   * under "oldest first" — the earliest born, ties by `seq`. Dead heads (abandoned)
   * are removed here as well. The shelf number within a level decides nothing.
   */
  const pickShelf = (st: StationRT): Fifo<QEntry> | undefined => {
    const oldest = st.cfg.order === 'oldest';
    for (const lv of levels) {
      let best: Fifo<QEntry> | undefined;
      let bBorn = 0;
      let bSeq = 0;
      for (const k of lv) {
        const q = st.qcls[k]!;
        let e = q.peek();
        while (e !== undefined && e.dead === true) {
          q.shift();
          st.qDead--;
          if (clsSplit) st.qDeadCls[clsOfEntry(e)]!--;
          e = q.peek();
        }
        if (e === undefined) continue;
        const born = oldest ? bornKey(e) : 0;
        const seq = e.seq ?? 0;
        if (best === undefined || born < bBorn || (born === bBorn && seq < bSeq)) {
          best = q;
          bBorn = born;
          bSeq = seq;
        }
      }
      if (best !== undefined) return best;
    }
    return undefined;
  };

  /** Whether there is anyone to serve at all (without removing). */
  const hasLive = (st: StationRT): boolean => {
    for (const q of st.qcls) {
      const e = q.peek();
      if (e !== undefined) return true;
    }
    return false;
  };

  const canAccept = (st: StationRT): boolean => freeServers(st) > 0 || qLive(st) < st.cap;

  const recordWait = (st: StationRT, w: number, cls?: number, id?: number): void => {
    if (now >= warmup && now <= horizon) {
      // remember the item's OWN row — on preemption the item returns to the queue,
      // and its idle time must be added to this row rather than create a second record
      if (hasPreemption && id !== undefined) {
        const ent = entities.get(id);
        if (ent !== undefined) {
          ent.wIdx = st.waits.length;
          ent.wIdxC = cls !== undefined ? st.waitsByClass[cls]!.length : undefined;
        }
      }
      st.waits.push(w);
      st.waitSum += w;
      st.served++;
      // the same wait, split by class — otherwise there is nothing to verify "whom to
      // let through first" against: the aggregate shows a weighted mean and is right
      // "on average", while on screen it reads as the wait of each class
      if (cls !== undefined) {
        st.waitsByClass[cls]!.push(w);
        st.servedByClass[cls]!++;
      }
    } else if (hasPreemption && id !== undefined) {
      // a start outside the window created no row — on resume there is NOWHERE to add to,
      // otherwise idle time from inside the window would go to another (earlier) item
      const ent = entities.get(id);
      if (ent !== undefined) {
        ent.wIdx = undefined;
        ent.wIdxC = undefined;
      }
    }
  };

  /**
   * An item goes to a server of a PREEMPTIVE station.
   *
   * A resumed one (`rem` is set) ADDS its idle time to the wait already recorded.
   * Otherwise the class's Wq would fall apart into two short pieces and `served`
   * would count one item twice — and "preemption reduced the wait" would be
   * bought by arithmetic rather than by the discipline.
   */
  const admitFromQueue = (st: StationRT, e: QEntry): void => {
    const ent = entities.get(e.id);
    if (ent?.rem === undefined) {
      recordWait(st, now - e.enq, e.cls, e.id);
      return;
    }
    const w = now - e.enq;
    if (w <= 0 || ent.wIdx === undefined) return;
    st.waits[ent.wIdx]! += w;
    st.waitSum += w;
    if (e.cls !== undefined && ent.wIdxC !== undefined) {
      st.waitsByClass[e.cls]![ent.wIdxC]! += w;
    }
  };

  /**
   * PREEMPT a less important item to free a server for class `cls`.
   *
   * The victim is the LEAST IMPORTANT of those in service; among equals by class —
   * the one started LATER: it has done less work, and returning it to the head of
   * its own queue preserves FIFO within the class (the one that started earlier
   * ends up ahead if it gets interrupted too).
   *
   * Returns `false` when there is nobody to interrupt — everyone in service is at
   * least as important. Then the item simply queues: preemption creates no capacity.
   */
  const preemptLower = (st: StationRT, cls: number, t: number): boolean => {
    let vid = -1;
    let vcls = -1;
    let vlvl = -1;
    let vat = Number.NEGATIVE_INFINITY;
    let va: { raw: number; pen: number } | undefined;
    /*
     * Importance is compared by LEVEL, not by shelf: classes of the same priority do
     * not interrupt each other, and among victims of one level the one started later
     * is interrupted, whichever shelf it belongs to. With distinct priorities level ≡ shelf.
     */
    const lvl = classLevel[cls]!;
    for (const [id, a] of st.inSvc) {
      const al = classLevel[a.cls]!;
      if (al <= lvl) continue;
      if (al > vlvl || (al === vlvl && (a.at > vat || (a.at === vat && id > vid)))) {
        vid = id;
        vcls = a.cls;
        vlvl = al;
        vat = a.at;
        va = a;
      }
    }
    if (vid < 0) return false;
    const ent = entities.get(vid);
    if (ent === undefined) {
      // invariant: a non-existent item cannot be in service
      throw new Error(`simulate: станция «${st.cfg.id}» держит на приборе исчезнувшую заявку ${vid}`);
    }
    /**
     * RESUME, not restart: the remainder = how much work is NOT yet done.
     * This is exactly why Kleinrock's conservation law in this form does not hold:
     * an interrupted item returns to the queue with LESS work than a full S_k.
     */
    if (st.preemptRepeat) {
      /*
       * RESTART — the WHOLE work sample returns to the queue, what was done is
       * discarded. The loss = the entire elapsed attempt minus its setup (already
       * accounted at the start of the attempt) — the sum over attempts gives exactly
       * the server time wasted, even if the interruption came in the middle of setup.
       */
      ent.rem = va!.raw;
      ent.redo = true;
      // subtract the setup only if it was added (the attempt started after warm-up; t ≤ horizon ⇒ vat ≤ horizon) — otherwise the contribution would be < 0
      if (t >= warmup && t <= horizon) st.preemptLost += (t - vat) - (vat >= warmup ? va!.pen : 0);
    } else ent.rem = Math.max(0, (ent.svcEnd ?? t) - t);
    ent.svcEnd = undefined;
    ent.sseq = (ent.sseq ?? 0) + 1; // the earlier service_end is invalidated
    st.inSvc.delete(vid);
    st.busy--;
    // the server is freed — decrement THE class it was recorded under
    if (clsSplit) {
      st.svcNCls[clsAt(st, vid)]!--;
      st.svcClsOf.delete(vid);
    }
    if (t >= warmup && t <= horizon) st.preemptions++;
    const back: QEntry = { id: vid, enq: t, cls: vcls };
    // ahead of its own LEVEL (as at the head of its shelf); under "oldest first" — by age
    if (sharedLevels) back.seq = st.cfg.order === 'oldest' ? ++qSeq : --qBackSeq;
    // under "oldest first" the preempted item is placed by age, not at the head
    if (st.cfg.order === 'oldest') {
      back.born = entities.get(vid)?.entry ?? t;
      st.qcls[vcls]!.insertBy(back, bornKey);
    } else st.qcls[vcls]!.unshift(back);
    activeSt.add(st);
    /**
     * An interrupted item is WAITING again — so it spends patience again.
     * Without this, preemption would become a way to cheat abandonment: the item
     * was thrown out of service, yet no abandonment timer is armed for it any more.
     */
    if (hasPatience) {
      st.qref.set(vid, back);
      armPatience(st, vid, t);
    }
    return true;
  };

  /**
   * Multitasking — charge the work done since the last recomputation.
   *
   * Processor sharing: n tasks in hand share the speed equally, so over time
   * dt each advances by dt/n. The charge must happen BEFORE any change to the
   * set of tasks — otherwise a new item would "receive" elapsed time that is
   * not its own, and a departing one would take its share away.
   */
  const advancePs = (r: ResourceRT, t: number): void => {
    const dt = t - r.lastPs;
    const n = r.active.size;
    if (dt > 0 && n > 0) {
      const share = dt / n;
      /**
       * The accounted share is clamped to the WINDOW exactly as
       * `advanceIntegrals` does: the interval [lastPs, t] may cross the end of
       * warm-up, and charging it in full by an "inside the window now" flag
       * would credit the station with work done before observation began.
       * Measured discrepancy with flag-based accounting: 6.2e-6 — small, but it
       * is an accounting error, not noise.
       */
      const inShare = Math.max(0, Math.min(t, horizon) - Math.max(r.lastPs, warmup)) / n;
      for (const a of r.active.values()) {
        a.remaining -= share;
        // person-time that went to THIS station specifically: the sum over stations
        // matches people's busy time, which `busy` cannot provide under PS
        if (inShare > 0) a.st.workInt += inShare;
      }
    }
    r.lastPs = t;
  };

  /**
   * Multitasking — reschedule a person's nearest completion.
   *
   * There is always ONE event — for the task with the least work remaining.
   * The other completions are reassigned when the set changes. The heap cannot
   * cancel events, so every scheduling has its own version (`psSeq`), and a
   * stale event is recognized by it — the same technique as the abandonment timer.
   */
  const reschedulePs = (r: ResourceRT): void => {
    const n = r.active.size;
    if (n === 0) return;
    let bestId = -1;
    let bestRem = Number.POSITIVE_INFINITY;
    for (const [id, a] of r.active) {
      // ties are broken by the SMALLER item id: Map iteration order depends on the
      // history of insertions, while the result of a run must depend on the physics only
      if (a.remaining < bestRem || (a.remaining === bestRem && id < bestId)) {
        bestRem = a.remaining;
        bestId = id;
      }
    }
    const a = r.active.get(bestId)!;
    r.psSeq++;
    schedule({
      time: now + Math.max(0, bestRem) * n,
      kind: 'service_end',
      nodeId: a.st.cfg.id,
      entityId: bestId,
      qseq: r.psSeq,
    });
  };

  /**
   * ARRIVAL BY APPOINTMENT: "lateness against the plan" = the moment the FIRST visit to the measuring step
   * starts/ends − T. It falls into the window by the moment of measurement (as lead time does by the moment of departure).
   */
  const apptMeasure = (st: StationRT, id: number, t: number, at: 'start' | 'end'): void => {
    const e = entities.get(id);
    if (e === undefined || e.apptK === undefined || e.apptDone === true) return;
    const g = apptGroups[e.apptK]!;
    if (g.at !== at || g.station !== st.cfg.id) return;
    e.apptDone = true;
    if (t >= warmup && t <= horizon) g.xs.push(t - e.plan!);
  };

  const startService = (st: StationRT, id: number, startedAt: number): void => {
    if (evLogOn && !evStart.has(id)) evStart.set(id, startedAt); // preempted and resumed — keep the first start
    if (apptOn) apptMeasure(st, id, startedAt, 'start');
    st.busy++;
    activeSt.add(st);
    if (st.needs !== undefined) captureAssets(st, id);
    /**
     * A class may have its OWN service distribution ("an incident takes longer
     * than a planned request"). The sample is drawn from the same station stream —
     * otherwise a network with classes and one without would differ not only in
     * discipline but in the very sequence of random numbers, and could not be
     * compared.
     */
    const cls = hasClasses ? entities.get(id)?.cls : undefined;
    /**
     * Servers per class. The counter is an INTEGER and changes exactly where
     * `st.busy` does (here, on preemption and on completion), so
     * `Σ svcNCls === busy` holds identically, not "approximately".
     */
    if (clsSplit) {
      const k = cls ?? nCls - 1;
      st.svcNCls[k]!++;
      st.svcClsOf.set(id, k);
    }
    // per-class time at this station ("class × station") overrides the class's time here
    const svc = cls !== undefined
      ? (classSvcAt[cls]?.get(st.cfg.id) ?? classOrder[cls]?.service ?? st.cfg.service)
      : st.cfg.service;
    /**
     * For a RESUMED item the work has already been drawn from the RNG — take the
     * remainder and do NOT sample again. A second sample would be (a) the
     * `preemptive-repeat` discipline under the name `resume` and (b) a shift of
     * the station's `service` stream, after which comparing a preemptive run with
     * a non-preemptive one would be impossible altogether.
     */
    const resumed = st.preempt ? entities.get(id)?.rem : undefined;
    const dur = resumed !== undefined ? resumed : sample(svc, st.serviceRng);
    /**
     * The sample is drawn BEFORE choosing the person and from THE SAME station
     * stream — the order of RNG calls does not change. The performer's speed
     * DIVIDES the already drawn duration: the shape of the spread belongs to the
     * work, the pace to the person. At speed 1 the division is an identity
     * (x/1 === x in IEEE-754), so a network with one dedicated performer runs
     * bit-for-bit like the earlier one with `servers: 1`.
     */
    // pace is taken at the start moment; for a resumed item the remainder already includes its pace (not multiplied twice)
    // restart (`redo`) — the work starts anew, pace at the new start moment
    let eff = (resumed === undefined || entities.get(id)?.redo === true) && st.cfg.servicePace !== undefined
      ? dur * paceAt(st.cfg.servicePace, startedAt) : dur;
    // setup for returning to the server — applied after the pace; without the field this branch does not run
    let pen = 0;
    if (resumed !== undefined && st.preemptSetup > 0) {
      pen = st.preemptSetup;
      eff += pen;
      if (startedAt >= warmup && startedAt <= horizon) st.preemptLost += pen;
    }
    if (st.pooled) {
      const owner = ownerOf.get(id);
      if (owner !== undefined) ownerOf.delete(id);
      const r = owner !== undefined ? (isFree(owner) ? owner : undefined) : pickResource(st);
      if (r === undefined) {
        // dispatcher invariant: service starts only after freeServers > 0.
        // A silent exit here would leave the item without a performer and "speed up" the system
        throw new Error(`simulate: станция «${st.cfg.id}» начала обслуживание без свободного исполнителя`);
      }
      // a person has been taken — draw the next weighted pick (only for a station in `weighted` mode)
      if (owner === undefined && weightTable.size > 0) {
        const wt = weightTable.get(st.cfg.id);
        if (wt !== undefined) wt.u = wt.rng();
      }
      r.station = st.cfg.id;
      resOfEntity.set(id, r);
      if (inWindow()) {
        if (r.lastStation !== null && r.lastStation !== st.cfg.id) r.switches++;
        r.served++;
        r.servedBy.set(st.cfg.id, (r.servedBy.get(st.cfg.id) ?? 0) + 1);
      }
      r.lastStation = st.cfg.id;
      // divide by the skill WHAT already includes the pace, but not the setup; without pace and setup
      // (eff === dur, pen === 0) the expression is the same to the bit: (dur − 0)/s + 0 === dur/s
      // A person's own time shape at the station REPLACES "station time ÷ skill"; the time-of-day pace multiplies it
      // as well (a pool has no preemption — `resumed` is always undefined here, there is no setup: pen === 0)
      const own = r.ownSvc !== undefined ? r.ownSvc.get(st.cfg.id) : undefined;
      if (own !== undefined) {
        const x = sample(own, r.ownRng!);
        eff = (st.cfg.servicePace !== undefined ? x * paceAt(st.cfg.servicePace, startedAt) : x) + pen;
      } else eff = (eff - pen) / skillOf(r.cfg.skills, st.cfg.id)! + pen;
      // on-call: the response delay is paid unless the person continues working back to back
      if (r.callRng !== undefined) {
        const step = stepAt(r.cfg.staffing!, startedAt);
        const continuing = r.onSite && r.freedAt === startedAt;
        if (step?.onCall !== undefined && !continuing) {
          const delay = sample(step.onCall, r.callRng);
          eff += delay;
          if (startedAt >= warmup && startedAt <= horizon) { r.calls++; r.callTime += delay; }
        }
        r.onSite = true;
      }
      if (hasMultitask) {
        /**
         * The pick-up cost is paid ONLY when the hands are already busy — for the
         * first task there is nothing to switch from. The penalty increases the
         * work of this item, i.e. it is paid by the one who came last, and through
         * PS it is spread over the others too: that is exactly how "taking one more
         * conversation" stops paying off.
         */
        if (r.active.size + r.holding > 0 && r.switchCost > 0) {
          eff += r.switchCost;
          // gated by the window — the same gate as the other accumulators;
          // flag-based accounting would count the pick-up costs of warm-up
          if (startedAt >= warmup && startedAt <= horizon) r.switchLost += r.switchCost;
        }
        advancePs(r, startedAt);
        r.active.set(id, { st, remaining: eff });
        reschedulePs(r);
        return;
      }
    }
    if (st.preempt) {
      /**
       * The completion is scheduled WITH A VERSION. The heap cannot delete events,
       * so preemption does not cancel the old `service_end` but invalidates it by
       * version — the same technique as the abandonment timer and PS.
       */
      const ent = entities.get(id);
      if (ent === undefined) {
        throw new Error(`simulate: станция «${st.cfg.id}» начала обслуживание исчезнувшей заявки ${id}`);
      }
      ent.rem = undefined;
      ent.redo = undefined;
      ent.svcEnd = startedAt + eff;
      ent.sseq = (ent.sseq ?? 0) + 1;
      st.inSvc.set(id, { cls: cls ?? st.qcls.length - 1, at: startedAt, raw: dur, pen });
      schedule({ time: startedAt + eff, kind: 'service_end', nodeId: st.cfg.id, entityId: id, qseq: ent.sseq });
      return;
    }
    if (st.fragile) {
      // completion with a version — a failure of an asset in the set may invalidate it
      const seq = ++fSeq;
      fState.set(id, { st, end: startedAt + eff, seq, rem: 0, frozen: 0 });
      schedule({ time: startedAt + eff, kind: 'service_end', nodeId: st.cfg.id, entityId: id, qseq: seq });
      return;
    }
    schedule({ time: startedAt + eff, kind: 'service_end', nodeId: st.cfg.id, entityId: id });
  };

  /**
   * The work has LEFT the node — the person is free. Called from `noteExit`,
   * i.e. at the same moment the departure is accounted: until the next node
   * accepts, the performer holds the finished work and is not counted as idle.
   */
  const releaseResource = (id: number, from: StationRT): void => {
    const r = resOfEntity.get(id);
    if (r === undefined) return;
    resOfEntity.delete(id);
    if (hasMultitask) {
      /**
       * ONE task leaves, the others stay. The work must be charged before the
       * set changes (otherwise the remaining ones get the share of the departed),
       * and afterwards — rescheduled: their speed has just increased.
       *
       * ⚠ HONEST ABOUT COVERAGE: after the holding fix this call became
       * DEFENSIVE — the mutation "remove it" passes bit for bit. The reason: on
       * the normal path the work has already been charged by the completion
       * handler at the same instant, and on the unblocking path the task leaves
       * `holding`, where the set of tasks being worked on does not change at all.
       * It is kept as insurance for future release paths; claiming "the mutation
       * fails" would be false — the uncovered spot is named.
       */
      advancePs(r, now);
      if (!r.active.delete(id) && r.holding > 0) {
        // the task was held FINISHED (exit blocking) — the hands are freed now.
        // The caller knows the station: decrementing "whichever counter comes first"
        // is not allowed, or the holding person-time would go to the wrong node
        r.holding--;
        const n = r.holdingBy.get(from.cfg.id) ?? 0;
        if (n <= 1) r.holdingBy.delete(from.cfg.id);
        else r.holdingBy.set(from.cfg.id, n - 1);
      }
      if (r.active.size === 0 && r.holding === 0) {
        r.station = null;
        // multitasking of a pool NEIGHBOUR enables this branch for everyone — without
        // the "became free" mark an on-call person paid the response delay on every item in a row
        r.freedAt = now;
      }
      reschedulePs(r);
      return;
    }
    r.station = null;
    r.freedAt = now; // became free at this instant; taking new work at the same instant means continuing on site
  };

  /**
   * Whether the target would accept the item IF the person holding it became
   * free right now.
   *
   * Without this the pool deadlocked. The scenario: A → B, B has no buffer
   * (`inputCap: 0`), there are two people and they are shared. Both finished
   * work at A, both hold finished work and are therefore busy; B accepts only
   * with a free person — and there are none and NEVER will be. Measured: TH
   * 0.6969 with dedicated servers versus 0.0000 with the pool, 0 departures for
   * 6970 arrivals, and not a single diagnosis on screen (ρ = NaN "shared pool",
   * poolLoad = 0 reads as "the station is idle").
   *
   * This is an artifact of the model, not physics: in real life a person who
   * finished a stage and can do the next one simply continues the work. That
   * is exactly what is checked here — "the target is pooled, and THIS person
   * has a skill for it". When there is no skill or the target has its own
   * servers, the blocking stays real: there one really has to wait.
   */
  const wouldAcceptAfterRelease = (targetId: string, id: number, from: StationRT): boolean => {
    const r = resOfEntity.get(id);
    if (r === undefined) return false;
    const fk = forks.get(targetId);
    if (fk !== undefined) return forkAcceptsAfterRelease(fk, r); // the target is a fork
    const target = stations.get(targetId);
    if (target === undefined || !target.pooled) return false;
    if (!r.available || skillOf(r.cfg.skills, targetId) === undefined) return false;
    /**
     * The buffer is always respected: a person is not all the target needs. If the target's room is taken (by
     * another step), the freed person cannot start, and the item would enter the queue beyond `inputCap`
     * (measured: up to 18 waiting with buffer 0). In real life that does not create space: the item stays in the
     * hands of whoever did the work (blocking) until the room is freed — then `releaseOldestPoolBlocked` lets it in.
     * The source's own set (the same room) is given up together with the item — so it is counted as free.
     */
    if (target.needs !== undefined && assetsFreeAfter(target, from) <= 0) return false;
    // the freed person THEMSELVES becomes a free server of the target, and a free
    // server is a sufficient condition for admission (`canAccept`), even with a zero buffer
    return true;
  };

  /**
   * Recompute the rules and, if something was released, admit those waiting.
   *
   * Hysteresis: switch on at `above`, release at `below`. Between the thresholds
   * the state does NOT change — otherwise a rule would chatter on every item and
   * the counter "how many times it fired" would become meaningless.
   *
   * There is no randomness here: both the condition and the release order are
   * deterministic, so bit-for-bit reproducibility of earlier runs cannot suffer.
   */
  /**
   * An item ENTERS the system.
   *
   * Factored out of the arrival handler because entry is not always
   * "immediate": an item held back by the rope enters later, when the rule
   * releases.
   *
   * `arrivedAt` is the moment of ARRIVAL, not of entry: the item's lifetime is
   * counted from it. Otherwise waiting outside the system would vanish from lead
   * time, and "the rope improved lead time" would be bought by a hidden queue.
   *
   * ⚠ ASSUMPTION, stated explicitly: patience is NOT spent while the item is
   * held back. The rope controls the release of WORK, not the retention of a
   * customer; if it is the customer that must be held, that is a different
   * mechanism (an input buffer).
   */
  /** class of a source's new item (index into `classOrder`); `undefined` — the source has no classes */
  function drawClass(src: SourceCfg): number | undefined {
    const mine = hasClasses ? classCumBySrc.get(src.id) : undefined;
    if (mine !== undefined) {
      // the class is drawn from its OWN RNG stream — the order of other draws does not shift
      const u = classRngBySrc.get(src.id)!();
      let k = mine.cum.length - 1;
      for (let i = 0; i < mine.cum.length; i++) {
        if (u < mine.cum[i]!) {
          k = i;
          break;
        }
      }
      /**
       * The index is GLOBAL. Storing the ordinal within the source here would
       * bring back exactly the corruption the multi-source ban existed for: the
       * second class of source "B" would land on the shelf of the second class of
       * source "A".
       */
      return mine.idx[k]!;
    }
    return undefined;
  }

  /**
   * `pre` — an item BY APPOINTMENT: its class was already drawn when the plan was announced (the shift
   * depends on the class), and the plan T and the metric group travel with it.
   */
  function admitEntity(src: SourceCfg, arrivedAt: number, pre?: ApptPending): void {
    const id = nextEntityId++;
    const ent: Entity = { entry: arrivedAt, visits: 0 };
    if (pre === undefined) {
      const c = drawClass(src);
      if (c !== undefined) ent.cls = c;
    } else {
      if (pre.cls !== undefined) ent.cls = pre.cls;
      if (pre.k !== undefined) {
        ent.plan = pre.plan;
        ent.apptK = pre.k;
        if (inWindow()) apptGroups[pre.k]!.arrived++;
      }
    }
    if (src.patience !== undefined) {
      ent.patience = sample(src.patience, sourcePatienceRng.get(src.id)!);
      ent.waited = 0;
    }
    entities.set(id, ent);
    totalInSystem++;
    if (inWindow()) arrivals++;
    // a source may also lead into a fork (split right at the entry)
    // and into a delay node (transit) — "the order left immediately", with no processing at the entry.
    // Without this line the item was silently discarded into `dropped`: the network ran, but
    // the flow was zero, and the symptom looked like "transit does not work at all"
    const routeOk = stations.has(src.route) || forks.has(src.route) || transits.has(src.route);
    if (routeOk && canAcceptNode(src.route)) {
      deliverAccepted(src.route, id, now);
    } else {
      // the source hits a full buffer — in an open network the first node is ∞, so we do not get here
      totalInSystem--;
      entities.delete(id);
      // a fork refusing a source — for the "will never split" detector (a mark only, changes no decisions)
      if (forks.has(src.route) && !forkRefusedAt.has(src.route)) forkRefusedAt.set(src.route, now);
      // this used to be counted WITHOUT the window gate, and warm-up losses leaked
      // into the window metric — with warmup=1000/horizon=8000 that is 12.5% extra
      // time. dlqCount was always counted within the window, dropped was not
      if (inWindow()) {
        dropped++;
        /*
         * The same refusal — but with the NAME OF THE NODE that did not accept. "No room"
         * used to live in one global counter, and the per-node picture of losses was
         * incomplete: because of that the per-node loss export gave a loss percentage
         * for NOBODY (a zero instead of an empty value reads there as "no losses" and is
         * painted green).
         *
         * A capacity refusal drops an item ONLY here: inside the network a full node
         * does not discard but BLOCKS upstream (`canAcceptNode` on edges leads to
         * blocking, not to `dropped`). So the per-station counter covers all losses of
         * this kind — but only those where the refusing node IS A STATION: fork and
         * transit have no metrics of their own, their refusal stays in `dropped` only.
         * The consumer must treat the difference "dropped − Σ refusedIn" as unattributed.
         */
        // a capacity refusal — the node's own counter
        const refusedTr = transits.get(src.route);
        if (refusedTr !== undefined) refusedTr.refusedIn++;
        const refused = stations.get(src.route);
        if (refused !== undefined) refused.refusedIn++;
      }
    }
  }

  /** The observed value of a rule: a station's queue length or the total WIP. */
  const ruleValue = (w: TriggerWhen): number => (
    w.kind === 'wip' ? totalInSystem : qLive(stations.get(w.station)!)
  );

  /** The reaction has come — the rule switches on (the rope pulls / people come to the step). */
  const engage = (r: RuleRT): void => {
    r.active = true;
    if (inWindow()) r.fired++;
    const t = r.cfg.then;
    if (t.kind === 'staff') {
      const st = stations.get(t.station)!;
      // people of this rule who have not left yet go back to work — new ones are called only beyond them
      const back = Math.min(r.drain, t.add);
      r.drain -= back;
      st.drain -= back;
      st.boost += t.add;
      st.servers += t.add - back;
      pump(st);
    }
  };

  /** Released people leave as soon as they are free; busy ones — as their work ends (from `pump`). */
  const drainIdle = (st: StationRT): void => {
    let k = Math.min(st.drain, freeOwn(st));
    if (k <= 0) return;
    st.servers -= k;
    st.drain -= k;
    for (const r of rules) {
      if (k === 0) break;
      const t = r.cfg.then;
      if (t.kind !== 'staff' || t.station !== st.cfg.id || r.drain === 0) continue;
      const d = Math.min(r.drain, k);
      r.drain -= d;
      k -= d;
    }
  };

  const evaluateRules = (): void => {
    const freed = new Set<string>();
    for (const r of rules) {
      const w = r.cfg.when;
      const value = ruleValue(w);
      const below = w.below ?? w.above;
      if (!r.active && !r.pending && value > w.above) {
        const d = r.cfg.delay ?? 0;
        if (d > 0) {
          // the alarm is raised, the reaction comes after the delay (unless the alarm is cleared earlier)
          r.pending = true;
          r.token++;
          schedule({ time: now + d, kind: 'rule_engage', nodeId: r.cfg.id, qseq: r.token });
        } else {
          engage(r);
        }
      } else if (r.pending && value <= below) {
        // it cleared up by itself while the reaction was pending — there will be no reaction
        r.pending = false;
        if (inWindow()) r.cancelled++;
        // held items stopped at the ceiling by this alarm are released — otherwise they would wait forever
        if (r.cfg.then.kind === 'hold') freed.add(r.cfg.then.source);
      } else if (r.active && value <= below) {
        r.active = false;
        const t = r.cfg.then;
        if (t.kind === 'hold') {
          freed.add(t.source);
        } else {
          // people leave the step: the free ones at once, the busy ones after finishing (their time counts in capacity and in pay)
          const st = stations.get(t.station)!;
          st.boost -= t.add;
          r.drain += t.add;
          st.drain += t.add;
          drainIdle(st);
        }
      }
    }
    /**
     * The held queue is drained PER SOURCE and only when ALL rules have released it.
     * Previously one rule decided for itself, and the queue might never drain.
     */
    for (const sid of freed) {
      if ((holdersOf.get(sid) ?? []).some((x) => x.active)) continue;
      releaseHeld(sid);
    }
  };

  /**
   * Release held items. A rule has released — so the system is ready to accept;
   * they enter one at a time, in the order they were held (FIFO: whoever arrived
   * earlier enters earlier).
   */
  function releaseHeld(sourceId: string): void {
    const hold = holdOf.get(sourceId);
    if (hold === undefined) return;
    while (hold.queue.length > 0) {
      /**
       * 🔴 The condition is re-evaluated BEFORE EVERY admission — otherwise the
       * rope, once released, dumps everyone accumulated into the system at once,
       * and the WIP ceiling does not hold (measured: with a WIP threshold of 4 the
       * system mean came out at 5.04, above the ceiling itself).
       *
       * ⚠ HONEST ABOUT THE LIMIT: for a rule watching the queue of a station that
       * is NOT the entry one, an admission does not change the observed value
       * INSTANTLY — the item still has to travel to the bottleneck. So on such
       * rules this guard never fires, and the ceiling holds with a transport
       * delay. This is a property of the DBR rope itself, not an oversight: it
       * reacts to the state of the constraint, not to the fact of release.
       */
      let blocked = false;
      for (const r of holdersOf.get(sourceId) ?? []) {
        if (ruleValue(r.cfg.when) > r.cfg.when.above) {
          // the release of held items ALWAYS stops at the ceiling (a rule with a delay used to be skipped,
          // and the queue was dumped in full — 1723 in the system with a ceiling of 4)
          blocked = true;
          if ((r.cfg.delay ?? 0) > 0) {
            // the rule starts holding NEW items after the delay — an alarm, not an instant switch-on
            if (!r.pending && !r.active) {
              r.pending = true;
              r.token++;
              schedule({ time: now + r.cfg.delay!, kind: 'rule_engage', nodeId: r.cfg.id, qseq: r.token });
            }
          } else {
            r.active = true;
          }
        }
      }
      if (blocked) break;
      const h = hold.queue.shift()!;
      // waiting outside the system is clamped to the window, like the other accumulators
      const from = Math.max(h.since, warmup);
      const to = Math.min(now, horizon);
      if (to > from) hold.heldTime += to - from;
      // lifetime is counted from ARRIVAL: waiting outside the system must not vanish
      // from lead time, otherwise the rope "improves" it with a hidden queue
      admitEntity(hold.src, h.since, h.pre);
    }
  }

  /** Head of the queue, skipping abandoned entries (dead ones are removed here as well). */
  const headLive = (st: StationRT): QEntry | undefined => {
    /**
     * 🔴 With classes the queue lives in `qcls`, while this path used to read the
     * old `queue` — a pooled station accumulated items that `pumpPool` did not
     * see, and the system stalled SILENTLY: measured — 15 986 arrived, 0
     * departed, ρ = 0, Lq = 8723, without a single exception. All of multitasking
     * was affected too, because it requires a pool.
     */
    // with shared levels the head is the same one `shiftByPriority` would take (FIFO of the level)
    if (sharedLevels) return pickShelf(st)?.peek();
    const queues = hasClasses ? st.qcls : [st.queue];
    for (const q of queues) {
      for (;;) {
        const e = q.peek();
        if (e === undefined) break;
        if (e.dead === true) {
          q.shift();
          st.qDead--;
          if (clsSplit) st.qDeadCls[clsOfEntry(e)]!--;
          continue;
        }
        return e;
      }
    }
    return undefined;
  };

  /**
   * The entity has ACTUALLY left the node: the mark used to be set at the end of
   * service, and an entity blocked at the exit was counted as departed while still
   * occupying a server. In the flow chart this broke the equality "departures of i = arrivals of i+1".
   */
  const noteExit = (st: StationRT, id: number): void => {
    if (telemetryOn && inWindow()) st.bDepartures++;
    if (clsSplit) {
      // the DEPARTURE class is taken from the service record, not from `entities`:
      // on this path the entity may already be deleted (`maxVisits`)
      if (inWindow()) st.bDepCls[clsAt(st, id)]!++;
      st.svcClsOf.delete(id);
    }
    if (st.pooled) releaseResource(id, st);
    if (st.needs !== undefined) releaseAssets(st, id);
    // the step that ends a span — give up what is held (what the item does not hold is untouched)
    if (st.release !== undefined) for (const a of st.release) freeSpanUnit(a, id);
  };

  /**
   * A pooled station that was handed an item BEYOND its buffer — the "will accept after release" branches
   * (`wouldAcceptAfterRelease`; `wouldAcceptAfterAssetRelease`). Admission there is honest only if what
   * was released (a person / a room) goes to that very station. The pool's global FIFO used to give it to
   * a neighbour's older item — and the arriving item stayed in the queue beyond `inputCap` (measured: up
   * to 11 waiting with buffer 0). Lives from being set in `deposit` until the end of the same `pumpPool`.
   */
  let capGuard: StationRT | undefined;
  /**
   * Whether station `g` remains able to start work if `pumpPool` now starts an item at `x` (index `xIdx`
   * is for "wait for one's own performer"). Also `true` when `g` cannot start even now: nothing to protect.
   * Inside `pumpPool` resources are only consumed, so a one-step look-ahead is enough: if starting `x`
   * leaves `g` a chance, the FIFO order is not touched — the result is the same to the bit.
   */
  const keepsStart = (g: StationRT, x: StationRT, xIdx: number): boolean => {
    // "wait for one's own performer" with a finite buffer is rejected by config validation — it does not get here
    if (ownerTable.has(g.cfg.id) || !anyFreeSkilled(g)) return true;
    if (g.needs !== undefined && assetsFreeN(g) <= 0) return true;
    if (headLive(g) === undefined) return true; // the same order of checks as in the `pumpPool` scan
    // rooms: `x` takes one unit of each asset in its set
    if (g.needs !== undefined) {
      for (const a of g.needs) {
        if (a.units - a.used - (x.needs !== undefined && x.needs.includes(a) ? 1 : 0) <= 0) return false;
      }
    }
    // the person `x` would take (the same choice as in `startService`)
    const taken = xIdx >= 0 ? ownerOf.get(x.queue.at(xIdx).id) : pickResource(x);
    // the "stays free" condition is inlined in the loop, with no closure per call (hot path of `poolTakesNow`)
    for (const r of skillRank.get(g.cfg.id)!) {
      if (isFree(r) && (r !== taken || (hasMultitask && r.available && r.active.size + r.holding + 1 < r.k))) return true;
    }
    return false;
  };

  const deposit = (st: StationRT, id: number, t: number): void => {
    if (evLogOn) { evArr.set(id, t); evNode.set(id, st.cfg.id); }
    if (telemetryOn && inWindow()) st.bArrivals++;
    if (waitCauseOn && inWindow()) {
      st.wcArr++;
      // under "wait for one's own performer" — whether ITS owner is off shift (computed below, after the draw)
      if (!ownerTable.has(st.cfg.id) && waitState(st) === 'off') st.wcArrOff++;
    }
    /**
     * At a pooled station an item ALWAYS goes through the queue, even if a
     * person is free. It used to start right here and thereby overtook those
     * already waiting: measured on a tandem with one shared person — Wq = 6.56
     * at the first stage and EXACTLY 0 at the second; 8020 items never waited,
     * because the person handed work to themselves past the other queue. The
     * discipline was declared as global FIFO but in fact worked as downstream
     * priority.
     *
     * `pumpPool` immediately gives a person to the OLDEST item — if that is this
     * very item, the wait comes out zero honestly, not by right of entry.
     */
    const cls = hasClasses ? entities.get(id)?.cls : undefined;
    // per-class arrival — the same window gate as for `bArrivals`
    if (clsSplit && inWindow()) st.bArrCls[cls ?? nCls - 1]!++;
    if (st.pooled) {
      const own = ownerTable.get(st.cfg.id);
      if (own !== undefined) {
        // the owner is drawn on EVERY visit (a rework loop means a new draw)
        const u = own.rng();
        let k = own.cum.findIndex((c) => u < c);
        if (k < 0) k = own.res.length - 1;
        ownerOf.set(id, own.res[k]!);
        if (waitCauseOn && inWindow() && !own.res[k]!.available) st.wcArrOff++;
      }
      const entry: QEntry = { id, enq: t, ...(cls !== undefined ? { cls } : {}), ...(wakeSince !== undefined ? { wake: wakeSince } : {}) };
      wakeSince = undefined;
      enqueue(st, entry);
      if (hasPatience) st.qref.set(id, entry);
      // The item was accepted by handover (a performer/asset being released) beyond the buffer — `pumpPool` must
      // start work here before it gives the freed capacity to someone who would then deprive this station of its start
      if (st.cap !== Number.POSITIVE_INFINITY && qLive(st) > st.cap) capGuard = st;
      pumpPool();
      /**
       * 🔴 The abandonment timer is armed ONLY for an item that ACTUALLY STAYED
       * WAITING. A pooled station used to arm it BEFORE `pumpPool`, i.e. for
       * every item — including one that a performer took into service at the
       * same instant. The event became dead but did not leave the heap: it still
       * surfaced and CUT the integrals at a different point than in the same
       * network on dedicated servers. The invariant "pool ≡ servers bit-for-bit"
       * then held only by rounding LUCK — measured: on a window of 20 000
       * (seed 20260731) it did not hold (ρ 0.5361029055611723 versus …26).
       *
       * The comparison is by entry IDENTITY, not by presence of the id: the item
       * may have gone into service and come back to this same queue through a
       * loop — then `qref` already holds a DIFFERENT entry, and that one must be
       * armed, not this one.
       */
      if (hasPatience && st.qref.get(id) === entry) armPatience(st, id, t);
      return;
    }
    if (freeServers(st) > 0) {
      recordWait(st, 0, cls, id);
      startService(st, id, t);
    } else if (st.preempt && cls !== undefined && preemptLower(st, cls, t)) {
      /**
       * There were no free servers — a server has been FREED by preemption, and
       * the important item enters service without waiting. This is the only
       * point where preemption can be needed: an item standing in the queue
       * needs no overtaking — `pump` takes the most important one first anyway,
       * so a less important one could not have started service before it.
       */
      recordWait(st, 0, cls, id);
      startService(st, id, t);
    } else {
      const entry: QEntry = { id, enq: t, ...(cls !== undefined ? { cls } : {}) };
      enqueue(st, entry);
      if (hasPatience) {
        st.qref.set(id, entry);
        armPatience(st, id, t);
      }
    }
  };

  /** Put the entry into its queue — by class, if classes exist. */
  const enqueue = (st: StationRT, entry: QEntry): void => {
    // enqueue sequence number — arrival order across shelves of the same level
    if (sharedLevels) entry.seq = ++qSeq;
    if (st.cfg.order === 'oldest') {
      // "oldest first" — by the moment of arrival into the system (a fork branch counts as its parent)
      entry.born = entities.get(entry.id)?.entry ?? now;
      if (hasClasses) st.qcls[entry.cls ?? st.qcls.length - 1]!.insertBy(entry, bornKey);
      else st.queue.insertBy(entry, bornKey);
    } else if (entry.wake !== undefined) {
      /**
       * One shared queue ordered by waiting time: an item coming out of blocking has been waiting since `wake`,
       * not since the moment of entry — and it takes its place within the step by that moment rather than at the
       * tail: otherwise the performer who admitted it as the longest-waiting work would take a head that arrived
       * later. The queue key is `wake ?? enq`; a pool step's queue is already ordered by it (the others enter
       * with `enq = now`).
       */
      if (hasClasses) st.qcls[entry.cls ?? st.qcls.length - 1]!.insertBy(entry, waitKey);
      else st.queue.insertBy(entry, waitKey);
    } else if (hasClasses) st.qcls[entry.cls ?? st.qcls.length - 1]!.push(entry);
    else st.queue.push(entry);
    activeSt.add(st);
  };

  /**
   * Arm the abandonment timer if the item has a waiting budget.
   * Remaining budget = patience − time already waited: a customer who spent
   * half of their patience at the first step will leave twice as fast at the
   * second.
   */
  const armPatience = (st: StationRT, id: number, t: number): void => {
    const ent = entities.get(id);
    if (!ent) return;
    if (st.patRng !== undefined) {
      // the step's own patience — a new sample per visit; the shared budget is not spent here
      ent.qseq = (ent.qseq ?? 0) + 1;
      schedule({ time: t + sample(st.cfg.patience!, st.patRng), kind: 'abandon', nodeId: st.cfg.id, entityId: id, qseq: ent.qseq });
      return;
    }
    if (ent.patience === undefined) return;
    const left = ent.patience - (ent.waited ?? 0);
    ent.qseq = (ent.qseq ?? 0) + 1;
    // budget already exhausted — abandon at the same instant rather than a "negative wait"
    schedule({ time: t + Math.max(0, left), kind: 'abandon', nodeId: st.cfg.id, entityId: id, qseq: ent.qseq });
  };

  /**
   * START OF FORCED WAITING OUTSIDE A QUEUE.
   *
   * Two states where an item waits against its will and which originally cost
   * it not a second of patience:
   *   • BLOCKING at a node's exit — the next node does not accept (`inputCap`);
   *   • the BACKOFF PAUSE before a retry.
   *
   * Patience is a waiting budget for the item's lifetime, not "time spent in a
   * data structure named queue". While these two states were free, abandonment
   * was understated exactly where the system is at its worst: in blocking and
   * on retries.
   */
  const beginHold = (id: number): void => {
    const ent = entities.get(id);
    if (ent?.patience !== undefined) ent.holdSince = now;
  };

  /**
   * CHARGE the forced waiting to the budget.
   *
   * Called at the moment of leaving the blocking/pause, BEFORE entering the
   * next queue: otherwise the abandonment timer at the new node would be armed
   * from an untouched budget and the patience already burnt would vanish
   * without a trace.
   */
  const endHold = (id: number): void => {
    const ent = entities.get(id);
    if (ent === undefined || ent.patience === undefined || ent.holdSince === undefined) return;
    ent.waited = (ent.waited ?? 0) + Math.max(0, now - ent.holdSince);
    ent.holdSince = undefined;
  };

  /** The item got served — the time waited goes to its counter, the timer is invalidated. */
  const leaveQueue = (st: StationRT, e: QEntry): void => {
    if (!hasPatience) return; // without patience nobody needs the waiting bookkeeping
    st.qref.delete(e.id);
    const ent = entities.get(e.id);
    if (ent && st.patRng !== undefined) {
      ent.qseq = (ent.qseq ?? 0) + 1; // waiting at a step with its own patience does not spend the budget
    } else if (ent && ent.patience !== undefined) {
      ent.waited = (ent.waited ?? 0) + (now - e.enq);
      ent.qseq = (ent.qseq ?? 0) + 1; // the old abandon event will no longer match
    }
  };

  /**
   * Global dispatch of free performers.
   *
   * The rule is the OLDEST waiting item among all stations the free performer
   * has a skill for. Serving "one's own" station first would be simpler in
   * code, but it creates starvation: a line of work whose performer frees up
   * less often would never be served, and the bottleneck verdict would depend
   * on the order of nodes in the configuration rather than on the physics.
   *
   * Ties on enqueue time are broken by station declaration order — there is no
   * randomness here, so the run is reproducible bit-for-bit.
   */
  /**
   * "As in real life": whether pool step `p` can take into service RIGHT NOW an item waiting for entry at its
   * source without violating the buffer: a skilled performer is free, the asset set is available, the queue
   * is not above `inputCap` (the admitted item is the longest-waiting one, it is the one that starts, so the
   * queue stays as it was) and the start-protection guard (`capGuard`) does not lose its start. "Wait for
   * one's own performer" with a finite buffer is forbidden, so it never blocks here.
   */
  const poolTakesNow = (p: StationRT): boolean => (
    !ownerTable.has(p.cfg.id) && anyFreeSkilled(p) && (p.needs === undefined || assetsFreeN(p) > 0)
    && qLive(p) <= p.cap
    && (capGuard === undefined || (capGuard !== p && keepsStart(capGuard, p, -1)))
  );
  /**
   * ONE shared pool queue ordered by waiting time. A finished item waiting to enter a pool step (at a source
   * station, a join barrier, a transit) is the same kind of work waiting for a performer as an item in a
   * queue: a freed performer takes the LONGEST-WAITING of them all, by the moment its blocking began, and not
   * "after all queues" (the earlier behaviour — with a shift and a shared performer the agent starved:
   * bot.served 400 out of 5176). An item waiting longer than `limit` (the head of the best queue) is admitted
   * — one per call:
   *  1) the step can start it now (`poolTakesNow`) — a free performer and asset;
   *  2) the performer itself holds it finished (the target's buffer is full, the target's asset was busy), and
   *     the asset is now free — the performer lets the item go and becomes the target's server itself
   *     (`wouldAcceptAfterRelease`). Without this path the ban on placing beyond the buffer would leave the
   *     holder standing forever;
   *  3) the same for an asset (`wouldAcceptAfterAssetRelease`): the item sits finished in the source's asset,
   *     a performer has become free at the target — it goes to that step in its own asset. This used to be
   *     checked only at the instant of completion, and an item that missed it then stood forever (measured:
   *     9 stuck items in 3000 h, station A kept losing a server).
   * Ties on time — station declaration order, then joins, then transits (as in `tryRelease`); there is no
   * randomness. While nobody is waiting (`poolWaitN` = 0) — not a single operation: networks without
   * blocking at the entry to a pool step stay bit-for-bit as before.
   */
  /**
   * Performance (×4.4 slowdown measured on 40 own stations → 10 pool steps, 16 people): `poolTakesNow` is a
   * pure function of state, and the state does not change within one `releaseOldestPoolBlocked` call — the
   * answer for a target is computed once (a generation stamp instead of a Map per call). Decisions are
   * bit-for-bit the same: the same traversal order, the same answers.
   */
  const takesIdx = new Map<StationRT, number>();
  pooledStations.forEach((p, k) => takesIdx.set(p, k));
  const takesGen = new Int32Array(pooledStations.length);
  const takesVal = new Uint8Array(pooledStations.length);
  let takesStamp = 0;
  const poolTakesNowMemo = (p: StationRT): boolean => {
    const k = takesIdx.get(p)!;
    if (takesGen[k] === takesStamp) return takesVal[k] === 1;
    const v = poolTakesNow(p);
    takesGen[k] = takesStamp;
    takesVal[k] = v ? 1 : 0;
    return v;
  };
  // a per-call closure cost a function creation on each of ~550k calls (under tsx/vitest also `__name`)
  const pooledTarget = (next: string): StationRT | undefined => {
    const p = stations.get(next);
    return p !== undefined && p.pooled ? p : undefined;
  };
  const releaseOldestPoolBlocked = (limit: number): boolean => {
    if (poolWaitN === 0) return false;
    /*
     * Without a free on-shift performer (`isFree`) neither `poolTakesNow` (needs a free skilled one) nor the
     * asset path (`freeOwn` of the target > 0) can pass — only the path "the holder itself goes to the pool
     * step" remains (and only without the start-protection guard). Then joins, transits and non-pool stations
     * need not be examined — their answer is known to be "no".
     */
    let anyFree = false;
    for (const r of pool) if (isFree(r)) { anyFree = true; break; }
    if (!anyFree && capGuard !== undefined) return false;
    takesStamp = takesStamp === 0x7fffffff ? 1 : takesStamp + 1;
    if (takesStamp === 1) takesGen.fill(0);
    let best = limit;
    let kind = 0; // 1 — at a station (a free performer or the holder itself), 3 — at a join, 4 — at a transit
    let bu: StationRT | undefined;
    let bi = -1;
    let bj: JoinRT | undefined;
    let bt: TransitRT | undefined;
    const target = pooledTarget;
    for (const u of stationList) {
      if (!anyFree && !u.pooled) continue;
      for (let i = 0; i < u.blocked.length; i++) {
        const b = u.blocked[i]!;
        if (b.since === undefined) continue;
        // A station's blocked entries are in order of insertion (push at the end, `since` = the insertion instant,
        // removal by splice/shift), so `since` is non-decreasing along the array: if the first is not older than
        // the best — the rest are only younger
        if (b.since >= best) break;
        const p = target(b.next);
        if (p === undefined) continue;
        if ((anyFree && poolTakesNowMemo(p)) || (capGuard === undefined && !canAcceptNode(b.next) && (
          (u.pooled && wouldAcceptAfterRelease(b.next, b.id, u))
          || (anyFree && u.needs !== undefined && wouldAcceptAfterAssetRelease(b.next, u))))) {
          best = b.since;
          kind = 1;
          bu = u;
          bi = i;
          break; // within a station blocked entries go by time — the rest are only younger
        }
      }
    }
    if (anyFree) {
      for (const j of joinList) {
        const h = j.pendingOut[0];
        if (h === undefined || h.since === undefined || h.since >= best) continue;
        const p = target(h.next);
        if (p !== undefined && poolTakesNowMemo(p)) { best = h.since; kind = 3; bj = j; }
      }
      for (const tr of transitList) {
        const h = tr.pendingOut[0];
        if (h === undefined || h.since === undefined || h.since >= best) continue;
        const p = target(h.next);
        if (p !== undefined && poolTakesNowMemo(p)) { best = h.since; kind = 4; bt = tr; }
      }
    }
    if (kind === 0) return false;
    const cg = capGuard;
    // admission — the same steps as in `tryRelease`; `wakeSince` places the item into the step's queue by the start of its waiting
    if (kind === 1) {
      const b = bu!.blocked.splice(bi, 1)[0]!;
      poolWaitN--;
      if (hasPatience) endHold(b.id);
      noteExit(bu!, b.id);
      wakeSince = b.since;
      deliverAccepted(b.next, b.id, now);
      wakeSince = undefined;
      pump(bu!);
    } else if (kind === 3) {
      const h = bj!.pendingOut.shift()!;
      poolWaitN--;
      wakeSince = h.since;
      deliverAccepted(h.next, h.id, now);
      wakeSince = undefined;
    } else {
      accrueTransit(bt!);
      const h = bt!.pendingOut.shift()!;
      poolWaitN--;
      wakeSince = h.since;
      deliverAccepted(h.next, h.id, now);
      wakeSince = undefined;
      if (bt!.cfg.capacity !== undefined) notifyFree(bt!.cfg.id);
    }
    // nested dispatch resets the start-protection guard — restore it for the outer station still accepted beyond its buffer
    capGuard = cg !== undefined && qLive(cg) > cg.cap ? cg : undefined;
    return true;
  };

  const pumpPool = (): void => {
    const touched: StationRT[] = [];
    for (;;) {
      let bestSt: StationRT | undefined;
      let bestEnq = Infinity;
      let bestIdx = -1; // index in the queue of a "wait for one's own performer" station
      for (const st of pooledStations) {
        /*
         * Performance (measured: pumpPool + freeSkilled = 52 % of the run on 202 nodes): first
         * the cheap "queue is empty" — for an empty queue headLive would return undefined and
         * clean nothing up; then "is anyone free" with early exit instead of counting.
         * Decisions are bit-for-bit the same — only the cost of the check changes.
         */
        if (queuedCount(st) === 0) continue;
        if (splitOnly !== undefined && !splitOnly.has(st)) continue; // a fork split is in progress — only its branches
        if (!anyFreeSkilled(st)) continue;
        if (st.needs !== undefined && assetsFreeN(st) <= 0) continue; // the asset set is not available
        if (ownerTable.has(st.cfg.id)) {
          // the earliest LIVE item whose owner is free; someone else being free does not help it
          headLive(st); // drop abandoned items from the head — otherwise they would pile up forever
          const i = st.queue.findIdx((x) => x.dead !== true && isFree(ownerOf.get(x.id)!));
          if (i >= 0) {
            const e = st.queue.at(i);
            const k = e.wake ?? e.enq; // an item admitted by "wake the pool" — since the start of its blocking
            if (k < bestEnq) { bestEnq = k; bestSt = st; bestIdx = i; }
          }
          continue;
        }
        const e = headLive(st);
        if (e === undefined) continue;
        const k = e.wake ?? e.enq; // an item admitted by "wake the pool" — since the start of its blocking
        if (k < bestEnq) {
          bestEnq = k;
          bestSt = st;
          bestIdx = -1;
        }
      }
      // an item waiting to enter a pool step longer than the head of the best queue goes first (shared FIFO)
      if (poolWaitN > 0 && splitOnly === undefined && releaseOldestPoolBlocked(bestEnq)) continue;
      if (bestSt === undefined) break;
      // Starting a neighbour's older item would take away the last chance to start from the station accepted beyond
      // its buffer — that station goes first (its head: FIFO within the station is preserved), the newcomer takes the freed slot
      if (capGuard !== undefined && bestSt !== capGuard && !keepsStart(capGuard, bestSt, bestIdx)) {
        bestSt = capGuard;
        bestIdx = -1;
      }
      /**
       * With classes the item is taken BY PRIORITY from `qcls`, not from the
       * old `queue` — otherwise the pool would not see the queue at all and the
       * system would stall for good.
       */
      const e = (bestIdx >= 0 ? bestSt.queue.takeAt(bestIdx) : hasClasses ? shiftByPriority(bestSt) : bestSt.queue.shift())!;
      if (e === undefined) break;
      leaveQueue(bestSt, e);
      recordWait(bestSt, now - e.enq, e.cls);
      startService(bestSt, e.id, now);
      if (!touched.includes(bestSt)) touched.push(bestSt);
      if (bestSt === capGuard && qLive(bestSt) <= bestSt.cap) capGuard = undefined;
    }
    capGuard = undefined; // the guard lasts for one dispatch; nested ones (via notifyFree) set their own
    // a buffer slot has been freed — blocked upstream nodes may enter (during a fork split — after it)
    if (splitOnly !== undefined) return;
    for (const st of touched) notifyFree(st.cfg.id);
  };

  /**
   * Dispatch within a component of shared assets. A freed asset goes to the OLDEST waiting item among
   * the steps that need it and have a free performer (by the moment of enqueueing at its own step;
   * ties — station declaration order). Giving it to "its own" step first would starve the neighbour:
   * while the first has a queue, the second would never be served.
   * A single-station component is exactly the former `pump` loop (the same order of removals and records).
   * A component of pool stations only uses the shared `pumpPool` (its global FIFO already sees the asset
   * set). In a MIXED component, pool stations (except "wait for one's own performer") are compared with
   * the rest in the same loop — otherwise an asset freed by a dedicated server would go to dedicated-server
   * stations ahead of older pool items.
   */
  const pumpGroup = (g: AssetGroup): void => {
    for (const s of g.own) if (s.drain > 0) drainIdle(s);
    for (;;) {
      let best: StationRT | undefined;
      let bestEnq = Infinity;
      for (const s of g.mixed) {
        if (queuedCount(s) === 0 || freeServers(s) <= 0) continue;
        const e = headLive(s);
        const k = e === undefined ? Infinity : e.wake ?? e.enq; // since the start of blocking (see pumpPool)
        if (k < bestEnq) { bestEnq = k; best = s; }
      }
      // a freed asset goes to the longest-waiting work, including an item waiting to enter a pool step of the group
      if (poolWaitN > 0 && g.pooled && releaseOldestPoolBlocked(bestEnq)) continue;
      if (best === undefined) break;
      const e = hasClasses ? shiftByPriority(best) : best.queue.shift();
      if (e === undefined) break;
      leaveQueue(best, e);
      recordWait(best, now - e.enq, e.cls);
      startService(best, e.id, now);
    }
    if (g.pooled) pumpPool();
    for (const s of g.members) notifyFree(s.cfg.id);
    if (g.pooled) wakePoolBlocked(undefined, g);
    // "finish the queue" overtime also applies within an asset group: the queue has been cleared, overtime servers leave
    for (const s of g.members) if (s.overtime > 0) releaseOvertime(s);
  };

  /**
   * A pool performer became free or came on shift — AFTER the regular dispatch (`pumpPool`, the shared FIFO of
   * queues, as before) admit finished items into the pool steps that can now accept. A step's `notifyFree` is
   * called only from its own `pump` and from the dispatch of its queue; a performer freed at ANOTHER step (or
   * coming on shift) did not wake it — and the item stood there with a free performer (with an agent —
   * forever). The order "longest-waiting first" is already kept by `pumpPool` (`releaseOldestPoolBlocked`);
   * what remains here is: a fork with a pool step in its branches, and entry into a free buffer slot. The step
   * whose `pump` is running now (and its group) is woken the usual way. While nobody is waiting
   * (`poolWaitN` = 0) — not a single operation.
   */
  const wakePoolBlocked = (skip?: StationRT, skipGroup?: AssetGroup): void => {
    if (poolWaitN === 0) return;
    for (const p of pooledStations) {
      if (poolWaitN === 0) return;
      if (p === skip || (skipGroup !== undefined && p.group === skipGroup)) continue;
      notifyFree(p.cfg.id);
    }
  };

  /**
   * A performer is back on shift while holding a FINISHED item that could not be handed over to a pool step
   * (they finished it after the end of the shift — `wouldAcceptAfterRelease` does not hand over off shift).
   * Now the handover is the same as on completion within a shift: the performer lets the item go and it
   * enters the step (into the shared FIFO — since the start of its blocking). Without this the holder stayed
   * "not free" the next day too — the step stalled forever. The whole blocked list of the step is searched,
   * not only its head: ahead of it there may be someone else's item (an agent's) waiting for exactly these hands.
   */
  const wakeHeld = (r: ResourceRT): void => {
    if (poolWaitN === 0) return;
    for (const u of pooledStations) {
      for (;;) {
        const i = u.blocked.findIndex((b) => b.since !== undefined && resOfEntity.get(b.id) === r);
        if (i < 0) break;
        const head = u.blocked[i]!;
        if (canAcceptNode(head.next) || !wouldAcceptAfterRelease(head.next, head.id, u)) break;
        u.blocked.splice(i, 1);
        poolWaitN--;
        if (hasPatience) endHold(head.id);
        noteExit(u, head.id);
        wakeSince = stations.has(head.next) ? head.since : undefined; // into a fork — without a key (as in `tryRelease`)
        splitHeld = forks.has(head.next);
        deliverAccepted(head.next, head.id, now);
        wakeSince = undefined;
        pump(u);
      }
    }
  };

  /**
   * MUTUALLY STUCK finished items ("as in real life": people do not stand in a deadlock forever). The greatest
   * fixed point over all station blocked entries: an entry leaves the set as soon as something outside the set
   * can move it — the target will accept now; the target is not a station (a transit, fork or join is
   * considered movable); the target has items with patience in its queue (they will leave and free a slot);
   * at a pool step — there is a skilled performer who is not stuck (free, working, or off shift without a
   * finished item in hand); at a dedicated-server station — a server is working or free, or a shift/rules
   * apply (the number of servers changes); the pool performer holding it will continue with it themselves
   * (the holder becomes the target's server), unless the target's assets are held only by stuck items. A
   * stuck performer is one whose items are all in the set and whose hands are full. What remains is a cycle:
   * no future event will move it. A pure function: it changes nothing, so networks without a cycle are
   * computed bit-for-bit as before.
   *
   * `handoffMoves` — for the deadlock detector: the "holder continues" path is always considered movable (the
   * asset will be freed, the performer will come back on shift, or `breakHeldCycles` will break the cycle).
   * For breaking a cycle — by the current state.
   *
   * Found by fuzzing (31 of 1439 networks stalled without `deadlock`): in detector mode (`handoffMoves`) there
   * are two further conditions: (1) the target's asset is checked on ALL branches, not only for "the holder
   * continues": neither a free pool performer nor a free dedicated server can start if all units of the asset
   * are held by stuck items (and the asset has no schedule / failures / maintenance — with those the number
   * of units may grow); (2) a shift at a dedicated-server target "moves" the blocking only if the schedule
   * will give the target more servers than there are stuck items held (`futureServers`); otherwise the server
   * that appears in the morning is the same stuck one. For breaking a cycle (`breakHeldCycles`,
   * `handoffMoves = false`) the rules are unchanged — the engine's decisions and run numbers do not change.
   */
  const stuckBlocked = (handoffMoves: boolean): Map<number, { u: StationRT; b: StationRT['blocked'][number] }> => {
    const d = new Map<number, { u: StationRT; b: StationRT['blocked'][number] }>();
    for (const u of stationList) for (const b of u.blocked) d.set(b.id, { u, b });
    if (d.size === 0) return d;
    const held = new Map<ResourceRT, number[]>();
    for (const [id, r] of resOfEntity) {
      const l = held.get(r);
      if (l === undefined) held.set(r, [id]); else l.push(id);
    }
    const stuckRes = (s: ResourceRT): boolean => {
      const l = held.get(s);
      if (l === undefined) return false;
      if (hasMultitask && s.holding < s.k) return false;
      for (const id of l) if (!d.has(id)) return false;
      return true;
    };
    // an asset held only by stuck items will not free itself
    const assetStuck = (a: AssetRT): boolean => {
      for (const h of a.holders) if (!d.has(h)) return false;
      return true;
    };
    // detector: all units of the target's asset are held by stuck items (counting an asset that travels with the
    // item), and no units will be added — neither a free performer nor a free server at the target can start
    const growable = (a: AssetRT): boolean => a.cfg.schedule !== undefined || a.cfg.failure !== undefined || a.cfg.maintenance !== undefined;
    const roomStuck = (n: StationRT, u: StationRT): boolean => {
      if (!handoffMoves || n.needs === undefined) return false;
      for (const a of n.needs) {
        const f = a.units - a.used + (gives(u, a) ? 1 : 0); // an asset kept along a span comes with the item
        if (f <= 0 && !growable(a) && assetStuck(a)) return true;
      }
      return false;
    };
    // detector: how many servers a dedicated-server target will have by its schedule from now on (without a period —
    // only steps after `now`); breaks are expanded: a break may have more servers than its step (else a false deadlock)
    const futureServers = (sc: StaffingSchedule): number => {
      let m = 0;
      for (const x of expandBreaks(sc).steps) if (sc.period !== undefined || x.until > now) m = Math.max(m, x.servers);
      return m;
    };
    const movable = (u: StationRT, b: StationRT['blocked'][number]): boolean => {
      const n = stations.get(b.next);
      if (n !== undefined) return movableTo(u, b, n);
      // (Detector only; for cycle breaking a fork is still "movable".) The target is a fork. It accepts only when
      // ALL branches accept: if it can never split by structure — stuck; if at least one branch station will not
      // move by the same rules as a station target — the fork will not move either. Joint reservation (enough
      // performers for each branch separately but not for all at once) is not accounted for here — the detector is conservative.
      if (!handoffMoves) return true;
      const f = forks.get(b.next);
      if (f === undefined) return true;
      if (forkNeverSplits(f) !== null) return false;
      for (const leaf of forkGroups(f).groups.flat()) if (!movableTo(u, b, leaf)) return false;
      return true;
    };
    const movableTo = (u: StationRT, b: StationRT['blocked'][number], n: StationRT): boolean => {
      if (canAcceptNode(n.cfg.id)) return true;
      // an abandoning item frees a buffer slot; with buffer 0 (a queue above it appears after a cycle break)
      // abandonment gives no slot: acceptance is possible only onto a free performer
      if (hasPatience && n.cap > 0 && qLive(n) > 0) return true;
      if (n.pooled) {
        if (ownerTable.has(n.cfg.id)) return true;
        if (!roomStuck(n, u)) for (const s of skillRank.get(n.cfg.id) ?? []) if (!stuckRes(s)) return true;
        const q = u.pooled ? resOfEntity.get(b.id) : undefined;
        if (q !== undefined && skillOf(q.cfg.skills, n.cfg.id) !== undefined) {
          if (handoffMoves) return true;
          if (q.available) {
            if (n.needs === undefined) return true;
            let blockedByStuck = false;
            for (const a of n.needs) {
              const f = a.units - a.used + (gives(u, a) ? 1 : 0); // an asset kept along a span comes with the item
              if (f <= 0 && assetStuck(a)) { blockedByStuck = true; break; }
            }
            if (!blockedByStuck) return true;
          }
        }
        return false;
      }
      if (hasRules) return true;
      if (!handoffMoves) {
        if (n.cfg.staffing !== undefined || n.busy > 0 || n.blocked.length < n.servers) return true;
      } else {
        if (n.busy > 0) return true;
        if (roomStuck(n, u)) return false;
        if (n.cfg.staffing !== undefined ? futureServers(n.cfg.staffing) > n.blocked.length : n.blocked.length < n.servers) return true;
      }
      for (const x of n.blocked) if (!d.has(x.id)) return true;
      return false;
    };
    for (let changed = true; changed && d.size > 0;) {
      changed = false;
      for (const [id, { u, b }] of d) {
        if (movable(u, b)) { d.delete(id); changed = true; }
      }
    }
    return d;
  };
  /**
   * Break a cycle held by the "no placing beyond the buffer" rule. A performer holds a finished item bound for a
   * pool step whose asset is busy — and the asset is held by an item that (directly or through a chain) waits
   * for exactly this performer's hands. That rule would leave the performer standing forever (measured: the
   * flow stalls for ~10 h, 20/20 seeds). As in real life — the performer puts the item into the queue of the
   * next step (the earlier behaviour), the hands are free, the cycle dissolves. Only when the cycle is PROVEN
   * (`stuckBlocked`): without a cycle the rule stays in force and decisions are bit-for-bit as before. Called
   * where a cycle can close: a new blocking and a performer coming on shift.
   */
  const cycleBreakOn = hasAssets && pool.length > 0;
  const breakHeldCycles = (): void => {
    for (;;) {
      if (poolWaitN === 0) return;
      // cheap: is there any refusal by that rule at all (a skilled holder, the target's asset busy)
      let any = false;
      for (const u of pooledStations) {
        for (const b of u.blocked) {
          if (b.since === undefined) continue;
          const t = stations.get(b.next);
          if (t === undefined || !t.pooled || t.needs === undefined) continue;
          const r = resOfEntity.get(b.id);
          if (r === undefined || !r.available || skillOf(r.cfg.skills, b.next) === undefined) continue;
          if (assetsFreeAfter(t, u) <= 0 && !canAcceptNode(b.next)) { any = true; break; }
        }
        if (any) break;
      }
      if (!any) return;
      const d = stuckBlocked(false);
      let hit: { u: StationRT; i: number } | undefined;
      for (const u of pooledStations) {
        for (let i = 0; i < u.blocked.length; i++) {
          const b = u.blocked[i]!;
          if (b.since === undefined || !d.has(b.id)) continue;
          const t = stations.get(b.next);
          if (t === undefined || !t.pooled || t.needs === undefined) continue;
          const r = resOfEntity.get(b.id);
          if (r === undefined || !r.available || skillOf(r.cfg.skills, b.next) === undefined) continue;
          hit = { u, i };
          break;
        }
        if (hit !== undefined) break;
      }
      if (hit === undefined) return;
      const { u, i } = hit;
      const head = u.blocked.splice(i, 1)[0]!;
      poolWaitN--;
      if (hasPatience) endHold(head.id);
      noteExit(u, head.id);
      wakeSince = head.since;
      deliverAccepted(head.next, head.id, now);
      wakeSince = undefined;
      pump(u);
    }
  };

  // serve from the queue as many as fit + admit blocked upstream nodes
  const pump = (st: StationRT): void => {
    if (st.group !== undefined) { pumpGroup(st.group); return; }
    if (st.pooled) {
      pumpPool();
      notifyFree(st.cfg.id);
      wakePoolBlocked(st);
      return;
    }
    // a server became free — a person removed by a rule leaves instead of taking new work
    if (st.drain > 0) drainIdle(st);
    if (hasClasses) {
      // take the MOST IMPORTANT of those waiting, and the first one within a class
      while (freeServers(st) > 0 && hasLive(st)) {
        const e = shiftByPriority(st);
        if (e === undefined) break;
        leaveQueue(st, e);
        // at a preemptive station a resumed item adds its idle time to its existing
        // record rather than opening a second one (and is not counted as served twice)
        if (st.preempt) admitFromQueue(st, e);
        else recordWait(st, now - e.enq, e.cls);
        startService(st, e.id, now);
      }
      notifyFree(st.cfg.id);
      if (st.overtime > 0) releaseOvertime(st);
      return;
    }
    while (freeServers(st) > 0 && st.queue.length > 0) {
      const e = st.queue.shift()!;
      if (hasPatience && e.dead === true) {
        // abandoned: it does not occupy a server and is not counted as a wait
        st.qDead--;
        continue;
      }
      leaveQueue(st, e);
      recordWait(st, now - e.enq);
      startService(st, e.id, now);
    }
    notifyFree(st.cfg.id);
    if (st.overtime > 0) releaseOvertime(st);
  };

  /** Whether the queue has live items (someone to finish in overtime). */
  const hasWaiting = (st: StationRT): boolean => (hasClasses ? hasLive(st) : qLive(st) > 0);
  /** The queue has been cleared — free overtime servers leave; busy ones leave after finishing (from `pump`). */
  const releaseOvertime = (st: StationRT): void => {
    if (hasWaiting(st)) return;
    // an overtime server that is free but has no asset is still free (freeServers is capped by assets)
    const k = Math.min(st.overtime, freeOwn(st));
    st.servers -= k;
    st.overtime -= k;
  };

  /**
   * Station `stationId` has freed capacity. Not only the station itself must be unblocked,
   * but also the forks that were waiting for exactly it (a fork accepts only when ALL branches accept).
   * For networks without a fork the `forkWatchers` map is empty — behaviour is bit-for-bit as before.
   */
  function notifyFree(stationId: string): void {
    tryRelease(stationId);
    const watchers = forkWatchers.get(stationId);
    if (watchers !== undefined) for (const fid of watchers) tryRelease(fid);
  }

  /**
   * Whether a node can accept an entity RIGHT NOW.
   * A station — by capacity; a fork — only if ALL its branches accept (atomicity of
   * the split); a join, sink and dlq have no capacity and always accept.
   */
  /** Occupancy of a transit's places — in flight, waiting for departure, waiting for unloading. */
  const occupancy = (tr: TransitRT): number => tr.inFlight + tr.held.length + tr.pendingOut.length;

  function canAcceptNode(targetId: string): boolean {
    const st = stations.get(targetId);
    if (st !== undefined) return canAccept(st);
    const tr = transits.get(targetId);
    if (tr !== undefined && tr.cfg.capacity !== undefined) return occupancy(tr) < tr.cfg.capacity;
    const f = forks.get(targetId);
    if (f !== undefined) {
      // a fork in the middle of a split (branches are still entering) — it will accept the next item when it finishes
      if (forkSplitting.has(f)) { forkRetry.add(f); return false; }
      for (const b of f.cfg.branches) if (!canAcceptNode(b)) return false;
      // branches share a performer/asset/station — the check is joint (nothing shared — `null`, the former answer bit-for-bit)
      const joint = forkJointLeaves(f);
      return joint === null || forkJointAccepts(f, joint);
    }
    return true;
  }

  /**
   * "The buffer is always respected": a fork accepts only when ALL branches accept (atomicity of the split),
   * but the branches used to be checked SEPARATELY — one free pool performer (or asset, or server of one
   * station) was counted towards the acceptance of each, and the second branch landed in a queue beyond
   * `inputCap` (measured: S → F[FA, FB] pooled, buffer 0, one performer — 503 branch visits out of 503
   * waited with buffer 0). "As in real life": a split is possible only if every part immediately finds a
   * performer or a buffer slot. Branches "reserve" what they will take on entry: a performer — the one
   * `pickResource` would take (the first free by rank not taken by a previous branch; with multitasking — by
   * free hands), a server of a dedicated-server station, a unit of an asset; if there is neither that nor a
   * buffer slot — the fork does not accept, and the item waits in front of it (or is dropped by the source),
   * as in front of a full step.
   * Entry order: first branch stations without a buffer slot (they need a performer now), then the rest — in
   * declaration order; otherwise a branch with a buffer would take the only one skilled for the step without
   * a buffer, and the fork would never split (corpus case: N1 buffer 1, N2 buffer 0 with a single skilled
   * performer). The same order is used in `enterFork`.
   * The reservation is greedy (in entry order, as the engine will assign), not a full matching: where the
   * greedy choice finds no arrangement, the fork waits — the buffer is not violated. The price is stated:
   * one performer for two branches without a buffer NEVER splits — that is the physics of such a buffer (a
   * buffer or a second performer is needed).
   * Leaves are the branch stations with nested forks expanded; other branch nodes (transit, join) stay on the
   * separate check above. Branches without a shared resource — `null`: the former check and the former entry
   * order (decisions of such networks are bit-for-bit as before).
   */
  const forkGroupsMemo = new Map<ForkRT, { groups: StationRT[][]; other: string[]; shared: boolean }>();
  function forkGroups(f: ForkRT): { groups: StationRT[][]; other: string[]; shared: boolean } {
    const m = forkGroupsMemo.get(f);
    if (m !== undefined) return m;
    const groups: StationRT[][] = [];
    const other: string[] = [];
    const walk = (id: string, out: StationRT[]): void => {
      const sub = forks.get(id);
      if (sub !== undefined) { for (const b of sub.cfg.branches) walk(b, out); return; }
      const st = stations.get(id);
      if (st !== undefined) out.push(st);
      else other.push(id);
    };
    for (const b of f.cfg.branches) { const g: StationRT[] = []; walk(b, g); groups.push(g); }
    const leaves = groups.flat();
    let shared = false;
    for (let i = 0; i < leaves.length && !shared; i++) {
      for (let j = i + 1; j < leaves.length && !shared; j++) {
        const x = leaves[i]!;
        const y = leaves[j]!;
        if (x === y) shared = true;
        else if (x.needs !== undefined && y.needs !== undefined && x.needs.some((a) => y.needs!.includes(a))) shared = true;
        else if (x.pooled && y.pooled) {
          const ry = skillRank.get(y.cfg.id) ?? [];
          if ((skillRank.get(x.cfg.id) ?? []).some((r) => ry.includes(r))) shared = true;
        }
      }
    }
    const v = { groups, other, shared };
    forkGroupsMemo.set(f, v);
    return v;
  }
  /**
   * A "silent zero" guard: a fork that will NEVER SPLIT — in any state of the network. A branch without a
   * buffer slot (`inputCap: 0`) must start immediately at the split: a pool step needs its own performer (a
   * hand, with multitasking), a dedicated-server station needs its own server (the reservation is joint). If
   * for some set of such branches the performers (hands) skilled for at least one of them are fewer than the
   * branches in the set (Hall's condition), or a dedicated-server station has more such entries than it will
   * ever have servers by its schedule — there is no arrangement even with everyone free and on shift. A
   * necessary condition, not a sufficient one (greedy reservation and performers on disjoint shifts are not
   * caught): the detector is conservative and gives no false "never". It only reads the configuration; it
   * does not change the engine's decisions.
   */
  const forkNeverMemo = new Map<ForkRT, string | null>();
  function forkNeverSplits(f: ForkRT): string | null {
    const m = forkNeverMemo.get(f);
    if (m !== undefined) return m;
    let why: string | null = null;
    const zero = forkGroups(f).groups.flat().filter((st) => st.cap === 0); // "wait for one's own performer" with a finite buffer is forbidden by config validation
    const zp = zero.filter((st) => st.pooled);
    if (zp.length > 0 && zp.length <= 12) {
      for (let mask = 1; mask < 1 << zp.length && why === null; mask++) {
        const sub = zp.filter((_, i) => (mask & (1 << i)) !== 0);
        const ppl = new Set<ResourceRT>();
        for (const st of sub) for (const r of skillRank.get(st.cfg.id) ?? []) ppl.add(r);
        let hands = 0;
        for (const r of ppl) hands += hasMultitask ? r.k : 1;
        if (hands < sub.length) {
          const names = [...new Set(sub.map((st) => `«${st.cfg.id}»`))].join(', ');
          why = `у ветвей без буфера ${names} людей${hasMultitask ? ' (рук)' : ''}, умеющих их, ${hands} — меньше, чем ветвей (${sub.length})`;
        }
      }
    }
    if (why === null && !hasRules) {
      const cnt = new Map<StationRT, number>();
      for (const st of zero) if (!st.pooled) cnt.set(st, (cnt.get(st) ?? 0) + 1);
      for (const [st, c] of cnt) {
        const sc = st.cfg.staffing;
        let mx = st.cfg.servers;
        if (sc !== undefined) { mx = 0; for (const x of expandBreaks(sc).steps) mx = Math.max(mx, x.servers); }
        if (c > mx) { why = `у своей станции «${st.cfg.id}» без буфера входов ветвей ${c}, а приборов не бывает больше ${mx}`; break; }
      }
    }
    forkNeverMemo.set(f, why);
    return why;
  }
  function forkJointLeaves(f: ForkRT): StationRT[][] | null {
    const g = forkGroups(f);
    return g.shared ? g.groups : null;
  }
  /**
   * The "holder continues" handover, for a fork: a pool performer holds a finished item in front of a fork —
   * and is the performer of one of the branches once the item is handed over. The fork used not to see this:
   * with the separate check it went unnoticed (one free performer was counted for both branches), and with
   * the joint check the network "pool step → fork into pool steps without a buffer, shared performers"
   * stalled: the holder waited for a second free performer who was held the same way (fuzzing: 494 → 12
   * departures). "As in real life": handed the item over for the split — took a branch oneself. The check is
   * the same as `forkJointAccepts`, with the holder counted as free; the entry order is the same.
   */
  function forkAcceptsAfterRelease(f: ForkRT, r: ResourceRT): boolean {
    if (forkSplitting.has(f) || !r.available) return false;
    const g = forkGroups(f);
    for (const id of g.other) if (!canAcceptNode(id)) return false;
    return forkJointAccepts(f, g.groups, r);
  }
  /** The holder of a finished item in front of a fork hands it over once the fork would accept with the holder counted in (woken by `tryRelease`) */
  function handoffHeldToFork(targetId: string): boolean {
    const f = forks.get(targetId);
    if (f === undefined) return false;
    for (const u of stationList) {
      if (!u.pooled) continue;
      const head = u.blocked[0];
      if (head === undefined || head.next !== targetId) continue;
      const r = resOfEntity.get(head.id);
      if (r === undefined || !forkAcceptsAfterRelease(f, r)) continue;
      u.blocked.shift();
      if (poolWakeIds.has(targetId)) poolWaitN--;
      if (hasPatience) endHold(head.id);
      noteExit(u, head.id);
      splitHeld = true;
      deliverAccepted(targetId, head.id, now);
      pump(u);
      return true;
    }
    return false;
  }
  /** Entry order of the branches — first stations without a buffer slot, then the rest (in declaration order). */
  function forkJointOrder(f: ForkRT): number[] {
    const first: number[] = [];
    const rest: number[] = [];
    f.cfg.branches.forEach((b, i) => {
      const st = stations.get(b);
      if (st !== undefined && qLive(st) >= st.cap) first.push(i);
      else rest.push(i);
    });
    return first.concat(rest);
  }
  function forkJointAccepts(f: ForkRT, groupsOf: StationRT[][], extra?: ResourceRT): boolean {
    const usedR = new Map<ResourceRT, number>();
    const usedA = new Map<AssetRT, number>();
    const usedS = new Map<StationRT, number>();
    const usedQ = new Map<StationRT, number>();
    for (const i of forkJointOrder(f)) {
      for (const st of groupsOf[i]!) {
        let assetsOk = true;
        if (st.needs !== undefined) {
          for (const a of st.needs) if (a.units - a.used - (usedA.get(a) ?? 0) <= 0) { assetsOk = false; break; }
        }
        let starts = false;
        if (assetsOk) {
          if (!st.pooled) {
            const u = usedS.get(st) ?? 0;
            if (freeOwn(st) - u > 0) { usedS.set(st, u + 1); starts = true; }
          } else {
            // "wait for one's own performer" is reserved the same way: its buffer is infinite (config validation) — the reservation cannot be refused
            for (const r of skillRank.get(st.cfg.id) ?? []) {
              // `extra` — the holder of a finished item in front of the fork: once it is handed over, the holder is free
              if (!isFree(r) && r !== extra) continue;
              const hands = hasMultitask ? r.k - r.active.size - r.holding + (r === extra ? 1 : 0) : 1;
              const u = usedR.get(r) ?? 0;
              if (u < hands) { usedR.set(r, u + 1); starts = true; break; }
            }
          }
        }
        if (starts) {
          if (st.needs !== undefined) for (const a of st.needs) usedA.set(a, (usedA.get(a) ?? 0) + 1);
          continue;
        }
        const q = usedQ.get(st) ?? 0;
        if (qLive(st) + q >= st.cap) return false;
        usedQ.set(st, q + 1);
      }
    }
    return true;
  }

  /**
   * An item admitted into a pool step from blocking (station, join, transit) enters the shared pool FIFO from
   * the moment its waiting began (`since`), not from the moment of entry: an item waiting at the source is the
   * same work as one in a queue.
   */
  let wakeSince: number | undefined;
  /**
   * Handover of an asset together with the item (`wouldAcceptAfterAssetRelease`) to a DEDICATED-SERVER target
   * used to be checked only at the instant of completion at the source. If the target had no server at that
   * instant (shift 8–20, night) — the item went into blocking while holding the asset, and in the morning the
   * target got a server but not the asset: the item itself holds it, and nobody woke it (the network "O,
   * dedicated ×2 with an asset → T, dedicated with a shift, the same asset, 1 unit" — 0 departures in 3000 h).
   * Only pool targets were woken that way (`releaseOldestPoolBlocked`). Now for a dedicated-server target the
   * same is done by `tryRelease` (called when the target gets a server: shift, release, rule): the target does
   * not accept but would if the source gave up its asset — the item goes to the step in its own asset; if
   * items are already waiting at the target — the oldest takes the asset (`startHeadForHandoff`), and the
   * newcomer queues behind it in the freed buffer slot. It looks at the head of each source's blocked list,
   * like the regular release below.
   */
  function handoffToOwn(targetId: string): boolean {
    const t = stations.get(targetId);
    if (t === undefined || t.pooled) return false; // a pool target — the shared FIFO (`releaseOldestPoolBlocked`)
    for (const u of stationList) {
      const head = u.blocked[0];
      if (head === undefined || head.next !== targetId) continue;
      // a free server at the target and its asset set after the source gives up its set (no set at the target/source — "no")
      if (!wouldAcceptAfterAssetRelease(targetId, u)) continue;
      u.blocked.shift();
      if (hasPatience) endHold(head.id);
      noteExit(u, head.id);
      startHeadForHandoff(t);
      deliverAccepted(targetId, head.id, now);
      pump(u);
      return true;
    }
    return false;
  }
  function tryRelease(targetId: string): void {
    // a node without capacity takes no part in blocking; without this gate the loop below,
    // given a non-existent id, would spin forever (canAcceptNode returns true)
    if (!stations.has(targetId) && !forks.has(targetId)
      && transits.get(targetId)?.cfg.capacity === undefined) return;
    for (;;) {
      if (!canAcceptNode(targetId)) {
        if (!handoffToOwn(targetId) && !handoffHeldToFork(targetId)) break;
        continue;
      }
      let released = false;
      for (const u of stationList) {
        const head = u.blocked[0];
        if (head && head.next === targetId) {
          u.blocked.shift();
          if (poolWakeIds.has(targetId)) poolWaitN--;
          // the blocking is over — charge the time waited to the patience budget
          // BEFORE the item enters the queue of the next node
          if (hasPatience) endHold(head.id);
          noteExit(u, head.id); // only NOW has the entity actually left the blocked node
          if (head.since !== undefined && stations.get(targetId)?.pooled === true) wakeSince = head.since;
          deliverAccepted(targetId, head.id, now);
          wakeSince = undefined;
          pump(u); // a server has been freed at u
          released = true;
          break;
        }
      }
      // Parents released by a join but not accepted by the next node. The list is
      // empty in networks without a join, so the traversal order of earlier networks does not change
      if (!released) {
        for (const j of joinList) {
          const head = j.pendingOut[0];
          if (head && head.next === targetId) {
            j.pendingOut.shift();
            if (poolWakeIds.has(targetId)) poolWaitN--;
            if (head.since !== undefined && stations.get(targetId)?.pooled === true) wakeSince = head.since;
            deliverAccepted(targetId, head.id, now);
            wakeSince = undefined;
            released = true;
            break;
          }
        }
      }
      // Items that arrived but were not accepted by the next node. The list is empty in
      // networks without a transit, so the traversal order of earlier networks does not change
      if (!released) {
        for (const tr of transitList) {
          const head = tr.pendingOut[0];
          if (head && head.next === targetId) {
            accrueTransit(tr);
            tr.pendingOut.shift();
            if (poolWakeIds.has(targetId)) poolWaitN--;
            if (head.since !== undefined && stations.get(targetId)?.pooled === true) wakeSince = head.since;
            deliverAccepted(targetId, head.id, now);
            wakeSince = undefined;
            // unloading freed a place — those waiting for this place may enter
            if (tr.cfg.capacity !== undefined) notifyFree(tr.cfg.id);
            released = true;
            break;
          }
        }
      }
      if (!released) break;
    }
  }

  /**
   * Shared draw of the outgoing edge for a station, a join and a transit.
   *
   * Originally three copies of the same code lived separately; a class route
   * must apply at ANY branch point, and three independent edits are an
   * invitation to divergence (one of them gets forgotten, and "VIP does not
   * enter the common warehouse" becomes true after a station and false after a
   * transit).
   *
   * Bit-for-bit: while the network has no edge with `classes`, `allowed === out`
   * and the RNG is called exactly as many times and with the same threshold as
   * before.
   */
  /** The draw + recording the chosen edge's tag in the item */
  const pickEdge = (out: Edge[], rng: Rng, ent: Entity | undefined): Edge => {
    const e = pickEdgeRaw(out, rng, ent?.cls, ent?.tags);
    if (e.tag !== undefined && ent !== undefined) (ent.tags ??= new Set()).add(e.tag);
    return e;
  };
  const pickEdgeRaw = (out: Edge[], rng: Rng, cls: number | undefined, tags: Set<string> | undefined): Edge => {
    if (out.length === 1) return out[0]!;
    if (!hasClassRoutes) {
      const u = rng();
      let acc = 0;
      for (const o of out) {
        acc += o.prob;
        if (u < acc) return o;
      }
      return out[out.length - 1]!;
    }
    const cid = cls !== undefined ? classOrder[cls]?.id : undefined;
    // weight by path tag (the first matching one in key order) — takes precedence over the class share
    const tagW = (o: Edge): number | undefined => {
      if (tags === undefined || o.probByTag === undefined) return undefined;
      for (const k of Object.keys(o.probByTag)) if (tags.has(k)) return o.probByTag[k]!;
      return undefined;
    };
    const clsW = (o: Edge): number | undefined => (
      cid !== undefined && o.probByClass !== undefined && Object.hasOwn(o.probByClass, cid) ? o.probByClass[cid]! : undefined
    );
    const allowed = out.filter((o) => (o.classes === undefined || (cid !== undefined && o.classes.includes(cid)))
      // an explicit zero of the item's own share (by tag, otherwise by class) closes the edge
      && (tagW(o) ?? clsW(o)) !== 0
      // an edge outside its time window is closed
      && (o.when === undefined || inTimeWindows(o.when, now)));
    if (allowed.length === 0) {
      /**
       * `validateClasses` does not let execution get here. But if it does — this
       * is a failure, not a silent loss: an item with nowhere to go has no right
       * to dissolve in the metrics as "served" or "dropped".
       */
      throw new Error(
        `simulate: заявке класса «${cid ?? '—'}» некуда идти в момент ${now} — все исходящие рёбра закрыты для её типа или по времени`,
      );
    }
    if (allowed.length === 1) return allowed[0]!;
    // the edge weight for a class is its own share, if set (otherwise the shared `prob`)
    const w = (o: Edge): number => tagW(o) ?? clsW(o) ?? o.prob;
    const total = allowed.reduce((a, o) => a + w(o), 0);
    if (!(total > 0) && allowed.some((o) => o.probByClass !== undefined || o.probByTag !== undefined)) {
      throw new Error(`simulate: у заявки класса «${cid ?? '—'}» все доступные рёбра с весом 0 — некуда идти`);
    }
    const u = rng() * total;
    let acc = 0;
    for (const o of allowed) {
      acc += w(o);
      if (u < acc) return o;
    }
    return allowed[allowed.length - 1]!;
  };

  const routeFrom = (st: StationRT, ent: Entity | undefined): Edge =>
    pickEdge(st.cfg.out, st.routeRng, ent);
  /**
   * The pass was handled by a performer with an outcome (an agent). One number from the station's `routeRng`:
   * escalation, rework, otherwise the step's regular route. The same stream as for an edge: a sole agent with
   * share p gives exactly the draw of an edge with p.
   */
  const agentOutcome = (r: ResourceRT, st: StationRT, ent: Entity | undefined): Edge => {
    const u = st.routeRng();
    if (u < r.esc!) {
      if (inWindow()) r.escN!++;
      return { to: r.cfg.agent!.escalateTo!, prob: 1 };
    }
    if (u < r.escRw!) {
      if (inWindow()) r.rwN!++;
      return { to: st.cfg.id, prob: 1 };
    }
    return routeFrom(st, ent);
  };

  /**
   * Route of an assembled item from a join. A single edge does NOT touch the RNG —
   * exactly as at a station: otherwise a join with one exit would shift the random
   * number stream and destroy the bit-for-bit transparency of the degenerate case k=1.
   */
  const routeFromJoin = (j: JoinRT, ent: Entity | undefined): Edge =>
    pickEdge(j.cfg.out, j.routeRng, ent);

  /** Pause before attempt number `attempt` (1-based). */
  const backoffDelay = (st: StationRT, policy: RetryPolicy, attempt: number): number => {
    const b = policy.backoff;
    if (!b) return 0;
    if (b.kind === 'const') return Math.max(0, b.delay);
    const factor = b.factor ?? 2;
    const raw = b.base * Math.pow(factor, Math.max(0, attempt - 1));
    const capped = b.cap === undefined ? raw : Math.min(b.cap, raw);
    if (b.jitter === 'full') return capped * st.retryRng(); // random(0, capped) — Brooker (AWS)
    return capped;
  };

  /** The entity lands in the dead-letter queue: it accumulates there and stays visible. */
  /**
   * `from` — the station FROM WHOSE EDGE the item went off to die.
   *
   * The counter grows HERE, next to `dlqCounts`, not at the call sites: for a
   * branch the call goes into `abortBranch` and `dlqCount` does NOT grow at
   * all — if we counted outside, the per-node sum would diverge from the total,
   * and the subtraction in the export would silently open the gate. Here both
   * counters change on one line.
   *
   * Not every caller knows `from`: a move to the DLQ from a TRANSIT edge and a
   * delivery via the source's `deliverAccepted` do not name it. Such deaths
   * remain unattributed — the consumer must treat the difference
   * `dlqCount − Σ toDlq` as uncovered, exactly as with `refusedIn`.
   */
  function sendToDlq(dlqId: string, id: number, from?: StationRT): void {
    const e = entities.get(id);
    if (!e) return;
    // The death of a BRANCH is a failed assembly of the parent, not an item leaving the system.
    // The `group` field of regular items is always undefined, so the branch below is not executed
    // in networks without a join
    if (e.group !== undefined) {
      abortBranch(e, id, dlqId);
      return;
    }
    if (spanOn) dropSpan(id); // releases assets kept along a span
    totalInSystem--;
    entities.delete(id);
    if (inWindow()) {
      dlqCounts.set(dlqId, (dlqCounts.get(dlqId) ?? 0) + 1);
      if (from !== undefined) from.toDlq++;
    }
  }

  /**
   * The item left the queue without being served.
   *
   * Counted SEPARATELY from `dropped`: a refusal at entry ("no room") and
   * abandonment ("tired of waiting") are different events with different
   * remedies. Lumping them into one counter would suggest enlarging the buffer
   * where the response should be made faster; the same defect that was untangled
   * elsewhere (dropped / cut off / not finished in time).
   */
  function abandonEntity(st: StationRT, id: number, e: QEntry): void {
    e.dead = true;
    // an abandoned item does not wait for its owner — the entry must not pile up. ⚠ DEFENSIVE: no effect on the
    // numbers (memory only); the mutation "remove this line" survives — not covered by a test, stated openly
    ownerOf.delete(id);
    st.qDead++;
    // the class the customer LEFT must stop being counted in the series
    if (clsSplit) st.qDeadCls[clsOfEntry(e)]!++;
    st.qref.delete(id);
    const ent = entities.get(id);
    // an item that left without service goes to the model's event log (bookkeeping only, no RNG);
    // the same limit and the same item id (for a fork branch — the parent's id) as in evLog
    if (evLogOn) {
      const arr = evArr.get(id);
      if (arr !== undefined) {
        if (evLeft.length >= EVENT_LOG_MAX) throw new Error(`simulate: журнал ушедших модели больше ${EVENT_LOG_MAX} визитов — сократите окно или репликации`);
        const lgrp = ent?.group;
        evLeft.push({ id: lgrp !== undefined ? (groups.get(lgrp)?.parent ?? id) : id, node: st.cfg.id, arrival: arr, left: now });
      }
    }
    if (inWindow()) {
      abandoned++;
      st.abandoned++;
      /**
       * 🔴 WITHOUT THIS COUNTER there is no way to see that "the lowest class is
       * simply being dropped". A class's `Wq` is computed over those who WERE
       * SERVED, so a system where the lowest class leaves unserved shows it a
       * SHORT wait — and looks healthier than an honest one. This is the fourth
       * case of the same "survivor metric" defect.
       */
      if (hasClasses && e.cls !== undefined) st.abandonedByClass[e.cls]!++;
    }
    /**
     * A BRANCH has its own exit from the system. It did not increase
     * `totalInSystem`, so it must not decrease it; and its death is a failed
     * assembly of the PARENT, otherwise the group would never resolve and the
     * parent would hang forever. The other two exits — `sendToDlq` and
     * `dropEntity` — do exactly the same; this one used to be the only one
     * without a group check.
     */
    if (ent?.group !== undefined) {
      abortBranch(ent, id, undefined);
      notifyFree(st.cfg.id);
      return;
    }
    if (ent && st.patRng === undefined) ent.waited = (ent.waited ?? 0) + (now - e.enq);
    if (spanOn) dropSpan(id); // left without being served — frees the kept assets
    totalInSystem--;
    entities.delete(id);
    /**
     * A buffer slot has been freed — a blocked upstream node may enter.
     * ⚠ NOT COVERED BY A TEST: removing this call gives bitwise the same metrics
     * on the constructed scenario (TH 0.6775, abandoned 14217) — abandonments
     * happen in the queue of the UPSTREAM station, whose upstream (the source) is
     * never blocked. Kept as defensive; claiming "the mutation fails" would be
     * false.
     */
    notifyFree(st.cfg.id);
  }

  /**
   * The entity is cut off by the circulation breaker or refused at entry.
   * For a BRANCH this is a failed assembly of the parent, for a regular item — the usual `dropped`.
   */
  function dropEntity(id: number): void {
    const e = entities.get(id);
    if (!e) return;
    if (e.group !== undefined) {
      abortBranch(e, id, undefined);
      return;
    }
    if (spanOn) dropSpan(id); // releases assets kept along a span
    totalInSystem--;
    entities.delete(id);
    if (inWindow()) dropped++;
  }

  /** The group is fully resolved (all k branches arrived or died) — it can be forgotten. */
  const disposeGroupIfDone = (g: SyncGroup): void => {
    if (g.arrived + g.dead >= g.k) groups.delete(g.id);
  };

  /**
   * A branch died (DLQ or breaker). The parent's assembly has failed — the parent
   * leaves with the same outcome as the branch. Sibling branches keep working (they
   * legitimately occupy servers) but will be counted as orphans at the join.
   *
   * The parent may itself be a branch of another group — then the failure cascades
   * upwards through the same `sendToDlq`/`dropEntity`.
   */
  function abortBranch(ent: Entity, id: number, dlqId: string | undefined): void {
    const g = groups.get(ent.group!);
    if (spanOn) dropSpan(id); // a dead branch releases what it kept
    entities.delete(id);
    if (g === undefined) return; // the group is already resolved — no such branch can exist
    g.dead++;
    if (!g.released && !g.aborted) {
      g.aborted = true;
      if (g.joinId !== undefined) {
        const j = joins.get(g.joinId)!;
        j.waiting -= g.parked.length; // parked siblings will never be assembled
        if (inWindow()) j.orphanBranches += g.parked.length;
      }
      if (inWindow()) {
        abortedParents++;
        orphanBranches += g.parked.length;
      }
      g.parked.length = 0;
      const pid = g.parent;
      if (dlqId !== undefined) sendToDlq(dlqId, pid);
      else dropEntity(pid);
    }
    disposeGroupIfDone(g);
  }

  /**
   * The split. The parent is suspended (it stays in `Lsystem`), and k branch entities
   * go instead of it. Call ONLY after `canAcceptNode(fork)` — acceptance into a fork is
   * atomic, so every branch is guaranteed to be placed.
   */
  /**
   * Found by fuzzing: a branch entering a pool step calls `pumpPool` → the step's `notifyFree` → the fork
   * waiting for this step — and the fork accepted the NEXT item in the middle of splitting the current one:
   * its branches had not entered yet, and the check saw their place as free (branch FB of the second item took
   * the performer, FB of the first landed beyond buffer 0). In real life one item is taken apart completely
   * before the next is taken: while branches are entering, the fork does not accept (`canAcceptNode`), and a
   * refusal that happened in the meantime is retried right after the end (`tryRelease`). No nested call — no
   * retry: networks where a branch's entry wakes nobody are bit-for-bit as before.
   */
  const forkSplitting = new Set<ForkRT>();
  /**
   * The item is handed to the fork by its holder, or the branches share a resource — the reservation made by
   * `forkJointAccepts` must come true: while the branches are entering, pool dispatch (`pumpPool`) goes only
   * over the branches of this split. Otherwise the released holder was taken by an older item of a neighbouring
   * step (found by fuzzing), and the branch the holder was reserved for landed beyond buffer 0. The holder
   * continues their own item themselves — here that is one of its branches. After the branches have entered —
   * regular dispatch and unblocking.
   */
  let splitOnly: Set<StationRT> | undefined;
  let splitHeld = false;
  const forkRetry = new Set<ForkRT>();
  function enterFork(f: ForkRT, id: number, t: number): void {
    const k = f.cfg.branches.length;
    const gid = nextGroupId++;
    groups.set(gid, {
      id: gid, parent: id, k, forkedAt: t,
      arrived: 0, dead: 0, released: false, aborted: false, parked: [],
    });
    if (inWindow()) branchesCreated += k;
    /**
     * A branch INHERITS the parent's remaining patience.
     *
     * A branch used to be created without `patience`, so beyond a fork patience
     * did not apply AT ALL: an item with budget 0.5 stood in a branch for ~1300
     * units, `abandoned` stayed zero, the lost-customers indicator was not shown,
     * and the user got the diagnosis "the queue is growing, add buffer" instead of
     * "customers are leaving". The field they set affected NOT A SINGLE number —
     * the worst kind of silence: the setting exists, the effect does not.
     */
    const parent = entities.get(id);
    // branches with a shared resource enter in the order of the joint check (`forkJointOrder`); they are created by index.
    // The split is guarded — for branches with a shared resource or an item handed over by its holder (`splitHeld`)
    const guard = splitOnly === undefined && (splitHeld || forkJointLeaves(f) !== null);
    splitHeld = false;
    const jointOrder = guard || forkJointLeaves(f) !== null ? forkJointOrder(f) : undefined;
    if (guard) splitOnly = new Set(forkGroups(f).groups.flat());
    forkSplitting.add(f);
    const cids: number[] = [];
    for (let i = 0; i < k; i++) {
      const cid = nextEntityId++;
      // a branch does NOT increase totalInSystem: there is still one customer item in the system
      const branch: Entity = { entry: t, visits: 0, group: gid, branchIndex: i };
      if (parent?.patience !== undefined) {
        branch.patience = parent.patience;
        branch.waited = parent.waited ?? 0;
      }
      /**
       * A branch INHERITS the parent's class.
       *
       * The same defect as with patience just above, only louder: without `cls`
       * priority did not act AT ALL beyond the fork, and `enqueue` put the branch
       * into the queue of the LAST class (`st.qcls[entry.cls ?? st.qcls.length - 1]`).
       * Measured: `served=15986` while the per-class breakdown was all zeros;
       * `classFrame` then threw right into the render (blank screen).
       */
      if (parent?.cls !== undefined) branch.cls = parent.cls;
      // a branch carries the parent's path memory (its own copy — tags of branches do not mix until the join)
      if (parent?.tags !== undefined) branch.tags = new Set(parent.tags);
      entities.set(cid, branch);
      if (jointOrder === undefined) deliverAccepted(f.cfg.branches[i]!, cid, t);
      else cids.push(cid);
    }
    if (jointOrder !== undefined) for (const i of jointOrder) deliverAccepted(f.cfg.branches[i]!, cids[i]!, t);
    forkSplitting.delete(f);
    if (guard) {
      // branches are started — now the regular dispatch (older items outside the branches) and unblocking of those waiting at the branches
      const branchSt = splitOnly!;
      splitOnly = undefined;
      pumpPool();
      for (const st of branchSt) notifyFree(st.cfg.id);
    }
    if (forkRetry.delete(f)) tryRelease(f.cfg.id);
  }

  /** The barrier has collected `require` branches — release the PARENT onward. */
  function releaseBarrier(j: JoinRT, g: SyncGroup, t: number): void {
    g.released = true;
    if (inWindow()) {
      for (const p of g.parked) {
        j.branchWaitSum += t - p.at;
        j.branchWaitN++;
      }
      j.assembled++;
      const asm = t - g.forkedAt;
      j.assemblies.push(asm);
      j.assemblySum += asm;
    }
    j.waiting -= g.parked.length;
    g.parked.length = 0;
    const edge = routeFromJoin(j, entities.get(g.parent));
    if (canAcceptNode(edge.to)) deliverAccepted(edge.to, g.parent, t);
    else {
      // the barrier holds the assembled item (towards a pool step — with the moment the wait began, for the shared FIFO)
      if (poolWakeIds.has(edge.to)) {
        j.pendingOut.push({ id: g.parent, next: edge.to, since: t });
        poolWaitN++;
      } else j.pendingOut.push({ id: g.parent, next: edge.to });
    }
  }

  /** A branch has reached the barrier. The branch itself ends here — the parent goes on. */
  function arriveAtJoin(j: JoinRT, id: number, t: number): void {
    const ent = entities.get(id);
    if (ent === undefined) return;
    if (ent.group === undefined) {
      throw new Error(
        `simulate: заявка пришла на барьер «${j.cfg.id}», не пройдя через fork — `
        + `собирать нечего (барьер не проходной узел)`,
      );
    }
    const g = groups.get(ent.group);
    if (g === undefined) throw new Error(`simulate: ветвь ${id} пришла на барьер «${j.cfg.id}» без живой группы`);
    if (g.joinId === undefined) g.joinId = j.cfg.id;
    else if (g.joinId !== j.cfg.id) {
      throw new Error(
        `simulate: ветви одной группы пришли на РАЗНЫЕ барьеры («${g.joinId}» и «${j.cfg.id}») — `
        + `родитель не может быть собран дважды`,
      );
    }
    if (spanOn) dropSpan(id); // the branch ended at the barrier — whatever the branch held is released
    entities.delete(id);
    // tags the branch picked up on its way pass to the parent ("a step was skipped in one branch")
    if (ent.tags !== undefined) {
      const parent = entities.get(g.parent);
      if (parent !== undefined) for (const tg of ent.tags) (parent.tags ??= new Set()).add(tg);
    }
    g.arrived++;
    const idx = ent.branchIndex!;
    if (inWindow()) {
      j.branchesAbsorbed++;
      j.sojournSum[idx] = (j.sojournSum[idx] ?? 0) + (t - g.forkedAt);
      j.sojournN[idx] = (j.sojournN[idx] ?? 0) + 1;
    }
    if (g.aborted) {
      // the assembly has already failed because a sibling died — this branch is an orphan, no parent waits for it
      if (inWindow()) {
        j.orphanBranches++;
        orphanBranches++;
      }
      disposeGroupIfDone(g);
      return;
    }
    if (g.released) {
      // a late branch at a partial barrier: the work is done, but the parent has already left
      if (inWindow()) {
        j.lateBranches++;
        lateBranches++;
      }
      disposeGroupIfDone(g);
      return;
    }
    g.parked.push({ index: idx, at: t });
    j.waiting++;
    const require = Math.min(j.cfg.require ?? g.k, g.k);
    if (g.arrived >= require) releaseBarrier(j, g, t);
    disposeGroupIfDone(g);
  }

  /**
   * Delivery of an entity to a node that is GUARANTEED to accept it (checked by `canAcceptNode`).
   * For a station this is equivalent to the former `deposit` — existing networks behave the same.
   * (Describes `deliverAccepted` below.)
   */
  /**
   * Integrals of a delay (transit) node. Accumulated ONLY inside the observation
   * window and in exactly the same way as the stations' `capacityInt`: the area
   * under a step curve, not an average over event moments.
   */
  function accrueTransit(tr: TransitRT): void {
    const t = Math.min(now, horizon);
    const from = Math.max(tr.lastT, warmup);
    if (t > from) {
      const dt = t - from;
      tr.inFlightInt += tr.inFlight * dt;
      tr.inFlightSqInt += tr.inFlight * tr.inFlight * dt;
      tr.blockedInt += tr.pendingOut.length * dt;
      if (tr.cfg.batch !== undefined) tr.heldInt += tr.held.length * dt;
    }
    tr.lastT = Math.max(t, tr.lastT);
  }

  /** A batch departs as a whole — each unit gets its own travel time (in arrival order). */
  function releaseBatch(tr: TransitRT, t: number): void {
    if (tr.held.length === 0) return;
    accrueTransit(tr);
    const ids = tr.held;
    tr.held = [];
    tr.batchSeq++;
    if (inWindow()) {
      tr.batches++;
      tr.batchUnits += ids.length;
    }
    for (const id of ids) {
      if (!entities.has(id)) continue; // removed by the circuit breaker — does not travel
      tr.inFlight++;
      const dur = sample(tr.cfg.time, tr.timeRng);
      schedule({ time: t + Math.max(0, dur), kind: 'transit_done', nodeId: tr.cfg.id, entityId: id });
    }
  }

  /** A unit has entered a delay (transit) node: no queue, infinitely many servers. */
  function enterTransit(tr: TransitRT, id: number, t: number): void {
    accrueTransit(tr);
    if (inWindow()) tr.entered++;
    const b = tr.cfg.batch;
    if (b !== undefined) {
      // accumulating a batch; the wait for departure counts towards the node's time
      const ent = entities.get(id);
      if (ent) ent.transitStart = (ent.transitStart ?? new Map()).set(tr.cfg.id, t);
      tr.held.push(id);
      if (tr.held.length === 1 && b.timeout !== undefined) {
        schedule({ time: t + b.timeout, kind: 'batch_timeout', nodeId: tr.cfg.id, qseq: tr.batchSeq });
      }
      if (b.size !== undefined && tr.held.length >= b.size) releaseBatch(tr, t);
      return;
    }
    tr.inFlight++;
    const dur = sample(tr.cfg.time, tr.timeRng);
    schedule({ time: t + Math.max(0, dur), kind: 'transit_done', nodeId: tr.cfg.id, entityId: id });
    const ent = entities.get(id);
    if (ent) ent.transitStart = (ent.transitStart ?? new Map()).set(tr.cfg.id, t);
  }

  // a single edge does NOT touch the RNG — the same convention as for a station and a barrier
  const routeFromTransit = (tr: TransitRT, ent: Entity | undefined): Edge =>
    pickEdge(tr.cfg.out, tr.routeRng, ent);

  /**
   * Arrived. If the next node does not accept, the unit goes into `pendingOut`:
   * it is NO LONGER IN TRANSIT but waiting to be unloaded. The two states must
   * not be mixed — otherwise a finite buffer behind the transit would silently
   * attribute to the road a queue that never exists on it.
   */
  function finishTransit(tr: TransitRT, id: number, t: number): void {
    if (!entities.has(id)) return; // the item has already been removed (circuit breaker / DLQ)
    accrueTransit(tr);
    tr.inFlight--;
    const started = entities.get(id)?.transitStart?.get(tr.cfg.id);
    if (inWindow()) {
      tr.exited++;
      if (started !== undefined) { tr.timeSum += t - started; tr.timeN++; }
    }
    const edge = routeFromTransit(tr, entities.get(id));
    const nextId = edge.to;
    // left the place — the slot is free (those waiting for this place may enter)
    const freed = (): void => { if (tr.cfg.capacity !== undefined) notifyFree(tr.cfg.id); };
    if (sinks.has(nextId)) { recordDeparture(id); freed(); return; }
    if (dlqCounts.has(nextId)) { sendToDlq(nextId, id); freed(); return; }
    if (canAcceptNode(nextId)) { deliverAccepted(nextId, id, t); freed(); return; }
    accrueTransit(tr);
    // towards a pool step — with the moment the wait began (shared FIFO with the queues)
    if (poolWakeIds.has(nextId)) {
      tr.pendingOut.push({ id, next: nextId, since: t });
      poolWaitN++;
    } else tr.pendingOut.push({ id, next: nextId });
  }

  function deliverAccepted(targetId: string, id: number, t: number): void {
    const st = stations.get(targetId);
    if (st !== undefined) {
      deposit(st, id, t);
      return;
    }
    const tr = transits.get(targetId);
    if (tr !== undefined) {
      enterTransit(tr, id, t);
      return;
    }
    const f = forks.get(targetId);
    if (f !== undefined) {
      enterFork(f, id, t);
      return;
    }
    const j = joins.get(targetId);
    if (j !== undefined) {
      arriveAtJoin(j, id, t);
      return;
    }
    if (sinks.has(targetId)) {
      recordDeparture(id);
      return;
    }
    if (dlqCounts.has(targetId)) {
      sendToDlq(targetId, id);
      return;
    }
    // jidoka: such an edge used to crash with a TypeError on `stations.get(nextId)!`
    throw new Error(`simulate: ребро ведёт в несуществующий узел «${targetId}»`);
  }

  const retryKey = (fromId: string, to: string): string => `${fromId}>${to}`;

  /** A success breaks the streak: the edge's failure counter is reset. */
  const clearAttempts = (id: number, key: string): void => {
    const ent = entities.get(id);
    if (ent?.attempts) delete ent.attempts[key];
  };

  const recordSuccess = (attempt: number): void => {
    if (!inWindow()) return;
    retry.succeeded++;
    retry.successByAttempt[attempt - 1] = (retry.successByAttempt[attempt - 1] ?? 0) + 1;
  };

  /**
   * An attempt to pass an entity along an edge with a retry policy.
   * The upstream is NOT blocked: a refused admission is just another failed attempt, the entity waits out the backoff.
   *
   * The counter counts CONSECUTIVE failures, not failures over the item's whole life: otherwise, in a
   * network with a rework loop, an item that passed the edge successfully m times would go to the DLQ
   * on the (m+1)-th pass without having met a single refusal.
   */
  const attemptRetryEdge = (st: StationRT, edge: Edge, id: number): void => {
    const ent = entities.get(id);
    if (!ent) return;
    const policy = edge.retry!;
    const key = retryKey(st.cfg.id, edge.to);
    const attempts = ent.attempts ?? (ent.attempts = {});
    const n = (attempts[key] ?? 0) + 1;
    attempts[key] = n;

    if (n > policy.maxAttempts) {
      // exhausting the attempts is not a pass along the edge and is not counted in attempts
      if (inWindow()) retry.exhausted++;
      /*
       * 🔴 The loss is NOT attributed to the sender — nor to the target.
       *
       * The item died because `edge.to` DID NOT ACCEPT it as many times as the
       * policy allowed. An earlier version charged the loss to the sending
       * station, and a measurement showed the cost: `SRC → A (retry) → B (inputCap 1)`
       * — 43 % of the flow dies, `lossPct(A) = 42.94 %`, while THE BOTTLENECK
       * ITSELF has `lossPct(B) = 0.00 %`. Downstream this field is a
       * "lower is better" indicator, i.e. the node whose capacity kills almost
       * half of the demand would be shown GREEN on a manager's map.
       *
       * But it cannot be charged to the TARGET either: the dead items were not
       * served by it and are not in its `served`, i.e. not in the denominator
       * "offered to the node". Measured: the target's loss share came out LARGER
       * than what was offered, and the guard against incomparable counters
       * rejected it. One counter cannot carry both meanings — "produced a
       * defect" (the item is inside `served`) and "did not accept" (the item is
       * not there).
       *
       * So the loss stays UNATTRIBUTED: `from` is not passed, the sum of `toDlq`
       * lags behind `dlqCount`, and the export honestly gives percentages to
       * NOBODY, stating the reason. A blank is better than both a green zero at
       * the bottleneck and a false accusation of the sender. Separating the two
       * meanings properly needs a third counter.
       */
      sendToDlq(policy.dlq, id);
      return;
    }
    if (inWindow()) retry.attempts++;
    // the initial delivery to ANOTHER node is not a retry and pays no pause;
    // a pass along a self-loop is always a retry, so the pause applies from the first time
    const delay = n === 1 && edge.to !== st.cfg.id ? 0 : backoffDelay(st, policy, n);
    if (delay > 0) {
      // time beyond the horizon does not fall into the window
      if (inWindow()) retry.backoffTime += Math.min(delay, Math.max(0, horizon - now));
      // the retry pause is also customer waiting, and it spends the patience budget
      if (hasPatience) beginHold(id);
      schedule({ time: now + delay, kind: 'retry_arrive', nodeId: edge.to, entityId: id, fromId: st.cfg.id });
      return;
    }
    deliverRetry(st, edge, id, n);
  };

  /** Delivery after the pause: the target node either accepts, or this is one more failed attempt. */
  function deliverRetry(st: StationRT, edge: Edge, id: number, attempt: number): void {
    const key = retryKey(st.cfg.id, edge.to);
    if (sinks.has(edge.to)) {
      recordSuccess(attempt);
      recordDeparture(id);
      return;
    }
    const target = stations.get(edge.to);
    // jidoka: an edge to a non-existent node used to swallow the entity silently
    // (not a departure, not DLQ, not dropped — a phantom WIP forever)
    // the receiving node may also be a fork/join, which have no capacity
    if (!target && !forks.has(edge.to) && !joins.has(edge.to)) {
      throw new Error(`simulate: ребро ${key} ведёт в несуществующий узел «${edge.to}»`);
    }
    if (canAcceptNode(edge.to)) {
      recordSuccess(attempt);
      // delivery to another node = success, the failure streak is broken; returning to itself is NOT a success
      if (edge.to !== st.cfg.id) clearAttempts(id, key);
      deliverAccepted(edge.to, id, now);
      return;
    }
    // "429": busy — retry under the same policy
    if (inWindow()) retry.rejected++;
    attemptRetryEdge(st, edge, id);
  }

  function recordDeparture(id: number): void {
    const e = entities.get(id);
    if (e) {
      if (e.group !== undefined) {
        // the exact jidoka contour: the static topology check stops at the first
        // barrier and misses the nested case, whereas here the FACT is caught — a branch
        // went to a sink, so its parent would hang forever and leadTime would be computed
        // over branches instead of parents (the "survivor metric" defect in a new form)
        throw new Error(
          `simulate: ветвь fork'а (сущность ${id}) дошла до sink, минуя барьер — `
          + `родитель никогда не соберётся`,
        );
      }
      if (spanOn) dropSpan(id); // left the system without passing the release step — everything held is released
      totalInSystem--;
      if (now >= warmup && now <= horizon) {
        departures++;
        leadTimes.push(now - e.entry);
        if (leadClsOn && e.cls !== undefined) (leadCls[e.cls] ??= []).push(now - e.entry);
        if (tagNames.length > 0 && e.tags !== undefined) for (const tg of e.tags) leadTag.get(tg)?.push(now - e.entry);
        if (mixOn) { // the "class × tags" combination; tags in config order (the key does not depend on the order of the path)
          const cls = e.cls !== undefined ? classOrder[e.cls]!.id : null;
          const tags = e.tags !== undefined ? tagNames.filter((t) => e.tags!.has(t)) : [];
          const key = JSON.stringify([cls, tags]);
          const m = mixDep.get(key) ?? { cls, tags, n: 0, leadSum: 0 };
          m.n++; m.leadSum += now - e.entry; mixDep.set(key, m);
        }
      }
      entities.delete(id);
    }
  };

  // start: the first arrival from every source
  for (const s of sources) {
    const t0 = nextArrival(s, 0);
    if (apptOn && apptBySrc.has(s.id)) {
      // arrival by appointment: t0 is the PLAN; the plan event is scheduled in advance, by the amount of the earliest possible arrival
      sourcePlan.set(s.id, t0);
      const te = Math.max(0, t0 + apptOffset.get(s.id)!);
      if (te <= horizon) schedule({ time: te, kind: 'arrival', nodeId: s.id });
      continue;
    }
    /**
     * Infinity is never put into the heap. To be honest, this is a DEFENSIVE
     * measure, not a fix for an observed bug — a mutation check showed that
     * behaviour does not change without it: `Infinity` sorts last, everything real
     * gets processed, and the `break` on `ev.time > horizon` then fires with nothing
     * left to do. It is kept because the invariant "only finite times in the heap"
     * is cheap and will survive a change of the main loop's exit condition.
     */
    if (Number.isFinite(t0)) schedule({ time: t0, kind: 'arrival', nodeId: s.id });
  }

  /**
   * The first shift change of every station with a schedule. From then on each
   * event schedules the next one. The times are deterministic (the RNG is not
   * touched at all), so runs of networks WITHOUT a schedule do not shift by a bit.
   */
  for (const st of stationList) {
    if (st.cfg.staffing === undefined) continue;
    const t = nextChange(st.cfg.staffing, 0);
    if (Number.isFinite(t) && t <= horizon) schedule({ time: t, kind: 'staffing', nodeId: st.cfg.id });
  }

  /** The first shift change of every PERSON with a schedule. Also without the RNG. */
  for (const r of pool) {
    if (r.cfg.staffing === undefined) continue;
    const t = nextShiftEvent(r, 0);
    if (Number.isFinite(t) && t <= horizon) schedule({ time: t, kind: 'res_shift', nodeId: r.cfg.id });
  }
  /** The first schedule step of every asset. Without the RNG. */
  for (const a of assets) {
    if (a.cfg.schedule === undefined) continue;
    const t = nextChange(a.cfg.schedule, 0);
    if (Number.isFinite(t) && t <= horizon) schedule({ time: t, kind: 'asset_shift', nodeId: a.cfg.id });
  }
  /** The first failure (the asset's own RNG stream) and the first maintenance-window boundary */
  for (const a of assets) {
    if (a.cfg.failure !== undefined) {
      const t = sample(a.cfg.failure.up, a.failRng!);
      if (t <= horizon) schedule({ time: t, kind: 'asset_fail', nodeId: a.cfg.id });
    }
    if (a.cfg.maintenance !== undefined) {
      const t = nextWindowEdge(a.cfg.maintenance, 0);
      if (t <= horizon) schedule({ time: t, kind: 'asset_maint', nodeId: a.cfg.id });
    }
  }
  /** The first scheduled departure for every batch with a `period`. Without the RNG. */
  for (const tr of transitList) {
    const b = tr.cfg.batch;
    if (b?.period === undefined) continue;
    const t = b.offset ?? b.period;
    if (t <= horizon) schedule({ time: t, kind: 'batch_depart', nodeId: tr.cfg.id });
  }

  /**
   * TIME-PROGRESS WATCHDOG. A synchronous engine that keeps spinning events at one and the same moment freezes the
   * browser tab and the CLI forever. Many events in a row at one moment are legitimate (dispatch, a batch, a shift
   * change for everyone), but not a million: then it is a loud failure with the reason (kind and node of the latest
   * events) instead of a hang.
   */
  let sameTimeEvents = 0;
  let sameTimeAt = -Infinity;
  /** the watchdog fired: the current event and up to 8 following ones at the same instant — which nodes spin time in place */
  const stuckTime = (ev: SimEvent): never => {
    const tail = [`${ev.kind}@${ev.nodeId ?? '?'}`];
    while (tail.length < 9 && heap.size > 0) {
      const nx = heap.pop()!;
      if (nx.time !== ev.time) break;
      tail.push(`${nx.kind}@${nx.nodeId ?? '?'}`);
    }
    throw new Error(
      `simulate: время модели не движется — ${SAME_TIME_EVENT_LIMIT} событий подряд в момент ${ev.time} `
      + `(дальше в тот же миг: ${tail.join(', ')}); это дефект движка или вырожденная модель, прогон остановлен вместо зависания`,
    );
  };
  // probe limit — only with `run.probeLimit` (otherwise the branch is never executed)
  const probe = run.probeLimit;
  const probeStart = probe !== undefined ? Date.now() : 0;
  let probeEvents = 0;
  while (heap.size > 0) {
    const ev = heap.pop()!;
    if (ev.time > horizon) break;
    if (ev.time === sameTimeAt) { if (++sameTimeEvents > SAME_TIME_EVENT_LIMIT) stuckTime(ev); } else { sameTimeAt = ev.time; sameTimeEvents = 0; }
    if (probe !== undefined && (++probeEvents > probe.maxEvents || ((probeEvents & 1023) === 0 && Date.now() - probeStart > probe.maxMs))) {
      throw new ProbeLimitError(`проба не завершилась: ${probeEvents > probe.maxEvents ? `больше ${probe.maxEvents} событий` : `дольше ${probe.maxMs} мс`} до t = ${ev.time}`);
    }
    advanceIntegrals(ev.time);
    now = ev.time;
    /**
     * Rules are re-evaluated AFTER every event — the system state changes only
     * through events, so only then can a rule fire. The re-evaluation happens
     * before the next event is processed: the rule sees the system as the
     * previous event left it, and the decision is made on the actual state,
     * not on an intermediate one.
     */
    /*
     * Arrival by appointment: the plan ANNOUNCEMENT event is a service event — it does not change
     * the system state, and rules are not re-evaluated before it. Otherwise the extra evaluation
     * shifted the moment the rope is released (measured: with L ≡ 0, 236 abandonments versus 226
     * for the same network without appointments).
     */
    if (hasRules && !(ev.kind === 'arrival' && apptOn && apptBySrc.has(ev.nodeId))) evaluateRules();

    if (ev.kind === 'arrival' && apptOn && apptBySrc.has(ev.nodeId)) {
      /**
       * ARRIVAL BY APPOINTMENT: the event ANNOUNCES plan T (it occurs at T + offset ≤ T + L). The class
       * and the shift L are drawn now, the arrival A = max(0, T + L) is scheduled as a separate event;
       * demand, the rope and admission happen at the moment of arrival (`appt_arrive`). `limit` counts plans.
       */
      const src = sources.find((s) => s.id === ev.nodeId)!;
      const cnt = sourceCount.get(src.id) ?? 0;
      if (src.limit === undefined || cnt < src.limit) {
        const plan = sourcePlan.get(src.id)!;
        const cls = drawClass(src);
        const g = apptBySrc.get(src.id)!.get(cls ?? -1);
        const L = g !== undefined ? sampleShift(g.lateness, sourceLateRng.get(src.id)!) : 0;
        // now = max(0, T + offset) ≤ max(0, T + L): addition is monotone, and the clamp to 0 is exactly now
        const at = Math.max(now, plan + L);
        const tok = apptSeq++;
        apptPending.set(tok, { plan, ...(cls !== undefined ? { cls } : {}), ...(g !== undefined ? { k: g.k } : {}) });
        schedule({ time: at, kind: 'appt_arrive', nodeId: src.id, entityId: tok });
        sourceCount.set(src.id, cnt + 1);
        const next = nextArrival(src, plan);
        sourcePlan.set(src.id, next);
        const te = Math.max(0, next + apptOffset.get(src.id)!);
        if (te <= horizon) schedule({ time: te, kind: 'arrival', nodeId: src.id });
      }
    } else if (ev.kind === 'appt_arrive') {
      const src = sources.find((s) => s.id === ev.nodeId)!;
      const pre = apptPending.get(ev.entityId!)!;
      apptPending.delete(ev.entityId!);
      if (hasRules && inWindow()) sourceOffered.set(src.id, (sourceOffered.get(src.id) ?? 0) + 1);
      const heldNow = hasRules && (holdersOf.get(src.id) ?? []).some((r) => r.active);
      if (heldNow) {
        const hold = holdOf.get(src.id)!;
        hold.queue.push({ since: now, pre });
        if (inWindow()) hold.held++;
      } else {
        admitEntity(src, now, pre);
      }
    } else if (ev.kind === 'arrival') {
      const src = sources.find((s) => s.id === ev.nodeId)!;
      const cnt = sourceCount.get(src.id) ?? 0;
      if (src.limit === undefined || cnt < src.limit) {
        /**
         * The "rope" holds back the RELEASE into the system. The item is neither
         * lost nor admitted — it waits for permission, and that wait is reported
         * as a separate line. Showing zero in its place would declare release
         * control free of charge: it changes WHERE items wait, not how long.
         */
        // demand is counted BEFORE the hold decision: it is the denominator "how many
        // arrived at all", without which "the rope keeps WIP low" cannot be verified
        if (hasRules && inWindow()) sourceOffered.set(src.id, (sourceOffered.get(src.id) ?? 0) + 1);
        const heldNow = hasRules && (holdersOf.get(src.id) ?? []).some((r) => r.active);
        if (heldNow) {
          const hold = holdOf.get(src.id)!;
          hold.queue.push({ since: now });
          if (inWindow()) hold.held++;
        } else {
          admitEntity(src, now);
        }
        sourceCount.set(src.id, cnt + 1);
        // the next arrival (`Infinity` after the schedule ended is cut off by the same condition)
        const next = nextArrival(src, now);
        if (next <= horizon) schedule({ time: next, kind: 'arrival', nodeId: src.id });
      }
    } else if (ev.kind === 'rule_engage') {
      // the reaction delay has expired. The alarm may have been cleared (pending=false) or raised anew (a different token)
      const r = ruleById.get(ev.nodeId)!;
      if (r.pending && ev.qseq === r.token) {
        r.pending = false;
        engage(r);
      }
    } else if (ev.kind === 'staffing') {
      /**
       * Shift change. Update the number of servers and schedule the next change.
       *
       * Work in progress is NOT taken away: shrinking a shift only reduces the
       * admission of NEW items, while ongoing service runs to completion
       * (otherwise labour would vanish at 18:00 and time in system would be
       * biased downwards). Expanding a shift, on the contrary, immediately
       * drains the queue via `pump`.
       */
      const st = stations.get(ev.nodeId)!;
      const sched = st.cfg.staffing!;
      // the shift sets the base; people added by a rule stay on top of it
      const base = serversAt(sched, now);
      const nbPrev = noBreakPrev.get(st);
      if (nbPrev !== undefined) {
        /**
         * A lunch break (breaks) does not extend work; the end of a shift and the calendar do. Computed
         * from the schedule WITHOUT breaks: the amount it dropped since the previous change is how many
         * left because of shift end / calendar; of those, the ones working at that instant stay to finish
         * (no more than the schedule with breaks had). A break does not reset overtime already started;
         * people on a break are not part of capacity (capacity is set by the schedule with breaks). A rise
         * of the break-free schedule absorbs the overtime — as before: those coming on shift replace
         * those who stayed late.
         */
        const nb = serversAt({ ...sched, breaks: undefined }, now);
        noBreakPrev.set(st, nb);
        const left = Math.min(Math.max(0, nbPrev - nb), st.servers - st.overtime);
        const ot = Math.max(0, st.overtime + left - Math.max(0, nb - nbPrev));
        if (ot > 0 && hasWaiting(st)) {
          st.overtime = ot;
          st.servers = base + ot; // "+people" and "finish the queue" do not mix — boost/drain are 0 here
        } else {
          st.servers = base + st.boost + st.drain;
          st.overtime = 0;
        }
      } else if (st.cfg.finishQueue === true && st.servers > base && hasWaiting(st)) {
        // the shift is over but there is a queue — those leaving stay and work it off
        st.overtime = st.servers - base;
      } else {
        st.servers = base + st.boost + st.drain;
        st.overtime = 0;
      }
      const nxt = nextChange(sched, now);
      if (Number.isFinite(nxt) && nxt <= horizon) schedule({ time: nxt, kind: 'staffing', nodeId: st.cfg.id });
      pump(st);
    } else if (ev.kind === 'res_shift') {
      /**
       * Shift of a PERSON. Going home does not take a started item away from
       * them — it is finished (otherwise labour would teleport), so a person
       * may remain busy outside the shift. They take no new work: `isFree`
       * requires both being free and being on shift.
       *
       * Coming on shift, on the contrary, immediately works through the shared
       * queue in global FIFO order, not just "their own" station.
       */
      const r = pool.find((x) => x.cfg.id === ev.nodeId)!;
      const sched = r.cfg.staffing!;
      r.available = availableStep(stepAt(sched, now));
      r.callNow = onCallStep(stepAt(sched, now));
      // whether the person showed up today — a separate draw on every step with presence
      if (r.available && r.presRng !== undefined) r.available = present(r, now);
      const nxt = nextShiftEvent(r, now);
      if (Number.isFinite(nxt) && nxt <= horizon) schedule({ time: nxt, kind: 'res_shift', nodeId: r.cfg.id });
      if (r.available) { wakeHeld(r); pumpPool(); wakePoolBlocked(); if (cycleBreakOn) breakHeldCycles(); }
    } else if (ev.kind === 'asset_shift') {
      // an asset schedule step; a reduction does not take away started work (as with shifts)
      const a = assetById.get(ev.nodeId)!;
      a.sched = assetUnitsAt(a.cfg, now);
      a.units = unitsNow(a);
      const nxt = nextChange(a.cfg.schedule!, now);
      if (Number.isFinite(nxt) && nxt <= horizon) schedule({ time: nxt, kind: 'asset_shift', nodeId: a.cfg.id });
      if (a.group !== undefined) pumpGroup(a.group);
    } else if (ev.kind === 'asset_fail') {
      /**
       * Failure. The asset takes no new work; work started on it FREEZES — the remainder is remembered and the
       * previously scheduled completion is invalidated by a version number. An item already frozen because of
       * another asset of its set is not stopped a second time — we only count how many of its assets are down.
       */
      const a = assetById.get(ev.nodeId)!;
      a.up = false;
      a.units = unitsNow(a);
      if (inWindow()) a.failures++;
      for (const hid of a.holders) {
        const f = fState.get(hid);
        if (f === undefined) continue; // a finished item blocked at the exit — no work left on it
        if (f.frozen === 0) { f.rem = Math.max(0, f.end - now); f.seq = ++fSeq; }
        f.frozen++;
      }
      const tr = now + sample(a.cfg.failure!.down, a.failRng!);
      if (tr <= horizon) schedule({ time: tr, kind: 'asset_repair', nodeId: a.cfg.id });
    } else if (ev.kind === 'asset_repair') {
      // the repair is over — frozen work resumes from where it stopped, the asset takes new work again
      const a = assetById.get(ev.nodeId)!;
      a.up = true;
      a.units = unitsNow(a);
      for (const hid of a.holders) {
        const f = fState.get(hid);
        if (f === undefined || f.frozen === 0) continue;
        f.frozen--;
        if (f.frozen > 0) continue;
        f.end = now + f.rem;
        f.seq = ++fSeq;
        schedule({ time: f.end, kind: 'service_end', nodeId: f.st.cfg.id, entityId: hid, qseq: f.seq });
      }
      const tf = now + sample(a.cfg.failure!.up, a.failRng!);
      if (tf <= horizon) schedule({ time: tf, kind: 'asset_fail', nodeId: a.cfg.id });
      if (a.group !== undefined) pumpGroup(a.group);
    } else if (ev.kind === 'asset_free') {
      // a held asset was released — hand it out to the steps waiting for it (as after a repair)
      const a = assetById.get(ev.nodeId)!;
      if (a.group !== undefined) pumpGroup(a.group);
    } else if (ev.kind === 'asset_maint') {
      // a maintenance-window boundary; inside the window no new work starts, started work is finished
      const a = assetById.get(ev.nodeId)!;
      a.maint = inTimeWindows(a.cfg.maintenance!, now);
      a.units = unitsNow(a);
      const nxt = nextWindowEdge(a.cfg.maintenance!, now);
      if (nxt <= horizon) schedule({ time: nxt, kind: 'asset_maint', nodeId: a.cfg.id });
      if (a.group !== undefined) pumpGroup(a.group);
    } else if (ev.kind === 'abandon') {
      /**
       * The waiting budget has expired. The event may be STALE — the item may
       * already have been taken into service. Three checks: the item is alive,
       * its entry is still in the queue of THIS node (`qref`), and it is THE SAME
       * enqueueing (`qseq`).
       *
       * The usual path is closed by the `qref` map: it is cleared as soon as the
       * item leaves the queue. `qseq` is needed for one narrow case — a REPEATED
       * entry into the queue of THE SAME node (a rework loop): there `qref`
       * already holds the NEW entry, and the old timer would take the item away
       * before its real deadline. Regression test: `abandon-requeue.test.ts`
       * (a deterministic A → R → A scenario; the mutation "drop the `qseq`
       * check" fails it).
       */
      const st = stations.get(ev.nodeId)!;
      const id = ev.entityId!;
      const ent = entities.get(id);
      const e = st.qref.get(id);
      if (ent !== undefined && e !== undefined && ent.qseq === ev.qseq && e.dead !== true) {
        abandonEntity(st, id, e);
      }
    } else if (ev.kind === 'retry_arrive') {
      const from = stations.get(ev.fromId!)!;
      const edge = from.cfg.out.find((o) => o.to === ev.nodeId && o.retry)!;
      const id = ev.entityId!;
      const ent = entities.get(id);
      if (!ent) continue; // the entity has already left the system
      // the pause is over — charge it against the patience budget
      if (hasPatience) endHold(id);
      const attempt = ent.attempts?.[`${from.cfg.id}>${edge.to}`] ?? 1;
      deliverRetry(from, edge, id, attempt);
    } else if (ev.kind === 'batch_timeout') {
      // timeout of THE batch it was scheduled for (one already departed is an echo, skip)
      const tr = transits.get(ev.nodeId)!;
      if (ev.qseq === tr.batchSeq) releaseBatch(tr, ev.time);
    } else if (ev.kind === 'batch_depart') {
      // scheduled departure — whatever has accumulated leaves (if empty, the trip is empty)
      const tr = transits.get(ev.nodeId)!;
      releaseBatch(tr, ev.time);
      const next = ev.time + tr.cfg.batch!.period!;
      if (next <= horizon) schedule({ time: next, kind: 'batch_depart', nodeId: tr.cfg.id });
    } else if (ev.kind === 'transit_done') {
      // arrived. There is no server or queue to release — a transit node has neither
      finishTransit(transits.get(ev.nodeId)!, ev.entityId!, ev.time);
    } else {
      // service_end
      const st = stations.get(ev.nodeId)!;
      const id = ev.entityId!;
      if (st.fragile) {
        // the work froze because of a failure (or was rescheduled after a repair) — this event is stale
        const f = fState.get(id);
        if (f === undefined || ev.qseq !== f.seq) continue;
        fState.delete(id);
      }
      if (st.preempt) {
        /**
         * The event may be STALE — the item was preempted, its service was
         * interrupted and will be scheduled anew. The heap cannot cancel events,
         * so validity is checked by a schedule version. Skipping this check
         * would "finish serving" an interrupted item out of thin air and drive
         * `busy` negative.
         */
        const pent = entities.get(id);
        if (pent === undefined || ev.qseq !== pent.sseq) continue;
        pent.svcEnd = undefined;
        pent.rem = undefined;
        st.inSvc.delete(id);
      }
      if (hasMultitask && st.pooled) {
        /**
         * The event may be STALE. The set of tasks in a person's hands changes
         * (took a new one, handed over a finished one), and with it the speed of
         * every task — so the earlier completion moment is no longer valid. The
         * heap cannot delete events, so validity is checked by a schedule
         * version, as with the abandonment timer: a foreign version is silently
         * skipped.
         */
        const holder = resOfEntity.get(id);
        if (holder === undefined || ev.qseq !== holder.psSeq) continue;
        advancePs(holder, now);
        const a = holder.active.get(id);
        if (a === undefined) continue;
        /**
         * The tolerance is RELATIVE. The remainder is measured in model time
         * units, and the error of each deduction is of the order of ulp(t). With
         * an absolute threshold of 1e-9 the engine threw on the same physics
         * expressed in other units: measured — the same scene with all times
         * ×400 (a model in seconds with a one-year window), remainder 1.53e-9, a
         * crash instead of a run.
         */
        const tol = 1e-9 * Math.max(1, Math.abs(now));
        if (a.remaining > tol) {
          /**
           * An INVARIANT, not "patch it up and carry on".
           *
           * A mutation check showed why this matters: while a silent
           * rescheduling stood here, IT MASKED the failure of the neighbouring
           * guard — removing the version check failed no test, because an
           * event arriving at the wrong time was quietly repaired here. Two
           * guards covering for each other are, together, verified by nothing.
           *
           * A current schedule version means the set of tasks has not changed
           * since scheduling, so the work must be exactly finished. If it is
           * not, the PS mechanics are broken, and that must be reported loudly.
           */
          throw new Error(
            `simulate: PS-инвариант нарушен на «${st.cfg.id}»: работа не доделана (остаток ${a.remaining}), `
            + 'но расписание завершений считает себя актуальным',
          );
        }
      }
      st.busy--; // the server finished service
      if (apptOn) apptMeasure(st, id, now, 'end');
      if (evLogOn) {
        if (evLog.length >= EVENT_LOG_MAX) throw new Error(`simulate: журнал событий модели больше ${EVENT_LOG_MAX} визитов — сократите окно или репликации`);
        const ce = entities.get(id)?.cls;
        // a fork branch is logged under the PARENT's id — otherwise one item would fall apart in the log
        // into several (branches + parent), and the backtest would give a false "does not match"
        const grp = entities.get(id)?.group;
        const caseId = grp !== undefined ? (groups.get(grp)?.parent ?? id) : id;
        const by = st.pooled ? resOfEntity.get(id)?.cfg.id : undefined;
        evLog.push({ id: caseId, ...(ce !== undefined ? { cls: classOrder[ce]?.id } : {}), node: st.cfg.id, arrival: evArr.get(id) ?? now, start: evStart.get(id) ?? now, end: now, ...(by !== undefined ? { by } : {}) });
        evArr.delete(id); evStart.delete(id); evNode.delete(id);
      }
      // the same decrement broken down by class. The `svcClsOf` entry lives until
      // `noteExit` — which also names the class at EXIT (the item may have been stuck blocked)
      if (clsSplit) st.svcNCls[clsAt(st, id)]!--;
      const ent = entities.get(id);
      if (ent) {
        ent.visits++;
        if (ent.visits > maxVisits) {
          if (run.dlqOnMaxVisits !== undefined && dlqCounts.has(run.dlqOnMaxVisits)) {
            sendToDlq(run.dlqOnMaxVisits, id, st);
          } else {
            // the same window gate as for dlqCount; for a BRANCH this means a failed assembly
            dropEntity(id);
          }
          noteExit(st, id);
          pump(st);
          continue;
        }
      }
      // per-pass outcome by performer (pool agent): escalation / rework take precedence over the step's regular route
      const agentR = poolOutcome && st.pooled ? resOfEntity.get(id) : undefined;
      const edge = agentR?.escRw !== undefined ? agentOutcome(agentR, st, ent) : routeFrom(st, ent);
      const nextId = edge.to;
      if (!edge.retry && ent?.attempts) {
        // the item left the station by a regular route — the failure streak on its retry edges
        // is broken: otherwise the counter would accumulate between entries into the loop
        for (const k of Object.keys(ent.attempts)) {
          if (k.startsWith(`${st.cfg.id}>`)) delete ent.attempts[k];
        }
      }
      if (edge.retry) {
        // a retry does not hold the server: the entity goes into backoff, the upstream is freed
        noteExit(st, id);
        attemptRetryEdge(st, edge, id);
        pump(st);
      } else if (sinks.has(nextId)) {
        noteExit(st, id);
        recordDeparture(id);
        pump(st);
      } else if (dlqCounts.has(nextId)) {
        noteExit(st, id);
        sendToDlq(nextId, id, st);
        pump(st);
      } else if (canAcceptNode(nextId)) {
        // the receiver may be a station, a fork (atomically over all branches) or a barrier
        noteExit(st, id);
        deliverAccepted(nextId, id, now);
        pump(st);
      } else if (st.pooled && wouldAcceptAfterRelease(nextId, id, st)) {
        // The target does not accept ONLY because all people are busy — including
        // the one holding this very item. Release that person and the work moves
        // on (it will be taken by the same person or by someone faster). Without
        // this branch a "pool + zero buffer" network deadlocked with TH = 0.
        noteExit(st, id);
        splitHeld = forks.has(nextId); // handed over into a fork — its reservation comes true
        deliverAccepted(nextId, id, now);
        pump(st);
      } else if (st.needs !== undefined && wouldAcceptAfterAssetRelease(nextId, st)) {
        // the target waits for exactly the asset this item holds — hand it over together with the item
        noteExit(st, id);
        // …but if items are already waiting at the target, the oldest of them takes the set and this one queues behind it
        startHeadForHandoff(stations.get(nextId)!);
        deliverAccepted(nextId, id, now);
        pump(st);
      } else {
        /**
         * The work is DONE, but there is nobody to hand it to. Under
         * multitasking the task must leave `active` — otherwise it keeps
         * receiving its share of speed (stealing from real tasks) and is forever
         * "the closest to completion", producing DUPLICATE items. The hands stay
         * occupied meanwhile: the person stands holding the finished work.
         */
        if (hasMultitask && st.pooled) {
          const r = resOfEntity.get(id);
          if (r !== undefined) {
            advancePs(r, now);
            r.active.delete(id);
            r.holding++;
            r.holdingBy.set(st.cfg.id, (r.holdingBy.get(st.cfg.id) ?? 0) + 1);
            reschedulePs(r);
          }
        }
        // from this moment the item WAITS involuntarily — the patience budget is running
        if (hasPatience) beginHold(id);
        if (poolWakeIds.has(nextId)) {
          st.blocked.push({ id, next: nextId, since: now, at: now }); // the server becomes blocked
          poolWaitN++;
        } else {
          st.blocked.push({ id, next: nextId, at: now }); // the server becomes blocked
        }
        activeSt.add(st);
        // this blocking may have closed a cycle "holder ↔ the target's asset" — break it (no cycle — nothing happens)
        if (cycleBreakOn) breakHeldCycles();
        // the server was not freed — pump(st) is not needed
      }
    }
  }

  advanceIntegrals(horizon);
  /**
   * Bring the transit integrals up to the end of the window. Units still in
   * transit at the horizon will produce no more events — without this line their
   * time would not enter the mean, and λ·E[S] would systematically fail to match
   * (the same class of error as the multitasking catch-up below, only for
   * another quantity).
   */
  now = horizon;
  for (const tr of transitList) accrueTransit(tr);
  /**
   * Bring work accounting up to the end of the window. At the horizon people
   * still have UNFINISHED tasks, and nobody would deduct their last piece —
   * there will be no event for it. Without this the station's person-time
   * misses the tail, and two routes to the same quantity diverge (measured:
   * 7.2e-6 — small, but it is an accounting error, not noise, and it grows on a
   * short window).
   */
  if (hasMultitask) for (const r of pool) advancePs(r, horizon);
  // a window tail shorter than a bucket is also a series point (with its own dt); otherwise
  // part of the window would simply vanish from telemetry and sums would not match the aggregates
  if (telemetryOn) closeBucket(horizon);

  const windowLen = horizon - warmup;
  const sortedLead = [...leadTimes].sort((a, b) => a - b);

  /**
   * Which pooled stations own their capacity EXCLUSIVELY. Only there does "the
   * share of the station's busy servers" exist as a quantity; as soon as a
   * person also works elsewhere, the denominator belongs to several nodes at
   * once, and the honest answer is NaN with a note, not a plausible number.
   */
  const poolExclusive = new Map<string, boolean>();
  if (poolOn) for (const st of pooledStations) poolExclusive.set(st.cfg.id, hasExclusiveCapacity(net, st.cfg.id));

  /**
   * Utilization denominator of a pooled station with DEDICATED people.
   * With shifts it is the on-shift time worked by its people (dividing by
   * "headcount" would show ρ=0.4 where it is actually 0.84).
   * Without shifts the formula is LITERALLY the old one, otherwise the last bits would shift.
   */
  const poolDenom = (st: StationRT): number => {
    if (!hasResourceShifts) return st.servers * windowLen;
    let acc = 0;
    for (const r of skillRank.get(st.cfg.id) ?? []) acc += r.availInt;
    return acc;
  };

  /**
   * Sample of a station's waits.
   *
   * ⚠ The reservoir is filled HERE, from the finished array, not in
   * `recordWait`. The reason is physical, not laziness: under preemption an
   * already recorded wait is EXTENDED via the index `ent.wIdx` when the item
   * is returned to the queue. A streaming reservoir would remember the
   * intermediate value and publish a wait shorter than the real one — the same
   * "survivor" bias, only piecewise. The algorithm itself is still a genuine
   * streaming one (`Reservoir.offer`); only the moment the stream becomes
   * final changes.
   *
   * ⚠ The RNG is its OWN, sub-seed `'reservoir'`. The shared stream would shift
   * service and routing, and turning OBSERVATION on would change the PHYSICS.
   */
  const reservoirCap = distCfg === undefined
    ? 0
    : (distCfg.stationReservoir ?? DEFAULT_STATION_RESERVOIR);
  const waitSampleOf = (st: StationRT): WaitSample => {
    const res = new Reservoir(reservoirCap, mulberry32(hashSeed(root, rep, st.cfg.id, 'reservoir')));
    for (const w of st.waits) res.offer(w);
    return res.toSample();
  };

  const stationMetrics: StationMetrics[] = stationList.map((st) => {
    const sortedW = [...st.waits].sort((a, b) => a - b);
    const exclusive = st.pooled && poolExclusive.get(st.cfg.id) === true;
    return {
      id: st.cfg.id,
      /**
       * With shifts the denominator is ∫c(t)dt, not "servers now × window".
       * Dividing by the current c would give ρ > 1 on the night shift and ρ ≈ 0
       * during the day at one and the same station. Without a schedule the
       * formula is LITERALLY the old one (not "equivalent"): otherwise the last
       * bits and the determinism fingerprints would shift.
       *
       * ⚠ ρ > 1 is LEGITIMATE here and means OVERTIME: an item taken before the
       * end of a shift is finished after it, and the server-time worked exceeds
       * the planned one (measured: 1.05 on a daily schedule 0/3/1/0). The
       * numerator is the fact, the denominator is the plan. Dividing by
       * max(plan, fact) would erase a real operational fact from the screen.
       */
      /**
       * With a pool the denominator exists ONLY for a station with dedicated
       * people — then the formula is LITERALLY the old one (`servers` = the
       * number of its people), and the degenerate case "one person for one
       * station" matches a plain `servers: 1` to the bit. A shared pool gives
       * NaN + a note.
       */
      /**
       * Under multitasking the numerator is not `busyInt` (it counts TASKS and
       * gave ρ = 2.54 for one person with five tasks) but the person-time
       * actually given to the station.
       */
      rho: st.pooled
        ? (exclusive
          ? (poolDenom(st) > 0 ? (hasMultitask ? st.workInt : st.busyInt) / poolDenom(st) : NaN)
          : NaN)
        : varCap(st)
          ? (st.capacityInt > 0 ? st.busyInt / st.capacityInt : NaN)
          : st.busyInt / (st.servers * windowLen),
      Lq: st.queueInt / windowLen,
      Wq: meanOf(st.waits),
      WqP50: quantileSorted(sortedW, 0.5),
      WqP95: quantileSorted(sortedW, 0.95),
      // the same denominator as for ρ: a share of server-time must be taken of the
      // server-time ACTUALLY worked, otherwise blocking "grows" at night;
      // under multitasking holding is also in person-time — otherwise one
      // person with four finished tasks gives a share above one
      blockedShare: st.pooled
        ? (exclusive
          ? (poolDenom(st) > 0 ? (hasMultitask ? st.holdInt : st.blockedInt) / poolDenom(st) : NaN)
          : NaN)
        : varCap(st)
          ? (st.capacityInt > 0 ? st.blockedInt / st.capacityInt : NaN)
          : st.blockedInt / (st.servers * windowLen),
      delayContribution: st.waitSum,
      served: st.served,
      ...(hasPatience ? { abandoned: st.abandoned } : {}),
      ...(canRefuseIn.has(st.cfg.id) ? { refusedIn: st.refusedIn } : {}),
      ...(canSendToDlq(st) ? { toDlq: st.toDlq } : {}),
      /**
       * The wait tail. The fields are CONDITIONAL — the same technique as for
       * `abandoned`. P99 and the maximum are computed over the FULL `st.waits`
       * array, not over the `waitSample` subsample — so they are exact WITHIN
       * THEIR DENOMINATOR.
       *
       * 🔴 DENOMINATOR = `served` (THOSE WHO WAITED IT OUT). `st.waits` is
       * appended only in `recordWait`, i.e. at the START of service; those who
       * abandoned are not included, and `WqMax` is capped by patience. See the
       * doc of `WqP99`.
       */
      ...(distCfg !== undefined
        ? {
          WqP99: quantileSorted(sortedW, 0.99),
          // NaN, not 0: "there were no observations" and "the wait was zero" are different things
          WqMax: sortedW.length > 0 ? sortedW[sortedW.length - 1]! : NaN,
          waitSample: waitSampleOf(st),
        }
        : {}),
      // a CONDITIONAL field — an unconditional zero would change the determinism fingerprints
      ...(hasPreemption ? { preemptions: st.preemptions } : {}),
      // conditional — `resume` without a setup penalty has no such field (fingerprints unchanged)
      ...(hasPreemptLoss ? { preemptLost: st.preemptLost } : {}),
      // conditional fields — without the flag the fingerprints are unchanged
      ...(waitCauseOn ? (() => {
        const tot = st.wcOff + st.wcBusy + st.wcBlocked + st.wcOther + st.wcAsset;
        const sh = (x: number): number => (tot > 0 ? x / tot : 0);
        return {
          waitCause: {
            offShift: sh(st.wcOff), busy: sh(st.wcBusy), blocked: sh(st.wcBlocked), other: sh(st.wcOther),
            ...(st.needs !== undefined ? { asset: sh(st.wcAsset) } : {}),
          },
          arrivedOffShift: st.wcArr > 0 ? st.wcArrOff / st.wcArr : NaN,
        };
      })() : {}),
      ...(varCap(st)
        ? { serversMean: windowLen > 0 ? st.capacityInt / windowLen : NaN, serversMax: st.serversMax }
        : {}),
      // "how many people this station consumed" — a quantity that ALWAYS
      // exists, unlike the share of busy servers
      /**
       * "People occupied" INCLUDES holding finished work. The doc promised
       * additivity (Σ over stations = pool occupancy), but the `blockedInt`
       * term used to be left out: a measurement showed a discrepancy of 0.3315 —
       * exactly Σ blockedShare — and nothing in the output could explain it,
       * because for a shared pool blockedShare itself is NaN.
       */
      ...(st.pooled
        ? {
          // under multitasking both work and holding are counted in PERSON-time
          poolLoad: windowLen > 0
            ? (hasMultitask
              ? (st.workInt + st.holdInt)
              : (st.busyInt + st.blockedInt)) / windowLen
            : NaN,
        }
        : {}),
      ...(st.pooled && !exclusive ? { rhoUndefined: 'shared-pool' as const } : {}),
      ...(hasClasses
        ? {
          byClass: classOrder.map((c, k) => {
            const w = [...(st.waitsByClass[k] ?? [])].sort((a, b) => a - b);
            return {
              id: c.id,
              priority: c.priority,
              /**
               * `meanOf([])` gives 0, and a class without a single served item
               * used to be printed as "Wq 0.00 · served 0" — which reads as
               * "served instantly". No data means NaN, exactly as for the
               * neighbouring p95.
               */
              Wq: (st.waitsByClass[k]?.length ?? 0) > 0 ? meanOf(st.waitsByClass[k]!) : NaN,
              WqP95: quantileSorted(w, 0.95),
              served: st.servedByClass[k] ?? 0,
              /**
               * A CONDITIONAL field (only with patience) — an engine invariant:
               * an unconditional field in the metrics breaks the determinism
               * fingerprints. The lesson in numbers: an added `abandoned: 0`
               * once changed the sha256 while the physics was intact.
               */
              ...(hasPatience ? { abandonedCls: st.abandonedByClass[k] ?? 0 } : {}),
            };
          }),
        }
        : {}),
      ...(st.pooled && exclusive && !(poolDenom(st) > 0) ? { rhoUndefined: 'no-shift-time' as const } : {}),
      /**
       * "On shift" for a pooled station makes sense ONLY when people are
       * dedicated to it alone. With shared people the field used to attribute
       * the whole pool capacity to the station — Σ serversMean over two
       * stations gave 1.667 against the real 0.833, i.e. a denominator declared
       * non-existent one line above was immediately published as a number.
       */
      ...(st.pooled && hasResourceShifts && exclusive
        ? {
          serversMean: windowLen > 0 ? poolDenom(st) / windowLen : NaN,
          serversMax: st.serversMax,
        }
        : {}),
    };
  });

  /**
   * Summary per person. The denominator is the whole window: a person is either
   * busy or available and waiting for work (unless the performer has a shift
   * schedule — see below).
   */
  const resourceMetrics: ResourceMetrics[] = pool.map((r) => ({
    id: r.cfg.id,
    // the denominator is ON-SHIFT time; a person who never came on shift gets
    // NaN, not zero: "did not work" and "was not busy" are different things
    utilization: hasResourceShifts
      ? (r.availInt > 0 ? r.busyInt / r.availInt : NaN)
      : (windowLen > 0 ? r.busyInt / windowLen : NaN),
    ...(hasResourceShifts ? { availableShare: windowLen > 0 ? r.availInt / windowLen : NaN } : {}),
    ...(hasResourceShifts && !(r.availInt > 0) ? { utilizationUndefined: 'no-shift-time' as const } : {}),
    served: r.served,
    servedByStation: [...r.servedBy.entries()].map(([station, served]) => ({ station, served })),
    switches: r.switches,
    ...(hasMultitask
      ? {
        // the denominator is BUSY time: "how many tasks they juggle while working".
        // Dividing by the window would mix multitasking with idleness
        concurrentMean: r.busyInt > 0 ? r.activeInt / r.busyInt : NaN,
        multiShare: windowLen > 0 ? r.multiInt / windowLen : NaN,
        concurrentMax: r.activeMax,
        switchLost: r.switchLost,
      }
      : {}),
    ...(r.callRng !== undefined ? { calls: r.calls, callTime: r.callTime } : {}),
    ...(r.escRw !== undefined ? { escalated: r.escN!, reworked: r.rwN! } : {}),
  }));

  /**
   * Barrier metrics. The fields appear in the result ONLY if the network has a fork/join,
   * so the export bytes for older networks do not change (the same technique as for `series`).
   */
  const joinMetrics: JoinMetrics[] = joinList.map((j) => {
    const sortedAsm = [...j.assemblies].sort((a, b) => a - b);
    const kSeen = Math.max(j.sojournN.length, j.sojournSum.length);
    const sojournMean: number[] = [];
    const sojournCount: number[] = [];
    for (let i = 0; i < kSeen; i++) {
      const n = j.sojournN[i] ?? 0;
      sojournCount.push(n);
      sojournMean.push(n > 0 ? (j.sojournSum[i] ?? 0) / n : 0);
    }
    return {
      id: j.cfg.id,
      assembled: j.assembled,
      branchesAbsorbed: j.branchesAbsorbed,
      lateBranches: j.lateBranches,
      orphanBranches: j.orphanBranches,
      branchSojournMean: sojournMean,
      branchSojournCount: sojournCount,
      branchWaitMean: j.branchWaitN > 0 ? j.branchWaitSum / j.branchWaitN : 0,
      assemblyMean: j.assembled > 0 ? j.assemblySum / j.assembled : 0,
      assemblyP50: quantileSorted(sortedAsm, 0.5),
      assemblyP95: quantileSorted(sortedAsm, 0.95),
      Lbarrier: j.waitingInt / windowLen,
      LblockedOut: j.pendingOutInt / windowLen,
    };
  });

  /**
   * A per-class time at a station ("class × station") is configured, but no item of that class reached
   * the station within the window — a loud warning rather than silence (the run is not rejected: a time
   * configured in advance is not a data error). The field exists ONLY when the list is non-empty — other
   * results do not change by a single bit.
   */
  const warnings: string[] = [];
  /**
   * A deadlock must not silently read as "the flow dropped to zero". At the end of the window — items stuck
   * in a blocking cycle (`stuckBlocked`: no future event will move them). One check per run.
   */
  let deadlock: { at: number; steps: string[]; held: number } | undefined;
  {
    const d = stuckBlocked(true);
    if (d.size > 0) {
      let at = -Infinity;
      const ids = new Set<string>();
      const never = new Map<string, string>();
      for (const { u, b } of d.values()) {
        if (b.at > at) at = b.at;
        ids.add(u.cfg.id);
        const f = forks.get(b.next);
        const why = f !== undefined ? forkNeverSplits(f) : null;
        if (why !== null && !never.has(b.next)) never.set(b.next, why);
      }
      const steps = stationList.filter((st) => ids.has(st.cfg.id)).map((st) => st.cfg.id);
      deadlock = { at, steps, held: d.size };
      warnings.push(`тупик в момент ${at.toFixed(2)}: шаги ${steps.map((x) => `«${x}»`).join(', ')} ждут друг друга — `
        + `${d.size} готовых заявок не могут перейти дальше до конца окна, поток через них встал`
        // they hold finished work in front of a fork that will never split — the reason is stated
        + [...never].map(([fid, why]) => `; fork «${fid}» не расщепит никогда: ${why}`).join(''));
    } else {
      // a source leads directly into a fork that will never split — there are no blockings (the source drops items),
      // but the flow through the fork has stopped forever all the same; the steps are the fork's branches, nobody holds finished work
      for (const [fid, at] of forkRefusedAt) {
        const f = forks.get(fid)!;
        const why = forkNeverSplits(f);
        if (why === null) continue;
        const leaves = new Set(forkGroups(f).groups.flat());
        const steps = stationList.filter((st) => leaves.has(st)).map((st) => st.cfg.id);
        deadlock = { at, steps, held: 0 };
        warnings.push(`тупик в момент ${at.toFixed(2)}: fork «${fid}» не расщепит никогда: ${why} — `
          + 'источник отбрасывает каждую заявку к нему, шаги ветвей не получат ни одной');
        break;
      }
    }
  }
  if (hasClasses) {
    classOrder.forEach((c, k) => {
      for (const sid of Object.keys(c.serviceAt ?? {})) {
        const st = stationList.find((s) => s.cfg.id === sid);
        if (st !== undefined && (st.servedByClass[k] ?? 0) === 0) {
          // the text states what was measured; there are three possible causes and the measurement cannot tell them apart
          warnings.push(`время вида «${c.id}» на станции «${sid}» задано, но за окно там не обслужено ни одной заявки этого вида — `
            + 'заявки вида туда не приходили (маршрут), ждали за более важными (приоритет) или приходили только в разогреве');
        }
      }
    });
  }
  /**
   * Visits still open at the end of the window (in a step's queue or in service). A live item with an open visit
   * stands at its station: leaving the queue without service (patience, visit-limit cut-off) deletes the item, and a
   * visit with service is closed by the event log. The id is the same as in the log (a fork branch uses the parent's
   * id). Accounting only: not a single RNG call.
   */
  function openVisits(): NonNullable<RunResult['eventLogOpen']> {
    const out: NonNullable<RunResult['eventLogOpen']> = [];
    for (const [id, arrival] of evArr) {
      const ent = entities.get(id);
      const node = evNode.get(id);
      if (ent === undefined || node === undefined) continue;
      const grp = ent.group;
      const caseId = grp !== undefined ? (groups.get(grp)?.parent ?? id) : id;
      const st = stations.get(node);
      const by = st?.pooled === true ? resOfEntity.get(id)?.cfg.id : undefined;
      const start = evStart.get(id);
      out.push({ id: caseId, ...(ent.cls !== undefined ? { cls: classOrder[ent.cls]?.id } : {}), node, arrival, ...(start !== undefined ? { start } : {}), ...(by !== undefined ? { by } : {}) });
    }
    return out;
  }
  return {
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(deadlock !== undefined ? { deadlock } : {}),
    throughput: departures / windowLen,
    departures,
    leadTimes,
    ...(evLogOn ? { eventLog: evLog, eventLogOpen: openVisits() } : {}),
    ...(evLogOn && hasPatience ? { eventLogLeft: evLeft } : {}),
    // a conditional field — without tags the fingerprints are unchanged
    ...(tagNames.length > 0 ? {
      tagged: tagNames.map((tg) => {
        const xs = [...leadTag.get(tg)!].sort((a, b) => a - b);
        return { tag: tg, departed: xs.length, leadMean: xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN, leadP95: quantileSorted(xs, 0.95) };
      }),
    } : {}),
    // a conditional field — without the flag (or without classes) the fingerprints are unchanged
    ...(leadClsOn && classOrder.length > 0 ? {
      leadByClass: classOrder.map((c, k) => {
        const xs = [...(leadCls[k] ?? [])].sort((a, b) => a - b);
        return { id: c.id, n: xs.length, p50: quantileSorted(xs, 0.5), p95: quantileSorted(xs, 0.95), mean: xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN };
      }),
    } : {}),
    ...(mixOn ? { departedMix: [...mixDep.values()] } : {}), // a conditional field — without the flag the fingerprints are unchanged
    // arrival by appointment: a conditional field — without `appointment` the fingerprints are unchanged
    ...(apptOn ? {
      appointment: [...apptGroups].sort((a, b) => a.ord - b.ord).map((g): AppointmentMetrics => {
        // a distinct name (not xs): the engine-coverage check anchors the per-class p95 to exactly one place in this file
        const lags = [...g.xs].sort((a, b) => a - b);
        const n = lags.length;
        return {
          id: g.id, station: g.station, at: g.at, arrived: g.arrived, n,
          mean: n > 0 ? lags.reduce((a, b) => a + b, 0) / n : NaN,
          p50: quantileSorted(lags, 0.5),
          p95: quantileSorted(lags, 0.95),
          min: n > 0 ? lags[0]! : NaN,
          max: n > 0 ? lags[n - 1]! : NaN,
          /*
           * Strict: a threshold < 0 means "earlier than planned by more than the threshold" (x < t), a
           * threshold ≥ 0 means "later than the threshold" (x > t). Lateness is a difference of ABSOLUTE
           * times ((T + L) − T ≠ L in the last bit), so "exactly on the threshold" is understood up to
           * the time resolution of the window: 1e-9·max(1, horizon) — the same technique as the
           * tolerance of the PS invariant.
           */
          shares: g.thresholds.map((t) => ({
            threshold: t,
            share: n > 0 ? lags.filter((x) => (t < 0 ? x < t - apptTol : x > t + apptTol)).length / n : NaN,
          })),
        };
      }),
    } : {}),
    leadMean: meanOf(leadTimes),
    leadP50: quantileSorted(sortedLead, 0.5),
    leadP95: quantileSorted(sortedLead, 0.95),
    /**
     * `arrivals` is passed as the SECOND denominator of the share beyond SLO:
     * without it the share would be computed only over the completed, which
     * is a survivor metric — a defect that has recurred four times in this
     * project.
     */
    ...(distCfg !== undefined ? { leadDist: leadDistribution(leadTimes, arrivals, distCfg) } : {}),
    Lsystem: totalInSystemInt / windowLen,
    stations: stationMetrics,
    dropped,
    ...(hasPatience ? { abandoned } : {}),
    arrivals,
    dlq: [...dlqCounts.entries()].map(([id, count]) => ({ id, count })),
    dlqCount: [...dlqCounts.values()].reduce((a, b) => a + b, 0),
    retry: {
      ...retry,
      successByAttempt: Array.from(retry.successByAttempt, (v) => v ?? 0),
    },
    ...(telemetryOn ? { series } : {}),
    ...(poolOn ? { resources: resourceMetrics } : {}),
    ...(hasAssets
      ? {
        assets: assets.map((a): AssetMetrics => {
          const usedMean = windowLen > 0 ? a.usedInt / windowLen : NaN;
          return {
            id: a.cfg.id, capacity: a.cfg.capacity, usedMean, utilization: usedMean / a.cfg.capacity,
            usedMax: a.usedMax, availableMean: windowLen > 0 ? a.unitsInt / windowLen : NaN,
            ...(a.cfg.failure !== undefined ? { availability: windowLen > 0 ? 1 - a.downInt / windowLen : NaN, failures: a.failures } : {}),
            ...(a.cfg.maintenance !== undefined ? { maintenanceShare: windowLen > 0 ? a.maintInt / windowLen : NaN } : {}),
          };
        }),
      }
      : {}),
    ...(hasRules
      ? {
        rules: rules.map((r) => ({
          id: r.cfg.id,
          fired: r.fired,
          activeShare: windowLen > 0 ? r.activeInt / windowLen : NaN,
          // new keys — only for new rules (older networks: output bit-for-bit unchanged)
          ...(r.cfg.delay !== undefined ? { cancelled: r.cancelled } : {}),
          ...(r.cfg.then.kind === 'staff' ? { addedTime: r.paidInt } : {}),
        })),
        hold: [...holdOf.values()].map((h) => ({
          source: h.src.id,
          // the denominator is NAMED: offered = admitted + held (invariant "no
          // survivor metrics"; the survivors here are those who managed to enter)
          offered: (sourceOffered.get(h.src.id) ?? 0),
          held: h.held,
          heldTime: h.heldTime,
          heldMean: windowLen > 0 ? h.heldInt / windowLen : NaN,
          /**
           * Waiting for admission at the end of the window. Without this line
           * items that were held and NOT admitted would vanish from the report
           * completely: they are not in queues, not in the flow and not in the
           * losses — and "the rope keeps WIP low" would read as a success
           * bought with an invisible queue outside.
           */
          heldAtEnd: h.queue.length,
          ...(h.src.patience !== undefined ? { patienceIgnored: true as const } : {}),
        })),
      }
      : {}),
    /**
     * Metrics of delay (transit) nodes. A conditional field — networks without
     * transit do not have it at all, and the result bytes of older networks do
     * not change.
     *
     * The variance is taken from TIME INTEGRALS (E[N²] − E[N]²), not from a
     * sample over events: the number in transit is a quantity that lives in
     * time, and "the average over event moments" is not equal to it.
     */
    ...(transitList.length > 0
      ? {
        transits: transitList.map((tr) => {
          const mean = windowLen > 0 ? tr.inFlightInt / windowLen : NaN;
          const meanSq = windowLen > 0 ? tr.inFlightSqInt / windowLen : NaN;
          return {
            id: tr.cfg.id,
            inTransitMean: mean,
            inTransitVar: Math.max(0, meanSq - mean * mean),
            entered: tr.entered,
            exited: tr.exited,
            meanTime: tr.timeN > 0 ? tr.timeSum / tr.timeN : NaN,
            blockedMean: windowLen > 0 ? tr.blockedInt / windowLen : NaN,
            ...(tr.cfg.batch !== undefined
              ? {
                batches: tr.batches,
                meanBatch: tr.batches > 0 ? tr.batchUnits / tr.batches : NaN,
                heldMean: windowLen > 0 ? tr.heldInt / windowLen : NaN,
              }
              : {}),
            ...(tr.cfg.capacity !== undefined ? { refusedIn: tr.refusedIn } : {}),
          };
        }),
      }
      : {}),
    ...(hasForkJoin
      ? {
        joins: joinMetrics,
        forkJoin: {
          branchesCreated,
          assembled: joinList.reduce((a, j) => a + j.assembled, 0),
          abortedParents,
          orphanBranches,
          lateBranches,
        },
      }
      : {}),
    windowLen,
  };
}
