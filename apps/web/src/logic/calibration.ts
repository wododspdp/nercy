/**
 * CALIBRATION AGAINST MEASUREMENTS. "The senior's decision delay is 4–10 h — does the model agree?"
 *
 * Calibration targets (`net.calibration`): a model indicator and a measured value with a tolerance.
 * ONLY assumptions are fitted — numbers marked "assumed"/"interview" that carry a range; measured
 * numbers are never touched. The fit cannot leave the range by construction: the search runs inside
 * [min; max]. If there is no match within the range, that is an answer, not a reason to widen the
 * range silently: the report says "a discrepancy remains" and which assumption hit the edge.
 *
 * A match means: the target lies within the model's 95% CI over replications (or within the target's
 * tolerance, if that is wider). The search uses common random numbers (the same seed at every step):
 * the difference between steps comes from the parameter, not from noise.
 *
 * The search is coordinate-wise (pattern search) in the normalised cube of ranges: step ¼ of the
 * range; an improvement is accepted; no improvement on any coordinate halves the step. No gradients:
 * the model is noisy and stepwise (integer servers), and a gradient lies there.
 *
 * Targets on QUANTILES and SHARES, not only on means:
 *  • `lead.<class>.p50|p95` — lead time of a class (`leadByClass`; a sandbox run always includes it);
 *  • `<step>.wqP95`, `<step>.<class>.wqP95` — p95 of the step wait, overall and per class (`byClass`);
 *  • `share.<person>@<step1,step2,…>` — a person's share of work: their `servedByStation` on these steps / Σ
 *    `served` of these steps. Both quantities are "taken into service within the window", counted at the same
 *    start moment under the same window condition (locked by a test: Σ over people on a step = the step's served,
 *    on the live engine). ⚠ Engine exception — preemption (a resumption counts for the person a second time but
 *    not for the step), but `SandboxNet` has no preemption;
 *  • `lead.over:<X>` — share of requests completed within the window with lead time STRICTLY > X (from the raw
 *    `leadTimes`). The denominator is completed requests (a survivors metric: reneged and stuck requests are not
 *    included);
 *  • `lead.<class>.over:<X>` — the name is reserved: the engine does not expose per-request lead time by class;
 *    such a target is excluded with a warning and the rest are calibrated;
 *  • `lag[.<class>].p50|p95|over:<X>|early:<X>` — lateness against plan (appointment arrivals,
 *    `RunResult.appointment`): the denominator of the shares is measured requests (those that left before the
 *    measuring step are not included — a warning if they exceed 10%).
 * ⚠ A quantile (p95) is computed within a replication and averaged over replications — with a small sample per
 *    replication this is BIASED downwards (measured: ≈25 requests — −19%, ≈100 — −5%, ≈1000 — −0.5%); a warning
 *    is issued at n < 200 per replication. p50 and shares are almost unbiased.
 * The match rule is the same for all kinds: |mean over replications − target| ≤ max(tolerance, ½ 95% CI). The CI
 * is a t-interval over the indicator's values IN EACH replication (the quantile/share is computed within a
 * replication, the CI from their spread; there is no bootstrap of a quantile within one replication). At R < 2
 * the CI is zero and only the tolerance decides. For shares the tolerance is in absolute share units
 * (0.03 = ±3 p.p.); target and tolerance are in 0..1.
 */
import { carryMarks } from './mark-trail.js';
import { confidenceIntervalT } from '@ops/analytic';
import type { RunResult } from '@ops/core';
import { deadCvProblem, edgePath, edgePathOf, lateParamOf, paramValue, rangeProblem, shareMoveProblem, withParam, type ParamMark } from './param-marks.js';
import type { SandboxNet } from './sandbox.js';
import { tagOf } from './origin.js';

export interface CalTarget {
  /**
   * `leadP50` | `leadP95` | `throughput` | `<station>.wq|rho|wqP95` | `<station>.<class>.wqP95` |
   * `lead.<class>.p50|p95` | `lead.over:<X>` | `share.<person>@<step,…>` | reserved: `lead.<class>.over:<X>`,
   * `lag[.<class>].p50|p95|over:<X>|early:<X>` (see the file header)
   */
  metric: string;
  /** measured value (in model units; a share is in 0..1) */
  target: number;
  /** measurement tolerance (±, in the indicator's units; for a share — absolute share units); a match is a target within max(tolerance, ½ CI) */
  tol?: number;
  /** where the measurement comes from — for the report */
  source?: string;
}

/** Parsed indicator name. */
export type MetricSpec =
  | { kind: 'lead'; q: 'p50' | 'p95' }
  | { kind: 'throughput' }
  | { kind: 'station'; station: string; field: 'wq' | 'rho' | 'wqP95' }
  | { kind: 'stationClass'; station: string; cls: string }
  | { kind: 'leadClass'; cls: string; q: 'p50' | 'p95' }
  | { kind: 'leadOver'; x: number; cls?: string }
  | { kind: 'share'; person: string; stations: string[] }
  | { kind: 'lag'; cls?: string; stat: 'p50' | 'p95' | 'over' | 'early'; x?: number };

const FORMS = 'нужно leadP50 / leadP95 / throughput / <станция>.wq|rho|wqP95 / <станция>.<класс>.wqP95 / lead.<класс>.p50|p95 / lead.over:<порог> / share.<человек>@<шаг,…> / lag[.<класс>].p50|p95|over:<X>|early:<X>';
const NUM = '(\\d+(?:\\.\\d+)?)';
const LEAD = new RegExp(`^lead(?:\\.([^.]+))?\\.(?:(p50|p95)|over:${NUM})$`);
const LAG = new RegExp(`^lag(?:\\.([^.]+))?\\.(?:(p50|p95)|(over|early):${NUM})$`);

/** Parses an indicator name: its kind, or the reason for refusal (for a load-time warning). */
export function parseMetric(m: string): MetricSpec | { why: string } {
  if (m === 'leadP50') return { kind: 'lead', q: 'p50' };
  if (m === 'leadP95') return { kind: 'lead', q: 'p95' };
  if (m === 'throughput') return { kind: 'throughput' };
  // a station named "share" with a field (`share.wq`) is a station; a person's share always contains "@"
  if (m.startsWith('share.') && m.includes('@')) {
    const at = m.indexOf('@');
    const person = m.slice('share.'.length, at);
    const list = m.slice(at + 1);
    if (person.length === 0) return { why: 'share.<человек>@<шаг,…> — не назван человек' };
    if (list.length === 0) return { why: 'share.<человек>@<шаг,…> — после «@» — список шагов через запятую' };
    const stations = list.split(',');
    if (stations.some((s) => s.length === 0)) return { why: `share: пустой шаг в списке «${list}»` };
    if (stations.some((s) => s.includes('.') || s.includes('@'))) return { why: `share: в имени шага точка или «@» («${list}») — шаги через запятую, без поля` };
    if (new Set(stations).size !== stations.length) return { why: `share: повтор шага в списке «${list}» — served посчитался бы дважды` };
    return { kind: 'share', person, stations };
  }
  // a station named "lead" / "lag" (lead.wq) is a station indicator, not a parse failure
  const stn = /^([^.]+)\.(wq|rho|wqP95)$/.exec(m);
  if (stn !== null) return { kind: 'station', station: stn[1]!, field: stn[2] as 'wq' | 'rho' | 'wqP95' };
  if (m.startsWith('lead.')) {
    const g = LEAD.exec(m);
    if (g === null) return { why: 'нужно lead.<класс>.p50 / lead.<класс>.p95 / lead.over:<порог> / lead.<класс>.over:<порог>' };
    const cls = g[1];
    if (g[2] !== undefined) {
      if (cls === undefined) return { why: 'общий квантиль — leadP50 / leadP95; lead.<класс>.p50|p95 — по классу' };
      return { kind: 'leadClass', cls, q: g[2] as 'p50' | 'p95' };
    }
    const x = Number(g[3]);
    if (!(x > 0)) return { why: 'lead.over:<порог> — порог — число > 0 (в единицах модели)' };
    return cls === undefined ? { kind: 'leadOver', x } : { kind: 'leadOver', x, cls };
  }
  if (m.startsWith('lag.')) {
    const g = LAG.exec(m);
    if (g === null) return { why: 'нужно lag.<класс>.p50|p95|over:<X>|early:<X> (класс можно опустить)' };
    const stat = (g[2] ?? g[3]) as 'p50' | 'p95' | 'over' | 'early';
    // over:0 means "later than planned at all" (a zero threshold is valid in the engine); early:0 would coincide with it — not allowed
    if (g[4] !== undefined && !(Number(g[4]) > 0 || (g[3] === 'over' && Number(g[4]) === 0))) return { why: 'lag: порог — число > 0 (over:0 — «позже плана вообще»)' };
    return { kind: 'lag', ...(g[1] !== undefined ? { cls: g[1] } : {}), stat, ...(g[4] !== undefined ? { x: Number(g[4]) } : {}) };
  }
  const g = /^([^.]+)\.([^.]+)\.wqP95$/.exec(m);
  if (g !== null) return { kind: 'stationClass', station: g[1]!, cls: g[2]! };
  return { why: FORMS };
}

/**
 * Sample warnings — a quantile at small n per replication is biased downwards; for lateness against plan,
 * requests that left before the measuring step are not in the denominator.
 */
export function sampleWarnings(reps: readonly RunResult[], metric: string): string[] {
  const s = parseMetric(metric);
  if ('why' in s || reps.length === 0) return [];
  const avg = (f: (r: RunResult) => number | undefined): number => {
    const xs = reps.map(f).filter((x): x is number => x !== undefined && Number.isFinite(x));
    return xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
  };
  const out: string[] = [];
  const small = (n: number): void => {
    if (Number.isFinite(n) && n < 200) out.push(`цель ${metric}: квантиль по ~${Math.round(n)} значениям на репликацию — среднее p95 по репликациям смещено вниз (≈ −5% при 100, −19% при 25); удлините окно или берите p50`);
  };
  if (s.kind === 'lag') {
    const grp = (r: RunResult) => (s.cls !== undefined ? r.appointment?.find((g) => g.id === s.cls) : r.appointment?.length === 1 ? r.appointment[0] : undefined);
    const n = avg((r) => grp(r)?.n);
    const arrived = avg((r) => grp(r)?.arrived);
    if (s.stat === 'p95') small(n);
    if (Number.isFinite(n) && Number.isFinite(arrived) && arrived > 0 && n / arrived < 0.9) {
      out.push(`цель ${metric}: опоздание измерено у ${Math.round((n / arrived) * 100)}% пришедших — остальные ушли до шага замера или не успели за окно; знаменатель замера (все записи?) может быть другим`);
    }
  } else if (s.kind === 'leadClass' && s.q === 'p95') {
    small(avg((r) => r.leadByClass?.find((c) => c.id === s.cls)?.n));
  } else if ((s.kind === 'station' && s.field === 'wqP95') || s.kind === 'stationClass') {
    small(avg((r) => r.stations.find((x) => x.id === s.station)?.served));
  }
  return out;
}

/** The indicator is a share (target and tolerance in [0;1]). */
function isShareMetric(s: MetricSpec): boolean {
  return s.kind === 'share' || s.kind === 'leadOver' || (s.kind === 'lag' && (s.stat === 'over' || s.stat === 'early'));
}

/** Parses calibration targets from a file: broken ones are named and dropped, valid ones are kept. */
export function parseCalibration(raw: unknown, warnings: string[]): CalTarget[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) { warnings.push('net.calibration — не список, цели калибровки не загружены'); return undefined; }
  const out: CalTarget[] = [];
  raw.forEach((x, i) => {
    const o = x as Record<string, unknown>;
    const bad = (why: string) => warnings.push(`net.calibration[${i}]: ${why} — цель не загружена`);
    if (typeof o !== 'object' || o === null) return bad('не объект');
    if (typeof o['metric'] !== 'string') return bad(`показатель «${String(o['metric'])}» — ${FORMS}`);
    const spec = parseMetric(o['metric']);
    if ('why' in spec) return bad(`показатель «${o['metric']}» — ${spec.why}`);
    if (typeof o['target'] !== 'number' || !Number.isFinite(o['target'])) return bad('цель — не число');
    if (o['tol'] !== undefined && !(typeof o['tol'] === 'number' && Number.isFinite(o['tol']) && o['tol'] >= 0)) return bad('допуск — нужно число ≥ 0');
    if (isShareMetric(spec)) {
      // "15" instead of "0.15" is a common mistake when copying from a percentage report
      if (!(o['target'] >= 0 && o['target'] <= 1)) return bad(`доля — от 0 до 1 (получено ${o['target']}; проценты делите на 100)`);
      if (o['tol'] !== undefined && !((o['tol'] as number) <= 1)) return bad('допуск доли — от 0 до 1 (абсолютные доли: 0.03 = ±3 п.п.)');
    }
    if (o['source'] !== undefined && typeof o['source'] !== 'string') return bad('источник — не строка');
    out.push({ metric: o['metric'], target: o['target'], ...(o['tol'] !== undefined ? { tol: o['tol'] as number } : {}), ...(typeof o['source'] === 'string' ? { source: o['source'].slice(0, 200) } : {}) });
  });
  return out.length > 0 ? out : undefined;
}

/**
 * The indicator of one replication, or the reason it is missing. `absent: true` — the engine does NOT EXPOSE such
 * an indicator yet (not a typo): the target is excluded with a warning. Without `absent` — a typo/incompatibility:
 * calibration is refused.
 */
export type MetricRead = { value: number } | { why: string; absent?: true };

/** "Lateness against plan" from appointment arrivals (`RunResult.appointment`). */
export function lagOf(rep: RunResult, spec: Extract<MetricSpec, { kind: 'lag' }>): MetricRead {
  /*
   * Appointment arrivals (engine, `RunResult.appointment`): per class (or per source without classes) — p50/p95 of
   * lateness against plan and shares beyond the thresholds `appointment.thresholds` (a negative threshold t means
   * "earlier than planned by more than |t|", x < t; a non-negative one means "later than t", x > t). `early:X` is
   * threshold −X, `over:X` is threshold X.
   */
  const groups = rep.appointment;
  if (groups === undefined || groups.length === 0) return { why: '«опоздание к плану»: в сети нет прихода по записи (source/classes[].appointment) — мерить не от чего' };
  const g = spec.cls !== undefined ? groups.find((x) => x.id === spec.cls) : groups.length === 1 ? groups[0] : undefined;
  if (g === undefined) {
    return { why: spec.cls !== undefined
      ? `«опоздание к плану»: класса «${spec.cls}» нет среди приходов по записи (есть: ${groups.map((x) => x.id).join(', ')})`
      : `«опоздание к плану»: приходов по записи несколько (${groups.map((x) => x.id).join(', ')}) — укажи класс: lag.<класс>.…` };
  }
  // the measuring step is not on the class's path — n = 0, all indicators NaN; say so instead of "not a number at all"
  if (g.n === 0) return { why: `«опоздание к плану»: у «${g.id}» на шаге «${g.station}» не измерено ни одной заявки — шаг не на пути класса?` };
  if (spec.stat === 'p50') return { value: g.p50 };
  if (spec.stat === 'p95') return { value: g.p95 };
  const t = spec.stat === 'early' ? -spec.x! : spec.x!;
  const sh = g.shares.find((x) => Math.abs(x.threshold - t) < 1e-9);
  if (sh === undefined) return { why: `«опоздание к плану»: порога ${t} нет в appointment.thresholds класса «${g.id}» (есть: ${g.shares.map((x) => x.threshold).join(', ')}) — добавь его в сеть` };
  return { value: sh.share };
}

export function metricRead(rep: RunResult, metric: string): MetricRead {
  const s = parseMetric(metric);
  if ('why' in s) return { why: `показатель «${metric}»: ${s.why}` };
  const station = (id: string) => rep.stations.find((x) => x.id === id);
  switch (s.kind) {
    case 'lead': return { value: s.q === 'p50' ? rep.leadP50 : rep.leadP95 };
    case 'throughput': return { value: rep.throughput };
    case 'station': {
      const st = station(s.station);
      if (st === undefined) return { why: `показатель «${metric}» не найден в модели — опечатка в станции?` };
      return { value: s.field === 'wq' ? st.Wq : s.field === 'rho' ? st.rho : st.WqP95 };
    }
    case 'stationClass': {
      const st = station(s.station);
      if (st === undefined) return { why: `показатель «${metric}» не найден в модели — опечатка в станции?` };
      if (st.byClass === undefined) return { why: `«${metric}»: у шага «${s.station}» нет разреза по классам (в сети нет классов заявок)` };
      const c = st.byClass.find((x) => x.id === s.cls);
      if (c === undefined) return { why: `«${metric}»: класса «${s.cls}» нет у шага «${s.station}» (есть: ${st.byClass.map((x) => x.id).join(', ')})` };
      return { value: c.WqP95 };
    }
    case 'leadClass': {
      if (rep.leadByClass === undefined) return { why: `«${metric}»: в результате нет времени прохода по классам (нужны классы заявок и telemetry.leadByClass)` };
      const c = rep.leadByClass.find((x) => x.id === s.cls);
      if (c === undefined) return { why: `«${metric}»: класса «${s.cls}» нет (есть: ${rep.leadByClass.map((x) => x.id).join(', ')})` };
      return { value: s.q === 'p50' ? c.p50 : c.p95 };
    }
    case 'leadOver': {
      if (s.cls !== undefined) {
        return { absent: true, why: `«${metric}»: доля класса выше порога — движок не отдаёт время прохода по классу поштучно (только p50/p95); пока только общий lead.over:<X>` };
      }
      // no completed requests — 0/0 = NaN: the indicator is undefined (like p95 of an empty sample), not "zero beyond the threshold"
      return { value: rep.leadTimes.filter((x) => x > s.x).length / rep.leadTimes.length };
    }
    case 'share': {
      if (rep.resources === undefined) return { why: `«${metric}»: в модели нет людей (пула исполнителей) — доля человека не определена` };
      const p = rep.resources.find((x) => x.id === s.person);
      if (p === undefined) return { why: `«${metric}»: человека «${s.person}» нет в модели (есть: ${rep.resources.map((x) => x.id).join(', ')})` };
      let mine = 0; let all = 0;
      for (const id of s.stations) {
        const st = station(id);
        if (st === undefined) return { why: `«${metric}»: шага «${id}» нет в модели — опечатка?` };
        all += st.served;
        mine += p.servedByStation.find((x) => x.station === id)?.served ?? 0;
      }
      return { value: mine / all }; // nobody was served on these steps — 0/0 = NaN (undefined), not "share 0"
    }
    case 'lag': return lagOf(rep, s);
  }
}

/** The indicator of one replication; `undefined` — there is none (a typo, or the engine does not expose it — see `metricRead`). */
export function metricOf(rep: RunResult, metric: string): number | undefined {
  const r = metricRead(rep, metric);
  return 'value' in r ? r.value : undefined;
}

export interface MetricFit {
  mean: number;
  lo: number;
  hi: number;
}

function measure(reps: readonly RunResult[], metric: string): MetricFit {
  const xs = reps.map((r) => metricOf(r, metric)).filter((x): x is number => x !== undefined && Number.isFinite(x));
  if (xs.length === 0) return { mean: NaN, lo: NaN, hi: NaN };
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  if (xs.length < 2) return { mean: m, lo: m, hi: m };
  const ci = confidenceIntervalT(xs);
  return { mean: m, lo: ci.lo, hi: ci.hi };
}

/** Whether it matched: the target is within max(tolerance, ½ CI width) of the model mean. */
export function matched(fit: MetricFit, t: CalTarget): boolean {
  if (!Number.isFinite(fit.mean)) return false;
  const half = Number.isFinite(fit.hi) ? (fit.hi - fit.lo) / 2 : 0;
  return Math.abs(fit.mean - t.target) <= Math.max(t.tol ?? 0, half);
}

export interface CalParam {
  path: string;
  mark: ParamMark;
  base: number;
  lo: number;
  hi: number;
  fitted: number;
  /** the fit hit the edge of the range — the range may be wrong (a human decides) */
  atBound: 'lo' | 'hi' | null;
}

export interface CalReport {
  status: 'matched' | 'partial' | 'refused';
  reason?: string;
  /** caveats for the result (small R, excluded numbers) — to be shown next to the status */
  warnings?: string[];
  params: CalParam[];
  targets: Array<{ metric: string; target: number; tol?: number; source?: string; base: MetricFit; fitted: MetricFit; matched: boolean }>;
  evals: number;
  /** the network with fitted numbers (the number's mark stays "assumed", the source is appended) */
  net?: SandboxNet;
}

export type RunReps = (net: SandboxNet) => Promise<RunResult[]>;

/**
 * Free calibration numbers: assumptions (not measurements) with a range whose path exists in the network.
 * A server count is an integer and `withParam` rounds it; with a non-integer range the rounding pushed the
 * value OUTSIDE the range (range 1.2–1.4 → 1). So for servers the range is shrunk to the integers inside
 * it; if there is none, the number is not fitted, and this is reported.
 */
export function freeParams(net: SandboxNet, notes: string[] = []): Array<{ path: string; mark: ParamMark; base: number; lo: number; hi: number }> {
  const out = [];
  const shareOwners = new Set<string>();
  for (const [path, mark] of Object.entries(net.params ?? {})) {
    // a measurement is not fitted — but a "measured" number adjusted after measurement is already "assumed" (`tagOf`) and can be
    if (tagOf(net, path) === 'measured' || mark.lo === undefined || mark.hi === undefined) continue;
    const base = paramValue(net, path);
    if (base === undefined || !(mark.hi > mark.lo)) continue;
    // the cv of a step with a quantile-defined shape has no effect in simulation — a "fitted" value would be arbitrary
    const deadCv = deadCvProblem(net, path);
    if (deadCv !== null) { notes.push(`${deadCv} — не подгоняется`); continue; }
    /*
     * A transition share moves with renormalisation of the step's other exits — so it moves their numbers too. Hence:
     * the shift is impossible (shares by class) — not fitted; a neighbouring exit is "measured" — the fit would touch
     * a measurement; a second share of the same step — fitting it would shift the first (one free share per step).
     */
    // the customer shift (appointment arrivals) is fitted if the range edges are applicable (for exponential/lognormal the shift can only be 0)
    if (lateParamOf(path) !== null) {
      const why = rangeProblem(net, path, mark);
      if (why !== null) { notes.push(`${why} — не подгоняется`); continue; }
    }
    const edge = edgePathOf(path);
    if (edge !== null) {
      const why = shareMoveProblem(net, path);
      if (why !== null) { notes.push(`${path}: ${why} — не подгоняется`); continue; }
      /*
       * A share that cannot be moved to the range edge (a single exit, neighbours with share 0) used to crash `build`
       * with a "nobody to give to" exception — and the CLI refused the WHOLE calibration. The check is done at both
       * edges (a downward shift is impossible exactly when the neighbours are zero; interior points of the range are no
       * worse than the edges). One share per step means only it moves the neighbours: the check on the base network is
       * valid for `build` as well.
       */
      const edgeWhy = rangeProblem(net, path, mark);
      if (edgeWhy !== null) { notes.push(`${path}: ${edgeWhy} — не подгоняется`); continue; }
      const sib = net.stations.find((s) => s.id === edge.from)!.out
        .map((e) => edgePath(edge.from, e.to)).find((p) => tagOf(net, p) === 'measured'); // the share itself is not "measured" (filtered out above)
      if (sib !== undefined) { notes.push(`${path}: у соседнего выхода ${sib} «замер» — подгонка доли сдвинула бы его; не подгоняется`); continue; }
      if (shareOwners.has(edge.from)) { notes.push(`${path}: у шага ${edge.from} уже подгоняется другая доля — вторая сдвигала бы первую; не подгоняется`); continue; }
      shareOwners.add(edge.from);
    }
    let lo = mark.lo; let hi = mark.hi;
    if (edge === null && path.endsWith('.servers')) {
      lo = Math.ceil(mark.lo); hi = Math.floor(mark.hi);
      if (lo > hi) { notes.push(`${path}: в вилке ${mark.lo}–${mark.hi} нет ни одного целого числа приборов — не подгоняется`); continue; }
      if (lo === hi) { notes.push(`${path}: в вилке одно целое (${lo}) — подгонять нечего`); continue; }
    }
    out.push({ path, mark, base, lo, hi });
  }
  return out;
}

/**
 * A work-distribution weight on a step (`dispatch: {mode:'weighted', weights}`) is fitted over an EXPLICIT range
 * (`opts.weights`, CLI `--fit-weight`): weight paths are not marked in `net.params` (path marking lives in
 * param-marks.ts), so a weight has neither a mark nor a trail — the fitted weight is visible only in the report
 * (`params[]`), and this is stated. The target for a weight is `share.<person>@<step>` (the person's share of
 * work, possibly from a log: `ops calibrate --log --share`).
 */
export interface WeightRange { station: string; person: string; lo: number; hi: number }
const W_MID = '.dispatch.weights.';
export const weightPath = (station: string, person: string): string => `${station}${W_MID}${person}`;
function weightOf(path: string): { station: string; person: string } | null {
  const i = path.indexOf(W_MID);
  return i <= 0 ? null : { station: path.slice(0, i), person: path.slice(i + W_MID.length) };
}
/** value at a calibration path: a distribution weight is read here, everything else via `paramValue` */
function calValue(net: SandboxNet, path: string): number | undefined {
  const w = weightOf(path);
  if (w === null) return paramValue(net, path);
  const d = net.stations.find((s) => s.id === w.station)?.dispatch;
  // read only after `withCal` (the weight is already written); the default weight (1) is handled in `freeWeights`
  return d?.mode === 'weighted' ? d.weights[w.person] : undefined;
}
function withCal(net: SandboxNet, path: string, value: number): SandboxNet {
  const w = weightOf(path);
  if (w === null) return withParam(net, path, value);
  return { ...net, stations: net.stations.map((s) => (s.id === w.station && s.dispatch?.mode === 'weighted' ? { ...s, dispatch: { ...s.dispatch, weights: { ...s.dispatch.weights, [w.person]: value } } } : s)) };
}
/** weight ranges → free numbers (an unusable range becomes a note, not a number) */
export function freeWeights(net: SandboxNet, ranges: readonly WeightRange[], notes: string[] = []): Array<{ path: string; mark: ParamMark; base: number; lo: number; hi: number }> {
  const out = [];
  const seen = new Set<string>();
  for (const r of ranges) {
    const path = weightPath(r.station, r.person);
    const st = net.stations.find((s) => s.id === r.station);
    if (st === undefined) { notes.push(`вес ${path}: шага «${r.station}» нет — не подгоняется`); continue; }
    if (st.dispatch?.mode !== 'weighted') { notes.push(`вес ${path}: у шага «${r.station}» распределение не по весам (dispatch.mode ≠ weighted) — не подгоняется`); continue; }
    const pool = (net.resources ?? []).filter((x) => x.skills?.[r.station] !== undefined);
    if (!pool.some((x) => x.id === r.person)) { notes.push(`вес ${path}: «${r.person}» нет среди людей с навыком шага «${r.station}» — не подгоняется`); continue; }
    const base = st.dispatch.weights[r.person] ?? 1;
    if (!(Number.isFinite(r.lo) && Number.isFinite(r.hi) && r.lo >= 0 && r.hi > r.lo)) { notes.push(`вес ${path}: вилка ${r.lo}–${r.hi} — нужно 0 ≤ мин < макс — не подгоняется`); continue; }
    if (seen.has(path)) { notes.push(`вес ${path}: вилка задана дважды — берётся первая`); continue; }
    if (pool.length < 2) { notes.push(`вес ${path}: на шаге один человек — доля от веса не зависит, не подгоняется`); continue; }
    seen.add(path);
    out.push({ path, mark: { tag: 'assumed', lo: r.lo, hi: r.hi, source: 'вилка веса из --fit-weight (у веса нет метки в net.params)' } as ParamMark, base, lo: r.lo, hi: r.hi });
  }
  return out;
}

/** Below this, the CI over replications is so wide that a "match" means almost nothing. */
export const MIN_REPS_FOR_MATCH = 5;

export async function calibrate(net: SandboxNet, run: RunReps, opts: { budget?: number; weights?: readonly WeightRange[] } = {}): Promise<CalReport> {
  let targets = net.calibration ?? [];
  const budget = Math.max(1, opts.budget ?? 40);
  const warnings: string[] = [];
  const free = [...freeParams(net, warnings), ...freeWeights(net, opts.weights ?? [], warnings)];
  if (free.some((p) => weightOf(p.path) !== null)) warnings.push('веса распределения подгоняются без следа в net.params (путь веса не размечается) — подогнанное значение только в отчёте и в сети');
  const empty = (reason: string): CalReport => ({ status: 'refused', reason, params: [], targets: [], evals: 0, ...(warnings.length > 0 ? { warnings } : {}) });
  if (targets.length === 0) return empty('целей калибровки нет — задайте net.calibration (показатель, замер, допуск)');
  if (free.length === 0) return empty('подгонять нечего: нет допущений («условно»/«интервью») с вилкой мин–макс — замер не подгоняется');

  // targets naming a non-existent station are refused BEFORE any runs: a silent "no match" would be a lie about the model
  const probe = await run(net);
  let evals = 1;
  const live: CalTarget[] = [];
  for (const t of targets) {
    const r0 = probe.length > 0 ? metricRead(probe[0]!, t.metric) : undefined;
    // an indicator the engine does not expose yet (lateness against plan) is not a typo: the target is excluded and
    // the rest are calibrated; a silent "no match" would be a lie about the model, a full refusal would lose valid targets
    if (r0 !== undefined && 'why' in r0 && r0.absent === true) { warnings.push(`цель ${t.metric}: ${r0.why} — не калибруется`); continue; }
    live.push(t);
    for (const w of sampleWarnings(probe, t.metric)) warnings.push(w);
    if (r0 !== undefined && 'why' in r0) return empty(r0.why);
    // the indicator exists but is UNDEFINED (ρ of a shared-pool station is NaN): the search
    // would burn the whole budget on a "discrepancy" with no explanation
    if (probe.length > 0 && probe.every((r) => !Number.isFinite(metricOf(r, t.metric)!))) {
      return empty(`показатель «${t.metric}» в этой модели не определён (не число — например ρ станции общего пула: мощность делят несколько станций); выберите другой показатель`);
    }
  }
  if (live.length === 0) return empty('ни одной цели, которую движок умеет посчитать, — все исключены (см. предупреждения)');
  targets = live;
  if (probe.length < MIN_REPS_FOR_MATCH) {
    warnings.push(`репликаций ${probe.length} — 95% ДИ очень широк, «совпало» почти ничего не значит; нужно R ≥ ${MIN_REPS_FOR_MATCH}`);
  }
  const score = (reps: readonly RunResult[]): { f: number; fits: MetricFit[]; hits: number } => {
    const fits = targets.map((t) => measure(reps, t.metric));
    const hits = targets.filter((t, i) => matched(fits[i]!, t)).length;
    // relative error; a matched target does not pull the search further (inside the tolerance it is 0)
    const f = targets.reduce((acc, t, i) => {
      const fit = fits[i]!;
      if (!Number.isFinite(fit.mean)) return acc + 1e6;
      if (matched(fit, t)) return acc;
      const e = (fit.mean - t.target) / Math.max(Math.abs(t.target), 1e-9);
      return acc + e * e;
    }, 0);
    return { f, fits, hits };
  };
  /*
   * Accepting a step by the error sum alone lets the search abandon an already matched target (a matched
   * target weighs 0 and protects nothing). Order: more matched targets first; on a tie, a smaller error of
   * the unmatched ones.
   */
  const better = (a: { f: number; hits: number }, b: { f: number; hits: number }): boolean => a.hits > b.hits || (a.hits === b.hits && a.f < b.f);
  const build = (u: number[]): SandboxNet => free.reduce((n, p, i) => withCal(n, p.path, p.lo + u[i]! * (p.hi - p.lo)), net);
  const clamp = (x: number) => Math.min(1, Math.max(0, x));

  const base = score(probe);
  let u = free.map((p) => clamp((p.base - p.lo) / (p.hi - p.lo)));
  // the starting point is the base (it is inside the range or clamped to its edge); its score is the run already made
  let best = base;
  if (free.some((p, i) => p.lo + u[i]! * (p.hi - p.lo) !== p.base)) {
    best = score(await run(build(u)));
    evals++;
  }
  let step = 0.25;
  // ⚠ `evals < budget` here duplicates the inner loop's check (removing it is an equivalent mutation —
  // same behaviour); kept so that the budget limit is readable in the search condition itself
  while (step >= 1 / 128 && evals < budget && best.f > 0) {
    let improved = false;
    for (let i = 0; i < free.length && evals < budget; i++) {
      for (const dir of [1, -1]) {
        const v = clamp(u[i]! + dir * step);
        if (v === u[i]) continue;
        const cand = [...u]; cand[i] = v;
        // an integer number (servers) may not move — such a step does not spend a run
        if (calValue(build(cand), free[i]!.path) === calValue(build(u), free[i]!.path)) continue;
        const s = score(await run(build(cand)));
        evals++;
        if (better(s, best)) { best = s; u = cand; improved = true; break; }
        if (evals >= budget) break;
      }
    }
    if (!improved) step /= 2;
  }

  /*
   * Phase 2 — COUPLED numbers (motivated by the customer shift). Measured case: targets lag.p50 and lag.over:3 while
   * fitting lateShift and lateScale — p50 = shift + scale·m depends on both; phase 1 "matched" p50 and got stuck:
   * any step along a single coordinate broke the matched target (the "more matched first" rule) while the over:3
   * target stayed off. The search has to move along the ridge — diagonally (locked by a test: the "no diagonals"
   * mutation breaks a live calibration). In phase 2 the error of a matched target is NOT zeroed — this is
   * LOAD-BEARING (the "zero it" mutation fails 6 of 12 seed combinations; the test holds two of them).
   * Phase 2 starts only if phase 1 did not match all targets, there are ≥ 2 numbers and at least one is not at a
   * range edge (in a corner of the cube phase 2 burned the whole budget for nothing); diagonals go first; it
   * minimises the sum of squared errors of ALL targets in tolerance units (no tolerance — 0.1% of the target) over
   * coordinates and pairs (±,±). The result is taken only if it beats phase 1 under the same rule (`better`) —
   * phase 2 never gives up a matched target.
   */
  if (best.hits < targets.length && free.length >= 2 && evals < budget && u.some((x) => x > 0 && x < 1)) {
    const unit = targets.map((t) => Math.max(t.tol ?? 0, Math.abs(t.target) * 1e-3, 1e-9));
    const ls = (fits: readonly MetricFit[]): number => fits.reduce((a, fit, i) => a + (Number.isFinite(fit.mean) ? ((fit.mean - targets[i]!.target) / unit[i]!) ** 2 : Infinity), 0);
    const dirs: number[][] = [];
    // diagonals first: phase 1 has already covered the axis directions
    for (let i = 0; i < free.length; i++) for (let j = i + 1; j < free.length; j++) {
      for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) { const v = free.map(() => 0); v[i] = a; v[j] = b; dirs.push(v); }
    }
    for (let i = 0; i < free.length; i++) for (const d of [1, -1]) { const v = free.map(() => 0); v[i] = d; dirs.push(v); }
    let w = u; let cur = ls(best.fits);
    const valuesAt = (x: number[]): string => JSON.stringify(free.map((p) => calValue(build(x), p.path)));
    let step2 = 0.25;
    while (step2 >= 1 / 128 && evals < budget && best.hits < targets.length) {
      let moved = false;
      for (const d of dirs) {
        if (evals >= budget) break;
        const cand = w.map((x, i) => clamp(x + d[i]! * step2));
        if (valuesAt(cand) === valuesAt(w)) continue;
        const s = score(await run(build(cand)));
        evals++;
        if (better(s, best)) { best = s; u = cand; }
        const l = ls(s.fits);
        // a successful direction goes first in the next round: we keep following the ridge instead of retrying everything
        if (l < cur) { cur = l; w = cand; moved = true; dirs.splice(dirs.indexOf(d), 1); dirs.unshift(d); break; }
      }
      if (!moved) step2 /= 2;
    }
  }

  const fittedNet = build(u);
  const params: CalParam[] = free.map((p, i) => {
    const fitted = calValue(fittedNet, p.path)!;
    const eps = (p.hi - p.lo) * 1e-9;
    return { path: p.path, mark: p.mark, base: p.base, lo: p.lo, hi: p.hi, fitted, atBound: fitted <= p.lo + eps ? 'lo' : fitted >= p.hi - eps ? 'hi' : null };
  });
  // the number's mark stays an assumption; the source is appended — it shows the number was fitted, not measured
  const note = `подогнано калибровкой к ${targets.map((t) => `${t.metric}=${t.target}`).join(', ')}`;
  /*
   * Fit trail — every changed number (including a share renormalised after its fitted neighbour, which would
   * otherwise change silently and lose its source) gets a record "fit: was → now", with the previous mark in `was`.
   */
  const fittedPaths = new Set(params.map((p) => p.path));
  const carried = carryMarks(net, fittedNet, 'calibration', note, (path) => {
    if (fittedPaths.has(path)) return note;
    const e = edgePathOf(path);
    const by = e === null ? undefined : params.find((p) => edgePathOf(p.path)?.from === e.from);
    return by !== undefined ? `перенормировано вслед за ${by.path} (${note})` : undefined;
  });
  const outNet: SandboxNet = { ...carried, params: { ...(carried.params ?? {}) } };
  for (const p of params) {
    const prev = outNet.params![p.path];
    if (prev === undefined) continue;
    // the previous free-text source + the fit record (e.g. "со слов старшего; подогнано калибровкой …");
    // the source is taken from the trail only if the trail was appended by THIS step; otherwise the source of a
    // previous step would come back for a number the fit did not move
    const last = prev.trail?.[prev.trail.length - 1];
    const grew = last !== undefined && last !== net.params?.[p.path]?.trail?.at(-1); // compare by record, not by length: the trail is truncated to TRAIL_MAX
    const was = grew ? last.was.source : prev.source;
    outNet.params![p.path] = { ...prev, source: `${was ? `${was}; ` : ''}${note}`.slice(0, 200) };
  }
  const rows = targets.map((t, i) => ({ ...t, base: base.fits[i]!, fitted: best.fits[i]!, matched: matched(best.fits[i]!, t) }));
  return { status: rows.every((r) => r.matched) ? 'matched' : 'partial', params, targets: rows, evals, net: outNet, ...(warnings.length > 0 ? { warnings } : {}) };
}
