/**
 * Фаза 9 «Карта и базовая линия из лога» (§6 плана).
 *
 * Из маршрутов случаев (OCEL: `routesOf`) — магистраль и щупальца:
 *  • магистраль — самый частый вариант пути (при равенстве — короче, затем по
 *    алфавиту); ГЛАВНАЯ ЦИФРА — доля случаев, прошедших ровно по ней;
 *  • возвраты — шаг, встретившийся в случае повторно;
 *  • пропуски — шаги магистрали, которых в случае нет;
 *  • случаи без финала — не дошли до последнего шага магистрали;
 *  • тёмное время — промежутки между соседними событиями случая длиннее порога
 *    (в логе ничего не происходило — ожидание, которое никто не записал).
 * Порог существенности щупальца — в конфиге (`minShare`).
 *
 * Плюс автоподбор распределения времени (для estimate-from-log): экспонента,
 * логнормаль, константа — по максимуму правдоподобия, выбор по статистике
 * Колмогорова–Смирнова (меньше — лучше).
 */
import type { Ocel, OcelEvent } from './ocel.js';
import { routesOf, ms } from './ocel.js';

/**
 * Какие события строят МАРШРУТ (У6, владелец 29.09): остальные — атрибуты случая (счётчики по
 * типам). `all` — каждый тип события = шаг; `types` — явный список; `family` — «семья» типов
 * вида «<префикс>: …» (смены статуса/этапа) плюс явно добавленные типы.
 */
export type RouteSelection =
  | { kind: 'all' }
  | { kind: 'types'; types: string[] }
  | { kind: 'family'; prefix: string; include?: string[] };

/**
 * Подсказка выбора: если в логе есть «семья» типов «X: …» с ≥ 3 вариантами — это смены
 * статуса (этапа), маршрут строится по ней; иначе тип события = активность, берутся все.
 * Общее правило, не отраслевое: имя семьи берётся из самого лога.
 */
export function suggestRouteSelection(m: Ocel, caseType?: string): RouteSelection {
  // ревью: только события этого типа случая (семья «Item: …» не должна решать за «order»)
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
  // смена статуса — ≥ 3 вариантов И повторяется в жизни случая (в среднем ≥ 2 события семьи на
  // случай): «Create: order/invoice/memo» бывает раз на случай — это активность, а не статус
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
  /** события маршрута; не задано — `suggestRouteSelection` (что взято — в результате) */
  route?: RouteSelection;
  /** щупальце существенно, если его доля случаев ≥ minShare (по умолчанию 0.05) */
  minShare?: number;
  /** тёмное время: промежуток длиннее (мс) — по умолчанию 24 ч */
  darkGapMs?: number;
}

export interface Tentacle {
  route: string[];
  count: number;
  share: number;
  /** где ответвляется от магистрали (индекс первого расхождения) и какой шаг там вместо */
  divergeAt: number;
  significant: boolean;
}

export interface LogMap {
  /** по каким событиям построен маршрут (подсказка или выбор человека) */
  route: RouteSelection;
  /** атрибуты случая: события вне маршрута — счётчики по типам (случай → тип → сколько) */
  caseAttributes: Record<string, Record<string, number>>;
  /** случаев С событиями — знаменатель всех долей */
  cases: number;
  /** случаи без единого события (ревью Ф9: не щупальце и не «без финала» — данных нет) */
  noEvents: string[];
  /** случаи с событиями, но без шагов маршрута (всё — атрибуты случая) */
  noRoute: string[];
  mainline: string[];
  /** доля случаев ровно по магистрали — главная цифра */
  mainlineShare: number;
  tentacles: Tentacle[];
  /** случаи с повтором шага: id → повторённые шаги */
  returns: Record<string, string[]>;
  /** случаи с пропуском шагов магистрали: id → пропущенные */
  skips: Record<string, string[]>;
  /** случаи без финала магистрали */
  unfinished: string[];
  /** тёмное время: id → промежутки (мс) длиннее порога */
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
  // ревью: «без событий» — только у кого нет НИ ОДНОГО события; с событиями, но без шагов
  // маршрута — отдельный список (не «данных нет», а «маршрут не про них»)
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
    // «без финала» — так и не дошёл до последнего шага магистрали (шаги ПОСЛЕ финала — щупальце, не обрыв)
    if (!seen.has(final!)) unfinished.push(id);
  }

  // тёмное время — по ВСЕМ событиям случая (и вне маршрута: это тоже работа по случаю), в порядке
  // моментов; события вне маршрута — атрибуты случая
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

/* ───────────── автоподбор распределения ───────────── */

export type FitKind = 'exponential' | 'lognormal' | 'deterministic';

export interface Fit {
  kind: FitKind;
  mean: number;
  /** коэффициент вариации (логнормаль); у экспоненты 1, у константы 0 */
  cv: number;
  /** статистика Колмогорова–Смирнова: max |F_эмп − F_модели| */
  ks: number;
  n: number;
  /** ревью Ф9: KS меньше критического (α = 0.05) — модель не отвергается; лучший не значит подходящий */
  fits: boolean;
}

function erf(x: number): number {
  // Абрамовиц–Стеган 7.1.26, погрешность < 1.5e-7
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
 * Подбор по выборке времён (> 0). Меньше 20 наблюдений — громкий отказ (KS на
 * малой выборке ничего не различает). Возвращает все кандидаты по возрастанию KS;
 * первый — выбранный.
 */
export function fitDistribution(xs: readonly number[]): Fit[] {
  const v = xs.filter((x) => Number.isFinite(x));
  if (v.length < 20) throw new Error(`автоподбор: ${v.length} наблюдений — нужно ≥ 20`);
  if (v.some((x) => x < 0)) throw new Error('автоподбор: отрицательное время в выборке');
  const n = v.length;
  const sorted = [...v].sort((a, b) => a - b);
  const mean = v.reduce((a, b) => a + b, 0) / n;
  const out: Fit[] = [];
  // почти постоянные (разброс в 1e-9 от среднего) — константа, не логнормаль с cv ≈ 0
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

/** Критическое значение KS (α = 0.05, большие n): 1.358 / √n. */
export const ksCritical = (n: number): number => 1.358 / Math.sqrt(n);
