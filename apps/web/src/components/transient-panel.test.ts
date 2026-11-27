/**
 * SCREEN PROOF: the section is really drawn and really carries numbers.
 *
 * "The component is written" ≠ "there is a number on screen". Here the component EXECUTES
 * (`renderToStaticMarkup`) on a real run, and the markup is checked for
 * concrete values — not for the presence of a heading.
 *
 * JSX is not written here on purpose: the runner collects only `*.test.ts`
 * (`vitest.config.ts`), so a `.tsx` file would simply not run —
 * and the "proof" would exist without ever having executed.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { simulate, type NetworkCfg } from '@ops/core';
import { TransientTool } from './TransientPanel.js';
import { buildRunContext } from '../logic/run-context.js';
import type { SandboxNet } from '../logic/sandbox.js';

/** A tide: mean utilisation 0.72, but half the window is above 0.9 (see series-analysis.test.ts). */
const tideCfg: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'nspp', profile: { kind: 'sinusoid', period: 1_440, base: 0.72, amp: 0.62 } }, route: 'A' },
    { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};
const tideNet: SandboxNet = {
  source: { lambda: 0.72, cv: 1, route: 'A' },
  stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};

function markup(net: SandboxNet, cfg: NetworkCfg, telemetry: Record<string, unknown>): string {
  const rep = simulate(cfg, { seed: 20260805, warmup: 1_440, horizon: 1_440 * 21, telemetry: telemetry as { bucket: number } });
  const ctx = buildRunContext({
    source: 'sandbox',
    title: 'тест',
    net,
    reps: [rep],
    meta: { seed: 20260805, replications: 1, warmup: 1_440, horizon: 1_440 * 21, telemetryBucket: telemetry.bucket as number, source: 'тест' },
  });
  return renderToStaticMarkup(createElement(TransientTool, { ctx }));
}

describe('Ф51-Б5: секция «Во времени» рисуется с числами', () => {
  const html = markup(tideNet, tideCfg, { bucket: 60 });

  it('заголовок и предупреждение «среднее обманывает» на месте', () => {
    expect(html).toContain('Во времени');
    expect(html).toContain('средняя занятость');
    expect(html).toMatch(/средняя\s*занятость НИЖЕ|занятость НИЖЕ/);
  });

  it('в разметке ИМЕННО те числа, что даёт разбор (0.72 и 56.0%)', () => {
    expect(html).toContain('0.72'); // mean occupancy
    expect(html).toContain('222.8'); // queue peak
    expect(html).toContain('0.95'); // r₁ of the autocorrelation
    /**
     * The mutation "print the mean in the cell instead of the share" PASSED the first version of this
     * line: `toContain('56.0%')` held on the warning ABOVE, where the same
     * share is printed a second time. The cell must be counted separately.
     */
    expect(html.split('56.0%').length - 1).toBe(2); // the warning + the table cell
    // mean occupancy is printed AS A NUMBER, not a percent: 72.1% must not be in the markup
    expect(html).not.toContain('72.1%');
  });

  it('подпись о разрешении бакета — в разметке, а не в комментарии кода', () => {
    expect(html).toContain('усредняется');
    expect(html).toContain('60.0');
  });

  it('без разрезов честно сказано, что они НЕ измерялись', () => {
    expect(html).toContain('не запрашивал');
  });
});

describe('Ф51-Б5: разрезы доезжают до разметки', () => {
  const clsCfg: NetworkCfg = {
    nodes: [
      {
        id: 'SRC', kind: 'source', route: 'A',
        interarrival: { kind: 'exponential', mean: 1 / 1.2 },
        classes: [
          { id: 'VIP', share: 0.3, priority: 0, service: { kind: 'exponential', mean: 0.6 } },
          { id: 'MASS', share: 0.7, priority: 1, service: { kind: 'exponential', mean: 1.2 } },
        ],
      },
      { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  const clsNet: SandboxNet = {
    source: { lambda: 1.2, cv: 1, route: 'A' },
    stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'SINK', prob: 1 }] }],
  };
  const html = markup(clsNet, clsCfg, { bucket: 60, byClass: true });

  it('имена классов и их доли — в разметке', () => {
    expect(html).toContain('VIP');
    expect(html).toContain('MASS');
    expect(html).toContain('доля очереди');
    expect(html).not.toContain('не запрашивал'); // the breakdown exists — no caveat needed
  });
});

describe('Ф51-Б5: вырожденные входы не роняют экран', () => {
  it('прогон без телеметрии — секции нет, а не пустая рамка', () => {
    const rep = simulate(tideCfg, { seed: 1, warmup: 100, horizon: 1_000 });
    const ctx = buildRunContext({
      source: 'sandbox', title: 'т', net: tideNet, reps: [rep],
      meta: { seed: 1, replications: 1, warmup: 100, horizon: 1_000, source: 'т' },
    });
    expect(renderToStaticMarkup(createElement(TransientTool, { ctx }))).toBe('');
  });
});
