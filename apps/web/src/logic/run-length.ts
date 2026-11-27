/**
 * Ф51-Б2 (стыковка с движком) — «сколько греть и сколько гнать» перестаёт быть
 * вопросом на глаз.
 *
 * ── Что делает ───────────────────────────────────────────────────────────────
 *
 * 1. `diagnoseWarmup` — ПИЛОТНЫЙ прогон БЕЗ прогрева (warmup = 0) с телеметрией,
 *    два независимых метода усечения (MSER-5 и Уэлч) по ансамблю репликаций и
 *    ВЕРДИКТ СЛОВАМИ: хватает ли того прогрева, что человек ввёл руками, и во
 *    сколько раз он мал.
 * 2. `sequentialRunLength` — репликации гонятся по одной, пока полуширина
 *    доверительного интервала не станет меньше заданной точности; при недостижимой
 *    точности — ОТКАЗ с числом нужных репликаций, а не молчаливое среднее.
 * 3. `batchMeansRunLength` — интервал для ОДНОГО длинного прогона: там, где
 *    репликаций нет, наивная s/√n врёт, потому что наблюдения автокоррелированы.
 *
 * ── Почему пилот считает по ВРЕМЕННО́МУ СРЕДНЕМУ, а не по завершённым заявкам ──
 *
 * 🔴 Знаменатель назван вслух: наблюдаемая — СРЕДНЕЕ ЧИСЛО В СИСТЕМЕ за бакет
 * (`qLen + busy`, интеграл по времени / длительность бакета). Это НЕ метрика «по
 * дошедшим». Разница принципиальна и в этом проекте ловилась трижды (Ф20, Ф29,
 * Ф23): p95 по завершённым делает теряющую заявки конфигурацию «быстрее», потому
 * что застрявшие в неё просто не попадают. У временно́го среднего такой дыры нет:
 * заявка, которая стоит в очереди и не уйдёт до конца окна, всё это время в
 * интеграле сидит.
 *
 * Побочная выгода: на пилоте с warmup = 0 при ρ→1 завершений в начале окна ПОЧТИ
 * НЕТ вовсе — ряд «среднего времени прохода по завершённым» там был бы пуст или
 * состоял из нескольких коротких заявок, и любая диагностика по нему врала бы.
 *
 * ── Литтл на конечном окне при ρ→1 РВЁТСЯ, и мы это печатаем ─────────────────
 *
 * L = λW верен для ДРЕНИРОВАННОЙ стационарной системы. На конечном окне при ρ→1
 * часть заявок к горизонту ещё внутри: они входят в L (время-среднее считает всех)
 * и НЕ входят в W (среднее по завершённым). Расхождение — не баг движка, а
 * признак того, что окно коротко. `checkLittle` считает его числом и говорит об
 * этом словами вместо того, чтобы молча показать два несогласованных числа.
 */
import { simulate, type NetworkCfg, type RunResult, type SeriesPoint } from '@ops/core';
import {
  mser, welchTruncation, batchMeans, sequentialMean, warmupAdvice,
  type MserResult, type WelchTruncationResult, type BatchMeansResult,
  type SequentialResult, type WarmupAdvice, type SteadyVerdict,
} from '@ops/analytic';
import { toNetworkCfg, validateSandbox, type SandboxNet } from './sandbox.js';

/* ═══════════════════════ 0. параметры пилота ═══════════════════════ */

/**
 * Точек ряда в пилоте. 400 — компромисс, названный числом: MSER-5 требует
 * минимум 10 БАТЧЕЙ (= 50 точек), Уэлч со стандартным полуокном m/10 требует
 * ≥ 4w+4; 400 даёт 80 батчей и полуокно 40 — запас по обоим методам примерно 8×.
 * Больше точек не нужно: разрешение по времени всё равно ограничено бакетом.
 */
export const PILOT_POINTS = 400;

/** Репликаций в пилоте по умолчанию: ансамбль Уэлча на 1 репликации — не ансамбль. */
export const PILOT_R = 8;

/**
 * Допуск на расхождение L и λW. 10 % — названный порог: у движка на дренированной
 * сети при ρ=0.5 расхождение единицы процентов (замер `run-length.test.ts`),
 * а на ρ=0.95 с warmup=0 оно кратно больше — ровно то, о чём надо предупредить.
 */
export const LITTLE_TOLERANCE = 0.10;

/**
 * Доля пилотного горизонта, выше которой рекомендация — это УЖЕ НЕ ОЦЕНКА, а
 * верхняя граница: методы усечения ищут плато во второй половине ряда, и если
 * разгон занял четверть окна, «плато» построено на остатке и само шумит.
 */
export const PILOT_WARMUP_SHARE_WARN = 0.25;

export type PilotObservable = 'inSystem' | 'queue';

export interface RunLengthCfg {
  seed: number;
  /** репликаций в ПИЛОТЕ (не в итоговом прогоне); дефолт `PILOT_R` */
  R?: number;
  /** горизонт пилота. Пилот всегда идёт от НУЛЯ: разгон и есть предмет замера */
  horizon: number;
  /** прогрев, который сейчас стоит у человека — с ним и сравниваем */
  configuredWarmup: number;
  /** точек ряда; дефолт `PILOT_POINTS` */
  points?: number;
  /** что наблюдаем; дефолт `'inSystem'` */
  observable?: PilotObservable;
  maxVisits?: number;
}

/* ═══════════════════════ 1. ряд из телеметрии ═══════════════════════ */

/**
 * Свернуть точки телеметрии (станция × бакет) в ОДИН ряд по времени.
 *
 * `qLen` и `busy` — уже средние за бакет (интеграл/длительность, см. `sim.ts`),
 * поэтому сумма по станциям даёт среднее число в СИСТЕМЕ за бакет. Складывать
 * их корректно ровно потому, что оба — времени-средние на одном и том же бакете.
 */
export function seriesToObservable(
  series: readonly SeriesPoint[],
  observable: PilotObservable,
): { t: number[]; y: number[] } {
  const byT = new Map<number, number>();
  for (const p of series) {
    const v = observable === 'queue' ? p.qLen : p.qLen + p.busy;
    byT.set(p.t, (byT.get(p.t) ?? 0) + v);
  }
  const ts = [...byT.keys()].sort((a, b) => a - b);
  return { t: ts, y: ts.map((t) => byT.get(t)!) };
}

/* ═══════════════════════ 2. закон Литтла на конечном окне ═══════════════════════ */

export interface LittleCheck {
  /** L — время-среднее числа в системе. Знаменатель: ВРЕМЯ, считает и стоящих */
  L: number;
  /** λ·W, где W — среднее по ЗАВЕРШЁННЫМ. Знаменатель: дошедшие */
  lambdaW: number;
  /** (λW − L)/L */
  gap: number;
  holds: boolean;
  /** завершений за окно (это и есть знаменатель W) */
  completed: number;
  /** вошло за окно */
  arrived: number;
  text: string;
}

/**
 * Сверить L и λW и СКАЗАТЬ, если они разошлись.
 *
 * ⚠ Два числа считаются по РАЗНЫМ знаменателям, и это не придирка: L — по
 * времени (все, включая тех, кто ещё внутри), W — по завершённым. Пока система
 * дренируется, они совпадают. При ρ→1 на конечном окне — нет, и разрыв растёт с
 * загрузкой. Показывать оба числа рядом без этой подписи значит предлагать
 * человеку выбрать «то, которое нравится».
 */
export function checkLittle(r: RunResult): LittleCheck {
  const L = r.Lsystem;
  const lambdaW = r.throughput * r.leadMean;
  const gap = L > 0 ? (lambdaW - L) / L : NaN;
  const holds = Number.isFinite(gap) && Math.abs(gap) <= LITTLE_TOLERANCE;
  const text = holds
    ? `Литтл сходится: L=${L.toFixed(2)} против λ·W=${lambdaW.toFixed(2)} (расхождение ` +
      `${(gap * 100).toFixed(1)} % при допуске ${(LITTLE_TOLERANCE * 100).toFixed(0)} %). ` +
      'Система дренируется — окно достаточно длинное.'
    : `⚠ ЛИТТЛ НЕ СХОДИТСЯ: L=${L.toFixed(2)}, λ·W=${lambdaW.toFixed(2)}, расхождение ` +
      `${(gap * 100).toFixed(1)} % при допуске ${(LITTLE_TOLERANCE * 100).toFixed(0)} %. ` +
      'Это не ошибка движка: L считается ПО ВРЕМЕНИ (включая тех, кто ещё внутри), ' +
      `а W — ПО ЗАВЕРШЁННЫМ (${r.departures} из ${r.arrivals} вошедших). Пока система не ` +
      'дренирована, самые долгие заявки в W не попали, и W занижен. L=λW верен только ' +
      'для дренированной стационарной системы; на конечном окне при ρ→1 он рвётся.';
  return { L, lambdaW, gap, holds, completed: r.departures, arrived: r.arrivals, text };
}

/* ═══════════════════════ 3. диагностика прогрева ═══════════════════════ */

export interface WarmupDiagnosis {
  /** что наблюдали, со знаменателем */
  observable: string;
  /** длина бакета телеметрии */
  bucket: number;
  /** точек в ряду каждой репликации */
  points: number;
  /** репликаций в пилоте */
  R: number;
  horizon: number;
  /** MSER-5 по ансамблевому среднему */
  mser: MserResult;
  /** процедура Уэлча по тем же репликациям */
  welch: WelchTruncationResult;
  /** усечение по MSER, переведённое во ВРЕМЯ */
  mserTime: number;
  /** усечение по Уэлчу во времени */
  welchTime: number;
  /** два метода дали ответ одного порядка (в пределах 4×) */
  agree: boolean;
  /** рекомендация = БОЛЬШИЙ из двух (консервативно) */
  recommendedWarmup: number;
  advice: WarmupAdvice;
  /** сводный вердикт: худший из двух методов */
  verdict: SteadyVerdict;
  /** проверка Литтла на пилоте (окно [recommendedWarmup, horizon]) */
  little: LittleCheck | null;
  /** непустая строка = диагностика не проводилась, и вот почему */
  refusal?: string;
  /** готовые строки для экрана */
  lines: string[];
}

/** Худший из двух вердиктов: «не вышла» перебивает всё, «мало данных» — следом. */
function worstVerdict(a: SteadyVerdict, b: SteadyVerdict): SteadyVerdict {
  const rank: Record<SteadyVerdict, number> = {
    'not-reached': 3,
    'too-short': 2,
    'warmup-found': 1,
    'steady-from-start': 0,
  };
  return rank[a] >= rank[b] ? a : b;
}

function emptyDiagnosis(cfg: RunLengthCfg, refusal: string): WarmupDiagnosis {
  const zeroMser = mser([]);
  const zeroWelch = welchTruncation([]);
  return {
    observable: '—',
    bucket: NaN,
    points: 0,
    R: cfg.R ?? PILOT_R,
    horizon: cfg.horizon,
    mser: zeroMser,
    welch: zeroWelch,
    mserTime: NaN,
    welchTime: NaN,
    agree: false,
    recommendedWarmup: NaN,
    advice: warmupAdvice(NaN, cfg.configuredWarmup, 'too-short'),
    verdict: 'too-short',
    little: null,
    refusal,
    lines: [`⛔ ${refusal}`],
  };
}

/**
 * Пилотный прогон и диагностика выхода на режим.
 *
 * Пилот идёт с warmup = 0 СПЕЦИАЛЬНО: разгон — это и есть то, что мы меряем, и
 * отрезать его до замера значит замерить пустоту. Итоговый прогон человек потом
 * запускает уже с рекомендованным прогревом.
 *
 * Рекомендация берётся как БОЛЬШИЙ из двух ответов. Это осознанно консервативно:
 * недорезанный разгон даёт СМЕЩЕНИЕ (систематическую ошибку, которую не лечат
 * репликации), перерезанный — лишь потерю данных (шум, который репликации лечат).
 * Цена ошибок несимметрична, поэтому и правило несимметрично.
 */
export function diagnoseWarmup(net: NetworkCfg, cfg: RunLengthCfg): WarmupDiagnosis {
  const R = Math.max(1, Math.floor(cfg.R ?? PILOT_R));
  const points = Math.max(4, Math.floor(cfg.points ?? PILOT_POINTS));
  const observable = cfg.observable ?? 'inSystem';
  if (!(cfg.horizon > 0) || !Number.isFinite(cfg.horizon)) {
    return emptyDiagnosis(cfg, `горизонт пилота ${cfg.horizon} — нужно конечное число > 0`);
  }
  const bucket = cfg.horizon / points;

  const reps: number[][] = [];
  const runs: RunResult[] = [];
  for (let r = 0; r < R; r++) {
    let res: RunResult;
    try {
      res = simulate(net, {
        seed: cfg.seed,
        replication: r,
        warmup: 0,
        horizon: cfg.horizon,
        telemetry: { bucket },
        ...(cfg.maxVisits !== undefined ? { maxVisits: cfg.maxVisits } : {}),
      });
    } catch (e) {
      return emptyDiagnosis(cfg, `пилотный прогон не запустился: ${(e as Error).message}`);
    }
    runs.push(res);
    reps.push(seriesToObservable(res.series ?? [], observable).y);
  }

  const ensemble = reps.length > 0 ? reps : [[]];
  const avg: number[] = [];
  {
    let m = Infinity;
    for (const s of ensemble) m = Math.min(m, s.length);
    if (Number.isFinite(m)) {
      for (let i = 0; i < m; i++) {
        let s = 0;
        for (const e of ensemble) s += e[i]!;
        avg.push(s / ensemble.length);
      }
    }
  }

  const mRes = mser(avg);
  const wRes = welchTruncation(reps);
  const mserTime = mRes.truncateAt * bucket;
  const welchTime = wRes.truncateAt * bucket;
  const verdict = worstVerdict(mRes.verdict, wRes.verdict);
  const lo = Math.min(mserTime, welchTime);
  const hi = Math.max(mserTime, welchTime);
  // «согласны» = либо в пределах 4× друг от друга, либо ОБА в пределах разрешения
  // ряда (10 бакетов): при нулевом MSER отношение бесконечно, а ответы «0» и
  // «две точки бакета» — это один и тот же ответ «разгона нет»
  const agree = hi <= Math.max(4 * lo, 10 * bucket);
  const recommendedWarmup = verdict === 'not-reached' ? cfg.horizon : hi;
  const advice = warmupAdvice(recommendedWarmup, cfg.configuredWarmup, verdict);

  // Литтл считаем на ЧЕСТНОМ окне — уже с рекомендованным прогревом
  let little: LittleCheck | null = null;
  if (verdict !== 'not-reached' && recommendedWarmup < cfg.horizon) {
    try {
      little = checkLittle(
        simulate(net, {
          seed: cfg.seed,
          replication: 0,
          warmup: recommendedWarmup,
          horizon: cfg.horizon,
          ...(cfg.maxVisits !== undefined ? { maxVisits: cfg.maxVisits } : {}),
        }),
      );
    } catch {
      little = null;
    }
  } else if (runs.length > 0) {
    little = checkLittle(runs[0]!);
  }

  const obsLabel =
    observable === 'queue'
      ? 'среднее число В ОЧЕРЕДИ (время-среднее: считает и тех, кто ещё стоит, а не только дождавшихся)'
      : 'среднее число В СИСТЕМЕ (время-среднее: считает и тех, кто ещё внутри, а не только завершивших)';

  const lines: string[] = [
    `Пилот: R=${R} репликаций, горизонт ${cfg.horizon}, БЕЗ прогрева, ${points} точек по ${bucket.toFixed(1)}.`,
    `Наблюдаемая: ${obsLabel}.`,
    mRes.text,
    wRes.text,
    agree
      ? `Два метода согласны: MSER даёт ${fmtT(mserTime)}, Уэлч ${fmtT(welchTime)} — отношение ` +
        `${lo > 0 ? (hi / lo).toFixed(1) : '—'}×.`
      : `⚠ Методы РАСХОДЯТСЯ: MSER ${fmtT(mserTime)}, Уэлч ${fmtT(welchTime)}. ` +
        'Берём больший: недорезанный разгон даёт СМЕЩЕНИЕ, а перерезанный — только потерю данных.',
    advice.text,
  ];
  if (verdict !== 'not-reached' && recommendedWarmup > PILOT_WARMUP_SHARE_WARN * cfg.horizon) {
    lines.push(
      `⚠ Рекомендованный прогрев ${fmtT(recommendedWarmup)} съедает ` +
        `${((recommendedWarmup / cfg.horizon) * 100).toFixed(0)} % пилотного горизонта ${fmtT(cfg.horizon)} ` +
        `(порог ${(PILOT_WARMUP_SHARE_WARN * 100).toFixed(0)} %). Это уже не оценка, а ВЕРХНЯЯ ГРАНИЦА: ` +
        'плато построено на коротком остатке ряда и само шумит. Прогони пилот на большем горизонте.',
    );
  }
  if (little !== null) lines.push(little.text);

  return {
    observable: obsLabel,
    bucket,
    points: avg.length,
    R,
    horizon: cfg.horizon,
    mser: mRes,
    welch: wRes,
    mserTime,
    welchTime,
    agree,
    recommendedWarmup,
    advice,
    verdict,
    little,
    lines,
  };
}

/** То же для сети конструктора — с валидацией, чтобы отказ был виден, а не падал. */
export function diagnoseWarmupSandbox(net: SandboxNet, cfg: RunLengthCfg): WarmupDiagnosis {
  const errors = validateSandbox(net, { horizon: cfg.horizon, replications: cfg.R ?? PILOT_R })
    .filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    return emptyDiagnosis(
      cfg,
      `сеть невалидна: ${errors.map((e) => (e.where ? `[${e.where}] ${e.text}` : e.text)).join('; ')}`,
    );
  }
  return diagnoseWarmup(toNetworkCfg(net), cfg);
}

function fmtT(x: number): string {
  if (!Number.isFinite(x)) return '—';
  return Math.abs(x) >= 100 ? Math.round(x).toLocaleString('ru-RU') : x.toFixed(1);
}

/* ═══════════════════════ 4. последовательная остановка ═══════════════════════ */

export type RunLengthMetric = 'leadMean' | 'leadP95' | 'throughput' | 'Lsystem';

const METRIC_PICK: Record<RunLengthMetric, (r: RunResult) => number> = {
  leadMean: (r) => r.leadMean,
  leadP95: (r) => r.leadP95,
  throughput: (r) => r.throughput,
  Lsystem: (r) => r.Lsystem,
};

/**
 * Знаменатель каждой метрики — вслух. `leadMean`/`leadP95` считаются ПО
 * ЗАВЕРШЁННЫМ, и это их слабое место: конфигурация, которая теряет или держит
 * заявки, по ним выглядит лучше. `Lsystem` — по времени.
 */
export const METRIC_DENOMINATOR: Record<RunLengthMetric, string> = {
  leadMean: 'среднее по ЗАВЕРШЁННЫМ заявкам (застрявшие не считаются)',
  leadP95: 'p95 по ЗАВЕРШЁННЫМ заявкам (застрявшие не считаются; p95 — граница, а не мера)',
  throughput: 'уходы за окно / длину окна',
  Lsystem: 'время-среднее числа в системе (считает и тех, кто ещё внутри)',
};

export interface SequentialRunCfg {
  seed: number;
  warmup: number;
  horizon: number;
  metric: RunLengthMetric;
  targetHalfWidth?: number;
  targetRelative?: number;
  minR?: number;
  maxR?: number;
  maxVisits?: number;
}

export interface SequentialRunReport extends SequentialResult {
  metric: RunLengthMetric;
  denominator: string;
  /** прогонов движка (== R): последовательная процедура лишних не делает */
  runs: number;
  lines: string[];
}

/**
 * Гнать репликации, пока не достигнута точность, и ЧЕСТНО отказать, если не вышло.
 *
 * ⚠ Точность ≠ правильность. Если каждая репликация смещена невыпиленным разгоном,
 * интервал сойдётся к смещённому числу и будет уверенно врать. Порядок такой:
 * сначала `diagnoseWarmup`, потом это.
 */
export function sequentialRunLength(net: NetworkCfg, cfg: SequentialRunCfg): SequentialRunReport {
  const pick = METRIC_PICK[cfg.metric];
  let runs = 0;
  const res = sequentialMean(
    (r) => {
      runs++;
      return pick(
        simulate(net, {
          seed: cfg.seed,
          replication: r,
          warmup: cfg.warmup,
          horizon: cfg.horizon,
          ...(cfg.maxVisits !== undefined ? { maxVisits: cfg.maxVisits } : {}),
        }),
      );
    },
    {
      ...(cfg.targetHalfWidth !== undefined ? { targetHalfWidth: cfg.targetHalfWidth } : {}),
      ...(cfg.targetRelative !== undefined ? { targetRelative: cfg.targetRelative } : {}),
      ...(cfg.minR !== undefined ? { minR: cfg.minR } : {}),
      ...(cfg.maxR !== undefined ? { maxR: cfg.maxR } : {}),
    },
  );
  const denominator = METRIC_DENOMINATOR[cfg.metric];
  const lines = [
    `Метрика: ${cfg.metric} — ${denominator}.`,
    `Прогрев ${cfg.warmup}, горизонт ${cfg.horizon}, прогонов движка ${runs}.`,
    res.text,
  ];
  if (!res.achieved) {
    lines.push(
      '⚠ Точность НЕ достигнута — среднее показано только чтобы было видно, о каком числе речь. ' +
        'Сравнивать варианты по нему нельзя: разница между ними может целиком лежать внутри интервала.',
    );
  }
  return { ...res, metric: cfg.metric, denominator, runs, lines };
}

/* ═══════════════════════ 5. батч-средние на одном прогоне ═══════════════════════ */

export interface BatchMeansRunCfg {
  seed: number;
  warmup: number;
  horizon: number;
  /** точек ряда; дефолт `PILOT_POINTS` */
  points?: number;
  /** батчей; дефолт из analytic */
  batches?: number;
  observable?: PilotObservable;
  maxVisits?: number;
}

export interface BatchMeansRunReport {
  observable: string;
  bucket: number;
  batch: BatchMeansResult;
  /** сколько РЕПЛИКАЦИЙ понадобилось бы ради того же интервала (для сравнения цены) */
  lines: string[];
  refusal?: string;
}

/**
 * Интервал для ОДНОГО длинного прогона.
 *
 * Зачем: R коротких репликаций платят за разгон R раз, один длинный — один раз.
 * Но соседние бакеты одного прогона автокоррелированы, и наивная s/√n даёт
 * интервал у́же настоящего. Замер в `runlength.test.ts`: на AR(1) с φ=0.8
 * «95 %-интервал» по наивной формуле накрывает истину в 52.3 % случаев, а по
 * батч-средним — в 94.5 %.
 */
export function batchMeansRunLength(net: NetworkCfg, cfg: BatchMeansRunCfg): BatchMeansRunReport {
  const points = Math.max(4, Math.floor(cfg.points ?? PILOT_POINTS));
  const observable = cfg.observable ?? 'inSystem';
  const bucket = (cfg.horizon - cfg.warmup) / points;
  if (!(bucket > 0) || !Number.isFinite(bucket)) {
    const refusal = `окно [${cfg.warmup}, ${cfg.horizon}] пусто — считать нечего`;
    return { observable: '—', bucket: NaN, batch: batchMeans([]), lines: [`⛔ ${refusal}`], refusal };
  }
  let res: RunResult;
  try {
    res = simulate(net, {
      seed: cfg.seed,
      replication: 0,
      warmup: cfg.warmup,
      horizon: cfg.horizon,
      telemetry: { bucket },
      ...(cfg.maxVisits !== undefined ? { maxVisits: cfg.maxVisits } : {}),
    });
  } catch (e) {
    const refusal = `прогон не запустился: ${(e as Error).message}`;
    return { observable: '—', bucket, batch: batchMeans([]), lines: [`⛔ ${refusal}`], refusal };
  }
  const { y } = seriesToObservable(res.series ?? [], observable);
  const batch = batchMeans(y, cfg.batches !== undefined ? { batches: cfg.batches } : {});
  const obsLabel =
    observable === 'queue' ? 'среднее число в очереди (время-среднее)' : 'среднее число в системе (время-среднее)';
  const lines = [
    `Один прогон: окно [${cfg.warmup}, ${cfg.horizon}], ${y.length} бакетов по ${bucket.toFixed(1)}.`,
    `Наблюдаемая: ${obsLabel}.`,
    batch.text,
  ];
  return {
    observable: obsLabel,
    bucket,
    batch,
    lines,
    ...(batch.warning !== undefined && batch.batches === 0 ? { refusal: batch.warning } : {}),
  };
}
