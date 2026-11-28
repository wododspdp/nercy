/** "assumed" / "not set" / "from an interview" reach the decision card and the report — before the verdict. */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { replicate } from '@ops/core';
import { DEFAULT_ECONOMICS } from './economics.js';
import { buildDecision, renderDecisionMarkdown } from './decision.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { candidateInterventions } from './interventions.js';
import { buildScenarios } from './uncertainty.js';
import { marksNote } from './param-marks.js';
import { DecisionSheet } from '../components/DecisionPanel.js';

const base: SandboxNet = {
  source: { lambda: 0.6, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};

describe('marksNote', () => {
  it('без меток и только с замерами — молчит', () => {
    expect(marksNote(base)).toBeNull();
    expect(marksNote({ ...base, params: { 'S1.serviceMean': { tag: 'measured' } } })).toBeNull();
  });
  it('называет шаги и числа по видам меток; вход — словом', () => {
    const n = marksNote({
      ...base,
      params: {
        'S1.serviceMean': { tag: 'gap' }, 'S1.servers': { tag: 'gap' },
        'S2.serviceCv': { tag: 'assumed', lo: 0.5, hi: 2 },
        'source.lambda': { tag: 'interview', source: 'Ольга' },
        'S2.serviceMean': { tag: 'measured' },
      },
    })!;
    expect(n).toMatch(/не задано \(стоит заглушка\) — S1 \(время, люди\)/);
    expect(n).toMatch(/условно — S2 \(разброс\)/);
    expect(n).toMatch(/из интервью — вход \(поток\)/);
    expect(n).not.toMatch(/S2 \(время\)/);
  });
  it('метки удалённого шага не попадают', () => {
    expect(marksNote({ ...base, params: { 'S9.servers': { tag: 'gap' } } })).toBeNull();
  });
  it('длинный список обрезается «и ещё N»', () => {
    const stations = Array.from({ length: 9 }, (_, i) => ({ id: `S${i + 1}`, serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }));
    const params = Object.fromEntries(stations.map((s) => [`${s.id}.servers`, { tag: 'gap' as const }]));
    expect(marksNote({ source: { lambda: 1, cv: 1, route: 'S1' }, stations, params })).toMatch(/и ещё 3/);
  });
});

describe('карточка решения и отчёт', () => {
  const R = { seed: 7, R: 2, warmup: 50, horizon: 400 };
  const build = (net: SandboxNet) => buildDecision({
    net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net).slice(0, 2), scenarios: buildScenarios(net),
    run: async (n: SandboxNet) => replicate(toNetworkCfg(n), R), meta: { seed: R.seed, replications: R.R, warmup: R.warmup, horizon: R.horizon, source: 'тест' },
  });

  it('пометки — в артефакте, в отчёте до вердикта и на листе', async () => {
    const a = await build({ ...base, params: { 'S1.serviceCv': { tag: 'assumed' } } });
    expect(a.marksNote).toMatch(/условно — S1 \(разброс\)/);
    const md = renderDecisionMarkdown(a);
    const at = md.indexOf('> ⚑ Не на замере');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(md.indexOf('**Вердикт.**'));
    const html = renderToStaticMarkup(createElement(DecisionSheet, { decision: a, onClose: () => {} }));
    expect(html).toContain('data-note="marks"');
    expect(html).toContain('условно — S1 (разброс)');
  });

  it('без пометок — строки нет', async () => {
    const a = await build(base);
    expect(a.marksNote).toBeNull();
    expect(renderDecisionMarkdown(a)).not.toContain('Не на замере');
  });
});

describe('строка «не на замере» — ревью', () => {
  it('шаг называется по имени, не по id', () => {
    const net: SandboxNet = { ...base, stations: base.stations.map((s) => (s.id === 'S1' ? { ...s, label: 'Склад' } : s)), params: { 'S1.servers': { tag: 'gap' } } };
    expect(marksNote(net)).toMatch(/Склад \(люди\)/);
  });
  it('не обещает вилок, которых нет', () => {
    expect(marksNote({ ...base, params: { 'S1.servers': { tag: 'gap' } } })).toMatch(/задай вилку/);
  });
  it('правка метки и имени шага после расчёта — карточка решения обновляет строку', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const R = { seed: 7, R: 2, warmup: 50, horizon: 400 };
    const a = await buildDecision({
      net: base, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(base).slice(0, 2), scenarios: buildScenarios(base),
      run: async (n: SandboxNet) => replicate(toNetworkCfg(n), R), meta: { seed: R.seed, replications: R.R, warmup: R.warmup, horizon: R.horizon, source: 'тест' },
    });
    useSandboxStore.setState({ net: base, decision: a });
    expect(useSandboxStore.getState().decision!.marksNote).toBeNull();
    useSandboxStore.getState().setParamMark('S1.serviceCv', { tag: 'assumed' });
    expect(useSandboxStore.getState().decision!.marksNote).toMatch(/условно — S1 \(разброс\)/);
    useSandboxStore.getState().setLabel('S1', 'Склад');
    expect(useSandboxStore.getState().decision!.marksNote).toMatch(/условно — Склад \(разброс\)/);
    useSandboxStore.getState().setParamMark('S1.serviceCv', undefined);
    expect(useSandboxStore.getState().decision!.marksNote).toBeNull();
  });
});

// confidence of the numbers — in the artifact, the report (before the verdict), on the sheet and in the short card; editing a mark updates it
describe('Б4: уверенность чисел в карточке решения', () => {
  const R = { seed: 7, R: 2, warmup: 50, horizon: 400 };
  const build = (net: SandboxNet) => buildDecision({
    net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net).slice(0, 2), scenarios: buildScenarios(net),
    run: async (n: SandboxNet) => replicate(toNetworkCfg(n), R), meta: { seed: R.seed, replications: R.R, warmup: R.warmup, horizon: R.horizon, source: 'тест' },
  });
  it('строка в артефакте, в отчёте до вердикта и на листе; без меток — нет', async () => {
    const a = await build({ ...base, params: { 'S1.serviceCv': { tag: 'assumed', decided: true } } });
    expect(a.confidenceNote).toMatch(/^Уверенность чисел: решено — S1 \(разброс\)/);
    const md = renderDecisionMarkdown(a);
    const at = md.indexOf('> ◐ Уверенность чисел');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(md.indexOf('**Вердикт.**'));
    const html = renderToStaticMarkup(createElement(DecisionSheet, { decision: a, onClose: () => {} }));
    expect(html).toContain('data-note="confidence"');
    expect(html).toContain('решено — S1 (разброс)');
    const none = await build(base);
    expect(none.confidenceNote).toBeNull();
    expect(renderDecisionMarkdown(none)).not.toContain('Уверенность чисел');
  });
  it('галочка «решено» после расчёта — карточка решения обновляет строку', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const a = await build(base);
    useSandboxStore.setState({ net: base, decision: a });
    useSandboxStore.getState().setParamMark('S1.serviceCv', { tag: 'assumed' });
    expect(useSandboxStore.getState().decision!.confidenceNote).toMatch(/черновик — S1 \(разброс\)/);
    useSandboxStore.getState().setParamMark('S1.serviceCv', { tag: 'assumed', decided: true });
    expect(useSandboxStore.getState().decision!.confidenceNote).toMatch(/решено — S1 \(разброс\)/);
    useSandboxStore.getState().setLabel('S1', 'Склад');
    expect(useSandboxStore.getState().decision!.confidenceNote).toMatch(/решено — Склад \(разброс\)/);
    useSandboxStore.getState().retagParamMark('S1.serviceCv', 'interview');
    expect(useSandboxStore.getState().decision!.confidenceNote).toMatch(/решено — Склад \(разброс\)/);
    useSandboxStore.getState().setParamMark('S1.serviceCv', undefined);
    expect(useSandboxStore.getState().decision!.confidenceNote).toBeNull();
  });
});
