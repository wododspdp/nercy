/**
 * Ф50-Б6 — классы заявок и приоритеты: точные эталоны M/G/1.
 *
 * Урок фазы, ради которого всё делается: **приоритет не создаёт мощность**.
 * Ускорение важного класса оплачивается замедлением остальных, и сумма оплаты
 * ФИКСИРОВАНА — это закон сохранения Клейнрока:
 *
 *     Σ_k ρ_k · Wq_k = ρ · R / (1 − ρ),    R = Σ_i λ_i · E[S_i²] / 2
 *
 * Правая часть не зависит от дисциплины вовсе. Любая перестановка очереди
 * ПЕРЕКЛАДЫВАЕТ ожидание между классами, а взвешенная сумма остаётся той же.
 *
 * 🔴 ГРАНИЦА, УТОЧНЁННАЯ РЕВЬЮ. Раньше здесь стояло «закон держится для любой
 * work-conserving дисциплины, в том числе preemptive-resume». Это НЕВЕРНО.
 *
 * Эта форма закона требует ещё и НЕВЫТЕСНЯЮЩЕЙ дисциплины: у вытесненной заявки
 * остаточная работа меньше полной S_k, и разложение
 * `E[V_k] = ρ_k·Wq_k + λ_k·E[S_k²]/2` ломается. Замер ревьюера на классах
 * {λ=0.4, τ=0.5, cv=2} и {λ=0.3, τ=2, cv=0.3}: инвариант 3.616 против
 * Σ ρ_k·Wq_k = 3.7525 — невязка 3.77%, а на Cobham 1e-16.
 *
 * Прежний замок это пропускал, потому что его сцена была вырожденной: у обоих
 * классов одинаковые τ и cv — единственный случай, где тождество выполняется
 * СЛУЧАЙНО.
 */

export class PriorityError extends Error {}

/**
 * «Класс почти голодает» — ЧУВСТВИТЕЛЬНОСТЬ, а не порог по σ.
 *
 * 🔴 ПОПРАВЛЕНО ТРЕТЬИМ РЕВЬЮ. Была константа `NEAR_STARVATION = 0.95` и
 * проверка `sigma >= NEAR_STARVATION`, а обоснование в докстринге было написано
 * про множитель `1/((1−σ_пред)(1−σ))`. Флаг и обоснование разошлись, и это
 * видно числом:
 *
 *   ρ₁=0.94, ρ₂=0.005 → σ=0.9450, множитель **303**, Wq=**286.4**, +2 п.п.
 *                       меняют ответ в 1.60 раза → флага НЕ БЫЛО;
 *   ρ₁=0.0001, ρ₂=0.95 → σ=0.9501, множитель 20, Wq=**19.0** → флаг БЫЛ.
 *
 * То есть ровно тот дефект, который блок объявил починенным («при σ=0.97
 * печаталось 254.6 без предупреждения»), просто сдвинутый на полпункта.
 *
 * Теперь критерий = само утверждение докстринга: «если добавить к загрузке
 * ДВА ПРОЦЕНТНЫХ ПУНКТА, ответ меняется хотя бы в полтора раза — печатать такое
 * число молча нельзя».
 */
export const SENSITIVITY_STEP = 0.02;
export const SENSITIVITY_FACTOR = 1.5;

/**
 * Во сколько раз вырастет Wq класса, если добавить `SENSITIVITY_STEP` загрузки.
 * Считается по той же форме `1/((1−σ_пред)(1−σ))`, что стоит в формуле Cobham —
 * не по соседней и не по упрощённой (расхождение обоснований в двух местах было
 * отдельной находкой ревью).
 */
export function loadSensitivity(sigmaPrev: number, sigma: number): number {
  if (sigmaPrev >= 1 || sigma >= 1) return Number.POSITIVE_INFINITY;
  const p2 = sigmaPrev + SENSITIVITY_STEP;
  const s2 = sigma + SENSITIVITY_STEP;
  if (p2 >= 1 || s2 >= 1) return Number.POSITIVE_INFINITY;
  return ((1 - sigmaPrev) * (1 - sigma)) / ((1 - p2) * (1 - s2));
}

/** Класс ещё обслуживается, но его ожидание уже неустойчиво к паре пунктов загрузки. */
function isNearStarved(sigmaPrev: number, sigma: number, starved: boolean): boolean {
  return !starved && loadSensitivity(sigmaPrev, sigma) >= SENSITIVITY_FACTOR;
}

export interface PriorityClass {
  id: string;
  /** интенсивность потока ЭТОГО класса */
  lambda: number;
  /** среднее время обслуживания */
  meanService: number;
  /** коэффициент вариации обслуживания (1 — экспоненциальное) */
  cv?: number;
  /** приоритет: МЕНЬШЕ = важнее (1 обслуживается раньше 2) */
  priority: number;
}

export interface PriorityResult {
  /** классы в порядке приоритета (важные первыми) */
  classes: Array<{
    id: string;
    priority: number;
    rho: number;
    /** ожидание в очереди; Infinity — класс не обслуживается (голодание) */
    Wq: number;
    /** true, если этот класс голодает: мощности до него не доходит */
    starved: boolean;
    /**
     * 🔴 Ф50-Б6 (LOW второго ревью): ГОЛОДАНИЕ — НЕ ОБРЫВ НА σ=1.
     *
     * Раньше класс объявлялся голодающим ровно при σ≥1, а при σ=0.97 печаталось
     * «254.6» — число без единого предупреждения, хотя оно уже почти
     * бессмысленно.
     *
     * Критерий — ЧУВСТВИТЕЛЬНОСТЬ (`loadSensitivity`), а не порог по σ: см.
     * докстринг наверху файла и находку третьего ревью (Wq=286 печаталось
     * молча, Wq=19 — с плашкой).
     */
    nearStarved: boolean;
  }>;
  /** суммарная загрузка */
  rho: number;
  /** остаточная работа R = Σ λ_i E[S_i²] / 2 */
  residual: number;
  /**
   * 🔴 Ф50-Б6 (MEDIUM второго ревью): ГРАНИЦА КАК ВЕЛИЧИНА, А НЕ КАК ПРОЗА.
   *
   * `true` — дисциплина РЕАЛИЗОВАНА в движке, и формулу есть с чем сверить
   * замером (Cobham: невязка закона 1e-16, расхождение с DES меряется в тестах).
   * `false` — формула есть, физики нет: вытеснение (`preemptive-resume`) в
   * движке не реализовано, поэтому число НИКЕМ не проверено.
   *
   * Ревьюер назвал причину точно: «непроверяемый практикой код гниёт молча» —
   * именно в `preemptiveResumeWq` жила ложная теорема о законе сохранения,
   * прожившая до второго ревью. Пока физики нет, флаг обязан быть виден тому,
   * кто возьмётся показывать это число человеку.
   */
  verifiedAgainstEngine: boolean;
  /** какая дисциплина посчитана — чтобы вердикт не приписали чужой */
  discipline: 'non-preemptive' | 'preemptive-resume';
}

/** E[S²] по среднему и КВ: Var + mean² = mean²(cv² + 1). */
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

/** Остаточная работа R = Σ λ_i · E[S_i²] / 2 — общая для всех дисциплин. */
export function residualWork(classes: PriorityClass[]): number {
  validate(classes);
  let acc = 0;
  for (const c of classes) acc += (c.lambda * secondMoment(c.meanService, c.cv ?? 1)) / 2;
  return acc;
}

/** Подряд идущие классы одного приоритета (после `ordered`) — уровни. */
function levels(list: PriorityClass[]): PriorityClass[][] {
  const out: PriorityClass[][] = [];
  for (const c of list) {
    const last = out.at(-1);
    if (last !== undefined && last[0]!.priority === c.priority) last.push(c);
    else out.push([c]);
  }
  return out;
}

/** Классы, отсортированные по важности; ничьи — по порядку объявления (порядок вывода; числа уровня — общие). */
function ordered(classes: PriorityClass[]): PriorityClass[] {
  return classes
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (a.c.priority !== b.c.priority ? a.c.priority - b.c.priority : a.i - b.i))
    .map((x) => x.c);
}

/**
 * НЕВЫТЕСНЯЮЩИЙ приоритет (Cobham): начатое обслуживание не прерывается.
 *
 *     Wq_k = R / ((1 − σ_{k−1}) · (1 − σ_k)),   σ_k = Σ_{i ≤ k} ρ_i
 *
 * ⚠ ГОЛОДАНИЕ названо словом, а не числом: когда σ доходит до 1, формула для
 * низших классов расходится, и «Wq = 1.8e6» на экране — бесполезная величина.
 * Такой класс помечается `starved`, а Wq у него Infinity.
 */
export function cobhamWq(classes: PriorityClass[]): PriorityResult {
  const R = residualWork(classes);
  const list = ordered(classes);
  const rhoTotal = list.reduce((a, c) => a + c.lambda * c.meanService, 0);

  const out: PriorityResult['classes'] = [];
  let sigmaPrev = 0;
  // В5 (ревью): классы РАВНОГО приоритета — один уровень с общей очередью по приходу (как в движке);
  // для уровня σ растёт на сумму его ρ, и Wq у всех его классов одно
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
    // FCFS-внутри-класса без вытеснения — ровно то, что делает движок
    verifiedAgainstEngine: true,
    discipline: 'non-preemptive',
  };
}

/**
 * ВЫТЕСНЯЮЩИЙ приоритет с ВОЗОБНОВЛЕНИЕМ (preemptive-resume): важный класс
 * прерывает работу над менее важным, и та потом продолжается с места остановки.
 *
 *     W_k = E[S_k]/(1 − σ_{k−1}) + R_k / ((1 − σ_{k−1})(1 − σ_k)),
 *     R_k = Σ_{i ≤ k} λ_i E[S_i²] / 2
 *
 * Отличие от Cobham содержательное: высший класс НЕ ВИДИТ низших вовсе — в его
 * ожидание входит только остаточная работа своих же (и более важных) заявок.
 */
export function preemptiveResumeWq(classes: PriorityClass[]): PriorityResult {
  validate(classes);
  const list = ordered(classes);
  const rhoTotal = list.reduce((a, c) => a + c.lambda * c.meanService, 0);

  const out: PriorityResult['classes'] = [];
  let sigmaPrev = 0;
  let Rk = 0;
  // В5: уровень равного приоритета — члены друг друга не вытесняют; σ и R_k — по уровню целиком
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
     * ✅ ФИЗИКА ПОЯВИЛАСЬ. Раньше здесь стоял `false` с подписью «движок
     * вытеснение не умеет, значит это число не сверено ни с одним замером».
     * Теперь `StationCfg.preemption = 'resume'` реализовано в движке, и формула
     * сверена с ЗАМЕРОМ, а не сама с собой.
     *
     * Замер (5 сидов, окно 360 000, ρ=0.8, классы {λ=0.4, τ=0.5, cv=2} и
     * {λ=0.3, τ=2, cv=0.3}):
     *   важный  — DES 0.3153 против формулы 0.3125;
     *   низший  — DES 6.1447 против формулы 6.1500.
     * Максимальное расхождение — **0.9%**.
     *
     * И предсказание про закон сохранения тоже подтвердилось замером: невязка
     * **3.70%** при ожидавшихся ~3.8%, тогда как невытесняющая дисциплина на
     * ТОЙ ЖЕ сцене даёт 0.11% — разрыв в 33 раза. Это СВОЙСТВО ДИСЦИПЛИНЫ (у
     * прерванной заявки остаточная работа меньше полной), а не ошибка формулы.
     *
     * Что доказывает, что это именно `resume`, а не `repeat`: загрузка 0.8009 у
     * ОБЕИХ дисциплин при 86 549 прерываниях против нуля. Повтор работы поднял
     * бы загрузку.
     */
    verifiedAgainstEngine: true,
    discipline: 'preemptive-resume',
  };
}

export interface ConservationResult {
  /** Σ ρ_k · Wq_k — левая часть, считается по ЗАМЕРЕННЫМ ожиданиям */
  weighted: number;
  /** ρ·R/(1−ρ) — правая часть, НЕ зависящая от дисциплины */
  invariant: number;
  /** относительная невязка |Σ − инвариант| / инвариант */
  gap: number;
  /** применим ли закон вообще (work-conserving и ρ < 1) */
  applicable: boolean;
  reason: string;
}

/**
 * Проверка закона сохранения Клейнрока.
 *
 * АНТИ-ЦИРКУЛЯРНОСТЬ: правая часть считается по ОСТАТОЧНОЙ РАБОТЕ (λ, E[S²]),
 * а не подстановкой Cobham в себя. Поэтому сравнение осмысленно и для ЗАМЕРА:
 * подставив сюда Wq из DES, получаем независимую проверку движка.
 *
 * @param wqByClass ожидания по классам: id → Wq (из формулы ИЛИ из замера)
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
