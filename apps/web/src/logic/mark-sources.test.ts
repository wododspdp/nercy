/**
 * The source of a number in the step editor — kind, role, date, note (instead of free text).
 * The judge is confidence by the variable passport rule: one source — "draft", two of different kinds — "confirmed",
 * while a source without "who / where from" and a manual "log" are not accepted (otherwise confidence would be raised by nothing).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { addSource, removeSource, handSourceProblem, sourceProblem, setMark, retagMark, parseParams, paramValue, withParam, HAND_KINDS, SOURCE_KINDS, type ParamMark } from './param-marks.js';
import { originOf } from './origin.js';
import { defaultSandboxNet, exportSandbox, importSandbox, type SandboxNet } from './sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';
import { MarkSources, ParamMarksEditorView } from '../components/designer/layers-ui.js';

const LOG = { kind: 'log' as const, note: 'журнал: n=300' };

describe('Б3: источник, добавленный руками', () => {
  it('вид «журнал» руками не ставится; все прочие виды — ставятся', () => {
    expect(HAND_KINDS).toEqual(SOURCE_KINDS.filter((k) => k !== 'log'));
    expect(handSourceProblem({ kind: 'log', role: 'аналитик' })).toMatch(/журнал/);
    for (const k of HAND_KINDS) expect(handSourceProblem({ kind: k, role: 'диспетчер' }), k).toBeNull();
  });

  it('без роли и без заметки — отказ; пробелы не считаются; хватает одного из двух', () => {
    expect(handSourceProblem({ kind: 'interview' })).toMatch(/роль или заметку/);
    expect(handSourceProblem({ kind: 'interview', role: '  ', note: ' ' })).toMatch(/роль или заметку/);
    expect(handSourceProblem({ kind: 'interview', role: 'склад' })).toBeNull();
    expect(handSourceProblem({ kind: 'interview', note: 'разговор в цеху' })).toBeNull();
  });

  it('проверки формата те же, что у файла: битая дата и похожее на ключ — отказ', () => {
    expect(handSourceProblem({ kind: 'document', role: 'бухгалтер', date: '04.11.2026' })).toMatch(/ГГГГ-ММ-ДД/);
    expect(handSourceProblem({ kind: 'document', role: 'бухгалтер', note: 'ghp_' + 'a'.repeat(36) })).toMatch(/секрет/);
    expect(handSourceProblem({ kind: 'document', role: 'x'.repeat(201) })).toMatch(/200/);
  });

  it('addSource: пробелы по краям сняты, пустые поля не пишутся, журнал и прочее в метке целы', () => {
    const m: ParamMark = { tag: 'measured', lo: 1, hi: 2, sources: [LOG], at: 1.5 };
    const out = addSource(m, { kind: 'observation', role: ' мастер ', date: '', note: '' });
    expect(out).toEqual({ tag: 'measured', lo: 1, hi: 2, at: 1.5, sources: [LOG, { kind: 'observation', role: 'мастер' }] });
    expect(m.sources).toEqual([LOG]);
    expect(addSource({ tag: 'interview' }, { kind: 'interview', note: ' цех ', date: '2026-11-04' }).sources)
      .toEqual([{ kind: 'interview', note: 'цех', date: '2026-11-04' }]);
  });

  it('addSource: негодный источник — ошибка с причиной, метка не меняется', () => {
    expect(() => addSource({ tag: 'interview' }, { kind: 'interview', role: '', note: '' })).toThrow(/^источник: назови роль/);
    expect(() => addSource({ tag: 'interview' }, { kind: 'log', note: 'журнал' })).toThrow(/журнал/);
  });

  it('removeSource: снимает ручной по номеру; журнал и чужой номер — без изменений; последний — без поля sources', () => {
    const m: ParamMark = { tag: 'measured', sources: [LOG, { kind: 'interview', role: 'склад' }, { kind: 'document', note: 'регламент' }] };
    expect(removeSource(m, 1).sources).toEqual([LOG, { kind: 'document', note: 'регламент' }]);
    expect(removeSource(m, 0)).toBe(m);
    expect(removeSource(m, 7)).toBe(m);
    const one: ParamMark = { tag: 'interview', lo: 2, sources: [{ kind: 'interview', role: 'склад' }] };
    expect(removeSource(one, 0)).toEqual({ tag: 'interview', lo: 2 });
    expect('sources' in removeSource(one, 0)).toBe(false);
  });
});

describe('Б3: источники в сети — уверенность и файл', () => {
  beforeEach(() => { useSandboxStore.setState({ net: defaultSandboxNet(), message: '' }); });
  const path = (): string => `${useSandboxStore.getState().net.stations[0]!.id}.serviceMean`;

  it('через стор: один источник — черновик, второй другого вида — подтверждено, снял — снова черновик', () => {
    const p = path();
    const s = useSandboxStore.getState();
    s.setParamMark(p, addSource({ tag: 'interview' }, { kind: 'interview', role: 'мастер приёмки' }));
    expect(originOf(useSandboxStore.getState().net, p).confidence).toBe('draft');
    const m1 = useSandboxStore.getState().net.params![p]!;
    // the same kind twice is not a confirmation
    s.setParamMark(p, addSource(m1, { kind: 'interview', role: 'диспетчер' }));
    expect(originOf(useSandboxStore.getState().net, p).confidence).toBe('draft');
    s.setParamMark(p, addSource(m1, { kind: 'observation', role: 'аналитик', date: '2026-11-08' }));
    const net: SandboxNet = useSandboxStore.getState().net;
    expect(originOf(net, p).confidence).toBe('confirmed');
    expect(originOf(net, p).sources).toEqual([{ kind: 'interview', role: 'мастер приёмки' }, { kind: 'observation', role: 'аналитик', date: '2026-11-08' }]);
    s.setParamMark(p, removeSource(net.params![p]!, 1));
    expect(originOf(useSandboxStore.getState().net, p).confidence).toBe('draft');
    expect(useSandboxStore.getState().message).toBe('');
  });

  it('файл: источники с ролью и датой переживают выгрузку и загрузку без предупреждений', () => {
    const p = path();
    const s = useSandboxStore.getState();
    s.setParamMark(p, addSource(addSource({ tag: 'interview' }, { kind: 'interview', role: 'склад', date: '2026-11-04', note: 'по телефону' }), { kind: 'document', note: 'регламент' }));
    const back = importSandbox(exportSandbox(useSandboxStore.getState().net));
    expect(back.warnings.filter((w) => /params/.test(w))).toEqual([]);
    expect(back.net.params![p]!.sources).toEqual([{ kind: 'interview', note: 'по телефону', date: '2026-11-04', role: 'склад' }, { kind: 'document', note: 'регламент' }]);
    expect(originOf(back.net, p).confidence).toBe('confirmed');
  });
});

describe('Б3: редактор источников (разметка)', () => {
  const html = (mark: ParamMark): string => renderToStaticMarkup(createElement(MarkSources, { path: 'S9.servers', label: 'приборы c', mark, onMark: () => {} }));

  it('ручные источники — плашками «вид · роль · дата · заметка» с кнопкой «убрать»; журнал плашкой не показан', () => {
    const h = html({ tag: 'measured', sources: [LOG, { kind: 'interview', role: 'склад', date: '2026-11-04', note: 'по телефону' }] });
    expect(h).toContain('интервью · склад · 2026-11-04 · по телефону');
    expect(h).toContain('aria-label="убрать источник: приборы c — интервью · склад · 2026-11-04 · по телефону"');
    expect(h).not.toContain('журнал: n=300');
    expect((h.match(/data-source-kind=/g) ?? []).length).toBe(1);
  });

  it('поля добавления: вид без «журнала», роль, дата, заметка, кнопка', () => {
    const h = html({ tag: 'interview' });
    for (const a of ['вид источника: приборы c', 'роль: приборы c', 'дата: приборы c', 'заметка: приборы c', 'добавить источник: приборы c']) expect(h, a).toContain(`aria-label="${a}"`);
    expect(h).toContain('type="date"');
    for (const k of HAND_KINDS) expect(h, k).toContain(`value="${k}"`);
    expect(h).not.toContain('value="log"');
  });

  it('в редакторе шага: источники у помеченного числа, у непомеченного — нет; старый текст — только если он есть', () => {
    const h = renderToStaticMarkup(createElement(ParamMarksEditorView, { onRetag: () => {}, origins: {}, onMark: () => {},
      nodeId: 'S9', values: { serviceMean: 1, serviceCv: 1, servers: 1 },
      marks: { 'S9.servers': { tag: 'interview', sources: [{ kind: 'interview', role: 'склад' }] }, 'S9.serviceCv': { tag: 'assumed', source: 'старый текст' } },
    }));
    expect(h).toContain('data-sources="S9.servers"');
    expect(h).toContain('data-sources="S9.serviceCv"');
    expect(h).not.toContain('data-sources="S9.serviceMean"');
    expect(h).not.toContain('aria-label="источник: приборы c"');
    expect(h).toMatch(/aria-label="источник: разброс cv"[^>]*value="старый текст"/);
  });
});

describe('ревью 0a9bb7b: источники привязаны к числу', () => {
  const base = (): { net: SandboxNet; p: string } => {
    const net = defaultSandboxNet();
    return { net, p: `${net.stations[0]!.id}.serviceMean` };
  };
  const two = (m: ParamMark): ParamMark => addSource(addSource(m, { kind: 'interview', role: 'мастер' }), { kind: 'document', note: 'регламент' });

  it('«из интервью» с двумя видами: поправили число — источники ушли, черновик, причина названа (метка — та же)', () => {
    const { net, p } = base();
    const v = paramValue(net, p)!;
    const marked = setMark(net, p, two({ tag: 'interview' }));
    expect(marked.params![p]!.at).toBe(v);
    expect(originOf(marked, p).confidence).toBe('confirmed');
    const edited = withParam(marked, p, v * 100);
    const o = originOf(edited, p);
    expect(o.confidence).toBe('draft');
    expect(o.tag).toBe('interview');
    expect(o.sources).toEqual([]);
    expect(o.staleNote).toBe(`число правлено после источника (было ${v}, стало ${v * 100}): источники о нём не говорят`);
  });

  it('«замер» + ручные источники: после правки не «условно · подтверждено»', () => {
    const { net, p } = base();
    const edited = withParam(setMark(net, p, two({ tag: 'measured' })), p, 42);
    expect(originOf(edited, p).tag).toBe('assumed');
    expect(originOf(edited, p).confidence).toBe('draft');
    expect(originOf(edited, p).staleNote).toMatch(/после замера .*замер о нём не говорит$/);
  });

  it('то же число — источники на месте; заново выбрал метку у поправленного — старые источники сняты', () => {
    const { net, p } = base();
    const marked = setMark(net, p, two({ tag: 'interview' }));
    expect(originOf(withParam(marked, p, paramValue(net, p)!), p).sources).toHaveLength(2);
    const re = retagMark(withParam(marked, p, 42), p, 'interview');
    expect(re.params![p]).toEqual({ tag: 'interview' });
  });

  it('пустышки «.» и «-» — не источник ни руками, ни из файла; журнал без заметки — годен', () => {
    expect(handSourceProblem({ kind: 'interview', role: '.' })).toMatch(/роль или заметку/);
    expect(handSourceProblem({ kind: 'document', role: '-', note: ' 1 ' })).toMatch(/роль или заметку/);
    expect(sourceProblem({ kind: 'interview' })).toMatch(/роль или заметку/);
    expect(sourceProblem({ kind: 'log' })).toBeNull();
    const w: string[] = [];
    const out = parseParams({ 'S1.serviceMean': { tag: 'interview', sources: [{ kind: 'interview' }, { kind: 'document', role: '-' }, { kind: 'observation', role: 'склад' }] } }, w);
    expect(out!['S1.serviceMean']!.sources).toEqual([{ kind: 'observation', role: 'склад' }]);
    expect(w.filter((x) => /роль или заметку/.test(x))).toHaveLength(2);
    expect(() => setMark(defaultSandboxNet(), 'S1.serviceMean', { tag: 'assumed', sources: [{ kind: 'interview' }, { kind: 'document' }] })).toThrow(/роль или заметку/);
  });

  it('у «не задано» формы источников нет — подсказка «после выбора метки»', () => {
    const h = renderToStaticMarkup(createElement(ParamMarksEditorView, { onRetag: () => {}, onMark: () => {},
      nodeId: 'S9', values: { serviceMean: 1, serviceCv: 1, servers: 1 },
      marks: { 'S9.servers': { tag: 'gap' }, 'S9.serviceMean': { tag: 'measured', at: 1 } },
      origins: { 'S9.servers': { tag: 'gap' }, 'S9.serviceMean': { tag: 'measured' } },
    }));
    expect(h).not.toContain('data-sources="S9.servers"');
    expect(h).toContain('data-sources="S9.serviceMean"');
    expect((h.match(/data-note="gap-sources"/g) ?? []).length).toBe(1);
  });
});
