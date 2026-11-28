/**
 * Pointwise stationary approximation (PSA) for a shift schedule.
 *
 * The problem. Every closed form in the project (M/M/c, Kingman, Erlang C)
 * describes a STATIONARY system: capacity is constant and the queue has reached
 * equilibrium. A shift schedule breaks exactly that assumption. There is no
 * exact solution for M/M/c(t) in general, so this is an approximation, and its
 * cost is MEASURED rather than declared (approximations are pinned by a number).
 *
 * The PSA idea: on every schedule step compute stationary metrics as if that
 * capacity lasted forever, then average over step durations.
 *
 * WHEN PSA IS BADLY WRONG: the approximation knows nothing about queue CARRY-OVER
 * between steps. If c = 0 at night, the stationary model says "ρ = ∞, the queue
 * is infinite" — while in reality the night queue is finite because the night
 * is finite, and it is cleared in the morning. So PSA is valid when:
 *   (1) every step is longer than several mean service times
 *       (the system has time to reach equilibrium within a shift), AND
 *   (2) no step is overloaded (ρ_i < 1).
 * Both conditions are checked and reported to the caller — approximating
 * silently is not allowed.
 */
import { mmc } from './queues.js';

/**
 * The schedule shape is declared HERE rather than imported from `@ops/core`:
 * core depends on analytic, and the reverse import would close a cycle (same
 * decision as in `inference.ts`). The type is structural — the engine's
 * schedule fits as is.
 */
export interface ScheduleShape {
  steps: Array<{ until: number; servers: number }>;
  period?: number;
}

export interface PsaStep {
  /** step duration */
  duration: number;
  servers: number;
  /** utilization ON THIS step; Infinity when c = 0 */
  rho: number;
  /** mean queue length by M/M/c for this step; NaN if the step is overloaded */
  Lq: number;
}

/**
 * NOT named `PsaResult`: that is already the PSA result for non-stationary
 * DEMAND (`nonstationary.ts`). Two different types under one name is a
 * re-export collision: `index.ts` fails tsc and the name drops out of the
 * public API.
 */
export interface SchedulePsaResult {
  steps: PsaStep[];
  /** mean capacity over the period: ∫c dt / period */
  meanServers: number;
  /**
   * Mean queue length by PSA — weighted by TIME, not by step: a short night step
   * must not weigh as much as a working day.
   * NaN if at least one step is overloaded (see `overloadedSteps`).
   */
  Lq: number;
  /** steps where ρ ≥ 1 — no stationary formula exists for them */
  overloadedSteps: number[];
  /**
   * Whether the approximation applies at all. `false` — do not show the number:
   * it would be wrong qualitatively, not by a few percent (see the module header).
   */
  applicable: boolean;
  /** why it does not apply — as text, so nobody has to guess from the flag */
  reason?: string;
}

/**
 * How many mean service times must fit into a step. With fewer, the system has
 * no time to reach equilibrium within the shift and the step's "stationary"
 * metric is meaningless. The threshold is deliberately conservative: it FORBIDS
 * showing the number instead of adjusting it.
 */
export const PSA_MIN_STEP_SERVICES = 10;

export function psaSchedule(
  s: ScheduleShape,
  lambda: number,
  mu: number,
): SchedulePsaResult {
  const period = s.period ?? (s.steps[s.steps.length - 1]?.until ?? 0);
  const steps: PsaStep[] = [];
  const overloadedSteps: number[] = [];
  let prev = 0;
  let capacity = 0;

  const raw: Array<{ until: number; servers: number }> = [...s.steps];
  // the tail of the period with no steps means "nobody is there", and it must count
  if (s.period !== undefined && (s.steps[s.steps.length - 1]?.until ?? 0) < s.period) {
    raw.push({ until: s.period, servers: 0 });
  }

  for (const [i, st] of raw.entries()) {
    const duration = st.until - prev;
    prev = st.until;
    capacity += st.servers * duration;
    const rho = st.servers > 0 ? lambda / (st.servers * mu) : Infinity;
    let Lq = NaN;
    if (rho < 1) {
      Lq = mmc(lambda, mu, st.servers).Lq;
    } else {
      overloadedSteps.push(i);
    }
    steps.push({ duration, servers: st.servers, rho, Lq });
  }

  const meanServers = period > 0 ? capacity / period : 0;

  /**
   * A schedule WITHOUT a period means, in the engine, "no servers ever after the
   * last step" (`core/staffing.ts`, `serversAt` returns 0). An approximation that
   * took the last step as the period would model a shift that works forever — and
   * declare itself APPLICABLE where the queue grows without bound.
   * Measured: `{steps:[{until:100,servers:3}]}, λ=2, μ=1` used to give
   * `applicable:true, Lq=0.889`, whereas the real mean capacity over a horizon
   * of 5000 is 0.06.
   */
  const noPeriod = s.period === undefined;
  const shortSteps = steps.filter((x) => x.servers > 0 && x.duration * mu < PSA_MIN_STEP_SERVICES);

  let applicable = true;
  let reason: string | undefined;
  if (noPeriod) {
    applicable = false;
    reason =
      'расписание без периода: после последней ступени приборов нет НИКОГДА, значит очередь ' +
      'растёт без предела и стационарной оценки не существует. Задайте период (сутки/неделя) ' +
      'либо верьте замеру DES.';
  } else if (overloadedSteps.length > 0) {
    applicable = false;
    reason =
      `на ${overloadedSteps.length} ступен${overloadedSteps.length === 1 ? 'и' : 'ях'} расписания мощности не хватает ` +
      `(ρ ≥ 1), а стационарной формулы для перегруженной ступени не существует: она даёт бесконечную очередь, ` +
      `хотя в жизни очередь конечна — её разбирают в следующую смену. Верь замеру DES.`;
  } else if (shortSteps.length > 0) {
    applicable = false;
    reason =
      `смены короче ${PSA_MIN_STEP_SERVICES} средних обслуживаний — система не успевает прийти в равновесие ` +
      `внутри смены, и «стационарная» оценка ступени не имеет смысла. Верь замеру DES.`;
  }

  const Lq = applicable
    ? steps.reduce((a, x) => a + x.Lq * x.duration, 0) / (period > 0 ? period : 1)
    : NaN;

  return {
    steps,
    meanServers,
    Lq,
    overloadedSteps,
    applicable,
    ...(reason !== undefined ? { reason } : {}),
  };
}

/**
 * The trap this module exists for: "mean capacity" is lulling.
 *
 * Compares PSA with a naive model where the schedule is replaced by ONE station
 * with the mean number of servers. Returns the ratio of the queues; the larger
 * it is, the more the averaging hides the dip. A fractional c for the naive
 * model is rounded UP — the naive model gets a head start, so the gap does not
 * play into the conclusion.
 */
export function averagingTrap(
  s: ScheduleShape,
  lambda: number,
  mu: number,
): { psaLq: number; naiveLq: number; naiveServers: number; ratio: number } {
  const psa = psaSchedule(s, lambda, mu);
  const naiveServers = Math.max(1, Math.ceil(psa.meanServers));
  const rhoNaive = lambda / (naiveServers * mu);
  const naiveLq = rhoNaive < 1 ? mmc(lambda, mu, naiveServers).Lq : Infinity;
  return {
    psaLq: psa.Lq,
    naiveLq,
    naiveServers,
    ratio: naiveLq > 0 ? psa.Lq / naiveLq : NaN,
  };
}
