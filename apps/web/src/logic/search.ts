/**
  * VARIANT SEARCH WITH A GATE (`ops search`).
 *
  * `ops optimize` enumerates lever combinations and names "the best"; it does not ask whether the model can be trusted. Here —
  * the same enumeration (levers `net.levers`: hiring, shifts, dispatch rules, agent, standardisation — anything expressed as a lever),
  * but the output is split into "recommended" and "hypothesis" by a GATE in code:
 *
  *   1. screening (`screenLevers`): every combination within budget — on ONE seed with the baseline (common random numbers); each gets
  *      a paired difference from the baseline with its 95 % CI, loss share (jobs that left are a loss, not "fast service"), SLO; what does not fit
  *      into the event budget is "not checked" with a reason;
  *   2. finalists — rerun with an honest `ops compare` on a NEW seed (selecting by screening and evaluating on the same numbers would inflate
  *      the gain — the winner's curse): materiality threshold, accounting for jobs that left, verdict flip over assumption ranges;
  *   3. input influence (`influenceOf`): every live number of the model moved by ±`influenceRel` — how much the leader's gain
  *      shifts (paired difference "leader − baseline"). Weight of a number = |shift|; measured share = Σ weights of measured / Σ weights;
  *   4. gate (`searchGate`): backtest passed (share of matches ≥ threshold, on the hold-out part) AND measured share ≥ threshold
  *      from the config (`contract/search-gate.json`). Otherwise — "hypotheses", without the word "recommended";
  *   5. a variant whose verdict flips within the range of an unmeasured number is "on assumption X", not a recommendation.
 *
  * Everything is deterministic in the seed. No LLM computes anything here.
 */
import { confidenceIntervalT } from '@ops/analytic';
import { replicate, type RunResult } from '@ops/core';
import { estimateEventCount, toNetworkCfg, validateSandbox, type SandboxNet } from './sandbox.js';
import { applyLever, comboText, sloBandOf, sloReason, sloSharesOf, type SloBand, type SloSpec } from './optimize.js';
import { scenarioMetric, type CompareMetricId } from './scenarios.js';
import { lostCount, ECONOMICS_LOSS_BASIS } from './losses.js';
import { markablePaths, unreadNumber } from './assumptions.js';
import { deadCvProblem, paramValue, withParam } from './param-marks.js';
import { originOf } from './origin.js';
import { meaningOf } from '../contract/migrate.js';
import { applyEdge, numWord } from './robustness.js';
import type { EconomicsSpec } from './economics.js';
import { cmpCode } from './cmp.js'; // deterministic comparison

/* ── gate config ──────────────────────────────────────────────────────── */

export interface SearchGateConfig {
    /** share of measured inputs (weighted by influence on the conclusion), 0…1 */
  minMeasuredShare: number;
    /** minRows — a backtest with fewer checked indicators does not count (one match is not a model check) */
  backtest: { minScore: number; minRows: number; requireHoldout: boolean };
    /** relative shift of a number for the influence weight (shares stay within 0…1, people — ±1 and more) */
  influenceRel: number;
  influenceR: number;
  screenR: number;
    /** more combinations within budget than this — greedy search instead of full enumeration */
  maxFullCombos: number;
  finalists: number;
  eventBudget: { screen: number; influence: number };
}

/** lower bound for gate thresholds in the config: below it the config is rejected (gate closed) */
export const GATE_FLOOR = 0.5;
/** search budgets when the config could not be read (the gate is closed then) — the same numbers as in contract/search-gate.json */
export const SEARCH_BUDGET_FALLBACK = { influenceRel: 0.25, influenceR: 10, screenR: 10, maxFullCombos: 64, finalists: 3, eventBudget: { screen: 150_000_000, influence: 60_000_000 } } as const;

const num01 = (x: unknown): x is number => typeof x === 'number' && x >= 0 && x <= 1;
const posInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 1;

/** Config validation: everything is required — a gate without a threshold is not a gate. An error is a string (the command will refuse to recommend). */
export function parseGateConfig(raw: unknown): SearchGateConfig | { error: string } {
  if (raw === null || typeof raw !== 'object') return { error: 'конфиг гейта — объект JSON' };
  const o = raw as Record<string, unknown>;
  if (o['kind'] !== 'ops-search-gate' || o['version'] !== 1) return { error: 'конфиг гейта: нужен kind "ops-search-gate", version 1' };
  const bt = o['backtest'] as Record<string, unknown> | undefined;
  const eb = o['eventBudget'] as Record<string, unknown> | undefined;
  const bad: string[] = [];
    // the threshold must not be below GATE_FLOOR — otherwise the gate is bypassed with a custom config (0 — always "recommended")
  if (!(num01(o['minMeasuredShare']) && o['minMeasuredShare'] >= GATE_FLOOR)) bad.push(`minMeasuredShare (${GATE_FLOOR}…1)`);
  if (bt === undefined || !(num01(bt['minScore']) && bt['minScore'] >= GATE_FLOOR) || !posInt(bt['minRows']) || typeof bt['requireHoldout'] !== 'boolean') bad.push(`backtest.minScore (${GATE_FLOOR}…1), backtest.minRows (целое ≥ 1), backtest.requireHoldout (true/false)`);
  if (!(typeof o['influenceRel'] === 'number' && o['influenceRel'] > 0 && o['influenceRel'] < 1)) bad.push('influenceRel (0…1)');
  for (const k of ['influenceR', 'screenR'] as const) if (!(posInt(o[k]) && o[k] >= 2)) bad.push(`${k} (целое ≥ 2)`);
  for (const k of ['maxFullCombos', 'finalists'] as const) if (!posInt(o[k])) bad.push(`${k} (целое ≥ 1)`);
  if (eb === undefined || !(typeof eb['screen'] === 'number' && eb['screen'] > 0) || !(typeof eb['influence'] === 'number' && eb['influence'] > 0)) bad.push('eventBudget.screen, eventBudget.influence (> 0)');
  if (bad.length > 0) return { error: `конфиг гейта: не задано или неверно — ${bad.join('; ')}` };
  return {
    minMeasuredShare: o['minMeasuredShare'] as number,
    backtest: { minScore: bt!['minScore'] as number, minRows: bt!['minRows'] as number, requireHoldout: bt!['requireHoldout'] as boolean },
    influenceRel: o['influenceRel'] as number, influenceR: o['influenceR'] as number, screenR: o['screenR'] as number,
    maxFullCombos: o['maxFullCombos'] as number, finalists: o['finalists'] as number,
    eventBudget: { screen: eb!['screen'] as number, influence: eb!['influence'] as number },
  };
}

/* ── shared: running a pair on a common seed ──────────────────────────── */

export interface RunCfg { seed: number; R: number; warmup: number; horizon: number; metric: CompareMetricId; economics: EconomicsSpec }

interface Series { values: number[]; loss: number[]; reps?: RunResult[] }

function seriesOf(net: SandboxNet, cfg: RunCfg, keepReps: boolean): Series | { error: string } {
  const errs = validateSandbox(net, { horizon: cfg.horizon, replications: cfg.R, eventBudget: Infinity }).filter((i) => i.severity === 'error');
  if (errs.length > 0) return { error: errs.map((i) => (i.where ? `${i.where}: ${i.text}` : i.text)).join('; ') };
  const reps = replicate(toNetworkCfg(net), { seed: cfg.seed, R: cfg.R, warmup: cfg.warmup, horizon: cfg.horizon });
  const def = scenarioMetric(cfg.metric);
  const ctx = { net, warmup: cfg.warmup, economics: cfg.economics };
  return {
    values: reps.map((r) => def.pick(r, ctx)),
    loss: reps.map((r) => (r.arrivals > 0 ? lostCount(r, ECONOMICS_LOSS_BASIS) / r.arrivals : 0)),
    ...(keepReps ? { reps } : {}),
  };
}

const meanOf = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
/** paired difference "variant − baseline" over replications and its 95 % CI (t); R < 2 or NaN — CI is NaN */
export function pairedBand(v: readonly number[], b: readonly number[]): { diff: number; lo: number; hi: number } {
  const d = v.map((x, i) => x - b[i]!);
  const diff = meanOf(d);
  if (d.length < 2 || !d.every(Number.isFinite)) return { diff, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(d);
  return { diff, lo: ci.lo, hi: ci.hi };
}

/* ── 1. screening lever combinations ──────────────────────────────────── */

export interface ScreenRow {
  levers: string[];
  cost: number;
  mean: number;
    /** paired difference from the baseline (common seed), 95 % CI */
  diff: number; diffLo: number; diffHi: number;
    /** gain in the "better" direction: −diff for time, +diff for flow/profit */
  gain: number;
  deltaPct: number | null;
    /** loss share (rejected + DLQ + left) and its difference from the baseline — jobs that left are visible next to the gain */
  lossShare: number; lossDiff: number; lossDiffLo: number; lossDiffHi: number;
  slo?: SloBand;
  pareto: boolean;
}

export interface ScreenReport {
  metric: CompareMetricId;
  lowerIsBetter: boolean;
  seed: number;
  R: number;
  budget?: number;
  slo?: SloSpec;
  base: { mean: number; lo: number; hi: number; lossShare: number; slo?: SloBand };
  rows: ScreenRow[];
  search: 'полный перебор' | 'жадный';
    /** combinations within budget (full enumeration) / computed */
  planned: number;
  evals: number;
  events: { budget: number; spent: number };
  overBudget: number;
  cut: Array<{ levers: string[]; reason: string }>;
  notChecked: Array<{ levers: string[]; why: string }>;
  notes: string[];
}

export interface ScreenCfg extends RunCfg { budget?: number; slo?: SloSpec; maxFullCombos: number; eventBudget: number }

export function screenLevers(net: SandboxNet, cfg: ScreenCfg): ScreenReport | { refused: string } {
  const levers = net.levers ?? [];
  if (levers.length === 0) return { refused: 'рычагов нет — задайте net.levers (правки с ценой в неделю: найм, смены, правила, агент, стандарт)' };
  for (const l of levers) {
    try { applyLever(net, l); } catch (e) { return { refused: `рычаг «${l.id}» не применяется к модели: ${e instanceof Error ? e.message : String(e)}` }; }
  }
  const def = scenarioMetric(cfg.metric);
  const sign = def.lowerIsBetter ? -1 : 1;
  const costOf = (ids: readonly string[]) => ids.reduce((a, id) => a + levers.find((l) => l.id === id)!.cost, 0);
  const netOf = (ids: readonly string[]) => ids.reduce((acc, id) => applyLever(acc, levers.find((l) => l.id === id)!), net);
  const inBudget = (ids: readonly string[]) => cfg.budget === undefined || costOf(ids) <= cfg.budget;

  const b = seriesOf(net, cfg, cfg.slo !== undefined);
  if ('error' in b) return { refused: `база не проходит проверку: ${b.error}` };
  const bBand = (() => { const m = meanOf(b.values); if (b.values.length < 2) return { mean: m, lo: NaN, hi: NaN }; const ci = confidenceIntervalT(b.values); return { mean: m, lo: ci.lo, hi: ci.hi }; })();
  const baseSlo = cfg.slo !== undefined ? sloBandOf(sloSharesOf(b.reps!, cfg.slo), cfg.slo) : undefined;
  let spent = estimateEventCount(net, cfg.horizon, cfg.R);
  const notChecked: ScreenReport['notChecked'] = [];
  const cache = new Map<string, ScreenRow | null>();
  let evals = 0;
  const evalCombo = (ids: string[]): ScreenRow | null => {
    const key = [...ids].sort().join('+');
    if (cache.has(key)) return cache.get(key)!;
    const n = netOf(ids);
    let ev: number;
    try { ev = estimateEventCount(n, cfg.horizon, cfg.R); } catch { ev = 0; }
    if (spent + ev > cfg.eventBudget) {
      notChecked.push({ levers: ids, why: `бюджет событий скрининга ${numWord(cfg.eventBudget)} (конфиг eventBudget.screen) исчерпан — сочетание не посчитано` });
      cache.set(key, null);
      return null;
    }
    spent += ev;
    const s = seriesOf(n, cfg, cfg.slo !== undefined);
    evals++;
    if ('error' in s) { notChecked.push({ levers: ids, why: `сеть сочетания не проходит проверку: ${s.error}` }); cache.set(key, null); return null; }
    const pb = pairedBand(s.values, b.values);
    const lb = pairedBand(s.loss, b.loss);
    const row: ScreenRow = {
      levers: ids, cost: costOf(ids), mean: meanOf(s.values), diff: pb.diff, diffLo: pb.lo, diffHi: pb.hi, gain: sign * pb.diff,
      deltaPct: bBand.mean !== 0 ? (pb.diff / Math.abs(bBand.mean)) * 100 : null,
      lossShare: meanOf(s.loss), lossDiff: lb.diff, lossDiffLo: lb.lo, lossDiffHi: lb.hi,
      ...(cfg.slo !== undefined ? { slo: sloBandOf(sloSharesOf(s.reps!, cfg.slo), cfg.slo) } : {}),
      pareto: false,
    };
    cache.set(key, row);
    return row;
  };

  const all: string[][] = [];
  for (let mask = 1; mask < 1 << levers.length; mask++) all.push(levers.filter((_, i) => mask & (1 << i)).map((l) => l.id));
  const feasible = all.filter(inBudget);
  const overBudget = all.length - feasible.length;
  const notes: string[] = [];
  let search: ScreenReport['search'];
  if (feasible.length <= cfg.maxFullCombos) {
    search = 'полный перебор';
    for (const c of feasible) evalCombo(c);
  } else {
    search = 'жадный';
    notes.push(`сочетаний в бюджете ${feasible.length} > ${cfg.maxFullCombos} (конфиг maxFullCombos): полный перебор заменён жадным — добавляется рычаг с лучшим «выигрыш на единицу цены», если ни один сам не помогает — пара; лучший найденный не гарантированно лучший из всех`);
    let cur: string[] = [];
    let curGain = 0;
    for (;;) {
      let pick: { ids: string[]; gain: number; score: number } | undefined;
      const rest = levers.filter((l) => !cur.includes(l.id));
      for (const l of rest) {
        const c = [...cur, l.id];
        if (!inBudget(c)) continue;
        const r = evalCombo(c);
        if (r === null) continue;
        const score = (r.gain - curGain) / Math.max(l.cost, 1e-9);
        if (r.gain > curGain && (pick === undefined || score > pick.score)) pick = { ids: c, gain: r.gain, score };
      }
      if (pick === undefined) {
        for (let i = 0; i < rest.length; i++) {
          for (let j = i + 1; j < rest.length; j++) {
            const c = [...cur, rest[i]!.id, rest[j]!.id];
            if (!inBudget(c)) continue;
            const r = evalCombo(c);
            if (r === null) continue;
            const score = (r.gain - curGain) / Math.max(rest[i]!.cost + rest[j]!.cost, 1e-9);
            if (r.gain > curGain && (pick === undefined || score > pick.score)) pick = { ids: c, gain: r.gain, score };
          }
        }
      }
      if (pick === undefined) break;
      cur = pick.ids;
      curGain = pick.gain;
    }
  }
  const rows = [...cache.values()].filter((r): r is ScreenRow => r !== null);
  for (const r of rows) r.pareto = !rows.some((o) => o !== r && o.cost <= r.cost && o.gain >= r.gain && (o.cost < r.cost || o.gain > r.gain));
  rows.sort((x, y) => x.cost - y.cost || y.gain - x.gain || cmpCode(comboText(x.levers), comboText(y.levers)));
  const cut = cfg.slo === undefined ? [] : rows.filter((r) => r.slo !== undefined && !r.slo.ok).map((r) => ({ levers: r.levers, reason: sloReason(r.slo!, cfg.slo!) }));
  if (overBudget > 0) notes.push(`вне бюджета ${numWord(cfg.budget!)}/нед: ${overBudget} сочетаний не считались`);
  return {
    metric: cfg.metric, lowerIsBetter: def.lowerIsBetter, seed: cfg.seed, R: cfg.R, ...(cfg.budget !== undefined ? { budget: cfg.budget } : {}),
    ...(cfg.slo !== undefined ? { slo: cfg.slo } : {}),
    base: { ...bBand, lossShare: meanOf(b.loss), ...(baseSlo !== undefined ? { slo: baseSlo } : {}) },
    rows, search, planned: feasible.length, evals, events: { budget: cfg.eventBudget, spent }, overBudget, cut, notChecked, notes,
  };
}

/**
  * Finalists: usable ones (SLO held, computed) with a screening gain > 0, best by gain (on ties — the cheaper one).
  * A gain within screening noise also goes to the final: the honest comparison on a new seed decides.
 */
export function pickFinalists(rep: ScreenReport, k: number): ScreenRow[] {
  return rep.rows.filter((r) => (r.slo === undefined || r.slo.ok) && r.gain > 0)
    .sort((a, b) => b.gain - a.gain || a.cost - b.cost || cmpCode(comboText(a.levers), comboText(b.levers)))
    .slice(0, k);
}

/* ── 3. influence of inputs on the conclusion ─────────────────────────── */

export type InfluenceExcludeKind = 'dead' | 'structural' | 'metric' | 'unmovable' | 'budget';

export interface InfluenceItem {
  path: string;
  value: number;
    /** a measurement, or confirmed by the journal */
  measured: boolean;
  tag: string | null;
  lo: number;
  hi: number;
    /** the leader's gain (variant − baseline) at the edges */
  diffLo: number;
  diffHi: number;
    /** |diffHi − diffLo| — how much the number moves the conclusion (metric units) */
  weight: number;
    /** share of the weight in the total */
  share: number;
}

export interface InfluenceReport {
  leader: string[];
  rel: number;
  R: number;
  seed: number;
  items: InfluenceItem[];
  excluded: Array<{ path: string; kind: InfluenceExcludeKind; why: string; measured: boolean }>;
    /** Σ weights of measured / Σ weights; null — no number moves the conclusion (or nothing was computed) */
  measuredShare: number | null;
    /** the event budget ran out: unmeasured numbers left uncomputed get the largest weight (a lower bound on the measured share) */
  partial?: { notCounted: number; assumedWeight: number };
  events: { budget: number; spent: number };
  method: string;
}

const isIntPath = (p: string): boolean => /\.servers$/.test(p);
const isShareLike = (p: string): boolean => /\.to\./.test(p) || /^class\.[^.]+\.share$/.test(p) || /^person\.[^.]+\.presence$/.test(p)
  || /\.agent\.(reworkShare|escalateShare)$/.test(p) || /\.sub\.[^.]+\.fit$/.test(p);
const isMoneyPath = (p: string): boolean => (/\.rate$/.test(p) && (p.startsWith('person.') || !p.includes('.to.'))) || /\.agent\.costPerCall$/.test(p);

/** a number is "measured": marked `measured` or confirmed by the journal — the same rule as VOI and readiness */
export const isMeasured = (net: SandboxNet, path: string): boolean => originOf(net, path).tag === 'measured' || meaningOf(net, path).status === 'confirmed';

export interface InfluenceCfg extends RunCfg { rel: number; eventBudget: number }

/**
  * Weight of a number = how much the leader's gain shifts when the number moves by ±rel (the same for measured and unmeasured: the weight is
  * about influence on the conclusion, not about how well the number is known). Edges are set the same way as for the verdict flip (`applyEdge`):
  * in the baseline — the number itself; in a variant that moved it on its own — relatively.
 */
export function influenceOf(base: SandboxNet, leader: SandboxNet, leaderIds: string[], cfg: InfluenceCfg): InfluenceReport {
  const excluded: InfluenceReport['excluded'] = [];
  const paths = markablePaths(base);
  if (base.source.profile !== undefined && !paths.includes('source.lambda')) paths.push('source.lambda');
  const runCfg: RunCfg = cfg;
  let spent = 0;
  const raw: Array<Omit<InfluenceItem, 'share'>> = [];
  const skipped: Array<{ path: string; measured: boolean }> = [];
  for (const path of [...paths].sort()) {
    if (path === 'costs.unitsPerWeek') continue;
    const value = paramValue(base, path);
    if (value === undefined || !Number.isFinite(value)) continue;
    const measured = isMeasured(base, path);
    const ex = (kind: InfluenceExcludeKind, why: string) => excluded.push({ path, kind, why, measured });
    const dead = deadCvProblem(base, path) ?? (path !== 'source.lambda' && unreadNumber(base, path) ? `«${path}» в симуляции не действует (задаёт профиль или расписание)` : null);
    if (dead !== null) { ex('dead', dead); continue; }
    if (isMoneyPath(path) && cfg.metric !== 'profit') { ex('metric', `ставка — деньги: на метрику «${cfg.metric}» не действует`); continue; }
    if (isIntPath(path) && base.params?.[path] === undefined) { ex('structural', 'число людей/мест — структура (пересчитывается, а не оценивается): в долю не входит'); continue; }
    let lo: number; let hi: number;
    if (isIntPath(path)) { const d = Math.max(1, Math.round(value * cfg.rel)); lo = Math.max(1, value - d); hi = value + d; } else {
      lo = value * (1 - cfg.rel); hi = value * (1 + cfg.rel);
      if (lo > hi) [lo, hi] = [hi, lo];
      if (isShareLike(path)) { lo = Math.max(0, lo); hi = Math.min(1, hi); }
    }
    if (!(hi > lo)) { ex('unmovable', 'число 0 или у края: двигать некуда'); continue; }
    let nets: Array<[SandboxNet, SandboxNet]>;
    try { nets = [lo, hi].map((v) => [withParam(base, path, v), applyEdge(leader, base, path, v)] as [SandboxNet, SandboxNet]); } catch (e) {
      ex('unmovable', `край не поставить: ${e instanceof Error ? e.message : String(e)}`); continue;
    }
    let ev = 0;
    try { for (const [bn, vn] of nets) ev += estimateEventCount(bn, cfg.horizon, cfg.R) + estimateEventCount(vn, cfg.horizon, cfg.R); } catch { /* проверка ниже */ }
    if (spent + ev > cfg.eventBudget) { skipped.push({ path, measured }); ex('budget', `бюджет событий влияния ${numWord(cfg.eventBudget)} (конфиг eventBudget.influence) исчерпан`); continue; }
    spent += ev;
    const diffs: number[] = [];
    let failed: string | null = null;
    for (const [bn, vn] of nets) {
      const sb = seriesOf(bn, runCfg, false); const sv = seriesOf(vn, runCfg, false);
      if ('error' in sb || 'error' in sv) { failed = 'error' in sb ? sb.error : (sv as { error: string }).error; break; }
      diffs.push(pairedBand(sv.values, sb.values).diff);
    }
    if (failed !== null || !diffs.every(Number.isFinite)) { ex('unmovable', `край не посчитан: ${failed ?? 'метрика не число'}`); continue; }
    raw.push({ path, value, measured, tag: originOf(base, path).tag ?? null, lo, hi, diffLo: diffs[0]!, diffHi: diffs[1]!, weight: Math.abs(diffs[1]! - diffs[0]!) });
  }
  const maxW = raw.reduce((a, x) => Math.max(a, x.weight), 0);
    // an unmeasured number whose edge cannot be computed (0, edge failure, NaN) or that was not reached has unknown influence;
    // it gets the largest weight (a lower bound on the measured share) instead of being dropped from the denominator
  for (const e of excluded) if (e.kind === 'unmovable' && !e.measured) skipped.push({ path: e.path, measured: false });
  const unmeasuredSkipped = skipped.filter((s) => !s.measured).length;
  const assumedWeight = unmeasuredSkipped * maxW;
  const total = raw.reduce((a, x) => a + x.weight, 0) + assumedWeight;
  const items = raw.map((x) => ({ ...x, share: total > 0 ? x.weight / total : 0 })).sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : 1));
  const measuredW = raw.filter((x) => x.measured).reduce((a, x) => a + x.weight, 0);
  return {
    leader: leaderIds, rel: cfg.rel, R: cfg.R, seed: cfg.seed, items, excluded,
    measuredShare: total > 0 ? measuredW / total : null,
    ...(skipped.length > 0 ? { partial: { notCounted: skipped.length, assumedWeight } } : {}),
    events: { budget: cfg.eventBudget, spent },
    method: `каждое живое число на ±${Math.round(cfg.rel * 100)} % (доли — внутри 0…1, люди — ±1 и больше), прочие как в модели; вес — |сдвиг выигрыша «${comboText(leaderIds)}» − база| между краями (общий сид, ${cfg.R} повторов); измерено — метка «замер» или журнал`,
  };
}

/* ── 4. gate ──────────────────────────────────────────────────────────── */

export interface BacktestEvidence { verdict: string; score: number; matched: number; total: number; holdout: boolean }

export interface GateResult {
  passed: boolean;
    /** why it did not pass (empty — passed) */
  reasons: string[];
  threshold: { minMeasuredShare: number; minScore: number; requireHoldout: boolean } | null;
  backtest: (BacktestEvidence & { ok: boolean }) | null;
  measuredShare: number | null;
    /** the heaviest unmeasured numbers — what to measure for the gate to open */
  heaviestUnmeasured: Array<{ path: string; share: number }>;
}

const pct = (x: number): string => `${(x * 100).toFixed(0)} %`;

export function searchGate(cfg: SearchGateConfig | { error: string }, bt: BacktestEvidence | null, infl: InfluenceReport | null): GateResult {
  const reasons: string[] = [];
  const heaviest = (infl?.items ?? []).filter((x) => !x.measured && x.weight > 0).slice(0, 3).map((x) => ({ path: x.path, share: x.share }));
  if ('error' in cfg) {
    return { passed: false, reasons: [`${cfg.error} — без порога гейт не открывается`], threshold: null, backtest: bt === null ? null : { ...bt, ok: false }, measuredShare: infl?.measuredShare ?? null, heaviestUnmeasured: heaviest };
  }
  let btOk = false;
  if (bt === null) reasons.push('модель не проверена на прошлом: нет журнала (--log журнал.csv) — backtest не предъявлен');
  else {
    const holdOk = !cfg.backtest.requireHoldout || bt.holdout;
    btOk = bt.total >= cfg.backtest.minRows && bt.score >= cfg.backtest.minScore && holdOk;
    if (bt.total < cfg.backtest.minRows) reasons.push(`backtest: сверено показателей ${bt.total} < ${cfg.backtest.minRows} (конфиг backtest.minRows) — в журнале мало наблюдений, проверка модели не состоялась`);
    else if (bt.score < cfg.backtest.minScore) reasons.push(`backtest не пройден: совпало ${bt.matched} из ${bt.total} показателей (${pct(bt.score)}) < порога ${pct(cfg.backtest.minScore)} — «${bt.verdict}»`);
    if (!holdOk) reasons.push('backtest — на всём журнале, без отложенной части (--holdout): сверка на том же, из чего модель могла быть собрана, ничего не доказывает (конфиг backtest.requireHoldout)');
  }
  const ms = infl?.measuredShare ?? null;
  if (infl === null) reasons.push('влияние вводных не посчитано (нет лидера с выигрышем) — доля измеренных неизвестна');
  else if (ms === null) reasons.push('ни одно число модели не сдвигает выигрыш лидера — доля измеренных не определена');
  else if (ms < cfg.minMeasuredShare) {
    reasons.push(`доля измеренных вводных (взвешенно по влиянию на вывод) ${pct(ms)} < порога ${pct(cfg.minMeasuredShare)}${heaviest.length > 0 ? `; больше всего весят неизмеренные: ${heaviest.map((h) => `${h.path} (${pct(h.share)})`).join(', ')}` : ''}${infl.partial !== undefined ? `; ${infl.partial.notCounted} чисел не досчитано (бюджет или край не посчитать) — неизмеренным из них приписан наибольший вес` : ''}`);
  }
  return {
    passed: reasons.length === 0, reasons,
    threshold: { minMeasuredShare: cfg.minMeasuredShare, minScore: cfg.backtest.minScore, requireHoldout: cfg.backtest.requireHoldout },
    backtest: bt === null ? null : { ...bt, ok: btOk }, measuredShare: ms, heaviestUnmeasured: heaviest,
  };
}

/* ── 5. classifying the finalists ─────────────────────────────────────── */

export type FinalStatus = 'recommended' | 'alternative' | 'hypothesis' | 'on-assumption' | 'no-gain';

export interface FinalFlip { paths: string[]; measured: boolean; text: string }

export interface FinalInput {
  levers: string[];
  cost: number;
  label: string;
    /** compare verdict with the materiality threshold and (for metrics over those who made it) accounting for jobs that left */
  verdict: string;
  mean: number; diff: number; ciLo: number; ciHi: number;
    /** verdict flip of this variant over the ranges (one at a time and in pairs) */
  flips: FinalFlip[];
    /** all ranges at once: holds in `held` out of `valid` */
  share?: { held: number; valid: number };
    /** numbers of the flip set whose edge was not checked (with a reason) — robustness to them is not proven */
  notChecked?: string[];
    /** what was checked, in words (for "holds") */
  checked?: string;
}

export interface FinalRow extends FinalInput { status: FinalStatus; why: string }

const flipWord = (f: FinalFlip): string => (f.measured ? `на точности замера ${f.paths.join(' и ')}` : `на допущении ${f.paths.join(' и ')}`);

/**
  * `better` with no flip over the ranges is a candidate. Gate passed: the best candidate by gain is `recommended`, the others are
  * `alternative`; not passed — all candidates are `hypothesis`. A flip within a range is `on-assumption` whatever the gate.
 */
export function classifyFinal(rows: readonly FinalInput[], gatePassed: boolean, lowerIsBetter: boolean): FinalRow[] {
  const sign = lowerIsBetter ? -1 : 1;
  const holdsAll = (r: FinalInput) => r.flips.length === 0 && (r.notChecked ?? []).length === 0 && (r.share === undefined || r.share.held === r.share.valid);
  const cands = rows.filter((r) => r.verdict === 'better' && holdsAll(r)).sort((a, b) => sign * (b.diff - a.diff) || a.cost - b.cost);
  const best = gatePassed ? cands[0] : undefined;
  return rows.map((r): FinalRow => {
    if (r.verdict !== 'better') return { ...r, status: 'no-gain', why: `против базы — «${verdictText(r.verdict)}»` };
    if (r.flips.length > 0) return { ...r, status: 'on-assumption', why: `выигрыш держится ${r.flips.map(flipWord).join('; ')}: в пределах вилки вердикт меняется (${r.flips[0]!.text})` };
    if ((r.notChecked ?? []).length > 0) return { ...r, status: 'on-assumption', why: `устойчивость не доказана — край не проверен: ${r.notChecked!.join('; ')}` };
    if (!holdsAll(r)) return { ...r, status: 'on-assumption', why: `на сочетании допущений: при всех вилках сразу держится в ${r.share!.held} из ${r.share!.valid} наборов входа` };
    if (!gatePassed) return { ...r, status: 'hypothesis', why: `лучше базы значимо и существенно (${r.checked ?? 'вилки не переворачивают'}) — но гейт не пройден: это гипотеза для проверки` };
    if (r === best) return { ...r, status: 'recommended', why: `лучше базы значимо и существенно; ${r.checked ?? 'вилки не переворачивают'}; гейт пройден` };
    return { ...r, status: 'alternative', why: 'тоже лучше базы и держится, но выигрыш меньше выбранного' };
  });
}

const VERDICT_TEXT: Record<string, string> = { better: 'лучше', worse: 'хуже', indistinguishable: 'неразличимо', immaterial: 'не существенно', 'not-run': 'не посчитано', 'trade-off': 'размен: выигрыш куплен уходом клиентов' };
export const verdictText = (v: string): string => VERDICT_TEXT[v] ?? v;
