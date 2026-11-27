/**
 * Map and baseline from a log.
 *
 * From case routes (OCEL: `routesOf`) — the mainline and the tentacles:
 *  • the mainline is the most frequent path variant (ties: the shorter one, then
 *    alphabetically); THE MAIN FIGURE is the share of cases that followed exactly it;
 *  • returns — a step that occurred in a case more than once;
 *  • skips — mainline steps missing from a case;
 *  • cases without a final — did not reach the last step of the mainline;
 *  • dark time — gaps between neighbouring events of a case longer than a threshold
 *    (nothing happened in the log — waiting that nobody recorded).
 * The materiality threshold of a tentacle is in the config (`minShare`).
 *
 * Plus automatic fitting of a time distribution (for estimate-from-log): exponential,
 * lognormal, constant — by maximum likelihood, chosen by the
 * Kolmogorov–Smirnov statistic (smaller is better).
 */
import type { Ocel, OcelEvent } from './ocel.js';
import { routesOf, ms } from './ocel.js';

/**
 * Which events build the ROUTE: the rest are case attributes (counters by
 * type). `all` — every event type = a step; `types` — an explicit list; `family` — a "family" of types
 * of the form "<prefix>: …" (status/stage changes) plus explicitly added types.
 */
export type RouteSelection =
  | { kind: 'all' }
  | { kind: 'types'; types: string[] }
  | { kind: 'family'; prefix: string; include?: string[] };

/**
 * Selection hint: if the log has a "family" of types "X: …" with ≥ 3 variants, these are status
 * (stage) changes and the route is built from it; otherwise event type = activity and all are taken.
 * A general rule, not an industry-specific one: the family name comes from the log itself.
 */
export function suggestRouteSelection(m: Ocel, caseType?: string): RouteSelection {
  // only events of this case type (the family "Item: …" must not decide for "order")
  const want = caseType === undefined ? null : new Set(m.objects.filter((o) => o.type === caseType).map((o) => o.id));
  const fam = new Map<string, { types: Set<string>; events: number; cases: Set<string> }>();
  for (const e of m.events) {
    const i = e.type.indexOf(': ');
    if (i <= 0) continue;
    const cs = want === null ? ['*'] : [...new Set(e.relationships.map((r) => r.objectId))].filter((id) => want.has(id));
    if (cs.length === 0) continue;
    const f = fam.get(e.type.slice(0, i)) ?? { types: new Set<string>(), events: 0, cases: new Set<string>() };
    f.types.add(e.type);
    f.events += cs.length;
    for (const c of cs) f.cases.add(c);
    fam.set(e.type.slice(0, i), f);
  }
  // a status change — ≥ 3 variants AND it repeats within a case's life (on average ≥ 2 family events per
  // case): "Create: order/invoice/memo" happens once per case — that is an activity, not a status
  const best = [...fam.entries()]
    .filter(([, f]) => f.types.size >= 3 && (want === null || f.events / f.cases.size >= 2))
    .sort((a, b) => b[1].types.size - a[1].types.size || (a[0] < b[0] ? -1 : 1))[0];
  return best === undefined ? { kind: 'all' } : { kind: 'family', prefix: best[0] };
}

export function routePredicate(sel: RouteSelection): (e: OcelEvent) => boolean {
  if (sel.kind === 'all') return () => true;
  if (sel.kind === 'types') { const s = new Set(sel.types); return (e) => s.has(e.type); }
  const inc = new Set(sel.include ?? []);
  return (e) => e.type.startsWith(`${sel.prefix}: `) || inc.has(e.type);
}

export interface LogMapCfg {
  /** route events; not set — `suggestRouteSelection` (what was taken is in the result) */
  route?: RouteSelection;
  /** a tentacle is material if its share of cases ≥ minShare (0.05 by default) */
  minShare?: number;
  /** dark time: a gap longer than this (ms) — 24 h by default */
  darkGapMs?: number;
}

export interface Tentacle {
  route: string[];
  count: number;
  share: number;
  /** where it branches off the mainline (index of the first divergence) and which step is there instead */
  divergeAt: number;
  significant: boolean;
}

export interface LogMap {
  /** which events the route was built from (the hint or a human's choice) */
  route: RouteSelection;
  /** case attributes: events outside the route — counters by type (case → type → count) */
  caseAttributes: Record<string, Record<string, number>>;
  /** cases WITH events — the denominator of all shares */
  cases: number;
  /** cases without a single event (not a tentacle and not "without a final" — there is no data) */
  noEvents: string[];
  /** cases with events but without route steps (everything is case attributes) */
  noRoute: string[];
  mainline: string[];
  /** share of cases exactly on the mainline — the main figure */
  mainlineShare: number;
  tentacles: Tentacle[];
  /** cases with a repeated step: id → repeated steps */
  returns: Record<string, string[]>;
  /** cases that skipped mainline steps: id → skipped ones */
  skips: Record<string, string[]>;
  /** cases without the mainline final */
  unfinished: string[];
  /** dark time: id → gaps (ms) longer than the threshold */
  dark: Record<string, number[]>;
}

const cmpRoute = (a: string[], b: string[]): number => {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

export function logMap(m: Ocel, caseType: string, cfg: LogMapCfg = {}): LogMap {
  const minShare = cfg.minShare ?? 0.05;
  const darkGap = cfg.darkGapMs ?? 24 * 3600 * 1000;
  const route = cfg.route ?? suggestRouteSelection(m, caseType);
  const inRoute = routePredicate(route);
  const { routes, variants } = routesOf(m, caseType, inRoute);
  if (Object.keys(routes).length === 0) throw new Error(`карта лога: случаев типа «${caseType}» нет`);
  // "without events" — only those with NOT A SINGLE event; cases with events but without route
  // steps form a separate list (not "no data" but "the route is not about them")
  const anyEvent = new Set<string>();
  for (const e of m.events) for (const r of e.relationships) anyEvent.add(r.objectId);
  const noEvents = Object.keys(routes).filter((id) => routes[id]!.length === 0 && !anyEvent.has(id)).sort();
  const noRoute = Object.keys(routes).filter((id) => routes[id]!.length === 0 && anyEvent.has(id)).sort();
  const ids = Object.keys(routes).filter((id) => routes[id]!.length > 0);
  const cases = ids.length;
  const withSteps = variants.filter((v) => v.route.length > 0);
  if (withSteps.length === 0) throw new Error(`карта лога: у случаев «${caseType}» нет ни одного события`);
  const best = [...withSteps].sort((a, b) => b.count - a.count || a.route.length - b.route.length || cmpRoute(a.route, b.route))[0]!;
  const mainline = best.route;
  const key = JSON.stringify(mainline);

  const tentacles: Tentacle[] = withSteps
    .filter((v) => JSON.stringify(v.route) !== key)
    .map((v) => {
      let d = 0;
      while (d < v.route.length && d < mainline.length && v.route[d] === mainline[d]) d++;
      const share = v.count / cases;
      return { route: v.route, count: v.count, share, divergeAt: d, significant: share >= minShare };
    });

  const returns: Record<string, string[]> = {};
  const skips: Record<string, string[]> = {};
  const unfinished: string[] = [];
  const final = mainline[mainline.length - 1];
  for (const id of ids) {
    const r = routes[id]!;
    const seen = new Map<string, number>();
    for (const s of r) seen.set(s, (seen.get(s) ?? 0) + 1);
    const rep = [...seen.entries()].filter(([, n]) => n > 1).map(([s]) => s).sort();
    if (rep.length > 0) returns[id] = rep;
    const miss = mainline.filter((s) => !seen.has(s));
    if (miss.length > 0) skips[id] = miss;
    // "without a final" — never reached the last step of the mainline (steps AFTER the final are a tentacle, not a break)
    if (!seen.has(final!)) unfinished.push(id);
  }

  // dark time — over ALL events of a case (those outside the route too: that is also work on the case), in
  // time order; events outside the route are case attributes
  const dark: Record<string, number[]> = {};
  const byCase = new Map<string, number[]>();
  const caseAttributes: Record<string, Record<string, number>> = {};
  const want = new Set(Object.keys(routes));
  for (const e of m.events) {
    const attr = !inRoute(e);
    for (const oid of new Set(e.relationships.map((r) => r.objectId))) {
      if (!want.has(oid)) continue;
      const t = byCase.get(oid);
      if (t === undefined) byCase.set(oid, [ms(e.time)]); else t.push(ms(e.time));
      if (attr) {
        const a = (caseAttributes[oid] ??= Object.create(null) as Record<string, number>);
        a[e.type] = (a[e.type] ?? 0) + 1;
      }
    }
  }
  for (const [id, ts] of byCase) {
    if (routes[id]!.length === 0) continue;
    const t = [...ts].sort((a, b) => a - b);
    const gaps: number[] = [];
    for (let i = 1; i < t.length; i++) if (t[i]! - t[i - 1]! > darkGap) gaps.push(t[i]! - t[i - 1]!);
    if (gaps.length > 0) dark[id] = gaps;
  }

  return { route, caseAttributes, cases, noEvents, noRoute, mainline, mainlineShare: best.count / cases, tentacles, returns, skips, unfinished: unfinished.sort(), dark };
}

/* ───────────── automatic distribution fitting ───────────── */

export type FitKind = 'exponential' | 'lognormal' | 'deterministic';

export interface Fit {
  kind: FitKind;
  mean: number;
  /** coefficient of variation (lognormal); 1 for the exponential, 0 for the constant */
  cv: number;
  /** Kolmogorov–Smirnov statistic: max |F_empirical − F_model| */
  ks: number;
  n: number;
  /** KS is below the critical value (α = 0.05) — the model is not rejected; the best one does not mean a fitting one */
  fits: boolean;
}

function erf(x: number): number {
  // Abramowitz–Stegun 7.1.26, error < 1.5e-7
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

function ksStat(sorted: number[], cdf: (x: number) => number): number {
  const n = sorted.length;
  let d = 0;
  for (let i = 0; i < n; i++) {
    const f = cdf(sorted[i]!);
    d = Math.max(d, Math.abs(f - i / n), Math.abs((i + 1) / n - f));
  }
  return d;
}

/**
 * Fit to a sample of times (> 0). Fewer than 20 observations — a loud refusal (KS on
 * a small sample distinguishes nothing). Returns all candidates in ascending KS order;
 * the first one is the chosen one.
 */
export function fitDistribution(xs: readonly number[]): Fit[] {
  const v = xs.filter((x) => Number.isFinite(x));
  if (v.length < 20) throw new Error(`автоподбор: ${v.length} наблюдений — нужно ≥ 20`);
  if (v.some((x) => x < 0)) throw new Error('автоподбор: отрицательное время в выборке');
  const n = v.length;
  const sorted = [...v].sort((a, b) => a - b);
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const out: Fit[] = [];
  // almost constant (a spread within 1e-9 of the mean) — a constant, not a lognormal with cv ≈ 0
  const allSame = sorted[n - 1]! - sorted[0]! <= 1e-9 * Math.max(1, Math.abs(mean));
  const crit = ksCritical(n);
  const fit = (kind: FitKind, fmean: number, cv: number, ks: number): Fit => ({ kind, mean: fmean, cv, ks, n, fits: ks < crit });
  out.push(fit('deterministic', mean, 0, allSame ? 0 : ksStat(sorted, (x) => (x < mean ? 0 : 1))));
  if (mean > 0) out.push(fit('exponential', mean, 1, ksStat(sorted, (x) => 1 - Math.exp(-x / mean))));
  if (v.every((x) => x > 0) && !allSame) {
    const logs = v.map(Math.log);
    const mu = logs.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(logs.reduce((a, b) => a + (b - mu) ** 2, 0) / n);
    const lmean = Math.exp(mu + sd * sd / 2);
    const lcv = Math.sqrt(Math.exp(sd * sd) - 1);
    out.push(fit('lognormal', lmean, lcv, ksStat(sorted, (x) => 0.5 * (1 + erf((Math.log(x) - mu) / (sd * Math.SQRT2))))));
  }
  return out.sort((a, b) => a.ks - b.ks);
}

/** Critical KS value (α = 0.05, large n): 1.358 / √n. */
export const ksCritical = (n: number): number => 1.358 / Math.sqrt(n);
