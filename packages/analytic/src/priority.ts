/**
 * Job classes and priorities: exact M/G/1 references.
 *
 * The lesson all of this serves: **priority does not create capacity**.
 * Speeding up the important class is paid for by slowing down the rest, and the
 * total bill is FIXED — this is Kleinrock's conservation law:
 *
 *     Σ_k ρ_k · Wq_k = ρ · R / (1 − ρ),    R = Σ_i λ_i · E[S_i²] / 2
 *
 * The right-hand side does not depend on the discipline at all. Any reordering
 * of the queue REDISTRIBUTES the wait between classes; the weighted sum stays.
 *
 * BOUNDARY. It is NOT true that the law in this form holds for any
 * work-conserving discipline, preemptive-resume included.
 *
 * This form also requires a NON-PREEMPTIVE discipline: a preempted job has less
 * residual work than the full S_k, and the decomposition
 * `E[V_k] = ρ_k·Wq_k + λ_k·E[S_k²]/2` breaks. Measured on the classes
 * {λ=0.4, τ=0.5, cv=2} and {λ=0.3, τ=2, cv=0.3}: invariant 3.616 against
 * Σ ρ_k·Wq_k = 3.7525 — a gap of 3.77%, versus 1e-16 for Cobham.
 *
 * A degenerate scene hides this: when both classes have the same τ and cv, the
 * identity holds BY ACCIDENT — the only case where it does.
 */

export class PriorityError extends Error {}

/**
 * "The class is nearly starving" is a SENSITIVITY, not a threshold on σ.
 *
 * A fixed threshold `sigma >= 0.95` disagrees with the actual rationale, which
 * is about the factor `1/((1−σ_prev)(1−σ))`, and the numbers show it:
 *
 *   ρ₁=0.94, ρ₂=0.005 → σ=0.9450, factor **303**, Wq=**286.4**, +2 p.p. change
 *                       the answer by 1.60× → NOT flagged by the threshold;
 *   ρ₁=0.0001, ρ₂=0.95 → σ=0.9501, factor 20, Wq=**19.0** → flagged.
 *
 * So the criterion is the statement itself: "if adding TWO PERCENTAGE POINTS of
 * load changes the answer by at least a factor of 1.5, such a number must not
 * be printed silently".
 */
export const SENSITIVITY_STEP = 0.02;
export const SENSITIVITY_FACTOR = 1.5;

/**
 * By what factor a class's Wq grows if `SENSITIVITY_STEP` of load is added.
 * Uses the same form `1/((1−σ_prev)(1−σ))` as the Cobham formula — not a
 * neighbouring or simplified one, so the rationale is the same in both places.
 */
export function loadSensitivity(sigmaPrev: number, sigma: number): number {
  if (sigmaPrev >= 1 || sigma >= 1) return Number.POSITIVE_INFINITY;
  const p2 = sigmaPrev + SENSITIVITY_STEP;
  const s2 = sigma + SENSITIVITY_STEP;
  if (p2 >= 1 || s2 >= 1) return Number.POSITIVE_INFINITY;
  return ((1 - sigmaPrev) * (1 - sigma)) / ((1 - p2) * (1 - s2));
}

/** The class is still served, but its wait is already unstable to a couple of points of load. */
function isNearStarved(sigmaPrev: number, sigma: number, starved: boolean): boolean {
  return !starved && loadSensitivity(sigmaPrev, sigma) >= SENSITIVITY_FACTOR;
}

export interface PriorityClass {
  id: string;
  /** arrival rate of THIS class */
  lambda: number;
  /** mean service time */
  meanService: number;
  /** coefficient of variation of service (1 — exponential) */
  cv?: number;
  /** priority: SMALLER = more important (1 is served before 2) */
  priority: number;
}

export interface PriorityResult {
  /** classes in priority order (important first) */
  classes: Array<{
    id: string;
    priority: number;
    rho: number;
    /** wait in queue; Infinity — the class is not served (starvation) */
    Wq: number;
    /** true if this class starves: no capacity reaches it */
    starved: boolean;
    /**
     * STARVATION IS NOT A CLIFF AT σ=1.
     *
     * Declaring a class starved only at σ≥1 would print "254.6" at σ=0.97 — a
     * number without a single warning, although it is already almost meaningless.
     *
     * The criterion is SENSITIVITY (`loadSensitivity`), not a threshold on σ: see
     * the docstring of `SENSITIVITY_STEP` above.
     */
    nearStarved: boolean;
  }>;
  /** total utilisation */
  rho: number;
  /** residual work R = Σ λ_i E[S_i²] / 2 */
  residual: number;
  /**
   * THE BOUNDARY AS A VALUE, NOT AS PROSE.
   *
   * `true` — the discipline is IMPLEMENTED in the engine, so the formula can be
   * checked against a measurement (Cobham: conservation-law gap 1e-16; the
   * discrepancy with DES is measured in tests).
   * `false` — the formula exists but the physics does not, so the number has been
   * verified by NO ONE.
   *
   * Code that is not checked against practice rots silently, so while the physics
   * is missing the flag must be visible to whoever is about to show the number to
   * a user.
   */
  verifiedAgainstEngine: boolean;
  /** which discipline was computed — so the verdict is not attributed to another one */
  discipline: 'non-preemptive' | 'preemptive-resume';
}

/** E[S²] from the mean and CV: Var + mean² = mean²(cv² + 1). */
function secondMoment(mean: number, cv: number): number {
  return mean * mean * (cv * cv + 1);
}

function validate(classes: PriorityClass[]): void {
  if (!Array.isArray(classes) || classes.length === 0) {
    throw new PriorityError('приоритеты: нет ни одного класса');
  }
  const seen = new Set<string>();
  for (const [i, c] of classes.entries()) {
    const where = `класс ${i + 1}${typeof c?.id === 'string' && c.id !== '' ? ` («${c.id}»)` : ''}`;
    if (c === null || typeof c !== 'object') throw new PriorityError(`${where}: не объект`);
    if (typeof c.id !== 'string' || c.id.trim() === '') throw new PriorityError(`${where}: пустой id`);
    if (seen.has(c.id)) throw new PriorityError(`${where}: id повторяется`);
    seen.add(c.id);
    if (!Number.isFinite(c.lambda) || c.lambda <= 0) {
      throw new PriorityError(`${where}: λ=${String(c.lambda)} — нужно конечное число > 0`);
    }
    if (!Number.isFinite(c.meanService) || c.meanService <= 0) {
      throw new PriorityError(`${where}: время обслуживания ${String(c.meanService)} — нужно конечное число > 0`);
    }
    if (c.cv !== undefined && (!Number.isFinite(c.cv) || c.cv < 0)) {
      throw new PriorityError(`${where}: cv=${String(c.cv)} — нужно конечное число ≥ 0`);
    }
    if (!Number.isFinite(c.priority)) {
      throw new PriorityError(`${where}: приоритет ${String(c.priority)} — нужно конечное число`);
    }
  }
}

/** Residual work R = Σ λ_i · E[S_i²] / 2 — common to all disciplines. */
export function residualWork(classes: PriorityClass[]): number {
  validate(classes);
  let acc = 0;
  for (const c of classes) acc += (c.lambda * secondMoment(c.meanService, c.cv ?? 1)) / 2;
  return acc;
}

/** Consecutive classes of the same priority (after `ordered`) — levels. */
function levels(list: PriorityClass[]): PriorityClass[][] {
  const out: PriorityClass[][] = [];
  for (const c of list) {
    const last = out.at(-1);
    if (last !== undefined && last[0]!.priority === c.priority) last.push(c);
    else out.push([c]);
  }
  return out;
}

/** Classes sorted by importance; ties — in declaration order (output order only; a level's numbers are shared). */
function ordered(classes: PriorityClass[]): PriorityClass[] {
  return classes
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (a.c.priority !== b.c.priority ? a.c.priority - b.c.priority : a.i - b.i))
    .map((x) => x.c);
}

/**
 * NON-PREEMPTIVE priority (Cobham): service in progress is not interrupted.
 *
 *     Wq_k = R / ((1 − σ_{k−1}) · (1 − σ_k)),   σ_k = Σ_{i ≤ k} ρ_i
 *
 * STARVATION is named in words, not as a number: when σ reaches 1 the formula
 * diverges for the lower classes, and "Wq = 1.8e6" on screen is a useless value.
 * Such a class is marked `starved` and its Wq is Infinity.
 */
export function cobhamWq(classes: PriorityClass[]): PriorityResult {
  const R = residualWork(classes);
  const list = ordered(classes);
  const rhoTotal = list.reduce((a, c) => a + c.lambda * c.meanService, 0);

  const out: PriorityResult['classes'] = [];
  let sigmaPrev = 0;
  // classes of EQUAL priority form one level with a shared arrival-order queue (as in the engine);
  // for a level σ grows by the sum of its ρ, and all its classes share one Wq
  for (const level of levels(list)) {
    const sigma = sigmaPrev + level.reduce((a, c) => a + c.lambda * c.meanService, 0);
    const starved = sigmaPrev >= 1 || sigma >= 1;
    for (const c of level) {
      out.push({
        id: c.id,
        priority: c.priority,
        rho: c.lambda * c.meanService,
        Wq: starved ? Number.POSITIVE_INFINITY : R / ((1 - sigmaPrev) * (1 - sigma)),
        starved,
        nearStarved: isNearStarved(sigmaPrev, sigma, starved),
      });
    }
    sigmaPrev = sigma;
  }
  return {
    classes: out,
    rho: rhoTotal,
    residual: R,
    // FCFS within a class without preemption — exactly what the engine does
    verifiedAgainstEngine: true,
    discipline: 'non-preemptive',
  };
}

/**
 * PREEMPTIVE priority with RESUME (preemptive-resume): the important class
 * interrupts work on a less important one, which later continues from where it stopped.
 *
 *     W_k = E[S_k]/(1 − σ_{k−1}) + R_k / ((1 − σ_{k−1})(1 − σ_k)),
 *     R_k = Σ_{i ≤ k} λ_i E[S_i²] / 2
 *
 * The difference from Cobham is substantive: the top class does NOT SEE the lower
 * ones at all — its wait includes only the residual work of its own (and more
 * important) jobs.
 */
export function preemptiveResumeWq(classes: PriorityClass[]): PriorityResult {
  validate(classes);
  const list = ordered(classes);
  const rhoTotal = list.reduce((a, c) => a + c.lambda * c.meanService, 0);

  const out: PriorityResult['classes'] = [];
  let sigmaPrev = 0;
  let Rk = 0;
  // a level of equal priority — members do not preempt each other; σ and R_k are for the whole level
  for (const level of levels(list)) {
    const sigma = sigmaPrev + level.reduce((a, c) => a + c.lambda * c.meanService, 0);
    for (const c of level) Rk += (c.lambda * secondMoment(c.meanService, c.cv ?? 1)) / 2;
    const starved = sigmaPrev >= 1 || sigma >= 1;
    for (const c of level) {
      const W = starved
        ? Number.POSITIVE_INFINITY
        : c.meanService / (1 - sigmaPrev) + Rk / ((1 - sigmaPrev) * (1 - sigma));
      out.push({
        id: c.id,
        priority: c.priority,
        rho: c.lambda * c.meanService,
        Wq: starved ? Number.POSITIVE_INFINITY : W - c.meanService,
        starved,
        nearStarved: isNearStarved(sigmaPrev, sigma, starved),
      });
    }
    sigmaPrev = sigma;
  }
  return {
    classes: out,
    rho: rhoTotal,
    residual: residualWork(classes),
    /*
     * `StationCfg.preemption = 'resume'` is implemented in the engine, and the
     * formula was checked against a MEASUREMENT, not against itself.
     *
     * Measurement (5 seeds, window 360 000, ρ=0.8, classes {λ=0.4, τ=0.5, cv=2}
     * and {λ=0.3, τ=2, cv=0.3}):
     *   important — DES 0.3153 vs formula 0.3125;
     *   lower     — DES 6.1447 vs formula 6.1500.
     * Maximum discrepancy — **0.9%**.
     *
     * The prediction about the conservation law was also confirmed: a gap of
     * **3.70%** against the expected ~3.8%, while the non-preemptive discipline on
     * the SAME scene gives 0.11% — a 33× difference. It is a PROPERTY OF THE
     * DISCIPLINE (an interrupted job has less residual work than the full one), not
     * an error of the formula.
     *
     * What proves this is `resume` and not `repeat`: utilisation is 0.8009 under
     * BOTH disciplines with 86 549 preemptions versus zero. Repeating work would
     * have raised utilisation.
     */
    verifiedAgainstEngine: true,
    discipline: 'preemptive-resume',
  };
}

export interface ConservationResult {
  /** Σ ρ_k · Wq_k — the left-hand side, computed from the MEASURED waits */
  weighted: number;
  /** ρ·R/(1−ρ) — the right-hand side, which does NOT depend on the discipline */
  invariant: number;
  /** relative gap |Σ − invariant| / invariant */
  gap: number;
  /** whether the law applies at all (work-conserving and ρ < 1) */
  applicable: boolean;
  reason: string;
}

/**
 * Check of Kleinrock's conservation law.
 *
 * ANTI-CIRCULARITY: the right-hand side is computed from RESIDUAL WORK (λ, E[S²]),
 * not by substituting Cobham into itself. So the comparison is meaningful for a
 * MEASUREMENT too: feeding in Wq from DES gives an independent check of the engine.
 *
 * @param wqByClass waits by class: id → Wq (from a formula OR from a measurement)
 */
export function conservationCheck(
  classes: PriorityClass[],
  wqByClass: Record<string, number>,
): ConservationResult {
  const R = residualWork(classes);
  const rho = classes.reduce((a, c) => a + c.lambda * c.meanService, 0);
  if (rho >= 1) {
    return {
      weighted: NaN,
      invariant: NaN,
      gap: NaN,
      applicable: false,
      reason:
        `суммарная загрузка ${rho.toFixed(3)} ≥ 1 — стационарного ожидания не существует ни при какой `
        + 'дисциплине, и сохранять нечего. Приоритет тут не поможет: он перекладывает, а не создаёт.',
    };
  }
  let weighted = 0;
  for (const c of classes) {
    const wq = wqByClass[c.id];
    if (wq === undefined || !Number.isFinite(wq)) {
      return {
        weighted: NaN,
        invariant: rho * R / (1 - rho),
        gap: NaN,
        applicable: false,
        reason:
          `у класса «${c.id}» ожидание не число (${String(wq)}) — при голодании закон проверять `
          + 'нечем: бесконечность не складывается.',
      };
    }
    weighted += (c.lambda * c.meanService) * wq;
  }
  const invariant = rho * R / (1 - rho);
  return {
    weighted,
    invariant,
    gap: invariant > 0 ? Math.abs(weighted - invariant) / invariant : NaN,
    applicable: true,
    reason:
      'закон сохранения Клейнрока: правая часть не зависит от дисциплины. Любая перестановка '
      + 'приоритетов перекладывает ожидание между классами, но взвешенная сумма та же. '
      + '⚠ Держится для НЕВЫТЕСНЯЮЩИХ дисциплин (как здесь). При вытеснении — даже с '
      + 'возобновлением — эта форма закона неверна: у прерванной заявки остаточная работа '
      + 'меньше полной, и равенство расходится на несколько процентов.',
  };
}
