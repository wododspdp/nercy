/** OCEL 2.0 — acceptance checks on a synthetic fixture. */
import { describe, it, expect } from 'vitest';
import { parseOcel, parseOcelReport, exportOcel, rollup, twoLevelZones, routesOf, objAttr, isIsoTime, ms, actorValue, type Ocel } from './ocel.js';

/** Two consolidations, five deals; the lead-time attribute of D5 is unknown. */
const fixture: Ocel = {
  objectTypes: [
    { name: 'консоль', attributes: [], flow: 'work' },
    { name: 'сделка', attributes: [{ name: 'ТНВТ', type: 'float' }], flow: 'money' },
    { name: 'документ', attributes: [], flow: 'data' },
  ],
  eventTypes: [
    { name: 'приём', attributes: [] }, { name: 'взвешивание', attributes: [{ name: 'кг', type: 'float' }] },
    { name: 'отправка', attributes: [] }, { name: 'доработка', attributes: [] },
  ],
  objects: [
    { id: 'C1', type: 'консоль', attributes: [], relationships: [{ objectId: 'D1', qualifier: 'содержит' }, { objectId: 'D2', qualifier: 'содержит' }] },
    { id: 'C2', type: 'консоль', attributes: [], relationships: [] },
    { id: 'D1', type: 'сделка', attributes: [{ name: 'ТНВТ', value: 40, time: '2026-09-01T00:00:00Z' }, { name: 'ТНВТ', value: 45, time: '2026-09-02T00:00:00Z' }], relationships: [] },
    { id: 'D2', type: 'сделка', attributes: [{ name: 'ТНВТ', value: 50 }], relationships: [] },
    // a relationship "from the deal side": deal → consolidation
    { id: 'D3', type: 'сделка', attributes: [{ name: 'ТНВТ', value: 30 }], relationships: [{ objectId: 'C2', qualifier: 'в консоли' }] },
    { id: 'D4', type: 'сделка', attributes: [{ name: 'ТНВТ', value: 35 }], relationships: [{ objectId: 'C2', qualifier: 'в консоли' }] },
    { id: 'D5', type: 'сделка', attributes: [], relationships: [] },
    { id: 'Doc1', type: 'документ', attributes: [], relationships: [{ objectId: 'D1', qualifier: 'про' }] },
  ],
  events: [
    { id: 'e1', type: 'приём', time: '2026-09-01T09:00:00Z', attributes: [], relationships: [{ objectId: 'D1', qualifier: '' }, { objectId: 'D2', qualifier: '' }] },
    { id: 'e2', type: 'взвешивание', time: '2026-09-01T10:00:00Z', attributes: [{ name: 'кг', value: 12.5 }], relationships: [{ objectId: 'D1', qualifier: '' }] },
    { id: 'e3', type: 'отправка', time: '2026-09-01T12:00:00Z', attributes: [], relationships: [{ objectId: 'D1', qualifier: '' }, { objectId: 'C1', qualifier: '' }] },
    { id: 'e4', type: 'взвешивание', time: '2026-09-01T10:30:00Z', attributes: [], relationships: [{ objectId: 'D2', qualifier: '' }] },
    { id: 'e5', type: 'доработка', time: '2026-09-01T11:00:00Z', attributes: [], relationships: [{ objectId: 'D2', qualifier: '' }] },
    { id: 'e6', type: 'отправка', time: '2026-09-01T12:00:00Z', attributes: [], relationships: [{ objectId: 'D2', qualifier: '' }] },
    { id: 'e7', type: 'приём', time: '2026-09-02T09:00:00Z', attributes: [], relationships: [{ objectId: 'D3', qualifier: '' }] },
    { id: 'e8', type: 'взвешивание', time: '2026-09-02T10:00:00Z', attributes: [], relationships: [{ objectId: 'D3', qualifier: '' }] },
    { id: 'e9', type: 'отправка', time: '2026-09-02T11:00:00Z', attributes: [], relationships: [{ objectId: 'D3', qualifier: '' }] },
  ],
};

describe('Ф7: OCEL 2.0', () => {
  it('потоки нейтрально: работа/данные/деньги; прежнее «material» читается как «work», мусор — громко', () => {
    const old = JSON.parse(exportOcel(fixture)) as { objectTypes: Array<{ flow?: string }> };
    old.objectTypes[0]!.flow = 'material';
    expect(parseOcel(JSON.stringify(old)).objectTypes[0]!.flow).toBe('work');
    old.objectTypes[0]!.flow = 'constructor';
    expect(() => parseOcel(JSON.stringify(old))).toThrow(/work \| data \| money/);
  });

  it('импорт → выгрузка → импорт без потерь; id те же', () => {
    const a = parseOcel(JSON.stringify(fixture));
    expect(a).toEqual(fixture);
    const b = parseOcel(exportOcel(a));
    expect(b).toEqual(a);
    expect(exportOcel(b)).toBe(exportOcel(a));
    expect(b.objects.map((o) => o.id)).toEqual(fixture.objects.map((o) => o.id));
  });

  it('DoD: «ТНВТ консоли = Σ ТНВТ сделок» = ручной подсчёт; последнее значение атрибута по времени; связь с обеих сторон', () => {
    const rows = rollup(fixture, { parent: 'консоль', child: 'сделка', attr: 'ТНВТ', agg: 'sum' });
    // by hand: C1 = D1 (latest 45) + D2 (50) = 95; C2 = D3 30 + D4 35 = 65
    expect(rows).toEqual([
      { parentId: 'C1', value: 95, children: ['D1', 'D2'], missing: [] },
      { parentId: 'C2', value: 65, children: ['D3', 'D4'], missing: [] },
    ]);
    expect(rollup(fixture, { parent: 'консоль', child: 'сделка', attr: 'ТНВТ', agg: 'count' }).map((r) => r.value)).toEqual([2, 2]);
    expect(rollup(fixture, { parent: 'консоль', child: 'сделка', qualifier: 'в консоли', attr: 'ТНВТ', agg: 'avg' }).map((r) => r.value)).toEqual([null, 32.5]);
  });

  it('сумма по неполным данным — не число: null и список недостающих', () => {
    const m: Ocel = structuredClone(fixture);
    m.objects.find((o) => o.id === 'C2')!.relationships.push({ objectId: 'D5', qualifier: 'содержит' });
    const r = rollup(m, { parent: 'консоль', child: 'сделка', attr: 'ТНВТ', agg: 'sum' }).find((x) => x.parentId === 'C2')!;
    expect(r).toEqual({ parentId: 'C2', value: null, children: ['D3', 'D4', 'D5'], missing: ['D5'] });
  });

  it('DoD: порог консоли краснеет независимо от порогов сделок', () => {
    const z = twoLevelZones(fixture, { parent: 'консоль', child: 'сделка', attr: 'ТНВТ', agg: 'sum' }, { max: 60 }, { max: 90 });
    // all deals ≤ 60 — ok; C1 = 95 > 90 — red; C2 = 65 — ok; D5 has no data — unknown
    expect(z.children).toEqual({ D1: 'ok', D2: 'ok', D3: 'ok', D4: 'ok', D5: 'unknown' });
    expect(z.parents).toEqual({ C1: 'red', C2: 'ok' });
  });

  it('DoD: маршрут по id случая — варианты по числу случаев; равное время — по id события', () => {
    const { routes, variants } = routesOf(fixture, 'сделка');
    expect(routes['D1']).toEqual(['приём', 'взвешивание', 'отправка']);
    expect(routes['D2']).toEqual(['приём', 'взвешивание', 'доработка', 'отправка']);
    expect(routes['D5']).toEqual([]);
    expect(variants[0]).toEqual({ route: ['приём', 'взвешивание', 'отправка'], count: 2, ids: ['D1', 'D3'] });
  });

  it('громко: висячая ссылка, дубль id, необъявленный тип, не время, мусор в значении', () => {
    const bad = (patch: (m: Ocel) => void): string => { const m = structuredClone(fixture); patch(m); return JSON.stringify(m); };
    expect(() => parseOcel(bad((m) => { m.events[0]!.relationships.push({ objectId: 'НЕТ', qualifier: '' }); }))).toThrow(/несуществующий/);
    expect(() => parseOcel(bad((m) => { m.objects.push({ ...m.objects[0]! }); }))).toThrow(/повторяется/);
    expect(() => parseOcel(bad((m) => { m.objects[0]!.type = 'рейс'; }))).toThrow(/не объявлен/);
    expect(() => parseOcel(bad((m) => { m.events[0]!.time = 'вчера'; }))).toThrow(/не время/);
    expect(() => parseOcel(bad((m) => { (m.events[1]!.attributes[0] as { value: unknown }).value = { x: 1 }; }))).toThrow(/значение/);
    expect(() => parseOcel('{')).toThrow(/не JSON/);
  });

  it('экзамен, раунд 1: режим «отчёт» — незаписанные значения и битые ссылки посчитаны, модель без них; строгий режим кричит как раньше', () => {
    const m = structuredClone(fixture);
    m.events[0]!.relationships.push({ objectId: 'НЕТ-1', qualifier: '' });
    m.objects[0]!.relationships.push({ objectId: 'НЕТ-2', qualifier: '' });
    (m.events[1]!.attributes[0] as { value: unknown }).value = null; // the weighing event's kg attribute = null
    (m.objects[3]!.attributes[0] as { value: unknown }).value = ''; // the deal's float attribute = ''
    m.objectTypes[2]!.attributes.push({ name: 'номер', type: 'string' });
    m.objects[7]!.attributes.push({ name: 'номер', value: '' }); // an empty string for a string attribute is a value
    const text = JSON.stringify(m);
    const { ocel, report } = parseOcelReport(text);
    const e2o = fixture.events.reduce((a, e) => a + e.relationships.length, 0) + 1;
    const o2o = fixture.objects.reduce((a, o) => a + o.relationships.length, 0) + 1;
    expect(report).toMatchObject({ e2o, o2o, e2oDangling: 1, o2oDangling: 1 });
    expect(report.danglingExamples).toEqual(['объект «C1» → НЕТ-2', 'событие «e1» → НЕТ-1']);
    expect({ ...report.missingValues }).toEqual({ 'взвешивание.кг': 1, 'сделка.ТНВТ': 1 });
    // the model has no broken references and no unwritten values; the string '' stays
    expect(ocel.events[0]!.relationships.map((r) => r.objectId)).toEqual(['D1', 'D2']);
    expect(ocel.objects[0]!.relationships.map((r) => r.objectId)).toEqual(['D1', 'D2']);
    expect(ocel.events[1]!.attributes).toEqual([]);
    expect(ocel.objects[3]!.attributes).toEqual([]);
    expect(ocel.objects[7]!.attributes).toEqual([{ name: 'номер', value: '' }]);
    // strict mode by default — loud, as before
    expect(() => parseOcel(text)).toThrow(/несуществующий|значение|не подходит/);
    // on a clean file the report is empty and the model equals the strict one
    const clean = parseOcelReport(JSON.stringify(fixture));
    expect(clean.report).toMatchObject({ e2oDangling: 0, o2oDangling: 0, missingValues: {} });
    expect(clean.ocel).toEqual(parseOcel(JSON.stringify(fixture)));
  });

  it('ФИНАЛ-3 (01.10): режим «отчёт» — null у НЕобъявленного атрибута не роняет лог: посчитан как незаписанный (не «оставленный»); строгий — громко', () => {
    const m = structuredClone(fixture);
    (m.events[0]!.attributes as Array<{ name: string; value: unknown }>).push({ name: 'чужое', value: null });
    const { ocel, report } = parseOcelReport(JSON.stringify(m));
    expect(ocel.events[0]!.attributes).toEqual([]);
    expect({ ...report.missingValues }).toEqual({ 'приём.чужое': 1 });
    expect({ ...report.undeclaredAttributes }).toEqual({});
    expect(() => parseOcel(JSON.stringify(m))).toThrow(/значение|не объявлен/);
  });
});

/**
 * An attribute value is a number while its type is declared string.
 * Strict checking rejected the whole log. In "report" mode: lossless → converted to string; otherwise dropped; everything is counted.
 */
describe('импорт: значение не того типа не роняет лог (режим «отчёт»)', () => {
  const withTypes = (): Ocel => {
    const m = structuredClone(fixture);
    m.eventTypes.find((t) => t.name === 'приём')!.attributes.push({ name: 'кто', type: 'string' }, { name: 'срочно', type: 'boolean' }, { name: 'когда', type: 'time' });
    m.objectTypes.find((t) => t.name === 'документ')!.attributes.push({ name: 'номер', type: 'string' }, { name: 'листов', type: 'integer' });
    return m;
  };
  const ev = (m: Ocel, id: string) => m.events.find((e) => e.id === id)!;
  const ob = (m: Ocel, id: string) => m.objects.find((o) => o.id === id)!;

  it('число и да/нет у string — строка значения, посчитано; строгий режим — громко, как раньше', () => {
    const m = withTypes();
    (ev(m, 'e1').attributes as Array<{ name: string; value: unknown }>).push({ name: 'кто', value: 0 });
    (ev(m, 'e7').attributes as Array<{ name: string; value: unknown }>).push({ name: 'кто', value: true });
    (ob(m, 'Doc1').attributes as Array<{ name: string; value: unknown }>).push({ name: 'номер', value: 17.5 });
    const text = JSON.stringify(m);
    const { ocel, report } = parseOcelReport(text);
    expect(ev(ocel, 'e1').attributes).toEqual([{ name: 'кто', value: '0' }]);
    expect(ev(ocel, 'e7').attributes).toEqual([{ name: 'кто', value: 'true' }]);
    expect(ob(ocel, 'Doc1').attributes).toEqual([{ name: 'номер', value: '17.5' }]);
    expect({ ...report.coercedValues }).toEqual({ 'приём.кто': 2, 'документ.номер': 1 });
    expect({ ...report.typeMismatchValues }).toEqual({});
    expect(report.typeExamples).toContain('приём.кто = 0 → "0" (объявлен string)');
    expect(() => parseOcel(text)).toThrow(/не подходит к типу string/);
  });

  it('не подходит иначе — значение отброшено и посчитано (boolean ← число, integer ← 1.5, time ← не-ISO, float ← «abc»)', () => {
    const m = withTypes();
    (ev(m, 'e1').attributes as Array<{ name: string; value: unknown }>).push({ name: 'срочно', value: 1 }, { name: 'когда', value: 'вчера' });
    (ev(m, 'e2').attributes[0] as { value: unknown }).value = 'abc';
    (ob(m, 'Doc1').attributes as Array<{ name: string; value: unknown }>).push({ name: 'листов', value: 1.5 });
    const { ocel, report } = parseOcelReport(JSON.stringify(m));
    expect(ev(ocel, 'e1').attributes).toEqual([]);
    expect(ev(ocel, 'e2').attributes).toEqual([]);
    expect(ob(ocel, 'Doc1').attributes).toEqual([]);
    expect({ ...report.typeMismatchValues }).toEqual({ 'приём.срочно': 1, 'приём.когда': 1, 'взвешивание.кг': 1, 'документ.листов': 1 });
    expect({ ...report.coercedValues }).toEqual({});
    expect(report.typeExamples.length).toBeLessThanOrEqual(5);
    expect(report.typeExamples).toContain('документ.листов = 1.5 не подходит к типу integer — отброшено');
  });

  it('необъявленный атрибут — значение остаётся, посчитано; строгий — громко', () => {
    const m = structuredClone(fixture);
    (ev(m, 'e3').attributes as Array<{ name: string; value: unknown }>).push({ name: 'склад', value: 'А' });
    (ob(m, 'C1').attributes as Array<{ name: string; value: unknown }>).push({ name: 'вес', value: 3 });
    const text = JSON.stringify(m);
    const { ocel, report } = parseOcelReport(text);
    expect(ev(ocel, 'e3').attributes).toEqual([{ name: 'склад', value: 'А' }]);
    expect(ob(ocel, 'C1').attributes).toEqual([{ name: 'вес', value: 3 }]);
    expect({ ...report.undeclaredAttributes }).toEqual({ 'отправка.склад': 1, 'консоль.вес': 1 });
    expect(() => parseOcel(text)).toThrow(/не объявлен в типе/);
  });

  it('примеров — не больше 5, счётчики — все случаи; пустая строка у необъявленного — значение, не «незаписанное»', () => {
    const m = withTypes();
    for (const e of m.events.filter((x) => x.type === 'приём')) (e.attributes as Array<{ name: string; value: unknown }>).push({ name: 'срочно', value: 2 }, { name: 'кто', value: 5 });
    for (const e of m.events.filter((x) => x.type === 'отправка')) (e.attributes as Array<{ name: string; value: unknown }>).push({ name: 'лишнее', value: 1 });
    (ev(m, 'e3').attributes as Array<{ name: string; value: unknown }>).push({ name: 'пусто', value: '' });
    const { ocel, report } = parseOcelReport(JSON.stringify(m));
    expect(report.typeExamples).toHaveLength(5);
    expect({ ...report.typeMismatchValues }).toEqual({ 'приём.срочно': 2 });
    expect({ ...report.coercedValues }).toEqual({ 'приём.кто': 2 });
    expect({ ...report.undeclaredAttributes }).toEqual({ 'отправка.пусто': 1, 'отправка.лишнее': 3 });
    expect({ ...report.missingValues }).toEqual({});
    expect(ev(ocel, 'e3').attributes).toEqual([{ name: 'лишнее', value: 1 }, { name: 'пусто', value: '' }]);
  });

  it('подходящие значения не трогаются: числовая строка у float остаётся как есть; чистый файл — счётчики пусты', () => {
    const m = structuredClone(fixture);
    (ev(m, 'e2').attributes[0] as { value: unknown }).value = '12.5';
    const { ocel, report } = parseOcelReport(JSON.stringify(m));
    expect(ev(ocel, 'e2').attributes).toEqual([{ name: 'кг', value: '12.5' }]);
    expect({ ...report.typeMismatchValues, ...report.coercedValues }).toEqual({});
    const clean = parseOcelReport(JSON.stringify(fixture)).report;
    expect(clean).toMatchObject({ coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [] });
  });
});

describe('Ф7: OCEL из CSV', () => {
  it('колонки object:<тип> с «;» → объекты и события; маршрут считается', async () => {
    const { parseOcelCsv } = await import('./ocel.js');
    const csv = [
      'event_id,activity,timestamp,object:сделка,object:консоль',
      'e1,приём,2026-09-01T09:00:00Z,D1;D2,',
      'e2,отправка,2026-09-01T12:00:00Z,D1,C1',
      'e3,отправка,2026-09-01T12:30:00Z,D2,C1',
    ].join('\n');
    const m = parseOcelCsv(csv);
    expect(m.objects.map((o) => `${o.type}:${o.id}`)).toEqual(['сделка:D1', 'сделка:D2', 'консоль:C1']);
    expect(routesOf(m, 'сделка').routes).toEqual({ D1: ['приём', 'отправка'], D2: ['приём', 'отправка'] });
    // JSON round trip — lossless
    expect(parseOcel(exportOcel(m))).toEqual(m);
  });

  it('громко: нет колонки, дубль события, объект меняет тип, не время', async () => {
    const { parseOcelCsv } = await import('./ocel.js');
    expect(() => parseOcelCsv('event_id,activity\ne1,a')).toThrow(/timestamp/);
    expect(() => parseOcelCsv('event_id,activity,timestamp,object:x\ne1,a,2026-01-01T00:00:00Z,o\ne1,b,2026-01-01T00:00:00Z,o')).toThrow(/повторяется/);
    expect(() => parseOcelCsv('event_id,activity,timestamp,object:x,object:y\ne1,a,2026-01-01T00:00:00Z,o,\ne2,b,2026-01-01T00:00:00Z,,o')).toThrow(/раньше был/);
    expect(() => parseOcelCsv('event_id,activity,timestamp,object:x\ne1,a,вчера,o')).toThrow(/не время/);
  });
});

describe('Ф7: маршрут не зависит от порядка событий в файле; варианты — по числу случаев', () => {
  it('события вразнобой — маршрут по времени; редкий вариант с «первым» id — не первый', () => {
    const m: Ocel = structuredClone(fixture);
    m.events.reverse();
    expect(routesOf(m, 'сделка').routes['D2']).toEqual(['приём', 'взвешивание', 'доработка', 'отправка']);
    // A0 has one rare route, but its id sorts first
    m.objects.push({ id: 'A0', type: 'сделка', attributes: [], relationships: [] });
    m.events.push({ id: 'z1', type: 'доработка', time: '2026-09-03T00:00:00Z', attributes: [], relationships: [{ objectId: 'A0', qualifier: '' }] });
    const v = routesOf(m, 'сделка').variants;
    expect(v[0]!.count).toBe(2);
    expect(v.map((x) => x.count)).toEqual([...v.map((x) => x.count)].sort((a, b) => b - a));
  });
});


describe('ревью Ф7: время моментом, типы атрибутов, дубли связей, один тип, allow-list, CSV «;»', () => {
  it('HIGH: маршрут и «последнее значение» — по моменту, не по строке (разные пояса)', () => {
    const m: Ocel = structuredClone(fixture);
    m.objects.push({ id: 'T1', type: 'сделка', attributes: [
      { name: 'ТНВТ', value: 1, time: '2026-09-05T12:00:00+03:00' }, // 09:00Z
      { name: 'ТНВТ', value: 2, time: '2026-09-05T10:00:00Z' },
    ], relationships: [] });
    m.events.push(
      { id: 't-a', type: 'приём', time: '2026-09-05T09:00:00+03:00', attributes: [], relationships: [{ objectId: 'T1', qualifier: '' }] }, // 06:00Z
      { id: 't-b', type: 'отправка', time: '2026-09-05T07:00:00Z', attributes: [], relationships: [{ objectId: 'T1', qualifier: '' }] },
    );
    expect(routesOf(m, 'сделка').routes['T1']).toEqual(['приём', 'отправка']);
    expect(objAttr(m.objects.find((o) => o.id === 'T1')!, 'ТНВТ')).toBe(2);
  });

  it('MED: число строкой — число; не объявленный атрибут и тип не тот — громко', () => {
    const m: Ocel = structuredClone(fixture);
    m.objects.find((o) => o.id === 'D2')!.attributes = [{ name: 'ТНВТ', value: '50' }];
    const r = rollup(parseOcel(JSON.stringify(m)), { parent: 'консоль', child: 'сделка', attr: 'ТНВТ', agg: 'sum' });
    expect(r[0]!.value).toBe(95);
    const bad = (patch: (x: Ocel) => void): string => { const x = structuredClone(fixture); patch(x); return JSON.stringify(x); };
    expect(() => parseOcel(bad((x) => { x.objects[2]!.attributes.push({ name: 'вес', value: 1 }); }))).toThrow(/не объявлен в типе/);
    expect(() => parseOcel(bad((x) => { x.objects[2]!.attributes[0]!.value = true; }))).toThrow(/не подходит к типу float/);
    expect(() => parseOcel(bad((x) => { (x.objects[2] as unknown as Record<string, unknown>)['лишнее'] = 1; }))).toThrow(/незнакомое поле «лишнее»/);
    expect(() => parseOcel(bad((x) => { (x.objects[0]!.relationships[0] as unknown as Record<string, unknown>)['qualifier'] = 5; }))).toThrow(/qualifier/);
    expect(() => parseOcel(bad((x) => { x.events[0]!.time = '2026-02-30T00:00:00Z'; }))).toThrow(/не время/);
    expect(() => parseOcel(bad((x) => { x.events[0]!.time = '1'; }))).toThrow(/не время/);
  });

  it('MED: событие с объектом дважды — в маршруте один раз; связь с собой и один тип родителя/ребёнка — по направлению', () => {
    const m: Ocel = structuredClone(fixture);
    m.events[1]!.relationships.push({ objectId: 'D1', qualifier: 'второй раз' });
    expect(routesOf(m, 'сделка').routes['D1']).toEqual(['приём', 'взвешивание', 'отправка']);
    const tree: Ocel = {
      objectTypes: [{ name: 'узел', attributes: [{ name: 'v', type: 'float' }] }], eventTypes: [],
      objects: [
        { id: 'P', type: 'узел', attributes: [{ name: 'v', value: 1 }], relationships: [{ objectId: 'C', qualifier: '' }, { objectId: 'P', qualifier: '' }] },
        { id: 'C', type: 'узел', attributes: [{ name: 'v', value: 100 }], relationships: [] },
      ],
      events: [],
    };
    expect(rollup(tree, { parent: 'узел', child: 'узел', attr: 'v', agg: 'sum' })).toEqual([
      { parentId: 'P', value: 100, children: ['C'], missing: [] },
      { parentId: 'C', value: 0, children: [], missing: [] },
    ]);
  });

  it('MED: CSV с разделителем «;» — id объектов через «|»; пробел после «object:» и дубль колонки', async () => {
    const { parseOcelCsv } = await import('./ocel.js');
    const m = parseOcelCsv('event_id;activity;timestamp;object: сделка\ne1;приём;2026-09-01T09:00:00Z;D1|D2');
    expect(m.objectTypes.map((t) => t.name)).toEqual(['сделка']);
    expect(m.events[0]!.relationships.map((r) => r.objectId)).toEqual(['D1', 'D2']);
    // a ";" inside a file with the ";" delimiter and no quotes — cells would shift: loud
    expect(() => parseOcelCsv('event_id;activity;timestamp;object:сделка\ne1;приём;2026-09-01T09:00:00Z;D1;D2')).toThrow(/ячеек 5 при 4 колонках/);
    expect(() => parseOcelCsv('event_id,activity,timestamp,object:x,object:x\ne1,a,2026-01-01T00:00:00Z,o,')).toThrow(/повторяется/);
    expect(() => parseOcelCsv('event_id,activity,timestamp,object:\ne1,a,2026-01-01T00:00:00Z,o')).toThrow(/без типа/);
  });
});

describe('ревью ФИНАЛА-3: время ±hh и «z», значение-массив, исполнитель-число', () => {
  it('ISO 8601: пояс «±hh» и строчная «z» — время; сравнение моментом совпадает с полной записью', () => {
    expect(isIsoTime('2026-01-01T10:00:00+03')).toBe(true);
    expect(isIsoTime('2026-01-01T10:00:00.000z')).toBe(true);
    expect(isIsoTime('2026-01-01 10:00-05')).toBe(true);
    expect(ms('2026-01-01T10:00:00+03')).toBe(ms('2026-01-01T10:00:00+03:00'));
    expect(ms('2026-01-01T10:00:00z')).toBe(ms('2026-01-01T10:00:00Z'));
    expect(ms('2026-01-01T10:00:00-05')).toBe(Date.UTC(2026, 0, 1, 15));
    expect(isIsoTime('2026-01-01T10:00:00+3')).toBe(false);
    expect(isIsoTime('2026-01-01T10:00:00+0300')).toBe(true);
    expect(isIsoTime('вчера')).toBe(false);
    const m = structuredClone(fixture);
    m.events[0]!.time = '2026-09-01T12:00:00+03';
    expect(parseOcel(JSON.stringify(m)).events[0]!.time).toBe('2026-09-01T12:00:00+03');
  });
  it('значение-массив/объект: режим «отчёт» — отброшено и посчитано; строгий — громко', () => {
    const m = structuredClone(fixture);
    (m.events[1]!.attributes[0] as { value: unknown }).value = [1, 2];
    (m.objects[2]!.attributes[0] as { value: unknown }).value = { x: 1 };
    const text = JSON.stringify(m);
    const { ocel, report } = parseOcelReport(text);
    expect(ocel.events[1]!.attributes).toEqual([]);
    expect(ocel.objects[2]!.attributes.map((a) => a.value)).toEqual([45]);
    expect({ ...report.typeMismatchValues }).toEqual({ 'взвешивание.кг': 1, 'сделка.ТНВТ': 1 });
    expect(report.typeExamples).toContain('взвешивание.кг = […] не подходит ни к одному типу — отброшено');
    expect(() => parseOcel(text)).toThrow(/значение должно быть/);
  });
  it('исполнитель: строка без пробелов, число — его строка, да/нет и прочее — пусто', () => {
    expect([actorValue(' Анна '), actorValue(42), actorValue(false), actorValue(true), actorValue(undefined), actorValue('  ')]).toEqual(['Анна', '42', '', '', '', '']);
  });
});

describe('повторное ревью ФИНАЛА-3: время без пояса — UTC; дата без часов; атрибут без value', () => {
  it('время без пояса — UTC, не пояс машины; дата без часов — полночь UTC; посчитано в отчёте', () => {
    expect(ms('2026-01-01T10:00')).toBe(Date.UTC(2026, 0, 1, 10));
    expect(ms('2026-01-01 10:00:30.5')).toBe(Date.UTC(2026, 0, 1, 10, 0, 30, 500));
    expect(isIsoTime('2026-01-01')).toBe(true);
    expect(ms('2026-01-01')).toBe(Date.UTC(2026, 0, 1));
    expect(ms('2026-01-01T10:00:00Z')).toBe(Date.UTC(2026, 0, 1, 10));
    const m = structuredClone(fixture);
    m.events[0]!.time = '2026-09-01T09:00:00';
    (m.objects[2]!.attributes[0] as { time?: string }).time = '2026-09-01T00:00';
    const { report } = parseOcelReport(JSON.stringify(m));
    expect(report.timesWithoutZone).toBe(2);
    // a date without hours is UTC per ISO/ECMAScript and does not count as "no time zone"
    const d = structuredClone(fixture);
    d.events[0]!.time = '2026-09-01';
    expect(parseOcelReport(JSON.stringify(d)).report.timesWithoutZone).toBe(0);
    expect(parseOcelReport(JSON.stringify(fixture)).report.timesWithoutZone).toBe(0);
  });
  it('атрибут без ключа value — незаписанное значение, лог читается; строгий — громко', () => {
    const m = structuredClone(fixture);
    delete (m.events[1]!.attributes[0] as { value?: unknown }).value;
    const text = JSON.stringify(m);
    const { ocel, report } = parseOcelReport(text);
    expect(ocel.events[1]!.attributes).toEqual([]);
    expect({ ...report.missingValues }).toEqual({ 'взвешивание.кг': 1 });
    expect(() => parseOcel(text)).toThrow(/значение должно быть/);
  });
});

/**
 * Local refusal instead of "all or nothing": in "report" mode
 * a defect in one record drops THAT record or field, the input is accepted, everything is counted; strict mode is loud, as before;
 * a duplicate id/type is still a refusal of the whole input (a debatable class).
 */
describe('импорт OCEL: локальный дефект — локальный отказ (режим «отчёт»)', () => {
  type Raw = Record<string, unknown> & { objects: Array<Record<string, unknown>>; events: Array<Record<string, unknown>>; objectTypes: Array<Record<string, unknown>>; eventTypes: Array<Record<string, unknown>> };
  const raw = (): Raw => JSON.parse(exportOcel(fixture)) as Raw;
  const both = (m: Raw) => ({ text: JSON.stringify(m), rep: parseOcelReport(JSON.stringify(m)) });

  it('событие без времени / время не ISO — отброшено ТОЛЬКО оно; строгий — громко', () => {
    const m = raw();
    m.events[0]!['time'] = '07.03.2024 10:00';
    delete m.events[1]!['time'];
    const { text, rep } = both(m);
    expect(rep.ocel.events.map((e) => e.id)).toEqual(fixture.events.slice(2).map((e) => e.id));
    expect({ ...rep.report.dropped }).toEqual({ 'событие с дефектом (нет id/типа/времени ISO) — отброшено': 2 });
    expect(rep.report.droppedExamples[0]).toContain('не время ISO 8601');
    expect(() => parseOcel(text)).toThrow(/не время ISO|непустая строка/);
  });

  it('время атрибута объекта не ISO — отброшен атрибут, объект остаётся', () => {
    const m = raw();
    (m.objects[2]!['attributes'] as Array<Record<string, unknown>>)[0]!['time'] = 'вчера';
    const { text, rep } = both(m);
    expect(rep.ocel.objects.find((o) => o.id === 'D1')!.attributes.map((a) => a.value)).toEqual([45]);
    expect(rep.report.dropped['атрибут объекта с дефектом — отброшен']).toBe(1);
    expect(() => parseOcel(text)).toThrow(/не время/);
  });

  it('незнакомое поле (корень, событие, атрибут, связь, тип) — пропущено и посчитано, данные целы', () => {
    const m = raw();
    m['ocel:version'] = '2.0';
    m.events[0]!['lifecycle'] = 'complete';
    (m.events[1]!['attributes'] as Array<Record<string, unknown>>)[0]!['unit'] = 'kg';
    (m.events[0]!['relationships'] as Array<Record<string, unknown>>)[0]!['weight'] = 1;
    m.objectTypes[0]!['color'] = 'red';
    const { text, rep } = both(m);
    expect(rep.ocel).toEqual(parseOcel(exportOcel(fixture)));
    expect(Object.keys(rep.report.dropped).sort()).toEqual([
      'незнакомое поле «color» в objectTypes[] — пропущено', 'незнакомое поле «lifecycle» в events[] — пропущено',
      'незнакомое поле «ocel:version» в корень — пропущено', 'незнакомое поле «unit» в events[].attributes[] — пропущено',
      'незнакомое поле «weight» в events[].relationships[] — пропущено',
    ].sort());
    expect(() => parseOcel(text)).toThrow(/незнакомое поле/);
  });

  it('тип объекта/события не объявлен — объявлен неявно, записи целы; строгий — громко', () => {
    const m = raw();
    m.objects.push({ id: 'V1', type: 'поставщик', attributes: [], relationships: [] });
    m.events.push({ id: 'e99', type: 'аудит', time: '2026-09-03T09:00:00Z', attributes: [], relationships: [{ objectId: 'V1', qualifier: '' }] });
    const { text, rep } = both(m);
    expect(rep.ocel.objectTypes.map((t) => t.name)).toContain('поставщик');
    expect(rep.ocel.eventTypes.find((t) => t.name === 'аудит')).toEqual({ name: 'аудит', attributes: [] });
    expect(rep.ocel.events.find((e) => e.id === 'e99')!.relationships).toEqual([{ objectId: 'V1', qualifier: '' }]);
    expect(rep.report.implicitTypes).toEqual(['тип объекта «поставщик»', 'тип события «аудит»']);
    expect(() => parseOcel(text)).toThrow(/не объявлен/);
  });

  it('связи: не массив — пусто у записи; квалификатор-число — его строка; связь без objectId — отброшена', () => {
    const m = raw();
    m.objects[0]!['relationships'] = { objectId: 'D1' };
    (m.events[0]!['relationships'] as Array<Record<string, unknown>>)[0]!['qualifier'] = 5;
    (m.events[0]!['relationships'] as Array<Record<string, unknown>>).push({ qualifier: 'x' });
    const { text, rep } = both(m);
    expect(rep.ocel.objects[0]!.relationships).toEqual([]);
    expect(rep.ocel.events[0]!.relationships).toEqual([{ objectId: 'D1', qualifier: '5' }, { objectId: 'D2', qualifier: '' }]);
    expect(rep.report.dropped).toMatchObject({ 'связи записи — не массив, пропущены': 1, 'квалификатор связи — не строка, взята его строка': 1, 'связь с дефектом — отброшена': 1 });
    expect(() => parseOcel(text)).toThrow(/relationships/);
  });

  it('объявления типов: атрибут с неизвестным типом — атрибут необъявлен (значение остаётся); неизвестный поток — снят', () => {
    const m = raw();
    (m.eventTypes[1]!['attributes'] as Array<Record<string, unknown>>)[0]!['type'] = 'date';
    m.objectTypes[0]!['flow'] = 'cash';
    const { text, rep } = both(m);
    expect(rep.ocel.eventTypes[1]!.attributes).toEqual([]);
    expect(rep.ocel.events.find((e) => e.id === 'e2')!.attributes).toEqual([{ name: 'кг', value: 12.5 }]);
    expect(rep.report.undeclaredAttributes['взвешивание.кг']).toBe(1);
    expect(rep.ocel.objectTypes[0]!.flow).toBeUndefined();
    expect(rep.report.dropped).toMatchObject({ 'объявление атрибута с дефектом — атрибут считается необъявленным': 1, 'поток типа неизвестен — снят': 1 });
    expect(() => parseOcel(text)).toThrow(/неизвестный тип|work \| data \| money/);
  });

  it('атрибуты записи не массив / атрибут без имени / запись не объект — локально', () => {
    const m = raw();
    m.events[1]!['attributes'] = {};
    (m.objects[2]!['attributes'] as Array<Record<string, unknown>>).push({ value: 1 });
    m.objects.push('мусор' as unknown as Record<string, unknown>);
    const { rep } = both(m);
    expect(rep.ocel.events.find((e) => e.id === 'e2')!.attributes).toEqual([]);
    expect(rep.ocel.objects.find((o) => o.id === 'D1')!.attributes).toHaveLength(2);
    expect(rep.ocel.objects).toHaveLength(fixture.objects.length);
    expect(rep.report.dropped).toMatchObject({ 'атрибуты записи — не массив, пропущены': 1, 'атрибут объекта с дефектом — отброшен': 1, 'объект с дефектом — отброшен': 1 });
  });

  it('дубли (владелец 01.10): одинаковые — схлопнуты; разные сверх порога — целиком; разные объявления типа — целиком (спорно)', () => {
    const m1 = raw(); m1.objects.push({ ...m1.objects[0]! });
    const r1 = parseOcelReport(JSON.stringify(m1));
    expect(r1.ocel.objects).toHaveLength(raw().objects.length);
    expect(r1.report.dropped).toEqual({ 'дубль id (объект) — одинаковые записи схлопнуты': 1 });
    const m2 = raw(); m2.events.push({ ...m2.events[0]! });
    expect(parseOcelReport(JSON.stringify(m2)).ocel.events).toHaveLength(raw().events.length);
    const m3 = raw(); m3.objectTypes.push({ ...m3.objectTypes[0]! });
    expect(parseOcelReport(JSON.stringify(m3)).ocel.objectTypes).toHaveLength(raw().objectTypes.length);
    // different declarations of one type — debatable (dropping a declaration = changing the cast across the whole log): refuse as a whole
    const m4 = raw(); m4.objectTypes.push({ ...m4.objectTypes[0]!, attributes: [{ name: 'zz', type: 'string' }] });
    expect(() => parseOcelReport(JSON.stringify(m4))).toThrow(/тип «.+» повторяется/);
    // a small file: one conflict > 1 % — the export is broken
    const m5 = raw(); m5.objects.push({ ...m5.objects[0]!, attributes: [{ name: 'zz', value: 'другая версия' }] });
    expect(() => parseOcelReport(JSON.stringify(m5))).toThrow(/id повторяется с разными записями у 1 из \d+ объектов \(больше порога\)/);
    // strict mode is unchanged: any duplicate is loud
    expect(() => parseOcel(JSON.stringify(m1))).toThrow(/повторяется/);
    // unreadable input — refused as a whole
    expect(() => parseOcelReport('{')).toThrow(/не JSON/);
    expect(() => parseOcelReport('{"objects": 1, "events": []}')).toThrow();
  });

  it('чистый файл: счётчики пусты, модель = строгой', () => {
    const r = parseOcelReport(exportOcel(fixture));
    expect(r.report).toMatchObject({ dropped: {}, droppedExamples: [], implicitTypes: [] });
    expect(r.ocel).toEqual(parseOcel(exportOcel(fixture)));
  });
});

describe('OCEL CSV: строка с дефектом — отказ строки (01.10)', () => {
  it('пустой id/activity, время не ISO, конфликт типа — строки в rejected, остальные читаются; лишние ячейки и дубль id — целиком', async () => {
    const { parseOcelCsvReport, parseOcelCsv } = await import('./ocel.js');
    const head = 'event_id,activity,timestamp,object:заказ,object:груз';
    const csv = [head,
      'e1,приём,2026-01-01T10:00:00Z,o1,g1',
      ',приём,2026-01-01T11:00:00Z,o2,',
      'e3,,2026-01-01T12:00:00Z,o3,',
      'e4,приём,вчера,o4,',
      'e5,отгрузка,2026-01-01T13:00:00Z,g1,',
      'e6,отгрузка,2026-01-01T14:00:00Z,o1,g1',
    ].join('\n');
    const r = parseOcelCsvReport(csv);
    expect(r.ocel.events.map((e) => e.id)).toEqual(['e1', 'e6']);
    expect(r.ocel.objects.map((o) => o.id).sort()).toEqual(['g1', 'o1']);
    expect(r.rejected.map((x) => x.line)).toEqual([3, 4, 5, 6]);
    expect(r.rejected[3]!.reason).toMatch(/объект «g1» — тип «заказ», а раньше был «груз»/);
    expect(() => parseOcelCsv(csv)).toThrow(/строка 3: пустой event_id/);
    expect(() => parseOcelCsvReport([head, 'e1,a,2026-01-01T10:00:00Z,o1,g1', 'e1,a,2026-01-01T11:00:00Z,o1,g1'].join('\n'))).toThrow(/повторяется/);
    expect(() => parseOcelCsvReport([head, 'e1,a,2026-01-01T10:00:00Z,o1,g1,лишнее'].join('\n'))).toThrow(/ячеек 6 при 5/);
  });
});

describe('OCEL CSV — замок выжившего мутанта (01.10)', () => {
  it('отказанная строка не оставляет объектов (первый объект новый, второй — с конфликтом типа)', async () => {
    const { parseOcelCsvReport } = await import('./ocel.js');
    const csv = ['event_id,activity,timestamp,object:заказ,object:груз', 'e1,a,2026-01-01T10:00:00Z,o1,g1', 'e2,a,2026-01-01T11:00:00Z,o9,o1'].join('\n');
    const r = parseOcelCsvReport(csv);
    expect(r.rejected.map((x) => x.line)).toEqual([3]);
    expect(r.ocel.objects.map((o) => o.id).sort()).toEqual(['g1', 'o1']);
  });
});
