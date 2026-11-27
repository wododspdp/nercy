/**
 * "Calculator": correct inputs give a correct answer, and the law checks do not cry wolf on a healthy scene.
 * Locks for defects found by the "any business" matrix:
 *  1. recording a run crashed on a step with a shift that has 0 people at night;
 *  2. the "WIP balance" did not see jobs on roads (batch, transport) — 🔴 "phantom 51%" on a healthy scene;
 *  3. Little on a step with closed hours — 🔴 "nothing explains it" although it is an edge effect (decays ~1/window);
 *  4. the text "the station is saturated (ρ=0.072 ≥ 0.995)" on an unsaturated step.
 */
import { describe, it, expect } from 'vitest';
import { simulate, replicate } from '@ops/core';
import { buildTimeline } from './heatmap.js';
import { balanceReport, CLOSURE_TOL } from './balance.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const shiftDay = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 21, servers: 2 }, { until: 24, servers: 0 }] };

describe('🔴 калькулятор: проверки не кричат на здоровой сцене', () => {
  it('1. запись прогона: шаг закрыт ночью (0 людей) — кадры строятся; в пустой закрытый час занятость 0', () => {
    const net: SandboxNet = { source: { lambda: 1, cv: 1 }, stations: [{ id: 'S', serviceMean: 0.5, serviceCv: 1, servers: 2, staffing: shiftDay, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const r = simulate(toNetworkCfg(net), { seed: 3, warmup: 24, horizon: 24 * 8, telemetry: { bucket: 1 } });
    expect(r.series!.some((p) => p.node === 'S' && p.servers === 0)).toBe(true);
    const tl = buildTimeline(r, { S: 2 });
    expect(tl.length).toBeGreaterThan(100);
    const closedIdle = tl.flatMap((f) => f.nodes).filter((n) => n.busy === 0);
    expect(closedIdle.every((n) => n.utilization === 0)).toBe(true);
    // still loud if capacity is not known at all
    expect(() => buildTimeline({ ...r, series: r.series!.map((p) => ({ ...p, servers: undefined })) }, {})).toThrow(/не задано число серверов/);
  });

  it('2. баланс WIP учитывает дороги: партия ждёт отгрузки — сходится до нуля, а не «фантом»', () => {
    const net: SandboxNet = {
      source: { lambda: 0.7, cv: 1 },
      stations: [{ id: 'MAKE', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SHIP', prob: 1 }] }],
      transits: [{ id: 'SHIP', meanTime: 0.5, cv: 0.3, batch: { size: 10, timeout: 24 }, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const reps = replicate(toNetworkCfg(net), { seed: 5, R: 3, warmup: 168, horizon: 168 * 6 });
    const wip = balanceReport(net, reps).wip;
    expect(wip.status).toBe('ok');
    expect(wip.gap).toBeLessThan(0.005);
    expect(wip.basis + wip.text).not.toContain('ФАНТОМ');
  });

  it('3. Литтл при закрытых часах: короткое окно — оговорка (не 🔴), длинное — ✅', async () => {
    // the "Appointment with a specialist" template: reception 09–21, whoever did not make it waits for the morning (on 6 weeks the residual is 7.66%)
    const { BUSINESS_TEMPLATES } = await import('./business-templates.js');
    const net = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-clinic')!.make();
    // as the store does: wait causes are measured — otherwise "closed hours" cannot be recognized
    const TEL = { telemetry: { bucket: 24, waitCause: true } };

    // over the population, not a single seed: the edge effect depends on whether the night queue fell on the window edge
    // the same path as the store: simulate by replication index + wait-cause measurement (replicate does not pass telemetry through)
    const cfg = toNetworkCfg(net);
    const storeLike = (seed: number, h: number) => [0, 1, 2].map((r) => simulate(cfg, { seed, replication: r, warmup: 168, horizon: h, ...TEL }));
    const litSeed = (seed: number) => balanceReport(net, storeLike(seed, 168 * 6)).stations.find((x) => x.title.includes('DOC'))!;
    const shorts = [42, ...Array.from({ length: 11 }, (_, k) => k + 1)].map(litSeed);
    expect(shorts.filter((x) => x.status === 'fail')).toEqual([]);
    const hit = shorts.filter((x) => x.text.includes('бывают закрытые часы'));
    expect(hit.length).toBeGreaterThan(0);
    expect(Math.max(...hit.map((x) => x.gap))).toBeGreaterThan(0.03);
    const long = balanceReport(net, storeLike(42, 168 * 120)).stations.find((x) => x.title.includes('DOC'))!;
    expect(long.gap).toBeLessThan(0.03);
    expect(CLOSURE_TOL).toBe(0.15);
    // closed hours do NOT hide a real accounting defect: a doubled queue (residual ≫ 15%) is still 🔴
    const reps = storeLike(42, 168 * 6);
    const broken = reps.map((r) => ({ ...r, stations: r.stations.map((st) => (st.id === 'DOC' ? { ...st, Lq: st.Lq * 2 } : st)) }));
    const bad = balanceReport(net, broken).stations.find((x) => x.title.includes('DOC'))!;
    expect(bad.gap).toBeGreaterThan(CLOSURE_TOL);
    expect(bad.status).toBe('fail');
  }, 120_000);

  it('4. ненасыщенный шаг в недренированной системе — причина «не опустела», а не «насыщена»', () => {
    const net: SandboxNet = {
      source: { lambda: 0.7, cv: 1 },
      stations: [
        { id: 'ORD', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'MAKE', prob: 1 }] },
        { id: 'MAKE', serviceMean: 1.3, serviceCv: 1, servers: 1, out: [{ to: 'SHIP', prob: 1 }] },
      ],
      transits: [{ id: 'SHIP', meanTime: 0.5, cv: 0.3, batch: { size: 10, timeout: 24 }, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const b = balanceReport(net, replicate(toNetworkCfg(net), { seed: 5, R: 3, warmup: 168, horizon: 168 * 6 }));
    const ord = b.stations.find((s) => s.title.includes('ORD'))!;
    if (ord.status === 'warn' && b.flow.status === 'warn') {
      expect(ord.text).toContain('система не опустела к концу окна');
      expect(ord.text).not.toContain('станция насыщена');
    }
    expect(b.all.filter((c) => c.status === 'fail')).toEqual([]);
  });
});
