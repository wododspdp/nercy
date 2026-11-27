/**
 * SPC (XmR-карты Уилера) + Six Sigma (DPMO ↔ sigma level).
 * Источники: корпус 2.12 (Wheeler, Understanding Variation; Montgomery),
 * корпус 2.13 (MoreSteam conversion table; Coskun & Ialongo 2020 о сдвиге 1.5σ).
 * Чистые функции, детерминизм (без Math.random/Date.now).
 */

/** E2 = 2.660 = 3/d2 (d2 = 1.128 при n=2) — множитель X-карты individuals. */
export const E2 = 2.66;
/** D4 = 3.268 — множитель UCL карты скользящих размахов (mR); LCL mR-карты = 0. */
export const D4 = 3.268;

export interface XmrLimits {
  /** среднее индивидуальных значений X̄ */
  xBar: number;
  /** средний скользящий размах mR̄ = mean(|xᵢ − xᵢ₋₁|) */
  mrBar: number;
  /** UCL X-карты = X̄ + E2·mR̄ */
  ucl: number;
  /** LCL X-карты = X̄ − E2·mR̄ */
  lcl: number;
  /** UCL mR-карты = D4·mR̄ (LCL mR-карты = 0 по построению) */
  mrUcl: number;
}

/**
 * Пределы XmR-карты (individuals + moving range), корпус 2.12:
 *   UCL/LCL = X̄ ± 2.66·mR̄;  mR-UCL = 3.268·mR̄.
 * Условие метода: пределы вычисляют на стабильном (in-control) участке и
 * НЕ пересчитывают под каждую новую точку.
 */
export function xmrLimits(values: readonly number[]): XmrLimits {
  if (values.length < 2) throw new Error('xmrLimits: нужно ≥ 2 точек');
  let sum = 0;
  for (const v of values) sum += v;
  const xBar = sum / values.length;
  let mrSum = 0;
  for (let i = 1; i < values.length; i++) mrSum += Math.abs(values[i]! - values[i - 1]!);
  const mrBar = mrSum / (values.length - 1);
  return {
    xBar,
    mrBar,
    ucl: xBar + E2 * mrBar,
    lcl: xBar - E2 * mrBar,
    mrUcl: D4 * mrBar,
  };
}

/**
 * Φ(z) — функция стандартного нормального распределения.
 * Алгоритм Hart/West (двойная точность, ~1e-15 отн. ошибки ВКЛЮЧАЯ дальние
 * хвосты) — существенно для DPMO: Φ(−6) ≈ 9.87e-10, где полиномиальные
 * аппроксимации с абсолютной ошибкой ~1e-7 бесполезны.
 * Независим от normInv (Acklam) в newsvendor.ts → взаимная перекрёстная проверка.
 */
export function normCdf(z: number): number {
  if (Number.isNaN(z)) return NaN;
  const x = Math.abs(z);
  let tail: number; // P(Z > x) для x ≥ 0
  if (x > 37) {
    tail = 0;
  } else {
    const e = Math.exp((-x * x) / 2);
    if (x < 7.07106781186547) {
      // рациональная аппроксимация Харта
      let n = 3.52624965998911e-2 * x + 0.700383064443688;
      n = n * x + 6.37396220353165;
      n = n * x + 33.912866078383;
      n = n * x + 112.079291497871;
      n = n * x + 221.213596169931;
      n = n * x + 220.206867912376;
      let d = 8.83883476483184e-2 * x + 1.75566716318264;
      d = d * x + 16.064177579207;
      d = d * x + 86.7807322029461;
      d = d * x + 296.564248779674;
      d = d * x + 637.333633378831;
      d = d * x + 793.826512519948;
      d = d * x + 440.413735824752;
      tail = (e * n) / d;
    } else {
      // цепная дробь для дальнего хвоста
      const f = x + 1 / (x + 2 / (x + 3 / (x + 4 / (x + 0.65))));
      tail = e / (f * 2.506628274631); // √(2π)
    }
  }
  return z > 0 ? 1 - tail : tail;
}

/**
 * DPMO по sigma level (корпус 2.13), двусторонние пределы спецификации:
 *   DPMO = 1e6 · [Φ(−(σ − shift)) + Φ(−(σ + shift))].
 * При shift=1.5 дальний хвост Φ(−(σ+shift)) пренебрежимо мал (σ=6 → ~3e-8 DPMO),
 * и формула практически совпадает с одностороннней 1e6·Φ(−(σ−shift)):
 * 6σ→3.4, 5σ→233, 4σ→6210, 3σ→66807.
 * КАВЕРЗА (корпус): сдвиг 1.5σ — эмпирическая конвенция Motorola (Smith/Harry),
 * не математический закон; «чистые» 6σ (shift=0) дают ≈ 0.002 DPMO (оба хвоста,
 * Coskun & Ialongo 2020), а не 3.4.
 */
export function dpmoFromSigma(sigma: number, shift = 1.5): number {
  if (!Number.isFinite(sigma) || sigma < 0) throw new Error('dpmoFromSigma: sigma ≥ 0');
  if (!Number.isFinite(shift) || shift < 0) throw new Error('dpmoFromSigma: shift ≥ 0');
  return 1e6 * (normCdf(-(sigma - shift)) + normCdf(-(sigma + shift)));
}

/**
 * Обратная к dpmoFromSigma: sigma level по DPMO (бисекция; dpmoFromSigma
 * строго убывает по σ). Детерминированная, 200 итераций на [0, 40].
 * Домен: dpmo ∈ (0, 1e6); dpmo ниже ~dpmoFromSigma(40) насыщается к 40.
 */
export function sigmaFromDpmo(dpmo: number, shift = 1.5): number {
  if (!(dpmo > 0 && dpmo < 1e6)) throw new Error('sigmaFromDpmo: dpmo в (0, 1e6)');
  let lo = 0;
  let hi = 40;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (dpmoFromSigma(mid, shift) > dpmo) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ─────────────────── Ф30: правила детекции, ARL, способность ─────────────────── */

/**
 * Константы d₂ для оценки σ по среднему размаху: `σ̂ = R̄/d₂`.
 * Для XmR (n=2) это 1.128 — тот самый делитель, из которого получается E2 = 3/1.128 = 2.66.
 */
export const D2_CONSTANTS: Readonly<Record<number, number>> = {
  2: 1.128, 3: 1.693, 4: 2.059, 5: 2.326, 6: 2.534,
  7: 2.704, 8: 2.847, 9: 2.970, 10: 3.078,
};

/**
 * σ ВНУТРИ подгрупп по среднему скользящему размаху: `mR̄/1.128`.
 *
 * Это НЕ то же самое, что обычное СКО ряда. σ_within измеряет разброс «точка к
 * точке» и слеп к дрейфу уровня; σ_overall видит всё. Когда процесс нестабилен,
 * они расходятся — и подмена одного другим превращает Cpk в число без
 * предсказательной силы (см. `capability`).
 */
export function sigmaFromMr(mrBar: number, subgroupSize = 2): number {
  const d2 = D2_CONSTANTS[subgroupSize];
  if (d2 === undefined) throw new Error(`sigmaFromMr: нет d₂ для n=${subgroupSize} (поддержаны 2..10)`);
  if (!(mrBar >= 0)) throw new Error('sigmaFromMr: mR̄ должно быть ≥0');
  return mrBar / d2;
}

/**
 * Средняя длина серии до сигнала для карты Шухарта с пределами ±3σ при сдвиге
 * среднего на δ сигм: `ARL(δ) = 1/[1 − Φ(3−δ) + Φ(−3−δ)]`.
 *
 * При δ=0 это 370.4 — то есть на СТАБИЛЬНОМ процессе карта всё равно кричит
 * примерно раз в 370 точек. Это не дефект карты, а цена чувствительности, и
 * именно поэтому «сработало правило» ≠ «что-то случилось».
 */
export function arlShewhart(delta: number): number {
  if (!Number.isFinite(delta)) throw new Error('arlShewhart: δ должно быть конечным');
  const alarm = 1 - normCdf(3 - delta) + normCdf(-3 - delta);
  return alarm > 0 ? 1 / alarm : Number.POSITIVE_INFINITY;
}

/** Какие правила детекции проверяем. */
export type SpcRule = 'beyond3sigma' | 'run8' | 'trend6' | 'twoOfThree2sigma' | 'fourOfFive1sigma';

export interface SpcSignal {
  rule: SpcRule;
  /** индекс точки, НА КОТОРОЙ правило сработало */
  index: number;
  description: string;
}

export interface DetectLimits {
  center: number;
  sigma: number;
}

export const ALL_SPC_RULES: readonly SpcRule[] = [
  'beyond3sigma', 'run8', 'trend6', 'twoOfThree2sigma', 'fourOfFive1sigma',
];

/**
 * Правила Western Electric на ряде. ЧИСТАЯ функция: ряд + пределы → сигналы.
 *
 * Пороги длин серий выбраны не «на глаз»: «8 точек подряд по одну сторону» даёт
 * P = 2·(1/2)⁸ ≈ 0.78% на стабильном ряде, а популярное «6 подряд» — 3.1%, то есть
 * вчетверо больше ложных тревог. Ровно поэтому WECO требует 8, а Нельсон — 9.
 */
export function detectRules(
  series: readonly number[],
  limits: DetectLimits,
  rules: readonly SpcRule[] = ALL_SPC_RULES,
): SpcSignal[] {
  const { center, sigma } = limits;
  if (!(sigma > 0)) throw new Error('detectRules: σ должно быть > 0');
  const out: SpcSignal[] = [];
  const use = new Set(rules);
  const z = series.map((v) => (v - center) / sigma);

  for (let i = 0; i < z.length; i++) {
    if (use.has('beyond3sigma') && Math.abs(z[i]!) > 3) {
      out.push({ rule: 'beyond3sigma', index: i, description: `точка за пределом 3σ (z=${z[i]!.toFixed(2)})` });
    }
    if (use.has('run8') && i >= 7) {
      const window = z.slice(i - 7, i + 1);
      if (window.every((v) => v > 0) || window.every((v) => v < 0)) {
        out.push({ rule: 'run8', index: i, description: '8 точек подряд по одну сторону от центра' });
      }
    }
    if (use.has('trend6') && i >= 5) {
      const w = z.slice(i - 5, i + 1);
      const up = w.every((v, k) => k === 0 || v > w[k - 1]!);
      const down = w.every((v, k) => k === 0 || v < w[k - 1]!);
      if (up || down) out.push({ rule: 'trend6', index: i, description: '6 точек подряд монотонно' });
    }
    if (use.has('twoOfThree2sigma') && i >= 2) {
      const w = z.slice(i - 2, i + 1);
      for (const sign of [1, -1]) {
        if (sign * z[i]! > 2 && w.filter((v) => sign * v > 2).length >= 2) {
          out.push({ rule: 'twoOfThree2sigma', index: i, description: '2 из 3 подряд за 2σ с одной стороны' });
          break;
        }
      }
    }
    if (use.has('fourOfFive1sigma') && i >= 4) {
      const w = z.slice(i - 4, i + 1);
      for (const sign of [1, -1]) {
        if (sign * z[i]! > 1 && w.filter((v) => sign * v > 1).length >= 4) {
          out.push({ rule: 'fourOfFive1sigma', index: i, description: '4 из 5 подряд за 1σ с одной стороны' });
          break;
        }
      }
    }
  }
  return out;
}

/**
 * Сумма МАРГИНАЛЬНЫХ вероятностей срабатывания правил на одной точке.
 *
 * ⚠ Это НЕ 1/ARL для набора из нескольких правил, и путать их нельзя.
 * Окна правил перекрываются (соседние позиции проверяют почти те же точки),
 * события сильно коррелированы, поэтому сумма вероятностей ЗАВЫШАЕТ частоту
 * тревог. Замер (3000 испытаний, стабильный нормальный поток):
 *
 * | набор | ARL до первого сигнала | 1/сумма маргинальных | завышение |
 * |---|---|---|---|
 * | только «за 3σ» | 369.2 | 370.4 | 1.00 — одно правило, перекрытия нет |
 * | четыре правила WE | **91.5** | 53.0 | **1.73×** |
 * | те же + «6 монотонных» | 77.2 | 46.2 | 1.67× |
 *
 * Для одиночного правила величина совпадает с 1/ARL точно; для комбинаций
 * используйте `IN_CONTROL_ARL` — там ЗАМЕРЕННЫЕ значения.
 *
 * Вклад отдельных правил (и есть цена чувствительности):
 * «за 3σ» 2·Φ(−3) ≈ 0.0027 · «8 подряд» 2·(1/2)⁸ ≈ 0.0078 ·
 * «6 монотонных» 2/6! ≈ 0.0028 · «2 из 3 за 2σ» и «4 из 5 за 1σ» — того же порядка.
 */
export function expectedFalseAlarmRate(rules: readonly SpcRule[]): number {
  const p2s = normCdf(-2); // доля точек за 2σ с ОДНОЙ стороны
  const p1s = normCdf(-1); // то же для 1σ
  const per: Record<SpcRule, number> = {
    beyond3sigma: 2 * normCdf(-3),
    run8: 2 * 0.5 ** 8,
    trend6: 2 / 720,
    /**
     * Реализация требует, чтобы СИГНАЛЬНАЯ точка была за порогом (см. `detectRules`),
     * поэтому вероятность считается по последней точке окна: она за порогом И среди
     * предыдущих набралось достаточно. Прежняя формула этого условия не учитывала и
     * расходилась с замером в 1.5× для «2 из 3» и 1.18× для «4 из 5» (ревью, MED-11).
     */
    twoOfThree2sigma: 2 * p2s * (1 - (1 - p2s) ** 2),
    fourOfFive1sigma: 2 * p1s * (4 * p1s ** 3 * (1 - p1s) + p1s ** 4),
  };
  let sum = 0;
  for (const r of new Set(rules)) sum += per[r];
  return sum;
}

/**
 * ЗАМЕРЕННЫЕ средние длины серий до первого ложного сигнала (in-control).
 *
 * `single` сверен с замкнутой формой (369.2 против 370.4 — совпадение),
 * `we4` — 91.5 при опубликованных 91.75 (Champ & Woodall, Technometrics 29(4),
 * 1987). ⚠ В плане v5 стояло 91.25 — это число не подтвердилось ни независимым
 * замером, ни источниками; исправлено.
 */
export const IN_CONTROL_ARL = {
  /** только «точка за 3σ» */
  single: 370.4,
  /** четыре правила Western Electric */
  we4: 91.5,
  /** те же плюс «6 монотонных» (правило Нельсона) */
  we4WithTrend: 77.2,
  /**
   * Набор, которым судится стабильность в `capability`: «за 3σ» + «8 подряд» +
   * «6 монотонных». Замер ревью на 800 испытаниях — 125.4.
   */
  stabilityRules: 125.4,
} as const;

export interface Capability {
  /** потенциальная способность по σ_within */
  cp: number;
  cpk: number;
  /** фактическая способность по σ_overall (то, что видит клиент) */
  pp: number;
  ppk: number;
  sigmaWithin: number;
  sigmaOverall: number;
  /**
   * Верен ли Cpk вообще. Cpk определён ТОЛЬКО для статистически управляемого
   * процесса: на нестабильном ряде он описывает прошлое, но ничего не обещает
   * про будущее — а его для того и считают.
   */
  stable: boolean;
  warning?: string;
}

/**
 * Индексы способности с ЯВНЫМ разделением двух сигм.
 *
 * Cp/Cpk считаются по σ_within (потенциал процесса, если убрать дрейф),
 * Pp/Ppk — по σ_overall (что получает клиент). Их расхождение и есть мера того,
 * сколько потерь даёт нестабильность. Показывать только Cpk — значит рапортовать
 * потенциал вместо факта.
 */
export function capability(values: readonly number[], lsl: number, usl: number): Capability {
  if (values.length < 2) throw new Error('capability: нужно ≥ 2 точек');
  if (!(usl > lsl)) throw new Error('capability: верхняя граница допуска должна быть больше нижней');
  const lim = xmrLimits(values);
  const sigmaWithin = sigmaFromMr(lim.mrBar);
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const sigmaOverall = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  const idx = (sigma: number): { c: number; ck: number } => {
    if (!(sigma > 0)) return { c: Number.POSITIVE_INFINITY, ck: Number.POSITIVE_INFINITY };
    return {
      c: (usl - lsl) / (6 * sigma),
      ck: Math.min((usl - mean) / (3 * sigma), (mean - lsl) / (3 * sigma)),
    };
  };
  const within = idx(sigmaWithin);
  const overall = idx(sigmaOverall);
  const rules: SpcRule[] = ['beyond3sigma', 'run8', 'trend6'];
  const signals = sigmaWithin > 0 ? detectRules(values, { center: lim.xBar, sigma: sigmaWithin }, rules) : [];
  /**
   * Срабатывания СКЛЕИВАЮТСЯ в эпизоды. `detectRules` отдаёт по срабатыванию на
   * позицию, и одна длинная серия даёт их десяток (замер ревью: 20 одинаковых
   * точек → `run8` срабатывает 13 раз), тогда как ARL считает события ДО ПЕРВОГО
   * сигнала. Сравнивать эти величины напрямую значило сравнивать разные единицы.
   */
  const episodes = signals.reduce<number[]>((acc, sig) => {
    const last = acc[acc.length - 1];
    if (last === undefined || sig.index > last + 1) acc.push(sig.index);
    else acc[acc.length - 1] = sig.index;
    return acc;
  }, []).length;
  /**
   * 🔴 «Стабилен» — это НЕ «ни одного сигнала за всю историю».
   *
   * Замер уронил первую версию, и правильно: на стабильном ряде из 300 точек
   * ложная тревога практически неизбежна — только правило 3σ даёт одну на 370
   * точек, а три правила вместе ≈ одну на 75. Требовать нуля значило бы объявлять
   * нестабильным ЛЮБОЙ достаточно длинный ряд, то есть учить ровно тому
   * заблуждению, против которого фаза и написана («сработало правило» ≠ «что-то
   * случилось»).
   *
   * Сравниваем наблюдённое число сигналов с ОЖИДАЕМЫМ фоном, с пуассоновским
   * запасом 3σ. Ожидаемая частота каждого правила известна аналитически.
   */
  /**
   * Фон считается по ЗАМЕРЕННОМУ ARL для ИМЕННО ЭТОГО набора правил. Ревью поймало
   * две ошибки сразу: бралась константа для набора из пяти правил (77.2), хотя
   * проверяются три (замер: 125.4), и сравнивались разные единицы — срабатывания
   * против событий-до-первого-сигнала. Обе гасили друг друга, и число «работало»
   * случайно.
   */
  const expected = values.length / IN_CONTROL_ARL.stabilityRules;
  const threshold = expected + 3 * Math.sqrt(Math.max(expected, 1));
  /**
   * Выброс судится по тому, НАСКОЛЬКО он далеко, с поправкой на длину ряда.
   *
   * Ревью поймало, что прежний порог проглатывал точку на 7.2σ в ряду из 60
   * («процесс управляем», Cpk отдан молча). Но и обратная крайность неверна:
   * «любая точка за 3σ» на ряде из 300 срабатывает больше чем в половине случаев
   * на ИДЕАЛЬНОМ процессе — 1−(1−0.0027)³⁰⁰ ≈ 55%, и тогда стабильных процессов
   * не бывает вовсе.
   *
   * Правильный вопрос: могло ли САМОЕ далёкое наблюдение появиться случайно на
   * ряде такой длины. Ожидаемое число точек за |z| — это `n·2Φ(−|z|)`; если оно
   * меньше 0.01, случайностью это не объясняется. Для замера ревью (7.2σ, n=60)
   * получается 3.6e−11 — особая причина; для 3.2σ на 300 точках — 0.41, то есть
   * рядовое событие.
   */
  const maxZ = sigmaWithin > 0
    ? values.reduce((m, v) => Math.max(m, Math.abs((v - lim.xBar) / sigmaWithin)), 0)
    : 0;
  const expectedBeyond = values.length * 2 * normCdf(-maxZ);
  const outlier = maxZ > 3 && expectedBeyond < 0.01;
  const stable = !outlier && episodes <= threshold;
  return {
    cp: within.c,
    cpk: within.ck,
    pp: overall.c,
    ppk: overall.ck,
    sigmaWithin,
    sigmaOverall,
    stable,
    ...(stable
      ? {}
      : {
          warning:
            `Процесс НЕ статистически управляем (${episodes} эпизод(ов) сигналов` +
            `${outlier ? `, включая выброс ${maxZ.toFixed(1)}σ — случайно такой не появляется` : ''}) — Cpk здесь не имеет ` +
            'предсказательной силы: он описывает прошлое, а обещать будущее может только стабильный процесс.',
        }),
  };
}

/**
 * Ф30, «воронка Деминга»: дисперсия результата при каждом из правил
 * вмешательства. Точная алгебра, симуляция не нужна.
 *
 * - правило 1 (не трогать): `σ²`;
 * - правило 2 (компенсировать последнее отклонение): `X_k = ε_k − ε_(k−1)` ⇒ **2σ²**;
 * - правило 4 (целиться туда, куда попал прошлый раз): случайное блуждание, `n·σ²`.
 *
 * Это и есть измеримый tampering: вмешательство в стабильный процесс не
 * «нейтрально», оно УДВАИВАЕТ разброс — и с числом здесь спорить не о чем.
 */
export function funnelVariance(rule: 1 | 2 | 4, sigma2: number, steps = 1): number {
  if (!(sigma2 >= 0)) throw new Error('funnelVariance: σ² должно быть ≥0');
  if (rule === 1) return sigma2;
  if (rule === 2) return 2 * sigma2;
  if (!(Number.isInteger(steps) && steps >= 1)) throw new Error('funnelVariance: число шагов должно быть целым ≥1');
  return steps * sigma2;
}
