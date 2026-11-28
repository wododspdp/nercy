/**
 * Rollout and payback as a range. Locks:
 *  1. item input: a refusal in words (empty, not a number, < 0, "from" > "to"), an empty "to" = a point;
 *  2. the sum is a range; no items → "not set", not zero;
 *  3. payback: best = min price ÷ max benefit, worst = max price ÷ min benefit; the benefit may be 0 →
 *     "or will not pay back"; not more profitable → "does not pay back"; not measured → "not measured"; no price → "not set";
 *  4. the period in weeks only when the unit is known; longer than the run window — named as an assumption.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseRolloutLine, rolloutTotal, paybackRange, paybackText, durationText, paybackCell } from './rollout.js';
import { useVariantsStore } from '../variants-store.js';
import { useSandboxStore } from '../sandbox-store.js';
import { RolloutView } from '../components/designer/rollout-ui.js';
import { ScenarioCompareView } from '../components/ScenarioCompare.js';
import { scenarioReport } from './scenarios.js';
import { SCENARIO_RUN } from './scenario-screen.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

describe('Д3: ввод статьи', () => {
  it('принимает «от–до», запятую и пробелы в числе; пустое «до» — точка', () => {
    expect(parseRolloutLine(' обучение ', '500', '800')).toEqual({ line: { label: 'обучение', lo: 500, hi: 800 } });
    expect(parseRolloutLine('CRM', '1 500,5', '')).toEqual({ line: { label: 'CRM', lo: 1500.5, hi: 1500.5 } });
  });
  it.each([
    ['', '1', '2', 'назови статью'],
    ['а', '', '2', 'укажи сумму «от»'],
    ['а', 'x', '2', 'сумма — число'],
    ['а', '1', 'y', 'сумма — число'],
    ['а', '-1', '2', 'сумма ≥ 0'],
    ['а', '1', '-2', 'сумма ≥ 0'],
    ['а', '5', '2', '«от» больше «до»'],
  ])('отказ: «%s» %s–%s → %s', (l, lo, hi, why) => {
    const r = parseRolloutLine(l, lo, hi);
    expect('error' in r && r.error).toContain(why);
  });
});

describe('Д3: сумма вилкой', () => {
  it('нет статей — не задана (null), а не ноль', () => {
    expect(rolloutTotal(undefined)).toBeNull();
    expect(rolloutTotal([])).toBeNull();
  });
  it('края складываются по отдельности', () => {
    expect(rolloutTotal([{ label: 'a', lo: 500, hi: 800 }, { label: 'b', lo: 2000, hi: 3500 }])).toEqual({ lo: 2500, hi: 4300 });
  });
});

describe('🔴 Д3: окупаемость вилкой', () => {
  const W = 1000;
  it('лучший = мин. цена ÷ макс. выгода, худший = макс. цена ÷ мин. выгода (на ед. времени)', () => {
    // benefit over a window of 1000: 2000…4000 → 2…4 per unit; price 100…300 → best 25, worst 150
    expect(paybackRange({ lo: 100, hi: 300 }, { lo: 2000, hi: 4000 }, W)).toEqual({ kind: 'range', best: 25, worst: 150 });
  });
  it('выгода может быть нулевой → «от … или не окупится»', () => {
    const p = paybackRange({ lo: 100, hi: 300 }, { lo: -50, hi: 4000 }, W);
    expect(p).toEqual({ kind: 'uncertain', best: 25 });
    expect(paybackText(p, undefined, W)).toBe('от 25 ед. времени — или не окупится: выгода может быть нулевой');
    expect(paybackRange({ lo: 100, hi: 300 }, { lo: 0, hi: 4000 }, W).kind).toBe('uncertain');
  });
  it('вариант не прибыльнее базы → не окупается', () => {
    expect(paybackRange({ lo: 1, hi: 2 }, { lo: -10, hi: 0 }, W)).toEqual({ kind: 'never' });
    expect(paybackText({ kind: 'never' }, undefined, W)).toBe('не окупается: вариант не прибыльнее «Как есть»');
  });
  it('цены нет → «не задана», выгоды нет (не прогнан) → «не измерено» — не путаются с «не окупается»', () => {
    expect(paybackText(paybackRange(null, { lo: 1, hi: 2 }, W), undefined, W)).toBe('цена внедрения не задана');
    expect(paybackText(paybackRange({ lo: 1, hi: 2 }, { lo: NaN, hi: NaN }, W), undefined, W)).toBe('выгода не измерена');
    expect(paybackRange({ lo: 1, hi: 2 }, { lo: 1, hi: 2 }, 0).kind).toBe('unmeasured');
  });
  it('бесплатное внедрение при надёжной выгоде — «сразу»', () => {
    const p = paybackRange({ lo: 0, hi: 0 }, { lo: 10, hi: 20 }, W);
    expect(paybackText(p, 168, W)).toBe('сразу');
  });
  it('неделями — только при известной единице; точка — одним числом', () => {
    const p = paybackRange({ lo: 168, hi: 168 }, { lo: 1000, hi: 1000 }, W); // 168 units = 1 week when the unit is hours
    expect(paybackText(p, 168, W)).toBe('1 нед.');
    expect(paybackText(p, undefined, W)).toBe('168 ед. времени');
    expect(durationText(1260, 168)).toBe('7,5 нед.');
  });
  it('дольше окна прогона — сказано, что это допущение', () => {
    const p = paybackRange({ lo: 100, hi: 3000 }, { lo: 2000, hi: 4000 }, W); // worst 1500 > the window of 1000
    expect(paybackText(p, undefined, W)).toBe('25 … 1\u00a0500 ед. времени (дольше окна прогона — допущение, что выгода держится)');
    expect(paybackText(paybackRange({ lo: 100, hi: 2000 }, { lo: 2000, hi: 4000 }, W), undefined, W)).not.toContain('допущение');
  });
});

describe('Д3: стор вариантов', () => {
  beforeEach(() => { useSandboxStore.getState().reset(); useVariantsStore.getState().clear(); });
  const V = () => useVariantsStore.getState();
  it('у «Как есть» статей нет — отказ словами; у варианта — хранятся копией', () => {
    V().add();
    expect(V().setRollout('v0', [{ label: 'a', lo: 1, hi: 2 }])).toContain('база');
    const lines = [{ label: 'a', lo: 1, hi: 2 }];
    expect(V().setRollout('v1', lines)).toBeNull();
    lines[0]!.lo = 999;
    expect(V().variants.find((v) => v.id === 'v1')!.rollout).toEqual([{ label: 'a', lo: 1, hi: 2 }]);
    expect(V().variants.find((v) => v.id === 'v0')!.rollout).toBeUndefined();
    expect(V().setRollout('нет', [])).toBe('нет такого варианта');
  });
  it('пустой список снимает статьи; переключение вариантов их не теряет; новый вариант — без статей', () => {
    V().add();
    V().setRollout('v1', [{ label: 'a', lo: 1, hi: 2 }]);
    V().switchTo('v0');
    V().switchTo('v1');
    expect(V().variants.find((v) => v.id === 'v1')!.rollout).toHaveLength(1);
    V().add();
    expect(V().variants.find((v) => v.id === 'v2')!.rollout).toBeUndefined();
    V().setRollout('v1', []);
    expect('rollout' in V().variants.find((v) => v.id === 'v1')!).toBe(false);
  });
});

describe('Д3: экран', () => {
  it('у базы поля нет; итог вилкой или «не задана»; отказ — видимой строкой', () => {
    const html = renderToStaticMarkup(createElement(RolloutView, {
      variants: [{ id: 'v0', name: 'Как есть' }, { id: 'v1', name: 'Вариант 1', rollout: [{ label: 'обучение', lo: 500, hi: 800 }, { label: 'CRM', lo: 2000, hi: 2000 }] }, { id: 'v2', name: 'Вариант 2' }],
      errors: { v2: 'сумма ≥ 0' },
      onAdd: () => true, onRemove: () => undefined,
    }));
    expect(html).not.toContain('data-rollout="v0"');
    expect(html).toMatch(/Вариант 1<\/b> — <span data-testid="rollout-total">итого \$2\u00a0500 … \$2\u00a0800<\/span>/);
    expect(html).toContain('CRM: $2\u00a0000<');
    expect(html).toMatch(/Вариант 2<\/b> — <span data-testid="rollout-total">цена внедрения не задана/);
    expect(html).toContain('⛔ сумма ≥ 0');
  });

  const net = (rate: number): SandboxNet => ({
    source: { lambda: 0.8, cv: 1 },
    stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, rate, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  });
  const specs = [{ id: 'v0', label: 'Как есть', net: net(2), baseline: true }, { id: 'v1', label: 'дешевле', net: net(1) }, { id: 'v2', label: 'без цены', net: net(1) }];
  const report = scenarioReport(specs, { seed: 7, R: 3, ...SCENARIO_RUN, metric: 'profit' });
  const view = (patch: Partial<Parameters<typeof ScenarioCompareView>[0]>): string => renderToStaticMarkup(createElement(ScenarioCompareView, {
    own: SCENARIO_RUN, current: SCENARIO_RUN, currentSeed: 7, slots: specs.map((s) => ({ id: s.id, label: s.label })),
    metric: 'profit', busy: false, err: null, report, multi: null,
    onAdd: () => undefined, onClear: () => undefined, onMetric: () => undefined, onRun: () => undefined, onRunAll: () => undefined,
    ...patch,
  }));

  it('колонка окупаемости у денег: база «—», вилка по варианту, «не задана» у варианта без цены', () => {
    // the benefit is exact: −1 on the rate × 2 people × window 20000 = $40 000 over the window = 2 per unit of time
    const html = view({ rollout: { v0: null, v1: { lo: 168, hi: 336 }, v2: null }, unitsPerWeek: 168 });
    const cells = [...html.matchAll(/<td data-testid="sc-payback">([^<]*)<\/td>/g)].map((m) => m[1]);
    expect(cells).toEqual(['—', '0,5 … 1 нед.', 'цена внедрения не задана']);
    expect(html).toContain('<th>окупаемость</th>');
  });

  it('нет цен внедрения (Конструктор) или метрика не деньги — колонки нет', () => {
    expect(view({})).not.toContain('окупаемость');
    const lead = scenarioReport(specs, { seed: 7, R: 3, ...SCENARIO_RUN, metric: 'leadMean' });
    expect(view({ report: lead, metric: 'leadMean', rollout: { v1: { lo: 1, hi: 2 } } })).not.toContain('окупаемость');
  });
});

describe('Д3: добивка мутаций', () => {
  it('единица 0 в неделе — не неделя', () => {
    expect(durationText(5, 0)).toBe('5 ед. времени');
  });

  it('окупаемость берёт ИНТЕРВАЛ выгоды, не одно среднее: шумная пара — «или не окупится» / вилка шире точки', () => {
    const noisyNet = (servers: number): SandboxNet => ({
      source: { lambda: 1.6, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers, rate: 0.05, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    });
    const sp = [{ id: 'v0', label: 'Как есть', net: noisyNet(2), baseline: true }, { id: 'v1', label: '+1 человек', net: noisyNet(3) }];
    const rep = scenarioReport(sp, { seed: 7, R: 3, ...SCENARIO_RUN, metric: 'profit' });
    const row = rep.rows.find((r) => r.id === 'v1')!;
    expect(row.ciHi - row.ciLo).toBeGreaterThan(0);
    const W = SCENARIO_RUN.horizon - SCENARIO_RUN.warmup;
    const cost = { lo: 1000, hi: 1000 };
    const byCi = paybackText(paybackRange(cost, { lo: row.ciLo, hi: row.ciHi }, W), undefined, W);
    const byMean = paybackText(paybackRange(cost, { lo: row.diff, hi: row.diff }, W), undefined, W);
    expect(byCi).not.toBe(byMean);
    const html = renderToStaticMarkup(createElement(ScenarioCompareView, {
      own: SCENARIO_RUN, current: SCENARIO_RUN, currentSeed: 7, slots: sp.map((s) => ({ id: s.id, label: s.label })),
      metric: 'profit', busy: false, err: null, report: rep, multi: null, rollout: { v0: null, v1: cost },
      onAdd: () => undefined, onClear: () => undefined, onMetric: () => undefined, onRun: () => undefined, onRunAll: () => undefined,
    }));
    expect([...html.matchAll(/<td data-testid="sc-payback">([^<]*)<\/td>/g)].map((m) => m[1])).toEqual(['—', byCi]);
  });
});

describe('🔴 ревью Д3', () => {
  const W = 20000;
  it('H1: база отчёта не «Как есть» — срок не считается, причина словами', () => {
    const cell = paybackCell({ id: 'v2', ciLo: 100, ciHi: 200 }, { baselineId: 'v1', intendedBaseId: 'v0', pair: { se: 1, exact: false } }, { lo: 1, hi: 2 }, undefined, W);
    expect(cell).toBe('не считается: «Как есть» не прогнан — разница не от него');
    expect(paybackCell({ id: 'v1', ciLo: 0, ciHi: 0 }, { baselineId: 'v1', intendedBaseId: 'v0', pair: undefined }, null, undefined, W)).toBe('—');
  });

  it('H1 на настоящем отчёте: «Как есть» с ошибкой сети', () => {
    const bad = (rate: number, prob = 1): SandboxNet => ({
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, rate, out: [{ to: SANDBOX_SINK, prob }] }],
    });
    const sp = [{ id: 'v0', label: 'Как есть', net: bad(2, 0.3), baseline: true }, { id: 'v1', label: 'а', net: bad(1.5) }, { id: 'v2', label: 'б', net: bad(1) }];
    const rep = scenarioReport(sp, { seed: 7, R: 3, ...SCENARIO_RUN, metric: 'profit' });
    expect(rep.comparison.baselineId).toBe('v1');
    const html = renderToStaticMarkup(createElement(ScenarioCompareView, {
      own: SCENARIO_RUN, current: SCENARIO_RUN, currentSeed: 7, slots: sp.map((s) => ({ id: s.id, label: s.label })),
      metric: 'profit', busy: false, err: null, report: rep, multi: null, rollout: { v0: null, v1: { lo: 5000, hi: 5000 }, v2: { lo: 168, hi: 336 } },
      onAdd: () => undefined, onClear: () => undefined, onMetric: () => undefined, onRun: () => undefined, onRunAll: () => undefined,
    }));
    const cells = [...html.matchAll(/<td data-testid="sc-payback">([^<]*)<\/td>/g)].map((m) => m[1]);
    expect(cells.filter((c) => /нед|ед\. времени/.test(c!))).toEqual([]);
    expect(cells).toContain('не считается: «Как есть» не прогнан — разница не от него');
  });

  it('M1: разброс ровно ноль у НЕ точной пары — «выгода не измерена», а у точной — срок', () => {
    const ctx = (se: number, exact: boolean) => ({ baselineId: 'v0', intendedBaseId: 'v0', pair: { se, exact } });
    const row = { id: 'v1', ciLo: 20000, ciHi: 20000 };
    expect(paybackCell(row, ctx(0, false), { lo: 1000, hi: 1000 }, undefined, W)).toBe('выгода не измерена');
    expect(paybackCell(row, ctx(0, true), { lo: 1000, hi: 1000 }, undefined, W)).toBe('1\u00a0000 ед. времени');
    expect(paybackCell(row, ctx(5, false), { lo: 1000, hi: 1000 }, undefined, W)).toBe('1\u00a0000 ед. времени');
  });

  it('H2: сброс вариантов — новое поколение (панель пересоздаётся по ключу)', () => {
    useSandboxStore.getState().reset();
    const e0 = useVariantsStore.getState().epoch;
    useVariantsStore.getState().add();
    useVariantsStore.getState().clear();
    expect(useVariantsStore.getState().epoch).toBe(e0 + 1);
  });

  it('L1: произвольная единица — «ед. времени», как в остальном продукте', () => {
    expect(durationText(100, 50)).toBe('100 ед. времени');
    expect(durationText(14, 7)).toBe('2 нед.');
  });

  it('L2: мелкий срок не печатается нулём', () => {
    expect(durationText(5, 168)).toBe('0,03 нед.');
  });

  it.each(['0x10', '1e9', '1.2.3', '-0', 'Infinity'])('L3: «%s» — не сумма', (t) => {
    expect('error' in parseRolloutLine('а', t, '')).toBe(true);
  });
});

describe('ревью Д3 (M1) на экране: детерминированная сеть, разброс ровно ноль', () => {
  it('колонка пишет «выгода не измерена», а не точный срок', () => {
    const det = (servers: number): SandboxNet => ({
      source: { lambda: 0.8, cv: 0 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 0, servers, rate: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    });
    const sp = [{ id: 'v0', label: 'Как есть', net: det(3), baseline: true }, { id: 'v1', label: '−1 прибор', net: det(2) }];
    const rep = scenarioReport(sp, { seed: 7, R: 3, ...SCENARIO_RUN, metric: 'profit' });
    const p = rep.comparison.pairwise[0]!;
    expect(p.se).toBe(0);
    expect(p.exact).toBe(false);
    expect(p.diff).toBeGreaterThan(0);
    const html = renderToStaticMarkup(createElement(ScenarioCompareView, {
      own: SCENARIO_RUN, current: SCENARIO_RUN, currentSeed: 7, slots: sp.map((s) => ({ id: s.id, label: s.label })),
      metric: 'profit', busy: false, err: null, report: rep, multi: null, rollout: { v0: null, v1: { lo: 1000, hi: 1000 } },
      onAdd: () => undefined, onClear: () => undefined, onMetric: () => undefined, onRun: () => undefined, onRunAll: () => undefined,
    }));
    expect([...html.matchAll(/<td data-testid="sc-payback">([^<]*)<\/td>/g)].map((m) => m[1])).toEqual(['—', 'выгода не измерена']);
  });
});
