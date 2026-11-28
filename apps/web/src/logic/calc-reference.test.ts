/**
 * "Calculator": the mechanics of three checked templates against EXACT formulas (an independent reference, not the engine itself).
 * The path is the user's: Designer network → toNetworkCfg → engine.
 *  A. rework of defects (workshop): a Jackson network — Bernoulli feedback, every step is M/M/c;
 *  B. a shared people pool (warehouse): a step run by 3 identical pool people = M/M/3 (Erlang C);
 *  C. a batch "of 10" (workshop shipping): Poisson arrivals, a job waits for the batch to fill — on average (N−1)/(2λ);
 *  D. a scheduled vehicle (warehouse): a trip every T — a job waits T/2 on average.
 * The tolerance is set on a long window and two seeds — not fitted to one run.
 *
 * The default spread shape is LOGNORMAL; M/M formulas are exact only for the exponential. In A and B the arrivals and steps
 * use the shape "as in queueing calculators" (`shape: 'gamma'`, at cv = 1 — exactly the exponential) — through the same field
 * as the switch in the inspector. Measured: on the lognormal M/M/3 diverges by 12% (Wq 0.599 vs 0.678),
 * while the pool matched an ordinary 3-server station tick for tick — the divergence comes from the shape, not from the pool.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { mmc } from '@ops/analytic';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const SEEDS = [11, 29];
const run = (net: SandboxNet, horizon: number) => SEEDS.map((seed) => simulate(toNetworkCfg(net), { seed, warmup: 2_000, horizon }));
const rel = (a: number, b: number) => Math.abs(a - b) / b;
const exit = (prob = 1) => ({ to: SANDBOX_SINK, prob });

describe('🔴 калькулятор против точных формул: механики заготовок', () => {
  it('А. переделка брака: время в системе = Σ L_i / λ по Джексону (±5%)', () => {
    const lambda = 0.5, back = 0.15;
    const net: SandboxNet = {
      source: { lambda, cv: 1, shape: 'gamma' },
      stations: [
        { id: 'ORD', serviceMean: 0.1, serviceCv: 1, shape: 'gamma', servers: 1, out: [{ to: 'MAKE', prob: 1 }] },
        { id: 'MAKE', serviceMean: 2, serviceCv: 1, shape: 'gamma', servers: 2, out: [{ to: 'QC', prob: 1 }] },
        { id: 'QC', serviceMean: 0.2, serviceCv: 1, shape: 'gamma', servers: 1, out: [exit(1 - back), { to: 'MAKE', prob: back }] },
      ],
    };
    const lEff = lambda / (1 - back); // MAKE and QC are passed 1/(1−p) times on average
    const L = mmc(lambda, 1 / 0.1, 1).L + mmc(lEff, 1 / 2, 2).L + mmc(lEff, 1 / 0.2, 1).L;
    const W = L / lambda;
    for (const r of run(net, 400_000)) {
      expect(rel(r.leadMean, W), `lead ${r.leadMean.toFixed(3)} vs Джексон ${W.toFixed(3)}`).toBeLessThan(0.05);
      const make = r.stations.find((s) => s.id === 'MAKE')!;
      expect(rel(make.Wq, mmc(lEff, 1 / 2, 2).Wq), `MAKE Wq ${make.Wq.toFixed(3)}`).toBeLessThan(0.07);
    }
  }, 120_000);

  it('Б. общий пул: 3 одинаковых человека на шаге = M/M/3, Эрланг C (±6%)', () => {
    const lambda = 2.2, mean = 1; // ρ = 0.733
    const net: SandboxNet = {
      source: { lambda, cv: 1, shape: 'gamma' },
      stations: [{ id: 'PICK', serviceMean: mean, serviceCv: 1, shape: 'gamma', servers: 1, staffedBy: 'pool', out: [exit()] }],
      resources: [1, 2, 3].map((k) => ({ id: `p${k}`, skills: { PICK: 1 } })),
    };
    const th = mmc(lambda, 1 / mean, 3);
    for (const r of run(net, 300_000)) {
      const s = r.stations.find((x) => x.id === 'PICK')!;
      expect(rel(s.Wq, th.Wq), `Wq ${s.Wq.toFixed(4)} vs Эрланг C ${th.Wq.toFixed(4)}`).toBeLessThan(0.06);
      expect(rel(r.leadMean, th.W), `W ${r.leadMean.toFixed(4)} vs ${th.W.toFixed(4)}`).toBeLessThan(0.05);
    }
  }, 120_000);

  it('Б2. та же сеть на форме по умолчанию (логнормаль) — с Эрлангом расходится, и это измерено', () => {
    const net: SandboxNet = {
      source: { lambda: 2.2, cv: 1 },
      stations: [{ id: 'PICK', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [exit()] }],
      resources: [1, 2, 3].map((k) => ({ id: `p${k}`, skills: { PICK: 1 } })),
    };
    const th = mmc(2.2, 1, 3);
    const gaps = run(net, 300_000).map((r) => rel(r.stations[0]!.Wq, th.Wq));
    // a lock that the switch in A/B is not empty: without it the reconciliation with Erlang would NOT pass
    expect(Math.min(...gaps)).toBeGreaterThan(0.06);
  }, 120_000);

  it('В. партия «по 10»: ожидание добора (N−1)/(2λ) + дорога (±3%)', () => {
    const lambda = 0.7, N = 10, road = 0.5;
    const net: SandboxNet = {
      source: { lambda, cv: 1 },
      stations: [{ id: 'PACK', serviceMean: 0.001, serviceCv: 1, servers: 16, out: [{ to: 'SHIP', prob: 1 }] }],
      transits: [{ id: 'SHIP', meanTime: road, cv: 0.3, batch: { size: N, timeout: 1e6 }, out: [exit()] }],
    };
    const W = 0.001 + (N - 1) / (2 * lambda) + road; // 7.43 h
    for (const r of run(net, 200_000)) expect(rel(r.leadMean, W), `lead ${r.leadMean.toFixed(3)} vs ${W.toFixed(3)}`).toBeLessThan(0.03);
  }, 120_000);

  it('Г. машина раз в 4 ч: ожидание рейса T/2 + дорога (±3%)', () => {
    const lambda = 3, T = 4, road = 1;
    const net: SandboxNet = {
      source: { lambda, cv: 1 },
      stations: [{ id: 'PACK', serviceMean: 0.001, serviceCv: 1, servers: 16, out: [{ to: 'TRUCK', prob: 1 }] }],
      transits: [{ id: 'TRUCK', meanTime: road, cv: 0.2, batch: { period: T, offset: 2 }, out: [exit()] }],
    };
    const W = 0.001 + T / 2 + road;
    for (const r of run(net, 100_000)) expect(rel(r.leadMean, W), `lead ${r.leadMean.toFixed(3)} vs ${W.toFixed(3)}`).toBeLessThan(0.03);
  }, 120_000);
});

describe('калькулятор 11.11: переключатель формы разброса — проводка', () => {
  const base = (): SandboxNet => ({
    source: { lambda: 1, cv: 1 },
    stations: [{ id: 'S', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'T', prob: 1 }] }],
    transits: [{ id: 'T', meanTime: 1, cv: 0.5, out: [exit()] }],
  });

  it('без выбора — конфиг прежний (логнормаль) бит-в-бит; выбор доезжает до движка у прихода, шага, дороги и типа', () => {
    const cfg0 = toNetworkCfg(base());
    expect(JSON.stringify(cfg0)).not.toContain('gamma');
    expect(JSON.stringify(toNetworkCfg({ ...base(), source: { ...base().source, shape: 'lognormal' }, stations: base().stations.map((s) => ({ ...s, shape: 'lognormal' as const })) }))).toBe(JSON.stringify(cfg0));
    const g = toNetworkCfg({
      ...base(),
      source: { lambda: 1, cv: 1, shape: 'gamma', classes: [{ id: 'A', share: 1, priority: 0, serviceMean: 0.4 }] },
      stations: base().stations.map((s) => ({ ...s, shape: 'gamma' as const })),
      transits: base().transits!.map((t) => ({ ...t, shape: 'gamma' as const })),
    });
    const by = (id: string) => g.nodes.find((n) => n.id === id) as unknown as Record<string, { kind: string } & Record<string, unknown>>;
    expect(by('SRC')['interarrival']!.kind).toBe('gamma');
    expect(by('S')['service']!.kind).toBe('gamma');
    expect(by('T')['time']!.kind).toBe('gamma');
    expect(((by('SRC') as unknown as { classes: Array<{ service: { kind: string } }> }).classes[0]!.service.kind)).toBe('gamma');
  });

  it('файл: форма переживает экспорт → импорт; мусор — громкий отказ, а не молчаливая логнормаль', async () => {
    const { exportSandbox, importSandbox } = await import('./sandbox.js');
    const net: SandboxNet = { ...base(), source: { lambda: 1, cv: 1, shape: 'gamma' }, stations: base().stations.map((s) => ({ ...s, shape: 'gamma' as const })), transits: base().transits!.map((t) => ({ ...t, shape: 'lognormal' as const })) };
    const back = importSandbox(exportSandbox(net)).net;
    expect([back.source.shape, back.stations[0]!.shape, back.transits![0]!.shape]).toEqual(['gamma', 'gamma', 'lognormal']);
    expect(importSandbox(exportSandbox(base())).net.stations[0]!.shape).toBeUndefined();
    const bad = JSON.parse(exportSandbox(net));
    bad.net.stations[0].shape = 'beta'; // weibull is now a legitimate shape
    expect(() => importSandbox(JSON.stringify(bad))).toThrow(/форма разброса «beta»/);
    const badSrc = JSON.parse(exportSandbox(net));
    badSrc.net.source.shape = 'exp';
    expect(() => importSandbox(JSON.stringify(badSrc))).toThrow(/source\.shape/);
  });

  it('проверка до прогона: мусор — ошибка; форма прихода при профиле — предупреждение «не действует»', async () => {
    const { validateSandbox } = await import('./sandbox.js');
    const junk = { ...base(), stations: base().stations.map((s) => ({ ...s, shape: 'x' as never })) };
    expect(validateSandbox(junk).filter((i) => i.severity === 'error').map((i) => i.text).join()).toContain('форма разброса «x»');
    const prof: SandboxNet = { ...base(), source: { lambda: 1, cv: 1, shape: 'gamma', profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 24, rate: 1 }] } } };
    const w = validateSandbox(prof).filter((i) => i.severity === 'warn').map((i) => i.text);
    expect(w.some((t) => t.includes('форма разброса прихода не действует'))).toBe(true);
    expect(validateSandbox(base()).some((i) => i.text.includes('форма разброса'))).toBe(false);
    // a profile without a chosen shape — nothing to warn about
    const profBare: SandboxNet = { ...prof, source: { lambda: 1, cv: 1, profile: prof.source.profile! } };
    expect(validateSandbox(profBare).some((i) => i.text.includes('форма разброса'))).toBe(false);
  });

  it('стор: выбор ставит форму, «не выбрана» — убирает поле (а не пишет undefined)', async () => {
    const { useSandboxStore } = await import('../sandbox-store.js');
    const st = useSandboxStore.getState();
    st.reset();
    useSandboxStore.setState({ net: base() });
    useSandboxStore.getState().updateStation('S', { shape: 'gamma' });
    useSandboxStore.getState().setSource({ shape: 'gamma' });
    let n = useSandboxStore.getState().net;
    expect([n.source.shape, n.stations[0]!.shape]).toEqual(['gamma', 'gamma']);
    useSandboxStore.getState().updateStation('S', { shape: undefined });
    useSandboxStore.getState().setSource({ shape: undefined });
    n = useSandboxStore.getState().net;
    expect('shape' in n.stations[0]!).toBe(false);
    expect('shape' in n.source).toBe(false);
  });
});

describe('ревью 192f5fe: согласование, подписи, крайний cv', () => {
  it('№2: скрытый шаг согласования берёт форму своего шага (иначе «гамма везде» молча оставляла его логнормальным)', async () => {
    const { expandApprovals } = await import('./approval.js');
    const mk = (shape?: 'gamma'): SandboxNet => ({
      source: { lambda: 1, cv: 1, shape: 'gamma' },
      stations: [{ id: 'S', serviceMean: 0.5, serviceCv: 1, ...(shape ? { shape } : {}), servers: 1, staffedBy: 'pool', approval: { share: 0.5, by: 'boss', mean: 0.3 }, out: [exit()] }],
      resources: [{ id: 'w', skills: { S: 1 } }, { id: 'boss', skills: {} }],
    });
    const kinds = (n: SandboxNet) => toNetworkCfg(expandApprovals(n)).nodes.filter((x) => x.id.includes('согласование')).map((x) => (x as { service: { kind: string } }).service.kind);
    expect(kinds(mk('gamma'))).toEqual(['gamma']);
    expect(kinds(mk())).toEqual(['lognormal']);
  });

  it('№4/№5: подпись — Эрланг обещан только при экспоненциальном входе; «Эрланг-k» — только при cv < 1; cv 0 — ровно', async () => {
    const { shapeUnit, inputIsErlang } = await import('../components/SandboxPanel.js');
    expect(shapeUnit('gamma', 1, true)).toBe('экспонента — ответ совпадёт с Эрлангом');
    expect(shapeUnit('gamma', 1, false)).toContain('если и у входа');
    expect(shapeUnit('gamma', 0.5)).toContain('Эрланг-k');
    expect(shapeUnit('gamma', 2)).toBe('гамма: разброс больше экспоненты');
    expect(shapeUnit('gamma', 0)).toContain('ровно');
    expect(shapeUnit(undefined, 0)).toContain('ровно');
    expect(shapeUnit(undefined, 1)).toContain('логнормаль');
    const n: SandboxNet = { source: { lambda: 1, cv: 1, shape: 'gamma' }, stations: [] };
    expect(inputIsErlang(n)).toBe(true);
    expect(inputIsErlang({ ...n, source: { lambda: 1, cv: 1 } })).toBe(false);
    expect(inputIsErlang({ ...n, source: { lambda: 1, cv: 0.5, shape: 'gamma' } })).toBe(false);
    expect(inputIsErlang({ ...n, source: { ...n.source, profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 24, rate: 1 }] } } })).toBe(false);
  });

  it('№6: крошечный cv — ровно среднее, не NaN (как у логнормали)', async () => {
    const { sample } = await import('@ops/core');
    let i = 0; const rng = () => ((i = (i * 9301 + 49297) % 233280) / 233280);
    for (const cv of [1e-160, 1e-7]) expect(sample({ kind: 'gamma', mean: 2, cv }, rng)).toBe(2);
    expect(Number.isFinite(sample({ kind: 'gamma', mean: 2, cv: 1e-5 }, rng))).toBe(true);
  });
});
