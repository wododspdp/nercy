/**
 * Wiring to the engine — "how long to warm up and how long to run" stops being
 * a matter of eyeballing.
 *
 * ── What it does ─────────────────────────────────────────────────────────────
 *
 * 1. `diagnoseWarmup` — a PILOT run WITHOUT warm-up (warmup = 0) with telemetry,
 *    two independent truncation methods (MSER-5 and Welch) over the replication ensemble and
 *    a VERDICT IN WORDS: whether the warm-up the person entered by hand is enough and
 *    by what factor it is too small.
 * 2. `sequentialRunLength` — replications are run one by one until the half-width of the
 *    confidence interval drops below the requested precision; if the precision is unreachable —
 *    a REFUSAL with the number of replications needed, not a silent mean.
 * 3. `batchMeansRunLength` — an interval for ONE long run: where there are no
 *    replications, the naive s/√n lies because observations are autocorrelated.
 *
 * ── Why the pilot uses a TIME AVERAGE rather than completed jobs ─────────────
 *
 * The denominator is stated out loud: the observable is the MEAN NUMBER IN SYSTEM per bucket
 * (`qLen + busy`, time integral / bucket duration). This is NOT a metric "over those
 * who got through". The difference is fundamental and was hit in this project three times:
 * p95 over completed jobs makes a job-losing configuration look "faster", because
 * stuck jobs simply never enter it. A time average has no such hole:
 * a job that sits in the queue and will not leave before the window ends stays in the
 * integral the whole time.
 *
 * A side benefit: in a pilot with warmup = 0 at ρ→1 there are ALMOST NO completions at the
 * start of the window — a series of "mean flow time over completed" would be empty there or
 * consist of a few short jobs, and any diagnosis based on it would lie.
 *
 * ── Little's law BREAKS on a finite window at ρ→1, and we print that ─────────
 *
 * L = λW holds for a DRAINED stationary system. On a finite window at ρ→1
 * some jobs are still inside at the horizon: they count in L (the time average counts everyone)
 * and do NOT count in W (the mean over completed). The gap is not an engine bug but
 * a sign that the window is short. `checkLittle` computes it as a number and says so
 * in words instead of silently showing two inconsistent numbers.
 */
import { simulate, type NetworkCfg, type RunResult, type SeriesPoint } from '@ops/core';
import {
  mser, welchTruncation, batchMeans, sequentialMean, warmupAdvice,
  type MserResult, type WelchTruncationResult, type BatchMeansResult,
  type SequentialResult, type WarmupAdvice, type SteadyVerdict,
} from '@ops/analytic';
import { toNetworkCfg, validateSandbox, type SandboxNet } from './sandbox.js';

/* ═══════════════════════ 0. pilot parameters ═══════════════════════ */

/**
 * Series points in the pilot. 400 is a compromise stated as a number: MSER-5 needs
 * at least 10 BATCHES (= 50 points), Welch with the standard half-window m/10 needs
 * ≥ 4w+4; 400 gives 80 batches and a half-window of 40 — about 8× headroom for both methods.
 * More points are not needed: time resolution is limited by the bucket anyway.
 */
export const PILOT_POINTS = 400;

/** Default replications in the pilot: a Welch ensemble of 1 replication is not an ensemble. */
export const PILOT_R = 8;

/**
 * Tolerance for the gap between L and λW. 10 % is a stated threshold: for the engine on a drained
 * network at ρ=0.5 the gap is a few percent (measured in `run-length.test.ts`),
 * while at ρ=0.95 with warmup=0 it is several times larger — exactly what must be warned about.
 */
export const LITTLE_TOLERANCE = 0.10;

/**
 * Share of the pilot horizon above which the recommendation is NO LONGER AN ESTIMATE but
 * an upper bound: truncation methods look for a plateau in the second half of the series, and if
 * the ramp-up took a quarter of the window, the "plateau" is built on the remainder and is itself noisy.
 */
export const PILOT_WARMUP_SHARE_WARN = 0.25;

export type PilotObservable = 'inSystem' | 'queue';

export interface RunLengthCfg {
  seed: number;
  /** replications in the PILOT (not in the final run); default `PILOT_R` */
  R?: number;
  /** pilot horizon. The pilot always starts from ZERO: the ramp-up is the subject of measurement */
  horizon: number;
  /** the warm-up the person currently has set — that is what we compare with */
  configuredWarmup: number;
  /** series points; default `PILOT_POINTS` */
  points?: number;
  /** what is observed; default `'inSystem'` */
  observable?: PilotObservable;
  maxVisits?: number;
}

/* ═══════════════════════ 1. series from telemetry ═══════════════════════ */

/**
 * Collapse telemetry points (station × bucket) into ONE time series.
 *
 * `qLen` and `busy` are already bucket averages (integral/duration, see `sim.ts`),
 * so their sum over stations gives the mean number in the SYSTEM per bucket. Adding
 * them is correct precisely because both are time averages over the same bucket.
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

/* ═══════════════════════ 2. Little's law on a finite window ═══════════════════════ */

export interface LittleCheck {
  /** L — time-average number in system. Denominator: TIME, counts those waiting too */
  L: number;
  /** λ·W, where W is the mean over COMPLETED jobs. Denominator: those who got through */
  lambdaW: number;
  /** (λW − L)/L */
  gap: number;
  holds: boolean;
  /** completions over the window (this is the denominator of W) */
  completed: number;
  /** arrivals over the window */
  arrived: number;
  text: string;
}

/**
 * Check L against λW and SAY SO if they diverge.
 *
 * The two numbers use DIFFERENT denominators, and this is not nitpicking: L is over
 * time (everyone, including those still inside), W is over completed jobs. While the system
 * drains they match. At ρ→1 on a finite window they do not, and the gap grows with
 * load. Showing both numbers side by side without this caption means inviting
 * the person to pick "the one they like".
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

/* ═══════════════════════ 3. warm-up diagnosis ═══════════════════════ */

export interface WarmupDiagnosis {
  /** what was observed, with its denominator */
  observable: string;
  /** telemetry bucket length */
  bucket: number;
  /** points in each replication's series */
  points: number;
  /** replications in the pilot */
  R: number;
  horizon: number;
  /** MSER-5 on the ensemble mean */
  mser: MserResult;
  /** Welch's procedure on the same replications */
  welch: WelchTruncationResult;
  /** MSER truncation converted to TIME */
  mserTime: number;
  /** Welch truncation in time */
  welchTime: number;
  /** the two methods gave answers of the same order (within 4×) */
  agree: boolean;
  /** recommendation = the LARGER of the two (conservative) */
  recommendedWarmup: number;
  advice: WarmupAdvice;
  /** combined verdict: the worse of the two methods */
  verdict: SteadyVerdict;
  /** Little check on the pilot (window [recommendedWarmup, horizon]) */
  little: LittleCheck | null;
  /** a non-empty string = the diagnosis was not performed, and this is why */
  refusal?: string;
  /** ready-made lines for the screen */
  lines: string[];
}

/** The worse of two verdicts: "not reached" beats everything, "too little data" comes next. */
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
 * Pilot run and steady-state diagnosis.
 *
 * The pilot runs with warmup = 0 ON PURPOSE: the ramp-up is exactly what we measure, and
 * cutting it off before measuring means measuring nothing. The person then starts the
 * final run with the recommended warm-up.
 *
 * The recommendation is the LARGER of the two answers. This is deliberately conservative:
 * an under-cut ramp-up gives BIAS (a systematic error that replications do not
 * cure), an over-cut one only loses data (noise, which replications do cure).
 * The cost of the errors is asymmetric, so the rule is asymmetric too.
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
  // "agree" = either within 4× of each other, or BOTH within the resolution of the
  // series (10 buckets): with a zero MSER the ratio is infinite, yet the answers "0" and
  // "two bucket points" are the same answer — "no ramp-up"
  const agree = hi <= Math.max(4 * lo, 10 * bucket);
  const recommendedWarmup = verdict === 'not-reached' ? cfg.horizon : hi;
  const advice = warmupAdvice(recommendedWarmup, cfg.configuredWarmup, verdict);

  // Little is computed on an HONEST window — already with the recommended warm-up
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

/** The same for a builder network — with validation, so that a refusal is visible rather than a crash. */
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

/* ═══════════════════════ 4. sequential stopping ═══════════════════════ */

export type RunLengthMetric = 'leadMean' | 'leadP95' | 'throughput' | 'Lsystem';

const METRIC_PICK: Record<RunLengthMetric, (r: RunResult) => number> = {
  leadMean: (r) => r.leadMean,
  leadP95: (r) => r.leadP95,
  throughput: (r) => r.throughput,
  Lsystem: (r) => r.Lsystem,
};

/**
 * The denominator of each metric — out loud. `leadMean`/`leadP95` are computed OVER
 * COMPLETED jobs, and that is their weak spot: a configuration that loses or holds
 * jobs looks better by them. `Lsystem` is over time.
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
  /** engine runs (== R): the sequential procedure makes no extra ones */
  runs: number;
  lines: string[];
}

/**
 * Run replications until the precision is reached, and HONESTLY refuse if it is not.
 *
 * Precision ≠ correctness. If every replication is biased by an untrimmed ramp-up,
 * the interval converges to a biased number and lies confidently. The order is:
 * first `diagnoseWarmup`, then this.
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

/* ═══════════════════════ 5. batch means on a single run ═══════════════════════ */

export interface BatchMeansRunCfg {
  seed: number;
  warmup: number;
  horizon: number;
  /** series points; default `PILOT_POINTS` */
  points?: number;
  /** batches; default from analytic */
  batches?: number;
  observable?: PilotObservable;
  maxVisits?: number;
}

export interface BatchMeansRunReport {
  observable: string;
  bucket: number;
  batch: BatchMeansResult;
  /** how many REPLICATIONS the same interval would take (to compare the cost) */
  lines: string[];
  refusal?: string;
}

/**
 * An interval for ONE long run.
 *
 * Why: R short replications pay for the ramp-up R times, one long run — once.
 * But neighbouring buckets of one run are autocorrelated, and the naive s/√n gives
 * an interval narrower than the real one. Measured in `runlength.test.ts`: on AR(1) with φ=0.8
 * the "95 % interval" by the naive formula covers the truth in 52.3 % of cases, while
 * batch means cover it in 94.5 %.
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
