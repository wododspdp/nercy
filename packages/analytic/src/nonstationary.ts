/**
 * Ф25 — нестационарный спрос: поточечно-стационарное приближение (PSA) и ЕГО ГРАНИЦА.
 *
 * ⚠ Главное, что нужно понять про этот файл: здесь НЕТ эталона.
 * Кингман, Сакасегава, Erlang C — стационарные формулы. При λ(t) они перестают
 * быть истиной, и подменять ими замер нельзя. PSA — это приближение, у которого
 * измерена область применимости; всё, что оно возвращает, помечено как приближение.
 * Истина в нестационарном режиме — DES с репликациями (`@ops/core`).
 *
 * Почему модуль не знает типа `RateProfile` из `@ops/core`: он принимает λ как
 * обычную функцию `(t) => number`. Так analytic не зависит от движка, а сверка
 * «замкнутая форма против симуляции» остаётся сверкой двух независимых кодов.
 *
 * Источник метода: Green, Kolesar & Whitt, «Coping with Time-Varying Demand
 * When Setting Staffing Requirements» (POM 2007) — PSA/SIPP и их отказы.
 */

/** Функция интенсивности λ(t) ≥ 0. */
export type RateFn = (t: number) => number;

/**
 * Стационарное Wq для M/M/c при МГНОВЕННОЙ интенсивности λ.
 * При ρ ≥ 1 возвращает `Infinity` — и это не «ошибка вычисления», а сам ответ
 * PSA: приближение не умеет описывать временную перегрузку. Реальная система
 * с ρ(t) > 1 на части периода прекрасно живёт (см. замер Ф25: DES даёт конечное
 * Wq там, где PSA даёт ∞), поэтому `Infinity` здесь — сигнал «PSA неприменимо».
 */
export function pointwiseStationaryWq(lambda: number, mu: number, c: number): number {
  if (!(mu > 0)) throw new Error(`pointwiseStationaryWq: μ должно быть > 0, получено ${mu}`);
  if (!(Number.isInteger(c) && c >= 1)) throw new Error(`pointwiseStationaryWq: c — целое ≥ 1, получено ${c}`);
  if (!(lambda >= 0)) throw new Error(`pointwiseStationaryWq: λ ≥ 0, получено ${lambda}`);
  if (lambda === 0) return 0;
  const a = lambda / mu;
  const rho = a / c;
  if (rho >= 1) return Number.POSITIVE_INFINITY;
  // Erlang C через нормировку на последний член (та же арифметика, что в queues.ts:
  // прямое a^n/n! переполняется). Дублирование намеренное: модуль обязан
  // оставаться независимым от стационарного эталона, чтобы сверка не стала круговой.
  let r = 1;
  let sum = 0;
  for (let n = c; n >= 1; n--) {
    r = (r * n) / a;
    sum += r;
  }
  const pWait = 1 / (1 + (1 - rho) * sum);
  return pWait / (c * mu - lambda);
}

/** Стационарное Lq при мгновенной λ (для сверки с рядом телеметрии). */
export function pointwiseStationaryLq(lambda: number, mu: number, c: number): number {
  const wq = pointwiseStationaryWq(lambda, mu, c);
  return wq === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : lambda * wq;
}

/** Численный интеграл (составная формула Симпсона) — независимый маршрут к Λ(a,b). */
export function integrateNumeric(f: RateFn, a: number, b: number, panels = 2000): number {
  if (!(b >= a)) throw new Error(`integrateNumeric: требуется b ≥ a, получено a=${a}, b=${b}`);
  if (b === a) return 0;
  const n = panels % 2 === 0 ? panels : panels + 1; // Симпсону нужно чётное число панелей
  const h = (b - a) / n;
  let s = f(a) + f(b);
  for (let i = 1; i < n; i++) s += (i % 2 === 1 ? 4 : 2) * f(a + i * h);
  return (s * h) / 3;
}

export interface PsaResult {
  /**
   * Ожидание, УСРЕДНЁННОЕ ПО КЛИЕНТАМ: ∫λ(t)·Wq(λ(t))dt / ∫λ(t)dt.
   * Именно эту величину считает симулятор (`StationMetrics.Wq` — среднее по
   * заявкам). Простое среднее по ВРЕМЕНИ давало бы систематически другое число:
   * заявок больше там, где λ выше, а там же выше и ожидание.
   */
  wqPerCustomer: number;
  /** То же, усреднённое по времени, — для сверки с рядами телеметрии. */
  wqPerTime: number;
  /** Средняя интенсивность λ̄ на окне. */
  meanLambda: number;
  /** Максимальная мгновенная загрузка ρ(t) = λ(t)/(c·μ) на сетке. */
  peakRho: number;
  /** true, если ρ(t) ≥ 1 хоть где-то → PSA возвращает ∞ и НЕПРИМЕНИМО. */
  saturated: boolean;
}

/**
 * PSA на окне [t0, t1]: применяем стационарную формулу к мгновенному λ(t).
 * Сетка — средние точки `panels` равных отрезков (правило средней точки:
 * не обращается к концам окна, где у периодического профиля стык).
 */
export function psaWindow(lambda: RateFn, mu: number, c: number, t0: number, t1: number, panels = 4000): PsaResult {
  if (!(t1 > t0)) throw new Error(`psaWindow: требуется t1 > t0, получено t0=${t0}, t1=${t1}`);
  if (!(Number.isInteger(panels) && panels >= 2)) throw new Error(`psaWindow: panels — целое ≥ 2, получено ${panels}`);
  const dt = (t1 - t0) / panels;
  let num = 0;
  let den = 0;
  let timeSum = 0;
  let peakRho = 0;
  let saturated = false;
  for (let i = 0; i < panels; i++) {
    const t = t0 + (i + 0.5) * dt;
    const l = lambda(t);
    if (!(l >= 0)) throw new Error(`psaWindow: λ(${t}) = ${l} — интенсивность должна быть ≥ 0`);
    const rho = l / (c * mu);
    if (rho > peakRho) peakRho = rho;
    if (rho >= 1) saturated = true;
    const wq = pointwiseStationaryWq(l, mu, c);
    num += l * wq;
    den += l;
    timeSum += wq;
  }
  return {
    wqPerCustomer: den > 0 ? num / den : 0,
    wqPerTime: timeSum / panels,
    meanLambda: den / panels,
    peakRho,
    saturated,
  };
}

/**
 * Время релаксации M/M/1 (порядок величины): τ_rel ≈ τ / (1 − √ρ)².
 * Это масштаб, за который очередь ПРИБЛИЖАЕТСЯ к своему стационару после
 * изменения нагрузки. PSA молча предполагает, что этот масштаб равен нулю.
 */
export function relaxationTime(rho: number, meanServiceTime: number): number {
  if (!(meanServiceTime > 0)) throw new Error(`relaxationTime: τ > 0, получено ${meanServiceTime}`);
  if (!(rho >= 0 && rho < 1)) throw new Error(`relaxationTime: требуется 0 ≤ ρ < 1, получено ${rho}`);
  const d = 1 - Math.sqrt(rho);
  return meanServiceTime / (d * d);
}

/**
 * ЗАМЕРЕННАЯ граница применимости PSA для ОПОРНОГО сценария `PSA_REF`:
 * отношение «период волны / время обслуживания», ниже которого ошибка > 10 %.
 *
 * `PSA_REF` = синус λ̄=0.6, амплитуда 0.3 (ρ(t) гуляет 0.30…0.90), M/M/1, τ=1.
 * Замер (R=32, окно ≥16 периодов): P/τ=400 → +22.5 %, 800 → +15.1 %,
 * 1200 → +12.5 %, 1600 → +9.4 %, 4000 → +2.0 %. Порог 10 % ≈ **P/τ 1400**.
 *
 * 🔴 Это НЕ универсальная константа. Соседние сценарии дают разброс почти на
 * порядок (см. `PSA_BOUNDARY_MEASUREMENTS` и `docs/plans/phase25-nonstationary.md`):
 * при вдвое меньшей амплитуде порог уходит ниже 400, при ρ̄=0.8 — за 2000.
 * Брать это число как «правило для любой системы» — ошибка.
 */
export const PSA_PERIOD_OVER_SERVICE_10PCT = 1400;

/** Один замер границы: сценарий → при каком P/τ ошибка PSA падает до 10 %. */
export interface PsaBoundaryMeasurement {
  label: string;
  meanLambda: number;
  amplitude: number;
  /** ρ(t) на дне и на пике волны */
  rhoRange: [number, number];
  /**
   * P/τ, где ошибка PSA пересекает 10 % сверху вниз.
   * `Infinity` — PSA неприменимо при ЛЮБОМ периоде (ρ(t) достаёт до 1).
   */
  periodOverServiceAt10pct: number;
}

/**
 * Таблица замеров: почему единой константы нет. Числа сняты прогоном DES
 * (M/M/1, τ=1, синус), см. `packages/core/src/nonstationary.test.ts`.
 * Держится в коде, а не только в документе: приближение обязано быть
 * припёрто ЧИСЛОМ в тесте, иначе оно «задокументировано» и забыто.
 */
export const PSA_BOUNDARY_MEASUREMENTS: readonly PsaBoundaryMeasurement[] = [
  { label: 'PSA_REF', meanLambda: 0.6, amplitude: 0.3, rhoRange: [0.3, 0.9], periodOverServiceAt10pct: 1400 },
  { label: 'мягкая волна', meanLambda: 0.6, amplitude: 0.15, rhoRange: [0.45, 0.75], periodOverServiceAt10pct: 400 },
  { label: 'высокая загрузка', meanLambda: 0.8, amplitude: 0.15, rhoRange: [0.65, 0.95], periodOverServiceAt10pct: 2200 },
  { label: 'пик достаёт до 1', meanLambda: 0.6, amplitude: 0.45, rhoRange: [0.15, 1.05], periodOverServiceAt10pct: Number.POSITIVE_INFINITY },
];

/**
 * Во сколько раз период волны длиннее времени релаксации очереди.
 *
 * Задумывалось как универсальный критерий «PSA применимо, если отношение
 * велико». Замер этого НЕ подтвердил: на границе 10 % отношение составило
 * ≈71 (PSA_REF), ≈24 (высокая загрузка) и <20 (мягкая волна) — разброс в 3.5
 * раза. Поэтому величина оставлена как оценка ПОРЯДКА, а не как критерий,
 * и постановка «есть один порог в единицах времени обслуживания» правится
 * вслух: порога, общего для всех сценариев, замером не найдено.
 */
export function psaQuasiStaticRatio(period: number, rhoMean: number, meanServiceTime: number): number {
  if (!(period > 0)) throw new Error(`psaQuasiStaticRatio: период > 0, получено ${period}`);
  return period / relaxationTime(rhoMean, meanServiceTime);
}
