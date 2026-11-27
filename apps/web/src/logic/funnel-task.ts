/**
 * Ф30, М30.1 — «воронка Деминга»: цена вмешательства в стабильный процесс.
 *
 * Эксперимент Деминга: роняем шарик через воронку, целясь в мишень. Четыре
 * правила наведения. Интуиция говорит, что подстройка после каждого промаха
 * улучшает результат; алгебра говорит обратное — и это доказуемо, а не спорно.
 *
 * Эталон здесь ТОЧНЫЙ и аналитический, симуляция не нужна вовсе:
 * - правило 1 (не трогать): Var = σ²;
 * - правило 2 (компенсировать последний промах): `X_k = ε_k − ε_(k−1)` ⇒ **2σ²**;
 * - правило 4 (целиться туда, куда попал прошлый раз): случайное блуждание, n·σ².
 *
 * Механика проверяет не «знает ли игрок про tampering», а умеет ли он назвать
 * ЧИСЛО: во сколько раз вырастет разброс. Разница между «вмешательство вредит» и
 * «вмешательство удваивает дисперсию» — это разница между лозунгом и инженерией.
 */
import { funnelVariance } from '@ops/analytic';
import { mulberry32 } from '@ops/core';

export type FunnelRule = 1 | 2 | 4;

export interface FunnelScenario {
  /** σ процесса (известна игроку — это стабильный, изученный процесс) */
  sigma: number;
  /** сколько шагов моделируем (важно только для правила 4) */
  steps: number;
  /** какие правила предлагается оценить */
  rules: FunnelRule[];
  /** человекочитаемая легенда */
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
  /** дисперсия результата по каждому правилу */
  variance: Record<FunnelRule, number>;
  /** РАЗБРОС (СКО) результата — то, что называет игрок */
  sd: Record<FunnelRule, number>;
  /** во сколько раз хуже, чем «не трогать» (для разбора, не для ответа) */
  ratioToBaseline: Record<FunnelRule, number>;
}

/** Истина — из аналитического эталона, не из симуляции. */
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

/** Допуск на ответ игрока: ±10% от истинного отношения. */
export const FUNNEL_TOLERANCE = 0.1;

export interface FunnelVerdict {
  pass: boolean;
  perRule: Array<{ rule: FunnelRule; answer: number; truth: number; ok: boolean }>;
  hint: string;
}

/**
 * Игрок называет РАЗБРОС (СКО) результата по каждому правилу, в единицах σ.
 *
 * 🔴 Первая редакция спрашивала ОТНОШЕНИЕ к «не трогать» — и была читаема на
 * 100%: эталон правила 2 равен ровно 2.0 всегда, а эталон правила 4 равен числу
 * шагов, которое печаталось прямо в условии («…(19 шагов)»). Политика
 * `{2: 2, 4: steps}` проходила 300 инстансов из 300. Комментарий на этом месте
 * утверждал обратное — то есть код врал о себе.
 *
 * Ответы в АБСОЛЮТНЫХ единицах закрывают дыру: σ·√2 и σ·√n не совпадают ни с
 * одним числом из условия, и чтобы их назвать, нужны и механизм, и σ, и n.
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
    // «разброс не изменится» — ответ равен σ, то есть уровню «не трогать»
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
 * Эмпирическая проверка эталона — для UI и для тестов: прогоняем правила на
 * реальном шуме и смотрим, сходится ли дисперсия к алгебре.
 *
 * Это НЕ источник истины (истина — формула), а её независимое подтверждение:
 * шум генерируется здесь, а не выводится из той же формулы.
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
  let aim = 0; // куда целимся на следующем шаге
  for (let i = 0; i < n; i++) {
    const eps = sc.sigma * gauss();
    const hit = aim + eps;
    out.push(hit);
    if (rule === 2) aim = -eps;      // компенсируем ТОЛЬКО последний промах
    else if (rule === 4) aim = hit;  // целимся туда, куда попали
  }
  return out;
}
