/**
 * U3-П8 (этап 11): ЖИВОЙ ДВОЙНИК — журнал окнами против модели теми же окнами, дрейф, перекалибровка с diff.
 *
 * Окно — отрезок фиксированной длины (по умолчанию неделя). По каждому шагу модели, сопоставленному этапу журнала,
 * три метрики окна:
 *   • arrivals — сколько визитов пришло на шаг за окно (шт);
 *   • wait — среднее ожидание до взятия в работу у пришедших в окно (ч; восстановленное время не в счёт);
 *   • work — среднее время работы у взятых в окно и законченных с исходом «выполнено» (ч).
 * «Ожидаемое» — НЕ среднее модели ± формула: это распределение той же метрики по окнам той же длины в прогоне модели
 * (R повторов × окна после разогрева). В нём сразу и шум выборки окна (в окне конечное число визитов), и разброс
 * повторов. Полоса — 2,5–97,5 % квантили этих окон.
 *
 * Дрейф: окно журнала → положение в распределении окон модели (средний ранг, PIT) → z = Φ⁻¹(PIT) — при верной модели
 * ≈ N(0, 1) без допущения о форме. Соседние окна связаны через очередь — z умножается на √((1 − ρ)/(1 + ρ)), ρ — лаг-1
 * автокорреляция z по окнам модели внутри повтора (так дисперсия суммы — как у независимых). Дальше двусторонний CUSUM
 * (@ops/analytic cusum.ts) с порогом под «ложная тревога хотя бы по одному ряду за весь журнал ≤ α».
 *
 * Допущения (называются в выводе): окна независимы после поправки на ρ (AR(1)); модель с ВЕРНЫМИ параметрами — их
 * неопределённость в полосу не входит (Б-762); окна длиной в целое число недель не зависят от сдвига дня недели
 * (иначе — Б-765). Время работы журнала — без пауз (если источник их знает), модели — от взятия до конца.
 */
import { normInv, confidenceIntervalT, changePointMle, cusumDetect, cusumMax, cusumNullP, cusumThreshold, perSeriesAlpha, CUSUM_K } from '@ops/analytic';
import { isDone, type JEvent } from './event-journal.js';

export type TwinMetric = 'arrivals' | 'wait' | 'work';
export const TWIN_METRICS: readonly TwinMetric[] = ['arrivals', 'wait', 'work'];
export const METRIC_WORD: Record<TwinMetric, string> = { arrivals: 'поток (визитов за окно)', wait: 'ожидание до взятия, ч', work: 'время работы, ч' };
/** меньше визитов в окне — среднее ожидание/работы окна не считается (шум больше сигнала) */
export const TWIN_MIN_N = 5;
/** меньше окон модели с числом — ряд не проверяется (квантили 2,5/97,5 % не из чего брать) */
export const TWIN_MIN_MODEL_WINDOWS = 40;
export const TWIN_BAND = [0.025, 0.975] as const;
/** потолок поправки на автокорреляцию окон */
export const RHO_MAX = 0.8;

export interface WinVal { v: number | null; n: number }
export type StepWindows = Record<TwinMetric, WinVal[]>;

/** визит модели (eventLog / eventLogOpen / eventLogLeft) во времени модели */
export interface ModelVisit { node: string; arrival: number; start?: number; end?: number; left?: number }

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;


function finish(acc: { cnt: number[]; waits: number[][]; works: number[][] }): StepWindows {
  return {
    arrivals: acc.cnt.map((c) => ({ v: c, n: c })),
    wait: acc.waits.map((xs) => ({ v: xs.length >= TWIN_MIN_N ? mean(xs) : null, n: xs.length })),
    work: acc.works.map((xs) => ({ v: xs.length >= TWIN_MIN_N ? mean(xs) : null, n: xs.length })),
  };
}
const acc0 = (T: number) => ({ cnt: Array<number>(T).fill(0), waits: Array.from({ length: T }, (): number[] => []), works: Array.from({ length: T }, (): number[] => []) });

/**
 * Журнал → окна по шагам модели. `stepOf` — этап журнала → id шага (null — не сопоставлен, мимо). Окно визита — по
 * поступлению; работа — по взятию. Восстановленные времена (Б-54) не идут ни в ожидание/работу, ни в поток (ревью U3-П8 п.4).
 */
export function journalWindows(evs: readonly JEvent[], stepOf: (name: string) => string | null, from: number, winSec: number, T: number): Map<string, StepWindows> {
  const by = new Map<string, ReturnType<typeof acc0>>();
  const idx = (ts: number): number => { const i = Math.floor((ts - from) / winSec); return i >= 0 && i < T ? i : -1; };
  for (const e of evs) {
    const s = stepOf(e.step); if (s === null) continue;
    const a = by.get(s) ?? by.set(s, acc0(T)).get(s)!;
    const r = new Set(e.restored ?? []);
    const i = idx(e.arrival);
    if (i >= 0) {
      if (!r.has('arrival')) a.cnt[i]!++; // восстановленное поступление (перенос задачи «↻», рождение до журнала) — не новый приход
      if (e.start !== undefined && !r.has('arrival') && !r.has('start')) a.waits[i]!.push((e.start - e.arrival) / 3600);
    }
    if (e.start !== undefined && e.end !== undefined && isDone(e) && !r.has('start') && !r.has('end')) {
      const j = idx(e.start);
      if (j >= 0) a.works[j]!.push((e.workSec ?? e.end - e.start) / 3600);
    }
  }
  const out = new Map<string, StepWindows>();
  for (const [s, a] of by) out.set(s, finish(a));
  return out;
}

/** визиты ОДНОГО повтора модели → окна [warmup + i·L, warmup + (i+1)·L), i < K; время → часы делением на perHour */
export function modelWindows(visits: readonly ModelVisit[], steps: ReadonlySet<string>, warmup: number, winLen: number, K: number, perHour: number): Map<string, StepWindows> {
  const by = new Map<string, ReturnType<typeof acc0>>();
  for (const s of steps) by.set(s, acc0(K));
  const idx = (t: number): number => { const i = Math.floor((t - warmup) / winLen); return i >= 0 && i < K ? i : -1; };
  for (const v of visits) {
    const a = by.get(v.node); if (a === undefined) continue;
    const i = idx(v.arrival);
    if (i >= 0) { a.cnt[i]!++; if (v.start !== undefined) a.waits[i]!.push((v.start - v.arrival) / perHour); }
    if (v.start !== undefined && v.end !== undefined) { const j = idx(v.start); if (j >= 0) a.works[j]!.push((v.end - v.start) / perHour); }
  }
  const out = new Map<string, StepWindows>();
  for (const [s, a] of by) out.set(s, finish(a));
  return out;
}

/** средний ранг x среди отсортированной выборки модели: (меньше + ½·равных + ½)/(n + 1) — никогда не 0 и не 1 */
export function midPit(sorted: readonly number[], x: number): number {
  let lo = 0; let hi = sorted.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m]! < x) lo = m + 1; else hi = m; }
  const less = lo;
  let eq = 0; for (let i = lo; i < sorted.length && sorted[i] === x; i++) eq++;
  return (less + 0.5 * eq + 0.5) / (sorted.length + 1);
}

export const pitZ = (sorted: readonly number[], x: number): number => normInv(midPit(sorted, x));

function quantileSorted(s: readonly number[], p: number): number {
  const h = (s.length - 1) * p; const i = Math.floor(h); const f = h - i;
  return i + 1 < s.length ? s[i]! + f * (s[i + 1]! - s[i]!) : s[i]!;
}

/** лаг-1 автокорреляция z окон модели ВНУТРИ повтора (пары соседних окон с числом), обрезка в [0, RHO_MAX] */
export function lag1Rho(reps: ReadonlyArray<ReadonlyArray<number | null>>): { rho: number; raw: number | null; pairs: number } {
  const all = reps.flatMap((r) => r.filter((x): x is number => x !== null));
  if (all.length < 3) return { rho: 0, raw: null, pairs: 0 };
  const m = mean(all);
  let num = 0; let pairs = 0;
  for (const r of reps) for (let t = 0; t + 1 < r.length; t++) { const a = r[t]; const b = r[t + 1]; if (a !== null && a !== undefined && b !== null && b !== undefined) { num += (a - m) * (b - m); pairs++; } }
  const den = all.reduce((s, x) => s + (x - m) * (x - m), 0) / all.length;
  if (pairs === 0 || !(den > 0)) return { rho: 0, raw: null, pairs };
  const raw = num / pairs / den;
  // оценка по ~сотне пар шумит на ±0,1–0,2: поправка только при значимой связи (raw > 2/√пар), иначе её шум съедал бы
  // чувствительность там, где окна независимы (время работы — независимые визиты)
  return { rho: raw > 2 / Math.sqrt(pairs) ? Math.min(RHO_MAX, raw) : 0, raw, pairs };
}

export interface TwinWindowRow { win: number; v: number | null; n: number; z: number | null; out: 'выше' | 'ниже' | null }
export interface TwinAlarm {
  /** окно тревоги и оценка начала сдвига (номера окон с 0; начало — ОМП по всему ряду, не позже тревоги) */
  at: number; from: number; dir: 'up' | 'down'; stat: number;
  /** среднее журнала с начала сдвига против среднего модели; относительное изменение и его 95 % ДИ (t по окнам) */
  observed: number; expected: number; change: number; changeLo: number | null; changeHi: number | null; windowsSince: number;
  /** P(такая же или большая сумма хотя бы по одному ряду за журнал | модель верна) — по тому же Монте-Карло */
  pFamily: number;
}
export interface TwinSeries {
  step: string; metric: TwinMetric;
  status: 'checked' | 'skipped'; why?: string;
  model: { windows: number; lo: number; median: number; hi: number; mean: number } | null;
  rho: number; rhoRaw: number | null;
  windows: TwinWindowRow[];
  alarm: TwinAlarm | null;
}
export interface TwinDrift {
  series: TwinSeries[];
  T: number; M: number; alpha: number; alpha1: number; h: number | null; k: number;
}

/**
 * Ряды «шаг × метрика»: полоса ожидаемого по окнам модели, z, CUSUM с порогом под общую α. `model` — по шагу —
 * окна модели КАЖДОГО повтора ([повтор][окно]).
 */
export function detectDrift(journal: ReadonlyMap<string, StepWindows>, model: ReadonlyMap<string, StepWindows[]>, T: number, alpha: number): TwinDrift {
  const pre: Array<{ step: string; metric: TwinMetric; sorted: number[]; reps: Array<Array<number | null>>; obs: WinVal[] } | TwinSeries> = [];
  for (const [step, reps] of [...model.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const jw = journal.get(step);
    for (const metric of TWIN_METRICS) {
      const obs = jw?.[metric] ?? [];
      const repVals = reps.map((r) => r[metric].map((w) => w.v));
      const sorted = repVals.flat().filter((x): x is number => x !== null).sort((a, b) => a - b);
      const skip = (why: string): TwinSeries => ({ step, metric, status: 'skipped', why, model: null, rho: 0, rhoRaw: null, windows: obs.map((w, win) => ({ win, v: w.v, n: w.n, z: null, out: null })), alarm: null });
      if (jw === undefined) { pre.push(skip('этапа в журнале нет — сверять не с чем')); continue; }
      if (sorted.length < TWIN_MIN_MODEL_WINDOWS) { pre.push(skip(`окон модели с числом ${sorted.length} < ${TWIN_MIN_MODEL_WINDOWS}: полосу не из чего брать — увеличьте --R или --windows-per-rep${metric !== 'arrivals' ? ` (или окно: визитов в окне модели < ${TWIN_MIN_N})` : ''}`)); continue; }
      if (sorted[0] === sorted[sorted.length - 1]) { pre.push(skip(`у модели метрика не меняется от окна к окну (всегда ${sorted[0]}) — отклонение не измерить`)); continue; }
      if (obs.every((w) => w.v === null)) { pre.push(skip(`в журнале ни одного окна с ≥ ${TWIN_MIN_N} визитами`)); continue; }
      pre.push({ step, metric, sorted, reps: repVals, obs });
    }
  }
  const live = pre.filter((p): p is Exclude<typeof p, TwinSeries> => !('status' in p));
  const M = live.length;
  const alpha1 = perSeriesAlpha(alpha, M);
  const h = M > 0 && T > 0 ? cusumThreshold(T, alpha1) : null;
  const series = pre.map((p): TwinSeries => {
    if ('status' in p) return p;
    const { rho, raw } = lag1Rho(p.reps.map((r) => r.map((x) => (x === null ? null : pitZ(p.sorted, x)))));
    const c = Math.sqrt((1 - rho) / (1 + rho));
    const lo = quantileSorted(p.sorted, TWIN_BAND[0]); const hi = quantileSorted(p.sorted, TWIN_BAND[1]);
    const mMean = mean(p.sorted);
    const windows: TwinWindowRow[] = p.obs.map((w, win) => {
      const z = w.v === null ? null : pitZ(p.sorted, w.v) * c;
      return { win, v: w.v, n: w.n, z, out: w.v === null ? null : w.v > hi ? 'выше' : w.v < lo ? 'ниже' : null };
    });
    const zs = windows.map((w) => w.z);
    const a = h === null ? null : cusumDetect(zs, h);
    let alarm: TwinAlarm | null = null;
    if (a !== null) {
      const from = changePointMle(zs, a.at, a.dir);
      const since = p.obs.slice(from).map((w) => w.v).filter((x): x is number => x !== null);
      const observed = mean(since);
      const ci = since.length >= 2 ? confidenceIntervalT(since) : null;
      const rel = (x: number) => (mMean !== 0 ? x / mMean - 1 : NaN);
      const p1 = cusumNullP(T, cusumMax(zs));
      alarm = {
        at: a.at, from, dir: a.dir, stat: a.stat, observed, expected: mMean, change: rel(observed),
        changeLo: ci !== null && Number.isFinite(ci.lo) ? rel(ci.lo) : null, changeHi: ci !== null && Number.isFinite(ci.hi) ? rel(ci.hi) : null,
        windowsSince: since.length, pFamily: 1 - Math.pow(1 - p1, M),
      };
    }
    return { step: p.step, metric: p.metric, status: 'checked', model: { windows: p.sorted.length, lo, median: quantileSorted(p.sorted, 0.5), hi, mean: mMean }, rho, rhoRaw: raw, windows, alarm };
  });
  return { series, T, M, alpha, alpha1, h, k: CUSUM_K };
}
