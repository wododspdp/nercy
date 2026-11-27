/**
 * Честность (фокус 07.11): тихие значения → пробелы с пометкой «не задано».
 * Новый шаг (1/1/1) и новая ветка помечены; вписал своё число — пометка снимается; вилка не теряется.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { useSandboxStore } from '../sandbox-store.js';
import { markGaps, dropGaps, gapCount, setMark, parseParams, TAG_LABEL } from './param-marks.js';
import { nodeParamsText } from './plain-words.js';
import { defaultSandboxNet, addStation, removeStation, makeParallel, unmakeParallel, type SandboxNet } from './sandbox.js';
import { rangeArms } from './sensitivity.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { ParamMarksEditorView } from '../components/designer/layers-ui.js';

const fields = (id: string): string[] => ['serviceMean', 'serviceCv', 'servers'].map((f) => `${id}.${f}`);

describe('пометка «не задано»', () => {
  beforeEach(() => {
    useSandboxStore.setState({ net: defaultSandboxNet(), selectedId: "S1" });
  });

  it('новый шаг: три числа помечены «не задано», чужие метки не тронуты', () => {
    const s = useSandboxStore.getState();
    const first = s.net.stations[0]!.id;
    s.setParamMark(`${first}.serviceMean`, { tag: 'measured' });
    s.addStation(first);
    const st = useSandboxStore.getState();
    const added = st.net.stations.find((x) => x.id === st.selectedId)!;
    expect(added.id).not.toBe(first);
    for (const p of fields(added.id)) expect(st.net.params?.[p]?.tag).toBe('gap');
    expect(gapCount(st.net, added.id)).toBe(3);
    expect(st.net.params?.[`${first}.serviceMean`]?.tag).toBe('measured');
    expect(gapCount(st.net, first)).toBe(0);
  });

  it('новая ветка тоже помечена', () => {
    const s = useSandboxStore.getState();
    const first = s.net.stations[0]!.id;
    s.addBranch(first);
    const st = useSandboxStore.getState();
    const added = st.net.stations.find((x) => x.id === st.selectedId)!;
    expect(added.id).not.toBe(first);
    expect(gapCount(st.net, added.id)).toBe(3);
  });

  it('вписал своё время — «не задано» снято только с него; то же значение не снимает', () => {
    const s = useSandboxStore.getState();
    s.addStation(s.net.stations[0]!.id);
    const id = useSandboxStore.getState().selectedId!;
    useSandboxStore.getState().updateStation(id, { serviceMean: 1 });
    expect(gapCount(useSandboxStore.getState().net, id)).toBe(3);
    useSandboxStore.getState().updateStation(id, { serviceMean: 2.5 });
    const net = useSandboxStore.getState().net;
    expect(net.params?.[`${id}.serviceMean`]).toBeUndefined();
    expect(net.params?.[`${id}.serviceCv`]?.tag).toBe('gap');
    expect(net.params?.[`${id}.servers`]?.tag).toBe('gap');
    useSandboxStore.getState().updateStation(id, { servers: 3 });
    expect(useSandboxStore.getState().net.params?.[`${id}.servers`]).toBeUndefined();
    expect(useSandboxStore.getState().net.params?.[`${id}.serviceCv`]?.tag).toBe('gap');
  });

  it('источник: вписал λ — снята метка λ, cv осталась', () => {
    let net = markGaps(useSandboxStore.getState().net, ['source.lambda', 'source.cv']);
    useSandboxStore.setState({ net });
    const lam = net.source.lambda;
    useSandboxStore.getState().setSource({ lambda: lam + 0.5 });
    net = useSandboxStore.getState().net;
    expect(net.params?.['source.lambda']).toBeUndefined();
    expect(net.params?.['source.cv']?.tag).toBe('gap');
  });

  it('вилка у «не задано» не теряется — становится «условно»', () => {
    const net0 = defaultSandboxNet();
    const id = net0.stations[0]!.id;
    const withRange = setMark(net0, `${id}.serviceMean`, { tag: 'gap', lo: 0.5, hi: 3 });
    const out = dropGaps(withRange, [`${id}.serviceMean`]);
    expect(out.params?.[`${id}.serviceMean`]).toEqual({ tag: 'assumed', lo: 0.5, hi: 3 });
    // метка не «не задано» — dropGaps её не трогает
    const meas = setMark(net0, `${id}.serviceMean`, { tag: 'measured' });
    expect(dropGaps(meas, [`${id}.serviceMean`]).params?.[`${id}.serviceMean`]?.tag).toBe('measured');
  });

  it('markGaps не затирает существующую метку', () => {
    const net0 = defaultSandboxNet();
    const id = net0.stations[0]!.id;
    const m = setMark(net0, `${id}.servers`, { tag: 'interview', source: 'Ольга' });
    const out = markGaps(m, fields(id));
    expect(out.params?.[`${id}.servers`]).toEqual({ tag: 'interview', source: 'Ольга' });
    expect(out.params?.[`${id}.serviceMean`]?.tag).toBe('gap');
  });

  it('импорт сохраняет «не задано»; подпись — словами', () => {
    const w: string[] = [];
    expect(parseParams({ 'S1.serviceMean': { tag: 'gap' } }, w)).toEqual({ 'S1.serviceMean': { tag: 'gap' } });
    expect(w).toEqual([]);
    expect(TAG_LABEL.gap).toBe('не задано');
  });

  it('узел словами: «○ N не задано»', () => {
    const st = { serviceMean: 1, serviceCv: 1, servers: 1 };
    expect(nodeParamsText(st, undefined, 0, 3)).toContain('○ 3 не задано');
    expect(nodeParamsText(st, undefined, 0, 0)).not.toContain('не задано');
  });
});

// ревью cba0ad1 — сценарии ревьюера
describe('«не задано» — ревью', () => {
  beforeEach(() => {
    useSandboxStore.setState({ net: defaultSandboxNet(), selectedId: 'S1', undoStack: [], redoStack: [] } as never);
  });

  it('номер удалённого шага достаётся новому — чужая метка «замер» с вилкой не наследуется', () => {
    const base = defaultSandboxNet();
    const two = addStation(base, base.stations[0]!.id);
    const s2 = two.stations[1]!.id;
    const { idSeq: _s, ...noSeq } = setMark(setMark(two, `${s2}.servers`, { tag: 'measured', source: 'журнал', lo: 2, hi: 3 }), `${s2}.serviceMean`, { tag: 'measured' });
    const removed = removeStation(noSeq as SandboxNet, s2);
    expect(Object.keys(removed.params ?? {}).some((p) => p.startsWith(`${s2}.`))).toBe(false);
    useSandboxStore.setState({ net: removed, selectedId: removed.stations[0]!.id });
    useSandboxStore.getState().addStation(removed.stations[0]!.id);
    const st = useSandboxStore.getState();
    const nova = st.selectedId!;
    expect(nova).toBe(s2); // номер переиспользован — это и есть сцена
    for (const p of fields(nova)) expect(st.net.params?.[p]).toEqual({ tag: 'gap' });
  });

  it('↶ после вписанного числа: заглушка 1 снова «не задано»; ↷ — снова своё число без метки', () => {
    const s = useSandboxStore.getState();
    s.addStation(s.net.stations[0]!.id);
    const id = useSandboxStore.getState().selectedId!;
    useSandboxStore.getState().updateStation(id, { serviceMean: 2.5 });
    expect(useSandboxStore.getState().net.params?.[`${id}.serviceMean`]).toBeUndefined();
    useSandboxStore.getState().undo();
    let net = useSandboxStore.getState().net;
    expect(net.stations.find((x) => x.id === id)!.serviceMean).toBe(1);
    expect(net.params?.[`${id}.serviceMean`]?.tag).toBe('gap');
    useSandboxStore.getState().redo();
    net = useSandboxStore.getState().net;
    expect(net.stations.find((x) => x.id === id)!.serviceMean).toBe(2.5);
    expect(net.params?.[`${id}.serviceMean`]).toBeUndefined();
  });

  it('↶ «＋ шаг» не оставляет висячих меток; ↷ возвращает шаг с «не задано»', () => {
    const s = useSandboxStore.getState();
    s.addStation(s.net.stations[0]!.id);
    const id = useSandboxStore.getState().selectedId!;
    useSandboxStore.getState().undo();
    expect(Object.keys(useSandboxStore.getState().net.params ?? {}).some((p) => p.startsWith(`${id}.`))).toBe(false);
    useSandboxStore.getState().redo();
    expect(gapCount(useSandboxStore.getState().net, id)).toBe(3);
  });

  it('метка, поставленная после правки, переживает ↶ той же правки (число не менялось)', () => {
    const s = useSandboxStore.getState();
    const first = s.net.stations[0]!.id;
    s.updateStation(first, { serviceCv: 0.7 });
    useSandboxStore.getState().setParamMark(`${first}.serviceMean`, { tag: 'interview', source: 'Ольга' });
    useSandboxStore.getState().undo();
    expect(useSandboxStore.getState().net.params?.[`${first}.serviceMean`]).toEqual({ tag: 'interview', source: 'Ольга' });
  });

  it('сборка: копия шага несёт те же метки; разборка — метки копии уходят', () => {
    const base = defaultSandboxNet();
    const id = base.stations[0]!.id;
    const marked = markGaps(setMark(base, `${id}.servers`, { tag: 'measured', lo: 1, hi: 2 }), fields(id));
    const par = makeParallel(marked, id, 2);
    const copy = par.forks![0]!.branches[1]!;
    // ревью a5061b5: «замер» помнит своё число (at); у копии число то же
    expect(par.params?.[`${copy}.servers`]).toEqual({ tag: 'measured', lo: 1, hi: 2, at: base.stations[0]!.servers });
    expect(par.params?.[`${copy}.serviceMean`]).toEqual({ tag: 'gap' });
    const un = unmakeParallel(par);
    expect(Object.keys(un.params ?? {}).some((p) => p.startsWith(`${copy}.`))).toBe(false);
    expect(un.params?.[`${id}.servers`]?.tag).toBe('measured');
  });

  it('торнадо: у целых плечи — целые ВНУТРИ вилки', () => {
    expect(rangeArms(2, { lo: 1.4, hi: 2.6 }, true)).toEqual({ down: 0, up: 0, note: expect.stringMatching(/совпала с базой/) });
    expect(rangeArms(1, { lo: 0.2, hi: 0.4 }, true).note).toMatch(/нет ни одного целого/);
    expect(rangeArms(2, { lo: 0.6, hi: 3.7 }, true)).toEqual({ down: 1 / 2 - 1, up: 3 / 2 - 1 });
  });

  it('редактор: «не задано» не считается названным', () => {
    const html = renderToStaticMarkup(createElement(ParamMarksEditorView, { onRetag: () => {}, origins: {},
      nodeId: 'S9', values: { serviceMean: 1, serviceCv: 1, servers: 1 },
      marks: { 'S9.serviceMean': { tag: 'gap' }, 'S9.serviceCv': { tag: 'gap' }, 'S9.servers': { tag: 'measured' } }, onMark: () => {},
    }));
    expect(html).toContain('1 из 3 названо · 2 не задано');
  });
});

describe('«не задано» — метки источника', () => {
  it('удаление шага не трогает метки потока и разброса прихода', () => {
    const base = defaultSandboxNet();
    const two = addStation(base, base.stations[0]!.id);
    const marked = setMark(setMark(two, 'source.lambda', { tag: 'measured', lo: 0.5, hi: 1 }), 'source.cv', { tag: 'gap' });
    const out = removeStation(marked, two.stations[1]!.id);
    expect(out.params?.['source.lambda']).toEqual({ tag: 'measured', lo: 0.5, hi: 1, at: two.source.lambda });
    expect(out.params?.['source.cv']).toEqual({ tag: 'gap' });
  });
});

describe('А1: поле «источник» в редакторе меток', () => {
  it('поле есть у помеченного числа и показывает сохранённый источник; у непомеченного — нет', () => {
    const html = renderToStaticMarkup(createElement(ParamMarksEditorView, { onRetag: () => {}, origins: {},
      nodeId: 'S9', values: { serviceMean: 1, serviceCv: 1, servers: 1 },
      marks: { 'S9.servers': { tag: 'interview', source: 'мастер приёмки, вторник' } }, onMark: () => {},
    }));
    expect(html).toMatch(/aria-label="источник: приборы c"[^>]*value="мастер приёмки, вторник"|value="мастер приёмки, вторник"[^>]*aria-label="источник: приборы c"/);
    expect(html).not.toContain('aria-label="источник: время τ"');
    expect(html).toContain('maxLength="200"');
  });
});

describe('ревью 4ab9b64: своё число вместо заглушки из журнала', () => {
  it('источник заглушки не переезжает на число владельца', () => {
    const net0 = defaultSandboxNet();
    const id = net0.stations[0]!.id;
    const g = setMark(net0, `${id}.serviceMean`, { tag: 'gap', source: 'журнал: время работы не измерено' });
    expect(dropGaps(g, [`${id}.serviceMean`]).params?.[`${id}.serviceMean`]).toBeUndefined();
    const gr = setMark(net0, `${id}.serviceMean`, { tag: 'gap', source: 'журнал: x', lo: 1, hi: 4 });
    expect(dropGaps(gr, [`${id}.serviceMean`]).params?.[`${id}.serviceMean`]).toEqual({ tag: 'assumed', lo: 1, hi: 4 });
  });
});
