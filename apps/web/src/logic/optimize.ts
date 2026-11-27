/**
 * ОПТИМИЗАЦИЯ РЫЧАГОВ — инструмент сам ищет лучшее сочетание изменений под бюджет и кладёт итоги
 * рядом для сравнения (просьба владельца 07.11: «предлагать сценарии, которые реально можно сравнить,
 * и итоги оптимизации сравнивать»).
 *
 * Рычаг (`net.levers`) — набор правок с ценой в неделю:
 *  - числа: `{set: путь, value}` / `{scale: путь, by}` — те же пути, что сцены У4 и метки У2;
 *  - часы человека: `{resource, hours: [[с, до], …], mode: 'present' | 'onCall', presence?, response?}` —
 *    в эти часы недели (0–168, понедельник 00:00) человек на месте (с вероятностью) или по звонку;
 *  - найм: `{hire: {like: id, id: новый, hours?: [[с, до], …]}}` — копия человека (навыки), на месте в
 *    указанные часы (без часов — как у образца).
 * Цель (`net.optimize.objective`): `leadP95` | `leadP50` | `money` (У12, итог в неделю) | `<станция>.wq`;
 * меньше — лучше. Бюджет — предел суммарной цены рычагов в неделю.
 *
 * Сравнимость — главное: каждый вариант считается на ОДНИХ И ТЕХ ЖЕ случайных числах (сид), поэтому
 * разница вариантов — от рычагов, а не от шума; у каждого — 95% ДИ по репликациям. Поиск: все
 * сочетания при ≤ 8 рычагах (≤ 256 прогонов), иначе — жадный по «эффект на единицу цены».
 * Итог: таблица всех посчитанных вариантов, граница Парето «цена — эффект» и лучший в бюджете.
 */
import { carryMarks, type TrailStepKind } from './mark-trail.js';
import { confidenceIntervalT } from '@ops/analytic';
import { hashSeed, type RunResult } from '@ops/core';
import { applyOps, netPathsHint, type SceneOp } from './scenes.js';
import { deadCvProblem, paramValue } from './param-marks.js';
import { moneyOfFindings } from './findings-money.js';
import type { SandboxNet } from './sandbox.js';

/**
 * Б2 (сквозная 24.11): `hours` — часы НЕДЕЛИ 0–168 (понедельник 00:00); с `daily: true` — часы СУТОК 0–24, повторённые
 * на все 7 дней. Без флага смысл прежний бит-в-бит (обратная совместимость); `[[9, 18]]` без флага — только понедельник,
 * линтер предупреждает (`L043_LEVER_WEEK_HOURS`).
 */
export type HoursOp = { resource: string; hours: Array<[number, number]>; daily?: boolean; mode: 'present' | 'onCall'; presence?: number; response?: number };
export type HireOp = { hire: { like: string; id: string; hours?: Array<[number, number]>; daily?: boolean } };
export type LeverOp = SceneOp | HoursOp | HireOp;
export interface Lever { id: string; label?: string; cost: number; ops: LeverOp[] }
/**
 * П4.1: ограничение «доля заявок в сроке ≥ p» (SLO). `within` — срок в единицах модели, `share` — доля (0; 1].
 * Доля — среди ЗАВЕРШЁННЫХ за окно (`leadTimes` репликации); ушедшие не дождавшись в знаменатель не входят.
 */
export interface SloSpec { within: number; share: number }
/**
 * П4.2–4.3: перепроверка `top` лучших на НОВОМ сиде и отбор KN. `R` — первая пачка перепроверки (n0),
 * `maxR` — потолок добора, `confidence` — 1 − α, `indifference` — зона безразличия δ в единицах цели.
 */
export interface RecheckSpec { top: number; R?: number; maxR?: number; confidence?: number; indifference?: number }
export interface OptimizeSpec { objective: string; budget?: number; slo?: SloSpec; recheck?: RecheckSpec }

export interface OptRow {
  levers: string[];
  cost: number;
  mean: number;
  lo: number;
  hi: number;
  /** изменение цели против базы (без рычагов), %; отрицательное — лучше */
  deltaPct: number;
  /** на границе Парето: дешевле с тем же или лучшим эффектом нет */
  pareto: boolean;
  /** уложился в бюджет */
  inBudget: boolean;
  /** П4.1: доля в сроке (только при `optimize.slo`); `ok:false` — вариант отсечён, причина в `report.cut` */
  slo?: SloBand;
}
/** Б-83: `edge` — ДИ доли в сроке накрывает порог (годен/негоден по среднему, но в пределах шума); ключ только при true */
export interface SloBand { share: number; lo: number; hi: number; ok: boolean; edge?: true }
export interface OptCut { levers: string[]; reason: string }
export interface OptReport {
  objective: string;
  budget?: number;
  base: { mean: number; lo: number; hi: number };
  rows: OptRow[];
  best?: OptRow;
  search: 'полный перебор' | 'жадный';
  evals: number;
  notes: string[];
  /** П4.1: ограничение, с которым считали (поле есть только при SLO) */
  slo?: SloSpec;
  /** П4.1: отсечённые SLO варианты с причиной числами */
  cut?: OptCut[];
  /** П4.2: перепроверка лучших на новом сиде (поле есть только при `optimize.recheck`) */
  recheck?: RecheckReport;
  /** П4.2: ИТОГ — только после перепроверки; `best` остаётся «лучшим по первым прогонам» */
  final?: FinalRow;
}
type Band = { mean: number; lo: number; hi: number };
export interface RecheckCand {
  levers: string[];
  cost: number;
  /** числа первых прогонов (поиск) */
  screening: Band;
  /** числа перепроверки на последней пачке, в которой вариант участвовал */
  mean: number;
  lo: number;
  hi: number;
  R: number;
  slo?: SloBand;
  /** почему выбыл (нет — дошёл до конца) */
  out?: string;
}
export interface RecheckRound { R: number; alive: string[]; out: OptCut[] }
export interface RecheckReport {
  /** сид перепроверки: hashSeed(сид, 'p4-recheck') — поток, не пересекающийся с первыми прогонами */
  seed: number;
  /** первые прогоны — R на вариант; перепроверка — первая пачка и потолок */
  screenR: number;
  R0: number;
  maxR: number;
  confidence: number;
  indifference: number;
  method: string;
  candidates: RecheckCand[];
  rounds: RecheckRound[];
  /** прогонов (вариант × пачка) на перепроверке; повторов всего */
  evals: number;
  replications: number;
  selected?: string[];
  /** итог не совпал с лучшим по первым прогонам */
  changed: boolean;
  /** уверенность достигнута (иначе итог по среднему, сказано в verdict) */
  guaranteed: boolean;
  verdict: string;
  /** что гарантирует отбор (или почему нет) — словами из посчитанных чисел */
  guarantee: string;
}
export interface FinalRow extends Band { levers: string[]; cost: number; R: number; slo?: SloBand; screening: Band }

/**
 * Прогон варианта. `opts` — только у перепроверки (П4.2): другой сид и ровно столько повторов.
 * Без `opts` — как раньше (сид и R прогона, заданные снаружи).
 * Б-82: `from` — номер первого повтора: прогон, который его понимает, возвращает только повторы from…R−1 (R − from
 * штук); не понимает — все R (лишние отбрасываются). Повтор r — свой поток ГСЧ по (сид, r), так что добор «только
 * новых» даёт те же числа, что прогон пачки с нуля.
 */
export type RunReps = (net: SandboxNet, opts?: { seed: number; replications: number; from?: number }) => Promise<RunResult[]>;
/** П4: настройки вне файла сети — сид (для сида перепроверки) и флаги CLI поверх `net.optimize` */
export interface OptimizeCtx { seed?: number; slo?: SloSpec; recheck?: RecheckSpec }

const isHours = (o: LeverOp): o is HoursOp => typeof o === 'object' && o !== null && 'resource' in o;
const isHire = (o: LeverOp): o is HireOp => typeof o === 'object' && o !== null && 'hire' in o;

/** Разбор рычагов из файла: битые названы и отброшены (а не молча «рычаг без эффекта»). */
export function parseLevers(raw: unknown, warnings: string[]): Lever[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) { warnings.push('net.levers — не список, рычаги не загружены'); return undefined; }
  const out: Lever[] = [];
  const ids = new Set<string>();
  raw.forEach((x, i) => {
    const o = x as Record<string, unknown>;
    const bad = (why: string) => warnings.push(`net.levers[${i}]: ${why} — рычаг не загружен`);
    if (typeof o !== 'object' || o === null) return bad('не объект');
    if (typeof o['id'] !== 'string' || o['id'].trim() === '' || ids.has(o['id'])) return bad('id пуст или повторяется');
    if (typeof o['cost'] !== 'number' || !Number.isFinite(o['cost']) || o['cost'] < 0) return bad('цена — нужно число ≥ 0 в неделю');
    if (!Array.isArray(o['ops']) || o['ops'].length === 0) return bad('нет правок');
    ids.add(o['id']);
    out.push({ id: o['id'], ...(typeof o['label'] === 'string' ? { label: o['label'] } : {}), cost: o['cost'], ops: o['ops'] as LeverOp[] });
  });
  return out.length > 0 ? out : undefined;
}

export function parseOptimize(raw: unknown, warnings: string[]): OptimizeSpec | undefined {
  if (raw === undefined || raw === null) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o !== 'object' || typeof o['objective'] !== 'string') { warnings.push('net.optimize — нужна цель objective'); return undefined; }
  const slo = o['slo'] === undefined ? undefined : checkSlo(o['slo'], 'net.optimize.slo', warnings);
  const recheck = o['recheck'] === undefined ? undefined : checkRecheck(o['recheck'], 'net.optimize.recheck', warnings);
  const extra = { ...(slo !== undefined ? { slo } : {}), ...(recheck !== undefined ? { recheck } : {}) };
  if (o['budget'] !== undefined && !(typeof o['budget'] === 'number' && o['budget'] >= 0)) { warnings.push('net.optimize.budget — нужно число ≥ 0, бюджет не задан'); return { objective: o['objective'], ...extra }; }
  return { objective: o['objective'], ...(typeof o['budget'] === 'number' ? { budget: o['budget'] } : {}), ...extra };
}

/** П4.1: битое ограничение названо и отброшено (а не молча «без SLO»). */
export function checkSlo(raw: unknown, where: string, warnings: string[]): SloSpec | undefined {
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null) { warnings.push(`${where} — нужен объект {within, share}, ограничение не задано`); return undefined; }
  const w = o['within'];
  const s = o['share'];
  if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0) { warnings.push(`${where}.within — нужен срок > 0 (в единицах модели), ограничение не задано`); return undefined; }
  if (typeof s !== 'number' || !Number.isFinite(s) || s <= 0 || s > 1) { warnings.push(`${where}.share — нужна доля в (0; 1], ограничение не задано`); return undefined; }
  return { within: w, share: s };
}

/** П4.2: битая перепроверка названа и отброшена. */
export function checkRecheck(raw: unknown, where: string, warnings: string[]): RecheckSpec | undefined {
  const o = raw as Record<string, unknown> | null;
  if (typeof o !== 'object' || o === null) { warnings.push(`${where} — нужен объект {top, R?, maxR?, confidence?, indifference?}, перепроверка не задана`); return undefined; }
  const int = (v: unknown, min: number) => typeof v === 'number' && Number.isInteger(v) && v >= min;
  const bad = (why: string) => { warnings.push(`${where}.${why}, перепроверка не задана`); return undefined; };
  if (!int(o['top'], 1)) return bad('top — нужно целое ≥ 1 (сколько лучших перепроверить)');
  if (o['R'] !== undefined && !int(o['R'], 2)) return bad('R — нужно целое ≥ 2');
  if (o['maxR'] !== undefined && !int(o['maxR'], 2)) return bad('maxR — нужно целое ≥ 2');
  if (o['R'] !== undefined && o['maxR'] !== undefined && (o['maxR'] as number) < (o['R'] as number)) return bad('maxR — меньше R');
  const c = o['confidence'];
  if (c !== undefined && !(typeof c === 'number' && c > 0 && c < 1)) return bad('confidence — нужна уверенность в (0; 1)');
  const d = o['indifference'];
  if (d !== undefined && !(typeof d === 'number' && Number.isFinite(d) && d > 0)) return bad('indifference — нужна зона безразличия > 0 (в единицах цели)');
  return {
    top: o['top'] as number,
    ...(o['R'] !== undefined ? { R: o['R'] as number } : {}),
    ...(o['maxR'] !== undefined ? { maxR: o['maxR'] as number } : {}),
    ...(c !== undefined ? { confidence: c } : {}),
    ...(d !== undefined ? { indifference: d } : {}),
  };
}

/** П4.1: доля завершённых в срок — по каждой репликации. Нет времён прохода — громкий отказ, а не «0%». */
export function sloSharesOf(reps: readonly RunResult[], slo: SloSpec): number[] {
  return reps.map((r) => {
    if (!Array.isArray(r.leadTimes)) throw new Error('ограничение SLO требует времена прохода заявок (leadTimes) у прогона');
    if (r.leadTimes.length === 0) return 0;
    let n = 0;
    for (const t of r.leadTimes) if (t <= slo.within) n++;
    return n / r.leadTimes.length;
  });
}

export function sloBandOf(shares: number[], slo: SloSpec): SloBand {
  const m = shares.reduce((a, b) => a + b, 0) / shares.length;
  const ci = shares.length < 2 ? { lo: NaN, hi: NaN } : confidenceIntervalT(shares);
  const lo = Number.isFinite(ci.lo) ? Math.max(0, ci.lo) : NaN;
  const hi = Number.isFinite(ci.hi) ? Math.min(1, ci.hi) : NaN;
  // Б-83 (решение владельца 22.11.2026): на грани — порог внутри ДИ (lo < порог ≤ hi)
  const edge = Number.isFinite(lo) && Number.isFinite(hi) && lo < slo.share && slo.share <= hi;
  return { share: m, lo, hi, ok: m >= slo.share, ...(edge ? { edge: true as const } : {}) };
}

/** доля → «82,0%» (код, а не модель: текст причины собран из посчитанных чисел) */
export const pctText = (x: number): string => (Number.isFinite(x) ? `${(x * 100).toFixed(1).replace('.', ',')}%` : '—');
export const numText = (x: number): string => (Number.isFinite(x) ? (Math.abs(x) >= 100 ? String(Math.round(x)) : x.toFixed(2).replace('.', ',')) : '—');
export const comboText = (ids: readonly string[]): string => (ids.length === 0 ? 'без изменений' : ids.join(' + '));
export function sloReason(b: SloBand, slo: SloSpec): string {
  return `доля в сроке ≤ ${numText(slo.within)}: ${pctText(b.share)} < ${pctText(slo.share)}${Number.isFinite(b.lo) ? ` (ДИ ${pctText(b.lo)}–${pctText(b.hi)})` : ''}`;
}

type Step = { until: number; servers: number; presence?: number; onCall?: { kind: 'deterministic'; mean: number } };
/**
 * Цикл расписания, который ложится в неделю целым числом раз (сутки 24, 12, 8 …) — Б-383: заготовки склада и банка
 * держат смены с циклом 24, а рычаг часов отказывал («цикл 24, а часы рычага — по неделе»).
 */
const tilesWeek = (period: number): boolean => Number.isInteger(period) && period > 0 && 168 % period === 0;
/**
 * расписание → 168 часовых ячеек (для правки часов) и обратно со склейкой. Б-383: цикл, кратный неделе (сутки), —
 * повторён на всю неделю: та же функция времени (t mod 24 = (t mod 168) mod 24).
 */
export function toHours(st: { period: number; steps: Step[] } | undefined): Array<Omit<Step, 'until'>> {
  if (st === undefined) return Array.from({ length: 168 }, () => ({ servers: 1 }));
  if (!tilesWeek(st.period)) throw new Error(`правка часов человека: расписание с циклом ${st.period} — в неделю (168) целым числом раз не ложится`);
  const cells: Array<Omit<Step, 'until'>> = [];
  for (let h = 0; h < 168; h++) {
    const x = h % st.period;
    const s = st.steps.find((y) => x < y.until);
    cells.push(s === undefined ? { servers: 0 } : { servers: s.servers, ...(s.presence !== undefined ? { presence: s.presence } : {}), ...(s.onCall !== undefined ? { onCall: s.onCall } : {}) });
  }
  return cells;
}
const sameCell = (a: Omit<Step, 'until'>, b: Omit<Step, 'until'>): boolean =>
  a.servers === b.servers && a.presence === b.presence && JSON.stringify(a.onCall) === JSON.stringify(b.onCall);
type Break = { from: number; to: number; servers?: number };
/**
 * Ревью волны 2 (Б-383, Б-445): исходное расписание человека для правки часов — его 168 ячеек (до правки), границы
 * ступеней внутри цикла (`cuts`, 0 — начало цикла) и перерывы. Нужно `fromHours`, чтобы нетронутые часы остались теми
 * же ступенями: движок разыгрывает присутствие (presence < 1) на КАЖДОМ наступлении ступени, и склейка «21–24 + 0–09
 * следующего дня» меняла бы и физику, и поток `presRng`.
 */
export interface HoursOrigin { cells: Array<Omit<Step, 'until'>>; cuts: ReadonlySet<number>; period: number; breaks?: readonly Break[] }
export function hoursOrigin(st: { period: number; steps: Step[]; breaks?: Break[] }): HoursOrigin {
  return { cells: toHours(st), cuts: new Set([0, ...st.steps.map((x) => x.until % st.period)]), period: st.period, ...(st.breaks !== undefined ? { breaks: st.breaks } : {}) };
}
/**
 * Перерывы исходного расписания — на результат правки, на каждый цикл в пределах результата (`len` — 168 или цикл).
 * Перерыв, ни одного часа которого правка не тронула, — как был; задетый — только там, где человек после правки на
 * месте (servers ≥ 1): обед там, где его больше нет на месте, не значит ничего, а перерыв с людьми (`servers` > 0) на
 * снятых часах вернул бы человека.
 */
function carryBreaks(o: HoursOrigin, cells: ReadonlyArray<Omit<Step, 'until'>>, len: number): Break[] {
  const out: Break[] = [];
  for (let k = 0; k * o.period < len; k++) {
    for (const b of o.breaks ?? []) {
      const from = b.from + k * o.period;
      const to = b.to + k * o.period;
      const h0 = Math.floor(from);
      const h1 = Math.min(Math.ceil(to), 168);
      let touched = false;
      for (let h = h0; h < h1; h++) if (!sameCell(o.cells[h]!, cells[h]!)) touched = true;
      if (!touched) { out.push({ ...b, from, to }); continue; }
      let a: number | null = null;
      for (let h = h0; h <= h1; h++) {
        const on = h < h1 && cells[h]!.servers >= 1;
        if (on && a === null) a = Math.max(h, from);
        if (!on && a !== null) { out.push({ ...b, from: a, to: Math.min(h, to) }); a = null; }
      }
    }
  }
  return out;
}
/**
 * 168 ячеек → расписание. Б-383: `period` (цикл исходного расписания, например 24) — если неделя после правки
 * повторяет этот цикл (рычаг `daily` на суточной смене), расписание остаётся с прежним циклом; иначе — недельное.
 * Ревью волны 2: с `origin` граница исходной ступени (и начало цикла) сохраняется, если правка не тронула ни часа по
 * обе её стороны (нетронутые часы — те же ступени, что в базе, бит-в-бит); перерывы переносятся (`carryBreaks`).
 */
export function fromHours(cells: Array<Omit<Step, 'until'>>, period = 168, origin?: HoursOrigin): { period: number; steps: Step[]; breaks?: Break[] } {
  const keep = (h: number): boolean => origin !== undefined && origin.cuts.has(h % origin.period)
    && sameCell(origin.cells[h - 1]!, cells[h - 1]!) && sameCell(origin.cells[h]!, cells[h]!);
  const len = period !== 168 && tilesWeek(period) && cells.every((c, h) => sameCell(c, cells[h % period]!)) ? period : 168;
  const steps: Step[] = [];
  for (let h = 0; h < len; h++) {
    const c = cells[h]!;
    const last = steps[steps.length - 1];
    if (last !== undefined && sameCell(last, c) && !keep(h)) last.until = h + 1; else steps.push({ until: h + 1, ...c });
  }
  const breaks = origin === undefined ? [] : carryBreaks(origin, cells, len);
  return { period: len, steps, ...(breaks.length > 0 ? { breaks } : {}) };
}
const inHours = (h: number, hours: Array<[number, number]>, daily = false): boolean => {
  const x = daily ? h % 24 : h;
  return hours.some(([a, b]) => (a < b ? x >= a && x < b : x >= a || x < b));
};
/** Б2: с `daily` границы окон — часы суток (0–24); иначе — недели (0–168, их проверяет схема) */
function hoursProblem(hours: unknown, daily: unknown): string | null {
  if (daily !== undefined && typeof daily !== 'boolean') return `daily — true | false, получено «${String(daily)}»`;
  if (daily === true && Array.isArray(hours) && hours.some((w) => Array.isArray(w) && w.some((x) => typeof x === 'number' && (x < 0 || x > 24)))) {
    return `при "daily": true часы — суток, 0–24 (получено ${JSON.stringify(hours)}); часы недели 0–168 — без daily`;
  }
  return null;
}
/**
 * Ревью волны 2 (Б-383): часы рычага — часы недели (0–168); верно, только если единица времени модели — час.
 * До Б-383 модель в днях отсекал цикл ≠ 168; после — цикл 7 «ложится» в 168, и рычаг молча писал бы часы в дни.
 */
function unitsProblem(net: SandboxNet): string | null {
  const u = net.costs?.unitsPerWeek;
  return u === undefined || u === 168 ? null
    : `модель не в часах (costs.unitsPerWeek = ${u}), а часы рычага — часы недели (168); задайте смену числами модели (staffing) или переведите модель в часы`;
}

/**
 * Б-460: рычаг часов правит расписание по ЦЕЛЫМ часам (`toHours` → 168 ячеек), и ступень с дробной границей
 * (`until: 8.5`) после правки сдвинулась бы к целому часу — и в часах, которые правка не трогала. Честный отказ
 * словами, а не молча другая смена. Перерывы (`breaks`) с дробными границами переносятся как есть — не причина.
 */
function fractionalStepsProblem(staffing: unknown): string | null {
  const st = staffing as { period?: unknown; steps?: unknown } | undefined;
  if (st === undefined || st === null || !Array.isArray(st.steps)) return null;
  const bad = (st.steps as Array<{ until?: unknown }>).map((s) => s.until).filter((u): u is number => typeof u === 'number' && !Number.isInteger(u));
  if (bad.length === 0) return null;
  const list = bad.map((u) => String(u).replace('.', ',')).join(', ');
  return `граница ступени смены не на целом часе (until: ${list}) — рычаг часов правит смену по целым часам и сдвинул бы её к целому часу (и в нетронутых часах); задайте границы ступеней целыми часами или правьте смену (staffing) числами модели`;
}

/** часов в неделю: на месте (servers ≥ 1) и по вызову; цикл не 168 — null */
function weekHoursOf(staffing: unknown): { present: number; onCall: number } | null {
  let cells: Array<Omit<Step, 'until'>>;
  try { cells = toHours(staffing as never); } catch { return null; }
  return { present: cells.filter((c) => c.servers >= 1).length, onCall: cells.filter((c) => c.onCall !== undefined).length };
}

/**
 * Б-384 (решение владельца «а», 24.11): часов недели, где человек был НА МЕСТЕ, а после правки — только по вызову.
 * Так работает движок (у старшего private reference case на месте стало меньше часов) — это верно, но неожиданно; печатается
 * словами там, где печатается изменение часов. Цикл не кратен неделе — 0 (сравнить нечего).
 */
function callReplacedPresence(before: unknown, after: unknown): number {
  let b: Array<Omit<Step, 'until'>>, a: Array<Omit<Step, 'until'>>;
  try { b = toHours(before as never); a = toHours(after as never); } catch { return 0; }
  return a.filter((c, h) => c.onCall !== undefined && c.servers < 1 && b[h]!.servers >= 1).length;
}

/**
 * Б2 (сквозная 24.11): что рычаг сделал с ЧАСАМИ людей — словами, по человеку (часы недели; рычаг часов меняет
 * расписание, а не числа `parameters`, и `ops variant` печатал «изменены числа: —»). Пусто — часы не тронуты.
 */
export function staffingChanges(before: SandboxNet, after: SandboxNet): string[] {
  const was = new Map((before.resources ?? []).map((r) => [r.id, r]));
  const out: string[] = [];
  const fmt = (h: { present: number; onCall: number } | null): string => (h === null ? 'расписание не по неделе' : `на месте ${h.present} ч/нед${h.onCall > 0 ? `, по вызову ${h.onCall} ч/нед` : ''}`);
  for (const r of after.resources ?? []) {
    const b = was.get(r.id);
    if (b === undefined) { out.push(`${r.id}: новый, ${fmt(weekHoursOf(r.staffing))}`); continue; }
    if (JSON.stringify(b.staffing) === JSON.stringify(r.staffing)) continue;
    const x = fmt(weekHoursOf(b.staffing));
    const y = fmt(weekHoursOf(r.staffing));
    const replaced = callReplacedPresence(b.staffing, r.staffing);
    out.push((x === y ? `${r.id}: ${y} (часы те же, изменены присутствие или вызов)` : `${r.id}: ${x} → ${y}`)
      + (replaced > 0 ? ` — «по вызову» ЗАМЕНЯЕТ присутствие на месте в эти часы (не сверх смены): ${replaced} ч/нед на месте стали дежурством` : ''));
  }
  return out;
}

/**
 * Б2: окна часов НЕДЕЛИ, целиком лежащие в первых сутках (0–24), почти всегда задуманы «каждый день», а дают только
 * понедельник. Текст предупреждения или null.
 */
export function weekHoursHint(hours: unknown, daily: unknown): string | null {
  if (daily === true || !Array.isArray(hours) || hours.length === 0) return null;
  const flat = (hours as unknown[]).flat();
  if (!flat.every((x) => typeof x === 'number' && x >= 0 && x <= 24)) return null;
  return `часы ${JSON.stringify(hours)} — часы НЕДЕЛИ (0–168, с понедельника 00:00): это только понедельник; если задумано каждый день — добавь "daily": true`;
}

const peopleHint = (net: SandboxNet): string => `люди схемы: ${(net.resources ?? []).map((r) => r.id).join(', ') || '—'}`;

/**
 * Б-24: что не так с ОДНОЙ правкой рычага на этой сети (null — годна). Форма — те же четыре вида, что `LeverOp`
 * (и схема `leverOp` контракта); смысл — путь числа есть в ЭТОЙ сети, человек / образец есть, нанятый не занят.
 */
export function leverOpProblem(net: SandboxNet, op: unknown): string | null {
  if (typeof op !== 'object' || op === null || Array.isArray(op)) return 'правка — не объект';
  const o = op as Record<string, unknown>;
  if ('resource' in o) {
    if (!(net.resources ?? []).some((r) => r.id === o['resource'])) return `человека «${String(o['resource'])}» нет на схеме (${peopleHint(net)})`;
    if (!Array.isArray(o['hours'])) return 'часы человека: hours — список [[с, до], …]';
    if (o['mode'] !== 'present' && o['mode'] !== 'onCall') return `часы человека: mode — present | onCall, получено «${String(o['mode'])}»`;
    const hp = hoursProblem(o['hours'], o['daily']);
    if (hp !== null) return `часы человека: ${hp}`;
    const up = unitsProblem(net);
    if (up !== null) return `часы человека: ${up}`;
    const fp = fractionalStepsProblem((net.resources ?? []).find((r) => r.id === o['resource'])!.staffing);
    if (fp !== null) return `часы человека: ${fp}`;
    return null;
  }
  if ('hire' in o) {
    const h = o['hire'] as Record<string, unknown> | null;
    if (typeof h !== 'object' || h === null || typeof h['like'] !== 'string' || typeof h['id'] !== 'string') return 'найм: ожидалось { "hire": { "id": новый, "like": образец, "hours"?: [[с, до], …] } }';
    if (!(net.resources ?? []).some((r) => r.id === h['like'])) return `образца «${h['like']}» для найма нет на схеме (${peopleHint(net)})`;
    if ((net.resources ?? []).some((r) => r.id === h['id'])) return `человек «${h['id']}» уже есть`;
    const hp = hoursProblem(h['hours'], h['daily']);
    if (hp !== null) return `найм: ${hp}`;
    if (h['hours'] !== undefined) {
      const up = unitsProblem(net);
      if (up !== null) return `найм: ${up}`;
    }
    return null;
  }
  let path: string;
  if (typeof o['set'] === 'string' && typeof o['value'] === 'number' && Number.isFinite(o['value'])) path = o['set'];
  else if (typeof o['scale'] === 'string' && typeof o['by'] === 'number' && o['by'] > 0) path = o['scale'];
  else return `правка ${JSON.stringify(op)} — ожидалось { "set": путь, "value": число } | { "scale": путь, "by": число > 0 } | { "hire": {…} } | { "resource", "hours", "mode" }`;
  if (paramValue(net, path) === undefined) return `в сети нет «${path}» (${netPathsHint(net)})`;
  // ревью слияния U1 (M1): как Б-681 — правка мёртвого числа (cv при форме по квантилям) — отказ, а не «изменено»
  return deadServersProblem(net, path) ?? deadCvProblem(net, path);
}

/**
 * Б-681 (кейс ресторана, U1 П5): `set|scale <шаг>.servers` у шага, где число людей задаёт НЕ это поле, физики не
 * меняет — `ops variant` писал «изменены числа», а `compare` давал базу бит-в-бит. Тот же отказ с той же причиной,
 * что у торнадо (`sensitivity.ts`, `blocked`): при сменах число людей — из ступеней смены (ядро: `serversAt`),
 * у шага из пула своих приборов нет. Применять «осмысленно» нечего: ступени разные по часам, и «поставить 4»
 * не говорит, в какие часы. Лекарство называем: часы людей — рычаг { resource, hours, mode } (люди в пуле),
 * ступени смены шага — правкой модели (рычага на них в грамматике нет, Б-682).
 */
function deadServersProblem(net: SandboxNet, path: string): string | null {
  const m = /^(.+)\.servers$/.exec(path);
  if (m === null) return null;
  const st = net.stations.find((s) => s.id === m[1]);
  if (st === undefined) return null;
  if (st.staffedBy === 'pool') {
    return `«${path}» не действует: шаг «${st.id}» берёт людей из пула, своих приборов у него нет — меняйте людей: найм { "hire": … } или часы { "resource", "hours", "mode" }`;
  }
  if (st.staffing !== undefined) {
    return `«${path}» не действует: у шага «${st.id}» смены (staffing) — число людей по часам берётся из ступеней смены, а не из servers; `
      + 'меняйте ступени смены в модели (рычага на смены шага нет) или ведите людей пулом и меняйте их часы рычагом { "resource", "hours", "mode" }';
  }
  return null;
}

/** Б-24: все битые правки рычага — по порядку, каждая на сети после предыдущих годных (найм, потом его ставка). */
export function leverProblems(net: SandboxNet, lever: Lever): Array<{ op: number; text: string }> {
  const out: Array<{ op: number; text: string }> = [];
  let n = net;
  lever.ops.forEach((op, k) => {
    const why = leverOpProblem(n, op);
    if (why !== null) { out.push({ op: k, text: why }); return; }
    try { n = applyLever(n, { ...lever, ops: [op] }); } catch (e) { out.push({ op: k, text: e instanceof Error ? e.message : String(e) }); }
  });
  return out;
}

/** Применить правки рычага к сети (копия). Ошибка — громко: рычаг, молча не сделавший ничего, лгал бы в таблице. */
export function applyLever(net: SandboxNet, lever: Lever): SandboxNet {
  let next: SandboxNet = structuredClone(net);
  const where = `рычаг «${lever.id}»`;
  for (const op of lever.ops) {
    const why = leverOpProblem(next, op);
    if (why !== null) throw new Error(`${where}: ${why}`);
    if (isHours(op)) {
      const r = (next.resources ?? []).find((x) => x.id === op.resource);
      if (r === undefined) throw new Error(`${where}: человека «${op.resource}» нет на схеме`);
      const st0 = r.staffing as { period: number; steps: Step[]; breaks?: Break[] } | undefined;
      const cells = toHours(st0);
      const origin = st0 === undefined ? undefined : hoursOrigin(st0);
      for (let h = 0; h < 168; h++) {
        if (!inHours(h, op.hours, op.daily === true)) continue;
        cells[h] = op.mode === 'present'
          ? { servers: 1, ...(op.presence !== undefined && op.presence < 1 ? { presence: op.presence } : {}) }
          : { servers: 0, onCall: { kind: 'deterministic', mean: op.response ?? 0.5 } };
      }
      // Б-383: суточная смена после суточной правки остаётся суточной (цикл 24), иначе — недельная
      // ревью волны 2: нетронутые часы — те же ступени, перерывы перенесены (`hoursOrigin`)
      r.staffing = fromHours(cells, st0?.period ?? 168, origin) as never;
    } else if (isHire(op)) {
      const like = (next.resources ?? []).find((x) => x.id === op.hire.like);
      if (like === undefined) throw new Error(`${where}: образца «${op.hire.like}» для найма нет на схеме`);
      if ((next.resources ?? []).some((x) => x.id === op.hire.id)) throw new Error(`${where}: человек «${op.hire.id}» уже есть`);
      const copy = structuredClone(like);
      copy.id = op.hire.id;
      delete copy.label;
      if (op.hire.hours !== undefined) {
        const cells = Array.from({ length: 168 }, (_, h) => (inHours(h, op.hire.hours!, op.hire.daily === true) ? { servers: 1 } : { servers: 0 }));
        copy.staffing = fromHours(cells) as never;
        delete copy.presenceBlock;
      }
      next.resources = [...(next.resources ?? []), copy];
    } else {
      next = applyOps(next, [op], `${where}: `);
    }
  }
  return next;
}

export function objectiveOf(net: SandboxNet, reps: readonly RunResult[], objective: string, windowLen: number): number[] {
  if (objective === 'money') {
    const m = moneyOfFindings(net, reps, windowLen);
    if (m === undefined) throw new Error('цель «money» требует цен находок net.costs');
    // ряд по репликациям: пересчёт по одной репликации — то же правило, что у итога денег
    return reps.map((r) => moneyOfFindings(net, [r], windowLen)!.total.perWeek);
  }
  if (objective === 'leadP95') return reps.map((r) => r.leadP95);
  if (objective === 'leadP50') return reps.map((r) => r.leadP50);
  const m = /^(.+)\.wq$/.exec(objective);
  if (m !== null) {
    return reps.map((r) => {
      const st = r.stations.find((s) => s.id === m[1]);
      if (st === undefined) throw new Error(`цель «${objective}»: станции нет в модели`);
      return st.Wq;
    });
  }
  throw new Error(`цель «${objective}» — нужно leadP95 / leadP50 / money / <станция>.wq`);
}

function band(xs: number[]): { mean: number; lo: number; hi: number } {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  if (xs.length < 2) return { mean: m, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(xs);
  return { mean: m, lo: Math.max(0, ci.lo), hi: ci.hi };
}

export const FULL_SEARCH_MAX = 8;

export async function optimize(net: SandboxNet, run: RunReps, windowLen: number, ctx: OptimizeCtx = {}): Promise<OptReport> {
  const levers = net.levers ?? [];
  const spec: OptimizeSpec = {
    ...(net.optimize ?? { objective: 'leadP95' }),
    ...(ctx.slo !== undefined ? { slo: ctx.slo } : {}),
    ...(ctx.recheck !== undefined ? { recheck: ctx.recheck } : {}),
  };
  const slo = spec.slo;
  const notes: string[] = [];
  if (levers.length === 0) throw new Error('рычагов нет — задайте net.levers (правки с ценой в неделю)');
  if (net.optimize === undefined) notes.push('цель не задана — взята leadP95 (p95 времени прохода)');
  // проверка рычагов ДО прогонов: каждый применим к базе (опечатка — отказ, а не пустая строка таблицы)
  for (const l of levers) applyLever(net, l);

  let evals = 0;
  const cache = new Map<string, { mean: number; lo: number; hi: number; slo?: SloBand }>();
  let screenR = 0;
  const evalCombo = async (ids: string[]) => {
    const key = [...ids].sort().join('+');
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    const n = ids.reduce((acc, id) => applyLever(acc, levers.find((l) => l.id === id)!), net);
    const reps = await run(n);
    evals++;
    if (screenR === 0) screenR = reps.length;
    const b = { ...band(objectiveOf(n, reps, spec.objective, windowLen)), ...(slo !== undefined ? { slo: sloBandOf(sloSharesOf(reps, slo), slo) } : {}) };
    cache.set(key, b);
    return b;
  };
  const base = await evalCombo([]);
  const costOf = (ids: string[]) => ids.reduce((a, id) => a + levers.find((l) => l.id === id)!.cost, 0);

  let search: OptReport['search'];
  const combos: string[][] = [];
  if (levers.length <= FULL_SEARCH_MAX) {
    search = 'полный перебор';
    for (let mask = 1; mask < 1 << levers.length; mask++) combos.push(levers.filter((_, i) => mask & (1 << i)).map((l) => l.id));
    for (const c of combos) await evalCombo(c);
  } else {
    search = 'жадный';
    notes.push(`рычагов ${levers.length} > ${FULL_SEARCH_MAX}: полный перебор (${2 ** levers.length} прогонов) заменён жадным — добавляется рычаг с лучшим «эффект на единицу цены»; лучший найденный не гарантированно лучший из всех`);
    let cur: string[] = [];
    let curVal = base.mean;
    for (;;) {
      let pick: { id: string; val: number; score: number } | undefined;
      for (const l of levers) {
        if (cur.includes(l.id)) continue;
        const c = [...cur, l.id];
        if (spec.budget !== undefined && costOf(c) > spec.budget) continue;
        const v = (await evalCombo(c)).mean;
        combos.push(c);
        const gain = curVal - v;
        const score = gain / Math.max(l.cost, 1e-9);
        if (gain > 0 && (pick === undefined || score > pick.score)) pick = { id: l.id, val: v, score };
      }
      if (pick === undefined) {
        /* Ревью: рычаги, работающие только ВМЕСТЕ («ночная линия» одна — 0%, со «старшим вечером» —
           −45%), одиночный жадный шаг не берёт никогда. Если ни один рычаг сам не помогает — пробуем пары. */
        let pair: { ids: string[]; val: number; score: number } | undefined;
        const rest = levers.filter((l) => !cur.includes(l.id));
        for (let i = 0; i < rest.length; i++) {
          for (let j = i + 1; j < rest.length; j++) {
            const c = [...cur, rest[i]!.id, rest[j]!.id];
            if (spec.budget !== undefined && costOf(c) > spec.budget) continue;
            const v = (await evalCombo(c)).mean;
            combos.push(c);
            const gain = curVal - v;
            const score = gain / Math.max(rest[i]!.cost + rest[j]!.cost, 1e-9);
            if (gain > 0 && (pair === undefined || score > pair.score)) pair = { ids: [rest[i]!.id, rest[j]!.id], val: v, score };
          }
        }
        if (pair === undefined) break;
        cur = [...cur, ...pair.ids];
        curVal = pair.val;
        continue;
      }
      cur = [...cur, pick.id];
      curVal = pick.val;
    }
  }

  const rows: OptRow[] = [[], ...combos].filter((c, i, arr) => arr.findIndex((x) => [...x].sort().join('+') === [...c].sort().join('+')) === i).map((c) => {
    const b = cache.get([...c].sort().join('+'))!;
    const cost = costOf(c);
    return { levers: c, cost, ...b, deltaPct: base.mean !== 0 ? (b.mean / base.mean - 1) * 100 : NaN, pareto: false, inBudget: spec.budget === undefined || cost <= spec.budget };
  });
  // граница Парето: нет варианта дешевле-или-так-же И лучше-или-так-же (хотя бы в одном строго)
  for (const r of rows) r.pareto = !rows.some((o) => o !== r && o.cost <= r.cost && o.mean <= r.mean && (o.cost < r.cost || o.mean < r.mean));
  rows.sort((a, b) => a.cost - b.cost || a.mean - b.mean);
  // П4.1: годен — в бюджете И держит SLO (без SLO условие второе всегда истинно — прежний выбор)
  const inB = rows.filter((r) => r.inBudget && (r.slo === undefined || r.slo.ok));
  const best = inB.reduce<OptRow | undefined>((acc, r) => (acc === undefined || r.mean < acc.mean ? r : acc), undefined);
  if (best !== undefined && best.levers.length > 0 && Number.isFinite(base.hi) && best.hi >= base.lo && best.lo <= base.hi) {
    notes.push('ДИ лучшего варианта пересекается с ДИ базы — выигрыш в пределах шума; нужно больше репликаций (--R)');
  }
  const cut: OptCut[] | undefined = slo === undefined ? undefined : rows.filter((r) => r.slo !== undefined && !r.slo.ok).map((r) => ({ levers: r.levers, reason: sloReason(r.slo!, slo) }));
  // Б-83: варианты на грани — словами (ДИ доли в сроке накрывает порог: годность по среднему в пределах шума)
  const edgeRows = slo === undefined ? [] : rows.filter((r) => r.inBudget && r.slo?.edge === true);
  if (edgeRows.length > 0) {
    notes.push(`на грани SLO (ДИ доли в сроке накрывает ${pctText(slo!.share)} — годность в пределах шума, нужно больше репликаций): ${edgeRows.map((r) => comboText(r.levers)).join('; ')}`);
  }
  if (slo !== undefined && best === undefined && rows.some((r) => r.inBudget)) {
    notes.push(`ни один вариант в бюджете не держит SLO «доля в сроке ≤ ${numText(slo.within)} ≥ ${pctText(slo.share)}» — лучшего нет; причины — в cut`);
  }
  let recheck: RecheckReport | undefined;
  let final: FinalRow | undefined;
  if (spec.recheck !== undefined) {
    const eligible = [...inB].sort((a, b) => a.mean - b.mean || a.cost - b.cost);
    const netOf = (ids: string[]) => ids.reduce((acc, id) => applyLever(acc, levers.find((l) => l.id === id)!), net);
    ({ recheck, final } = await recheckTop(eligible, best, spec.recheck, {
      seed: hashSeed(ctx.seed ?? 0, 'p4-recheck'), screenR, baseMean: base.mean, slo,
      values: async (ids, R, seed, from) => {
        const n = netOf(ids);
        const got = await run(n, { seed, replications: R, ...(from > 0 ? { from } : {}) });
        // прогон без поддержки `from` вернул пачку с нуля — берём только новые
        const reps = got.length === R && from > 0 ? got.slice(from) : got;
        return { xs: objectiveOf(n, reps, spec.objective, windowLen), ...(slo !== undefined ? { shares: sloSharesOf(reps, slo) } : {}) };
      },
    }));
  }
  return {
    objective: spec.objective, ...(spec.budget !== undefined ? { budget: spec.budget } : {}), base, rows, ...(best !== undefined ? { best } : {}), search, evals, notes,
    ...(slo !== undefined ? { slo, cut: cut! } : {}),
    ...(recheck !== undefined ? { recheck } : {}),
    ...(final !== undefined ? { final } : {}),
  };
}

/**
 * П4.3: константа KN h² = 2η(n0 − 1), η = ½[(2α/(k − 1))^(−2/(n0 − 1)) − 1] (Kim, Nelson 2001, ACM TOMACS 11(3)).
 * α — 1 − уверенность, k — число систем, n0 — повторов первой пачки.
 */
export function knH2(alpha: number, k: number, n0: number): number {
  const eta = 0.5 * (Math.pow((2 * alpha) / (k - 1), -2 / (n0 - 1)) - 1);
  return 2 * eta * (n0 - 1);
}
const varianceOf = (d: readonly number[]): number => {
  const m = d.reduce((a, b) => a + b, 0) / d.length;
  return d.reduce((a, b) => a + (b - m) * (b - m), 0) / (d.length - 1);
};

type RecheckEnv = {
  seed: number;
  screenR: number;
  baseMean: number;
  slo: SloSpec | undefined;
  /**
   * ряд цели (и доли в сроке) варианта на сиде перепроверки — повторы from…R−1 (Б-82: уже посчитанные 0…from−1 не
   * гоняются заново). Вернуть все R (с нуля) тоже можно — лишние отброшены.
   */
  values: (ids: string[], R: number, seed: number, from: number) => Promise<{ xs: number[]; shares?: number[] }>;
};

/**
 * П4.2: перепроверка `top` лучших (по первым прогонам, среди годных) на НОВОМ сиде, все кандидаты — на одном сиде
 * (общие случайные числа). Итог — по данным перепроверки; не совпал с лидером первых прогонов — `changed` и фраза.
 */
export async function recheckTop(eligible: readonly OptRow[], best: OptRow | undefined, rs: RecheckSpec, env: RecheckEnv): Promise<{ recheck: RecheckReport; final?: FinalRow }> {
  const R0 = rs.R ?? Math.max(10, 2 * env.screenR);
  const maxR = Math.max(R0, rs.maxR ?? 4 * R0);
  const confidence = rs.confidence ?? 0.95;
  const indifference = rs.indifference ?? (Math.abs(env.baseMean) > 0 ? 0.01 * Math.abs(env.baseMean) : 1e-9);
  const top = eligible.slice(0, rs.top);
  const cands: RecheckCand[] = top.map((r) => ({ levers: r.levers, cost: r.cost, screening: { mean: r.mean, lo: r.lo, hi: r.hi }, mean: NaN, lo: NaN, hi: NaN, R: 0 }));
  const rounds: RecheckRound[] = [];
  let evalsN = 0;
  let repsN = 0;
  const alive = cands.map((_, i) => i);
  const k = cands.length;
  const xs: number[][] = cands.map(() => []);
  const shares: number[][] = cands.map(() => []);
  // S²ᵢₗ — дисперсия разности пары на первой пачке (n0 = R0), h² — константа KN
  const S2: number[][] = cands.map(() => cands.map(() => 0));
  const h2 = k >= 2 ? knH2(1 - confidence, k, R0) : NaN;
  const delta = indifference;
  let guaranteed = false;
  let R = R0;
  while (k > 0) {
    const round: RecheckRound = { R, alive: [], out: [] };
    for (const i of alive) {
      /*
       * Б-82: добор — только НОВЫЕ повторы (было: пачка R = n0, 2·n0, … с нуля, повторы 0…n0−1 считались заново —
       * ≈ 2× прогонов). Повтор r — свой поток ГСЧ, поэтому ряд «старые + новые» тот же, что пачка с нуля, бит-в-бит.
       */
      const from = xs[i]!.length;
      const v = await env.values(cands[i]!.levers, R, env.seed, from);
      const fresh = v.xs.length === R && from > 0 ? v.xs.slice(from) : v.xs;
      const freshShares = v.shares === undefined ? undefined : v.shares.length === R && from > 0 ? v.shares.slice(from) : v.shares;
      // прогон вправе молча взять другое R (добор точности, отказ сеттера) — тогда числа и гарантия KN были бы не те
      if (fresh.length !== R - from) throw new Error(`перепроверка «${comboText(cands[i]!.levers)}»: просили ${R - from} повторов, получено ${v.xs.length}${from > 0 ? ` (добор повторов ${from}…${R - 1})` : ''}`);
      evalsN++; repsN += fresh.length;
      xs[i] = [...xs[i]!, ...fresh];
      if (freshShares !== undefined) shares[i] = [...shares[i]!, ...freshShares];
      Object.assign(cands[i]!, band(xs[i]!), { R }, freshShares !== undefined && env.slo !== undefined ? { slo: sloBandOf(shares[i]!, env.slo) } : {});
    }
    if (R === R0) {
      for (let i = 0; i < k; i++) for (let l = 0; l < k; l++) if (i !== l) S2[i]![l] = varianceOf(xs[i]!.slice(0, R0).map((x, r) => x - xs[l]![r]!));
    }
    // SLO на данных перепроверки — раньше KN: негодный не участвует в отборе
    for (const i of [...alive]) {
      const c = cands[i]!;
      if (c.slo !== undefined && !c.slo.ok) {
        c.out = `SLO на перепроверке: ${sloReason(c.slo, env.slo!)}`;
        round.out.push({ levers: c.levers, reason: c.out });
        alive.splice(alive.indexOf(i), 1);
      }
    }
    // KN: i выбывает, если X̄ᵢ > X̄ₗ + W для какого-нибудь l из оставшихся на начало шага (меньше — лучше)
    const W = (i: number, l: number) => Math.max(0, (delta / (2 * R)) * ((h2 * S2[i]![l]!) / (delta * delta) - R));
    const snap = [...alive];
    const gone: Array<{ i: number; reason: string }> = [];
    for (const i of snap) {
      for (const l of snap) {
        if (l === i) continue;
        const w = W(i, l);
        if (cands[i]!.mean > cands[l]!.mean + w) {
          gone.push({ i, reason: `KN: хуже «${comboText(cands[l]!.levers)}» — ${numText(cands[i]!.mean)} > ${numText(cands[l]!.mean)} + допуск ${numText(w)} (R=${R})` });
          break;
        }
      }
    }
    for (const g of gone) {
      cands[g.i]!.out = g.reason;
      round.out.push({ levers: cands[g.i]!.levers, reason: g.reason });
      alive.splice(alive.indexOf(g.i), 1);
    }
    round.alive = alive.map((i) => comboText(cands[i]!.levers));
    rounds.push(round);
    if (alive.length <= 1) { guaranteed = alive.length === 1; break; }
    // треугольник KN закрыт у всех пар (W = 0), а выбывших нет — точное равенство средних: различить нечего, итог в пределах δ
    if (alive.every((i) => alive.every((l) => l === i || W(i, l) === 0))) { guaranteed = true; break; }
    if (R >= maxR) break;
    R = Math.min(2 * R, maxR);
  }
  // итог: меньшее среднее перепроверки; равенство — дешевле, затем порядок первых прогонов
  const win = alive.reduce<number | undefined>((acc, i) => {
    if (acc === undefined) return i;
    const a = cands[acc]!, c = cands[i]!;
    return c.mean < a.mean || (c.mean === a.mean && c.cost < a.cost) ? i : acc;
  }, undefined);
  const sel = win !== undefined ? cands[win]! : undefined;
  const key = (ids: readonly string[]) => [...ids].sort().join('+');
  const changed = sel !== undefined && best !== undefined && key(sel.levers) !== key(best.levers);
  let verdict: string;
  if (sel === undefined) verdict = cands.length === 0 ? 'перепроверять нечего: годных вариантов нет' : 'после перепроверки ни один кандидат не годен — итога нет';
  else if (changed) {
    const was = cands.find((c) => key(c.levers) === key(best!.levers));
    verdict = `по первым прогонам (R=${env.screenR}) лучшим был «${comboText(best!.levers)}» (${numText(best!.mean)}), после перепроверки на новом сиде — «${comboText(sel.levers)}» (${numText(sel.mean)}${was !== undefined && Number.isFinite(was.mean) ? ` против ${numText(was.mean)} у «${comboText(best!.levers)}»` : ''}, R=${sel.R})`;
  } else verdict = `перепроверка на новом сиде (R=${sel.R}) подтвердила «${comboText(sel.levers)}» (${numText(sel.mean)})`;
  const guarantee = sel === undefined ? 'итога нет'
    : k === 1 ? 'кандидат один — отбирать не из чего; перепроверены только его числа'
      : guaranteed ? `отбор KN: лучший с уверенностью ${pctText(confidence)}, если он лучше остальных хотя бы на δ = ${numText(indifference)}; иначе — не хуже лучшего более чем на δ`
        : `уверенность ${pctText(confidence)} не достигнута к R=${maxR}: ${alive.length} кандидатов не разделились — итог по среднему; нужно больше повторов (maxR) или шире δ`;
  const recheck: RecheckReport = {
    seed: env.seed, screenR: env.screenR, R0, maxR, confidence, indifference,
    method: 'KN (Kim–Nelson, 2001): последовательное отсечение по разностям пар на общих случайных числах, зона безразличия δ; проверки на R = n0, 2·n0, … ≤ maxR; допущение — цель по репликациям близка к нормальной',
    candidates: cands, rounds, evals: evalsN, replications: repsN,
    ...(sel !== undefined ? { selected: sel.levers } : {}), changed, guaranteed, verdict, guarantee,
  };
  const final: FinalRow | undefined = sel === undefined ? undefined : { levers: sel.levers, cost: sel.cost, mean: sel.mean, lo: sel.lo, hi: sel.hi, R: sel.R, ...(sel.slo !== undefined ? { slo: sel.slo } : {}), screening: sel.screening };
  return { recheck, ...(final !== undefined ? { final } : {}) };
}

/**
 * П1.6: сеть с рычагами — для выхода цепочки (`ops variant`, `ops optimize --net-out`). Каждое число, которое рычаг
 * изменил, получает запись следа (`carryMarks`): шаг, было → стало, рычаг, прежняя метка. В поиске оптимизатора
 * (`evalCombo`) — без следа: метки на прогон не влияют, а след там никто не читает.
 */
export function applyLeversMarked(net: SandboxNet, ids: readonly string[], step: TrailStepKind): SandboxNet {
  let out = net;
  for (const id of ids) {
    const lever = (net.levers ?? []).find((l) => l.id === id);
    if (lever === undefined) throw new Error(`рычага «${id}» нет в net.levers (есть: ${(net.levers ?? []).map((l) => l.id).join(', ') || '—'})`);
    // ревью П1.6 (MED-2): ставка нанятого — копия ставки образца; метка «до» — метка образца, а не «без метки»
    const hired = new Map<string, string>();
    // Б-26: скорости нанятого по шагам — тоже копия образца (след найма у человека без ставки — на них)
    for (const op of lever.ops) {
      if (!isHire(op)) continue;
      hired.set(`person.${op.hire.id}.rate`, `person.${op.hire.like}.rate`);
      for (const s of Object.keys((out.resources ?? []).find((r) => r.id === op.hire.like)?.skills ?? {})) hired.set(`person.${op.hire.id}.skill.${s}`, `person.${op.hire.like}.skill.${s}`);
    }
    out = carryMarks(out, applyLever(out, lever), step, `рычаг «${id}»${lever.label !== undefined ? ` (${lever.label})` : ''}, цена ${lever.cost}/нед`, undefined, (p) => hired.get(p));
  }
  return out;
}
