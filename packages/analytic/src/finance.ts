/**
 * Ф38 — деньги во времени: NPV / IRR / payback / EAC + оборотный капитал (CCC)
 * и мост «CCC ↔ закон Литтла».
 *
 * Зачем это отдельно от `economics.ts`. Там — юнит-экономика ПОД НАГРУЗКОЙ:
 * U-кривая, ρ* = 1/(1+√(h/k)), square-root staffing, простая окупаемость без
 * дисконтирования. Здесь — деньги КОМПАНИИ: одна и та же операция стоит разное
 * в зависимости от того, когда за неё платят. `economics.paybackPeriod` намеренно
 * не тронут: он про «цена ÷ выгода за период», а `cashFlowPayback` — про поток
 * платежей, и это разные вопросы с разными ловушками.
 *
 * ГЛАВНОЕ, ради чего фаза существует: три из четырёх «правил инвестирования»,
 * которым учат по умолчанию, ЛОМАЮТСЯ на воспроизводимых числах, и здесь они
 * ломаются вычислимо, а не в назидание:
 *   1. «IRR > барьера ⇒ брать» — у потока может быть ДВА IRR (см. `irr`);
 *   2. «брать проект с бо́льшим IRR» — при взаимоисключении верен NPV;
 *   3. «окупаемость короче ⇒ лучше» — payback слеп ко всему после срока;
 *   4. сравнение активов с разным сроком службы по NPV — ошибка, нужен EAC.
 *
 * АНТИ-ЦИРКУЛЯРНОСТЬ (обязательство перед тестом): ни одна функция здесь не
 * является «единственным маршрутом» к своему числу. NPV проверяется прямым
 * суммированием, IRR — алгебраически (квадратное уравнение) и сканированием
 * сетки, EAC — двумя маршрутами (аннуитетный фактор и обратное приведение).
 *
 * Чистые функции. Ни React, ни побочных эффектов, ни времени системы.
 */

/* ────────────────────────── денежный поток ────────────────────────── */

/**
 * Денежный поток по периодам. `flows[0]` относится к моменту t=0 и НЕ
 * дисконтируется — это соглашение, а не мелочь: сдвиг на один период меняет
 * NPV сильнее, чем любая правка ставки.
 */
export type CashFlows = readonly number[];

function assertFlows(flows: CashFlows, who: string): void {
  if (!Array.isArray(flows) || flows.length === 0) {
    throw new Error(`${who}: денежный поток должен быть непустым массивом`);
  }
  for (let t = 0; t < flows.length; t++) {
    if (!Number.isFinite(flows[t]!)) {
      throw new Error(`${who}: поток[${t}] должен быть конечным числом, получено ${flows[t]}`);
    }
  }
}

function assertRate(rate: number, who: string): void {
  if (!Number.isFinite(rate)) throw new Error(`${who}: ставка должна быть конечной, получено ${rate}`);
  if (rate <= -1) throw new Error(`${who}: ставка должна быть > −1 (иначе 1+r ≤ 0), получено ${rate}`);
}

/**
 * Чистая приведённая стоимость: `NPV(r) = Σ_t CF_t / (1+r)^t`, t от 0.
 *
 * Возведение в степень — через накопительное умножение, а не `Math.pow`:
 * на длинных горизонтах разница в последних битах, но тест на монотонность
 * дисконт-фактора не любит скачки.
 */
export function npv(rate: number, flows: CashFlows): number {
  assertRate(rate, 'npv');
  assertFlows(flows, 'npv');
  let df = 1;
  let acc = 0;
  for (let t = 0; t < flows.length; t++) {
    acc += flows[t]! * df;
    df /= 1 + rate;
  }
  return acc;
}

/**
 * Число смен знака в потоке — верхняя граница количества положительных корней
 * (правило знаков Декарта применительно к полиному по x = 1/(1+r)).
 *
 * Используется как ДИАГНОСТИКА и как перекрёстная сверка в тестах, но НЕ как
 * часть алгоритма поиска корней: правило даёт верхнюю границу, а не ответ.
 * Ровно одна смена знака ⇒ IRR единственный, и это единственный случай, когда
 * «правило IRR» вообще имеет право на жизнь.
 */
export function signChanges(flows: CashFlows): number {
  assertFlows(flows, 'signChanges');
  let changes = 0;
  let prev = 0;
  for (const cf of flows) {
    if (cf === 0) continue;
    const s = Math.sign(cf);
    if (prev !== 0 && s !== prev) changes++;
    prev = s;
  }
  return changes;
}

/* ────────────────────────────── IRR ────────────────────────────── */

export interface IrrOptions {
  /** Нижняя граница поиска по ставке. По умолчанию −0.99 (при r→−1 NPV расходится). */
  readonly lo?: number;
  /** Верхняя граница. По умолчанию 10 (=1000% годовых). */
  readonly hi?: number;
  /** Шаг сканирования сетки для поиска брекетов. По умолчанию 1e-3. */
  readonly step?: number;
  /** Точность бисекции по ставке. По умолчанию 1e-12. */
  readonly tol?: number;
}

/**
 * ВСЕ ставки в диапазоне, при которых NPV = 0.
 *
 * Маршрут: сканирование сетки → брекет по смене знака → бисекция внутри
 * каждого брекета. Именно ВСЕ, а не «первый»: возврат первого корня — это тот
 * самый баг, из-за которого правило «IRR > барьера» выглядит рабочим на потоке
 * (−100, +230, −132), у которого корня два.
 *
 * Честное ограничение: корень чётной кратности (график касается нуля, не
 * пересекая) сканированием по смене знака НЕ ловится. Отдельно проверяется
 * попадание узлов сетки в ноль; всё остальное — за границей метода, и это
 * записано здесь, а не замолчано.
 */
export function irrAll(flows: CashFlows, opts: IrrOptions = {}): number[] {
  assertFlows(flows, 'irrAll');
  const lo = opts.lo ?? -0.99;
  const hi = opts.hi ?? 10;
  const step = opts.step ?? 1e-3;
  const tol = opts.tol ?? 1e-12;
  if (!(lo > -1)) throw new Error(`irrAll: нижняя граница должна быть > −1, получено ${lo}`);
  if (!(hi > lo)) throw new Error(`irrAll: hi (${hi}) должно быть больше lo (${lo})`);
  if (!(step > 0)) throw new Error(`irrAll: шаг должен быть > 0, получено ${step}`);

  const roots: number[] = [];
  const push = (r: number): void => {
    // сетка может дать один и тот же корень с двух сторон — не дублируем
    if (roots.some((x) => Math.abs(x - r) <= Math.max(1e-9, tol * 10))) return;
    roots.push(r);
  };

  let a = lo;
  let fa = npv(a, flows);
  if (fa === 0) push(a);
  const n = Math.ceil((hi - lo) / step);
  for (let i = 1; i <= n; i++) {
    const b = Math.min(lo + i * step, hi);
    const fb = npv(b, flows);
    if (fb === 0) {
      push(b);
    } else if (fa !== 0 && Math.sign(fa) !== Math.sign(fb)) {
      push(bisect(flows, a, b, fa, tol));
    }
    a = b;
    fa = fb;
  }
  roots.sort((x, y) => x - y);
  return roots;
}

function bisect(flows: CashFlows, lo: number, hi: number, fLo: number, tol: number): number {
  let a = lo;
  let b = hi;
  let fa = fLo;
  for (let i = 0; i < 200 && b - a > tol; i++) {
    const m = (a + b) / 2;
    const fm = npv(m, flows);
    if (fm === 0) return m;
    if (Math.sign(fm) === Math.sign(fa)) {
      a = m;
      fa = fm;
    } else {
      b = m;
    }
  }
  return (a + b) / 2;
}

/**
 * Результат IRR — намеренно РАЗМЕЧЕННОЕ объединение, а не число.
 *
 * Функция, возвращающая `number`, обязана соврать в двух из трёх случаев:
 * при отсутствии корня ей нечего вернуть, при двух корнях она выберет один и
 * не скажет об этом. Тип, который нельзя случайно прочитать как число, —
 * это и есть защита от правила «IRR > барьера».
 */
export type IrrResult =
  | { readonly kind: 'unique'; readonly rate: number }
  | { readonly kind: 'multiple'; readonly rates: readonly number[] }
  | { readonly kind: 'none' };

/** IRR с честным ответом о количестве корней. */
export function irr(flows: CashFlows, opts: IrrOptions = {}): IrrResult {
  const roots = irrAll(flows, opts);
  if (roots.length === 0) return { kind: 'none' };
  if (roots.length === 1) return { kind: 'unique', rate: roots[0]! };
  return { kind: 'multiple', rates: roots };
}

/**
 * Можно ли вообще применять правило «IRR > барьера».
 *
 * Нельзя ровно тогда, когда корень не единственный. Отдельная функция нужна,
 * чтобы условие проверялось ЯВНО, а не подразумевалось вызывающим кодом.
 */
export function irrRuleApplicable(flows: CashFlows, opts: IrrOptions = {}): boolean {
  return irr(flows, opts).kind === 'unique';
}

/* ──────────────────────────── payback ──────────────────────────── */

export type CashFlowPaybackKind = 'periods' | 'never';

export interface CashFlowPaybackResult {
  readonly kind: CashFlowPaybackKind;
  /**
   * Срок в периодах, дробный (линейная интерполяция внутри периода, в котором
   * накопленный поток переходит через ноль). `Infinity`, если не окупается.
   */
  readonly periods: number;
  /** Накопленный поток по периодам — чтобы «почему столько» было видно, а не угадывалось. */
  readonly cumulative: readonly number[];
}

/**
 * Срок окупаемости по потоку платежей. `discounted = true` → дисконтированная
 * окупаемость (накапливаются приведённые потоки).
 *
 * Метрика включена НЕ потому, что она хорошая, а потому что её ловушка должна
 * быть вычислима: payback игнорирует всё, что происходит после момента
 * окупаемости, и потому систематически выбирает проекты с ранними мелкими
 * поступлениями против проектов с поздними крупными.
 */
export function cashFlowPayback(flows: CashFlows, rate = 0): CashFlowPaybackResult {
  assertFlows(flows, 'cashFlowPayback');
  assertRate(rate, 'cashFlowPayback');
  const cumulative: number[] = [];
  let acc = 0;
  let df = 1;
  for (let t = 0; t < flows.length; t++) {
    acc += flows[t]! * df;
    df /= 1 + rate;
    cumulative.push(acc);
  }
  for (let t = 0; t < cumulative.length; t++) {
    if (cumulative[t]! >= 0) {
      if (t === 0) return { kind: 'periods', periods: 0, cumulative };
      const before = cumulative[t - 1]!;
      const gained = cumulative[t]! - before;
      // gained > 0 гарантировано: раз предыдущий < 0, а текущий ≥ 0
      return { kind: 'periods', periods: t - 1 + -before / gained, cumulative };
    }
  }
  return { kind: 'never', periods: Number.POSITIVE_INFINITY, cumulative };
}

/* ─────────────────────── аннуитет и EAC ─────────────────────── */

/**
 * Аннуитетный фактор: `AF(r,n) = (1 − (1+r)^−n)/r`, при r=0 → n.
 *
 * Это приведённая стоимость потока из n единичных платежей в конце периодов
 * 1..n. Вырожденный случай r=0 выделен явно: формула даёт 0/0.
 */
export function annuityFactor(rate: number, periods: number): number {
  assertRate(rate, 'annuityFactor');
  if (!Number.isInteger(periods) || periods <= 0) {
    throw new Error(`annuityFactor: число периодов должно быть целым > 0, получено ${periods}`);
  }
  if (rate === 0) return periods;
  return (1 - Math.pow(1 + rate, -periods)) / rate;
}

/**
 * Эквивалентные годовые затраты из уже посчитанной приведённой стоимости:
 * `EAC = PV / AF(r,n)`.
 *
 * Маршрут №1 из двух. Второй маршрут (обратное приведение: найти постоянный
 * платёж X, чьё дисконтированное суммирование даёт тот же PV) живёт в тесте и
 * реализован там независимо — сверять EAC своей же формулой бессмысленно.
 */
export function eacFromPv(pv: number, rate: number, periods: number): number {
  if (!Number.isFinite(pv)) throw new Error(`eacFromPv: PV должно быть конечным, получено ${pv}`);
  return pv / annuityFactor(rate, periods);
}

export interface AssetCost {
  readonly name: string;
  /** Единовременная цена в момент t=0 (положительное число = расход). */
  readonly capex: number;
  /** Расход за период, одинаковый в периодах 1..life. */
  readonly opexPerPeriod: number;
  /** Срок службы в периодах. */
  readonly life: number;
  /** Остаточная стоимость в конце срока (поступление). По умолчанию 0. */
  readonly salvage?: number;
}

export interface EacResult {
  readonly name: string;
  /** Приведённая стоимость всех расходов за срок службы (положительное = дороже). */
  readonly pvCost: number;
  readonly annuityFactor: number;
  /** Эквивалентные затраты за период. Именно это сравнимо между разными сроками. */
  readonly eac: number;
  readonly life: number;
}

/**
 * EAC актива — единственный корректный способ сравнить активы с РАЗНЫМ сроком
 * службы.
 *
 * Прямое сравнение по PV затрат систематически хвалит короткоживущий актив:
 * он просто платит меньше периодов. EAC делит на аннуитетный фактор и тем
 * приводит оба к «сколько это стоит в год».
 */
export function assetEac(asset: AssetCost, rate: number): EacResult {
  if (!Number.isFinite(asset.capex)) throw new Error(`assetEac: capex должен быть конечным`);
  if (!Number.isFinite(asset.opexPerPeriod)) throw new Error(`assetEac: opex должен быть конечным`);
  const af = annuityFactor(rate, asset.life);
  const salvage = asset.salvage ?? 0;
  const pvCost = asset.capex + asset.opexPerPeriod * af - salvage * Math.pow(1 + rate, -asset.life);
  return { name: asset.name, pvCost, annuityFactor: af, eac: pvCost / af, life: asset.life };
}

/* ──────────────── сравнение взаимоисключающих проектов ──────────────── */

export interface ProjectFlows {
  readonly name: string;
  readonly flows: CashFlows;
}

export interface RankingComparison {
  readonly byNpv: string;
  /** `null`, если хотя бы у одного проекта IRR не единственный — тогда критерий неприменим. */
  readonly byIrr: string | null;
  readonly byPayback: string;
  /** true, если хотя бы два критерия указывают на РАЗНЫЕ проекты. */
  readonly disagree: boolean;
  /** Верный выбор при взаимоисключении — всегда NPV. Дублируется явно, чтобы не пришлось «помнить». */
  readonly correct: string;
  readonly detail: readonly {
    readonly name: string;
    readonly npv: number;
    readonly irr: IrrResult;
    readonly payback: number;
  }[];
}

/**
 * Сравнение взаимоисключающих проектов тремя критериями сразу.
 *
 * Смысл функции не в том, чтобы «посчитать три метрики», а в том, чтобы
 * РАСХОЖДЕНИЕ между ними стало значением, которое можно проверить тестом и
 * показать игроку. Пока расхождение живёт в тексте методички, оно
 * недоказуемо; здесь оно возвращается полем `disagree`.
 */
export function compareMutuallyExclusive(projects: readonly ProjectFlows[], rate: number): RankingComparison {
  if (projects.length < 2) throw new Error('compareMutuallyExclusive: нужно минимум два проекта');
  const detail = projects.map((p) => ({
    name: p.name,
    npv: npv(rate, p.flows),
    irr: irr(p.flows),
    payback: cashFlowPayback(p.flows).periods,
  }));

  const best = <T>(xs: readonly T[], score: (x: T) => number): T =>
    xs.reduce((a, b) => (score(b) > score(a) ? b : a));

  const byNpv = best(detail, (d) => d.npv).name;
  const allUnique = detail.every((d) => d.irr.kind === 'unique');
  const byIrr = allUnique
    ? best(detail, (d) => (d.irr.kind === 'unique' ? d.irr.rate : Number.NEGATIVE_INFINITY)).name
    : null;
  const byPayback = best(detail, (d) => -d.payback).name;

  const picks = [byNpv, byIrr, byPayback].filter((x): x is string => x !== null);
  const disagree = new Set(picks).size > 1;
  return { byNpv, byIrr, byPayback, disagree, correct: byNpv, detail };
}

/* ─────────────── оборотный капитал: CCC и мост к Литтлу ─────────────── */

export interface CccInput {
  /** Средние запасы (в деньгах). */
  readonly inventory: number;
  /** Себестоимость продаж за период. */
  readonly cogs: number;
  /** Средняя дебиторская задолженность. */
  readonly receivables: number;
  /** Выручка за период. */
  readonly revenue: number;
  /** Средняя кредиторская задолженность. */
  readonly payables: number;
  /** Дней в периоде. По умолчанию 365. */
  readonly daysInPeriod?: number;
}

export interface CccResult {
  /** Days Inventory Outstanding — дни, которые деньги лежат в запасах. */
  readonly dio: number;
  /** Days Sales Outstanding — дни ожидания оплаты от клиента. */
  readonly dso: number;
  /** Days Payable Outstanding — дни, которые бесплатно кредитует поставщик. */
  readonly dpo: number;
  /** CCC = DIO + DSO − DPO. Отрицательный CCC означает: оборот финансируют поставщики. */
  readonly ccc: number;
}

/**
 * Цикл оборота денежных средств: `CCC = DIO + DSO − DPO`.
 *
 * Знаменатели РАЗНЫЕ и это не опечатка: запасы и кредиторка меряются
 * себестоимостью (COGS), дебиторка — выручкой. Считать всё от выручки —
 * самая частая ошибка, и она занижает DIO ровно на маржу.
 *
 * Источник определения: Richards V. D., Laughlin E. J., «A Cash Conversion
 * Cycle Approach to Liquidity Analysis», Financial Management 9(1):32–38, 1980.
 */
export function cashConversionCycle(input: CccInput): CccResult {
  const days = input.daysInPeriod ?? 365;
  if (!(days > 0)) throw new Error(`cashConversionCycle: дней в периоде должно быть > 0, получено ${days}`);
  if (!(input.cogs > 0)) throw new Error(`cashConversionCycle: COGS должен быть > 0, получено ${input.cogs}`);
  if (!(input.revenue > 0)) throw new Error(`cashConversionCycle: выручка должна быть > 0, получено ${input.revenue}`);
  for (const [k, v] of [
    ['inventory', input.inventory],
    ['receivables', input.receivables],
    ['payables', input.payables],
  ] as const) {
    if (!Number.isFinite(v) || v < 0) throw new Error(`cashConversionCycle: ${k} должно быть конечным ≥ 0, получено ${v}`);
  }
  const dio = (input.inventory / input.cogs) * days;
  const dso = (input.receivables / input.revenue) * days;
  const dpo = (input.payables / input.cogs) * days;
  return { dio, dso, dpo, ccc: dio + dso - dpo };
}

export interface FrozenCapital {
  /** Среднее число заявок в системе, L = λ·W (закон Литтла). */
  readonly wip: number;
  /** Замороженный капитал = v·L. Единовременная, НЕ потоковая величина. */
  readonly frozen: number;
  /** Поток издержек держания за единицу времени = holdingRate·frozen. */
  readonly holdingCostRate: number;
}

/**
 * Мост «операции ↔ финансы»: если каждая заявка несёт стоимость v, то в системе
 * заморожено `v·L = v·λ·W`.
 *
 * Это и есть CCC, увиденный через закон Литтла: CCC — то же W, только для денег,
 * а λ — темп, которым деньги в этот цикл входят. Отсюда практический вывод,
 * ради которого фаза существует: сокращение W при неизменном λ высвобождает
 * `v·λ·ΔW` ЕДИНОВРЕМЕННО плюс поток экономии `holdingRate ×` высвобожденное.
 *
 * `holdingRate` задаётся в тех же единицах времени, что λ и W (например, за
 * день, если λ — заявок в день). Ставка держания реального капитала обычно
 * 15–30% годовых: процент + хранение + риск устаревания.
 *
 * ⚠ Честная оговорка, которую обязан показывать UI: v нарастает по ходу
 * процесса (сырьё дешевле готового), поэтому строго это Σ накопленной
 * стоимости по заявкам. Одно v на класс — приемлемое упрощение, но упрощение.
 */
export function frozenCapital(valuePerUnit: number, lambda: number, w: number, holdingRate = 0): FrozenCapital {
  if (!Number.isFinite(valuePerUnit) || valuePerUnit < 0) {
    throw new Error(`frozenCapital: стоимость заявки должна быть конечной ≥ 0, получено ${valuePerUnit}`);
  }
  if (!(lambda >= 0) || !Number.isFinite(lambda)) throw new Error(`frozenCapital: λ должно быть конечным ≥ 0, получено ${lambda}`);
  if (!(w >= 0) || !Number.isFinite(w)) throw new Error(`frozenCapital: W должно быть конечным ≥ 0, получено ${w}`);
  if (!(holdingRate >= 0) || !Number.isFinite(holdingRate)) {
    throw new Error(`frozenCapital: ставка держания должна быть конечной ≥ 0, получено ${holdingRate}`);
  }
  const wip = lambda * w;
  const frozen = valuePerUnit * wip;
  return { wip, frozen, holdingCostRate: holdingRate * frozen };
}

export interface CapitalRelease {
  /** Единовременно высвобожденный капитал = v·λ·(W_до − W_после). */
  readonly oneTime: number;
  /** Экономия потока издержек держания за единицу времени. */
  readonly perPeriod: number;
  /**
   * Капитал, СОЖЖЁННЫЙ отброшенными заявками за единицу времени.
   *
   * Анти-гейминг: отбросить очередь — не значит высвободить капитал. Заявка,
   * в которую уже вложено v и которая выброшена, уносит эти деньги насовсем.
   * Считается отдельной строкой именно чтобы «сократил L отбрасыванием»
   * не читалось как улучшение.
   */
  readonly burnedByDropped: number;
}

/**
 * Сколько денег высвобождает сокращение времени в системе — и сколько при этом
 * сожжено отбрасыванием.
 *
 * `droppedRate` — отброшенных заявок за единицу времени (та же единица, что λ).
 */
export function capitalRelease(
  valuePerUnit: number,
  lambda: number,
  wBefore: number,
  wAfter: number,
  holdingRate = 0,
  droppedRate = 0,
): CapitalRelease {
  const before = frozenCapital(valuePerUnit, lambda, wBefore, holdingRate);
  const after = frozenCapital(valuePerUnit, lambda, wAfter, holdingRate);
  if (!(droppedRate >= 0) || !Number.isFinite(droppedRate)) {
    throw new Error(`capitalRelease: темп отбрасывания должен быть конечным ≥ 0, получено ${droppedRate}`);
  }
  return {
    oneTime: before.frozen - after.frozen,
    perPeriod: before.holdingCostRate - after.holdingCostRate,
    burnedByDropped: valuePerUnit * droppedRate,
  };
}

/**
 * CCC, переведённый в деньги через темп операций: `замороженный капитал = v·λ·CCC`.
 *
 * Ровно та же арифметика, что `frozenCapital`, но с явным именем — потому что в
 * финансовом отделе это называется «оборотный капитал», а в цехе «WIP», и то,
 * что это одно и то же число, и есть содержание моста.
 *
 * `throughputPerDay` — заявок (заказов) в день, `ccc` — в днях.
 */
export function workingCapitalFromCcc(valuePerUnit: number, throughputPerDay: number, ccc: number): number {
  if (!Number.isFinite(ccc)) throw new Error(`workingCapitalFromCcc: CCC должен быть конечным, получено ${ccc}`);
  // отрицательный CCC законен (поставщик финансирует оборот) и даёт отрицательный,
  // то есть высвобожденный, капитал — это не ошибка входа
  return valuePerUnit * throughputPerDay * ccc;
}

/* ───────────── неравенство Berkeley: своё железо vs облако ───────────── */

export interface OwnVsCloud {
  /** Стоимость единицы работы на своём железе С УЧЁТОМ утилизации. */
  readonly effectiveOwnCost: number;
  /** Цена единицы работы в облаке. */
  readonly cloudCost: number;
  readonly cheaper: 'own' | 'cloud' | 'tie';
  /** Утилизация, при которой затраты сравниваются. */
  readonly breakEvenUtilization: number;
}

/**
 * Неравенство из «A View of Cloud Computing» (Armbrust et al., CACM 53(4):50–58,
 * 2010; техотчёт UCB/EECS-2009-28 назывался «Above the Clouds»):
 * своё железо дешевле облака, только если `Cost_own / Utilization < Cost_cloud`.
 *
 * Смысл: за простаивающий сервер платят полностью. Это тот же ρ-аргумент, что
 * в U-кривой `economics.ts`, только выраженный в деньгах: делить на утилизацию —
 * и есть перевод «мощность куплена целиком» на финансовый язык.
 */
export function ownVsCloud(ownCostPerUnit: number, utilization: number, cloudCostPerUnit: number): OwnVsCloud {
  if (!(ownCostPerUnit >= 0) || !Number.isFinite(ownCostPerUnit)) {
    throw new Error(`ownVsCloud: стоимость своего должна быть конечной ≥ 0, получено ${ownCostPerUnit}`);
  }
  if (!(utilization > 0) || utilization > 1) {
    throw new Error(`ownVsCloud: утилизация должна быть в (0,1], получено ${utilization}`);
  }
  if (!(cloudCostPerUnit > 0) || !Number.isFinite(cloudCostPerUnit)) {
    throw new Error(`ownVsCloud: цена облака должна быть конечной > 0, получено ${cloudCostPerUnit}`);
  }
  const effectiveOwnCost = ownCostPerUnit / utilization;
  const cheaper = effectiveOwnCost < cloudCostPerUnit ? 'own' : effectiveOwnCost > cloudCostPerUnit ? 'cloud' : 'tie';
  return {
    effectiveOwnCost,
    cloudCost: cloudCostPerUnit,
    cheaper,
    breakEvenUtilization: ownCostPerUnit / cloudCostPerUnit,
  };
}
