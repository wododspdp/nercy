/**
 * Ф51-Б6 — ЖУРНАЛ ЭКСПЕРИМЕНТОВ И ПЛАН ПРОГОНОВ.
 *
 * ── Дыра, которую блок закрывает ─────────────────────────────────────────────
 *
 * Каждый прогон жил сам по себе. Сравнить можно было ДВА сценария рядом
 * (`ScenarioCompare`) — и всё. Вопрос «а что будет, если поднять τ на второй
 * станции И одновременно добавить прибор на первой» требовал десятка ручных
 * прогонов, и через полчаса человек уже не помнил, какое число к какой сети
 * относится. Записать это было некуда, а повторить — не по чему.
 *
 * Здесь три вещи, которые вместе дают серию вместо россыпи:
 *
 *  1. **ЖУРНАЛ** — «хэш сети + хэш прогона → результат». Ключ считается ТЕМИ ЖЕ
 *     функциями, что и шапка выгрузки (`hashNetwork`/`hashRun` из
 *     `export-run.ts`), поэтому запись в журнале и заголовок CSV — про один и
 *     тот же эксперимент по построению.
 *  2. **ПЛАН** — сетка или латинский гиперкуб по 2–3 параметрам ОДНИМ запуском,
 *     с бюджетом, названным ЧИСЛОМ ДО старта.
 *  3. **ПОВЕРХНОСТЬ ОТКЛИКА** — с честной подписью, где узел, где интерполяция,
 *     а где ЭКСТРАПОЛЯЦИЯ.
 *
 * ── 🔴 ЖУРНАЛ СТОИТ НА ХЭШЕ, И ХЭША ОДНОГО МАЛО ──────────────────────────────
 *
 * `hashRun` покрывает сеть и физику прогона, но НЕ покрывает версию движка:
 * `ENGINE_VERSION` лежит в выгрузке отдельным полем рядом с хэшами. Для шапки
 * этого достаточно (человек видит обе строки), а для КЛЮЧА журнала — нет:
 * журнал ищет по ключу и молча отдаёт найденное. Совпадение `runHash` при
 * разных версиях движка означало бы «числа из прошлого движка выданы за
 * сегодняшние» — ровно тот класс дефекта, из-за которого хэш и уехал на 64 бита
 * (коллизия FNV-32 на свипе с шагом 1e-6) и обзавёлся `telemetryBucket`
 * (заголовок лгал для любой реальной выгрузки).
 *
 * Поэтому ключ журнала = `ENGINE_VERSION` + `runHash`, и на это стоит замок
 * (`experiment.test.ts`, «версия движка входит в ключ»).
 *
 * ── 🔴 МЕТРИКА ПО ВЫЖИВШИМ ───────────────────────────────────────────────────
 *
 * `leadMean`/`leadP95` считаются по ДОШЕДШИМ до стока. На сети с потерями
 * (терпение, конечный буфер, предохранитель циркуляции) поверхность отклика по
 * такой метрике умеет ПАДАТЬ при ухудшении системы: самые долгие заявки уходят
 * из знаменателя. Поэтому каждая точка плана несёт свои счётчики
 * (`completed`/`arrived`/`dropped`/`abandoned`/`dlq`), а `surfaceDenominatorNote`
 * поднимает это в подпись.
 *
 * ── 🔴 «ДОШЛО 100.1 %» — ДВА РАЗНЫХ ОКНА ПОД ОДНОЙ ЧЕРТОЙ ────────────────────
 *
 * Первая редакция считала долю как `completed / arrived`, и это НЕ ДОЛЯ: движок
 * считает `arrived` по ПРИХОДАМ в окне, а `completed` (`leadTimes.length`) — по
 * УХОДАМ в окне. Заявка, вошедшая в прогреве и вышедшая в окне, попадает в
 * числитель и не попадает в знаменатель. Замер (M/M/1, warmup 1000, horizon 8000,
 * потерь НЕТ ВООБЩЕ):
 *
 * | λ    | R | seed | вошло | вышло | «доля»    |
 * |------|---|------|-------|-------|-----------|
 * | 0.9  | 1 | 7    |  6242 |  6256 | 100.2243 %|
 * | 0.8  | 1 | 1    |  5601 |  5610 | 100.1607 %|
 * | 0.5  | 5 | 42   | 17455 | 17448 |  99.9599 %|
 *
 * То есть величина врала В ОБЕ СТОРОНЫ: печатала «дошло больше, чем пришло», и
 * она же поднимала плашку «дошли не все» на сети, где не потерялось НИ ОДНОЙ
 * заявки. Поэтому доля дошедших считается теперь ОТ ПОТЕРЬ, а не от разности
 * двух окон (`completionShareOf`), а сальдо потока (`flowRatioOf`) живёт отдельно
 * и своим именем — им ловится накопление очереди (см. `FLOW_BALANCE_TOLERANCE`).
 *
 * ── Запрет фазы ──────────────────────────────────────────────────────────────
 *
 * Второго числового стека нет: считает тот же `@ops/core`, что накрыт замками.
 * Интерполяция/экстраполяция — арифметика над УЖЕ ПОСЧИТАННЫМИ движком узлами,
 * и она честно называется своим именем, а не «прогнозом».
 */
import { ENGINE_VERSION, hashNetwork, mulberry32, simulate, type RunResult } from '@ops/core';
import { hashRun, type RunExportMeta } from './export-run.js';
import {
  toNetworkCfg, validateSandbox, hashableNet, estimateEventCount, SANDBOX_EVENT_BUDGET, SANDBOX_SINK,
  type SandboxNet,
} from './sandbox.js';
import {
  listSensitivityParams, shiftParam, sensMetric,
  type SensMetricId, type SensParam,
} from './sensitivity.js';
import { cmpCode } from './cmp.js';

/* ═══════════════════════ 1. ключ журнала ═══════════════════════ */

export interface ExperimentKey {
  /** версия ФИЗИКИ: те же параметры на другом движке — другие числа */
  engineVersion: string;
  /** хэш сети (топология + параметры узлов) */
  netHash: string;
  /** хэш эксперимента: сеть ВМЕСТЕ с параметрами прогона */
  runHash: string;
}

/**
 * Ключ прогона.
 *
 * Хэшируется НЕ `SandboxNet`, а `toNetworkCfg(net)` — ровно то, что уходит в
 * выгрузку (`RunTools`/`SandboxPanel` зовут `runExportFiles(toNetworkCfg(net), …)`).
 * Две причины, и обе существенные:
 *
 *  1. Запись журнала и шапка `meta.csv` обязаны совпадать посимвольно, иначе
 *     «найди в журнале прогон из этой выгрузки» перестаёт работать.
 *  2. `SandboxNet` несёт КОСМЕТИКУ (`label`, происхождение из лога), от которой
 *     числа не зависят. Хэш по ней раздувал бы журнал строками-двойниками:
 *     переименовал станцию — и уже посчитанная точка «не найдена».
 *     `NetworkCfg` — это ровно то, что видит движок, ни больше ни меньше.
 */
export function experimentKey(net: SandboxNet, meta: RunExportMeta): ExperimentKey {
  const cfg = toNetworkCfg(net);
  return { engineVersion: ENGINE_VERSION, netHash: hashNetwork(cfg), runHash: hashRun(cfg, meta) };
}

/**
 * Первичный ключ записи. Разделитель `|` не встречается ни в версии (`1.1.0`),
 * ни в hex-хэше, поэтому склейка обратима и две разные пары не могут дать одну
 * строку.
 */
export function experimentKeyString(k: ExperimentKey): string {
  return `${k.engineVersion}|${k.runHash}`;
}

/* ═══════════════════════ 2. запись журнала ═══════════════════════ */

/**
 * Итог прогона в форме, пригодной для СЕРИИ.
 *
 * Знаменатели лежат рядом со значениями намеренно: без них `leadMean` — метрика
 * по выжившим, и сравнение двух точек плана превращается в сравнение двух
 * разных выборок под одним именем.
 */
export interface ExpMetrics {
  leadMean: number;
  leadP95: number;
  throughput: number;
  Lsystem: number;
  /** УШЛО в сток за окно. ⚠ Окно ухода ≠ окно прихода — см. `flowRatioOf`. */
  completed: number;
  /** ВОШЛО в систему за окно (номинальный вход) */
  arrived: number;
  /** срезано предохранителем циркуляции / отказом на входе */
  dropped: number;
  /** ушло из очереди по нетерпению (0, если терпения в сети нет) */
  abandoned: number;
  /**
   * Ушло в мёртвую очередь за окно (исчерпаны повторы). Третий канал потери, и
   * он тоже выносит заявку из числителя `leadMean`.
   *
   * Поле НЕОБЯЗАТЕЛЬНО: записи, сохранённые в IndexedDB ДО этой починки, его не
   * содержат, а журнал теперь читается с диска (`listExperiments`). Читать —
   * только через `lostOf`, где стоит `?? 0`.
   */
  dlq?: number;
  /** сколько репликаций усреднено */
  replications: number;
}

const mean = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

/** Агрегат по репликациям. Счётные величины СУММИРУЮТСЯ, скорости — усредняются. */
export function metricsOf(reps: readonly RunResult[]): ExpMetrics {
  return {
    leadMean: mean(reps.map((r) => r.leadMean)),
    leadP95: mean(reps.map((r) => r.leadP95)),
    throughput: mean(reps.map((r) => r.throughput)),
    Lsystem: mean(reps.map((r) => r.Lsystem)),
    completed: sum(reps.map((r) => r.leadTimes.length)),
    arrived: sum(reps.map((r) => r.arrivals)),
    dropped: sum(reps.map((r) => r.dropped)),
    abandoned: sum(reps.map((r) => r.abandoned ?? 0)),
    dlq: sum(reps.map((r) => r.dlqCount)),
    replications: reps.length,
  };
}

/**
 * ЯВНО ПОТЕРЯНО за окно: отказ на входе + уход по нетерпению + мёртвая очередь.
 * Все три считаются движком ПО ОКНУ и все три выносят заявку из `leadTimes`.
 */
export function lostOf(m: ExpMetrics): number {
  return m.dropped + m.abandoned + (m.dlq ?? 0);
}

/**
 * 🔴 ДОЛЯ ДОШЕДШИХ — СЧИТАЕТСЯ ОТ ПОТЕРЬ, А НЕ ОТ РАЗНОСТИ ДВУХ ОКОН.
 *
 * `1 − потери/вошло`. Больше 100 % не бывает ПО ПОСТРОЕНИЮ: потери неотрицательны,
 * поэтому выражение не может превысить единицу ни при какой арифметике границ
 * окна. Прежняя форма `completed/arrived` этим свойством не обладала и живьём
 * печатала 100.2 % (замер в шапке файла).
 *
 * Пол в нуле — защита от остатка на границе окна: заявка, вошедшая в прогреве и
 * потерянная в окне, попадает в числитель потерь, но не в знаменатель. Величина
 * этого остатка ограничена содержимым системы, но формально он мог бы утащить
 * долю ниже нуля, а «дошло −3 %» — такая же бессмыслица, как «дошло 100.1 %».
 */
export function completionShareOf(m: ExpMetrics): number {
  if (!(m.arrived > 0)) return NaN;
  return Math.max(0, 1 - lostOf(m) / m.arrived);
}

/**
 * САЛЬДО ПОТОКА: ушло / вошло за окно. Это НЕ доля дошедших — числитель и
 * знаменатель считаны по разным окнам (уходы против приходов), поэтому величина
 * законно бывает и больше 1. Своё имя ей нужно ровно затем, чтобы её больше
 * никогда не печатали как «дошло».
 *
 * Полезна она другим: устойчиво ниже 1 — очередь РОСЛА, и те, кто не успел
 * выйти, в `leadMean` не попали. Это второй облик «метрики по выжившим», и
 * доля дошедших его не видит (при ρ>1 потерь нет вовсе — заявки просто стоят).
 */
export function flowRatioOf(m: ExpMetrics): number {
  if (!(m.arrived > 0)) return NaN;
  return m.completed / m.arrived;
}

/** Вошло, но НЕ вышло и НЕ потеряно: осталось внутри (или остаток на границах окна). */
export function unaccountedOf(m: ExpMetrics): number {
  return m.arrived - m.completed - lostOf(m);
}

/**
 * 🔴 ДОПУСК НА ГРАНИЦЫ ОКНА, ЗАМЕРЕННЫЙ, А НЕ ВЫДУМАННЫЙ.
 *
 * `unaccounted` у здоровой сети — это разность WIP на двух краях окна, то есть
 * шум. Замер M/M/1 (warmup 1000, horizon 8000, seeds 42/7, R 1/3/5):
 *
 * | λ            | max |не вышло| / вошло |
 * |--------------|--------------------------|
 * | 0.3…0.95     | 0.25 %  (устойчивые)     |
 * | 1.05         | 4.4 %                    |
 * | 1.3          | 22 %                     |
 * | 2.0          | 50 %                     |
 *
 * Между 0.25 % и 4.4 % — 17-кратный зазор; 1 % лежит внутри него и при этом
 * совпадает с порогом читаемости на экране. Порог грубее шума в 4 раза и тоньше
 * настоящего накопления тоже в 4 раза.
 */
export const FLOW_BALANCE_TOLERANCE = 0.01;

/** Очередь РОСЛА: не вышло и не потеряно больше, чем объясняется границами окна. */
export function isBackloggedOf(m: ExpMetrics): boolean {
  if (!(m.arrived > 0)) return false;
  return unaccountedOf(m) > FLOW_BALANCE_TOLERANCE * m.arrived;
}

/** Одна строка журнала. Всё, что нужно, чтобы ПОВТОРИТЬ и чтобы СРАВНИТЬ. */
export interface ExperimentRecord {
  /** PK: `engineVersion|runHash` */
  key: string;
  engineVersion: string;
  netHash: string;
  runHash: string;
  /** метка времени; приходит СНАРУЖИ — модуль остаётся детерминированным */
  ts: number;
  /** человеческая подпись строки (необязательна) */
  label?: string;
  /** id плана, если точка пришла из плана прогонов */
  planId?: string;
  /** значения факторов в этой точке плана (`S1.tau` → 1.4) */
  factors?: Record<string, number>;
  /** всё, что задаёт прогон (то же, что в шапке выгрузки) */
  meta: RunExportMeta;
  metrics: ExpMetrics;
}

export function makeRecord(args: {
  net: SandboxNet;
  meta: RunExportMeta;
  reps: readonly RunResult[];
  ts: number;
  label?: string;
  planId?: string;
  factors?: Record<string, number>;
}): ExperimentRecord {
  const k = experimentKey(args.net, args.meta);
  return {
    key: experimentKeyString(k),
    engineVersion: k.engineVersion,
    netHash: k.netHash,
    runHash: k.runHash,
    ts: args.ts,
    ...(args.label !== undefined ? { label: args.label } : {}),
    ...(args.planId !== undefined ? { planId: args.planId } : {}),
    ...(args.factors !== undefined ? { factors: args.factors } : {}),
    meta: args.meta,
    metrics: metricsOf(args.reps),
  };
}

/**
 * Журнал в памяти. Персист (Dexie) живёт в `db.ts` и работает с ТЕМИ ЖЕ
 * записями: журнал не обязан знать про хранилище, а хранилище — про физику.
 *
 * Запись ИДЕМПОТЕНТНА по ключу: повтор того же эксперимента не плодит строк.
 * Это не «дедупликация ради красоты» — если бы одинаковые ключи копились,
 * поиск «что я уже считал» отдавал бы произвольную из копий.
 */
export class ExperimentJournal {
  private readonly byKey = new Map<string, ExperimentRecord>();

  constructor(records: readonly ExperimentRecord[] = []) {
    for (const r of records) this.byKey.set(r.key, r);
  }

  put(rec: ExperimentRecord): void {
    this.byKey.set(rec.key, rec);
  }

  /**
   * 🔴 ЗАЛИТЬ СОХРАНЁННОЕ, НЕ ЗАТЕРЕВ ПОСЧИТАННОЕ.
   *
   * Чтение с диска асинхронно, а кнопка «Прогнать план» доступна сразу. Порядок
   * «сначала запустили, потом доехала гидратация» — не экзотика, а обычный
   * случай на медленном IndexedDB, и `new ExperimentJournal(records)` в этот
   * момент выбросил бы результат, который человек уже видит на экране.
   *
   * Поэтому гидратация ДОБАВЛЯЕТ только незнакомые ключи. Совпадение ключа
   * означает ту же физику на той же версии движка (ключ = `ENGINE_VERSION|runHash`),
   * то есть числа совпали бы всё равно, а вот `ts`/`planId`/`label` у свежей
   * записи актуальнее. Возвращает, сколько строк реально добавлено.
   */
  hydrate(records: readonly ExperimentRecord[]): number {
    let added = 0;
    for (const r of records) {
      if (this.byKey.has(r.key)) continue;
      this.byKey.set(r.key, r);
      added++;
    }
    return added;
  }

  /** Есть ли уже посчитанный результат ровно для этой сети и этих параметров. */
  lookup(net: SandboxNet, meta: RunExportMeta): ExperimentRecord | undefined {
    return this.byKey.get(experimentKeyString(experimentKey(net, meta)));
  }

  get(key: string): ExperimentRecord | undefined {
    return this.byKey.get(key);
  }

  get size(): number {
    return this.byKey.size;
  }

  /** Новые сверху. Порядок стабилен: при равном `ts` — по ключу. */
  list(): ExperimentRecord[] {
    return [...this.byKey.values()].sort((a, b) => (b.ts - a.ts) || cmpCode(a.key, b.key));
  }

  /** Все прогоны одной и той же СЕТИ (разные seed/horizon/…). */
  byNet(netHash: string): ExperimentRecord[] {
    return this.list().filter((r) => r.netHash === netHash);
  }

  clear(): void {
    this.byKey.clear();
  }
}

/**
 * Строки журнала, посчитанные ДРУГИМ движком. Не «мусор» и не «неверные» —
 * просто несравнимые с сегодняшними, и молча мешать их в одну таблицу нельзя.
 */
export function staleRecords(records: readonly ExperimentRecord[], engineVersion = ENGINE_VERSION): ExperimentRecord[] {
  return records.filter((r) => r.engineVersion !== engineVersion);
}

/* ═══════════════════════ 3. факторы плана ═══════════════════════ */

/**
 * Ось плана: рычаг сети и диапазон, в котором его двигают.
 *
 * `levels` — число уровней сетки (≥2). Для латинского гиперкуба оно не
 * используется: там число точек задаётся планом целиком, а не по оси.
 */
export interface ExpFactor {
  paramId: string;
  lo: number;
  hi: number;
  levels: number;
}

/** Уровни сетки по оси: равномерно от `lo` до `hi` включительно. */
export function factorLevels(f: ExpFactor): number[] {
  const n = Math.max(2, Math.floor(f.levels));
  if (n === 2) return [f.lo, f.hi];
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(f.lo + (i * (f.hi - f.lo)) / (n - 1));
  // край берём ТОЧНО: накопленная ошибка деления сдвигала бы правый узел на
  // 1e-16, и «узел сетки» переставал бы узнаваться как узел
  out[n - 1] = f.hi;
  return out;
}

/**
 * УСТАНОВИТЬ параметр в АБСОЛЮТНОЕ значение (у Б3 сдвиг только относительный).
 *
 * Переиспользует `shiftParam`, а не повторяет его: у долей маршрутизации там
 * живёт нетривиальная арифметика симплекса (подняли одно ребро — пропорционально
 * ужали остальные), и второй её экземпляр разошёлся бы с первым при первой же
 * правке.
 */
export type SetParamResult =
  | { ok: true; net: SandboxNet; actual: number }
  | { ok: false; reason: string };

export function setParam(net: SandboxNet, paramId: string, target: number): SetParamResult {
  const param = listSensitivityParams(net).find((p) => p.id === paramId);
  if (!param) return { ok: false, reason: `параметр «${paramId}» в этой сети не найден` };
  if (param.blocked !== undefined) return { ok: false, reason: param.blocked };
  if (!Number.isFinite(target)) return { ok: false, reason: `значение ${target} не имеет смысла` };
  if (param.value === 0) return { ok: false, reason: `базовое значение 0: относительная установка не определена` };
  if (target === param.value) return { ok: true, net, actual: target };
  const rel = target / param.value - 1;
  const r = shiftParam(net, paramId, rel);
  if (!r.ok) return { ok: false, reason: r.reason };
  const actual = param.value * (1 + r.actualRel);
  return { ok: true, net: r.net, actual };
}

/** Сеть в точке плана: применяет ВСЕ факторы по очереди. */
export function netAtPoint(
  net: SandboxNet,
  values: Record<string, number>,
): { ok: true; net: SandboxNet; actual: Record<string, number> } | { ok: false; reason: string } {
  let cur = net;
  const actual: Record<string, number> = {};
  // порядок ключей фиксирован сортировкой: применение факторов НЕ коммутативно
  // у долей маршрутизации (каждая правка пере-нормирует остальные рёбра), и
  // «та же точка» обязана давать ту же сеть при любом порядке в объекте
  for (const id of Object.keys(values).sort()) {
    const r = setParam(cur, id, values[id]!);
    if (!r.ok) return { ok: false, reason: `${id}: ${r.reason}` };
    cur = r.net;
    actual[id] = r.actual;
  }
  return { ok: true, net: cur, actual };
}

/* ═══════════════════════ 4. бюджет ═══════════════════════ */

/**
 * Бюджет плана в СОБЫТИЯХ. То же число, что у торнадо (Ф51-Б3), и по той же
 * причине: движок даёт ≈0.9–1.4 млн событий в секунду на этой машине, то есть
 * 20 млн ≈ 15–22 с непрерывного счёта — верхняя граница того, что человек
 * готов ждать, не считая вкладку зависшей.
 *
 * 🔴 Гейт обязателен именно здесь. Сетка 3 факторов × 10 уровней × R=10 реплик
 * = 10 000 прогонов; в проекте уже морозили вкладку синхронным `run()` на
 * λ=100 (16.5 с) и кнопкой сравнения, обходившей бюджет событий (8 с).
 */
export const EXPERIMENT_EVENT_BUDGET = 20_000_000;

/** Потолок точек плана: 64 = 4×4×4 или 8×8. Больше человек всё равно не читает. */
export const EXPERIMENT_MAX_POINTS = 64;

/** 2–3 параметра. Четвёртая ось не рисуется малыми кратными и не читается. */
export const EXPERIMENT_MAX_FACTORS = 3;

export type PlanKind = 'grid' | 'lhs';

export interface ExpPlanCfg {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  metric: SensMetricId;
  maxVisits?: number;
  /** сид РАЗМЕЩЕНИЯ точек ЛГК; к сидам движка отношения не имеет */
  designSeed?: number;
}

export interface ExpDesignPoint {
  index: number;
  /** запрошенные значения факторов */
  values: Record<string, number>;
  /** индексы слоёв по каждой оси (ЛГК: ровно по одной точке в слое) */
  strata?: Record<string, number>;
}

export interface ExpPlan {
  kind: PlanKind;
  factors: ExpFactor[];
  points: ExpDesignPoint[];
  cfg: ExpPlanCfg;
  /** прогонов движка = точек × R */
  runs: number;
  /** оценка событий на ОДИН прогон-набор (R реплик) */
  eventsPerPoint: number;
  /** оценка событий на весь план */
  events: number;
  /** рычаги, которые двигать нельзя — с причиной (в отчёт, не в тишину) */
  blocked: Array<{ paramId: string; reason: string }>;
  /** непустая строка = план не запускается, и вот почему (С ЧИСЛАМИ) */
  refusal?: string;
}

/**
 * Сколько это стоит — ОДНОЙ СТРОКОЙ и ДО старта.
 * «⛔ дорого» с числом полезнее, чем 40 секунд белого экрана.
 */
export function planCostText(plan: ExpPlan): string {
  return `${plan.points.length} точек × R=${plan.cfg.R} = ${plan.runs} прогонов движка, `
    + `~${Math.round(plan.events).toLocaleString('ru-RU')} событий `
    + `(бюджет ${EXPERIMENT_EVENT_BUDGET.toLocaleString('ru-RU')})`;
}

function planShell(
  net: SandboxNet,
  kind: PlanKind,
  factors: ExpFactor[],
  points: ExpDesignPoint[],
  cfg: ExpPlanCfg,
): ExpPlan {
  const params = listSensitivityParams(net);
  const blocked: Array<{ paramId: string; reason: string }> = [];
  for (const f of factors) {
    const p = params.find((x) => x.id === f.paramId);
    if (!p) blocked.push({ paramId: f.paramId, reason: 'рычага нет в этой сети' });
    else if (p.blocked !== undefined) blocked.push({ paramId: f.paramId, reason: p.blocked });
  }
  const runs = points.length * cfg.R;
  /**
   * 🔴 Бюджет считается ПО КАЖДОЙ ТОЧКЕ, а не по базовой сети. План двигает
   * ровно те рычаги, от которых зависит число событий (λ в первую очередь), и
   * оценка по базе занижала бы бюджет во столько раз, во сколько верхний
   * уровень оси превышает базу: свип λ 0.5→5 — это ×10. Занижение гейта уже
   * стоило проекту ×13.3 в Ф29, и стоило оно фризом вкладки.
   */
  let eventsPerPoint = estimateEventCount(net, cfg.horizon, cfg.R);
  let events = 0;
  for (const p of points) {
    const built = netAtPoint(net, p.values);
    const e = built.ok
      ? estimateEventCount(built.net, cfg.horizon, cfg.R)
      : estimateEventCount(net, cfg.horizon, cfg.R);
    eventsPerPoint = Math.max(eventsPerPoint, e);
    events += e;
  }

  let refusal: string | undefined;
  const errors = validateSandbox(net, { horizon: cfg.horizon, replications: cfg.R }).filter((i) => i.severity === 'error');
  if (factors.length === 0) {
    refusal = 'фактор не выбран: план без оси — это обычный прогон';
  } else if (factors.length > EXPERIMENT_MAX_FACTORS) {
    refusal = `факторов ${factors.length}: больше ${EXPERIMENT_MAX_FACTORS} план не берёт `
      + '(четвёртую ось нечем показать — малые кратные раскладываются по двум)';
  } else if (blocked.length > 0) {
    refusal = `${blocked[0]!.paramId}: ${blocked[0]!.reason}`;
  } else if (!(cfg.R >= 1)) {
    refusal = `репликаций ${cfg.R}: прогон без репликаций не даёт ни одного числа`;
  } else if (errors.length > 0) {
    refusal = `сеть не проходит проверку: ${errors[0]!.text}`;
  } else if (points.length === 0) {
    refusal = 'точек в плане ноль — считать нечего';
  } else if (points.length > EXPERIMENT_MAX_POINTS) {
    refusal = `точек ${points.length}: потолок ${EXPERIMENT_MAX_POINTS} `
      + '(сетка 3 факторов растёт как произведение уровней — уменьши уровни или число осей)';
  } else if (eventsPerPoint > SANDBOX_EVENT_BUDGET) {
    /**
     * 🔴 ВТОРОЙ ГЕЙТ — НА ОДНУ ТОЧКУ. Общий бюджет плана его не заменяет: план
     * из ОДНОЙ точки на 12 млн событий укладывается в 20 млн и был бы допущен,
     * а это 10 с синхронного счёта одним куском. Тот же порог, что у обычного
     * ▶ Прогона (`SANDBOX_EVENT_BUDGET`), и по той же причине — чанк не должен
     * быть длиннее того, что человек готов ждать без признаков жизни.
     *
     * Проверяется по ХУДШЕЙ точке: `validateSandbox` смотрит только базовую
     * сеть, а план двигает как раз λ.
     */
    refusal = `самая тяжёлая точка плана стоит ~${Math.round(eventsPerPoint).toLocaleString('ru-RU')} событий `
      + `при потолке ${SANDBOX_EVENT_BUDGET.toLocaleString('ru-RU')} на одну конфигурацию; снизь верхний уровень оси/horizon/R`;
  } else if (events > EXPERIMENT_EVENT_BUDGET) {
    refusal = `план стоит ~${Math.round(events).toLocaleString('ru-RU')} событий `
      + `при бюджете ${EXPERIMENT_EVENT_BUDGET.toLocaleString('ru-RU')} `
      + `(${points.length} точек × R=${cfg.R} × horizon=${cfg.horizon}); снизь уровни/R/horizon/λ`;
  }

  return {
    kind, factors, points, cfg, runs, eventsPerPoint, events, blocked,
    ...(refusal !== undefined ? { refusal } : {}),
  };
}

/* ═══════════════════════ 5. сетка ═══════════════════════ */

/**
 * ПОЛНЫЙ ФАКТОРНЫЙ ПЛАН: все сочетания уровней.
 *
 * Порядок точек — лексикографический по индексам уровней (последний фактор
 * меняется быстрее). Он же задаёт раскладку малых кратных, поэтому менять его
 * нельзя без правки `smallMultiples`.
 */
export function planGrid(net: SandboxNet, factors: ExpFactor[], cfg: ExpPlanCfg): ExpPlan {
  const axes = factors.map(factorLevels);
  const points: ExpDesignPoint[] = [];
  const total = axes.reduce((a, ax) => a * ax.length, 1);
  // защита от взрыва ДО материализации точек: 5 факторов × 10 уровней = 100 000
  // объектов, и вкладка встанет ещё на построении плана, а не на прогоне
  if (factors.length > 0 && factors.length <= EXPERIMENT_MAX_FACTORS && total <= EXPERIMENT_MAX_POINTS * 4) {
    const idx = new Array<number>(axes.length).fill(0);
    for (let n = 0; n < total; n++) {
      const values: Record<string, number> = {};
      const strata: Record<string, number> = {};
      for (let d = 0; d < axes.length; d++) {
        values[factors[d]!.paramId] = axes[d]![idx[d]!]!;
        strata[factors[d]!.paramId] = idx[d]!;
      }
      points.push({ index: n, values, strata });
      for (let d = axes.length - 1; d >= 0; d--) {
        idx[d] = idx[d]! + 1;
        if (idx[d]! < axes[d]!.length) break;
        idx[d] = 0;
      }
    }
  } else if (total > EXPERIMENT_MAX_POINTS * 4) {
    // точки не строим, но план обязан вернуть ЧИСЛО, а не пустоту
    return {
      ...planShell(net, 'grid', factors, [], cfg),
      refusal: `сетка на ${total.toLocaleString('ru-RU')} точек: потолок ${EXPERIMENT_MAX_POINTS} `
        + '(уменьши число уровней или осей)',
    };
  }
  return planShell(net, 'grid', factors, points, cfg);
}

/* ═══════════════════════ 6. латинский гиперкуб ═══════════════════════ */

/**
 * ЛАТИНСКИЙ ГИПЕРКУБ: `n` точек, и по КАЖДОЙ оси диапазон разбит на `n` слоёв,
 * в каждом ровно одна точка.
 *
 * Зачем он рядом с сеткой: сетка на 3 факторах по 4 уровня — это 64 прогона, и
 * при этом по каждой оси всего 4 различных значения. ЛГК на тех же 16 точках
 * даёт 16 различных значений по КАЖДОЙ оси — то есть покрывает диапазон вчетверо
 * плотнее при вчетверо меньшей цене. Платит он тем, что поверхность по нему уже
 * не интерполируется регулярно (см. `probeSurface`).
 *
 * Свойство, ради которого это ЛГК, а не «случайные точки», проверяется
 * НЕЗАВИСИМО ОТ ГЕНЕРАТОРА: `stratumOf` по каждой оси обязан дать перестановку
 * `0..n-1` (см. `lhsStratification`).
 */
export function planLhs(net: SandboxNet, factors: ExpFactor[], n: number, cfg: ExpPlanCfg): ExpPlan {
  const count = Math.max(0, Math.floor(n));
  const points: ExpDesignPoint[] = [];
  if (count > 0 && count <= EXPERIMENT_MAX_POINTS * 4 && factors.length > 0) {
    const rng = mulberry32(cfg.designSeed ?? cfg.seed);
    /** перестановка слоёв по каждой оси (Фишер–Йетс на том же ГСЧ) */
    const perms = factors.map(() => {
      const p = Array.from({ length: count }, (_, i) => i);
      for (let i = count - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [p[i], p[j]] = [p[j]!, p[i]!];
      }
      return p;
    });
    for (let k = 0; k < count; k++) {
      const values: Record<string, number> = {};
      const strata: Record<string, number> = {};
      for (let d = 0; d < factors.length; d++) {
        const f = factors[d]!;
        const s = perms[d]![k]!;
        /*
         * `u` строго в [0,1): при u=1 точка легла бы на границу СЛЕДУЮЩЕГО слоя
         * и `stratumOf` вернул бы s+1 — стратификация ломалась бы бесшумно, и
         * ровно на том свойстве, ради которого делается ЛГК.
         */
        const u = Math.min(rng(), 1 - 1e-12);
        values[f.paramId] = f.lo + ((s + u) * (f.hi - f.lo)) / count;
        strata[f.paramId] = s;
      }
      points.push({ index: k, values, strata });
    }
  }
  return planShell(net, 'lhs', factors, points, cfg);
}

/**
 * В КАКОЙ СЛОЙ попало значение. Считается ИЗ САМОГО ЗНАЧЕНИЯ, а не из того, что
 * записал генератор: замок, сверяющий `point.strata` с `point.strata`, был бы
 * тавтологией и пропустил бы генератор, который пишет один слой, а кладёт точку
 * в другой.
 */
export function stratumOf(value: number, lo: number, hi: number, n: number): number {
  if (!(n > 0) || !(hi > lo)) return -1;
  const t = (value - lo) / (hi - lo);
  if (t < 0 || t >= 1) return -1;
  return Math.min(n - 1, Math.floor(t * n));
}

export interface LhsStratification {
  paramId: string;
  /** слои, вычисленные ИЗ значений точек */
  strata: number[];
  /** каждый слой ровно один раз — то самое свойство ЛГК */
  ok: boolean;
  /** слои без точки */
  missing: number[];
  /** слои с двумя и более точками */
  duplicated: number[];
}

export function lhsStratification(plan: ExpPlan): LhsStratification[] {
  const n = plan.points.length;
  return plan.factors.map((f) => {
    const strata = plan.points.map((p) => stratumOf(p.values[f.paramId] ?? NaN, f.lo, f.hi, n));
    const counts = new Map<number, number>();
    for (const s of strata) counts.set(s, (counts.get(s) ?? 0) + 1);
    const missing: number[] = [];
    const duplicated: number[] = [];
    for (let s = 0; s < n; s++) {
      const c = counts.get(s) ?? 0;
      if (c === 0) missing.push(s);
      else if (c > 1) duplicated.push(s);
    }
    return { paramId: f.paramId, strata, ok: missing.length === 0 && duplicated.length === 0, missing, duplicated };
  });
}

/* ═══════════════════════ 7. прогон плана ═══════════════════════ */

export interface ExpSurfacePoint {
  index: number;
  /** ЗАПРОШЕННЫЕ значения факторов (по ним строится сетка) */
  values: Record<string, number>;
  /** ФАКТИЧЕСКИЕ значения (целочисленные рычаги округляются) */
  actual: Record<string, number>;
  /** отклик: выбранная метрика, среднее по репликациям */
  y: number;
  metrics: ExpMetrics;
  record: ExperimentRecord;
}

export interface ExpSurface {
  kind: PlanKind;
  planId: string;
  factors: ExpFactor[];
  metric: SensMetricId;
  metricLabel: string;
  cfg: ExpPlanCfg;
  points: ExpSurfacePoint[];
  /** уровни по осям (только сетка); для ЛГК — пусто */
  axes: number[][];
  /** точки, которые посчитать не удалось, — с причиной */
  failed: Array<{ index: number; values: Record<string, number>; reason: string }>;
  /** сколько прогонов движка реально сделано (без взятых из журнала) */
  simulated: number;
  /** сколько точек нашлось в журнале и НЕ пересчитывалось */
  reused: number;
}

export interface RunPlanHooks {
  onProgress?: (done: number, total: number, label: string) => void;
  /** макротик между точками: без него вкладка встаёт на всё время плана */
  tick?: () => Promise<void>;
  /** true = бросить план (сеть сменилась под руками) */
  aborted?: () => boolean;
  /** метка времени записи; снаружи — модуль остаётся детерминированным */
  now?: () => number;
  /** журнал: точка, которая в нём уже есть, НЕ пересчитывается */
  journal?: ExperimentJournal;
}

/** id плана: детерминирован сетью, факторами и параметрами прогона. */
export function planId(net: SandboxNet, plan: ExpPlan): string {
  return hashNetwork({
    net: hashableNet(net),
    kind: plan.kind,
    factors: plan.factors,
    cfg: plan.cfg,
    points: plan.points.map((p) => p.values),
  });
}

/**
 * Прогон плана — ЧАНКАМИ ПО ТОЧКАМ.
 *
 * Синхронный цикл здесь недопустим: даже дешёвый план — это десятки прогонов
 * движка, и вкладка встанет ровно так же, как вставала на `run()` при λ=100
 * (замер: 16.5 с) и на кнопке сравнения (8 с). Между точками — макротик, как в
 * `run()`/`buildCurve`.
 */
export async function runPlan(
  net: SandboxNet,
  plan: ExpPlan,
  hooks: RunPlanHooks = {},
): Promise<ExpSurface> {
  const metric = sensMetric(plan.cfg.metric);
  const id = planId(net, plan);
  const now = hooks.now ?? ((): number => Date.now());
  const points: ExpSurfacePoint[] = [];
  const failed: ExpSurface['failed'] = [];
  let simulated = 0;
  let reused = 0;

  if (plan.refusal !== undefined) {
    throw new Error(`runPlan: план не запускается — ${plan.refusal}`);
  }

  for (const dp of plan.points) {
    if (hooks.aborted?.() === true) break;
    hooks.onProgress?.(points.length + failed.length, plan.points.length, describePoint(dp, plan.factors));
    if (hooks.tick) await hooks.tick();

    const built = netAtPoint(net, dp.values);
    if (!built.ok) {
      failed.push({ index: dp.index, values: dp.values, reason: built.reason });
      continue;
    }
    const meta: RunExportMeta = {
      seed: plan.cfg.seed,
      replications: plan.cfg.R,
      warmup: plan.cfg.warmup,
      horizon: plan.cfg.horizon,
      ...(plan.cfg.maxVisits !== undefined ? { maxVisits: plan.cfg.maxVisits } : {}),
      source: `план ${id}`,
    };
    /*
     * Точка, уже посчитанная ЭТИМ ЖЕ движком на ЭТОЙ ЖЕ сети с ЭТИМИ ЖЕ
     * параметрами, повторно не считается: результат детерминирован, а лишний
     * прогон стоит секунды. Ключ включает версию движка, поэтому «взять из
     * журнала» не может подсунуть числа прошлой физики.
     *
     * ⚠ `source` в ключ НЕ входит (`hashRun` его отбрасывает) — иначе точка,
     * посчитанная другим планом, не нашлась бы, хотя физика та же.
     */
    const hit = hooks.journal?.lookup(built.net, meta);
    let record: ExperimentRecord;
    if (hit !== undefined) {
      reused++;
      record = { ...hit, planId: id, factors: built.actual };
    } else {
      /**
       * Чанк — ОДНА РЕПЛИКАЦИЯ, а не одна точка. При R=10 и точке на 2 млн
       * событий целая точка держала бы поток пару секунд, и вкладка не
       * отрисовала бы даже прогресс — тот же дефект, что чинили в `run()`
       * (синхронный цикл на λ=100 морозил на 16.5 с).
       *
       * Сидирование ПОВТОРЯЕТ `replicate` один в один (`simulate(cfg, {seed,
       * replication: r, …})`), и это не «на глаз»: замок «в узлах сетки
       * поверхность = прямой прогон» сверяет результат с `replicate` побитово.
       */
      const engineCfg = toNetworkCfg(built.net);
      const reps: RunResult[] = [];
      for (let r = 0; r < plan.cfg.R; r++) {
        if (r > 0 && hooks.tick) await hooks.tick();
        reps.push(simulate(engineCfg, {
          seed: plan.cfg.seed,
          replication: r,
          warmup: plan.cfg.warmup,
          horizon: plan.cfg.horizon,
          ...(plan.cfg.maxVisits !== undefined ? { maxVisits: plan.cfg.maxVisits } : {}),
        }));
      }
      simulated += plan.cfg.R;
      record = makeRecord({
        net: built.net, meta, reps, ts: now(), planId: id, factors: built.actual,
        label: describePoint(dp, plan.factors),
      });
      hooks.journal?.put(record);
    }
    points.push({
      index: dp.index,
      values: dp.values,
      actual: built.actual,
      y: pickMetric(record.metrics, plan.cfg.metric),
      metrics: record.metrics,
      record,
    });
  }
  hooks.onProgress?.(plan.points.length, plan.points.length, 'готово');

  return {
    kind: plan.kind,
    planId: id,
    factors: plan.factors,
    metric: plan.cfg.metric,
    metricLabel: metric.label,
    cfg: plan.cfg,
    points,
    axes: plan.kind === 'grid' ? plan.factors.map(factorLevels) : [],
    failed,
    simulated,
    reused,
  };
}

/**
 * Метрика из агрегата журнала. Отдельно от `SENS_METRICS.pick` намеренно: там
 * выборка из `RunResult` одной репликации, здесь — из уже усреднённого
 * агрегата, и сводить их в одну функцию значило бы усреднять дважды.
 */
export function pickMetric(m: ExpMetrics, id: SensMetricId): number {
  switch (id) {
    case 'leadMean': return m.leadMean;
    case 'leadP95': return m.leadP95;
    case 'throughput': return m.throughput;
    case 'Lsystem': return m.Lsystem;
    default: return NaN;
  }
}

export function describePoint(dp: ExpDesignPoint, factors: readonly ExpFactor[]): string {
  return factors.map((f) => `${f.paramId}=${fmtNum(dp.values[f.paramId] ?? NaN)}`).join(' · ');
}

function fmtNum(x: number): string {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x);
  if (a >= 100) return x.toFixed(0);
  const s = a >= 1 ? x.toFixed(3) : x.toPrecision(3);
  // хвостовые нули режутся ОДИНАКОВО в обеих ветках: иначе одна и та же ось
  // печатала «0.800 · 1 · 1.2» и читалась как три разные точности
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

/**
 * 🔴 ДОЛЯ, КОТОРАЯ НЕ ИМЕЕТ ПРАВА ОКРУГЛИТЬСЯ ДО 100 %.
 *
 * Найдено ЖИВЫМ прогоном в браузере: примечание печатало «Дошли не все …
 * худшая — 100.0 %», потому что 27857 из 27861 — это 99.9856 %, а `toFixed(1)`
 * округляет вверх. Читатель видит самоопровергающуюся строку и перестаёт верить
 * предупреждению целиком — то есть замок на «метрику по выжившим» превращается
 * в шум ровно там, где потери малы, но реальны.
 */
export function pctStrictlyBelow100(x: number): string {
  if (!Number.isFinite(x)) return '—';
  const p = x * 100;
  const short = p.toFixed(1);
  /*
   * 🔴 ВТОРАЯ СТОРОНА, КОТОРОЙ НЕ БЫЛО. Функция сторожила только округление
   * вверх (`x<1` → «100.0 %») и МОЛЧА печатала «100.1 %», когда ей давали долю
   * больше единицы. Именно так дефект и доехал до экрана: величина врала, а
   * формат её покрывал. Источник теперь бракуется по построению
   * (`completionShareOf`), но форматтер обязан кричать, а не сглаживать: если
   * доля > 100 % когда-нибудь вернётся, это должно быть ВИДНО, а не правдоподобно.
   */
  if (x > 1) return `🔴 ${short} % (доля > 100 % — величина посчитана неверно)`;
  if (x < 1 && parseFloat(short) >= 100) return `${p.toPrecision(6)} %`;
  return `${short} %`;
}

/* ═══════════════════════ 8. поверхность отклика ═══════════════════════ */

export type SurfaceKind = 'node' | 'interpolated' | 'extrapolated';

export interface SurfaceProbe {
  y: number;
  kind: SurfaceKind;
  /** ЧЕСТНАЯ ПОДПИСЬ: что именно это за число */
  label: string;
  /** оси, по которым вышли за сетку, и насколько (в долях полного размаха оси) */
  outside: Array<{ paramId: string; by: number; direction: 'below' | 'above' }>;
  /** индекс точки плана, если попали ровно в узел */
  nodeIndex?: number;
}

/**
 * Относительный допуск «попали в узел». 1e-9 — это на 7 порядков грубее
 * машинного эпсилона (то есть переживает арифметику построения уровней) и на
 * 3 порядка тоньше шага свипа 1e-6, на котором ловилась коллизия хэша: два
 * СОСЕДНИХ узла реального плана никогда не сольются в один.
 */
export const NODE_EPS = 1e-9;

const near = (a: number, b: number): boolean => {
  const scale = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) <= NODE_EPS * scale;
};

/**
 * Значение поверхности в произвольной точке — С ЧЕСТНОЙ ПОДПИСЬЮ.
 *
 *  • `node`          — попали в узел сетки: это РЕЗУЛЬТАТ ПРЯМОГО ПРОГОНА движка,
 *                      число не додумано ничем.
 *  • `interpolated`  — между узлами: мультилинейная интерполяция ПО УЖЕ
 *                      ПОСЧИТАННЫМ узлам. Это АРИФМЕТИКА, а не симуляция.
 *  • `extrapolated`  — ЗА границей сетки: та же линейная форма, продолженная
 *                      наружу. 🔴 За краем она не имеет права называться
 *                      оценкой: отклик очередной сети выпуклый (Wq ~ ρ/(1−ρ)),
 *                      и секущая, продолженная наружу, идёт ПОД истинной
 *                      кривой — то есть систематически ОБЕЩАЕТ ЛУЧШЕЕ, чем есть.
 *
 * Для ЛГК регулярной сетки нет — интерполировать не по чему; функция честно
 * отказывается, а не выдаёт ближайшего соседа за поверхность.
 */
export function probeSurface(surface: ExpSurface, at: Record<string, number>): SurfaceProbe {
  if (surface.kind !== 'grid') {
    return {
      y: NaN, kind: 'extrapolated', outside: [],
      label: 'план — латинский гиперкуб: регулярной сетки нет, интерполировать не по чему. '
        + 'Поверхность строится только по сетке; ЛГК даёт разброс точек, а не решётку.',
    };
  }
  const axes = surface.axes;
  if (axes.length === 0 || surface.points.length === 0) {
    return { y: NaN, kind: 'extrapolated', outside: [], label: 'поверхности нет: план не считался' };
  }

  // индекс точки по мультииндексу уровней (порядок точек — как в planGrid)
  const byKey = new Map<string, ExpSurfacePoint>();
  for (const p of surface.points) {
    byKey.set(surface.factors.map((f) => nodeIndexOf(axes, surface.factors, f.paramId, p.values[f.paramId] ?? NaN)).join(','), p);
  }

  const outside: SurfaceProbe['outside'] = [];
  /** по каждой оси: индекс левого узла ячейки и вес внутри неё (может быть вне [0,1]) */
  const cell: Array<{ i0: number; w: number }> = [];
  let exactIdx: number[] | null = [];

  for (let d = 0; d < surface.factors.length; d++) {
    const f = surface.factors[d]!;
    const ax = axes[d]!;
    const v = at[f.paramId];
    if (v === undefined || !Number.isFinite(v)) {
      return { y: NaN, kind: 'extrapolated', outside: [], label: `не задано значение по оси «${f.paramId}»` };
    }
    const span = ax[ax.length - 1]! - ax[0]!;
    if (v < ax[0]! && !near(v, ax[0]!)) {
      outside.push({ paramId: f.paramId, by: span !== 0 ? (ax[0]! - v) / span : Infinity, direction: 'below' });
    } else if (v > ax[ax.length - 1]! && !near(v, ax[ax.length - 1]!)) {
      outside.push({ paramId: f.paramId, by: span !== 0 ? (v - ax[ax.length - 1]!) / span : Infinity, direction: 'above' });
    }
    // ячейка: последняя, у которой левый узел ≤ v (за краями — крайняя ячейка)
    let i0 = 0;
    for (let i = 0; i < ax.length - 1; i++) if (v >= ax[i]!) i0 = i;
    const lo = ax[i0]!;
    const hi = ax[i0 + 1]!;
    const w = hi === lo ? 0 : (v - lo) / (hi - lo);
    cell.push({ i0, w });
    // узел?
    const hit = ax.findIndex((x) => near(x, v));
    if (hit >= 0 && exactIdx !== null) exactIdx.push(hit);
    else exactIdx = null;
  }

  if (exactIdx !== null) {
    const p = byKey.get(exactIdx.join(','));
    if (p !== undefined) {
      return {
        y: p.y,
        kind: 'node',
        nodeIndex: p.index,
        outside: [],
        label: 'УЗЕЛ СЕТКИ — прямой прогон движка (R=' + String(surface.cfg.R)
          + `, seed=${surface.cfg.seed}); число не интерполировано`,
      };
    }
  }

  // мультилинейная свёртка по 2^d углам ячейки
  const d = surface.factors.length;
  let y = 0;
  let weightSeen = 0;
  for (let corner = 0; corner < (1 << d); corner++) {
    let w = 1;
    const idx: number[] = [];
    for (let k = 0; k < d; k++) {
      const up = (corner >> k) & 1;
      w *= up === 1 ? cell[k]!.w : 1 - cell[k]!.w;
      idx.push(cell[k]!.i0 + up);
    }
    if (w === 0) continue;
    const p = byKey.get(idx.join(','));
    if (p === undefined) continue;
    y += w * p.y;
    weightSeen += w;
  }
  if (weightSeen === 0 || !Number.isFinite(y)) {
    return { y: NaN, kind: 'extrapolated', outside, label: 'угол ячейки не посчитан — значение восстановить не из чего' };
  }

  if (outside.length > 0) {
    /**
     * 🔴 НАЗЫВАЮТСЯ ВСЕ ВЫШЕДШИЕ ОСИ, А НЕ ХУДШАЯ.
     *
     * Живой замер: кнопка «за сетку» выносит за предел ОБА входа (0.74 > 0.65 и
     * 1.48 > 1.3), массив `outside` честно содержал оба — а подпись печатала
     * только `worst`, и «cv» в ней не упоминался вовсе. Читатель, увидев одну
     * ось, достраивает «вторая внутри» и считает промах вдвое меньшим, чем он
     * есть. Порядок — от большего выхода к меньшему: первым стоит то, что
     * сильнее всего портит ответ.
     */
    const named = [...outside]
      .sort((a, b) => b.by - a.by)
      .map((o) => `«${o.paramId}» на ${(o.by * 100).toFixed(0)} % ${o.direction === 'above' ? 'вверх' : 'вниз'}`)
      .join(', ');
    const head = outside.length === 1
      ? `за сетку вышла 1 ось из ${surface.factors.length} — ${named}`
      : `за сетку вышли ${outside.length} оси из ${surface.factors.length}: ${named}`;
    return {
      y,
      kind: 'extrapolated',
      outside,
      label: `🔴 ЭКСТРАПОЛЯЦИЯ: ${head} (в долях размаха оси). `
        + 'Это ПРОДОЛЖЕНИЕ ПРЯМОЙ, а не прогон. Отклик очереди выпуклый, и продолженная секущая '
        + 'систематически обещает ЛУЧШЕЕ, чем даст движок. Нужен ответ — расширь сетку и посчитай.',
    };
  }
  return {
    y,
    kind: 'interpolated',
    outside: [],
    label: 'интерполяция между узлами (линейно по каждой оси). Это АРИФМЕТИКА над посчитанными узлами, '
      + 'а не прогон: на выпуклом участке она завышает, на вогнутом занижает. Нужна точность — добавь уровень.',
  };
}

function nodeIndexOf(axes: number[][], factors: readonly ExpFactor[], paramId: string, v: number): number {
  const d = factors.findIndex((f) => f.paramId === paramId);
  if (d < 0) return -1;
  return axes[d]!.findIndex((x) => near(x, v));
}

/**
 * Подпись поверхности целиком: чем посчитана, из скольких точек и что означает
 * пространство между ними. Без неё картинка читается как «мы это знаем везде».
 */
export function surfaceCaption(surface: ExpSurface): string {
  const axesText = surface.factors
    .map((f, d) => `${f.paramId} ∈ [${fmtNum(f.lo)}; ${fmtNum(f.hi)}]`
      + (surface.kind === 'grid' ? ` (${surface.axes[d]?.length ?? f.levels} уровней)` : ''))
    .join(' × ');
  const head = surface.kind === 'grid'
    ? `Сетка ${axesText}: ${surface.points.length} узлов`
    : `Латинский гиперкуб ${axesText}: ${surface.points.length} точек`;
  const cost = `${surface.simulated} прогонов движка`
    + (surface.reused > 0 ? ` (+${surface.reused} точек взято из журнала)` : '');
  const tail = surface.kind === 'grid'
    ? 'В УЗЛАХ — прямой прогон. МЕЖДУ узлами — интерполяция. ЗА сеткой — экстраполяция, и она помечена.'
    : 'Точки покрывают диапазон по каждой оси слоями; регулярной решётки нет — поверхность по ним не строится.';
  return `${head}, R=${surface.cfg.R}, seed=${surface.cfg.seed}, horizon=${surface.cfg.horizon}. ${cost}. `
    + `Отклик: ${surface.metricLabel}. ${tail}`;
}

/**
 * 🔴 ЗНАМЕНАТЕЛЬ ОТКЛИКА. Если хоть в одной точке дошли не все, метрика времени
 * прохода — метрика ПО ВЫЖИВШИМ, и поверхность умеет улучшаться от ухудшения
 * системы. Возвращает `null`, когда придираться не к чему.
 */
export function surfaceDenominatorNote(surface: ExpSurface): string | null {
  const timeMetric = surface.metric === 'leadMean' || surface.metric === 'leadP95';
  const clauses: string[] = [];

  /* (1) ЯВНЫЕ ПОТЕРИ: заявка выбыла и в `leadTimes` уже не попадёт никогда. */
  const lossy = surface.points.filter((p) => lostOf(p.metrics) > 0);
  if (lossy.length > 0) {
    const worst = lossy.reduce((a, b) => (completionShareOf(b.metrics) < completionShareOf(a.metrics) ? b : a));
    clauses.push(
      `⚠ Дошли не все: в ${lossy.length} из ${surface.points.length} точек заявки терялись `
      + `(отказ на входе / ушли не дождавшись / мёртвая очередь). Худшая — `
      + `${pctStrictlyBelow100(completionShareOf(worst.metrics))}: потеряно ${lostOf(worst.metrics)} `
      + `из ${worst.metrics.arrived} вошедших.`,
    );
  }

  /*
   * (2) НАКОПЛЕНИЕ. Потерь может не быть вовсе, а метрика всё равно окажется «по
   * выжившим»: при ρ>1 заявки не теряются, они СТОЯТ — и не попадают в
   * `leadTimes`, потому что не вышли. Прежняя редакция ловила это случайно (доля
   * считалась через `completed`), но той же случайностью поднимала плашку на
   * сети без единой потери. Теперь это отдельный, названный своим именем случай.
   */
  const stuck = surface.points.filter((p) => isBackloggedOf(p.metrics));
  if (stuck.length > 0) {
    const worst = stuck.reduce((a, b) => (flowRatioOf(b.metrics) < flowRatioOf(a.metrics) ? b : a));
    clauses.push(
      `⚠ Очередь РОСЛА: в ${stuck.length} из ${surface.points.length} точек вышло заметно меньше, чем вошло `
      + `(худшая — вошло ${worst.metrics.arrived}, вышло ${worst.metrics.completed}, `
      + `осталось внутри ${unaccountedOf(worst.metrics)}). Не вышедшие в отклик не попали вовсе.`,
    );
  }

  if (clauses.length === 0) return null;
  const tail = timeMetric
    ? `«${surface.metricLabel}» считается ПО ДОШЕДШИМ: там, где выбывших больше, поверхность умеет `
      + 'ОПУСКАТЬСЯ от ухудшения системы — самые долгие заявки уходят из знаменателя. Читай вместе с долей дошедших.'
    : 'Знаменатель разный в разных точках — сравнивай с оглядкой на него.';
  return `${clauses.join(' ')} ${tail}`;
}

/* ═══════════════════════ 9. малые кратные вместо спагетти ═══════════════════════ */

export interface SmallMultiplePanel {
  /** значения зафиксированных факторов (2-й и 3-й); у ЛГК — СЕРЕДИНЫ корзин */
  fixed: Record<string, number>;
  title: string;
  series: Array<{ x: number; y: number; index: number; kind: SurfaceKind }>;
}

export interface SmallMultiplesView {
  /** ось X — ПЕРВЫЙ фактор плана */
  xParam: string;
  xLabel: string;
  yLabel: string;
  panels: SmallMultiplePanel[];
  /**
   * 🔴 ОБЩАЯ шкала Y на все панели. В этом весь смысл приёма: панели с
   * собственными шкалами показывают одинаково выглядящие кривые с разницей в
   * порядок — это спагетти, только разложенное по клеткам.
   */
  yDomain: [number, number];
  xDomain: [number, number];
  note: string;
  /**
   * 🔴 СОЕДИНЯТЬ ЛИ ТОЧКИ ОТРЕЗКАМИ.
   *
   * У сетки точки панели отличаются ТОЛЬКО первым фактором — отрезок между ними
   * и есть интерполяция по этой оси, и подпись имеет право так его назвать.
   * У ЛГК точки внутри корзины отличаются ещё и остальными осями: линия между
   * ними — не срез поверхности, а зигзаг по трём координатам сразу. Рисовать её
   * значило бы обещать зависимость, которой на графике нет.
   */
  connect: boolean;
  /** сколько корзин по каждой из оставшихся осей (ЛГК); у сетки — 0 (корзин нет) */
  bins: number;
}

/**
 * Сколько точек в панели считаем читаемым минимумом. Ниже трёх кривая перестаёт
 * быть кривой; четыре — запас на неравномерность попадания в корзины.
 */
const SM_TARGET_PER_PANEL = 4;

/**
 * 🔴 БИННИНГ ДЛЯ ЛГК — ИНАЧЕ «МАЛЫЕ КРАТНЫЕ» ВЫРОЖДАЮТСЯ В РОССЫПЬ ОДИНОЧЕК.
 *
 * Живой замер: план ЛГК на 12 точек дал 12 панелей ПО ОДНОЙ точке — двенадцать
 * пустых рамок с одиночным кружком, и подпись под ними обещала «отрезки между
 * ними — интерполяция», хотя ни одного отрезка не было. Причина в природе ЛГК:
 * группировка идёт по ЗНАЧЕНИЮ второго фактора, а в гиперкубе каждое значение
 * встречается ровно один раз — по построению.
 *
 * Сосед (`probeSurface`) в такой ситуации честно ОТКАЗЫВАЕТСЯ. Здесь отказ был
 * бы расточителен: разброс по ЛГК читается, если сгруппировать остальные оси в
 * НЕСКОЛЬКО КОРЗИН вместо точных значений. Границы корзин берутся из диапазона
 * ФАКТОРА (`lo`/`hi`), а не из наблюдённых значений: иначе одна и та же точка
 * меняла бы корзину от того, какие точки попали в план рядом.
 */
export function smallMultipleBins(pointCount: number, restAxes: number): number {
  if (restAxes <= 0) return 0;
  const wanted = Math.max(1, Math.floor(pointCount / SM_TARGET_PER_PANEL));
  return Math.max(1, Math.round(wanted ** (1 / restAxes)));
}

/** Индекс корзины значения на оси фактора; края включены в крайние корзины. */
export function binOf(v: number, f: ExpFactor, bins: number): number {
  if (!(bins > 0) || !Number.isFinite(v)) return 0;
  const span = f.hi - f.lo;
  if (!(span > 0)) return 0;
  return Math.min(bins - 1, Math.max(0, Math.floor(((v - f.lo) / span) * bins)));
}

/**
 * Малые кратные: один график на сочетание уровней ВТОРОГО и ТРЕТЬЕГО факторов,
 * по X — первый фактор, шкалы ОБЩИЕ.
 *
 * Почему не «спагетти» (все кривые в одних осях): на трёх факторах по четыре
 * уровня это 16 линий одного цвета в одном поле — прочитать в них можно только
 * то, что «линий много». Малые кратные заменяют различение цветов на сравнение
 * ПОЛОЖЕНИЯ, а его глаз делает без легенды.
 */
export function smallMultiples(surface: ExpSurface): SmallMultiplesView {
  const f0 = surface.factors[0];
  const rest = surface.factors.slice(1);
  const ys = surface.points.map((p) => p.y).filter((y) => Number.isFinite(y));
  const xs = surface.points.map((p) => p.values[f0?.paramId ?? ''] ?? NaN).filter((x) => Number.isFinite(x));
  const yDomain: [number, number] = ys.length > 0 ? [Math.min(...ys), Math.max(...ys)] : [0, 1];
  const xDomain: [number, number] = xs.length > 0 ? [Math.min(...xs), Math.max(...xs)] : [0, 1];

  /*
   * Сетка группируется по ТОЧНОМУ значению уровня — там оно повторяется в
   * каждой панели по построению. ЛГК — по КОРЗИНАМ (см. `smallMultipleBins`):
   * точных повторов там не бывает вовсе, и группировка по значению давала бы
   * ровно столько панелей, сколько точек.
   */
  const binned = surface.kind !== 'grid' && rest.length > 0;
  const bins = binned ? smallMultipleBins(surface.points.length, rest.length) : 0;

  const panelsByKey = new Map<string, SmallMultiplePanel>();
  for (const p of surface.points) {
    const fixed: Record<string, number> = {};
    const parts: string[] = [];
    for (const f of rest) {
      const v = p.values[f.paramId] ?? NaN;
      if (binned) {
        const b = binOf(v, f, bins);
        const w = (f.hi - f.lo) / bins;
        // подпись корзины — её ГРАНИЦЫ, а не «примерно тут»: иначе панель
        // читается как «фактор зафиксирован», хотя внутри он гуляет
        fixed[f.paramId] = f.lo + w * (b + 0.5);
        parts.push(`${f.paramId} ∈ [${fmtNum(f.lo + w * b)}; ${fmtNum(f.lo + w * (b + 1))}]`);
      } else {
        fixed[f.paramId] = v;
        parts.push(`${f.paramId}=${fmtNum(v)}`);
      }
    }
    const key = parts.join(' · ');
    let panel = panelsByKey.get(key);
    if (!panel) {
      panel = { fixed, title: key === '' ? 'все точки' : key, series: [] };
      panelsByKey.set(key, panel);
    }
    panel.series.push({
      x: p.values[f0?.paramId ?? ''] ?? NaN,
      y: p.y,
      index: p.index,
      // каждая нарисованная точка — УЗЕЛ: линия между ними и есть интерполяция,
      // и подпись обязана это сказать, иначе график читается как непрерывное знание
      kind: 'node',
    });
    panel.series.sort((a, b) => a.x - b.x);
  }

  const panels = [...panelsByKey.values()].sort((a, b) => {
    for (const f of rest) {
      const d = (a.fixed[f.paramId] ?? 0) - (b.fixed[f.paramId] ?? 0);
      if (d !== 0) return d;
    }
    return 0;
  });

  /*
   * Соединять отрезками можно только тогда, когда точки панели отличаются РОВНО
   * первым фактором. У сетки это так по построению; у ЛГК с одной осью — тоже
   * (остальных осей нет); у ЛГК с корзинами — нет.
   */
  const connect = !binned;
  const solo = panels.filter((p) => p.series.length < 2).length;
  const noteTail = connect
    ? 'Точки — прогоны движка, отрезки между ними — интерполяция, а не измерения.'
    : `Точки — прогоны движка. Отрезков НЕТ намеренно: план — латинский гиперкуб, `
      + `внутри панели точки отличаются не только «${f0?.paramId ?? ''}», но и остальными осями `
      + `(они сгруппированы в ${bins} ${bins === 1 ? 'корзину' : 'корзины'} по диапазону, а не зафиксированы). `
      + 'Линия здесь обещала бы срез поверхности, которого нет.';
  const soloNote = solo > 0
    ? ` В ${solo} ${solo === 1 ? 'панели' : 'панелях'} осталось меньше двух точек — на них смотреть нечего, добавь точек в план.`
    : '';

  return {
    xParam: f0?.paramId ?? '',
    xLabel: f0?.paramId ?? '',
    yLabel: surface.metricLabel,
    panels,
    yDomain,
    xDomain,
    connect,
    bins,
    note: `Панелей ${panels.length}, шкалы ОБЩИЕ (Y: ${fmtNum(yDomain[0])}…${fmtNum(yDomain[1])}). `
      + noteTail + soloNote,
  };
}

/* ═══════════════════════ 10. чтение журнала ═══════════════════════ */

export interface JournalRow {
  key: string;
  short: string;
  netHash: string;
  runHash: string;
  engineVersion: string;
  stale: boolean;
  ts: number;
  label: string;
  seed: number;
  R: number;
  horizon: number;
  y: number;
  /** доля дошедших, считанная ОТ ПОТЕРЬ (см. `completionShareOf`): >100 % не бывает */
  completionShare: number;
  /** сальдо потока ушло/вошло — отдельной величиной, чтобы её не путали с долей */
  flowRatio: number;
  /** явно потеряно за окно (шт.) — знаменатель доли читается вместе с ним */
  lost: number;
  arrived: number;
  /** очередь росла: вышло заметно меньше, чем вошло (см. `isBackloggedOf`) */
  backlogged: boolean;
}

/** Строки журнала для таблицы. `metric` — какой отклик показывать колонкой. */
export function journalRows(
  records: readonly ExperimentRecord[],
  metric: SensMetricId,
  engineVersion = ENGINE_VERSION,
): JournalRow[] {
  return records.map((r) => ({
    key: r.key,
    // короткая форма для глаза: 8 hex-символов из 16 — этого хватает, чтобы
    // РАЗЛИЧАТЬ строки на экране; сравнение всегда идёт по ПОЛНОМУ ключу
    short: r.runHash.slice(0, 8),
    netHash: r.netHash,
    runHash: r.runHash,
    engineVersion: r.engineVersion,
    stale: r.engineVersion !== engineVersion,
    ts: r.ts,
    label: r.label ?? (r.factors !== undefined
      ? Object.keys(r.factors).sort().map((k) => `${k}=${fmtNum(r.factors![k]!)}`).join(' · ')
      : 'одиночный прогон'),
    seed: r.meta.seed,
    R: r.meta.replications,
    horizon: r.meta.horizon,
    y: pickMetric(r.metrics, metric),
    /*
     * 🔴 СЧИТАЕМ ИЗ СЧЁТЧИКОВ, А НЕ ЧИТАЕМ СОХРАНЁННУЮ ДОЛЮ.
     *
     * Журнал теперь поднимается с диска, и там лежат строки, записанные ПРЕЖНЕЙ
     * формулой `completed/arrived` — той самой, что печатала 100.1 %. Доверять
     * сохранённому производному полю значило бы вернуть дефект на экран через
     * гидратацию. Сырые счётчики в записи есть всегда, и по ним доля считается
     * заново — одинаково для старых и новых строк.
     */
    completionShare: completionShareOf(r.metrics),
    flowRatio: flowRatioOf(r.metrics),
    lost: lostOf(r.metrics),
    arrived: r.metrics.arrived,
    backlogged: isBackloggedOf(r.metrics),
  }));
}

/**
 * Сцена для демонстрации: сеть, у которой отклик ВЫПУКЛЫЙ по λ (Wq ~ ρ/(1−ρ)).
 * Нужна ровно для того, чтобы разница «узел / интерполяция / экстраполяция» была
 * ВИДНА числом, а не была вырожденной (на линейном отклике интерполяция точна,
 * и замок «экстраполяция помечена» ничего бы не доказывал).
 */
export function convexScene(): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
}

export type { SensParam, SensMetricId };
