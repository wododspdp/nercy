/**
 * П3 — чистые функции редакторов механизмов в окне «Схема» (без React, стерегутся тестами):
 *  - окна времени связи: текст «22-6, 9-12» ⇄ [[22, 6], [9, 12]] (цикл сутки или неделя);
 *  - расписание человека из правил «будни 9–18 на месте с вероятностью 0,8; 18–23 по звонку 30 мин» ⇄ 168 ячеек;
 *  - сводка расписания словами (сколько часов на месте, по звонку, связность).
 * Ошибка ввода — громко, с местом (а не тихий ноль): «22-30» — вне цикла, «a-b» — не время.
 */
import type { SandboxNet, SandboxResource } from './sandbox.js';
import { toHours, fromHours } from './optimize.js';

// ревью-2 П3: десятичная запятая — только ОДНА цифра дроби («9,5-12»); «9-12,13» — не 12.13, а два куска (второй — ошибка)
const WIN = /^(\d+(?:\.\d+|,\d(?!\d))?)\s*[-–—]\s*(\d+(?:\.\d+|,\d(?!\d))?)$/;

/** «22-6, 9-12» → окна внутри цикла `period` (сутки — часы дня, неделя — часы недели 0–168 с понедельника); «22-6» — через конец цикла. */
export function parseWindows(text: string, period: number): Array<[number, number]> {
  // ревью П3: «9,5-12» — десятичная запятая, а не два окна. Делим по «;» и «, »; кусок, который не окно, дробим по «,» («22-6,9-12»)
  const parts = text.split(/\s*;\s*|,\s+/).map((x) => x.trim()).filter((x) => x !== '')
    .flatMap((p) => (WIN.test(p) ? [p] : p.split(',').map((x) => x.trim()).filter((x) => x !== '')));
  if (parts.length === 0) throw new Error('окон нет — пусто');
  const out: Array<[number, number]> = [];
  for (const p of parts) {
    const m = WIN.exec(p);
    if (m === null) throw new Error(`«${p}» — нужно «с-до» часами, например «22-6»`);
    const a = Number(m[1]!.replace(',', '.')); const b = Number(m[2]!.replace(',', '.'));
    if (a === b) throw new Error(`«${p}»: начало и конец совпадают`);
    if (a > period || b > period) throw new Error(`«${p}»: вне цикла 0–${period}`);
    if (a === period) throw new Error(`«${p}»: начало окна = конец цикла — пишите 0`);
    out.push([a, b]);
  }
  return out;
}

export const formatWindows = (w: Array<[number, number]>): string => w.map(([a, b]) => `${a}-${b}`).join(', ');

export type DayKind = 'all' | 'weekdays' | 'weekend';
export interface ShiftRule {
  days: DayKind;
  from: number;
  to: number;
  mode: 'present' | 'onCall' | 'off';
  /** вероятность «на месте» (present), (0; 1] */
  presence?: number;
  /** отклик «по звонку», ч */
  response?: number;
}

const dayIn = (d: number, k: DayKind) => k === 'all' || (k === 'weekdays' ? d < 5 : d >= 5);

/** Правила (по порядку, позднее перекрывает раннее) → недельное расписание человека. */
export function rulesToStaffing(rules: readonly ShiftRule[]): NonNullable<SandboxResource['staffing']> {
  const cells: Array<{ servers: number; presence?: number; onCall?: { kind: 'deterministic'; mean: number } }> = Array.from({ length: 168 }, () => ({ servers: 0 }));
  for (const [i, r] of rules.entries()) {
    if (!(r.from >= 0 && r.from <= 24 && r.to >= 0 && r.to <= 24 && r.from !== r.to)) throw new Error(`правило ${i + 1}: часы ${r.from}–${r.to} — нужно 0–24, начало ≠ конец`);
    // ревью П3: расписание — по целым часам; «9.5-18» раньше молча становилось 9–18 (лишние полчаса в день)
    if (!Number.isInteger(r.from) || !Number.isInteger(r.to)) throw new Error(`правило ${i + 1}: часы ${r.from}–${r.to} — расписание по целым часам (например 9-18)`);
    if (r.mode === 'present' && r.presence !== undefined && !(r.presence > 0 && r.presence <= 1)) throw new Error(`правило ${i + 1}: вероятность «на месте» ${r.presence} — нужна доля в (0; 1]`);
    if (r.mode === 'onCall' && !(r.response !== undefined && r.response >= 0)) throw new Error(`правило ${i + 1}: «по звонку» без отклика — укажите, через сколько часов человек на месте`);
    for (let d = 0; d < 7; d++) {
      if (!dayIn(d, r.days)) continue;
      const hours = r.from < r.to ? range(r.from, r.to) : [...range(r.from, 24), ...range(0, r.to).map((h) => h + 24)];
      for (const h of hours) {
        const idx = (d * 24 + h) % 168;
        cells[idx] = r.mode === 'off' ? { servers: 0 }
          : r.mode === 'present' ? { servers: 1, ...(r.presence !== undefined && r.presence < 1 ? { presence: r.presence } : {}) }
            : { servers: 0, onCall: { kind: 'deterministic', mean: r.response! } };
      }
    }
  }
  if (!cells.some((c) => c.servers > 0 || c.onCall !== undefined)) throw new Error('по правилам человек не работает и не дежурит ни одного часа недели');
  return fromHours(cells) as NonNullable<SandboxResource['staffing']>;
}
const range = (a: number, b: number) => Array.from({ length: Math.max(0, Math.ceil(b) - Math.floor(a)) }, (_, k) => Math.floor(a) + k);

/** Сводка расписания словами — для карточки человека. */
export function staffingSummary(r: SandboxResource): string {
  if (r.staffing === undefined) return 'круглосуточно на месте';
  let cells;
  try { cells = toHours(r.staffing as never); } catch { return `расписание с циклом ${r.staffing.period} ч`; }
  const on = cells.filter((c) => c.servers > 0);
  const expected = on.reduce((a, c) => a + (c.presence ?? 1), 0);
  const call = cells.filter((c) => c.onCall !== undefined).length;
  const parts = [`на месте ${on.length} ч/нед${on.some((c) => c.presence !== undefined) ? ` (в среднем ${Math.round(expected)} ч с учётом вероятности)` : ''}`];
  if (call > 0) parts.push(`по звонку ${call} ч/нед`);
  if (r.presenceBlock !== undefined) parts.push(`решение «вышел ли» — раз в ${r.presenceBlock} ч`);
  return parts.join(' · ');
}

/* ── строки ввода для фаундера: «будни 9-18 на месте 0.8», «S.wq = 1 ± 0.1», «без акта = 40» ── */

const DAYS: Record<string, DayKind> = { 'все': 'all', 'ежедневно': 'all', 'будни': 'weekdays', 'выходные': 'weekend' };

/** «будни 9-18 на месте 0.8» | «все 18-23 по звонку 30» (мин) | «выходные 0-24 нет» → правило смены. */
export function parseRuleLine(line: string): ShiftRule {
  const t = line.trim().toLowerCase().replace(/\s+/g, ' ');
  // ревью П3: десятичная запятая («0,8») — как в остальных полях
  const m = /^(все|ежедневно|будни|выходные) (\d+(?:[.,]\d+)?)\s*[-–]\s*(\d+(?:[.,]\d+)?) (на месте|по звонку|нет)(?: (\d+(?:[.,]\d+)?))?$/.exec(t);
  if (m === null) throw new Error(`«${line.trim()}» — нужно: «будни 9-18 на месте [доля]», «все 18-23 по звонку <минут>» или «выходные 0-24 нет»`);
  const [, d, a, b, mode, x] = m;
  const n = (s: string) => Number(s.replace(',', '.'));
  const base = { days: DAYS[d!]!, from: n(a!), to: n(b!) };
  if (mode === 'на месте') return { ...base, mode: 'present', ...(x !== undefined ? { presence: n(x) } : {}) };
  if (mode === 'по звонку') {
    if (x === undefined) throw new Error(`«${line.trim()}»: по звонку — через сколько минут человек на месте?`);
    return { ...base, mode: 'onCall', response: n(x) / 60 };
  }
  return { ...base, mode: 'off' };
}

export function formatRuleLine(r: ShiftRule): string {
  const d = r.days === 'all' ? 'все' : r.days === 'weekdays' ? 'будни' : 'выходные';
  const tail = r.mode === 'present' ? `на месте${r.presence !== undefined ? ` ${r.presence}` : ''}` : r.mode === 'onCall' ? `по звонку ${Math.round((r.response ?? 0) * 60)}` : 'нет';
  return `${d} ${r.from}-${r.to} ${tail}`;
}

/** «S.wq = 1 ± 0.1 (журнал)» → цель калибровки; допуск и источник необязательны. */
export function parseTargetLine(line: string): { metric: string; target: number; tol?: number; source?: string } {
  const m = /^\s*([^\s=]+)\s*=\s*(-?\d+(?:[.,]\d+)?)\s*(?:±\s*(\d+(?:[.,]\d+)?))?\s*(?:\((.+)\))?\s*$/.exec(line);
  if (m === null) throw new Error(`«${line.trim()}» — нужно «показатель = число [± допуск] [(источник)]», например «S.wq = 1 ± 0.1»`);
  const num = (x: string) => Number(x.replace(',', '.'));
  return { metric: m[1]!, target: num(m[2]!), ...(m[3] !== undefined ? { tol: num(m[3]) } : {}), ...(m[4] !== undefined ? { source: m[4].trim() } : {}) };
}

/** Строки «ключ = число» → объект; пустые строки пропускаются, кривые — ошибка с местом. */
export function parseKeyValueLines(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    const m = /^(.+?)\s*=\s*(\d+(?:[.,]\d+)?)$/.exec(line);
    if (m === null) throw new Error(`«${line}» — нужно «название = число»`);
    out[m[1]!.trim()] = Number(m[2]!.replace(',', '.'));
  }
  return out;
}

/* ── правки из окна (ревью П3): чистые функции, которые зовут обработчики полей ── */

/** Число из поля: пусто → undefined («снять»); мусор («abc», «50%», «0x10», «1e2») — громкая ошибка, не тихий ноль. */
export function numIn(s: string, what: string): number | undefined {
  const t = s.trim();
  if (t === '') return undefined;
  // ревью-2 П3: минус не принимаем — отрицательная цена/бюджет молча портили деньги и терялись при загрузке
  if (!/^\d+(?:[.,]\d+)?$/.test(t)) throw new Error(`${what}: «${t}» — нужно число ≥ 0, например 0.8`);
  return Number(t.replace(',', '.'));
}

type Costs = NonNullable<SandboxNet['costs']>;
export type CostField = 'currency' | 'wait' | 'lost' | 'perTag' | 'unit';

/** UX-аудит 06.11: единица модельного времени словом → единиц в неделе (`costs.unitsPerWeek`). */
export const UNIT_PER_WEEK: Readonly<Record<string, number>> = { мин: 10080, ч: 168, дн: 7 };

/**
 * Правка одного поля цен. Возвращает `null` — правки нет (поле не менялось: blur без ввода не трогает сеть
 * и не сбрасывает прогон); `undefined` — цен не осталось (снять costs); иначе — новые цены.
 * Пустое поле СНИМАЕТ значение (раньше старое оставалось под пустым полем и продолжало считаться).
 */
export function editCosts(c: Costs | undefined, field: CostField, raw: string): Costs | undefined | null {
  const cur: Costs = c ?? {};
  let next: Costs;
  if (field === 'currency') {
    const t = raw.trim();
    if (t === (cur.currency ?? '')) return null;
    const { currency: _c, ...rest } = cur;
    next = t === '' ? rest : { ...rest, currency: t };
  } else if (field === 'wait') {
    const v = numIn(raw, 'цена часа ожидания');
    if (v === cur.waitPerHour?.['*']) return null;
    const { '*': _s, ...others } = cur.waitPerHour ?? {};
    const wph = v !== undefined ? { ...others, '*': v } : others;
    const { waitPerHour: _w, ...rest } = cur;
    next = Object.keys(wph).length > 0 ? { ...rest, waitPerHour: wph } : rest;
  } else if (field === 'lost') {
    const v = numIn(raw, 'цена потери');
    if (v === cur.perLost) return null;
    const { perLost: _p, ...rest } = cur;
    next = v !== undefined ? { ...rest, perLost: v } : rest;
  } else if (field === 'unit') {
    const t = raw.trim();
    if (t !== '' && UNIT_PER_WEEK[t] === undefined) throw new Error(`единица времени «${t}» — нужна мин, ч или дн`);
    const v = t === '' ? undefined : UNIT_PER_WEEK[t];
    if (v === cur.unitsPerWeek) return null;
    const { unitsPerWeek: _u, ...rest } = cur;
    next = v !== undefined ? { ...rest, unitsPerWeek: v } : rest;
  } else {
    const m = parseKeyValueLines(raw);
    if (JSON.stringify(m) === JSON.stringify(cur.perTag ?? {})) return null;
    const { perTag: _t, ...rest } = cur;
    next = Object.keys(m).length > 0 ? { ...rest, perTag: m } : rest;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

/** Есть ли в расписании часы с вероятностью «на месте» (только тогда связность что-то значит). */
export const hasPresence = (st: SandboxResource['staffing']): boolean =>
  st !== undefined && st.steps.some((s) => (s as { presence?: number }).presence !== undefined);

/**
 * Строки смен → новое расписание человека (ЗАМЕНЯЕТ текущее). Пустой текст — `null` (правки нет).
 * Если у человека была связность, а в новом расписании нет вероятности «на месте» — связность снимается
 * (ядро такую сеть отвергает: «поле ничего не значило бы»), и об этом говорится.
 */
export function applyShiftText(person: SandboxResource, text: string): { staffing: NonNullable<SandboxResource['staffing']>; dropBlock: boolean; note?: string } | null {
  const lines = text.split('\n').map((x) => x.trim()).filter((x) => x !== '');
  if (lines.length === 0) return null;
  const staffing = rulesToStaffing(lines.map(parseRuleLine));
  const dropBlock = person.presenceBlock !== undefined && !hasPresence(staffing);
  return { staffing, dropBlock, ...(dropBlock ? { note: `${person.id}: в новом расписании нет вероятности «на месте» — связность снята` } : {}) };
}

/** Выбор связности: ошибка словами, если в расписании нет вероятности «на месте». */
export function blockChoiceError(person: SandboxResource, block: number | undefined): string | undefined {
  if (block === undefined || hasPresence(person.staffing)) return undefined;
  return `${person.id}: связность имеет смысл только при вероятности «на месте» < 1 — задайте её в сменах, например «будни 9-18 на месте 0.8»`;
}

/**
 * Смена цикла окон связи (ревью-2 П3: раньше окна только перепроверялись, и «22-6» в сутках становилось
 * одним окном недели «пн 22:00 → через конец недели», ≈152 ч вместо 56). Сутки → неделя: окно повторяется
 * каждый день (смысл тот же). Неделя → сутки — только если неделя есть ровно «каждый день одно и то же»
 * (ревью-3 П3: иначе обратный путь после своего же перевода был закрыт); иначе — громкая ошибка.
 */
export function changePeriod(windows: ReadonlyArray<readonly [number, number]>, from: number, to: number): Array<[number, number]> {
  if (from === to) return windows.map(([a, b]) => [a, b]);
  if (from === 24 && to === 168) return daily(windows);
  if (from === 168 && to === 24) {
    const day: Array<[number, number]> = windows.filter(([a]) => a < 24).map(([a, b]) => [a, b > 24 ? b - 24 : b]);
    const key = (w: ReadonlyArray<readonly [number, number]>) => JSON.stringify([...w].map(([a, b]) => [a, b]).sort((x, y) => x[0] - y[0] || x[1] - y[1]));
    if (day.length > 0 && key(daily(day)) === key(windows)) return day;
    throw new Error('окна недели разные по дням — в сутки без потери смысла не перевести; очистите окна и задайте заново');
  }
  throw new Error(`окна цикла ${from} ч нельзя перевести в цикл ${to} ч без потери смысла — очистите окна и задайте заново`);
}

/** суточные окна → те же окна каждый день недели */
function daily(windows: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let d = 0; d < 7; d++) for (const [a, b] of windows) out.push([a + 24 * d, (b + 24 * d + (b < a ? 24 : 0)) % 168]);
  return out;
}

/** Одинаковы ли окна (blur без правки не должен патчить сеть и сбрасывать прогон). */
export const sameWhen = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
