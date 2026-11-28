import { mulberry32 } from '@ops/core';
import { kingmanWqMultiServer, little } from '@ops/analytic';

/**
 * CHAIN OF CONSEQUENCES (a cross-topic mechanic).
 *
 * Unlike the other tasks, the topics are linked NOT by a sequence of stages
 * (as in the capstone) but inside ONE calculation — the output of step k is
 * the input of step k+1. Four topics in one task:
 *   1) flow and rework loops → λ_eff = λ/(1−p)   [ToC / flow laws]
 *   2) utilisation           → ρ = λ_eff/(c·μ)    [Utilization]
 *   3) queue                 → Wq (Kingman)        [variability]
 *   4) Little's law          → L = λ_eff·(Wq+1/μ)  [Little]
 *
 * THE MAIN LESSON: an error PROPAGATES. Forget the loop at step 1 — steps 2–4
 * may be flawless "given their input", yet the answer is still wrong. So the
 * verdict distinguishes "wrong formula" from "formulas are right, but the root
 * of the error is higher up the chain" — the latter is visible only with an
 * end-to-end check.
 *
 * The truth is always computed by the engine (@ops/analytic); generation is deterministic.
 */

export const CHAIN_STEPS = ['lambdaEff', 'rho', 'wq', 'l'] as const;
export type ChainStep = (typeof CHAIN_STEPS)[number];

export const CHAIN_LABEL: Record<ChainStep, string> = {
  lambdaEff: 'λ_eff — эффективный поток на станцию (с учётом возвратов)',
  rho: 'ρ — загрузка станции',
  wq: 'Wq — среднее ожидание в очереди',
  l: 'L — среднее число заявок в системе (Литтл)',
};

export const CHAIN_HINT: Record<ChainStep, string> = {
  lambdaEff: 'Доля p возвращается на ту же станцию: каждый возврат снова занимает сервер.',
  rho: 'Загрузка считается по ЭФФЕКТИВНОМУ потоку, не по входному.',
  wq: 'Кингман: множитель вариабельности × ρ/(1−ρ) × время обслуживания.',
  l: 'Литтл связывает поток и время: L = λ·W, где W — полное время в системе.',
};

export interface ChainScenario {
  seed: number;
  /** arrival flow into the station (requests per time unit) */
  lambda: number;
  /** share returning to the same station (rework) */
  p: number;
  /** number of servers */
  c: number;
  /** service rate of one server */
  mu: number;
  /** coefficient of variation of arrivals and service */
  cv: number;
  /** truth per step — computed by the engine */
  truth: Record<ChainStep, number>;
}

/** Truth of the chain: each step comes from the engine, using the effective flow. */
function truthOf(lambda: number, p: number, c: number, mu: number, cv: number): Record<ChainStep, number> {
  const lambdaEff = lambda / (1 - p); // visit geometry: 1 + p + p² + … = 1/(1−p)
  const rho = lambdaEff / (c * mu);
  const wq = kingmanWqMultiScoped(rho, cv, mu, c);
  const w = wq + 1 / mu;
  return { lambdaEff, rho, wq, l: little(lambdaEff, w) };
}

/**
 * Guarded Kingman: analytic THROWS at ρ≥1, but this receives the PLAYER'S
 * NUMBERS — they are free to enter nonsense. An exception is useless for
 * checking their chain; we need a NaN that honestly matches neither the truth
 * nor their own input.
 */
function kingmanWqMultiScoped(rho: number, cv: number, mu: number, c: number): number {
  if (!Number.isFinite(rho) || rho <= 0 || rho >= 1) return NaN;
  return kingmanWqMultiServer(rho, cv * cv, cv * cv, 1 / mu, c);
}

/**
 * Generates a scenario GUARANTEED to be meaningful: ρ in the working zone (0.55…0.9)
 * and a noticeable rework share (otherwise the "forgot the loop" trap is numerically indistinguishable).
 */
export function generateChain(seed: number): ChainScenario {
  const rng = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
  for (let attempt = 0; attempt < 200; attempt++) {
    const p = pick([0.1, 0.15, 0.2, 0.25, 0.3] as const);
    const c = pick([1, 2, 3] as const);
    const mu = pick([1, 1.5, 2] as const);
    const cv = pick([1, 1.5] as const);
    const lambda = Number((pick([0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.2, 1.5] as const) * c).toFixed(3));
    const t = truthOf(lambda, p, c, mu, cv);
    if (!(t.rho > 0.55 && t.rho < 0.9)) continue;
    // the naive answer (without the loop) must differ noticeably — otherwise there is no trap
    const naiveRho = lambda / (c * mu);
    // A threshold of 0.06 would be dead: at ρ>0.55 and p≥0.1 the difference
    // ρ·p ≥ 0.055 holds by itself. 0.1 is distinguishable with the naked eye.
    if (t.rho - naiveRho < 0.1) continue;
    if (!Number.isFinite(t.wq) || !Number.isFinite(t.l)) continue;
    return { seed, lambda, p, c, mu, cv, truth: t };
  }
  // deterministic fallback scenario (ρ≈0.83, a distinguishable loop)
  const fb = truthOf(1, 0.2, 1, 1.5, 1);
  return { seed, lambda: 1, p: 0.2, c: 1, mu: 1.5, cv: 1, truth: fb };
}

export type ChainOutcome =
  | { kind: 'pass' }
  /**
   * There is a root error. `propagatedTo` — the steps that became wrong BECAUSE of it,
   * although the formulas there were applied correctly (to a wrong input). This is
   * the lesson of the mechanic: one missed detail spoils everything downstream.
   */
  | { kind: 'error'; root: ChainStep; propagatedTo: ChainStep[] }
  /**
   * All formulas were applied correctly (each step is consistent with its input), but
   * accumulated rounding pushed the result out of tolerance. This is NOT a method error.
   */
  | { kind: 'rounding'; firstOff: ChainStep };

export interface ChainVerdict {
  outcome: ChainOutcome;
  /** per step: whether it matches the truth and whether it is consistent with the player's INPUT */
  perStep: Array<{ step: ChainStep; matchesTruth: boolean; consistentWithInput: boolean }>;
  message: string;
}

const REL_TOL = 0.1; // analytic ±10%
const close = (a: number, b: number): boolean =>
  Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= REL_TOL * Math.max(1e-9, Math.abs(b));

/**
 * Checks the chain END TO END. The key idea: each step is recomputed twice — from
 * the truth and from the PLAYER'S NUMBERS. If a step is consistent with its own
 * input but not with the truth, the formula is right and the error came from
 * above: we show the root.
 */
export function checkChain(sc: ChainScenario, ans: Partial<Record<ChainStep, number>>): ChainVerdict {
  const a = (s: ChainStep): number => (ans[s] === undefined ? NaN : ans[s]!);

  // what each step SHOULD yield when computed from the player's input
  const fromInput: Record<ChainStep, number> = {
    lambdaEff: sc.lambda / (1 - sc.p),
    rho: a('lambdaEff') / (sc.c * sc.mu),
    wq: kingmanWqMultiScoped(a('rho'), sc.cv, sc.mu, sc.c),
    l: little(a('lambdaEff'), a('wq') + 1 / sc.mu),
  };

  const perStep = CHAIN_STEPS.map((step) => ({
    step,
    matchesTruth: close(a(step), sc.truth[step]),
    consistentWithInput: close(a(step), fromInput[step]),
  }));

  if (perStep.every((s) => s.matchesTruth)) {
    return { outcome: { kind: 'pass' }, perStep, message: '✅ Цепочка сошлась целиком — и по шагам, и по сквозной проверке.' };
  }

  // If EVERY step is consistent with its own input, the formulas were applied
  // correctly everywhere, and the gap from the truth accumulated from rounding
  // (Kingman amplifies an error in ρ through ρ/(1−ρ)). Blaming the player for a
  // broken formula here would be false: their own per-step diagnostics show ✅.
  const broken = perStep.find((s) => !s.consistentWithInput);
  if (!broken) {
    const firstOff = perStep.find((s) => !s.matchesTruth)!;
    return {
      outcome: { kind: 'rounding', firstOff: firstOff.step },
      perStep,
      message:
        `🟡 Формулы применены верно на каждом шаге, но точности не хватило: расхождение с эталоном ` +
        `появилось на «${CHAIN_LABEL[firstOff.step]}». Округление ρ бьёт больнее всего — множитель ρ/(1−ρ) ` +
        `усиливает его. Считай промежуточные значения без округления.`,
    };
  }

  // ROOT — the first step whose number does not follow from the player's own input
  // (for the first step the "input" is the task data, so the root there = a formula error).
  const rootStep = broken.step;
  const rootIdx = CHAIN_STEPS.indexOf(rootStep);

  // What it dragged along: steps BELOW the root that are wrong against the truth but
  // correctly computed from their own (wrong) input.
  const propagatedTo = perStep
    .filter((s) => CHAIN_STEPS.indexOf(s.step) > rootIdx && !s.matchesTruth && s.consistentWithInput)
    .map((s) => s.step);

  const base = `❌ Корень ошибки — шаг «${CHAIN_LABEL[rootStep]}»: ${CHAIN_HINT[rootStep]}`;
  const tail = propagatedTo.length
    ? ` 🔗 Дальше формулы применены ВЕРНО, но к неверному входу — и ошибка утащила ${propagatedTo.length === 1 ? 'шаг' : 'шаги'}: ` +
      `${propagatedTo.map((s) => CHAIN_LABEL[s].split(' —')[0]).join(', ')}. Это и есть цена одной неучтённой детали.`
    : '';

  return { outcome: { kind: 'error', root: rootStep, propagatedTo }, perStep, message: base + tail };
}

/** The naive "forgot the loop" answer — for the trap test and for the debrief. */
export function naiveNoLoop(sc: ChainScenario): Record<ChainStep, number> {
  const rho = sc.lambda / (sc.c * sc.mu);
  const wq = kingmanWqMultiScoped(rho, sc.cv, sc.mu, sc.c);
  return { lambdaEff: sc.lambda, rho, wq, l: little(sc.lambda, wq + 1 / sc.mu) };
}
