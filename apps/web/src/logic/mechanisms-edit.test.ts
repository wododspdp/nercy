/**
 * Pure functions of the editors: time windows, a person's schedule from rules, the summary.
 */
import { describe, it, expect } from 'vitest';
import { formatWindows, parseWindows, rulesToStaffing, staffingSummary } from './mechanisms-edit.js';
import { toHours } from './optimize.js';

describe('окна времени связи', () => {
  it('«22-6, 9-12» → [[22,6],[9,12]] и обратно; запятая-дробь; ошибки — с местом', () => {
    expect(parseWindows('22-6, 9-12', 24)).toEqual([[22, 6], [9, 12]]);
    expect(formatWindows([[22, 6], [9, 12]])).toBe('22-6, 9-12');
    expect(parseWindows('8.5-17', 24)).toEqual([[8.5, 17]]); // a comma separates windows — the fraction uses a dot
    expect(parseWindows('120-168', 168)).toEqual([[120, 168]]);
    expect(() => parseWindows('22-30', 24)).toThrow(/«22-30»: вне цикла 0–24/);
    expect(() => parseWindows('утро', 24)).toThrow(/нужно «с-до»/);
    expect(() => parseWindows('5-5', 24)).toThrow(/совпадают/);
    expect(() => parseWindows('24-0', 24)).toThrow(/пишите 0/);
    expect(() => parseWindows(' ', 24)).toThrow(/пусто/);
  });
});

describe('расписание человека из правил', () => {
  const cellAt = (st: ReturnType<typeof rulesToStaffing>, h: number) => toHours(st as never)[h]!;
  it('будни 9–18 на месте 0.8, 18–23 по звонку 30 мин, выходные — нет', () => {
    const st = rulesToStaffing([
      { days: 'weekdays', from: 9, to: 18, mode: 'present', presence: 0.8 },
      { days: 'weekdays', from: 18, to: 23, mode: 'onCall', response: 0.5 },
    ]);
    expect(cellAt(st, 1 * 24 + 10)).toEqual({ servers: 1, presence: 0.8 });   // Tuesday 10:00
    expect(cellAt(st, 1 * 24 + 20)).toEqual({ servers: 0, onCall: { kind: 'deterministic', mean: 0.5 } });
    expect(cellAt(st, 5 * 24 + 10)).toEqual({ servers: 0 });                  // Saturday
    expect(cellAt(st, 1 * 24 + 3)).toEqual({ servers: 0 });
  });
  it('ночь через полночь 23–9 и перекрытие (позднее правило главнее)', () => {
    const st = rulesToStaffing([
      { days: 'all', from: 23, to: 9, mode: 'present' },
      { days: 'all', from: 2, to: 4, mode: 'off' },
    ]);
    expect(cellAt(st, 23).servers).toBe(1);
    expect(cellAt(st, 24 + 5).servers).toBe(1);   // Tuesday 05:00 — the continuation of Monday night
    expect(cellAt(st, 24 + 3).servers).toBe(0);   // overridden by "no"
    expect(cellAt(st, 6 * 24 + 23).servers).toBe(1);
    expect(cellAt(st, 0 + 5).servers).toBe(1);     // Monday 05:00 — Sunday night across the end of the week
  });
  it('ошибки ввода — громко', () => {
    expect(() => rulesToStaffing([{ days: 'all', from: 9, to: 9, mode: 'present' }])).toThrow(/начало ≠ конец/);
    expect(() => rulesToStaffing([{ days: 'all', from: 9, to: 18, mode: 'present', presence: 1.5 }])).toThrow(/вероятность/);
    expect(() => rulesToStaffing([{ days: 'all', from: 9, to: 18, mode: 'onCall' }])).toThrow(/без отклика/);
    expect(() => rulesToStaffing([{ days: 'all', from: 9, to: 18, mode: 'off' }])).toThrow(/не работает и не дежурит/);
  });
  it('сводка словами: часы на месте, с учётом вероятности, по звонку, связность', () => {
    const staffing = rulesToStaffing([{ days: 'weekdays', from: 9, to: 18, mode: 'present', presence: 0.8 }, { days: 'weekdays', from: 18, to: 23, mode: 'onCall', response: 0.5 }]);
    expect(staffingSummary({ id: 'A', skills: {}, staffing, presenceBlock: 24 })).toBe('на месте 45 ч/нед (в среднем 36 ч с учётом вероятности) · по звонку 25 ч/нед · решение «вышел ли» — раз в 24 ч');
    expect(staffingSummary({ id: 'A', skills: {} })).toBe('круглосуточно на месте');
  });
});

describe('строки ввода', () => {
  it('смена: «будни 9-18 на месте 0.8», «все 18-23 по звонку 30» (минуты → часы), «выходные 0-24 нет»; туда и обратно', async () => {
    const { parseRuleLine, formatRuleLine } = await import('./mechanisms-edit.js');
    expect(parseRuleLine('будни 9-18 на месте 0.8')).toEqual({ days: 'weekdays', from: 9, to: 18, mode: 'present', presence: 0.8 });
    expect(parseRuleLine('Все 18-23 по звонку 30')).toEqual({ days: 'all', from: 18, to: 23, mode: 'onCall', response: 0.5 });
    expect(parseRuleLine('выходные 0-24 нет')).toEqual({ days: 'weekend', from: 0, to: 24, mode: 'off' });
    expect(formatRuleLine(parseRuleLine('все 18-23 по звонку 30'))).toBe('все 18-23 по звонку 30');
    expect(() => parseRuleLine('иногда утром')).toThrow(/нужно: «будни 9-18/);
    expect(() => parseRuleLine('все 18-23 по звонку')).toThrow(/через сколько минут/);
  });
  it('цель калибровки «S.wq = 1 ± 0.1 (журнал)»; цены «без акта = 40»', async () => {
    const { parseTargetLine, parseKeyValueLines } = await import('./mechanisms-edit.js');
    expect(parseTargetLine('SENIOR.wq = 10 ± 2 (журнал, n = 15)')).toEqual({ metric: 'SENIOR.wq', target: 10, tol: 2, source: 'журнал, n = 15' });
    expect(parseTargetLine('leadP95=9,5')).toEqual({ metric: 'leadP95', target: 9.5 });
    expect(() => parseTargetLine('p95 около 9')).toThrow(/показатель = число/);
    expect(parseKeyValueLines('без акта = 40\n\nпоздний разбор = 12,5')).toEqual({ 'без акта': 40, 'поздний разбор': 12.5 });
    expect(() => parseKeyValueLines('без акта сорок')).toThrow(/название = число/);
  });
});

describe('ревью П3: правки из окна', () => {
  it('число из поля: пусто → снять; «0,8» → 0.8; мусор — громкая ошибка, не тихий ноль', async () => {
    const { numIn } = await import('./mechanisms-edit.js');
    expect(numIn('', 'x')).toBeUndefined();
    expect(numIn(' 0,8 ', 'x')).toBe(0.8);
    for (const bad of ['abc', '50%', '0x10', '1e2']) expect(() => numIn(bad, 'доля A')).toThrow(/доля A: «.+» — нужно число/);
  });

  it('окна: десятичная запятая «9,5-12» — одно окно; «22-6,9-12» без пробела — два', () => {
    expect(parseWindows('9,5-12', 24)).toEqual([[9.5, 12]]);
    expect(parseWindows('22-6,9-12', 24)).toEqual([[22, 6], [9, 12]]);
    expect(parseWindows('22-6; 9,5-12', 24)).toEqual([[22, 6], [9.5, 12]]);
  });

  it('смены: дробные часы — ошибка (а не тихое округление); доля «0,8» с запятой', async () => {
    const { parseRuleLine } = await import('./mechanisms-edit.js');
    expect(() => rulesToStaffing([parseRuleLine('все 9.5-18 на месте')])).toThrow(/целым часам/);
    expect(() => rulesToStaffing([parseRuleLine('все 9-17.5 на месте')])).toThrow(/целым часам/);
    expect(parseRuleLine('будни 9-18 на месте 0,8').presence).toBe(0.8);
  });

  it('цены: пустое поле СНИМАЕТ значение, соседние поля живы; blur без правки — null; пустые цены → undefined', async () => {
    const { editCosts } = await import('./mechanisms-edit.js');
    const c = { currency: '₾', waitPerHour: { '*': 10, R: 5 }, perLost: 50, perTag: { x: 5 } };
    expect(editCosts(c, 'perTag', '')).toEqual({ currency: '₾', waitPerHour: { '*': 10, R: 5 }, perLost: 50 });
    expect(editCosts(c, 'wait', '')).toEqual({ currency: '₾', waitPerHour: { R: 5 }, perLost: 50, perTag: { x: 5 } });
    expect(editCosts({ waitPerHour: { '*': 10 } }, 'wait', '')).toBeUndefined();
    expect(editCosts(c, 'lost', '')).toEqual({ currency: '₾', waitPerHour: { '*': 10, R: 5 }, perTag: { x: 5 } });
    expect(editCosts(c, 'currency', '')).toEqual({ waitPerHour: { '*': 10, R: 5 }, perLost: 50, perTag: { x: 5 } });
    expect(editCosts(c, 'wait', '20')).toEqual({ ...c, waitPerHour: { '*': 20, R: 5 } });
    expect(editCosts(c, 'perTag', 'x = 5')).toBeNull();
    expect(editCosts(c, 'wait', '10')).toBeNull();
    expect(editCosts(undefined, 'currency', '')).toBeNull();
    expect(editCosts(undefined, 'lost', '')).toBeNull();
    expect(() => editCosts(c, 'wait', 'abc')).toThrow(/цена часа ожидания/);
  });

  it('смены строками заменяют расписание; связность без вероятности — снимается и сказано; выбор связности без вероятности — ошибка', async () => {
    const { applyShiftText, blockChoiceError } = await import('./mechanisms-edit.js');
    const a = { id: 'A', skills: { S: 1 }, presenceBlock: 24, staffing: rulesToStaffing([{ days: 'all', from: 0, to: 24, mode: 'present', presence: 0.8 }]) };
    expect(applyShiftText(a, '  \n ')).toBeNull();
    const r = applyShiftText(a, 'будни 9-18 на месте');
    expect(r!.dropBlock).toBe(true);
    expect(r!.note).toMatch(/связность снята/);
    const r2 = applyShiftText(a, 'будни 9-18 на месте 0.8');
    expect(r2!.dropBlock).toBe(false);
    expect(r2!.note).toBeUndefined();
    expect(applyShiftText({ id: 'B', skills: {} }, 'будни 9-18 на месте')!.dropBlock).toBe(false);
    expect(blockChoiceError({ id: 'B', skills: {} }, 24)).toMatch(/только при вероятности/);
    expect(blockChoiceError({ id: 'B', skills: {} }, undefined)).toBeUndefined();
    expect(blockChoiceError(a, 24)).toBeUndefined();
  });
});

describe('ревью-2 П3', () => {
  it('минус в числе — ошибка (цена/бюджет < 0 портили деньги и терялись при загрузке)', async () => {
    const { numIn } = await import('./mechanisms-edit.js');
    expect(() => numIn('-50', 'цена потери')).toThrow(/цена потери: «-50» — нужно число ≥ 0/);
    expect(numIn('0', 'x')).toBe(0);
  });

  it('окна: «9-12,13» — громкая ошибка, а не окно до 12.13; одна цифра дроби через запятую — дробь', () => {
    expect(() => parseWindows('9-12,13', 24)).toThrow(/«13»/);
    expect(parseWindows('9-12,5', 24)).toEqual([[9, 12.5]]);
    expect(parseWindows('1,5-2,5', 24)).toEqual([[1.5, 2.5]]);
    expect(parseWindows('9-12.25', 24)).toEqual([[9, 12.25]]);
  });

  it('смена цикла: сутки → неделя повторяет окно каждый день (тот же смысл, 56 ч), неделя → сутки — ошибка', async () => {
    const { changePeriod } = await import('./mechanisms-edit.js');
    const w = changePeriod([[22, 6]], 24, 168);
    expect(w).toHaveLength(7);
    expect(w[0]).toEqual([22, 30]);
    expect(w[6]).toEqual([166, 6]);
    const hours = (ws: Array<[number, number]>, p: number) => ws.reduce((s, [a, b]) => s + (b > a ? b - a : b + p - a), 0);
    expect(hours(w, 168)).toBe(56);
    expect(changePeriod([[9, 12]], 24, 168)[3]).toEqual([81, 84]);
    expect(changePeriod([[9, 24]], 24, 168)[6]).toEqual([153, 0]);
    expect(changePeriod([[9, 12]], 24, 24)).toEqual([[9, 12]]);
    expect(() => changePeriod([[100, 120]], 168, 24)).toThrow(/разные по дням/);
    // the way back after one's own conversion is open — there and back gives the original windows
    for (const ws of [[[22, 6]], [[9, 12], [13, 18]], [[9, 24]], [[0, 24]], [[0, 6], [22, 24]]] as Array<Array<[number, number]>>) {
      expect(changePeriod(changePeriod(ws, 24, 168), 168, 24)).toEqual(ws);
    }
    const wk = changePeriod([[9, 12]], 24, 168);
    expect(() => changePeriod(wk.slice(0, 6), 168, 24)).toThrow(/разные по дням/); // without Sunday — not "every day"
    expect(() => changePeriod([[1, 2]], 12, 168)).toThrow(/цикла 12 ч нельзя перевести в цикл 168 ч/);
  });

  it('sameWhen: одинаковые окна — без патча; «нет окон» = undefined', async () => {
    const { sameWhen } = await import('./mechanisms-edit.js');
    expect(sameWhen({ period: 24, windows: [[9, 12]] }, { period: 24, windows: [[9, 12]] })).toBe(true);
    expect(sameWhen({ period: 168, windows: [[9, 12]] }, { period: 24, windows: [[9, 12]] })).toBe(false);
    expect(sameWhen(undefined, undefined)).toBe(true);
  });
});
