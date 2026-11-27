/**
 * Forecast registry (track record): `ops forecast record` writes a forecast BEFORE the fact into an append-only file
 * next to the client's project; `ops forecast check` compares it with the fact of the window and summarises the hits.
 *
 * Registry record (`v: 1` as before, plus registry fields): `registeredAt` — the real clock at write time (not `--at`),
 * `seq` — number in the registry, `prev` — hash of the previous line, `hash` — sha256 of the canonical record without
 * `hash`. The chain catches edits and back-dated insertions; appending to the tail is normal. A tail ERASED completely
 * is not caught (there is no outside anchor) — the check prints the registry head (`seq`, `hash`), which should be
 * handed to the client together with the forecast.
 *
 * "Back-dated" means the forecast window started before registration (`--at` in the past): such a record is written
 * (backtest) but marked `retro` and excluded from the track record. Re-registration — a second record of the same
 * metric with an overlapping window (any model) — is refused: one forecast per window, no fixing it after the fact.
 *
 * A hit is the fact of the window inside the PREDICTIVE interval of the record (`pred`, 80 % by default): quantiles of
 * the metric shares over windows of the same length in the model run (replications × windows). The interval includes
 * the sampling noise of a window, not only the uncertainty of the mean (the t-CI `lo..hi` over replications almost
 * never catches the fact of a single window). Calibration — hit rate against the interval level (an 80 % interval
 * should catch ~80 %; 95 % Wilson interval of the rate); bias — mean (fact − forecast) with a 95 % t-CI.
 */
import { createHash } from 'node:crypto';
import { confidenceIntervalT, quantile } from '@ops/analytic';

/** default level of the predictive interval */
export const PRED_LEVEL = 0.8;
/** minimum number of windows in the model run for a predictive interval */
export const PRED_MIN_WINDOWS = 10;
/** the forecast window may start no earlier than registration minus this clock allowance (s) */
export const RETRO_GRACE_SEC = 60;
/** final acceptance criterion: number of counted forecasts and hit rate */
export const FINAL_MIN_N = 10;
export const FINAL_MIN_HIT = 0.7;
/** default miss metric of a service business: response (wait + work) later than 30 min at approval steps */
export const DEFAULT_METRIC = 'response>30m@approval';
/**
 * An uninformative interval does not count towards the final criterion. Width ≥ 0.5 of a share: an 80 % interval that
 * covers half of the whole [0; 1] scale "hits" for almost any outcome and says nothing about the model (for comparison:
 * for a share of ~50 % with 30 visits per window the 80 % interval of pure noise is ≈ 0.23 wide). A degenerate [0; 0]
 * or [1; 1] is a metric whose outcome is known in advance (threshold beyond or below any wait) — the hit is a tautology.
 */
export const PRED_MAX_WIDTH = 0.5;
/** fewer than 5 visits with a known outcome in the window — the share moves in steps ≥ 20 pp, not a check (not counted) */
export const MIN_WINDOW_VISITS = 5;
/**
 * The window volume is incomparable with the model: journal visits outside [model median / 2; × 2] AND further than
 * 3·√median from it (Poisson volume noise ~√n, 3σ is not chance). Such a record is counted as a MISS: the model failed
 * to describe the flow of the window, and excluding it would hide a model error.
 */
export const VOLUME_RATIO = 2;
export const VOLUME_Z = 3;

/**
 * The criterion above checks CALIBRATION (an honest 80 % interval of any width < 0.5 catches ~80 %), not ACCURACY.
 * So the final criterion also requires "the model beats a naive forecast": the mean interval score (Gneiting–Raftery
 * 2007, a strictly proper rule for a central interval: width + penalty 2/α when the fact falls outside) of the model
 * is LOWER than that of a naive baseline on the same windows. The naive baseline is what the owner would say without
 * a model: "same as before" — the metric share in the journal BEFORE the window (whole history from the journal start,
 * visit outcome as known at the window start) with window sampling noise (80 % Wilson at the expected number of window
 * visits from history). The baseline exists if the history is ≥ the window length and has ≥ NAIVE_MIN_HIST visits.
 * Fewer than FINAL_MIN_N windows with a baseline — "not verified", the final criterion is NOT met.
 */
export const NAIVE_MIN_HIST = 20;
/** z of the central interval of the given level (0.8 → 1.2816) */
const zOf = (level: number): number => (Math.abs(level - 0.8) < 1e-9 ? 1.2815515655446004 : Math.abs(level - 0.9) < 1e-9 ? 1.6448536269514722 : Math.abs(level - 0.95) < 1e-9 ? 1.959963984540054 : 1.2815515655446004);
/** interval score of the central interval of the given level (lower is better) */
export function intervalScore(lo: number, hi: number, x: number, level: number): number {
  const a = 1 - level;
  return (hi - lo) + (2 / a) * Math.max(0, lo - x) + (2 / a) * Math.max(0, x - hi);
}
/** naive baseline of a window: history share p, n history visits, history and window length (s) → interval or a reason */
export function naiveBase(p: number | null, histN: number, histSec: number, windowSec: number, level: number): { share: number; n: number; lo: number; hi: number } | string {
  if (!(histSec >= windowSec - 1e-9)) return `история журнала до окна короче окна`;
  if (p === null || histN < NAIVE_MIN_HIST) return `в истории до окна < ${NAIVE_MIN_HIST} визитов с известным исходом`;
  const n = Math.max(1, histN * windowSec / histSec);
  const w = wilsonCi(p * n, n, zOf(level));
  return { share: +p.toPrecision(4), n: +n.toPrecision(4), lo: +w.lo.toPrecision(4), hi: +w.hi.toPrecision(4) };
}

/** the interval is informative: no wider than PRED_MAX_WIDTH and not degenerate at 0 or 1 */
export const informative = (p: { lo: number; hi: number }): boolean => p.hi - p.lo < PRED_MAX_WIDTH - 1e-12 && !(p.hi - p.lo < 1e-12 && (p.lo <= 1e-12 || p.hi >= 1 - 1e-12));
/** the journal volume is incomparable with the median number of window visits in the model */
export const volumeMismatch = (counted: number, medianN: number): boolean =>
  medianN > 0 && (counted > medianN * VOLUME_RATIO || counted < medianN / VOLUME_RATIO) && Math.abs(counted - medianN) > VOLUME_Z * Math.sqrt(medianN);

export interface PredInterval { level: number; lo: number; hi: number; windows: number; windowLen: number; medianN: number }

/** predictive interval of level `level` from window shares (≥ PRED_MIN_WINDOWS); otherwise the refusal reason as a string */
export function predInterval(shares: readonly number[], ns: readonly number[], level: number, windowLen: number): PredInterval | string {
  if (shares.length < PRED_MIN_WINDOWS) return `окон длины прогноза в прогоне ${shares.length} < ${PRED_MIN_WINDOWS} — удлините прогон (--horizon) или сократите срок (--horizon-days)`;
  const s = [...shares].sort((a, b) => a - b);
  const a = (1 - level) / 2;
  const r4 = (x: number) => +x.toPrecision(4);
  const sn = [...ns].sort((x, y) => x - y);
  return { level, lo: r4(quantile(s, a)), hi: r4(quantile(s, 1 - a)), windows: s.length, windowLen: +windowLen.toPrecision(6), medianN: quantile(sn, 0.5) };
}

/* ── registry chain ──────────────────────────────────────────────────────────────── */

const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** record hash: sha256 of the record JSON without the `hash` field (key order as written) */
export function recordHash(rec: Record<string, unknown>): string {
  const { hash: _h, ...body } = rec;
  return sha(JSON.stringify(body));
}

/** hash of a registry line as a chain link: `hash` for a hashed record, sha256 of the line itself for an old one */
export const lineHash = (line: string, rec: Record<string, unknown>): string => (typeof rec.hash === 'string' ? rec.hash : sha(line));

export interface ChainHead { seq: number; hash: string }

/**
 * Chain check over lines (empty ones skipped): for a record with `hash` the hash matches, `prev` = link of the previous
 * line, `seq` = line number (from 1). Old records without a hash pass as is (protected by the next hashed one). Error — a string.
 */
export function verifyChain(lines: readonly string[], recs: ReadonlyArray<Record<string, unknown>>): { ok: true; head: ChainHead | null } | { ok: false; line: number; why: string } {
  let prev: string | null = null;
  let head: ChainHead | null = null;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]!;
    if (typeof r.hash === 'string') {
      if (recordHash(r) !== r.hash) return { ok: false, line: i + 1, why: 'хэш записи не сходится — запись правлена после регистрации' };
      if (r.prev !== prev) return { ok: false, line: i + 1, why: 'звено не сходится с предыдущей строкой — строка вставлена, удалена или переставлена' };
      if (r.seq !== i + 1) return { ok: false, line: i + 1, why: `номер в реестре ${String(r.seq)} ≠ ${i + 1}` };
      head = { seq: i + 1, hash: r.hash };
    }
    prev = lineHash(lines[i]!, r);
  }
  return { ok: true, head };
}

/* ── re-registration ─────────────────────────────────────────────────────────────── */

/**
 * A repeat is detected by PARSED meaning, not by the metric string. Strictly: one window — one forecast per visit
 * population. Conflict: the windows overlap AND the step sets (normalised ids / "<step>: approval" names from `steps`)
 * intersect — regardless of measure and threshold. Rationale: the track record treats forecasts as independent trials;
 * two forecasts over shared visits in shared time are one bet written twice (threshold synonym `30m`/`0.5h`,
 * neighbouring threshold, `wait` next to `response`, `--step a` next to `a,b`): that inflates n and lets one pick the
 * convenient variant after the fact. A different metric on the same visits needs a separate registry (track record).
 * Back-dated (`retro`) records and old unhashed ones are out of the count — they neither block nor get blocked.
 */
interface WinRec { id: string; metric: string; recordedAt: string; horizonDays: number; steps?: string[]; journalSteps?: string[]; retro?: boolean; hash?: string }
const win = (f: WinRec): { from: number; to: number } => { const from = Date.parse(f.recordedAt) / 1000; return { from, to: from + f.horizonDays * 86400 }; };
const normStep = (x: string): string => x.trim().toLowerCase().replace(/ё/g, 'е');
/**
 * The repeat key is the JOURNAL POPULATION that `check` actually compares against, not step ids:
 *  — an approval metric (senior preset or `@approval` template) without `journalSteps` is checked against ALL approval
 *    requests (bot journal — `approvalRequests`, generic journal — stages named "<step>: approval"), with or without
 *    `--step` — the constant key APPROVAL_POP; it intersects any approval step by name;
 *  — a template with its own steps is checked against journal stages by step id OR label (`journalSteps`) — key = the
 *    normalised union `journalSteps ∪ steps` (a model copy with a new id and the same label is the same population).
 * The approval-metric detector mirrors the parsing in `parseForecastMetric` (a test pins the match) without importing
 * it (ops-forecast imports this module).
 */
export const APPROVAL_POP = '@approval';
const APPROVAL_PRESETS = new Set(['senior-unanswered-30m', 'senior-response-30m']);
export const isApprovalMetric = (metric: string): boolean => APPROVAL_PRESETS.has(metric) || /^(wait|response)>[^@]*@approval$/.test(metric);
/** journal stage name is an approval step ("<step>: approval" of the model, spelled in Russian, or a hidden id with the separator) */
const isApprovalName = (x: string): boolean => APPROVAL_POP === x || x.endsWith(': согласование') || x.includes('~согласование~'); // MARK from logic/approval.ts

/** journal population that check compares the record against */
export function journalPopulation(f: Pick<WinRec, 'metric' | 'steps' | 'journalSteps'>): Set<string> {
  if (isApprovalMetric(f.metric) && f.journalSteps === undefined) return new Set([APPROVAL_POP]);
  return new Set([...(f.journalSteps ?? []), ...(f.steps ?? [])].map(normStep));
}
const popsMeet = (a: Set<string>, b: Set<string>): boolean => {
  for (const x of a) if (b.has(x)) return true;
  if (a.has(APPROVAL_POP)) for (const x of b) if (isApprovalName(x)) return true;
  if (b.has(APPROVAL_POP)) for (const x of a) if (isApprovalName(x)) return true;
  return false;
};

/** an already registered (hashed, not back-dated) forecast with an overlapping window and a shared journal population — or null */
export function reregistration(existing: readonly WinRec[], rec: WinRec): WinRec | null {
  if (rec.retro === true) return null;
  const w = win(rec);
  const mine = journalPopulation(rec);
  for (const e of existing) {
    if (e.retro === true || typeof e.hash !== 'string') continue;
    const x = win(e);
    if (!(x.from < w.to && w.from < x.to)) continue;
    if (popsMeet(journalPopulation(e), mine)) return e;
  }
  return null;
}

/* ── track record ────────────────────────────────────────────────────────────────── */

export interface TrackRow {
  id: string; verdict: string; forecast: number; share: number | null;
  pred?: { level: number; lo: number; hi: number }; registered: boolean; retro: boolean;
  /** visits with a known outcome in the journal window and the median window visits in the model (pred.medianN) */
  counted?: number; medianN?: number;
  /** interval score of the model and of the naive baseline on this window (absent — no baseline) */
  is?: { model: number; naive: number };
}

export interface TrackRecord {
  /** records in the check; `n` of them are counted */
  total: number; n: number;
  excluded: { unregistered: number; retro: number; noPred: number; early: number; noData: number; incomparable: number; uninformative: number; lowVolume: number };
  /** counted as a miss: the window volume is incomparable with the model */
  volumeMismatch: number;
  hits: number; hitRate: number | null; hitCi: { lo: number; hi: number } | null;
  calibration: { nominal: number | null; coverage: number | null; ci: { lo: number; hi: number } | null; below: number; above: number; verdict: 'consistent' | 'narrow' | 'wide' | 'too-few' | 'none'; text: string };
  bias: { mean: number | null; ci: { lo: number; hi: number } | null; mae: number | null; text: string };
  final: { minN: number; minHitRate: number; passed: boolean; text: string };
  /** model versus the naive baseline by interval score on the counted windows that have a baseline */
  skill: { n: number; model: number | null; naive: number | null; diffCi: { lo: number; hi: number } | null; verdict: 'better' | 'worse' | 'not-checked'; text: string };
  head: ChainHead | null;
}

const pct = (x: number | null): string => (x === null ? '—' : `${Math.round(x * 1000) / 10} %`);
const pp = (x: number): string => `${x >= 0 ? '+' : ''}${Math.round(x * 1000) / 10} п.п.`;

/** 95 % Wilson interval of the share k out of n (n > 0) — same formula as in the check (ops-forecast.wilson) */
export function wilsonCi(k: number, n: number, z = 1.96): { lo: number; hi: number } {
  const p = k / n; const z2 = z * z;
  const c = (p + z2 / (2 * n)) / (1 + z2 / n);
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { lo: Math.max(0, c - h), hi: Math.min(1, c + h) };
}

/** whether the fact fell into the predictive interval (bounds inclusive) */
export const inPred = (share: number, p: { lo: number; hi: number }): boolean => share >= p.lo - 1e-12 && share <= p.hi + 1e-12;

export function trackRecord(rows: readonly TrackRow[], head: ChainHead | null): TrackRecord {
  const ex = { unregistered: 0, retro: 0, noPred: 0, early: 0, noData: 0, incomparable: 0, uninformative: 0, lowVolume: 0 };
  const inCount: Array<TrackRow & { share: number; pred: NonNullable<TrackRow['pred']> }> = [];
  for (const r of rows) {
    if (!r.registered) { ex.unregistered++; continue; }
    if (r.retro) { ex.retro++; continue; }
    if (r.verdict === 'early') { ex.early++; continue; }
    if (r.verdict === 'incomparable') { ex.incomparable++; continue; }
    if (r.verdict === 'no-data' || r.share === null) { ex.noData++; continue; }
    if (r.pred === undefined) { ex.noPred++; continue; }
    if (!informative(r.pred)) { ex.uninformative++; continue; }
    if (r.counted !== undefined && r.counted < MIN_WINDOW_VISITS) { ex.lowVolume++; continue; }
    inCount.push(r as TrackRow & { share: number; pred: NonNullable<TrackRow['pred']> });
  }
  const n = inCount.length;
  const mism = (r: TrackRow) => r.counted !== undefined && r.medianN !== undefined && volumeMismatch(r.counted, r.medianN);
  const volumeMism = inCount.filter(mism).length;
  const hits = inCount.filter((r) => !mism(r) && inPred(r.share, r.pred)).length;
  const below = inCount.filter((r) => r.share < r.pred.lo - 1e-12).length;
  const above = inCount.filter((r) => r.share > r.pred.hi + 1e-12).length;
  const hitRate = n > 0 ? hits / n : null;
  const hitCi = n > 0 ? wilsonCi(hits, n) : null;
  const r4 = (x: number) => +x.toPrecision(4);
  const nominal = n > 0 ? inCount.reduce((s, r) => s + r.pred.level, 0) / n : null;
  let calVerdict: TrackRecord['calibration']['verdict'] = 'none';
  let calText = 'в счёте нет ни одного прогноза — калибровку не по чему судить';
  if (n > 0 && nominal !== null && hitCi !== null) {
    const where = `${hits} из ${n} фактов внутри ${pct(nominal)} интервалов (${pct(hitRate)}, 95 % [${pct(hitCi.lo)}; ${pct(hitCi.hi)}]); ниже интервала ${below}, выше ${above}`;
    if (n < FINAL_MIN_N) { calVerdict = 'too-few'; calText = `${where} — прогнозов меньше ${FINAL_MIN_N}, о калибровке судить рано`; }
    else if (nominal >= hitCi.lo - 1e-12 && nominal <= hitCi.hi + 1e-12) { calVerdict = 'consistent'; calText = `${where} — согласуется с уровнем ${pct(nominal)}`; }
    else if (hitRate! < nominal) { calVerdict = 'narrow'; calText = `${where} — интервалы УЗКИЕ: ловят меньше заявленного${above > below ? ' (факт чаще выше — модель занижает)' : below > above ? ' (факт чаще ниже — модель завышает)' : ''}`; }
    else { calVerdict = 'wide'; calText = `${where} — интервалы ШИРОКИЕ: ловят больше заявленного, прогноз осторожнее, чем нужно`; }
  }
  const errs = inCount.map((r) => r.share - r.forecast);
  const mean = n > 0 ? errs.reduce((s, x) => s + x, 0) / n : null;
  const ci = n >= 2 ? confidenceIntervalT(errs) : null;
  const mae = n > 0 ? errs.reduce((s, x) => s + Math.abs(x), 0) / n : null;
  const biasText = mean === null ? 'смещение: прогнозов в счёте нет'
    : ci === null ? `смещение (факт − прогноз): ${pp(mean)} по одному прогнозу — интервала нет`
      : `смещение (факт − прогноз): ${pp(mean)}, 95 % [${pp(ci.lo)}; ${pp(ci.hi)}]${ci.lo > 0 ? ' — модель систематически ЗАНИЖАЕТ' : ci.hi < 0 ? ' — модель систематически ЗАВЫШАЕТ' : ' — систематического смещения не видно'}; средняя |ошибка| ${pp(mae!).replace('+', '')}`;
  // accuracy against the naive baseline
  const sk = inCount.filter((r) => r.is !== undefined);
  const skM = sk.length > 0 ? sk.reduce((s2, r) => s2 + r.is!.model, 0) / sk.length : null;
  const skB = sk.length > 0 ? sk.reduce((s2, r) => s2 + r.is!.naive, 0) / sk.length : null;
  const skCi = sk.length >= 2 ? confidenceIntervalT(sk.map((r) => r.is!.model - r.is!.naive)) : null;
  const skVerdict: TrackRecord['skill']['verdict'] = sk.length < FINAL_MIN_N ? 'not-checked' : skM! < skB! - 1e-12 ? 'better' : 'worse';
  const f3 = (x: number) => String(+x.toFixed(3)).replace('.', ',');
  const skText = skVerdict === 'not-checked'
    ? `точность против наивного прогноза НЕ проверена: наивная база (доля в журнале до окна) есть у ${sk.length} окон в счёте из нужных ${FINAL_MIN_N}`
    : `interval score модели ${f3(skM!)} против наивного «как раньше» ${f3(skB!)} (${sk.length} окон; меньше — лучше; 95 % разности [${f3(skCi!.lo)}; ${f3(skCi!.hi)}]) — модель ${skVerdict === 'better' ? 'точнее' : 'НЕ точнее'} наивного прогноза`;
  // "wide" intervals (catching more than declared) are a way to collect hits; they do not satisfy the final criterion
  const calibOk = n >= FINAL_MIN_N && hitRate !== null && hitRate >= FINAL_MIN_HIT - 1e-12 && calVerdict !== 'wide';
  const passed = calibOk && skVerdict === 'better';
  const crit = `критерий финала (≥ ${FINAL_MIN_N} прогнозов, попадание ≥ ${pct(FINAL_MIN_HIT)})`;
  const crit2 = `${crit} и модель точнее наивного прогноза`;
  const finalText = passed
    ? `${crit2}: ВЫПОЛНЕН — ${n} прогнозов, попало ${hits} (${pct(hitRate)}, 95 % Уилсона [${pct(hitCi!.lo)}; ${pct(hitCi!.hi)}]); ${skText}`
    : calibOk
      ? `${crit2}: НЕ выполнен — попало ${hits} из ${n} (${pct(hitRate)}), но ${skText}`
    : n < FINAL_MIN_N
      ? `${crit}: НЕ выполнен — в счёте ${n} прогнозов из нужных ${FINAL_MIN_N}${n > 0 ? `, попало ${hits} (${pct(hitRate)})` : ''}`
      : hitRate !== null && hitRate >= FINAL_MIN_HIT - 1e-12
        ? `${crit}: НЕ выполнен — попало ${hits} из ${n} (${pct(hitRate)}), но интервалы ШИРОКИЕ (ловят больше заявленного ${pct(nominal)}) — попадания набраны осторожностью, а не точностью`
        : `${crit}: НЕ выполнен — попало ${hits} из ${n} (${pct(hitRate)} < ${pct(FINAL_MIN_HIT)})`;
  return {
    total: rows.length, n, excluded: ex, volumeMismatch: volumeMism, hits, hitRate: hitRate === null ? null : r4(hitRate), hitCi: hitCi === null ? null : { lo: r4(hitCi.lo), hi: r4(hitCi.hi) },
    calibration: { nominal: nominal === null ? null : r4(nominal), coverage: hitRate === null ? null : r4(hitRate), ci: hitCi === null ? null : { lo: r4(hitCi.lo), hi: r4(hitCi.hi) }, below, above, verdict: calVerdict, text: calText },
    bias: { mean: mean === null ? null : r4(mean), ci: ci === null ? null : { lo: r4(ci.lo), hi: r4(ci.hi) }, mae: mae === null ? null : r4(mae), text: biasText },
    final: { minN: FINAL_MIN_N, minHitRate: FINAL_MIN_HIT, passed, text: finalText },
    skill: { n: sk.length, model: skM === null ? null : r4(skM), naive: skB === null ? null : r4(skB), diffCi: skCi === null ? null : { lo: r4(skCi.lo), hi: r4(skCi.hi) }, verdict: skVerdict, text: skText },
    head,
  };
}

/** the "not counted" line for the log */
export function excludedText(t: TrackRecord): string {
  const e = t.excluded;
  const parts = [
    e.unregistered > 0 ? `без регистрации в реестре (нет хэша) ${e.unregistered}` : '',
    e.retro > 0 ? `задним числом (окно раньше регистрации) ${e.retro}` : '',
    e.early > 0 ? `окно не закрыто ${e.early}` : '',
    e.noData > 0 ? `нет данных в окне ${e.noData}` : '',
    e.incomparable > 0 ? `не сверяется ${e.incomparable}` : '',
    e.noPred > 0 ? `без предсказательного интервала ${e.noPred}` : '',
    e.uninformative > 0 ? `неинформативный интервал (ширина ≥ ${PRED_MAX_WIDTH} или вырожден в 0/1) ${e.uninformative}` : '',
    e.lowVolume > 0 ? `в окне < ${MIN_WINDOW_VISITS} визитов ${e.lowVolume}` : '',
  ].filter((x) => x !== '');
  const mm = t.volumeMismatch > 0 ? `; в счёте как промах — объём окна несопоставим с моделью: ${t.volumeMismatch}` : '';
  return (parts.length > 0 ? `не в счёте: ${parts.join('; ')}` : 'не в счёте: нет') + mm;
}
