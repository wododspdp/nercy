/**
 * "Holds / what to measure" in the decision card — a shared module (`robustness.ts`:
 * the `Robustness` view, `robustnessLines` lines), without a second heavy computation: from the scenarios the artifact already computed.
 *  • holds — the gain is > 0 and the leader is the same in every scenario; otherwise "holds unless …" naming the scenario;
 *  • "what to measure" — numbers of the scenarios where the decision does not hold come first; values are taken from the scenario network;
 *  • the "worst corner" (everything at once) is not attributed to any number; no scenarios — no block;
 *  • the card sheet prints the lines verbatim; on the live artifact (the flip scene) — "does not hold", λ / τ are to be measured.
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { replicate } from '@ops/core';
import { SANDBOX_SINK, toNetworkCfg, type SandboxNet } from './sandbox.js';
import { DEFAULT_ECONOMICS } from './economics.js';
import { candidateInterventions } from './interventions.js';
import { buildScenarios, type ScenarioSet } from './uncertainty.js';
import { buildDecision, renderDecisionMarkdown, DECISION_MD_ROBUST_BASIS, type DecisionArtifact, type EvaluatedIntervention } from './decision.js';
import { decisionRobustness, robustnessLines, SOURCE_WEIGHT } from './robustness.js';
import { setMark } from './param-marks.js';
import { DecisionSheet } from '../components/DecisionPanel.js';
/** the input caption is a single one, from `decision.ts` (the on-screen sheet imports it) */
const DECISION_ROBUST_BASIS = DECISION_MD_ROBUST_BASIS;

const BASE: SandboxNet = setMark({
  source: { lambda: 2, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
}, 'source.lambda', { tag: 'measured' });
const withL = (l: number): SandboxNet => ({ ...BASE, source: { ...BASE.source, lambda: l } });
const withT = (t: number): SandboxNet => ({ ...BASE, stations: [{ ...BASE.stations[0]!, serviceMean: t }] });
const SCEN: ScenarioSet = {
  hasProvenance: true, notes: ['cv: интервала нет.'],
  scenarios: [
    { id: 'base', label: 'база', net: BASE, shifts: [] },
    { id: 'lambda-lo', label: 'λ ниже', net: withL(1.5), shifts: ['λ 2 → 1.5'] },
    { id: 'lambda-hi', label: 'λ выше', net: withL(2.5), shifts: ['λ 2 → 2.5'] },
    { id: 'tau-hi', label: 'τ выше', net: withT(1.3), shifts: ['τ «S1» → 1.3'] },
    { id: 'worst-corner', label: 'худший угол', net: { ...withT(1.3), source: { ...BASE.source, lambda: 2.5 } }, shifts: ['λ → 2.5', 'τ «S1» → 1.3'] },
  ],
};
const ev = (gains: Record<string, number>, o: Partial<EvaluatedIntervention> = {}): EvaluatedIntervention => ({
  intervention: { kind: 'add-server', label: '+1 прибор' } as never,
  gain: gains['base']!, se: 1,
  perScenario: Object.entries(gains).map(([id, gain]) => ({ scenarioId: id as never, label: SCEN.scenarios.find((s) => s.id === id)!.label, gain, se: 1, lossShare: 0, leadP95: 1 })),
  flips: [], leaderChanges: [], paidInModel: true, lossShare: 0, served: 1, arrivals: 1, leadP95: 1, robustnessChecked: true, ...o,
});
const art = (e: EvaluatedIntervention | null, ranked: EvaluatedIntervention[] = e === null ? [] : [e]): Pick<DecisionArtifact, 'recommended' | 'ranked' | 'scenarios'> => ({ recommended: e, ranked, scenarios: SCEN });

describe('Б-302: decisionRobustness — из посчитанных сценариев', () => {
  it('держится: выгода > 0 и лидер тот же везде; измерить — по сдвигу выгоды × вес источника', () => {
    const r = decisionRobustness(art(ev({ base: 1000, 'lambda-hi': 900, 'tau-hi': 400, 'worst-corner': 300 })))!;
    expect(r.kind).toBe('compare');
    expect(r.holds).toBe(true);
    expect(r.headline).toContain('Решение держится: «+1 прибор» выгодно и остаётся лучшим во всех 3 сценариях');
    expect(r.holdsIf).toEqual([]);
    expect(r.checked).toEqual(['S1.serviceMean', 'source.lambda']);
    // τ without a mark ("not set", weight 1): shift 600 × 1; λ is measured (weight 0.25): 100 × 0.25 — τ first
    expect(r.measureFirst.map((m) => m.path)).toEqual(['S1.serviceMean', 'source.lambda']);
    expect(r.measureFirst[0]!.score).toBe(600 * SOURCE_WEIGHT.unset);
    expect(r.measureFirst[1]!.score).toBe(100 * SOURCE_WEIGHT.measurement);
    expect(r.measureFirst[1]).toMatchObject({ value: 2, lo: 2, hi: 2.5, flips: false, source: 'measurement' });
    expect(r.notChecked).toEqual([{ path: 'сценарии', why: 'cv: интервала нет' }]);
  });

  it('не держится: сценарий, где выгода исчезает, — в условии и первым в «измерить» (даже с меньшим сдвигом)', () => {
    const r = decisionRobustness(art(ev({ base: 1000, 'lambda-hi': -50, 'tau-hi': -900, 'worst-corner': -2000 }, { flips: ['lambda-hi'] as never })))!;
    expect(r.holds).toBe(false);
    expect(r.headline).toBe('Решение держится, если числа не уходят в «λ выше» — там выгода «+1 прибор» исчезает или выигрывает другой вариант');
    expect(r.holdsIf).toHaveLength(1);
    // money is formatted as in the card (`money`): thousands separated by a non-breaking space
    const sp = (s: string): string => s.replace(/ /g, ' ');
    expect(sp(r.holdsIf[0]!)).toMatch(/^«\+1 прибор: выгода \$1 000» держится, если не «λ выше» \(λ 2 → 2\.5\): там Δприбыли −\$50 — выгода исчезает$/);
    expect(r.measureFirst[0]).toMatchObject({ path: 'source.lambda', flips: true });
    expect(sp(r.measureFirst[0]!.why)).toBe('в сценарии «λ выше» выгода $1 000 → −$50: исчезает');
    expect(r.measureFirst[1]).toMatchObject({ path: 'S1.serviceMean', flips: false });
    // flip score — 1 + the share of the gain lost (at most 1): 1050 / 1000 → 2
    expect(r.measureFirst[0]!.score).toBe(2);
  });

  it('два переворота: счёт по доле потерянной выгоды; причина — первого сценария числа', () => {
    const r = decisionRobustness(art(ev({ base: 1000, 'lambda-lo': -100, 'lambda-hi': -300, 'tau-hi': 950 }, { flips: ['lambda-lo', 'lambda-hi'] as never, leaderChanges: [] })))!;
    expect(r.measureFirst[0]).toMatchObject({ path: 'source.lambda', flips: true, lo: 1.5, hi: 2.5 });
    expect(r.measureFirst[0]!.score).toBeCloseTo(1 + 1, 12);
    expect(r.measureFirst[0]!.why).toContain('«λ ниже»');
    const half = decisionRobustness(art(ev({ base: 1000, 'lambda-hi': 600, 'tau-hi': 950 }, { leaderChanges: ['lambda-hi'] as never })))!;
    expect(half.measureFirst[0]!.score).toBeCloseTo(1.4, 12);
  });

  it('смена лидера — тоже «не держится», словами «выигрывает другой вариант»', () => {
    const r = decisionRobustness(art(ev({ base: 1000, 'lambda-hi': 800, 'tau-hi': 900 }, { leaderChanges: ['tau-hi'] as never })))!;
    expect(r.holds).toBe(false);
    expect(r.holdsIf[0]).toContain('«τ выше»');
    expect(r.holdsIf[0]).toContain('выигрывает другой вариант');
    expect(r.measureFirst[0]).toMatchObject({ path: 'S1.serviceMean', flips: true });
    expect(r.measureFirst[0]!.why).toContain('выигрывает другой вариант');
  });

  it('«худший угол» числу не приписывается: не держится, но ни одно число не «переворачивает»', () => {
    const r = decisionRobustness(art(ev({ base: 1000, 'lambda-hi': 900, 'tau-hi': 800, 'worst-corner': -10 }, { flips: ['worst-corner'] as never })))!;
    expect(r.holds).toBe(false);
    expect(r.holdsIf[0]).toContain('«худший угол»');
    expect(r.measureFirst.every((m) => !m.flips)).toBe(true);
    // the gain shift of the worst corner (1010) is not attributed either
    expect(r.measureFirst.find((m) => m.path === 'S1.serviceMean')!.score).toBe(200);
  });

  it('выгоды нет и на базе — «решения нет», не «держится»', () => {
    const r = decisionRobustness(art(null, [ev({ base: -5, 'lambda-hi': -1 })]))!;
    expect(r.holds).toBe(false);
    expect(r.headline).toMatch(/^Решения нет: «\+1 прибор» и на базе не даёт выгоды/);
  });

  it('проверять нечем — null: сценариев нет, финалиста не проверяли, артефакт без кандидатов', () => {
    expect(decisionRobustness(art(ev({ base: 1000 })))).toBeNull();
    expect(decisionRobustness(art(ev({ base: 1000, 'lambda-hi': 1 }, { robustnessChecked: false })))).toBeNull();
    expect(decisionRobustness(art(null, [ev({ base: 1000, 'lambda-hi': 1 }, { robustnessChecked: false })]))).toBeNull();
    expect(decisionRobustness(art(null, []))).toBeNull();
  });

  it('без рекомендации — лучший проверенный финалист', () => {
    const a = ev({ base: 10, 'lambda-hi': 1 }, { robustnessChecked: false });
    const b = ev({ base: 5, 'lambda-hi': 4 }, { intervention: { kind: 'buffer', label: 'буфер' } as never });
    expect(decisionRobustness(art(null, [a, b]))!.headline).toContain('«буфер»');
  });
});

describe('Б-302: живой артефакт — переворот Ф41 и лист карточки', () => {
  const est = (value: number, lo: number, hi: number, n = 60) => ({ value, ci: { lo, hi }, n });
  // the same network as the flip scene in decision.test.ts: "remove a server" pays off at the point but not at the upper bound of λ
  const net: SandboxNet = {
    source: { lambda: 2.4, cv: 1, route: 'S1' },
    stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 6, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    provenance: {
      kind: 'log-import', records: 60, window: { from: 0, to: 100 },
      stations: [{ id: 'S1', logNode: 'ПРИЁМ', records: 60, lambda: { ...est(2.4, 1.9, 3.4), window: 100, windowGiven: false }, serviceMean: est(1, 0.8, 1.5), serviceCv: est(1, 0.8, 1.3), arrivalCv: est(1, 0.85, 1.2) }],
      assumptions: [], diagnoses: [],
    },
  };
  const RUN = { seed: 20260728, R: 5, warmup: 500, horizon: 4_000 };

  it('«не держится», измерить первым — числа сценариев переворота; лист печатает строки дословно и вход', async () => {
    const a = await buildDecision({
      net, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(net), scenarios: buildScenarios(net),
      run: async (n: SandboxNet) => replicate(toNetworkCfg(n), RUN), meta: { seed: RUN.seed, replications: RUN.R, warmup: RUN.warmup, horizon: RUN.horizon, source: 'тест' },
    });
    expect(a.recommended!.flips).toContain('lambda-hi');
    const r = decisionRobustness(a)!;
    expect(r.holds).toBe(false);
    expect(r.holdsIf.some((h) => h.includes('λ'))).toBe(true);
    expect(r.measureFirst[0]!.flips).toBe(true);
    expect(['source.lambda', 'S1.serviceMean']).toContain(r.measureFirst[0]!.path);
    const html = renderToStaticMarkup(createElement(DecisionSheet, { decision: a, onClose: () => {} }));
    expect(html).toContain('data-testid="decision-robustness" data-holds="no"');
    const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
    const l = robustnessLines(r);
    const holdsUl = /data-testid="decision-robust-holds">([\s\S]*?)<\/ul>/.exec(html)![1]!;
    expect([...holdsUl.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1])).toEqual(l.holds.map(esc));
    for (const x of l.measure) expect(html).toContain(esc(x));
    expect(html).toContain(esc(DECISION_ROBUST_BASIS));
    // the card's Markdown has the same "holds / what to measure" lines and the same input as the on-screen sheet
    const md = renderDecisionMarkdown(a);
    const sec = (title: string): string => md.split(`### ${title}\n\n`)[1]!.split('\n\n')[0]!;
    expect(sec('На чём держится вывод').split('\n')).toEqual(l.holds.map((x) => `- ${x}`));
    expect(l.measure.length).toBeGreaterThan(0);
    expect(sec('Что измерить дальше').split('\n')).toEqual(l.measure);
    expect(md).toContain(`_${DECISION_ROBUST_BASIS}_`);
    // order as on screen: scenario table → "holds" block → warnings/assumptions
    expect(md.indexOf('| сценарий параметров |')).toBeLessThan(md.indexOf('### На чём держится вывод'));
    expect(md.indexOf('### Что измерить дальше')).toBeLessThan(md.indexOf('### Допущения, а не измерения'));
  }, 300_000);

  it('сценариев нет (числа без интервалов замера) — блока нет', async () => {
    const bare: SandboxNet = { source: { lambda: 2.4, cv: 1, route: 'S1' }, stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 6, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const R2 = { seed: 3, R: 2, warmup: 50, horizon: 400 };
    const a = await buildDecision({
      net: bare, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(bare).slice(0, 2), scenarios: buildScenarios(bare),
      run: async (n: SandboxNet) => replicate(toNetworkCfg(n), R2), meta: { seed: R2.seed, replications: R2.R, warmup: R2.warmup, horizon: R2.horizon, source: 'тест' },
    });
    expect(decisionRobustness(a)).toBeNull();
    expect(renderToStaticMarkup(createElement(DecisionSheet, { decision: a, onClose: () => {} }))).not.toContain('decision-robustness');
    // and the Markdown has no block either — the export is not richer than the screen
    expect(renderDecisionMarkdown(a)).not.toContain('На чём держится вывод');
  }, 120_000);
});
