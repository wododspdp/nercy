/**
 * Ф33 — Теория ограничений как РЕЖИМ ПРИНЯТИЯ РЕШЕНИЙ (ядро, без UI).
 *
 * ToC в этом проекте — не отдельная математика, а смена оптики: система не набор
 * независимых функций, а ЦЕПЬ, и её выход задаёт самое слабое звено. Если узел A
 * переваривает 1000 заявок/мин, а следующий за ним B падает от 50, то ускорение A
 * не даёт ничего — кроме растущего незавершённого производства перед B.
 *
 * Здесь это утверждение переведено из лозунга в вычислимую процедуру. Каждый из
 * пяти фокусирующих шагов Голдратта — функция, возвращающая ЧИСЛО, а не совет:
 *
 *   1. identifyConstraint  — где цепь рвётся (и не путать станцию с рынком);
 *   2. exploitConstraint   — выжать ограничение без покупки мощности;
 *   3. subordinateRelease  — подчинить запуск темпу ограничения (rope);
 *   4. elevateConstraint   — расширить и увидеть, куда ограничение переехало;
 *   5. inertiaCheck        — цена того, что политика осталась у старого горлышка.
 *
 * ⚠ ГРАНИЦА МОДЕЛИ, названная вслух. Флюид-модель линии здесь ДЕТЕРМИНИРОВАННАЯ:
 * никакой вариабельности, никаких очередей по Кингману. Это осознанно — она отвечает
 * ровно на один вопрос («сколько система выдаёт и где копится НЗП»), и на него
 * отвечает точно. Второй вопрос — «сколько времени заявка проводит в системе» — к
 * ней не адресуется: при подчинении не-горлышка ровно под темп барабана его ρ→1,
 * и по Кингману время ожидания взрывается, хотя выпуск не меняется ни на единицу.
 * Именно поэтому `bufferProtection` считает защитную мощность отдельно: цепь без
 * защитной мощности выдаёт паспортный выход только до первого сбоя.
 *
 * Инвариант проекта: числа считает analytic, а не LLM. ЛП-часть опирается на
 * готовое ядро `lp.ts` (симплекс с правилом Бланда + двойственность) — своего
 * решателя здесь нет.
 */

import { simplexMax, type LpResult } from './lp.js';

// ─────────────────────────────────────────────────────────────────────────────
// 1. Система как цепь
// ─────────────────────────────────────────────────────────────────────────────

/** Станция последовательной линии. */
export interface TocStation {
  id: string;
  /** число параллельных серверов c_i (≥ 1, не обязательно целое — это ёмкость) */
  servers: number;
  /** темп ОДНОГО сервера μ_i, ед./ч */
  rate: number;
  /**
   * visit ratio v_i — сколько раз одна единица продукта проходит станцию.
   * Rework и возвраты живут здесь. Ловушка №2 ToC: «самая медленная станция» —
   * та, у кого мал μ; ОГРАНИЧЕНИЕ — та, у кого мала `c·μ/v`. Это разные станции.
   */
  visits?: number;
  /** доля времени, когда станция реально доступна (переналадки, обеды, поломки) */
  availability?: number;
  /** доля годных на выходе станции; брак отсекается сразу за ней */
  yield?: number;
}

export interface TocSystem {
  /** станции в порядке потока: 0 → 1 → … → n−1 */
  stations: readonly TocStation[];
  /**
   * рыночный спрос, ед. годного выхода/ч. Это ПОЛНОЦЕННОЕ ограничение цепи:
   * если он ниже мощности любой станции, покупка оборудования даёт ноль.
   */
  demand: number;
}

function num(v: number | undefined, dflt: number): number {
  return v === undefined ? dflt : v;
}

function checkStation(st: TocStation, i: number): void {
  const where = `станция ${i} (${st.id})`;
  if (!(st.servers > 0) || !Number.isFinite(st.servers)) throw new Error(`toc: ${where}: servers должно быть > 0`);
  if (!(st.rate > 0) || !Number.isFinite(st.rate)) throw new Error(`toc: ${where}: rate должно быть > 0`);
  const v = num(st.visits, 1);
  if (!(v > 0) || !Number.isFinite(v)) throw new Error(`toc: ${where}: visits должно быть > 0`);
  const a = num(st.availability, 1);
  if (!(a > 0) || a > 1) throw new Error(`toc: ${where}: availability должно быть в (0, 1]`);
  const y = num(st.yield, 1);
  if (!(y > 0) || y > 1) throw new Error(`toc: ${where}: yield должно быть в (0, 1]`);
}

export function checkSystem(sys: TocSystem): void {
  if (sys.stations.length === 0) throw new Error('toc: в цепи должна быть хотя бы одна станция');
  sys.stations.forEach(checkStation);
  if (!(sys.demand > 0) || !Number.isFinite(sys.demand)) throw new Error('toc: demand должен быть > 0 и конечен');
}

/**
 * «Сырая» мощность станции — сколько единиц она способна ПРОПУСТИТЬ через себя
 * за час с учётом повторных визитов и доступности: `c·μ·A / v`.
 * Годность сюда не входит: часть пропущенного окажется браком.
 */
export function rawCapacity(st: TocStation): number {
  return (st.servers * st.rate * num(st.availability, 1)) / num(st.visits, 1);
}

/**
 * Мощность каждой станции В ЕДИНИЦАХ ГОДНОГО ВЫХОДА ВСЕЙ ЦЕПИ.
 *
 * Чтобы на выходе линии появилась одна годная единица, станция j должна пропустить
 * `1 / Π_{k≥j} y_k` единиц — брак ниже по потоку обесценивает её работу задним числом.
 * Отсюда `capacity_j = rawCapacity_j · Π_{k=j..n−1} y_k`.
 */
export function systemCapacities(stations: readonly TocStation[]): number[] {
  const n = stations.length;
  const out = new Array<number>(n).fill(0);
  let suffix = 1;
  for (let j = n - 1; j >= 0; j--) {
    suffix *= num(stations[j]!.yield, 1);
    out[j] = rawCapacity(stations[j]!) * suffix;
  }
  return out;
}

/** Произведение всех yield — во столько раз запуск больше годного выхода. */
export function totalYield(stations: readonly TocStation[]): number {
  return stations.reduce((acc, st) => acc * num(st.yield, 1), 1);
}

export interface ConstraintReport {
  /** 'market' — мощности хватает, ограничивает спрос; 'station' — рвётся звено */
  kind: 'market' | 'station';
  /** самая слабая станция (всегда заполнена, даже когда ограничивает рынок) */
  stationIndex: number;
  stationId: string;
  /** максимально достижимый выход системы: `min(спрос, min_j capacity_j)` */
  thMax: number;
  /** мощности станций в единицах годного системного выхода */
  capacities: number[];
  /** загрузка ρ_j = спрос / capacity_j; ρ > 1 — станция физически не тянет спрос */
  loads: number[];
  /** отрыв ρ первого от ρ второго — анти-гейминг генератора задач (нужен ≥ 0.1) */
  gap: number;
  /** станция, которая станет ограничением следующей */
  nextStationIndex: number;
  /** предел, в который упрётся система после расширения текущего ограничения */
  nextLimit: number;
}

/**
 * ШАГ 1 — НАЙТИ ОГРАНИЧЕНИЕ.
 *
 * Две ловушки, которые здесь закрыты числом:
 * · ограничением может быть РЫНОК — тогда `kind:'market'`, и любая покупка мощности
 *   даёт ровно нулевой прирост выхода (проверяется тестом);
 * · «самая медленная станция» ≠ горлышко: сравниваются `c·μ·A/v`, а не голые μ.
 */
export function identifyConstraint(sys: TocSystem): ConstraintReport {
  checkSystem(sys);
  const caps = systemCapacities(sys.stations);
  let idx = 0;
  for (let j = 1; j < caps.length; j++) if (caps[j]! < caps[idx]!) idx = j;

  // второй по слабости — то, во что упрёмся после расширения текущего
  let nextIdx = -1;
  for (let j = 0; j < caps.length; j++) {
    if (j === idx) continue;
    if (nextIdx === -1 || caps[j]! < caps[nextIdx]!) nextIdx = j;
  }
  const nextCap = nextIdx === -1 ? Number.POSITIVE_INFINITY : caps[nextIdx]!;

  const minCap = caps[idx]!;
  const loads = caps.map((c) => sys.demand / c);
  const sorted = [...loads].sort((a, b) => b - a);
  const gap = sorted.length > 1 ? sorted[0]! - sorted[1]! : Number.POSITIVE_INFINITY;

  return {
    kind: minCap < sys.demand ? 'station' : 'market',
    stationIndex: idx,
    stationId: sys.stations[idx]!.id,
    thMax: Math.min(sys.demand, minCap),
    capacities: caps,
    loads,
    gap,
    nextStationIndex: nextIdx,
    nextLimit: Math.min(sys.demand, nextCap),
  };
}

/** Достижимый выход системы — то же `min(спрос, min мощность)`, коротко. */
export function throughput(sys: TocSystem): number {
  checkSystem(sys);
  return Math.min(sys.demand, Math.min(...systemCapacities(sys.stations)));
}

/** Новая система с изменённой станцией (чистая функция, вход не мутируется). */
export function withStation(sys: TocSystem, index: number, patch: Partial<TocStation>): TocSystem {
  if (index < 0 || index >= sys.stations.length) throw new Error(`toc: нет станции с индексом ${index}`);
  const stations = sys.stations.map((st, i) => (i === index ? { ...st, ...patch } : st));
  return { ...sys, stations };
}

/** Умножить мощность станции на коэффициент (покупка/снятие оборудования). */
export function scaleStation(sys: TocSystem, index: number, factor: number): TocSystem {
  if (!(factor > 0) || !Number.isFinite(factor)) throw new Error('toc: factor должен быть > 0 и конечен');
  return withStation(sys, index, { servers: sys.stations[index]!.servers * factor });
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Флюид-модель линии: что делает запуск
// ─────────────────────────────────────────────────────────────────────────────

export interface FluidStationFlow {
  id: string;
  /** приходит на станцию, ед./ч */
  arrivalRate: number;
  /** реально обрабатывается: `min(приход, rawCapacity)` */
  processRate: number;
  /** уходит дальше годным: `processRate · yield` */
  goodOutRate: number;
  /** скорость роста НЗП ПЕРЕД станцией, ед./ч (приход минус обработка) */
  wipGrowthRate: number;
  /** загрузка станции, `processRate / rawCapacity` */
  utilization: number;
  /** станция голодает — работы меньше, чем она способна съесть */
  starved: boolean;
}

export interface FluidLineResult {
  /** темп запуска СЫРЬЯ в линию, ед./ч */
  releaseRate: number;
  /** годный выход системы, ед./ч */
  outputRate: number;
  /**
   * Суммарная скорость накопления запаса, ед./ч. Тождественно равна
   * `releaseRate − outputRate` при yield = 1 — запущенное и не вышедшее не исчезает.
   */
  wipGrowthRate: number;
  /**
   * Сырьё, которое даже не вошло в линию (копится ПЕРЕД первой станцией).
   * Это ещё не НЗП цеха, но уже замороженные деньги.
   */
  backlogGrowthRate: number;
  /**
   * НЗП ВНУТРИ линии — то, что уже запущено и застряло между станциями.
   * Именно эта величина растёт, когда разгоняют не-горлышко: материал переезжает
   * со двора в цех, превращаясь из сырья в незавершённое производство, а выпуск
   * не двигается ни на единицу. Суммарный запас при этом не меняется — поэтому
   * мерить надо ЭТО число, а не «весь WIP».
   */
  inProcessGrowthRate: number;
  horizon: number;
  totalOutput: number;
  /** весь накопленный запас к концу горизонта (стартуем с пустой линии; рост линеен) */
  wipAtHorizon: number;
  /** из него — НЗП внутри линии */
  inProcessAtHorizon: number;
  perStation: FluidStationFlow[];
}

/**
 * Детерминированная флюид-модель последовательной линии.
 *
 * Ровно эта рекурсия делает афоризм ToC вычислимым: поток срезается каждой
 * станцией по её мощности, а разница «пришло минус обработано» не исчезает —
 * она становится НЗП. Выход системы не может превысить самое узкое место,
 * сколько бы ни грузили вход; всё лишнее превращается в запас.
 */
export function fluidLine(sys: TocSystem, releaseRate: number, horizon = 1): FluidLineResult {
  checkSystem(sys);
  if (!(releaseRate >= 0) || !Number.isFinite(releaseRate)) throw new Error('toc: releaseRate должен быть конечным и ≥ 0');
  if (!(horizon > 0) || !Number.isFinite(horizon)) throw new Error('toc: horizon должен быть > 0 и конечен');

  const perStation: FluidStationFlow[] = [];
  let flow = releaseRate;
  let wipGrowthRate = 0;
  let inProcessGrowthRate = 0;
  let first = true;

  for (const st of sys.stations) {
    const raw = rawCapacity(st);
    const arrivalRate = flow;
    const processRate = Math.min(arrivalRate, raw);
    const goodOutRate = processRate * num(st.yield, 1);
    const growth = arrivalRate - processRate;
    wipGrowthRate += growth;
    if (!first) inProcessGrowthRate += growth;
    first = false;
    perStation.push({
      id: st.id,
      arrivalRate,
      processRate,
      goodOutRate,
      wipGrowthRate: growth,
      utilization: processRate / raw,
      starved: processRate < raw - 1e-12,
    });
    flow = goodOutRate;
  }

  return {
    releaseRate,
    outputRate: flow,
    wipGrowthRate,
    backlogGrowthRate: perStation[0]!.wipGrowthRate,
    inProcessGrowthRate,
    horizon,
    totalOutput: flow * horizon,
    wipAtHorizon: wipGrowthRate * horizon,
    inProcessAtHorizon: inProcessGrowthRate * horizon,
    perStation,
  };
}

/**
 * Темп запуска «верёвки»: ровно столько сырья, чтобы барабан не голодал и ни
 * одна единица не встала в очередь. С yield = 1 это просто `thMax`.
 */
export function ropeReleaseRate(sys: TocSystem): number {
  return throughput(sys) / totalYield(sys.stations);
}

/** Темп «толкающего» запуска: грузим всё, что просит рынок. */
export function pushReleaseRate(sys: TocSystem): number {
  checkSystem(sys);
  return sys.demand / totalYield(sys.stations);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Пять фокусирующих шагов — как функции
// ─────────────────────────────────────────────────────────────────────────────

export interface ExploitResult {
  /** станция, к которой применили выжимание */
  stationIndex: number;
  /** совпала ли она с ограничением — если нет, прирост обязан быть нулевым */
  wasConstraint: boolean;
  thBefore: number;
  thAfter: number;
  gain: number;
  system: TocSystem;
}

/**
 * ШАГ 2 — ВЫЖАТЬ ОГРАНИЧЕНИЕ (exploit): поднять доступность и годность там, где
 * рвётся цепь, НЕ покупая мощность. Убрать переналадку с горлышка, не обедать
 * одновременно, не пускать в него заведомый брак.
 *
 * Проверяемое число: тот же самый выжим, применённый к не-горлышку, даёт `gain = 0`.
 * Это и есть «час, сэкономленный на не-горлышке, — мираж», в виде замера.
 */
export function exploitConstraint(
  sys: TocSystem,
  patch: { availability?: number; yield?: number },
  stationIndex?: number,
): ExploitResult {
  const before = identifyConstraint(sys);
  const idx = stationIndex === undefined ? before.stationIndex : stationIndex;
  if (idx < 0 || idx >= sys.stations.length) throw new Error(`toc: нет станции с индексом ${idx}`);
  const next: Partial<TocStation> = {};
  if (patch.availability !== undefined) next.availability = patch.availability;
  if (patch.yield !== undefined) next.yield = patch.yield;
  const system = withStation(sys, idx, next);
  checkSystem(system);
  const thAfter = throughput(system);
  return {
    stationIndex: idx,
    wasConstraint: idx === before.stationIndex && before.kind === 'station',
    thBefore: before.thMax,
    thAfter,
    gain: thAfter - before.thMax,
    system,
  };
}

export interface SubordinateResult {
  /** барабан — темп ограничения */
  drumRate: number;
  push: FluidLineResult;
  rope: FluidLineResult;
  /** сколько выпуска КУПИЛ неограниченный запуск (обязан быть 0) */
  outputGain: number;
  /** весь запас, накопленный толкающим запуском сверх верёвки, к концу горизонта */
  wipPenalty: number;
  /** из него — НЗП, реально стоящее между станциями цеха */
  inProcessPenalty: number;
}

/**
 * ШАГ 3 — ПОДЧИНИТЬ (subordinate): темп запуска = темп барабана.
 *
 * Замер, ради которого шаг существует: `outputGain = 0` при `wipPenalty > 0`.
 * Толкающий запуск не покупает ни одной лишней единицы выпуска — он покупает
 * незавершённое производство. Интуиция «загрузим все станции на полную» стоит
 * ровно `wipPenalty` и не даёт ничего.
 */
export function subordinateRelease(sys: TocSystem, horizon = 1, pushRate?: number): SubordinateResult {
  const drumRate = throughput(sys);
  const push = fluidLine(sys, pushRate === undefined ? pushReleaseRate(sys) : pushRate, horizon);
  const rope = fluidLine(sys, ropeReleaseRate(sys), horizon);
  return {
    drumRate,
    push,
    rope,
    outputGain: push.totalOutput - rope.totalOutput,
    wipPenalty: push.wipAtHorizon - rope.wipAtHorizon,
    inProcessPenalty: push.inProcessAtHorizon - rope.inProcessAtHorizon,
  };
}

export interface ElevateResult {
  stationIndex: number;
  factor: number;
  thBefore: number;
  thAfter: number;
  gain: number;
  /** переехало ли ограничение на другую станцию (или на рынок) */
  migrated: boolean;
  /** коэффициент, при котором ограничение переезжает: `nextLimit / capacity` */
  migrationFactor: number;
  /** мощность, купленная СВЕРХ точки переезда и не давшая ничего, ед./ч */
  wastedCapacity: number;
  system: TocSystem;
  after: ConstraintReport;
}

/**
 * ШАГ 4 — РАСШИРИТЬ (elevate): купить мощность в ограничение.
 *
 * Здесь же — граница шага: прирост выхода линеен ТОЛЬКО до `migrationFactor`,
 * дальше ограничение переезжает, и каждая следующая купленная единица мощности
 * попадает в `wastedCapacity`. Закрытая форма точки переезда — `nextLimit/capacity`,
 * и тест сверяет её с численно найденной точкой излома.
 */
export function elevateConstraint(sys: TocSystem, factor: number, stationIndex?: number): ElevateResult {
  const before = identifyConstraint(sys);
  const idx = stationIndex === undefined ? before.stationIndex : stationIndex;
  const system = scaleStation(sys, idx, factor);
  const after = identifyConstraint(system);
  const cap = before.capacities[idx]!;
  const nextLimit = idx === before.stationIndex ? before.nextLimit : Math.min(sys.demand, before.capacities[before.stationIndex]!);
  const migrationFactor = nextLimit / cap;
  const wasted = factor > migrationFactor ? cap * (factor - migrationFactor) : 0;
  return {
    stationIndex: idx,
    factor,
    thBefore: before.thMax,
    thAfter: after.thMax,
    gain: after.thMax - before.thMax,
    migrated: after.stationIndex !== before.stationIndex || after.kind !== before.kind,
    migrationFactor,
    wastedCapacity: wasted,
    system,
    after,
  };
}

export interface InertiaResult {
  /** темп верёвки, оставшийся от СТАРОГО ограничения */
  staleDrumRate: number;
  /** что система способна выдать ПОСЛЕ расширения */
  achievable: number;
  /** сколько выпуска съедает неизменённая политика */
  loss: number;
  /** доля купленного прироста, потерянная из-за инерции (0..1) */
  lossShare: number;
  /** НЗП, которое накопит старая политика (ноль: верёвка коротка) */
  wipUnderStalePolicy: number;
  elevate: ElevateResult;
}

/**
 * ШАГ 5 — НЕ ДАТЬ ИНЕРЦИИ СТАТЬ НОВЫМ ОГРАНИЧЕНИЕМ.
 *
 * Самый недооценённый шаг: мощность куплена, а верёвка по-прежнему привязана к
 * старому барабану — и выпуск не двигается. `lossShare = 1` означает, что вся
 * покупка оплачена и не получена; ограничением стала политика, а не железо.
 */
export function inertiaCheck(sys: TocSystem, factor: number, horizon = 1, stationIndex?: number): InertiaResult {
  const elevate = elevateConstraint(sys, factor, stationIndex);
  const staleDrumRate = elevate.thBefore;
  const stale = fluidLine(elevate.system, staleDrumRate / totalYield(elevate.system.stations), horizon);
  const loss = elevate.thAfter - stale.outputRate;
  return {
    staleDrumRate,
    achievable: elevate.thAfter,
    loss,
    lossShare: elevate.gain > 0 ? loss / elevate.gain : 0,
    wipUnderStalePolicy: stale.wipAtHorizon,
    elevate,
  };
}

export interface FocusingPlan {
  /** шаг 2 */
  exploit?: { availability?: number; yield?: number };
  /** шаг 4 */
  elevateFactor?: number;
  horizon?: number;
  pushRate?: number;
}

export interface FiveStepsTrace {
  identify: ConstraintReport;
  exploit: ExploitResult | null;
  subordinate: SubordinateResult;
  elevate: ElevateResult | null;
  inertia: InertiaResult | null;
  /** итоговый выход после выполненных шагов */
  thFinal: number;
}

/** Пять шагов одним прогоном — то, что подключается к UI как единый маршрут. */
export function fiveFocusingSteps(sys: TocSystem, plan: FocusingPlan = {}): FiveStepsTrace {
  const horizon = plan.horizon ?? 1;
  const identify = identifyConstraint(sys);
  const exploit = plan.exploit ? exploitConstraint(sys, plan.exploit) : null;
  const afterExploit = exploit ? exploit.system : sys;
  const subordinate = subordinateRelease(afterExploit, horizon, plan.pushRate);
  const elevate = plan.elevateFactor === undefined ? null : elevateConstraint(afterExploit, plan.elevateFactor);
  const inertia = plan.elevateFactor === undefined ? null : inertiaCheck(afterExploit, plan.elevateFactor, horizon);
  return {
    identify,
    exploit,
    subordinate,
    elevate,
    inertia,
    thFinal: elevate ? elevate.thAfter : throughput(afterExploit),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Drum-Buffer-Rope: чем платит буфер и почему нужна защитная мощность
// ─────────────────────────────────────────────────────────────────────────────

export interface SpeedUpEffect {
  stationIndex: number;
  factor: number;
  isConstraint: boolean;
  /** станция стоит выше по потоку, чем ограничение */
  upstream: boolean;
  thBefore: number;
  thAfter: number;
  /** прирост ВЫПУСКА — для не-горлышка обязан быть 0 */
  thGain: number;
  wipBefore: number;
  wipAfter: number;
  /**
   * Прирост ВСЕГО запаса. При фиксированном темпе запуска он тождественно НУЛЕВОЙ:
   * `запас = запуск − выпуск`, и раз выпуск не изменился, сумма тоже. Это не
   * оправдание разгона, а причина мерить следующее поле.
   */
  wipGain: number;
  inProcessBefore: number;
  inProcessAfter: number;
  /**
   * Прирост НЗП ВНУТРИ линии — для не-горлышка ВЫШЕ по потоку обязан быть > 0:
   * сырьё превращается в незавершённое производство перед горлышком, и ни во что
   * больше. Для не-горлышка НИЖЕ по потоку равен 0 — там не меняется ничего.
   */
  inProcessGain: number;
}

/**
 * Разгон одной станции при неизменном (толкающем) запуске.
 *
 * Три исхода, и все три вычислимы:
 * · разогнали ограничение → выпуск растёт;
 * · разогнали не-горлышко ВЫШЕ ограничения → выпуск не меняется, НЗП копится быстрее;
 * · разогнали не-горлышко НИЖЕ ограничения → не меняется вообще ничего, оно просто
 *   сильнее голодает.
 */
export function speedUpEffect(
  sys: TocSystem,
  stationIndex: number,
  factor: number,
  horizon = 1,
  pushRate?: number,
): SpeedUpEffect {
  const before = identifyConstraint(sys);
  const rate = pushRate === undefined ? pushReleaseRate(sys) : pushRate;
  const baseFlow = fluidLine(sys, rate, horizon);
  const after = scaleStation(sys, stationIndex, factor);
  const afterFlow = fluidLine(after, rate, horizon);
  return {
    stationIndex,
    factor,
    isConstraint: stationIndex === before.stationIndex && before.kind === 'station',
    upstream: stationIndex < before.stationIndex,
    thBefore: baseFlow.outputRate,
    thAfter: afterFlow.outputRate,
    thGain: afterFlow.outputRate - baseFlow.outputRate,
    wipBefore: baseFlow.wipAtHorizon,
    wipAfter: afterFlow.wipAtHorizon,
    wipGain: afterFlow.wipAtHorizon - baseFlow.wipAtHorizon,
    inProcessBefore: baseFlow.inProcessAtHorizon,
    inProcessAfter: afterFlow.inProcessAtHorizon,
    inProcessGain: afterFlow.inProcessAtHorizon - baseFlow.inProcessAtHorizon,
  };
}

export interface BufferParams {
  /** темп барабана (ограничения), ед./ч */
  drumRate: number;
  /** буфер перед ограничением, ЕДИНИЦ работы */
  bufferUnits: number;
  /** мощность питающей части линии, ед./ч */
  upstreamCapacity: number;
  /** длительность остановки выше по потоку, ч */
  disruptionHours: number;
}

export interface BufferReport {
  /** буфер, измеренный ВРЕМЕНЕМ: `bufferUnits / drumRate` — единственная честная мера */
  bufferHours: number;
  /** сколько часов барабан простоит голодным */
  starvationHours: number;
  /** потерянный выпуск = потерянный выпуск ВСЕЙ системы, ед. */
  lostOutput: number;
  protectedFully: boolean;
  /** минимальный буфер, полностью закрывающий сбой */
  minBufferUnits: number;
  /** сколько буфера съедено */
  consumedUnits: number;
  /** защитная мощность `upstream − drum`: без неё буфер не восстановится НИКОГДА */
  protectiveCapacity: number;
  /** время восстановления буфера; Infinity, если защитной мощности нет */
  refillHours: number;
}

/**
 * Буфер защищает ограничение от голодания — но ТОЛЬКО во времени, и только при
 * наличии защитной мощности.
 *
 * Две половины урока, обе числом:
 * 1. буфер меряется часами барабана, а не штуками: `bufferHours = units/drumRate`;
 *    сбой длиннее — часть выпуска потеряна безвозвратно (час, потерянный на
 *    ограничении, — час, потерянный системой);
 * 2. если питающую часть «подчинили» ровно под темп барабана (`upstream = drum`),
 *    защитная мощность равна нулю и `refillHours = Infinity`: буфер, потраченный
 *    один раз, не восстановится, и следующий сбой встретит голое ограничение.
 *    Ровно поэтому подчинение — это НЕ «срезать всё лишнее под ноль».
 */
export function bufferProtection(p: BufferParams): BufferReport {
  if (!(p.drumRate > 0) || !Number.isFinite(p.drumRate)) throw new Error('toc: drumRate должен быть > 0');
  if (!(p.bufferUnits >= 0) || !Number.isFinite(p.bufferUnits)) throw new Error('toc: bufferUnits должен быть ≥ 0');
  if (!(p.disruptionHours >= 0) || !Number.isFinite(p.disruptionHours)) throw new Error('toc: disruptionHours должен быть ≥ 0');
  if (!(p.upstreamCapacity > 0) || !Number.isFinite(p.upstreamCapacity)) throw new Error('toc: upstreamCapacity должен быть > 0');

  const bufferHours = p.bufferUnits / p.drumRate;
  const starvationHours = Math.max(0, p.disruptionHours - bufferHours);
  const consumedUnits = Math.min(p.bufferUnits, p.drumRate * p.disruptionHours);
  const protectiveCapacity = p.upstreamCapacity - p.drumRate;
  return {
    bufferHours,
    starvationHours,
    lostOutput: p.drumRate * starvationHours,
    protectedFully: starvationHours <= 0,
    minBufferUnits: p.drumRate * p.disruptionHours,
    consumedUnits,
    protectiveCapacity,
    refillHours: protectiveCapacity > 0 ? consumedUnits / protectiveCapacity : Number.POSITIVE_INFINITY,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Продуктовый микс: где эвристика ToC ломается (М33.3)
// ─────────────────────────────────────────────────────────────────────────────

export interface MixProduct {
  id: string;
  /** throughput на единицу: цена − полностью переменные затраты (T) */
  throughputPerUnit: number;
  /** потребление КАЖДОГО ресурса на единицу, в единицах мощности ресурса */
  usage: readonly number[];
  /** рыночный спрос, шт */
  demand: number;
}

export interface MixResource {
  id: string;
  /** доступная мощность за период */
  capacity: number;
}

export interface MixPlan {
  x: number[];
  /** Σ T_j·x_j — операционные расходы НЕ вычтены (это throughput, не прибыль) */
  throughput: number;
  resourceUsed: number[];
  feasible: boolean;
  violations: string[];
}

function checkMix(products: readonly MixProduct[], resources: readonly MixResource[]): void {
  if (products.length === 0) throw new Error('toc: нужен хотя бы один продукт');
  if (resources.length === 0) throw new Error('toc: нужен хотя бы один ресурс');
  for (const p of products) {
    if (p.usage.length !== resources.length) throw new Error(`toc: у продукта ${p.id} usage не совпадает по длине с ресурсами`);
    if (!(p.demand >= 0) || !Number.isFinite(p.demand)) throw new Error(`toc: у продукта ${p.id} спрос должен быть конечным и ≥ 0`);
    if (!Number.isFinite(p.throughputPerUnit)) throw new Error(`toc: у продукта ${p.id} throughputPerUnit не конечен`);
    for (const u of p.usage) if (!(u >= 0) || !Number.isFinite(u)) throw new Error(`toc: у продукта ${p.id} usage должен быть конечным и ≥ 0`);
  }
  for (const r of resources) {
    if (!(r.capacity >= 0) || !Number.isFinite(r.capacity)) throw new Error(`toc: у ресурса ${r.id} мощность должна быть конечной и ≥ 0`);
  }
}

/**
 * Проверка плана на допустимость — анти-гейминг механики.
 * Нельзя «сбросить» невыгодный заказ ниже нуля и нельзя превысить ни мощность,
 * ни спрос: план, который этого не соблюдает, не план, а фикция.
 */
export function evaluateMix(
  products: readonly MixProduct[],
  resources: readonly MixResource[],
  x: readonly number[],
  tol = 1e-7,
): MixPlan {
  checkMix(products, resources);
  if (x.length !== products.length) throw new Error('toc: длина плана не совпадает с числом продуктов');
  const violations: string[] = [];
  const resourceUsed = resources.map((_, i) => products.reduce((acc, p, j) => acc + p.usage[i]! * x[j]!, 0));
  resources.forEach((r, i) => {
    if (resourceUsed[i]! > r.capacity + tol) violations.push(`ресурс ${r.id}: ${resourceUsed[i]!.toFixed(4)} > ${r.capacity}`);
  });
  products.forEach((p, j) => {
    if (x[j]! < -tol) violations.push(`${p.id}: отрицательный выпуск ${x[j]}`);
    if (x[j]! > p.demand + tol) violations.push(`${p.id}: выпуск ${x[j]} выше спроса ${p.demand}`);
  });
  return {
    x: [...x],
    throughput: products.reduce((acc, p, j) => acc + p.throughputPerUnit * x[j]!, 0),
    resourceUsed,
    feasible: violations.length === 0,
    violations,
  };
}

/** Загрузка ресурса при ПОЛНОМ удовлетворении спроса: `Σ a_ij·d_j / b_i`. */
export function resourceLoads(products: readonly MixProduct[], resources: readonly MixResource[]): number[] {
  checkMix(products, resources);
  return resources.map((r, i) => {
    const need = products.reduce((acc, p) => acc + p.usage[i]! * p.demand, 0);
    return r.capacity > 0 ? need / r.capacity : Number.POSITIVE_INFINITY;
  });
}

export interface HeuristicMix extends MixPlan {
  /** ресурс, назначенный ОГРАНИЧЕНИЕМ (по максимальной загрузке или принудительно) */
  constraintIndex: number;
  constraintForced: boolean;
  loads: number[];
  /** T/CU по назначенному ограничению; Infinity для продуктов, его не потребляющих */
  ratios: number[];
  /** порядок, в котором эвристика набирала продукты */
  order: number[];
}

/**
 * Классическое правило ToC: назначить ОДНО ограничение и набирать продукты по
 * убыванию «прохода на единицу времени ограничения» `T_j / a_{c,j}` (T/CU).
 *
 * Правило доказуемо ОПТИМАЛЬНО, когда связывающее ограничение ровно одно: это в
 * точности жадный алгоритм дробного рюкзака. Luebbe & Finch (IJPR 30(6):1471–1478,
 * 1992) показали совпадение ToC и ЛП НА СВОИХ ПРИМЕРАХ — это не общая теорема:
 * Discussion в IJPR 38(6) прямо говорит «these are not conclusions that can be
 * generalized». Ссылаться на них как на доказательство эквивалентности тоже
 * нельзя (правка по замечанию верификатора: первая версия завышала силу
 * источника, исправляя противоположный перекос). При двух и более связывающих ограничениях правило
 * субоптимально: об этом Plenert, EJOR 70(1):126–133, 1993 (статья не открывалась),
 * а внутри проекта это ЗАМЕР — `compareMix` сопоставляет `tocHeuristicMix` с
 * `simplexMax` и показывает разрыв. Ссылаться на Luebbe & Finch как на источник
 * субоптимальности НЕЛЬЗЯ (исправлено сверкой атрибуций Ф46: заодно 1478, не 1480).
 *
 * Реализация не жульничает в свою пользу: план проверяется по ВСЕМ ресурсам, так что
 * эвристика всегда возвращает ДОПУСТИМЫЙ план — сравнение с ЛП честное.
 */
export function tocHeuristicMix(
  products: readonly MixProduct[],
  resources: readonly MixResource[],
  forcedConstraint?: number,
): HeuristicMix {
  checkMix(products, resources);
  const loads = resourceLoads(products, resources);
  let cIdx = 0;
  for (let i = 1; i < loads.length; i++) if (loads[i]! > loads[cIdx]!) cIdx = i;
  if (forcedConstraint !== undefined) {
    if (forcedConstraint < 0 || forcedConstraint >= resources.length) throw new Error(`toc: нет ресурса с индексом ${forcedConstraint}`);
    cIdx = forcedConstraint;
  }

  const ratios = products.map((p) => (p.usage[cIdx]! > 0 ? p.throughputPerUnit / p.usage[cIdx]! : Number.POSITIVE_INFINITY));
  const order = products.map((_, j) => j).sort((a, b) => (ratios[b]! - ratios[a]!) || (a - b));

  const remaining = resources.map((r) => r.capacity);
  const x = new Array<number>(products.length).fill(0);
  for (const j of order) {
    const p = products[j]!;
    if (p.throughputPerUnit <= 0) continue; // убыточный продукт не берём вовсе
    let qty = p.demand;
    for (let i = 0; i < resources.length; i++) {
      if (p.usage[i]! > 0) qty = Math.min(qty, remaining[i]! / p.usage[i]!);
    }
    qty = Math.max(0, qty);
    x[j] = qty;
    for (let i = 0; i < resources.length; i++) remaining[i] = remaining[i]! - p.usage[i]! * qty;
  }

  return { ...evaluateMix(products, resources, x), constraintIndex: cIdx, constraintForced: forcedConstraint !== undefined, loads, ratios, order };
}

export interface BestSingleConstraintMix {
  /** лучший результат среди ВСЕХ вариантов «назначить горлышком ресурс i» */
  best: HeuristicMix;
  /** throughput по каждому варианту назначения — видно, что выбор не спасает */
  byConstraint: number[];
}

/**
 * Самая сильная версия эвристики ToC: перебрать ВСЕ ресурсы как кандидатов в
 * ограничение и взять лучший исход.
 *
 * Нужна, чтобы закрыть возражение «эвристика просто выбрала не то горлышко».
 * Если даже лучший выбор ОДНОГО ограничения проигрывает ЛП, дело не в выборе —
 * дело в том, что связывающих ограничений несколько, и одномерное правило
 * приоритета физически не способно это выразить.
 */
export function bestSingleConstraintMix(
  products: readonly MixProduct[],
  resources: readonly MixResource[],
): BestSingleConstraintMix {
  checkMix(products, resources);
  const variants = resources.map((_, i) => tocHeuristicMix(products, resources, i));
  let best = variants[0]!;
  for (const v of variants) if (v.throughput > best.throughput) best = v;
  return { best, byConstraint: variants.map((v) => v.throughput) };
}

export interface LpMix extends MixPlan {
  lp: LpResult;
  /** теневая цена каждого РЕСУРСА — цена расширения этого горлышка */
  shadowPrices: number[];
  /** теневая цена ограничения по СПРОСУ каждого продукта */
  demandPrices: number[];
  /** reduced cost продукта: почему он не вошёл в план */
  reducedCosts: number[];
}

/**
 * Тот же микс через ЛП. Модель: `max Σ T_j x_j` при `Σ a_ij x_j ≤ b_i` (ресурсы)
 * и `x_j ≤ d_j` (спрос), `x ≥ 0`.
 *
 * ⚠ Риск эталона назван честно: это ЛП-релаксация, ответ может быть дробным.
 * Механика обязана декларировать поток (ед./период), иначе целочисленный оптимум
 * отличается — при малой размерности его считают перебором, а не округлением.
 */
export function lpMix(products: readonly MixProduct[], resources: readonly MixResource[]): LpMix {
  checkMix(products, resources);
  const n = products.length;
  const c = products.map((p) => p.throughputPerUnit);
  const A: number[][] = [
    ...resources.map((_, i) => products.map((p) => p.usage[i]!)),
    ...products.map((_, j) => Array.from({ length: n }, (_, k) => (k === j ? 1 : 0))),
  ];
  const b = [...resources.map((r) => r.capacity), ...products.map((p) => p.demand)];
  const lp = simplexMax(c, A, b);
  if (lp.status !== 'optimal') {
    return {
      x: new Array<number>(n).fill(0), throughput: NaN, resourceUsed: resources.map(() => NaN),
      feasible: false, violations: [`ЛП вернул статус ${lp.status}`],
      lp, shadowPrices: [], demandPrices: [], reducedCosts: [],
    };
  }
  const plan = evaluateMix(products, resources, lp.x);
  return {
    ...plan,
    lp,
    shadowPrices: resources.map((_, i) => lp.dual[i]!),
    demandPrices: products.map((_, j) => lp.dual[resources.length + j]!),
    reducedCosts: [...lp.reducedCosts],
  };
}

export interface MixComparison {
  heuristic: HeuristicMix;
  lp: LpMix;
  /** сколько throughput эвристика оставила на столе; ≥ 0 всегда */
  gap: number;
  gapPct: number;
  heuristicOptimal: boolean;
  /** ресурсы, реально упирающиеся в оптимуме ЛП */
  bindingResources: number[];
  /** сколько ресурсов перегружено при полном спросе: 1 — эвристика верна, ≥2 — под вопросом */
  overloadedResources: number;
}

/**
 * Главная функция фазы: сделать расхождение эвристики и ЛП ВЫЧИСЛИМЫМ.
 *
 * Не «ToC устарела» и не «ЛП сложнее» — а: вот два числа и вот разница между ними.
 * При одном перегруженном ресурсе она равна нулю, при двух — может достигать
 * десятков процентов.
 */
export function compareMix(
  products: readonly MixProduct[],
  resources: readonly MixResource[],
  forcedConstraint?: number,
  tol = 1e-7,
): MixComparison {
  const heuristic = tocHeuristicMix(products, resources, forcedConstraint);
  const lp = lpMix(products, resources);
  const gap = lp.throughput - heuristic.throughput;
  const loads = heuristic.loads;
  const binding: number[] = [];
  resources.forEach((r, i) => {
    if (Math.abs(lp.resourceUsed[i]! - r.capacity) <= tol && r.capacity > 0) binding.push(i);
  });
  return {
    heuristic,
    lp,
    gap,
    gapPct: lp.throughput > 0 ? (gap / lp.throughput) * 100 : 0,
    heuristicOptimal: Math.abs(gap) <= tol,
    bindingResources: binding,
    overloadedResources: loads.filter((l) => l > 1 + tol).length,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Теневая цена как цена расширения горлышка + диапазон её действия
// ─────────────────────────────────────────────────────────────────────────────

export interface RhsRange {
  constraint: number;
  /** теневая цена y_i из двойственной задачи */
  shadowPrice: number;
  z: number;
  /** насколько можно поднять b_i, пока цена ещё действует (Infinity — без предела) */
  allowableIncrease: number;
  /** насколько можно опустить b_i (ограничено сверху самим b_i: класс требует b ≥ 0) */
  allowableDecrease: number;
  upper: number;
  lower: number;
  /** предельная ставка сразу ЗА верхней границей — обязана быть строго меньше y_i */
  rateAbove: number;
  /** предельная ставка сразу ЗА нижней границей — обязана быть строго больше y_i */
  rateBelow: number;
  /** излом не найден в пределах `maxDelta` — цена держится «до горизонта поиска» */
  increaseCapped: boolean;
  /** поиск вниз упёрся в `b_i ≥ 0` (канонический класс), а не в настоящий излом */
  decreaseCapped: boolean;
}

/**
 * Диапазон, в котором теневая цена ДЕЙСТВУЕТ.
 *
 * Теневая цена — производная оптимума по правой части, а не константа. `z(b_i)`
 * вогнута и кусочно-линейна: внутри диапазона каждая дополнительная единица
 * ресурса стоит ровно `y_i`, за границей — строго меньше (базис сменился, деньги
 * кончились). «Расширять горлышко, пока цена положительна» — неверный совет;
 * верный — «пока не кончился диапазон».
 *
 * Метод: отклонение `|z(b_i+δ) − (z₀ + y·δ)|` монотонно неубывающе по |δ| (следствие
 * вогнутости `z`), поэтому предикат «отклонение ≤ tol» монотонен и точка излома
 * ищется бисекцией. Симплекс используется как чёрный ящик — диапазон НЕ читается
 * из той же таблицы, из которой взята цена, и потому проверяет её независимо.
 */
export function rhsRange(
  c: readonly number[],
  A: readonly (readonly number[])[],
  b: readonly number[],
  i: number,
  opts: { maxDelta?: number; tol?: number } = {},
): RhsRange {
  if (i < 0 || i >= A.length) throw new Error(`toc: нет ограничения с индексом ${i}`);
  const base = simplexMax(c, A, b);
  if (base.status !== 'optimal') throw new Error(`toc: диапазон определён только для оптимального ЛП (статус ${base.status})`);
  const y = base.dual[i]!;
  const z0 = base.z;
  const maxDelta = opts.maxDelta ?? 1e6;
  const tol = opts.tol ?? 1e-9;
  const thresh = tol * Math.max(1, Math.abs(z0));

  const zAt = (delta: number): number => {
    const bb = [...b];
    bb[i] = b[i]! + delta;
    if (bb[i]! < 0) return Number.NaN;
    const r = simplexMax(c, A, bb);
    return r.status === 'optimal' ? r.z : Number.NaN;
  };
  /** «предсказание теневой цены ещё держится» */
  const holds = (delta: number): boolean => {
    const z = zAt(delta);
    return Number.isFinite(z) && Math.abs(z - (z0 + y * delta)) <= thresh;
  };

  // ── вверх
  let incCapped = false;
  let inc: number;
  {
    let lo = 0;
    let hi = 0;
    let step = 1;
    while (step <= maxDelta && holds(step)) {
      lo = step;
      step *= 2;
    }
    // step > maxDelta означает, что удвоение упёрлось в потолок поиска, а не в излом
    if (step > maxDelta && holds(maxDelta)) {
      inc = Number.POSITIVE_INFINITY;
      incCapped = true;
    } else {
      hi = Math.min(step, maxDelta);
      for (let k = 0; k < 200 && hi - lo > 1e-10 * Math.max(1, lo); k++) {
        const mid = (lo + hi) / 2;
        if (holds(mid)) lo = mid;
        else hi = mid;
      }
      inc = lo;
    }
  }

  // ── вниз (b_i не может уйти ниже нуля: канонический класс требует b ≥ 0)
  const maxDown = Math.min(maxDelta, b[i]!);
  let decCapped = false;
  let dec: number;
  {
    let lo = 0;
    let step = 1;
    while (step <= maxDown && holds(-step)) {
      lo = step;
      step *= 2;
    }
    if (step > maxDown && holds(-maxDown)) {
      dec = maxDown;
      decCapped = true;
    } else {
      let hi = Math.min(step, maxDown);
      for (let k = 0; k < 200 && hi - lo > 1e-10 * Math.max(1, lo); k++) {
        const mid = (lo + hi) / 2;
        if (holds(-mid)) lo = mid;
        else hi = mid;
      }
      dec = lo;
    }
  }

  const probeUp = Math.max(1e-6, 1e-3 * Math.max(1, Number.isFinite(inc) ? inc : 1));
  const rateAbove = Number.isFinite(inc) ? (zAt(inc + probeUp) - zAt(inc)) / probeUp : y;
  const probeDown = Math.max(1e-6, 1e-3 * Math.max(1, dec));
  const rateBelow = decCapped ? y : (zAt(-dec) - zAt(-dec - probeDown)) / probeDown;

  return {
    constraint: i,
    shadowPrice: y,
    z: z0,
    allowableIncrease: inc,
    allowableDecrease: dec,
    upper: b[i]! + inc,
    lower: b[i]! - dec,
    rateAbove,
    rateBelow,
    increaseCapped: incCapped,
    decreaseCapped: decCapped,
  };
}

export interface ElevationPrice extends RhsRange {
  resourceId: string;
  /** сколько ещё мощности этого ресурса имеет смысл покупать */
  worthBuying: number;
  /** суммарный выигрыш от покупки всего осмысленного объёма */
  maxGain: number;
}

/**
 * Цена расширения горлышка в задаче продуктового микса — то же `rhsRange`, но
 * названное по-человечески: «сколько стоит лишняя минута ограничения и до какого
 * объёма её вообще стоит покупать».
 *
 * Это и есть стык ToC с двойственностью: теневая цена ресурса равна T/CU того
 * продукта, который расширение позволит доделать МАРЖИНАЛЬНО, а не самого выгодного.
 */
export function elevationPrice(
  products: readonly MixProduct[],
  resources: readonly MixResource[],
  resourceIndex: number,
  opts: { maxDelta?: number; tol?: number } = {},
): ElevationPrice {
  checkMix(products, resources);
  if (resourceIndex < 0 || resourceIndex >= resources.length) throw new Error(`toc: нет ресурса с индексом ${resourceIndex}`);
  const n = products.length;
  const c = products.map((p) => p.throughputPerUnit);
  const A: number[][] = [
    ...resources.map((_, i) => products.map((p) => p.usage[i]!)),
    ...products.map((_, j) => Array.from({ length: n }, (_, k) => (k === j ? 1 : 0))),
  ];
  const b = [...resources.map((r) => r.capacity), ...products.map((p) => p.demand)];
  const range = rhsRange(c, A, b, resourceIndex, opts);
  return {
    ...range,
    resourceId: resources[resourceIndex]!.id,
    worthBuying: range.allowableIncrease,
    maxGain: Number.isFinite(range.allowableIncrease) ? range.allowableIncrease * range.shadowPrice : Number.POSITIVE_INFINITY,
  };
}
