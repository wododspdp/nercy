/**
 * The editor of entry marks — λ and arrival spread cv — in the source window, not only in the file.
 * The judges are the markup (rows source.lambda / source.cv, sources, the hint item at a corrected measurement via
 * `originsFor`) and the paths the editor writes a mark by (through the store — into `net.params['source.*']`).
 * Plus the "Performers" caption of a step on a pool.
 */
import { EnterNumberForm } from '../components/designer/enter-number-ui.js';
import { sourceEnterFields } from './enter-number.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { DIGEST_GUIDES } from '@ops/tasks';
import { SourceMarksEditor, SourceMarksEditorView, sourceMarksProps, type SourceMarksStoreHook } from '../components/designer/source-marks-ui.js';
import { MarkSources, originsFor } from '../components/designer/layers-ui.js';
import { Field, SourceInspector, serversUnit } from '../components/SandboxPanel.js';
import { useSandboxStore } from '../sandbox-store.js';
import { setMark, withParam, type ParamMark, type ParamTag } from './param-marks.js';
import { SANDBOX_SINK, defaultSandboxNet, profileMeanRate, type SandboxNet } from './sandbox.js';

type El = ReactElement<Record<string, unknown>>;
/** All elements of the view tree (a view without hooks can be called as a function and its handlers invoked). */
function walk(n: ReactNode, out: El[] = []): El[] {
  if (Array.isArray(n)) { for (const x of n) walk(x, out); return out; }
  if (!isValidElement(n)) return out;
  const e = n as El;
  out.push(e);
  walk(e.props['children'] as ReactNode, out);
  return out;
}
const byLabel = (els: El[], label: string): El => {
  const e = els.find((x) => x.props['aria-label'] === label);
  if (e === undefined) throw new Error(`нет элемента «${label}»`);
  return e;
};

/**
 * Server rendering of zustand reads the INITIAL state (see the note at EdgeClassToggles in SandboxPanel.tsx), and
 * the project has no jsdom. So the wiring is checked by a CALL: the wrapper takes the store hook
 * as a parameter, the source window `SourceInspector` is extracted without hooks. Checked by source text is only what
 * cannot be called without the store: `Inspector` (on hooks) passes SRC to `SourceInspector`, and the step branch does not mount the editor.
 */
const PANEL = readFileSync(fileURLToPath(new URL('../components/SandboxPanel.tsx', import.meta.url)), 'utf8');
const inspectorStationBranch = (): string => {
  const a = PANEL.indexOf('export function Inspector(');
  return PANEL.slice(PANEL.indexOf('const st = net.stations.find', a), PANEL.indexOf('export function targetName', a));
};

const NET = (): SandboxNet => ({ source: { lambda: 2, cv: 1 }, stations: [{ id: 'S1', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] });

describe('Б2/Б3: разметка редактора меток потока', () => {
  it('без меток — две строки source.lambda и source.cv с числами, «не помечено», без вилки и источников', () => {
    const h = renderToStaticMarkup(createElement(SourceMarksEditorView, { values: { lambda: 2, cv: 1 }, marks: {}, origins: {}, onMark: () => {}, onRetag: () => {} }));
    expect(h).toContain('data-path="source.lambda" data-tag="none"');
    expect(h).toContain('data-path="source.cv" data-tag="none"');
    expect(h).toContain('поток λ <b>2</b>');
    expect(h).toContain('разброс прихода cv <b>1</b>');
    expect(h).toContain('0 из 2 названо');
    expect(h).not.toContain('aria-label="мин: поток λ"');
    expect(h).not.toContain('data-sources=');
  });

  it('с метками — вилка и источники по путям source.*; «не задано» — без источников, с подсказкой', () => {
    let net = setMark(NET(), 'source.lambda', { tag: 'interview', lo: 1.5, hi: 3, sources: [{ kind: 'interview', role: 'диспетчер' }] });
    net = setMark(net, 'source.cv', { tag: 'gap' });
    const marks = net.params!;
    const h = renderToStaticMarkup(createElement(SourceMarksEditorView, { values: { lambda: 2, cv: 1 }, marks, origins: originsFor(net, Object.keys(marks)), onMark: () => {}, onRetag: () => {} }));
    expect(h).toContain('data-path="source.lambda" data-tag="interview"');
    expect(h).toContain('data-sources="source.lambda"');
    expect(h).toContain('интервью · диспетчер');
    expect(h).toContain('aria-label="мин: поток λ"');
    expect(h).toContain('value="1.5"');
    expect(h).toContain('aria-label="добавить источник: поток λ"');
    expect(h).toContain('data-path="source.cv" data-tag="gap"');
    expect(h).not.toContain('data-sources="source.cv"');
    expect(h).toContain('data-note="gap-sources"');
    expect(h).toContain('1 из 2 названо · 1 не задано');
  });

  it('поправленный «замер» λ: originsFor даёт «условно» с причиной — пункт-подсказка выбран, причина видна', () => {
    const net0 = setMark(NET(), 'source.lambda', { tag: 'measured' });
    expect(net0.params!['source.lambda']!.at).toBe(2);
    const net = { ...net0, source: { ...net0.source, lambda: 5 } };
    const marks = net.params!;
    const origins = originsFor(net, Object.keys(marks));
    expect(origins['source.lambda']!.tag).toBe('assumed');
    expect(origins['source.lambda']!.staleNote).toMatch(/правлено после замера/);
    const h = renderToStaticMarkup(createElement(SourceMarksEditorView, { values: { lambda: 5, cv: 1 }, marks, origins, onMark: () => {}, onRetag: () => {} }));
    expect(h).toContain('data-path="source.lambda" data-tag="assumed"');
    expect(h).toMatch(/<option value="__stale" disabled="" selected="">условно — правлено после замера, выбери метку<\/option>/);
    expect(h).toContain('data-note="stale"');
    // an uncorrected cv has no hint
    const cvRow = h.slice(h.indexOf('data-path="source.cv"'));
    expect(cvRow).not.toContain('__stale');
  });
});

describe('Б2/Б3: запись метки потока идёт по путям source.*', () => {
  beforeEach(() => { useSandboxStore.setState({ net: { ...defaultSandboxNet(), params: undefined } as SandboxNet, message: '' }); });

  it('селект метки зовёт onRetag(source.lambda | source.cv, метка); «— не помечено» снимает', () => {
    const calls: Array<[string, ParamTag | undefined]> = [];
    const els = walk(SourceMarksEditorView({ values: { lambda: 2, cv: 1 }, marks: {}, origins: {}, onMark: () => {}, onRetag: (p, t) => calls.push([p, t]) }));
    (byLabel(els, 'метка: поток λ').props['onChange'] as (e: unknown) => void)({ target: { value: 'measured' } });
    (byLabel(els, 'метка: разброс прихода cv').props['onChange'] as (e: unknown) => void)({ target: { value: '' } });
    expect(calls).toEqual([['source.lambda', 'measured'], ['source.cv', undefined]]);
  });

  it('вилка и источники: onMark по пути source.*; MarkSources получает путь и метку строки', () => {
    const calls: Array<[string, ParamMark | undefined]> = [];
    const m: ParamMark = { tag: 'interview', lo: 1, hi: 3 };
    const els = walk(SourceMarksEditorView({ values: { lambda: 2, cv: 0.5 }, marks: { 'source.cv': m }, origins: {}, onMark: (p, x) => calls.push([p, x]), onRetag: () => {} }));
    (byLabel(els, 'мин: разброс прихода cv').props['onBlur'] as (e: unknown) => void)({ target: { value: '0,2' } });
    (byLabel(els, 'макс: разброс прихода cv').props['onBlur'] as (e: unknown) => void)({ target: { value: '' } });
    (byLabel(els, 'мин: разброс прихода cv').props['onBlur'] as (e: unknown) => void)({ target: { value: ' ' } });
    (byLabel(els, 'макс: разброс прихода cv').props['onBlur'] as (e: unknown) => void)({ target: { value: '2.5' } });
    expect(calls).toEqual([
      ['source.cv', { tag: 'interview', lo: 0.2, hi: 3 }], ['source.cv', { tag: 'interview', lo: 1 }],
      ['source.cv', { tag: 'interview', hi: 3 }], ['source.cv', { tag: 'interview', lo: 1, hi: 2.5 }],
    ]);
    expect('lo' in calls[2]![1]!).toBe(false);
    expect('hi' in calls[1]![1]!).toBe(false);
    const src = els.filter((e) => e.type === MarkSources);
    expect(src.map((e) => [e.props['path'], e.props['mark']])).toEqual([['source.cv', m]]);
    expect(els.some((e) => e.props['aria-label'] === 'мин: поток λ')).toBe(false);
  });

  it('обёртка со стором: метки потока из net.params, чужие (шага) не берёт; стор пишет по source.*', () => {
    const s = useSandboxStore.getState();
    const st = s.net.stations[0]!.id;
    s.setParamMark(`${st}.serviceMean`, { tag: 'assumed' });
    s.retagParamMark('source.lambda', 'interview');
    s.setParamMark('source.cv', { tag: 'assumed', lo: 0, hi: 2 });
    const net = useSandboxStore.getState().net;
    expect(net.params!['source.lambda']!.tag).toBe('interview');
    expect(net.params!['source.cv']).toEqual({ tag: 'assumed', lo: 0, hi: 2 });
    const p = sourceMarksProps(net);
    expect(Object.keys(p.marks).sort()).toEqual(['source.cv', 'source.lambda']);
    expect(p.values).toEqual({ lambda: net.source.lambda, cv: net.source.cv });
    expect(p.origins['source.cv']!.tag).toBe('assumed');
    const h = renderToStaticMarkup(createElement(SourceMarksEditorView, { ...p, onMark: () => {}, onRetag: () => {} }));
    expect(h).toContain('data-path="source.lambda" data-tag="interview"');
    expect(h).toContain('data-path="source.cv" data-tag="assumed"');
    expect(h).not.toContain(`data-path="${st}.serviceMean"`);
    // a range violating the rule λ > 0 — a refusal with a message, the mark is unchanged
    s.setParamMark('source.lambda', { tag: 'interview', lo: 0 });
    expect(useSandboxStore.getState().message).toMatch(/> 0/);
    expect(useSandboxStore.getState().net.params!['source.lambda']).toEqual({ tag: 'interview' });
  });

  it('проводка (вызовом): обёртка отдаёт вью данные sourceMarksProps(net) и setParamMark / retagParamMark стора', () => {
    // a substitute store — we check WHAT exactly the wrapper takes and where it passes it
    const fake = { net: setMark(NET(), 'source.cv', { tag: 'assumed', lo: 0, hi: 2 }), setParamMark: () => {}, retagParamMark: () => {}, enterParamNumber: () => null };
    const useStore = ((sel: (s: typeof fake) => unknown) => sel(fake)) as unknown as SourceMarksStoreHook;
    // the wrapper is the "Enter a flow number" form + the marks view
    const kids = (e: El): El[] => ([] as El[]).concat((e.props['children'] ?? []) as El[]);
    const wrap = SourceMarksEditor({ useStore }) as El;
    const form = kids(wrap).find((k) => k.type === EnterNumberForm)!;
    expect(form.props['onEnter']).toBe(fake.enterParamNumber);
    expect(form.props['fields']).toEqual(sourceEnterFields(fake.net));
    const el = kids(wrap).find((k) => k.type === SourceMarksEditorView)!;
    expect(el.type).toBe(SourceMarksEditorView);
    expect(el.props['onMark']).toBe(fake.setParamMark);
    expect(el.props['onRetag']).toBe(fake.retagParamMark);
    const { onMark: _m, onRetag: _r, ...data } = el.props;
    expect(data).toEqual(sourceMarksProps(fake.net));
    // the live store: handlers from the wrapper write into net.params['source.*']
    const live = ((sel: (s: ReturnType<typeof useSandboxStore.getState>) => unknown) => sel(useSandboxStore.getState())) as SourceMarksStoreHook;
    const el2 = kids(SourceMarksEditor({ useStore: live }) as El).find((k) => k.type === SourceMarksEditorView)!;
    (el2.props['onRetag'] as (p: string, t: ParamTag) => void)('source.lambda', 'interview');
    (el2.props['onMark'] as (p: string, m: ParamMark) => void)('source.cv', { tag: 'assumed', hi: 3 });
    expect(useSandboxStore.getState().net.params).toEqual({ 'source.lambda': { tag: 'interview' }, 'source.cv': { tag: 'assumed', hi: 3 } });
  });

  it('окно источника (вызовом): редактор потока стоит при любом челлендже и профиле; Inspector отдаёт SRC окну источника', () => {
    const prof = { kind: 'piecewise' as const, steps: [{ until: 12, rate: 3 }, { until: 24, rate: 1 }], after: 'repeat' as const };
    const nets = [NET(), { ...NET(), source: { lambda: 2, cv: 1, profile: prof } }];
    const challenges = [null, { title: 'тест' } as never];
    for (const net of nets) for (const challenge of challenges) {
      const els = walk(SourceInspector({ net, challenge, setSource: () => {} }));
      expect(els.filter((e) => e.type === SourceMarksEditor)).toHaveLength(1);
    }
    // a limitation: Inspector uses store hooks and cannot be called without React — the SRC → SourceInspector route is checked by text
    const insp = PANEL.slice(PANEL.indexOf('export function Inspector('), PANEL.indexOf('export function targetName'));
    expect(insp).toMatch(/if \(selectedId === SANDBOX_SRC\) return <SourceInspector net=\{net\} challenge=\{challenge\} setSource=\{setSource\} locked=\{netLocked\} \/>;/);
    expect(inspectorStationBranch()).not.toContain('<SourceMarksEditor');
  });
});

describe('Аудит da31bc0: профиль λ(t) в редакторе потока', () => {
  const PROF = { kind: 'piecewise' as const, steps: [{ until: 12, rate: 3 }, { until: 24, rate: 1 }], after: 'repeat' as const };
  const PNET = (): SandboxNet => ({ ...NET(), source: { lambda: 2, cv: 1, profile: PROF } });
  const html = (net: SandboxNet): string => renderToStaticMarkup(createElement(SourceMarksEditorView, { ...sourceMarksProps(net), onMark: () => {}, onRetag: () => {} }));

  it('M3: при профиле строка λ не печатает λ как поток — «профиль по часам», среднее профиля и λ как ориентир', () => {
    expect(sourceMarksProps(PNET()).profile).toEqual({ mean: profileMeanRate(PROF) });
    const h = html(PNET());
    expect(h).not.toContain('поток λ <b>2</b>');
    expect(h).toContain('поток: профиль по часам');
    expect(h).toContain('в среднем ≈ 2;');
    expect(h).toContain('data-note="profile-hint"');
    expect(h).toMatch(/МАСШТАБ всего профиля/);
    // without a profile — the previous row, without the scale hint
    expect(sourceMarksProps(NET()).profile).toBeUndefined();
    const h0 = html(NET());
    expect(h0).toContain('поток λ <b>2</b>');
    expect(h0).not.toContain('профиль по часам');
    expect(h0).not.toContain('data-note="profile-hint"');
  });

  it('M3: вилка λ при профиле подписана масштабом профиля — тем же, что применяет перебор (withParam)', () => {
    const net = setMark(PNET(), 'source.lambda', { tag: 'interview', lo: 1, hi: 4 });
    const h = html(net);
    expect(h).toContain('aria-label="мин: поток λ"');
    expect(h).toContain('data-note="profile-scale"');
    // the judge of the caption is the sweep engine: by what factor a range edge changes the profile hours
    const k = (edge: number): number => {
      const pr = withParam(net, 'source.lambda', edge).source.profile!;
      return pr.kind === 'piecewise' ? pr.steps[0]!.rate / PROF.steps[0]!.rate : NaN;
    };
    expect([k(1), k(4)]).toEqual([0.5, 2]);
    expect(h).toContain(`профиль ×${k(1)} … ×${k(4)}`);
    // without a profile there is no scale caption; with a profile but without range edges — none either (nothing to recompute)
    expect(html(setMark(NET(), 'source.lambda', { tag: 'interview', lo: 1, hi: 4 }))).not.toContain('data-note="profile-scale"');
    expect(html(setMark(PNET(), 'source.lambda', { tag: 'interview' }))).not.toContain('data-note="profile-scale"');
  });

  it('M1: при профиле cv — «не действует», без полей вилки; метка и источники остаются описанием', () => {
    const net = setMark(PNET(), 'source.cv', { tag: 'interview', lo: 0.5, hi: 1.5, sources: [{ kind: 'interview', role: 'диспетчер' }] });
    const els = walk(SourceMarksEditorView({ ...sourceMarksProps(net), onMark: () => {}, onRetag: () => {} }));
    expect(els.some((e) => e.props['aria-label'] === 'мин: разброс прихода cv')).toBe(false);
    expect(els.some((e) => e.props['aria-label'] === 'макс: разброс прихода cv')).toBe(false);
    expect(els.some((e) => e.props['aria-label'] === 'метка: разброс прихода cv')).toBe(true);
    expect(els.filter((e) => e.type === MarkSources).map((e) => e.props['path'])).toEqual(['source.cv']);
    const h = html(net);
    expect(h).toContain('data-path="source.cv" data-tag="interview" data-inert="profile"');
    expect(h).toContain('не действует при профиле λ(t)');
    expect(h).not.toMatch(/data-path="source\.lambda"[^>]*data-inert/);
    // without a profile cv has a range and no note
    const h0 = html(setMark(NET(), 'source.cv', { tag: 'interview', lo: 0.5 }));
    expect(h0).toContain('aria-label="мин: разброс прихода cv"');
    expect(h0).not.toContain('data-inert');
    expect(h0).not.toContain('не действует при профиле');
  });

  it('M1: строка cv при профиле без метки — пометка «не действует» тоже видна', () => {
    const h = html(PNET());
    expect(h).toContain('data-path="source.cv" data-tag="none" data-inert="profile"');
    expect(h).toContain('data-note="inert-profile"');
    // "hourly profile" appears only on the λ row; cv is called by its own name and number
    expect(h.split('профиль по часам').length - 1).toBe(1);
    expect(h).toContain('разброс прихода cv <b>1</b>');
  });

  it('L1: подсказка про «не задано» — как у шага: снимется, когда впишешь своё', () => {
    expect(html(NET())).toContain('«Не задано» — число стоит, чтобы модель считалась, но его никто не называл; снимется, когда впишешь своё');
  });
});

describe('Методичка: метка у потока — в окне, а не «только в файле»', () => {
  const all = DIGEST_GUIDES.flatMap((g) => [g.intro, ...g.blocks.flatMap((b) => b.points)]).join(' ');
  it('не обещает «только в файле схемы» и называет окно входа', () => {
    expect(all).not.toMatch(/только в файле/);
    expect(all).toMatch(/У потока[^.]*в окне входа/);
  });
});

describe('Долг ревью 9e39c4f: подпись «Исполнителей» у шага на пуле', () => {
  it('чистая функция: пул — «не действует: люди из пула», иначе — «сколько заявок в работе разом»', () => {
    expect(serversUnit('pool')).toBe('не действует: люди из пула');
    expect(serversUnit(undefined)).toBe('сколько заявок в работе разом');
    expect(serversUnit('own')).toBe('сколько заявок в работе разом');
  });

  it('подпись стоит на месте единицы под именем поля (Field.unit), а не в колонке контрола', () => {
    const h = renderToStaticMarkup(createElement(Field, { name: 'Исполнителей, 1…1000', unit: serversUnit('pool'), code: 'servers', children: null }));
    expect(h).toContain('<span class="field__name" title="в выгрузке: servers">Исполнителей, 1…1000</span><span class="field__unit">не действует: люди из пула</span>');
  });

  it('инспектор шага берёт единицу поля «Исполнителей» из serversUnit по staffedBy шага', () => {
    expect(inspectorStationBranch()).toMatch(/<Field name=\{`Исполнителей, 1…\$\{MAX_SERVERS\}`\} unit=\{serversUnit\(st\.staffedBy\)\} code="servers">/);
  });
});
