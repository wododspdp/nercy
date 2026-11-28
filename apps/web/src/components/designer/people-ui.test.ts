/**
 * Step window, the "step people: family and criticality" section: the view — SSR, writes — pure functions over
 * layer values (the store wrapper calls exactly them), and the people layer sees what was written.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StationFamilyView, readFamily, writeFamily, writeCritical, writeService, blurFamily } from './people-ui.js';
import { useSandboxStore, setReplaceConfirm } from '../../sandbox-store.js';
import { exportSandbox } from '../../logic/sandbox.js';
import { layerKey, type LayerInput, type LayerValues } from '../../logic/layers/types.js';
import { peopleView, peopleZone } from '../../logic/layers/people.js';
import { DEFAULT_LAYERS_CONFIG } from '../../logic/layers/config.js';
import { DEFAULT_ECONOMICS } from '../../logic/economics.js';
import { SANDBOX_SINK, type SandboxNet } from '../../logic/sandbox.js';

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const noop = () => {};
const view = (over: Partial<React.ComponentProps<typeof StationFamilyView>> = {}) => html(React.createElement(StationFamilyView, {
  stationId: 'S1', pool: true, family: '', critical: false, persons: [], onFamily: () => null, onCritical: noop, onService: noop, ...over,
}));

const NET: SandboxNet = {
  source: { lambda: 0.5, cv: 1 },
  stations: ['S1', 'S2'].map((id, i, a) => ({ id, serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool' as const, out: [{ to: a[i + 1] ?? SANDBOX_SINK, prob: 1 }] })),
  resources: [{ id: 'M1', skills: { S1: 1, S2: 1 } }, { id: 'BOT', skills: { S1: 1 } }],
};
const input = (values: LayerValues): LayerInput => ({
  systemId: 'sys', net: NET, stations: null, bottleneckId: null, window: null, economics: DEFAULT_ECONOMICS, values, config: DEFAULT_LAYERS_CONFIG,
} as LayerInput);

describe('вид секции', () => {
  it('поле семьи (до 60), подсказка, флажок «критичный», флажок «служебный» у каждого человека шага', () => {
    const h = view({ family: 'выдача', critical: true, persons: [{ id: 'M1', label: 'менеджер', service: false }, { id: 'BOT', service: true }] });
    expect(h).toContain('Люди шага: семья и критичность');
    expect(h).toMatch(/aria-label="семья процесса S1"[^>]*maxLength="60"|maxLength="60"[^>]*aria-label="семья процесса S1"/i);
    expect(h).toMatch(/aria-label="семья процесса S1"[^>]*value="выдача"/);
    expect(h).toContain('шаги одной семьи для человека — одна работа: переключение между ними не штрафуется');
    expect(h).toMatch(/aria-label="критичный S1"[^>]*checked/);
    expect(h).toContain('Критичный (без замены — красный)');
    expect(h).not.toMatch(/aria-label="служебный M1"[^>]*checked/);
    expect(h).toMatch(/aria-label="служебный BOT"[^>]*checked/);
    expect(h).toContain('менеджер');
    expect(h).not.toContain('не из общих людей');
  });

  it('шаг не из пула — сказано, что слой его не считает; без отметок флажок не стоит', () => {
    const h = view({ pool: false });
    expect(h).toContain('Шаг не из общих людей');
    expect(h).not.toMatch(/aria-label="критичный S1"[^>]*checked/);
  });
});

describe('запись в значения слоя', () => {
  it('readFamily: пусто — снять, обрезка пробелов, > 60 и секрет — отказ', () => {
    expect(readFamily('  ')).toEqual({ value: undefined });
    expect(readFamily(' выдача ')).toEqual({ value: 'выдача' });
    expect(readFamily('я'.repeat(60))).toEqual({ value: 'я'.repeat(60) });
    expect(readFamily('я'.repeat(61))).toHaveProperty('error');
    expect(readFamily(['sk', '-', 'a1B2'.repeat(8)].join(''))).toHaveProperty('error');
  });

  it('пишет ключ слоя «Люди» нужной цели; снятие убирает поле; слой видит одну семью и служебного', () => {
    let v: LayerValues = {};
    v = writeFamily(v, 'sys', 'S1', 'выдача');
    v = writeFamily(v, 'sys', 'S2', 'выдача');
    v = writeCritical(v, 'sys', 'S1', true);
    v = writeService(v, 'sys', 'BOT', true);
    expect(v[layerKey('sys', 'people', 'S1')]).toEqual({ family: 'выдача', critical: true });
    expect(v[layerKey('sys', 'people', 'BOT')]).toEqual({ service: true });
    const pv = peopleView(input(v));
    expect(pv.people.map((p) => [p.id, p.processes])).toEqual([['M1', 1]]);
    expect(pv.service).toEqual(['BOT']);
    // one person can do S1 (BOT is a service account) and the step is critical → red
    expect(peopleZone(input(v), 'S1')).toBe('red');
    // a cleared value is written as an explicit "no" (false / empty family) — otherwise an undo of another edit resurrected it
    const off = writeCritical(writeFamily(v, 'sys', 'S2', undefined), 'sys', 'S1', false);
    expect(off[layerKey('sys', 'people', 'S1')]).toEqual({ family: 'выдача', critical: false });
    expect(off[layerKey('sys', 'people', 'S2')]).toEqual({ family: '' });
    expect(peopleView(input(off)).people[0]!.processes).toBe(2);
    expect(peopleView(input(off)).issues).toEqual([]);
    expect(peopleZone(input(off), 'S1')).not.toBe('red');
    const svcOff = writeService(v, 'sys', 'BOT', false);
    expect(svcOff[layerKey('sys', 'people', 'BOT')]).toEqual({ service: false });
    expect(peopleView(input(svcOff)).service).toEqual([]);
  });

  it('отклонённый текст семьи: поле возвращает прежнее значение и показывает ошибку; годный — пишется', () => {
    const seen: string[] = [];
    const ok = (t: string) => { seen.push(t); return null; };
    expect(blurFamily('я'.repeat(61), 'выдача', () => 'семья — до 60 символов')).toEqual({ err: 'семья — до 60 символов', shown: 'выдача' });
    expect(blurFamily(' приём ', 'выдача', ok)).toEqual({ err: '', shown: ' приём ' });
    expect(seen).toEqual([' приём ']);
    // unchanged (after trimming) — nothing is written
    expect(blurFamily(' выдача ', 'выдача', ok)).toBeNull();
    expect(seen).toHaveLength(1);
  });
});

describe('стор: снятое не воскресает после ↶ чужой правки (MED-4)', () => {
  const W = (f: (v: LayerValues, sys: string) => LayerValues) => useSandboxStore.setState((s) => ({ layerValues: f(s.layerValues, s.systemId) }));
  const S = () => useSandboxStore.getState();
  const s1 = () => S().layerValues[layerKey(S().systemId, 'people', 'S1')];
  beforeEach(() => {
    setReplaceConfirm(() => true);
    S().reset();
    useSandboxStore.setState({ layerValues: {}, layerUndo: [], systemId: 'draft', undoStack: [] });
    S().importJson(exportSandbox(NET));
  });

  it('снятый «критичный»', () => {
    W((v, s) => writeCritical(v, s, 'S1', true));
    S().updateStation('S2', { serviceMean: 2 });
    W((v, s) => writeCritical(v, s, 'S1', false));
    S().undo();
    expect(S().net.stations[1]!.serviceMean).toBe(1);
    expect(s1()?.['critical']).not.toBe(true);
  });

  it('стёртая семья', () => {
    W((v, s) => writeFamily(v, s, 'S1', 'выдача'));
    S().updateStation('S2', { serviceMean: 2 });
    W((v, s) => writeFamily(v, s, 'S1', undefined));
    S().undo();
    expect(s1()?.['family'] ?? '').toBe('');
  });

  it('снятый «служебный»', () => {
    W((v, s) => writeService(v, s, 'BOT', true));
    S().updateStation('S2', { serviceMean: 2 });
    W((v, s) => writeService(v, s, 'BOT', false));
    S().undo();
    expect(S().layerValues[layerKey(S().systemId, 'people', 'BOT')]?.['service']).not.toBe(true);
  });
});
