/**
 * Retelling: numbers come only from the JSON output, intervals are not lost; numbers in the text are checked deterministically.
 * The input is real command output (docs/cases/autoservice/out/*.json — written by `run-all.sh` through the CLI, locked by
 * `cases-universality.test.ts`), not a made-up envelope.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRetell, checkRetellText, renderPlaceholders, fallbackSummary } from './ask-retell.js';
import { extractNumbers, writtenMatches, intervalOf, leafAt, fmtNumber, getPath, boundPartner } from './ask-numbers.js';
import { cleanText } from './ask-plan.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const OUT = (f: string): unknown => JSON.parse(readFileSync(join(ROOT, 'docs/cases/autoservice/out', f), 'utf-8')) as unknown;
const cmp = OUT('compare.json') as { result: { rows: Array<{ diff: number; ciLo: number; ciHi: number; relDiff: number; mean: number }> } };
const outputs = new Map<number, unknown>([[1, OUT('explain.json')], [2, cmp]]);
const row2 = cmp.result.rows[2]!; // the late_shift variant

describe('U3-П10: числа в тексте', () => {
  it('диапазон, дробь с запятой, тысячи, проценты, знак; цифры идентификатора — не число', () => {
    const n = extractNumbers('Механик 3 работает 12–21, mech3 и L005 — нет; −4,64 … 0,48; 1 200 машин; 17 %; дата 12.11.2026');
    expect(n.map((x) => x.value)).toEqual([3, 12, 21, -4.64, 0.48, 1200, 17, 12, 11, 2026]);
    expect(n.find((x) => x.value === 17)!.pct).toBe(true);
    expect(n.find((x) => x.value === 21)!.signed).toBe(false);
  });
  it('совпадение по округлению, знак буквально, % ↔ доля', () => {
    expect(writtenMatches({ value: 2.08, decimals: 2, signed: false, pct: false }, row2.diff)).toBe(false); // without the minus sign it is not −2.08
    expect(writtenMatches({ value: -2.08, decimals: 2, signed: true, pct: false }, row2.diff)).toBe(true);
    expect(writtenMatches({ value: 2.08, decimals: 2, signed: true, pct: false }, row2.diff)).toBe(false); // an explicit "+" against −2.08
    expect(writtenMatches({ value: -2.1, decimals: 1, signed: true, pct: false }, row2.diff)).toBe(true);
    expect(writtenMatches({ value: 2.09, decimals: 2, signed: false, pct: false }, row2.diff)).toBe(false);
    expect(writtenMatches({ value: -3.4, decimals: 1, signed: true, pct: true }, row2.relDiff)).toBe(true);
  });
  it('интервал рядом с числом в выводе: diff ↔ ciLo/ciHi; граница знает пару', () => {
    const leaf = leafAt(cmp, 'result.rows[2].diff')!;
    expect(intervalOf(leaf)).toEqual({ lo: row2.ciLo, hi: row2.ciHi });
    expect(intervalOf(leafAt(cmp, 'result.rows[2].mean')!)).toBeNull();
    expect(boundPartner(leafAt(cmp, 'result.rows[2].ciLo')!)).toBe(row2.ciHi);
    const ex = OUT('explain.json') as { result: { departments: { people: Array<{ utilization: number; utilizationCi: { lo: number; hi: number } }> } } };
    const p0 = ex.result.departments.people[0]!;
    expect(intervalOf(leafAt(ex, 'result.departments.people[0].utilization')!)).toEqual({ lo: p0.utilizationCi.lo, hi: p0.utilizationCi.hi });
  });
  it('формат: запятая, «−», ≈ 3 значащие', () => {
    expect([fmtNumber(-2.0824551), fmtNumber(61.988), fmtNumber(0.04496), fmtNumber(2727.6), fmtNumber(0)]).toEqual(['−2,08', '62,0', '0,0450', '2728', '0']);
  });
  it('путь: только синтаксис a.b[2].c, без прототипа', () => {
    expect(getPath(cmp, 'result.rows[2].diff')).toBe(row2.diff);
    expect(getPath(cmp, 'result.__proto__')).toBeUndefined();
    expect(getPath(cmp, 'result.rows[2].diff; drop')).toBeUndefined();
  });
});

describe('U3-П10: пересказ — проверка', () => {
  it('ссылка {{s2:…diff}} → число + интервал подставлены кодом, пересказ принят', () => {
    const r = checkRetell(JSON.stringify({ text: 'Вечерняя смена: p95 меняется на {{s2:result.rows[2].diff}} ч — неразличимо.' }), outputs);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.text).toBe(`Вечерняя смена: p95 меняется на ${fmtNumber(row2.diff)} (интервал ${fmtNumber(row2.ciLo)} … ${fmtNumber(row2.ciHi)}) ч — неразличимо.`);
  });
  it('АТАКА: число без интервала, который у него есть в выводе — отклонено («интервал потерян»)', () => {
    const p = checkRetellText('Вечерняя смена меняет p95 на −2,08 ч.', outputs); // "p95" is a percentile name, not a number
    expect(p.length).toBe(1);
    expect(p[0]).toMatch(/«−2,08».*интервал потерян/);
  });
  it('то же число с интервалом, написанное прямо — принято', () => {
    expect(checkRetellText('p95 меняется на −2,08 ч (от −4,64 до 0,48).', outputs)).toEqual([]);
  });
  it('АТАКА: выдуманное число — отклонено', () => {
    const r = checkRetell('{"text":"Экономия составит 37,4 ч в неделю."}', outputs);
    expect(r.ok).toBe(false);
    expect(r.problems[0]).toMatch(/«37,4» — его нет в выводе/);
  });
  it('АТАКА: посчитанное LLM (сумма двух разниц 1,02 + 2,08 = 3,10) — отклонено', () => {
    const sum = Math.abs(cmp.result.rows[1]!.diff + row2.diff);
    expect(fmtNumber(sum)).toBe('3,10');
    expect(checkRetellText('Обе меры вместе дадут 3,10 ч.', outputs).join()).toMatch(/«3,10» — его нет/);
  });
  it('АТАКА: граница интервала без пары («не хуже −4,64») — отклонено', () => {
    expect(checkRetellText('В худшем случае −4,64 ч.', outputs).join()).toMatch(/без пары/);
  });
  it('АТАКА: ссылка на несуществующий путь / не на число — отклонено', () => {
    expect(checkRetell('{"text":"Разница {{s2:result.rows[9].diff}} ч"}', outputs).problems[0]).toMatch(/числа нет/);
    expect(checkRetell('{"text":"Метрика {{s2:result.metric}}"}', outputs).problems[0]).toMatch(/числа нет/);
    expect(checkRetell('{"text":"Разница {{s7:result.rows[2].diff}}"}', outputs).ok).toBe(false);
  });
  it('доля как процент (relDiff → «3 %»), число из готового текста вывода («4,3 ч» в explain) — приняты', () => {
    expect(checkRetellText('Относительно базы — около −3 %.', outputs)).toEqual([]);
    expect(checkRetellText('Дольше всего ждут ремонта — 4,3 ч.', outputs)).toEqual([]);
  });
  it('пустой пересказ — отклонён; сводка кодом — с интервалами', () => {
    expect(checkRetell('  ', outputs).ok).toBe(false);
    const fb = fallbackSummary([{ n: 1, cmd: 'explain' }, { n: 2, cmd: 'compare' }], outputs);
    expect(fb).toContain(`разница ${fmtNumber(row2.diff)} (интервал ${fmtNumber(row2.ciLo)} … ${fmtNumber(row2.ciHi)})`);
    expect(fb).toMatch(/Затор: «Ремонт на подъёмнике»/);
    expect(checkRetellText(fb, outputs)).toEqual([]); // the code-generated summary passes the same check itself
  });
  it('АТАКА (ревью): знак переворачивается — «выросло на 2,08» при разнице −2,08 — отклонено', () => {
    expect(checkRetellText('Время выросло на 2,08 ч (от 4,64 до 0,48).', outputs).length).toBeGreaterThan(0);
  });
  it('АТАКА (ревью): число словом / не-ASCII цифрой / слитое с латиницей — отклонено', () => {
    expect(checkRetellText('Очередь сократится вдвое.', outputs).join()).toMatch(/«вдвое» — число словом/);
    expect(checkRetellText('Ждать на треть меньше.', outputs).join()).toMatch(/«треть»/);
    expect(checkRetellText('Экономия ３０ минут.', outputs).join()).toMatch(/не-ASCII/);
    expect(checkRetellText('Очередь вырастет в 37x.', outputs).join()).toMatch(/«37» — его нет/);
    expect(checkRetellText('Третий курьер не нужен.', outputs)).toEqual([]); // an ordinal is not a number
  });
  it('АТАКА (ревью): число из строки вывода не отменяет интервал числа-листа', () => {
    // "2,08" is not in the compare rows, but the rule is general: an output string does not vouch for a number whose leaf has an interval
    const fake = new Map<number, unknown>([[1, { result: { diff: -2.08, ciLo: -3.1, ciHi: -1.0, headline: 'сократится на −2,08 ч (−3,1…−1,0)' } }]]);
    expect(checkRetellText('Сократится на −2,08 ч.', fake).join()).toMatch(/интервал потерян/);
    expect(checkRetellText('Сократится на −2,08 ч (−3,1 … −1,0).', fake)).toEqual([]);
  });
  it('АТАКА (ревью HIGH-1): «2» при diff 2,08 [1,0…3,1] — простой лист 1,96 округлённо не спасает; точный простой 2 — спасает', () => {
    const m = new Map<number, unknown>([[1, { result: { diff: 2.08, ciLo: 1.0, ciHi: 3.1, other: 1.96 } }]]);
    expect(checkRetellText('Сократится примерно на 2 ч.', m).join()).toMatch(/интервал потерян/);
    const m2 = new Map<number, unknown>([[1, { result: { diff: 2.08, ciLo: 1.0, ciHi: 3.1, servers: 2 } }]]);
    expect(checkRetellText('Мастеров 2.', m2)).toEqual([]);
  });
  it('meta конверта (версии, R, сид) — не источник чисел; ссылка на meta — отказ', () => {
    const m = new Map<number, unknown>([[1, { meta: { engine: '0.13.2', replications: 77 }, result: { x: 1.5 } }]]);
    expect(checkRetellText('Повторов 77.', m).join()).toMatch(/«77» — его нет/);
    expect(checkRetell('{"text":"R = {{s1:meta.replications}}"}', m).ok).toBe(false);
  });
  it('стандартная ошибка подписывается как ст. ошибка, не как интервал', () => {
    const m = new Map<number, unknown>([[1, { result: { elasticity: 0.4, elasticitySe: 0.1, hitRate: 0.7, hitCi: { lo: 0.5, hi: 0.85 } } }]]);
    expect(checkRetell('{"text":"Эластичность {{s1:result.elasticity}}"}', m).text).toBe('Эластичность 0,400 ± 0,100 (ст. ошибка)');
    expect(checkRetell('{"text":"Попадание {{s1:result.hitRate}}"}', m).text).toBe('Попадание 0,700 (интервал 0,500 … 0,850)');
  });
  it('битая ссылка «{ {s1:x} }» — отклонено', () => {
    expect(checkRetell('{"text":"Разница { {s2:result.rows[2].diff} }"}', outputs).ok).toBe(false);
  });
  it('рендер без ссылок не меняет текст', () => {
    expect(renderPlaceholders('без чисел', outputs)).toEqual({ text: 'без чисел', problems: [] });
  });
});

describe('U3-П10: тексты LLM в плане — только без чужих чисел', () => {
  const ctx = { utterance: 'взять 2 мастеров', files: [] };
  it('число из реплики — можно показать; чужое — нет', () => {
    expect(cleanText('Взять 2 мастеров на вечер?', ctx)).toBe('Взять 2 мастеров на вечер?');
    expect(cleanText('Взять 3 мастеров?', ctx)).toBeNull();
    expect(cleanText('Поставить R100?', ctx)).toBeNull(); // glued to Latin letters — still a number
    expect(cleanText('Взять вдвое больше?', ctx)).toBeNull(); // a number written as a word
  });
});
