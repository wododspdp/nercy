/** Б1: одно «откуда число» — метка числа и журнал сведены в одну запись; источник и уверенность как у переменных. */
import { describe, it, expect } from 'vitest';
import { originOf, journalOf, tagOf, sameJournalNumber, markJournalNumbers } from './origin.js';
import { marksNote, assumedCount, gapCount } from './param-marks.js';
import { paramRanges } from './sensitivity.js';
import { freeParams } from './calibration.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { ParamMarksEditorView } from '../components/designer/layers-ui.js';
import { parseParams, setMark, sourceProblem, stampLogMarks, dropGaps, retagMark, sameMarkedNumber, paramValue } from './param-marks.js';
import { importSandbox, exportSandbox } from './sandbox.js';
import { paramRelSe, listSensitivityParams, rangeArms, runTornado, shiftedText } from './sensitivity.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const est = (value: number, half: number, n = 100) => ({ value, ci: { lo: value - half, hi: value + half }, n });
const prov = (stations: unknown[]): SandboxNet['provenance'] =>
  ({ kind: 'log-import', records: 100, window: { from: 0, to: 100 }, stations, assumptions: [], diagnoses: [] }) as unknown as SandboxNet['provenance'];
const net = (over: Partial<SandboxNet> = {}): SandboxNet => ({
  source: { lambda: 0.8, cv: 1.2, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  ...over,
});

describe('originOf: журнал', () => {
  it('без метки и без журнала — происхождение неизвестно, черновик', () => {
    const o = originOf(net(), 'S1.serviceMean');
    expect(o.tag).toBeUndefined();
    expect(o.sources).toEqual([]);
    expect(o.confidence).toBe('draft');
    expect(o.journalNote).toMatch(/нет журнала/);
  });
  it('оценка журнала у числа — «замер», источник «журнал», подтверждено; SE = (hi−lo)/4', () => {
    const o = originOf(net({ provenance: prov([{ id: 'S2', logNode: 'S2', records: 100, serviceMean: est(0.6, 0.06) }]) }), 'S2.serviceMean');
    expect(o.tag).toBe('measured');
    expect(o.sources).toEqual([{ kind: 'log', note: 'журнал: n=100' }]);
    expect(o.confidence).toBe('confirmed');
    expect(o.journal!.se).toBeCloseTo(0.03, 12);
  });
  it('число поправили руками после импорта — интервал журнала к нему не относится', () => {
    const n0 = net({ provenance: prov([{ id: 'S2', logNode: 'S2', records: 100, serviceMean: est(0.6, 0.06) }]) });
    const n: SandboxNet = { ...n0, stations: n0.stations.map((s) => (s.id === 'S2' ? { ...s, serviceMean: 0.9 } : s)) };
    const o = originOf(n, 'S2.serviceMean');
    expect(o.journal).toBeUndefined();
    expect(o.tag).toBeUndefined();
    expect(o.journalNote).toMatch(/правлено после импорта/);
  });
  it('разница в пределах округления (0.1 %) — то же число', () => {
    const n0 = net({ provenance: prov([{ id: 'S2', logNode: 'S2', records: 100, serviceMean: est(0.6, 0.06) }]) });
    const n: SandboxNet = { ...n0, stations: n0.stations.map((s) => (s.id === 'S2' ? { ...s, serviceMean: 0.6003 } : s)) };
    expect(originOf(n, 'S2.serviceMean').journal).toBeDefined();
  });
  it('cv входа — у ВХОДНОГО шага, а не у первого шага с оценкой', () => {
    const n = net({
      source: { lambda: 0.8, cv: 1.2, route: 'S2' },
      provenance: prov([
        { id: 'S1', logNode: 'S1', records: 5, arrivalCv: est(3, 2.5, 5) },
        { id: 'S2', logNode: 'S2', records: 100, arrivalCv: est(1.2, 0.12) },
      ]),
    });
    expect(originOf(n, 'source.cv').journal!.n).toBe(100);
  });
  it('λ входа — у входного шага; входа в журнале нет — «допущено»', () => {
    const n = net({ provenance: prov([{ id: 'S2', logNode: 'S2', records: 100, lambda: { ...est(0.8, 0.08), window: 100 } }]) });
    expect(originOf(n, 'source.lambda').journal).toBeUndefined();
    expect(journalOf(n, 'source.lambda', 0.8).note).toMatch(/входной шаг S1 в журнале не встречался/);
  });
  it('люди журналом не меряются — даже при наблюдённой одновременности', () => {
    const n = net({ provenance: prov([{ id: 'S1', logNode: 'S1', records: 100, observedConcurrency: 3 }]) });
    const o = originOf(n, 'S1.servers');
    expect(o.journal).toBeUndefined();
    expect(o.journalNote).toMatch(/людей журнал не меряет/);
  });
  it('метка главнее журнала по тегу; источник «журнал» добавляется один раз', () => {
    const n = net({
      provenance: prov([{ id: 'S2', logNode: 'S2', records: 100, serviceMean: est(0.6, 0.06) }]),
      params: { 'S2.serviceMean': { tag: 'interview', sources: [{ kind: 'log', note: 'свой' }] } },
    });
    const o = originOf(n, 'S2.serviceMean');
    expect(o.tag).toBe('interview');
    expect(o.sources).toEqual([{ kind: 'log', note: 'свой' }]);
  });
});

describe('originOf: уверенность как у переменных', () => {
  const with1 = (mark: NonNullable<SandboxNet['params']>[string]) => originOf(net({ params: { 'S1.serviceMean': mark } }), 'S1.serviceMean');
  it('одно интервью — черновик; интервью + документ — подтверждено; «решено» — решено', () => {
    expect(with1({ tag: 'interview', sources: [{ kind: 'interview' }] }).confidence).toBe('draft');
    expect(with1({ tag: 'interview', sources: [{ kind: 'interview' }, { kind: 'interview' }] }).confidence).toBe('draft');
    expect(with1({ tag: 'interview', sources: [{ kind: 'interview' }, { kind: 'document' }] }).confidence).toBe('confirmed');
    expect(with1({ tag: 'assumed', decided: true }).confidence).toBe('decided');
  });
  it('«не задано» не бывает подтверждённым — даже «решено» и с двумя источниками', () => {
    expect(with1({ tag: 'gap', decided: true, sources: [{ kind: 'interview' }, { kind: 'log' }] }).confidence).toBe('draft');
  });
  it('старый текст источника — заметка, в уверенность не идёт (вид неизвестен)', () => {
    const o = with1({ tag: 'measured', source: 'склад, замер 3 дня' });
    expect(o.note).toBe('склад, замер 3 дня');
    expect(o.sources).toEqual([]);
    expect(o.confidence).toBe('draft');
  });
});

describe('метка числа: источники в формате паспорта', () => {
  it('разбор: годные источники и «решено» сохраняются, битые — названы и отброшены по одному', () => {
    const w: string[] = [];
    const out = parseParams({
      'S1.serviceMean': {
        tag: 'interview',
        decided: true,
        sources: [
          { kind: 'interview', note: 'начальник смены', date: '2026-11-07', role: 'смена', extra: 'x' },
          { kind: 'gossip' },
          { kind: 'document', date: '07.11.2026' },
          { kind: 'document', note: 'пароль: Qwerty12345' },
        ],
      },
      'S2.serviceMean': { tag: 'assumed', decided: 'yes' },
    }, w)!;
    expect(out['S1.serviceMean']!.sources).toEqual([{ kind: 'interview', note: 'начальник смены', date: '2026-11-07', role: 'смена' }]);
    expect(out['S1.serviceMean']!.decided).toBe(true);
    expect(out['S2.serviceMean']!.decided).toBeUndefined();
    expect(w.filter((x) => x.includes('sources['))).toHaveLength(3);
    expect(w.join(' ')).not.toMatch(/Qwerty12345/);
  });
  it('setMark: битый источник — ошибка, ничего не записано', () => {
    expect(() => setMark(net(), 'S1.serviceMean', { tag: 'interview', sources: [{ kind: 'gossip' as never }] })).toThrow(/вид источника/);
    expect(() => setMark(net(), 'S1.serviceMean', { tag: 'interview', sources: [{ kind: 'interview', role: 'x'.repeat(201) }] })).toThrow(/до 200/);
  });
  it('setMark: источники и «решено» записываются, пустой список — не пишется', () => {
    const n = setMark(net(), 'S1.serviceMean', { tag: 'interview', sources: [{ kind: 'interview', role: 'диспетчер' }], decided: true });
    // ревью 0a9bb7b: метка с источником помнит своё число
    expect(n.params!['S1.serviceMean']).toEqual({ tag: 'interview', sources: [{ kind: 'interview', role: 'диспетчер' }], decided: true, at: paramValue(net(), 'S1.serviceMean') });
    expect(setMark(net(), 'S1.serviceMean', { tag: 'assumed', sources: [] }).params!['S1.serviceMean']).toEqual({ tag: 'assumed' });
  });
});

describe('анализ «Идти МЕРЯТЬ» читает журнал через originOf', () => {
  it('τ поправлено руками после импорта — SE журнала больше не приписывается', () => {
    const n0 = net({ provenance: prov([{ id: 'S2', logNode: 'S2', records: 100, serviceMean: est(0.6, 0.06) }]) });
    const p = (n: SandboxNet) => listSensitivityParams(n).find((x) => x.id === 'S2.tau')!;
    expect(paramRelSe(n0, p(n0)).relSe).toBeCloseTo(0.05, 12);
    const n: SandboxNet = { ...n0, stations: n0.stations.map((s) => (s.id === 'S2' ? { ...s, serviceMean: 0.9 } : s)) };
    const r = paramRelSe(n, p(n));
    expect(Number.isNaN(r.relSe)).toBe(true);
    expect(r.note).toMatch(/правлено после импорта/);
  });
  it('cv входа — SE входного шага', () => {
    const n = net({
      source: { lambda: 0.8, cv: 1.2, route: 'S2' },
      provenance: prov([
        { id: 'S1', logNode: 'S1', records: 5, arrivalCv: est(1.2, 1.0, 5) },
        { id: 'S2', logNode: 'S2', records: 100, arrivalCv: est(1.2, 0.12) },
      ]),
    });
    const p = listSensitivityParams(n).find((x) => x.kind === 'sourceCv')!;
    expect(paramRelSe(n, p).relSe).toBeCloseTo(0.06 / 1.2, 12);
  });
});

// ревью b873162 / c7f592e
describe('Б1 — ревью шага 1', () => {
  it('метка «из журнала» при поправленном числе: журнал снят, «замер» → «условно», черновик, причина названа', () => {
    const mark = { tag: 'measured' as const, sources: [{ kind: 'log' as const, note: 'журнал: 40 визитов' }], at: 0.5 };
    const same = originOf(net({ params: { 'S1.serviceMean': mark } }), 'S1.serviceMean');
    expect(same.tag).toBe('measured');
    expect(same.confidence).toBe('confirmed');
    const n0 = net({ params: { 'S1.serviceMean': mark } });
    const n: SandboxNet = { ...n0, stations: n0.stations.map((x) => (x.id === 'S1' ? { ...x, serviceMean: 5 } : x)) };
    const o = originOf(n, 'S1.serviceMean');
    expect(o.tag).toBe('assumed');
    expect(o.sources).toEqual([]);
    expect(o.confidence).toBe('draft');
    expect(o.staleNote).toMatch(/правлено после журнала/);
  });
  it('stampLogMarks: метка с источником (журнал или ручной) запоминает своё число; без источников и не замер — не трогает', () => {
    const n0 = net({ params: { 'S1.serviceMean': { tag: 'measured', sources: [{ kind: 'log' }] }, 'S2.serviceMean': { tag: 'interview', sources: [{ kind: 'interview', role: 'склад' }] }, 'S2.serviceCv': { tag: 'interview', source: 'Анна' } } });
    const n = stampLogMarks(n0);
    expect(n.params!['S1.serviceMean']!.at).toBe(0.5);
    // ревью 0a9bb7b: ручные источники тоже о конкретном числе
    expect(n.params!['S2.serviceMean']!.at).toBe(paramValue(n0, 'S2.serviceMean'));
    expect(n.params!['S2.serviceCv']!.at).toBeUndefined();
  });
  it('«at» переживает разбор и запись', () => {
    const w: string[] = [];
    expect(parseParams({ 'S1.serviceMean': { tag: 'measured', at: 0.5 } }, w)!['S1.serviceMean']!.at).toBe(0.5);
    expect(setMark(net(), 'S1.serviceMean', { tag: 'measured', at: 0.5 }).params!['S1.serviceMean']!.at).toBe(0.5);
  });
  it('вид источника в сообщении не печатается (в нём может прийти секрет)', () => {
    const why = sourceProblem({ kind: 'пароль: Qwerty12345' })!;
    expect(why).toMatch(/вид источника неизвестен/);
    expect(why).not.toMatch(/Qwerty12345/);
  });
  it('dropGaps: число владельца не наследует «решено» и источники заглушки', () => {
    const n = dropGaps(net({ params: { 'S1.serviceMean': { tag: 'gap', decided: true, lo: 0.3, hi: 0.9, sources: [{ kind: 'interview' }, { kind: 'document' }], at: 1 } } }), ['S1.serviceMean']);
    expect(n.params!['S1.serviceMean']).toEqual({ tag: 'assumed', lo: 0.3, hi: 0.9 });
  });
  it('интервал журнала нулевой ширины — SE неизвестна (NaN), не «измерено идеально»', () => {
    const n = net({ provenance: prov([{ id: 'S2', logNode: 'S2', records: 100, serviceMean: est(0.6, 0) }]) });
    expect(Number.isNaN(originOf(n, 'S2.serviceMean').journal!.se)).toBe(true);
    const p = listSensitivityParams(n).find((x) => x.id === 'S2.tau')!;
    expect(Number.isNaN(paramRelSe(n, p).relSe)).toBe(true);
  });
  it('вилка-точка, равная числу с точностью float: плеч нет и в исполнителе, эластичность не считается', () => {
    expect(rangeArms(0.1 + 0.2, { lo: 0.3, hi: 0.3 }, false)).toMatchObject({ down: 0, up: 0 });
    // база чуть НИЖЕ края (0.7−0.4 = 0.29999999999999993): верхний край — это база, плеча вверх нет
    expect(rangeArms(0.7 - 0.4, { lo: 0.3, hi: 0.3 }, false)).toMatchObject({ down: 0, up: 0 });
    const one = rangeArms(0.7 - 0.4, { lo: 0.2, hi: 0.3 }, false);
    expect(one.up).toBe(0);
    expect(one.down).toBeLessThan(0);
    const n0 = net({ params: { 'S2.serviceMean': { tag: 'assumed', lo: 0.3, hi: 0.3 } } });
    const n: SandboxNet = { ...n0, stations: n0.stations.map((x) => (x.id === 'S2' ? { ...x, serviceMean: 0.1 + 0.2 } : x)) };
    const rep = runTornado(n, { seed: 11, R: 4, warmup: 200, horizon: 2000, metric: 'leadMean', useRanges: true, maxParams: 8 });
    const e = rep.entries.find((x) => x.param.id === 'S2.tau');
    expect(e === undefined || !Number.isFinite(e.elasticity)).toBe(true);
  }, 120_000);
  it('печать сдвига: края различимы и между собой (0.6101…0.6102 — не «0.61…0.61»)', () => {
    const t = shiftedText({ paramId: 'x', label: 'x', value: 0.5, lo: 0.6101, hi: 0.6102, inTornado: true });
    expect(t).toMatch(/вилка 0[.,]6101…0[.,]6102/);
  });
});

// ревью a5061b5 (adversarial): «замер» помнит своё число на всех путях, не только у ops discover
describe('Б1 — ревью a5061b5', () => {
  const edit = (n: SandboxNet, id: string, patch: Record<string, number>): SandboxNet =>
    ({ ...n, stations: n.stations.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  const load = (n: SandboxNet) => importSandbox(exportSandbox(n));

  it('файл без at: при загрузке «замер» привязан к числу файла и это названо; правка → «условно»', () => {
    const r = load(net({ params: { 'S1.serviceMean': { tag: 'measured', sources: [{ kind: 'log' }] } } }));
    expect(r.net.params!['S1.serviceMean']!.at).toBe(0.5);
    expect(r.warnings.some((w) => /без своего числа \(S1\.serviceMean\)/.test(w))).toBe(true);
    const o = originOf(edit(r.net, 'S1', { serviceMean: 5 }), 'S1.serviceMean');
    expect(o.tag).toBe('assumed');
    expect(o.confidence).toBe('draft');
  });
  it('метка до Б1 (замер, текст источника): тоже привязана; после правки — «условно», текст остаётся (вид неизвестен)', () => {
    const r = load(net({ params: { 'S1.serviceMean': { tag: 'measured', source: 'журнал: 40 визитов' } } }));
    const o = originOf(edit(r.net, 'S1', { serviceMean: 5 }), 'S1.serviceMean');
    expect(o.tag).toBe('assumed');
    expect(o.staleNote).toMatch(/правлено после замера/);
    expect(o.note).toBe('журнал: 40 визитов');
  });
  it('private reference case 09.11: «условно» с источником без at — привязано, и предупреждение не называет его «замером»', () => {
    const r = load(net({ params: { 'S1.serviceMean': { tag: 'assumed', sources: [{ kind: 'analytics', note: 'оценка для схемы' }] } } }));
    expect(r.net.params!['S1.serviceMean']!.at).toBe(0.5);
    const w = r.warnings.find((x) => x.includes('S1.serviceMean'))!;
    expect(w).toMatch(/^метки без своего числа \(S1\.serviceMean\): «замер» и названные источники привязаны/);
    expect(w).not.toMatch(/метки «замер» без/);
  });
  it('метки с at при загрузке не перештамповываются и не дают предупреждения', () => {
    const n = edit(net({ params: { 'S1.serviceMean': { tag: 'measured', sources: [{ kind: 'log' }], at: 0.5 } } }), 'S1', { serviceMean: 5 });
    const r = load(n);
    expect(r.net.params!['S1.serviceMean']!.at).toBe(0.5);
    expect(r.warnings.some((w) => /без своего числа/.test(w))).toBe(false);
    expect(originOf(r.net, 'S1.serviceMean').tag).toBe('assumed');
  });
  it('stampLogMarks не перештамповывает уже записанное at (иначе правка «узаконена»)', () => {
    const n = edit(net({ params: { 'S1.serviceMean': { tag: 'measured', sources: [{ kind: 'log' }], at: 0.5 } } }), 'S1', { serviceMean: 5 });
    const s = stampLogMarks(n);
    expect(s.params!['S1.serviceMean']!.at).toBe(0.5);
    expect(originOf(s, 'S1.serviceMean').tag).toBe('assumed');
  });
  it('битое at при загрузке названо', () => {
    const w: string[] = [];
    parseParams({ 'S1.serviceMean': { tag: 'measured', at: '0.5' } }, w);
    expect(w.some((x) => /\.at: ожидалось число замера/.test(x))).toBe(true);
  });
  it('человек выбрал «замер» у поправленного числа: замер о НОВОМ числе, журнал, его текст и прежние ручные источники сняты', () => {
    const n0 = net({ params: { 'S1.serviceMean': { tag: 'measured', source: 'журнал: 40 визитов', sources: [{ kind: 'log' }, { kind: 'interview', note: 'Анна' }], at: 0.5, decided: true } } });
    const n = retagMark(edit(n0, 'S1', { serviceMean: 5 }), 'S1.serviceMean', 'measured');
    // ревью 0a9bb7b: «интервью · Анна» было о прежнем числе — как и журнал
    expect(n.params!['S1.serviceMean']).toEqual({ tag: 'measured', at: 5 });
    expect(originOf(n, 'S1.serviceMean').tag).toBe('measured');
  });
  it('смена метки у непоправленного числа: журнал, текст и «решено» остаются', () => {
    const n0 = net({ params: { 'S1.serviceMean': { tag: 'measured', source: 'журнал: 40 визитов', sources: [{ kind: 'log' }], at: 0.5, decided: true } } });
    const n = retagMark(n0, 'S1.serviceMean', 'interview');
    expect(n.params!['S1.serviceMean']).toEqual({ tag: 'interview', source: 'журнал: 40 визитов', sources: [{ kind: 'log' }], decided: true, at: 0.5 });
  });
  it('«решено» не переживает правку числа', () => {
    const n = edit(net({ params: { 'S1.serviceMean': { tag: 'measured', sources: [{ kind: 'log' }], at: 0.5, decided: true } } }), 'S1', { serviceMean: 5 });
    const o = originOf(n, 'S1.serviceMean');
    expect(o.decided).toBeUndefined();
    expect(o.confidence).toBe('draft');
  });
  it('«из интервью» с журналом при правке остаётся «из интервью» (не превращается в «условно»), источники сняты — черновик', () => {
    const n = edit(net({ params: { 'S1.serviceMean': { tag: 'interview', sources: [{ kind: 'log' }, { kind: 'interview' }], at: 0.5 } } }), 'S1', { serviceMean: 5 });
    const o = originOf(n, 'S1.serviceMean');
    expect(o.tag).toBe('interview');
    // ревью 0a9bb7b: ручной источник тоже о прежнем числе
    expect(o.sources).toEqual([]);
    expect(o.confidence).toBe('draft');
  });
  it('текст «журнал: N визитов» у поправленного журнального числа не показывается', () => {
    const n = edit(net({ params: { 'S1.serviceMean': { tag: 'measured', source: 'журнал: 40 визитов', sources: [{ kind: 'log' }], at: 0.5 } } }), 'S1', { serviceMean: 5 });
    expect(originOf(n, 'S1.serviceMean').note).toBeUndefined();
  });
  it('люди — целые: 1000 → 1001 уже не то число; ноль равен только нулю', () => {
    expect(sameMarkedNumber('S1.servers', 1000, 1001)).toBe(false);
    expect(sameMarkedNumber('S1.servers', 3, 3)).toBe(true);
    expect(sameMarkedNumber('S1.serviceCv', 0, 5e-7)).toBe(false);
    expect(sameMarkedNumber('S1.serviceMean', 0.5, 0.5004)).toBe(true);
    const n = edit(net({ params: { 'S1.servers': { tag: 'measured', at: 2 } } }), 'S1', { servers: 3 });
    expect(originOf(n, 'S1.servers').tag).toBe('assumed');
  });
});

describe('Б1 — ревью a5061b5: редактор меток идёт через retagMark', () => {
  it('стор: выбор «замер» у поправленного числа — привязка к новому числу, журнал снят', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const n0 = net({ params: { 'S1.serviceMean': { tag: 'measured', sources: [{ kind: 'log' }], at: 0.5 } } });
    useSandboxStore.setState({ net: { ...n0, stations: n0.stations.map((x) => (x.id === 'S1' ? { ...x, serviceMean: 5 } : x)) } });
    useSandboxStore.getState().retagParamMark('S1.serviceMean', 'measured');
    expect(useSandboxStore.getState().net.params!['S1.serviceMean']).toEqual({ tag: 'measured', at: 5 });
  });
  it('селект метки зовёт onRetag, а обёртка отдаёт ему retagParamMark стора', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const src = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/layers-ui.tsx'), 'utf8');
    const view = src.slice(src.indexOf('export function ParamMarksEditorView'), src.indexOf('export function ParamMarksEditor('));
    expect(view).toMatch(/<select value=\{[^}]*\}[^>]*\n?\s*onChange=\{\(e\) => onRetag\(path,/);
    const wrap = src.slice(src.indexOf('export function ParamMarksEditor('));
    expect(wrap).toMatch(/useSandboxStore\(\(s\) => s\.retagParamMark\)/);
    expect(wrap).toMatch(/onRetag=\{retagParamMark\}/);
  });
});

// Б1 шаг 2 (находка H2 ревью 09.11): все читатели видят метку через originOf
describe('Б1 шаг 2: поправленный «замер» нигде не выдаётся за замер', () => {
  const stale = (): SandboxNet => {
    const n0 = net({ params: { 'S1.serviceMean': { tag: 'measured', sources: [{ kind: 'log' }], at: 0.5, lo: 3, hi: 7 } } });
    return { ...n0, stations: n0.stations.map((x) => (x.id === 'S1' ? { ...x, serviceMean: 5 } : x)) };
  };
  it('tagOf: «условно»; без метки — undefined (журнал без метки «не помечено» не меняет)', () => {
    expect(tagOf(stale(), 'S1.serviceMean')).toBe('assumed');
    expect(tagOf(net({ provenance: prov([{ id: 'S1', logNode: 'S1', records: 100, serviceMean: est(0.5, 0.05) }]) }), 'S1.serviceMean')).toBeUndefined();
  });
  it('строка «Не на замере» (карточка, отчёт) называет его «условно»', () => {
    expect(marksNote(stale())).toMatch(/условно — S1 \(время\)/);
  });
  it('счётчик «условно» на узле его считает', () => {
    expect(assumedCount(stale(), 'S1')).toBe(1);
    expect(gapCount(net({ params: { 'S1.serviceMean': { tag: 'gap' } } }), 'S1')).toBe(1);
  });
  it('торнадо: вилка с меткой «условно», не «(замер)»', () => {
    expect(paramRanges(stale()).get('S1.tau')!.tag).toBe('assumed');
  });
  it('калибровка: поправленный «замер» подгоняется, непоправленный — нет', () => {
    expect(freeParams(stale()).map((x) => x.path)).toEqual(['S1.serviceMean']);
    const fresh = net({ params: { 'S1.serviceMean': { tag: 'measured', sources: [{ kind: 'log' }], at: 0.5, lo: 0.3, hi: 0.7 } } });
    expect(freeParams(fresh)).toEqual([]);
  });
  it('редактор: тег из originOf, причина видна, счётчик по originOf; у поправленного — пункт «выбери метку»', () => {
    const html = renderToStaticMarkup(createElement(ParamMarksEditorView, {
      nodeId: 'S1', values: { serviceMean: 5, serviceCv: 1, servers: 1 },
      marks: { 'S1.serviceMean': { tag: 'measured', at: 0.5 }, 'S1.serviceCv': { tag: 'gap' } },
      origins: { 'S1.serviceMean': { tag: 'assumed', staleNote: 'число правлено после замера (было 0.5, стало 5)' }, 'S1.serviceCv': { tag: 'gap' } },
      onMark: () => {}, onRetag: () => {},
    }));
    expect(html).toMatch(/data-path="S1\.serviceMean" data-tag="assumed"/);
    expect(html).toMatch(/data-note="stale">⚠ число правлено после замера \(было 0\.5, стало 5\)/);
    expect(html).toContain('1 из 3 названо · 1 не задано');
    // выбор «условно» у поправленного должен сработать: выбран пункт-подсказка, а не «условно»
    expect(html).toMatch(/<option value="__stale" disabled="" selected="">условно — правлено после замера, выбери метку<\/option>/);
    expect(html).not.toMatch(/<option value="assumed" selected="">/);
  });
  it('originsFor (данные редактора): тег и причина — из originOf; обёртка отдаёт именно их', async () => {
    const { originsFor } = await import('../components/designer/layers-ui.js');
    expect(originsFor(stale(), ['S1.serviceMean'])).toEqual({
      // Б4: и уверенность — у поправленного числа источники сняты, значит черновик
      'S1.serviceMean': { tag: 'assumed', confidence: 'draft', staleNote: 'число правлено после журнала (было 0.5, стало 5): журнал о нём не говорит' },
    });
    expect(originsFor(net({ params: { 'S1.serviceMean': { tag: 'interview' } } }), ['S1.serviceMean'])).toEqual({ 'S1.serviceMean': { tag: 'interview', confidence: 'draft' } });
    // стор в SSR не читается (отдаёт начальное состояние) — замок на вызов, комментарии вырезаны
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const raw = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/layers-ui.tsx'), 'utf8');
    const code = raw.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(code.slice(code.indexOf('export function ParamMarksEditor(')).includes('origins={originsFor(net, Object.keys(marks))}')).toBe(true);
  });
  it('uncertainty и origin — одно правило «то же число» (sig4-округление — то же, правка — нет)', () => {
    expect(sameJournalNumber(0.6, 0.60004)).toBe(true);
    expect(sameJournalNumber(0.6, 0.61)).toBe(false);
    // ручная правка на 0,8% — уже не то число (допуск 1e-3, а не 1e-2)
    expect(sameJournalNumber(0.6, 0.6048)).toBe(false);
    expect(sameJournalNumber(0, 5e-7)).toBe(true);
  });
});

describe('Б1 шаг 2: markJournalNumbers', () => {
  it('ставит «замер · журнал» только там, где журнал оценил число и метки ещё нет; чужую метку не трогает', () => {
    const n = markJournalNumbers(net({
      provenance: prov([{ id: 'S1', logNode: 'S1', records: 100, serviceMean: est(0.5, 0.05), serviceCv: est(1, 0.1) }]),
      params: { 'S1.serviceCv': { tag: 'interview', source: 'Анна' } },
    }));
    expect(n.params!['S1.serviceMean']).toEqual({ tag: 'measured', sources: [{ kind: 'log', note: 'журнал: n=100' }], at: 0.5 });
    expect(n.params!['S1.serviceCv']).toEqual({ tag: 'interview', source: 'Анна' });
    expect(n.params!['S2.serviceMean']).toBeUndefined();
  });
});

describe('Б1 шаг 2, ревью 28b58b8: слабый журнал — «условно», не «замер · подтверждено»', () => {
  it('интервал через ноль и вырожденный — «условно» с причиной; уверенность — черновик', () => {
    const n = markJournalNumbers(net({ provenance: prov([
      { id: 'S1', logNode: 'S1', records: 2, serviceMean: est(0.5, 0.6, 2) },
      { id: 'S2', logNode: 'S2', records: 3, serviceMean: est(0.6, 0, 3) },
    ]) }));
    expect(n.params!['S1.serviceMean']).toEqual({ tag: 'assumed', source: 'журнал: интервал захватывает ноль (n=2) — выборка мала' });
    expect(n.params!['S2.serviceMean']).toEqual({ tag: 'assumed', source: 'журнал: интервал вырожден (n=3) — точность неизвестна' });
    for (const p of ['S1.serviceMean', 'S2.serviceMean']) {
      expect(originOf(n, p).confidence).toBe('draft');
      expect(originOf(n, p).sources).toEqual([]);
    }
  });
  it('годный интервал у времени — замер; у разброса нужно от CV_MIN_N записей', () => {
    const n = markJournalNumbers(net({ provenance: prov([{ id: 'S1', logNode: 'S1', records: 99, serviceMean: est(0.5, 0.05, 99), serviceCv: est(1, 0.1, 99) }]) }));
    expect(n.params!['S1.serviceMean']!.tag).toBe('measured');
    expect(n.params!['S1.serviceCv']).toEqual({ tag: 'assumed', source: 'журнал: разброс по 99 записям — неустойчив (нужно от 100)' });
  });
});

describe('Б1 шаг 2, ревью 28b58b8: «не задано» с журналом', () => {
  it('журнал не дописывается в источники заглушки', () => {
    const n = net({ provenance: prov([{ id: 'S1', logNode: 'S1', records: 100, serviceMean: est(0.5, 0.05) }]), params: { 'S1.serviceMean': { tag: 'gap' } } });
    const o = originOf(n, 'S1.serviceMean');
    expect(o.sources).toEqual([]);
    expect(o.journal).toBeDefined();
  });
});
