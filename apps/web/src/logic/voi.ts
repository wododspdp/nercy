/**
 * Value of information for a DECISION (`ops readiness --voi`). The heuristic
 * "spread × source weight" (`robustness.ts`, `MeasureItem.score`) answers "what moves the result most"; the question here is
 * different — "which measurement can CHANGE THE CHOICE between variants, and what does it cost not to know the number".
 *
 *   • Decision — the same rule `ops compare` prints: a variant is recommended only if it is better than the baseline significantly
 *     and materially (`materialVerdict`, threshold `--min-effect`); among those — the best by mean; otherwise "keep the baseline".
 *   • Unmeasured numbers — those whose mark is not `measured` and that are not confirmed by the journal. The range comes from the mark (min–max); no range —
 *     an ASSUMPTION of ±`VOI_DEFAULT_REL` (labelled as such in the output). Dead numbers (with no effect in the simulation) are left out,
 *     with a reason.
 *   • Screening: the number at BOTH edges of its range (one at a time, the rest as in the model) — does the recommendation change? If not —
 *     EVPPI = 0 (a measurement will not change the choice), only the metric spread remains ("moves the result but not the decision").
 *   • If it does — a grid of `VOI_GRID.length` equiprobable points (quantiles of the triangular min/likely/max):
 *     EVPPI = mean over the points of the loss of the "as now" recommendation against the recommendation given the number — only where
 *     the paired difference (common random numbers) is significant; within noise — 0. The choice threshold is found by bisection.
 *   • How many observations: the measurement CI (95 %, t-correction) must be narrower than the distance from the current number to the threshold. A formula exists only
 *     for a mean (step/route time), a flow (inter-arrival intervals) and a share (binomial), when the conditions
 *     hold; otherwise a refusal with a reason.
 *   • Stop: joint EVPI (all ranges at once, `VOI_JOINT_SAMPLES` sets) ≤ materiality threshold → "further measuring
 *     does not pay off".
 *
 * Everything is deterministic in the seed (engine CRN + mulberry32 for the draws). No LLM computes anything here.
 */
import { tCritical95 } from '@ops/analytic';
import { tr, trp, type TextPair } from '@ops/core';
/** starts of the sample-size refusals «the options are too close» (owner-page recognises them in both languages) */
export const VOI_TOO_CLOSE: readonly TextPair[] = [['порог выбора совпал', 'the choice threshold equals'], ['нужно больше', 'more than']];
import { validateSandbox, type SandboxNet } from './sandbox.js';
import { deadCvProblem, paramValue, rangeProblem, withParam, type ParamTag } from './param-marks.js';
import { originOf, CV_MIN_N } from './origin.js';
import { meaningOf } from '../contract/migrate.js';
import { markablePaths, unreadNumber, unreadPaths } from './assumptions.js';
import { numWord, rng, specsAt, triangular } from './robustness.js';
import { materialVerdict, metricInCurrency, scenarioMetric, scenarioReport, type CompareMetricId, type ScenarioReport, type ScenarioSpec } from './scenarios.js';
import type { EconomicsSpec } from './economics.js';
import { basisOf, isPriorMark } from './industry-priors.js';
import { payroll } from './payroll.js';
import { COMPARE_MIN_EFFECT_PCT } from './materiality.js';
import { singleOfVoi, type SingleAssumption } from './single-assumption.js';

/* ── method constants ─────────────────────────────────────────────────── */

/** Range of a number without a range — an ASSUMPTION: ±25 % of the value (shares and presence stay within 0…1). */
export const VOI_DEFAULT_REL = 0.25;
/** Equiprobable grid points (midpoints of five equal-probability slices of the triangular distribution). */
export const VOI_GRID: readonly number[] = [0.1, 0.3, 0.5, 0.7, 0.9];
/** Default replications per point (CLI `--R` overrides). */
export const VOI_R = 20;
/** How many numbers that change the recommendation at the edges go to the grid (those with the larger edge loss first). */
export const VOI_MAX_PARAMS = 8;
/** Number of "all ranges at once" sets for the joint EVPI. */
export const VOI_JOINT_SAMPLES = 16;
/** Bisection steps for the choice threshold. */
export const VOI_BISECT_STEPS = 4;
/** More observations than this — "cannot be resolved by measuring". */
export const VOI_N_MAX = 10000;
/** Normal approximation of a share: n·p and n·(1 − p) at least this. */
export const VOI_BINOM_MIN = 10;
/** cv > 1 (heavy tail) — normal approximation of the mean not before this n. */
export const VOI_HEAVY_MIN_N = 30;

/* ── types ────────────────────────────────────────────────────────────── */

export type VoiExcludeKind = 'measured' | 'dead' | 'structural' | 'unmovable' | 'limit' | 'metric';

export interface VoiExcluded { path: string; kind: VoiExcludeKind; why: string }

export interface VoiSampleSize {
  /** observations; null — the formula was not applied (see `refused`); 0 — no measurement needed (the choice does not change within the range) */
  n: number | null;
  /** what counts as one observation */
  unit: string;
  formula?: string;
  /** conditions under which the formula holds, and which of its inputs are themselves assumptions */
  conditions: string[];
  refused?: string;
}

export interface VoiGridPoint {
  q: number;
  value: number;
  /** id of the recommendation at this point; null — the set was not computed (the network failed validation) */
  recommended: string | null;
  /** loss of the "as now" recommendation against the point's recommendation (metric units, ≥ 0; within noise — 0) */
  regret: number;
  /** the recommendation differs, but the difference is within run noise */
  soft?: true;
}

export interface VoiItem {
  path: string;
  value: number;
  lo: number;
  hi: number;
  /** `mark` — range from the mark; `default` — an ASSUMPTION of ±VOI_DEFAULT_REL (the number has no range); `prior` — industry prior (spread between businesses, not a measurement) */
  rangeBasis: 'mark' | 'default' | 'prior';
  tag: ParamTag | null;
  /** expected loss from choosing without the measurement (EVPPI), metric units; 0 — the measurement does not change the choice */
  evppi: number;
  /** EVPPI as a share of |the recommendation's result| */
  evppiRel: number | null;
  /** share of the range's probability where the recommendation differs (over the grid; without a grid — 0) */
  switchShare: number;
  /** spread of the "as now" recommendation's metric between the range edges — "moves the result", not "changes the decision" */
  spread: number;
  /** recommendation at the range edges */
  edges: { lo: string | null; hi: string | null };
  /** choice threshold: between `holdsUpTo` (recommendation as now) and `flipsAt` (a different one — `beyond`) */
  threshold: { side: 'lo' | 'hi'; holdsUpTo: number; flipsAt: number; at: number; beyond: string } | null;
  grid?: VoiGridPoint[];
  /**
   * The edges gave the same recommendation but a point inside the range gave another (non-monotonic switch);
   * the field is present only with `interior > 0` and a switch found
   */
  interiorSwitch?: { value: number; recommended: string };
  sample: VoiSampleSize;
  why: string;
}

export interface VoiAlternative { id: string; label: string; mean: number; verdict: string }

export interface VoiReport {
  metric: CompareMetricId;
  metricLabel: string;
  unit: string;
  lowerIsBetter: boolean;
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  minEffectPct: number;
  defaultRel: number;
  alternatives: VoiAlternative[];
  /** recommendation with the numbers "as in the model"; null — no fork (a single variant) */
  decision: { id: string; label: string; text: string } | null;
  decisionWhy?: string;
  /** by descending EVPPI, then switch share, then spread */
  items: VoiItem[];
  /** what to measure first (path) — only a number that changes the choice; null — there is none */
  measureFirst: string | null;
  /** how the pure metric spread would order them (for comparison: spread ≠ value for the decision) */
  spreadOrder: string[];
  joint: { samples: number; valid: number; switchShare: number; evpi: number; evpiRel: number | null } | null;
  stop: { stop: boolean; why: string;
    /**
     * Stop threshold — where it comes from and why. The loss of choosing without measurements is compared with the decision's
     * materiality threshold (`--min-effect` % of the baseline mean; by default — the config `COMPARE_MIN_EFFECT_PCT`, logic/materiality.ts)
     */
    threshold?: VoiStopThreshold };
  excluded: VoiExcluded[];
  /** whether the recommendation rests on a single assumption (by the numbers' choice thresholds, one at a time); null — no fork */
  single?: SingleAssumption | null;
  /** cost of the variants' levers in the decision — whether it was subtracted from profit and why */
  leverCost?: VoiLeverCost[];
  /** runs of the set (points × all variants × R replications) */
  runs: number;
  /** points inside the range on each side (only with `interior > 0`) */
  interior?: number;
  method: string;
  text: string[];
}

/** Stop threshold for "further measuring does not pay off". */
export interface VoiStopThreshold {
  /** threshold in metric units */
  value: number;
  unit: string;
  /** % of the baseline mean */
  pct: number;
  /** where the percentage comes from: the `--min-effect` flag or the default config */
  from: 'flag' | 'config';
  /** where the config is: constant name and file */
  config: string;
  /** rationale for the threshold in words */
  basis: string;
}

/** Cost of a variant's lever (per week, the customer's estimate) in the decision. */
export interface VoiLeverCost {
  id: string;
  label: string;
  perWeek: number;
  /** per computation window (horizon − warm-up); null — the time unit is not set (costs.unitsPerWeek) */
  perWindow: number | null;
  /** subtracted from the variant's profit at all computation points */
  applied: boolean;
  why: string;
}

export interface VoiCfg {
  seed: number;
  R?: number;
  warmup: number;
  horizon: number;
  metric: CompareMetricId;
  economics?: EconomicsSpec;
  minEffectPct: number;
  eventBudget?: number;
  defaultRel?: number;
  maxParams?: number;
  jointSamples?: number;
  /**
   * Points INSIDE the range on each side of the number, for candidates with the same recommendation at both edges
   * (evenly between the number and the edge). 0 / absent — none (a non-monotonic switch is not caught, and `method` says so).
   */
  interior?: number;
  /** the threshold percentage came from the flag (`--min-effect`), not from the default config */
  minEffectFrom?: 'flag' | 'config';
  /**
   * Cost of the variants' levers per week — variant id → cost and whether it may already be in the model. Only for
   * the "profit" metric is `perWeek × weeks in the window` subtracted (otherwise the lever wins on profit for free), unless it is already in the
   * model's payroll (`inModel`); for a time metric it is not subtracted — the output says so. No field — nothing is subtracted.
   */
  leverCosts?: Readonly<Record<string, { label: string; perWeek: number; inModel: boolean }>>;
}

/**
 * Is the hire's rate already in the model's payroll? If the variant added a person with a rate, or people to a step with a rate,
 * the lever's cost is already in profit (subtracting it again would be double counting).
 */
export function leverCostInModel(base: SandboxNet, variant: SandboxNet): boolean {
  // the same payroll as in profit (`payroll`: shifts, pool, external, lunch), for a week from the start; without an own
  // server price in the file the tutorial price is not the business's money, so its growth does not count as "cost in the model" (0)
  const window = base.costs?.unitsPerWeek ?? 168;
  const fallback = base.costs?.costPerServer ?? 0;
  const b = payroll(base, window, fallback).total;
  const v = payroll(variant, window, fallback).total;
  return v > b + 1e-9 * Math.max(1, Math.abs(b));
}

/** Comparison report with the levers' cost subtracted from the variants' profit (the pair verdict uses the same threshold as the engine). */
export function withLeverCost(rep: ScenarioReport, perWindow: ReadonlyMap<string, number>): ScenarioReport {
  if (perWindow.size === 0) return rep;
  const rows = rep.rows.map((r) => {
    const c = perWindow.get(r.id);
    if (c === undefined || c === 0) return r;
    const diff = r.diff - c; const ciLo = r.ciLo - c; const ciHi = r.ciHi - c;
    if (r.verdict === 'not-run') return { ...r, mean: r.mean - c, diff, ciLo, ciHi };
    const half = (r.ciHi - r.ciLo) / 2;
    // the same threshold as the engine: |difference| > half the interval. Zero interval: the engine distinguishes only
    // an exact pair — then the verdict was "better/worse" before the subtraction too; a zero spread of a non-exact pair it keeps "indistinguishable"
    const exact = half === 0 && r.verdict !== 'indistinguishable';
    const significant = Number.isFinite(half) && (half > 0 ? Math.abs(diff) > half : exact && diff !== 0);
    const verdict = significant ? (diff > 0 ? 'better' as const : 'worse' as const) : 'indistinguishable' as const;
    return { ...r, mean: r.mean - c, diff, ciLo, ciHi, verdict };
  });
  const scenarios = rep.run.scenarios.map((s) => {
    const c = perWindow.get(s.id);
    return c === undefined || c === 0 ? s : { ...s, mean: s.mean - c, perRep: s.perRep.map((x) => x - c) };
  });
  return { ...rep, rows, run: { ...rep.run, scenarios } };
}

/* ── candidates ───────────────────────────────────────────────────────── */

interface Cand { path: string; value: number; lo: number; hi: number; basis: 'mark' | 'default' | 'prior'; tag: ParamTag | null }

const isInt = (path: string): boolean => /\.servers$/.test(path);
// agent shares (rework, escalation) and subtask suitability are 0…1 too
const isShareLike = (path: string): boolean => /\.to\./.test(path) || /^class\.[^.]+\.share$/.test(path) || /^person\.[^.]+\.presence$/.test(path)
  || /\.agent\.(reworkShare|escalateShare)$/.test(path) || /\.sub\.[^.]+\.fit$/.test(path);
const isMoney = (path: string): boolean => (/\.rate$/.test(path) && (path.startsWith('person.') || !path.includes('.to.'))) || /\.agent\.costPerCall$/.test(path);
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** Unmeasured live numbers of the model with a range (mark or the ±rel assumption); the others go to `excluded` with a reason. */
export function voiCandidates(net: SandboxNet, metric: CompareMetricId, rel: number, excluded: VoiExcluded[]): Cand[] {
  const out: Cand[] = [];
  const paths = markablePaths(net);
  if (net.source.profile !== undefined && !paths.includes('source.lambda')) paths.push('source.lambda');
  // `markablePaths` silently drops numbers the engine does not read — name them (dead) instead of losing them;
  // the same list readiness reports in `unread` (`unreadPaths`) — a single source of truth
  for (const { path: p } of unreadPaths(net)) if (!paths.includes(p)) paths.push(p);
  for (const path of paths) {
    const value = paramValue(net, path);
    if (value === undefined || !Number.isFinite(value)) continue;
    if (path === 'costs.unitsPerWeek') continue; // the time unit is not a process number
    const o = originOf(net, path);
    // for a number with a prior range, a journal counts as a measurement (as in `ops priors apply`), the prior no longer applies
    if (o.tag === 'measured' || meaningOf(net, path).status === 'confirmed' || (isPriorMark(net.params?.[path]) && basisOf(net, path) === 'measured')) {
      excluded.push({ path, kind: 'measured', why: tr('уже измерено (замер или журнал) — в ценность информации не входит', 'already measured (a measurement or the journal); not part of the value of information') });
      continue;
    }
    // dead numbers: the engine does not read them (λ with a profile is the profile's scale, it does act)
    const dead = deadCvProblem(net, path) ?? (path !== 'source.lambda' && unreadNumber(net, path) ? tr(`«${path}» в симуляции не действует (задаёт профиль или расписание)`, `"${path}" has no effect in the simulation (a profile or a schedule sets it)`) : null);
    if (dead !== null) { excluded.push({ path, kind: 'dead', why: dead }); continue; }
    if (isMoney(path) && metric !== 'profit') { excluded.push({ path, kind: 'metric', why: tr(`ставка — деньги: на метрику «${metric}» не действует`, `a rate is money: it has no effect on the metric "${metric}"`) }); continue; }
    const mark = net.params?.[path];
    let lo: number; let hi: number; let basis: Cand['basis'];
    if (mark?.lo !== undefined && mark.hi !== undefined) {
      lo = Math.min(mark.lo, mark.hi); hi = Math.max(mark.lo, mark.hi); basis = isPriorMark(mark) ? 'prior' : 'mark'; // range from the industry prior
    } else {
      if (isInt(path)) { excluded.push({ path, kind: 'structural', why: tr('число людей/мест — структура (пересчитывается, а не оценивается); сомневаетесь — задайте вилку', 'the number of people / places is structure (it is counted, not estimated); if in doubt, set a range') }); continue; }
      if (value === 0) { excluded.push({ path, kind: 'unmovable', why: tr('число 0: относительная вилка пуста — задайте вилку (мин–макс)', 'the number is 0: a relative range is empty; set a range (min–max)') }); continue; }
      lo = value * (1 - rel); hi = value * (1 + rel); basis = 'default';
      if (lo > hi) [lo, hi] = [hi, lo];
      if (isShareLike(path)) { lo = Math.max(0, lo); hi = Math.min(1, hi); }
    }
    if (isInt(path)) { lo = Math.max(1, Math.ceil(lo)); hi = Math.floor(hi); }
    if (!(hi > lo)) { excluded.push({ path, kind: 'unmovable', why: tr('вилка-точка: двигать некуда', 'a point range: nowhere to move') }); continue; }
    const rp = rangeProblem(net, path, { tag: mark?.tag ?? 'assumed', lo, hi });
    if (rp !== null) { excluded.push({ path, kind: 'unmovable', why: rp }); continue; }
    try { withParam(net, path, lo); withParam(net, path, hi); } catch (e) {
      excluded.push({ path, kind: 'unmovable', why: e instanceof Error ? e.message : String(e) });
      continue;
    }
    out.push({ path, value, lo, hi, basis, tag: o.tag ?? null });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/* ── sample size ──────────────────────────────────────────────────────── */

const Z95 = 1.959964;
/**
 * Smallest n at which the 95 % half-width t·σ/√n ≤ δ (t — Student, n − 1 degrees of freedom). Start from the normal estimate
 * (t ≥ z, it cannot be less), then step by one: the iteration n ← (t·σ/δ)² oscillates at small n (6 ↔ 7).
 */
export function nForHalfWidth(sigma: number, delta: number): number {
  let n = Math.max(2, Math.ceil((Z95 * sigma / delta) ** 2));
  if (n > VOI_N_MAX * 10) return n;
  while (tCritical95(n - 1) * sigma / Math.sqrt(n) > delta) n++;
  return n;
}

const tagWord = (net: SandboxNet, path: string): string => {
  const t = originOf(net, path).tag;
  return t === 'measured' ? tr('замер', 'measured') : t === 'interview' ? tr('из интервью', 'from an interview') : t === 'gap' ? tr('не задано', 'not set') : tr('допущение', 'an assumption');
};

/**
 * How many observations are needed for the number's 95 % interval to become narrower than the distance `delta` from the current value to the choice
 * threshold ("if the measurement confirms the current number, the conclusion stops depending on it"). Only when the conditions hold.
 */
export function sampleSizeFor(net: SandboxNet, path: string, value: number, delta: number, at?: number): VoiSampleSize {
  const refuse = (unit: string, why: string, conditions: string[] = []): VoiSampleSize => ({ n: null, unit, conditions, refused: why });
  if (!(delta > 0) || !Number.isFinite(delta)) return refuse('—', `${trp(VOI_TOO_CLOSE[0]!)}${tr(' с текущим числом: варианты равноценны здесь — замером развилку не снять', ' the current number: the options are equal here; a measurement will not settle the choice')}`);
  const cap = (n: number, unit: string, formula: string, conditions: string[]): VoiSampleSize => (n > VOI_N_MAX
    ? refuse(unit, `${trp(VOI_TOO_CLOSE[1]!)}${tr(` ${VOI_N_MAX} наблюдений (${n}): число у самой границы выбора, варианты почти равноценны — замером развилку не снять, решайте по другим основаниям`, ` ${VOI_N_MAX} observations are needed (${n}): the number is right at the choice boundary, the options are almost equal; a measurement will not settle it, decide on other grounds`)}`, conditions)
    : { n, unit, formula, conditions });
  // mean of a time: step, own class, route
  const mean = /^(.+)\.serviceMean$/.exec(path) ?? /^(.+)\.meanTime$/.exec(path);
  if (mean !== null) {
    const owner = mean[1]!;
    let cv: number | undefined; let cvPath: string;
    const cls = /^class\.([^.]+)$/.exec(owner);
    if (cls !== null) { cv = net.source.classes?.find((c) => c.id === cls[1])?.serviceCv; cvPath = `class.${cls[1]}.serviceCv`; }
    else if (path.endsWith('.meanTime')) { cv = net.transits?.find((t) => t.id === owner)?.cv; cvPath = `${owner}.cv`; }
    else {
      const st = net.stations.find((s) => s.id === owner);
      // with the "by quantiles" shape the spread is set by the points and serviceCv has no effect — do not take σ from it
      if (st?.shape === 'quantiles') return refuse(tr('выполнений шага', 'step runs'), tr('форма «по квантилям журнала»: разброс задают точки, а не cv — нормальная формула объёма к ним не применяется; ориентир — журнал, из которого точки сняты', 'the shape is "by journal quantiles": the points set the spread, not cv; the normal sample size formula does not apply; the guide is the journal the points came from'));
      cv = st?.serviceCv; cvPath = `${owner}.serviceCv`;
    }
    const unit = path.endsWith('.meanTime') ? tr('поездок (время в пути, по одной)', 'trips (travel time, one by one)') : tr('выполнений шага (время каждого, по одному)', 'step runs (the time of each, one by one)');
    if (cv === undefined || !Number.isFinite(cv)) return refuse(unit, tr(`разброс одного наблюдения неизвестен (${cvPath} не задан) — σ взять неоткуда`, `the spread of one observation is unknown (${cvPath} is not set): there is no source for σ`));
    if (!(cv > 0)) return refuse(unit, tr(`${cvPath} = 0 (время ровное): разброса нет — формула объёма не нужна, но cv = 0 само допущение; проверьте его одним-двумя замерами`, `${cvPath} = 0 (even time): no spread, the sample size formula is not needed, but cv = 0 is itself an assumption; check it with one or two measurements`));
    const sigma = cv * value;
    let n = nForHalfWidth(sigma, delta);
    const conditions = [
      tr('наблюдения независимы: разные заявки, не подряд у одного исполнителя и не в один час', 'observations are independent: different items, not in a row by one performer and not in one hour'),
      tr(`σ одного наблюдения = cv × среднее = ${numWord(cv)} × ${numWord(value)}; cv — ${tagWord(net, cvPath)} (${cvPath})`, `σ of one observation = cv × mean = ${numWord(cv)} × ${numWord(value)}; cv is ${tagWord(net, cvPath)} (${cvPath})`),
      tr('нормальное приближение среднего (95 %, t-поправка)', 'normal approximation of the mean (95 %, t correction)'),
    ];
    if (cv > 1) { n = Math.max(n, VOI_HEAVY_MIN_N); conditions.push(tr(`cv > 1 (тяжёлый хвост): не меньше ${VOI_HEAVY_MIN_N} наблюдений`, `cv > 1 (heavy tail): at least ${VOI_HEAVY_MIN_N} observations`)); }
    return cap(n, unit, `n = (t·cv·μ/δ)², δ = ${numWord(delta)}`, conditions);
  }
  // flow: inter-arrival intervals
  if (path === 'source.lambda' || /^class\.[^.]+\.lambda$/.test(path)) {
    if (!(value > 0)) return refuse(tr('приходов', 'arrivals'), tr('поток 0 — нечего наблюдать', 'the flow is 0: nothing to observe'));
    const profile = path === 'source.lambda' ? net.source.profile !== undefined : true;
    const cva = profile ? 1 : net.source.cv;
    if (!(cva > 0)) return refuse(tr('приходов', 'arrivals'), tr('source.cv = 0 (приход по часам ровно): разброса нет — хватит одного честного подсчёта за период', 'source.cv = 0 (arrivals are even by the hour): no spread; one honest count over a period is enough'));
    // λ̂ = 1/ḡ — the bound of the λ interval does not cross the threshold λₜ ⇔ relative half-width ≤ |λₜ − λ|/λₜ
    const lt = at !== undefined && at > 0 ? at : value;
    const rel = delta / lt;
    const n = nForHalfWidth(cva, rel);
    const conditions = [
      profile ? tr('приход по профилю: внутри часа — пуассоновский (cv интервалов = 1); считать целыми периодами профиля (сутки/неделя), иначе пики перекосят среднюю', 'arrivals by a profile: Poisson within an hour (interval cv = 1); count whole profile periods (day / week), or the peaks skew the mean')
        : tr(`cv интервалов между приходами = ${numWord(cva)} — ${tagWord(net, 'source.cv')} (source.cv)`, `cv of intervals between arrivals = ${numWord(cva)}: ${tagWord(net, 'source.cv')} (source.cv)`),
      tr('приходы независимы (поток не подстроен под очередь)', 'arrivals are independent (the flow does not adapt to the queue)'),
      tr(`≈ ${numWord(n / value)} ед. времени наблюдения при текущем потоке`, `≈ ${numWord(n / value)} time units of observation at the current flow`),
    ];
    return cap(n, tr('приходов (подряд, с отметкой времени)', 'arrivals (in a row, with a timestamp)'), `n = (t·cvₐ·λ/δ)², δ = ${numWord(delta)}`, conditions);
  }
  // share: binomial
  if (isShareLike(path)) {
    const p = value;
    const unit = path.startsWith('person.') ? tr('случайных проверок «на месте ли» (в разные часы смены)', 'random "is the person in" checks (at different shift hours)') : path.startsWith('class.') ? tr('заявок (какого они типа)', 'items (of which type)') : tr(`заявок, вышедших из «${path.slice(0, path.indexOf('.to.'))}» (куда ушла)`, `items leaving "${path.slice(0, path.indexOf('.to.'))}" (where it went)`);
    if (!(p > 0 && p < 1)) return refuse(unit, tr(`доля ${numWord(p)} на краю 0…1: нормальное приближение не годится — нужна точная биномиальная оценка`, `share ${numWord(p)} is at the edge of 0…1: the normal approximation does not fit; an exact binomial estimate is needed`));
    let n = Math.max(2, Math.ceil(Z95 ** 2 * p * (1 - p) / delta ** 2));
    const floor = Math.ceil(VOI_BINOM_MIN / Math.min(p, 1 - p));
    const conditions = [tr('наблюдения независимы (разные заявки / случайные моменты, не подряд)', 'observations are independent (different items / random moments, not in a row)'), tr(`нормальное приближение доли: n·p ≥ ${VOI_BINOM_MIN} и n·(1−p) ≥ ${VOI_BINOM_MIN}`, `normal approximation of a share: n·p ≥ ${VOI_BINOM_MIN} and n·(1−p) ≥ ${VOI_BINOM_MIN}`)];
    if (n < floor) { n = floor; conditions.push(tr(`поднято до ${floor}: иначе n·p < ${VOI_BINOM_MIN}`, `raised to ${floor}: otherwise n·p < ${VOI_BINOM_MIN}`)); }
    return cap(n, unit, `n = z²·p(1−p)/δ², δ = ${numWord(delta)}`, conditions);
  }
  if (isInt(path)) return refuse(tr('пересчёт', 'count'), tr('людей/места пересчитывают, а не оценивают выборкой: одного честного пересчёта по сменам хватит', 'people / places are counted, not estimated by a sample: one honest count by shifts is enough'));
  if (/\.(serviceCv|cv)$/.test(path)) return refuse(tr('наблюдений', 'observations'), tr(`для разброса (cv) формула объёма требует формы распределения (нормальность), её нет; ориентир — журнал от ${CV_MIN_N} записей`, `for a spread (cv) the sample size formula needs a distribution shape (normality), there is none; the guide is a journal of ${CV_MIN_N}+ records`));
  if (isMoney(path)) return refuse(tr('документ', 'document'), tr('ставка — из документа (ведомость, договор), а не из выборки', 'a rate comes from a document (payroll, contract), not from a sample'));
  return refuse(tr('наблюдений', 'observations'), tr('для этого числа формулы объёма выборки нет — замерьте и посмотрите, сузилась ли вилка', 'there is no sample size formula for this number; measure it and see whether the range narrowed'));
}

/* ── decision ─────────────────────────────────────────────────────────── */

/** Recommendation at a point and raw material for paired differences (exported for the lock tests). */
export interface Decided { id: string; sign: number; means: Map<string, number>; per: Map<string, number[]>; keys: Map<string, string | undefined>; baseMean: number }

/** Recommendation from a comparison report — the `ops compare` rule: significantly and materially better than the baseline; among those — the best. */
export function decide(rep: ScenarioReport, baseId: string, lowerIsBetter: boolean, minEffectPct: number): Decided {
  const sign = lowerIsBetter ? -1 : 1;
  const baseRow = rep.rows.find((r) => r.id === baseId)!;
  let best = baseId;
  let bestU = -Infinity;
  for (const r of rep.rows) {
    if (r.id === baseId) continue;
    if (materialVerdict(r.verdict, r.diff, baseRow.mean, minEffectPct).verdict !== 'better') continue;
    const u = sign * r.mean;
    if (u > bestU || (u === bestU && r.id < best)) { best = r.id; bestU = u; }
  }
  const means = new Map(rep.run.scenarios.map((s) => [s.id, s.mean]));
  const per = new Map(rep.run.scenarios.map((s) => [s.id, s.perRep]));
  const keys = new Map(rep.run.scenarios.map((s) => [s.id, s.engineKey]));
  return { id: best, sign, means, per, keys, baseMean: baseRow.mean };
}

/** Loss of recommendation `d0` against `d` at this point: the paired difference if it is significant (95 %, t); otherwise 0 (within noise). */
export function regretOf(dd: Decided, d0: string): { regret: number; soft: boolean } {
  if (dd.id === d0) return { regret: 0, soft: false };
  const a = dd.per.get(d0) ?? []; const b = dd.per.get(dd.id) ?? [];
  const n = Math.min(a.length, b.length);
  const ds: number[] = [];
  for (let i = 0; i < n; i++) { const x = dd.sign * (b[i]! - a[i]!); if (Number.isFinite(x)) ds.push(x); }
  if (ds.length < 2) return { regret: 0, soft: true };
  const m = ds.reduce((s, x) => s + x, 0) / ds.length;
  const sd = Math.sqrt(ds.reduce((s, x) => s + (x - m) ** 2, 0) / (ds.length - 1));
  const exact = sd === 0 && dd.keys.get(d0) !== undefined && dd.keys.get(d0) === dd.keys.get(dd.id);
  const sig = exact ? m > 0 : sd > 0 && m - tCritical95(ds.length - 1) * sd / Math.sqrt(ds.length) > 0;
  return sig ? { regret: m, soft: false } : { regret: 0, soft: true };
}

/* ── stop criterion ───────────────────────────────────────────────────── */

export interface VoiStopIn {
  hasDecision: boolean;
  candidates: number;
  joint: VoiReport['joint'];
  /** largest EVPPI of a single number */
  maxItem: number;
  /** at least one number alone changes the recommendation somewhere in its range */
  anySwitch: boolean;
  /** numbers that change the choice at an edge but did not make it into the grid (limit) — their loss is not computed */
  capped: number;
  /** numbers for which a probe inside the range changes the choice while the grid missed it (EVPPI over the grid is 0 — understated) */
  interiorMissed?: readonly string[];
  /** replications per point (for the "raise --R" hint) */
  R: number;
  /** materiality threshold in metric units (`--min-effect` % of the baseline mean) */
  material: number;
  best: { path: string; evppi: number; n: number | null } | null;
  unit: string;
  minEffectPct: number;
  decisionLabel: string;
}

/**
 * "Further measuring does not pay off": (1) no number — neither alone nor all at once — changes the choice; or (2) both the joint
 * EVPI and the largest EVPPI of a number are at most the materiality threshold (the expected loss of choosing without measurements is small).
 */
export function voiStop(x: VoiStopIn): VoiReport['stop'] {
  const j = x.joint;
  if (!x.hasDecision) return { stop: false, why: tr('развилки нет (один вариант): ценность информации для решения не определена — ниже только размах метрики; дайте варианты файлами или рычаги в модели', 'no choice (one option): the value of information for a decision is not defined; below is only the metric spread; give options as files or levers in the model') };
  if (x.candidates === 0) return { stop: true, why: tr('неизмеренных живых чисел нет — мерить нечего', 'no unmeasured live numbers: nothing to measure') };
  // the switch was caught by a probe inside the range and the grid does not see it — "does not pay off" is not proven
  if (x.interiorMissed !== undefined && x.interiorMissed.length > 0 && x.maxItem <= x.material) {
    return { stop: false, why: tr(`не доказано «не окупается»: у ${x.interiorMissed.join(', ')} выбор меняется внутри вилки (проба --voi-interior), а сетка ${VOI_GRID.length} точек прошла мимо — потеря по сетке занижена; мерить ${x.interiorMissed[0]} или поднять --voi-interior`, `"does not pay off" is not proven: for ${x.interiorMissed.join(', ')} the choice changes inside the range (probe --voi-interior), and the ${VOI_GRID.length}-point grid missed it; the grid loss is understated; measure ${x.interiorMissed[0]} or raise --voi-interior`) };
  }
  if (j !== null && j.valid > 0 && j.switchShare === 0 && x.maxItem === 0 && !x.anySwitch && x.capped === 0) {
    return { stop: true, why: tr(`дальше мерить не окупается: ни одно число в своей вилке — ни по одному, ни все сразу (${j.valid} наборов) — рекомендацию «${x.decisionLabel}» не меняет`, `further measuring does not pay off: no number within its range, one by one or all at once (${j.valid} sets), changes the recommendation "${x.decisionLabel}"`) };
  }
  // the choice changes but the loss is "within noise" (0) everywhere — that is "cannot distinguish at this R", not "knowledge is not needed"
  const noisy = (x.anySwitch && x.maxItem === 0) || (j !== null && j.switchShare > 0 && j.evpi === 0);
  if (noisy) return { stop: false, why: tr(`не различить: рекомендация в вилке меняется, но разница вариантов там в шуме прогона (R = ${x.R}) — поднимите --R; «не окупается» при таком R не доказано`, `cannot tell: the recommendation changes within the range, but the option difference there is in the run noise (R = ${x.R}); raise --R; "does not pay off" is not proven at this R`) };
  if (x.capped > 0) return { stop: false, why: tr(`не все числа, меняющие выбор, посчитаны (лимит сетки, ещё ${x.capped}) — «не окупается» не доказано`, `not all numbers that change the choice are computed (grid limit, ${x.capped} more); "does not pay off" is not proven`) };
  if (j !== null && Number.isFinite(j.evpi) && j.evpi <= x.material && x.maxItem <= x.material) {
    return { stop: true, why: tr(`дальше мерить не окупается: ожидаемая потеря от выбора без замеров (EVPI все вилки сразу) ${numWord(j.evpi)} ${x.unit} ≤ порога существенности ${numWord(x.material)} (${x.minEffectPct} % от среднего базы)`, `further measuring does not pay off: the expected loss of choosing without measurements (EVPI, all ranges at once) ${numWord(j.evpi)} ${x.unit} ≤ the materiality threshold ${numWord(x.material)} (${x.minEffectPct} % of the base mean)`) };
  }
  return {
    stop: false,
    why: x.best === null
      ? tr(`по одному число выбор не меняет, а все вместе — меняют (${Math.round((j?.switchShare ?? 0) * 100)} % наборов): мерить те, у кого размах больше`, `one by one no number changes the choice, all together they do (${Math.round((j?.switchShare ?? 0) * 100)} % of sets): measure those with the larger spread`)
      : tr(`мерить окупается: ${x.best.path} — ожидаемая потеря без замера ${numWord(x.best.evppi)} ${x.unit} (порог существенности ${numWord(x.material)}); после ${x.best.n ?? '?'} наблюдений пересчитайте`, `measuring pays off: ${x.best.path}, expected loss without measuring ${numWord(x.best.evppi)} ${x.unit} (materiality threshold ${numWord(x.material)}); recompute after ${x.best.n ?? '?'} observations`),
  };
}

/* ── main computation ─────────────────────────────────────────────────── */

export function valueOfInformation(specs: readonly ScenarioSpec[], cfg: VoiCfg): VoiReport | { refused: string } {
  const base = specs.find((s) => s.baseline === true) ?? specs[0]!;
  const def = metricInCurrency(scenarioMetric(cfg.metric), base.net.costs?.currency);
  const R = Math.max(2, Math.trunc(cfg.R ?? VOI_R));
  const rel = cfg.defaultRel ?? VOI_DEFAULT_REL;
  const runCfg = { seed: cfg.seed, R, warmup: cfg.warmup, horizon: cfg.horizon, metric: cfg.metric, ...(cfg.economics !== undefined ? { economics: cfg.economics } : {}), ...(cfg.eventBudget !== undefined ? { eventBudget: cfg.eventBudget } : {}) };
  const excluded: VoiExcluded[] = [];
  const cands = voiCandidates(base.net, cfg.metric, rel, excluded);
  // cost of levers — per window, only for profit and only if it is not in the model's payroll
  const upw = base.net.costs?.unitsPerWeek;
  const weeks = upw !== undefined && upw > 0 ? (cfg.horizon - cfg.warmup) / upw : null;
  const costPerWindow = new Map<string, number>();
  const leverCost: VoiLeverCost[] = [];
  for (const [id, lc] of Object.entries(cfg.leverCosts ?? {})) {
    if (!(lc.perWeek > 0) || !specs.some((sp) => sp.id === id)) continue;
    const perWindow = weeks === null ? null : lc.perWeek * weeks;
    const why = cfg.metric !== 'profit' ? tr(`метрика «${cfg.metric}» — не деньги: цена рычага в решение не входит (по этой метрике рычаг «бесплатный»); решение с ценой — --metric profit`, `the metric "${cfg.metric}" is not money: the lever cost is not part of the decision (by this metric the lever is "free"); a decision with the cost: --metric profit`)
      : lc.inModel ? tr('цена уже в ФОТ модели (у добавленных людей есть ставка) — второй раз не вычитается', 'the cost is already in the model payroll (the added people have a rate); not subtracted twice')
      : perWindow === null ? tr('единица времени не задана (costs.unitsPerWeek) — цену в неделю в окно расчёта не перевести; решение без цены рычага', 'the time unit is not set (costs.unitsPerWeek): the weekly cost cannot be moved into the run window; the decision is without the lever cost')
      : tr(`вычтено из прибыли варианта: ${numWord(lc.perWeek)} в неделю × ${numWord(weeks!)} недель окна = ${numWord(perWindow)}`, `subtracted from the option profit: ${numWord(lc.perWeek)} per week × ${numWord(weeks!)} window weeks = ${numWord(perWindow)}`);
    const applied = cfg.metric === 'profit' && !lc.inModel && perWindow !== null;
    if (applied) costPerWindow.set(id, perWindow!);
    leverCost.push({ id, label: lc.label, perWeek: lc.perWeek, perWindow, applied, why });
  }
  let runs = 0;
  const cache = new Map<string, Decided | null>();
  const at = (vals: ReadonlyArray<readonly [string, number]>): Decided | null => {
    const key = vals.map(([p, v]) => `${p}=${v}`).join('|');
    if (cache.has(key)) return cache.get(key)!;
    let d: Decided | null = null;
    try {
      const ss = specsAt(specs, base, vals);
      if (!ss.some((x) => validateSandbox(x.net, { horizon: cfg.horizon, replications: 1, ...(cfg.eventBudget !== undefined ? { eventBudget: cfg.eventBudget } : {}) }).some((i) => i.severity === 'error'))) {
        runs++;
        const rep = withLeverCost(scenarioReport(ss, runCfg), costPerWindow);
        if (rep.rows.every((r) => Number.isFinite(r.mean))) d = decide(rep, base.id, def.lowerIsBetter, cfg.minEffectPct);
      }
    } catch { d = null; }
    cache.set(key, d);
    return d;
  };
  const nominal = at([]);
  if (nominal === null) return { refused: tr('набор вариантов не посчитан на числах модели (сеть не прошла проверку или метрика не определена) — ценность информации считать не от чего', 'the option set is not computed on the model numbers (the network failed the check or the metric is not defined): there is no base for the value of information') };
  const d0 = nominal.id;
  const labelOf = (id: string | null): string => (id === null ? tr('не посчитано', 'not computed') : specs.find((s) => s.id === id)?.label ?? id);
  const alternatives: VoiAlternative[] = specs.map((s) => ({
    id: s.id, label: s.label, mean: nominal.means.get(s.id) ?? NaN,
    verdict: '',
  }));
  const u0 = nominal.means.get(d0)!;
  const relTo = (x: number): number | null => (Number.isFinite(u0) && u0 !== 0 ? x / Math.abs(u0) : null);
  const hasDecision = specs.length >= 2;

  /* screening: edges */
  interface Screened { c: Cand; dlo: Decided | null; dhi: Decided | null; edgeRegret: number; spread: number; inner?: { value: number; d: Decided } }
  const interior = Math.max(0, Math.min(4, Math.trunc(cfg.interior ?? 0)));
  const screened: Screened[] = cands.map((c) => {
    const dlo = at([[c.path, c.lo]]);
    const dhi = at([[c.path, c.hi]]);
    const m = (d: Decided | null): number => (d === null ? NaN : d.means.get(d0)!);
    const spread = Math.abs(m(dhi) - m(dlo));
    let edgeRegret = Math.max(dlo === null ? 0 : regretOf(dlo, d0).regret, dhi === null ? 0 : regretOf(dhi, d0).regret);
    // the edges gave the previous choice — probes inside the range (between the number and each edge), nearest to the number first
    let inner: Screened['inner'];
    if (interior > 0 && hasDecision && dlo !== null && dhi !== null && dlo.id === d0 && dhi.id === d0) {
      const probes: number[] = [];
      for (let j = 1; j <= interior; j++) for (const edge of [c.lo, c.hi]) {
        let v = c.value + (edge - c.value) * j / (interior + 1);
        if (isInt(c.path)) v = Math.round(v);
        if (!near(v, c.value) && !near(v, edge) && !probes.some((x) => near(x, v))) probes.push(v);
      }
      for (const v of probes) {
        const d = at([[c.path, v]]);
        if (d === null || d.id === d0) continue;
        edgeRegret = Math.max(edgeRegret, regretOf(d, d0).regret);
        inner ??= { value: v, d };
      }
    }
    return { c, dlo, dhi, edgeRegret, spread: Number.isFinite(spread) ? spread : NaN, ...(inner !== undefined ? { inner } : {}) };
  });
  // an edge was not computed — nothing is known about the choice there; not "the same recommendation" but left out
  for (const s of screened) if (s.dlo === null || s.dhi === null) excluded.push({ path: s.c.path, kind: 'unmovable', why: tr(`край вилки ${s.dlo === null ? numWord(s.c.lo) : numWord(s.c.hi)} не посчитан (сеть на краю не прошла проверку или метрика не определена) — выбор там неизвестен`, `range edge ${s.dlo === null ? numWord(s.c.lo) : numWord(s.c.hi)} is not computed (the network at the edge failed the check or the metric is not defined): the choice there is unknown`) });
  const switching = screened.filter((s) => hasDecision && ((s.dlo !== null && s.dlo.id !== d0) || (s.dhi !== null && s.dhi.id !== d0) || s.inner !== undefined))
    .sort((a, b) => b.edgeRegret - a.edgeRegret || (a.c.path < b.c.path ? -1 : 1));
  const cap = cfg.maxParams ?? VOI_MAX_PARAMS;
  const gridded = new Set(switching.slice(0, cap).map((s) => s.c.path));
  const capped = switching.slice(cap).length;
  for (const s of switching.slice(cap)) excluded.push({ path: s.c.path, kind: 'limit', why: tr(`лимит ${cap} чисел в сетке: рекомендация меняется ${s.inner !== undefined ? 'внутри вилки (проба)' : 'на краю вилки'}, потеря ${s.inner !== undefined ? 'в пробе' : 'на краю'} ${numWord(s.edgeRegret)} — меньше, чем у вошедших`, `grid limit of ${cap} numbers: the recommendation changes ${s.inner !== undefined ? 'inside the range (probe)' : 'at the range edge'}, the loss ${s.inner !== undefined ? 'in the probe' : 'at the edge'} ${numWord(s.edgeRegret)} is smaller than for those included`) });

  const items: VoiItem[] = [];
  for (const s of screened) {
    if (excluded.some((e) => e.path === s.c.path)) continue;
    const c = s.c;
    const edges = { lo: s.dlo?.id ?? null, hi: s.dhi?.id ?? null };
    const basisWord = c.basis === 'default' ? tr(`вилка ±${Math.round(rel * 100)} % — ДОПУЩЕНИЕ (у числа нет вилки)`, `range ±${Math.round(rel * 100)} %: an ASSUMPTION (the number has no range)`)
      // prior range — in words, synthetic data is named
      : c.basis === 'prior' ? tr(`вилка приора отрасли — разброс между бизнесами, не замер этого${/СИНТЕТИКА/.test(base.net.params?.[c.path]?.source ?? '') ? ' (СИНТЕТИКА — показ механизма, не знание)' : ''}`, `industry prior range: the spread between businesses, not a measurement of this one${/СИНТЕТИКА/.test(base.net.params?.[c.path]?.source ?? '') ? ' (SYNTHETIC: shows the mechanism, not knowledge)' : ''}`)
        : tr('вилка из метки', 'range from the mark');
    if (!gridded.has(c.path)) {
      items.push({
        path: c.path, value: c.value, lo: c.lo, hi: c.hi, rangeBasis: c.basis, tag: c.tag, evppi: 0, evppiRel: hasDecision ? 0 : null, switchShare: 0, spread: s.spread, edges, threshold: null,
        sample: { n: 0, unit: '—', conditions: [], ...(hasDecision ? {} : { n: null, refused: tr('развилки нет — объём замера считать не к чему', 'no choice: no reason to compute the measurement size') }) },
        why: hasDecision ? tr(`на обоих краях вилки (${numWord(c.lo)}…${numWord(c.hi)}; ${basisWord}) рекомендация та же — замер выбор не поменяет; итог сдвигается на ${numWord(s.spread)}`, `at both range edges (${numWord(c.lo)}…${numWord(c.hi)}; ${basisWord}) the recommendation is the same; a measurement will not change the choice; the result moves by ${numWord(s.spread)}`)
          : tr(`итог сдвигается на ${numWord(s.spread)} между краями вилки (${basisWord})`, `the result moves by ${numWord(s.spread)} between the range edges (${basisWord})`),
      });
      continue;
    }
    // grid: equiprobable points of the triangular distribution
    const grid: VoiGridPoint[] = VOI_GRID.map((q) => {
      let v = triangular(q, c.lo, c.value, c.hi);
      if (isInt(c.path)) v = Math.min(c.hi, Math.max(c.lo, Math.round(v)));
      const d = at([[c.path, v]]);
      if (d === null) return { q, value: v, recommended: null, regret: 0 };
      const r = regretOf(d, d0);
      return { q, value: v, recommended: d.id, regret: r.regret, ...(r.soft ? { soft: true as const } : {}) };
    });
    const valid = grid.filter((g) => g.recommended !== null);
    const evppi = valid.length === 0 ? 0 : valid.reduce((a, g) => a + g.regret, 0) / valid.length;
    const switchShare = valid.length === 0 ? 0 : valid.filter((g) => g.recommended !== d0).length / valid.length;
    // threshold: the point nearest to the number with a different recommendation (grid + edges), bisection from the number to it
    const pts = [...grid.map((g) => ({ value: g.value, id: g.recommended })), { value: c.lo, id: edges.lo }, { value: c.hi, id: edges.hi }, ...(s.inner !== undefined ? [{ value: s.inner.value, id: s.inner.d.id as string | null }] : [])]
      .filter((p) => p.id !== null && p.id !== d0)
      .sort((a, b) => Math.abs(a.value - c.value) - Math.abs(b.value - c.value) || a.value - b.value);
    let threshold: VoiItem['threshold'] = null;
    if (pts.length > 0) {
      const far = pts[0]!;
      // the point nearest to the number with the previous recommendation on the same side
      const sameSide = (v: number): boolean => (far.value - c.value) * (v - c.value) > 0;
      const keep = grid.filter((g) => g.recommended === d0 && sameSide(g.value) && Math.abs(g.value - c.value) < Math.abs(far.value - c.value))
        .sort((a, b) => Math.abs(b.value - c.value) - Math.abs(a.value - c.value));
      let a = keep[0]?.value ?? c.value;
      let b = far.value;
      let beyond = far.id!;
      for (let k = 0; k < VOI_BISECT_STEPS; k++) {
        let m = (a + b) / 2;
        if (isInt(c.path)) m = Math.round(m);
        if (near(m, a) || near(m, b)) break;
        const d = at([[c.path, m]]);
        if (d === null) break;
        if (d.id === d0) a = m; else { b = m; beyond = d.id; }
      }
      threshold = { side: far.value < c.value ? 'lo' : 'hi', holdsUpTo: a, flipsAt: b, at: (a + b) / 2, beyond };
    }
    const sample = threshold === null
      ? { n: 0, unit: '—', conditions: [] }
      : sampleSizeFor(base.net, c.path, c.value, Math.abs(c.value - threshold.at), threshold.at);
    const soft = evppi === 0 && switchShare > 0;
    items.push({
      path: c.path, value: c.value, lo: c.lo, hi: c.hi, rangeBasis: c.basis, tag: c.tag, evppi, evppiRel: relTo(evppi), switchShare, spread: s.spread, edges, threshold, grid,
      ...(s.inner !== undefined ? { interiorSwitch: { value: s.inner.value, recommended: s.inner.d.id } } : {}), sample,
      why: (s.inner !== undefined ? tr(`на обоих краях вилки выбор прежний, но внутри (при ${numWord(s.inner.value)}) — «${labelOf(s.inner.d.id)}»: переключение немонотонное; ${switchShare === 0 ? `сетка ${VOI_GRID.length} точек прошла мимо — потеря ${numWord(evppi)} по сетке занижена (нижняя оценка); ` : ''}`, `at both range edges the choice is the same, but inside (at ${numWord(s.inner.value)}) it is "${labelOf(s.inner.d.id)}": a non-monotone switch; ${switchShare === 0 ? `the ${VOI_GRID.length}-point grid missed it, the grid loss ${numWord(evppi)} is understated (a lower bound); ` : ''}`) : '') + (threshold === null
        ? tr(`на краю вилки рекомендация другая, внутри (сетка ${VOI_GRID.length} точек) — та же; ${basisWord}`, `at the range edge the recommendation differs, inside (a ${VOI_GRID.length}-point grid) it is the same; ${basisWord}`)
        : tr(`${soft ? 'рекомендация меняется, но разность в шуме прогона (варианты около порога почти равноценны)' : `ожидаемая потеря без замера ${numWord(evppi)} ${def.unit}`}; выбор меняется при ${c.path} ${threshold.side === 'lo' ? '≤' : '≥'} ≈${numWord(threshold.at)} (сейчас ${numWord(c.value)}) → «${labelOf(threshold.beyond)}»; ${basisWord}`, `${soft ? 'the recommendation changes, but the difference is in the run noise (options near the threshold are almost equal)' : `expected loss without measuring ${numWord(evppi)} ${def.unit}`}; the choice changes at ${c.path} ${threshold.side === 'lo' ? '≤' : '≥'} ≈${numWord(threshold.at)} (now ${numWord(c.value)}) → "${labelOf(threshold.beyond)}"; ${basisWord}`)),
    });
  }
  items.sort((a, b) => b.evppi - a.evppi || b.switchShare - a.switchShare || (Number.isFinite(b.spread) ? b.spread : -1) - (Number.isFinite(a.spread) ? a.spread : -1) || (a.path < b.path ? -1 : 1));
  const spreadOrder = [...items].sort((a, b) => (Number.isFinite(b.spread) ? b.spread : -1) - (Number.isFinite(a.spread) ? a.spread : -1) || (a.path < b.path ? -1 : 1)).map((x) => x.path);

  /* joint EVPI: all ranges at once */
  let joint: VoiReport['joint'] = null;
  if (hasDecision && cands.length > 0) {
    const N = Math.max(2, Math.trunc(cfg.jointSamples ?? VOI_JOINT_SAMPLES));
    const u = rng(cfg.seed);
    let valid = 0; let sw = 0; let sum = 0;
    for (let k = 0; k < N; k++) {
      const vals: Array<[string, number]> = cands.map((c) => {
        let v = triangular(u(), c.lo, c.value, c.hi);
        if (isInt(c.path)) v = Math.min(c.hi, Math.max(c.lo, Math.round(v)));
        return [c.path, v];
      });
      const d = at(vals);
      if (d === null) continue;
      valid++;
      if (d.id !== d0) sw++;
      sum += regretOf(d, d0).regret;
    }
    const evpi = valid > 0 ? sum / valid : NaN;
    joint = { samples: N, valid, switchShare: valid > 0 ? sw / valid : NaN, evpi, evpiRel: relTo(evpi) };
  }

  /* stop criterion */
  // the threshold is taken from the baseline mean, as in the decision rule (materialVerdict)
  const material = Math.abs(nominal.baseMean) * cfg.minEffectPct / 100;
  // a number with a switch only in a probe is also a "measure first" candidate (after those computed by the grid)
  const best = items.find((x) => x.evppi > 0) ?? items.find((x) => x.switchShare > 0) ?? items.find((x) => x.interiorSwitch !== undefined) ?? null;
  const interiorMissed = items.filter((x) => x.interiorSwitch !== undefined && x.switchShare === 0).map((x) => x.path);
  const maxItem = items.reduce((m, x) => Math.max(m, x.evppi), 0);
  const stop = voiStop({
    hasDecision, candidates: cands.length, joint, maxItem, anySwitch: items.some((x) => x.switchShare > 0), capped, R, material, ...(interiorMissed.length > 0 ? { interiorMissed } : {}),
    best: best === null ? null : { path: best.path, evppi: best.evppi, n: best.sample.n }, unit: def.unit, minEffectPct: cfg.minEffectPct, decisionLabel: labelOf(d0),
  });
  const decision = hasDecision ? { id: d0, label: labelOf(d0), text: d0 === base.id ? tr(`оставить «${labelOf(d0)}» (ни один вариант не лучше значимо и существенно)`, `keep "${labelOf(d0)}" (no option is significantly and materially better)`) : tr(`«${labelOf(d0)}» (лучше базы значимо и существенно)`, `"${labelOf(d0)}" (significantly and materially better than the base)`) } : null;
  const altOut = alternatives.map((a) => ({ ...a, verdict: a.id === base.id ? 'база' : a.id === d0 ? 'рекомендовано' : 'не рекомендовано' }));
  const measureFirst = hasDecision ? (best?.path ?? null) : null;
  const method = tr(`решение — правило ops compare (значимо и существенно лучше базы, порог ${cfg.minEffectPct} %); числа — по одному, прочие как в модели: края вилки → если рекомендация меняется, сетка ${VOI_GRID.length} равновероятных точек треугольного мин/вероятное/макс и бисекция порога (${VOI_BISECT_STEPS} шага); потеря — только значимая парная разность (95 %, общие случайные числа), в шуме — 0; совместно — ${joint?.samples ?? 0} наборов все вилки сразу; каждая точка — все варианты × ${R} повторов; ${interior > 0 ? `при одинаковом выборе на краях — ещё ${interior} точ. внутри вилки с каждой стороны (Б-703): переключение между пробами не ловится` : 'немонотонное переключение внутри вилки при одинаковых краях не ловится'}`, `the decision is the ops compare rule (significantly and materially better than the base, threshold ${cfg.minEffectPct} %); numbers one by one, the rest as in the model: range edges → if the recommendation changes, a grid of ${VOI_GRID.length} equally likely points of a triangular min / likely / max and a threshold bisection (${VOI_BISECT_STEPS} steps); the loss is only a significant paired difference (95 %, common random numbers), 0 in the noise; jointly ${joint?.samples ?? 0} sets of all ranges at once; each point is all options × ${R} replications; ${interior > 0 ? `with the same choice at the edges, ${interior} more points inside the range on each side (Б-703): a switch between probes is not caught` : 'a non-monotone switch inside the range with equal edges is not caught'}`);
  const rep: VoiReport = {
    metric: cfg.metric, metricLabel: def.label, unit: def.unit, lowerIsBetter: def.lowerIsBetter, seed: cfg.seed, R, warmup: cfg.warmup, horizon: cfg.horizon,
    minEffectPct: cfg.minEffectPct, defaultRel: rel, alternatives: altOut, decision, ...(hasDecision ? {} : { decisionWhy: tr('один вариант — выбирать не из чего', 'one option: nothing to choose from') }),
    items, measureFirst, spreadOrder, joint, stop, excluded, runs, ...(interior > 0 ? { interior } : {}), method, text: [],
  };
  // stop threshold — where it comes from and why; whether the recommendation rests on a single assumption; cost of levers
  rep.stop.threshold = {
    value: material, unit: def.unit, pct: cfg.minEffectPct, from: cfg.minEffectFrom ?? 'config',
    config: `COMPARE_MIN_EFFECT_PCT = ${COMPARE_MIN_EFFECT_PCT} % (logic/materiality.ts)`,
    basis: tr('порог существенности самого решения: разницу меньше него правило выбора (ops compare) и так не считает поводом менять вариант — значит, и ожидаемая потеря выбора без замеров меньше него не окупает замер в единицах этого решения', 'the materiality threshold of the decision itself: the choice rule (ops compare) does not treat a smaller difference as a reason to change the option, so an expected loss of choosing without measurements below it does not pay for a measurement in this decision units'),
  };
  rep.single = singleOfVoi(rep);
  if (leverCost.length > 0) rep.leverCost = leverCost;
  rep.text = voiText(rep);
  return rep;
}

/** Human-readable text (CLI stderr and the report): decision, what to measure, how much, stop, what is excluded. */
export function voiText(r: VoiReport): string[] {
  const L: string[] = [];
  L.push(tr(`Ценность информации по метрике «${r.metricLabel}» (${r.unit}), ${r.R} повторов на точку, сид ${r.seed}`, `Value of information for the metric "${r.metricLabel}" (${r.unit}), ${r.R} replications per point, seed ${r.seed}`));
  L.push(r.decision === null ? tr(`Решение: ${r.decisionWhy}`, `Decision: ${r.decisionWhy}`) : tr(`Решение сейчас: ${r.decision.text}`, `Decision now: ${r.decision.text}`));
  L.push(`${r.stop.stop ? tr('СТОП', 'STOP') : tr('Дальше', 'Go on')}: ${r.stop.why}`);
  // stop threshold with its source and rationale; whether it rests on a single assumption; cost of levers
  const th = r.stop.threshold;
  if (th !== undefined) L.push(tr(`Порог стопа: ${numWord(th.value)} ${th.unit} = ${numWord(th.pct)} % от среднего базы (${th.from === 'flag' ? 'флаг --min-effect' : `конфиг ${th.config}`}); обоснование: ${th.basis}`, `Stop threshold: ${numWord(th.value)} ${th.unit} = ${numWord(th.pct)} % of the base mean (${th.from === 'flag' ? 'flag --min-effect' : `config ${th.config}`}); basis: ${th.basis}`));
  if (r.single !== undefined && r.single !== null) L.push(r.single.text);
  for (const c of r.leverCost ?? []) L.push(tr(`Цена рычага ${c.label} (${numWord(c.perWeek)} в неделю): ${c.why}`, `Lever cost ${c.label} (${numWord(c.perWeek)} per week): ${c.why}`));
  if (r.measureFirst !== null) L.push(tr(`Мерить первым: ${r.measureFirst}`, `Measure first: ${r.measureFirst}`));
  for (const x of r.items.filter((i) => i.switchShare > 0 || i.evppi > 0)) {
    const s = x.sample;
    const nWord = s.n === null ? tr(`объём — отказ: ${s.refused}`, `size refused: ${s.refused}`) : s.n === 0 ? tr('замер не нужен', 'no measurement needed') : `≈${s.n} ${s.unit} (${s.formula})`;
    L.push(`  ${x.path}: ${x.why}; ${nWord}`);
  }
  const quiet = r.items.filter((i) => i.switchShare === 0 && i.evppi === 0);
  if (quiet.length > 0) L.push(tr(`Выбор не меняют (${quiet.length}): ${quiet.slice(0, 6).map((x) => `${x.path} (размах ${numWord(x.spread)})`).join(', ')}${quiet.length > 6 ? ` и ещё ${quiet.length - 6}` : ''}`, `Do not change the choice (${quiet.length}): ${quiet.slice(0, 6).map((x) => `${x.path} (spread ${numWord(x.spread)})`).join(', ')}${quiet.length > 6 ? ` and ${quiet.length - 6} more` : ''}`));
  if (r.spreadOrder.length > 0) L.push(tr(`Для сравнения — по размаху метрики первым было бы: ${r.spreadOrder.slice(0, 3).join(', ')} (размах ≠ ценность для решения)`, `For comparison, by metric spread the first would be: ${r.spreadOrder.slice(0, 3).join(', ')} (spread ≠ value for the decision)`));
  if (r.joint !== null) L.push(tr(`Все вилки сразу: ${r.joint.valid} наборов из ${r.joint.samples}, выбор другой в ${Math.round(r.joint.switchShare * 100)} %, EVPI ${numWord(r.joint.evpi)} ${r.unit}`, `All ranges at once: ${r.joint.valid} sets of ${r.joint.samples}, another choice in ${Math.round(r.joint.switchShare * 100)} %, EVPI ${numWord(r.joint.evpi)} ${r.unit}`));
  if (r.items.some((x) => x.rangeBasis === 'default')) L.push(tr(`⚠ у чисел без вилки вилка ±${Math.round(r.defaultRel * 100)} % — допущение, не знание; задайте свои вилки — ответ станет точнее`, `⚠ numbers without a range get ±${Math.round(r.defaultRel * 100)} %: an assumption, not knowledge; set your own ranges for a more precise answer`));
  // range from an industry prior — the spread between businesses of the industry, not knowledge about this business
  const pri = r.items.filter((x) => x.rangeBasis === 'prior');
  if (pri.length > 0) L.push(tr(`ⓘ вилка из приора отрасли (${pri.map((x) => x.path).slice(0, 6).join(', ')}) — разброс между бизнесами отрасли, не замер этого бизнеса; замер её заменит${pri.some((x) => /СИНТЕТИКА/.test(x.why)) ? ' ⚠ СИНТЕТИКА — показ механизма, не знание об отрасли' : ''}`, `ⓘ industry prior range (${pri.map((x) => x.path).slice(0, 6).join(', ')}): the spread between businesses of the industry, not a measurement of this business; a measurement replaces it${pri.some((x) => /СИНТЕТИКА|SYNTHETIC/.test(x.why)) ? ' ⚠ SYNTHETIC: shows the mechanism, not knowledge of the industry' : ''}`));
  if (r.excluded.length > 0) L.push(tr(`Вне счёта (${r.excluded.length}): ${r.excluded.slice(0, 6).map((e) => `${e.path} — ${e.why}`).join('; ')}${r.excluded.length > 6 ? `; и ещё ${r.excluded.length - 6}` : ''}`, `Not counted (${r.excluded.length}): ${r.excluded.slice(0, 6).map((e) => `${e.path}: ${e.why}`).join('; ')}${r.excluded.length > 6 ? `; and ${r.excluded.length - 6} more` : ''}`));
  return L;
}

