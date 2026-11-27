/**
 * Д3 — внедрение и окупаемость вилкой. Цена внедрения — свойство ПЕРЕХОДА от «Как есть» к варианту, поэтому живёт
 * у варианта (не в сети): статьи «название · от · до», сумма — вилкой. Окупаемость — из разницы прибыли с базой
 * (интервал сравнения Д2, уже с поправкой на множественность) и вилки цены:
 *   лучший случай = мин. цена ÷ макс. выгода; худший = макс. цена ÷ мин. выгода.
 * Интервал выгоды накрывает ноль — худший случай «не окупается», а не число. Числа — только детерминированным кодом.
 */

import { timeUnit } from './system-headline.js';

export interface RolloutLine {
  label: string;
  lo: number;
  hi: number;
}

export interface Range { lo: number; hi: number }

/** Разбор строки ввода. Пустое «до» — точка (= «от»). Отказ — словами, без молчаливой подстановки. */
export function parseRolloutLine(label: string, loText: string, hiText: string): { line: RolloutLine } | { error: string } {
  const name = label.trim();
  if (name === '') return { error: 'назови статью (обучение, доработка CRM, найм…)' };
  // ревью Д3 (L3): только обычная запись суммы — «0x10», «1e9», «-0» молча числами не становятся
  const clean = (t: string): string => t.trim().replace(/\s/g, '').replace(',', '.');
  const num = (t: string): number => (/^\d+(\.\d+)?$/.test(clean(t)) ? Number(clean(t)) : NaN);
  if (loText.trim() === '') return { error: 'укажи сумму «от»' };
  if (clean(loText).startsWith('-') || clean(hiText).startsWith('-')) return { error: 'сумма ≥ 0' };
  const lo = num(loText);
  const hi = hiText.trim() === '' ? lo : num(hiText);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { error: 'сумма — число' };
  if (lo > hi) return { error: '«от» больше «до» — поменяй местами' };
  return { line: { label: name, lo, hi } };
}

/** Сумма статей вилкой; статей нет — null («цена не задана», а не ноль). */
export function rolloutTotal(lines: readonly RolloutLine[] | undefined): Range | null {
  if (lines === undefined || lines.length === 0) return null;
  return lines.reduce((a, l) => ({ lo: a.lo + l.lo, hi: a.hi + l.hi }), { lo: 0, hi: 0 });
}

export type Payback =
  | { kind: 'no-cost' }
  | { kind: 'unmeasured' }
  | { kind: 'never' }
  | { kind: 'uncertain'; best: number }
  | { kind: 'range'; best: number; worst: number };

/**
 * Окупаемость в единицах модельного времени.
 * @param gain разница прибыли варианта с базой ЗА ОКНО: интервал (у точной разницы — точка)
 * @param window длина окна, за которое посчитана разница
 */
export function paybackRange(cost: Range | null, gain: { lo: number; hi: number }, window: number): Payback {
  if (cost === null) return { kind: 'no-cost' };
  // выгода не измерена (сценарий не прогнан) — это «не измерено», а не «не окупается»
  if (!(window > 0) || !Number.isFinite(gain.lo) || !Number.isFinite(gain.hi)) return { kind: 'unmeasured' };
  const gHi = gain.hi / window;
  const gLo = gain.lo / window;
  if (!(gHi > 0)) return { kind: 'never' };
  const best = cost.lo / gHi;
  if (!(gLo > 0)) return { kind: 'uncertain', best };
  return { kind: 'range', best, worst: cost.hi / gLo };
}

// ревью Д3 (L2): мелкое не округляется в «0» — 0,03 нед. остаётся 0,03
const n = (x: number): string => x.toLocaleString('ru-RU', { maximumFractionDigits: x >= 10 ? 0 : x >= 1 ? 1 : 2 });

/** Срок словами: недели, если единица задана; иначе единицы модели — и это сказано. */
// ревью Д3 (L1): «нед.» — только при единице, которую знает весь продукт (timeUnit), иначе «ед. времени», как везде
const weeks = (u: number | undefined): u is number => u !== undefined && u > 0 && timeUnit(u).known;
const unitWord = (u: number | undefined): string => (weeks(u) ? 'нед.' : 'ед. времени');
const amount = (t: number, u: number | undefined): string => n(weeks(u) ? t / u : t);

export function durationText(t: number, unitsPerWeek: number | undefined): string {
  if (t === 0) return 'сразу';
  return `${amount(t, unitsPerWeek)} ${unitWord(unitsPerWeek)}`;
}

export function paybackText(p: Payback, unitsPerWeek: number | undefined, window: number): string {
  switch (p.kind) {
    case 'no-cost': return 'цена внедрения не задана';
    case 'unmeasured': return 'выгода не измерена';
    case 'never': return 'не окупается: вариант не прибыльнее «Как есть»';
    case 'uncertain':
      return `от ${durationText(p.best, unitsPerWeek)} — или не окупится: выгода может быть нулевой`;
    case 'range': {
      // единица — один раз в конце: «0,5 … 1 нед.»
      const span = p.best === p.worst
        ? durationText(p.best, unitsPerWeek)
        : `${p.best === 0 ? 'сразу' : amount(p.best, unitsPerWeek)} … ${durationText(p.worst, unitsPerWeek)}`;
      // дольше окна наблюдения — это продление наблюдённой выгоды, а не наблюдение
      const beyond = p.worst > window ? ' (дольше окна прогона — допущение, что выгода держится)' : '';
      return `${span}${beyond}`;
    }
  }
}

/**
 * Ячейка «окупаемость» строки сравнения. Ревью Д3:
 *  • H1 — база отчёта не «Как есть» (он не прогнан, базой стал первый исправный) — разница НЕ от «Как есть», а цена —
 *    за переход от него: делить одно на другое нельзя, причина словами;
 *  • M1 — разброс разности ровно ноль, а разница не точная — «шум не измерен», интервал-точка ложный: не измерено.
 */
export function paybackCell(
  row: { id: string; ciLo: number; ciHi: number },
  ctx: { baselineId: string; intendedBaseId: string | undefined; pair: { se: number; exact: boolean } | undefined },
  cost: Range | null,
  unitsPerWeek: number | undefined,
  window: number,
): string {
  if (row.id === ctx.baselineId) return '—';
  if (ctx.intendedBaseId !== undefined && ctx.baselineId !== ctx.intendedBaseId) {
    return 'не считается: «Как есть» не прогнан — разница не от него';
  }
  const noisyZero = ctx.pair !== undefined && ctx.pair.se === 0 && !ctx.pair.exact;
  const gain = noisyZero ? { lo: NaN, hi: NaN } : { lo: row.ciLo, hi: row.ciHi };
  return paybackText(paybackRange(cost, gain, window), unitsPerWeek, window);
}
