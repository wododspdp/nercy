/**
 * Ф29 — повторы и мёртвая очередь: замкнутые формы.
 *
 * Модель: попытка обработки неуспешна с вероятностью p независимо от предыдущих;
 * попыток не больше m; после исчерпания сущность уходит в DLQ.
 * Число попыток N = min(G, m), где G — геометрическая (число попыток до первого успеха).
 *
 * Это ЭТАЛОН для DES: он приходит к тем же числам другим маршрутом (событийный прогон),
 * поэтому расхождение = баг, а не «настройка допуска».
 */

function checkP(p: number): void {
  if (!(p >= 0 && p < 1)) throw new Error(`retry: вероятность отказа p должна быть в [0,1), получено ${p}`);
}

function checkM(m: number): void {
  if (!Number.isInteger(m) || m < 1) throw new Error(`retry: maxAttempts должен быть целым ≥1, получено ${m}`);
}

/**
 * Среднее число попыток на сущность: `E[N] = Σ_{k=1..m} p^(k-1) = (1−p^m)/(1−p)`.
 * Вывод — через `E[N] = Σ_k P(N ≥ k)`, где `P(N ≥ k) = p^(k-1)`.
 */
export function expectedAttempts(pFail: number, maxAttempts: number): number {
  checkP(pFail);
  checkM(maxAttempts);
  if (pFail === 0) return 1;
  return (1 - Math.pow(pFail, maxAttempts)) / (1 - pFail);
}

/**
 * Добавочная нагрузка от повторов: `λ_эффективная / λ_номинальная`.
 * Именно эта цифра объясняет, почему система «падает на ровном месте»:
 * наивный расчёт по номинальной λ её не содержит вовсе.
 */
export function retryLoadFactor(pFail: number, maxAttempts: number): number {
  return expectedAttempts(pFail, maxAttempts);
}

/** Доля сущностей, исчерпавших попытки и ушедших в DLQ: `p^m`. */
export function dlqShare(pFail: number, maxAttempts: number): number {
  checkP(pFail);
  checkM(maxAttempts);
  return Math.pow(pFail, maxAttempts);
}

/** Доля успеха с k-й попытки, k = 1..m: `p^(k-1)·(1−p)`. Сумма = 1 − p^m. */
export function successShareByAttempt(pFail: number, maxAttempts: number): number[] {
  checkP(pFail);
  checkM(maxAttempts);
  const out: number[] = [];
  for (let k = 1; k <= maxAttempts; k++) out.push(Math.pow(pFail, k - 1) * (1 - pFail));
  return out;
}

/**
 * Фактическая загрузка с учётом повторов против наивной.
 * `ρ_эфф = λ·E[N]/(c·μ)`; наивный расчёт даёт `λ/(c·μ)` и систематически занижает.
 */
export function effectiveRho(
  lambda: number,
  mu: number,
  servers: number,
  pFail: number,
  maxAttempts: number,
): { naive: number; effective: number; ratio: number } {
  if (!(mu > 0) || !(servers > 0)) throw new Error('retry: требуются mu>0 и servers>0');
  const naive = lambda / (servers * mu);
  const factor = retryLoadFactor(pFail, maxAttempts);
  return { naive, effective: naive * factor, ratio: factor };
}

export type BackoffSpec =
  | { kind: 'const'; delay: number }
  | { kind: 'expo'; base: number; factor?: number; cap?: number; jitter?: 'none' | 'full' };

/** Пауза перед попыткой номер `attempt` (1-based), в среднем по джиттеру. */
export function meanBackoffOfAttempt(spec: BackoffSpec, attempt: number): number {
  if (spec.kind === 'const') return Math.max(0, spec.delay);
  const factor = spec.factor ?? 2;
  const raw = spec.base * Math.pow(factor, Math.max(0, attempt - 1));
  const capped = spec.cap === undefined ? raw : Math.min(spec.cap, raw);
  // full jitter — равномерная на [0, capped]: среднее вдвое меньше пикового
  return spec.jitter === 'full' ? capped / 2 : capped;
}

/**
 * Ожидаемое суммарное время в backoff на одну сущность:
 * `Σ_{k=1..m} P(N ≥ k)·E[delay_k] = Σ_{k=1..m} p^(k-1)·E[delay_k]`.
 *
 * `chargeFirstAttempt` (по умолчанию true) — платит ли паузу самая первая попытка.
 * Так ведёт себя ПЕТЛЯ отказов: проход по ребру там уже является повтором.
 * Для прямой доставки (`A → B`) первая отправка повтором не является и паузы не
 * платит — тогда `false`, иначе весь трафик обкладывается тарифом на ровном месте.
 */
export function expectedBackoffTime(
  spec: BackoffSpec,
  pFail: number,
  maxAttempts: number,
  chargeFirstAttempt = true,
): number {
  checkP(pFail);
  checkM(maxAttempts);
  let sum = 0;
  for (let k = chargeFirstAttempt ? 1 : 2; k <= maxAttempts; k++) {
    sum += Math.pow(pFail, k - 1) * meanBackoffOfAttempt(spec, k);
  }
  return sum;
}
