/**
 * RISKS AT A NODE and THE PRICE OF CHAOS. Everything is computed by the engine (DES); there are no
 * rule-of-thumb formulas, and the LLM computes nothing here.
 *
 *  1. Node scenarios "best / average / worst". A world = a set of the model's unmeasured numbers drawn from their ranges
 *     (the min–max mark; no range — an ASSUMPTION of ±`defaultRel`, as in `readiness --voi`; the candidates are
 *     `voiCandidates`, measured and dead numbers are not drawn). `samples` worlds × R replications on common seeds. An
 *     observation is one window (horizon − warmup) of one replication of one world. Best = P10 of the windows, average =
 *     the mean, worst = P90 (for all node metrics "less is easier": waiting, queue, utilization, money of waiting, lead
 *     time). The interval of each is a cluster bootstrap over worlds (`RISK_BOOT` resamples, the seed is deterministic).
 *     With no number to draw there is one world (as in the model), the clusters are replications, and this is stated.
 *     The share of spread "from input ranges" is the between-world variance component (minus replication noise). Every world has its own seed.
 *  2. The price of chaos. A twin of a node: the same node, the same means, the spread × `cvFactor` (0 — even, deterministic),
 *     the rest as in the model; paired replications on common seeds (CRN) against the baseline "as in the model". Gain =
 *     baseline − twin, a 95 % t-interval of the paired differences. Ranking — by the gain in money (waiting + losses per week,
 *     if the model has prices), otherwise by mean lead time. "The whole system even" — all nodes at once (a deterministic twin).
 *  3. Risk events the model already expresses: resource failures (`assets[].failure`), people's no-shows
 *     (`resources[].staffing.steps[].presence` < 1), uneven flow by hour (the λ(t) profile). The contribution is measured by
 *     the same paired run against a twin without the event (no failures / everyone shows up / the same flow spread evenly
 *     over the same open hours). What the model does not express is listed in `notExpressed`.
 *
 * The new behaviour lives only in this command: existing runs and numbers are not touched (twins are copies of the network).
 */
import { confidenceIntervalT } from '@ops/analytic';
import { replicate, type RunResult } from '@ops/core';
import { toNetworkCfg, validateSandbox, sourceRoute, type SandboxNet } from './sandbox.js';
import type { RateProfile } from '@ops/core';
import { withParam } from './param-marks.js';
import { originOf } from './origin.js';
import { lossMoneyOfRun } from './losses.js';
import { numWord, quantile, rng, triangular } from './robustness.js';
import { voiCandidates, VOI_DEFAULT_REL, type VoiExcluded } from './voi.js';

/* ── method constants ─────────────────────────────────────────────────── */

/** Default replications per world. */
export const RISK_R = 10;
/** Default number of worlds (input sets drawn from ranges). */
export const RISK_SAMPLES = 12;
/** Resamples of the cluster bootstrap for scenario intervals. */
export const RISK_BOOT = 200;
/** Seed shift of world k: seed + stride·(k + 1) (the baseline runs on seed; twins run on seed, paired with the baseline). */
export const RISK_WORLD_SEED_STRIDE = 1_000_003;
/** The "best" / "worst" quantiles over windows. */
export const RISK_Q = [0.1, 0.9] as const;

/* ── types ─────────────────────────────────────────────────────────────── */

export interface Band { value: number; lo: number; hi: number }

/** Scenarios of one node metric: P10 / mean / P90 of the windows, each with a 95 % interval (cluster bootstrap). */
export interface NodeScenario {
  best: Band;
  mid: Band;
  worst: Band;
  /** share of the window variance that comes from input ranges (between worlds); null — there is one world */
  inputShare: number | null;
  /** windows in the sample (worlds × replications) */
  n: number;
}

export type NodeKind = 'step' | 'person' | 'asset' | 'road';
export type NodeMetricId = 'wait' | 'waitP95' | 'queue' | 'util' | 'money' | 'roadTime';

export interface NodeRisk {
  id: string;
  kind: NodeKind;
  label: string;
  metrics: Partial<Record<NodeMetricId, NodeScenario>>;
}

export interface Gain {
  /** baseline − twin, the mean of paired differences (> 0 — the twin is better, "we gain") */
  mean: number;
  lo: number;
  hi: number;
  /** the interval does not touch 0 */
  significant: boolean;
}

export type ChaosMetricId = 'money' | 'leadMean';

export interface ChaosItem {
  id: string;
  kind: 'step' | 'road' | 'arrivals' | 'system';
  label: string;
  /** cv of the node in the model and in the twin */
  cv: number;
  cvTwin: number;
  /** where the cv comes from: measurement / interview / assumption / not set */
  cvOrigin: string;
  /** gain in the main metric (`ChaosReport.metric`) */
  gain: Gain | null;
  /** gain in p95 lead time (time units) */
  gainP95: Gain | null;
  /** for a step — the gain in waiting at the step itself */
  gainOwnWait?: Gain | null;
  refused?: string;
}

export interface ChaosReport {
  metric: ChaosMetricId;
  metricLabel: string;
  unit: string;
  cvFactor: number;
  system: ChaosItem;
  /** in descending order of gain; refusals at the end */
  byNode: ChaosItem[];
  notes: string[];
}

export interface RiskEvent {
  id: string;
  kind: 'failure' | 'absence' | 'peaks';
  label: string;
  /** what is removed in the twin */
  twin: string;
  /** price of the event in the main metric (baseline − twin without the event) */
  gain: Gain | null;
  gainP95: Gain | null;
  /** the step where the event moves waiting the most (Δ of mean waiting, baseline − twin) */
  topNode: { id: string; dWait: number } | null;
  refused?: string;
}

export interface NodeRisksReport {
  seed: number;
  R: number;
  warmup: number;
  horizon: number;
  window: number;
  samples: number;
  /** worlds computed (without those that failed network validation) */
  worlds: number;
  worldsSkipped: number;
  defaultRel: number;
  /** what was drawn: path, range, where the range comes from */
  ranged: Array<{ path: string; value: number; lo: number; hi: number; basis: 'mark' | 'default' | 'prior' /* 'prior' — the range comes from an industry prior */ }>;
  excluded: VoiExcluded[];
  currency: string;
  /** there are waiting/loss prices — node money and the price of chaos in money */
  priced: boolean;
  nodes: NodeRisk[];
  chaos: ChaosReport | null;
  events: RiskEvent[];
  notExpressed: string[];
  runs: number;
  method: string;
  text: string[];
}

export interface NodeRisksCfg {
  seed: number;
  R?: number;
  warmup: number;
  horizon: number;
  samples?: number;
  defaultRel?: number;
  /** spread multiplier of the price-of-chaos twin: 0 — even (default), 0.5 — half the spread */
  cvFactor?: number;
  chaos?: boolean;
  events?: boolean;
}

/* ── run ───────────────────────────────────────────────────────────── */

const clone = (n: SandboxNet): SandboxNet => structuredClone(n);
const avg = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);
const varOf = (xs: readonly number[]): number => {
  if (xs.length < 2) return NaN;
  const m = avg(xs);
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
};
const fin = (x: number): boolean => Number.isFinite(x);

function runReps(net: SandboxNet, c: { seed: number; R: number; warmup: number; horizon: number }): RunResult[] | string {
  const errs = validateSandbox(net, { horizon: c.horizon, replications: c.R, eventBudget: Infinity }).filter((i) => i.severity === 'error');
  if (errs.length > 0) return errs.map((i) => (i.where ? `${i.where}: ${i.text}` : i.text)).join('; ');
  return replicate(toNetworkCfg(net), { seed: c.seed, R: c.R, warmup: c.warmup, horizon: c.horizon });
}

/** Summary of one replication: everything nodes, chaos and events need. */
interface RepView {
  leadMean: number;
  leadP95: number;
  /** waiting + losses per week (null — no prices) */
  money: number | null;
  st: Map<string, { wait: number; waitP95: number; queue: number; util: number; money: number | null }>;
  person: Map<string, number>;
  asset: Map<string, number>;
  road: Map<string, number>;
}

function priceOf(net: SandboxNet): { wait: Record<string, number>; perLost?: number; perWeek: number } | null {
  const c = net.costs;
  if (c === undefined) return null;
  const wait = c.waitPerHour ?? {};
  if (Object.keys(wait).length === 0 && c.perLost === undefined) return null;
  return { wait, ...(c.perLost !== undefined ? { perLost: c.perLost } : {}), perWeek: c.unitsPerWeek ?? 168 };
}

function viewOf(net: SandboxNet, r: RunResult, window: number): RepView {
  const p = priceOf(net);
  const lm = p !== null ? lossMoneyOfRun(r, window, { waitPerHour: p.wait, ...(p.perLost !== undefined ? { perLost: p.perLost } : {}) }) : null;
  const ids = new Set(net.stations.map((s) => s.id));
  const st: RepView['st'] = new Map();
  for (const m of r.stations) {
    if (!ids.has(m.id)) continue;
    const money = lm !== null && Object.keys(p!.wait).length > 0 ? (lm.byStation.find((x) => x.id === m.id)?.wait ?? 0) * p!.perWeek : null;
    st.set(m.id, { wait: m.Wq, waitP95: m.WqP95, queue: m.Lq, util: m.rho, money });
  }
  const person = new Map((r.resources ?? []).filter((x) => fin(x.utilization)).map((x) => [x.id, x.utilization] as const));
  const asset = new Map((r.assets ?? []).map((x) => [x.id, x.utilization] as const));
  const road = new Map((r.transits ?? []).filter((x) => x.exited > 0).map((x) => [x.id, x.meanTime] as const));
  return { leadMean: r.leadMean, leadP95: r.leadP95, money: lm !== null ? lm.total * p!.perWeek : null, st, person, asset, road };
}

/* ── statistics ───────────────────────────────────────────────────────── */

/** fnv-1a — the bootstrap seed from the node name and the metric (node order does not move the neighbours' intervals). */
function fnv(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/**
 * Scenarios of a metric over windows `obs[world][replication]`. The intervals are a cluster bootstrap over worlds (a world
 * is the sampling unit: replications of one world share its numbers). One world — clusters = replications.
 */
export function nodeScenario(obs: ReadonlyArray<readonly number[]>, seed: number, key: string, boot = RISK_BOOT): NodeScenario | null {
  const clean = obs.map((w) => w.filter(fin)).filter((w) => w.length > 0);
  const pooled = clean.flat();
  if (pooled.length < 2) return null;
  const clusters = clean.length > 1 ? clean : pooled.map((x) => [x]);
  const stat = (xs: readonly number[]): [number, number, number] => [quantile(xs, RISK_Q[0]), avg(xs), quantile(xs, RISK_Q[1])];
  const point = stat(pooled);
  const u = rng((seed ^ fnv(key)) >>> 0);
  const bs: [number[], number[], number[]] = [[], [], []];
  for (let b = 0; b < boot; b++) {
    const xs: number[] = [];
    for (let k = 0; k < clusters.length; k++) xs.push(...clusters[Math.min(clusters.length - 1, Math.floor(u() * clusters.length))]!);
    const s = stat(xs);
    for (let i = 0; i < 3; i++) bs[i]!.push(s[i]!);
  }
  const band = (i: number): Band => ({ value: point[i]!, lo: quantile(bs[i]!, 0.025), hi: quantile(bs[i]!, 0.975) });
  let inputShare: number | null = null;
  if (clean.length > 1) {
    // analysis of variance (component estimation): the variance of world means includes the replication noise σ²_within / n —
    // it is subtracted, otherwise the "share from ranges" ≈ 1/R even with empty ranges (worlds run on their own seeds)
    const vb = varOf(clean.map(avg));
    const within = clean.filter((w) => w.length > 1);
    const vw = within.length > 0 ? avg(within.map(varOf)) : NaN;
    const nBar = avg(clean.map((w) => w.length));
    const between = fin(vw) ? Math.max(0, vb - vw / nBar) : vb;
    inputShare = fin(between) && fin(vw) && between + vw > 0 ? Math.min(1, between / (between + vw)) : null;
  }
  return { best: band(0), mid: band(1), worst: band(2), inputShare, n: pooled.length };
}

/** Paired gain baseline − twin (common seeds): the mean and a 95 % t-interval. */
export function pairedGain(base: readonly number[], twin: readonly number[]): Gain | null {
  const n = Math.min(base.length, twin.length);
  const d: number[] = [];
  for (let i = 0; i < n; i++) { const x = base[i]! - twin[i]!; if (fin(x)) d.push(x); }
  if (d.length < 2) return null;
  const m = avg(d);
  const ci = confidenceIntervalT(d);
  const lo = fin(ci.lo) ? ci.lo : m; const hi = fin(ci.hi) ? ci.hi : m;
  return { mean: m, lo, hi, significant: lo > 0 || hi < 0 };
}

/* ── worlds from ranges ────────────────────────────────────────────────── */

const isIntPath = (p: string): boolean => /\.servers$/.test(p);

function worldsOf(net: SandboxNet, cands: ReturnType<typeof voiCandidates>, K: number, seed: number): SandboxNet[] {
  const u = rng(seed);
  const out: SandboxNet[] = [];
  for (let k = 0; k < K; k++) {
    let n = net;
    for (const x of cands) {
      let v = triangular(u(), x.lo, x.value, x.hi);
      if (isIntPath(x.path)) v = Math.min(Math.floor(x.hi), Math.max(Math.max(1, Math.ceil(x.lo)), Math.round(v)));
      try { n = withParam(n, x.path, v); } catch { /* в этом сочетании число не ставится — остаётся как в модели */ }
    }
    out.push(n);
  }
  return out;
}

/* ── twins ─────────────────────────────────────────────────────────── */

interface ChaosNode { id: string; kind: 'step' | 'road' | 'arrivals'; label: string; cv: number; cvPath: string }

/** Nodes with a spread that can be removed: steps (the step cv, people's own cv at the step, the cv of classes at the entry), roads, arrivals. */
export function chaosNodes(net: SandboxNet): ChaosNode[] {
  const out: ChaosNode[] = [];
  const entry = sourceRoute(net);
  for (const s of net.stations) {
    const own = (net.resources ?? []).some((r) => (r.skillCv?.[s.id] ?? 0) > 0);
    const cls = s.id === entry && (net.source.classes ?? []).some((c) => (c.serviceCv ?? 0) > 0);
    // show the largest cv acting at the step (people's own, that of classes at the entry), not "cv 0"
    const cvMax = Math.max(s.serviceCv, ...(net.resources ?? []).map((r) => r.skillCv?.[s.id] ?? 0),
      ...(s.id === entry ? (net.source.classes ?? []).map((c) => c.serviceCv ?? 0) : []));
    if (s.serviceCv > 0 || s.shape === 'quantiles' || own || cls) out.push({ id: s.id, kind: 'step', label: s.label ?? s.id, cv: cvMax, cvPath: `${s.id}.serviceCv` });
  }
  for (const t of net.transits ?? []) if (t.cv > 0) out.push({ id: t.id, kind: 'road', label: t.label ?? t.id, cv: t.cv, cvPath: `${t.id}.cv` });
  const anyProfile = net.source.profile !== undefined || (net.source.classes ?? []).some((c) => c.profile !== undefined);
  if (!anyProfile && net.source.cv > 0) out.push({ id: 'source', kind: 'arrivals', label: 'приход заявок', cv: net.source.cv, cvPath: 'source.cv' });
  return out;
}

/** A twin: the node's spread × f with the same means. A string is a refusal with a reason. */
export function lessChaos(net: SandboxNet, nodes: readonly ChaosNode[], f: number): SandboxNet | string {
  const n = clone(net);
  const entry = sourceRoute(net);
  for (const x of nodes) {
    if (x.kind === 'step') {
      const s = n.stations.find((y) => y.id === x.id)!;
      if (s.shape === 'quantiles') {
        if (f > 0) return `«${x.id}»: форма «по квантилям журнала» — уменьшить разброс в долю ${numWord(f)} не выражается (только убрать целиком: --cv-factor 0)`;
        delete s.shape; delete s.serviceQuantiles;
      }
      if (f === 0 && s.shape === 'weibull') delete s.shape;
      s.serviceCv *= f;
      for (const r of n.resources ?? []) if (r.skillCv?.[x.id] !== undefined) r.skillCv[x.id] = r.skillCv[x.id]! * f;
      if (x.id === entry) for (const c of n.source.classes ?? []) if (c.serviceCv !== undefined) c.serviceCv *= f;
    } else if (x.kind === 'road') {
      const t = n.transits!.find((y) => y.id === x.id)!;
      if (f === 0 && t.shape === 'weibull') delete t.shape;
      t.cv *= f;
    } else {
      if (f === 0 && n.source.shape === 'weibull') delete n.source.shape;
      n.source.cv *= f;
    }
  }
  return n;
}

/**
 * The same flow in the same open hours, but even: steps with λ > 0 → their mean (the area and the zeros are preserved).
 * `after: 'hold'` — null: the last step's λ is held beyond it, and an even twin would change the volume of the tail.
 */
export function flatProfile(p: RateProfile): RateProfile | null {
  if (p.kind === 'piecewise' && p.after === 'hold') return null;
  if (p.kind === 'sinusoid') return { kind: 'sinusoid', base: p.base, amp: 0, period: p.period, ...(p.phase !== undefined ? { phase: p.phase } : {}) };
  let prev = 0; let area = 0; let open = 0;
  for (const s of p.steps) { const d = Math.max(0, s.until - prev); area += s.rate * d; if (s.rate > 0) open += d; prev = s.until; }
  const m = open > 0 ? area / open : 0;
  // already even in the open hours — the same profile (otherwise floating point produces a "twin" with a gain of 1e-14)
  if (p.steps.every((s) => s.rate === 0 || Math.abs(s.rate - m) <= 1e-12 * m)) return p;
  return { ...p, steps: p.steps.map((s) => ({ ...s, rate: s.rate > 0 ? m : 0 })) };
}

/** Order of the price of chaos: computed items above refusals; a significant gain above one "in the noise"; within — by descending gain. */
export function chaosOrder(a: Pick<ChaosItem, 'id' | 'gain'>, b: Pick<ChaosItem, 'id' | 'gain'>): number {
  if ((a.gain === null) !== (b.gain === null)) return a.gain === null ? 1 : -1;
  // a significant gain ranks above a gain "in the noise" (the payback of standardization is judged only by a significant one)
  const sa = a.gain !== null && a.gain.significant && a.gain.lo > 0; const sb = b.gain !== null && b.gain.significant && b.gain.lo > 0;
  if (sa !== sb) return sa ? -1 : 1;
  const d = (b.gain?.mean ?? 0) - (a.gain?.mean ?? 0);
  return d !== 0 ? d : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/* ── texts ───────────────────────────────────────────────────────────── */

const ORIGIN_WORD: Record<string, string> = { measured: 'замер', interview: 'из интервью', assumed: 'допущение', gap: 'не задано' };
const originWord = (net: SandboxNet, path: string): string => ORIGIN_WORD[originOf(net, path).tag ?? ''] ?? 'без метки (допущение)';
const fmt = (x: number): string => (fin(x) ? numWord(x) : '—');
const fmtMoney = (x: number): string => (fin(x) ? Math.round(x).toLocaleString('ru-RU') : '—');
const gainWord = (g: Gain | null, unit: string, money: boolean): string => {
  if (g === null) return 'не посчитано (нужно R ≥ 2)';
  const f = money ? fmtMoney : fmt;
  if (g.mean === 0 && g.lo === 0 && g.hi === 0) return `0 ${unit} (во всех повторах одинаково — на это не действует)`;
  const s = `${f(g.mean)} ${unit} [${f(g.lo)}; ${f(g.hi)}]`;
  if (!g.significant) return `${s} — в шуме прогона`;
  return g.hi < 0 ? `${s} — двойник ХУЖЕ` : s;
};

/* ── main computation ───────────────────────────────────────────────────── */

export function nodeRisks(net: SandboxNet, cfg: NodeRisksCfg): NodeRisksReport | { refused: string } {
  const R = Math.max(2, Math.trunc(cfg.R ?? RISK_R));
  const K = Math.max(0, Math.trunc(cfg.samples ?? RISK_SAMPLES));
  const rel = cfg.defaultRel ?? VOI_DEFAULT_REL;
  const f = cfg.cvFactor ?? 0;
  if (!(f >= 0 && f < 1)) return { refused: `--cv-factor: доля разброса у двойника в [0; 1), получено ${f}` };
  if (!(rel >= 0 && rel < 1)) return { refused: `--default-rel: в [0; 1), получено ${rel}` };
  const window = cfg.horizon - cfg.warmup;
  if (!(window > 0)) return { refused: 'окно наблюдения пусто: horizon должен быть больше warmup' };
  const run = { seed: cfg.seed, R, warmup: cfg.warmup, horizon: cfg.horizon };
  let runs = 0;
  const go = (n: SandboxNet, seedShift = 0): RunResult[] | string => { const r = runReps(n, { ...run, seed: run.seed + seedShift }); if (typeof r !== 'string') runs += r.length; return r; };

  const base = go(net);
  if (typeof base === 'string') return { refused: `модель не проходит проверку: ${base}` };
  const baseV = base.map((r) => viewOf(net, r, window));
  const price = priceOf(net);
  const priced = price !== null;
  const currency = net.costs?.currency ?? '';

  /* 1. worlds */
  const excluded: VoiExcluded[] = [];
  const cands = rel > 0 || Object.keys(net.params ?? {}).length > 0
    ? voiCandidates(net, priced ? 'profit' : 'leadP95', rel, excluded).filter((x) => rel > 0 || x.basis !== 'default') /* a prior's range is a range too: it is not thrown away at rel 0 */
    : [];
  let worldV: RepView[][] = [];
  let skipped = 0;
  if (cands.length > 0 && K > 0) {
    // every world has ITS OWN seed — otherwise the noise of the R replications is common to all worlds, and the bootstrap over
    // worlds (the sampling unit is a world) does not resample it: the P10/P90 interval shrinks to zero with weak ranges
    for (const [k, w] of worldsOf(net, cands, K, cfg.seed).entries()) {
      const r = go(w, RISK_WORLD_SEED_STRIDE * (k + 1));
      if (typeof r === 'string') { skipped++; continue; }
      worldV.push(r.map((x) => viewOf(w, x, window)));
    }
  }
  // fewer than two valid worlds — there is no between-world spread: one world — the model as is (not a random surviving set)
  if (worldV.length < 2) { skipped += worldV.length; worldV = [baseV]; }

  const nodes: NodeRisk[] = [];
  const scen = (id: string, m: NodeMetricId, pick: (v: RepView) => number | undefined | null): NodeScenario | null => {
    const obs = worldV.map((w) => w.map((v) => { const x = pick(v); return x === undefined || x === null ? NaN : x; }));
    return nodeScenario(obs, cfg.seed, `${id}|${m}`);
  };
  const put = (nr: NodeRisk, m: NodeMetricId, s: NodeScenario | null): void => { if (s !== null) nr.metrics[m] = s; };
  for (const s of net.stations) {
    const nr: NodeRisk = { id: s.id, kind: 'step', label: s.label ?? s.id, metrics: {} };
    put(nr, 'wait', scen(s.id, 'wait', (v) => v.st.get(s.id)?.wait));
    put(nr, 'waitP95', scen(s.id, 'waitP95', (v) => v.st.get(s.id)?.waitP95));
    put(nr, 'queue', scen(s.id, 'queue', (v) => v.st.get(s.id)?.queue));
    // for a pool step the station ρ is not people's load (the engine splits their time between steps): the load is on people (kind person)
    if (s.staffedBy !== 'pool') put(nr, 'util', scen(s.id, 'util', (v) => v.st.get(s.id)?.util));
    if (priced) put(nr, 'money', scen(s.id, 'money', (v) => v.st.get(s.id)?.money));
    nodes.push(nr);
  }
  for (const p of net.resources ?? []) {
    const nr: NodeRisk = { id: p.id, kind: 'person', label: p.label ?? p.id, metrics: {} };
    put(nr, 'util', scen(p.id, 'util', (v) => v.person.get(p.id)));
    if (Object.keys(nr.metrics).length > 0) nodes.push(nr);
  }
  for (const a of net.assets ?? []) {
    const nr: NodeRisk = { id: a.id, kind: 'asset', label: a.id, metrics: {} };
    put(nr, 'util', scen(a.id, 'util', (v) => v.asset.get(a.id)));
    if (Object.keys(nr.metrics).length > 0) nodes.push(nr);
  }
  for (const t of net.transits ?? []) {
    const nr: NodeRisk = { id: t.id, kind: 'road', label: t.label ?? t.id, metrics: {} };
    put(nr, 'roadTime', scen(t.id, 'roadTime', (v) => v.road.get(t.id)));
    if (Object.keys(nr.metrics).length > 0) nodes.push(nr);
  }

  /* the common paired run of a twin against the baseline */
  const metric: ChaosMetricId = priced ? 'money' : 'leadMean';
  const primary = (v: RepView): number => (metric === 'money' ? v.money ?? NaN : v.leadMean);
  const unit = metric === 'money' ? `${currency !== '' ? currency : 'ден.'}/нед` : 'ед. времени (среднее время прохода)';
  const baseCfg = JSON.stringify(toNetworkCfg(net));
  const twinRun = (twin: SandboxNet | string): { views: RepView[] } | { refused: string } => {
    if (typeof twin === 'string') return { refused: twin };
    // a twin the engine cannot tell from the model is not "gain 0" but "nothing to remove" (not computed)
    if (JSON.stringify(toNetworkCfg(twin)) === baseCfg) return { refused: 'двойник совпал с моделью для движка — убирать нечего (разброс/событие на прогон не действует)' };
    const r = go(twin);
    if (typeof r === 'string') return { refused: `двойник не проходит проверку: ${r}` };
    return { views: r.map((x) => viewOf(twin, x, window)) };
  };
  const gains = (tv: RepView[]): { gain: Gain | null; gainP95: Gain | null } => ({
    gain: pairedGain(baseV.map(primary), tv.map(primary)),
    gainP95: pairedGain(baseV.map((v) => v.leadP95), tv.map((v) => v.leadP95)),
  });

  /* 2. the price of chaos */
  let chaos: ChaosReport | null = null;
  if (cfg.chaos !== false) {
    const cn = chaosNodes(net);
    const notes: string[] = [];
    if (net.source.profile !== undefined || (net.source.classes ?? []).some((c) => c.profile !== undefined)) {
      notes.push('приход по профилю часов: внутри часа он пуассоновский (cv = 1 по определению) — разброс прихода в двойник не входит; неравномерность по часам — в риск-событиях');
    }
    if ((net.assets ?? []).some((a) => a.failure !== undefined) || (net.resources ?? []).some((r) => (r.staffing?.steps ?? []).some((x) => x.presence !== undefined && x.presence < 1))) {
      notes.push('поломки и неявки в двойниках хаоса остаются как в модели — их цена отдельно, в риск-событиях');
    }
    if ((net.source.patienceMean ?? 0) > 0 || net.stations.some((s) => (s.patienceMean ?? 0) > 0)) notes.push('терпение клиентов (уход из очереди) остаётся случайным — это поведение клиента, а не разброс узла');
    // name whose spread the twin does NOT touch, otherwise "the whole system even" reads as complete
    const untouched = [
      ...(net.stations.some((s) => s.approval !== undefined) ? ['время согласований'] : []),
      ...(net.stations.some((s) => s.meeting !== undefined) ? ['ожидание планёрок'] : []),
      ...((net.resources ?? []).some((r) => (r.staffing?.steps ?? []).some((x) => x.onCall !== undefined)) ? ['отклик «по звонку»'] : []),
      ...(net.source.appointment !== undefined || (net.source.classes ?? []).some((c) => c.appointment !== undefined) ? ['опоздания к записи'] : []),
    ];
    if (untouched.length > 0) notes.push(`разброс не убирается и в «вся система ровно»: ${untouched.join(', ')} — выигрыш системы занижен`);
    notes.push(f === 0 ? 'двойник — то же среднее без разброса (ровно); на деле разброс до нуля не убрать — это верхняя граница выигрыша от стандартизации' : `двойник — разброс × ${numWord(f)} при том же среднем`);
    notes.push('цена хаоса посчитана при числах «как в модели» (не по мирам из вилок): cv — сами часто допущения, см. «cv откуда»');
    const item = (x: ChaosNode | null, label: string): ChaosItem => {
      const nodesFor = x === null ? cn : [x];
      const t = twinRun(lessChaos(net, nodesFor, f));
      const head = {
        id: x?.id ?? 'system', kind: x?.kind ?? 'system' as const, label,
        cv: x?.cv ?? NaN, cvTwin: x !== null ? x.cv * f : NaN, cvOrigin: x !== null ? originWord(net, x.cvPath) : '—',
      };
      if ('refused' in t) return { ...head, gain: null, gainP95: null, refused: t.refused };
      const g = gains(t.views);
      const own = x?.kind === 'step' ? { gainOwnWait: pairedGain(baseV.map((v) => v.st.get(x.id)?.wait ?? NaN), t.views.map((v) => v.st.get(x.id)?.wait ?? NaN)) } : {};
      return { ...head, ...g, ...own };
    };
    const system = cn.length > 0 ? item(null, 'вся система без разброса') : { id: 'system', kind: 'system' as const, label: 'вся система без разброса', cv: NaN, cvTwin: NaN, cvOrigin: '—', gain: null, gainP95: null, refused: 'в модели нет разброса, который можно убрать (все cv = 0)' };
    const byNode = cn.map((x) => item(x, x.label)).sort(chaosOrder);
    chaos = { metric, metricLabel: metric === 'money' ? 'деньги: ожидание + потери в неделю' : 'среднее время прохода', unit, cvFactor: f, system, byNode, notes };
  }

  /* 3. risk events */
  const events: RiskEvent[] = [];
  if (cfg.events !== false) {
    const ev = (id: string, kind: RiskEvent['kind'], label: string, twinWord: string, make: (n: SandboxNet) => string | void): void => {
      const n = clone(net);
      const no = make(n);
      const t = typeof no === 'string' ? { refused: no } : twinRun(n);
      if ('refused' in t) { events.push({ id, kind, label, twin: twinWord, gain: null, gainP95: null, topNode: null, refused: t.refused }); return; }
      let top: RiskEvent['topNode'] = null;
      for (const s of net.stations) {
        const d = avg(baseV.map((v) => v.st.get(s.id)?.wait ?? NaN)) - avg(t.views.map((v) => v.st.get(s.id)?.wait ?? NaN));
        if (fin(d) && (top === null || Math.abs(d) > Math.abs(top.dWait))) top = { id: s.id, dWait: d };
      }
      events.push({ id, kind, label, twin: twinWord, ...gains(t.views), topNode: top });
    };
    for (const a of net.assets ?? []) {
      if (a.failure === undefined) continue;
      const mtbf = a.failure.up.mean; const mttr = a.failure.down.mean;
      ev(`failure:${a.id}`, 'failure', `поломки «${a.id}» (между поломками в среднем ${fmt(mtbf)}, ремонт ${fmt(mttr)})`, 'ресурс не ломается', (n) => { delete n.assets!.find((x) => x.id === a.id)!.failure; });
    }
    for (const r of net.resources ?? []) {
      const ps = (r.staffing?.steps ?? []).filter((x) => x.presence !== undefined && x.presence < 1);
      if (ps.length === 0) continue;
      ev(`absence:${r.id}`, 'absence', `неявки «${r.label ?? r.id}» (на месте с вероятностью ${ps.map((x) => numWord(x.presence!)).join('/')})`, 'выходит всегда', (n) => {
        const who = n.resources!.find((y) => y.id === r.id)!;
        for (const x of who.staffing!.steps) delete x.presence;
        // a presence block length without probabilities is a validation error; "always shows up" has none
        delete who.presenceBlock;
      });
    }
    const profiled = net.source.profile !== undefined || (net.source.classes ?? []).some((c) => c.profile !== undefined);
    if (profiled) {
      ev('peaks', 'peaks', 'неравномерность потока по часам (пики профиля)', 'тот же поток в те же открытые часы, но ровно', (n) => {
        const HOLD = 'у профиля «дальше держится λ последней ступени» (after: hold) — ровный двойник поменял бы объём потока за последней ступенью; задайте after: repeat или zero';
        if (n.source.profile !== undefined) { const fp = flatProfile(n.source.profile); if (fp === null) return HOLD; n.source.profile = fp; }
        for (const c of n.source.classes ?? []) {
          if (c.profile === undefined) continue;
          const fp = flatProfile(c.profile);
          if (fp === null) return HOLD;
          c.profile = fp;
        }
      });
    }
  }
  const notExpressed = [
    'неявка КЛИЕНТА по записи (no-show) — отдельного поля нет; выражается только ребром «ушёл» с вероятностью у первого шага, и тогда это не событие, а маршрут (Б-940)',
    'случайные «пиковые дни» (всплеск потока не по часам, а по случаю: акция, сезонный день) — профиль λ(t) детерминирован и повторяется циклом; случайного всплеска движок не порождает (Б-941)',
    'поломка ШАГА без ресурса: поломки есть только у совместного ресурса (assets[].failure) — шаг, который ломается, выражается ресурсом с поломками на этом шаге (выразимо, но коряво)',
    'цена хаоса — при числах «как в модели»; устойчивость порядка узлов по мирам из вилок не проверена (Б-942)',
  ];

  /* text */
  const text: string[] = [];
  const cur = currency !== '' ? ` ${currency}` : '';
  text.push(`Сценарии узлов: лучший = P10 окон, средний = среднее, худший = P90; окно ${fmt(window)} ед.; ${worldV.length > 1 ? `миров из вилок: ${worldV.length} × ${R} повторов` : `${R} повторов (мир один — числа как в модели${cands.length === 0 ? ': разыгрывать нечего' : ''})`}; интервалы 95 % — бутстрэп по ${worldV.length > 1 ? 'мирам' : 'повторам'}.`);
  // dropped worlds truncate the ranges (the bounds are sampled less) — say so; money per week without a unit assumes "hour"
  if (skipped > 0) text.push(`Миров не прошло проверку сети: ${skipped} — отброшены; края вилок представлены слабее, сценарии могут быть уже реальных.`);
  if (priced && net.costs?.unitsPerWeek === undefined) text.push('Единица модели принята за час (неделя = 168): модель в минутах или днях — задайте costs.unitsPerWeek, иначе деньги «в неделю» неверны.');
  if (cands.some((x) => x.basis === 'default')) text.push(`Вилки без метки — ДОПУЩЕНИЕ ±${Math.round(rel * 100)} % (чисел: ${cands.filter((x) => x.basis === 'default').length}); с вилкой из метки — ${cands.filter((x) => x.basis === 'mark').length}${cands.some((x) => x.basis === 'prior') ? `; из приора отрасли — ${cands.filter((x) => x.basis === 'prior').length}` : ''}.`);
  else if (cands.some((x) => x.basis === 'prior')) text.push(`Вилки: из метки — ${cands.filter((x) => x.basis === 'mark').length}; из приора отрасли — ${cands.filter((x) => x.basis === 'prior').length} (приор — не замер).`);
  const steps = nodes.filter((x) => x.kind === 'step' && x.metrics.wait !== undefined)
    .sort((a, b) => (b.metrics.wait!.worst.value - a.metrics.wait!.worst.value));
  for (const nr of steps.slice(0, 5)) {
    const w = nr.metrics.wait!; const u = nr.metrics.util;
    const sh = w.inputShare !== null ? `; разброс от вилок входа ${Math.round(w.inputShare * 100)} %` : '';
    const mon = nr.metrics.money !== undefined ? `; деньги ожидания ${fmtMoney(nr.metrics.money.best.value)} / ${fmtMoney(nr.metrics.money.mid.value)} / ${fmtMoney(nr.metrics.money.worst.value)}${cur}/нед` : '';
    text.push(`«${nr.label}»: ожидание ${fmt(w.best.value)} / ${fmt(w.mid.value)} [${fmt(w.mid.lo)}; ${fmt(w.mid.hi)}] / ${fmt(w.worst.value)} [${fmt(w.worst.lo)}; ${fmt(w.worst.hi)}]${u !== undefined ? `; загрузка ${fmt(u.best.value)} / ${fmt(u.mid.value)} / ${fmt(u.worst.value)}` : ''}${mon}${sh}`);
  }
  if (chaos !== null) {
    const money = chaos.metric === 'money';
    text.push(`Цена хаоса (${chaos.metricLabel}; двойник — ${f === 0 ? 'без разброса' : `разброс × ${numWord(f)}`}): вся система — ${chaos.system.refused ?? gainWord(chaos.system.gain, chaos.unit, money)}.`);
    if (chaos.system.gain !== null && chaos.system.gain.significant && chaos.system.gain.hi < 0) {
      text.push('  Без разброса система ХУЖЕ: так бывает, когда в модели рейсы/партии по расписанию, смены или правила удержания — ровные времена приходят к ним «в такт» хуже; это свойство модели, проверьте его, прежде чем продавать стандартизацию.');
    }
    for (const c of chaos.byNode.slice(0, 5)) {
      text.push(c.refused !== undefined ? `  «${c.label}»: не посчитано — ${c.refused}` : `  если убрать разброс на «${c.label}» (cv ${fmt(c.cv)}, ${c.cvOrigin}) — выиграем ${gainWord(c.gain, chaos.unit, money)}; p95 прохода ${gainWord(c.gainP95, 'ед.', false)}`);
    }
  }
  for (const e of events) {
    // a price < 0 that is significant: it is worse without the event — for peaks this means "shifts are fitted to the peaks", and an even flow does not match them
    const neg = e.gain !== null && e.gain.significant && e.gain.hi < 0
      ? (e.kind === 'peaks' ? ' — ровный поток ХУЖЕ: люди/смены подогнаны под пики, а не наоборот' : ' — без события хуже (проверьте модель: так обычно не бывает)') : '';
    text.push(e.refused !== undefined ? `Риск «${e.label}»: не посчитано — ${e.refused}` : `Риск «${e.label}»: цена ${gainWord(e.gain, unit, metric === 'money')} (двойник: ${e.twin})${neg}${e.topNode !== null ? `; сильнее всего на «${e.topNode.id}» (ожидание база − двойник ${e.topNode.dWait >= 0 ? '+' : ''}${fmt(e.topNode.dWait)})` : ''}`);
  }
  if (events.length === 0 && cfg.events !== false) text.push('Риск-событий (поломки, неявки, пики потока по часам) в модели нет.');

  return {
    seed: cfg.seed, R, warmup: cfg.warmup, horizon: cfg.horizon, window, samples: K,
    worlds: worldV.length, worldsSkipped: skipped, defaultRel: rel,
    ranged: cands.map((x) => ({ path: x.path, value: x.value, lo: x.lo, hi: x.hi, basis: x.basis })),
    excluded, currency, priced, nodes, chaos, events, notExpressed, runs,
    method: `DES: база R ${R} + ${worldV.length > 1 ? `${worldV.length} миров × R ${R}` : 'без миров'} + двойники (парно, общие сиды); сценарии — P10/среднее/P90 окон, 95 % — кластерный бутстрэп (${RISK_BOOT}); выигрыш — 95 % t по парным разностям`,
    text,
  };
}
