/**
 * ПЕТЛИ — ПОИСК В ЛОГЕ (решение владельца 29.09).
 *
 *  1. Метрики и атрибуты объектов по периодам (день / неделя): объём (стартовавшие случаи),
 *     WIP (открытые на конец периода), время цикла (завершённые в периоде), доля переделок
 *     (завершённые с повтором шага маршрута), загрузка людей (событий на человека, служебные —
 *     отдельно и не считаются), средние числовых атрибутов объектов (цены и т. п.).
 *  2. Связи со сдвигом — УСЛОВНАЯ регрессия Грейнджера по рангам приращений: приёмник ~ прошлое
 *     всех рядов (1..maxLag) + день недели у дневных рядов; A «опережает» B, если частный
 *     коэффициент сдвига A значим. Есть одновременная связь A–B (|t| ≥ 2) — сдвиг обязан быть
 *     значим (тем же знаком) и в модели с одновременным A: общий шок и одновременная причина по данным неразличимы, связь выдаётся,
 *     только если устойчива при обоих прочтениях. Цена: общий шок глушит и настоящие сдвиги —
 *     «связи не найдено» не значит «её нет». Значимость — t против разброса t при циклических
 *     сдвигах A, поправка Бонферрони. Вырожденные ряды (константа, копия, больше половины
 *     пропусков) исключаются с пометкой, анализ идёт по остальным.
 *     Одновременные связи не выдаются: направление по ним не определить.
 *  3. Замкнутые цепочки связей → петля-КАНДИДАТ, тип по произведению знаков.
 *
 * Каждая находка — «кандидат: связь, а не причина»; подтверждает владелец (confirmed = false).
 * Мало точек — громкий отказ «данных недостаточно», а не «петель нет».
 * Контроль ложных срабатываний: на перемешанных рядах петель нет (тест обязателен).
 */
import { mulberry32 } from '@ops/core';
import type { Ocel } from './ocel.js';
import { ms, actorValue } from './ocel.js';
import { routePredicate, suggestRouteSelection, type RouteSelection } from './log-map.js';

export type Period = 'day' | 'week';

export interface LogSeries {
  /** начало периода (ISO, UTC) */
  periods: string[];
  /** метрика → значение по периодам (NaN — не определено в периоде, например нет завершённых) */
  series: Record<string, number[]>;
  /** служебные аккаунты, которые исключены из загрузки людей */
  service: string[];
  /**
   * незакрытые на конце лога (последнее событие — в последнем периоде): не «завершены», в WIP до
   * конца, во время цикла и переделки не идут (ревью: иначе хвост занижал цикл и WIP)
   */
  censored: number;
}

export const CANDIDATE_LABEL = 'кандидат: связь, а не причина';

const DAY = 24 * 3600 * 1000;

function periodStart(t: number, period: Period): number {
  const d = Math.floor(t / DAY) * DAY;
  if (period === 'day') return d;
  const dow = (new Date(d).getUTCDay() + 6) % 7; // понедельник = 0
  return d - dow * DAY;
}

/**
 * Ряды метрик лога по периодам для типа случая `caseType`. Исполнитель — атрибут события
 * `actorAttr`; служебный — по `isService` (подтверждённый список, слой «Люди»).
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
      // последнее событие — в последнем периоде: неизвестно, завершён ли — открыт до конца лога
      censored++;
      for (let i = idx(s.first); i <= li; i++) wip[i]!++;
      continue;
    }
    done[li]!++;
    cycleSum[li]! += (s.last - s.first) / 3600000;
    if (new Set(s.steps).size < s.steps.length) rework[li]!++;
    // открыт на конец периода i: стартовал до конца, закончил позже конца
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

/* ───────────── связи со сдвигом ───────────── */

export interface LaggedLink {
  from: string;
  to: string;
  /** «from» опережает «to» на lag периодов */
  lag: number;
  r: number;
  /** p с поправкой Бонферрони */
  p: number;
  sign: 1 | -1;
  n: number;
  /**
   * Пометка для человека. Сейчас одна: сдвиг 1, проверенный только моделью БЕЗ одновременного
   * контроля (одновременная связь слабее |t| 2), — ровно класс известного остатка шестого ревью.
   */
  note?: typeof COMMON_CAUSE_NOTE;
  label: typeof CANDIDATE_LABEL;
  confirmed: false;
}

/**
 * Решение владельца 30.09: остаток «слабая одновременная причина → ложный сдвиг 1» (9–16 % при
 * номинале 5 %) принят, но ВИДИМО — каждая связь этого класса несёт пометку. Класс определяется
 * механизмом, а не данными: сдвиг 1 и модель с одновременным контролем не подключалась. Настоящие
 * связи этого класса тоже помечаются — «возможна», не «есть».
 */
export const COMMON_CAUSE_NOTE = 'возможна общая одновременная причина';

export interface LinkOpts {
  maxLag?: number;
  /** уровень значимости на ВСЕ проверки вместе (Бонферрони) */
  alpha?: number;
  /** минимум пар точек на связь после приращений и сдвига — меньше: «данных недостаточно» */
  minPoints?: number;
}

export const MIN_POINTS = 24;

/** Φ(z) — нормальная функция распределения (Абрамовиц–Стиган 7.1.26, погрешность < 1.5e-7). */
function phi(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/** ln Γ(x) (Ланцош). */
function lnGamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const ci of c) ser += ci / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

/** Регуляризованная неполная бета I_x(a, b) (непрерывная дробь, Numerical Recipes). */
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

/** Двусторонний p Стьюдента с df степенями свободы (ревью: нормаль при df ≈ 30 давала 20 % ложных вместо 5 %). */
function pStudent(t: number, df: number): number {
  return betaInc(df / (df + t * t), df / 2, 0.5);
}

function diff(xs: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < xs.length; i++) out.push(xs[i]! - xs[i - 1]!);
  return out;
}

/** Детерминированное зерно из строки (FNV-1a). */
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

/** Ранги по конечным значениям; не-число остаётся не-числом (сдвиг рангов = ранги сдвига). */
function ranksKeepNaN(xs: number[]): number[] {
  const fin: number[] = [];
  const at: number[] = [];
  xs.forEach((x, i) => { if (Number.isFinite(x)) { fin.push(x); at.push(i); } });
  const r = ranks(fin);
  const out = new Array<number>(xs.length).fill(NaN);
  at.forEach((i, k) => { out[i] = r[k]!; });
  return out;
}

/** Обратная матрица (Гаусс–Жордан с выбором ведущего); вырожденная — null. */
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
 * УСЛОВНАЯ регрессия Грейнджера для пары «источник a → приёмник b» (ревью 29–30.09):
 * Δb(t) ~ 1 + [день недели] + прошлое (1..m) ВСЕХ рядов [+ одновременное значение САМОГО a].
 *  • частный коэффициент a на сдвиге L — его вклад при прочих: «эхо» автокоррелированного
 *    источника гасится, ряд-посредник не становится «причиной»;
 *  • одновременное a — контроль: одновременная связь a–b не протекает в сдвиг 1 со знаком ×φ.
 *    Только a, не все ряды: чужой ряд, совпавший во времени с запаздывающим a (w ≈ a две
 *    недели назад), перехватывал бы настоящую связь (замер: мощность 24/30 → 3/30);
 *  • день недели (у дневных рядов) — свои коэффициенты приёмника: недельная сезонность не связь.
 * Регрессоры с пропуском — средним (0 у центрированных рангов), строки выпадают только по пропуску
 * приёмника (ревью: пропуски в постороннем ряду резали строки всем и убивали настоящие петли).
 */
function grangerFit(
  reg: number[][], target: number[], ctrl: number, m: number, dow: number[] | null,
): { t: number[][]; beta: number[][]; n: number; k: number; tCtrl: number } | null {
  const K = reg.length;
  const rows: number[][] = [];
  const ys: number[] = [];
  // признак дня — только для дней, что есть среди строк приёмника, кроме базового (ревью: у времени
  // цикла нет выходных — нулевой столбец делал матрицу вырожденной, пары молча выпадали)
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
  // обратная — один раз: и коэффициенты, и их ошибки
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

/** Вырожденные ряды (ревью): константа, копия другого, больше половины пропусков — вне модели, с причиной. */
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
  // ранги приращений, центрированные: тренд — не связь, выбросы — не сила; пропуск в регрессоре = 0
  const centred = (xs: number[]): number[] => {
    const r = ranksKeepNaN(xs);
    const fin = r.filter(Number.isFinite);
    const mean = fin.reduce((acc, v) => acc + v, 0) / Math.max(1, fin.length);
    return r.map((v) => (Number.isFinite(v) ? v - mean : NaN));
  };
  // отбор — в порядке, в каком ряды переданы (из копии и оригинала остаётся первый переданный),
  // счёт — в алфавитном (детерминизм)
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
  // день недели — у дневных рядов (соседние периоды через сутки); приращение t — к периоду t + 1
  // «дневной» — по медиане шагов, не по первой паре периодов (ревью)
  const steps = s.periods.slice(1).map((p, i) => ms(p) - ms(s.periods[i]!)).sort((x, y) => x - y);
  const daily = steps.length > 0 && Math.abs(steps[Math.floor(steps.length / 2)]! - 86400000) < 1000;
  const dow = daily ? s.periods.slice(1).map((p) => new Date(ms(p)).getUTCDay()) : null;
  // параметров модели: свободный + день недели + прошлое всех + одновременный источник; на оценку —
  // не меньше 30 степеней свободы (ревью: при 12 ложных связей было до 27 % вместо 5 %)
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
  // критический |z| с поправкой Бонферрони: разброс суррогатов ≥ 1, значит z ≤ |t| — пара, у которой
  // даже |t| не дотягивает, значимой не станет, суррогаты для неё не считаются (скорость, смысл тот же)
  let lo = 0;
  let hi = 40;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (2 * (1 - phi(mid)) * tests > alpha) lo = mid; else hi = mid; }
  const zCrit = hi;
  const links: LaggedLink[] = [];
  const insufficient: string[] = [];
  let tested = 0;
  // «нулевой» разброс t — по циклическим сдвигам ОДНОГО источника (прочие ряды на месте)
  const SHIFTS = 49;
  for (let bi = 0; bi < K; bi++) {
    for (let ai = 0; ai < K; ai++) {
      if (ai === bi) continue;
      const g0 = grangerFit(reg, d[bi]!, -1, maxLag, dow);
      if (g0 === null || g0.n - g0.k < 30) { insufficient.push(`${names[ai]} → ${names[bi]}`); continue; }
      tested++;
      // есть одновременная связь (|t| ≥ 2) — сдвиг должен устоять и в модели с одновременным a:
      // ПЕРЕСЕЧЕНИЕ двух моделей (пятое ревью: выбор ОДНОЙ модели по данным давал общему шоку 21 %
      // ложных при номинале 5 %). Шестое ревью: слабая одновременная причина (t 0.3–1.9) у сильно
      // автокоррелированного источника протекает в сдвиг 1 — 9–16 % ложных. Порог 1 или «всегда»
      // не годятся: модель с контролем при таком источнике сама врёт (ранги + коллинеарность x(t) и
      // x(t−1): связь φ = −0.9 выходит сдвигом 2 со знаком «−», петля третьего ревью 6/20). Известный остаток.
      const gc = grangerFit(reg, d[bi]!, ai, maxLag, dow);
      // (у gc на параметр больше, df = df(g0) − 1: Стьюдент ниже это учитывает, отдельный порог не нужен)
      const models = gc !== null && Math.abs(gc.tCtrl) >= 2 ? [g0, gc] : [g0];
      if (!g0.t[ai]!.some((tv) => Number.isFinite(tv) && Math.abs(tv) > zCrit)) continue;
      const len = reg[ai]!.length;
      // «нулевой» разброс t — по циклическим сдвигам источника, один на обе модели: сдвиг рвёт и
      // одновременную связь, так что под нулём модель с контролем совпадает с моделью без него
      // (мутация «суррогаты второй модели — без контроля» выжила — вторая серия была дублем)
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
          // Стьюдент с df = n − k (нормаль — только для порога пропуска суррогатов: она не строже Стьюдента)
          pMax = Math.max(pMax, Math.min(1, pStudent(z, g.n - g.k) * tests));
          zMin = Math.min(zMin, Math.abs(z));
          signs.add(g.beta[ai]![l - 1]! > 0 ? 1 : -1);
        }
        if (pMax > alpha || signs.size !== 1 || zMin <= bestZ) continue;
        bestZ = zMin;
        // r — частная корреляция сдвига L при прочих регрессорах (в строгой из моделей)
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

/* ───────────── замкнутые цепочки → петли-кандидаты ───────────── */

/** Метрики, связанные тождеством Литтла (WIP = объём × время цикла) — петля только из них вероятно механическая. */
export const LITTLE_METRICS: ReadonlySet<string> = new Set(['объём', 'WIP', 'время цикла, ч']);

export interface LoopCandidate {
  id: string;
  nodes: string[];
  links: LaggedLink[];
  type: 'reinforcing' | 'balancing';
  /** пометка для человека (например, «вероятна механическая связь: тождество Литтла») */
  note?: string;
  label: typeof CANDIDATE_LABEL;
  confirmed: false;
}

/**
 * Пометка петли: тождество Литтла и/или (ревью 30.09) «возможна общая одновременная причина» — если
 * хоть одно звено несёт эту пометку, она не теряется на уровне петли.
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
