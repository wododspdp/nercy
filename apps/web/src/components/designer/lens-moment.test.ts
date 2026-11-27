/**
 * Playback in the designer: the lens node reads the selected frame of the run recording.
 * Locks: the moment = the recording frame (the same occupancy, queue and colour as for a task/sandbox node); no frame —
 * no moment (the node as it was); the view prints the "in frame" line and colours the frame only with a moment.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { simulate } from '@ops/core';
import { SANDBOX_SINK, toNetworkCfg, type SandboxNet } from '../../logic/sandbox.js';
import { buildRunContext } from '../../logic/run-context.js';
import { heatOf } from '../../logic/heatmap.js';
import { LensNodeView, momentOf } from './layers-ui.js';

const net: SandboxNet = {
  source: { lambda: 0.9, cv: 1 },
  stations: [
    { id: 'A', label: 'Приём', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', label: 'Проверка', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
const RUN = { seed: 3, warmup: 50, horizon: 1050 };
const rep = simulate(toNetworkCfg(net), { ...RUN, telemetry: { bucket: 50 } });
const ctx = buildRunContext({ source: 'sandbox', title: 'т', net, reps: [rep], meta: { seed: 3, replications: 1, warmup: RUN.warmup, horizon: RUN.horizon, source: 'тест' } as never });

describe('🔴 Е2: момент узла = кадр записи', () => {
  it('каждый кадр: занятость, очередь, блокировка и цвет — из кадра записи', () => {
    expect(ctx.timeline.length).toBeGreaterThan(10);
    let differs = false;
    for (let f = 0; f < ctx.timeline.length; f++) {
      for (const id of ['A', 'B']) {
        const node = ctx.timeline[f]!.nodes.find((n) => n.id === id)!;
        const m = momentOf(ctx, f, id)!;
        expect(m.t).toBe(ctx.timeline[f]!.t);
        expect(m.utilization).toBe(node.utilization);
        expect(m.qLen).toBe(node.qLen);
        expect(m.blocked).toBe(node.blocked);
        expect(m.color).toBe(heatOf(node.utilization).color);
        if (f > 0 && momentOf(ctx, f - 1, id)!.qLen !== m.qLen) differs = true;
      }
    }
    expect(differs).toBe(true); // the scene is not degenerate: the frames differ
  });
  it('нет записи, нет кадра, кадр за концом, узла нет в кадре — момента нет', () => {
    expect(momentOf(null, 3, 'A')).toBeUndefined();
    expect(momentOf(ctx, null, 'A')).toBeUndefined();
    expect(momentOf(ctx, ctx.timeline.length + 5, 'A')).toBeUndefined();
    expect(momentOf(ctx, 3, 'НЕТ')).toBeUndefined();
  });
});

describe('Е2: вид узла', () => {
  const base = { id: 'B', label: 'Проверка', params: 'время 1', view: undefined, selected: false };
  it('с моментом — строка «в кадре», полоса очереди, рамка цветом занятости', () => {
    const html = renderToStaticMarkup(createElement(LensNodeView, {
      ...base, moment: { t: 400, utilization: 0.93, qLen: 4.25, blocked: 0.2, color: '#c00', fill: 0.5 },
    }));
    expect(html).toContain('в кадре t=400: очередь 4.25, занято 93%, стоят в блокировке 20%');
    expect(html).toContain('lensnode--live');
    expect(html).toContain('border-color:#c00');
    expect(html).toContain('width:50%');
  });
  it('без момента — как было: ни строки, ни рамки', () => {
    const html = renderToStaticMarkup(createElement(LensNodeView, base));
    expect(html).not.toContain('в кадре');
    expect(html).not.toContain('lensnode--live');
    expect(html).not.toContain('border-color');
  });
  it('блокировки нет — о ней молчит', () => {
    const html = renderToStaticMarkup(createElement(LensNodeView, {
      ...base, moment: { t: 1, utilization: 0.5, qLen: 0, blocked: 0, color: '#0a0', fill: 0 },
    }));
    expect(html).toContain('занято 50%');
    expect(html).not.toContain('блокировке');
  });
});
