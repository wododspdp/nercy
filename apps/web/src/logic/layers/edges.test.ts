/**
 * Links: flow, share, the receiver's zone, thickness. The reference is a manual calculation from the network and the run.
 */
import { describe, it, expect } from 'vitest';
import type { LayerInput, StationMetrics } from './types.js';
import { DEFAULT_LAYERS_CONFIG } from './config.js';
import { DEFAULT_ECONOMICS } from '../economics.js';
import { SANDBOX_SINK, SANDBOX_SRC, type SandboxNet } from '../sandbox.js';
import { edgeLooks, EDGE_W_MIN, EDGE_W_MAX } from './edges.js';
import { flowZone } from './flow.js';

const NET: SandboxNet = {
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.25 }, { to: 'C', prob: 0.75 }] },
    { id: 'B', serviceMean: 1.1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'C', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
const RUN: StationMetrics[] = [
  { id: 'A', rho: 0.4, lq: 0.1, wq: 0.1, served: 800 },
  { id: 'B', rho: 0.95, lq: 6, wq: 30, served: 200 },
  { id: 'C', rho: 0.12, lq: 0, wq: 0, served: 600 },
];
const inp = (stations: StationMetrics[] | null): LayerInput => ({
  systemId: 'draft', net: NET, stations, resources: null, bottleneckId: stations === null ? null : 'B',
  window: stations === null ? null : 1000, economics: DEFAULT_ECONOMICS, values: {}, config: DEFAULT_LAYERS_CONFIG,
});
const E = [
  { id: 's', source: SANDBOX_SRC, target: 'A' },
  { id: 'ab', source: 'A', target: 'B' }, { id: 'ac', source: 'A', target: 'C' },
  { id: 'bk', source: 'B', target: SANDBOX_SINK }, { id: 'ck', source: 'C', target: SANDBOX_SINK },
];

describe('И6: связи', () => {
  it('поток = выход источника × доля; у источника — λ', () => {
    const lk = edgeLooks(inp(RUN), E);
    expect(lk['s']!.rate).toBe(0.8);
    expect(lk['ab']!.rate).toBeCloseTo((800 / 1000) * 0.25, 12);
    expect(lk['ac']!.rate).toBeCloseTo((800 / 1000) * 0.75, 12);
    expect(lk['bk']!.rate).toBeCloseTo(200 / 1000, 12);
    expect(lk['ab']!.share).toBe(0.25);
  });

  it('цвет — зона получателя (как слой «Поток»); в сток — нейтрально', () => {
    const lk = edgeLooks(inp(RUN), E);
    expect(lk['ab']!.zone).toBe(flowZone(inp(RUN), 'B'));
    expect(lk['ab']!.zone).toBe('red');
    expect(lk['ac']!.zone).toBe('ok');
    expect(lk['bk']!.zone).toBe('none');
  });

  it('толщина: самое толстое ребро — максимум, прочие — пропорционально', () => {
    const lk = edgeLooks(inp(RUN), E);
    expect(lk['s']!.width).toBe(EDGE_W_MAX);
    const want = EDGE_W_MIN + (EDGE_W_MAX - EDGE_W_MIN) * (0.2 / 0.8);
    expect(lk['ab']!.width).toBeCloseTo(want, 1);
    expect(lk['ab']!.width).toBeLessThan(lk['ac']!.width);
  });

  it('подпись: доля (если не 100%) и поток; без прогона — только доля (число потока — только из прогона)', () => {
    expect(edgeLooks(inp(RUN), E)['ab']!.label).toBe('25% · 0,2 в ед. времени');
    expect(edgeLooks(inp(RUN), E)['bk']!.label).toBe('0,2 в ед. времени');
    const none = edgeLooks(inp(null), E);
    expect(none['ab']!.label).toBe('25%');
    expect(none['ab']!.rate).toBeNull();
  });

  it('владелец 09.11: без прогона толщина — по схеме (λ × посещения × доля), а не у всех минимальная', () => {
    const none = edgeLooks(inp(null), E);
    // entry 0.8; A → B 0.2, A → C 0.6; B → exit 0.2, C → exit 0.6
    expect(none['s']!.width).toBe(EDGE_W_MAX);
    expect(none['ab']!.width).toBeCloseTo(EDGE_W_MIN + (EDGE_W_MAX - EDGE_W_MIN) * (0.2 / 0.8), 1);
    expect(none['ac']!.width).toBeCloseTo(EDGE_W_MIN + (EDGE_W_MAX - EDGE_W_MIN) * (0.6 / 0.8), 1);
    expect(none['ck']!.width).toBeGreaterThan(none['bk']!.width);
    // a loop: the flow on the return edge is counted through visits (A is visited 1/(1−0.5) = 2 times)
    const loop: SandboxNet = { source: { lambda: 1, cv: 1 }, stations: [
      { id: 'A', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'A', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }] }] };
    const lk = edgeLooks({ ...inp(null), net: loop }, [{ id: 's', source: SANDBOX_SRC, target: 'A' }, { id: 'aa', source: 'A', target: 'A' }, { id: 'ak', source: 'A', target: SANDBOX_SINK }]);
    // entry 1; A→A = 2 × 0.5 = 1; A→exit = 1 — all three equally thick
    expect(lk['aa']!.width).toBe(lk['s']!.width);
    expect(lk['ak']!.width).toBe(lk['s']!.width);
  });
});
