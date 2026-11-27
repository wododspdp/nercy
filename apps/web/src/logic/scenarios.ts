/**
 * Ф26 — сравнение сценариев бок о бок.
 *
 * ── Зачем фаза ──────────────────────────────────────────────────────────────
 *
 * До сих пор Конструктор показывал ОДНУ сеть. Чтобы сравнить два решения, сеть
 * приходилось переделывать — и предыдущий вариант терялся. Инструмент, которым
 * нельзя сравнить два решения, инструментом не является.
 *
 * Но сама по себе возможность «положить рядом» ничего не решает, а кое-что
 * ломает: две таблицы рядом создают ощущение вывода там, где вывода нет.
 * Разница двух прогонов = настоящий эффект + шум симуляции, и «у B среднее
 * лучше» — не вывод, а показание прибора без цены деления. Поэтому ядро этой
 * фазы — не хранение набора, а ЧЕСТНОСТЬ сравнения, собранная из четырёх частей:
 *
 *  1. **CRN** (common random numbers) — сценарии гоняются на ОДНИХ И ТЕХ ЖЕ
 *     потоках случайности, так что разница между ними не тонет в общем шуме.
 *  2. **Парные разности** — разница считается ПО РЕПЛИКАЦИИ, и только потом
 *     усредняется. Сравнивать два независимых средних на общих сидах нельзя:
 *     это выбрасывает ровно ту корреляцию, за которую CRN и заводился.
 *  3. **Порог по SE парных разностей** — правило проекта из Ф24/Ф41: разница
 *     объявляется значимой, только если она превышает критический множитель на
 *     SE парных разностей (`decision.ts:pairedGain`).
 *  4. **Поправка на множественность** — при 4 сценариях сравнений 6, и «лучший
 *     из шести» смещён вверх. Порог поднимается, цена поправки называется числом.
 *
 * ── ЗАМЕР ПРОТИВ ПОСТАНОВКИ: выигрыш CRN НЕ универсален ─────────────────────
 *
 * Постановка фазы (и аддендум `phase30-v5-addendum.md` §4.6) утверждает: раздельные
 * субсиды в движке уже есть, значит «блокера нет» и CRN сработает. Первая половина
 * верна, вторая — только для части сравнений. Замер (R=20, 12 корневых сидов,
 * `leadMean`, отношение SE независимой схемы к SE парной) даёт:
 *
 * | что меняется между сценариями | SE_нез / SE_парн (медиана) | корреляция |
 * |---|---|---|
 * | serviceMean 1.00 → 0.97, топология та же | **6.3×** | 0.993 |
 * | serviceMean 1.00 → 0.95, топология та же | **3.9×** | 0.983 |
 * | serviceCv 1.0 → 1.3, топология та же | **2.9×** | 0.953 |
 * | m₂ второй станции тандема 0.60 → 0.55 | **32.8×** | 0.999 |
 * | **c = 1 → 2, одна станция** | **1.00×** — выигрыша НЕТ | **0.374** |
 * | c = 1 → 2 на НЕ-горлышке тандема | 3.35× | 0.802 |
 * | пул против разделения (id узлов разные) | 1.39× | 0.426 |
 *
 * Причина названа в аддендуме и подтверждена замером: время обслуживания
 * сэмплируется в МОМЕНТ старта обслуживания (`sim.ts`), поэтому при изменении
 * числа приборов i-й draw общего потока достаётся другой заявке — синхронизация
 * рассыпается, корреляция падает с 0.98 до 0.37. Плюс второй, арифметический
 * механизм: дисперсия становится асимметричной (вариант c=1 шумит в разы сильнее
 * c=2), а в `varA + varB − 2·cov` слагаемое `cov` пропорционально `sdA·sdB` —
 * при малом `sdB` даже заметная корреляция почти ничего не срезает. Отсюда 1.00×.
 *
 * ⚠ И сразу вторая правка постановки, тоже от замера: «структура изменилась ⇒
 * CRN бесполезен» — НЕВЕРНО. Тот же тип изменения (`servers` 1→2) дал 1.00× на
 * одиночной станции и 3.35× на не-горлышке тандема. Решает не сам факт
 * структурного изменения, а КАКАЯ ДОЛЯ метрики приходится на всё ещё
 * синхронную часть сети. Поэтому `crnSyncStrength` возвращает не число, а метку
 * «выигрыш не гарантирован, замеряй» — обещать конкретный множитель до прогона
 * инструмент не имеет права.
 *
 * Практический вывод, вшитый в код: `crnSyncStrength` ПРЕДСКАЗЫВАЕТ лишь
 * НАПРАВЛЕНИЕ («точно поможет» / «может не помочь»), а `measureCrnGain`
 * ЗАМЕРЯЕТ. Молча обещать «CRN всё вылечит» нельзя: в худшем замеренном случае
 * бюджет репликаций нужен такой же, как без CRN.
 *
 * Что CRN даёт там, где он работает (замер по ансамблю из 20 корневых сидов,
 * истинная разница 3% по `serviceMean`, R=8): парная схема выносит вердикт
 * в **20 случаях из 20**, независимая — в **4 из 20**, медиана отношения SE
 * **6.35×**. На том же бюджете CRN превращает «различили в 20% попыток» в
 * «различили всегда».
 *
 * ⚠ Третья находка, важная для понимания границ. При ПОЛНОЙ синхронизации
 * (меняются только параметры) парная разность становится почти
 * детерминированной, и t-статистика перестаёт зависеть от размера эффекта:
 * замер дал t ≈ 11 и при разнице 0.75%, и при разнице 7.5% — шум разности
 * сокращается вместе с самой разностью. Следствие для инструмента: значимость
 * тут почти бесплатна, и решающим становится вопрос «а важна ли разница», а не
 * «различима ли она». Поэтому вердикт всегда несёт РАЗМЕР разницы и её интервал,
 * а не только метку значимости.
 *
 * ── Границы модуля ──────────────────────────────────────────────────────────
 *
 * Числа считает только движок (`@ops/core`) и `@ops/analytic`. Языковая модель
 * здесь не участвует. Модуль чистый: ни React, ни DOM, ни хранилища.
 */
import { hashNetwork, ENGINE_VERSION, type RunResult } from '@ops/core';
import { replicateReps } from './replicate-hook.js'; // U3-П12 (Б-845): пул повторов CLI, числа те же
import {
  tCdf, tQuantile, holmReject, bonferroniAlpha, familywiseErrorRate,
  sampleSizePerArmMean, powerMean, spearman, type Interval,
} from '@ops/analytic';
import { toNetworkCfg, validateSandbox, hashableNet, type SandboxNet } from './sandbox.js';
import { pairedGain } from './decision.js';
import { evaluateRunEconomics, money, DEFAULT_ECONOMICS, type EconomicsSpec } from './economics.js';
import { lostCount, ECONOMICS_LOSS_BASIS } from './losses.js';

/* ═══════════════════════ 0. набор сценариев ═══════════════════════ */

/** Метрика, по которой сравниваются сценарии. */
export type ScenarioMetricId = 'leadMean' | 'leadP95' | 'throughput' | 'wip' | 'lossShare';
/**
 * Д2: метрика ОДИНОЧНОГО сравнения. Прибыль — вне семьи «вердикт по всем метрикам»: она собрана из тех же
 * величин (поток, число в системе, потери), и шестой член семьи поднял бы порог значимости всем остальным.
 */
export type CompareMetricId = ScenarioMetricId | 'profit' | 'appointment' | TagMetricId;
/**
 * U3-П7 (Б-824, GAPS B2B № 3): метрика по МЕТКЕ ВЫХОДА (`Edge.tag`, `RunResult.tagged`): `tag:<метка>` — поток заявок,
 * ушедших с меткой («выиграно в неделю»), больше — лучше; `tag:<метка>:time` — среднее время прохода ушедших с меткой
 * («время до выигрыша»), меньше — лучше, по дождавшимся (учёт ушедших — как у времени прохода).
 */
export type TagMetricId = `tag:${string}`;

/** Д2: что нужно метрике, кроме результата движка, — сеть ЭТОГО сценария (люди, смены, ставки), окно, цены. */
export interface MetricCtx {
  net: SandboxNet;
  warmup: number;
  economics: EconomicsSpec;
}

export interface ScenarioMetricDef<I extends CompareMetricId = CompareMetricId> {
  id: I;
  label: string;
  /** значение метрики ОДНОЙ репликации */
  pick: (r: RunResult, ctx: MetricCtx) => number;
  /** Д2: как показывать число (деньги — деньгами); без него — как раньше */
  format?: (x: number) => string;
  /** true — меньше лучше (время), false — больше лучше (поток) */
  lowerIsBetter: boolean;
  unit: string;
  /**
   * ЗНАМЕНАТЕЛЬ метрики словами — то, по чему считается среднее/доля.
   *
   * Правило проекта: «метрика по выжившим запрещена, знаменатель называется на
   * экране». Время прохода считается по заявкам, УСПЕВШИМ уйти в сток за окно, —
   * это и есть выжившие, и молчать об этом нельзя: сеть, где половина заявок
   * застряла в очереди, показывает прекрасное среднее время ровно потому, что
   * долгие заявки в знаменатель не попали.
   */
  denominator: string;
}

/**
 * Потери считаются от ВОШЕДШИХ заявок и включают DLQ: без этого «срезать поток»
 * выглядит бесплатным улучшением времени (тот же принцип `dropped=0`, что
 * держит анти-чит Ф20 и артефакт Ф41).
 */
export const SCENARIO_METRICS: readonly ScenarioMetricDef<ScenarioMetricId>[] = [
  {
    id: 'leadMean', label: 'среднее время прохода', pick: (r) => r.leadMean,
    lowerIsBetter: true, unit: 'ед. времени',
    denominator: 'по заявкам, УШЕДШИМ в сток за окно (застрявшие в знаменатель не входят)',
  },
  {
    id: 'leadP95', label: 'p95 времени прохода', pick: (r) => r.leadP95,
    lowerIsBetter: true, unit: 'ед. времени',
    denominator: 'по заявкам, УШЕДШИМ в сток за окно (застрявшие в знаменатель не входят)',
  },
  {
    id: 'throughput', label: 'поток на выходе', pick: (r) => r.throughput,
    lowerIsBetter: false, unit: 'заявок/ед. времени',
    denominator: 'ушедшие в сток ÷ длина окна наблюдения',
  },
  {
    id: 'wip', label: 'среднее число в системе', pick: (r) => r.Lsystem,
    lowerIsBetter: true, unit: 'заявок',
    denominator: 'среднее ПО ВРЕМЕНИ за окно (все находящиеся в системе, а не только ушедшие)',
  },
  {
    id: 'lossShare',
    label: 'доля потерянного потока',
    // Б-2: та же цифра потерь, что у экрана денег (losses.ts): отброшены + DLQ + ушли не дождавшись
    pick: (r) => (r.arrivals > 0 ? lostCount(r, ECONOMICS_LOSS_BASIS) / r.arrivals : 0),
    lowerIsBetter: true,
    unit: 'доля',
    denominator: 'от ВОШЕДШИХ заявок за окно: не приняты + погибли в DLQ + ушли, не дождавшись',
  },
];

/**
 * Д2: прибыль за окно — выручка доехавших минус все затраты (ФОТ по сменам, ожидание, визиты, штрафы, потери).
 * Цены общие для набора (из Конструктора), люди, смены и ставки — свои у каждого варианта: считается по его сети.
 */
export const PROFIT_METRIC: ScenarioMetricDef = {
  id: 'profit',
  label: 'прибыль за окно',
  pick: (r, ctx) => evaluateRunEconomics(ctx.net, r, ctx.economics, ctx.warmup).profit,
  format: money,
  lowerIsBetter: false,
  unit: '$ за окно',
  denominator: 'за окно наблюдения: выручка ДОЕХАВШИХ − затраты (ФОТ по сменам, ожидание всех в системе, визиты, '
    + 'штрафы, потерянные); цены общие, люди и ставки — свои у каждого варианта',
};

/** Д2: список выбора одиночного сравнения — семья из пяти + деньги. */
export const COMPARE_METRICS: readonly ScenarioMetricDef[] = [...SCENARIO_METRICS, PROFIT_METRIC];

/**
 * Б-30: ожидание к записи — среднее «опоздания к плану» (`RunResult.appointment`: от времени записи до точки замера
 * `measureAt`) по всем группам записи, вес — число измеренных. Только у моделей с приходом по записи; вне списка
 * экрана (`COMPARE_METRICS`) — его выбирает `ops compare --metric appointment`. Нет измеренных — NaN (не ноль).
 */
export const APPOINTMENT_METRIC: ScenarioMetricDef = {
  id: 'appointment',
  label: 'ожидание к записи (среднее)',
  pick: (r) => {
    let n = 0; let sum = 0;
    for (const g of r.appointment ?? []) if (g.n > 0 && Number.isFinite(g.mean)) { n += g.n; sum += g.n * g.mean; }
    return n > 0 ? sum / n : NaN;
  },
  lowerIsBetter: true,
  unit: 'ед. времени',
  denominator: 'по заявкам по записи, у которых момент замера (measureAt) наступил за окно; от времени записи, а не прихода',
};

/**
 * Б-379 (24.11): метрика в валюте модели — у денег (прибыль за окно) подпись валюты таблицы цен (`costs.currency`,
 * напр. ₾), числа те же; нет валюты или «$» — как было. Прочие метрики — без изменений.
 */
export function metricInCurrency(def: ScenarioMetricDef, currency: string | undefined): ScenarioMetricDef {
  if (def.id !== 'profit' || currency === undefined || currency.trim() === '' || currency === '$') return def;
  return { ...def, format: (x: number) => money(x, currency), unit: `${currency} за окно` };
}

/** U3-П7 (Б-824): разбор `tag:<метка>` / `tag:<метка>:time`; не метрика метки — null. */
export function parseTagMetric(id: string): { tag: string; kind: 'flow' | 'time' } | null {
  if (!id.startsWith('tag:')) return null;
  const body = id.slice('tag:'.length);
  const time = body.endsWith(':time');
  const tag = time ? body.slice(0, -':time'.length) : body;
  return tag.trim() === '' ? null : { tag, kind: time ? 'time' : 'flow' };
}

/** U3-П7 (Б-824): метки пути на рёбрах модели (`out[].tag` шагов, дорог, источника — где бы ни стояли). */
export function netTags(net: SandboxNet): Set<string> {
  const tags = new Set<string>();
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) { for (const y of x) walk(y); return; }
    if (x === null || typeof x !== 'object') return;
    for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
      if (k === 'out' && Array.isArray(v)) for (const e of v) if (e !== null && typeof e === 'object' && typeof (e as { tag?: unknown }).tag === 'string') tags.add((e as { tag: string }).tag);
      walk(v);
    }
  };
  walk({ source: net.source, stations: net.stations, transits: net.transits });
  return tags;
}

/** U3-П7 (Б-824): определение метрики метки выхода (поток — та же единица, что `throughput`). */
export function tagMetric(id: string): ScenarioMetricDef {
  const t = parseTagMetric(id);
  if (t === null) throw new Error(`scenarioMetric: метрика метки — tag:<метка> или tag:<метка>:time, получено «${id}»`);
  const of = (r: RunResult) => r.tagged?.find((x) => x.tag === t.tag);
  if (t.kind === 'flow') {
    return {
      id: id as TagMetricId, label: `поток с меткой «${t.tag}»`, lowerIsBetter: false, unit: 'заявок/ед. времени',
      // departed ÷ окно; окно = departures ÷ throughput (поля окна в результате нет); ничего не ушло — 0
      pick: (r) => (r.departures > 0 ? (of(r)?.departed ?? 0) * (r.throughput / r.departures) : 0),
      denominator: `ушедшие в сток с меткой «${t.tag}» ÷ длина окна наблюдения`,
    };
  }
  return {
    id: id as TagMetricId, label: `среднее время прохода с меткой «${t.tag}»`, lowerIsBetter: true, unit: 'ед. времени',
    pick: (r) => of(r)?.leadMean ?? NaN,
    denominator: `по заявкам, УШЕДШИМ в сток с меткой «${t.tag}» за окно (не дошедшие до метки и ушедшие — не входят)`,
  };
}

export function scenarioMetric(id: CompareMetricId): ScenarioMetricDef {
  if (id.startsWith('tag:')) return tagMetric(id); // U3-П7 (Б-824)
  const m = [...COMPARE_METRICS, APPOINTMENT_METRIC].find((x) => x.id === id);
  if (!m) throw new Error(`scenarioMetric: неизвестная метрика «${id}»`);
  return m;
}

/** Именованная конфигурация сети в наборе. */
export interface ScenarioSpec {
  /** стабильный ключ (для персиста и таблиц UI) */
  id: string;
  label: string;
  net: SandboxNet;
  /** пометка «это база»: разности считаются относительно базы */
  baseline?: boolean;
}

export interface ScenarioRunCfg {
  /** КОРНЕВОЙ сид набора. Все сценарии CRN-схемы получают именно его. */
  seed: number;
  /** репликаций на сценарий */
  R: number;
  warmup: number;
  horizon: number;
  maxVisits?: number;
  metric: CompareMetricId;
  /** Д2: цены для денежной метрики (общие для набора); нет — учебные `DEFAULT_ECONOMICS`, экран это называет */
  economics?: EconomicsSpec;
  /**
   * Уровень значимости ДО поправки на множественность. Дефолт 0.05.
   * Порог проекта «2·SE» соответствует α = 0.0455 при большом R; при R=20
   * t-квантиль на α=0.05 даёт 2.093 — то есть текущее правило чуть строже
   * плоских 2·SE, и это осознанно (σ оценена, а не известна).
   */
  alpha?: number;
  /** мощность, под которую считается «сколько репликаций нужно». Дефолт 0.8. */
  power?: number;
  /**
   * `crn` (дефолт) — все сценарии на общем корневом сиде;
   * `independent` — каждому сценарию свой сид (нужен только для замера цены CRN).
   */
  scheme?: 'crn' | 'independent';
  /**
   * Б1 (сквозная 24.11): бюджет событий проверки сценария. Нет — бюджет главного потока (`SANDBOX_EVENT_BUDGET`).
   * Пересчёты в том же сравнении (переворот вердикта) обязаны идти с тем же бюджетом, что основное сравнение
   * (`autoCompare` — без бюджета), иначе на большой модели пересчёт отбраковывает все сценарии.
   */
  eventBudget?: number;
}

export const DEFAULT_ALPHA = 0.05;
export const DEFAULT_POWER = 0.8;

/**
 * Сдвиг корневого сида для НЕЗАВИСИМОЙ схемы. Большое нечётное число, чтобы
 * `hashSeed` увёл все производные субсиды: сценарий k получает свой мир.
 */
export const INDEPENDENT_SEED_STRIDE = 500_003;

export function independentSeedFor(rootSeed: number, scenarioIndex: number): number {
  return (rootSeed + (scenarioIndex + 1) * INDEPENDENT_SEED_STRIDE) >>> 0;
}

/* ═══════════════════════ 1. прогон набора ═══════════════════════ */

export interface ScenarioRun {
  id: string;
  label: string;
  /** значение метрики по КАЖДОЙ репликации — сырьё для парных разностей */
  perRep: number[];
  mean: number;
  /** SD между репликациями */
  sd: number;
  /** SE среднего этого сценария (для сравнения НЕ используется — только для показа) */
  se: number;
  /** доля потерянного потока (анти-чит: выигрыш по времени за счёт потерь) */
  lossShare: number;
  /** сид, на котором гонялся ЭТОТ сценарий (в CRN-схеме одинаков у всех) */
  seed: number;
  netHash: string;
  /**
   * Д2: отпечаток того, что РЕАЛЬНО ушло в движок (`toNetworkCfg`). Тот же отпечаток и тот же сид — движок выдал
   * побитово те же репликации, и разница метрики между сценариями — арифметика (ставка, цена), а не шум.
   * Хэш сценария (`netHash`) для этого не годится: ставка вне его по замыслу, а что ещё вне — не его забота.
   */
  engineKey?: string;
  /** ошибки валидации сети; при непустом списке сценарий не гонялся */
  issues: string[];
}

export interface ScenarioSetRun {
  metric: CompareMetricId;
  scheme: 'crn' | 'independent';
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  engineVersion: string;
  scenarios: ScenarioRun[];
  /** id сценария-базы (явный `baseline` или первый пригодный) */
  baselineId: string | null;
  /** Д2: цены, на которых посчитаны деньги (подпись отчёта — из отчёта, не из стора) */
  economics?: EconomicsSpec;
}

const meanOf = (xs: readonly number[]): number =>
  (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);

const sdOf = (xs: readonly number[]): number => {
  if (xs.length < 2) return 0;
  const m = meanOf(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

function corrOf(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return NaN;
  const ma = meanOf(a.slice(0, n));
  const mb = meanOf(b.slice(0, n));
  let cov = 0;
  for (let i = 0; i < n; i++) cov += (a[i]! - ma) * (b[i]! - mb);
  cov /= n - 1;
  const s = sdOf(a.slice(0, n)) * sdOf(b.slice(0, n));
  return s > 0 ? cov / s : NaN;
}

/**
 * Прогон набора сценариев.
 *
 * CRN реализован буквально: КОРНЕВОЙ СИД И ИНДЕКСЫ РЕПЛИКАЦИЙ У ВСЕХ СЦЕНАРИЕВ
 * ОДИНАКОВЫ. Движок выводит субсиды как `hashSeed(root, rep, nodeId, поток)`
 * (`sim.ts`), поэтому при общем корне поток прибытий побитово совпадает у всех
 * сценариев, а станция с тем же id получает тот же поток времён обслуживания.
 * Ничего дополнительного (переупорядочивание, антитетичность) здесь НЕ делается —
 * это была бы правка движка, а движок в этой фазе read-only.
 */
/**
 * Калькулятор 12.11: уже посчитанные повторы по id сценария (через исполнитель прогона, в фоне). Повтор r обязан быть
 * `simulate(cfg, {seed, replication: r, warmup, horizon})` — ровно то, что дал бы `replicate`; статистика та же.
 */
export type PrecomputedReps = ReadonlyMap<string, readonly RunResult[]>;

export function runScenarioSet(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  pre?: PrecomputedReps,
): ScenarioSetRun {
  return buildSetRun(simulateScenarios(scenarios, cfg, pre), scenarios, cfg, cfg.metric);
}

/**
 * Сырой прогон сценария: РЕЗУЛЬТАТЫ движка, из которых потом достаётся ЛЮБАЯ
 * метрика. Разделение введено ради многометричного вердикта: пять метрик — это
 * пять взглядов на ОДИН прогон, а не пять прогонов. Прогонять симуляцию по разу
 * на метрику было бы и впятеро дороже, и нечестно: метрики оказались бы
 * посчитаны на разных мирах, и «время улучшилось, а поток упал» нельзя было бы
 * отнести к одной и той же сети.
 */
interface ScenarioSim {
  spec: ScenarioSpec;
  seed: number;
  issues: string[];
  reps: RunResult[];
  lossShare: number;
  netHash: string;
  engineKey?: string;
}

/**
 * Д2, ревью 8e6fa8e (HIGH-1): отпечаток конфигурации движка БЕЗ сортировки ключей. `hashNetwork` канонизирует
 * порядок ключей, а движок от него зависит (`probByTag`: первая подходящая метка по порядку ключей) — две разные для
 * движка сети получали один ключ, и шумная разница объявлялась «точной». Здесь порядок значим: разный порядок —
 * разный ключ, ошибка уходит в безопасную сторону (обычная статистика). FNV-1a 2×32 по JSON как есть.
 */
export function engineFingerprint(cfg: unknown): string {
  const text = JSON.stringify(cfg);
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}:${text.length}`;
}

/**
 * Д2, ревью 8e6fa8e: второй замок точности — наблюдённые парные разности ПОСТОЯННЫ (шума в них нет, с допуском
 * плавающей точки). Тот же мир движка обязан это давать; если нет — ключ соврал, и считаем как обычно.
 */
function constantDiffs(a: readonly number[], b: readonly number[]): boolean {
  const n = Math.min(a.length, b.length);
  if (n < 2) return false;
  let scale = 1;
  for (let i = 0; i < n; i++) scale = Math.max(scale, Math.abs(a[i]!), Math.abs(b[i]!));
  const d0 = a[0]! - b[0]!;
  for (let i = 1; i < n; i++) if (Math.abs((a[i]! - b[i]!) - d0) > 1e-9 * scale) return false;
  return true;
}

function simulateScenarios(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  pre?: PrecomputedReps,
): ScenarioSim[] {
  if (scenarios.length === 0) throw new Error('runScenarioSet: набор пуст');
  const ids = new Set<string>();
  for (const s of scenarios) {
    if (ids.has(s.id)) throw new Error(`runScenarioSet: дублирующийся id сценария «${s.id}»`);
    ids.add(s.id);
  }
  if (!(cfg.R >= 1)) throw new Error('runScenarioSet: R ≥ 1');
  const scheme = cfg.scheme ?? 'crn';
  // ревью c788f80 №6: готовые повторы посчитаны на общем сиде — под «независимую» схему их не подставлять
  if (pre !== undefined && scheme !== 'crn') throw new Error('runScenarioSet: готовые повторы — только для общей схемы (crn)');

  return scenarios.map((spec, index) => {
    // калькулятор 12.11: готовые повторы посчитаны в фоне (исполнитель) — бюджет событий главного потока не про них
    const budget = pre?.has(spec.id) ? Infinity : cfg.eventBudget;
    const issues = validateSandbox(spec.net, { horizon: cfg.horizon, replications: cfg.R, ...(budget !== undefined ? { eventBudget: budget } : {}) })
      .filter((i) => i.severity === 'error')
      .map((i) => (i.where ? `${i.where}: ${i.text}` : i.text));
    const seed = scheme === 'crn' ? cfg.seed : independentSeedFor(cfg.seed, index);
    const netHash = hashNetwork(hashableNet(spec.net, { descriptive: true }));
    if (issues.length > 0) {
      return { spec, seed, issues, reps: [], lossShare: NaN, netHash };
    }
    const engineCfg = toNetworkCfg(spec.net);
    const engineKey = engineFingerprint(engineCfg);
    const given = pre?.get(spec.id);
    if (given !== undefined && given.length !== cfg.R) throw new Error(`runScenarioSet: для «${spec.id}» дано ${given.length} повторов, нужно ${cfg.R}`);
    const reps = given !== undefined ? [...given] : replicateReps(engineCfg, {
      seed,
      R: cfg.R,
      warmup: cfg.warmup,
      horizon: cfg.horizon,
      ...(cfg.maxVisits !== undefined ? { maxVisits: cfg.maxVisits } : {}),
    });
    const arrivals = reps.reduce((a, r) => a + r.arrivals, 0);
    const lost = reps.reduce((a, r) => a + lostCount(r, ECONOMICS_LOSS_BASIS), 0);
    return { spec, seed, issues, reps, lossShare: arrivals > 0 ? lost / arrivals : 0, netHash, engineKey };
  });
}

function buildSetRun(
  sims: readonly ScenarioSim[],
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  metricId: CompareMetricId,
): ScenarioSetRun {
  const metric = scenarioMetric(metricId);
  const runs: ScenarioRun[] = sims.map((sim) => {
    if (sim.issues.length > 0) {
      return {
        id: sim.spec.id, label: sim.spec.label, perRep: [], mean: NaN, sd: NaN, se: NaN,
        lossShare: NaN, seed: sim.seed, netHash: sim.netHash, issues: sim.issues,
      };
    }
    // Д2: денежной метрике нужна сеть ЭТОГО сценария (ФОТ по его сменам и ставкам) и общие цены
    const ctx: MetricCtx = { net: sim.spec.net, warmup: cfg.warmup, economics: cfg.economics ?? DEFAULT_ECONOMICS };
    const perRep = sim.reps.map((r) => metric.pick(r, ctx));
    const sd = sdOf(perRep);
    return {
      id: sim.spec.id,
      label: sim.spec.label,
      perRep,
      mean: meanOf(perRep),
      sd,
      se: perRep.length > 1 ? sd / Math.sqrt(perRep.length) : 0,
      lossShare: sim.lossShare,
      seed: sim.seed,
      netHash: sim.netHash,
      ...(sim.engineKey !== undefined ? { engineKey: sim.engineKey } : {}),
      issues: sim.issues,
    };
  });

  const explicit = scenarios.find((s) => s.baseline && runs.find((r) => r.id === s.id)?.issues.length === 0);
  const firstOk = runs.find((r) => r.issues.length === 0);
  return {
    metric: metricId,
    scheme: cfg.scheme ?? 'crn',
    seed: cfg.seed,
    R: cfg.R,
    warmup: cfg.warmup,
    horizon: cfg.horizon,
    engineVersion: ENGINE_VERSION,
    scenarios: runs,
    baselineId: explicit?.id ?? firstOk?.id ?? null,
    economics: cfg.economics ?? DEFAULT_ECONOMICS,
  };
}

/**
 * Прогон набора ОДИН раз со снятием ВСЕХ метрик.
 *
 * Ровно те же репликации, что и у `runScenarioSet`, — просто из каждого
 * `RunResult` достаётся не одно число, а пять. Проверено тестом на побитовое
 * совпадение с помётричными прогонами: многометричный отчёт не имеет права
 * оказаться «другим замером».
 */
export interface ScenarioMultiRun {
  scheme: 'crn' | 'independent';
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  engineVersion: string;
  baselineId: string | null;
  byMetric: Record<ScenarioMetricId, ScenarioSetRun>;
}

export function runScenarioSetAllMetrics(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  pre?: PrecomputedReps,
): ScenarioMultiRun {
  const sims = simulateScenarios(scenarios, cfg, pre);
  const byMetric = Object.fromEntries(
    SCENARIO_METRICS.map((m) => [m.id, buildSetRun(sims, scenarios, cfg, m.id)]),
  ) as Record<ScenarioMetricId, ScenarioSetRun>;
  const any = byMetric.leadMean;
  return {
    scheme: cfg.scheme ?? 'crn',
    seed: cfg.seed,
    R: cfg.R,
    warmup: cfg.warmup,
    horizon: cfg.horizon,
    engineVersion: ENGINE_VERSION,
    baselineId: any.baselineId,
    byMetric,
  };
}

/* ═══════════════════════ 2. предсказание силы CRN ═══════════════════════ */

export type CrnSyncStrength = 'strong' | 'weak';

export interface CrnSyncVerdict {
  strength: CrnSyncStrength;
  /** ожидаемый порядок выигрыша по замеру (см. шапку модуля) */
  expectedFactorHint: string;
  reason: string;
}

/**
 * ПРЕДСКАЗАНИЕ силы синхронизации ДО прогона — по структуре двух сетей.
 *
 * Правило выведено не из теории, а из замера (таблица в шапке), и намеренно
 * АСИММЕТРИЧНО:
 *  • `strong` — утверждение: множество станций и число приборов на каждой
 *    совпадают, меняются только параметры. Замер во всех таких парах дал 2.9–33×;
 *  • `weak` — ОТКАЗ ОТ ПРОГНОЗА, а не предсказание нуля. Замер по парам с
 *    изменённой структурой дал и 1.00×, и 1.39×, и 3.35×, и 43–80× (добавленная
 *    станция). Единственное честное утверждение здесь — «выигрыш не гарантирован,
 *    запусти `measureCrnGain`».
 *
 * Ровно тот же класс ошибки, что «бесплатный рычаг выигрывает сравнение»: метка,
 * притворяющаяся числом, начинает работать как число.
 */
export function crnSyncStrength(a: SandboxNet, b: SandboxNet): CrnSyncVerdict {
  const sa = new Map(a.stations.map((s) => [s.id, s]));
  const sb = new Map(b.stations.map((s) => [s.id, s]));
  const onlyA = [...sa.keys()].filter((k) => !sb.has(k));
  const onlyB = [...sb.keys()].filter((k) => !sa.has(k));
  if (onlyA.length > 0 || onlyB.length > 0) {
    return {
      strength: 'weak',
      expectedFactorHint: 'не гарантирован (замер по разным парам: 1.4×…80×) — нужен measureCrnGain',
      reason:
        `состав станций различается (${[...onlyA, ...onlyB].join(', ')}): у новых узлов свои потоки случайности, ` +
        'общая часть сети синхронна лишь частично',
    };
  }
  const diffServers = [...sa.keys()].filter((k) => sa.get(k)!.servers !== sb.get(k)!.servers);
  if (diffServers.length > 0) {
    return {
      strength: 'weak',
      expectedFactorHint: 'не гарантирован (замер по разным парам: 1.00×…3.35×) — нужен measureCrnGain',
      reason:
        `меняется число приборов (${diffServers.join(', ')}): время обслуживания сэмплируется в момент старта, ` +
        'поэтому i-й draw общего потока достаётся другой заявке. Насколько это съест выигрыш — зависит от того, ' +
        'какая доля метрики приходится на синхронную часть сети: замер дал 1.00× на одиночной станции ' +
        'и 3.35× на не-горлышке тандема',
    };
  }
  return {
    strength: 'strong',
    expectedFactorHint: '≈3–33× (замер; при малой разнице параметров — больше)',
    reason: 'состав станций и число приборов совпадают; различаются только параметры — потоки остаются синхронными',
  };
}

/* ═══════════════════════ 3. ЗАМЕР выигрыша CRN ═══════════════════════ */

export interface CrnPairGain {
  aId: string;
  bId: string;
  /** SE парной разности на общем сиде (то, как считает инструмент) */
  sePaired: number;
  /**
   * SE разности при НЕЗАВИСИМЫХ сидах — ЗАМЕРЕННАЯ: сценарий B прогоняется
   * второй раз на сдвинутом корне, разности берутся с тем же A.
   */
  seIndependent: number;
  /**
   * SE независимой схемы, посчитанная по маргинальным дисперсиям CRN-набора:
   * √(varA/R + varB/R). Второй, арифметический маршрут к тому же числу —
   * маргинальные распределения от общего сида не зависят, поэтому это
   * законная оценка «что было бы без общих потоков».
   */
  seIndependentFromMarginals: number;
  /** во сколько раз CRN срезал SE: seIndependent / sePaired */
  reductionFactor: number;
  /** корреляция метрики между сценариями по репликациям — механизм выигрыша */
  correlation: number;
  predicted: CrnSyncStrength;
}

export interface CrnGainReport {
  metric: CompareMetricId;
  R: number;
  pairs: CrnPairGain[];
  /** медиана `reductionFactor` по парам */
  medianReductionFactor: number;
  /** пары, где предсказание `strong` подтвердилось выигрышем > 1.5× */
  predictionHits: number;
  predictionTotal: number;
  /** честный текст: где выигрыш есть, где нет и почему */
  note: string;
}

/**
 * ЗАМЕР, а не обещание: во сколько раз CRN уменьшает SE парной разности против
 * независимой схемы при ТОМ ЖЕ числе репликаций.
 *
 * Стоимость: каждый небазовый сценарий прогоняется ВТОРОЙ раз на сдвинутом сиде.
 * Поэтому это диагностика по кнопке, а не часть обычного сравнения.
 *
 * Почему сравнение честное: R одинаков в обеих схемах. Если бы независимой схеме
 * дали больше репликаций «чтобы догнать», замер превратился бы в тавтологию.
 */
export function measureCrnGain(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
): CrnGainReport {
  const crn = runScenarioSet(scenarios, { ...cfg, scheme: 'crn' });
  const indep = runScenarioSet(scenarios, { ...cfg, scheme: 'independent' });
  const baseId = crn.baselineId;
  if (baseId === null) throw new Error('measureCrnGain: нет ни одного пригодного сценария');
  const base = crn.scenarios.find((s) => s.id === baseId)!;
  const baseSpec = scenarios.find((s) => s.id === baseId)!;
  const R = cfg.R;

  const pairs: CrnPairGain[] = [];
  for (const spec of scenarios) {
    if (spec.id === baseId) continue;
    const b = crn.scenarios.find((s) => s.id === spec.id)!;
    const bIndep = indep.scenarios.find((s) => s.id === spec.id)!;
    if (b.issues.length > 0 || base.issues.length > 0) continue;
    const paired = pairedGain(b.perRep, base.perRep);
    const independentDiffs = pairedGain(bIndep.perRep, base.perRep);
    const seMarginals = Math.sqrt((base.sd ** 2 + b.sd ** 2) / R);
    pairs.push({
      aId: baseId,
      bId: spec.id,
      sePaired: paired.se,
      seIndependent: independentDiffs.se,
      seIndependentFromMarginals: seMarginals,
      reductionFactor: paired.se > 0 ? independentDiffs.se / paired.se : Infinity,
      correlation: corrOf(base.perRep, b.perRep),
      predicted: crnSyncStrength(baseSpec.net, spec.net).strength,
    });
  }

  const factors = pairs.map((p) => p.reductionFactor).sort((x, y) => x - y);
  const median = factors.length === 0
    ? NaN
    : factors.length % 2 === 1
      ? factors[(factors.length - 1) / 2]!
      : (factors[factors.length / 2 - 1]! + factors[factors.length / 2]!) / 2;
  const strongPairs = pairs.filter((p) => p.predicted === 'strong');
  const hits = strongPairs.filter((p) => p.reductionFactor > 1.5).length;

  const weak = pairs.filter((p) => p.predicted === 'weak');
  const note = pairs.length === 0
    ? 'сравнивать нечего: в наборе один пригодный сценарий'
    : `CRN срезал SE парной разности в ${median.toFixed(2)}× (медиана по ${pairs.length} парам) при R=${R}. `
      + (weak.length > 0
        ? `У ${weak.length} пар(ы) синхронизация слабая (меняется структура, а не параметры) — там выигрыш близок к 1×, `
          + 'и бюджет репликаций нужен такой же, как без CRN.'
        : 'Все пары структурно синхронны — это лучший случай для CRN.');

  return {
    metric: cfg.metric,
    R,
    pairs,
    medianReductionFactor: median,
    predictionHits: hits,
    predictionTotal: strongPairs.length,
    note,
  };
}

/* ═══════════════════════ 4. парное сравнение с поправкой ═══════════════════════ */

export type PairVerdict = 'better' | 'worse' | 'indistinguishable' | 'not-run';

/** п.9 сквозной private reference case 24.11: вердикт с порогом существенности — `immaterial` = «различимо, но меньше порога». */
export type MaterialVerdict = PairVerdict | 'immaterial';

/**
 * Вердикт с порогом: «лучше/хуже» движка остаётся, только если |сдвиг| ≥ порог × |среднее базы|; иначе — `immaterial`
 * («различимо, но не существенно»). Среднее базы 0 — доли не посчитать, вердикт движка как есть. Чисел не меняет.
 */
export function materialVerdict(statVerdict: PairVerdict, diff: number, baseMean: number, minEffectPct: number): { verdict: MaterialVerdict; relDiff: number | null } {
  const relDiff = baseMean !== 0 && Number.isFinite(baseMean) ? diff / Math.abs(baseMean) : null;
  const judged = statVerdict === 'better' || statVerdict === 'worse';
  const verdict = judged && relDiff !== null && Math.abs(relDiff) * 100 < minEffectPct ? 'immaterial' : statVerdict;
  return { verdict, relDiff };
}

export interface ScenarioPairComparison {
  aId: string;
  bId: string;
  /** средняя ПАРНАЯ разность (b − a) в единицах метрики */
  diff: number;
  /** SE парной разности */
  se: number;
  /** число пар (репликаций), по которым посчитана разность */
  pairs: number;
  /** |diff| / se; NaN при se = 0 */
  tStat: number;
  pValue: number;
  /**
   * Одновременный интервал разности: diff ± criticalAdjusted·SE.
   * Именно ОДНОВРЕМЕННЫЙ (Бонферрони на m пар) — иначе интервалы в таблице
   * рядом друг с другом врут о совокупном риске ошибки.
   */
  ci: Interval;
  /** сравнение b против a по метрике с учётом направления «меньше лучше» */
  verdict: PairVerdict;
  /**
   * Сколько репликаций нужно, чтобы разницу ТАКОГО размера различить с заданной
   * мощностью при уже поправленном пороге. `null` — уже различили;
   * `Infinity` — наблюдённая разница ровно ноль, различать нечего.
   */
  replicationsNeeded: number | null;
  /** достигнутая мощность при текущем R против наблюдённой разницы */
  achievedPower: number;
  /** Holm отверг бы эту гипотезу (мощнее Бонферрони при том же FWER) */
  holmRejects: boolean;
  /**
   * Д2: разница ТОЧНАЯ — движок получил ту же конфигурацию на том же сиде (варианты отличаются только ставкой
   * или тем, что движок не читает). Шума нет, интервал — точка, вердикт по знаку; «добавьте репликаций» тут ложь.
   */
  exact: boolean;
}

export interface MultiplicityCost {
  comparisons: number;
  alpha: number;
  alphaAdjusted: number;
  /** вероятность хотя бы одной ложной находки БЕЗ поправки (независимый случай) */
  fwerUncorrected: number;
  /** критический множитель на SE без поправки */
  criticalPlain: number;
  /** критический множитель на SE с поправкой Бонферрони */
  criticalAdjusted: number;
  /** во сколько раз вырос порог: criticalAdjusted / criticalPlain */
  thresholdFactor: number;
  /** во сколько раз надо увеличить R, чтобы вернуть исходную различающую способность */
  replicationFactor: number;
  /** сколько находок добавил бы Holm по сравнению с Бонферрони на этом наборе */
  holmExtraFindings: number;
}

export interface ScenarioComparison {
  metric: CompareMetricId;
  metricLabel: string;
  lowerIsBetter: boolean;
  baselineId: string;
  R: number;
  pairwise: ScenarioPairComparison[];
  multiplicity: MultiplicityCost;
  /** сценарии, которые не гонялись (ошибки валидации) */
  skipped: Array<{ id: string; issues: string[] }>;
}

/**
 * Порог значимости в единицах SE.
 *
 * `tQuantile`, а не плоская двойка: σ парных разностей ОЦЕНЕНА по R точкам, и при
 * R=5 плоские 2·SE — это уже не 5%, а ~12%. При R→∞ t-квантиль на α=0.0455
 * сходится ровно к 2, то есть правило проекта из Ф24/Ф41 остаётся частным случаем.
 */
export function criticalMultiplier(alpha: number, pairs: number): number {
  if (!(pairs > 1)) return Infinity;
  return tQuantile(1 - alpha / 2, pairs - 1);
}

/**
 * Сколько репликаций нужно, чтобы разницу `delta` различить с мощностью `power`
 * при уровне `alphaAdjusted`.
 *
 * Формула не своя: используется `sampleSizePerArmMean` из `@ops/analytic/abtest`.
 * Мостик между двухвыборочным дизайном (что считает функция) и ПАРНЫМ (что нужно
 * здесь): двухвыборочный размер равен `2(z_α+z_β)²σ²/δ²`, парный — `(z_α+z_β)²σ_d²/δ²`.
 * Значит подстановка `σ = σ_d/√2` даёт ровно парное число. Тот же мостик работает
 * для `powerMean` — поэтому мощность и размер выборки здесь заведомо согласованы
 * между собой, а тождество проверено и симуляцией (см. тесты).
 */
export function pairedReplicationsNeeded(
  delta: number, sdDiff: number, alphaAdjusted: number, power: number,
): number {
  if (!(Math.abs(delta) > 0)) return Infinity;
  if (!(sdDiff > 0)) return 1;
  return sampleSizePerArmMean(delta, sdDiff / Math.SQRT2, alphaAdjusted, power);
}

/** Мощность парного сравнения при R репликациях против разницы `delta`. */
export function pairedPower(
  delta: number, sdDiff: number, R: number, alphaAdjusted: number,
): number {
  if (!(sdDiff > 0)) return 1;
  return powerMean(delta, sdDiff / Math.SQRT2, R, alphaAdjusted);
}

/**
 * Все парные сравнения набора с базой + поправка на множественность.
 *
 * Что здесь принципиально:
 *  • разность считается ПО РЕПЛИКАЦИИ (`pairedGain` из `decision.ts`), а не как
 *    разница двух независимых средних;
 *  • порог поднят поправкой на число сравнений: «лучший из шести» смещён вверх,
 *    и без поправки таблица находит победителя там, где его нет;
 *  • при непройденном пороге вердикт — `indistinguishable` ПЛЮС число репликаций,
 *    нужное чтобы различить. Молчаливое «B лучше на 3%» не выдаётся никогда.
 */
export function compareScenarios(run: ScenarioSetRun, opts: { alpha?: number; power?: number } = {}): ScenarioComparison {
  const alpha = opts.alpha ?? DEFAULT_ALPHA;
  const power = opts.power ?? DEFAULT_POWER;
  const metric = scenarioMetric(run.metric);
  if (run.baselineId === null) throw new Error('compareScenarios: нет ни одного пригодного сценария');
  const ok = run.scenarios.filter((s) => s.issues.length === 0);
  const base = ok.find((s) => s.id === run.baselineId)!;

  const others = ok.filter((s) => s.id !== base.id);
  /**
   * Число сравнений. Инструмент сравнивает каждый сценарий с базой, значит
   * сравнений `k−1`, а не `k(k−1)/2`. Считать 6 при 4 сценариях (как в постановке
   * фазы) правильно ТОЛЬКО для полного набора пар — а он тут не строится, потому
   * что все выводы адресны: «менять базу на этот вариант или нет».
   * Число называется явно, чтобы поправка не оказалась то ли той, то ли другой.
   */
  const m = Math.max(1, others.length);
  const alphaAdjusted = bonferroniAlpha(m, alpha);

  const raw = others.map((s) => {
    const { gain, se, pairs } = pairedGain(s.perRep, base.perRep);
    const t = se > 0 ? gain / se : NaN;
    const df = pairs - 1;
    const p = Number.isFinite(t) && df > 0 ? 2 * (1 - tCdf(Math.abs(t), df)) : NaN;
    return { s, gain, se, pairs, t, p };
  });

  const pValues = raw.map((r) => (Number.isFinite(r.p) ? r.p : 1));
  const holm = holmReject(pValues, alpha);
  const bonf = pValues.map((p) => p < alphaAdjusted);

  const critPlain = criticalMultiplier(alpha, run.R);
  const critAdj = criticalMultiplier(alphaAdjusted, run.R);

  const pairwise: ScenarioPairComparison[] = raw.map((r, i) => {
    const sdDiff = r.se * Math.sqrt(r.pairs);
    const exact = base.engineKey !== undefined && r.s.engineKey === base.engineKey && r.s.seed === base.seed
      && constantDiffs(r.s.perRep, base.perRep);
    const half = exact ? 0 : critAdj * r.se;
    /**
     * Два конъюнкта, и оба несут вес — проверено мутацией по КАЖДОМУ:
     *
     *  • `r.se > 0` — нулевая НАБЛЮДЁННАЯ дисперсия разности не означает нулевую
     *    неопределённость. При CRN разности почти детерминированы, и на малом R
     *    выборочная SD легко выходит ровно в ноль; тогда `half = 0`, и любая, даже
     *    случайная, разница объявлялась бы значимой. Это ровно та подмена,
     *    которую в Ф41 закрывала формулировка «2·SE = $0 означает „не измерено“,
     *    а не „нулевая погрешность“».
     *  • `Math.abs(r.gain) > half` — сам порог. Он же закрывает нефинитные
     *    случаи: при `se = NaN` (испорченные данные) или `se = 0` при R=1
     *    (`critAdj = Infinity`, произведение — NaN) сравнение даёт false, то есть
     *    «различить нельзя». Отдельная проверка `Number.isFinite` здесь стояла и
     *    была снята: мутация показала, что она не меняет ни одного исхода, а
     *    мёртвый конъюнкт создаёт ложное чувство защиты.
     */
    const significant = exact ? r.gain !== 0 : r.se > 0 && Math.abs(r.gain) > half;
    /** «лучше» = сдвиг метрики в нужную сторону */
    const improves = metric.lowerIsBetter ? r.gain < 0 : r.gain > 0;
    const verdict: PairVerdict = significant ? (improves ? 'better' : 'worse') : 'indistinguishable';
    const needed = significant
      ? null
      : pairedReplicationsNeeded(r.gain, sdDiff, alphaAdjusted, power); // ноль разницы → ∞ (тот же мир движка — тоже)
    return {
      aId: base.id,
      bId: r.s.id,
      diff: r.gain,
      se: r.se,
      pairs: r.pairs,
      tStat: Number.isFinite(r.t) ? Math.abs(r.t) : NaN,
      pValue: r.p,
      ci: { lo: r.gain - half, hi: r.gain + half },
      verdict,
      replicationsNeeded: needed,
      achievedPower: pairedPower(r.gain, sdDiff, run.R, alphaAdjusted),
      // ревью 8e6fa8e (LOW-5): у точной пары p не определён — «отвергнуто» следует вердикту, не p = 1
      holmRejects: exact ? significant : holm[i] ?? false,
      exact,
    };
  });

  const holmExtra = holm.reduce((a, h, i) => a + (h && !bonf[i] ? 1 : 0), 0);

  return {
    metric: run.metric,
    metricLabel: metric.label,
    lowerIsBetter: metric.lowerIsBetter,
    baselineId: base.id,
    R: run.R,
    pairwise,
    multiplicity: {
      comparisons: m,
      alpha,
      alphaAdjusted,
      fwerUncorrected: familywiseErrorRate(m, alpha),
      criticalPlain: critPlain,
      criticalAdjusted: critAdj,
      thresholdFactor: critAdj / critPlain,
      replicationFactor: (critAdj / critPlain) ** 2,
      holmExtraFindings: holmExtra,
    },
    skipped: run.scenarios.filter((s) => s.issues.length > 0).map((s) => ({ id: s.id, issues: s.issues })),
  };
}

/* ═══════════════════════ 5. ранжирование с честной неопределённостью ═══════════════════════ */

export interface RankTier {
  /** 1 — лучший уровень */
  rank: number;
  /** сценарии, которые между собой РАЗЛИЧИТЬ НЕЛЬЗЯ при текущем R */
  ids: string[];
}

export interface ScenarioRanking {
  metric: CompareMetricId;
  R: number;
  /** уровни: внутри уровня порядка нет, между уровнями — есть */
  tiers: RankTier[];
  /** есть ли полный порядок (все уровни по одному сценарию) */
  strictOrder: boolean;
  /** пары, которые различить нельзя, с числом нужных репликаций */
  unresolved: Array<{ aId: string; bId: string; replicationsNeeded: number }>;
  /** максимальное R по всем неразрешённым парам — «сколько прогонов нужно, чтобы получить порядок» */
  replicationsForOrder: number | null;
  verdict: string;
}

/**
 * Ранжирование СО ЧЕСТНЫМИ НИЧЬИМИ.
 *
 * Уровни строятся жадным проходом по отсортированному списку: новый уровень
 * начинается, когда сценарий отличим от ВСЕХ членов текущего уровня. Определение
 * приходится задавать явно, потому что «неотличимость» НЕ транзитивна: A может
 * быть неотличим от B, B от C, а A от C — отличим. Любая схема группировки в этом
 * месте — соглашение, а не факт; поэтому рядом с уровнями всегда идёт список
 * `unresolved` с конкретными парами. Уровни — для чтения, `unresolved` — для
 * выводов.
 *
 * Порядок внутри уровня НЕ выдаётся принципиально: показать «1-е, 2-е место» там,
 * где интервалы пересекаются, — это и есть тот самый смещённый вверх «лучший из
 * шести».
 */
export function rankScenarios(
  run: ScenarioSetRun,
  opts: { alpha?: number; power?: number } = {},
): ScenarioRanking {
  const alpha = opts.alpha ?? DEFAULT_ALPHA;
  const power = opts.power ?? DEFAULT_POWER;
  const metric = scenarioMetric(run.metric);
  const ok = run.scenarios.filter((s) => s.issues.length === 0 && s.perRep.length > 0);
  if (ok.length === 0) {
    return {
      metric: run.metric, R: run.R, tiers: [], strictOrder: false, unresolved: [],
      replicationsForOrder: null, verdict: 'нечего ранжировать: пригодных сценариев нет',
    };
  }

  /**
   * Поправка берётся по числу ВСЕХ пар — здесь сравнивается каждый с каждым,
   * поэтому m = k(k−1)/2. Это и есть «при 4 сценариях сравнений 6».
   */
  const k = ok.length;
  const m = Math.max(1, (k * (k - 1)) / 2);
  const alphaAdjusted = bonferroniAlpha(m, alpha);
  const crit = criticalMultiplier(alphaAdjusted, run.R);

  const sorted = [...ok].sort((a, b) => (metric.lowerIsBetter ? a.mean - b.mean : b.mean - a.mean));

  const byId = new Map(ok.map((s) => [s.id, s]));
  const distinguishable = (aId: string, bId: string): { yes: boolean; needed: number } => {
    const a = byId.get(aId)!;
    const b = byId.get(bId)!;
    const { gain, se, pairs } = pairedGain(b.perRep, a.perRep);
    // Д2: тот же мир движка — разница точная (как в `compareScenarios`), иначе ранжир спорил бы с таблицей
    const exact = a.engineKey !== undefined && a.engineKey === b.engineKey && a.seed === b.seed
      && constantDiffs(b.perRep, a.perRep);
    const yes = exact ? gain !== 0 : se > 0 && Math.abs(gain) > crit * se;
    const needed = exact ? (gain !== 0 ? 1 : Infinity) : pairedReplicationsNeeded(gain, se * Math.sqrt(pairs), alphaAdjusted, power);
    return { yes, needed };
  };

  const tiers: RankTier[] = [];
  const unresolved: ScenarioRanking['unresolved'] = [];
  let current: string[] = [sorted[0]!.id];
  for (let i = 1; i < sorted.length; i++) {
    const id = sorted[i]!.id;
    const results = current.map((c) => ({ c, ...distinguishable(c, id) }));
    if (results.every((r) => r.yes)) {
      tiers.push({ rank: tiers.length + 1, ids: current });
      current = [id];
    } else {
      for (const r of results) if (!r.yes) unresolved.push({ aId: r.c, bId: id, replicationsNeeded: r.needed });
      current.push(id);
    }
  }
  tiers.push({ rank: tiers.length + 1, ids: current });

  const strictOrder = tiers.every((t) => t.ids.length === 1);
  const finiteNeeds = unresolved.map((u) => u.replicationsNeeded).filter((n) => Number.isFinite(n));
  const replicationsForOrder = finiteNeeds.length > 0 ? Math.max(...finiteNeeds) : null;

  const nameOf = (id: string): string => byId.get(id)?.label ?? id;
  let verdict: string;
  if (strictOrder) {
    verdict = `Порядок различим при R=${run.R}: `
      + tiers.map((t) => nameOf(t.ids[0]!)).join(' → ')
      + `. Порог поднят поправкой на ${m} сравнени${m === 1 ? 'е' : 'й'} (критический множитель ${crit.toFixed(2)}·SE).`;
  } else {
    const ties = tiers.filter((t) => t.ids.length > 1);
    verdict = `РАЗЛИЧИТЬ НЕЛЬЗЯ при R=${run.R}: `
      + ties.map((t) => t.ids.map(nameOf).join(' ≈ ')).join('; ')
      + '. Порядок внутри уровня не выдаётся — интервалы пересекаются'
      + (replicationsForOrder !== null
        ? `. Чтобы различить, нужно ≈${replicationsForOrder} репликаци${replicationsForOrder === 1 ? 'я' : 'й'} на сценарий (мощность ${(power * 100).toFixed(0)}%, поправка на ${m} сравнени${m === 1 ? 'е' : 'й'}).`
        : '. Наблюдённая разница нулевая — различать нечего даже при бесконечном R.');
  }

  return { metric: run.metric, R: run.R, tiers, strictOrder, unresolved, replicationsForOrder, verdict };
}

/* ═══════════════════════ 6. сводка для UI ═══════════════════════ */

export interface ScenarioWarning {
  scenarioId: string;
  text: string;
}

export interface ScenarioReport {
  run: ScenarioSetRun;
  comparison: ScenarioComparison;
  ranking: ScenarioRanking;
  /** предсказание силы CRN для каждой небазовой пары (без дополнительных прогонов) */
  crnSync: Array<{ bId: string; strength: CrnSyncStrength; reason: string; expectedFactorHint: string }>;
  warnings: ScenarioWarning[];
  /** строки таблицы «бок о бок», готовые к отрисовке */
  rows: Array<{
    id: string;
    label: string;
    mean: number;
    /** ± половина одновременного интервала разности с базой; NaN для базы */
    diff: number;
    ciLo: number;
    ciHi: number;
    verdict: PairVerdict;
    lossShare: number;
    replicationsNeeded: number | null;
  }>;
}

/**
 * Полный отчёт по набору. Один вход для UI: сеть → таблица + вердикт.
 *
 * Предупреждения — не украшение: сценарий, который выигрывает по времени, теряя
 * поток, обязан быть помечен, иначе инструмент рекомендует «срезать спрос» как
 * улучшение (тот же класс ошибки, что закрывал BLOCKER B-1 в Ф41).
 */
export function scenarioReport(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  pre?: PrecomputedReps,
): ScenarioReport {
  const run = runScenarioSet(scenarios, cfg, pre);
  const comparison = compareScenarios(run, { ...(cfg.alpha !== undefined ? { alpha: cfg.alpha } : {}), ...(cfg.power !== undefined ? { power: cfg.power } : {}) });
  const ranking = rankScenarios(run, { ...(cfg.alpha !== undefined ? { alpha: cfg.alpha } : {}), ...(cfg.power !== undefined ? { power: cfg.power } : {}) });
  const specById = new Map(scenarios.map((s) => [s.id, s]));
  const baseSpec = specById.get(comparison.baselineId)!;

  const crnSync = comparison.pairwise.map((p) => {
    const v = crnSyncStrength(baseSpec.net, specById.get(p.bId)!.net);
    return { bId: p.bId, strength: v.strength, reason: v.reason, expectedFactorHint: v.expectedFactorHint };
  });

  const baseRun = run.scenarios.find((s) => s.id === comparison.baselineId)!;
  const warnings: ScenarioWarning[] = [];
  if (run.R < 2) {
    warnings.push({
      scenarioId: comparison.baselineId,
      text: 'При R=1 парных разностей нет: SE не оценена. «SE = 0» здесь означает «не измерено», а не «нулевая погрешность».',
    });
  }
  for (const p of comparison.pairwise) {
    const s = run.scenarios.find((x) => x.id === p.bId)!;
    if (p.exact && p.diff !== 0) {
      warnings.push({
        scenarioId: p.bId,
        text: 'разница ТОЧНАЯ: для движка сеть та же (отличаются ставки или то, что движок не считает) — '
          + 'поток одинаков, разница — арифметика денег, а не шум прогона',
      });
    } else if (p.se === 0 && p.diff !== 0 && run.R > 1) {
      warnings.push({
        scenarioId: p.bId,
        text: 'разброс парных разностей вышел ровно в НОЛЬ: при таком R это «шум не измерен», '
          + 'а не «погрешности нет». Вердикт удержан на «различить нельзя» — добавьте репликаций.',
      });
    }
    if (s.lossShare > baseRun.lossShare + 1e-9 && p.verdict === 'better') {
      warnings.push({
        scenarioId: p.bId,
        text: `выигрыш по «${comparison.metricLabel}» получен при БОЛЬШЕЙ доле потерь `
          + `(${(s.lossShare * 100).toFixed(1)}% против ${(baseRun.lossShare * 100).toFixed(1)}% у базы) — `
          + 'часть улучшения куплена непринятым потоком, а не лучшей работой',
      });
    }
    if (crnSync.find((c) => c.bId === p.bId)?.strength === 'weak' && p.verdict === 'indistinguishable') {
      warnings.push({
        scenarioId: p.bId,
        text: 'сравнение структурное: общие случайные числа тут почти не помогают, '
          + 'поэтому «различить нельзя» — это про бюджет репликаций, а не про отсутствие эффекта',
      });
    }
  }

  const rows: ScenarioReport['rows'] = run.scenarios.map((s) => {
    if (s.id === comparison.baselineId) {
      return {
        id: s.id, label: s.label, mean: s.mean, diff: 0, ciLo: 0, ciHi: 0,
        verdict: 'indistinguishable' as PairVerdict, lossShare: s.lossShare, replicationsNeeded: null,
      };
    }
    const p = comparison.pairwise.find((x) => x.bId === s.id);
    if (!p) {
      return {
        id: s.id, label: s.label, mean: s.mean, diff: NaN, ciLo: NaN, ciHi: NaN,
        verdict: 'not-run' as PairVerdict, lossShare: s.lossShare, replicationsNeeded: null,
      };
    }
    return {
      id: s.id, label: s.label, mean: s.mean, diff: p.diff, ciLo: p.ci.lo, ciHi: p.ci.hi,
      verdict: p.verdict, lossShare: s.lossShare, replicationsNeeded: p.replicationsNeeded,
    };
  });

  return { run, comparison, ranking, crnSync, warnings, rows };
}

/* ═══════════════════════ 7. вердикт по КАЖДОЙ метрике ═══════════════════════ */

/**
 * ── Зачем блок ──────────────────────────────────────────────────────────────
 *
 * Всё выше считает ОДНУ метрику, выбранную до прогона. Человек при этом решает
 * не «изменилось ли p95», а «стало ли лучше». А «лучше» разложено минимум по
 * пяти осям, и они спорят: время падает, когда часть потока не приняли; поток
 * растёт, когда очередь набивается. Показать одну ось и назвать это выводом —
 * то же самое, что показать среднее без разброса.
 *
 * Отсюда три обязанности этого блока, и каждая закрывает конкретную ловушку.
 *
 *  1. **Вердикт СЛОВАМИ по каждой метрике.** Не «Δ = −0.07», а «лучше значимо»
 *     либо «различить нельзя при таком числе репликаций». Число само по себе
 *     читается как эффект, потому что рядом с ним нет ничего, что напоминало бы
 *     о шуме.
 *
 *  2. **Поправка на ВСЮ семью, а не на сценарии.** Ловушка называется «хоть
 *     где-то значимо»: при 5 метриках и 3 вариантах сравнений 10, и вероятность
 *     хотя бы одной ложной находки без поправки — 40.1%, а не 5%. Замер на
 *     A/A-наборах (тесты этой фазы) даёт ровно тот порядок: без поправки хотя бы
 *     одна «находка» случается в 25% наборов, с поправкой — в 0%.
 *     ⚠ Важно, ЧТО ИМЕННО поправляется. Порог для метрики поднимает НЕ число
 *     метрик само по себе, а число всех сравнений семьи `(k−1)·M`. Если
 *     поправлять только на сценарии, метрики достаются «бесплатно» — и в UI
 *     возвращается подглядывание: переключай ось, пока не найдёшь значимую.
 *
 *  3. **Сколько репликаций нужно — ВСЕГДА, а не только при отказе.** «Различить
 *     нельзя» без этого числа — не ответ, а пожатие плечами. Плюс обратная
 *     величина, которой не было раньше: MDE — какой эффект вообще различим на
 *     текущем бюджете. Она отвечает на вопрос, который человек задаёт следующим:
 *     «а если я добавлю прогонов, что я увижу?»
 *
 * ── Чего блок НЕ делает ─────────────────────────────────────────────────────
 *
 * Он не сводит пять метрик в один балл. Свёртка требует ЦЕН (сколько стоит
 * секунда ожидания против потерянной заявки), а цен здесь нет — их знает
 * владелец процесса, и подставлять свои значит выдать вкус за расчёт. Поэтому
 * блок доводит до «вот пять вердиктов и вот где они спорят», и на этом честно
 * останавливается. Согласованность метрик измеряется рангом (`spearman`), а не
 * усредняется.
 */

export interface MetricPairVerdict {
  metric: ScenarioMetricId;
  metricLabel: string;
  unit: string;
  /** знаменатель метрики словами — правило «метрика по выжившим запрещена» */
  denominator: string;
  lowerIsBetter: boolean;
  aId: string;
  bId: string;
  label: string;
  baseMean: number;
  variantMean: number;
  /** средняя ПАРНАЯ разность (вариант − база) */
  diff: number;
  se: number;
  pairs: number;
  /** ПОЛУШИРИНА интервала: critAdj·SE. При m=1 и большом R это ровно 2·SE */
  half: number;
  ci: Interval;
  /** разница в долях от базы; NaN — база нулевая или не посчитана */
  relDiff: number;
  tStat: number;
  pValue: number;
  verdict: PairVerdict;
  holmRejects: boolean;
  /**
   * Прошло бы БЕЗ поправки на семью (порог `criticalPlain`). Именно это поле
   * показывает цену ловушки «хоть где-то значимо»: разница между ним и
   * `verdict` — это находки, рождённые числом сравнений, а не физикой.
   */
  significantWithoutMultiplicity: boolean;
  /**
   * Сколько репликаций нужно, чтобы РАЗНИЦУ ТАКОГО РАЗМЕРА увидеть с заданной
   * мощностью при поправленном пороге. Считается ВСЕГДА, в том числе когда уже
   * различили (тогда это число ≤ текущего R и служит проверкой обещания).
   * `Infinity` — наблюдённая разница ровно ноль; NaN — SE не измерена.
   */
  replicationsForEffect: number;
  achievedPower: number;
  /**
   * MDE — минимальная разница, различимая при ТЕКУЩЕМ R и поправленном пороге.
   * NaN, если разброс парных разностей не измерен: это «не измерено», а не ноль.
   */
  mde: number;
  /** MDE в долях от базы; NaN — база нулевая */
  mdeRel: number;
  /** вердикт СЛОВАМИ, готовый к показу */
  text: string;
}

export interface MetricFamilyMultiplicity {
  /** сколько вариантов сравнивается с базой */
  scenariosCompared: number;
  metricsCompared: number;
  /** размер семьи: (k−1)·M */
  comparisons: number;
  alpha: number;
  alphaAdjusted: number;
  /** вероятность хотя бы одной ложной находки БЕЗ поправки при таком размере семьи */
  fwerUncorrected: number;
  criticalPlain: number;
  criticalAdjusted: number;
  thresholdFactor: number;
  replicationFactor: number;
  /** находок с поправкой на всю семью — то, что показывается */
  findings: number;
  /** находок, если бы поправляли ТОЛЬКО на число сценариев (метрики «бесплатно») */
  findingsIfMetricsIgnored: number;
  /** находок вовсе без поправки */
  findingsUncorrected: number;
  /** находок по Holm (мощнее Бонферрони при том же FWER) */
  holmFindings: number;
  note: string;
}

export interface ReplicationBudget {
  /** минимальное R, чтобы получить ХОТЬ ОДИН новый вердикт; null — все различены */
  forAny: number | null;
  forAnyOn: { scenarioId: string; metric: ScenarioMetricId } | null;
  /** R, чтобы различить ВСЕ пары с ненулевой разницей; null — нечего добирать */
  forAll: number | null;
  forAllOn: { scenarioId: string; metric: ScenarioMetricId } | null;
  /** сравнения с нулевой наблюдённой разницей: различать нечего ни при каком R */
  hopeless: Array<{ scenarioId: string; metric: ScenarioMetricId }>;
  /** сравнения, где SE не измерена (R=1 или вырожденный разброс) */
  unmeasured: Array<{ scenarioId: string; metric: ScenarioMetricId }>;
  text: string;
}

export interface MetricAgreementPair {
  a: ScenarioMetricId;
  b: ScenarioMetricId;
  /** ранговая корреляция «кто лучше» между двумя метриками; NaN — не определена */
  rho: number;
}

export interface MetricAgreement {
  /** сколько сценариев вошло в ранжирование */
  scenarios: number;
  pairs: MetricAgreementPair[];
  minRho: number;
  medianRho: number;
  /** пары метрик, которые спорят (ρ < 0): улучшение по одной = ухудшение по другой */
  conflicts: MetricAgreementPair[];
  /** метрики без разброса по сценариям — ранга у них нет, ρ не определена */
  flatMetrics: ScenarioMetricId[];
  /**
   * Метрики, чей порядок НЕ ПОДКРЕПЛЁН ни одним значимым различием: средние
   * различны, но все различия внутри шума. Ранг по ним — жеребьёвка, и корреляция
   * с ним говорит о генераторе случайных чисел, а не о сети. Исключены.
   */
  unsupportedMetrics: ScenarioMetricId[];
  text: string;
}

export interface MultiMetricReport {
  run: ScenarioMultiRun;
  baselineId: string;
  baselineLabel: string;
  R: number;
  alpha: number;
  power: number;
  /** строки «вариант × метрика» */
  verdicts: MetricPairVerdict[];
  multiplicity: MetricFamilyMultiplicity;
  budget: ReplicationBudget;
  agreement: MetricAgreement;
  /** сценарии, которые не гонялись (ошибки валидации) */
  skipped: Array<{ id: string; issues: string[] }>;
  warnings: ScenarioWarning[];
  /** общий вывод словами — первое, что читает человек */
  headline: string;
}

/* ── форматирование чисел: «нет данных» = NaN и ПОДПИСЬ, а не ноль ── */

const nd = 'не измерено';

function num(x: number, d = 4): string {
  return Number.isFinite(x) ? x.toFixed(d) : nd;
}

function signedNum(x: number, d = 4): string {
  return Number.isFinite(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}` : nd;
}

function relPct(x: number, d = 1): string {
  return Number.isFinite(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(d)}%` : nd;
}

function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

/**
 * MDE: минимальная разница, различимая при R репликациях с заданной мощностью.
 *
 * Считается ОБРАЩЕНИЕМ той же функции мощности, которой пользуется остальной
 * модуль (`pairedPower` → `powerMean` из `@ops/analytic`), делением пополам.
 * Своей формулы здесь нет намеренно: вторая формула рядом с первой — это два
 * источника истины, которые однажды разойдутся. Закрытая форма
 * `δ = (z_{1−α/2} + z_power)·σ_d/√R` существует и используется в тестах КАК
 * НЕЗАВИСИМАЯ СВЕРКА — расхождение пинится числом, а не описывается словами.
 *
 * NaN при неизмеренном разбросе: «MDE = 0» означало бы «различим любой эффект»,
 * что ровно наоборот.
 */
export function minimalDetectableEffect(
  sdDiff: number, R: number, alphaAdjusted: number, power: number,
): number {
  if (!(sdDiff > 0) || !(R > 1) || !(power > 0) || !(power < 1)) return NaN;
  let hi = sdDiff / Math.sqrt(R);
  for (let i = 0; i < 80 && pairedPower(hi, sdDiff, R, alphaAdjusted) < power; i++) hi *= 2;
  if (!(pairedPower(hi, sdDiff, R, alphaAdjusted) >= power)) return NaN;
  let lo = 0;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (pairedPower(mid, sdDiff, R, alphaAdjusted) < power) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Вердикт по каждой метрике для каждого варианта против базы.
 *
 * Значимость — тот же двухконъюнктный порог, что и в `compareScenarios`, и оба
 * конъюнкта здесь несут вес (мутация по каждому — в тестах):
 *  • `se > 0` — при CRN парные разности почти детерминированы, и на малом R
 *    выборочный разброс легко выходит ровно в ноль. Тогда полуширина ноль, и
 *    ЛЮБАЯ разница объявлялась бы значимой;
 *  • `|diff| > half` — сам порог, поднятый поправкой на ВСЮ семью.
 *
 * Отличие от `compareScenarios` — размер семьи. Там сравнений `k−1`, потому что
 * метрика зафиксирована ДО прогона; здесь метрик `M`, все показываются
 * одновременно, значит семья `(k−1)·M`. Взять `k−1` тут — это и есть ловушка
 * «хоть где-то значимо», только спрятанная в код.
 */
export function compareAllMetrics(
  multi: ScenarioMultiRun,
  opts: { alpha?: number; power?: number } = {},
): MultiMetricReport {
  const alpha = opts.alpha ?? DEFAULT_ALPHA;
  const power = opts.power ?? DEFAULT_POWER;
  if (multi.baselineId === null) throw new Error('compareAllMetrics: нет ни одного пригодного сценария');
  const baselineId = multi.baselineId;
  const R = multi.R;

  const anyRun = multi.byMetric.leadMean;
  const ok = anyRun.scenarios.filter((s) => s.issues.length === 0);
  const others = ok.filter((s) => s.id !== baselineId);
  const kMinusOne = Math.max(1, others.length);
  const M = SCENARIO_METRICS.length;
  const comparisons = Math.max(1, kMinusOne * M);

  const alphaAdjusted = bonferroniAlpha(comparisons, alpha);
  const critPlain = criticalMultiplier(alpha, R);
  const critAdj = criticalMultiplier(alphaAdjusted, R);
  /** порог, если бы поправляли только на сценарии — метрики «бесплатно» */
  const critScenariosOnly = criticalMultiplier(bonferroniAlpha(kMinusOne, alpha), R);

  const verdicts: MetricPairVerdict[] = [];
  const pValues: number[] = [];

  for (const def of SCENARIO_METRICS) {
    const run = multi.byMetric[def.id];
    const base = run.scenarios.find((s) => s.id === baselineId)!;
    for (const s of run.scenarios) {
      if (s.id === baselineId || s.issues.length > 0) continue;
      const { gain, se, pairs } = pairedGain(s.perRep, base.perRep);
      const sdDiff = se * Math.sqrt(pairs);
      const t = se > 0 ? gain / se : NaN;
      const df = pairs - 1;
      const p = Number.isFinite(t) && df > 0 ? 2 * (1 - tCdf(Math.abs(t), df)) : NaN;
      const half = critAdj * se;
      const significant = se > 0 && Math.abs(gain) > half;
      const improves = def.lowerIsBetter ? gain < 0 : gain > 0;
      const verdict: PairVerdict = significant ? (improves ? 'better' : 'worse') : 'indistinguishable';
      const relDiff = Number.isFinite(base.mean) && base.mean !== 0 ? gain / Math.abs(base.mean) : NaN;
      const mde = minimalDetectableEffect(sdDiff, R, alphaAdjusted, power);
      const mdeRel = Number.isFinite(base.mean) && base.mean !== 0 ? mde / Math.abs(base.mean) : NaN;
      /**
       * Два вырожденных случая РАЗНЫЕ, и путать их нельзя:
       *  • `gain === 0` — разница ровно ноль на каждой репликации. Различать
       *    нечего ни при каком R → Infinity.
       *  • `se === 0` при ненулевой разнице — разброс НЕ ИЗМЕРЕН. Здесь нельзя
       *    звать `pairedReplicationsNeeded`: при σ_d = 0 она вернёт 1, то есть
       *    «хватит одной репликации», что ровно противоположно правде → NaN.
       */
      const needed = gain === 0
        ? Infinity
        : se > 0 ? pairedReplicationsNeeded(gain, sdDiff, alphaAdjusted, power) : NaN;

      verdicts.push({
        metric: def.id,
        metricLabel: def.label,
        unit: def.unit,
        denominator: def.denominator,
        lowerIsBetter: def.lowerIsBetter,
        aId: baselineId,
        bId: s.id,
        label: s.label,
        baseMean: base.mean,
        variantMean: s.mean,
        diff: gain,
        se,
        pairs,
        half,
        ci: { lo: gain - half, hi: gain + half },
        relDiff,
        tStat: Number.isFinite(t) ? Math.abs(t) : NaN,
        pValue: p,
        verdict,
        holmRejects: false, // проставляется ниже: Holm смотрит на ВСЮ семью сразу
        significantWithoutMultiplicity: se > 0 && Math.abs(gain) > critPlain * se,
        replicationsForEffect: needed,
        achievedPower: se > 0 ? pairedPower(gain, sdDiff, R, alphaAdjusted) : NaN,
        mde,
        mdeRel,
        text: '',
      });
      pValues.push(Number.isFinite(p) ? p : 1);
    }
  }

  const holm = holmReject(pValues, alpha);
  verdicts.forEach((v, i) => { v.holmRejects = holm[i] ?? false; });

  /* ── тексты вердиктов: словами, с размером, интервалом и бюджетом ── */
  for (const v of verdicts) {
    const size = `Δ = ${signedNum(v.diff)} ± ${num(v.half)} ${v.unit}`
      + (Number.isFinite(v.relDiff) ? ` (${relPct(v.relDiff)} от базы ${num(v.baseMean)})` : ' (доля от базы не определена: база = 0)');
    const denom = `знаменатель: ${v.denominator}`;
    if (v.diff === 0 && v.se === 0) {
      /**
       * Разница ровно ноль на КАЖДОЙ репликации. На общих случайных числах это
       * не «мало данных», а совпадение по построению: метрика на изменение не
       * отреагировала вовсе. Смешивать это с «разброс не измерен» нельзя —
       * лечится оно разными вещами (первое не лечится репликациями совсем).
       */
      v.text = `${v.metricLabel}: РАЗНИЦЫ НЕТ — Δ ровно ноль на каждой из ${R} ${plural(R, 'репликации', 'репликаций', 'репликаций')}. `
        + 'На общих случайных числах это означает, что метрика на изменение не отреагировала, '
        + `а не что данных мало: добавление репликаций тут ничего не даст. ${denom}.`;
      continue;
    }
    if (v.se === 0 || !Number.isFinite(v.se)) {
      v.text = `${v.metricLabel}: РАЗЛИЧИТЬ НЕЛЬЗЯ — разброс парных разностей НЕ ИЗМЕРЕН `
        + `(SE = ${Number.isFinite(v.se) ? '0' : 'NaN'} при R=${R}). Это «не измерено», а не «нулевая погрешность»: `
        + `${size}, но полуширина интервала неизвестна. Добавьте репликаций. ${denom}.`;
      continue;
    }
    if (v.verdict === 'indistinguishable') {
      v.text = `${v.metricLabel}: РАЗЛИЧИТЬ НЕЛЬЗЯ при R=${R}. ${size} — интервал накрывает ноль `
        + `(порог ${critAdj.toFixed(3)}·SE, поправка на ${comparisons} ${plural(comparisons, 'сравнение', 'сравнения', 'сравнений')}). `
        + (v.replicationsForEffect === Infinity
          ? 'Наблюдённая разница ровно ноль — различать нечего ни при каком R. '
          : `Чтобы увидеть эффект такого размера с мощностью ${(power * 100).toFixed(0)}%, нужно ≈${v.replicationsForEffect} `
            + `${plural(v.replicationsForEffect, 'репликация', 'репликации', 'репликаций')} `
            + `(сейчас ${R}, достигнутая мощность ${(v.achievedPower * 100).toFixed(0)}%). `)
        + `При нынешних ${R} различим эффект от ${num(v.mde)} ${v.unit}`
        + (Number.isFinite(v.mdeRel) ? ` (${relPct(v.mdeRel)} базы)` : '')
        + ` и больше. ${denom}.`;
      continue;
    }
    const dir = v.verdict === 'better' ? 'ЛУЧШЕ ЗНАЧИМО' : 'ХУЖЕ ЗНАЧИМО';
    v.text = `${v.metricLabel}: ${dir}. ${size} — интервал ноль не накрывает `
      + `(порог ${critAdj.toFixed(3)}·SE, поправка на ${comparisons} ${plural(comparisons, 'сравнение', 'сравнения', 'сравнений')}). `
      + `Эффект такого размера различим уже при R≈${v.replicationsForEffect}, прогнано ${R}. ${denom}.`;
  }

  /* ── цена множественности ── */
  const findings = verdicts.filter((v) => v.verdict !== 'indistinguishable').length;
  const findingsUncorrected = verdicts.filter((v) => v.significantWithoutMultiplicity).length;
  const findingsIfMetricsIgnored = verdicts.filter(
    (v) => v.se > 0 && Math.abs(v.diff) > critScenariosOnly * v.se,
  ).length;
  const holmFindings = verdicts.filter((v) => v.holmRejects).length;
  const fwer = familywiseErrorRate(comparisons, alpha);

  const multiplicity: MetricFamilyMultiplicity = {
    scenariosCompared: kMinusOne,
    metricsCompared: M,
    comparisons,
    alpha,
    alphaAdjusted,
    fwerUncorrected: fwer,
    criticalPlain: critPlain,
    criticalAdjusted: critAdj,
    thresholdFactor: critAdj / critPlain,
    replicationFactor: (critAdj / critPlain) ** 2,
    findings,
    findingsIfMetricsIgnored,
    findingsUncorrected,
    holmFindings,
    note:
      `Семья сравнений: ${kMinusOne} ${plural(kMinusOne, 'вариант', 'варианта', 'вариантов')} × ${M} метрик = ${comparisons}. `
      + `Порог поднят с ${critPlain.toFixed(3)}·SE до ${critAdj.toFixed(3)}·SE (×${(critAdj / critPlain).toFixed(3)}), `
      + `то есть на тот же вывод нужно в ${((critAdj / critPlain) ** 2).toFixed(2)} раза больше репликаций. `
      + `Цена честная: без поправки вероятность хотя бы одной ложной находки была бы ${(fwer * 100).toFixed(1)}%, а не ${(alpha * 100).toFixed(0)}%. `
      + `Находок: с поправкой на семью ${findings}, с поправкой только на сценарии ${findingsIfMetricsIgnored}, без поправки ${findingsUncorrected}.`,
  };

  /* ── бюджет репликаций ── */
  const undecided = verdicts.filter((v) => v.verdict === 'indistinguishable');
  const finiteNeeds = undecided.filter((v) => Number.isFinite(v.replicationsForEffect));
  const hopeless = undecided.filter((v) => v.replicationsForEffect === Infinity)
    .map((v) => ({ scenarioId: v.bId, metric: v.metric }));
  const unmeasured = undecided.filter((v) => !Number.isFinite(v.replicationsForEffect) && v.replicationsForEffect !== Infinity)
    .map((v) => ({ scenarioId: v.bId, metric: v.metric }));
  const sortedNeeds = [...finiteNeeds].sort((a, b) => a.replicationsForEffect - b.replicationsForEffect);
  const lo = sortedNeeds[0] ?? null;
  const hi = sortedNeeds[sortedNeeds.length - 1] ?? null;

  const budget: ReplicationBudget = {
    forAny: lo ? lo.replicationsForEffect : null,
    forAnyOn: lo ? { scenarioId: lo.bId, metric: lo.metric } : null,
    forAll: hi ? hi.replicationsForEffect : null,
    forAllOn: hi ? { scenarioId: hi.bId, metric: hi.metric } : null,
    hopeless,
    unmeasured,
    text: lo && hi
      ? `Неразличённых сравнений ${undecided.length}. Ближайшее к порогу — «${lo.label}» по метрике «${lo.metricLabel}»: `
        + `нужно ≈${lo.replicationsForEffect} ${plural(lo.replicationsForEffect, 'репликация', 'репликации', 'репликаций')} вместо ${R}. `
        + `Чтобы закрыть ВСЕ неразличённые сравнения с ненулевой разницей, нужно ≈${hi.replicationsForEffect} `
        + `(упирается в «${hi.label}» по «${hi.metricLabel}»).`
        + (hopeless.length > 0 ? ` Ещё ${hopeless.length} с разницей ровно ноль — там различать нечего.` : '')
        + (unmeasured.length > 0 ? ` И ${unmeasured.length} с неизмеренным разбросом (SE не оценена).` : '')
      : undecided.length === 0
        ? 'Все сравнения различены при текущем R — добирать репликации не нужно.'
        : `Неразличённых сравнений ${undecided.length}, но ни по одному нельзя назвать бюджет: `
          + `${hopeless.length} с разницей ровно ноль, ${unmeasured.length} с неизмеренным разбросом.`,
  };

  /* ── согласованность метрик ── */
  /**
   * Метрика, по которой НИ ОДНО различие не прошло порог, в ранговое сравнение
   * не идёт: её порядок задан шумом, и «корреляция с ним» измеряла бы генератор
   * случайных чисел. Ровно тот же класс ошибки, что «лучший из шести».
   */
  const unsupported = SCENARIO_METRICS
    .filter((d) => !verdicts.some((v) => v.metric === d.id && v.verdict !== 'indistinguishable'))
    .map((d) => d.id);
  const agreement = metricAgreement(multi, unsupported);

  /* ── предупреждения ── */
  const warnings: ScenarioWarning[] = [];
  const lossBase = anyRun.scenarios.find((s) => s.id === baselineId)!.lossShare;
  for (const s of others) {
    const mine = verdicts.filter((v) => v.bId === s.id);
    const better = mine.filter((v) => v.verdict === 'better').map((v) => v.metricLabel);
    const worse = mine.filter((v) => v.verdict === 'worse').map((v) => v.metricLabel);
    if (better.length > 0 && worse.length > 0) {
      warnings.push({
        scenarioId: s.id,
        text: `«${s.label}» — это РАЗМЕН, а не улучшение: значимо лучше по «${better.join('», «')}» `
          + `и значимо хуже по «${worse.join('», «')}». Свести это в один балл нельзя без цен — их знает владелец процесса.`,
      });
    }
    if (s.lossShare > lossBase + 1e-9 && better.length > 0) {
      warnings.push({
        scenarioId: s.id,
        text: `«${s.label}» выигрывает при БОЛЬШЕЙ доле потерь (${(s.lossShare * 100).toFixed(1)}% против `
          + `${(lossBase * 100).toFixed(1)}% у базы) — часть улучшения куплена непринятым потоком.`,
      });
    }
  }
  if (R < 2) {
    warnings.push({
      scenarioId: baselineId,
      text: `При R=${R} парных разностей нет: SE не оценена ни по одной метрике. `
        + '«SE = 0» здесь означает «не измерено», а не «нулевая погрешность».',
    });
  }
  if (findingsUncorrected > findings) {
    warnings.push({
      scenarioId: baselineId,
      text: `Ловушка «хоть где-то значимо»: без поправки на семью «значимыми» выглядели бы `
        + `${findingsUncorrected} ${plural(findingsUncorrected, 'сравнение', 'сравнения', 'сравнений')} вместо ${findings}. `
        + `При ${comparisons} сравнениях хотя бы одна ложная находка случается в ${(fwer * 100).toFixed(1)}% наборов.`,
    });
  }
  if (agreement.conflicts.length > 0) {
    warnings.push({
      scenarioId: baselineId,
      text: `Метрики ранжируют сценарии ПРОТИВОПОЛОЖНО в ${agreement.conflicts.length} `
        + `${plural(agreement.conflicts.length, 'паре', 'парах', 'парах')}: `
        + agreement.conflicts
          .map((c) => `«${scenarioMetric(c.a).label}» ↔ «${scenarioMetric(c.b).label}» (ρ = ${c.rho.toFixed(2)})`)
          .join('; ')
        + '. Что лучше по одной оси, то хуже по другой — общего «лучше» здесь нет, выбор требует цен.',
    });
  }

  /* ── заголовок ── */
  const headline = findings > 0
    ? `Значимо: ${findings} из ${comparisons} ${plural(comparisons, 'сравнения', 'сравнений', 'сравнений')} «вариант × метрика» `
      + `(порог ${critAdj.toFixed(3)}·SE с поправкой на семью). `
      + (findingsUncorrected > findings
        ? `Без поправки их было бы ${findingsUncorrected} — разница и есть цена ловушки «хоть где-то значимо».`
        : 'Поправка ничего не отобрала: находки прошли бы и без неё.')
    : `Ни одно из ${comparisons} ${plural(comparisons, 'сравнения', 'сравнений', 'сравнений')} «вариант × метрика» не прошло порог `
      + `${critAdj.toFixed(3)}·SE: РАЗЛИЧИТЬ НЕЛЬЗЯ при R=${R}. `
      + (budget.forAny !== null
        ? `Ближайший ответ стоит ≈${budget.forAny} ${plural(budget.forAny, 'репликации', 'репликаций', 'репликаций')}.`
        : 'Наблюдённые разницы нулевые либо разброс не измерен — добавлять репликации бессмысленно, пока не изменится сеть.')
      + (findingsUncorrected > 0
        ? ` Без поправки на семью «значимыми» выглядели бы ${findingsUncorrected} — это и есть шум, принятый за эффект.`
        : '');

  const baseLabel = anyRun.scenarios.find((s) => s.id === baselineId)!.label;
  return {
    run: multi,
    baselineId,
    baselineLabel: baseLabel,
    R,
    alpha,
    power,
    verdicts,
    multiplicity,
    budget,
    agreement,
    skipped: anyRun.scenarios.filter((s) => s.issues.length > 0).map((s) => ({ id: s.id, issues: s.issues })),
    warnings,
    headline,
  };
}

/**
 * Согласованность метрик: ранговая корреляция «кто лучше» между парами метрик.
 *
 * Здесь наконец используется `spearman` из `@ops/analytic/stats`. Почему ранг, а
 * не Пирсон: метрики в РАЗНЫХ единицах (секунды, заявки, доли), и линейная
 * корреляция между ними — величина без смысла. Вопрос стоит «одинаково ли они
 * упорядочивают сценарии», а это ровно ранговая постановка.
 *
 * Две честные границы, обе выдают NaN с подписью, а не число:
 *  • сценариев меньше трёх — ρ на двух точках всегда ровно ±1 независимо от
 *    данных; «полное согласие» тут было бы артефактом длины, а не выводом;
 *  • метрика без разброса по сценариям (например, потерь нигде нет) ранга не
 *    имеет. `spearman` в этом месте возвращает 0 — «нет связи», — что читается
 *    как «метрики спорят». Поэтому такие метрики отсекаются ДО вызова и
 *    называются в `flatMetrics`.
 */
export function metricAgreement(
  multi: ScenarioMultiRun,
  unsupported: readonly ScenarioMetricId[] = [],
): MetricAgreement {
  const anyRun = multi.byMetric.leadMean;
  const okIds = anyRun.scenarios.filter((s) => s.issues.length === 0 && s.perRep.length > 0).map((s) => s.id);
  const n = okIds.length;

  /** «выше — лучше» для всех метрик: время инвертируется, поток нет */
  const goodness = new Map<ScenarioMetricId, number[]>();
  const flat: ScenarioMetricId[] = [];
  const skipped: ScenarioMetricId[] = [];
  for (const def of SCENARIO_METRICS) {
    const run = multi.byMetric[def.id];
    const xs = okIds.map((id) => {
      const s = run.scenarios.find((x) => x.id === id)!;
      return def.lowerIsBetter ? -s.mean : s.mean;
    });
    if (xs.every((x) => x === xs[0])) flat.push(def.id);
    else if (unsupported.includes(def.id)) skipped.push(def.id);
    else goodness.set(def.id, xs);
  }

  if (n < 3) {
    return {
      scenarios: n,
      pairs: [],
      minRho: NaN,
      medianRho: NaN,
      conflicts: [],
      flatMetrics: flat,
      unsupportedMetrics: skipped,
      text: `Согласованность метрик НЕ ОПРЕДЕЛЕНА: сценариев ${n}, нужно ≥3. `
        + 'На двух точках ранговая корреляция всегда ровно ±1 — это свойство длины, а не данных, '
        + 'поэтому здесь NaN, а не «полное согласие».',
    };
  }

  const ids = [...goodness.keys()];
  const pairs: MetricAgreementPair[] = [];
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      pairs.push({ a: ids[i]!, b: ids[j]!, rho: spearman(goodness.get(ids[i]!)!, goodness.get(ids[j]!)!) });
    }
  }
  const rhos = pairs.map((p) => p.rho).filter((r) => Number.isFinite(r)).sort((a, b) => a - b);
  const minRho = rhos.length > 0 ? rhos[0]! : NaN;
  const medianRho = rhos.length === 0
    ? NaN
    : rhos.length % 2 === 1
      ? rhos[(rhos.length - 1) / 2]!
      : (rhos[rhos.length / 2 - 1]! + rhos[rhos.length / 2]!) / 2;
  const conflicts = pairs.filter((p) => p.rho < 0);

  const flatNote = flat.length > 0
    ? ` Метрик без разброса по сценариям: ${flat.length} (${flat.map((f) => scenarioMetric(f).label).join(', ')}) — ранга у них нет, из сравнения исключены.`
    : '';
  const skipNote = skipped.length > 0
    ? ` Исключены как неподкреплённые: ${skipped.map((f) => scenarioMetric(f).label).join(', ')} — по ним ни одно различие не прошло порог, ранг был бы жеребьёвкой.`
    : '';
  const text = pairs.length === 0
    ? `Согласованность метрик НЕ ОПРЕДЕЛЕНА: метрик с подкреплённым порядком меньше двух.${flatNote}${skipNote}`
    : conflicts.length > 0
      ? `Метрики СПОРЯТ: ${conflicts.length} ${plural(conflicts.length, 'пара', 'пары', 'пар')} с отрицательной ранговой корреляцией `
        + `(медиана ρ = ${medianRho.toFixed(2)}, минимум ${minRho.toFixed(2)}). Единого «лучше» нет — выбор требует цен.${flatNote}${skipNote}`
      : `Метрики согласны: медиана ранговой корреляции ρ = ${medianRho.toFixed(2)}, минимум ${minRho.toFixed(2)} `
        + `по ${pairs.length} ${plural(pairs.length, 'паре', 'парам', 'парам')} метрик на ${n} сценариях.${flatNote}${skipNote}`;

  return { scenarios: n, pairs, minRho, medianRho, conflicts, flatMetrics: flat, unsupportedMetrics: skipped, text };
}

/** Один вход для UI: набор + настройки → вердикт по каждой метрике. */
export function multiMetricReport(
  scenarios: readonly ScenarioSpec[],
  cfg: ScenarioRunCfg,
  pre?: PrecomputedReps,
): MultiMetricReport {
  return compareAllMetrics(runScenarioSetAllMetrics(scenarios, cfg, pre), {
    ...(cfg.alpha !== undefined ? { alpha: cfg.alpha } : {}),
    ...(cfg.power !== undefined ? { power: cfg.power } : {}),
  });
}
