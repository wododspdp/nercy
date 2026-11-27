/**
 * B2B FUNNEL.
 *
 * Sales stages with conversions, time per stage (seller work + customer wait), lead quality as CLASSES (classes
 * with their own conversions and deal value), seller load and revenue.
 *
 * The funnel is built as a CORE NETWORK, not as a separate calculator:
 *  • stage = step (seller work; `servers` — the stage's sellers, or a shared pool, or "unlimited" = a transit with ∞ servers);
 *  • customer wait ("thinking over the quote") = a transit (`transit`): ∞ servers, does not occupy a seller;
 *  • conversion = a fork: onward with share p, "lost" — to the exit with share 1 − p;
 *  • lead type = class (`edge.classes` — each class has its own edges with its own conversion);
 *  • a win = the last stage's edge with path tag `won:<class>` → `RunResult.tagged` gives the count and the cycle time.
 * Queues for sellers are computed by the engine; exact formulas sit alongside (`funnelFormula`).
 *
 * Determinism: only the engine has an RNG (the run seed); the formulas are pure.
 */
import { simulate, type NetworkCfg, type NodeCfg, type Edge, type Dist, type RunResult } from '@ops/core';
import { mmc } from '@ops/analytic';

export const FUNNEL_KIND = 'ops-architect/funnel';

export interface FunnelTime { mean: number; cv?: number }
export interface FunnelStage {
  id: string;
  label?: string;
  /** seller work on the stage (hands-on time) */
  work: FunnelTime;
  /** customer wait after the work (does not occupy a seller); absent — no wait */
  delay?: FunnelTime;
  /** share moving on (for the last stage — the share won) */
  conversion: number;
  /** sellers on the stage: integer ≥ 1 or 'unlimited'; not set when a shared pool (`sellers`) is used */
  sellers?: number | 'unlimited';
}
export interface FunnelClass {
  id: string;
  share: number;
  /** own conversions per stage (length = number of stages); absent — same as the stages */
  conversion?: number[];
  /** revenue of one won deal; absent — the funnel's `dealValue` */
  dealValue?: number;
}
export interface FunnelMark { status: 'замер' | 'условно' | 'эксперт' | 'журнал'; source?: string }
export interface FunnelSpec {
  kind: typeof FUNNEL_KIND;
  /** time unit label (day, week) — for reading only, not used in the calculation */
  timeUnit?: string;
  leads: { rate: number; cv?: number };
  stages: FunnelStage[];
  /** shared seller pool across all stages (instead of `stages[].sellers`) */
  sellers?: { count: number };
  classes?: FunnelClass[];
  dealValue?: number;
  /** provenance marks of numbers by path ("stages[0].conversion") — never dropped, carried into the output */
  marks?: Record<string, FunnelMark>;
}

/** input finding: machine code, path (JSON Pointer), text and hint */
export interface FunnelIssue { code: string; level: 'error'; path: string; text: string; hint?: string }

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const bad = (code: string, path: string, text: string, hint?: string): FunnelIssue => ({ code, level: 'error', path, text, ...(hint !== undefined ? { hint } : {}) });

function checkTime(t: unknown, path: string, out: FunnelIssue[], allowZero: boolean): void {
  if (!isObj(t)) { out.push(bad('E_FUNNEL_SHAPE', path, 'нужен объект {mean, cv?}')); return; }
  if (!isNum(t['mean']) || (allowZero ? t['mean'] < 0 : t['mean'] <= 0)) out.push(bad('E_FUNNEL_RANGE', `${path}/mean`, `среднее время должно быть ${allowZero ? '≥ 0' : '> 0'}`, 'время — в единицах воронки (timeUnit)'));
  if (t['cv'] !== undefined && (!isNum(t['cv']) || t['cv'] < 0)) out.push(bad('E_FUNNEL_RANGE', `${path}/cv`, 'разброс cv ≥ 0 (1 — случайно, 0 — ровно)'));
}
/** provenance mark: {status: string, source?: string} — a mark holds no numbers */
export const markOk = (m: unknown): boolean => isObj(m) && typeof m['status'] === 'string' && (m['source'] === undefined || typeof m['source'] === 'string');
const isProb = (x: unknown): x is number => isNum(x) && x >= 0 && x <= 1;

/** Validates the shape and meaning of the input. Guesses nothing: anything missing is an error with a hint. */
export function validateFunnel(raw: unknown): { ok: true; spec: FunnelSpec } | { ok: false; issues: FunnelIssue[] } {
  const out: FunnelIssue[] = [];
  if (!isObj(raw)) return { ok: false, issues: [bad('E_FUNNEL_SHAPE', '/', 'вход — объект воронки')] };
  if (raw['kind'] !== FUNNEL_KIND) out.push(bad('E_FUNNEL_SHAPE', '/kind', `вид файла должен быть «${FUNNEL_KIND}»`));
  const leads = raw['leads'];
  if (!isObj(leads)) out.push(bad('E_FUNNEL_SHAPE', '/leads', 'нужен поток лидов {rate, cv?}'));
  else {
    if (!isNum(leads['rate']) || leads['rate'] <= 0) out.push(bad('E_FUNNEL_RANGE', '/leads/rate', 'лидов в единицу времени > 0'));
    if (leads['cv'] !== undefined && (!isNum(leads['cv']) || leads['cv'] <= 0)) out.push(bad('E_FUNNEL_RANGE', '/leads/cv', 'разброс прихода cv > 0 (1 — случайно)'));
  }
  const stages = raw['stages'];
  const pool = raw['sellers'];
  if (pool !== undefined && (!isObj(pool) || !isNum(pool['count']) || !Number.isInteger(pool['count']) || pool['count'] < 1)) {
    out.push(bad('E_FUNNEL_RANGE', '/sellers/count', 'общий пул продавцов — целое ≥ 1'));
  }
  if (!Array.isArray(stages) || stages.length === 0) out.push(bad('E_FUNNEL_SHAPE', '/stages', 'нужен хотя бы один этап'));
  else {
    const ids = new Set<string>();
    stages.forEach((s: unknown, i) => {
      const p = `/stages/${i}`;
      if (!isObj(s)) { out.push(bad('E_FUNNEL_SHAPE', p, 'этап — объект')); return; }
      const id = s['id'];
      if (typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,23}$/.test(id)) out.push(bad('E_FUNNEL_SHAPE', `${p}/id`, 'id этапа — латиница/цифры/_, с буквы, до 24 символов'));
      else if (ids.has(id) || id === 'SINK' || id === 'SRC') out.push(bad('E_FUNNEL_ID', `${p}/id`, `id «${id}» занят`));
      else ids.add(id);
      checkTime(s['work'], `${p}/work`, out, false);
      if (s['delay'] !== undefined) checkTime(s['delay'], `${p}/delay`, out, false);
      if (!isProb(s['conversion'])) out.push(bad('E_FUNNEL_RANGE', `${p}/conversion`, 'конверсия — доля от 0 до 1'));
      const sel = s['sellers'];
      if (pool !== undefined) {
        if (sel !== undefined) out.push(bad('E_FUNNEL_SELLERS', `${p}/sellers`, 'при общем пуле (/sellers) продавцы этапа не задаются', 'уберите либо /sellers, либо sellers у этапов'));
      } else if (sel === undefined) out.push(bad('E_FUNNEL_SELLERS', `${p}/sellers`, 'не сказано, сколько продавцов ведут этап', 'целое ≥ 1, "unlimited" или общий пул /sellers'));
      else if (sel !== 'unlimited' && (!isNum(sel) || !Number.isInteger(sel) || sel < 1)) out.push(bad('E_FUNNEL_RANGE', `${p}/sellers`, 'продавцов — целое ≥ 1 или "unlimited"'));
    });
  }
  const K = Array.isArray(stages) ? stages.length : 0;
  const classes = raw['classes'];
  if (classes !== undefined) {
    if (!Array.isArray(classes) || classes.length === 0) out.push(bad('E_FUNNEL_SHAPE', '/classes', 'типы лидов — непустой список'));
    else {
      const ids = new Set<string>();
      let sum = 0;
      classes.forEach((c: unknown, i) => {
        const p = `/classes/${i}`;
        if (!isObj(c)) { out.push(bad('E_FUNNEL_SHAPE', p, 'тип лида — объект')); return; }
        const id = c['id'];
        if (typeof id !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,23}$/.test(id)) out.push(bad('E_FUNNEL_SHAPE', `${p}/id`, 'id типа — латиница/цифры/_, с буквы'));
        else if (ids.has(id)) out.push(bad('E_FUNNEL_ID', `${p}/id`, `id типа «${id}» повторяется`));
        else ids.add(id);
        if (!isNum(c['share']) || c['share'] <= 0) out.push(bad('E_FUNNEL_RANGE', `${p}/share`, 'доля типа > 0'));
        else sum += c['share'];
        const conv = c['conversion'];
        if (conv !== undefined) {
          if (!Array.isArray(conv) || conv.length !== K) out.push(bad('E_FUNNEL_CLASS_CONV', `${p}/conversion`, `конверсий по этапам должно быть ${K} (по одной на этап)`));
          else conv.forEach((x: unknown, j) => { if (!isProb(x)) out.push(bad('E_FUNNEL_RANGE', `${p}/conversion/${j}`, 'конверсия — доля от 0 до 1')); });
        }
        if (c['dealValue'] !== undefined && (!isNum(c['dealValue']) || c['dealValue'] < 0)) out.push(bad('E_FUNNEL_RANGE', `${p}/dealValue`, 'цена сделки ≥ 0'));
      });
      if (sum > 0 && Math.abs(sum - 1) > 1e-9) out.push(bad('E_FUNNEL_SHARES', '/classes', `доли типов в сумме ${sum}, а должны давать 1`, 'поправьте доли — нормировать молча движок не будет'));
    }
  }
  if (raw['dealValue'] !== undefined && (!isNum(raw['dealValue']) || raw['dealValue'] < 0)) out.push(bad('E_FUNNEL_RANGE', '/dealValue', 'цена сделки ≥ 0'));
  if (raw['marks'] !== undefined && !isObj(raw['marks'])) out.push(bad('E_FUNNEL_SHAPE', '/marks', 'метки — объект «путь → {status, source?}»'));
  else if (raw['marks'] !== undefined) for (const [k, m] of Object.entries(raw['marks'] as Record<string, unknown>)) if (!markOk(m)) out.push(bad('E_FUNNEL_SHAPE', `/marks/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`, 'метка — {status: строка, source?: строка}'));
  return out.length > 0 ? { ok: false, issues: out } : { ok: true, spec: raw as unknown as FunnelSpec };
}

/* ── formula ─────────────────────────────────────────────────────────── */

interface Cls { id: string; share: number; conv: number[]; value: number }
function classesOf(spec: FunnelSpec): Cls[] {
  const base = spec.stages.map((s) => s.conversion);
  const v = spec.dealValue ?? 0;
  if (spec.classes === undefined) return [{ id: 'all', share: 1, conv: base, value: v }];
  return spec.classes.map((c) => ({ id: c.id, share: c.share, conv: c.conversion ?? base, value: c.dealValue ?? v }));
}
const prod = (xs: number[]): number => xs.reduce((a, b) => a * b, 1);

export interface FunnelStageFormula {
  id: string;
  /** share of leads reaching the stage */
  reach: number;
  /** arrivals to the stage per time unit */
  arrivalRate: number;
  /** seller load: seller-time per time unit (λ_i·w_i) */
  load: number;
  sellers: number | 'unlimited' | 'pool';
  /** utilisation of the stage's sellers; null for a pool and for "unlimited" (the pool has a shared one) */
  rho: number | null;
  /** wait for a seller — Erlang C, only when the Jackson network is exact; otherwise null */
  wq: number | null;
  /** stage time without waiting for a seller: work + customer wait */
  time: number;
}
export interface FunnelFormula {
  stages: FunnelStageFormula[];
  classes: Array<{ id: string; share: number; winProb: number; wonRate: number; revenueRate: number }>;
  /** flow of won deals λ·Σ s_c·Π p */
  wonRate: number;
  winProb: number;
  revenueRate: number;
  /** shared pool utilisation (Σ loads / N); null without a pool */
  poolRho: number | null;
  /** the highest utilisation (stage or pool) */
  maxRho: number;
  /** cycle time of a won deal with infinite sellers: Σ (work + customer wait) */
  cycleNoQueue: number;
  /** the same including waits for sellers (Jackson); null — no formula */
  cycle: number | null;
  /** mean time of a lead in the funnel (all outcomes) without / with queues */
  leadTimeNoQueue: number;
  leadTime: number | null;
  /** Little's law: leads in progress = λ·lead time */
  wipNoQueue: number;
  wip: number | null;
  /** why the wait for sellers is missing from the formula (null — it is present) */
  wqWhyNot: string | null;
}

export function funnelFormula(spec: FunnelSpec): FunnelFormula {
  const lam = spec.leads.rate;
  const cls = classesOf(spec);
  const K = spec.stages.length;
  const poolN = spec.sellers?.count;
  const exactLeads = (spec.leads.cv ?? 1) === 1;
  const stages: FunnelStageFormula[] = spec.stages.map((s, i) => {
    const reach = cls.reduce((a, c) => a + c.share * prod(c.conv.slice(0, i)), 0);
    const arrivalRate = lam * reach;
    const load = arrivalRate * s.work.mean;
    const sellers: FunnelStageFormula['sellers'] = poolN !== undefined ? 'pool' : (s.sellers ?? 'unlimited');
    const rho = typeof sellers === 'number' ? load / sellers : null;
    let wq: number | null = null;
    if (sellers === 'unlimited') wq = 0;
    else if (typeof sellers === 'number' && exactLeads && (s.work.cv ?? 1) === 1 && rho! < 1 && arrivalRate > 0) wq = mmc(arrivalRate, 1 / s.work.mean, sellers).Wq;
    else if (typeof sellers === 'number' && arrivalRate === 0) wq = 0;
    return { id: s.id, reach, arrivalRate, load, sellers, rho, wq, time: s.work.mean + (s.delay?.mean ?? 0) };
  });
  const classesOut = cls.map((c) => {
    const winProb = prod(c.conv);
    const wonRate = lam * c.share * winProb;
    return { id: c.id, share: c.share, winProb, wonRate, revenueRate: wonRate * c.value };
  });
  const wonRate = classesOut.reduce((a, c) => a + c.wonRate, 0);
  const poolRho = poolN !== undefined ? stages.reduce((a, s) => a + s.load, 0) / poolN : null;
  const rhos = [...stages.map((s) => s.rho ?? 0), poolRho ?? 0];
  const cycleNoQueue = stages.reduce((a, s) => a + s.time, 0);
  const allWq = stages.every((s) => s.wq !== null);
  const leadTimeNoQueue = stages.reduce((a, s) => a + s.reach * s.time, 0);
  const leadTime = allWq ? stages.reduce((a, s) => a + s.reach * (s.time + s.wq!), 0) : null;
  let wqWhyNot: string | null = null;
  if (!allWq) {
    wqWhyNot = poolN !== undefined ? 'общий пул продавцов на нескольких этапах — точной формулы ожидания нет, ожидание считает движок'
      : !exactLeads ? 'поток лидов не пуассоновский (cv ≠ 1) — Эрланг C не точен, ожидание считает движок'
      : 'время работы не экспоненциальное (cv ≠ 1) или этап перегружен — Эрланг C не точен, ожидание считает движок';
  }
  void K;
  return {
    stages, classes: classesOut, wonRate, winProb: wonRate / lam,
    revenueRate: classesOut.reduce((a, c) => a + c.revenueRate, 0),
    poolRho, maxRho: Math.max(...rhos),
    cycleNoQueue, cycle: allWq ? cycleNoQueue + stages.reduce((a, s) => a + s.wq!, 0) : null,
    leadTimeNoQueue, leadTime, wipNoQueue: lam * leadTimeNoQueue, wip: leadTime === null ? null : lam * leadTime, wqWhyNot,
  };
}

/* ── core network ────────────────────────────────────────────────────── */

const distOf = (t: FunnelTime): Dist => {
  const cv = t.cv ?? 1;
  if (cv === 0) return { kind: 'deterministic', mean: t.mean };
  if (cv === 1) return { kind: 'exponential', mean: t.mean };
  return { kind: 'gamma', mean: t.mean, cv };
};
export const FUNNEL_SINK = 'SINK';
export const wonTag = (classId: string): string => `won:${classId}`;

/** Funnel → core network. A stage: step `<id>` (or a transit if sellers are unlimited) + transit `<id>_wait`. */
export function funnelNetwork(spec: FunnelSpec): NetworkCfg {
  const cls = classesOf(spec);
  const withClasses = spec.classes !== undefined;
  const K = spec.stages.length;
  const pool = spec.sellers;
  const nodes: NodeCfg[] = [];
  const exitEdges = (i: number): Edge[] => {
    const next = i + 1 < K ? spec.stages[i + 1]!.id : FUNNEL_SINK;
    const edges: Edge[] = [];
    for (const c of cls) {
      const p = c.conv[i]!;
      const only = withClasses ? { classes: [c.id] } : {};
      const win = i + 1 === K ? { tag: wonTag(c.id) } : {};
      // an edge with share 0 is not added: nobody takes it, and the core's normalisation does not need it
      if (p > 0) edges.push({ to: next, prob: p, ...only, ...win });
      if (p < 1) edges.push({ to: FUNNEL_SINK, prob: 1 - p, ...only });
    }
    return edges;
  };
  spec.stages.forEach((s, i) => {
    const exits = exitEdges(i);
    const after: Edge[] = s.delay !== undefined ? [{ to: `${s.id}_wait`, prob: 1 }] : exits;
    if (pool === undefined && s.sellers === 'unlimited') nodes.push({ id: s.id, kind: 'transit', time: distOf(s.work), out: after });
    else nodes.push({
      id: s.id, kind: 'station', servers: pool !== undefined ? pool.count : (s.sellers as number), service: distOf(s.work), out: after,
      ...(pool !== undefined ? { staffedBy: 'pool' as const } : {}),
    });
    if (s.delay !== undefined) nodes.push({ id: `${s.id}_wait`, kind: 'transit', time: distOf(s.delay), out: exits });
  });
  const leadsCv = spec.leads.cv ?? 1;
  const interarrival: Dist = leadsCv === 1 ? { kind: 'exponential', mean: 1 / spec.leads.rate } : { kind: 'gamma', mean: 1 / spec.leads.rate, cv: leadsCv };
  nodes.unshift({
    id: 'SRC', kind: 'source', interarrival, route: spec.stages[0]!.id,
    ...(withClasses ? { classes: cls.map((c) => ({ id: c.id, share: c.share, priority: 1 })) } : {}),
  });
  nodes.push({ id: FUNNEL_SINK, kind: 'sink' });
  const net: NetworkCfg = { nodes };
  if (pool !== undefined) {
    const skills = Object.fromEntries(spec.stages.map((s) => [s.id, 1]));
    net.resources = Array.from({ length: pool.count }, (_, k) => ({ id: `SELLER${k + 1}`, skills: { ...skills } }));
  }
  return net;
}

/* ── run ─────────────────────────────────────────────────────────────── */

export interface FunnelRunCfg { seed: number; R: number; warmup: number; horizon: number }
export interface MeanSd { mean: number; sd: number }
export interface FunnelSim {
  run: FunnelRunCfg;
  wonRate: MeanSd;
  winShare: MeanSd;
  revenueRate: MeanSd;
  /** cycle time of a won deal (from lead arrival to signing) */
  cycle: MeanSd;
  /** time of a lead in the funnel — all outcomes */
  leadTime: MeanSd;
  /** leads in progress (time average over the window) */
  wip: MeanSd;
  /** Little's law on the engine output: |L − λ_out·W| / L, mean over replications */
  littleGap: number;
  classes: Array<{ id: string; wonRate: MeanSd; cycle: MeanSd }>;
  stages: Array<{ id: string; arrivalRate: MeanSd; rho: MeanSd | null; wq: MeanSd | null; wqP95: MeanSd | null; queue: MeanSd | null }>;
  /** utilisation of the shared seller pool */
  poolRho: MeanSd | null;
}

const ms = (xs: number[]): MeanSd => {
  const n = xs.length;
  const m = xs.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean: m, sd: 0 };
  return { mean: m, sd: Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (n - 1)) };
};

export function funnelSimulate(spec: FunnelSpec, cfg: FunnelRunCfg): FunnelSim {
  const net = funnelNetwork(spec);
  const cls = classesOf(spec);
  const runs: RunResult[] = [];
  for (let r = 0; r < cfg.R; r++) runs.push(simulate(net, { seed: cfg.seed, replication: r, warmup: cfg.warmup, horizon: cfg.horizon }));
  const win = (r: RunResult, c: string) => r.tagged?.find((t) => t.tag === wonTag(c));
  const wonOf = (r: RunResult) => cls.reduce((a, c) => a + (win(r, c.id)?.departed ?? 0), 0);
  const cycleOf = (r: RunResult) => {
    const n = wonOf(r);
    return n > 0 ? cls.reduce((a, c) => { const t = win(r, c.id); return a + (t !== undefined ? t.departed * t.leadMean : 0); }, 0) / n : NaN;
  };
  const stationIds = new Set(net.nodes.filter((n) => n.kind === 'station').map((n) => n.id));
  return {
    run: cfg,
    wonRate: ms(runs.map((r) => wonOf(r) / r.windowLen)),
    winShare: ms(runs.map((r) => (r.departures > 0 ? wonOf(r) / r.departures : NaN))),
    revenueRate: ms(runs.map((r) => cls.reduce((a, c) => a + (win(r, c.id)?.departed ?? 0) * c.value, 0) / r.windowLen)),
    cycle: ms(runs.map(cycleOf)),
    leadTime: ms(runs.map((r) => r.leadMean)),
    wip: ms(runs.map((r) => r.Lsystem)),
    littleGap: ms(runs.map((r) => Math.abs(r.Lsystem - (r.departures / r.windowLen) * r.leadMean) / r.Lsystem)).mean,
    classes: cls.map((c) => ({
      id: c.id,
      wonRate: ms(runs.map((r) => (win(r, c.id)?.departed ?? 0) / r.windowLen)),
      cycle: ms(runs.map((r) => win(r, c.id)?.leadMean ?? NaN)),
    })),
    stages: spec.stages.map((s) => {
      const st = (r: RunResult) => r.stations.find((x) => x.id === s.id);
      const tr = (r: RunResult) => r.transits?.find((x) => x.id === s.id);
      if (!stationIds.has(s.id)) {
        return { id: s.id, arrivalRate: ms(runs.map((r) => (tr(r)?.entered ?? 0) / r.windowLen)), rho: null, wq: { mean: 0, sd: 0 }, wqP95: { mean: 0, sd: 0 }, queue: { mean: 0, sd: 0 } };
      }
      return {
        id: s.id,
        arrivalRate: ms(runs.map((r) => st(r)!.served / r.windowLen)),
        rho: spec.sellers !== undefined ? null : ms(runs.map((r) => st(r)!.rho)),
        wq: ms(runs.map((r) => st(r)!.Wq)),
        wqP95: ms(runs.map((r) => st(r)!.WqP95)),
        queue: ms(runs.map((r) => st(r)!.Lq)),
      };
    }),
    poolRho: spec.sellers !== undefined ? ms(runs.map((r) => {
      const res = r.resources ?? [];
      return res.length > 0 ? res.reduce((a, x) => a + x.utilization, 0) / res.length : NaN;
    })) : null,
  };
}

/** Default run length — derived from the cycle time: warm-up 20 cycles, window 400 cycles (a technical choice, recorded in meta). */
export function funnelDefaultRun(spec: FunnelSpec): { warmup: number; horizon: number } {
  const f = funnelFormula(spec);
  const unit = Math.max(f.cycleNoQueue, 1 / spec.leads.rate);
  return { warmup: 20 * unit, horizon: 420 * unit };
}
