/**
 * Б-495 п.2: прогноз вперёд с проверкой.
 *
 *   ops forecast record <net.json> --metric senior-unanswered-30m --horizon-days 7 --forecasts <прогнозы.jsonl> [--step id[,id…]] [--at ISO] [--R n] [--seed n] [--warmup t] [--horizon t]
 *   ops forecast check <прогнозы.jsonl> <journal.jsonl> [--id <id>] [--out f]
 *
 * У-1: метрика — общий шаблон `<wait|response>><порог><m|h|d>@<шаги>` для любого бизнеса (`wait>15m@priem` — доля
 * пациентов, ждавших приёма дольше 15 мин; `response>2h@заказ,сборка` — доля визитов этих шагов, законченных позже 2 ч
 * от поступления); `@approval` — скрытые шаги согласования модели. Метрики «старшего» — ПРЕСЕТЫ этого шаблона:
 * `senior-unanswered-30m` = `wait>30m@approval`, `senior-response-30m` = `response>30m@approval`. Журнал проверки —
 * журнал бота (цепочка) или общий журнал событий (CSV, ops-calibrate-journal.ts): визиты этих шагов, пришедшие в окно.
 *
 * Метрика `senior-unanswered-30m` (владелец, 25.11): доля решений старшего, оставшихся без ответа дольше 30 мин.
 *  — в модели: доля визитов шага старшего с ожиданием > 0,5 ч (шаги — скрытые шаги согласования `approval`, или
 *    явно `--step`); у визита без начала к концу прогона — «> порога», если он уже прождал дольше порога, иначе он
 *    не считается (исход неизвестен); значение — среднее по повторам, интервал — 95 % t-ДИ по повторам;
 *  — в журнале бота: `seniorUnanswered` (ops-calibrate-journal.ts) по запросам, пришедшим в окно прогноза.
 * Совпадение — |журнал − прогноз| ≤ 30 % прогноза (порог владельца). Сверяется только `measure: response`
 * (`senior-response-30m`, решение владельца) — журнал меряет запрос → решение; `wait` — `incomparable`. Порог 0,5 ч
 * переводится в единицу модели (`costs.unitsPerWeek`). Промах в пределах шума выборки (95 % Уилсона) — помечается. Прогноз пишется ДО окна и больше не меняется:
 * файл только дописывается (атомарно: прочитать → дописать → temp + rename).
 */
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { basename } from 'node:path';
import { confidenceIntervalT } from '@ops/analytic';
import { useSandboxStore, SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { visitLogRep } from '../logic/org-view.js';
import { approvalOwner } from '../logic/approval.js';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc } from './envelope.js';
import { opsRunScene, outPathError, writeAtomic, type OpsRunArgs } from './ops-run.js';
import { approvalRequests, botEvents, emitDoc, isBotJournal, lifecycles, minMax, modelUnit, seniorUnanswered, stat, verifyBotJournal, type ModelUnit, type SeniorShare } from './ops-calibrate-journal.js';
import { readEventsCsv, isDone, type JEvent } from '../logic/event-journal.js';
// U2-П4: реестр прогнозов (track record)
import { DEFAULT_METRIC, PRED_LEVEL, RETRO_GRACE_SEC, excludedText, volumeMismatch, intervalScore, naiveBase, inPred, predInterval, recordHash, lineHash, reregistration, trackRecord, verifyChain, type ChainHead, type PredInterval } from './forecast-registry.js';

export const FORECAST_KIND = 'ops-forecast';
export const MATCH_TOL = 0.3;

/**
 * `wait` — ожидание на шаге (до начала работы старшего: так сформулировал владелец); `response` — до КОНЦА шага
 * (ожидание + само решение) — ровно то, что меряет журнал «запрос → решение». Разница — длительность решения.
 */
export interface ForecastMetric {
  id: string; label: string; thresholdH: number; measure: 'wait' | 'response';
  /** У-1: шаги метрики — список id или скрытые шаги согласования; нет — согласования (пресеты) */
  steps?: 'approval' | string[];
}
/** пресеты общего шаблона (метрики «старшего», Б-495) */
export const FORECAST_METRICS: readonly ForecastMetric[] = [
  { id: 'senior-unanswered-30m', label: 'доля решений старшего без ответа > 30 мин', thresholdH: 0.5, measure: 'wait', steps: 'approval' },
  { id: 'senior-response-30m', label: 'доля решений старшего с ответом позже 30 мин (ожидание + решение)', thresholdH: 0.5, measure: 'response', steps: 'approval' },
];

export const METRIC_FORM = '<wait|response>><порог><m|h|d>@<шаг[,шаг…]|approval> (wait>15m@priem, response>2h@заказ,сборка) или пресет senior-unanswered-30m | senior-response-30m';
const UNIT_H: Record<string, number> = { m: 1 / 60, 'мин': 1 / 60, h: 1, 'ч': 1, d: 24, 'дн': 24 };
const thrText = (h: number): string => (h < 1 ? `${+(h * 60).toFixed(4)} мин` : h < 24 ? `${+h.toFixed(4)} ч` : `${+(h / 24).toFixed(4)} дн`);

/** У-1: имя метрики → её определение (пресет или шаблон); ошибка — строкой */
export function parseForecastMetric(id: string): ForecastMetric | string {
  const pre = FORECAST_METRICS.find((m) => m.id === id);
  if (pre !== undefined) return pre;
  const g = /^(wait|response)>(\d+(?:\.\d+)?)(m|h|d|мин|ч|дн)@(.+)$/.exec(id);
  if (g === null) return `--metric: ${METRIC_FORM}, получено «${id}»`;
  const thresholdH = Number(g[2]) * UNIT_H[g[3]!]!;
  if (!(thresholdH > 0)) return `--metric: порог — число > 0, получено «${g[2]}»`;
  const measure = g[1] as ForecastMetric['measure'];
  const list = g[4]!;
  const steps: ForecastMetric['steps'] = list === 'approval' ? 'approval' : list.split(',').map((x) => x.trim());
  if (steps !== 'approval' && (steps.some((x) => x === '') || new Set(steps).size !== steps.length)) return `--metric: шаги через запятую, без пустых и повторов, получено «${list}»`;
  const where = steps === 'approval' ? 'шагов согласования' : `шагов ${steps.join(', ')}`;
  return { id, measure, thresholdH, steps, label: `доля визитов ${where} ${measure === 'wait' ? 'с ожиданием' : 'с ответом (ожидание + работа)'} > ${thrText(thresholdH)}` };
}

export interface ForecastRec {
  kind: typeof FORECAST_KIND; v: 1; id: string;
  metric: string; label: string; thresholdH: number;
  value: number; lo: number; hi: number; perRep: number[];
  recordedAt: string; horizonDays: number; checkAfter: string;
  measure: ForecastMetric['measure'];
  model: { file: string; sha256: string }; steps: string[];
  run: { replications: number; seed: number; warmup: number; horizon: number };
  /** ревью калибровки п.4: единица модели — порог `thresholdH` переведён в неё (`thresholdModel`); в старых записях нет */
  modelUnit?: ModelUnit; thresholdModel?: number;
  /** У-1: шаги метрики-шаблона по имени в журнале — id и подписи шагов модели (у пресетов нет: согласования) */
  journalSteps?: string[];
  /** U2-П4: предсказательный интервал факта ОДНОГО окна (квантили долей окон той же длины в прогоне); нет — окон < 10 */
  pred?: PredInterval;
  /** U2-П4: реестр — настоящее время записи, задним ли числом окно, номер, звено и хэш записи */
  registeredAt?: string; retro?: boolean; seq?: number; prev?: string | null; hash?: string;
}

/** что прогноз меряет: из записи, а у записи без `measure` — по метрике */
export const measureOf = (f: Pick<ForecastRec, 'metric' | 'measure'>): ForecastMetric['measure'] | undefined => {
  if (f.measure !== undefined) return f.measure;
  const m = parseForecastMetric(f.metric);
  return typeof m === 'string' ? undefined : m.measure;
};

/* ── модель: доля визитов шагов с ожиданием > порога ──────────────────────────────── */

/** U2-П4: `left` — ушёл из очереди без работы (нетерпение): как в журнале — дольше порога «> порога», раньше — не в счёт (withdrawnEarly) */
type Visit = { node: string; arrival: number; start?: number; end?: number; left?: number };
/** доля одного повтора: null — ни одного визита с известным исходом. Нет нужной отметки к концу окна — «> порога», если уже прождал дольше, иначе исход неизвестен (не в счёт). */
export function waitOverShare(visits: readonly Visit[], isStep: (node: string) => boolean, thr: number, horizon: number, measure: ForecastMetric['measure'] = 'wait'): { over: number; counted: number; share: number | null } {
  let over = 0; let counted = 0;
  for (const v of visits) {
    if (!isStep(v.node)) continue;
    if (v.left !== undefined) { if (v.left - v.arrival > thr) { counted++; over++; } continue; } // U2-П4
    const mark = measure === 'wait' ? v.start : v.end;
    if (mark !== undefined) { counted++; if (mark - v.arrival > thr) over++; } else if (horizon - v.arrival > thr) { counted++; over++; }
  }
  return { over, counted, share: counted > 0 ? over / counted : null };
}

export async function forecastFromModel(text: string, file: string, metric: ForecastMetric, stepsArg: readonly string[] | undefined, a: OpsRunArgs, windowH?: number): Promise<{ ok: true; value: number; lo: number; hi: number; perRep: number[]; steps: string[]; run: ForecastRec['run']; unit: ModelUnit; thrModel: number; journalSteps?: string[]; pred?: PredInterval | string } | { ok: false; doc: OpsDoc }> {
  // У-1: шаги — из --step, иначе из метрики-шаблона; согласования — у пресетов и «@approval»
  const steps = stepsArg ?? (Array.isArray(metric.steps) ? metric.steps : undefined);
  const meta = opsMeta('forecast', { file: basename(file), metric: metric.id });
  const run = await opsRunScene(text, file, { ...a, full: false }, { lintGate: true });
  if (run.code !== 0) return { ok: false, doc: envelope('invalid', meta, (run.doc.errors ?? []).map((e) => issue('E_MODEL', e))) };
  const st = useSandboxStore.getState();
  const net = st.net;
  // ревью калибровки п.4: порог 30 мин — в часах, время модели — в её единице (costs.unitsPerWeek)
  const unit = modelUnit(net.costs?.unitsPerWeek);
  if (typeof unit === 'string') return { ok: false, doc: envelope('refused', meta, [issue('E_TIME_UNIT', unit.replace('перевести часы журнала не во что', `перевести порог ${metric.thresholdH} ч не во что`), '/net/costs/unitsPerWeek')]) };
  const thrModel = metric.thresholdH * unit.perHour;
  const R = st.result!.replications;
  const w = { seed: a.seed ?? SANDBOX_DEFAULTS.seed, warmup: a.warmup ?? SANDBOX_DEFAULTS.warmup, horizon: a.horizon ?? SANDBOX_DEFAULTS.horizon };
  let isStep: (n: string) => boolean;
  let names: string[];
  let journalSteps: string[] | undefined;
  if (steps !== undefined) {
    const missing = steps.filter((s) => !net.stations.some((x) => x.id === s));
    if (missing.length > 0) return { ok: false, doc: envelope('error', meta, [issue('E_ARGS', `--step: шагов ${missing.map((m) => `«${m}»`).join(', ')} нет в модели`)]) };
    const set = new Set(steps); isStep = (n) => set.has(n); names = [...steps];
    // ревью U1P1 (MED): пресет старшего (`@approval`) с `--step` сверяется, как раньше, по запросам старшего — шаги журнала
    // пишутся только у метрики-шаблона со своими шагами, иначе сверка молча мерила бы другое
    if (metric.steps !== 'approval') journalSteps = [...new Set(steps.flatMap((id) => { const st = net.stations.find((x) => x.id === id)!; return st.label !== undefined && st.label !== id ? [id, st.label] : [id]; }))];
  } else {
    const owners = net.stations.filter((s) => s.approval !== undefined).map((s) => s.id);
    if (owners.length === 0) return { ok: false, doc: envelope('refused', meta, [issue('E_NO_STEP', 'в модели нет шага старшего: ни у одного шага нет согласования (approval) — укажите шаг явно --step <id>')]) };
    isStep = (n) => approvalOwner(n) !== null; names = owners.map((o) => `${o}: согласование`);
  }
  const perRep: number[] = [];
  // U2-П4: окна длины прогноза после разогрева — доли по окнам для предсказательного интервала (не влияет на value/lo/hi)
  const winLen = windowH !== undefined ? windowH * unit.perHour : undefined;
  const K = winLen !== undefined && winLen > 0 ? Math.floor((w.horizon - w.warmup) / winLen + 1e-9) : 0;
  const winShares: number[] = []; const winNs: number[] = [];
  for (let k = 0; k < R; k++) {
    const rep = visitLogRep(net, w, k);
    const vs: Visit[] = [...(rep.eventLog ?? []), ...(rep.eventLogOpen ?? []), ...(rep.eventLogLeft ?? [])]; // U2-П4: + ушедшие
    const s = waitOverShare(vs, isStep, thrModel, w.horizon, metric.measure);
    if (s.share !== null) perRep.push(s.share);
    if (K > 0) {
      const buckets: Visit[][] = Array.from({ length: K }, () => []);
      for (const v of vs) { const i = Math.floor((v.arrival - w.warmup) / winLen!); if (i >= 0 && i < K) buckets[i]!.push(v); }
      for (const b of buckets) { const x = waitOverShare(b, isStep, thrModel, w.horizon, metric.measure); if (x.share !== null) { winShares.push(x.share); winNs.push(x.counted); } }
    }
  }
  const pred = winLen !== undefined ? predInterval(winShares, winNs, PRED_LEVEL, winLen) : undefined;
  if (perRep.length === 0) return { ok: false, doc: envelope('refused', meta, [issue('E_NO_VISITS', `за прогон на шагах ${names.join(', ')} нет ни одного визита — прогнозировать нечего`)]) };
  const value = perRep.reduce((x, y) => x + y, 0) / perRep.length;
  const ci = perRep.length >= 2 ? confidenceIntervalT(perRep) : { lo: NaN, hi: NaN };
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  return { ok: true, value, lo: Number.isFinite(ci.lo) ? clamp(ci.lo) : value, hi: Number.isFinite(ci.hi) ? clamp(ci.hi) : value, perRep, steps: names, run: { replications: R, ...w }, unit, thrModel, ...(journalSteps !== undefined ? { journalSteps } : {}), ...(pred !== undefined ? { pred } : {}) };
}

/* ── проверка ───────────────────────────────────────────────────────────────────── */

export type Verdict = 'match' | 'miss' | 'early' | 'no-data' | 'incomparable';
export interface CheckRow {
  id: string; metric: string; forecast: number; lo: number; hi: number; window: { from: string; to: string }; journalTo: string; measured: SeniorShare; verdict: Verdict; text: string;
  /** ревью калибровки п.5: 95 % интервал Уилсона доли журнала; `withinNoise` — промах, но полоса допуска внутри шума выборки */
  noise?: { lo: number; hi: number; withinNoise: boolean };
  /** U2-П4: предсказательный интервал записи, попал ли факт в него, ошибка (факт − прогноз); реестр: зарегистрирован ли, задним ли числом */
  pred?: { level: number; lo: number; hi: number }; inPred?: boolean; error?: number; registered?: boolean; retro?: boolean;
  /** ревью u2p4: объём окна журнала несопоставим с моделью (в track record — промах) */
  volume?: 'mismatch';
  /** повторное ревью u2p4 (B1): наивная база «как раньше» (доля журнала до окна) и interval score модели/базы; строка — почему базы нет */
  naive?: { share: number; n: number; lo: number; hi: number; isModel: number; isNaive: number } | string;
}

const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 1000) / 10} %`);

/** 95 % интервал Уилсона для доли k из n (n > 0) */
export function wilson(k: number, n: number, z = 1.96): { lo: number; hi: number } {
  const p = k / n; const z2 = z * z;
  const c = (p + z2 / (2 * n)) / (1 + z2 / n);
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { lo: Math.max(0, c - h), hi: Math.min(1, c + h) };
}

/** окно прогноза [дата; дата + срок), с */
const windowOf = (f: ForecastRec): { from: number; to: number } => { const from = Date.parse(f.recordedAt) / 1000; return { from, to: from + f.horizonDays * 86400 }; };

export function checkForecast(f: ForecastRec, journalRecs: ReadonlyArray<{ ts: number }>, reqs: ReturnType<typeof approvalRequests>): CheckRow {
  const { from, to } = windowOf(f);
  const last = minMax(journalRecs.map((r) => r.ts)).max; // ревью п.6: не Math.max(...) — RangeError на больших журналах
  const m = seniorUnanswered(reqs, f.thresholdH * 3600, last, from, to);
  // ревью калибровки п.4: журнал меряет «запрос → решение» (ожидание + решение) — сверяется только прогноз measure=response
  const meas = measureOf(f);
  if (meas !== 'response') {
    const base = { id: f.id, metric: f.metric, forecast: f.value, lo: f.lo, hi: f.hi, window: { from: f.recordedAt, to: new Date(to * 1000).toISOString() }, journalTo: new Date(last * 1000).toISOString(), measured: m };
    return { ...base, verdict: 'incomparable', text: `не сверяется: прогноз меряет ${meas === 'wait' ? 'ожидание до начала решения (wait)' : `неизвестно что (measure «${String(f.measure)}»)`}, а журнал — запрос → решение (ожидание + само решение); журнал всегда ≥ такого прогноза — запишите прогноз senior-response-30m` };
  }
  const first = minMax(reqs.map((q) => q.at)).min;
  return withNaive(verdictOf(f, m, last), f, seniorUnanswered(reqs, f.thresholdH * 3600, from, -Infinity, from), from - first);
}

/** повторное ревью u2p4 (B1): наивная база окна и interval score — к строке сверки (только match/miss с pred) */
export function withNaive(row: CheckRow, f: ForecastRec, hist: SeniorShare, histSec: number): CheckRow {
  if ((row.verdict !== 'match' && row.verdict !== 'miss') || f.pred === undefined || row.measured.share === null) return row;
  const b = naiveBase(hist.share, hist.counted, histSec, f.horizonDays * 86400, f.pred.level);
  if (typeof b === 'string') return { ...row, naive: b };
  const x = row.measured.share;
  return { ...row, naive: { ...b, isModel: +intervalScore(f.pred.lo, f.pred.hi, x, f.pred.level).toPrecision(4), isNaive: +intervalScore(b.lo, b.hi, x, f.pred.level).toPrecision(4) } };
}

/** вердикт по измеренной доле журнала (общий для журнала бота и общего журнала событий) */
export function verdictOf(f: ForecastRec, m: SeniorShare, last: number): CheckRow {
  const { to } = windowOf(f);
  const base = { id: f.id, metric: f.metric, forecast: f.value, lo: f.lo, hi: f.hi, window: { from: f.recordedAt, to: new Date(to * 1000).toISOString() }, journalTo: new Date(last * 1000).toISOString(), measured: m };
  // ревью u2p4 п.7: визит, пришедший в конце окна, получает исход только через порог — сверка с `to + порог`
  const ready = to + f.thresholdH * 3600;
  if (last < ready) return { ...base, verdict: 'early', text: `рано: журнал до ${base.journalTo.slice(0, 16)}, окно прогноза до ${base.window.to.slice(0, 16)} + порог ${thrText(f.thresholdH)}; пока ${pct(m.share)} (${m.over} из ${m.counted}) против прогноза ${pct(f.value)}` };
  if (m.share === null) return { ...base, verdict: 'no-data', text: `в окне нет ни одного запроса с известным исходом (запросов ${m.requests}) — сверять не с чем` };
  const bandLo = f.value * (1 - MATCH_TOL); const bandHi = f.value * (1 + MATCH_TOL);
  const ok = Math.abs(m.share - f.value) <= MATCH_TOL * f.value + 1e-12;
  // ревью калибровки п.5: допуск ±30 % от прогноза при малой доле и малом n уже шага выборки (1/n) — промах может быть
  // шумом. Вердикт по правилу владельца не меняется; промах, чья полоса допуска пересекает 95 % интервал журнала, помечается.
  const w = wilson(m.over, m.counted);
  const withinNoise = !ok && bandHi >= w.lo - 1e-12 && bandLo <= w.hi + 1e-12;
  const tail = ok ? '' : withinNoise ? ` → перекалибровка по правилу; но промах в пределах шума выборки (n=${m.counted}: журнал 95 % [${pct(w.lo)}; ${pct(w.hi)}] пересекает допуск) — одно окно ошибку модели не доказывает` : ' → перекалибровка';
  // U2-П4: попадание в предсказательный интервал записи и ошибка — добавочно, вердикт ±30 % не меняется
  const pi = f.pred !== undefined ? { level: f.pred.level, lo: f.pred.lo, hi: f.pred.hi } : undefined;
  const hit = pi !== undefined ? inPred(m.share, pi) : undefined;
  const predTail = pi !== undefined ? `; ${pct(pi.level)} интервал окна [${pct(pi.lo)}; ${pct(pi.hi)}] — ${hit! ? 'попал' : 'НЕ попал'}` : '';
  return { ...base, verdict: ok ? 'match' : 'miss', noise: { lo: +w.lo.toPrecision(4), hi: +w.hi.toPrecision(4), withinNoise }, ...(pi !== undefined ? { pred: pi, inPred: hit! } : {}), error: +(m.share - f.value).toPrecision(4), text: `${ok ? 'совпало' : 'НЕ совпало'} в пределах ±${MATCH_TOL * 100} %: журнал ${pct(m.share)} (${m.over} из ${m.counted}), прогноз ${pct(f.value)} [${pct(f.lo)}; ${pct(f.hi)}], допуск ${pct(bandLo)}…${pct(bandHi)}${tail}${predTail}` };
}

/**
 * У-1: доля визитов шагов метрики в общем журнале событий, пришедших в окно [from, to): закончен нужный момент (wait —
 * взято, response — завершено) — по нему; ушёл без него (исход без взятия — «отозван») или ещё открыт к концу журнала —
 * «> порога», только если уже прождал дольше порога, иначе исход неизвестен (как у запросов старшего). Восстановленные
 * времена (Б-54) в сверку не идут — `restoredSkipped`.
 */
export function eventsShare(evs: readonly JEvent[], isStep: (step: string) => boolean, measure: ForecastMetric['measure'], thrSec: number, cutoff: number, from = -Infinity, to = Infinity): SeniorShare & { restoredSkipped: number; noStart: number } {
  let over = 0; let counted = 0; let withdrawnEarly = 0; let openEarly = 0; let requests = 0; let restoredSkipped = 0; let noStart = 0;
  const delays: number[] = [];
  for (const e of evs) {
    if (!isStep(e.step) || !(e.arrival >= from && e.arrival < to)) continue;
    const r = new Set(e.restored ?? []);
    const field = measure === 'wait' ? 'start' : 'end';
    if (r.has('arrival') || r.has(field)) { restoredSkipped++; continue; }
    requests++;
    // ревью слияния U1 (M2): для response «ответ» — только сделанная работа; конец визита с исходом «отозван»/«отказ»/
    // «ушёл» — не ответ, он идёт по правилу ушедших ниже (дольше порога — «> порога», раньше — withdrawnEarly), как в
    // модели: ушедшие (reneged) в eventLog не попадают и ответом не считаются
    const mark = measure === 'wait' ? e.start : isDone(e) ? e.end : undefined;
    if (mark !== undefined) { const d = mark - e.arrival; delays.push(d / 3600); counted++; if (d > thrSec) over++; continue; }
    // ревью U1P1 (MED): сделано, а взятие не видно — ожидание не дольше «завершено − поступило»: в пределах порога —
    // точно «≤ порога»; дольше — неизвестно, не в сверке (`noStart`), а не «ждал до конца журнала»
    if (measure === 'wait' && e.end !== undefined && isDone(e)) { if (e.end - e.arrival <= thrSec) counted++; else noStart++; continue; }
    const left = e.end !== undefined && !isDone(e) ? e.end : undefined; // ушёл из очереди без взятия
    const seen = (left ?? cutoff) - e.arrival;
    if (seen > thrSec) { counted++; over++; } else if (left !== undefined) withdrawnEarly++; else openEarly++;
  }
  const s = stat(delays);
  const r4 = (x: number | null) => (x === null ? null : +x.toPrecision(4));
  return { share: counted > 0 ? over / counted : null, over, counted, requests, withdrawnEarly, openEarly, delays: { n: s.n, median: r4(s.median), p90: r4(s.p90), mean: r4(s.mean), cv: r4(s.cv) }, restoredSkipped, noStart };
}

const normName = (x: string): string => x.trim().toLowerCase().replace(/ё/g, 'е');

/** У-1: сверка с общим журналом событий (или журналом бота через адаптер — этап = вид задачи) */
export function checkForecastEvents(f: ForecastRec, evs: readonly JEvent[]): CheckRow {
  const { from, to } = windowOf(f);
  let last = -Infinity;
  for (const e of evs) for (const x of [e.arrival, e.start, e.end]) if (x !== undefined && x > last) last = x;
  const meas = measureOf(f);
  const spec = parseForecastMetric(f.metric);
  const approval = typeof spec !== 'string' && spec.steps === 'approval' && f.journalSteps === undefined;
  const names = new Set((f.journalSteps ?? f.steps).map(normName));
  // согласования: в журнале — этапы «<шаг>: согласование» (так их называет журнал визитов модели)
  const isStep = approval ? (s: string) => approvalOwner(s) !== null : (s: string) => names.has(normName(s));
  const m = eventsShare(evs, isStep, meas === 'wait' ? 'wait' : 'response', f.thresholdH * 3600, last, from, to);
  const { restoredSkipped, noStart, ...measured } = m;
  let first = Infinity;
  for (const e of evs) if (e.arrival < first) first = e.arrival;
  const hist = eventsShare(evs, isStep, meas === 'wait' ? 'wait' : 'response', f.thresholdH * 3600, from, -Infinity, from);
  const row = meas === undefined
    ? { ...verdictOf(f, measured, last), verdict: 'incomparable' as const, text: `не сверяется: прогноз меряет неизвестно что (measure «${String(f.measure)}»)` }
    : withNaive(verdictOf(f, measured, last), f, hist, from - first);
  const tails = [...(restoredSkipped > 0 ? [`восстановленных визитов не в сверке: ${restoredSkipped}`] : []), ...(noStart > 0 ? [`сделанных без видимого взятия дольше порога (ожидание неизвестно) не в сверке: ${noStart}`] : [])];
  return tails.length > 0 ? { ...row, text: `${row.text}; ${tails.join('; ')}` } : row;
}

/* ── аргументы ──────────────────────────────────────────────────────────────────── */

export const FORECAST_USAGE = 'usage: ops forecast record <net.json> --metric <wait|response>><порог><m|h|d>@<шаги|approval>|senior-unanswered-30m|senior-response-30m --horizon-days n --forecasts <прогнозы.jsonl> [--step id[,id…]] [--at ISO-дата] [--R n] [--seed n] [--warmup t] [--horizon t] [--out f]\n'
  + '       ops forecast check <прогнозы.jsonl> <journal.jsonl|события.csv> [--id <id прогноза>] [--out f]\n'
  // U2-П4: реестр прогнозов
  + '  реестр (U2-П4): файл прогнозов — append-only рядом с проектом клиента, у записи хэш и звено цепочки; окно с даты записи\n'
  + '  (без --at — с момента записи); --at в прошлом — «задним числом» (retro, в track record не идёт); вторая запись той же метрики\n'
  + '  на перекрывающееся окно — отказ. Без --metric — метрика последней записи реестра, иначе ' + DEFAULT_METRIC + ' (ответ позже 30 мин).\n'
  + '  check: попадание факта окна в 80 % интервал записи (pred), ошибка, track record — доля попаданий (95 % Уилсона), калибровка,\n'
  + '  смещение; критерий финала — ≥ 10 прогнозов, попадание ≥ 70 %, не «широкие» интервалы и модель точнее наивного «как раньше»\n'
  + '  (interval score; база — доля в журнале до окна). Объём окна и база — без дня недели и сезона.';

const NUM = { '--R': 'replications', '--seed': 'seed', '--warmup': 'warmup', '--horizon': 'horizon', '--horizon-days': 'horizonDays' } as const;
const INT = new Set(['--R', '--seed']);
const STR = new Set(['--metric', '--forecasts', '--step', '--at', '--id', '--out']);

interface FArgs { sub: 'record' | 'check'; pos: string[]; s: Record<string, string>; n: Partial<Record<(typeof NUM)[keyof typeof NUM], number>> }

export function parseForecastArgs(argv: readonly string[]): { ok: true; a: FArgs } | { ok: false; error: string } {
  const sub = argv[1];
  if (sub !== 'record' && sub !== 'check') return { ok: false, error: `ops forecast: подкоманда record | check, получено «${sub ?? ''}»` };
  const pos: string[] = []; const s: Record<string, string> = {}; const n: FArgs['n'] = {}; const seen = new Set<string>();
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    if (seen.has(a)) return { ok: false, error: `флаг ${a} повторён` };
    seen.add(a);
    const v = argv[i + 1];
    if (v === undefined || (v.startsWith('--') && v !== '-')) return { ok: false, error: `${a}: нужно значение` };
    i++;
    if (a in NUM) {
      if (sub !== 'record') return { ok: false, error: `${a} — только у forecast record` };
      if (!/^\d+(\.\d+)?$/.test(v) || (INT.has(a) && !/^\d+$/.test(v))) return { ok: false, error: `${a}: ожидалось ${INT.has(a) ? 'целое' : 'число'} ≥ 0, получено «${v}»` };
      n[NUM[a as keyof typeof NUM]] = Number(v);
    } else if (STR.has(a)) {
      const recOnly = ['--metric', '--forecasts', '--step', '--at'];
      if (sub === 'check' && recOnly.includes(a)) return { ok: false, error: `${a} — только у forecast record` };
      if (sub === 'record' && a === '--id') return { ok: false, error: '--id — только у forecast check' };
      s[a] = v;
    } else return { ok: false, error: `неизвестный флаг ${a}` };
  }
  if (sub === 'record') {
    if (pos.length !== 1) return { ok: false, error: `forecast record: нужна ровно одна модель, получено ${pos.length}` };
    // U2-П4: без --metric — метрика бизнеса из реестра или дефолт (решается в opsForecastMain, там виден файл)
    if (s['--metric'] !== undefined) {
      const m = parseForecastMetric(s['--metric']);
      if (typeof m === 'string') return { ok: false, error: m };
      if (Array.isArray(m.steps) && s['--step'] !== undefined) return { ok: false, error: `--step: шаги уже названы в метрике «${m.id}» — одно из двух` };
    }
    if (n.horizonDays === undefined || !(n.horizonDays > 0)) return { ok: false, error: 'forecast record: нужен срок проверки --horizon-days n > 0' };
    if (s['--forecasts'] === undefined) return { ok: false, error: 'forecast record: нужен файл прогнозов --forecasts <прогнозы.jsonl>' };
    if (s['--at'] !== undefined && Number.isNaN(Date.parse(s['--at']))) return { ok: false, error: `--at: ожидалась дата ISO (2026-11-25T12:00:00Z), получено «${s['--at']}»` };
    if ((n.replications ?? 2) < 2) return { ok: false, error: '--R: для интервала прогноза нужно ≥ 2 повторов' };
  } else if (pos.length !== 2) return { ok: false, error: `forecast check: нужны файл прогнозов и журнал, получено файлов ${pos.length}` };
  return { ok: true, a: { sub, pos, s, n } };
}

/** U2-П4: файл прогнозов как реестр — записи, их строки (непустые) и голова цепочки; битая цепочка — ошибка строкой */
export function readRegistry(text: string): { recs: ForecastRec[]; lines: string[]; head: ChainHead | null } | string {
  const out: ForecastRec[] = []; const kept: string[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (l === '') continue;
    let r: ForecastRec;
    try { r = JSON.parse(l) as ForecastRec; } catch { return `строка ${i + 1}: не JSON`; }
    if (r.kind !== FORECAST_KIND) return `строка ${i + 1}: не запись прогноза (kind ≠ ${FORECAST_KIND})`;
    out.push(r); kept.push(l);
  }
  const ch = verifyChain(kept, out as unknown as Array<Record<string, unknown>>);
  if (!ch.ok) return `запись ${ch.line}: цепочка реестра битая — ${ch.why}`;
  return { recs: out, lines: kept, head: ch.head };
}

/** U2-П4: `now` — часы регистрации (мс), для тестов; хаб передаёт три аргумента */
export async function opsForecastMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void, now: () => number = Date.now): Promise<number> {
  const p = parseForecastArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${FORECAST_USAGE}`); return emitDoc(envelope('error', opsMeta('forecast'), [issue('E_ARGS', p.error)]), '-', log, stdout); }
  const { sub, pos, s, n } = p.a;
  const out = s['--out'] ?? '-';
  const outErr = out === '-' ? null : outPathError(out);
  if (outErr !== null) return emitDoc(envelope('error', opsMeta(`forecast ${sub}`), [issue('E_ARGS', outErr)]), '-', log, stdout);
  const read = (f: string): string | OpsDoc => {
    try { return readFileSync(f, 'utf-8'); } catch (e) {
      const why = (e as { code?: unknown }).code;
      return envelope('error', opsMeta(`forecast ${sub}`, { file: basename(f) }), [issue('E_READ', `файл «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]);
    }
  };
  if (sub === 'record') {
    const file = pos[0]!; const fcFile = s['--forecasts']!;
    const text = read(file);
    if (typeof text !== 'string') return emitDoc(text, out, log, stdout);
    // файл прогнозов: битый не дописываем (дописанная строка спрятала бы порчу)
    let prevText = '';
    let reg: Exclude<ReturnType<typeof readRegistry>, string> = { recs: [], lines: [], head: null };
    if (existsSync(fcFile)) {
      const t = read(fcFile);
      if (typeof t !== 'string') return emitDoc(t, out, log, stdout);
      const chk = readRegistry(t);
      if (typeof chk === 'string') return emitDoc(envelope('invalid', opsMeta('forecast record'), [issue('E_FORECASTS', `файл прогнозов «${basename(fcFile)}» битый: ${chk} — не дописываю`)]), out, log, stdout);
      prevText = t; reg = chk;
    }
    // U2-П4: метрика промаха — флаг; нет — метрика бизнеса из реестра (последняя запись); реестр пуст — дефолт сервисного бизнеса
    const lastRec = reg.recs[reg.recs.length - 1];
    const metricFrom: 'flag' | 'registry' | 'default' = s['--metric'] !== undefined ? 'flag' : lastRec !== undefined ? 'registry' : 'default';
    const metricId = s['--metric'] ?? lastRec?.metric ?? DEFAULT_METRIC;
    const metricP = parseForecastMetric(metricId);
    if (typeof metricP === 'string') return emitDoc(envelope('error', opsMeta('forecast record'), [issue('E_ARGS', `метрика из реестра: ${metricP}`)]), out, log, stdout);
    if (metricFrom !== 'flag' && Array.isArray(metricP.steps) && s['--step'] !== undefined) return emitDoc(envelope('error', opsMeta('forecast record'), [issue('E_ARGS', `--step: шаги уже названы в метрике реестра «${metricP.id}» — уберите --step или задайте --metric`)]), out, log, stdout);
    const metric = metricP;
    const a: OpsRunArgs = { net: file, out: '-', full: false, ...(n.replications !== undefined ? { replications: n.replications } : {}), ...(n.seed !== undefined ? { seed: n.seed } : {}), ...(n.warmup !== undefined ? { warmup: n.warmup } : {}), ...(n.horizon !== undefined ? { horizon: n.horizon } : {}) };
    // ревью u2p4 п.8: метрика из реестра — вместе с шагами: пресет/@approval с явными шагами (--step) повторяет их
    const regSteps = metricFrom === 'registry' && metric.steps === 'approval' && lastRec!.steps.length > 0 && !lastRec!.steps.every((x) => x.endsWith(': согласование')) ? [...lastRec!.steps] : undefined;
    const steps = s['--step'] !== undefined ? s['--step'].split(',').map((x) => x.trim()).filter((x) => x !== '') : regSteps;
    const r = await forecastFromModel(text, file, metric, steps, a, n.horizonDays! * 24);
    if (!r.ok) return emitDoc(r.doc, out, log, stdout);
    const nowMs = now();
    const at = new Date(s['--at'] !== undefined ? Date.parse(s['--at']) : nowMs);
    const retro = at.getTime() / 1000 < nowMs / 1000 - RETRO_GRACE_SEC;
    const sha = createHash('sha256').update(text, 'utf8').digest('hex');
    const body: ForecastRec = {
      kind: FORECAST_KIND, v: 1, id: `${metric.id}@${at.toISOString().slice(0, 16)}#${sha.slice(0, 8)}`,
      metric: metric.id, label: metric.label, thresholdH: metric.thresholdH, measure: metric.measure,
      value: +r.value.toPrecision(4), lo: +r.lo.toPrecision(4), hi: +r.hi.toPrecision(4), perRep: r.perRep.map((x) => +x.toPrecision(4)),
      recordedAt: at.toISOString(), horizonDays: n.horizonDays!, checkAfter: new Date(at.getTime() + n.horizonDays! * 86400_000).toISOString(),
      model: { file: basename(file), sha256: sha }, steps: r.steps, run: r.run,
      modelUnit: r.unit, thresholdModel: +r.thrModel.toPrecision(6),
      ...(r.journalSteps !== undefined ? { journalSteps: r.journalSteps } : {}),
      // U2-П4: реестр
      ...(r.pred !== undefined && typeof r.pred !== 'string' ? { pred: r.pred } : {}),
      registeredAt: new Date(nowMs).toISOString(), retro, seq: reg.recs.length + 1,
      prev: reg.recs.length > 0 ? lineHash(reg.lines[reg.lines.length - 1]!, reg.recs[reg.recs.length - 1] as unknown as Record<string, unknown>) : null,
    };
    // U2-П4: прогноз на окно один — вторая запись той же метрики на перекрывающееся окно не пишется
    const dup = reregistration(reg.recs, body);
    if (dup !== null) return emitDoc(envelope('refused', opsMeta('forecast record', { file: basename(file), forecasts: basename(fcFile) }), [issue('E_REREGISTER', `на это окно (${body.recordedAt.slice(0, 16)} + ${body.horizonDays} дн) метрика «${metric.id}» уже зарегистрирована: «${dup.id}» — прогноз после регистрации не меняется; новый прогноз — на следующее окно`)]), out, log, stdout);
    const rec: ForecastRec = { ...body, hash: recordHash(body as unknown as Record<string, unknown>) };
    const warns = [
      ...(metricFrom === 'default' ? [warnIssue('E_DEFAULT_METRIC', `метрика не задана, в реестре записей нет — взята метрика по умолчанию для сервисного бизнеса «${DEFAULT_METRIC}» (ответ позже 30 мин на шагах согласования); метрика бизнеса — --metric <wait|response>><порог>@<шаги>`)] : []),
      ...(typeof r.pred === 'string' ? [warnIssue('E_PRED_SHORT', `предсказательного интервала окна нет: ${r.pred}; такой прогноз в track record не идёт`)] : []),
      ...(r.unit.assumed ? [warnIssue('E_TIME_UNIT', `единица времени модели не записана (costs.unitsPerWeek) — принят час: порог ${metric.thresholdH} ч = ${r.thrModel} ед. модели`, '/net/costs/unitsPerWeek')] : []),
      ...(metric.measure !== 'response' && metric.steps === 'approval' ? [warnIssue('E_MEASURE', `«${metric.id}» меряет ожидание до начала решения — журнал бота меряет запрос → решение; forecast check такой прогноз не сверит (incomparable), для проверки — senior-response-30m`)] : []),
    ];
    const sep = prevText === '' || prevText.endsWith('\n') ? '' : '\n';
    try { writeAtomic(fcFile, prevText + sep + JSON.stringify(rec) + '\n'); } catch (e) { log(`ops: прогноз не записан в ${fcFile}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
    log(`ops: прогноз «${metric.label}»: ${pct(rec.value)} [${pct(rec.lo)}; ${pct(rec.hi)}] по ${r.run.replications} повторам; шаги: ${r.steps.join(', ')}; проверить после ${rec.checkAfter.slice(0, 16)} → ${fcFile}`);
    // U2-П4
    if (rec.pred !== undefined) log(`ops: ${pct(rec.pred.level)} интервал факта окна: [${pct(rec.pred.lo)}; ${pct(rec.pred.hi)}] (${rec.pred.windows} окон прогона, медиана ${rec.pred.medianN} визитов в окне)`);
    log(`ops: реестр: запись №${rec.seq}, хэш ${rec.hash!.slice(0, 12)}…${metricFrom === 'registry' ? `; метрика — из реестра (${metric.id})` : ''}${retro ? '; окно началось ДО регистрации — задним числом (retro), в track record не идёт' : ''}`);
    for (const w of warns) log(`ops: ${w.text}`);
    return emitDoc(envelope('ok', opsMeta('forecast record', { file: basename(file), forecasts: basename(fcFile) }), [], warns, rec), out, log, stdout);
  }
  // check
  const [fcFile, jFile] = pos as [string, string];
  const fcText = read(fcFile);
  if (typeof fcText !== 'string') return emitDoc(fcText, out, log, stdout);
  const jText = read(jFile);
  if (typeof jText !== 'string') return emitDoc(jText, out, log, stdout);
  const meta = opsMeta('forecast check', { forecasts: basename(fcFile), file: basename(jFile) });
  const regR = readRegistry(fcText); // U2-П4: с проверкой цепочки реестра
  if (typeof regR === 'string') return emitDoc(envelope('invalid', meta, [issue('E_FORECASTS', `файл прогнозов битый: ${regR}`)]), out, log, stdout);
  const fcs = regR.recs;
  const pick = s['--id'] !== undefined ? fcs.filter((f) => f.id === s['--id']) : fcs;
  if (pick.length === 0) return emitDoc(envelope('refused', meta, [issue('E_FORECASTS', s['--id'] !== undefined ? `прогноза «${s['--id']}» в файле нет` : 'в файле прогнозов нет ни одной записи')]), out, log, stdout);
  let rows: CheckRow[];
  if (isBotJournal(jText)) {
    const chain = verifyBotJournal(jText);
    if (!chain.ok) return emitDoc(envelope('refused', meta, [issue('E_CHAIN', `цепочка журнала битая: строка ${chain.line} — ${chain.why}; сверять не по чему`, `/line/${chain.line}`)]), out, log, stdout);
    if (chain.records.length === 0) return emitDoc(envelope('refused', meta, [issue('E_EMPTY', 'журнал пуст — сверять не с чем')]), out, log, stdout);
    const reqs = approvalRequests(chain.records);
    // пресеты «старшего» — по запросам согласования (как было); метрика-шаблон — через адаптер (этап = вид задачи)
    let evs: JEvent[] | undefined;
    rows = pick.map((f) => {
      const spec = parseForecastMetric(f.metric);
      if (typeof spec !== 'string' && spec.steps === 'approval' && f.journalSteps === undefined) return checkForecast(f, chain.records, reqs);
      evs ??= botEvents(lifecycles(chain.records).cycles);
      return checkForecastEvents(f, evs);
    });
  } else {
    const ev = readEventsCsv(jText);
    if ('error' in ev) return emitDoc(envelope('invalid', meta, [issue('E_EVENTS', `общий журнал событий не разобран: ${ev.error}`)]), out, log, stdout);
    if (ev.events.length === 0) return emitDoc(envelope('refused', meta, [issue('E_EMPTY', 'журнал пуст — сверять не с чем')]), out, log, stdout);
    if (!ev.iso) return emitDoc(envelope('refused', meta, [issue('E_TIME', 'время в журнале — числа без даты: окно прогноза (дата записи + срок) к нему не приложить — нужен журнал с датой-временем (ISO)')]), out, log, stdout);
    rows = pick.map((f) => checkForecastEvents(f, ev.events));
  }
  // U2-П4: реестр — зарегистрирован ли (есть хэш цепочки), задним ли числом; track record по сверенным
  rows = rows.map((r, i) => {
    const f = pick[i]!;
    // ревью u2p4 (блок 2): объём окна журнала против медианы визитов окна в модели
    const vm = f.pred !== undefined && (r.verdict === 'match' || r.verdict === 'miss') && volumeMismatch(r.measured.counted, f.pred.medianN);
    return { ...r, registered: typeof f.hash === 'string', retro: f.retro === true, ...(vm ? { volume: 'mismatch' as const, text: `${r.text}; объём окна несопоставим с моделью: в журнале ${r.measured.counted} визитов, в модели медиана ${f.pred!.medianN} — в track record промах (объём сравнивается с медианой окна модели БЕЗ дня недели и сезона: окно выходного против модели будней — тоже «несопоставимо»)` } : {}) };
  });
  const track = trackRecord(rows.map((r, i) => ({ id: r.id, verdict: r.verdict, forecast: r.forecast, share: r.measured.share, registered: r.registered!, retro: r.retro!, counted: r.measured.counted, ...(typeof r.naive === 'object' ? { is: { model: r.naive.isModel, naive: r.naive.isNaive } } : {}), ...(pick[i]!.pred !== undefined ? { medianN: pick[i]!.pred!.medianN } : {}), ...(r.pred !== undefined ? { pred: r.pred } : {}) })), regR.head);
  for (const r of rows) log(`ops: ${r.id}: ${r.text}`);
  log(`ops: track record: ${track.final.text}`);
  log(`ops: калибровка: ${track.calibration.text}`);
  log(`ops: точность: ${track.skill.text}`);
  // повторное ревью u2p4 (B2): названо вслух
  log('ops: допущения сверки: объём окна и наивная база — без дня недели и сезона (окна разных дней недели сравниваются с одной медианой модели и одной долей истории); окна сверяются как независимые (Б-763)');
  log(`ops: ${track.bias.text}`);
  log(`ops: ${excludedText(track)}${track.head !== null ? `; голова реестра: №${track.head.seq} ${track.head.hash.slice(0, 12)}…` : ''}`);
  const CODE: Partial<Record<Verdict, string>> = { early: 'E_EARLY', 'no-data': 'E_NO_DATA', incomparable: 'E_MEASURE' };
  const warns = rows.flatMap((r) => (CODE[r.verdict] !== undefined ? [warnIssue(CODE[r.verdict]!, `${r.id}: ${r.text}`)] : r.noise?.withinNoise === true ? [warnIssue('E_NOISE', `${r.id}: промах в пределах шума выборки (журнал ${r.measured.over} из ${r.measured.counted}, 95 % [${pct(r.noise.lo)}; ${pct(r.noise.hi)}])`)] : []));
  return emitDoc(envelope('ok', meta, [], warns, { checks: rows, tolerance: MATCH_TOL, trackRecord: track }), out, log, stdout);
}
