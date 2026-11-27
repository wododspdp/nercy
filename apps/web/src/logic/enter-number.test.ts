/**
 * A number in one action — value + range + source + role + "decided"; the mark comes from the source kind,
 * confidence — by the `confidenceOf` rule (through `originOf`). Nothing is silently substituted.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { enterNumber, stationEnterFields, sourceEnterFields, TAG_BY_KIND } from './enter-number.js';
import { originOf } from './origin.js';
import { setMark, paramValue } from './param-marks.js';
import type { SandboxNet } from './sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';
import { EnterNumberForm, doneText } from '../components/designer/enter-number-ui.js';

const net0 = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [
    { id: 'S1', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'S2', prob: 0.8 }, { to: 'SINK', prob: 0.2 }] },
    { id: 'S2', label: 'Приёмка', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
  ],
});
const st = (n: SandboxNet, id = 'S1') => n.stations.find((s) => s.id === id)!;

describe('А1: enterNumber — число, вилка, источник одним действием', () => {
  it('новое число: в модели, метка из вида, вилка, источник, число замера; changed', () => {
    const r = enterNumber(net0(), 'S1.serviceMean', { value: 1.5, lo: 1, hi: 2, kind: 'observation', role: 'старший', date: '2026-11-11', note: 'засёк 5 выдач' });
    expect(r.changed).toBe(true);
    expect(st(r.net).serviceMean).toBe(1.5);
    expect(r.net.params!['S1.serviceMean']).toEqual({ tag: 'measured', lo: 1, hi: 2, at: 1.5, sources: [{ kind: 'observation', role: 'старший', date: '2026-11-11', note: 'засёк 5 выдач' }] });
    expect(originOf(r.net, 'S1.serviceMean').confidence).toBe('draft');
  });
  it('метка по виду: интервью → из интервью; документ/аналитика → условно; наблюдение/система → замер', () => {
    expect(TAG_BY_KIND).toMatchObject({ interview: 'interview', document: 'assumed', analytics: 'assumed', observation: 'measured', system: 'measured' });
    expect(enterNumber(net0(), 'S1.serviceMean', { value: 2, kind: 'document', note: 'регламент' }).net.params!['S1.serviceMean']!.tag).toBe('assumed');
  });
  it('то же число от другой роли и другого вида — источник добавлен, «подтверждено»; changed=false; метка не понижается', () => {
    const a = enterNumber(net0(), 'S1.serviceMean', { value: 1.5, kind: 'observation', role: 'старший' }).net;
    const b = enterNumber(a, 'S1.serviceMean', { value: 1.5, kind: 'interview', role: 'выдающий' });
    expect(b.changed).toBe(false);
    expect(b.net.params!['S1.serviceMean']!.tag).toBe('measured');
    expect(b.net.params!['S1.serviceMean']!.sources).toHaveLength(2);
    expect(originOf(b.net, 'S1.serviceMean').confidence).toBe('confirmed');
  });
  it('то же число, та же роль другим видом — черновик (один человек)', () => {
    const a = enterNumber(net0(), 'S1.serviceMean', { value: 1.5, kind: 'observation', role: 'старший' }).net;
    expect(originOf(enterNumber(a, 'S1.serviceMean', { value: 1.5, kind: 'interview', role: 'Старший' }).net, 'S1.serviceMean').confidence).toBe('draft');
  });
  it('другое число — прежняя метка (источники, «решено») уходит, новая — о новом числе', () => {
    const a = enterNumber(net0(), 'S1.serviceMean', { value: 1.5, lo: 1, hi: 2, kind: 'observation', role: 'старший', decided: true }).net;
    expect(originOf(a, 'S1.serviceMean').confidence).toBe('decided');
    const b = enterNumber(a, 'S1.serviceMean', { value: 3, kind: 'interview', role: 'выдающий' }).net;
    expect(b.params!['S1.serviceMean']).toEqual({ tag: 'interview', at: 3, sources: [{ kind: 'interview', role: 'выдающий' }] });
    expect(originOf(b, 'S1.serviceMean').confidence).toBe('draft');
  });
  it('то же число, но прежняя метка устарела (правили после замера) — не основа', () => {
    let n = enterNumber(net0(), 'S1.serviceMean', { value: 1.5, kind: 'observation', role: 'старший' }).net;
    n = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, serviceMean: 4 } : s)) };
    const b = enterNumber(n, 'S1.serviceMean', { value: 4, kind: 'interview', role: 'выдающий' }).net;
    expect(b.params!['S1.serviceMean']!.sources).toEqual([{ kind: 'interview', role: 'выдающий' }]);
    expect(b.params!['S1.serviceMean']!.tag).toBe('interview');
  });
  it('«не задано» — источник-причина заглушки к названному числу не переезжает', () => {
    const g = setMark(net0(), 'S1.serviceCv', { tag: 'gap', sources: [{ kind: 'document', note: 'журнал: нет данных по разбросу' }] });
    expect(enterNumber(g, 'S1.serviceCv', { value: 1, kind: 'interview', role: 'старший' }).net.params!['S1.serviceCv']!.sources)
      .toEqual([{ kind: 'interview', role: 'старший' }]);
  });
  it('повторная запись того же источника (двойное нажатие) — отказ с причиной; другая заметка — новый источник', () => {
    const a = enterNumber(net0(), 'S1.serviceMean', { value: 1.5, kind: 'interview', role: 'приёмщик', note: 'со слов' }).net;
    expect(() => enterNumber(a, 'S1.serviceMean', { value: 1.5, kind: 'interview', role: ' Приемщик ', note: 'со слов ' })).toThrow(/такой уже записан/);
    expect(enterNumber(a, 'S1.serviceMean', { value: 1.5, kind: 'interview', role: 'приёмщик', note: 'второй разговор' }).net.params!['S1.serviceMean']!.sources).toHaveLength(2);
    expect(enterNumber(a, 'S1.serviceMean', { value: 1.5, kind: 'interview', role: 'приёмщик', note: 'со слов', date: '2026-11-11' }).net.params!['S1.serviceMean']!.sources).toHaveLength(2);
  });
  it('то же число с «решено» — новый источник «решено» не снимает', () => {
    const a = enterNumber(net0(), 'S1.serviceMean', { value: 1.5, kind: 'observation', role: 'старший', decided: true }).net;
    const b = enterNumber(a, 'S1.serviceMean', { value: 1.5, kind: 'interview', role: 'выдающий' }).net;
    expect(originOf(b, 'S1.serviceMean').confidence).toBe('decided');
  });
  it('«не задано» снимается всегда; вилка заглушки остаётся, если своей не дали', () => {
    const g = setMark(net0(), 'S1.serviceCv', { tag: 'gap', lo: 0.5, hi: 1.5 });
    const b = enterNumber(g, 'S1.serviceCv', { value: 1, kind: 'interview', role: 'старший' });
    expect(b.changed).toBe(false);
    expect(b.net.params!['S1.serviceCv']).toEqual({ tag: 'interview', lo: 0.5, hi: 1.5, at: 1, sources: [{ kind: 'interview', role: 'старший' }] });
  });
  it('доля перехода: остальные выходы делят остаток, метка у доли', () => {
    const r = enterNumber(net0(), 'S1.to.S2', { value: 0.6, kind: 'system', note: 'RentProg за месяц' });
    expect(st(r.net).out.map((e) => e.prob)).toEqual([0.6, 0.4]);
    expect(r.net.params!['S1.to.S2']!.tag).toBe('measured');
  });
  it('пусто = пусто: ничего не подменяется молча — отказы с причиной, сеть та же', () => {
    const n = net0();
    const no = (path: string, input: Parameters<typeof enterNumber>[2], re: RegExp) => expect(() => enterNumber(n, path, input), path).toThrow(re);
    no('S1.servers', { value: 2.5, kind: 'interview', role: 'старший' }, /целое/);
    no('S1.serviceMean', { value: 0, kind: 'interview', role: 'старший' }, /> 0/);
    no('S1.serviceCv', { value: -1, kind: 'interview', role: 'старший' }, /≥ 0/);
    no('S1.to.S2', { value: 1.2, kind: 'interview', role: 'старший' }, /от 0 до 1/);
    no('S1.serviceMean', { value: Number.NaN, kind: 'interview', role: 'старший' }, /впиши число/);
    no('S1.serviceMean', { value: 3, lo: 1, hi: 2, kind: 'interview', role: 'старший' }, /вне вилки/);
    no('S1.serviceMean', { value: 0.5, lo: 1, hi: 2, kind: 'interview', role: 'старший' }, /вне вилки/);
    no('S1.serviceMean', { value: 0.5, lo: 1, kind: 'interview', role: 'старший' }, /вне вилки/);
    no('S1.serviceMean', { value: 1.5, lo: 2, hi: 1, kind: 'interview', role: 'старший' }, /мин 2 больше макс 1/);
    no('S1.serviceMean', { value: 1.5, kind: 'interview' }, /роль или заметку/);
    no('S1.serviceMean', { value: 1.5, kind: 'log', note: 'x' }, /журнал/);
    no('S9.serviceMean', { value: 1.5, kind: 'interview', role: 'старший' }, /нет/);
    const prof: SandboxNet = { ...n, source: { ...n.source, profile: { kind: 'piecewise', period: 24, steps: [{ from: 0, rate: 1 }] } as never } };
    expect(() => enterNumber(prof, 'source.lambda', { value: 2, kind: 'system', note: 'x' })).toThrow(/профил/);
    expect(paramValue(n, 'S1.serviceMean')).toBe(1);
    expect(n.params).toBeUndefined();
  });
});

describe('А1: какие числа предлагает форма', () => {
  it('шаг: время, разброс, люди, доли по одной на цель; пул — без людей; дубль цели — без доли', () => {
    expect(stationEnterFields(net0(), 'S1').map((f) => [f.path, f.label, f.value])).toEqual([
      ['S1.serviceMean', 'время τ', 1], ['S1.serviceCv', 'разброс cv', 1], ['S1.servers', 'приборы c', 2],
      // the rate of the step's own people is not set → no value (the input sets it for the first time)
      ['S1.rate', 'ставка', undefined],
      ['S1.to.S2', 'доля → Приёмка', 0.8], ['S1.to.SINK', 'доля → выход', 0.2],
    ]);
    const n = net0();
    const pool: SandboxNet = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, staffedBy: 'pool' as const, out: [{ to: 'S2', prob: 0.5 }, { to: 'S2', prob: 0.5 }] } : s)) };
    expect(stationEnterFields(pool, 'S1').map((f) => f.path)).toEqual(['S1.serviceMean', 'S1.serviceCv']);
    expect(stationEnterFields(n, 'S9')).toEqual([]);
  });
  it('вход: λ и cv; при профиле — ничего', () => {
    expect(sourceEnterFields(net0()).map((f) => f.path)).toEqual(['source.lambda', 'source.cv']);
    const n = net0();
    expect(sourceEnterFields({ ...n, source: { ...n.source, profile: { kind: 'piecewise', period: 24, steps: [{ from: 0, rate: 1 }] } as never } })).toEqual([]);
  });
});

describe('А1: стор — одно действие', () => {
  beforeEach(() => { useSandboxStore.setState({ net: net0(), challenge: null, message: '' }); });
  it('новое число: сеть, метка, прогон сброшен; отказ — причина и сеть цела', () => {
    useSandboxStore.setState({ result: { fake: true } as never });
    expect(useSandboxStore.getState().enterParamNumber('S1.serviceMean', { value: 2, kind: 'interview', role: 'старший' })).toBeNull();
    const s = useSandboxStore.getState();
    expect(st(s.net).serviceMean).toBe(2);
    expect(s.net.params!['S1.serviceMean']!.tag).toBe('interview');
    expect(s.result).toBeNull();
    const before = s.net;
    expect(useSandboxStore.getState().enterParamNumber('S1.servers', { value: 1.5, kind: 'interview', role: 'старший' })).toMatch(/целое/);
    expect(useSandboxStore.getState().net).toBe(before);
    expect(useSandboxStore.getState().message).toMatch(/^⛔ .*целое/);
  });
  it('то же число — прогон жив (только метка)', () => {
    const result = { fake: true } as never;
    useSandboxStore.setState({ result });
    expect(useSandboxStore.getState().enterParamNumber('S1.serviceMean', { value: 1, kind: 'interview', role: 'старший' })).toBeNull();
    expect(useSandboxStore.getState().result).toBe(result);
    expect(useSandboxStore.getState().net.params!['S1.serviceMean']!.sources).toEqual([{ kind: 'interview', role: 'старший' }]);
  });
  it('под челленджем число входа — отказ', () => {
    useSandboxStore.setState({ challenge: { title: 'Ч1' } as never });
    expect(useSandboxStore.getState().enterParamNumber('source.lambda', { value: 0.7, kind: 'interview', role: 'старший' })).toMatch(/челлендж/);
    expect(useSandboxStore.getState().net.source.lambda).toBe(0.5);
  });
});

describe('А1: форма', () => {
  it('числа с текущими значениями, вид → метка видна до записи, кнопка; без полей — ничего', () => {
    const html = renderToStaticMarkup(createElement(EnterNumberForm, { fields: stationEnterFields(net0(), 'S1'), onEnter: () => null }));
    expect(html).toContain('data-sec="enter-number"');
    expect(html).toContain('время τ (сейчас 1)');
    expect(html).toContain('доля → Приёмка (сейчас 0.8)');
    expect(html).toMatch(/метка будет: <b>из интервью<\/b>/);
    expect(html).toContain('aria-label="записать число"');
    expect(renderToStaticMarkup(createElement(EnterNumberForm, { fields: [], onEnter: () => null }))).toBe('');
    const obs = renderToStaticMarkup(createElement(EnterNumberForm, { fields: stationEnterFields(net0(), 'S1'), onEnter: () => null, defaultKind: 'observation' }));
    expect(obs).toMatch(/метка будет: <b>замер<\/b>/);
  });
});

describe('А1: ревью — вилка, сообщения, числа, которые модель не читает', () => {
  it('MED-1: унаследованная вилка заглушки и прежней метки — число вне неё отказ; новая вилка — принята', () => {
    const g = setMark(net0(), 'S1.serviceMean', { tag: 'gap', lo: 2, hi: 5 });
    expect(() => enterNumber(g, 'S1.serviceMean', { value: 10, kind: 'interview', role: 'старший' })).toThrow(/вне вилки 2–5.*задай мин и макс/);
    expect(() => enterNumber(g, 'S1.serviceMean', { value: 1, kind: 'interview', role: 'старший' })).toThrow(/вне вилки/);
    expect(() => enterNumber(g, 'S1.serviceMean', { value: 1, hi: 12, kind: 'interview', role: 'старший' })).toThrow(/вне вилки 2–12/);
    expect(enterNumber(g, 'S1.serviceMean', { value: 10, hi: 12, kind: 'interview', role: 'старший' }).net.params!['S1.serviceMean']).toMatchObject({ lo: 2, hi: 12 });
    expect(enterNumber(g, 'S1.serviceMean', { value: 10, lo: 8, hi: 12, kind: 'interview', role: 'старший' }).net.params!['S1.serviceMean']).toMatchObject({ lo: 8, hi: 12 });
    expect(() => enterNumber(g, 'S1.serviceMean', { value: 1.5, lo: 6, kind: 'interview', role: 'старший' })).toThrow(/мин 6 больше макс 5/);
    const m = enterNumber(net0(), 'S1.serviceMean', { value: 1, lo: 0.5, hi: 1.5, kind: 'interview', role: 'старший' }).net;
    expect(() => enterNumber(m, 'S1.serviceMean', { value: 1, kind: 'document', note: 'регламент', lo: 1.2 })).toThrow(/вне вилки/);
  });
  it('MED-2: «ошибся → исправил»: после отказа верный ввод говорит, что прогон снят', () => {
    useSandboxStore.setState({ net: net0(), challenge: null, message: '', result: { fake: true } as never });
    expect(useSandboxStore.getState().enterParamNumber('S1.servers', { value: 1.5, kind: 'interview', role: 'старший' })).toMatch(/целое/);
    expect(useSandboxStore.getState().message).toMatch(/^⛔/);
    expect(useSandboxStore.getState().enterParamNumber('S1.servers', { value: 3, kind: 'interview', role: 'старший' })).toBeNull();
    expect(useSandboxStore.getState().result).toBeNull();
    expect(useSandboxStore.getState().message).toMatch(/Изменение сняло: .*прогон/);
  });
  it('LOW-1: «то же число» с допуском — сообщение называет число модели', () => {
    const f = { path: 'S1.serviceMean', label: 'время τ', value: 1 };
    expect(doneText(f, 1.0004)).toBe('записано: время τ = 1 (то же, что в модели) — источник добавлен');
    expect(doneText(f, 1.5)).toBe('записано: время τ = 1.5');
  });
  it('LOW-2: долю, которую не сдвинуть, форма не предлагает (единственный выход)', () => {
    expect(stationEnterFields(net0(), 'S2').map((f) => f.path)).toEqual(['S2.serviceMean', 'S2.serviceCv', 'S2.servers', 'S2.rate']);
    // shares by job type cannot be shifted by renormalization — we do not offer them either (the input would refuse)
    const n = net0();
    const byClass: SandboxNet = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, out: [{ to: 'S2', prob: 0.8, probByClass: { vip: 0.5 } }, { to: 'SINK', prob: 0.2 }] } : s)) };
    expect(stationEnterFields(byClass, 'S1').map((f) => f.path)).toEqual(['S1.serviceMean', 'S1.serviceCv', 'S1.servers', 'S1.rate']);
  });
  it('LOW-3: люди при пуле и cv при профиле — отказ (модель их не читает)', () => {
    const n = net0();
    const pool: SandboxNet = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, staffedBy: 'pool' as const } : s)) };
    expect(() => enterNumber(pool, 'S1.servers', { value: 5, kind: 'interview', role: 'старший' })).toThrow(/из пула/);
    expect(enterNumber(pool, 'S2.servers', { value: 2, kind: 'interview', role: 'старший' }).changed).toBe(true);
    const prof: SandboxNet = { ...n, source: { ...n.source, profile: { kind: 'piecewise', period: 24, steps: [{ from: 0, rate: 1 }] } as never } };
    expect(() => enterNumber(prof, 'source.cv', { value: 3, kind: 'system', note: 'x' })).toThrow(/профил/);
    expect(enterNumber(n, 'source.cv', { value: 3, kind: 'system', note: 'x' }).changed).toBe(true);
  });
});

describe('А1: проводка в окне шага', () => {
  it('ParamMarksEditor ставит форму с числами шага и действием стора enterParamNumber', async () => {
    // the store cannot be read in SSR — a lock on the call, with comments stripped (as with originsFor in origin.test)
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const raw = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/layers-ui.tsx'), 'utf8');
    const code = raw.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const body = code.slice(code.indexOf('export function ParamMarksEditor('), code.indexOf('export function NodeLayersEditorView('));
    expect(body).toContain('const enter = useSandboxStore((s) => s.enterParamNumber);');
    expect(body).toContain('<EnterNumberForm key={nodeId} fields={stationEnterFields(net, nodeId)} onEnter={enter} />');
  });
});
