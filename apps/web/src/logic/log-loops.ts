/**
 * LOOPS — SEARCH IN A LOG.
 *
 *  1. Metrics and object attributes by period (day / week): volume (cases started),
 *     WIP (open at the end of the period), cycle time (cases finished in the period), rework share
 *     (finished cases that repeated a route step), people load (events per person; service accounts are
 *     kept separately and not counted), means of numeric object attributes (prices and so on).
 *  2. Lagged links — a CONDITIONAL Granger regression on ranks of increments: receiver ~ the past
 *     of all series (1..maxLag) + day of week for daily series; A "leads" B if the partial
 *     coefficient of A's lag is significant. If there is a simultaneous A–B link (|t| ≥ 2), the lag must be
 *     significant (with the same sign) in the model with simultaneous A as well: a common shock and a simultaneous
 *     cause cannot be told apart from the data, so a link is reported only if it holds under both readings.
 *     The price: a common shock also suppresses real lags — "no link found" does not mean "there is none".
 *     Significance — t against the spread of t under cyclic shifts of A, with a Bonferroni correction.
 *     Degenerate series (a constant, a copy, more than half missing) are excluded with a note, and
 *     the analysis runs on the rest.
 *     Simultaneous links are not reported: their direction cannot be determined.
 *  3. Closed chains of links → a CANDIDATE loop, its type by the product of signs.
 *
 * Every finding is "a candidate: a link, not a cause"; a human confirms it (confirmed = false).
 * Too few points — a loud refusal "not enough data", not "no loops".
 * False-positive control: there are no loops on shuffled series (the test is mandatory).
 */
import { mulberry32 } from '@ops/core';
import type { Ocel } from './ocel.js';
import { ms, actorValue } from './ocel.js';
import { routePredicate, suggestRouteSelection, type RouteSelection } from './log-map.js';

export type Period = 'day' | 'week';

export interface LogSeries {
  /** period start (ISO, UTC) */
  periods: string[];
  /** metric → value by period (NaN — undefined in the period, for example no finished cases) */
  series: Record<string, number[]>;
  /** service accounts excluded from people load */
  service: string[];
  /**
   * cases not closed at the end of the log (the last event is in the last period): they are not "finished",
   * they stay in WIP to the end and do not enter cycle time or rework (otherwise the tail lowered cycle time and WIP)
   */
  censored: number;
}

export const CANDIDATE_LABEL = 'кандидат: связь, а не причина';

const DAY = 24 * 3600 * 1000;

function periodStart(t: number, period: Period): number {
  const d = Math.floor(t / DAY) * DAY;
  if (period === 'day') return d;
  const dow = (new Date(d).getUTCDay() + 6) % 7; // Monday = 0
  return d - dow * DAY;
}

/**
 * Series of log metrics by period for case type `caseType`. The performer is the event attribute
 * `actorAttr`; a service account is decided by `isService` (the confirmed list, the "People" layer).
 */
export function logMetrics(
  m: Ocel,
  caseType: string,
  opts: { period: Period; route?: RouteSelection; actorAttr?: string; isService?: (a: string) => boolean; attrs?: string[] },
): LogSeries {
  const want = new Set(m.objects.filter((o) => o.type === caseType).map((o) => o.id));
  const inRoute = routePredicate(opts.route ?? suggestRouteSelection(m, caseType));
  const span = new Map<string, { first: number; last: number; steps: string[] }>();
  const actorEvents = new Map<number, Map<string, number>>();
  const service = new Set<string>();
  let tMin = Infinity;
  let tMax = -Infinity;
  const evs = [...m.events].sort((a, b) => ms(a.time) - ms(b.time) || (a.id < b.id ? -1 : 1));
  for (const e of evs) {
    const t = ms(e.time);
    const cs = [...new Set(e.relationships.map((r) => r.objectId))].filter((id) => want.has(id));
    if (cs.length === 0) continue;
    tMin = Math.min(tMin, t);
    tMax = Math.max(tMax, t);
    for (const c of cs) {
      const s = span.get(c) ?? { first: t, last: t, steps: [] };
      s.last = t;
      if (inRoute(e)) s.steps.push(e.type);
      span.set(c, s);
    }
    if (opts.actorAttr !== undefined) {
      const who = actorValue(e.attributes.find((x) => x.name === opts.actorAttr)?.value);
      if (who !== '') {
        if (opts.isService?.(who) === true) service.add(who);
        else {
          const p = periodStart(t, opts.period);
          const row = actorEvents.get(p) ?? new Map<string, number>();
          row.set(who, (row.get(who) ?? 0) + 1);
          actorEvents.set(p, row);
        }
      }
    }
  }
  if (!Number.isFinite(tMin)) return { periods: [], series: {}, service: [], censored: 0 };
  const step = opts.period === 'day' ? DAY : 7 * DAY;
  const starts: number[] = [];
  for (let p = periodStart(tMin, opts.period); p <= tMax; p += step) starts.push(p);
  const idx = (t: number): number => Math.floor((periodStart(t, opts.period) - starts[0]!) / step);
  const n = starts.length;
  const volume = new Array<number>(n).fill(0);
  const wip = new Array<number>(n).fill(0);
  const cycleSum = new Array<number>(n).fill(0);
  const done = new Array<number>(n).fill(0);
  const rework = new Array<number>(n).fill(0);
  let censored = 0;
  for (const s of span.values()) {
    volume[idx(s.first)]!++;
    const li = idx(s.last);
    if (li === n - 1) {
      // the last event is in the last period: whether the case is finished is unknown — it is open to the end of the log
      censored++;
      for (let i = idx(s.first); i <= li; i++) wip[i]!++;
      continue;
    }
    done[li]!++;
    cycleSum[li]! += (s.last - s.first) / 3600000;
    if (new Set(s.steps).size < s.steps.length) rework[li]!++;
    // open at the end of period i: started before the end, finished after it
    for (let i = idx(s.first); i < li; i++) wip[i]!++;
  }
  const people = new Set<string>();
  for (const row of actorEvents.values()) for (const w of row.keys()) people.add(w);
  const series: Record<string, number[]> = {
    'объём': volume,
    'WIP': wip,
    'время цикла, ч': cycleSum.map((x, i) => (done[i]! > 0 ? x / done[i]! : NaN)),
    'доля переделок': rework.map((x, i) => (done[i]! > 0 ? x / done[i]! : NaN)),
  };
  if (opts.actorAttr !== undefined && people.size > 0) {
    series['загрузка людей, событий на чел.'] = starts.map((p) => {
      const row = actorEvents.get(p);
      return row === undefined ? 0 : [...row.values()].reduce((a, b) => a + b, 0) / people.size;
    });
  }
  for (const name of opts.attrs ?? []) {
    const sum = new Array<number>(n).fill(0);
    const cnt = new Array<number>(n).fill(0);
    for (const o of m.objects) {
      if (!want.has(o.id)) continue;
      for (const a of o.attributes) {
        if (a.name !== name || a.time === undefined) continue;
        const v = typeof a.value === 'number' ? a.value : Number(a.value);
        if (!Number.isFinite(v)) continue;
        const i = idx(ms(a.time));
        if (i < 0 || i >= n) continue;
        sum[i]! += v;
        cnt[i]!++;
      }
    }
    series[`атрибут: ${name}`] = sum.map((x, i) => (cnt[i]! > 0 ? x / cnt[i]! : NaN));
  }
  return { periods: starts.map((p) => new Date(p).toISOString()), series, service: [...service].sort(), censored };
}

/* ───────────── lagged links ───────────── */

export interface LaggedLink {
  from: string;
  to: string;
  /** "from" leads "to" by lag periods */
  lag: number;
  r: number;
  /** p with a Bonferroni correction */
  p: number;
  sign: 1 | -1;
  n: number;
  /**
   * A note for the human. Currently there is one: lag 1 checked only by the model WITHOUT the simultaneous
   * control (the simultaneous link is weaker than |t| 2) — exactly the class of the known residual error.
   */
  note?: typeof COMMON_CAUSE_NOTE;
  label: typeof CANDIDATE_LABEL;
  confirmed: false;
}

/**
 * The residual error "a weak simultaneous cause → a false lag 1" (9–16 % at a nominal
 * 5 %) is accepted but made VISIBLE — every link of this class carries a note. The class is defined
 * by the mechanism, not by the data: lag 1 and the model with the simultaneous control was not engaged. Real
 * links of this class are marked too — "possible", not "present".
 */
export const COMMON_CAUSE_NOTE = 'возможна общая одновременная причина';

export interface LinkOpts {
  maxLag?: number;
  /** significance level for ALL tests together (Bonferroni) */
  alpha?: number;
  /** minimum number of point pairs per link after differencing and lagging — fewer: "not enough data" */
  minPoints?: number;
}

export const MIN_POINTS = 24;

/** Φ(z) — the normal distribution function (Abramowitz–Stegun 7.1.26, error < 1.5e-7). */
function phi(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** ln Γ(x) (Lanczos). */
function lnGamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const ci of c) ser += ci / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

/** Regularized incomplete beta I_x(a, b) (continued fraction, Numerical Recipes). */
function betaInc(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  const cf = (xx: number, aa: number, bb: number): number => {
    let c = 1; let d = 1 - ((aa + bb) * xx) / (aa + 1);
    d = Math.abs(d) < 1e-300 ? 1e-300 : d; d = 1 / d;
    let h = d;
    for (let m = 1; m <= 300; m++) {
      const m2 = 2 * m;
      let aa2 = (m * (bb - m) * xx) / ((aa + m2 - 1) * (aa + m2));
      d = 1 + aa2 * d; d = Math.abs(d) < 1e-300 ? 1e-300 : d; c = 1 + aa2 / c; c = Math.abs(c) < 1e-300 ? 1e-300 : c; d = 1 / d; h *= d * c;
      aa2 = (-(aa + m) * (aa + bb + m) * xx) / ((aa + m2) * (aa + m2 + 1));
      d = 1 + aa2 * d; d = Math.abs(d) < 1e-300 ? 1e-300 : d; c = 1 + aa2 / c; c = Math.abs(c) < 1e-300 ? 1e-300 : c; d = 1 / d;
      const del = d * c; h *= del;
      if (Math.abs(del - 1) < 3e-14) break;
    }
    return h;
  };
  return x < (a + 1) / (a + b + 2) ? (bt * cf(x, a, b)) / a : 1 - (bt * cf(1 - x, b, a)) / b;
}

/** Two-sided Student p with df degrees of freedom (the normal at df ≈ 30 gave 20 % false positives instead of 5 %). */
function pStudent(t: number, df: number): number {
  return betaInc(df / (df + t * t), df / 2, 0.5);
}

function diff(xs: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < xs.length; i++) out.push(xs[i]! - xs[i - 1]!);
  return out;
}

/** Deterministic seed from a string (FNV-1a). */
function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h;
}

function ranks(xs: number[]): number[] {
  const idx = xs.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(xs.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    for (let k = i; k <= j; k++) out[idx[k]![1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}

/** Ranks over finite values; a non-number stays a non-number (shifting ranks = ranks of the shift). */
function ranksKeepNaN(xs: number[]): number[] {
  const fin: number[] = [];
  const at: number[] = [];
  xs.forEach((x, i) => { if (Number.isFinite(x)) { fin.push(x); at.push(i); } });
  const r = ranks(fin);
  const out = new Array<number>(xs.length).fill(NaN);
  at.forEach((i, k) => { out[i] = r[k]!; });
  return out;
}

/** Matrix inverse (Gauss–Jordan with pivoting); singular — null. */
function invert(A: number[][]): number[][] | null {
  const n = A.length;
  const M = A.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    if (Math.abs(M[piv]![c]!) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    const d = M[c]![c]!;
    for (let k = 0; k < 2 * n; k++) M[c]![k]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]!;
      if (f === 0) continue;
      for (let k = 0; k < 2 * n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row) => row.slice(n));
}

/**
 * CONDITIONAL Granger regression for the pair "source a → receiver b":
 * Δb(t) ~ 1 + [day of week] + the past (1..m) of ALL series [+ the simultaneous value of a ITSELF].
 *  • the partial coefficient of a at lag L is its contribution given the rest: the "echo" of an autocorrelated
 *    source is damped, and a mediator series does not become a "cause";
 *  • simultaneous a is a control: a simultaneous a–b link does not leak into lag 1 with the sign ×φ.
 *    Only a, not all series: another series coinciding in time with a lagged a (w ≈ a two
 *    weeks ago) would intercept the real link (measured: power 24/30 → 3/30);
 *  • day of week (for daily series) — the receiver's own coefficients: weekly seasonality is not a link.
 * Regressors with a gap are filled with the mean (0 for centred ranks); rows are dropped only for a gap in the
 * receiver (gaps in an unrelated series used to cut rows for everyone and killed real loops).
 */
function grangerFit(
  reg: number[][], target: number[], ctrl: number, m: number, dow: number[] | null,
): { t: number[][]; beta: number[][]; n: number; k: number; tCtrl: number } | null {
  const K = reg.length;
  const rows: number[][] = [];
  const ys: number[] = [];
  // a day dummy only for days present among the receiver's rows, except the base one (cycle time has
  // no weekends — a zero column made the matrix singular and pairs dropped out silently)
  const live: number[] = [];
  for (let t = m; t < target.length; t++) if (Number.isFinite(target[t]!)) live.push(t);
  const days = dow === null ? [] : [...new Set(live.map((t) => dow[t]!))].sort((a, b) => a - b).slice(1);
  for (const t of live) {
    const row = [1];
    for (const dd of days) row.push(dow![t] === dd ? 1 : 0);
    for (let q = 0; q < K; q++) for (let l = 1; l <= m; l++) row.push(reg[q]![t - l]!);
    if (ctrl >= 0) row.push(reg[ctrl]![t]!);
    rows.push(row);
    ys.push(target[t]!);
  }
  const k = rows[0]?.length ?? 0;
  const n = rows.length;
  if (n <= k + 2) return null;
  const XtX = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const Xty = new Array<number>(k).fill(0);
  rows.forEach((r, q) => {
    for (let i = 0; i < k; i++) {
      Xty[i]! += r[i]! * ys[q]!;
      for (let j = i; j < k; j++) XtX[i]![j]! += r[i]! * r[j]!;
    }
  });
  for (let i = 0; i < k; i++) for (let j = 0; j < i; j++) XtX[i]![j] = XtX[j]![i]!;
  // the inverse is computed once: for both the coefficients and their errors
  const inv = invert(XtX);
  if (inv === null) return null;
  const beta = inv.map((row) => row.reduce((acc, v, i) => acc + v * Xty[i]!, 0));
  let rss = 0;
  rows.forEach((r, q) => { const e = ys[q]! - r.reduce((acc, v, i) => acc + v * beta[i]!, 0); rss += e * e; });
  const s2 = rss / (n - k);
  const off = 1 + days.length;
  const t: number[][] = [];
  const bs: number[][] = [];
  for (let q = 0; q < K; q++) {
    const ts: number[] = [];
    const bb: number[] = [];
    for (let l = 1; l <= m; l++) {
      const j = off + q * m + (l - 1);
      const se = Math.sqrt(Math.max(s2 * inv[j]![j]!, 0));
      ts.push(se > 0 ? beta[j]! / se : NaN);
      bb.push(beta[j]!);
    }
    t.push(ts);
    bs.push(bb);
  }
  const tCtrl = ctrl >= 0 ? beta[k - 1]! / Math.sqrt(Math.max(s2 * inv[k - 1]![k - 1]!, 1e-300)) : 0;
  return { t, beta: bs, n, k, tCtrl };
}

/** Degenerate series: a constant, a copy of another, more than half missing — left out of the model, with a reason. */
function screen(names: string[], d: number[][]): { keep: number[]; excluded: Array<{ series: string; why: string }> } {
  const keep: number[] = [];
  const excluded: Array<{ series: string; why: string }> = [];
  const corr = (x: number[], y: number[]): number => {
    let sxy = 0; let sxx = 0; let syy = 0; let n = 0;
    for (let i = 0; i < x.length; i++) {
      if (!Number.isFinite(x[i]!) || !Number.isFinite(y[i]!)) continue;
      sxy += x[i]! * y[i]!; sxx += x[i]! ** 2; syy += y[i]! ** 2; n++;
    }
    return n > 2 && sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
  };
  names.forEach((name, i) => {
    const fin = d[i]!.filter(Number.isFinite);
    if (fin.length < d[i]!.length / 2) { excluded.push({ series: name, why: 'пропусков больше половины периодов' }); return; }
    if (fin.every((v) => v === fin[0])) { excluded.push({ series: name, why: 'не меняется (постоянный ряд)' }); return; }
    const dup = keep.find((j) => Math.abs(corr(d[i]!, d[j]!)) >= 0.999);
    if (dup !== undefined) { excluded.push({ series: name, why: `повторяет ряд «${names[dup]}»` }); return; }
    keep.push(i);
  });
  return { keep, excluded };
}

export function laggedLinks(s: LogSeries, opts: LinkOpts = {}): { links: LaggedLink[]; tests: number; refused?: string; insufficient: string[]; excluded: Array<{ series: string; why: string }> } {
  const maxLag = opts.maxLag ?? 3;
  const alpha = opts.alpha ?? 0.05;
  const minPoints = opts.minPoints ?? MIN_POINTS;
  const all = Object.keys(s.series).sort();
  // centred ranks of increments: a trend is not a link, outliers are not strength; a gap in a regressor = 0
  const centred = (xs: number[]): number[] => {
    const r = ranksKeepNaN(xs);
    const fin = r.filter(Number.isFinite);
    const mean = fin.reduce((acc, v) => acc + v, 0) / Math.max(1, fin.length);
    return r.map((v) => (Number.isFinite(v) ? v - mean : NaN));
  };
  // screening — in the order the series were passed (of a copy and an original the first one passed stays),
  // computation — in alphabetical order (determinism)
  const given = Object.keys(s.series);
  const dGiven = given.map((k) => centred(diff(s.series[k]!)));
  const scr = screen(given, dGiven);
  const excluded = [...scr.excluded].sort((a, b) => (a.series < b.series ? -1 : 1));
  const keptNames = new Set(scr.keep.map((i) => given[i]!));
  const dAll = all.map((k) => centred(diff(s.series[k]!)));
  const keep = all.map((k, i) => (keptNames.has(k) ? i : -1)).filter((i) => i >= 0);
  const names = keep.map((i) => all[i]!);
  const d = keep.map((i) => dAll[i]!);
  const reg = d.map((x) => x.map((v) => (Number.isFinite(v) ? v : 0)));
  const K = names.length;
  // day of week — for daily series (neighbouring periods one day apart); increment t belongs to period t + 1.
  // "Daily" is decided by the median step, not by the first pair of periods
  const steps = s.periods.slice(1).map((p, i) => ms(p) - ms(s.periods[i]!)).sort((x, y) => x - y);
  const daily = steps.length > 0 && Math.abs(steps[Math.floor(steps.length / 2)]! - 86400000) < 1000;
  const dow = daily ? s.periods.slice(1).map((p) => new Date(ms(p)).getUTCDay()) : null;
  // model parameters: intercept + day of week + the past of all series + the simultaneous source; the estimate needs
  // at least 30 degrees of freedom (with 12 there were up to 27 % false links instead of 5 %)
  const k = 1 + (daily ? 6 : 0) + K * maxLag + 1;
  const need = Math.max(minPoints, k + 30);
  const usable = s.periods.length - 1 - maxLag;
  if (K < 2 || usable < need) {
    return {
      links: [], tests: 0, insufficient: [], excluded,
      refused: K < 2
        ? `данных недостаточно: пригодных рядов ${K} (исключены: ${excluded.map((e) => `«${e.series}» — ${e.why}`).join('; ') || 'нет'}) — петли не искались`
        : `данных недостаточно: ${s.periods.length} периодов — после приращений и сдвига до ${maxLag} остаётся ${Math.max(0, usable)} точек, а на ${K} рядов нужно не меньше ${need}. Петли по такому логу не ищутся — это не значит, что их нет`,
    };
  }
  const tests = K * (K - 1) * maxLag;
  // critical |z| with a Bonferroni correction: the spread of surrogates is ≥ 1, so z ≤ |t| — a pair whose
  // |t| does not even reach it will not become significant, and no surrogates are computed for it (speed, same meaning)
  let lo = 0;
  let hi = 40;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (2 * (1 - phi(mid)) * tests > alpha) lo = mid; else hi = mid; }
  const zCrit = hi;
  const links: LaggedLink[] = [];
  const insufficient: string[] = [];
  let tested = 0;
  // the "null" spread of t — over cyclic shifts of ONE source (the other series stay in place)
  const SHIFTS = 49;
  for (let bi = 0; bi < K; bi++) {
    for (let ai = 0; ai < K; ai++) {
      if (ai === bi) continue;
      const g0 = grangerFit(reg, d[bi]!, -1, maxLag, dow);
      if (g0 === null || g0.n - g0.k < 30) { insufficient.push(`${names[ai]} → ${names[bi]}`); continue; }
      tested++;
      // there is a simultaneous link (|t| ≥ 2) — the lag must also hold in the model with simultaneous a:
      // the INTERSECTION of two models (choosing ONE model from the data gave a common shock 21 %
      // false positives at a nominal 5 %). A weak simultaneous cause (t 0.3–1.9) of a strongly
      // autocorrelated source leaks into lag 1 — 9–16 % false positives. A threshold of 1 or "always"
      // does not work: with such a source the model with the control is itself wrong (ranks + collinearity of x(t) and
      // x(t−1): a link φ = −0.9 comes out as lag 2 with the sign "−", a loop in 6/20). A known residual error.
      const gc = grangerFit(reg, d[bi]!, ai, maxLag, dow);
      // (gc has one more parameter, df = df(g0) − 1: Student below accounts for it, no separate threshold is needed)
      const models = gc !== null && Math.abs(gc.tCtrl) >= 2 ? [g0, gc] : [g0];
      if (!g0.t[ai]!.some((tv) => Number.isFinite(tv) && Math.abs(tv) > zCrit)) continue;
      const len = reg[ai]!.length;
      // the "null" spread of t — over cyclic shifts of the source, one for both models: a shift also breaks
      // the simultaneous link, so under the null the model with the control coincides with the model without it
      // (the mutation "surrogates of the second model without the control" survived — the second series was a duplicate)
      const rng = mulberry32(seedOf(`${names[ai]}\u0000${names[bi]}`));
      const ss = new Array<number>(maxLag).fill(0);
      let cnt = 0;
      for (let q = 0; q < SHIFTS; q++) {
        const sh = maxLag + 2 + Math.floor(rng() * Math.max(1, len - 2 * maxLag - 4));
        const shifted = reg.map((x, i) => (i === ai ? x.map((_, j) => x[(j + sh) % len]!) : x));
        const gs = grangerFit(shifted, d[bi]!, -1, maxLag, dow);
        if (gs === null) continue;
        cnt++;
        gs.t[ai]!.forEach((tv, i) => { ss[i]! += Number.isFinite(tv) ? tv * tv : 0; });
      }
      const sd = ss.map((v) => Math.max(cnt > 0 ? Math.sqrt(v / cnt) : 1, 1));
      const gl = models.at(-1)!;
      let best: LaggedLink | null = null;
      let bestZ = 0;
      for (let l = 1; l <= maxLag; l++) {
        let zMin = Infinity;
        let pMax = 0;
        const signs = new Set<number>();
        for (let mi = 0; mi < models.length; mi++) {
          const g = models[mi]!;
          const tv = g.t[ai]![l - 1]!;
          if (!Number.isFinite(tv)) { zMin = 0; pMax = 1; break; }
          const z = tv / sd[l - 1]!;
          // Student with df = n − k (the normal is used only for the threshold of skipping surrogates: it is not stricter than Student)
          pMax = Math.max(pMax, Math.min(1, pStudent(z, g.n - g.k) * tests));
          zMin = Math.min(zMin, Math.abs(z));
          signs.add(g.beta[ai]![l - 1]! > 0 ? 1 : -1);
        }
        if (pMax > alpha || signs.size !== 1 || zMin <= bestZ) continue;
        bestZ = zMin;
        // r — the partial correlation of lag L given the other regressors (in the stricter of the models)
        const tv = gl.t[ai]![l - 1]!;
        const r = tv / Math.sqrt(tv * tv + (gl.n - gl.k));
        best = {
          from: names[ai]!, to: names[bi]!, lag: l, r, p: pMax, sign: [...signs][0]! as 1 | -1, n: gl.n,
          ...(l === 1 && models.length === 1 ? { note: COMMON_CAUSE_NOTE } : {}),
          label: CANDIDATE_LABEL, confirmed: false,
        };
      }
      if (best !== null) links.push(best);
    }
  }
  if (tested === 0) {
    return { links: [], tests, insufficient, excluded, refused: `данных недостаточно: ни для одного ряда-приёмника не хватило точек без пропусков — петли не искались` };
  }
  return { links, tests, insufficient, excluded };
}

/* ───────────── closed chains → candidate loops ───────────── */

/** Metrics tied by Little's identity (WIP = volume × cycle time) — a loop made only of them is probably mechanical. */
export const LITTLE_METRICS: ReadonlySet<string> = new Set(['объём', 'WIP', 'время цикла, ч']);

export interface LoopCandidate {
  id: string;
  nodes: string[];
  links: LaggedLink[];
  type: 'reinforcing' | 'balancing';
  /** a note for the human (for example, "probably a mechanical link: Little's identity") */
  note?: string;
  label: typeof CANDIDATE_LABEL;
  confirmed: false;
}

/**
 * Loop note: Little's identity and/or "a common simultaneous cause is possible" — if
 * at least one link carries that note, it is not lost at the loop level.
 */
function loopNote(cyc: LaggedLink[]): { note?: string } {
  const notes = [
    ...(cyc.every((x) => LITTLE_METRICS.has(x.from)) ? ['вероятна механическая связь: все звенья — метрики тождества Литтла (WIP = объём × время цикла)'] : []),
    ...(cyc.some((x) => x.note === COMMON_CAUSE_NOTE) ? [COMMON_CAUSE_NOTE] : []),
  ];
  return notes.length === 0 ? {} : { note: notes.join('; ') };
}

export function loopCandidates(s: LogSeries, opts: LinkOpts = {}): { candidates: LoopCandidate[]; links: LaggedLink[]; refused?: string; insufficient: string[]; excluded: Array<{ series: string; why: string }> } {
  const { links, refused, insufficient, excluded } = laggedLinks(s, opts);
  if (refused !== undefined) return { candidates: [], links: [], refused, insufficient, excluded };
  const adj = new Map<string, LaggedLink[]>();
  for (const l of links) adj.set(l.from, [...(adj.get(l.from) ?? []), l]);
  const nodes = [...new Set(links.flatMap((l) => [l.from, l.to]))].sort();
  const out: LoopCandidate[] = [];
  for (const start of nodes) {
    const path: LaggedLink[] = [];
    const on = new Set([start]);
    const dfs = (v: string): void => {
      for (const l of adj.get(v) ?? []) {
        if (l.to < start) continue;
        if (l.to === start) {
          const cyc = [...path, l];
          const prod = cyc.reduce((p, x) => p * x.sign, 1);
          out.push({
            id: `кандидат:${cyc.map((x) => x.from).join('→')}`,
            nodes: cyc.map((x) => x.from),
            links: cyc,
            type: prod > 0 ? 'reinforcing' : 'balancing',
            ...loopNote(cyc),
            label: CANDIDATE_LABEL,
            confirmed: false,
          });
          continue;
        }
        if (on.has(l.to)) continue;
        on.add(l.to);
        path.push(l);
        dfs(l.to);
        path.pop();
        on.delete(l.to);
      }
    };
    dfs(start);
  }
  return { candidates: out, links, insufficient, excluded };
}
