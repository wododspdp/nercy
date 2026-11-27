/**
 * A class with its own arrival profile is a separate engine source. The reference is an independent
 * hand assembly of sources modelled on the exact harness of the private reference case (where 12/12
 * scenes matched to the 3rd digit; the case data is private and is not in the repo).
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { toNetworkCfg, exportSandbox, importSandbox, validateSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const PROF_P = { kind: 'piecewise' as const, steps: [{ until: 12, rate: 0.6 }, { until: 24, rate: 0.1 }], after: 'repeat' as const };
const PROF_R = { kind: 'piecewise' as const, steps: [{ until: 12, rate: 0.1 }, { until: 24, rate: 0.5 }], after: 'repeat' as const };

const net = (withProfiles: boolean, both = true): SandboxNet => ({
  source: {
    lambda: 0.65, cv: 1,
    classes: [
      { id: 'P', share: 0.5, priority: 1, ...(withProfiles ? { profile: PROF_P } : {}) },
      { id: 'R', share: 0.5, priority: 1, ...(withProfiles && both ? { profile: PROF_R } : {}) },
    ],
  },
  stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
});

describe('У5: свой профиль прихода у класса', () => {
  it('без профилей — сеть движка прежняя: один источник со всеми классами', () => {
    const cfg = toNetworkCfg(net(false));
    const srcs = cfg.nodes.filter((n) => n.kind === 'source');
    expect(srcs.map((s) => s.id)).toEqual(['SRC']);
  });

  it('у всех классов профиль — источник на класс (SRC_P, SRC_R), общего нет; = ручная сборка как в харнессе', () => {
    const cfg = toNetworkCfg(net(true));
    const srcs = cfg.nodes.filter((n) => n.kind === 'source') as Array<{ id: string; interarrival: unknown; classes: unknown }>;
    expect(srcs.map((s) => s.id)).toEqual(['SRC_P', 'SRC_R']);
    // hand assembly: the class source is an NSPP by its profile, a single class with share 1
    expect(srcs[0]!.interarrival).toEqual({ kind: 'nspp', profile: PROF_P });
    expect(srcs[0]!.classes).toEqual([{ id: 'P', share: 1, priority: 1 }]);
    expect(srcs[1]!.classes).toEqual([{ id: 'R', share: 1, priority: 1 }]);
    // the run goes through: equal priorities are allowed, both classes are served
    const r = simulate(cfg, { seed: 1, warmup: 48, horizon: 24 * 60 });
    expect(r.departures).toBeGreaterThan(500);
  });

  it('профиль только у части классов — остальные остаются в общем источнике', () => {
    const srcs = toNetworkCfg(net(true, false)).nodes.filter((n) => n.kind === 'source') as Array<{ id: string; classes: Array<{ id: string }> }>;
    expect(srcs.map((s) => s.id)).toEqual(['SRC_P', 'SRC']);
    expect(srcs[1]!.classes.map((c) => c.id)).toEqual(['R']);
  });

  it('свой профиль меняет физику: класс P приходит днём, R — вечером (общий источник так не умеет)', () => {
    const run = (n: SandboxNet) => simulate(toNetworkCfg(n), { seed: 7, warmup: 48, horizon: 24 * 200 }).leadTimes.length;
    expect(run(net(true))).not.toBe(run(net(false)));
  });

  it('равные приоритеты — не ошибка проверки; профиль класса переживает экспорт → импорт', () => {
    expect(validateSandbox(net(true)).filter((i) => i.severity === 'error')).toEqual([]);
    const back = importSandbox(exportSandbox(net(true)));
    expect(back.net.source.classes![0]!.profile).toEqual(PROF_P);
    expect(back.warnings).toEqual([]);
  });
});

describe('У5: находки ревью', () => {
  it('аналитика при профиле класса — честный отказ, а не ложный эталон (Кингман, Кобэм)', async () => {
    const { analyticOverlay, classFrame } = await import('./sandbox.js');
    const n = net(true, false);
    expect(analyticOverlay(n).unavailable).toMatch(/свой профиль/);
    expect(classFrame(n)).toMatchObject({ unavailable: expect.stringMatching(/свой профиль/) });
    expect(analyticOverlay(net(false)).unavailable).toBeUndefined();
  });

  it('закон сохранения при профиле класса — «не с чем сверять»', async () => {
    const { conservationLawCheck } = await import('./balance.js');
    // the per-class breakdown is on — otherwise the law would refuse even without a profile ("stations with a breakdown: 0")
    // different priorities — otherwise the law would refuse because of equality; without the refusal by profile it printed
    // "🔴 DIVERGES by 631%, nothing explains it" — a lie about the model
    const n = net(true);
    n.source.classes![1]!.priority = 2;
    const r = simulate(toNetworkCfg(n), { seed: 1, warmup: 48, horizon: 24 * 30, telemetry: { bucket: 24, byClass: true } });
    const c = conservationLawCheck(n, [r]);
    expect(c.status).toBe('n/a');
    expect(c.basis).toMatch(/свой профиль/);
  });

  it('профиль класса проверяется до прогона (отрицательная интенсивность — ошибка)', () => {
    const bad = net(true);
    bad.source.classes![0]!.profile = { kind: 'piecewise', steps: [{ until: 24, rate: -5 }], after: 'repeat' };
    expect(validateSandbox(bad).filter((i) => i.severity === 'error').map((i) => i.text).join(' ')).toMatch(/класс «P», профиль/);
  });

  it('бюджет событий видит поток профилей классов (а не только λ источника)', async () => {
    const { totalArrivalRate, profileMeanRate } = await import('./sandbox.js');
    expect(profileMeanRate(PROF_P)).toBeCloseTo((0.6 * 12 + 0.1 * 12) / 24, 12);
    expect(totalArrivalRate(net(true))).toBeCloseTo(profileMeanRate(PROF_P) + profileMeanRate(PROF_R), 12);
    expect(totalArrivalRate(net(true, false))).toBeCloseTo(0.65 + profileMeanRate(PROF_P), 12);
    expect(totalArrivalRate(net(false))).toBe(0.65);
    const heavy = net(true);
    heavy.source.classes![0]!.profile = { kind: 'piecewise', steps: [{ until: 24, rate: 5000 }], after: 'repeat' };
    expect(validateSandbox(heavy, { horizon: 1000, replications: 5, eventBudget: 2_000_000 }).map((i) => i.text).join(' ')).toMatch(/слишком тяжёлая/);
  });
});
