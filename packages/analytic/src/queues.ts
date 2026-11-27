/**
 * Закрытые формы теории очередей. Чистые функции, без побочных эффектов.
 * Источники: Hopp & Spearman, Factory Physics, ch. 7–9.
 */

export interface MM1Result {
  rho: number;
  /** среднее число в системе */
  L: number;
  /** среднее число в очереди (без обслуживаемых) */
  Lq: number;
  /** среднее время в системе */
  W: number;
  /** среднее время ожидания в очереди */
  Wq: number;
}

/**
 * M/M/1: пуассоновский вход (rate λ), экспоненциальное обслуживание (rate μ).
 * Требует ρ = λ/μ < 1 (стационарность).
 */
export function mm1(lambda: number, mu: number): MM1Result {
  if (lambda <= 0 || mu <= 0) throw new Error('mm1: lambda и mu должны быть > 0');
  const rho = lambda / mu;
  if (rho >= 1) throw new Error(`mm1: нестационарно, ρ=${rho.toFixed(3)} ≥ 1`);
  const L = rho / (1 - rho);
  const Lq = (rho * rho) / (1 - rho);
  const W = 1 / (mu - lambda);
  const Wq = rho / (mu - lambda);
  return { rho, L, Lq, W, Wq };
}

/** Тождество Литтла: L = λ·W. Возвращает L. */
export function little(lambda: number, W: number): number {
  return lambda * W;
}

/**
 * Erlang C: вероятность ожидания P(Wq>0) для M/M/c.
 * a = λ/μ (offered load, эрланги), c серверов, ρ = a/c < 1.
 */
export function erlangC(a: number, c: number): number {
  if (c <= 0 || a <= 0) throw new Error('erlangC: a и c должны быть > 0');
  // ревью Ф24 (M-2): целочисленность не проверялась — в отличие от erlangB/mmck/mm1k.
  // Erlang C определена на целом числе серверов; на дробном обе реализации (старая
  // и новая) давали разный мусор, и это ЭТАЛОН грейдера задач
  if (!Number.isInteger(c)) throw new Error(`erlangC: c — целое число серверов, получено ${c}`);
  const rho = a / c;
  if (rho >= 1) throw new Error(`erlangC: нестационарно, ρ=${rho.toFixed(3)} ≥ 1`);
  /**
   * Ряд нормирован на последний член: `r_n = (a^n/n!) / (a^c/c!)`, считается вниз
   * от `r_c = 1` по `r_{n-1} = r_n · n/a`. Прямое вычисление `a^n/n!` при a≈1000
   * переполняется в Infinity, и результат молча становился NaN (при λ=1000
   * `mmc(...).Lq` возвращал NaN вместо числа). Здесь все члены ограничены.
   *
   * `C = 1 / (1 + (1−ρ)·Σ_{n<c} r_n)` — то же самое тождество, другая арифметика.
   * Маршрут по-прежнему НЕ использует erlangB: перекрёстная проверка сохраняется.
   */
  let r = 1; // r_c
  let sum = 0; // Σ_{n=0}^{c-1} r_n
  for (let n = c; n >= 1; n--) {
    r = (r * n) / a; // r_{n-1}
    sum += r;
  }
  return 1 / (1 + (1 - rho) * sum);
}

/**
 * Erlang B (M/M/c/c, система с потерями без очереди): вероятность блокировки.
 * Рекурсия Erlang (численно устойчива, без факториалов):
 *   B(0,a)=1;  B(n,a) = a·B(n−1,a) / (n + a·B(n−1,a)).
 * a = λ/μ (offered load, эрланги), c — число серверов. НЕЗАВИСИМА от суммы ряда
 * в erlangC() → служит перекрёстной проверкой.
 */
export function erlangB(a: number, c: number): number {
  if (a <= 0) throw new Error('erlangB: a > 0');
  if (c < 1 || !Number.isInteger(c)) throw new Error('erlangB: c — целое ≥ 1');
  let b = 1;
  for (let n = 1; n <= c; n++) b = (a * b) / (n + a * b);
  return b;
}

export interface MMcResult {
  rho: number;
  pWait: number;
  Lq: number;
  Wq: number;
  W: number;
  L: number;
}

/** M/M/c: c параллельных серверов, rate μ каждый. */
export function mmc(lambda: number, mu: number, c: number): MMcResult {
  if (lambda <= 0 || mu <= 0 || c <= 0) throw new Error('mmc: параметры должны быть > 0');
  if (!Number.isInteger(c)) throw new Error(`mmc: c — целое число серверов, получено ${c}`);
  const a = lambda / mu;
  const rho = a / c;
  if (rho >= 1) throw new Error(`mmc: нестационарно, ρ=${rho.toFixed(3)} ≥ 1`);
  const pWait = erlangC(a, c);
  const Wq = pWait / (c * mu - lambda);
  const W = Wq + 1 / mu;
  const Lq = lambda * Wq;
  const L = lambda * W;
  return { rho, pWait, Lq, Wq, W, L };
}

export interface MM1KResult {
  rho: number;
  /** вероятность пустой системы */
  p0: number;
  /** вероятность полной системы (потеря заявки) */
  pK: number;
  /** эффективный throughput = μ·(1−p0) = λ·(1−pK) */
  throughput: number;
  /** доля потерянных заявок */
  lossFraction: number;
}

/**
 * M/M/1/K с потерями: пуассоновский вход λ, экспон. сервис μ,
 * K = системная ёмкость (в очереди + на сервере). Полная система → заявка теряется.
 * Допускает ρ ≥ 1 (конечная система стационарна всегда).
 */
export function mm1k(lambda: number, mu: number, K: number): MM1KResult {
  if (lambda <= 0 || mu <= 0) throw new Error('mm1k: λ, μ > 0');
  if (K < 1 || !Number.isInteger(K)) throw new Error('mm1k: K — целое ≥ 1');
  const rho = lambda / mu;
  let p0: number;
  let pK: number;
  if (Math.abs(rho - 1) < 1e-12) {
    p0 = 1 / (K + 1);
    pK = 1 / (K + 1);
  } else if (rho > 1) {
    /**
     * ревью Ф24 (M-1): `Math.pow(rho, K+1)` при ρ=2, K=1200 даёт Infinity, и
     * `pK` становился NaN. Для ρ>1 делим числитель и знаменатель на ρ^(K+1):
     * `p0 = (ρ−1)/(ρ^(K+1) − 1)` считается через ρ^(-(K+1)), а `pK = p0·ρ^K`
     * переписывается как `(ρ−1)/(ρ − ρ^(-K))` — все степени отрицательные,
     * переполнения нет.
     */
    const invPow = Math.pow(rho, -(K + 1)); // → 0 при больших K, не Infinity
    p0 = ((rho - 1) * invPow) / (1 - invPow);
    pK = (rho - 1) / (rho - Math.pow(rho, -K));
  } else {
    p0 = (1 - rho) / (1 - Math.pow(rho, K + 1));
    pK = p0 * Math.pow(rho, K);
  }
  const throughput = mu * (1 - p0);
  return { rho, p0, pK, throughput, lossFraction: pK };
}

export interface MMcKResult {
  /**
   * ПРЕДЛОЖЕННАЯ нагрузка a/c = λ/(c·μ). В системе с потерями она может быть
   * ≥ 1 и НЕ равна доле занятого времени серверов.
   *
   * ⚠ Ф35 (кросс-валидация с SimPy): это поле легко перепутать с `rho` из
   * `StationMetrics` симулятора, где считается РЕАЛИЗОВАННАЯ загрузка. На одном
   * сценарии сверки они дали 1.2 против 0.883 — расхождение в 1.36 раза, и
   * прямое сравнение выглядело бы как «ошибка движка на 36%», хотя обе величины
   * верны и просто разные. Для сверки с симулятором брать `rhoActual`.
   */
  rho: number;
  /**
   * РЕАЛИЗОВАННАЯ загрузка: доля серверо-времени в обслуживании,
   * `λ·(1−pBlock)/(c·μ)`. Именно её считает симулятор, и именно она никогда
   * не превышает 1.
   */
  rhoActual: number;
  p0: number;
  /** вероятность полной системы (блокировка/потеря) = p_K */
  pBlock: number;
  /** доля потерянных заявок = pBlock */
  lossFraction: number;
  /** эффективный throughput = λ·(1−pBlock) */
  throughput: number;
  /** среднее число в очереди (без обслуживаемых) */
  Lq: number;
  /** среднее число в системе */
  L: number;
  /** среднее ожидание в очереди (по принятым): Wq = Lq / λ_eff */
  Wq: number;
}

/**
 * M/M/c/K с потерями: c серверов (rate μ каждый), системная ёмкость K (в очереди
 * + на серверах), K ≥ c. Полная система → заявка теряется. Допускает ρ ≥ 1
 * (конечная система стационарна всегда).
 *   p_n = a^n/n!·p0            для 0 ≤ n ≤ c
 *   p_n = a^n/(c!·c^{n−c})·p0  для c < n ≤ K
 * Частные случаи (перекрёстные проверки): c=1 → M/M/1/K; K=c → Erlang B (M/M/c/c).
 */
export function mmck(lambda: number, mu: number, c: number, K: number): MMcKResult {
  if (lambda <= 0 || mu <= 0) throw new Error('mmck: λ, μ > 0');
  if (c < 1 || !Number.isInteger(c)) throw new Error('mmck: c — целое ≥ 1');
  if (K < c || !Number.isInteger(K)) throw new Error('mmck: K — целое ≥ c');
  const a = lambda / mu;
  const rho = a / c;
  // ненормированные веса t_n
  const t: number[] = new Array(K + 1).fill(0);
  t[0] = 1;
  for (let n = 1; n <= K; n++) {
    // t_n = t_{n-1} · a / min(n, c)
    t[n] = (t[n - 1]! * a) / Math.min(n, c);
  }
  /**
   * ревью Ф24 (M-1): при a ≳ 709 веса уходят в Infinity и ВСЕ метрики становились
   * NaN (`mmck(1000, 1, 1050, 1100)` → NaN). Веса ненормированные, поэтому их можно
   * поделить на максимум — вероятности от этого не меняются, а переполнение уходит.
   */
  let maxT = 0;
  for (let n = 0; n <= K; n++) if (t[n]! > maxT) maxT = t[n]!;
  if (!Number.isFinite(maxT) || maxT === 0) {
    // переполнение уже случилось на самом большом весе — пересчитываем в лог-шкале
    const logT: number[] = new Array(K + 1).fill(0);
    for (let n = 1; n <= K; n++) logT[n] = logT[n - 1]! + Math.log(a) - Math.log(Math.min(n, c));
    // ревью (L-1): `Math.max(...logT)` разворачивает массив в аргументы и падает
    // с RangeError при K ≳ 125 000 — считаем максимум циклом
    let maxLog = -Infinity;
    for (let n = 0; n <= K; n++) if (logT[n]! > maxLog) maxLog = logT[n]!;
    for (let n = 0; n <= K; n++) t[n] = Math.exp(logT[n]! - maxLog);
  } else {
    for (let n = 0; n <= K; n++) t[n] = t[n]! / maxT;
  }
  let sum = 0;
  for (let n = 0; n <= K; n++) sum += t[n]!;
  /**
   * `p0 = t[0]/sum`, а НЕ `1/sum`: после нормировки `t[0]` больше не равен единице.
   * Пока стояло `1/sum`, возвращалось истинное p0, умноженное на maxT — при a=8,
   * c=4, K=30 ошибка была в 1.15e10 раз, и восстановленное по докстрингу
   * распределение давало Σp_n = 2.88 вместо 1. Остальные метрики не врали:
   * множитель сокращался в произведении `t[n]·p0`.
   *
   * Якорь в textbook-tables проверял `mmck(0.5, 1, 1, 3)`, где a<1 → maxT = t[0] = 1,
   * то есть был слеп к масштабу по построению.
   */
  // нормировка отдельно от p0: `p_n = t[n]·norm`. Раньше роль norm играл сам p0
  // (он был равен 1/sum), и это работало ровно до тех пор, пока t[0] был единицей
  const norm = 1 / sum;
  const p0 = t[0]! * norm;
  const pBlock = t[K]! * norm;
  const throughput = lambda * (1 - pBlock);
  let L = 0;
  let Lq = 0;
  for (let n = 0; n <= K; n++) {
    const pn = t[n]! * norm;
    L += n * pn;
    Lq += Math.max(n - c, 0) * pn;
  }
  const Wq = Lq / throughput; // λ_eff = throughput = λ(1−pBlock)
  // реализованная загрузка: считается по ПРИНЯТОМУ потоку, поэтому ≤ 1 всегда,
  // в отличие от предложенной нагрузки `rho` (см. док-строку MMcKResult)
  const rhoActual = throughput / (c * mu);
  return { rho, rhoActual, p0, pBlock, lossFraction: pBlock, throughput, Lq, L, Wq };
}

/**
 * Аппроксимация Кингмана (VUT) для G/G/1:
 *   Wq ≈ ((Ca² + Cs²) / 2) · (ρ / (1 − ρ)) · τ
 * где τ = среднее время обслуживания, Ca²/Cs² — квадраты CV прихода/обслуживания.
 * При Ca²=Cs²=1 (M/M/1) даёт ТОЧНОЕ Wq.
 */
export function kingmanWq(
  rho: number,
  ca2: number,
  cs2: number,
  meanServiceTime: number,
): number {
  if (rho >= 1) throw new Error(`kingman: ρ=${rho.toFixed(3)} ≥ 1`);
  return ((ca2 + cs2) / 2) * (rho / (1 - rho)) * meanServiceTime;
}

/**
 * Многосерверная аппроксимация Кингмана (Sakasegawa) для G/G/c:
 *   Wq ≈ ((Ca²+Cs²)/2) · (ρ^(√(2(c+1))−1) / (c·(1−ρ))) · τ
 * τ = среднее время обслуживания на сервере. При c=1 сводится к kingmanWq.
 */
export function kingmanWqMultiServer(
  rho: number,
  ca2: number,
  cs2: number,
  meanServiceTime: number,
  c: number,
): number {
  if (rho >= 1) throw new Error(`kingman(c): ρ=${rho.toFixed(3)} ≥ 1`);
  const expo = Math.sqrt(2 * (c + 1)) - 1;
  return ((ca2 + cs2) / 2) * (Math.pow(rho, expo) / (c * (1 - rho))) * meanServiceTime;
}

export interface PoolingResult {
  /** Wq в ОДНОЙ из m раздельных M/M/1 (λ на свой сервер μ). */
  wqSeparate: number;
  /** Wq в объединённой M/M/m (суммарный поток m·λ на m серверов μ). */
  wqPooled: number;
  /** wqPooled / wqSeparate < 1 — выигрыш пула (снижение ожидания). */
  ratio: number;
}

/**
 * Сравнение «раздельно vs пул»: m независимых потоков λ, каждый на своём
 * сервере μ (m очередей M/M/1) ПРОТИВ одной общей очереди m·λ на m серверов
 * μ (M/M/m). Одинаковая суммарная загрузка ρ=λ/μ, но пул режет ожидание.
 * (Явная форма того, что раньше было зашито в тесте.)
 */
export function poolingComparison(lambda: number, mu: number, m: number): PoolingResult {
  if (m < 2 || !Number.isInteger(m)) throw new Error('pooling: m — целое ≥ 2');
  const wqSeparate = mm1(lambda, mu).Wq;
  const wqPooled = mmc(m * lambda, mu, m).Wq;
  return { wqSeparate, wqPooled, ratio: wqPooled / wqSeparate };
}

/**
 * Pollaczek–Khinchine (M/G/1), корпус 2.6:
 *   Wq = (ρ/(1−ρ)) · ((1 + Cs²)/2) · E[S],  ρ = λ·E[S].
 * Ожидание зависит от ДИСПЕРСИИ обслуживания, не только от среднего.
 * Частные случаи (перекрёстные проверки): Cs²=1 → M/M/1 (Wq = ρ/(μ−λ));
 * Cs²=0 → M/D/1 (Wq = ρ/(2(1−ρ))·E[S] — вдвое меньше M/M/1).
 */
export function pollaczekKhinchineWq(lambda: number, meanService: number, cs2: number): number {
  if (lambda <= 0 || meanService <= 0) throw new Error('pollaczekKhinchine: λ и E[S] должны быть > 0');
  if (cs2 < 0) throw new Error('pollaczekKhinchine: Cs² ≥ 0');
  const rho = lambda * meanService;
  if (rho >= 1) throw new Error(`pollaczekKhinchine: нестационарно, ρ=${rho.toFixed(3)} ≥ 1`);
  return (rho / (1 - rho)) * ((1 + cs2) / 2) * meanService;
}

/**
 * Аппроксимация SCV потока УХОДОВ (Whitt linking equation) для G/G/c:
 *   cd² ≈ 1 + (1−ρ²)(ca²−1) + (ρ²/√c)(cs²−1)
 * При c=1 алгебраически ≡ форме корпуса 2.7: cd² = (1−ρ²)·ca² + ρ²·cs².
 * Связывает вариабельность прихода/сервиса с вариабельностью выхода узла —
 * основа декомпозиции сетей (выход одного узла = вход следующего).
 * ТОЧНА для M/M/1 (теорема Бёрка: cd²=1, поток уходов пуассоновский).
 * Определена на ЗАМКНУТОМ [0,1]: ρ=0 → cd²=ca² (узел прозрачен),
 * ρ=1 (насыщение) → cd² = 1 + (cs²−1)/√c; при c=1 → cs² (уходы задаёт сервис).
 */
export function departureScv(rho: number, ca2: number, cs2: number, c = 1): number {
  if (rho < 0 || rho > 1) throw new Error(`departureScv: ρ=${rho} вне [0,1]`);
  if (c < 1 || !Number.isInteger(c)) throw new Error('departureScv: c — целое ≥ 1');
  return 1 + (1 - rho * rho) * (ca2 - 1) + ((rho * rho) / Math.sqrt(c)) * (cs2 - 1);
}

/**
 * Насыщенная 2-машинная линия, экспон. сервис μ каждая, буфер 0,
 * blocking-after-service, первая не голодает. CTMC из 3 состояний
 * (W1W2, B1W2, W1I2), π=(1/3,1/3,1/3) → throughput = μ·P(M2 работает) = (2/3)·μ.
 */
export function saturatedTwoMachineNoBuffer(mu: number): number {
  return (2 / 3) * mu;
}

/* ───────────────────────── Ф53: узел-задержка ───────────────────────── */

export interface MGInfinityResult {
  /** среднее число «в пути» = λ·E[S] (Литтл при бесконечных приборах) */
  L: number;
  /**
   * Дисперсия числа в пути. При пуассоновском входе число в системе M/G/∞
   * распределено ПУАССОНОВСКИ, значит дисперсия РАВНА среднему — это внешняя
   * теорема (Takács), а не наша подгонка, и потому годится ВТОРЫМ независимым
   * маршрутом проверки движка.
   */
  variance: number;
  /** время в системе = само время в пути: ждать нечего */
  W: number;
  /** ожидание в очереди — ТОЖДЕСТВЕННО ноль, очереди не существует */
  Wq: 0;
}

/**
 * M/G/∞ — узел без очереди: приборов столько, сколько нужно.
 *
 * 🔴 ГЛАВНОЕ СВОЙСТВО, РАДИ КОТОРОГО ЭТО ОТДЕЛЬНАЯ МОДЕЛЬ: результат НЕ ЗАВИСИТ
 * от формы распределения времени — только от его среднего. Дорога, где половина
 * машин едет час, а половина три, и дорога, где все едут ровно два, дают ОДНО И
 * ТО ЖЕ среднее число в пути. Разброс здесь не создаёт очереди, потому что
 * очереди нет вовсе; это ровно противоположно станции, где cv² входит в Wq
 * первым множителем (Кингман).
 *
 * ⚠ Отсюда же следует, что «загрузка» у такого узла не определена: делить
 * занятость на число приборов нельзя, приборов бесконечно много. Печатать там
 * ρ = 0 или ρ = 1 одинаково неверно — величины просто нет.
 */
export function mgInfinity(lambda: number, meanTime: number): MGInfinityResult {
  if (!(lambda > 0)) throw new Error(`mgInfinity: λ=${lambda} должна быть > 0`);
  if (!(meanTime >= 0)) throw new Error(`mgInfinity: E[S]=${meanTime} должно быть ≥ 0`);
  const L = lambda * meanTime;
  return { L, variance: L, W: meanTime, Wq: 0 };
}
