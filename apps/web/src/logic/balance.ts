/**
 * SELF-DIAGNOSTICS REPORT: THREE queueing LAWS + ONE structural bookkeeping
 * self-check on which the model must agree with itself.
 *
 * WHY. The engine field `Lsystem` was introduced with the comment "for checking
 * Little's law", i.e. the check was INTENDED — but nobody ever saw it: the
 * balances were never reconciled on screen. The model could silently contradict
 * itself.
 *
 * WHAT IS CHECKED HERE:
 *   1. Little's law `L = λ·W` — for the system and for each station (`Lq = λ_q·Wq`);
 *   2. Flow balance `in = out + abandoned + rejected + DLQ + Δqueue`;
 *   3. The conservation law across classes `Σ ρ_k·Wq_k = ρ·R/(1−ρ)` — already
 *      computed in `@ops/analytic` and previously used ONLY inside the classes
 *      block; here it is lifted into the common report.
 *
 * 🔴 THE MAIN RULE OF THIS MODULE: a law that is NOT APPLICABLE to the scene
 * must say so in words and name the REASON. A green tick on a scene where the
 * law does not hold is the worst kind of lie: it confirms something that was
 * never checked. Hence every check has a `basis` field — the DENOMINATOR: how
 * many observations, and which ones, the number is computed from.
 *
 * 🔴 NUMBERS AND THRESHOLDS COME FROM MEASUREMENT, NOT TASTE. Every threshold
 * below is backed by a measurement over 11 scenes × 3 seeds (warmup 1000,
 * horizon 8000, default builder settings); the measurement is reproduced by
 * `balance.test.ts`.
 *
 * ⚠ The verdict text lives HERE, not in JSX: the project has no component tests
 * (`environment: 'node'`), and a test on markup would be decoration. The UI
 * panel must print `text`/`basis` verbatim.
 */
import type { RunResult } from '@ops/core';
import { expandHidden } from './meeting.js';
import {
  classConservationOfMeasured, conservationVerdict, sourceRoute,
  type SandboxNet,
} from './sandbox.js';

/* ─────────────────────────── Thresholds ─────────────────────────── */

/**
 * Allowed flow-balance residual — as a share of ARRIVALS within the window.
 *
 * MEASUREMENT (11 scenes × 3 seeds): on drained scenes (ρ 0.25…0.98, tandem,
 * multi-server, finite buffer, retry+DLQ, fork/join, shifts, classes) the worst
 * residual is **0.25%** (the scene with shifts, Δ=9 requests out of 3545
 * arrivals), typically ≤0.06%. Under overload ρ=1.15 the residual is
 * **12.34…12.58%** — the queue really grows there. The 1% threshold lies
 * between these two bands and touches neither.
 */
export const FLOW_TOL = 0.01;

/**
 * Cap on the RATIO of "the WIP shift implied by the counters" to "what is
 * physically possible at the measured mean WIP".
 *
 * Physics: to accumulate Δ requests over the window, the mean number in the
 * system must be at least Δ/2 (you cannot accumulate faster than linearly from
 * zero). Hence `|Δ| / (2·L) ≤ 1`. This is an INDEPENDENT cross-check of event
 * counters against the occupancy integral: the engine computes the two
 * quantities along different paths.
 *
 * MEASUREMENT: legitimate overload ρ=1.15 gives 0.67 (Δ=994 at L=747) — passes.
 * The mutation "do not count requests that reneged" on a scene with patience
 * gives ~760 — fails by three orders of magnitude.
 */
export const WIP_COHERENCE_MAX = 1;

/**
 * Allowed residual of Little's law (both system-level and per station).
 *
 * MEASUREMENT: on drained lossless scenes the worst residual is **1.14%** for
 * the system (the scene with shifts, small L=0.72) and **1.99%** per station
 * (same scene, Lq=0.21), typically ≤0.22%. Breaking scenes: overload
 * 11.7…12.6%, patience 16.9…18.2%, retry+DLQ 8.8…9.2%. The 3% threshold lies
 * between the bands; the same value is used by the core test
 * `packages/core/src/little.test.ts`, so this report is no laxer than the engine.
 */
export const LITTLE_TOL = 0.03;

/**
 * Allowed residual of the WIP PLACEMENT law — ITS OWN threshold, not borrowed
 * from Little's law.
 *
 * 🔴 WHY A SEPARATE NUMBER. `LITTLE_TOL` (3%) used to be reused here. But 3% is
 * the noise of LITTLE'S LAW (its honest band is 1.14…1.99%), whereas both sides
 * of the placement equality come from the same occupancy integral, and its own
 * noise is two orders of magnitude smaller. The borrowed threshold was FORTY
 * times wider than the law's own noise, and a whole breed of bugs slipped
 * through: the engine mutation "the number-in-system integral is inflated by
 * 2.9%" (`sim.ts`, `totalInSystemInt += totalInSystem * dt * 1.029`) produced
 * ✅ 2.82% here and a headline identical to that of a healthy engine — while
 * the full test suite went red in seven files. Unit tests were catching it
 * before this report did, which is backwards.
 *
 * MEASUREMENT of the honest band (14 scenes × 6 seeds × 3 replications; scenes:
 * clean, overload, ρ=1, patience, finite buffer, retry+DLQ, classes, assembly,
 * rope, tandem with an empty queue, `inputCap:0` blocking, retry with pause 5,
 * shift schedule, shared pool): maximum **0.0772%** (the retry-with-pause-5
 * scene — an edge effect of clamping `backoffTime` at the horizon), ≤ 1.9e-3 %
 * on the other 13 scenes, typically ~1e-13 %.
 * BREAKING band: inflating the integral by 2.9% gives 2.82%; phantom WIP gives
 * 99.7…99.9%.
 * The 0.5% threshold lies between the bands: 6.5× above the worst noise and
 * 5.6× below the weakest breaking case. Locked by the test
 * `КАЛИБРОВКА размещения WIP`.
 */
export const WIP_PLACEMENT_TOL = 0.005;

/**
 * Utilisation above which a station is CERTAINLY saturated: the queue is not
 * stationary, and Little's law breaks on it because of the window, not a bug.
 *
 * 🔴 THIS THRESHOLD DOES NOT SEPARATE THE BANDS. It was once described as
 * "under overload ρ prints exactly 1.000, on drained scenes the maximum is
 * 0.978 — 0.995 separates them without touching either". That band was
 * calibrated WITHOUT a ρ=1 scene: at λ=1.0 (τ=1, c=1, window 7000) the measured
 * ρ over 18 runs (6 seeds × 3 replications) lies in **0.9643…1.0000** — so
 * 0.995 cuts through the MIDDLE of that band. The consequence was visible: on
 * the same λ=1.0 scene the verdict jumped from "Сошлось 3 из 4" (seed 7,
 * ρ̂=0.9839 — the guard did not fire) to "0 из 4" (seed 777, ρ̂=1.0000). The
 * seed decided, not the physics.
 *
 * The threshold is kept, but it now only means "ρ̂ is pinned to one" — an upper
 * edge, not a band boundary. The bands are separated by `RHO_UNRELIABLE`.
 */
export const SATURATED_RHO = 0.995;

/**
 * Utilisation above which a ρ measurement on ONE finite window can no longer
 * tell a stable station from a critical one, and a green tick becomes seed luck.
 *
 * Why the threshold cannot be sharper: as ρ→1 there is no stationary
 * distribution at all, and the relaxation time grows as 1/(1−ρ)² — on a window
 * of 7000 the estimate ρ̂ at a true ρ=1 wanders across the whole 0.96…1.00
 * band. This window CANNOT distinguish it from a true ρ=0.98; trying to do so
 * with a single number was the earlier defect.
 *
 * MEASUREMENT (6 seeds × 3 replications, warmup 1000, horizon 8000):
 *   • honest scenes (clean ρ=0.8, finite buffer, patience, retry+DLQ, classes,
 *     assembly, rope, tandem with an empty queue) — 234 values of ρ̂, maximum
 *     **0.9108**;
 *   • the λ=1.0 scene — 18 values, minimum **0.9643**;
 *   • overload λ=1.15 — 18 values, ρ̂ exactly 1.0000.
 * The 0.95 threshold lies in the 0.9108…0.9643 gap and touches neither band.
 * Checked by the `КАЛИБРОВКА ρ` test in `balance.test.ts`.
 *
 * ⚠ Deliberately conservative: a station with a true ρ=0.96 also gets 🟡. This
 * is NOT a false alarm — Little's law on such a station really is unverifiable
 * on a window of 7000, and ✅ there would be a promise the measurement cannot
 * keep.
 */
export const RHO_UNRELIABLE = 0.95;

/* ─────────────────────────── Types ─────────────────────────── */

export type LawStatus = 'ok' | 'warn' | 'fail' | 'n/a';

export interface LawCheck {
  id: string;
  title: string;
  /** a number AS A FRACTION (0.037 = 3.7%); NaN — no data, or the law is not applicable */
  gap: number;
  /**
   * 🔴 HOW TO READ `gap` — the label is mandatory because TWO DIFFERENT
   * quantities with opposite "good" directions live under it.
   *
   * `невязка` (residual) — |a−b|/max(|a|,|b|), smaller is better, compared with
   * `threshold`.
   * `запас` (margin) — (L−λW)/L for the ONE-SIDED form under losses: larger is
   * better, and it has no upper threshold at all (`threshold` = NaN).
   *
   * The UI used to print both as "residual N%" while `threshold` was NaN, so the
   * "threshold" vanished from the screen as well — there was NOTHING to tell
   * "converged to 0.06%" from "margin 0.06%", although they are opposite news.
   */
  gapKind: 'невязка' | 'запас';
  /**
   * 🔴 THE ROLE OF A CHECK — it drives the HEADLINE, not the styling.
   *
   * `закон` (law) — a statement about the queue on THIS scene (Little's law,
   * flow balance, conservation across classes): these answer the question "can
   * the run's numbers be trusted".
   * `структура` (structure) — a self-check of the model's bookkeeping (WIP
   * placement): it holds almost always and almost exactly, because both of its
   * sides come from the same integral.
   *
   * Why the split: the structural row is green ~always, and in a combined count
   * it MUTED the loudest warning of the report. Measured at ρ=1.15, seed 42: the
   * headline "⚠ Проверено: 0 из 4 — ни один закон не сработал в полной форме…
   * Это НЕ „всё хорошо“" (0 of 4 checked — no law held in full form) turned into
   * "Сошлось 1 из 5" (1 of 5 converged). Under overload — where the numbers
   * deserve the least trust — the panel opened with the word "converged".
   */
  role: 'закон' | 'структура';
  /** the threshold the residual was compared with; NaN — no comparison was made */
  threshold: number;
  status: LawStatus;
  /** the verdict in words — with the number, and with the reason if the law does not hold */
  text: string;
  /** DENOMINATOR: what exactly the number is computed from (a project rule) */
  basis: string;
}

export interface FlowTerms {
  arrivals: number;
  departures: number;
  abandoned: number;
  dropped: number;
  dlq: number;
  /** parents whose assembly failed because a branch died — they leave the system too */
  abortedParents: number;
  /** balance residual = implied growth of work in progress over the window */
  delta: number;
  Lsystem: number;
  windowLen: number;
  /** waiting to enter OUTSIDE (rope) — not part of the balance, but must not go unmentioned */
  heldAtEnd: number;
  /**
   * MEAN number waiting outside (time average over the window). It is this value,
   * not `heldAtEnd`, that enters Little's law: `heldAtEnd` is an instantaneous
   * snapshot at the END of the window (measured on the rope scene: 0…11
   * requests), whereas 3797 requests passed through the outside wait during the
   * window. An earlier test guarded the branch via `heldAtEnd`, which the engine
   * almost never produces.
   */
  heldMean: number;
  /** requests HELD during the window — the denominator for "did the rope work at all?" */
  held: number;
}

/** Scene facts that determine whether the laws are applicable. */
export interface BalanceScene {
  hasFork: boolean;
  hasStaffing: boolean;
  sourceCv: number;
  hasClasses: boolean;
  /** whether the network has loss mechanisms (patience / buffer / retry) */
  lossyNet: boolean;
  /** people from a shared pool: "how many servers are busy" does not belong to the station */
  hasPool: boolean;
  /** multitasking: one person carries several tasks, so occupancy ≠ number of requests */
  hasMultitask: boolean;
  /**
   * The network has a ROPE RULE (DBR/CONWIP). The flag must be structural, taken
   * from the network rather than from whether the rule fired: a rope shifts the
   * DENOMINATORS of Little's law. A request's `entry` is set at ARRIVAL, while
   * `totalInSystem++` happens at ADMISSION; so `W` counts the wait OUTSIDE and
   * `L` does not, and the full form `L = λ·W` is wrong by construction, not by
   * a bug.
   */
  hasGate: boolean;
  /** server count per station — the occupancy denominator (the result does not carry it) */
  serversById: Record<string, number>;
}

export interface BalanceReport {
  flow: LawCheck;
  little: LawCheck;
  /**
   * Law 2b "where the work in progress sits". A separate field rather than part
   * of `stations`: this is the ONLY check in the report that catches phantom WIP
   * on a scene with losses — there the full form of Little's law is replaced by
   * the one-sided `L ≥ λ·W`, which is monotone in the wrong direction and is
   * never violated by an inflated `L`.
   */
  wip: LawCheck;
  stations: LawCheck[];
  conservation: LawCheck;
  /** one line: the overall state of convergence */
  headline: string;
  /** what the report does NOT check on this scene — silence would read as "checked" */
  andon: string[];
  /** all checks in display order */
  all: LawCheck[];
}

/* ─────────────────────────── Utilities ─────────────────────────── */

function pct(x: number): string {
  return Number.isFinite(x) ? `${(x * 100).toFixed(2)}%` : '—';
}

function num(x: number, d = 3): string {
  return Number.isFinite(x) ? x.toFixed(d) : '—';
}

/** relative residual of two quantities; 0/0 → NaN ("no data", not "converged") */
export function relGap(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
  const scale = Math.max(Math.abs(a), Math.abs(b));
  if (scale === 0) return NaN;
  return Math.abs(a - b) / scale;
}

export function flowTerms(r: RunResult): FlowTerms {
  const abandoned = r.abandoned ?? 0;
  const abortedParents = r.forkJoin?.abortedParents ?? 0;
  const left = r.departures + abandoned + r.dropped + r.dlqCount + abortedParents;
  return {
    arrivals: r.arrivals,
    departures: r.departures,
    abandoned,
    dropped: r.dropped,
    dlq: r.dlqCount,
    abortedParents,
    delta: r.arrivals - left,
    Lsystem: r.Lsystem,
    windowLen: r.windowLen,
    heldAtEnd: (r.hold ?? []).reduce((a, h) => a + h.heldAtEnd, 0),
    heldMean: (r.hold ?? []).reduce((a, h) => a + h.heldMean, 0),
    held: (r.hold ?? []).reduce((a, h) => a + h.held, 0),
  };
}

/**
 * The scene is derived from the network, not from the result: applicability of
 * a law is set by the CONSTRUCTION.
 *
 * ⚠ The flags repeat those the classes panel collects on its own
 * (`SandboxPanel`); a shared helper in `sandbox.ts` is deliberately not
 * introduced. Any divergence is caught by a test on a concrete network.
 */
export function sceneOf(net: SandboxNet): BalanceScene {
  const serversById: Record<string, number> = {};
  // the result also carries hidden approval steps — their server counts come from the expanded network
  for (const s of expandHidden(net).stations) serversById[s.id] = s.servers;
  return {
    hasFork: (net.forks?.length ?? 0) > 0 || (net.joins?.length ?? 0) > 0,
    hasStaffing: net.stations.some((s) => s.staffing !== undefined),
    sourceCv: net.source.cv,
    hasClasses: (net.source.classes?.length ?? 0) > 0,
    lossyNet: (net.source.patienceMean ?? 0) > 0
      || net.stations.some((s) => s.inputCap !== undefined || s.out.some((e) => e.retry !== undefined))
      || net.stations.some((s) => (s.patienceMean ?? 0) > 0),
    hasPool: net.stations.some((s) => s.staffedBy === 'pool') || (net.resources?.length ?? 0) > 0,
    hasMultitask: (net.resources ?? []).some((r) => (r.concurrency ?? 1) > 1),
    hasGate: (net.rules?.length ?? 0) > 0,
    serversById,
  };
}

/* ─────────────────── Law 2: flow balance ─────────────────── */

/**
 * ARRIVED = DEPARTED + Δqueue + abandoned + rejected + DLQ.
 *
 * The residual `Δ` is the implied growth of work in progress over the window,
 * and by itself it is NOT an error: an undrained system honestly grows its
 * queue. A second, INDEPENDENT quantity — the measured occupancy integral
 * `Lsystem` — tells "growing" from "lost in the bookkeeping": accumulating Δ
 * with a mean below Δ/2 is physically impossible.
 *
 * Computed on the WORST replication, not on the sum: a sum lets two
 * replications with opposite signs cancel out and show zero where there is no
 * convergence.
 */
export function flowCheck(reps: RunResult[], scene: BalanceScene): LawCheck {
  const title = 'Баланс потока: вошло = вышло + ушли + отказ + DLQ + Δочередь';
  if (reps.length === 0) {
    return {
      id: 'flow', title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: FLOW_TOL, status: 'n/a',
      basis: 'реплик: 0',
      text: 'Прогона нет — сверять нечего. Нажми ▶ Прогон.',
    };
  }
  const terms = reps.map(flowTerms);
  const totalArrivals = terms.reduce((a, t) => a + t.arrivals, 0);
  if (totalArrivals === 0) {
    return {
      id: 'flow', title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: FLOW_TOL, status: 'n/a',
      basis: `реплик: ${reps.length}; вошло за окно: 0`,
      text: 'Нет данных: за окно в систему не вошло НИ ОДНОЙ заявки — баланс не из чего составить. '
        + 'Ноль здесь означал бы «сходится», а сходиться нечему.',
    };
  }
  /**
   * 🔴 On a network with assembly the DLQ mixes PARENTS and BRANCHES: a dead
   * branch is a part of the work, not a customer request, and must not be
   * subtracted from the request flow. A plausible number here is worse than
   * refusing to compute.
   */
  if (scene.hasFork && terms.some((t) => t.dlq > 0)) {
    return {
      id: 'flow', title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: NaN, status: 'n/a',
      basis: `реплик: ${reps.length}; вошло ${totalArrivals} родителей, в DLQ ${terms.reduce((a, t) => a + t.dlq, 0)} сущностей (родители и ветви вперемешку)`,
      text: 'Закон НЕПРИМЕНИМ на этой сцене: в сети есть сборка, а счётчик DLQ считает и родителей, '
        + 'и ветви. Ветвь — это часть работы, а не заявка клиента; вычесть её из потока заявок значит '
        + 'получить правдоподобное и неверное число. Убери DLQ с ветвей — и баланс станет считаемым.',
    };
  }

  let worst = terms[0]!;
  let worstRel = Math.abs(terms[0]!.delta) / Math.max(1, terms[0]!.arrivals);
  for (const t of terms) {
    const r = Math.abs(t.delta) / Math.max(1, t.arrivals);
    if (r > worstRel) { worstRel = r; worst = t; }
  }
  const held = worst.heldAtEnd > 0
    ? ` Снаружи, не войдя, ждут ещё ${worst.heldAtEnd.toFixed(0)} заявок (верёвка) — в баланс они не входят.`
    : '';
  const sum = `${worst.arrivals.toFixed(0)} = ${worst.departures.toFixed(0)} + ${worst.abandoned.toFixed(0)}`
    + ` + ${worst.dropped.toFixed(0)} + ${worst.dlq.toFixed(0)}`
    + (worst.abortedParents > 0 ? ` + ${worst.abortedParents.toFixed(0)} (сборка провалена)` : '')
    + ` + Δ${worst.delta >= 0 ? '+' : ''}${worst.delta.toFixed(0)}`;
  const basis = `худшая из ${reps.length} реплик: вошло ${worst.arrivals.toFixed(0)} заявок за окно ${num(worst.windowLen, 0)};`
    + ` среднее число в системе L=${num(worst.Lsystem)}`;

  if (worstRel <= FLOW_TOL) {
    return {
      id: 'flow', title, gap: worstRel, role: 'закон', gapKind: 'невязка', threshold: FLOW_TOL, status: 'ok',
      basis,
      text: `✅ сходится: ${sum}. Невязка ${pct(worstRel)} ≤ ${pct(FLOW_TOL)} — это Δ незавершёнки на границах окна `
        + `(${Math.abs(worst.delta).toFixed(0)} заявок).${held}`,
    };
  }

  // the residual is large — but a growing queue explains it LEGITIMATELY. Verify with
  // a second, independent measurement: the occupancy integral.
  const need = Math.abs(worst.delta) / 2;
  const coherence = worst.Lsystem > 0 ? need / worst.Lsystem : Infinity;
  if (coherence <= WIP_COHERENCE_MAX) {
    return {
      id: 'flow', title, gap: worstRel, role: 'закон', gapKind: 'невязка', threshold: FLOW_TOL, status: 'warn',
      basis,
      text: `🟡 система НЕ дренирована: ${sum}. За окно в ней осело ${worst.delta.toFixed(0)} заявок `
        + `(${pct(worstRel)} от вошедших). Это НЕ ошибка учёта: чтобы накопить столько, среднее число в системе `
        + `обязано быть ≥ ${num(need, 1)}, а замерено ${num(worst.Lsystem)} — сходится. `
        + `Следствие: закон Литтла на этом окне рвётся, окно закрыто не полностью.${held}`,
    };
  }
  return {
    id: 'flow', title, gap: worstRel, role: 'закон', gapKind: 'невязка', threshold: FLOW_TOL, status: 'fail',
    basis,
    text: `🔴 РАСХОДИТСЯ: ${sum}. Счётчики утверждают, что за окно осело ${worst.delta.toFixed(0)} заявок `
      + `(${pct(worstRel)} от вошедших), но чтобы их накопить, среднее число в системе обязано быть ≥ ${num(need, 1)}, `
      + `а замерено ${num(worst.Lsystem)} — в ${num(coherence, 1)} раза меньше. Так не бывает: это ошибка УЧЁТА, `
      + `а не свойство сцены. Ищи заявку, которая ушла, но из счётчиков не вычтена (или вошла дважды).${held}`,
  };
}

/* ─────────── Law 2b: WHERE the work in progress sits ─────────── */

/**
 * `L of the system = Σ over stations (queue + busy servers + blocked) +
 * waiting out a retry pause`.
 *
 * Why a separate row: the engine computes event counters and the occupancy
 * integral along DIFFERENT paths, and there is a class of bugs that flow
 * balance cannot catch BY CONSTRUCTION — "phantom WIP": a request has left
 * (the counters agree) but was not subtracted from the number in the system.
 * Then L grows while the flow balances. Here that bug becomes visible: the sum
 * over the places where a request can PHYSICALLY sit stops matching the total
 * number in the system.
 *
 * ⚠ The result has no busy-server count — only the share `rho`; the server
 * count is taken from the NETWORK (or `serversMean` under a shift schedule).
 * So the check refuses where the denominator does not belong to the station: a
 * shared people pool and multitasking (a person's occupancy ≠ number of
 * requests), and also assembly (branches sit in stations but are not part of
 * `Lsystem` — counting them would overstate).
 */
export function wipPlacementCheck(reps: RunResult[], scene: BalanceScene): LawCheck {
  const title = 'Баланс WIP: L системы = Σ по станциям (очередь + в работе + блокировка) + на дорогах';
  if (reps.length === 0) {
    return {
      id: 'wip-placement', title, gap: NaN, role: 'структура', gapKind: 'невязка', threshold: WIP_PLACEMENT_TOL, status: 'n/a',
      basis: 'реплик: 0', text: 'Прогона нет — сверять нечего. Нажми ▶ Прогон.',
    };
  }
  if (scene.hasFork) {
    return {
      id: 'wip-placement', title, gap: NaN, role: 'структура', gapKind: 'невязка', threshold: NaN, status: 'n/a',
      basis: `реплик: ${reps.length}; в сети есть барьер`,
      text: 'Закон НЕПРИМЕНИМ: в сети есть сборка. Ветви стоят в очередях станций, но в число заявок '
        + 'в системе не входят (считается по РОДИТЕЛЯМ) — сумма по станциям здесь заведомо больше, '
        + 'и «невязка» показывала бы ветви, а не ошибку.',
    };
  }
  if (scene.hasPool || scene.hasMultitask) {
    return {
      id: 'wip-placement', title, gap: NaN, role: 'структура', gapKind: 'невязка', threshold: NaN, status: 'n/a',
      basis: `реплик: ${reps.length}; ${scene.hasMultitask ? 'многозадачность' : 'общий пул людей'}`,
      text: 'Закон НЕПРИМЕНИМ: приборы станции ей не принадлежат. При общем пуле «сколько приборов занято» '
        + 'не определено (людей делят станции), при многозадачности занятость человека не равна числу '
        + 'заявок в работе. Считать по ρ·c здесь нельзя — знаменателя нет.',
    };
  }

  let worstGap = -1; let wi = -1; let wL = NaN; let wSum = NaN; let wParts = '';
  for (let i = 0; i < reps.length; i++) {
    const r = reps[i]!;
    let sum = 0;
    let bad = '';
    const parts: string[] = [];
    for (const s of r.stations) {
      /**
       * 🔴 EACH CONJUNCT HERE CATCHES SOMETHING OF ITS OWN, and "not computed" must
       * be a REFUSAL, not a skipped replication: without an explicit `bad`, a
       * replication with NaN silently dropped out of the maximum and the law printed
       * ✅ on the rest. The reason is stated in words — which station and which
       * quantity is missing.
       */
      const c = s.serversMean ?? scene.serversById[s.id] ?? NaN;
      if (!Number.isFinite(s.rho)) { bad = `у станции «${s.id}» не определена загрузка ρ`; break; }
      if (!Number.isFinite(c)) {
        bad = `у станции «${s.id}» неизвестно число приборов (её нет в сети и `
          + '`serversMean` в результате тоже нет)';
        break;
      }
      if (!Number.isFinite(s.Lq)) { bad = `у станции «${s.id}» не определена очередь Lq`; break; }
      const busy = (s.rho + s.blockedShare) * c;
      sum += s.Lq + busy;
      parts.push(`${s.id}: очередь ${num(s.Lq, 2)} + в работе ${num(busy, 2)}`);
    }
    if (bad !== '') {
      return {
        id: 'wip-placement', title, gap: NaN, role: 'структура', gapKind: 'невязка', threshold: NaN, status: 'n/a',
        basis: `реплика ${i + 1} из ${reps.length}: ${bad}`,
        text: `Нет данных: ${bad} — сумму «где стоит WIP» составить не из чего. `
          + 'Ноль здесь читался бы как «система пуста».',
      };
    }
    const backoff = r.windowLen > 0 ? r.retry.backoffTime / r.windowLen : 0;
    if (backoff > 0) parts.push(`пауза повтора ${num(backoff, 2)}`);
    sum += backoff;
    /*
     * Requests on "transits" (in transit, waiting for a trip/batch, waiting to be unloaded) also sit in a specific
     * place. Without them a workshop shipping in batches produced 🔴 "phantom WIP 51%" on a healthy scene: L=9.50
     * against Σ over steps 4.61, the difference being exactly the requests waiting for a batch.
     */
    for (const t of r.transits ?? []) {
      const onRoad = t.inTransitMean + (t.heldMean ?? 0) + t.blockedMean;
      if (!Number.isFinite(onRoad)) { bad = `у дороги «${t.id}» не определено число в пути`; break; }
      sum += onRoad;
      parts.push(`${t.id}: в пути и ждут ${num(onRoad, 2)}`);
    }
    if (bad !== '') {
      return {
        id: 'wip-placement', title, gap: NaN, role: 'структура', gapKind: 'невязка', threshold: NaN, status: 'n/a',
        basis: `реплика ${i + 1} из ${reps.length}: ${bad}`,
        text: `Нет данных: ${bad} — сумму «где стоит WIP» составить не из чего. `
          + 'Ноль здесь читался бы как «система пуста».',
      };
    }
    const g = relGap(r.Lsystem, sum);
    if (Number.isFinite(g) && g > worstGap) {
      worstGap = g; wL = r.Lsystem; wSum = sum; wParts = parts.join('; '); wi = i;
    }
  }
  /**
   * 🔴 THE DENOMINATOR IS BUILT AFTER CHECKING that anything was computed at all.
   * Previously `basis` was built before that and, on the "no data" branch,
   * printed "худшая из 3 реплик; слагаемые: " — an empty tail, a caption with no
   * content. A `basis.length > 8` test let that through.
   */
  if (!Number.isFinite(worstGap) || worstGap < 0 || wi < 0) {
    return {
      id: 'wip-placement', title, gap: NaN, role: 'структура', gapKind: 'невязка', threshold: WIP_PLACEMENT_TOL, status: 'n/a',
      basis: `реплик ${reps.length}; ни на одной не сошлись L и сумма по станциям (обе величины NaN либо нули)`,
      text: 'Нет данных: ни L, ни сумма по станциям не посчитались. Ноль здесь читался бы как «сошлось», '
        + 'а сходиться нечему.',
    };
  }
  const basis = `худшая из ${reps.length} реплик (№${wi + 1}); слагаемые: ${wParts}`;
  const pair = `L=${num(wL)} против Σ=${num(wSum)}`;
  /**
   * On a rope scene the row below says "N requests are waiting outside", and
   * without this note ✅ reads as contradicting the neighbouring badge. Their
   * denominators differ: those waiting OUTSIDE are not part of `totalInSystem`,
   * so the per-station sum is right not to count them. Staying silent would
   * recreate the "verdict contradicts its own badge" defect.
   */
  const heldOut = reps.reduce((a, r) => a + (r.hold ?? []).reduce((b, h) => b + h.heldMean, 0), 0) / reps.length;
  const gateNote = heldOut > 0
    ? ` Ждущие СНАРУЖИ (верёвка, в среднем ${num(heldOut)}) сюда НЕ входят и входить не должны: `
      + 'в число заявок в системе они не попадают, пока их не впустили — знаменатель у этой строки '
      + 'и у строки Литтла разный.'
    : '';
  if (worstGap <= WIP_PLACEMENT_TOL) {
    return {
      id: 'wip-placement', title, gap: worstGap, role: 'структура', gapKind: 'невязка', threshold: WIP_PLACEMENT_TOL, status: 'ok', basis,
      text: `✅ сходится: ${pair}, невязка ${pct(worstGap)} ≤ ${pct(WIP_PLACEMENT_TOL)}. Каждая заявка в системе `
        + `стоит в конкретном месте — фантомной незавершёнки нет.${gateNote}`,
    };
  }
  return {
    id: 'wip-placement', title, gap: worstGap, role: 'структура', gapKind: 'невязка', threshold: WIP_PLACEMENT_TOL, status: 'fail', basis,
    text: `🔴 РАСХОДИТСЯ: ${pair}, невязка ${pct(worstGap)} > ${pct(WIP_PLACEMENT_TOL)}. `
      + (wL > wSum
        ? 'В системе числится больше заявок, чем стоит по местам: это ФАНТОМНАЯ незавершёнка — заявка ушла, '
          + 'а из числа находящихся в системе не вычтена.'
        : 'По местам стоит больше заявок, чем числится в системе: кого-то посчитали дважды либо забыли '
          + 'учесть на входе.')
      + gateNote,
  };
}

/* ─────────────── Law 1: Little's law for the system ─────────────── */

/**
 * `L = λ·W`. The subtlety this whole module exists for: `W` (leadMean) is
 * measured ONLY over requests that reached the exit, while `L` counts EVERYONE
 * who was in the system. Therefore:
 *
 * • with losses (patience / buffer rejection / DLQ) the equality is wrong BY
 *   CONSTRUCTION — the denominators differ. The weakened form `L ≥ λ·W` is
 *   checked instead (lost requests add time but yield no departure).
 * • for an undrained system (Little's law holds for a stationary one) the
 *   equality breaks on a finite window: measured at ρ=1.15 — 11.7…12.6%.
 *
 * 🔴 ROPE: `L` DOES NOT COUNT THE SAME REQUESTS AS `W`. The engine sets `entry`
 * at the request's ARRIVAL and does `totalInSystem++` at ADMISSION. Under a
 * rope rule (DBR/CONWIP) the request waits OUTSIDE between those two moments:
 * its wait goes into `W` but not into `L`. Measured on the scene
 * `S1 τ=1 c=1, λ=0.9, rope wip>5/<2`: L=3.122 against λ·W=10.415 — a residual
 * of 58…70% on SIX seeds in a row, and the report printed "🔴 МОДЕЛЬ
 * ПРОТИВОРЕЧИТ СЕБЕ… объяснить нечем" (the model contradicts itself, no
 * explanation) on a PERFECTLY HEALTHY engine, with the reason shown one row
 * above on the same screen ("11 more requests are waiting outside").
 *
 * The cure is not a disclaimer but an HONEST DENOMINATOR: on average
 * `heldMean` requests wait outside, and the extended form
 * `L + waiting_outside = λ·W` is THE SAME law applied to the system together
 * with its waiting room. MEASUREMENT (6 seeds × 3 replications = 18 runs of the
 * same scene): the residual of the extended form is 0.001…1.03%, i.e. 60× below
 * the threshold and 70× below the former "failure". The law REMAINS a
 * detector: the equality is two-sided.
 */
export function littleSystemCheck(reps: RunResult[], flow: LawCheck, scene: BalanceScene): LawCheck {
  const title = 'Литтл по системе: L = λ·W';
  if (reps.length === 0) {
    return {
      id: 'little-system', title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'n/a',
      basis: 'реплик: 0', text: 'Прогона нет — сверять нечего. Нажми ▶ Прогон.',
    };
  }
  const terms = reps.map(flowTerms);
  const lost = terms.reduce((a, t) => a + t.abandoned + t.dropped + t.dlq + t.abortedParents, 0);
  const departures = terms.reduce((a, t) => a + t.departures, 0);

  if (departures === 0) {
    return {
      id: 'little-system', title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'n/a',
      basis: `реплик ${reps.length}; за окно из системы не вышла ни одна заявка`,
      text: 'Нет данных: за окно систему не покинула НИ ОДНА заявка, W замерять не на чем. '
        + 'Ноль здесь читался бы как «мгновенно», а это «не дошёл никто».',
    };
  }

  /**
   * 🔴 The worst replication — and the DENOMINATOR IS ITS OWN too. Previously
   * `basis` summed departures and losses over ALL replications ("по 18826
   * заявкам") while `text` printed the pair of numbers of ONE, the worst
   * replication. The caption solemnly confirmed a different number from the one
   * next to it — exactly the defect the `basis` field exists to prevent.
   */
  let wi = -1; let wGap = -1; let wL = NaN; let wLW = NaN;
  for (let i = 0; i < reps.length; i++) {
    const r = reps[i]!;
    // extended form: the rope's waiting room is part of the request's path, and W already counts it
    const l = r.Lsystem + terms[i]!.heldMean;
    const lw = r.throughput * r.leadMean;
    const g = relGap(l, lw);
    if (Number.isFinite(g) && g > wGap) { wGap = g; wL = l; wLW = lw; wi = i; }
  }
  if (!Number.isFinite(wGap) || wGap < 0 || wi < 0) {
    return {
      id: 'little-system', title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'n/a',
      basis: `реплик ${reps.length}; ни L, ни λ·W не посчитались`,
      text: 'Нет данных: ни L, ни λ·W не посчитались на этом прогоне.',
    };
  }
  const wt = terms[wi]!;
  const wLost = wt.abandoned + wt.dropped + wt.dlq + wt.abortedParents;
  const gate = wt.heldMean > 0
    ? `; из L ${num(wt.Lsystem)} внутри системы + ${num(wt.heldMean)} в среднем ждут СНАРУЖИ (верёвка придержала `
      + `${wt.held.toFixed(0)} заявок за окно) — W считает и это ожидание, поэтому оно обязано стоять в L`
    : '';
  const basis = `худшая из ${reps.length} реплик (№${wi + 1}): L — по интегралу числа в системе; `
    + `W — по ${wt.departures.toFixed(0)} заявкам ЭТОЙ реплики, ДОШЕДШИМ до выхода`
    + (wLost > 0 ? `; мимо W прошли ${wLost.toFixed(0)} потерянных (ушли/отказ/DLQ)` : '')
    + gate;

  const pair = wt.heldMean > 0
    ? `L+снаружи=${num(wL)} против λ·W=${num(wLW)}`
    : `L=${num(wL)} против λ·W=${num(wLW)}`;

  if (lost > 0) {
    // weakened form: lost requests add time but yield no departure
    const ok = wL >= wLW * (1 - LITTLE_TOL);
    const excess = wL > 0 ? (wL - wLW) / wL : NaN;
    /**
     * ⚠ A subtlety without which "margin 0.06%" reads as a failure: a rejection AT
     * THE ENTRY (the first station's buffer is full) spends no time in the system
     * at all, so there are losses and yet the margin is honestly zero. Reneging
     * and DLQ are the opposite.
     */
    const onlyRejects = terms.every((t) => t.abandoned + t.dlq + t.abortedParents === 0);
    const nuance = onlyRejects
      ? ' Все потери здесь — отказ буфера; заявка, отбитая НА ВХОДЕ, времени в системе не проводит, '
        + 'поэтому запас может быть и нулевым — это не поломка.'
      : '';
    /**
     * 🔴 THE KEY ADMISSION OF THIS BRANCH, WITHOUT WHICH ITS VERY LOOK MISLEADS.
     *
     * The one-sided form `L ≥ λ·W` is MONOTONE IN THE WRONG DIRECTION: inflating
     * `L` NEVER violates it. So on any scene with losses this law catches exactly
     * one class of bugs (a flip, where L turns out SMALLER) and is blind to the
     * opposite one — phantom work in progress.
     *
     * MEASUREMENT (a mutation of the ENGINE, not of the result object): removing
     * `totalInSystem--` in `abandonEntity` — on the patience scene L grows from
     * 1.219 to 1252.677 (×1027), while this row stays 🟡 with a "margin of
     * 99.9%", i.e. it looks BETTER than on a healthy engine.
     *
     * The full form CANNOT be computed here: the engine does not export the time in
     * system of lost requests (`RunResult` gives `leadMean` only for those that
     * reached the exit), and without it `λ_all·W_all` cannot be formed. So instead
     * of a quiet tick there is plain text, "in this direction the law is NOT a
     * detector", pointing to the row that is one: `wipPlacementCheck` (the same
     * mutation measures 🔴 99.90% there).
     */
    const blind = ' ⚠ В ЭТУ СТОРОНУ ЗАКОН НЕ ДЕТЕКТОР: неравенство монотонно, и раздувание L его не нарушит '
      + 'НИКОГДА (замер: мутация движка «ушедший из числа в системе не вычтен» подняла L в 1027 раз, '
      + 'а запас здесь стал только больше). Полную форму посчитать нечем — времени в системе у ушедших '
      + 'движок не отдаёт. Фантомную незавершёнку ловит строка «Баланс WIP» ниже, смотреть надо её.';
    return {
      id: 'little-system', title, gap: excess, role: 'закон', gapKind: 'запас', threshold: NaN, status: ok ? 'warn' : 'fail', basis,
      text: ok
        ? `🟡 в ПОЛНОЙ форме неприменим: заявки теряются (${lost.toFixed(0)} шт.), а W замерено только по `
          + `${departures.toFixed(0)} дошедшим — знаменатели разные, и равенство обязано ломаться. `
          + `Проверяем ослабленную форму L ≥ λ·W: ${pair} ✅ (запас ${pct(excess)}). `
          + `Ушедшие занимали систему, но выхода не дали — ровно поэтому L больше.${nuance}${blind}`
        : `🔴 нарушена даже ОСЛАБЛЕННАЯ форма L ≥ λ·W: ${pair}. Потерянные заявки (${lost.toFixed(0)} шт.) `
          + 'обязаны увеличивать L, а не уменьшать: время в системе они провели, а выхода не дали. '
          + 'Это противоречие между интегралом занятости и счётчиком уходов.',
    };
  }

  /**
   * There is a rope but no data on held requests: the rule is declared in the
   * network, yet `hold` in the result is empty (an old export, an engine without
   * the metric). This must not pass in silence — otherwise the same false 🔴
   * "no explanation" comes back.
   */
  if (scene.hasGate && terms.every((t) => t.heldMean === 0 && t.held === 0) && wGap > LITTLE_TOL) {
    return {
      id: 'little-system', title, gap: wGap, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'n/a', basis,
      text: `Закон НЕПРИМЕНИМ: в сети есть правило-верёвка, а замера «сколько ждут снаружи» в результате нет. `
        + `W считает ожидание ДО впуска, L — только после, и без ${'`heldMean`'} их не свести: ${pair}, `
        + `расхождение ${pct(wGap)} объясняется знаменателями, а не ошибкой. Прогони заново — движок отдаёт `
        + 'метрику удержания вместе с правилами.',
    };
  }

  if (flow.status === 'warn') {
    return {
      id: 'little-system', title, gap: wGap, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'warn', basis,
      text: `🟡 неприменим на этом окне: система не дренирована (см. баланс потока выше). ${pair}, `
        + `невязка ${pct(wGap)}. Заявки, которые вошли и не вышли, в L есть, а в W их нет — Литтл верен для `
        + 'СТАЦИОНАРНОЙ дренированной системы, при ρ→1 на конечном окне он рвётся. Считать это ошибкой модели нельзя, '
        + 'а читать L как «столько же будет завтра» — тем более.',
    };
  }

  const ropeNote = wt.heldMean > 0
    ? ` Ожидание СНАРУЖИ (верёвка) учтено слагаемым ${num(wt.heldMean)}: W считает время от ПРИХОДА, `
      + 'а число в системе растёт только с ВПУСКА — без этого слагаемого закон рвался бы от определения метрик, '
      + 'а не от ошибки.'
    : '';
  if (wGap <= LITTLE_TOL) {
    return {
      id: 'little-system', title, gap: wGap, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'ok', basis,
      text: `✅ сходится: ${pair}, невязка ${pct(wGap)} ≤ ${pct(LITTLE_TOL)} (худшая из ${reps.length} реплик). `
        + `Система дренирована и потерь нет — форма закона полная.${ropeNote}`,
    };
  }
  return {
    id: 'little-system', title, gap: wGap, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'fail', basis,
    text: `🔴 РАСХОДИТСЯ: ${pair}, невязка ${pct(wGap)} > ${pct(LITTLE_TOL)}. Объяснить нечем: потерь нет, `
      + 'система дренирована (баланс потока сошёлся), окно закрыто'
      + (wt.heldMean > 0 ? ', ждущие снаружи в L уже добавлены' : '')
      + '. Значит расходятся сами замеры — '
      + 'интеграл числа в системе против пары «пропускная способность × время прохода».',
  };
}

/* ─────────────── Law 1b: Little's law per station ─────────────── */

/**
 * `Lq = λ_q·Wq` at each station. The same trap, only nastier: `Wq` is measured
 * OVER THOSE WHO GOT SERVED (`served`), while `Lq` counts everyone who queued,
 * including those who left before being served. MEASUREMENT on the patience
 * scene: the residual is 38…41% with λ=served, 15…18% with λ=served+reneged —
 * so it cannot be fixed by swapping the denominator; inapplicability must be
 * declared.
 */
/** Up to what residual a step's closed hours explain a Little's-law discrepancy as an edge effect. */
export const CLOSURE_TOL = 0.15;

export function littleStationChecks(reps: RunResult[], flow: LawCheck): LawCheck[] {
  if (reps.length === 0) return [];
  const ids: string[] = [];
  for (const st of reps[0]!.stations) ids.push(st.id);
  return ids.map((id) => {
    const ms = reps.map((r) => r.stations.find((s) => s.id === id)).filter((s) => s !== undefined);
    const title = `Литтл на станции «${id}»: Lq = λ·Wq`;
    if (ms.length === 0) {
      return {
        id: `little-station-${id}`, title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'n/a' as const,
        basis: 'станции нет в результате', text: 'Нет данных: станция не встретилась ни в одной реплике.',
      };
    }
    const served = ms.reduce((a, m) => a + m!.served, 0);
    const abandoned = ms.reduce((a, m) => a + (m!.abandoned ?? 0), 0);
    const rhoMax = Math.max(...ms.map((m) => (Number.isFinite(m!.rho) ? m!.rho : 0)));

    if (served === 0) {
      return {
        id: `little-station-${id}`, title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'n/a' as const,
        basis: `реплик ${reps.length}; на «${id}» за окно не взято в обслуживание ни одной заявки`,
        text: `Нет данных: на «${id}» за окно не взято в обслуживание ни одной заявки. Wq не определён — `
          + 'ноль здесь читался бы как «не ждут вовсе».',
      };
    }

    /**
     * The worst replication — and the denominator is ITS OWN. Also, each
     * replication's λ uses ITS OWN window (`r.windowLen`), not that of `reps[0]`:
     * window lengths coincide only as long as nobody gives replications different
     * horizons, and that silent assumption would cost a wrong λ for every
     * replication but the first.
     */
    let wi = -1; let wGap = -1; let wLq = NaN; let wLW = NaN;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i]!;
      const lam = m.served / (reps[i]!.windowLen || NaN);
      const lw = lam * m.Wq;
      const g = relGap(m.Lq, lw);
      if (Number.isFinite(g) && g > wGap) { wGap = g; wLq = m.Lq; wLW = lw; wi = i; }
    }

    /**
     * 🔴 THE "NO DATA" GUARD (`littleSystemCheck` has the same one).
     *
     * If a station's queue is ALWAYS empty (`Lq=0`, `Wq=0`), `relGap(0,0)` gives
     * NaN on every replication, `wGap` keeps its initial `-1` and would calmly pass
     * `wGap <= LITTLE_TOL` — the station would print
     * "✅ сходится: Lq=— против λ·Wq=—, невязка -100.00% ≤ 3.00%".
     * Repro — an ordinary network: `S1 τ=1,cv=1,c=1 → S2`, `S2 τ=0.01,cv=0,c=50`,
     * λ=0.8. A solid-looking caption "по 16791 заявкам" stood next to it — the
     * denominator was real, but the law was not evaluated at all. This is the
     * "worst kind of lie" from the module header: a tick confirming something
     * that was never checked.
     */
    if (wi < 0 || !Number.isFinite(wGap) || wGap < 0) {
      return {
        id: `little-station-${id}`, title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'n/a' as const,
        basis: `реплик ${reps.length}; обслужено ${served.toFixed(0)}, но очередь на «${id}» пуста на каждой реплике `
          + '(Lq и λ·Wq оба нули) — сравнивать нечего',
        text: `Нет данных: на «${id}» никто ни разу не ждал — Lq=0 и Wq=0 на всех репликах, `
          + 'а 0 против 0 это НЕ «сошлось», это «закон не считался». Станция обслуживает быстрее, '
          + 'чем к ней приходят; проверять Литтла тут не на чем.',
      };
    }
    const wm = ms[wi]!;
    const basis = `худшая из ${reps.length} реплик (№${wi + 1}): Wq — по ${wm.served.toFixed(0)} заявкам ЭТОЙ реплики, `
      + 'ВЗЯТЫМ В ОБСЛУЖИВАНИЕ'
      + ((wm.abandoned ?? 0) > 0 ? `; ушли не дождавшись ${(wm.abandoned ?? 0).toFixed(0)} — их ожидание в Wq НЕ попало` : '')
      + `; Lq — по всем, кто стоял; окно ${num(reps[wi]!.windowLen, 0)}`;
    const pair = `Lq=${num(wLq)} против λ·Wq=${num(wLW)}`;

    if (abandoned > 0) {
      const ok = wLq >= wLW * (1 - LITTLE_TOL);
      const excess = wLq > 0 ? (wLq - wLW) / wLq : NaN;
      return {
        id: `little-station-${id}`, title, gap: excess, role: 'закон', gapKind: 'невязка', threshold: NaN, status: ok ? 'warn' as const : 'fail' as const, basis,
        text: ok
          ? `🟡 в ПОЛНОЙ форме неприменим: с «${id}» ушли не дождавшись ${abandoned.toFixed(0)} заявок. `
            + `Wq посчитан по ${served.toFixed(0)} ДОЖДАВШИМСЯ, а Lq — по всем стоявшим: это разные знаменатели, `
            + `и подстановка λ=(обслужено+ушли) их не примиряет (замер: 41% и 18% невязки). `
            + `Ослабленная форма Lq ≥ λ·Wq: ${pair} ✅ — ушедшие тоже занимали очередь. `
            + '⚠ В ЭТУ СТОРОНУ ЗАКОН НЕ ДЕТЕКТОР: неравенство монотонно, раздувание Lq его не нарушит никогда. '
            + 'Фантомную незавершёнку ловит строка «Баланс WIP».'
          : `🔴 нарушена даже ОСЛАБЛЕННАЯ форма Lq ≥ λ·Wq: ${pair}. Ушедшие (${abandoned.toFixed(0)}) стояли в очереди `
            + 'и обязаны увеличивать Lq, а не уменьшать.',
      };
    }

    if (rhoMax >= SATURATED_RHO || flow.status === 'warn') {
      // the reason is EITHER station saturation OR an undrained system; the text names the right one (otherwise a step
      // with ρ=0.072 would print "насыщена (ρ=0.072 ≥ 0.995)", contradicting itself)
      const why = rhoMax >= SATURATED_RHO
        ? `станция насыщена (ρ=${num(rhoMax)} ≥ ${SATURATED_RHO}) — очередь не стационарна, и на конечном окне равенство рвётся`
        : 'система не опустела к концу окна (см. баланс потока) — часть заявок ещё в пути, и на конечном окне равенство рвётся';
      return {
        id: `little-station-${id}`, title, gap: wGap, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'warn' as const, basis,
        text: `🟡 неприменим на этом окне: ${why}. ${pair}, невязка ${pct(wGap)}. `
          + 'Ждущие на конец окна в Lq есть, а их ожидание в Wq ещё не записано.',
      };
    }
    /**
     * 🔴 THE BAND WHERE A SINGLE WINDOW DECIDES NOTHING. With only the 0.995
     * threshold (calibrated WITHOUT a ρ=1 scene), at λ=1.0 the measured ρ̂ falls in
     * 0.9643…1.0000, i.e. on both sides of the threshold, and the seed flipped the
     * verdict: seed 7 (ρ̂=0.9839) gave ✅ and "Сошлось 3 из 4", seed 777
     * (ρ̂=1.0000) gave 🟡 and "0 из 4". The green tick was the luck of the draw.
     */
    if (rhoMax >= RHO_UNRELIABLE) {
      return {
        id: `little-station-${id}`, title, gap: wGap, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'warn' as const, basis,
        text: `🟡 на этом окне не проверяем: ρ=${num(rhoMax)} ≥ ${RHO_UNRELIABLE} — станция у границы устойчивости, `
          + `и замер ρ по ОДНОМУ окну не отличает 0.95 от 1.00 (замер на λ=1.0: ρ̂ гуляет 0.9643…1.0000 по сидам). `
          + `${pair}, невязка ${pct(wGap)} — число посчиталось, но подтверждать им нечего: при ρ→1 стационарного `
          + 'распределения нет, и ✅ здесь означал бы обещание, которого окно не выдерживает. Нужен ответ — '
          + 'удлиняй горизонт или снижай загрузку.',
      };
    }
    if (wGap <= LITTLE_TOL) {
      return {
        id: `little-station-${id}`, title, gap: wGap, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'ok' as const, basis,
        text: `✅ сходится: ${pair}, невязка ${pct(wGap)} ≤ ${pct(LITTLE_TOL)}.`,
      };
    }
    /*
     * A step can be CLOSED (a shift with 0 people) — whoever missed closing time waits until morning, and these long
     * waits are cut off by the window edges. Measured on the clinic case: residual 7.66% (6 weeks) → 1.61% (30) →
     * 0.40% (120) — it falls as ~1/window, so the engine is right. The edge effect explains a residual up to
     * CLOSURE_TOL; anything larger is still 🔴.
     */
    const closed = ms.some((m) => (m!.waitCause?.offShift ?? 0) > 0.05);
    if (closed && wGap <= CLOSURE_TOL) {
      return {
        id: `little-station-${id}`, title, gap: wGap, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'warn' as const, basis,
        text: `🟡 с оговоркой: у «${id}» бывают закрытые часы — кто не успел до закрытия, ждёт открытия, и такие долгие `
          + `ожидания режут края окна. ${pair}, невязка ${pct(wGap)}: краевой эффект, падает с длиной окна — удлини горизонт, `
          + 'чтобы подтвердить.',
      };
    }
    return {
      id: `little-station-${id}`, title, gap: wGap, role: 'закон', gapKind: 'невязка', threshold: LITTLE_TOL, status: 'fail' as const, basis,
      text: `🔴 РАСХОДИТСЯ: ${pair}, невязка ${pct(wGap)} > ${pct(LITTLE_TOL)}. Уходов с «${id}» нет, станция не `
        + 'насыщена — объяснить сценой нечем: расходятся интеграл очереди и записанные ожидания.',
    };
  });
}

/* ─────────────── Law 3: conservation across classes ─────────────── */

/**
 * Mean Wq of a class over replications — averaged ONLY over replications WITH
 * DATA, and their count is returned alongside: a class that was never served
 * must yield NaN, not zero.
 */
export function measuredWqByClass(
  reps: RunResult[], stationId: string,
): { wq: Record<string, number>; repsWithData: Record<string, number>; served: Record<string, number> } {
  const wq: Record<string, number> = {};
  const repsWithData: Record<string, number> = {};
  const served: Record<string, number> = {};
  const first = reps[0]?.stations.find((s) => s.id === stationId);
  for (const c of first?.byClass ?? []) {
    let sum = 0; let n = 0; let sv = 0;
    for (const r of reps) {
      const cc = r.stations.find((s) => s.id === stationId)?.byClass?.find((x) => x.id === c.id);
      if (cc === undefined) continue;
      sv += cc.served;
      if (Number.isFinite(cc.Wq)) { sum += cc.Wq; n++; }
    }
    wq[c.id] = n > 0 ? sum / n : NaN;
    repsWithData[c.id] = n;
    served[c.id] = sv;
  }
  return { wq, repsWithData, served };
}

/**
 * Kleinrock's conservation law `Σ ρ_k·Wq_k = ρ·R/(1−ρ)` — lifted into the common report.
 *
 * The limits of the law are NOT rediscovered here: the verdict and the list of
 * "what breaks the assumptions on this scene" come from
 * `sandbox.conservationVerdict` / `conservationBreakers` (already backed by
 * measurement there: lognormal arrivals give ~14% against ~2% for Poisson;
 * with preemption ~3.8% — a property of the discipline). The only addition is
 * what the classes block lacked: an explicit refusal when there are no classes
 * at all.
 */
export function conservationLawCheck(net: SandboxNet, reps: RunResult[]): LawCheck {
  const title = 'Сохранение по классам: Σ ρ_k·Wq_k = ρ·R/(1−ρ)';
  if (reps.length === 0) {
    return {
      id: 'conservation', title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: NaN, status: 'n/a',
      basis: 'реплик: 0', text: 'Прогона нет — сверять нечего. Нажми ▶ Прогон.',
    };
  }
  // the conservation law is derived for stationary arrivals in a single stream
  if ((net.source.classes ?? []).some((c) => c.profile !== undefined)) {
    return {
      id: 'conservation', title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: NaN, status: 'n/a',
      basis: 'у класса свой профиль λ(t)', text: 'Закон Клейнрока выведен для стационарного входа одним потоком, а у класса свой профиль λ(t) — сверять не с чем. Судить по замеру DES.',
    };
  }
  if ((net.source.classes?.length ?? 0) < 2) {
    const n = net.source.classes?.length ?? 0;
    return {
      id: 'conservation', title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: NaN, status: 'n/a',
      basis: `классов у источника: ${n}`,
      text: `Закон НЕПРИМЕНИМ: классов ${n === 0 ? 'нет' : 'всего один'}, сумма Σ ρ_k·Wq_k вырождается в одно `
        + 'слагаемое и не проверяет НИЧЕГО — приоритету нечего перекладывать. Заведи два класса и более '
        + 'у источника (◍ SRC → «классы»), и закон станет проверяемым.',
    };
  }
  // stations with a per-class breakdown
  const withClasses = (reps[0]?.stations ?? []).filter((s) => s.byClass !== undefined);
  if (withClasses.length === 0) {
    return {
      id: 'conservation', title, gap: NaN, role: 'закон', gapKind: 'невязка', threshold: NaN, status: 'n/a',
      basis: `классов у источника: ${net.source.classes!.length}; станций с разрезом по классам: 0`,
      text: 'Закон НЕПРИМЕНИМ: классы объявлены, но ни на одной станции разреза по классам в результате нет — '
        + 'сверять сумму не с чем.',
    };
  }
  /**
   * Take the WORST station, not the first: on a tandem the UI once showed a
   * station with a 13.6% residual while its neighbour with 205% was simply not
   * drawn. Order of "badness": diverged → not applicable → converged; within a
   * group — by residual.
   */
  interface Cand { st: string; gap: number; text: string; status: LawStatus; basis: string }
  const cands: Cand[] = [];
  // the scene is a property of the NETWORK, not of a station: computing it inside the loop
  // would re-parse all stations and resources for every station
  const scene = sceneOf(net);
  for (const st of withClasses) {
    const { wq, repsWithData, served } = measuredWqByClass(reps, st.id);
    const denom = Object.keys(wq)
      .map((k) => `${k}: обслужено ${served[k]?.toFixed(0) ?? '0'}, реплик с данными ${repsWithData[k] ?? 0}/${reps.length}`)
      .join('; ');
    let cons: ReturnType<typeof classConservationOfMeasured> = null;
    let thrown: string | null = null;
    try {
      cons = classConservationOfMeasured(net, wq, st.id);
    } catch (e) {
      thrown = e instanceof Error ? e.message : String(e);
    }
    if (thrown !== null || cons === null || cons.applicable !== true) {
      const reason = thrown ?? cons?.reason ?? 'эталон по классам на этой сцене не строится';
      cands.push({
        st: st.id, gap: NaN, status: 'n/a',
        basis: `станция «${st.id}» — ${denom}`,
        text: `Закон НЕПРИМЕНИМ на «${st.id}»: ${reason}`,
      });
      continue;
    }
    const atEntry = st.id === sourceRoute(net);
    const v = conservationVerdict(cons.gap, {
      atEntry,
      lossesHere: ((net.source.patienceMean ?? 0) > 0 || net.stations.some((s) => (s.patienceMean ?? 0) > 0))
        && (st.byClass ?? []).some((c) => (c.abandonedCls ?? 0) > 0),
      lossesUpstream: scene.lossyNet && !atEntry,
      staffing: scene.hasStaffing,
      sourceCv: scene.sourceCv,
    });
    cands.push({
      st: st.id,
      gap: cons.gap,
      /**
       * `conservationVerdict` distinguishes THREE states, not two: "converges"
       * (≤10%), "within the expected band" (10–25%, the price of lognormal
       * arrivals — it has `ok = true` but does not deserve a tick) and "diverges".
       * Collapsing the second into green would print ✅ where the law holds only
       * with a caveat. The 0.10 threshold is the same one used inside the verdict.
       */
      status: v.ok ? (cons.gap <= 0.10 ? 'ok' : 'warn') : 'fail',
      basis: `станция «${st.id}»: замер Σρ_k·Wq_k=${num(cons.weighted)} против инварианта ${num(cons.invariant)}; ${denom}`,
      text: `«${st.id}»: ${v.text}`,
    });
  }
  const rank = (s: LawStatus): number => (s === 'fail' ? 3 : s === 'n/a' ? 2 : s === 'warn' ? 1 : 0);
  let w = cands[0]!;
  for (const c of cands) {
    if (rank(c.status) > rank(w.status)) { w = c; continue; }
    if (rank(c.status) === rank(w.status) && Number.isFinite(c.gap) && Number.isFinite(w.gap) && c.gap > w.gap) w = c;
  }
  return {
    id: 'conservation', title, gap: w.gap, role: 'закон', gapKind: 'невязка', threshold: NaN, status: w.status,
    basis: `${w.basis}${withClasses.length > 1 ? ` (худшая из ${withClasses.length} станций с классами)` : ''}`,
    text: w.text,
  };
}

/* ─────────────────────────── Report ─────────────────────────── */

export function balanceHeadline(all: LawCheck[]): string {
  const fail = all.filter((c) => c.status === 'fail').length;
  const warn = all.filter((c) => c.status === 'warn').length;
  const na = all.filter((c) => c.status === 'n/a').length;
  const ok = all.filter((c) => c.status === 'ok').length;
  if (fail > 0) {
    return `🔴 МОДЕЛЬ ПРОТИВОРЕЧИТ СЕБЕ: ${fail} из ${all.length} проверок разошлись — числам этого прогона верить нельзя, `
      + 'пока расхождение не объяснено.';
  }
  /**
   * 🔴 COUNT LAWS, NOT ALL ROWS. The structural self-check (WIP placement) holds
   * almost always and almost exactly — both of its sides come from the same
   * integral. In a combined count it distorted the meaning: under overload
   * ρ=1.15 the headline "⚠ Проверено: 0 из 4 — ни один закон не сработал… Это
   * НЕ „всё хорошо“" became "Сошлось 1 из 5". The only green row was the
   * structural one, yet a reader took it as "the system is fine".
   */
  const laws = all.filter((c) => c.role === 'закон');
  const lawsOk = laws.filter((c) => c.status === 'ok').length;
  if (lawsOk === 0) {
    const structOk = ok > 0
      ? ` Бухгалтерия модели при этом сошлась (${ok} структурн${ok === 1 ? 'ая проверка' : 'ых проверок'}) — `
        + 'это про исправность учёта, а не про то, что числам сцены можно верить.'
      : '';
    return `⚠ Проверено: 0 из ${laws.length} законов — ни один на этой сцене не сработал в полной форме `
      + `(${warn} с оговоркой, ${na} неприменимо). Это НЕ «всё хорошо»: сходимость не подтверждена.${structOk}`;
  }
  return `Сошлось ${ok} из ${all.length}${warn > 0 ? `, с оговоркой ${warn}` : ''}${na > 0 ? `, неприменимо ${na}` : ''}. `
    + 'Каждая строка называет свой знаменатель — числа без него не читать.';
}

/** Full report: three laws + WIP placement + per-station breakdown. */
/**
 * The laws check the BOOKKEEPING, not precision, and they judge by the WORST replication with thresholds tuned
 * for 3–5 replications. When a run adds replications to reach precision on its own (up to 200), the worst of 200
 * on a short window is an extreme case (measured: a workshop, 6 weeks — 🔴 "bookkeeping error" on a replication
 * where machines were building up a queue towards the end of the window; utilisation 0.961 for the worst against
 * a mean of 0.826). So the laws look at the FIRST 5 replications — exactly the sample they were calibrated on —
 * and the basis text says so.
 */
export const LAW_REPS = 5;

export function balanceReport(net: SandboxNet, allReps: RunResult[]): BalanceReport {
  const reps = allReps.length > LAW_REPS ? allReps.slice(0, LAW_REPS) : allReps;
  const capNote = allReps.length > LAW_REPS ? ` · законы — по первым ${LAW_REPS} из ${allReps.length} повторов (на них откалиброваны пороги)` : '';
  const scene = sceneOf(net);
  const flow = flowCheck(reps, scene);
  const little = littleSystemCheck(reps, flow, scene);
  const stations = littleStationChecks(reps, flow);
  const conservation = conservationLawCheck(net, reps);
  /**
   * 🔴 This check must be part of the set: without it the report is not a
   * detector exactly where it promises to be. Measured: the engine mutation "a
   * request reneged but was not subtracted from the number in the system" gave
   * L=1252.677 against the honest 1.219 (×1027), while the panel printed
   * "Сошлось 1 из 4" and praised a 99.92 % margin. With this check included the
   * same scene yields 🔴. It is placed right after Little's law — it concerns
   * the same L but answers "WHERE do these requests sit".
   */
  const wip = wipPlacementCheck(reps, scene);
  const all0 = [flow, little, wip, ...stations, conservation];
  if (capNote !== '') for (const c of all0) c.basis = `${c.basis ?? ''}${capNote}`;
  const all = all0;
  return {
    flow, little, wip, stations, conservation, all,
    headline: balanceHeadline(all), andon: coverageAndon(net),
  };
}

/**
 * 🟡 COVERAGE ANDON: what the report does NOT check — as a list, on the same screen.
 *
 * The project rule "a law that is not applicable must say so in words" left a
 * gap: a mechanism for which there is NO LAW AT ALL produces no row — so
 * nothing is said about it. Silence reads as "checked".
 *
 * PREEMPTION (`preemption: 'resume'`) is exactly such a case: the engine
 * supports it (`sim.ts`, test `preemption.test.ts`; conservation-law residual
 * around 3.8% against 1e-2…1e-3 without preemption), and
 * `conservationLawCheck` does not pass the preemption flag to
 * `conservationVerdict`. So the report states explicitly that preemption is
 * not covered rather than silently confirming something it never checked.
 */
export function coverageAndon(net: SandboxNet): string[] {
  const out: string[] = [];
  const withPreempt = net.stations.filter(
    (s) => (s as unknown as Record<string, unknown>)['preemption'] !== undefined,
  );
  if (withPreempt.length > 0) {
    out.push(`🔴 ВЫТЕСНЕНИЕ НЕ ПОКРЫТО: станции ${withPreempt.map((s) => `«${s.id}»`).join(', ')} вытесняют, `
      + 'а закон сохранения по классам считается так, будто дисциплина без прерываний. Замер движка: '
      + 'вытеснение даёт невязку около 3.8% против 1e-2…1e-3 без него — это свойство дисциплины, '
      + 'а не ошибка, но вердикт о нём не знает. Числу сохранения на этой сцене не верить.');
  } else {
    // the step has a `preemption` control (resume / repeat) — it is not enabled on this network
    out.push('Вытеснение (preemption) витриной не покрыто: в вердикт закона сохранения флаг вытеснения '
      + 'не передаётся. На этой сети прерываний нет; включите его на шаге — эта строка станет красной.');
  }
  return out;
}
