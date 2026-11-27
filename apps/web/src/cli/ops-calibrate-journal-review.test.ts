/**
 * Ревью калибровки (25.11): `ops calibrate-journal` — люди при --write, единица модели, неполные циклы, нулевые
 * длительности, min/max без RangeError, сравнение путей. Журналы — НАСТОЯЩИМ писателем бота (`the bot's journal writer, outside this repository`
 * исполняет `_journal` из the private bot of the reference bot): `bot-journal-synth.jsonl` и краевой `bot-journal-edge.jsonl`
 * (`--edge`). Номера и люди выдуманные.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsMain } from './ops-run.js';
import { calibrateJournalApply, isImportNote, lifecycles, minMax, samePath, verifyBotJournal, type BotRec, type CalJournalResult } from './ops-calibrate-journal.js';
const verifyOk = (text: string): BotRec[] => { const v = verifyBotJournal(text); if (!v.ok) throw new Error(v.why); return v.records; };
import { exportSandbox, importSandbox, SANDBOX_SINK, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, type SandboxNet } from '../logic/sandbox.js';
import { exportLayers } from '../logic/layers/system.js';
import { layerKey } from '../logic/layers/types.js';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__');
const FIX = join(DIR, 'bot-journal-synth.jsonl');
const J = readFileSync(FIX, 'utf-8');
const EDGE = readFileSync(join(DIR, 'bot-journal-edge.jsonl'), 'utf-8');

const geoNet = (): SandboxNet => ({
  source: { lambda: 0.6, cv: 1 },
  stations: [
    { id: 'P', label: 'Приемка', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'V', prob: 1 }], approval: { share: 0.3, by: 'senior', mean: 0.2 } },
    { id: 'V', label: 'Выдача', serviceMean: 0.4, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'm1', label: 'Линия', skills: { P: 1, V: 1 } }, { id: 'm2', label: 'Линия 2', skills: { P: 1, V: 1 } }, { id: 'senior', label: 'Старший', skills: {} }],
  costs: { unitsPerWeek: 168 },
});

describe('ревью калибровки п.1: --write не теряет «Людей» и не закрепляет урезанную модель', () => {
  const people = { P: { family: 'Приём машин', critical: true }, m1: { service: true } };
  it('модель с людьми → --write → люди на месте; файл байт-в-байт, кроме правленых serviceMean/cv и их меток', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opscj-'));
    const model = join(dir, 'net.json'); const jf = join(dir, 'j.jsonl');
    // файл в каноне конструктора (импорт задаёт порядок ключей — так пишет его и сам конструктор)
    const before = exportSandbox(importSandbox(exportSandbox(geoNet())).net, { P: { x: 10, y: 20 } }, people);
    writeFileSync(model, before); writeFileSync(jf, J);
    const out: string[] = [];
    expect(await opsMain(['calibrate-journal', jf, '--model', model, '--write'], () => {}, (s) => out.push(s))).toBe(0);
    const doc = JSON.parse(out.join('')) as { result: CalJournalResult };
    expect(doc.result.written).toBe(true);
    const after = readFileSync(model, 'utf-8');
    expect(importSandbox(after).people).toEqual(people);
    // ожидаемое: исходный файл, где заменены ТОЛЬКО правленые числа и добавлены их метки
    const exp = JSON.parse(before) as { net: SandboxNet };
    const got = JSON.parse(after) as { net: SandboxNet };
    const p = exp.net.stations.find((s) => s.id === 'P')!; const gp = got.net.stations.find((s) => s.id === 'P')!;
    expect(gp.serviceMean).not.toBe(p.serviceMean);
    p.serviceMean = gp.serviceMean; p.serviceCv = gp.serviceCv;
    expect(Object.keys(got.net.params ?? {}).sort()).toEqual(['P.serviceCv', 'P.serviceMean']);
    exp.net.params = got.net.params;
    expect(after).toBe(JSON.stringify(exp, null, 2));
  });

  it('импорт отбросил часть модели — --write отказывает с перечнем, модель не тронута; --net-out пишется', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opscj-'));
    const model = join(dir, 'net.json'); const jf = join(dir, 'j.jsonl');
    const before = JSON.stringify({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net: geoNet(), positions: {}, people: { ...people, НЕТ: { family: 'x' } } }, null, 2);
    writeFileSync(model, before); writeFileSync(jf, J);
    const out: string[] = [];
    expect(await opsMain(['calibrate-journal', jf, '--model', model, '--write', '--net-out', join(dir, 'p.json')], () => {}, (s) => out.push(s))).toBe(0);
    expect(readFileSync(model, 'utf-8')).toBe(before);
    const doc = JSON.parse(out.join('')) as { result: CalJournalResult; warnings: Array<{ code: string; text: string }> };
    expect(doc.result.written).toBe(false);
    expect(doc.warnings.find((x) => x.code === 'E_WRITE')!.text).toMatch(/урезанную модель не закрепляю: импорт отбросил часть модели — «Люди»: «НЕТ»/);
    expect(doc.warnings.map((x) => x.code)).toContain('E_IMPORT');
    expect(importSandbox(readFileSync(join(dir, 'p.json'), 'utf-8')).people).toEqual(people);
  });
});

describe('ревью калибровки п.2: serviceMean — в единице модели', () => {
  const withUnit = (u: number | undefined): SandboxNet => { const n = geoNet(); if (u === undefined) delete n.costs; else n.costs = { unitsPerWeek: u }; return n; };
  const run = (u: number | undefined) => calibrateJournalApply(J, exportSandbox(withUnit(u)), { tz: 0 });
  const meanOf = (x: CalJournalResult) => x.changes.find((c) => c.field === 'serviceMean')!.to;
  it('минуты — в 60 раз больше часов; дни — в 24 раза меньше; cv тот же', () => {
    const h = run(168).doc.result!; const m = run(10080).doc.result!; const d = run(7).doc.result!;
    expect(meanOf(m) / meanOf(h)).toBeCloseTo(60, 2);
    expect(meanOf(h) / meanOf(d)).toBeCloseTo(24, 2);
    expect(meanOf(m)).toBeGreaterThan(25); // ≈ 40 мин, а не ≈ 0,67
    expect(m.modelUnit).toEqual({ unitsPerWeek: 10080, short: 'мин', perHour: 60, assumed: false });
    expect(m.changes.find((c) => c.field === 'serviceCv')!.to).toBe(h.changes.find((c) => c.field === 'serviceCv')!.to);
    expect(importSandbox(run(10080).netOut!).net.stations[0]!.serviceMean).toBe(meanOf(m));
  });

  it('неизвестная единица — отказ; не записана — час громко и без --write', async () => {
    const r = run(60);
    expect(r.doc.status).toBe('refused');
    expect(r.doc.errors[0]!.code).toBe('E_TIME_UNIT');
    expect(r.netOut).toBeUndefined();
    const a = run(undefined);
    expect(a.doc.result!.modelUnit.assumed).toBe(true);
    expect(a.doc.warnings.map((w) => w.code)).toContain('E_TIME_UNIT');
    const dir = mkdtempSync(join(tmpdir(), 'opscj-'));
    const model = join(dir, 'net.json'); const text = exportSandbox(withUnit(undefined));
    writeFileSync(model, text); writeFileSync(join(dir, 'j.jsonl'), J);
    const out: string[] = [];
    expect(await opsMain(['calibrate-journal', join(dir, 'j.jsonl'), '--model', model, '--write'], () => {}, (s) => out.push(s))).toBe(0);
    expect(readFileSync(model, 'utf-8')).toBe(text);
    const doc = JSON.parse(out.join('')) as { warnings: Array<{ code: string; text: string }> };
    expect(doc.warnings.find((w) => w.code === 'E_WRITE')!.text).toMatch(/единица времени модели не записана/);
    // Б-533: отказ говорит, что сделать — задать единицу (где и какими числами)
    for (const code of ['E_WRITE', 'E_TIME_UNIT']) expect(doc.warnings.find((w) => w.code === code)!.text).toContain('задайте единицу: в конструкторе «Цены находок» → «единица времени» или в файле net.costs.unitsPerWeek (168 — часы, 10080 — минуты');
  });
});

describe('ревью калибровки п.3, п.6: краевой журнал настоящего писателя', () => {
  const edgeNet = (): SandboxNet => {
    const n = geoNet();
    n.stations[1]!.out = [{ to: 'W', prob: 1 }];
    n.stations.push({ id: 'W', label: 'Мойка', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    return n;
  };
  const edge = () => {
    const r = calibrateJournalApply(EDGE, exportSandbox(edgeNet()), { tz: 0 });
    if (r.doc.status !== 'ok') throw new Error(JSON.stringify(r.doc.errors));
    return r;
  };

  it('начало неизвестно — не в ожидании; работа — если взятие видно; самостарт — в работе; копии ↻N*/↻N→ — сегодняшние', () => {
    const r = edge();
    expect(r.doc.status).toBe('ok');
    const p = r.doc.result!.kinds.find((k) => k.kind === 'приёмка')!;
    const cyc = new Map(lifecycles(verifyOk(EDGE)).cycles.map((c) => [c.task, c]));
    const seen = (id: string) => [cyc.get(id)!.seenFromBirth, cyc.get(id)!.takeSeen];
    // Б-530 (замок): S1 (self_start до якоря) — бот создал её сам: рождение видно, работа в счёт, в очереди не ждала.
    expect(seen('S1')).toEqual([true, true]);
    // начало неизвестно: b1 (до якоря сразу started) и c2↻2 (перенос в работе) — ни ожидания, ни работы (takeUnknown)
    expect([seen('b1'), seen('c2↻2')]).toEqual([[false, false], [false, false]]);
    // Б-534 (решение владельца — измеримое не выбрасываем): перенос в очереди c1↻2 и a1 (до якоря первая запись accepted —
    // взята из пула, жившего до журнала; ревью calfix2 LOW 1) — взятие видно: работа в счёт, ожидание нет
    expect([seen('c1↻2'), seen('a1')]).toEqual([[false, true], [false, true]]);
    // ревью calfix2 MED: копии перенесённой — отказ в пул «X↻2*» и передача «Y↻2→» — рождены сегодня, в очереди: всё в счёт
    expect([seen('X↻2*'), seen('Y↻2→')]).toEqual([[true, true], [true, true]]);
    // 14 циклов; начало неизвестно — b1, a1, c1↻2, c2↻2, c3↻2, X↻2, Y↻2 (7), из них взятие не видно — b1, c2↻2 (2);
    // ожидание — f1, o1, o2, X↻2*, Y↻2→ (q1 не взята); работа — f1 30, S1 20, a1 20, c1↻2 13⅓, X↻2* 25, Y↻2→ 10 мин
    expect([p.cycles, p.bornBefore, p.takeUnknown, p.openAtEnd, p.wait.n, p.work.n]).toEqual([14, 7, 2, 3, 5, 6]);
    expect(p.work.median).toBe(0.3333);
    // после суточного якоря задача без «↻» родилась в журнале: start_trip (сразу started, без self_start) — в работе
    const q = r.doc.result!.kinds.find((k) => k.kind === 'обслуживание')!;
    expect([q.cycles, q.bornBefore, q.wait.n, q.work.n, q.work.median]).toEqual([1, 0, 0, 1, 0.5]);
    // не закрыто к концу — o1, o2 и c3↻2 (перенос в очереди, взятие видно — его незакрытость тоже названа);
    // ревью calfix2 LOW 3: Y↻2 передана (transferred) — цикл закрыт, не «не закрыто к концу»
    expect(cyc.get('Y↻2')!.closeState).toBe('transferred');
    expect(r.doc.warnings.find((x) => x.code === 'E_OPEN_AT_END')!.text).toBe('вид «приёмка»: не закрыто к концу журнала — 3; в работу не вошли, время работы может быть занижено');
    expect(r.doc.warnings.map((x) => x.code)).not.toContain('E_NO_ANCHOR'); // якорь есть
  });

  it('ревью calfix2 LOW 2: якоря нет — почему задачи ушли в «начало неизвестно», сказано (E_NO_ANCHOR)', () => {
    // тот же журнал без суточного якоря — обрезан до записи anchor (цепочка до неё цела)
    const lines = EDGE.replace(/\r/g, '').split('\n');
    const cut = lines.slice(0, lines.findIndex((l) => l.includes('"ev": "anchor"'))).join('\n') + '\n';
    const r = calibrateJournalApply(cut, exportSandbox(edgeNet()), { tz: 0 });
    expect(r.doc.status).toBe('ok');
    const w = r.doc.warnings.find((x) => x.code === 'E_NO_ANCHOR')!.text;
    expect(w).toMatch(/^в журнале нет суточного якоря \(anchor — пишет смена дня бота\): задачу, чья первая запись не pool и не self_start, не отличить от жившей до журнала — начало неизвестно у 2;/);
    // а синтетический журнал без якоря, где всё родилось в пуле или self_start, — без предупреждения
    expect(calibrateJournalApply(J, exportSandbox(geoNet()), { tz: 0 }).doc.warnings.map((x) => x.code)).not.toContain('E_NO_ANCHOR');
  });

  it('все длительности 0 — serviceMean 0 не пишется, «мало данных: нулевые длительности»', () => {
    const r = edge();
    const m = r.doc.result!.kinds.find((k) => k.kind === 'мойка')!;
    expect([m.step, m.work.n, m.work.mean]).toEqual(['W', 20, 0]);
    expect(r.doc.result!.changes).toEqual([]);
    expect(r.netOut).toBeUndefined();
    expect(r.doc.warnings.find((x) => x.code === 'E_ZERO_DATA')!.text).toMatch(/^шаг «W»: мало данных — у всех 20 закрытых работ длительность 0/);
  });

  it('min/max циклом: 300 тыс. отметок — без RangeError', () => {
    const xs = Array.from({ length: 300_000 }, (_v, i) => 1_795_507_200 + ((i * 7919) % 300_000));
    expect(() => Math.max(...xs)).toThrow(RangeError);
    expect(minMax(xs)).toEqual({ min: 1_795_507_200, max: 1_795_507_200 + 299_999 });
  });

  it('--out/--net-out = модель без учёта регистра на Windows; на posix регистр различается', async () => {
    expect(samePath('C:/x/NET.json', 'c:/x/net.json', 'win32')).toBe(true);
    expect(samePath('/x/NET.json', '/x/net.json', 'linux')).toBe(false);
    if (process.platform === 'win32') {
      const out: string[] = [];
      expect(await opsMain(['calibrate-journal', FIX, '--model', 'x.json', '--net-out', 'X.JSON'], () => {}, (s) => out.push(s))).toBe(2);
      expect((JSON.parse(out.join('')) as { errors: Array<{ text: string }> }).errors[0]!.text).toMatch(/совпадает с моделью/);
    }
  });
});

describe('Б-531 (ревью фиксов калибровки, HIGH): --write не теряет слои (поле `layers` конструктора)', () => {
  it('файл со слоями (реестр, финансы, «Люди») → --write → `layers` на месте байт-в-байт, правлены только числа шага', async () => {
    // вход — тем же путём, что выгрузка конструктора (sandbox-store `exportJson`): сцена exportSandbox + `layers` из
    // exportLayers последним полем
    const sys = 'draft';
    const finding = { id: 'f1', title: 'Реквизиты руками', kind: 'loss', channel: 'money', lossPerMonth: { best: 1, typical: 2, worst: 3 }, protocol: { observed: 'x', where: ['P'], evidence: [{ kind: 'log', note: 'n' }] }, status: 'open' };
    const layers = exportLayers({
      [layerKey(sys, 'registry', '@system')]: { 'finding:f1': JSON.stringify(finding) },
      [layerKey(sys, 'finance', 'P')]: { unitCost: 42 },
      [layerKey(sys, 'people', 'P')]: { family: 'Приём машин', critical: true },
    }, sys);
    expect(Object.keys(layers).sort()).toEqual(['finance', 'people', 'registry']);
    const scene = exportSandbox(importSandbox(exportSandbox(geoNet())).net, {}, { P: { family: 'Приём машин', critical: true } });
    const before = JSON.stringify({ ...(JSON.parse(scene) as object), layers }, null, 2);
    const dir = mkdtempSync(join(tmpdir(), 'opscj-'));
    const model = join(dir, 'net.json'); const jf = join(dir, 'j.jsonl');
    writeFileSync(model, before); writeFileSync(jf, J);
    const out: string[] = [];
    expect(await opsMain(['calibrate-journal', jf, '--model', model, '--write'], () => {}, (s) => out.push(s))).toBe(0);
    expect((JSON.parse(out.join('')) as { result: CalJournalResult }).result.written).toBe(true);
    const after = JSON.parse(readFileSync(model, 'utf-8')) as Record<string, unknown> & { net: SandboxNet };
    expect(after['layers']).toEqual(layers);
    expect(Object.keys(after)).toEqual(Object.keys(JSON.parse(before) as object)); // порядок полей — как у конструктора
    const exp = JSON.parse(before) as { net: SandboxNet };
    const p = exp.net.stations.find((x) => x.id === 'P')!; const gp = after.net.stations.find((x) => x.id === 'P')!;
    expect(gp.serviceMean).not.toBe(p.serviceMean);
    p.serviceMean = gp.serviceMean; p.serviceCv = gp.serviceCv; exp.net.params = after.net.params;
    expect(readFileSync(model, 'utf-8')).toBe(JSON.stringify(exp, null, 2));
  });
});

describe('Б-532 (ревью фиксов калибровки, MED): --write блокируют только потери импорта, не пояснения', () => {
  // метка «замер» шага V без числа замера (`at`) — старый файл или собранный руками: импорт привязывает её к числу файла
  // и ПОЯСНЯЕТ это («метки без своего числа…»); ничего не теряется
  const withNote = (): SandboxNet => ({ ...geoNet(), params: { 'V.serviceMean': { tag: 'measured', sources: [{ kind: 'log', note: 'хронометраж' }] } } });
  const run = async (file: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'opscj-'));
    const model = join(dir, 'net.json'); const jf = join(dir, 'j.jsonl');
    writeFileSync(model, file); writeFileSync(jf, J);
    const out: string[] = [];
    expect(await opsMain(['calibrate-journal', jf, '--model', model, '--write'], () => {}, (s) => out.push(s))).toBe(0);
    return { doc: JSON.parse(out.join('')) as { result: CalJournalResult; warnings: Array<{ code: string; text: string }> }, after: readFileSync(model, 'utf-8') };
  };

  it('только пояснение импорта («метки без своего числа») — --write применяется, пояснение названо', async () => {
    const { doc, after } = await run(exportSandbox(withNote()));
    expect(doc.result.written).toBe(true);
    expect(doc.warnings.map((w) => w.code)).not.toContain('E_WRITE');
    expect(doc.warnings.find((w) => w.code === 'E_IMPORT')!.text).toMatch(/^при загрузке модели: метки без своего числа \(V\.serviceMean\)/);
    expect(importSandbox(after).net.params?.['V.serviceMean']?.tag).toBe('measured'); // метка не потеряна
  });

  it('все три пояснения импорта (текст — от самого importSandbox) не блокируют; потери — блокируют', async () => {
    const net = withNote() as SandboxNet & { idSeq?: unknown };
    net.params = { ...net.params, 'P.to.ZZ': { tag: 'measured' } }; // метка доли без такого перехода — названа, остаётся
    net.idSeq = -1; // битый счётчик id — восстанавливается
    const imp = importSandbox(exportSandbox(net));
    expect(imp.warnings.map((w) => w.split(/[ :(]/)[0] + ':' + String(isImportNote(w)))).toEqual(['net.idSeq:true', 'метки:true', 'метки:true']);
    expect(imp.net.params?.['P.to.ZZ']).toBeDefined();
    const { doc } = await run(exportSandbox(net));
    expect(doc.result.written).toBe(true);
    const lossy = importSandbox(JSON.stringify({ ...(JSON.parse(exportSandbox(geoNet())) as object), заметки: 'x' }));
    expect(lossy.warnings.map(isImportNote)).toEqual([false]);
  });

  it('пояснение + настоящая потеря (поле файла не загружено) — --write отказывает, в причине только потеря', async () => {
    const file = JSON.stringify({ ...(JSON.parse(exportSandbox(withNote())) as object), заметки: 'x' }, null, 2);
    const { doc, after } = await run(file);
    expect(doc.result.written).toBe(false);
    expect(after).toBe(file);
    const w = doc.warnings.find((x) => x.code === 'E_WRITE')!.text;
    expect(w).toMatch(/импорт отбросил часть модели — поля файла не загружены: заметки/);
    expect(w).not.toMatch(/метки без своего числа/);
    expect(doc.warnings.filter((x) => x.code === 'E_IMPORT').map((x) => x.text.split(':')[0])).toEqual(['модель загружена не целиком', 'при загрузке модели']);
  });
});
