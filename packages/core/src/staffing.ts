/**
 * Ф50-Б2 — расписание приборов c(t): смены, выходные, обеды.
 *
 * Отдельный модуль, потому что это чистая арифметика по времени, и её надо
 * проверять независимо от симулятора: `serversAt` (кто в смене сейчас),
 * `nextChange` (когда следующая пересменка) и `capacityIntegral` (∫c(t)dt).
 * Последний — эталон для знаменателя загрузки: в DES та же величина копится
 * событие за событием, и совпадение двух РАЗНЫХ маршрутов и есть проверка.
 */
import type { StaffingSchedule } from './sim.js';
import { timeDistProblem } from './dist.js';

export class StaffingError extends Error {}

/** У8: окна времени внутри цикла. */
export interface TimeWindows {
  period: number;
  windows: Array<[number, number]>;
}

/** У8: открыто ли окно в момент `t` (окно `[a, b]` при a > b — через конец цикла). */
export function inTimeWindows(w: TimeWindows, t: number): boolean {
  let x = t % w.period;
  if (x < 0) x += w.period;
  for (const [a, b] of w.windows) {
    if (a < b ? x >= a && x < b : x >= a || x < b) return true;
  }
  return false;
}


/**
 * Проверка расписания. Отказ громкий: расписание с нулевой суммарной мощностью
 * или с непорядковыми ступенями даёт молча «очередь растёт вечно», и понять, что
 * виноват не спрос, а испорченный ввод, по итогам прогона невозможно.
 */
export function validateStaffing(s: StaffingSchedule): void {
  if (!Array.isArray(s.steps) || s.steps.length === 0) {
    throw new StaffingError('расписание смен: нет ни одной ступени');
  }
  let prev = 0;
  for (const [i, st] of s.steps.entries()) {
    if (!Number.isFinite(st.until) || st.until <= prev) {
      throw new StaffingError(
        `расписание смен, ступень ${i + 1}: момент «до» (${st.until}) должен строго расти (предыдущий ${prev})`,
      );
    }
    if (!Number.isInteger(st.servers) || st.servers < 0) {
      throw new StaffingError(`расписание смен, ступень ${i + 1}: приборов ${st.servers} — нужно целое ≥ 0`);
    }
    // У6: вероятность «на месте» — доля (0; 1]; ноль — это «не в смене», его пишут servers: 0
    if (st.presence !== undefined && !(typeof st.presence === 'number' && st.presence > 0 && st.presence <= 1)) {
      throw new StaffingError(`расписание смен, ступень ${i + 1}: вероятность «на месте» ${String(st.presence)} — нужна доля в (0; 1]`);
    }
    // У6: «по звонку» — только вне смены (в смене человек уже на месте, звать некого)
    if (st.onCall !== undefined) {
      if (st.servers !== 0) {
        throw new StaffingError(`расписание смен, ступень ${i + 1}: «по звонку» задан при смене (${st.servers}) — дежурство бывает только вне смены, servers: 0`);
      }
      // Б-51/Б-507: вид/среднее/cv/точки — общей проверкой времени (среднее 0 — «по звонку мгновенно» — допустимо)
      if (timeDistProblem(st.onCall, { allowZeroMean: true }) !== undefined) {
        throw new StaffingError(`расписание смен, ступень ${i + 1}: время отклика «по звонку» — нужно распределение с конечным средним ≥ 0`);
      }
    }
    prev = st.until;
  }
  if (s.period !== undefined) {
    if (!Number.isFinite(s.period) || s.period <= 0) {
      throw new StaffingError(`расписание смен: период ${s.period} должен быть положительным`);
    }
    if (s.period < prev) {
      throw new StaffingError(
        `расписание смен: период ${s.period} короче последней ступени (${prev}) — часть смен никогда не наступит`,
      );
    }
  }
  if (s.steps.every((st) => st.servers === 0 && st.onCall === undefined)) {
    throw new StaffingError('расписание смен: приборов нет НИКОГДА — такая станция не обслужит ни одной заявки');
  }
  if (s.breaks !== undefined) {
    if (!Array.isArray(s.breaks)) throw new StaffingError('перерывы смен: нужен список { from, to, servers? }');
    let end = 0;
    for (const [i, b] of s.breaks.entries()) {
      const at = `перерыв ${i + 1}`;
      if (!(Number.isFinite(b.from) && Number.isFinite(b.to) && b.from >= 0 && b.to > b.from)) {
        throw new StaffingError(`расписание смен, ${at}: нужно 0 ≤ from < to (получено ${b.from}…${b.to})`);
      }
      if (b.from < end) throw new StaffingError(`расписание смен, ${at}: перерывы должны идти по порядку и не пересекаться`);
      // за последней ступенью людей и так нет — перерыв там ничего не значил бы (а с servers > 0 добавил бы людей ночью)
      if (b.to > prev) throw new StaffingError(`расписание смен, ${at}: кончается (${b.to}) позже последней ступени (${prev})`);
      if (b.servers !== undefined && !(Number.isInteger(b.servers) && b.servers >= 0)) {
        throw new StaffingError(`расписание смен, ${at}: в смене на перерыве ${b.servers} — нужно целое ≥ 0`);
      }
      end = b.to;
    }
  }
  if (s.closed !== undefined) {
    let end = -Infinity;
    for (const [i, c] of s.closed.entries()) {
      if (!(Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && c[1] > c[0] && c[0] >= end)) {
        throw new StaffingError(`расписание смен: закрытый интервал ${i + 1} — нужно from < to, по порядку и без пересечений`);
      }
      end = c[1];
    }
  }
}

/**
 * П2.3: перерывы → обычные ступени. Ступень, которую перерыв режет, делится на «до / перерыв / после» (поля
 * ступени, кроме людей, — те же; «по звонку» на перерыве нет); нетронутые ступени — те же объекты. Перерыв,
 * лежащий на стыке ступеней, остаётся ОДНОЙ ступенью. Без перерывов — то же расписание (тот же объект).
 */
export function expandBreaks(s: StaffingSchedule): StaffingSchedule {
  const breaks = s.breaks;
  if (breaks === undefined || breaks.length === 0) return s;
  // границы отрезков: концы ступеней и края перерывов (все ≤ последней ступени — это проверено)
  const pts = [...new Set([...s.steps.map((x) => x.until), ...breaks.flatMap((b) => [b.from, b.to])])]
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
  const steps: StaffingSchedule['steps'] = [];
  const tag: number[] = []; // номер перерыва у каждой выданной ступени (−1 — обычная)
  let q = 0;
  let si = 0;
  for (const p of pts) {
    while (s.steps[si]!.until <= q) si++;
    const orig = s.steps[si]!;
    const lower = si === 0 ? 0 : s.steps[si - 1]!.until;
    const bi = breaks.findIndex((b) => b.from <= q && q < b.to);
    if (bi >= 0) {
      if (tag[tag.length - 1] === bi) {
        // тот же перерыв через стык ступеней — одна ступень, а не две одинаковые
        steps[steps.length - 1] = { ...steps[steps.length - 1]!, until: p };
      } else {
        const servers = breaks[bi]!.servers ?? 0;
        const { onCall: _oc, ...keep } = orig;
        steps.push(servers > 0 ? { ...keep, until: p, servers } : { until: p, servers: 0 });
        tag.push(bi);
      }
    } else {
      steps.push(q === lower && p === orig.until ? orig : { ...orig, until: p });
      tag.push(-1);
    }
    q = p;
  }
  const { breaks: _b, ...rest } = s;
  return { ...rest, steps };
}

/** У6: ступень, действующая в момент `t` (за последней ступенью — `undefined`: смены нет). */
export function stepAt(s: StaffingSchedule, t: number): StaffingSchedule['steps'][number] | undefined {
  if (s.closed !== undefined && isClosed(s.closed, t)) return undefined;
  const x = phase(s, t);
  for (const st of stepsOf(s)) if (x < st.until) return st;
  return undefined;
}

/** П2.3: развёрнутые ступени (с перерывами); кэш по объекту — пересчёт, только если сменились ступени/перерывы. */
const expanded = new WeakMap<StaffingSchedule, { steps: unknown; breaks: unknown; out: StaffingSchedule['steps'] }>();
function stepsOf(s: StaffingSchedule): StaffingSchedule['steps'] {
  if (s.breaks === undefined) return s.steps;
  const c = expanded.get(s);
  if (c !== undefined && c.steps === s.steps && c.breaks === s.breaks) return c.out;
  const out = expandBreaks(s).steps;
  expanded.set(s, { steps: s.steps, breaks: s.breaks, out });
  return out;
}

/** П2.3: попадает ли `t` в закрытый интервал (список по порядку). */
export function isClosed(closed: ReadonlyArray<readonly [number, number]>, t: number): boolean {
  for (const [a, b] of closed) {
    if (t < a) return false;
    if (t < b) return true;
  }
  return false;
}

/** П2.3: ближайший край закрытого интервала строго после `t` (или `Infinity`). */
function nextClosedEdge(closed: ReadonlyArray<readonly [number, number]>, t: number): number {
  for (const [a, b] of closed) {
    if (a > t) return a;
    if (b > t) return b;
  }
  return Infinity;
}

/**
 * П2.3: календарь сети → закрытые интервалы абсолютного времени, по порядку и слитые. Громкий отказ на кривом
 * вводе: «праздник» с отрицательным днём или пустым интервалом молча не закрыл бы ничего.
 */
export function calendarClosed(cal: { closedDays?: number[]; day?: number; closed?: Array<[number, number]> }): Array<[number, number]> {
  const day = cal.day ?? 24;
  if (!(Number.isFinite(day) && day > 0)) throw new StaffingError(`календарь: длина суток ${String(cal.day)} — нужно число > 0`);
  const raw: Array<[number, number]> = [];
  for (const d of cal.closedDays ?? []) {
    if (!(Number.isInteger(d) && d >= 0)) throw new StaffingError(`календарь: закрытый день ${String(d)} — нужен номер дня от старта, целое ≥ 0`);
    raw.push([d * day, (d + 1) * day]);
  }
  for (const c of cal.closed ?? []) {
    if (!(Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]) && c[0] >= 0 && c[1] > c[0])) {
      throw new StaffingError(`календарь: закрытый интервал ${JSON.stringify(c)} — нужно [from, to], 0 ≤ from < to`);
    }
    raw.push([c[0], c[1]]);
  }
  if (raw.length === 0) throw new StaffingError('календарь: ни одного закрытого дня или интервала — поле ничего не значило бы');
  raw.sort((x, y) => x[0] - y[0]);
  const out: Array<[number, number]> = [];
  for (const c of raw) {
    const last = out[out.length - 1];
    if (last !== undefined && c[0] <= last[1]) last[1] = Math.max(last[1], c[1]);
    else out.push([c[0], c[1]]);
  }
  return out;
}

/**
 * П2 шаг 2.2: ТЕМП шага по времени суток — множитель длительности работы по моменту её НАЧАЛА («к вечеру приём
 * дольше», «ночная смена медленнее»). Ступени как у смен: множитель `factor` действует ДО момента `until`; при
 * `period` — по циклу. За последней ступенью — 1 (темп обычный; в отличие от смен, где за ступенью людей нет):
 * пропуск ступени не должен молча останавливать работу.
 */
export interface ServicePace {
  period?: number;
  steps: Array<{ until: number; factor: number }>;
}

export function validateServicePace(p: ServicePace): void {
  if (!Array.isArray(p.steps) || p.steps.length === 0) throw new StaffingError('темп шага: нет ни одной ступени');
  if (p.period !== undefined && !(Number.isFinite(p.period) && p.period > 0)) throw new StaffingError(`темп шага: период ${p.period} — нужно число > 0`);
  let prev = 0;
  for (const [i, st] of p.steps.entries()) {
    if (!Number.isFinite(st.until) || st.until <= prev) throw new StaffingError(`темп шага, ступень ${i + 1}: момент «до» (${st.until}) должен строго расти (предыдущий ${prev})`);
    if (!(Number.isFinite(st.factor) && st.factor > 0)) throw new StaffingError(`темп шага, ступень ${i + 1}: множитель ${st.factor} — нужно число > 0`);
    prev = st.until;
  }
  if (p.period !== undefined && prev > p.period) throw new StaffingError(`темп шага: последняя ступень (${prev}) позже периода (${p.period})`);
}

/** Множитель длительности в момент `t` (за последней ступенью — 1). */
export function paceAt(p: ServicePace, t: number): number {
  const x = p.period === undefined ? t : ((t % p.period) + p.period) % p.period;
  for (const st of p.steps) if (x < st.until) return st.factor;
  return 1;
}

/** Время внутри цикла расписания. */
function phase(s: StaffingSchedule, t: number): number {
  if (s.period === undefined) return t;
  const p0 = t % s.period;
  const p = p0 < 0 ? p0 + s.period : p0;
  /*
   * Б-868: остаток с плавающей точкой на втором и дальнейших циклах ложится ЧУТЬ НИЖЕ границы ступени
   * (7,4167 mod 7 = 0,41669999…96 < 0,4167): в момент пересменки ступень бралась прежняя, а «следующая пересменка»
   * выходила тем же моментом — событие смены планировало само себя вечно (движок вис). Остаток в пределах
   * 1e-9 периода под границей — это и есть граница. Точные остатки (часы при периоде 24/168) не трогаются.
   */
  const eps = 1e-9 * s.period;
  for (const st of stepsOf(s)) {
    if (st.until > p) {
      if (st.until - p <= eps) return st.until >= s.period ? 0 : st.until; // граница = конец периода → начало цикла
      break;
    }
  }
  return s.period - p <= eps ? 0 : p;
}

/**
 * Сколько приборов работает в момент `t`.
 *
 * Ступень действует ДО своего `until`. За последней ступенью (и до конца периода)
 * приборов НЕТ: «после 18:00 смены нет» — это ноль, а не «сколько было». Молчаливое
 * продление последней смены до бесконечности превратило бы ночь в рабочее время.
 */
export function serversAt(s: StaffingSchedule, t: number): number {
  if (s.closed !== undefined && isClosed(s.closed, t)) return 0;
  const x = phase(s, t);
  for (const st of stepsOf(s)) if (x < st.until) return st.servers;
  return 0;
}

/**
 * Момент следующей смены строго после `t` (или `Infinity`, если её не будет).
 * По нему симулятор заводит события пересменки — без RNG, поэтому детерминизм
 * существующих прогонов не сдвигается.
 */
export function nextChange(s: StaffingSchedule, t: number): number {
  const own = nextStep(s, t);
  // П2.3: края закрытых интервалов — тоже пересменки (без поля — прежнее значение до бита)
  return s.closed === undefined ? own : Math.min(own, nextClosedEdge(s.closed, t));
}

function nextStep(s: StaffingSchedule, t: number): number {
  const x = phase(s, t);
  const base = t - x;
  // Б-868: следующая пересменка — строго ПОЗЖЕ t (иначе событие смены планирует само себя в тот же миг)
  for (const st of stepsOf(s)) if (st.until > x && base + st.until > t) return base + st.until;
  if (s.period === undefined) return Infinity;
  const end = base + s.period; // конец периода = начало следующего цикла
  return end > t ? end : nextStep(s, end + 1e-9 * s.period);
}

/**
 * ∫c(t)dt на отрезке [a, b] — АНАЛИТИЧЕСКИ, суммой прямоугольников по ступеням.
 *
 * Это независимый маршрут к той же величине, что DES копит по событиям. Их
 * совпадение проверяется замком: если разойдутся, неверен ровно один, и знать
 * это надо до того, как ρ поедет на экран.
 */
export function capacityIntegral(s: StaffingSchedule, a: number, b: number): number {
  if (!(b > a)) return 0;
  let acc = 0;
  let t = a;
  // предохранитель от бесконечного цикла на вырожденном расписании: шагов не
  // больше, чем пересменок на отрезке, плюс запас
  const guard = 10_000_000;
  let iter = 0;
  while (t < b) {
    if (++iter > guard) throw new StaffingError('расписание смен: слишком много пересменок на окне наблюдения');
    const c = serversAt(s, t);
    const next = Math.min(nextChange(s, t), b);
    acc += c * (next - t);
    if (!(next > t)) break; // защита от зацикливания на нулевой длине
    t = next;
  }
  return acc;
}

/** Средняя мощность за отрезок — то самое «в среднем 2.6 человека в смене». */
export function meanServers(s: StaffingSchedule, a: number, b: number): number {
  return b > a ? capacityIntegral(s, a, b) / (b - a) : 0;
}
