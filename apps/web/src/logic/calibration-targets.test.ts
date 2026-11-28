/**
 * Calibration targets as SHARES and QUANTILES (e.g. "the senior does N% of handovers",
 * "M% of handovers are 3+ h later than planned", "p95 delay X–Y h"). Extraction references are computed by hand
 * on a synthetic result; convergence is checked on the live engine, with the measurement taken from the same model at
 * a known τ* on DIFFERENT random numbers (as in calibration.test.ts).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { calibrate, metricOf, metricRead, parseCalibration, parseMetric, type RunReps } from './calibration.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const rep = (o: Record<string, unknown>): RunResult => ({ leadP50: 1, leadP95: 2, throughput: 0.5, leadTimes: [], stations: [], ...o }) as unknown as RunResult;

describe('У11+: имена целей — разбор и отказ битых', () => {
  it('годные имена всех видов принимаются', () => {
    const ok = [
      'leadP50', 'leadP95', 'throughput', 'S.wq', 'S.rho',
      'S.wqP95', 'S.выдача.wqP95', 'lead.выдача.p50', 'lead.выдача.p95',
      'share.Старший@выдача', 'share.Старший@выдача,приёмка',
      'lead.over:3', 'lead.over:2.5', 'lead.выдача.over:3',
      'lag.p50', 'lag.выдача.p95', 'lag.выдача.over:3', 'lag.early:1.5',
    ];
    const w: string[] = [];
    const got = parseCalibration(ok.map((metric) => ({ metric, target: metric.includes('over') || metric.includes('early') || metric.startsWith('share') ? 0.2 : 3 })), w);
    expect(w).toEqual([]);
    expect(got!.map((t) => t.metric)).toEqual(ok);
  });

  it('разбор вида: доля человека — человек и список шагов; порог — число', () => {
    expect(parseMetric('share.Старший@выдача,приёмка')).toEqual({ kind: 'share', person: 'Старший', stations: ['выдача', 'приёмка'] });
    expect(parseMetric('lead.over:2.5')).toEqual({ kind: 'leadOver', x: 2.5 });
    expect(parseMetric('lead.выдача.over:3')).toEqual({ kind: 'leadOver', x: 3, cls: 'выдача' });
    expect(parseMetric('lag.выдача.early:1')).toEqual({ kind: 'lag', cls: 'выдача', stat: 'early', x: 1 });
    expect(parseMetric('S.выдача.wqP95')).toEqual({ kind: 'stationClass', station: 'S', cls: 'выдача' });
    // a station named "share" without "@" is a station, not a share
    expect(parseMetric('share.wq')).toEqual({ kind: 'station', station: 'share', field: 'wq' });
  });

  it.each([
    ['share.R2@', /после «@» — список шагов/],
    ['share.@A', /человек/],
    ['share.R2@A,,B', /пустой шаг/],
    ['share.R2@A,A', /повтор/],
    ['share.R2@A.wq', /точк/],
    ['lead.выдача.p99', /lead\.<класс>\.p50/],
    ['lead.over:', /lead\.over:<порог>/],
    ['lead.over:abc', /lead\.over:<порог>/],
    ['lead.over:0', /порог — число > 0/],
    ['lag.p75', /lag\.<класс>\.p50/],
    ['S.wqP96', /нужно leadP50/],
    ['S.wqp95', /нужно leadP50/],
    ['S.x.y.wqP95', /нужно leadP50/],
    ['lead.p95', /общий квантиль — leadP50/],
    ['lag.early:0', /lag: порог — число > 0/],
  ])('битое имя «%s» названо с причиной', (metric, why) => {
    const w: string[] = [];
    expect(parseCalibration([{ metric, target: 0.2 }], w)).toBeUndefined();
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(why);
  });

  it('доля вне [0;1] (забыли поделить на 100) и допуск доли > 1 — отказ с причиной; у квантиля 15 — можно', () => {
    const w: string[] = [];
    expect(parseCalibration([{ metric: 'share.R@A', target: 15 }], w)).toBeUndefined();
    expect(w[0]).toMatch(/доля — от 0 до 1/);
    expect(parseCalibration([{ metric: 'lead.over:3', target: 0.2, tol: 2 }], w)).toBeUndefined();
    expect(w[1]).toMatch(/допуск доли — от 0 до 1/);
    expect(parseCalibration([{ metric: 'lead.выдача.p95', target: 15 }], w)).toEqual([{ metric: 'lead.выдача.p95', target: 15 }]);
    expect(w).toHaveLength(2);
    expect(parseCalibration([{ metric: 'lag.early:1', target: 15 }, { metric: 'share.R@A', target: -0.1 }, { metric: 'lag.p95', target: 15 }], w)).toEqual([{ metric: 'lag.p95', target: 15 }]);
    expect(w.slice(2)).toEqual([expect.stringMatching(/доля — от 0 до 1/), expect.stringMatching(/доля — от 0 до 1/)]);
    // bounds are inclusive: 0 and 1 are valid shares, tolerance 1 is valid
    expect(parseCalibration([{ metric: 'share.R@A', target: 0, tol: 1 }, { metric: 'lead.over:2', target: 1 }], w)).toHaveLength(2);
    expect(w).toHaveLength(4);
    expect(parseCalibration([{ metric: 'lag.выдача.over:3', target: 22 }], w)).toBeUndefined();
    expect(w[4]).toMatch(/доля — от 0 до 1/);
  });
});

describe('У11+: извлечение из результата (эталон — ручной расчёт)', () => {
  const r = rep({
    leadTimes: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    leadByClass: [{ id: 'выдача', n: 10, p50: 3, p95: 9, mean: 4 }, { id: 'приёмка', n: 5, p50: 2, p95: 5, mean: 2.5 }],
    stations: [
      { id: 'A', Wq: 1, rho: 0.5, WqP95: 7, served: 40, byClass: [{ id: 'выдача', priority: 0, Wq: 2, WqP95: 11, served: 30 }] },
      { id: 'B', Wq: 1, rho: 0.5, WqP95: 4, served: 60 },
      { id: 'C', Wq: 1, rho: 0.5, WqP95: 4, served: 100 },
    ],
    resources: [
      { id: 'R1', utilization: 0.5, served: 175, servedByStation: [{ station: 'A', served: 30 }, { station: 'B', served: 45 }, { station: 'C', served: 100 }] },
      { id: 'R2', utilization: 0.2, served: 25, servedByStation: [{ station: 'A', served: 10 }, { station: 'B', served: 15 }] },
    ],
  });

  it('квантили: время прохода класса (leadByClass) и p95 ожидания шага — общий и по классу', () => {
    expect(metricOf(r, 'lead.выдача.p95')).toBe(9);
    expect(metricOf(r, 'lead.приёмка.p50')).toBe(2);
    expect(metricOf(r, 'A.wqP95')).toBe(7);
    expect(metricOf(r, 'A.выдача.wqP95')).toBe(11);
  });

  it('доля человека: served на шагах / всего served на этих шагах', () => {
    expect(metricOf(r, 'share.R2@A,B')).toBe(25 / 100);
    expect(metricOf(r, 'share.R2@A')).toBe(10 / 40);
    expect(metricOf(r, 'share.R1@A,B,C')).toBe(175 / 200);
    expect(metricOf(r, 'share.R2@C')).toBe(0); // did not work on step C — 0, not "no metric"
    const idle = rep({ stations: [{ id: 'A', served: 0 }], resources: [{ id: 'R', served: 0, servedByStation: [] }] });
    expect(Number.isNaN(metricOf(idle, 'share.R@A'))).toBe(true); // nobody served — undefined, not "0%"
  });

  it('доля выше порога: строго «>», знаменатель — дошедшие за окно', () => {
    expect(metricOf(r, 'lead.over:7')).toBe(0.3); // 8, 9, 10
    expect(metricOf(r, 'lead.over:7.5')).toBe(0.3);
    expect(metricOf(r, 'lead.over:0.5')).toBe(1);
    expect(Number.isNaN(metricOf(rep({ leadTimes: [] }), 'lead.over:1'))).toBe(true);
  });

  it('нет показателя — причина названа, вид причины различает «опечатка» и «движок не отдаёт»', () => {
    expect(metricRead(r, 'lead.курьер.p95')).toMatchObject({ why: expect.stringMatching(/класса «курьер» нет/) });
    expect(metricRead(rep({}), 'lead.выдача.p95')).toMatchObject({ why: expect.stringMatching(/нет времени прохода по классам/) });
    expect(metricRead(r, 'B.выдача.wqP95')).toMatchObject({ why: expect.stringMatching(/у шага «B» нет разреза по классам/) });
    expect(metricRead(r, 'A.курьер.wqP95')).toMatchObject({ why: expect.stringMatching(/класса «курьер» нет/) });
    expect(metricRead(r, 'share.Петя@A')).toMatchObject({ why: expect.stringMatching(/человека «Петя» нет/) });
    expect(metricRead(r, 'share.R2@A,X')).toMatchObject({ why: expect.stringMatching(/шага «X» нет/) });
    expect(metricRead(rep({ stations: [{ id: 'A', served: 1 }] }), 'share.R2@A')).toMatchObject({ why: expect.stringMatching(/нет людей/) });
    // arrival by appointment is wired in: without it in the network — a refusal with a reason (not "the engine does not provide it")
    const lag = metricRead(r, 'lag.выдача.p95');
    expect(lag).toMatchObject({ why: expect.stringMatching(/нет прихода по записи/) });
    expect(lag).not.toHaveProperty('absent');
    expect(metricRead(r, 'lead.выдача.over:3')).toMatchObject({ absent: true, why: expect.stringMatching(/по классу/) });
    expect(metricRead(r, 'A.курьер.wqP95')).not.toHaveProperty('absent');
  });

  it('замок движка: served человека и served шага — одна единица и одно окно (Σ людей по шагу = served шага)', () => {
    const cfg = toNetworkCfg(poolNet(1));
    for (const seed of [1, 7, 2026]) {
      const res = simulate(cfg, { seed, replication: 0, warmup: 300, horizon: 5300 });
      for (const st of res.stations) {
        const byPeople = (res.resources ?? []).reduce((a, p) => a + (p.servedByStation.find((x) => x.station === st.id)?.served ?? 0), 0);
        expect(st.served).toBeGreaterThan(100);
        expect(byPeople).toBe(st.served);
      }
    }
  });
});

/** Two steps fed by a shared pool; R1 picks first (equal speed — declaration order), the "senior" R2 only when R1 is busy. */
function poolNet(tau: number, lo = 0.3, hi = 1.6): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: [
      { id: 'выдача', serviceMean: tau, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'приёмка', prob: 1 }] },
      { id: 'приёмка', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [{ id: 'R1', skills: { 'выдача': 1, 'приёмка': 1 } }, { id: 'Старший', skills: { 'выдача': 1, 'приёмка': 1 } }],
    params: { 'выдача.serviceMean': { tag: 'assumed', lo, hi, source: 'со слов старшего' } },
  };
}

const R = 8;
const W = { warmup: 500, horizon: 20500 };
const run: RunReps = async (net) => {
  const cfg = toNetworkCfg(net);
  const out: RunResult[] = [];
  for (let r = 0; r < R; r++) out.push(simulate(cfg, { seed: 20261106, replication: r, ...W }));
  return out;
};

describe('У11+: калибровка по доле человека', () => {
  const TRUE_TAU = 1.0;
  let TARGET = NaN;
  beforeAll(() => {
    const cfg = toNetworkCfg(poolNet(TRUE_TAU));
    let s = 0;
    for (let r = 0; r < R; r++) s += metricOf(simulate(cfg, { seed: 999, replication: r, ...W }), 'share.Старший@выдача')!;
    TARGET = s / R;
  });

  it('замер «старший делает X% выдач» при τ* = 1.0 → подгонка τ выдачи находит ≈ 1.0, цель совпала', async () => {
    const net = { ...poolNet(0.4), calibration: [{ metric: 'share.Старший@выдача', target: TARGET, tol: 0.01, source: 'журнал выдач' }] };
    const rep0 = await calibrate(net, run);
    expect(TARGET).toBeGreaterThan(0.1);
    expect(TARGET).toBeLessThan(0.5);
    expect(rep0.status).toBe('matched');
    const p = rep0.params[0]!;
    expect(Math.abs(p.fitted - TRUE_TAU)).toBeLessThan(0.15);
    const t = rep0.targets[0]!;
    expect(Math.abs(t.base.mean - TARGET)).toBeGreaterThan(0.05); // at τ = 0.4 the share is far from the measurement
    expect(Math.abs(t.fitted.mean - TARGET)).toBeLessThanOrEqual(Math.max(0.01, (t.fitted.hi - t.fitted.lo) / 2));
  });

  it('недостижимая доля (старший 90% выдач при пуле «первым — R1») — «расхождение», τ у верхнего края вилки и не за ним', async () => {
    const net = { ...poolNet(0.4), calibration: [{ metric: 'share.Старший@выдача', target: 0.9, tol: 0.01 }] };
    const rep0 = await calibrate(net, run);
    expect(rep0.status).toBe('partial');
    expect(rep0.targets[0]!.matched).toBe(false);
    /*
     * Not `atBound === 'hi'`: near the top of the range the share plateaus (seed 1: τ 1.3 → 0.403, 1.6 → 0.429),
     * and replication noise makes the bound no better than the neighbouring point — a lock on "exactly the bound" would hold by seed luck.
     */
    expect(rep0.params[0]!.fitted).toBeGreaterThan(1.4);
    expect(rep0.params[0]!.fitted).toBeLessThanOrEqual(1.6);
    expect(rep0.targets[0]!.fitted.mean).toBeLessThan(0.5); // the report shows how much is achievable
    expect(rep0.targets[0]!.fitted.mean).toBeGreaterThan(rep0.targets[0]!.base.mean + 0.1);
  });

  it('опечатка в человеке — отказ до поиска с причиной', async () => {
    const net = { ...poolNet(0.4), calibration: [{ metric: 'share.Петя@выдача', target: 0.2 }] };
    const rep0 = await calibrate(net, run);
    expect(rep0.status).toBe('refused');
    expect(rep0.reason).toMatch(/человека «Петя» нет/);
  });

  it('цель «опоздание к плану» без прихода по записи в сети — отказ до поиска с причиной', async () => {
    const net = { ...poolNet(0.4), calibration: [{ metric: 'lag.p95', target: 6 }] };
    const r2 = await calibrate(net, run);
    expect(r2.status).toBe('refused');
    expect(r2.reason).toMatch(/нет прихода по записи/);
  });

  it('p95 ожидания шага и доля выше порога — читаются из живого прогона и равны ручному пересчёту', async () => {
    const [r0] = await run(poolNet(1));
    expect(metricOf(r0!, 'выдача.wqP95')).toBe(r0!.stations[0]!.WqP95);
    const over = r0!.leadTimes.filter((x) => x > 3).length / r0!.leadTimes.length;
    expect(metricOf(r0!, 'lead.over:3')).toBe(over);
    expect(over).toBeGreaterThan(0.01);
  });
});

describe('приход по записи: цель «опоздание к плану» (lag.*)', () => {
  const groups = [
    { id: 'выдача', station: 'A', at: 'end' as const, arrived: 10, n: 9, mean: 1.4, p50: 1.2, p95: 9, min: -1.5, max: 14, shares: [{ threshold: -1, share: 0.02 }, { threshold: 3, share: 0.22 }, { threshold: 12, share: 0.04 }] },
    { id: 'приёмка', station: 'B', at: 'end' as const, arrived: 10, n: 10, mean: 0.7, p50: 0.5, p95: 6, min: -3, max: 13, shares: [{ threshold: -1, share: 0.17 }, { threshold: 3, share: 0.14 }] },
  ];
  const withAppt = (g: typeof groups): RunResult => ({ ...rep({}), appointment: g } as unknown as RunResult);
  it('p50/p95, «позже X» (порог X) и «раньше X» (порог −X) — по классу; один класс — можно без имени', () => {
    const r = withAppt(groups);
    expect(metricRead(r, 'lag.выдача.p50')).toEqual({ value: 1.2 });
    expect(metricRead(r, 'lag.приёмка.p95')).toEqual({ value: 6 });
    expect(metricRead(r, 'lag.выдача.over:3')).toEqual({ value: 0.22 });
    expect(metricRead(r, 'lag.выдача.over:12')).toEqual({ value: 0.04 });
    expect(metricRead(r, 'lag.приёмка.early:1')).toEqual({ value: 0.17 });
    expect(metricRead(withAppt([groups[0]!]), 'lag.p50')).toEqual({ value: 1.2 });
  });
  it('без класса при нескольких приходах, чужой класс, порог не из настройки — причина названа', () => {
    const r = withAppt(groups);
    expect(metricRead(r, 'lag.p50')).toMatchObject({ why: expect.stringMatching(/несколько.*укажи класс/) });
    expect(metricRead(withAppt([]), 'lag.p50')).toMatchObject({ why: expect.stringMatching(/нет прихода по записи/) });
    expect(metricRead(r, 'lag.курьер.p50')).toMatchObject({ why: expect.stringMatching(/класса «курьер» нет.*выдача, приёмка/) });
    expect(metricRead(r, 'lag.приёмка.over:12')).toMatchObject({ why: expect.stringMatching(/порога 12 нет/) });
    expect(metricRead(r, 'lag.выдача.early:2')).toMatchObject({ why: expect.stringMatching(/порога -2 нет/) });
  });
  it('живая калибровка: опоздание к плану (конец выдачи) подгоняет время шага', async () => {
    const appt = (tau: number): SandboxNet => {
      const n = poolNet(tau);
      return { ...n, source: { ...n.source, appointment: { lateness: { kind: 'deterministic', mean: 0 }, measureAt: { station: 'выдача', at: 'end' }, thresholds: [-1, 3] } } };
    };
    // the target is taken on DIFFERENT random numbers at τ = 1.0
    const cfg = toNetworkCfg(appt(1.0));
    const truth: RunResult[] = [];
    for (let i = 0; i < R; i++) truth.push(simulate(cfg, { seed: 777, replication: i, ...W }));
    const target = truth.reduce((a, x) => a + x.appointment![0]!.p50, 0) / truth.length;
    const net = { ...appt(0.4), calibration: [{ metric: 'lag.p50', target, tol: 0.05, source: 'бриф калибровки' }] };
    const rep1 = await calibrate(net, run);
    expect(rep1.status).toBe('matched');
    const tau = rep1.net!.stations.find((x) => x.id === 'выдача')!.serviceMean;
    expect(Math.abs(tau - 1.0)).toBeLessThan(0.25);
  });
});

describe('ревью 5632899: выборка, шаг замера, имена', () => {
  const g0 = { id: 'выдача', station: 'A', at: 'end' as const, arrived: 100, n: 100, mean: 1, p50: 1, p95: 5, min: 0, max: 9, shares: [{ threshold: 3, share: 0.2 }] };
  const R1 = (g: typeof g0): RunResult => ({ ...rep({}), appointment: [g] } as unknown as RunResult);
  it('n = 0 на шаге замера — причина «не измерено ни одной заявки», а не NaN', () => {
    expect(metricRead(R1({ ...g0, n: 0, p50: NaN, p95: NaN }), 'lag.p50')).toMatchObject({ why: expect.stringMatching(/не измерено ни одной заявки/) });
  });
  it('предупреждения: p95 по малой выборке — смещение; опоздание измерено у < 90% пришедших — знаменатель', async () => {
    const { sampleWarnings } = await import('./calibration.js');
    expect(sampleWarnings([R1({ ...g0, n: 50 })], 'lag.p95').join(' ')).toMatch(/~50 значениям.*смещено вниз/);
    expect(sampleWarnings([R1({ ...g0, n: 500, arrived: 500 })], 'lag.p95')).toEqual([]);
    expect(sampleWarnings([R1({ ...g0, n: 300, arrived: 500 })], 'lag.over:3').join(' ')).toMatch(/у 60% пришедших/);
    expect(sampleWarnings([R1({ ...g0, n: 480, arrived: 500 })], 'lag.over:3')).toEqual([]);
    // p50 on a small sample — no warning (almost unbiased)
    expect(sampleWarnings([R1({ ...g0, n: 50, arrived: 50 })], 'lag.p50')).toEqual([]);
  });
  it('имена: станция «lead»/«lag» — показатель станции; lag.over:0 — законно, lag.early:0 — нет', () => {
    expect(parseMetric('lead.wq')).toEqual({ kind: 'station', station: 'lead', field: 'wq' });
    expect(parseMetric('lag.rho')).toEqual({ kind: 'station', station: 'lag', field: 'rho' });
    expect(parseMetric('lag.over:0')).toEqual({ kind: 'lag', stat: 'over', x: 0 });
    expect(parseMetric('lag.early:0')).toMatchObject({ why: expect.stringMatching(/порог/) });
  });
  it('валидатор: шаг замера внутри ветви расщепителя — отказ с причиной; до расщепителя — можно', async () => {
    const { validateSandbox } = await import('./sandbox.js');
    const net = (station: string): SandboxNet => ({
      source: { lambda: 0.5, cv: 1, route: 'A', appointment: { lateness: { kind: 'deterministic', mean: 0 }, measureAt: { station, at: 'end' } } },
      stations: [
        { id: 'A', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'F', prob: 1 }] },
        { id: 'B1', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'J', prob: 1 }] },
        { id: 'B2', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'J', prob: 1 }] },
        { id: 'C', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      forks: [{ id: 'F', branches: ['B1', 'B2'] }],
      joins: [{ id: 'J', out: [{ to: 'C', prob: 1 }] }],
    });
    const errs = (st: string) => validateSandbox(net(st)).filter((i) => i.severity === 'error').map((i) => i.text).join(' ');
    expect(errs('B1')).toMatch(/внутри ветви расщепителя/);
    expect(errs('A')).not.toMatch(/ветви расщепителя/);
    expect(errs('C')).not.toMatch(/ветви расщепителя/);
  });
});
