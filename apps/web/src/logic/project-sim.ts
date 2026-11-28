/**
 * Projects — project schedule and portfolio: CPM, PERT and Monte Carlo "done by the date with probability p",
 * load of shared people over time.
 *
 * A separate module: the DES core is untouched, only the RNG comes from `@ops/core`. Time is in input units (days/weeks).
 * The schedule is early (ASAP): a task starts as soon as all its predecessors have finished (finish→start) and the project
 * start has come. There is NO levelling to headcount — overload is shown, not removed.
 *
 * Cross-checks (`project-sim.test.ts`): constant durations — MC = CPM in every replication; a PERT chain — mean
 * Σ(a+4m+b)/6 and variance Σ(μ−a)(b−μ)/7; two parallel U(0,1) — P(≤t) = t²; a chain of two U(0,1) — t²/2.
 */
import { mulberry32, hashSeed, type Rng } from '@ops/core';
import { normCdf } from '@ops/analytic';

export type Dur =
  | { kind: 'const'; value: number }
  | { kind: 'uniform'; a: number; b: number }
  | { kind: 'triangular'; a: number; m: number; b: number }
  | { kind: 'pert'; a: number; m: number; b: number };

export interface Need { role: string; units: number }
export interface Task { id: string; duration: Dur; deps: string[]; needs: Need[] }
export interface Project { id: string; start: number; deadline: number | null; tasks: Task[] }
export interface Person { role: string; count: number }

export interface ProjectInput {
  replications: number;
  seed: number;
  probabilities: number[];
  bucket: number;
  people: Person[];
  projects: Project[];
  marks?: Record<string, unknown>;
}

export const PROJECT_KIND = 'ops-architect/project';

export interface PrjIssue { code: string; level: 'error' | 'warn'; path: string; text: string }
const err = (path: string, text: string, code = 'E_INPUT'): PrjIssue => ({ code, level: 'error', path, text });

/* ── duration distributions ── */

export function durMean(d: Dur): number {
  switch (d.kind) {
    case 'const': return d.value;
    case 'uniform': return (d.a + d.b) / 2;
    case 'triangular': return (d.a + d.m + d.b) / 3;
    case 'pert': return (d.a + 4 * d.m + d.b) / 6;
  }
}

/** exact variance of the distribution (for beta-PERT — (μ−a)(b−μ)/7) */
export function durVar(d: Dur): number {
  switch (d.kind) {
    case 'const': return 0;
    case 'uniform': return (d.b - d.a) ** 2 / 12;
    case 'triangular': return (d.a * d.a + d.m * d.m + d.b * d.b - d.a * d.m - d.a * d.b - d.m * d.b) / 18;
    case 'pert': { const mu = durMean(d); return (mu - d.a) * (d.b - mu) / 7; }
  }
}

/**
 * Variance for the PERT estimate of the finish: for `pert` — the "classic" ((b−a)/6)², as in textbooks and Excel templates;
 * for other kinds — the exact `durVar` (((b−a)/6)² for a uniform understated σ by a factor of √3).
 */
export function classicPertVar(d: Dur): number {
  return d.kind === 'pert' ? ((d.b - d.a) / 6) ** 2 : durVar(d);
}

function normal(rng: Rng): number {
  // Box–Muller, one of the two variates; 1 − u avoids log(0)
  const u1 = 1 - rng(); const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Gamma(α ≥ 1, 1) — Marsaglia–Tsang */
function gamma(alpha: number, rng: Rng): number {
  const d = alpha - 1 / 3; const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x: number; let v: number;
    do { x = normal(rng); v = 1 + c * x; } while (v <= 0);
    v = v * v * v;
    const u = 1 - rng();
    if (u < 1 - 0.0331 * x ** 4) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export function sampleDur(d: Dur, rng: Rng): number {
  switch (d.kind) {
    case 'const': return d.value;
    case 'uniform': return d.a + (d.b - d.a) * rng();
    case 'triangular': {
      if (d.b === d.a) return d.a;
      const u = rng(); const fc = (d.m - d.a) / (d.b - d.a);
      return u < fc ? d.a + Math.sqrt(u * (d.b - d.a) * (d.m - d.a)) : d.b - Math.sqrt((1 - u) * (d.b - d.a) * (d.b - d.m));
    }
    case 'pert': {
      if (d.b === d.a) return d.a;
      const al = 1 + 4 * (d.m - d.a) / (d.b - d.a); const be = 1 + 4 * (d.b - d.m) / (d.b - d.a);
      const x = gamma(al, rng); const y = gamma(be, rng);
      return d.a + (d.b - d.a) * (x / (x + y));
    }
  }
}

/* ── input validation ── */

const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x);
const isId = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 80;

function unknownKeys(o: Record<string, unknown>, allowed: readonly string[], path: string, out: PrjIssue[]): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) out.push(err(`${path}/${k}`, `неизвестное поле «${k}»`));
}

function checkDur(x: unknown, path: string, out: PrjIssue[]): Dur | null {
  if (!isObj(x)) { out.push(err(path, 'нужен объект длительности {kind, …}')); return null; }
  const n0 = out.length;
  const k = x['kind'];
  if (k === 'const') {
    unknownKeys(x, ['kind', 'value'], path, out);
    if (!isNum(x['value']) || x['value'] < 0) out.push(err(`${path}/value`, 'value — число ≥ 0'));
  } else if (k === 'uniform') {
    unknownKeys(x, ['kind', 'a', 'b'], path, out);
    if (!isNum(x['a']) || x['a'] < 0) out.push(err(`${path}/a`, 'a — число ≥ 0'));
    else if (!isNum(x['b']) || x['b'] < x['a']) out.push(err(`${path}/b`, 'b — число ≥ a'));
  } else if (k === 'triangular' || k === 'pert') {
    unknownKeys(x, ['kind', 'a', 'm', 'b'], path, out);
    if (!isNum(x['a']) || x['a'] < 0) out.push(err(`${path}/a`, 'a — число ≥ 0 (оптимистичная)'));
    else if (!isNum(x['m']) || x['m'] < x['a']) out.push(err(`${path}/m`, 'm — число, a ≤ m (наиболее вероятная)'));
    else if (!isNum(x['b']) || x['b'] < x['m']) out.push(err(`${path}/b`, 'b — число, m ≤ b (пессимистичная)'));
  } else out.push(err(`${path}/kind`, 'вид длительности: const | uniform | triangular | pert'));
  return out.length === n0 ? (x as unknown as Dur) : null;
}

export type ProjectParse = { ok: true; input: ProjectInput; assumptions: string[] } | { ok: false; errors: PrjIssue[] };

/** Topological order (Kahn, ties broken by input order) or the ids of tasks caught in a cycle. */
export function topoOrder(tasks: readonly Task[]): { order: number[] } | { cycle: string[] } {
  const idx = new Map(tasks.map((t, i) => [t.id, i]));
  const indeg = tasks.map((t) => t.deps.length);
  const succ: number[][] = tasks.map(() => []);
  tasks.forEach((t, i) => { for (const d of t.deps) succ[idx.get(d)!]!.push(i); });
  const ready: number[] = [];
  indeg.forEach((v, i) => { if (v === 0) ready.push(i); });
  const order: number[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => a - b);
    const i = ready.shift()!;
    order.push(i);
    for (const j of succ[i]!) if (--indeg[j]! === 0) ready.push(j);
  }
  if (order.length < tasks.length) return { cycle: tasks.filter((_, i) => indeg[i]! > 0).map((t) => t.id) };
  return { order };
}

export function parseProject(raw: unknown): ProjectParse {
  const out: PrjIssue[] = [];
  const assumptions: string[] = [];
  if (!isObj(raw)) return { ok: false, errors: [err('/', 'вход — объект JSON')] };
  unknownKeys(raw, ['kind', 'version', 'replications', 'seed', 'probabilities', 'bucket', 'people', 'projects', 'marks'], '', out);
  if (raw['kind'] !== PROJECT_KIND) out.push(err('/kind', `kind должен быть «${PROJECT_KIND}»`));
  if (raw['version'] !== 1) out.push(err('/version', 'version должен быть 1'));
  let replications = 2000;
  if (raw['replications'] === undefined) assumptions.push('replications = 2000 (условно: по умолчанию)');
  else if (!isInt(raw['replications']) || raw['replications'] < 1 || raw['replications'] > 100_000) out.push(err('/replications', 'replications — целое 1…100 000'));
  else replications = raw['replications'];
  let seed = 1;
  if (raw['seed'] === undefined) assumptions.push('seed = 1 (условно: по умолчанию)');
  else if (!isInt(raw['seed']) || raw['seed'] < 0 || raw['seed'] > 0xffffffff) out.push(err('/seed', 'seed — целое 0…2³²−1'));
  else seed = raw['seed'];
  let probabilities = [0.5, 0.8, 0.95];
  if (raw['probabilities'] === undefined) assumptions.push('probabilities = 0.5, 0.8, 0.95 (условно: по умолчанию)');
  else if (!Array.isArray(raw['probabilities']) || raw['probabilities'].length === 0 || !raw['probabilities'].every((p) => isNum(p) && p > 0 && p < 1)) out.push(err('/probabilities', 'probabilities — непустой массив чисел в (0,1)'));
  else probabilities = raw['probabilities'] as number[];
  let bucket = 1;
  if (raw['bucket'] === undefined) assumptions.push('bucket = 1 (условно: окно загрузки — одна единица времени)');
  else if (!isNum(raw['bucket']) || !(raw['bucket'] > 0)) out.push(err('/bucket', 'bucket — число > 0 (ширина окна загрузки)'));
  else bucket = raw['bucket'];

  const people: Person[] = [];
  const roles = new Set<string>();
  if (raw['people'] !== undefined) {
    if (!Array.isArray(raw['people'])) out.push(err('/people', 'people — массив {role, count}'));
    else raw['people'].forEach((p, i) => {
      const path = `/people/${i}`;
      if (!isObj(p)) { out.push(err(path, 'нужен объект {role, count}')); return; }
      unknownKeys(p, ['role', 'count'], path, out);
      if (!isId(p['role'])) { out.push(err(`${path}/role`, 'role — непустая строка ≤ 80')); return; }
      if (roles.has(p['role'])) out.push(err(`${path}/role`, `роль «${p['role']}» задана дважды`));
      if (!isNum(p['count']) || !(p['count'] > 0)) { out.push(err(`${path}/count`, 'count — число > 0 (людей роли)')); return; }
      roles.add(p['role']);
      people.push({ role: p['role'], count: p['count'] });
    });
  }

  const projects: Project[] = [];
  const pids = new Set<string>();
  if (!Array.isArray(raw['projects']) || raw['projects'].length === 0) out.push(err('/projects', 'projects — непустой массив проектов'));
  else raw['projects'].forEach((p, pi) => {
    const path = `/projects/${pi}`;
    if (!isObj(p)) { out.push(err(path, 'нужен объект проекта {id, tasks, …}')); return; }
    unknownKeys(p, ['id', 'start', 'deadline', 'tasks'], path, out);
    if (!isId(p['id'])) { out.push(err(`${path}/id`, 'id — непустая строка ≤ 80')); return; }
    if (pids.has(p['id'])) out.push(err(`${path}/id`, `проект «${p['id']}» задан дважды`));
    pids.add(p['id']);
    let start = 0;
    if (p['start'] !== undefined) { if (!isNum(p['start']) || p['start'] < 0) out.push(err(`${path}/start`, 'start — число ≥ 0')); else start = p['start']; }
    let deadline: number | null = null;
    if (p['deadline'] !== undefined) { if (!isNum(p['deadline']) || p['deadline'] < 0) out.push(err(`${path}/deadline`, 'deadline — число ≥ 0 (та же шкала времени, что start)')); else deadline = p['deadline']; }
    const tasks: Task[] = [];
    const tids = new Set<string>();
    if (!Array.isArray(p['tasks']) || p['tasks'].length === 0) { out.push(err(`${path}/tasks`, 'tasks — непустой массив задач')); return; }
    const n0 = out.length;
    p['tasks'].forEach((t, ti) => {
      const tp = `${path}/tasks/${ti}`;
      if (!isObj(t)) { out.push(err(tp, 'нужен объект задачи {id, duration, deps?, needs?}')); return; }
      unknownKeys(t, ['id', 'duration', 'deps', 'needs'], tp, out);
      if (!isId(t['id'])) { out.push(err(`${tp}/id`, 'id — непустая строка ≤ 80')); return; }
      if (tids.has(t['id'])) out.push(err(`${tp}/id`, `задача «${t['id']}» задана дважды`));
      tids.add(t['id']);
      const duration = checkDur(t['duration'], `${tp}/duration`, out);
      const deps: string[] = [];
      if (t['deps'] !== undefined) {
        if (!Array.isArray(t['deps']) || !t['deps'].every(isId)) out.push(err(`${tp}/deps`, 'deps — массив id задач этого проекта'));
        else deps.push(...(t['deps'] as string[]));
        if (new Set(deps).size !== deps.length) out.push(err(`${tp}/deps`, 'повтор в deps'));
      }
      const needs: Need[] = [];
      if (t['needs'] !== undefined) {
        if (!Array.isArray(t['needs'])) out.push(err(`${tp}/needs`, 'needs — массив {role, units}'));
        else t['needs'].forEach((nd, ni) => {
          const np = `${tp}/needs/${ni}`;
          if (!isObj(nd)) { out.push(err(np, 'нужен объект {role, units}')); return; }
          unknownKeys(nd, ['role', 'units'], np, out);
          if (!isId(nd['role']) || !roles.has(nd['role'])) { out.push(err(`${np}/role`, `роль «${String(nd['role'])}» не задана в people`)); return; }
          if (!isNum(nd['units']) || !(nd['units'] > 0)) { out.push(err(`${np}/units`, 'units — число > 0 (сколько людей роли занято)')); return; }
          needs.push({ role: nd['role'], units: nd['units'] });
        });
      }
      if (duration !== null) tasks.push({ id: t['id'], duration, deps, needs });
    });
    if (out.length > n0) return;
    tasks.forEach((t, ti) => t.deps.forEach((d, di) => {
      if (!tids.has(d)) out.push(err(`${path}/tasks/${ti}/deps/${di}`, `зависимость «${d}» — нет такой задачи в проекте «${String(p['id'])}»`));
      else if (d === t.id) out.push(err(`${path}/tasks/${ti}/deps/${di}`, 'задача зависит сама от себя', 'E_CYCLE'));
    }));
    if (out.length > n0) return;
    const topo = topoOrder(tasks);
    if ('cycle' in topo) { out.push(err(`${path}/tasks`, `цикл зависимостей (задачи в цикле и после него): ${topo.cycle.join(', ')}`, 'E_CYCLE')); return; }
    projects.push({ id: p['id'], start, deadline, tasks });
  });
  const marks = raw['marks'];
  if (marks !== undefined && !isObj(marks)) out.push(err('/marks', 'marks — объект {путь: метка}'));
  const nTasks = projects.reduce((a, p) => a + p.tasks.length, 0);
  if (nTasks * replications > 20_000_000) out.push(err('/replications', 'задач × replications > 20 000 000 — слишком долгий прогон'));
  if (out.length > 0) return { ok: false, errors: out };
  return { ok: true, assumptions, input: { replications, seed, probabilities, bucket, people, projects, ...(isObj(marks) ? { marks } : {}) } };
}

/* ── CPM ── */

export interface CpmTask { id: string; duration: number; es: number; ef: number; ls: number; lf: number; slack: number; critical: boolean }
export interface Cpm { finish: number; tasks: CpmTask[]; criticalPath: string[] }

const EPS = 1e-9;

/** Forward and backward pass over the given durations `dur[i]` (order as in `p.tasks`). */
export function cpm(p: Project, dur: readonly number[], order?: readonly number[]): Cpm {
  const o = order ?? (topoOrder(p.tasks) as { order: number[] }).order;
  const idx = new Map(p.tasks.map((t, i) => [t.id, i]));
  const n = p.tasks.length;
  const es = new Array<number>(n).fill(0); const ef = new Array<number>(n).fill(0);
  for (const i of o) {
    let s = p.start;
    for (const d of p.tasks[i]!.deps) s = Math.max(s, ef[idx.get(d)!]!);
    es[i] = s; ef[i] = s + dur[i]!;
  }
  let finish = p.start;
  for (let i = 0; i < n; i++) finish = Math.max(finish, ef[i]!);
  const lf = new Array<number>(n).fill(finish); const ls = new Array<number>(n).fill(0);
  for (let k = o.length - 1; k >= 0; k--) {
    const i = o[k]!;
    ls[i] = lf[i]! - dur[i]!;
    for (const d of p.tasks[i]!.deps) { const j = idx.get(d)!; lf[j] = Math.min(lf[j]!, ls[i]!); }
  }
  const tol = EPS * Math.max(1, Math.abs(finish));
  const tasks = p.tasks.map((t, i) => {
    const slack = ls[i]! - es[i]!;
    return { id: t.id, duration: dur[i]!, es: es[i]!, ef: ef[i]!, ls: ls[i]!, lf: lf[i]!, slack, critical: slack <= tol };
  });
  // a single chain: from the task with the largest EF (first in input order) back along the predecessor that "holds" it
  const path: string[] = [];
  let cur = -1;
  for (let i = 0; i < n; i++) if (cur < 0 || ef[i]! > ef[cur]! + tol) cur = i;
  while (cur >= 0) {
    path.unshift(p.tasks[cur]!.id);
    let next = -1;
    for (const d of p.tasks[cur]!.deps) { const j = idx.get(d)!; if (Math.abs(ef[j]! - es[cur]!) <= tol) { next = j; break; } }
    cur = next;
  }
  return { finish, tasks, criticalPath: path };
}

/* ── portfolio Monte Carlo ── */

export interface ProjectOut {
  id: string;
  start: number;
  deadline: number | null;
  /** CPM on mean durations */
  cpm: Cpm;
  /** PERT along the CPM critical path: mean Σμ, σ = √Σσ² (for pert — ((b−a)/6)², for others — exact), P(≤ deadline) = Φ */
  pert: { mean: number; sd: number; probByDeadline: number | null };
  mc: {
    mean: number; sd: number; min: number; max: number;
    /** the date by which the project is done with probability p (nearest rank ⌈p·n⌉) */
    quantiles: Array<{ p: number; finish: number }>;
    probByDeadline: number | null;
    /** share of replications where the task is on the critical path (zero slack) */
    criticality: Array<{ id: string; share: number }>;
  };
}

export interface RoleLoad {
  role: string;
  count: number;
  /** bucket i = [i·bucket, (i+1)·bucket) */
  meanLoad: number[];
  /** P(busy > headcount) in the bucket */
  overloadProb: number[];
  peakMeanLoad: number;
  /** share of replications with overload in at least one bucket */
  overloadAnyShare: number;
}

export interface ProjectResult {
  replications: number;
  seed: number;
  bucket: number;
  buckets: number;
  projects: ProjectOut[];
  /** the whole portfolio: finish of the last project */
  portfolio: { mean: number; quantiles: Array<{ p: number; finish: number }> };
  load: RoleLoad[];
  assumptions: string[];
  warnings: string[];
  marks?: Record<string, unknown>;
}

/** nearest-rank quantile: x_(⌈p·n⌉) in ascending order */
export function nearestRank(sorted: readonly number[], p: number): number {
  // relative tolerance: p·n in floating point can creep over an integer
  const k = Math.min(sorted.length, Math.max(1, Math.ceil(p * sorted.length * (1 - 1e-12))));
  return sorted[k - 1]!;
}

const MAX_BUCKETS = 5000;

export function simulateProjects(inp: ProjectInput, assumptions: string[] = []): ProjectResult {
  const R = inp.replications;
  const orders = inp.projects.map((p) => (topoOrder(p.tasks) as { order: number[] }).order);
  const idxs = inp.projects.map((p) => new Map(p.tasks.map((t, i) => [t.id, i])));
  const finishes = inp.projects.map(() => new Float64Array(R));
  const crit = inp.projects.map((p) => new Array<number>(p.tasks.length).fill(0));
  const esAll = inp.projects.map((p) => new Float64Array(R * p.tasks.length));
  const efAll = inp.projects.map((p) => new Float64Array(R * p.tasks.length));
  const portfolio = new Float64Array(R);
  for (let r = 0; r < R; r++) {
    const rng = mulberry32(hashSeed(inp.seed, 'proj', r));
    let pf = 0;
    inp.projects.forEach((p, pi) => {
      const n = p.tasks.length;
      const dur = p.tasks.map((t) => sampleDur(t.duration, rng));
      const ord = orders[pi]!; const idx = idxs[pi]!;
      const es = new Array<number>(n); const ef = new Array<number>(n);
      for (const i of ord) {
        let s = p.start;
        for (const d of p.tasks[i]!.deps) s = Math.max(s, ef[idx.get(d)!]!);
        es[i] = s; ef[i] = s + dur[i]!;
      }
      let fin = p.start;
      for (let i = 0; i < n; i++) fin = Math.max(fin, ef[i]!);
      const lf = new Array<number>(n).fill(fin); const ls = new Array<number>(n);
      for (let k = ord.length - 1; k >= 0; k--) {
        const i = ord[k]!;
        ls[i] = lf[i]! - dur[i]!;
        for (const d of p.tasks[i]!.deps) { const j = idx.get(d)!; lf[j] = Math.min(lf[j]!, ls[i]!); }
      }
      const tol = EPS * Math.max(1, Math.abs(fin));
      for (let i = 0; i < n; i++) {
        if (ls[i]! - es[i]! <= tol) crit[pi]![i]! += 1;
        esAll[pi]![r * n + i] = es[i]!; efAll[pi]![r * n + i] = ef[i]!;
      }
      finishes[pi]![r] = fin;
      pf = Math.max(pf, fin);
    });
    portfolio[r] = pf;
  }

  const warnings: string[] = [];
  const outProjects: ProjectOut[] = inp.projects.map((p, pi) => {
    const fs = Array.from(finishes[pi]!).sort((a, b) => a - b);
    const mean = fs.reduce((a, b) => a + b, 0) / R;
    const sd = R > 1 ? Math.sqrt(fs.reduce((a, b) => a + (b - mean) ** 2, 0) / (R - 1)) : 0;
    const means = p.tasks.map((t) => durMean(t.duration));
    const c = cpm(p, means, orders[pi]);
    const onPath = new Set(c.criticalPath);
    let pm = p.start; let pv = 0;
    p.tasks.forEach((t, i) => { if (onPath.has(t.id)) { pm += means[i]!; pv += classicPertVar(t.duration); } });
    const psd = Math.sqrt(pv);
    const pertProb = p.deadline === null ? null : psd > 0 ? normCdf((p.deadline - pm) / psd) : (p.deadline >= pm - EPS * Math.max(1, Math.abs(pm)) ? 1 : 0);
    const byDl = p.deadline === null ? null : fs.filter((f) => f <= p.deadline! + EPS * Math.max(1, p.deadline!)).length / R;
    return {
      id: p.id, start: p.start, deadline: p.deadline, cpm: c,
      pert: { mean: pm, sd: psd, probByDeadline: pertProb },
      mc: {
        mean, sd, min: fs[0]!, max: fs[R - 1]!,
        quantiles: inp.probabilities.map((q) => ({ p: q, finish: nearestRank(fs, q) })),
        probByDeadline: byDl,
        criticality: p.tasks.map((t, i) => ({ id: t.id, share: crit[pi]![i]! / R })),
      },
    };
  });
  const ps = Array.from(portfolio).sort((a, b) => a - b);

  // people load: bucket i = [i·w, (i+1)·w); share of the task's overlap with the bucket × units / w
  const w = inp.bucket;
  const horizon = ps[R - 1]!;
  let nb = Math.max(1, Math.ceil(horizon / w - 1e-9));
  if (nb > MAX_BUCKETS) { warnings.push(`окон загрузки ${nb} > ${MAX_BUCKETS}: показаны первые ${MAX_BUCKETS}; увеличьте bucket`); nb = MAX_BUCKETS; }
  const load: RoleLoad[] = inp.people.map((person) => {
    const sum = new Float64Array(nb); const over = new Float64Array(nb);
    let anyOver = 0;
    const cur = new Float64Array(nb);
    for (let r = 0; r < R; r++) {
      cur.fill(0);
      inp.projects.forEach((p, pi) => {
        const n = p.tasks.length;
        p.tasks.forEach((t, i) => {
          const units = t.needs.reduce((a, nd) => a + (nd.role === person.role ? nd.units : 0), 0);
          if (units === 0) return;
          const s = esAll[pi]![r * n + i]!; const e = efAll[pi]![r * n + i]!;
          if (!(e > s)) return;
          const b0 = Math.floor(s / w); const b1 = Math.min(nb - 1, Math.ceil(e / w) - 1);
          for (let b = b0; b <= b1; b++) {
            const ov = Math.min(e, (b + 1) * w) - Math.max(s, b * w);
            if (ov > 0) cur[b]! += units * ov / w;
          }
        });
      });
      let any = false;
      for (let b = 0; b < nb; b++) {
        sum[b]! += cur[b]!;
        if (cur[b]! > person.count + 1e-9) { over[b]! += 1; any = true; }
      }
      if (any) anyOver++;
    }
    const meanLoad = Array.from(sum, (x) => x / R);
    return {
      role: person.role, count: person.count, meanLoad, overloadProb: Array.from(over, (x) => x / R),
      peakMeanLoad: meanLoad.reduce((a, b) => Math.max(a, b), 0), overloadAnyShare: anyOver / R,
    };
  });
  return {
    replications: R, seed: inp.seed, bucket: w, buckets: nb, projects: outProjects,
    portfolio: { mean: ps.reduce((a, b) => a + b, 0) / R, quantiles: inp.probabilities.map((q) => ({ p: q, finish: nearestRank(ps, q) })) },
    load, assumptions, warnings, ...(inp.marks !== undefined ? { marks: inp.marks } : {}),
  };
}
