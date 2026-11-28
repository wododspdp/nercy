/**
 * Import edge cases: duplicate ids, CSV time and multi-line fields,
 * an unnamed column, secrets in the "Registry"/"Systems" sections, restoring the id counter, means (registry, cyber, OCEL register).
 */
import { describe, it, expect } from 'vitest';
import { parseOcel, parseOcelReport, parseOcelCsvReport, parseOcelCsv } from './ocel.js';
import { importWarnings } from './ocel-exam.js';
import { rulesFromReglament } from './reglament.js';
import { mergeGpiBuilds, mergeSummary, buildGpiPatch } from './export-gpi.js';
import { parseLog, parseCsvReport, timeShape } from './import-log.js';
import { IMPORT_CONFIG, canonicalJson, dedupeById, overThreshold } from './import-config.js';
import { putFinding, findingsFromValuesReport, fairMonthly, type Finding } from './registry.js';
import { putSystemsItem } from './layers/systems.js';
import { exportLayers, importLayersReport } from './layers/system.js';
import { layerKey, type LayerInput } from './layers/types.js';
import { cyberLayer } from './layers/cyber.js';
import { importSandbox, exportSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

/* ───────────── shared duplicate handling ───────────── */

describe('дубли: канонический JSON и порог', () => {
  it('порядок ключей не важен; разные значения — разные', () => {
    expect(canonicalJson({ a: 1, b: [1, { c: 2, d: 3 }] })).toBe(canonicalJson({ b: [1, { d: 3, c: 2 }], a: 1 }));
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: '1' }));
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });
  it('dedupeById: одинаковые — первый остаётся; разные — все уходят; без id — не дубль', () => {
    const list = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }, { v: 1, id: 'a' }, { id: 'b', v: 2 }, { v: 0 }, { v: 0 }];
    const r = dedupeById(list, (x) => (x as { id?: string }).id);
    expect([...r.keep].sort()).toEqual([0, 4, 5]);
    expect(r.collapsed).toEqual(['a']);
    expect(r.conflicts).toEqual(['b']);
  });
  it('порог: строго больше доли из конфига (1 %)', () => {
    expect(IMPORT_CONFIG.duplicateConflictMax).toBe(0.01);
    expect(overThreshold(1, 100)).toBe(false);
    expect(overThreshold(2, 100)).toBe(true);
    expect(overThreshold(2, 200)).toBe(false);
    expect(overThreshold(3, 200)).toBe(true);
    expect(overThreshold(1, 1, 1)).toBe(false);
    expect(overThreshold(0, 0)).toBe(false);
  });
});

/* ───────────── OCEL JSON ───────────── */

type Raw = { objectTypes: Array<Record<string, unknown>>; eventTypes: Array<Record<string, unknown>>; objects: Array<Record<string, unknown>>; events: Array<Record<string, unknown>> };
const big = (n: number): Raw => ({
  objectTypes: [{ name: 'заказ', attributes: [] }],
  eventTypes: [{ name: 'приём', attributes: [] }],
  objects: Array.from({ length: n }, (_, i) => ({ id: `o${i}`, type: 'заказ', attributes: [], relationships: [] })),
  events: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'приём', time: '2026-01-01T10:00:00Z', attributes: [], relationships: [{ objectId: `o${i}`, qualifier: '' }] })),
});

describe('OCEL JSON (режим «отчёт»): дубли id', () => {
  it('одинаковые объекты/события — схлопнуты, названы; модель — как без дубля', () => {
    const m = big(10);
    m.objects.push({ ...m.objects[3]! });
    m.events.push({ ...m.events[4]!, relationships: [{ qualifier: '', objectId: 'o4' }] }); // different key order — the same record
    const r = parseOcelReport(JSON.stringify(m));
    expect(r.ocel).toEqual(parseOcel(JSON.stringify(big(10))));
    expect(r.report.dropped).toEqual({ 'дубль id (объект) — одинаковые записи схлопнуты': 1, 'дубль id (событие) — одинаковые записи схлопнуты': 1 });
    expect(r.report.droppedExamples).toContain('дубль id (объект) — одинаковые записи схлопнуты: «o3»');
  });
  it('разные записи под одним id (до порога) — все версии отброшены; ссылки на id — висячие, в счёте', () => {
    const m = big(200);
    m.objects.push({ ...m.objects[7]!, attributes: [{ name: 'x', time: '2026-01-01T00:00:00Z', value: 1 }] });
    m.events.push({ ...m.events[9]!, time: '2026-01-02T10:00:00Z' });
    const r = parseOcelReport(JSON.stringify(m));
    expect(r.ocel.objects.map((o) => o.id)).not.toContain('o7');
    expect(r.ocel.objects).toHaveLength(199);
    expect(r.ocel.events.map((e) => e.id)).not.toContain('e9');
    expect(r.ocel.events).toHaveLength(199);
    // the count is in records (both versions), not ids
    expect(r.report.dropped['дубль id (объект) — записи различаются, отброшены все версии']).toBe(2);
    expect(r.report.dropped['дубль id (событие) — записи различаются, отброшены все версии']).toBe(2);
    expect(r.report.e2oDangling).toBe(1);
    expect(r.report.danglingExamples).toEqual(['событие «e7» → o7']);
    expect(importWarnings(r.report).join(' ')).toMatch(/дубль id \(объект\) — записи различаются/);
  });
  it('конфликтов больше порога — выгрузка битая, отказ целиком (по каждому виду отдельно)', () => {
    const at = (k: number, kind: 'objects' | 'events'): string => {
      const m = big(200);
      for (let i = 0; i < k; i++) {
        if (kind === 'objects') m.objects.push({ ...m.objects[i]!, type: 'заказ', attributes: [{ name: 'v', value: i }] });
        else m.events.push({ ...m.events[i]!, time: '2026-02-01T10:00:00Z' });
      }
      return JSON.stringify(m);
    };
    // 2 conflicts per 202 records — ≤ 1 %; 3 per 203 — more
    expect(() => parseOcelReport(at(2, 'objects'))).not.toThrow();
    expect(() => parseOcelReport(at(3, 'objects'))).toThrow(/id повторяется с разными записями у 3 из 203 объектов \(больше порога\) — выгрузка битая/);
    expect(() => parseOcelReport(at(2, 'events'))).not.toThrow();
    expect(() => parseOcelReport(at(3, 'events'))).toThrow(/у 3 из 203 событий \(больше порога\)/);
  });
  it('объявления типа: одинаковые — схлопнуты; разные — отказ целиком (спорно, вопрос владельцу)', () => {
    const m = big(3);
    m.objectTypes.push({ attributes: [], name: 'заказ' });
    const r = parseOcelReport(JSON.stringify(m));
    expect(r.ocel.objectTypes).toEqual([{ name: 'заказ', attributes: [] }]);
    expect(r.report.dropped).toEqual({ 'дубль объявления типа (objectTypes) — одинаковые схлопнуты': 1 });
    const d = big(3);
    d.eventTypes.push({ name: 'приём', attributes: [{ name: 'a', type: 'string' }] });
    expect(() => parseOcelReport(JSON.stringify(d))).toThrow(/eventTypes — тип «приём» повторяется/);
  });
  it('строгий режим не меняется: одинаковый дубль — громко', () => {
    const m = big(3);
    m.objects.push({ ...m.objects[0]! });
    expect(() => parseOcel(JSON.stringify(m))).toThrow(/объект «o0» повторяется/);
  });
  it('типы, отличающиеся только регистром, — предупреждение, не слияние', () => {
    const m = big(2);
    m.objectTypes.push({ name: 'Заказ', attributes: [] });
    m.objects.push({ id: 'X', type: 'Заказ', attributes: [], relationships: [] });
    m.events.push({ id: 'z', type: 'Приём', time: '2026-01-01T10:00:00Z', attributes: [], relationships: [] });
    const r = parseOcelReport(JSON.stringify(m));
    expect(r.report.caseClashTypes).toEqual(['тип объекта: «заказ», «Заказ»', 'тип события: «приём», «Приём»']);
    expect(r.ocel.objectTypes.map((t) => t.name)).toEqual(['заказ', 'Заказ']);
    expect(importWarnings(r.report)).toContain('импорт: типы различаются только регистром — не слиты, проверьте: тип объекта: «заказ», «Заказ»; тип события: «приём», «Приём»');
    expect(parseOcelReport(JSON.stringify(big(2))).report.caseClashTypes).toEqual([]);
  });
});

/* ───────────── OCEL CSV ───────────── */

describe('OCEL CSV: повтор event_id', () => {
  const head = 'event_id,activity,timestamp,object:заказ';
  const rows = (n: number): string[] => Array.from({ length: n }, (_, i) => `e${i},приём,2026-01-01T10:00:00Z,o${i}`);
  it('одинаковые строки — одна запись, предупреждение (пробелы вокруг ячеек не различают)', () => {
    const r = parseOcelCsvReport([head, ...rows(3), 'e1, приём ,2026-01-01T10:00:00Z,o1'].join('\n'));
    expect(r.ocel.events.map((e) => e.id)).toEqual(['e0', 'e1', 'e2']);
    expect(r.rejected).toEqual([]);
    expect(r.warnings).toEqual(['OCEL CSV: событие «e1» повторяется одинаковыми строками — схлопнуто в одно']);
    // strict parsing — an identical repeat is loud as well
    expect(() => parseOcelCsv([head, ...rows(3), rows(3)[1]!].join('\n'))).toThrow(/«e1» повторяется одинаковыми строками/);
  });
  it('разные строки под одним id — все в rejected с номерами строк; до порога остальное грузится', () => {
    const r = parseOcelCsvReport([head, ...rows(200), 'e5,отгрузка,2026-01-02T10:00:00Z,o5'].join('\n'));
    expect(r.ocel.events.map((e) => e.id)).not.toContain('e5');
    expect(r.ocel.events).toHaveLength(199);
    expect(r.rejected.map((x) => x.line)).toEqual([7, 202]);
    expect(r.rejected[0]!.reason).toBe('OCEL CSV, строка 7: событие «e5» повторяется с разными строками — отброшены все версии');
    // object o5 was mentioned only in dropped rows — it is gone
    expect(r.ocel.objects.map((o) => o.id)).not.toContain('o5');
  });
  it('конфликтов больше порога — отказ целиком', () => {
    const extra = ['e1,b,2026-01-02T10:00:00Z,o1', 'e2,b,2026-01-02T10:00:00Z,o2', 'e3,b,2026-01-02T10:00:00Z,o3'];
    expect(() => parseOcelCsvReport([head, ...rows(200), ...extra.slice(0, 2)].join('\n'))).not.toThrow();
    expect(() => parseOcelCsvReport([head, ...rows(200), ...extra].join('\n'))).toThrow(/event_id повторяется с разными строками у 3 из 203 событий \(больше порога\)/);
  });
});

/* ───────────── regulations ───────────── */

const T = (id: string, cat: string, rate: number): unknown => ({ id, kind: 'tariff', statement: `тариф ${cat}`, ref: '1', params: { category: cat, rate_gel: rate, unit: 'кг' } });

describe('регламент: повтор id правила', () => {
  it('одинаковые — одно правило, id в collapsed; разные — все версии в rejected', () => {
    const x = rulesFromReglament({ rules: [T('A', 'x', 1), T('B', 'y', 2), T('A', 'x', 1)] });
    expect(x.rules.map((r) => r.id)).toEqual(['A', 'B']);
    expect(x.collapsed).toEqual(['A']);
    expect(x.rejected).toEqual([]);
    const many = Array.from({ length: 200 }, (_, i) => T(`R${i}`, `c${i}`, 1));
    const y = rulesFromReglament({ rules: [...many, T('R3', 'другое', 9)] });
    expect(y.rules.map((r) => r.id)).not.toContain('R3');
    expect(y.rules).toHaveLength(199);
    expect(y.rejected).toEqual([{ id: 'R3', reason: 'регламент: правило «R3» повторяется с разным содержанием — отброшены все версии' }]);
    expect(y.collapsed).toEqual([]);
  });
  it('конфликтов больше порога — отказ целиком', () => {
    const many = Array.from({ length: 200 }, (_, i) => T(`R${i}`, `c${i}`, 1));
    expect(() => rulesFromReglament({ rules: [...many, T('R1', 'z', 9), T('R2', 'z', 9)] })).not.toThrow();
    expect(() => rulesFromReglament({ rules: [...many, T('R1', 'z', 9), T('R2', 'z', 9), T('R3', 'z', 9)] })).toThrow(/повторяется с разным содержанием у 3 из 203 правил \(больше порога\)/);
  });
});

/* ───────────── GPI ───────────── */

const gnet = (): SandboxNet => ({
  source: { lambda: 1, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
});

describe('слияние с выгрузкой GPI: повтор id', () => {
  it('одинаковые узлы — схлопнуты (без потерь), названы в отчёте; разные — отказ (спорно: удалить чужие узлы)', () => {
    const r = mergeGpiBuilds([{ id: 'X', costMin: 1 }, { costMin: 1, id: 'X' }, { id: 'Y' }], buildGpiPatch(gnet()));
    expect(r.builds.filter((b) => b.id === 'X')).toHaveLength(1);
    expect(r.collapsed).toEqual(['X']);
    expect(r.untouched).toEqual(['X', 'Y']);
    expect(mergeSummary(r, 3, 'f.json')).toContain('⚠ В файле GPI узлы повторялись одинаковыми записями — схлопнуты в один: X.');
    expect(mergeSummary(mergeGpiBuilds([{ id: 'X' }], buildGpiPatch(gnet())), 1, 'f.json')).not.toContain('схлопнуты');
    expect(() => mergeGpiBuilds([{ id: 'X', costMin: 1 }, { id: 'X', costMin: 2 }], buildGpiPatch(gnet()))).toThrow(/повторяются id: X — под одним id разные узлы/);
  });
});

/* ───────────── CSV log ───────────── */

describe('CSV-лог: номер строки файла и многострочные поля', () => {
  it('lines — строка файла, где начинается запись; multiline — записи с многострочным полем', () => {
    const csv = 'id,note,arrival\n1,"a\nb\nc",10\n2,x,20\n3,"d\ne",30\n';
    const r = parseCsvReport(csv);
    expect(r.rows.map((x) => x[0])).toEqual(['id', '1', '2', '3']);
    expect(r.lines).toEqual([1, 2, 5, 6]);
    expect(r.multiline).toEqual([1, 3]);
    // rollback (unclosed quote) — the FILE line is where the record started; counting stays correct afterwards
    const b = parseCsvReport('id,note,arrival\n1,"oops,10\n2,x,20\n3,y,30');
    expect(b.broken).toEqual([1]);
    expect(b.lines).toEqual([1, 2, 3, 4]);
    expect(b.multiline).toEqual([]);
    // CRLF
    expect(parseCsvReport('a,b\r\n1,"x\r\ny"\r\n2,z\r\n').lines).toEqual([1, 2, 4]);
  });
  it('нераспознанная запись — с номером строки файла; список многострочных — в результате разбора', () => {
    const p = parseLog('id,note,arrival\n1,"a\nb",10\n2,x,\n3,y,30\n');
    expect(p.unrecognized.map((u) => u.line)).toEqual([4]);
    expect(p.multilineLines).toEqual([2]);
    expect(p.records.map((r) => r.id)).toEqual(['1', '3']);
  });
});

describe('CSV-лог: форма времени — преобладающая в колонке', () => {
  it('форма: цифры → 9, слова → a; дробь секунд и пояс не входят', () => {
    expect(timeShape('2026-01-05T10:00:00Z')).toBe('9-9-9T9:9:9');
    expect(timeShape('2026-01-05T10:00:00.123456')).toBe('9-9-9T9:9:9');
    expect(timeShape('2026-01-05T10:00:00+03:00')).toBe('9-9-9T9:9:9');
    expect(timeShape('2026-01-05T10:00:00,5-0300')).toBe('9-9-9T9:9:9');
    expect(timeShape('2026-01-05 10:00')).toBe('9-9-9 9:9');
    expect(timeShape('2026-01-05')).toBe('9-9-9');
    expect(timeShape('05 Jan 2026 10:00')).toBe('9 a 9 9:9');
    expect(timeShape('Перезвонить после 12')).toBe('a a 9');
  });
  it('ячейка не той формы — в нераспознанные с причиной; плавающие дробь и пояс — не причина', () => {
    const rows = ['id,arrival,end'];
    for (let i = 0; i < 6; i++) rows.push(`${i},2026-01-0${i + 1}T10:00:00${i % 2 === 0 ? '.5Z' : '+03:00'},2026-01-0${i + 1}T11:00:00Z`);
    rows.push('9,2026-01-07 10:00,2026-01-07T11:00:00Z');
    rows.push('10,2026-01-08T10:00:00Z,после 12');
    const p = parseLog(rows.join('\n'));
    expect(p.records.map((r) => r.id)).toEqual(['0', '1', '2', '3', '4', '5']);
    expect(p.unrecognized.map((u) => [u.line, u.reason])).toEqual([
      [8, 'время поступления «2026-01-07 10:00» не той формы, что у большинства в колонке («9-9-9T9:9:9», 7 из 8) — возможна склейка строк кавычкой'],
      [9, 'время завершения «после 12» не той формы, что у большинства в колонке («9-9-9T9:9:9», 7 из 8) — возможна склейка строк кавычкой'],
    ]);
  });
  it('склейка строк кавычкой: в колонке времени — текст из чужой строки — запись отброшена, соседние целы', () => {
    // an unclosed quote in the comment "ate" the line and closed at a delimiter BEYOND the time column: the time
    // column of the record got the text "after 12"
    const csv = ['id,comment,arrival,note', '1,ок,2026-01-01T10:00:00Z,—', '2,"Перезвонить,2026-01-01T11:00:00Z,—',
      '3,ок,2026-01-01T12:00:00Z,сказал: да",после 12', '4,ок,2026-01-01T13:00:00Z,—', '5,ок,2026-01-01T14:00:00Z,—'].join('\n');
    const p = parseLog(csv);
    expect(p.records.map((r) => r.id)).toEqual(['1', '4', '5']);
    expect(p.unrecognized).toHaveLength(1);
    expect(p.unrecognized[0]!.line).toBe(3);
    expect(p.unrecognized[0]!.reason).toMatch(/^время поступления «после 12» не той формы/);
    expect(p.multilineLines).toEqual([3]);
  });
  it('остаточный риск (docs/reference/import-log.md): склейка, где в колонку времени легло время той же формы, — не ловится, видна только в списке многострочных', () => {
    const csv = ['id,comment,arrival', '1,ок,2026-01-01T10:00:00Z', '2,"Перезвонить,2026-01-01T11:00:00Z', '3,перезвоню",2026-01-01T12:00:00Z', '4,ок,2026-01-01T13:00:00Z'].join('\n');
    const p = parseLog(csv);
    expect(p.records.map((r) => r.id)).toEqual(['1', '2', '4']);
    expect(p.unrecognized).toEqual([]);
    expect(p.multilineLines).toEqual([3]);
  });
  it('числовые метки — одна форма «число»: проверка формы не вмешивается', () => {
    const p = parseLog('id,arrival\n1,10\n2,10.5\n3,"1 000,5"\n4,x\n');
    expect(p.records.map((r) => r.id)).toEqual(['1', '2', '3']);
    expect(p.unrecognized[0]!.reason).toMatch(/не разобралось время поступления/);
  });
});

describe('CSV-лог: колонка без заголовка', () => {
  it('лишняя ячейка в БОЛЬШИНСТВЕ строк — безымянная колонка: строки целы, колонка проигнорирована, предупреждение', () => {
    const p = parseLog('id,arrival\n1,10,a\n2,20,b\n3,30,\n4,40,c\n');
    expect(p.records.map((r) => r.id)).toEqual(['1', '2', '3', '4']);
    expect(p.unrecognized).toEqual([]);
    expect(p.warnings).toEqual(['справа от колонки «arrival» безымянная колонка: значения есть в большинстве строк — проигнорирована (или разделитель внутри поля в большинстве строк — проверьте)']);
    // a row wider than "header + unnamed columns" — a shift
    const q = parseLog('id,arrival\n1,10,a\n2,20,b\n3,30,c,d\n');
    expect(q.records.map((r) => r.id)).toEqual(['1', '2']);
    expect(q.unrecognized.map((u) => u.line)).toEqual([4]);
    expect(q.unrecognized[0]!.reason).toMatch(/4 ячеек при 3 колонках — колонки сдвинулись/);
  });
  it('Excel/хвостовой разделитель: колонка есть везде, значения — в меньшинстве — строки с ними отброшены громко, с подсказкой', () => {
    const p = parseLog('id,arrival\nc1,10,коммент\nc2,20,\nc3,30,\nc4,40,\n');
    expect(p.records.map((r) => r.id)).toEqual(['c2', 'c3', 'c4']);
    expect(p.unrecognized.map((u) => u.line)).toEqual([2]);
    expect(p.unrecognized[0]!.reason).toMatch(/колонки сдвинулись .*; или это колонка без заголовка, заполненная лишь в части строк — дайте ей заголовок$/);
    expect(p.warnings).toEqual([]);
    // a shifted row with trailing delimiters is not accepted with someone else's id/performer
    const rows = ['created,operator,id', ...Array.from({ length: 10 }, (_, i) => `2024-01-01 10:${String(i).padStart(2, '0')},Сидоров,R${i},`), '2024-01-02 11:00,Иванов, Пётр,R11'];
    const q = parseLog(rows.join('\n'));
    expect(q.records).toHaveLength(10);
    expect(q.records.map((r) => r.id)).not.toContain('Пётр');
    expect(q.unrecognized.map((u) => u.line)).toEqual([12]);
    // a trailing delimiter in every row, no values — neither a column nor a warning
    const t = parseLog('id,arrival\nc1,10,\nc2,20,\n');
    expect(t.records).toHaveLength(2);
    expect(t.warnings).toEqual([]);
  });
  it('лишняя ячейка в ОТДЕЛЬНЫХ строках (половина и меньше) — сдвиг, строка отброшена; пустые хвосты — не сдвиг', () => {
    const p = parseLog('id,arrival\n1,10,a\n2,20\n3,30,,\n4,40\n');
    expect(p.records.map((r) => r.id)).toEqual(['2', '3', '4']);
    expect(p.unrecognized.map((u) => u.line)).toEqual([2]);
    expect(p.warnings).toEqual([]);
    // debatable: a shifted row with an empty last cell in a file WITHOUT
    // trailing delimiters is indistinguishable from a tail — accepted (as before), the performer comes from a foreign cell
    const rows = ['id,arrival,activity,resource', ...Array.from({ length: 9 }, (_, i) => `${i},2024-01-05 10:0${i},Приёмка,Иванов`), '99,2024-01-05 11:00,Приёмка, сверка,'];
    const q = parseLog(rows.join('\n'));
    expect(q.records.find((r) => r.id === '99')?.resource).toBe('сверка');
    // trailing delimiter in every row (Excel): the shifted row has one cell more than the majority — a shift
    const qx = parseLog(rows.map((l, i) => (i === 0 ? l : `${l},`)).join('\n'));
    expect(qx.records.map((r) => r.id)).not.toContain('99');
    expect(qx.records).toHaveLength(9);
    // all rows with a trailing delimiter — not a shift
    expect(parseLog('id,arrival\n1,10,\n2,20,\n3,30,\n').records).toHaveLength(3);
    const half = parseLog('id,arrival\n1,10,a\n2,20\n');
    expect(half.unrecognized.map((u) => u.line)).toEqual([2]);
    expect(half.warnings).toEqual([]);
  });
  it('несколько безымянных колонок — каждая, что есть в большинстве строк; дальше — сдвиг', () => {
    const p = parseLog('id,arrival\n1,10,a,b\n2,20,c,d\n3,30,e,f\n4,40,g\n');
    expect(p.records).toHaveLength(4);
    expect(p.warnings[0]).toBe('справа от колонки «arrival» безымянные колонки (2): значения есть в большинстве строк — проигнорированы (или разделитель внутри поля в большинстве строк — проверьте)');
    // a second extra cell in a minority of rows: one unnamed column, rows with two are a shift
    const q = parseLog('id,arrival\n1,10,a\n2,20,b\n3,30,c\n4,40,d,e\n');
    expect(q.records.map((r) => r.id)).toEqual(['1', '2', '3']);
    expect(q.unrecognized.map((u) => u.line)).toEqual([5]);
  });
});

/* ───────────── secrets in "Registry" and "Systems" ───────────── */

const tok = (): string => ['gh', 'p_', 'Q1w2E3r4T5y6U7i8O9p0A1s2D3f4G5h6'].join('');
const F: Finding = {
  id: 'f1', title: 'Реквизиты переносят руками', kind: 'loss', channel: 'money',
  lossPerMonth: { best: 500, typical: 1200, worst: 4000 },
  protocol: { observed: '3 из 40 счетов', where: ['S2'], evidence: [{ kind: 'log', note: 'август' }] },
  status: 'open',
};

describe('секреты в «Реестре» и «Системах» (владелец 01.10)', () => {
  it('запись находки с секретом в любом текстовом поле — отказ, значение не в сообщении', () => {
    for (const bad of [
      { ...F, title: `токен ${tok()}` },
      { ...F, protocol: { ...F.protocol, observed: `пароль: Qwerty12345` } },
      { ...F, protocol: { ...F.protocol, evidence: [{ kind: 'log' as const, note: tok() }] } },
    ]) {
      let msg = '';
      try { putFinding({}, 'net:A', bad as Finding); } catch (e) { msg = (e as Error).message; }
      expect(msg).toMatch(/^реестр: находка «f1» — поле «[^»]+»: .+ Секреты не храним/);
      expect(msg).not.toContain(tok());
      expect(msg).not.toContain('Qwerty12345');
    }
    // version commit ids (16 hex, hashNetwork) are not secrets
    const solved: Finding = { ...F, status: 'solved', plan: { owner: 'ИТ', control: 'к', due: '2026-10-31' }, resolution: { before: '0a1b2c3d4e5f6071', after: '8192a3b4c5d6e7f8', diffSummary: 'S2: время 5 → 3' } };
    expect(() => putFinding({}, 'net:A', solved)).not.toThrow();
    // before/after fields are not exempt by name — a token in them is caught
    expect(() => putFinding({}, 'net:A', { ...solved, resolution: { ...solved.resolution!, before: tok() } })).toThrow(/resolution\.before/);
    // a hex key in the delta description is a secret
    const sha = 'a'.repeat(20) + '0123456789abcdef0123';
    expect(() => putFinding({}, 'net:A', { ...solved, resolution: { ...solved.resolution!, diffSummary: `ключ ${sha}` } })).toThrow(/resolution\.diffSummary/);
  });
  it('ревью 01.10: id, которые собирает система (cyber-<правило>_<узлы>), — не «случайная строка»', () => {
    for (const id of ['cyber-shortPath_path_mail_vpn1_crm', 'cyber-noMfaMailAdmin_mail1', 'cyber-forgottenSubdomain_shop2', 'cyber-shortPath_path_in_n0_n1_n2_gold']) {
      expect(() => putFinding({}, 'net:A', { ...F, id, protocol: { ...F.protocol, where: [id] } }), id).not.toThrow();
      const k = layerKey('net:A', 'registry', '@system');
      expect(() => exportLayers({ [k]: { [`finding:${id}`]: JSON.stringify({ ...F, id }) } }, 'net:A'), id).not.toThrow();
    }
    // in "Systems" the id and endpoints are typed by a person — the check is full (a token without a prefix is caught)
    const raw40 = 'aZ9xQ2mL7pR4tY8wK3nB6vC1dF5gH0jS2kL4mN6p';
    expect(() => putSystemsItem({}, 'net:A', 'iface', { id: 'i1', from: raw40, to: 'b', method: 'api' })).toThrow(/поле «from»/);
    expect(() => importLayersReport({ systems: { '@system': { [`system:${raw40}`]: '{}' } } }, 'net:A')).toThrow(/импорт отклонён — слой «systems»/);
    expect(() => putSystemsItem({}, 'net:A', 'iface', { id: 'mail_to_crm', from: 'mail', to: 'crm', method: 'api' })).not.toThrow();
    // a token of an exact pattern in the id is still caught
    expect(() => putFinding({}, 'net:A', { ...F, id: tok() })).toThrow(/поле «id»/);
    // and so is a "random string" in free text
    expect(() => putFinding({}, 'net:A', { ...F, title: 'aZ9xQ2mL7pR4tY8wK3nB6vC1' })).toThrow(/длинная случайная строка/);
  });
  it('ревью 01.10 (3-й раунд): id, собранные системой, в сообщениях названы, а не скрыты; токен — скрыт', async () => {
    const { redactSecrets } = await import('./secrets.js');
    for (const id of ['cyber-shortPath_vpn1_crm2_db3_bk4', 'cyber-noMfa_edge-vpn2crm-01']) {
      expect(redactSecrets(`⚠ Не обновлены: ${id} — причина`)).toBe(`⚠ Не обновлены: ${id} — причина`);
      expect(redactSecrets(`запись «finding:${id}»`)).toBe(`запись «finding:${id}»`);
    }
    expect(redactSecrets(`находка cyber-${tok()}`)).toBe('находка [скрыто]');
    expect(redactSecrets(`id ${tok()} рядом`)).toBe('id [скрыто] рядом');
    // export with an old secret names the record
    const k = layerKey('net:A', 'registry', '@system');
    const id = 'cyber-shortPath_vpn1_crm2_db3_bk4';
    expect(() => exportLayers({ [k]: { [`finding:${id}`]: JSON.stringify({ ...F, id, plan: { owner: tok(), control: 'к', due: 'д' } }) } }, 'net:A'))
      .toThrow(`экспорт остановлен — слой «registry», запись «finding:${id}», поле «plan.owner»`);
  });
  it('ревью 01.10: ключ-секрет не попадает в путь отказа', () => {
    let msg = '';
    try { importLayersReport({ systems: { '@system': { 'system:crm': JSON.stringify({ id: 'crm', name: 'CRM', owner: 'o', criticality: 'low', meta: { [tok()]: 1 } }) } } }, 'net:A'); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/импорт отклонён — слой «systems», запись «system:crm», поле «meta»: ключ поля — /);
    expect(msg).not.toContain(tok());
  });
  it('система/интерфейс с секретом — отказ записи', () => {
    expect(() => putSystemsItem({}, 'net:A', 'system', { id: 'crm', name: 'CRM', owner: `админ ${tok()}`, criticality: 'high' })).toThrow(/системы: система — поле «owner»/);
    expect(() => putSystemsItem({}, 'net:A', 'iface', { id: 'i1', from: 'a', to: 'b', method: 'api', data: `https://x.io/api?token=${'9'.repeat(12)}` })).toThrow(/поле «data»/);
    expect(() => putSystemsItem({}, 'net:A', 'system', { id: 'crm', name: 'CRM', owner: 'Иван', criticality: 'high' })).not.toThrow();
  });
  it('импорт слоёв: секрет в «Реестре»/«Системах» — отказ ЦЕЛИКОМ; чистые — принимаются', () => {
    const reg = { registry: { '@system': { 'finding:f1': JSON.stringify({ ...F, title: tok() }) } } };
    let msg = '';
    try { importLayersReport(reg, 'net:A'); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/^импорт отклонён — слой «registry», запись «finding:f1», поле «title»: /);
    expect(msg).not.toContain(tok());
    expect(() => importLayersReport({ systems: { '@system': { 'system:x': JSON.stringify({ id: 'x', name: tok(), owner: 'o', criticality: 'low' }) } } }, 'net:A')).toThrow(/импорт отклонён — слой «systems»/);
    // broken JSON with a secret — as well
    expect(() => importLayersReport({ systems: { '@system': { 'system:x': `{${tok()}` } } }, 'net:A')).toThrow(/импорт отклонён/);
    // the field name is a secret: the name is not shown
    let m2 = '';
    try { importLayersReport({ registry: { '@system': { [`finding:${tok()}`]: '{}' } } }, 'net:A'); } catch (e) { m2 = (e as Error).message; }
    expect(m2).toMatch(/запись \(имя скрыто\)/);
    expect(m2).not.toContain(tok());
    // other layers are not affected by this check (the cyber layer has its own)
    expect(() => importLayersReport({ finance: { S1: { note: `ключ ${'f'.repeat(40)}` } } }, 'net:A')).not.toThrow();
    const ok = importLayersReport({ registry: { '@system': { 'finding:f1': JSON.stringify(F) } } }, 'net:A');
    expect(Object.keys(ok.values)).toEqual([layerKey('net:A', 'registry', '@system')]);
  });
  it('экспорт: секрет, записанный до проверки, останавливает экспорт', () => {
    const k = layerKey('net:A', 'registry', '@system');
    expect(() => exportLayers({ [k]: { 'finding:f1': JSON.stringify({ ...F, title: tok() }) } }, 'net:A')).toThrow(/^экспорт остановлен — слой «registry», запись «finding:f1», поле «title»/);
    expect(() => exportLayers({ [k]: { 'finding:f1': JSON.stringify(F) } }, 'net:A')).not.toThrow();
  });
});

/* ───────────── id counter ───────────── */

describe('счётчик id с дефектом — восстановлен по наибольшему id в файле (владелец 01.10)', () => {
  const net: SandboxNet = {
    source: { lambda: 1, cv: 1, route: 'S1' },
    stations: [{ id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  };
  const file = (patch: (n: Record<string, unknown>, root: Record<string, unknown>) => void): string => {
    const root = JSON.parse(exportSandbox(net, {})) as Record<string, unknown>;
    patch(root['net'] as Record<string, unknown>, root);
    return JSON.stringify(root);
  };
  it('упоминание удалённого S9 в слоях и e12 в описании — счётчики не ниже их', () => {
    const r = importSandbox(file((n, root) => {
      n['idSeq'] = 'много'; n['edgeSeq'] = -1; n['personSeq'] = 2.2;
      root['layers'] = { finance: { S9: { cost: 1 } } };
      n['business'] = { S1: { title: 'бывший e12 и BUS77' } };
    }));
    expect(r.net.idSeq).toBe(9);
    // the edge without a key gets the one AFTER the mentioned e12 — e13 (e12 is not reused)
    expect(r.net.stations[0]!.out[0]!.key).toBe('e13');
    expect(r.net.edgeSeq).toBe(13);
    expect(r.net.personSeq).toBe(3);
    expect(r.warnings).toEqual([
      'net.idSeq: net.idSeq должен быть целым числом ≥ 0 — восстановлен по наибольшему id в файле: 9',
      'net.edgeSeq: net.edgeSeq должен быть целым числом ≥ 0 — восстановлен по наибольшему id в файле: 12',
      'net.personSeq: net.personSeq должен быть целым числом ≥ 0 — восстановлен по наибольшему id в файле: 3',
    ]);
  });
  it('исправный счётчик — как в файле, без предупреждения', () => {
    const r = importSandbox(file((n) => { n['idSeq'] = 4; }));
    expect(r.net.idSeq).toBe(4);
    expect(r.warnings).toEqual([]);
  });
});

/* ───────────── means ───────────── */

describe('реестр при чтении: расхождение денег с оценкой FAIR — громко', () => {
  const r3 = (a: number, b: number, c: number) => ({ best: a, typical: b, worst: c });
  const fair = { tef: r3(1, 2, 4), vuln: r3(0.1, 0.25, 0.5), lm: r3(1200, 2400, 6000) };
  const risk: Finding = { ...F, id: 'r1', kind: 'risk', channel: 'risk', fair, lossPerMonth: fairMonthly(fair) };
  it('совпало — recomputed пуст; разошлось — показано по оценке, названо', () => {
    const k = layerKey('net:A', 'registry', '@system');
    const ok = findingsFromValuesReport({ [k]: { 'finding:r1': JSON.stringify(risk) } }, 'net:A');
    expect(ok.recomputed).toEqual([]);
    const bad = findingsFromValuesReport({ [k]: { 'finding:r1': JSON.stringify({ ...risk, lossPerMonth: r3(1, 2, 3) }) } }, 'net:A');
    expect(bad.findings[0]!.lossPerMonth).toEqual(fairMonthly(fair));
    expect(bad.recomputed).toHaveLength(1);
    expect(bad.recomputed[0]!.id).toBe('r1');
    expect(bad.recomputed[0]!.reason).toMatch(/^деньги в карточке \(1 \/ 2 \/ 3\) разошлись с оценкой FAIR — показано по оценке \(.+\)$/);
    // a finding without FAIR is not recomputed
    expect(findingsFromValuesReport({ [k]: { 'finding:f1': JSON.stringify(F) } }, 'net:A').recomputed).toEqual([]);
  });
});

describe('кибер-зона: отброшены ВСЕ узлы карты — «внимание», не «нет данных»', () => {
  const SYS = 'draft';
  const k = layerKey(SYS, 'cyber', '@system');
  const net = { stations: [{ id: 'S1' }, { id: 'S2' }] };
  it('все отброшены — станция «внимание», не станция — «нет»; данных нет вовсе — «нет»', () => {
    const allBad = { values: { [k]: { 'node:bad': JSON.stringify({ id: 'bad', name: 'b', kind: 'planet', mapNode: 'S2' }) } }, systemId: SYS, net } as unknown as LayerInput;
    expect(cyberLayer.zone(allBad, 'S1')).toBe('warn');
    expect(cyberLayer.zone(allBad, 'S2')).toBe('warn');
    expect(cyberLayer.zone(allBad, 'ВНЕ')).toBe('none');
    const empty = { values: {}, systemId: SYS, net } as unknown as LayerInput;
    expect(cyberLayer.zone(empty, 'S1')).toBe('none');
  });
});

describe('добор замков (01.10)', () => {
  it('строгий режим: одинаковое объявление типа — громко (схлопывание только в режиме «отчёт»)', () => {
    const m = big(2);
    m.objectTypes.push({ name: 'заказ', attributes: [] });
    expect(() => parseOcel(JSON.stringify(m))).toThrow(/objectTypes — тип «заказ» повторяется/);
  });
  it('выход экзамена: 1_import.case_clash_types — группы типов, различающихся регистром', async () => {
    const { examOutput } = await import('./ocel-exam.js');
    const m = big(2);
    m.objectTypes.push({ name: 'Заказ', attributes: [] });
    const r = parseOcelReport(JSON.stringify(m));
    const out = examOutput(r.ocel, r.report, { log: 'x', commit: 'c', input: 'i' }) as unknown as Record<string, Record<string, unknown>>;
    expect(out['1_import']!['case_clash_types']).toEqual(['тип объекта: «заказ», «Заказ»']);
  });
});

describe('ревью 01.10 — исправления', () => {
  it('регламент: версия с дефектом — тоже версия: конфликт отбрасывает обе (сравнение до разбора)', () => {
    const many = Array.from({ length: 200 }, (_, i) => T(`R${i}`, `c${i}`, 1));
    const broken = { id: 'R5', kind: 'tariff', statement: 's', ref: '1' }; // no params
    const x = rulesFromReglament({ rules: [...many, broken] });
    expect(x.rules.map((r) => r.id)).not.toContain('R5');
    expect(x.rejected).toEqual([{ id: 'R5', reason: 'регламент: правило «R5» повторяется с разным содержанием — отброшены все версии' }]);
  });
  it('OCEL CSV: номер строки файла после многострочного поля; список многострочных', () => {
    const csv = ['event_id,activity,timestamp,object:заказ', 'e1,"Создать\nзаказ",2026-01-05T10:00:00Z,o1', 'e2,,2026-01-05T11:00:00Z,o2'].join('\n');
    const r = parseOcelCsvReport(csv);
    expect(r.rejected).toEqual([{ line: 4, reason: 'OCEL CSV, строка 4: пустая activity' }]);
    expect(r.multilineLines).toEqual([2]);
  });
  it('кибер-зона: отброшена не карта (ответ анкеты), узлов нет — «нет данных»', () => {
    const SYS = 'draft';
    const k = layerKey(SYS, 'cyber', '@system');
    const input = { values: { [k]: { 'answer:q1': '{' } }, systemId: SYS, net: { stations: [{ id: 'S1' }] } } as unknown as LayerInput;
    expect(cyberLayer.zone(input, 'S1')).toBe('none');
  });
  it('счётчик: упоминание после экранированного перевода строки в JSON-строке видно', () => {
    const base: SandboxNet = { source: { lambda: 1, cv: 1, route: 'S1' }, stations: [{ id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const root = JSON.parse(exportSandbox(base, {})) as { net: Record<string, unknown> };
    root.net['idSeq'] = -1;
    root.net['business'] = { S1: { title: 'было:\nS7 удалён' } };
    expect(importSandbox(JSON.stringify(root)).net.idSeq).toBe(7);
  });
  it('форма времени: заглушки («NULL») не голосуют — правильные строки не выбиты (ревью 01.10, 2-й раунд)', () => {
    const rows = ['id,arrival,end'];
    for (let i = 1; i <= 4; i++) rows.push(`${i},2024-01-0${i} 10:00,2024-01-0${i} 12:00`);
    for (let i = 5; i <= 9; i++) rows.push(`${i},2024-01-0${i} 10:00,NULL`);
    const p = parseLog(rows.join('\n'));
    expect(p.records.map((r) => r.id)).toEqual(['1', '2', '3', '4']);
    expect(p.unrecognized.map((u) => u.reason)).toEqual(Array(5).fill('не разобралось время завершения: «NULL»'));
  });
  it('форма времени отбросила больше 5 % строк — общее предупреждение о смешанных форматах', () => {
    const rows = ['id,arrival'];
    for (let i = 0; i < 6; i++) rows.push(`${i},2026-01-0${i + 1}T10:00:00Z`);
    for (let i = 6; i < 9; i++) rows.push(`${i},2026-01-0${i + 1} 10:00:00`);
    const p = parseLog(rows.join('\n'));
    expect(p.unrecognized).toHaveLength(3);
    expect(p.warnings).toEqual(['по форме времени отброшено 3 из 9 строк — похоже, в файле смешаны форматы времени (например «T» и пробел); проверьте нераспознанные']);
    // a single merged row in a large file — no overall warning
    const big2 = ['id,arrival', ...Array.from({ length: 40 }, (_, i) => `${i},2026-01-01T10:${String(i).padStart(2, '0')}:00Z`), '99,после 12'];
    expect(parseLog(big2.join('\n')).warnings).toEqual([]);
  });
});

describe('ревью 01.10 (4-й раунд)', () => {
  const T = 'aZ9xQ2mL7pR4tY8wK3nB6vC1dF5gH0jS';
  it('скрытие: контекст и токен, приклеенный к cyber-id, — скрыты; обычные id — названы', async () => {
    const { redactSecrets } = await import('./secrets.js');
    for (const t of ['token: cyber-hunter22', `Bearer cyber-${T}`, `api_key: cyber-${T}`, `cyber-r1_n1.${T}`, `finding:cyber-r1_${T}`]) {
      expect(redactSecrets(t), t).not.toBe(t);
      expect(redactSecrets(t), t).not.toContain(T);
    }
    expect(redactSecrets('находка cyber-shortPath_path_in_n0_n1_n2_gold — ок')).toBe('находка cyber-shortPath_path_in_n0_n1_n2_gold — ок');
  });
  it('отказ из-за имени записи — имя скрыто, даже если оно похоже на системный id', () => {
    let msg = '';
    try { importLayersReport({ systems: { '@system': { [`cyber-${T}`]: '1' } } }, 'net:A'); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/запись \(имя скрыто\)/);
    expect(msg).not.toContain(T);
  });
  it('«Реестр»: поблажка имени — только finding:<id>; другое имя проверяется полностью', () => {
    expect(() => importLayersReport({ registry: { '@system': { [T]: '1' } } }, 'net:A')).toThrow(/импорт отклонён — слой «registry»/);
    expect(() => importLayersReport({ registry: { '@system': { [`cyber-${T}`]: '1' } } }, 'net:A')).toThrow(/импорт отклонён/);
  });
  it('Excel-правило — только при строгом большинстве; ничья — не включается, порядок строк не важен', () => {
    const a = parseLog('id,arrival\n1,10,\n2,20,,\n3,30,\n4,40,,\n');
    const b = parseLog('id,arrival\n2,20,,\n1,10,\n4,40,,\n3,30,\n');
    expect(a.records).toHaveLength(4);
    expect(b.records).toHaveLength(4);
    // the majority (3 of 4) have a trailing delimiter — a row with one more empty cell is a shift; the reason names the file's norm
    const c = parseLog('id,arrival\n1,10,\n2,20,\n3,30,\n4,40,,\n');
    expect(c.records.map((r) => r.id)).toEqual(['1', '2', '3']);
    expect(c.unrecognized[0]!.reason).toMatch(/\(у большинства строк ячеек 3; лишняя пуста — проверьте строку\)$/);
  });
});

describe('ревью 01.10 (5-й раунд): одно правило для id — шаблоны целиком, «случайная строка» по кускам', () => {
  const R37 = 'Zx81kLmP0qRsT4uVwX7yZa2bCdE9fGhJ3kLmN';
  it('«Реестр»: случайный токен в роли id находки — отказ импорта и записи (не уходит в git)', () => {
    expect(() => importLayersReport({ registry: { '@system': { [`finding:${R37}`]: JSON.stringify({ id: R37, protocol: { where: ['node:a'] } }) } } }, 'net:A')).toThrow(/импорт отклонён — слой «registry», запись \(имя скрыто\)/);
    expect(() => putFinding({}, 'net:A', { ...F, id: R37 })).toThrow(/поле «id»/);
    expect(() => putFinding({}, 'net:A', { ...F, id: `cyber-attack_${R37}` })).toThrow(/поле «id»/);
    // a short key of an exact pattern (20 chars — below the "random string" threshold) is caught by the pattern on the whole id
    expect(() => putFinding({}, 'net:A', { ...F, id: ['AKIA', 'IOSFODNN7EXAMPLE'].join('') })).toThrow(/поле «id»: ключ AWS/);
  });
  it('длинные человеческие id и UUID — названы, не скрыты, запись проходит', async () => {
    const { redactSecrets } = await import('./secrets.js');
    for (const id of ['cyber-attack_phishing_warehouse-receiving-dock-2', 'cyber-sharedCritical_access_crm-admin-account-2024-q3', 'cyber-forgottenSubdomain_api-staging-2-eu-central1', 'cyber-attack_q_550e8400-e29b-41d4-a716-446655440000']) {
      expect(redactSecrets(`находка «${id}» не обновлена`), id).toBe(`находка «${id}» не обновлена`);
      expect(() => putFinding({}, 'net:A', { ...F, id }), id).not.toThrow();
    }
    expect(() => putSystemsItem({}, 'net:A', 'iface', { id: 'crm-admin-account-2024-q3', from: 'warehouse-receiving-dock-2', to: 'erp', method: 'api' })).not.toThrow();
  });
  it('токен в тексте сообщения — скрыт; в составе id без разделителей — тоже', async () => {
    const { redactSecrets } = await import('./secrets.js');
    expect(redactSecrets(`запись finding:cyber-a_${R37} — x`)).toBe('запись [скрыто] — x');
    expect(redactSecrets(`ключ ${R37} и всё`)).toBe('ключ [скрыто] и всё');
  });
});

describe('замки выживших мутантов (01.10)', () => {
  it('форма времени — преобладающая, а не первая встреченная', () => {
    const rows = ['id,arrival', '0,2026-01-01 10:00:00', ...Array.from({ length: 6 }, (_, i) => `${i + 1},2026-01-0${i + 2}T10:00:00Z`)];
    const p = parseLog(rows.join('\n'));
    expect(p.records.map((r) => r.id)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(p.unrecognized.map((u) => u.line)).toEqual([2]);
  });
  it('id: точный шаблон через разделитель (короткий хвост «sk-…») — ловится по id целиком', () => {
    expect(() => putFinding({}, 'net:A', { ...F, id: ['sk', '-', 'Ab12Cd34Ef56Gh78'].join('') })).toThrow(/поле «id»: ключ OpenAI/);
  });
  it('«Системы»: длинный человеческий id не считается секретом (правило id, не проверка целиком)', () => {
    for (const id of ['srv-moscow-dc1-rack14-unit07-db', 'customer-onboarding-step-12']) {
      expect(() => putSystemsItem({}, 'net:A', 'system', { id, name: 'Сервер', owner: 'ИТ', criticality: 'low' }), id).not.toThrow();
    }
  });
});
