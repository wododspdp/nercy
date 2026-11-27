/**
 * STAFF DYNAMICS.
 *
 * From attrition, hiring time, newcomer ramp-up, vacations/sick leave and overtime it builds the EFFECTIVE
 * headcount: the steady state by an exact formula, the trajectory over time (Monte Carlo per position, own seed)
 * and the `staffing` steps for an engine step.
 *
 * The position model is an alternating renewal process: a person works X ~ Exp(μ) ("leaves with rate μ") and
 * leaves; the position stays vacant for D (hiring time — any distribution with mean D); a newcomer arrives whose
 * productivity r(τ) grows from r0 to 1 over T (linearly or as a step). At the start everyone is in place and
 * fully ramped up.
 *
 * Vacations and sick leave are a MEAN absence share a (multiplier 1 − a), overtime is a share of hours above the
 * norm o (multiplier 1 + o). This is an average, not a draw of "who did not show up" (that one belongs to a pool
 * person: `presence`).
 *
 * Exact formulas (renewal–reward theorem; independent of the shape of D):
 *   vacancy share          = μD / (1 + μD)
 *   hires per unit time    = N·μ / (1 + μD)
 *   output over a tenure   = E∫_0^X r = ∫_0^∞ r(τ)e^{−μτ}dτ
 *       linear: r0/μ + (1−r0)(1 − e^{−μT}) / (μ²T)
 *       step:   r0(1 − e^{−μT})/μ + e^{−μT}/μ
 *   effective              = N · μ·E∫r / (1 + μD) · (1 − a) · (1 + o)
 */
import { mulberry32, hashSeed, sample, type Dist } from '@ops/core';
import { markOk } from './b2b-funnel.js';

export const STAFF_KIND = 'ops-architect/staff-dynamics';

export type RampShape = 'linear' | 'step';
export interface StaffRamp { time: number; shape?: RampShape; start?: number }
export interface StaffSpec {
  kind: typeof STAFF_KIND;
  timeUnit?: string;
  /** staffed positions N */
  positions: number;
  /** attrition rate μ per person per unit time (0 — nobody leaves) */
  attrition: { rate: number };
  /** hiring time — the delay until replacement (mean and spread; cv 0 — exact, 1 — exponential) */
  hiring: { mean: number; cv?: number };
  /** newcomer ramp-up: full productivity is reached in `time` */
  rampUp: StaffRamp;
  /** absence shares (vacation, sick leave) — from 0, summing to < 1 */
  absence?: { vacation?: number; sick?: number };
  /** overtime — share of hours above the norm (0.1 = +10%) */
  overtime?: number;
  /** trajectory: horizon and step size */
  path?: { horizon: number; step: number; runs?: number; rounding?: 'round' | 'floor' };
  marks?: Record<string, { status: string; source?: string }>;
}
export interface StaffIssue { code: string; level: 'error'; path: string; text: string; hint?: string }

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isObj = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const bad = (code: string, path: string, text: string, hint?: string): StaffIssue => ({ code, level: 'error', path, text, ...(hint !== undefined ? { hint } : {}) });

export function validateStaff(raw: unknown): { ok: true; spec: StaffSpec } | { ok: false; issues: StaffIssue[] } {
  const out: StaffIssue[] = [];
  if (!isObj(raw)) return { ok: false, issues: [bad('E_STAFF_SHAPE', '/', 'вход — объект')] };
  if (raw['kind'] !== STAFF_KIND) out.push(bad('E_STAFF_SHAPE', '/kind', `вид файла должен быть «${STAFF_KIND}»`));
  const N = raw['positions'];
  if (!isNum(N) || !Number.isInteger(N) || N < 1) out.push(bad('E_STAFF_RANGE', '/positions', 'штатных должностей — целое ≥ 1'));
  const at = raw['attrition'];
  if (!isObj(at) || !isNum(at['rate']) || at['rate'] < 0) out.push(bad('E_STAFF_RANGE', '/attrition/rate', 'интенсивность ухода ≥ 0 (уходов на человека в единицу времени)', 'годовая текучка 24% при единице «месяц» — 0.02'));
  const h = raw['hiring'];
  if (!isObj(h) || !isNum(h['mean']) || h['mean'] < 0) out.push(bad('E_STAFF_RANGE', '/hiring/mean', 'срок найма ≥ 0'));
  else if (h['cv'] !== undefined && (!isNum(h['cv']) || h['cv'] < 0)) out.push(bad('E_STAFF_RANGE', '/hiring/cv', 'разброс срока найма cv ≥ 0'));
  const r = raw['rampUp'];
  if (!isObj(r)) out.push(bad('E_STAFF_SHAPE', '/rampUp', 'нужен разгон {time, shape?, start?}', 'разгона нет — time: 0'));
  else {
    if (!isNum(r['time']) || r['time'] < 0) out.push(bad('E_STAFF_RANGE', '/rampUp/time', 'время разгона ≥ 0'));
    if (r['shape'] !== undefined && r['shape'] !== 'linear' && r['shape'] !== 'step') out.push(bad('E_STAFF_RANGE', '/rampUp/shape', 'форма разгона: linear | step'));
    if (r['start'] !== undefined && (!isNum(r['start']) || r['start'] < 0 || r['start'] > 1)) out.push(bad('E_STAFF_RANGE', '/rampUp/start', 'стартовая производительность — доля от 0 до 1'));
  }
  const ab = raw['absence'];
  if (ab !== undefined) {
    if (!isObj(ab)) out.push(bad('E_STAFF_SHAPE', '/absence', 'отсутствие — {vacation?, sick?}'));
    else {
      for (const k of ['vacation', 'sick'] as const) if (ab[k] !== undefined && (!isNum(ab[k]) || ab[k] < 0 || ab[k] >= 1)) out.push(bad('E_STAFF_RANGE', `/absence/${k}`, 'доля отсутствия от 0 до 1'));
      const s = (isNum(ab['vacation']) ? ab['vacation'] : 0) + (isNum(ab['sick']) ? ab['sick'] : 0);
      if (s >= 1) out.push(bad('E_STAFF_ABSENCE', '/absence', `отпуск + больничный = ${s} ≥ 1 — людей не остаётся`));
    }
  }
  if (raw['overtime'] !== undefined && (!isNum(raw['overtime']) || raw['overtime'] < 0)) out.push(bad('E_STAFF_RANGE', '/overtime', 'переработки — доля ≥ 0'));
  const p = raw['path'];
  if (p !== undefined) {
    if (!isObj(p) || !isNum(p['horizon']) || p['horizon'] <= 0) out.push(bad('E_STAFF_RANGE', '/path/horizon', 'горизонт траектории > 0'));
    else if (!isNum(p['step']) || p['step'] <= 0 || p['step'] > p['horizon']) out.push(bad('E_STAFF_RANGE', '/path/step', 'шаг ступеней > 0 и не больше горизонта'));
    else {
      if (p['horizon'] / p['step'] > 10_000) out.push(bad('E_STAFF_GRID', '/path/step', 'больше 10 000 ступеней — шаг слишком мелкий'));
      if (p['runs'] !== undefined && (!isNum(p['runs']) || !Number.isInteger(p['runs']) || p['runs'] < 1 || p['runs'] > 10_000)) out.push(bad('E_STAFF_RANGE', '/path/runs', 'траекторий — целое от 1 до 10 000'));
      if (p['rounding'] !== undefined && p['rounding'] !== 'round' && p['rounding'] !== 'floor') out.push(bad('E_STAFF_RANGE', '/path/rounding', 'округление ступеней: round | floor'));
    }
  }
  if (raw['marks'] !== undefined && !isObj(raw['marks'])) out.push(bad('E_STAFF_SHAPE', '/marks', 'метки — объект «путь → {status, source?}»'));
  else if (raw['marks'] !== undefined) for (const [k, m] of Object.entries(raw['marks'] as Record<string, unknown>)) if (!markOk(m)) out.push(bad('E_STAFF_SHAPE', `/marks/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`, 'метка — {status: строка, source?: строка}'));
  return out.length > 0 ? { ok: false, issues: out } : { ok: true, spec: raw as unknown as StaffSpec };
}

/* ── ramp-up ─────────────────────────────────────────────────────────── */

/** productivity of a newcomer at tenure τ */
export function rampAt(r: StaffRamp, tau: number): number {
  const r0 = r.start ?? 0;
  if (tau >= r.time) return 1;
  if ((r.shape ?? 'linear') === 'step') return r0;
  return r0 + (1 - r0) * tau / r.time;
}

/** R(t) = ∫_0^t r(τ)dτ — output of a newcomer over the first t (in "full" time units) */
export function rampIntegral(r: StaffRamp, t: number): number {
  if (t <= 0) return 0;
  const r0 = r.start ?? 0;
  const T = r.time;
  if (T <= 0) return t;
  const u = Math.min(t, T);
  const head = (r.shape ?? 'linear') === 'step' ? r0 * u : r0 * u + (1 - r0) * u * u / (2 * T);
  return head + Math.max(0, t - T);
}

/** E∫_0^X r for X ~ Exp(μ) = ∫_0^∞ r(τ)e^{−μτ}dτ; μ > 0 */
export function tenureOutput(r: StaffRamp, mu: number): number {
  const r0 = r.start ?? 0;
  const T = r.time;
  if (T <= 0) return 1 / mu;
  const e = Math.exp(-mu * T);
  if ((r.shape ?? 'linear') === 'step') return r0 * (1 - e) / mu + e / mu;
  return r0 / mu + (1 - r0) * (1 - e) / (mu * mu * T);
}

/* ── steady state ────────────────────────────────────────────────────── */

export interface StaffStationary {
  positions: number;
  vacancyShare: number;
  vacancies: number;
  employed: number;
  hiresPerTime: number;
  /** output lost per hire because of the ramp-up (units of "full" time) */
  rampLossPerHire: number;
  /** share of a fully ramped-up person's output for an occupied position (μ·E∫r) */
  rampEfficiency: number;
  absenceShare: number;
  overtime: number;
  effective: number;
  /** breakdown: N − vacancies − ramp-up − absence + overtime = effective */
  waterfall: { nominal: number; vacancies: number; ramp: number; absence: number; overtime: number; effective: number };
}

export function staffStationary(spec: StaffSpec): StaffStationary {
  const N = spec.positions;
  const mu = spec.attrition.rate;
  const D = spec.hiring.mean;
  const a = (spec.absence?.vacation ?? 0) + (spec.absence?.sick ?? 0);
  const o = spec.overtime ?? 0;
  const vacancyShare = mu * D / (1 + mu * D);
  const rampEfficiency = mu > 0 ? mu * tenureOutput(spec.rampUp, mu) : 1;
  const rampLossPerHire = mu > 0 ? 1 / mu - tenureOutput(spec.rampUp, mu) : rampIntegralLoss(spec.rampUp);
  const vac = N * vacancyShare;
  const employed = N - vac;
  const ramp = employed * (1 - rampEfficiency);
  const absence = (employed - ramp) * a;
  const overtime = (employed - ramp - absence) * o;
  const effective = employed - ramp - absence + overtime;
  return {
    positions: N, vacancyShare, vacancies: vac, employed, hiresPerTime: N * mu / (1 + mu * D), rampLossPerHire, rampEfficiency,
    absenceShare: a, overtime: o, effective,
    waterfall: { nominal: N, vacancies: vac, ramp, absence, overtime, effective },
  };
}
/** at μ = 0 there are no hires, but the "loss per hire" is still defined as a number: T − R(T) */
const rampIntegralLoss = (r: StaffRamp): number => r.time - rampIntegral(r, r.time);

/* ── trajectory ──────────────────────────────────────────────────────── */

const hireDist = (h: StaffSpec['hiring']): Dist => {
  const cv = h.cv ?? 1;
  if (cv === 0 || h.mean === 0) return { kind: 'deterministic', mean: h.mean };
  if (cv === 1) return { kind: 'exponential', mean: h.mean };
  return { kind: 'gamma', mean: h.mean, cv };
};

export interface StaffPath {
  horizon: number;
  step: number;
  runs: number;
  seed: number;
  /** per step: mean occupied positions and effective headcount (averaged over the step and the trajectories) */
  series: Array<{ from: number; to: number; employed: number; effective: number }>;
  /** steps for the engine step (`StationCfg.staffing` / `servers`): integers, no period; beyond the horizon there are no people */
  staffing: { steps: Array<{ until: number; servers: number }> };
  /** maximum over the steps — for the step's `servers` */
  serversMax: number;
  /** time-average of the effective headcount (checked against the steady state) */
  meanEffective: number;
}

/**
 * Monte Carlo: `runs` trajectories × N positions, each position with its own RNG stream
 * (`hashSeed(seed, 'staff', run, position)`). The integral over a step is exact (the ramp-up is piecewise linear).
 */
export function staffPath(spec: StaffSpec, seed: number): StaffPath {
  const path = spec.path ?? { horizon: 0, step: 1 };
  const H = path.horizon;
  const dt = path.step;
  const runs = path.runs ?? 200;
  const nCells = Math.ceil(H / dt - 1e-9);
  const emp = new Float64Array(nCells);
  const eff = new Float64Array(nCells);
  const mu = spec.attrition.rate;
  const hd = hireDist(spec.hiring);
  const ramp = spec.rampUp;
  const edge = (k: number) => Math.min(H, (k + 1) * dt);
  /** add to the steps the segment [s, e) of work by a person hired at hireAt (hireAt = −∞ — fully ramped up) */
  const addWork = (s: number, e: number, hireAt: number) => {
    if (e <= s) return;
    for (let k = Math.floor(s / dt); k < nCells && k * dt < e; k++) {
      const a = Math.max(s, k * dt);
      const b = Math.min(e, edge(k));
      if (b <= a) continue;
      emp[k]! += b - a;
      eff[k]! += hireAt === -Infinity ? b - a : rampIntegral(ramp, b - hireAt) - rampIntegral(ramp, a - hireAt);
    }
  };
  for (let run = 0; run < runs; run++) {
    for (let pos = 0; pos < spec.positions; pos++) {
      const rng = mulberry32(hashSeed(seed, 'staff', run, pos));
      let t = 0;
      let hireAt = -Infinity;
      while (t < H) {
        const tenure = mu > 0 ? sample({ kind: 'exponential', mean: 1 / mu }, rng) : Infinity;
        const leave = t + tenure;
        addWork(t, Math.min(leave, H), hireAt);
        if (leave >= H) break;
        t = leave + sample(hd, rng);
        hireAt = t;
      }
    }
  }
  const mult = (1 - ((spec.absence?.vacation ?? 0) + (spec.absence?.sick ?? 0))) * (1 + (spec.overtime ?? 0));
  const series = Array.from({ length: nCells }, (_, k) => {
    const len = (edge(k) - k * dt) * runs;
    return { from: k * dt, to: edge(k), employed: emp[k]! / len, effective: eff[k]! / len * mult };
  });
  const round = path.rounding === 'floor' ? (x: number) => Math.floor(x + 1e-9) : (x: number) => Math.round(x);
  const steps = series.map((s) => ({ until: s.to, servers: round(s.effective) }));
  // adjacent identical steps are merged — the same shift, a shorter record
  const merged: Array<{ until: number; servers: number }> = [];
  for (const st of steps) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.servers === st.servers) last.until = st.until;
    else merged.push({ ...st });
  }
  const meanEffective = series.reduce((a, s) => a + s.effective * (s.to - s.from), 0) / H;
  return { horizon: H, step: dt, runs, seed, series, staffing: { steps: merged }, serversMax: Math.max(0, ...merged.map((s) => s.servers)), meanEffective };
}
