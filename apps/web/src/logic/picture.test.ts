/**
 * Picture mode: evidence colouring of numbers and steps, reading the explain/next envelopes, layout.
 * Input — the real clinic case package and its real `ops explain` output (docs/cases/clinic), variants of it by marks.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { unmigrate, type ModelPackage } from '../contract/migrate.js';
import { buildPicture, layout, numberEvidence, readExplain, readNext, stepEvidence, durationWords } from './picture.js';
import { withParam } from './param-marks.js';
import { NextCard, PictureView } from '../components/PicturePanel.js';

const ROOT = new URL('../../../../docs/cases/clinic/', import.meta.url);
const pkgText = readFileSync(new URL('model.json', ROOT), 'utf-8');
const explainDoc = JSON.parse(readFileSync(new URL('out/explain.json', ROOT), 'utf-8')) as unknown;
const fresh = (): ModelPackage => JSON.parse(pkgText) as ModelPackage;

function pictureOf(pkg: ModelPackage, edited?: Set<string>, editNet?: (n: ReturnType<typeof unmigrate>['net']) => ReturnType<typeof unmigrate>['net']) {
  const ex = unmigrate(pkg);
  const net = editNet !== undefined ? editNet(ex.net) : ex.net;
  return buildPicture({ pkg, net, ...(edited !== undefined ? { edited } : {}), explain: readExplain(explainDoc), next: null });
}

describe('evidence of a step — the worst of its numbers', () => {
  it('rule table', () => {
    expect(stepEvidence([])).toBeNull();
    expect(stepEvidence(['measured', 'measured'])).toBe('measured');
    expect(stepEvidence(['measured', 'assumed'])).toBe('assumed');
    expect(stepEvidence(['measured', 'gap', 'assumed'])).toBe('gap');
    expect(stepEvidence(['assumed'])).toBe('assumed');
  });
});

describe('clinic case as is — everything is an assumption', () => {
  const pic = pictureOf(fresh());
  it('every number is assumed, none measured or gap (the case says: no real clinic data)', () => {
    expect(pic.totals).toEqual({ measured: 0, assumed: 30, gap: 0 });
    for (const n of pic.nodes) if (n.kind === 'step') expect(n.evidence).toBe('assumed');
  });
  it('the bottleneck comes from the explain output (DRAW), with its note', () => {
    const draw = pic.nodes.find((n) => n.id === 'DRAW')!;
    expect(draw.bottleneck).toBe(true);
    expect(draw.findings[0]).toMatchObject({ kind: 'bottleneck', from: 'explain', text: 'загрузка 52%' });
    expect(pic.nodes.filter((n) => n.bottleneck).map((n) => n.id)).toEqual(['DRAW']);
  });
  it('a number keeps its package source: note, assumptions naming the path; unmarked — "source not stated"', () => {
    const inn = pic.nodes.find((n) => n.id === 'IN')!;
    const lambda = inn.numbers.find((x) => x.path === 'source.lambda')!;
    expect(lambda.source).toMatchObject({ marked: true, source: 'assumed', confidence: 'draft' });
    expect(lambda.source.assumptions.map((a) => a.id)).toEqual(['c2']);
    const cv = pic.nodes.find((n) => n.id === 'THER')!.numbers.find((x) => x.path === 'THER.serviceCv')!;
    expect(cv.source.marked).toBe(false);
    expect(cv.evidence).toBe('assumed');
  });
  it('pool steps do not show their unused `servers`; time is in words', () => {
    expect(pic.nodes.flatMap((n) => n.numbers).some((x) => /^(REG|THER|DRAW|PAY)\.servers$/.test(x.path))).toBe(false);
    expect(pic.nodes.find((n) => n.id === 'THER')!.numbers.find((x) => x.path === 'THER.serviceMean')!.display).toBe('20 мин');
  });
  it('layout: the lab returning results to the therapist is a back edge; the exit is last', () => {
    expect(pic.edges.find((e) => e.from === 'LAB' && e.to === 'THER')!.back).toBe(true);
    expect(pic.edges.find((e) => e.from === 'REG' && e.to === 'THER')!.back).toBe(false);
    const sink = pic.nodes.find((n) => n.id === 'SINK')!;
    expect(sink.layer).toBe(pic.layers - 1);
  });
});

describe('measured / gap / edited — from the package marks', () => {
  const measured = (value: number) => ({ value: { kind: 'point', value }, source: 'measurement', status: 'confirmed', confidence: 'confirmed', date: '2026-11-01' });
  it('both DRAW numbers measured → the step is measured; one measured → assumed', () => {
    const pkg = fresh();
    (pkg.parameters as Record<string, unknown>)['DRAW.serviceMean'] = measured(0.1);
    let pic = pictureOf(pkg);
    let draw = pic.nodes.find((n) => n.id === 'DRAW')!;
    expect(draw.numbers.find((x) => x.path === 'DRAW.serviceMean')!.evidence).toBe('measured');
    expect(draw.evidence).toBe('assumed');
    expect(draw.counts).toEqual({ measured: 1, assumed: 1, gap: 0 });
    (pkg.parameters as Record<string, unknown>)['DRAW.serviceCv'] = measured(0.5);
    pic = pictureOf(pkg);
    draw = pic.nodes.find((n) => n.id === 'DRAW')!;
    expect(draw.evidence).toBe('measured');
    expect(pic.totals.measured).toBe(2);
  });
  it('a number marked "not set" makes its step a gap', () => {
    const pkg = fresh();
    (pkg.parameters as Record<string, unknown>)['US.serviceMean'] = { value: null, source: 'unset', status: 'gap', confidence: 'draft' };
    const pic = pictureOf(pkg);
    const us = pic.nodes.find((n) => n.id === 'US')!;
    expect(us.numbers.find((x) => x.path === 'US.serviceMean')!.evidence).toBe('gap');
    expect(us.evidence).toBe('gap');
    expect(pic.totals.gap).toBe(1);
  });
  it('editing a measured number in the copy turns it into an assumption (the measurement is about the old number)', () => {
    const pkg = fresh();
    (pkg.parameters as Record<string, unknown>)['DRAW.serviceMean'] = measured(0.1);
    (pkg.parameters as Record<string, unknown>)['DRAW.serviceCv'] = measured(0.5);
    const pic = pictureOf(pkg, new Set(['DRAW.serviceMean']), (net) => withParam(net, 'DRAW.serviceMean', 0.2));
    const draw = pic.nodes.find((n) => n.id === 'DRAW')!;
    const n = draw.numbers.find((x) => x.path === 'DRAW.serviceMean')!;
    expect(n.evidence).toBe('assumed');
    expect(n.source.edited).toBe(true);
    expect(n.display).toBe('12 мин');
    expect(draw.evidence).toBe('assumed');
    // even without the edited flag the engine's own rule sees the stale measurement
    const ex = unmigrate(pkg);
    expect(numberEvidence(withParam(ex.net, 'DRAW.serviceMean', 0.2), 'DRAW.serviceMean')).toBe('assumed');
    expect(numberEvidence(ex.net, 'DRAW.serviceMean')).toBe('measured');
  });
});

describe('reading outputs', () => {
  it('explain: ok envelope → bottleneck + headline + basis; refusal/garbage → null', () => {
    const e = readExplain(explainDoc)!;
    expect(e.bottleneck).toMatchObject({ id: 'DRAW' });
    expect(e.headline.length).toBeGreaterThan(3);
    expect(e.basis).toContain('повторов 5');
    expect(readExplain({ status: 'invalid', errors: [] })).toBeNull();
    expect(readExplain(null)).toBeNull();
    expect(readExplain('x')).toBeNull();
  });
  it('next (docs/agent/INTERFACE.md shape) → completeness, quests, missing, locked; sticksOut lands on its step', () => {
    const doc = {
      status: 'ok', meta: { tool: 'ops next', engine: '1.1.0' },
      result: {
        completeness: { score: 42, parts: [{ id: 'numbers', label: 'Числа', score: 10, weight: 0.3, why: 'нет замеров' }] },
        sticksOut: [{ kind: 'bottleneck', step: 'PAY', text: 'касса', numbers: [] }],
        missing: [{ what: 'время кассы', why: 'двигает вывод', howToGet: 'measure', unlocks: [] }],
        locked: [{ claimId: 'agent-PAY', claim: 'агент на кассе', needs: ['замер времени'] }],
        quests: [{ title: 'Замерить кассу', steps: ['10 визитов с секундомером'], command: 'ops next ws' }],
        gaps: [],
      },
    };
    const n = readNext(doc)!;
    expect(n.score).toBe(42);
    expect(n.parts[0]).toMatchObject({ id: 'numbers', score: 10 });
    expect(n.quests[0]).toEqual({ title: 'Замерить кассу', steps: ['10 визитов с секундомером'], command: 'ops next ws' });
    expect(n.locked[0]!.needs).toEqual(['замер времени']);
    expect(readNext(null)).toBeNull();
    const ex = unmigrate(fresh());
    const pic = buildPicture({ pkg: fresh(), net: ex.net, next: n, explain: null });
    expect(pic.nodes.find((x) => x.id === 'PAY')!.findings).toEqual([{ kind: 'bottleneck', text: 'касса', from: 'next' }]);
    const html = renderToStaticMarkup(createElement(NextCard, { next: n, stale: false, workspace: 'ws' }));
    expect(html).toContain('Замерить кассу');
    expect(html).toContain('42');
  });
  it('no out/next.json → the side panel tells to run ops next', () => {
    const html = renderToStaticMarkup(createElement(NextCard, { next: null, stale: false, workspace: 'clinic' }));
    expect(html).toContain('ops next clinic --json');
  });
});

describe('page render', () => {
  it('desktop map and narrow list both render every step with its evidence word and the legend', () => {
    const pic = pictureOf(fresh());
    for (const narrow of [false, true]) {
      const html = renderToStaticMarkup(createElement(PictureView, { pic, workspace: 'clinic', narrow, stale: { explain: false, next: false }, computing: false, editedCount: 0, sources: null }));
      expect(html).toContain('Процедурный кабинет: забор крови');
      expect(html).toContain('допущение');
      expect(html).toContain('пробел'); // legend
      expect(html).toContain('затор');
    }
  });
});

describe('helpers', () => {
  it('durations in words', () => {
    expect(durationWords(0.33, 'hour')).toBe('20 мин');
    expect(durationWords(24, 'hour')).toBe('24 ч');
    expect(durationWords(0.05, 'hour')).toBe('3 мин');
    expect(durationWords(3, 'day')).toBe('3 дн');
  });
  it('layout: unreachable nodes still placed; cycle edge is back', () => {
    const l = layout(['A', 'B', 'C', 'X', 'SINK'], [{ from: 'A', to: 'B' }, { from: 'B', to: 'C' }, { from: 'C', to: 'B' }, { from: 'C', to: 'SINK' }], 'A');
    expect(l.layer.get('X')).toBe(3);
    expect(l.layer.get('SINK')).toBe(4);
    expect(l.back.has('C>B')).toBe(true);
    expect(l.back.has('B>C')).toBe(false);
  });
});
