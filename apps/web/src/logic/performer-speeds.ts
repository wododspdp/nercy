/**
 * SPEED PER PERFORMER from the log: people on the same step work at different speeds — the model should know that,
 * but only when the log SHOWS it rather than noise.
 *
 * Numbers are computed in code:
 *  - work time is "end − start" (as in shape fitting, `step-fits.ts`), the unit is hours;
 *  - the performer is a log column (`LogRecord.resource`), the name is normalized as in `staff-from-log.ts` (case, spaces);
 *  - "are they distinguishable at all" — Kruskal–Wallis over people with ≥ `HET_MIN_GROUP` observations plus a practical
 *    difference of medians (`splitTest`, same thresholds as the heterogeneity check: p < 0.01 AND ≥ ×1.25). Not distinguishable —
 *    verdict `indistinct`: per-person speed is NOT carried into the model, the step keeps a common shape (a refusal with a reason);
 *  - a person's speed = step mean (over everyone included) ÷ their mean: 2 means twice as fast (same as `skills`);
 *  - the interval is a stratified bootstrap (people are resampled separately, the base comes from the same resamples), 95 %
 *    percentile; the RNG stream is derived from the step name (`hashSeed`), the run is reproducible to the bit;
 *  - a person who holds > 1.05 jobs at once on average (`staffFromLog`) is refused: their "end − start"
 *    is not work time (attention is split); they are excluded from the test and from the base.
 * This is NOT an employee ranking: speed is confounded with the job mix each person gets (stated in the output).
 *
 * JOB-MIX ADJUSTMENT (type × person). If the step's jobs have a job type (`cls`, ≥ 2 distinct),
 * the `mix` block: time = type heaviness × person slowness (multiplicative model, fitted on cells — `mixFit`),
 * adjusted speed = 1 ÷ slowness (the mean over jobs is 1, as for the raw one), the "heaviness" of a person's mix = mean
 * heaviness of their types ÷ step mean (> 1 — they get the heavy ones). Distinguishability — the same Kruskal–Wallis and the same
 * thresholds on times divided by type heaviness; the interval is a bootstrap on its own RNG stream (the raw numbers above stay
 * bit-identical). Someone "slow" on heavy jobs may turn out ordinary after adjustment — that is exactly what is checked. A type that
 * is essentially done by one person (≥ 95 % or the others have < 10 jobs) does not separate type from person: when the share of such jobs is > `MIX_CONFOUND_MAX` the adjustment is refused.
 */
import { hashSeed, mulberry32, tr } from '@ops/core';
import type { LogRecord } from './import-log.js';
import { splitTest, HET_MIN_GROUP, HET_ALPHA, HET_EFFECT, fmtP } from './heterogeneity.js';
import { staffFromLog, MULTITASK_MIX_THRESHOLD } from './staff-from-log.js';

/** bootstrap repetitions (ceiling; fewer on large logs — see `bootReps`) */
export const PERF_BOOT = 1000;
const BOOT_BUDGET = 2e7;
const bootReps = (n: number): number => Math.max(200, Math.min(PERF_BOOT, Math.floor(BOOT_BUDGET / Math.max(1, n))));

export interface PerformerSpeed {
  /** name in the log (the most frequent spelling) */
  id: string;
  n: number;
  /** mean and cv of work time, h */
  mean: number;
  cv: number;
  /** speed = step mean ÷ person mean; 95 % CI — bootstrap */
  speed: number;
  lo: number;
  hi: number;
  /** 95 % CI of the person's own cv (bootstrap) */
  cvLo: number;
  cvHi: number;
  /** share of the step's jobs done by this person (among those included) */
  share: number;
}

export interface StepPerformers {
  step: string;
  /** `distinct` — people are distinguishable, speeds can be carried over; `indistinct` — common shape; `refused` — cannot be tested */
  verdict: 'distinct' | 'indistinct' | 'refused';
  why: string;
  /** Kruskal–Wallis and the ratio of extreme medians (present when tested) */
  p?: number;
  effect?: number;
  /** base: number of jobs and step mean over the included people, h */
  base?: { n: number; mean: number };
  people?: PerformerSpeed[];
  /** people with < HET_MIN_GROUP observations — not included */
  small?: string[];
  /** multitasking people — not included, and why */
  multitask?: Array<{ id: string; meanConcurrent: number }>;
  /** jobs without a performer (not included) */
  unlabeled?: number;
  /** bootstrap repetitions */
  boot?: number;
  /** job-mix adjustment — only if the step's jobs have ≥ 2 types */
  mix?: PerformerMix;
}

/** share of the step's jobs in types done by a single person above which type cannot be separated from person */
export const MIX_CONFOUND_MAX = 0.5;

export interface PerformerMix {
  /** `distinct` — distinguishable after the type adjustment; `indistinct` — the difference is explained by the job mix; `refused` — cannot be adjusted */
  verdict: 'distinct' | 'indistinct' | 'refused';
  why: string;
  p?: number;
  effect?: number;
  /** job types of the step: jobs, mean, h; people who did this type */
  classes: Array<{ cls: string; n: number; mean: number; people: number }>;
  /** share of jobs in types done by a single person (type and person are inseparable) */
  confounded: number;
  /** type-adjusted speed (95 % CI — bootstrap) and mix heaviness (mean of their types ÷ step mean) */
  people?: Array<{ id: string; speed: number; lo: number; hi: number; load: number }>;
}

/** Person key — as in `staffFromLog`: case and spaces do not make two employees. */
export const personKey = (raw: string): string => raw.trim().toLowerCase().replace(/\s+/g, ' ');

const q = (sorted: readonly number[], p: number): number => {
  const h = (sorted.length - 1) * p;
  const a = Math.floor(h);
  const b = Math.ceil(h);
  return sorted[a]! + (sorted[b]! - sorted[a]!) * (h - a);
};

/** Whether at least one log record has the performer column. */
export const hasPerformers = (records: readonly LogRecord[]): boolean => records.some((r) => r.resource !== undefined && r.resource.trim() !== '');

/**
 * Per-performer speeds for every step of the log (steps by name). An empty list — the log has no performer
 * (the caller then writes no block at all: output without the performer column is bit-identical to before).
 */
export function performerSpeeds(records: readonly LogRecord[], unitSec: number): StepPerformers[] {
  if (!hasPerformers(records)) return [];
  // multitasking is assessed over the whole log (a person splits attention across steps too)
  const multi = new Map<string, number>();
  for (const m of staffFromLog(records).members) {
    if (Number.isFinite(m.meanConcurrentBusy) && m.meanConcurrentBusy > MULTITASK_MIX_THRESHOLD) multi.set(personKey(m.id), m.meanConcurrentBusy);
  }
  const bySteps = new Map<string, LogRecord[]>();
  for (const r of records) (bySteps.get(r.node) ?? bySteps.set(r.node, []).get(r.node)!).push(r);
  const steps = [...bySteps.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return steps.map((step) => stepPerformers(step, bySteps.get(step)!, unitSec, multi));
}

function stepPerformers(step: string, rs: readonly LogRecord[], unitSec: number, multi: ReadonlyMap<string, number>): StepPerformers {
  const groups = new Map<string, number[]>();
  const clsOf = new Map<string, string[]>(); // type of each job, parallel to groups
  const names = new Map<string, Map<string, number>>();
  let unlabeled = 0;
  for (const r of rs) {
    if (r.start === undefined || r.end === undefined) continue;
    const x = (r.end - r.start) / unitSec;
    if (!Number.isFinite(x) || x < 0) continue;
    if (r.resource === undefined || r.resource.trim() === '') { unlabeled++; continue; }
    const k = personKey(r.resource);
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(x);
    (clsOf.get(k) ?? clsOf.set(k, []).get(k)!).push(r.cls === undefined ? '' : r.cls.trim());
    const v = names.get(k) ?? names.set(k, new Map()).get(k)!;
    v.set(r.resource, (v.get(r.resource) ?? 0) + 1);
  }
  const display = (k: string): string => {
    let best = k; let bn = -1;
    for (const [raw, n] of names.get(k) ?? []) if (n > bn) { best = raw; bn = n; }
    return best;
  };
  const extra = { ...(unlabeled > 0 ? { unlabeled } : {}) };
  if (groups.size === 0) return { step, verdict: 'refused', why: tr('у работ шага нет исполнителя (или нет «начала — конца»)', 'the step works have no performer (or no "start to end")'), ...extra };
  const multitask = [...groups.keys()].filter((k) => multi.has(k)).sort().map((k) => ({ id: display(k), meanConcurrent: multi.get(k)! }));
  const mt = multitask.length > 0 ? { multitask } : {};
  const keys = [...groups.keys()].filter((k) => !multi.has(k)).sort();
  const small = keys.filter((k) => groups.get(k)!.length < HET_MIN_GROUP).map(display);
  const big = keys.filter((k) => groups.get(k)!.length >= HET_MIN_GROUP);
  const sm = small.length > 0 ? { small } : {};
  if (big.length < 2) {
    const why = big.length === 0
      ? tr(`ни у одного исполнителя (без многозадачных) нет ${HET_MIN_GROUP} работ с «началом — концом» — сравнивать не по чему`, `no performer (multitaskers aside) has ${HET_MIN_GROUP} works with "start to end": nothing to compare by`)
      : tr(`исполнитель с ${HET_MIN_GROUP}+ работами один («${display(big[0]!)}») — сравнивать не с кем`, `only one performer has ${HET_MIN_GROUP}+ works ("${display(big[0]!)}"): nobody to compare with`);
    return { step, verdict: 'refused', why: `${why}; ${tr('общая форма шага', 'one shape for the step')}`, ...sm, ...mt, ...extra };
  }
  const t = splitTest('исполнитель', big.flatMap((k) => groups.get(k)!.map((x) => ({ x, g: k }))));
  const xs = big.map((k) => groups.get(k)!);
  const N = xs.reduce((a, g) => a + g.length, 0);
  const sum = (g: readonly number[]): number => g.reduce((a, b) => a + b, 0);
  const means = xs.map((g) => sum(g) / g.length);
  const base = xs.reduce((a, g) => a + sum(g), 0) / N;
  const cvOf = (g: readonly number[], m: number): number => {
    if (g.length < 2 || !(m > 0)) return 0;
    let s2 = 0;
    for (const x of g) s2 += (x - m) ** 2;
    return Math.sqrt(s2 / (g.length - 1)) / m;
  };
  if (!(base > 0) || means.some((m) => !(m > 0))) {
    return { step, verdict: 'refused', why: tr('среднее время работы у кого-то из людей 0 — скорость (среднее шага ÷ среднее человека) не определена', 'someone has a mean work time of 0: the speed (step mean ÷ person mean) is undefined'), ...sm, ...mt, ...extra };
  }
  // bootstrap: people separately, the base from the same resamples
  const B = bootReps(N);
  const rng = mulberry32(hashSeed(20261126, step, 'performer-boot'));
  const sp: number[][] = xs.map(() => []);
  const cvs: number[][] = xs.map(() => []);
  for (let b = 0; b < B; b++) {
    let tot = 0;
    const ms: number[] = [];
    xs.forEach((g, i) => {
      let s = 0; let s2 = 0;
      for (let j = 0; j < g.length; j++) { const x = g[Math.floor(rng() * g.length)]!; s += x; s2 += x * x; }
      const m = s / g.length;
      ms.push(m);
      tot += s;
      const v = g.length > 1 ? Math.max(0, (s2 - g.length * m * m) / (g.length - 1)) : 0;
      cvs[i]!.push(m > 0 ? Math.sqrt(v) / m : 0);
    });
    const bm = tot / N;
    ms.forEach((m, i) => sp[i]!.push(m > 0 ? bm / m : Number.POSITIVE_INFINITY));
  }
  const people: PerformerSpeed[] = big.map((k, i) => {
    const s = [...sp[i]!].sort((a, b) => a - b);
    const c = [...cvs[i]!].sort((a, b) => a - b);
    return {
      id: display(k), n: xs[i]!.length, mean: means[i]!, cv: cvOf(xs[i]!, means[i]!),
      speed: base / means[i]!, lo: q(s, 0.025), hi: q(s, 0.975), cvLo: q(c, 0.025), cvHi: q(c, 0.975),
      share: xs[i]!.length / N,
    };
  });
  const mixB = mixOf(step, big.map(display), xs, big.map((k) => clsOf.get(k)!), base, B); // job-mix adjustment
  const common = { p: t.p!, effect: t.effect!, base: { n: N, mean: base }, people, boot: B, ...sm, ...mt, ...extra, ...(mixB !== undefined ? { mix: mixB } : {}) };
  if (t.heterogeneous !== true) {
    return {
      step, verdict: 'indistinct',
      why: tr(`исполнители неразличимы: Краскел–Уоллис p = ${fmtP(t.p!)}, медианы различаются в ${t.effect!.toFixed(2)} раза `
        + `(различимы — при p < ${HET_ALPHA} И ≥ ×${HET_EFFECT}) — скорость по людям не переносится, общая форма шага`,
        `performers are indistinguishable: Kruskal–Wallis p = ${fmtP(t.p!)}, medians differ ${t.effect!.toFixed(2)} times `
        + `(distinguishable at p < ${HET_ALPHA} AND ≥ ×${HET_EFFECT}); speed per person is not moved, one shape for the step`),
      ...common,
    };
  }
  return {
    step, verdict: 'distinct',
    why: tr(`исполнители различимы: Краскел–Уоллис p = ${fmtP(t.p!)}, медианы различаются в ${t.effect!.toFixed(2)} раза`, `performers are distinguishable: Kruskal–Wallis p = ${fmtP(t.p!)}, medians differ ${t.effect!.toFixed(2)} times`),
    ...common,
  };
}

/**
 * Multiplicative model "time = type heaviness × person slowness" (E[x] = m_c · θ_p) over the sums of
 * person × type cells — alternating refinement (like proportional fitting): θ_p = Σ_c S_pc / Σ_c n_pc·m_c,
 * m_c = Σ_p S_pc / Σ_p n_pc·θ_p; scale — mean slowness over jobs = 1. This is the maximum-likelihood
 * estimate for exponential/gamma with a common shape; plain "time ÷ type mean" is biased when the heavy ones
 * go to the fast people (the type mean is itself confounded with the person).
 */
function mixFit(S: readonly (readonly number[])[], n: readonly (readonly number[])[], N: number): { theta: number[]; m: number[] } {
  const P = S.length;
  const C = S[0]!.length;
  let theta = new Array<number>(P).fill(1);
  let m = new Array<number>(C).fill(1);
  for (let it = 0; it < 500; it++) {
    const m2 = Array.from({ length: C }, (_x, c) => {
      let s = 0; let d = 0;
      for (let p = 0; p < P; p++) { s += S[p]![c]!; d += n[p]![c]! * theta[p]!; }
      return d > 0 ? s / d : 0;
    });
    const t2 = Array.from({ length: P }, (_x, p) => {
      let s = 0; let d = 0;
      for (let c = 0; c < C; c++) { s += S[p]![c]!; d += n[p]![c]! * m2[c]!; }
      return d > 0 ? s / d : 0;
    });
    let w = 0;
    for (let p = 0; p < P; p++) for (let c = 0; c < C; c++) w += n[p]![c]! * t2[p]!;
    const f = w / N;
    const t3 = t2.map((x) => x / f);
    const m3 = m2.map((x) => x * f);
    let delta = 0;
    for (let p = 0; p < P; p++) delta = Math.max(delta, Math.abs(t3[p]! - theta[p]!));
    theta = t3; m = m3;
    if (delta < 1e-12) break;
  }
  return { theta, m };
}

/**
 * Speed adjustment for the job mix. undefined — fewer than 2 types (nothing to adjust for: no block,
 * output bit-identical to before). An empty type (some jobs have no type) is its own type «(без типа)».
 */
function mixOf(step: string, ids: readonly string[], xs: readonly (readonly number[])[], cs: readonly (readonly string[])[], base: number, B: number): PerformerMix | undefined {
  const named = new Set<string>();
  for (const c of cs) for (const k of c) if (k !== '') named.add(k);
  if (named.size < 2) return undefined;
  const label = (k: string): string => (k === '' ? tr('(без типа)', '(no type)') : k);
  const all = new Set<string>();
  for (const c of cs) for (const k of c) all.add(k);
  const keys = [...all].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const ci = new Map(keys.map((k, i) => [k, i]));
  const cidx = cs.map((c) => c.map((k) => ci.get(k)!));
  const P = xs.length;
  const C = keys.length;
  const N = xs.reduce((a, g) => a + g.length, 0);
  const cells = (pick?: readonly (readonly number[])[]): { S: number[][]; n: number[][] } => {
    const S = Array.from({ length: P }, () => new Array<number>(C).fill(0));
    const n = Array.from({ length: P }, () => new Array<number>(C).fill(0));
    for (let p = 0; p < P; p++) {
      const ix = pick?.[p];
      const len = xs[p]!.length;
      for (let j = 0; j < len; j++) {
        const jj = ix === undefined ? j : ix[j]!;
        const c = cidx[p]![jj]!;
        S[p]![c] += xs[p]![jj]!;
        n[p]![c] += 1;
      }
    }
    return { S, n };
  };
  const { S, n } = cells();
  const classes = keys.map((k, c) => {
    let s = 0; let cnt = 0; let people = 0;
    for (let p = 0; p < P; p++) { s += S[p]![c]!; cnt += n[p]![c]!; if (n[p]![c]! > 0) people++; }
    return { cls: label(k), n: cnt, mean: s / cnt, people };
  });
  // a "one-person" type: the type's main performer has ≥ 95 % of its jobs, or the others together have < HET_MIN_GROUP jobs
  let conf = 0;
  for (let c = 0; c < C; c++) {
    let tot = 0; let top = 0;
    for (let p = 0; p < P; p++) { tot += n[p]![c]!; top = Math.max(top, n[p]![c]!); }
    if (top >= 0.95 * tot || tot - top < HET_MIN_GROUP) conf += tot;
  }
  const confounded = conf / N;
  const head = { classes, confounded };
  if (classes.some((c) => !(c.mean > 0))) return { verdict: 'refused', why: tr('у какого-то типа заявок среднее время 0 — нормировать не на что', 'some item type has a mean time of 0: nothing to normalize by'), ...head };
  if (confounded > MIX_CONFOUND_MAX) {
    return {
      verdict: 'refused',
      why: tr(`${(confounded * 100).toFixed(0)}% работ шага — в типах, которые делает по сути один человек: тип от человека не отделить `
        + '(поправка на состав заявок невозможна; сырая скорость может быть составом заявок)',
        `${(confounded * 100).toFixed(0)}% of the step works are in types done by essentially one person: type cannot be separated from person `
        + '(no adjustment for the item mix is possible; the raw speed may be the item mix)'),
      ...head,
    };
  }
  // people are comparable only through shared types — the "person — type" graph (edge: the person has ≥ HET_MIN_GROUP jobs
  // of the type) must be connected. A and B do only heavy ones, C and D only light ones: no type is "one-person", but
  // the group difference is inseparable from the type difference — a refusal, not "indistinct"
  const root = Array.from({ length: P + C }, (_, i) => i);
  const find = (i: number): number => { while (root[i] !== i) { root[i] = root[root[i]!]!; i = root[i]!; } return i; };
  for (let p = 0; p < P; p++) for (let c = 0; c < C; c++) if (n[p]![c]! >= HET_MIN_GROUP) root[find(p)] = find(P + c);
  const comps = new Set<number>();
  for (let p = 0; p < P; p++) if (xs[p]!.length > 0) comps.add(find(p));
  if (comps.size > 1) {
    return {
      verdict: 'refused',
      why: tr(`люди распались на ${comps.size} группы, не делающие общих типов заявок (≥ ${HET_MIN_GROUP} работ общего типа): разница групп неотделима от разницы типов — поправка на состав невозможна`, `people split into ${comps.size} groups that share no item types (≥ ${HET_MIN_GROUP} works of a common type): the group difference cannot be separated from the type difference; no mix adjustment is possible`),
      ...head,
    };
  }
  const fit = mixFit(S, n, N);
  const rs = xs.map((g, p) => g.map((x, j) => x / fit.m[cidx[p]![j]!]!));
  const t = splitTest('исполнитель', rs.flatMap((g, p) => g.map((x) => ({ x, g: String(p).padStart(6, '0') }))));
  const load = cidx.map((c) => c.reduce((a, k) => a + fit.m[k]!, 0) / c.length / base);
  // bootstrap on its own stream: a person's jobs are resampled (time together with type), the model is refitted
  const rng = mulberry32(hashSeed(20261127, step, 'performer-mix-boot'));
  const sp: number[][] = xs.map(() => []);
  for (let b = 0; b < B; b++) {
    const pick: number[][] = xs.map((g) => {
      const ix: number[] = [];
      for (let j = 0; j < g.length; j++) ix.push(Math.floor(rng() * g.length));
      return ix;
    });
    const cb = cells(pick);
    const fb = mixFit(cb.S, cb.n, N);
    fb.theta.forEach((th, p) => sp[p]!.push(th > 0 ? 1 / th : Number.POSITIVE_INFINITY));
  }
  const people = ids.map((id, p) => {
    const s = [...sp[p]!].sort((a, b) => a - b);
    const th = fit.theta[p]!;
    return { id, speed: th > 0 ? 1 / th : Number.POSITIVE_INFINITY, lo: q(s, 0.025), hi: q(s, 0.975), load: load[p]! };
  });
  if (t.p === undefined) return { verdict: 'refused', why: tr(`после поправки сравнить нельзя: ${t.skipped ?? '—'}`, `cannot compare after the adjustment: ${t.skipped ?? '—'}`), ...head, people };
  const kw = tr(`Краскел–Уоллис по времени, делённому на тяжесть типа: p = ${fmtP(t.p)}, медианы различаются в ${t.effect!.toFixed(2)} раза`, `Kruskal–Wallis on time divided by the type weight: p = ${fmtP(t.p)}, medians differ ${t.effect!.toFixed(2)} times`);
  if (t.heterogeneous !== true) {
    return {
      verdict: 'indistinct',
      why: tr(`с поправкой на тип заявки исполнители неразличимы (${kw}) — разница сырой скорости объясняется составом заявок, а не человеком`, `adjusted for item type, performers are indistinguishable (${kw}); the raw speed difference is explained by the item mix, not the person`),
      p: t.p, effect: t.effect!, ...head, people,
    };
  }
  return { verdict: 'distinct', why: tr(`с поправкой на тип заявки исполнители различимы (${kw})`, `adjusted for item type, performers are distinguishable (${kw})`), p: t.p, effect: t.effect!, ...head, people };
}

/** The job-mix adjustment line (empty — no block). */
export function mixLine(s: StepPerformers): string {
  const m = s.mix;
  if (m === undefined) return '';
  if (m.verdict === 'refused') return tr(`поправка на состав заявок «${s.step}»: не сделана — ${m.why}`, `item mix adjustment "${s.step}": not done: ${m.why}`);
  const ppl = (m.people ?? []).map((p) => `${p.id} ×${r3(p.speed)} [${r3(p.lo)}; ${r3(p.hi)}] (${tr('тяжесть состава', 'mix weight')} ×${r3(p.load)})`).join('; ');
  return tr(`поправка на состав заявок «${s.step}»: ${m.why}; ${ppl}`, `item mix adjustment "${s.step}": ${m.why}; ${ppl}`);
}

const r3 = (x: number): string => String(+x.toPrecision(3));

/** Report line for a step (for the discover console and apply-fit warnings). */
export function performersLine(s: StepPerformers): string {
  if (s.verdict === 'refused') return tr(`скорость по исполнителям «${s.step}»: не оценена — ${s.why}`, `speed by performer "${s.step}": not estimated: ${s.why}`);
  const ppl = (s.people ?? []).map((p) => `${p.id} ×${r3(p.speed)} [${r3(p.lo)}; ${r3(p.hi)}] (n=${p.n}, ${tr('доля', 'share')} ${(p.share * 100).toFixed(0)}%)`).join('; ');
  // with a job type, the mix adjustment decides (as does apply-fit --performers-mix adjust)
  const mv = s.mix !== undefined && s.mix.verdict !== 'refused' ? s.mix.verdict : undefined;
  const tail = mv === 'indistinct'
    ? (s.verdict === 'distinct' ? tr(' — НЕ переносить: разница — состав заявок (apply-fit --performers этот шаг не тронет)', '; do NOT move: the difference is the item mix (apply-fit --performers will not touch this step)') : '')
    : mv === 'distinct'
      ? tr(' — перенести в модель: ops apply-fit … --performers speed (перенесётся скорость С ПОПРАВКОЙ на тип заявки)', '; move into the model: ops apply-fit … --performers speed (the speed ADJUSTED for item type is moved)')
      : s.verdict === 'distinct'
        ? tr(' — перенести в модель: ops apply-fit … --performers speed (скорость смешана с составом заявок у каждого; не рейтинг людей)', "; move into the model: ops apply-fit … --performers speed (the speed is mixed with each person's item mix; not a rating of people)")
        : '';
  const mx = mixLine(s); // job-mix adjustment line
  return tr(`скорость по исполнителям «${s.step}»: ${s.why}; ${ppl}${tail}${mx !== '' ? `; ${mx}` : ''}`, `speed by performer "${s.step}": ${s.why}; ${ppl}${tail}${mx !== '' ? `; ${mx}` : ''}`);
}
