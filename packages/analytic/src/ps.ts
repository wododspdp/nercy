/**
 * M/G/1-PS: an exact anchor for multitasking.
 *
 * Processor sharing: the server splits its speed among all jobs in the system.
 * The remarkable property of this model is INSENSITIVITY: the mean time in
 * system depends ONLY on utilisation and the mean service time; the shape of
 * the distribution does not matter at all.
 *
 *     W = τ / (1 − ρ),   L = ρ / (1 − ρ)
 *
 * For FCFS this is not even close to true: there variability drives the queue
 * (Kingman). So insensitivity is the STRONGEST lock on PS available to us: if
 * the engine gives different times at cv=0.5 and cv=3, it is not computing PS.
 *
 * Note: the formula describes the LIMIT k → ∞ (any number of jobs in hand) and
 * zero switching cost. A real person with k=5 and a penalty does not obey it,
 * and that is NOT a model error but a different system: the anchor is there to
 * verify the mechanics, not to predict a sales department.
 */

export class PsError extends Error {}

export interface PsResult {
  rho: number;
  /** mean time IN SYSTEM (waiting + service) */
  W: number;
  /** mean "wait" = W − τ; in PS it is spread over the whole sojourn */
  Wq: number;
  /** mean number of jobs in system */
  L: number;
  Lq: number;
}

/**
 * @param lambda arrival rate
 * @param meanService mean service time with the server dedicated to one job
 */
export function mg1ps(lambda: number, meanService: number): PsResult {
  if (!Number.isFinite(lambda) || lambda <= 0) {
    throw new PsError(`mg1ps: λ=${lambda} — нужно конечное число > 0`);
  }
  if (!Number.isFinite(meanService) || meanService <= 0) {
    throw new PsError(`mg1ps: время обслуживания ${meanService} — нужно конечное число > 0`);
  }
  const rho = lambda * meanService;
  if (rho >= 1) {
    throw new PsError(
      `mg1ps: нестационарно, ρ=${rho.toFixed(3)} ≥ 1 — деление внимания не создаёт мощности, `
      + 'очередь растёт неограниченно',
    );
  }
  const W = meanService / (1 - rho);
  const L = rho / (1 - rho);
  return { rho, W, Wq: W - meanService, L, Lq: L - rho };
}

/**
 * Whether ONE MORE job in hand pays off.
 *
 * Compares time in system with k and k+1 jobs, including the pick-up cost. The
 * model is crude (PS limit plus a penalty per pick-up), so it returns not
 * "yes/no" but NUMBERS that show where the gain from parallelism is eaten by
 * the switching cost. Only a measurement gives the exact answer.
 */
export function switchBreakEven(lambda: number, meanService: number, switchCost: number): {
  /** what the work costs including the penalty — an UPPER ESTIMATE */
  effectiveService: number;
  /** utilisation including the penalty — an UPPER ESTIMATE */
  rhoWithSwitching: number;
  /** the cost at which the system stops being stationary */
  costAtSaturation: number;
  /** what exactly bounds the estimate — to be read together with the numbers */
  bound: string;
} {
  if (!Number.isFinite(switchCost) || switchCost < 0) {
    throw new PsError(`switchBreakEven: цена переключения ${switchCost} — нужно конечное число ≥ 0`);
  }
  mg1ps(lambda, meanService); // input validation via the same route as the anchor
  const effectiveService = meanService + switchCost;
  return {
    effectiveService,
    rhoWithSwitching: lambda * effectiveService,
    // ρ = 1 exactly when τ + α = 1/λ: beyond that the penalty eats all the capacity
    costAtSaturation: Math.max(0, 1 / lambda - meanService),
    /**
     * Here the penalty is charged for EVERY pick-up, while the engine charges it
     * only for a pick-up into BUSY hands. So this is an UPPER estimate of the load:
     * at λ=0.7, τ=1, α=0.5 the function declares ρ=1.05 (unstable) where the engine
     * is stable. Such a number must not be silently passed off as a fact.
     */
    bound:
      'оценка СВЕРХУ: штраф вменён каждому взятию, тогда как платится он только за подхват '
      + 'в занятые руки. Настоящая загрузка ниже, и тем заметнее, чем чаще руки пусты — '
      + 'точное значение даёт замер.',
  };
}
