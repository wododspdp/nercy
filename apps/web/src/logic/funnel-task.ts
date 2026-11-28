/**
 * The "Deming funnel": the price of tampering with a stable process.
 *
 * Deming's experiment: drop a marble through a funnel aiming at a target. Four
 * aiming rules. Intuition says that adjusting after every miss improves the
 * result; algebra says the opposite — and that is provable, not debatable.
 *
 * The reference here is EXACT and analytic, no simulation is needed at all:
 * - rule 1 (leave it alone): Var = σ²;
 * - rule 2 (compensate the last miss): `X_k = ε_k − ε_(k−1)` ⇒ **2σ²**;
 * - rule 4 (aim where the last one landed): a random walk, n·σ².
 *
 * The mechanic checks not whether the player "knows about tampering" but whether
 * they can name the NUMBER: by how much the spread grows. The difference between
 * "tampering hurts" and "tampering doubles the variance" is the difference
 * between a slogan and engineering.
 */
import { funnelVariance } from '@ops/analytic';
import { mulberry32 } from '@ops/core';

export type FunnelRule = 1 | 2 | 4;

export interface FunnelScenario {
  /** σ of the process (known to the player — it is a stable, studied process) */
  sigma: number;
  /** how many steps are modelled (matters only for rule 4) */
  steps: number;
  /** which rules the player is asked to assess */
  rules: FunnelRule[];
  /** human-readable story */
  context: string;
}

const CONTEXTS = [
  'Оператор подкручивает станок после каждой детали, вышедшей не в номинал.',
  'Руководитель меняет план продаж каждую неделю по последнему отклонению.',
  'Инженер правит порог автоскейлинга после каждого всплеска задержки.',
  'Закупщик меняет размер заказа после каждого отклонения спроса от прогноза.',
];

export function generateFunnel(seed: number): FunnelScenario {
  const rng = mulberry32(seed);
  return {
    sigma: Math.round((0.5 + rng() * 4) * 100) / 100,
    steps: 5 + Math.floor(rng() * 20),
    rules: [1, 2, 4],
    context: CONTEXTS[Math.floor(rng() * CONTEXTS.length)]!,
  };
}

export interface FunnelTruth {
  /** variance of the result under each rule */
  variance: Record<FunnelRule, number>;
  /** SPREAD (standard deviation) of the result — what the player names */
  sd: Record<FunnelRule, number>;
  /** how many times worse than "leave it alone" (for the debrief, not for the answer) */
  ratioToBaseline: Record<FunnelRule, number>;
}

/** The truth comes from the analytic reference, not from simulation. */
export function funnelTruth(sc: FunnelScenario): FunnelTruth {
  const s2 = sc.sigma * sc.sigma;
  const variance = {
    1: funnelVariance(1, s2),
    2: funnelVariance(2, s2),
    4: funnelVariance(4, s2, sc.steps),
  } as Record<FunnelRule, number>;
  const base = variance[1];
  const sd = {
    1: Math.sqrt(variance[1]),
    2: Math.sqrt(variance[2]),
    4: Math.sqrt(variance[4]),
  } as Record<FunnelRule, number>;
  return {
    variance,
    sd,
    ratioToBaseline: {
      1: 1,
      2: variance[2] / base,
      4: variance[4] / base,
    } as Record<FunnelRule, number>,
  };
}

/** Tolerance on the player's answer: ±10% of the true value. */
export const FUNNEL_TOLERANCE = 0.1;

export interface FunnelVerdict {
  pass: boolean;
  perRule: Array<{ rule: FunnelRule; answer: number; truth: number; ok: boolean }>;
  hint: string;
}

/**
 * The player names the SPREAD (standard deviation) of the result under each rule, in units of σ.
 *
 * An earlier version asked for the RATIO to "leave it alone" — and it could be read
 * off the task 100% of the time: the reference for rule 2 is always exactly 2.0, and
 * the reference for rule 4 equals the number of steps, which was printed right in the
 * task text ("…(19 steps)"). The policy `{2: 2, 4: steps}` passed 300 instances out of 300.
 *
 * Answers in ABSOLUTE units close the hole: σ·√2 and σ·√n match no number in the
 * task text, and naming them requires the mechanism, σ and n together.
 */
export function gradeFunnel(sc: FunnelScenario, answers: Partial<Record<FunnelRule, number>>): FunnelVerdict {
  const truth = funnelTruth(sc);
  const perRule = sc.rules.map((rule) => {
    const answer = answers[rule];
    const t = truth.sd[rule];
    const ok = answer !== undefined && Number.isFinite(answer) && Math.abs(answer - t) <= FUNNEL_TOLERANCE * t;
    return { rule, answer: answer ?? NaN, truth: t, ok };
  });
  const pass = perRule.every((r) => r.ok);
  const wrong2 = perRule.find((r) => r.rule === 2 && !r.ok);
  const wrong4 = perRule.find((r) => r.rule === 4 && !r.ok);
  let hint: string;
  if (pass) {
    hint =
      `Верно. Правило 2 удваивает ДИСПЕРСИЮ (X_k = ε_k − ε_(k−1), слагаемые независимы), то есть разброс растёт в √2 ≈ 1.41 раза. ` +
      `Правило 4 превращает процесс в случайное блуждание: дисперсия растёт как n·σ², разброс — как σ·√n, ` +
      `за ${sc.steps} шагов это ×${Math.sqrt(sc.steps).toFixed(2)}.`;
  } else if (wrong2 && Math.abs(wrong2.answer - truth.sd[1]) <= FUNNEL_TOLERANCE * truth.sd[1]) {
    // "the spread will not change" — the answer equals σ, i.e. the "leave it alone" level
    hint =
      'Правило 2 («компенсировать последний промах») не нейтрально и не полезно: ' +
      'компенсация ДОБАВЛЯЕТ к текущему шуму сдвиг, равный прошлому. Дисперсия суммы двух независимых — сумма дисперсий, то есть 2σ².';
  } else if (wrong4) {
    hint =
      'Правило 4 («целиться туда, куда попал прошлый раз») не имеет предела: ошибки накапливаются, ' +
      `дисперсия растёт как n·σ². Это случайное блуждание, и через ${sc.steps} шагов оно уже в ${sc.steps} раз хуже бездействия.`;
  } else {
    hint = 'Вмешательство в стабильный процесс не «в среднем нейтрально» — оно систематически увеличивает разброс.';
  }
  return { pass, perRule, hint };
}

/**
 * Empirical check of the reference — for the UI and for tests: run the rules on
 * real noise and see whether the variance converges to the algebra.
 *
 * This is NOT the source of truth (the truth is the formula) but its independent
 * confirmation: the noise is generated here, not derived from the same formula.
 */
export function simulateFunnel(sc: FunnelScenario, rule: FunnelRule, n: number, seed: number): number[] {
  const rng = mulberry32(seed);
  let spare: number | null = null;
  const gauss = (): number => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    const u = Math.max(1e-12, rng());
    const v = rng();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };

  const out: number[] = [];
  let aim = 0; // where we aim on the next step
  for (let i = 0; i < n; i++) {
    const eps = sc.sigma * gauss();
    const hit = aim + eps;
    out.push(hit);
    if (rule === 2) aim = -eps;      // compensate ONLY the last miss
    else if (rule === 4) aim = hit;  // aim where the last one landed
  }
  return out;
}
