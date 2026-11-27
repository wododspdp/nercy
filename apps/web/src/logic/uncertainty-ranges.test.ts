/** Честность 07.11: вилки «мин–макс» из интерфейса идут в анализ «шум прогона против неточности чисел» («Идти МЕРЯТЬ»). */
import { describe, it, expect } from 'vitest';
import { runTornado, splitUncertainty, uncertaintyVerdict, paramRelSe, listSensitivityParams, rangeNote } from './sensitivity.js';
import { uncertaintyView } from './sensitivity-view.js';
import { SANDBOX_SINK, toNetworkCfg, type SandboxNet } from './sandbox.js';
import { simulate } from '@ops/core';
import { discoverNet } from './discover.js';
import { modelLogRecords } from './backtest.js';
import { planTornado, tornadoRowText, rangeArms } from './sensitivity.js';

const net = (params?: SandboxNet['params'], provenance?: SandboxNet['provenance']): SandboxNet => ({
  source: { lambda: 0.8, cv: 1, route: 'S1' },
  stations: [
    { id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  ...(params ? { params } : {}),
  ...(provenance ? { provenance } : {}),
});
const cfg = { seed: 11, R: 6, warmup: 200, horizon: 3000, metric: 'leadMean' as const, useRanges: true, maxParams: 8 };
const param = (n: SandboxNet, id: string) => listSensitivityParams(n).find((p) => p.id === id)!;

describe('неточность числа из вилки', () => {
  it('вилка → равномерная: relSe = (макс−мин)/√12/значение, подписано как вилка', () => {
    const n = net({ 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 } });
    const r = paramRelSe(n, param(n, 'S2.tau'));
    expect(r.relSe).toBeCloseTo(0.9 / Math.sqrt(12) / 0.6, 12);
    expect(r.basis).toEqual({ kind: 'range', tag: 'interview', lo: 0.3, hi: 1.2 });
  });
  it('мин и макс перепутаны местами — та же ширина', () => {
    const n = net({ 'S2.serviceMean': { tag: 'assumed', lo: 1.2, hi: 0.3 } });
    expect(paramRelSe(n, param(n, 'S2.tau')).relSe).toBeCloseTo(0.9 / Math.sqrt(12) / 0.6, 12);
  });
  it('вилка нулевой ширины и метка без вилки — неточность неизвестна (NaN), не ноль', () => {
    const z = net({ 'S2.serviceMean': { tag: 'assumed', lo: 0.6, hi: 0.6 }, 'S1.serviceMean': { tag: 'assumed' } });
    expect(Number.isNaN(paramRelSe(z, param(z, 'S2.tau')).relSe)).toBe(true);
    expect(Number.isNaN(paramRelSe(z, param(z, 'S1.tau')).relSe)).toBe(true);
  });
  it('люди с вилкой тоже считаются (раньше — «назначается», всегда мимо)', () => {
    const n0 = net({ 'S1.servers': { tag: 'assumed', lo: 1, hi: 3 } });
    const n: SandboxNet = { ...n0, stations: n0.stations.map((st) => (st.id === 'S1' ? { ...st, servers: 2 } : st)) };
    const r = paramRelSe(n, param(n, 'S1.servers'));
    // люди — целые: дискретная равномерная на {1,2,3}: SD = √((3²−1)/12)
    expect(r.relSe).toBeCloseTo(Math.sqrt(8 / 12) / 2, 12);
    expect(r.basis?.kind).toBe('range');
  });
  it('замер журнала важнее вилки', () => {
    const prov = {
      stations: [{ id: 'S2', logNode: 'S2', records: 100, serviceMean: { value: 0.6, ci: { lo: 0.54, hi: 0.66 }, n: 100 } }],
      assumptions: [], diagnoses: [],
    } as unknown as SandboxNet['provenance'];
    const n = net({ 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 } }, prov);
    const r = paramRelSe(n, param(n, 'S2.tau'));
    expect(r.relSe).toBeCloseTo(0.03 / 0.6, 12);
    expect(r.basis).toEqual({ kind: 'journal' });
  });
});

describe('анализ «Идти МЕРЯТЬ» с вилками, без журнала', () => {
  it('без журнала и без вилок — по-прежнему «не посчитана»', () => {
    const u = splitUncertainty(net(), runTornado(net(), cfg));
    expect(Number.isNaN(u.paramSd)).toBe(true);
    expect(u.paramNote).toMatch(/неточность не известна/);
  }, 120_000);

  it('широкая вилка интервью: неточность посчитана, вердикт называет число и что оно только вилкой', () => {
    const n = net({ 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 } });
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.counted).toBe(1);
    expect(Number.isFinite(u.paramSd)).toBe(true);
    expect(u.paramSd).toBeGreaterThan(u.runSe);
    const t = u.terms.find((x) => x.paramId === 'S2.tau')!;
    expect(t.basis?.kind).toBe('range');
    const v = uncertaintyVerdict(u);
    expect(v).toMatch(/Идти МЕРЯТЬ: .*S2.* \(сейчас только вилка 0[.,]30…1[.,]20, из интервью\)/);
    expect(v).toMatch(/1 из 1 — по вилкам «мин–макс», не по журналу/);
    const view = uncertaintyView(u);
    expect(view.terms.find((x) => x.paramId === 'S2.tau')!.relSe).toMatch(/\(вилка\)$/);
    expect(view.verdict).toBe(v);
  }, 120_000);

  it('rangeNote молчит, если всё из журнала', () => {
    expect(rangeNote({ terms: [{ paramId: 'a', label: 'a', elasticity: 1, relSe: 0.1, contribution: 0.1, basis: { kind: 'journal' } }], counted: 1 } as never)).toBe('');
  });
});

// ревью d2f0933
describe('вилки в анализе — ревью', () => {
  it('число на краю вилки (оценка снизу «s…s+2») — сдвиг, а не разброс: в сумму не идёт, причина названа', () => {
    const n = net({ 'S1.servers': { tag: 'assumed', lo: 1, hi: 3 }, 'S2.serviceMean': { tag: 'assumed', lo: 5, hi: 5.01 } });
    const a = paramRelSe(n, param(n, 'S1.servers'));
    expect(Number.isNaN(a.relSe)).toBe(true);
    expect(a.note).toMatch(/на краю или вне вилки/);
    expect(Number.isNaN(paramRelSe(n, param(n, 'S2.tau')).relSe)).toBe(true);
  });

  it('схема из журнала: вердикт НЕ шлёт мерить людей; τ «на замере» без точности названы, сумма неполная', () => {
    const H = 3600;
    const TRUTH: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [
        { id: 'A', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.7 }, { to: 'C', prob: 0.3 }] },
        { id: 'B', serviceMean: 0.9, serviceCv: 0.5, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'C', serviceMean: 1.5, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const LOG = modelLogRecords(simulate(toNetworkCfg(TRUTH), { seed: 12, warmup: 0, horizon: 2 * 168, telemetry: { bucket: 100, eventLog: true } }), H);
    const d = discoverNet(LOG, { unitSec: H, iso: false }).net;
    const u = splitUncertainty(d, runTornado(d, { ...cfg, maxParams: 16, horizon: 1500 }));
    const v = uncertaintyVerdict(u);
    expect(v).not.toMatch(/Идти МЕРЯТЬ: приборы/);
    expect(u.terms.filter((t) => t.basis?.kind === 'range')).toEqual([]);
    expect(u.unsized.map((x) => x.paramId)).toContain('A.tau');
    expect(v).toMatch(/На замере, но точность замера неизвестна/);
  }, 300_000);

  it('«на замере» без точности рядом с посчитанной вилкой → «не менее»', () => {
    const n = net({ 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 }, 'S1.serviceMean': { tag: 'measured' } });
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.paramSdIsLowerBound).toBe(true);
    expect(u.unsized.map((x) => x.paramId)).toEqual(['S1.tau']);
    expect(uncertaintyVerdict(u)).toMatch(/не менее ±/);
  }, 120_000);

  it('отрезанный лимитом рычаг с вилкой подписан «по вилке», а не «SE замера»; лимит режет узкую вилку, а не широкую', () => {
    const n = net({ 'S1.serviceMean': { tag: 'assumed', lo: 0.45, hi: 0.55 }, 'S2.serviceMean': { tag: 'assumed', lo: 0.3, hi: 1.2 } });
    const plan = planTornado(n, { ...cfg, maxParams: 1 });
    expect(plan.params.map((p) => p.id)).toEqual(['S2.tau']);
    const u = splitUncertainty(n, runTornado(n, { ...cfg, maxParams: 1 }));
    const o = u.omitted.find((x) => x.paramId === 'S1.tau')!;
    expect(o.basis?.kind).toBe('range');
    const view = uncertaintyView(u);
    expect(view.omitted!.header).toMatch(/^⚠ Неточность известна/);
    expect(view.omitted!.items[0]!.text).toMatch(/по вилке 0[.,]45…0[.,]55/);
    expect(view.omitted!.items[0]!.text).not.toMatch(/SE замера/);
    expect(uncertaintyVerdict(u)).toMatch(/\(по вилке /);
  }, 120_000);

  it('нет годных неточностей — одна честная подпись, без «нет журнала» при живом журнале', () => {
    const u = splitUncertainty(net(), runTornado(net(), cfg));
    expect(u.paramNote).toMatch(/неточность не известна/);
  }, 120_000);

  // мутации: верхний край, «на замере» с годной вилкой, заблокированный рычаг с одной вилкой
  it('число ровно на верхнем краю вилки — тоже сдвиг, не разброс', () => {
    const n = net({ 'S2.serviceMean': { tag: 'assumed', lo: 0.3, hi: 0.6 } });
    expect(Number.isNaN(paramRelSe(n, param(n, 'S2.tau')).relSe)).toBe(true);
  });
  it('«на замере» с годной вилкой — в сумме, а не в «точность неизвестна»', () => {
    const n = net({ 'S2.serviceMean': { tag: 'measured', lo: 0.5, hi: 0.7 } });
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.unsized).toEqual([]);
    expect(u.counted).toBe(1);
    expect(u.paramSdIsLowerBound).toBe(false);
  }, 120_000);
  it('заблокированный рычаг с одной лишь вилкой (cv входа при профиле λ(t)) не делает итог «нижней границей»', () => {
    const n0 = net({ 'source.cv': { tag: 'assumed', lo: 0.5, hi: 1.5 }, 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 } });
    const n: SandboxNet = { ...n0, source: { ...n0.source, profile: { kind: 'sinusoid', base: 0.8, amp: 0.2, period: 400 } } };
    expect(listSensitivityParams(n).find((p) => p.id.endsWith('.cv') && p.kind === 'sourceCv')!.blocked).toBeDefined();
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.omitted).toEqual([]);
    expect(u.paramSdIsLowerBound).toBe(false);
  }, 120_000);
});

// ревью dd3ed54
describe('вилки в анализе — повторное ревью', () => {
  const withServers = (params: SandboxNet['params']): SandboxNet => net(params);
  it('лимит отдаёт место вилке вокруг числа, а не вилке «на краю»', () => {
    const n = withServers({ 'S1.servers': { tag: 'assumed', lo: 1, hi: 3 }, 'S2.serviceMean': { tag: 'assumed', lo: 0.5, hi: 0.7 } });
    expect(planTornado(n, { ...cfg, maxParams: 1 }).params.map((p) => p.id)).toEqual(['S2.tau']);
  });
  it('отрезанное лимитом «на замере» без точности — названо, итог «не менее»', () => {
    const n = net({ 'S1.serviceMean': { tag: 'assumed', lo: 0.3, hi: 0.9 }, 'S2.serviceMean': { tag: 'measured' } });
    const rep = runTornado(n, { ...cfg, maxParams: 1 });
    expect(rep.dropped.map((p) => p.id)).toContain('S2.tau');
    const u = splitUncertainty(n, rep);
    expect(u.unsized.map((x) => x.paramId)).toContain('S2.tau');
    expect(u.paramSdIsLowerBound).toBe(true);
  }, 120_000);
  it('вилка «на краю» — не «задай вилку», а отдельная оговорка про сдвиг; итог «не менее»', () => {
    const n = net({ 'S1.servers': { tag: 'assumed', lo: 1, hi: 3 }, 'S1.serviceMean': { tag: 'measured', lo: 0.5, hi: 0.8 }, 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 } });
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.shifted.map((x) => x.paramId).sort()).toEqual(['S1.servers', 'S1.tau']);
    expect(u.unsized).toEqual([]);
    expect(u.paramSdIsLowerBound).toBe(true);
    const v = uncertaintyVerdict(u);
    expect(v).toMatch(/Вилка не вокруг числа — это сдвиг/);
    expect(v).toMatch(/приборы S1 \(число 1, вилка 1…3\)/);
    expect(v).not.toMatch(/Задай им вилку/);
    expect(v).toMatch(/вместе не менее ±/);
  }, 120_000);
  it('ничего не вошло, но причины есть — подпись не говорит «неточность не известна»', () => {
    const n = net({ 'S1.servers': { tag: 'assumed', lo: 1, hi: 3 } });
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.paramNote).toMatch(/в сумму не вошёл ни один рычаг/);
    expect(uncertaintyVerdict(u)).not.toMatch(/неточность не известна/);
  }, 120_000);
});

// ревью 9038832
describe('вилки в анализе — третье ревью', () => {
  const srv = (v: number, params: SandboxNet['params']): SandboxNet => {
    const n0 = net(params);
    return { ...n0, stations: n0.stations.map((st) => (st.id === 'S1' ? { ...st, servers: v } : st)) };
  };
  it('люди: дробные края берутся целыми — 1.5…3.2 = {2,3}, число 3 и 2 на краю', () => {
    for (const v of [2, 3]) {
      const n = srv(v, { 'S1.servers': { tag: 'assumed', lo: 1.5, hi: 3.2 } });
      const r = paramRelSe(n, param(n, 'S1.servers'));
      expect(Number.isNaN(r.relSe)).toBe(true);
      expect(r.note).toMatch(/на краю или вне вилки 2…3:/);
    }
  });
  it('люди: в вилке одно целое (1.5…2.5) — о разбросе не говорит: не 0 «точно»', () => {
    const n = srv(2, { 'S1.servers': { tag: 'assumed', lo: 1.5, hi: 2.5 } });
    expect(Number.isNaN(paramRelSe(n, param(n, 'S1.servers')).relSe)).toBe(true);
  });
  it('люди: ноль людей в вилку не входит (0…3 = {1,2,3})', () => {
    const n = srv(2, { 'S1.servers': { tag: 'assumed', lo: 0, hi: 3 } });
    expect(paramRelSe(n, param(n, 'S1.servers')).relSe).toBeCloseTo(Math.sqrt(8 / 12) / 2, 12);
  });
  it('очередь под лимит — по разбросу (у людей дискретному), а не по ширине вилки', () => {
    // ширина: τ S2 1.35/1 > люди 2/2 → по ширине первым шёл бы τ; разброс: люди √(8/12)/2 = 0.408 > τ 1.35/√12 = 0.390
    const n0 = srv(2, { 'S1.servers': { tag: 'assumed', lo: 1, hi: 3 }, 'S2.serviceMean': { tag: 'assumed', lo: 0.3, hi: 1.65 } });
    const n: SandboxNet = { ...n0, stations: n0.stations.map((st) => (st.id === 'S2' ? { ...st, serviceMean: 1 } : st)) };
    expect(planTornado(n, { ...cfg, maxParams: 1 }).params.map((p) => p.id)).toEqual(['S1.servers']);
  });
  it('сдвиг, отрезанный лимитом, не отсылает в торнадо, где его нет; доля «не менее»', () => {
    const n = net({ 'S1.servers': { tag: 'assumed', lo: 1, hi: 3 }, 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 } });
    const u = splitUncertainty(n, runTornado(n, { ...cfg, maxParams: 1 }));
    expect(u.shifted.map((x) => [x.paramId, x.inTornado])).toEqual([['S1.servers', false]]);
    const v = uncertaintyVerdict(u);
    expect(v).toMatch(/в торнадо их нет \(лимит рычагов\)/);
    expect(v).not.toMatch(/видно в торнадо/);
    expect(v).toMatch(/приходится не менее \d+ % дисперсии \(по неполной сумме\)/);
    expect(uncertaintyView(u).gaps!.items.map((x) => x.paramId)).toEqual(['S1.servers']);
  }, 120_000);
  it('сдвиг внутри торнадо — отсылка к торнадо есть', () => {
    const n = net({ 'S1.servers': { tag: 'assumed', lo: 1, hi: 3 }, 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 } });
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.shifted[0]!.inTornado).toBe(true);
    expect(uncertaintyVerdict(u)).toMatch(/видно в торнадо/);
  }, 120_000);
});

// ревью 05edf2f
describe('вилки в анализе — четвёртое ревью', () => {
  const srv = (v: number, params: SandboxNet['params']): SandboxNet => {
    const n0 = net(params);
    return { ...n0, stations: n0.stations.map((st) => (st.id === 'S1' ? { ...st, servers: v } : st)) };
  };
  const tau = { 'S2.serviceMean': { tag: 'interview' as const, lo: 0.3, hi: 1.2 } };
  for (const [v, lo, hi] of [[4, 1.5, 2.5], [3, 0, 1], [3, 2.2, 2.8]] as const) {
    it(`люди ${v} при вилке ${lo}…${hi}: после округления ширины нет — это сдвиг, он назван, итог «не менее»`, () => {
      const n = srv(v, { 'S1.servers': { tag: 'assumed', lo, hi }, ...tau });
      const u = splitUncertainty(n, runTornado(n, cfg));
      expect(u.shifted.map((x) => x.paramId)).toEqual(['S1.servers']);
      expect(u.paramSdIsLowerBound).toBe(true);
      expect(uncertaintyView(u).gaps!.items.map((x) => x.paramId)).toEqual(['S1.servers']);
    }, 120_000);
  }
  it('люди: вилка из одного целого, равного числу, — не сдвиг и не разброс (молчит)', () => {
    const n = srv(2, { 'S1.servers': { tag: 'assumed', lo: 1.5, hi: 2.5 } });
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.shifted).toEqual([]);
  }, 120_000);
  it('неполная сумма с малой долей — без «✔ лечится репликациями» и без обещания R', () => {
    const n = srv(2, { 'S2.serviceMean': { tag: 'assumed', lo: 0.598, hi: 0.602 }, 'S1.servers': { tag: 'assumed', lo: 1, hi: 2 } });
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.paramSdIsLowerBound).toBe(true);
    expect(u.paramShare).toBeLessThanOrEqual(0.2);
    const v = uncertaintyVerdict(u);
    expect(v).not.toMatch(/лечится репликациями/);
    expect(v).not.toMatch(/нужно R=/);
    expect(v).toMatch(/сумма НЕПОЛНАЯ/);
    // ревью 1e5f9b1: причина неполноты бывает «отрезан лимитом» — общих ложных подсказок нет
    expect(v).not.toMatch(/их размах — в торнадо/);
    expect(v).not.toMatch(/сначала дай им неточность/);
    expect(v).toMatch(/Параметры не менее ±/);
  }, 120_000);
  it('неполная сумма со средней долей — «⚖ сопоставимы» с «не менее», а не «почти всё шум»', () => {
    const n = srv(2, { 'S2.serviceMean': { tag: 'assumed', lo: 0.59, hi: 0.61 }, 'S1.servers': { tag: 'assumed', lo: 1, hi: 2 } });
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.paramSdIsLowerBound).toBe(true);
    expect(u.paramShare).toBeGreaterThan(0.2);
    expect(u.paramShare).toBeLessThan(0.8);
    const v = uncertaintyVerdict(u);
    expect(v).toMatch(/⚖ Источники сопоставимы/);
    expect(v).toMatch(/ниже не менее ±/);
    expect(v).not.toMatch(/почти всё — шум/);
  }, 120_000);
  it('полная сумма с малой долей — по-прежнему «✔ лечится репликациями»', () => {
    const n = net({ 'S2.serviceMean': { tag: 'assumed', lo: 0.598, hi: 0.602 } });
    const u = splitUncertainty(n, runTornado(n, cfg));
    expect(u.paramSdIsLowerBound).toBe(false);
    expect(uncertaintyVerdict(u)).toMatch(/✔ Это почти целиком ШУМ ПРОГОНА/);
  }, 120_000);
  it('вилка без плеч (нулевая ширина у числа) не занимает место под лимитом', () => {
    const n = net({ 'S2.serviceMean': { tag: 'assumed', lo: 0.6, hi: 0.6 } });
    const ids = planTornado(n, { ...cfg, maxParams: 1 }).params.map((p) => p.id);
    expect(ids).not.toEqual(['S2.tau']);
  });
  it('строка торнадо у людей — целые края, как в вердикте', () => {
    const n = srv(2, { 'S1.servers': { tag: 'assumed', lo: 1.5, hi: 3.2 } });
    const rep = runTornado(n, cfg);
    const e = rep.entries.find((x) => x.param.id === 'S1.servers')!;
    expect(tornadoRowText(e)).toMatch(/по вилке 2…3 /);
  }, 120_000);
});

// ревью 1e5f9b1
describe('вилки в анализе — пятое ревью', () => {
  const srv = (v: number, params: SandboxNet['params']): SandboxNet => {
    const n0 = net(params);
    return { ...n0, stations: n0.stations.map((st) => (st.id === 'S1' ? { ...st, servers: v } : st)) };
  };
  const tauAt = (v: number, params: SandboxNet['params']): SandboxNet => {
    const n0 = net(params);
    return { ...n0, stations: n0.stations.map((st) => (st.id === 'S2' ? { ...st, serviceMean: v } : st)) };
  };
  it('вилка-точка рядом с числом: в тексте видно, что числа разные (0.612 против 0.610, а не 0.61 против 0.61)', () => {
    const n = tauAt(0.6123, { 'S2.serviceMean': { tag: 'assumed', lo: 0.61, hi: 0.61 } });
    const r = paramRelSe(n, param(n, 'S2.tau'));
    expect(r.note).toMatch(/число 0[.,]612 на краю или вне вилки 0[.,]610…0[.,]610:/);
  });
  it('вилка-точка, равная числу с точностью float (0.1+0.2 против 0.3), — не сдвиг и места под лимитом не берёт', () => {
    const n = tauAt(0.1 + 0.2, { 'S2.serviceMean': { tag: 'assumed', lo: 0.3, hi: 0.3 } });
    expect(Number.isNaN(paramRelSe(n, param(n, 'S2.tau')).relSe)).toBe(true);
    expect(paramRelSe(n, param(n, 'S2.tau')).note ?? '').not.toMatch(/вне вилки/);
    expect(planTornado(n, { ...cfg, maxParams: 1 }).params.map((p) => p.id)).not.toEqual(['S2.tau']);
  });
  it('вилка без плеч (у людей ни одного целого) — в конец очереди, не занимает место', () => {
    const n = srv(1, { 'S1.servers': { tag: 'assumed', lo: 2.2, hi: 2.8 } });
    const ids = planTornado(n, { ...cfg, maxParams: 5 }).params.map((p) => p.id);
    expect(ids).not.toContain('S1.servers');
    expect(ids).toContain('S2.tau');
  });
  it('вилка без плеч в торнадо: строка называет причину вилки, вердикт не отсылает «видно в торнадо»', () => {
    const n = srv(1, { 'S1.servers': { tag: 'assumed', lo: 2.2, hi: 2.8 }, 'S2.serviceMean': { tag: 'interview', lo: 0.3, hi: 1.2 } });
    const rep = runTornado(n, cfg);
    const e = rep.entries.find((x) => x.param.id === 'S1.servers')!;
    expect(tornadoRowText(e)).toMatch(/нет ни одного целого/);
    const u = splitUncertainty(n, rep);
    expect(u.shifted.map((x) => [x.paramId, x.inTornado])).toEqual([['S1.servers', false]]);
    const v = uncertaintyVerdict(u);
    expect(v).toMatch(/в торнадо их нет \(полоса не посчитана — причина в строке торнадо\)/);
    expect(v).not.toMatch(/видно в торнадо/);
  }, 120_000);
  it('люди: подпись плеча печатает базу целой', () => {
    expect(rangeArms(4, { lo: 1.5, hi: 2.5 }, true).note).toMatch(/база 4 выше вилки/);
  });
});
