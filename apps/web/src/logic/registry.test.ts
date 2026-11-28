/** The registry and decisions — acceptance checks. */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { SANDBOX_SINK, toNetworkCfg, exportSandbox, importSandbox, type SandboxNet } from './sandbox.js';
import { exportLayers, importLayers } from './layers/system.js';
import { takeSnapshot, semanticDiff } from './versions.js';
import {
  setFindingStatus, protocolComplete, priorityOf, registryTotal, fairPoint, fairMonteCarlo, variantPasses, meanAnnualLoss,
  putFinding, findingsFromValues, findingsFromValuesReport, fairMonthly, fairAnnual, fairCardText, fairYear, poisson, poissonAtLeastOne, POISSON_EXACT_MAX, SUM_EXACT_MAX, type Finding,
} from './registry.js';
import { mulberry32 } from '@ops/core';

const F: Finding = {
  id: 'f1', title: 'Реквизиты переносят руками', kind: 'loss', channel: 'money',
  lossPerMonth: { best: 500, typical: 1200, worst: 4000 }, fixCost: 6000,
  protocol: { observed: '3 из 40 счетов с ошибкой реквизитов', where: ['S2'], evidence: [{ kind: 'log', note: 'август' }] },
  status: 'open',
};

const net = (withControl: boolean, flagged: boolean): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: withControl ? 'K' : 'S2', prob: 1 }] },
    ...(withControl ? [{
      id: 'K', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }],
      ...(flagged ? { control: { findingId: 'f1', kind: 'detect' as const } } : {}),
    }] : []),
    { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});

describe('Ф11: реестр', () => {
  it('DoD: контроль-станция меняет P95 как обычная станция (физика та же, помечена — не важно)', () => {
    const run = (n: SandboxNet) => simulate(toNetworkCfg(n), { seed: 3, warmup: 100, horizon: 3000 });
    const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(0.95 * xs.length)]!;
    const flagged = run(net(true, true));
    expect(flagged.leadTimes).toEqual(run(net(true, false)).leadTimes);
    expect(p95(flagged.leadTimes)).toBeGreaterThan(p95(run(net(false, false)).leadTimes));
    const back = importSandbox(exportSandbox(net(true, true), {})).net;
    expect(back.stations[1]!.control).toEqual({ findingId: 'f1', kind: 'detect' });
  });

  it('DoD: «решено» недоступно без дельты снимков; план — только после протокола', () => {
    const analyzed = setFindingStatus(F, 'analyzed');
    expect(() => setFindingStatus({ ...F, protocol: { ...F.protocol, evidence: [] } }, 'analyzed')).toThrow(/протокол/);
    expect(() => setFindingStatus(analyzed, 'planned', { plan: { owner: 'Анна', control: '', due: '2026-10-15' } })).toThrow(/контроль и срок/);
    const planned = setFindingStatus(analyzed, 'planned', { plan: { owner: 'бухгалтер', control: 'сверка реквизитов', due: '2026-10-15' } });
    // version snapshots: "before" / "after" — the semantic diff is computed by the system itself, not by the caller's string
    const snap = (mean: number, other = 1, title = F.title) => takeSnapshot({
      net: { ...net(false, false), stations: net(false, false).stations.map((s) => ({ ...s, serviceMean: s.id === 'S2' ? mean : s.id === 'S1' ? other : s.serviceMean })) },
      variables: [], systemId: 'net:A', layerValues: putFinding({}, 'net:A', { ...F, title }),
    });
    const same = semanticDiff(snap(1), snap(1));
    const fixed = semanticDiff(snap(1), snap(0.6)); // S2 was sped up — the place of the finding
    const elsewhere = semanticDiff(snap(1), snap(1, 0.5)); // S1 was edited
    const onlyCard = semanticDiff(snap(1), snap(1, 1, 'другой заголовок')); // the finding itself was edited
    expect(() => setFindingStatus(planned, 'solved')).toThrow(/дельте снимков/);
    expect(() => setFindingStatus(planned, 'solved', { before: 'c1', after: 'c1 ', diff: fixed })).toThrow(/дельте снимков/);
    expect(() => setFindingStatus(planned, 'solved', { before: 'c1', after: 'c2', diff: same })).toThrow(/не различаются/);
    expect(() => setFindingStatus(planned, 'solved', { before: 'c1', after: 'c2', diff: elsewhere })).toThrow(/не менялось место находки/);
    expect(() => setFindingStatus(planned, 'solved', { before: 'c1', after: 'c2', diff: onlyCard })).toThrow(/не менялось место находки/);
    const solved = setFindingStatus(planned, 'solved', { before: 'c1', after: 'c2', diff: fixed });
    expect(solved.resolution).toEqual({ before: 'c1', after: 'c2', diffSummary: 'узлы ~1' });
    expect(() => setFindingStatus(F, 'planned')).toThrow(/только следующий шаг/);
    expect(() => setFindingStatus(solved, 'solved', { before: 'c2', after: 'c3', diff: fixed })).toThrow(/только следующий шаг/);
    // reopen — the plan and the decision are removed
    const reopened = setFindingStatus(solved, 'open');
    expect(reopened.plan).toBeUndefined();
    expect(reopened.resolution).toBeUndefined();
    expect(protocolComplete(F)).toBe(true);
  });

  it('ревью: хранилище/импорт не обходят статусы; отрицательные оценки, решённые в сумме, FAIR с минусом — громко', () => {
    expect(() => putFinding({}, 'net:A', { ...F, status: 'planned' })).toThrow(/без плана/);
    expect(() => putFinding({}, 'net:A', { ...F, status: 'analyzed', protocol: { ...F.protocol, where: [] } })).toThrow(/протокола/);
    expect(() => putFinding({}, 'net:A', { ...F, lossPerMonth: { best: -1000, typical: -500, worst: 0 } })).toThrow(/не меньше 0/);
    expect(() => putFinding({}, 'net:A', { ...F, fixCost: -5 })).toThrow(/стоимость/);
    const t = registryTotal([F, { ...F, id: 'f2', status: 'solved' }]);
    expect(t.sumWorst).toBe(4000);
    const x = { tef: { best: -5, typical: -1, worst: 0 }, vuln: { best: 0.1, typical: 0.2, worst: 0.3 }, lm: { best: 1, typical: 1, worst: 1 } };
    expect(() => fairMonteCarlo(x)).toThrow(/не меньше 0/);
  });

  it('приоритет = средние годовые потери ÷ стоимость; сумма реестра — Монте-Карло, P90 суммы ≤ сумме худших', () => {
    // by hand: the triangle mean (500 + 1200 + 4000) / 3 = 1900 per month → 22 800 per year ÷ 6000 = 3.8
    expect(priorityOf(F)).toBeCloseTo(3.8, 12);
    expect(priorityOf({ ...F, fixCost: undefined })).toBeNull();
    const t = registryTotal([F, { ...F, id: 'f2' }, { ...F, id: 'f3' }], { n: 4000, seed: 2 });
    expect(t.p90).toBeLessThan(t.sumWorst);
    expect(t.sumWorst).toBe(12000);
  });

  it('DoD: FAIR на контрольном примере = ручному расчёту; Монте-Карло около него', () => {
    // by hand: 12 attempts per year × 25 % successful × 8000 per event = 24 000 per year
    const x = { tef: { best: 8, typical: 12, worst: 20 }, vuln: { best: 0.2, typical: 0.25, worst: 0.3 }, lm: { best: 8000, typical: 8000, worst: 8000 } };
    expect(fairPoint(x)).toEqual({ lef: 3, ale: 24000 });
    const mc = fairMonteCarlo(x, { n: 20000, seed: 4 });
    // the mean of the triangulars: TEF (8+12+20)/3 = 13.33; Vuln 0.25; LM 8000 → 26 667 (independent factors)
    expect(Math.abs(mc.mean - 26667) / 26667).toBeLessThan(0.02);
    expect(mc.exceedance.map((e) => e.prob)).toEqual([0.5, 0.25, 0.1, 0.05, 0.01]);
    expect(mc.p10).toBeLessThan(mc.p50);
    expect(mc.p50).toBeLessThan(mc.p90);
    // independently (the event-count model): λ = 3 as a point, loss 1 → annual losses = N ~ Poisson(3):
    // F(0) = 0.050, F(1) = 0.199, F(2) = 0.423, F(3) = 0.647, F(4) = 0.815, F(5) = 0.916 → P10 = 1, P50 = 3, P90 = 5
    const one = { best: 1, typical: 1, worst: 1 };
    const pois = fairMonteCarlo({ tef: { best: 3, typical: 3, worst: 3 }, vuln: one, lm: one }, { n: 40000, seed: 7 });
    expect([pois.p10, pois.p50, pois.p90]).toEqual([1, 3, 5]);
    expect(Math.abs(pois.mean - 3) / 3).toBeLessThan(0.02);
    expect(Math.abs(pois.pAny - (1 - Math.exp(-3)))).toBeLessThan(0.005);
    // rare: λ = 0.01, the loss is a triangle (0, 0, 10): "if it happens" ≈ the quantiles of ONE loss
    // P50 = 10·(1 − √0.5) ≈ 2.929, P90 = 10·(1 − √0.1) ≈ 6.838; the chance ≈ 1 − e^−0.01
    const rare1 = fairMonteCarlo({ tef: { best: 0.01, typical: 0.01, worst: 0.01 }, vuln: one, lm: { best: 0, typical: 0, worst: 10 } }, { n: 400000, seed: 3 });
    expect(rare1.p50).toBe(0);
    expect(rare1.p90).toBe(0);
    expect(Math.abs(rare1.pAny - (1 - Math.exp(-0.01))) / 0.00995).toBeLessThan(0.1);
    expect(Math.abs(rare1.ifAny!.p50 - 10 * (1 - Math.sqrt(0.5))) / 2.929).toBeLessThan(0.06);
    expect(Math.abs(rare1.ifAny!.p90 - 10 * (1 - Math.sqrt(0.1))) / 6.838).toBeLessThan(0.04);
    expect(() => fairMonteCarlo({ ...x, vuln: { best: 0.5, typical: 1, worst: 1.5 } })).toThrow(/0\.\.1/);
  });

  it('DoD: вариант, уводящий слой в красное, не проходит; перенос проблемы — не решение', () => {
    const base = { loss: 1000, zones: { flow: { S1: 'red' as const, S2: 'ok' as const }, finance: { S1: 'warn' as const } } };
    const good = { loss: 600, zones: { flow: { S1: 'red' as const, S2: 'warn' as const }, finance: { S1: 'ok' as const } } };
    const moved = { loss: 400, zones: { flow: { S1: 'ok' as const, S2: 'red' as const }, finance: { S1: 'ok' as const } } };
    const worse = { loss: 1100, zones: base.zones };
    expect(variantPasses(base, good)).toEqual({ passes: true, reasons: [] });
    expect(variantPasses(base, moved)).toEqual({ passes: false, reasons: ['слой «flow»: «S2» ушёл в красное'] });
    expect(variantPasses(base, worse).passes).toBe(false);
  });

  it('DoD: находка переживает export → import', () => {
    const v = putFinding({}, 'net:A', F);
    const back = importLayers(exportLayers(v, 'net:A'), 'net:A');
    expect(findingsFromValues(back, 'net:A')).toEqual([F]);
    expect(() => putFinding({}, 'net:A', { ...F, status: 'solved', plan: { owner: 'a', control: 'b', due: 'c' } })).toThrow(/без дельты/);
    expect(() => putFinding({}, 'net:A', { ...F, channel: 'нервы' as never })).toThrow(/канал/);
  });
});

/** FAIR in the registry — the original estimate, one run, priority by the mean. */
describe('FAIR в реестре: исходная оценка, один прогон, приоритет по средним годовым потерям', () => {
  const r = (best: number, typical: number, worst: number) => ({ best, typical, worst });
  const risk = (id: string, fair: Parameters<typeof fairMonteCarlo>[0], fixCost = 10000): Finding => ({
    ...F, id, kind: 'risk', channel: 'risk', fixCost, fair,
    lossPerMonth: (() => { const mc = fairMonteCarlo(fair, { n: 20000, seed: 1 }); return { best: mc.p10 / 12, typical: mc.p50 / 12, worst: mc.p90 / 12 }; })(),
  });
  // rare and costly: usually nothing (modes at zero), but the tail is millions; frequent: steadily ~200 events per year
  const rare = risk('rare', { tef: r(0, 0, 1), vuln: r(0, 0, 1), lm: r(0, 0, 9e6) });
  const often = risk('often', { tef: r(150, 200, 250), vuln: r(0.4, 0.5, 0.6), lm: r(1500, 2000, 2500) });

  it('редкий дорогой риск — выше частого дешёвого; по P50 (как было) — наоборот', () => {
    // by hand: rare = (1/3)·(1/3)·(9e6/3) = 333 333 per year; often = 200·0.5·2000 = 200 000 per year
    expect(meanAnnualLoss(rare)).toBeCloseTo(1e6 / 3, 6);
    expect(meanAnnualLoss(often)).toBeCloseTo(200000, 6);
    expect(priorityOf(rare)!).toBeGreaterThan(priorityOf(often)!);
    // control: the old rule "typical (P50) ÷ cost" would rank the rare one LOWER — so the lock discriminates
    expect(rare.lossPerMonth.typical / rare.fixCost!).toBeLessThan(often.lossPerMonth.typical / often.fixCost!);
    // the FAIR mean is exact, neither P50 nor a sample: it matches the Monte Carlo mean
    expect(Math.abs(fairMonteCarlo(rare.fair!, { n: 40000, seed: 3 }).mean - meanAnnualLoss(rare)) / meanAnnualLoss(rare)).toBeLessThan(0.03);
  });

  it('сумма реестра: FAIR-находка разыгрывается из исходной оценки — P90 одной находки = P90 её FAIR ÷ 12, хвост не обрезан', () => {
    // a frequent risk (P50, P90 > 0): one finding in the total = its FAIR ÷ 12 (the same draw of a year, another seed)
    const one = registryTotal([often], { n: 40000, seed: 5 });
    const mc = fairMonteCarlo(often.fair!, { n: 40000, seed: 7 });
    // the tolerance is the quantile noise of two independent samples of 40 000 (a finding has its own stream): ~1.5 % σ → 5 %
    expect(Math.abs(one.p90 - mc.p90 / 12) / (mc.p90 / 12)).toBeLessThan(0.05);
    expect(Math.abs(one.p50 - mc.p50 / 12) / (mc.p50 / 12)).toBeLessThan(0.05);
    // rare: the total also has years without events — the median is 0, as on the card
    expect(registryTotal([rare], { n: 40000, seed: 5 }).p50).toBe(0);
    // a triangle by quantiles (as before) does not go beyond P90 — here the total does: P99 > the displayed P90
    const tail = registryTotal([rare], { n: 200000, seed: 5 }); // a heavy tail: the mean over 200 000 — noise < 1.5 %
    expect(tail.mean).toBeGreaterThan(rare.lossPerMonth.typical); // the mean is above the median — the tail is in place
    expect(Math.abs(tail.mean - meanAnnualLoss(rare) / 12) / (meanAnnualLoss(rare) / 12)).toBeLessThan(0.03);
    // a mixed registry: an ordinary finding + FAIR, the sum of the worst — by the original estimates
    const mix = registryTotal([F, rare, often], { n: 4000, seed: 2 });
    expect(mix.sumWorst).toBeCloseTo(4000 + (1 * 1 * 9e6) / 12 + (250 * 0.6 * 2500) / 12, 6);
    expect(mix.sumTypical).toBeCloseTo(1200 + 0 + (200 * 0.5 * 2000) / 12, 6);
    expect(mix.staleFair).toEqual([]);
    expect(mix.p90).toBeLessThan(mix.sumWorst);
    // a solved FAIR finding is not in the total
    expect(registryTotal([F, { ...rare, status: 'solved', plan: { owner: 'a', control: 'b', due: 'c' }, resolution: { before: 'c1', after: 'c2', diffSummary: 'узлы ~1' } }], { n: 4000, seed: 2 }).sumWorst).toBe(4000);
  });

  it('хранилище: оценка FAIR проверяется и переживает export → import', () => {
    expect(() => putFinding({}, 'net:A', { ...rare, fair: { ...rare.fair!, vuln: r(0.5, 1.2, 1.5) } })).toThrow(/rare.*уязвимость/);
    expect(() => putFinding({}, 'net:A', { ...rare, fair: { ...rare.fair!, lm: r(-1, 0, 1) } })).toThrow(/rare.*не меньше 0/);
    expect(() => putFinding({}, 'net:A', { ...rare, fair: { tef: rare.fair!.tef } as never })).toThrow(/rare.*vuln/);
    const back = importLayers(exportLayers(putFinding({}, 'net:A', rare), 'net:A'), 'net:A');
    expect(findingsFromValues(back, 'net:A')).toEqual([rare]);
  });
});

describe('FAIR в реестре — по ревью: показ = оценка, старые находки, много находок, порядок точек', () => {
  const r = (best: number, typical: number, worst: number) => ({ best, typical, worst });
  const fair = { tef: r(1, 2, 4), vuln: r(0.1, 0.25, 0.5), lm: r(1200, 2400, 6000) };
  const base: Finding = { ...F, id: 'cy', kind: 'risk', channel: 'risk', fair, lossPerMonth: fairMonthly(fair), protocol: { ...F.protocol, causeLayer: 'cyber' } };

  it('деньги в карточке, разошедшиеся с оценкой FAIR, — громкий отказ при записи и чтении', () => {
    expect(() => putFinding({}, 'net:A', base)).not.toThrow();
    expect(() => putFinding({}, 'net:A', { ...base, lossPerMonth: { ...base.lossPerMonth, worst: base.lossPerMonth.worst + 1 } })).toThrow(/cy.*разошлись с оценкой FAIR/);
    expect(() => putFinding({}, 'net:A', { ...base, lossPerMonth: { ...base.lossPerMonth, best: base.lossPerMonth.best + 1 } })).toThrow(/разошлись|оценка/);
    expect(() => putFinding({}, 'net:A', { ...base, lossPerMonth: { ...base.lossPerMonth, typical: base.lossPerMonth.typical + 1 } })).toThrow(/разошлись/);
    // READING does not throw — the card is recomputed from the original estimate (a change in the number of draws / the RNG)
    const v = putFinding({}, 'net:A', base);
    const key = Object.keys(v)[0]!;
    const stale = { ...base, lossPerMonth: { best: 1, typical: 2, worst: 3 } };
    const raw = { ...v, [key]: { ...v[key], 'finding:cy': JSON.stringify(stale) } };
    expect(findingsFromValues(raw, 'net:A')).toEqual([base]);
    // a broken original estimate on read — loudly (the data is corrupted, there is nothing to recompute from)
    const bad = { ...v, [key]: { ...v[key], 'finding:cy': JSON.stringify({ ...stale, fair: { ...fair, vuln: r(0.5, 2, 3) } }) } };
    expect(() => findingsFromValues(bad, 'net:A')).toThrow(/cy.*уязвимость/);
  });

  it('находка кибер-слоя без исходной оценки (отправлена до 01.10) — громко в сумме; обычная находка — нет', () => {
    const { fair: _f, ...old } = base;
    const t = registryTotal([F, old as Finding], { n: 2000, seed: 1 });
    expect(t.staleFair).toEqual(['cy']);
    expect(registryTotal([F], { n: 2000, seed: 1 }).staleFair).toEqual([]);
  });

  it('11 находок вперемешку (FAIR и обычные): среднее суммы = Σ средних ÷ 12 — выборки не путаются между находками', () => {
    const fs: Finding[] = Array.from({ length: 11 }, (_, i) => (i % 2 === 0
      ? { ...F, id: `p${i}`, lossPerMonth: r(100 * (i + 1), 200 * (i + 1), 400 * (i + 1)) }
      : { ...base, id: `f${i}`, fair: { ...fair, lm: r(1000 * i, 2000 * i, 5000 * i) }, lossPerMonth: fairMonthly({ ...fair, lm: r(1000 * i, 2000 * i, 5000 * i) }) }));
    const t = registryTotal(fs, { n: 40000, seed: 9 });
    const want = fs.reduce((s, f) => s + meanAnnualLoss(f), 0) / 12;
    expect(Math.abs(t.mean - want) / want).toBeLessThan(0.02);
    // reordering the findings — the same total in meaning (the mean within the noise)
    const back = registryTotal([...fs].reverse(), { n: 40000, seed: 9 });
    expect(Math.abs(back.mean - want) / want).toBeLessThan(0.02);
  });

  it('худшее FAIR — по большей из крайних точек каждого множителя (точки могут прийти в обратном порядке)', () => {
    const rev = { tef: r(4, 2, 1), vuln: r(0.5, 0.25, 0.1), lm: r(6000, 2400, 1200) };
    const f = { ...base, fair: rev, lossPerMonth: fairMonthly(rev) };
    expect(registryTotal([f], { n: 1000, seed: 1 }).sumWorst).toBeCloseTo((4 * 0.5 * 6000) / 12, 9);
  });
});

/** The event-count model; a lock on P50 = 0 below ln 2. */
describe('FAIR: модель с числом событий', () => {
  const pt = (x: number) => ({ best: x, typical: x, worst: x });
  it('P50 = 0 при частоте ниже ln 2; выше — нет (P(N = 0) = e^−λ)', () => {
    const at = (lam: number) => fairMonteCarlo({ tef: pt(lam), vuln: pt(1), lm: pt(100) }, { n: 40000, seed: 11 });
    expect(at(0.65).p50).toBe(0);
    expect(at(0.75).p50).toBe(100);
    expect(Math.abs(at(0.65).pAny - (1 - Math.exp(-0.65)))).toBeLessThan(0.01);
  });
  it('ущерб — по КАЖДОМУ событию отдельно: два события — сумма двух разных ущербов, а не один ущерб × 2', () => {
    // λ = 2, loss (0, 0, 10): under "loss × N" the annual P90 = N_P90 · quantile; under the sum the spread relative to the mean is smaller
    const x = { tef: pt(2), vuln: pt(1), lm: { best: 0, typical: 0, worst: 10 } };
    const mc = fairMonteCarlo(x, { n: 40000, seed: 5 });
    expect(Math.abs(mc.mean - 2 * (10 / 3)) / (20 / 3)).toBeLessThan(0.03);
    // the variance of a compound Poisson = λ·E[L²] = 2 · (100/6) = 33.3 (for "N × one loss" it is larger)
    const rnd = mulberry32(5);
    const ys = Array.from({ length: 40000 }, () => fairYear(x, rnd).loss);
    const m = ys.reduce((a, b) => a + b, 0) / ys.length;
    const v = ys.reduce((a, b) => a + (b - m) ** 2, 0) / ys.length;
    expect(Math.abs(v - 2 * (100 / 6)) / 33.3).toBeLessThan(0.05);
  });
  it('пороги приближений: большое число событий — нормальное приближение, среднее то же', () => {
    const big = fairMonteCarlo({ tef: pt(5000), vuln: pt(1), lm: { best: 1, typical: 2, worst: 3 } }, { n: 2000, seed: 1 });
    expect(Math.abs(big.mean - 10000) / 10000).toBeLessThan(0.01);
    expect(big.pAny).toBe(1);
    const rnd = mulberry32(2);
    const ns = Array.from({ length: 20000 }, () => poisson(50, rnd));
    expect(Math.abs(ns.reduce((a, b) => a + b, 0) / ns.length - 50)).toBeLessThan(0.3);
    expect(poisson(0, rnd)).toBe(0);
    expect(POISSON_EXACT_MAX).toBe(30);
    expect(SUM_EXACT_MAX).toBe(1000);
  });
  it('карточка: редкий риск — шанс, ущерб если случится, среднее; частый — P50/P90 и среднее', () => {
    const rareF = { tef: pt(0.1), vuln: pt(1), lm: { best: 1000, typical: 2000, worst: 9000 } };
    const s = fairAnnual(rareF);
    expect(s.rare).toBe(true);
    expect(s.p50).toBe(0);
    expect(s.mean).toBeCloseTo(0.1 * 4000, 9);
    const txt = fairCardText(s);
    expect(txt).toMatch(/^редкий риск: шанс события за год ≈ \d+(\.\d)? %; если случится — потери за такой год: P50 ≈ \d+, P90 ≈ \d+; в среднем ≈ 400 в год$/);
    expect(txt).not.toContain('P50 ≈ 0');
    const oftenF = { tef: pt(5), vuln: pt(1), lm: pt(100) };
    const o = fairAnnual(oftenF);
    expect(o.rare).toBe(false);
    expect(fairCardText(o)).toBe(`потери по FAIR в год: P50 ≈ ${Math.round(o.p50)}, P90 ≈ ${Math.round(o.p90)}; в среднем ≈ 500 в год`);
    // the "rare" boundary: the mean frequency is below ln 2
    expect(fairAnnual({ tef: pt(0.69), vuln: pt(1), lm: pt(1) }).rare).toBe(true);
    // the boundary by chance: 0.75 → a chance of 52.8 % (8 σ of the sample from 50 %) — not rare; right at the boundary the sample P50 decides too
    expect(fairAnnual({ tef: pt(0.75), vuln: pt(1), lm: pt(1) }).rare).toBe(false);
    expect(fairCardText({ ...s, ifAny: null })).toContain('если случится: нет оценки');
  });
});

describe('реестр: «всё или ничего» → локально (01.10)', () => {
  it('битая находка — в rejected с id и причиной, остальные читаются; строгое чтение — громко', () => {
    const v = putFinding(putFinding({}, 'net:A', F), 'net:A', { ...F, id: 'f2' });
    const key = Object.keys(v)[0]!;
    const raw = { ...v, [key]: { ...v[key], 'finding:f3': '{', 'finding:f4': JSON.stringify({ ...F, id: 'f4', status: 'solved' }) } };
    const r = findingsFromValuesReport(raw, 'net:A');
    expect(r.findings.map((f) => f.id)).toEqual(['f1', 'f2']);
    expect(r.rejected.map((x) => x.id)).toEqual(['f3', 'f4']);
    expect(r.rejected[0]!.reason).toMatch(/битый JSON/);
    expect(r.rejected[1]!.reason).toMatch(/без плана/);
    expect(() => findingsFromValues(raw, 'net:A')).toThrow(/битый JSON/);
    expect(findingsFromValuesReport(v, 'net:A').rejected).toEqual([]);
  });
});

describe('FAIR — ревью модели с числом событий (§7)', () => {
  const r = (best: number, typical: number, worst: number) => ({ best, typical, worst });
  it('частота неопределённая: средняя 0.73 > ln 2, но шанс < 50 % — редкий, карточка без «P50 ≈ 0»', () => {
    const f = { tef: r(0, 0, 6), vuln: r(0, 0.1, 1), lm: r(1000, 1000, 1000) };
    expect((2 / 1) * (1.1 / 3)).toBeGreaterThan(Math.LN2); // E[TEF]·E[Vuln] = 2 · 0.367 = 0.733
    const s = fairAnnual(f);
    expect(s.p50).toBe(0);
    expect(s.rare).toBe(true);
    expect(fairCardText(s)).not.toContain('P50 ≈ 0');
    expect(fairCardText(s)).toMatch(/^редкий риск/);
  });
  it('почти невозможный риск: шанс точно (≈ 1e-4, «< 0.1 %»), «если случится» — по одному ущербу, не по единичным случаям', () => {
    const f = { tef: r(1e-4, 1e-4, 1e-4), vuln: r(1, 1, 1), lm: r(0, 0, 1e9) };
    const s = fairAnnual(f);
    expect(Math.abs(s.pAny - (1 - Math.exp(-1e-4))) / 1e-4).toBeLessThan(1e-3);
    expect(fairCardText(s)).toContain('шанс события за год < 0.1 %');
    // at N ≥ 1 and a tiny λ there is almost always exactly one event: the quantiles of the triangle (0, 0, 1e9)
    expect(Math.abs(s.ifAny!.p50 - 1e9 * (1 - Math.sqrt(0.5))) / 2.93e8).toBeLessThan(0.05);
    expect(Math.abs(s.ifAny!.p90 - 1e9 * (1 - Math.sqrt(0.1))) / 6.84e8).toBeLessThan(0.05);
    expect(s.mean).toBeCloseTo(1e-4 * 1e9 / 3, 6);
  });
  it('усечённый Пуассон: всегда ≥ 1; при λ = 2 среднее = λ / (1 − e^−λ)', () => {
    const rnd = mulberry32(9);
    const xs = Array.from({ length: 40000 }, () => poissonAtLeastOne(2, rnd));
    expect(Math.min(...xs)).toBe(1);
    expect(Math.abs(xs.reduce((a, b) => a + b, 0) / xs.length - 2 / (1 - Math.exp(-2)))).toBeLessThan(0.03);
    expect(poissonAtLeastOne(0, rnd)).toBe(1);
    expect(poissonAtLeastOne(1e-18, rnd)).toBe(1);
  });
  it('сумма реестра: порядок находок и добавление нулевой не меняют вклад остальных (свой поток у каждой)', () => {
    const a: Finding = { ...F, id: 'a', lossPerMonth: r(100, 200, 900) };
    const b: Finding = { ...F, id: 'b', lossPerMonth: r(50, 80, 400) };
    const zero: Finding = { ...F, id: 'z', lossPerMonth: r(0, 0, 0) };
    const t1 = registryTotal([a, b], { n: 3000, seed: 4 });
    expect(registryTotal([b, a], { n: 3000, seed: 4 }).p90).toBe(t1.p90);
    expect(registryTotal([zero, a, b], { n: 3000, seed: 4 }).p90).toBe(t1.p90);
  });
});

describe('FAIR — второй раунд ревью (§8)', () => {
  const r = (best: number, typical: number, worst: number) => ({ best, typical, worst });
  it('сетка вокруг ln 2: «редкий» ⇔ выборочный P50 = 0 (частая карточка никогда не пишет «P50 ≈ 0»)', () => {
    for (const d of [-0.02, -0.005, 0, 0.002, 0.005, 0.01, 0.02]) {
      const L = Math.LN2 * (1 + d);
      const s = fairAnnual({ tef: r(L, L, L), vuln: r(1, 1, 1), lm: r(1000, 1000, 1000) });
      expect(s.rare, String(d)).toBe(s.p50 === 0 || s.pAny < 0.5);
      if (!s.rare) expect(fairCardText(s), String(d)).not.toContain('P50 ≈ 0');
      // a chance below 50 % is rounded down: "rare" does not write "≈ 50 %"
      if (s.rare && s.pAny < 0.5) expect(fairCardText(s), String(d)).not.toMatch(/≈ 50 %/);
    }
  });
  it('«если случится» — из условного распределения: совпадает с годами N ≥ 1 прямой большой выборки', () => {
    const f = { tef: r(0, 0.2, 20), vuln: r(0, 0.02, 0.3), lm: r(0, 1000, 10000) };
    const s = fairAnnual(f);
    // a direct sample: only years with an event
    const rnd = mulberry32(77);
    const hits: number[] = [];
    while (hits.length < 40000) { const y = fairYear(f, rnd); if (y.events > 0) hits.push(y.loss); }
    hits.sort((a, b) => a - b);
    const q = (p: number) => hits[Math.floor(p * (hits.length - 1))]!;
    expect(Math.abs(s.ifAny!.p50 - q(0.5)) / q(0.5)).toBeLessThan(0.05);
    expect(Math.abs(s.ifAny!.p90 - q(0.9)) / q(0.9)).toBeLessThan(0.05);
  });
  it('частый риск: в реестр — P10 < P50 < P90 (лучший — именно P10)', () => {
    const f = { tef: r(20, 30, 50), vuln: r(0.5, 0.5, 0.5), lm: r(100, 200, 400) };
    const mc = fairMonteCarlo(f, { n: 20000, seed: 1 });
    const fm = fairMonthly(f);
    expect(fm).toEqual({ best: mc.p10 / 12, typical: mc.p50 / 12, worst: mc.p90 / 12 });
    expect(fm.best).toBeGreaterThan(0);
    expect(fm.best).toBeLessThan(fm.typical);
  });
});

describe('FAIR — замки на выживших мутантов (01.10)', () => {
  const pt = (x: number) => ({ best: x, typical: x, worst: x });
  it('P90 — именно 90-й процентиль: Пуассон(20) — P85 = 25, P90 = 26', () => {
    const mc = fairMonteCarlo({ tef: pt(20), vuln: pt(1), lm: pt(1) }, { n: 40000, seed: 3 });
    expect(mc.p90).toBe(26);
  });
  it('большое число событий: дисперсия годовых потерь = λ·E[L²] (сумма ущербов с разбросом)', () => {
    const x = { tef: pt(5000), vuln: pt(1), lm: { best: 0, typical: 0, worst: 10 } };
    const rnd = mulberry32(8);
    const ys = Array.from({ length: 6000 }, () => fairYear(x, rnd).loss);
    const m = ys.reduce((a, b) => a + b, 0) / ys.length;
    const v = ys.reduce((a, b) => a + (b - m) ** 2, 0) / ys.length;
    // E[L²] of the triangle (0,0,10) = 100/6; without the spread of the sum it would be λ·E[L]² = 5000·11.1
    expect(Math.abs(v - 5000 * (100 / 6)) / (5000 * (100 / 6))).toBeLessThan(0.1);
  });
  it('карточка редкого: процент округляется вниз (49.96 % → «49.9 %»)', () => {
    const s = fairAnnual({ tef: pt(0.1), vuln: pt(1), lm: pt(100) });
    expect(fairCardText({ ...s, rare: true, pAny: 0.4996 })).toContain('шанс события за год ≈ 49.9 %');
  });
});
