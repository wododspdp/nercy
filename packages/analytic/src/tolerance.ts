/**
 * Единый модуль допусков (Приложение E). Единственный источник правил сравнения.
 *
 * Классы величин:
 *  - EXACT      — точные тождества/закрытые формы (Литтл, M/M/1 стационар, newsvendor).
 *                 Расхождение = баг. Допуск — машинный eps.
 *  - ANALYTIC   — аналитические величины (ρ, Wq, L): относительный ±10% (конфиг).
 *  - SIM        — симуляционные (p95 и пр.): max(±10%, 2×SD между репликациями).
 *  - ESTIMATE   — оценки по данным: |θ̂ − θ| ≤ z·SE(θ̂, n), z=2 default.
 *
 * ЗАПРЕЩЕНО: фиксированный абсолютный допуск на величину, чья точность зависит
 * от n или R. Для таких — SIM или ESTIMATE.
 */

export interface ToleranceResult {
  ok: boolean;
  actual: number;
  expected: number;
  /** абсолютное расхождение |actual − expected| */
  absDiff: number;
  /** относительное расхождение |actual − expected| / |expected| (NaN если expected=0) */
  relDiff: number;
  /** порог, по которому вынесен вердикт (в тех же единицах, что absDiff) */
  band: number;
  rule: 'exact' | 'analytic' | 'sim' | 'estimate';
  detail: string;
}

/** EXACT — точное тождество/закрытая форма. Отклонение за eps = баг. */
export function checkExact(actual: number, expected: number, eps = 1e-9): ToleranceResult {
  const absDiff = Math.abs(actual - expected);
  const relDiff = expected === 0 ? absDiff : absDiff / Math.abs(expected);
  // допуск = eps в абсолюте ИЛИ относительно (что больше) — устойчиво к масштабу
  const band = Math.max(eps, eps * Math.abs(expected));
  return {
    ok: absDiff <= band,
    actual, expected, absDiff, relDiff, band,
    rule: 'exact',
    detail: `exact: |Δ|=${absDiff.toExponential(3)} ≤ ${band.toExponential(3)}`,
  };
}

/** ANALYTIC — относительный допуск (default ±10%). */
export function checkAnalytic(actual: number, expected: number, rel = 0.10): ToleranceResult {
  const absDiff = Math.abs(actual - expected);
  const band = rel * Math.abs(expected);
  const relDiff = expected === 0 ? absDiff : absDiff / Math.abs(expected);
  return {
    ok: absDiff <= band,
    actual, expected, absDiff, relDiff, band,
    rule: 'analytic',
    detail: `analytic: rel=${(relDiff * 100).toFixed(2)}% ≤ ${(rel * 100).toFixed(0)}%`,
  };
}

/**
 * SIM — симуляционная величина против ожидания.
 * Полоса = max(rel·|expected|, kSD·SD). SD — разброс между репликациями.
 */
export function checkSim(
  actual: number,
  expected: number,
  sdBetweenReps: number,
  rel = 0.10,
  kSD = 2,
): ToleranceResult {
  const absDiff = Math.abs(actual - expected);
  const band = Math.max(rel * Math.abs(expected), kSD * Math.abs(sdBetweenReps));
  const relDiff = expected === 0 ? absDiff : absDiff / Math.abs(expected);
  return {
    ok: absDiff <= band,
    actual, expected, absDiff, relDiff, band,
    rule: 'sim',
    detail: `sim: |Δ|=${absDiff.toPrecision(4)} ≤ max(${(rel * 100).toFixed(0)}%·E, ${kSD}·SD=${(kSD * sdBetweenReps).toPrecision(4)})`,
  };
}

/** ESTIMATE — оценка по данным: |θ̂ − θ| ≤ z·SE. */
export function checkEstimate(
  thetaHat: number,
  theta: number,
  se: number,
  z = 2,
): ToleranceResult {
  const absDiff = Math.abs(thetaHat - theta);
  const band = z * Math.abs(se);
  const relDiff = theta === 0 ? absDiff : absDiff / Math.abs(theta);
  return {
    ok: absDiff <= band,
    actual: thetaHat, expected: theta, absDiff, relDiff, band,
    rule: 'estimate',
    detail: `estimate: |Δ|=${absDiff.toPrecision(4)} ≤ ${z}·SE=${band.toPrecision(4)} (${(absDiff / (se || 1)).toFixed(2)}·SE)`,
  };
}

/**
 * PINNED — расхождение аппроксимации с ground truth в ЗАРАНЕЕ ЗАКРЕПЛЁННОЙ полосе
 * (R6: не «задокументировали и забыли», а число в тесте).
 * Проверяет lo ≤ relDiff ≤ hi. Обычно lo=0; hi — известный предел ошибки аппроксимации.
 */
export function checkPinnedBand(
  actual: number,
  expected: number,
  relHi: number,
  relLo = 0,
): ToleranceResult {
  const absDiff = Math.abs(actual - expected);
  const relDiff = expected === 0 ? absDiff : absDiff / Math.abs(expected);
  return {
    ok: relDiff >= relLo && relDiff <= relHi,
    actual, expected, absDiff, relDiff, band: relHi * Math.abs(expected),
    rule: 'analytic',
    detail: `pinned: rel=${(relDiff * 100).toFixed(2)}% в [${(relLo * 100).toFixed(0)}%, ${(relHi * 100).toFixed(0)}%]`,
  };
}
