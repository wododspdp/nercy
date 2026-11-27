/**
 * SCREEN PROOF: the distribution panel REALLY prints the numbers it talks about
 * and does NOT print a loud banner where there is nothing to show.
 *
 * ⚠ THE PROBE THAT EXPLAINS THE SHAPE OF THIS FILE. `DistributionPanel` reads zustand, and
 * on a server render (`renderToStaticMarkup`, test environment `node`) the store
 * returns the INITIAL state. Measured: after `useSandboxStore.getState().run()` the
 * store holds a real result (`leadDist.p95 = 15.7503`), while the panel markup
 * contains the "run first — no shape yet" text and NOT A SINGLE number — no
 * `dist-p95` line. So the pure `DistributionView` is rendered, which gets the
 * numbers as a parameter (the same technique as `BalanceView`).
 *
 * JSX is not written here on purpose: the runner collects only `*.test.ts`
 * (`vitest.config.ts`), and a `.tsx` file would simply not run — the "proof"
 * would exist without ever being executed.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { simulate, type LeadDistribution, type RunResult } from '@ops/core';
import { DistributionPanel, DistributionView } from './DistributionPanel.js';
import { toNetworkCfg, type SandboxNet } from '../logic/sandbox.js';
import {
  bimodalScene, unimodalTwinScene, distCfgFor, pooledLeadDist,
  DISAGREE_MIN_SHARE, DISAGREE_MIN_WORST,
} from '../logic/dist-view.js';
import { SANDBOX_DEFAULTS, SANDBOX_TELEMETRY_POINTS } from '../sandbox-store.js';

function reps(net: SandboxNet, threshold: number | null): RunResult[] {
  const { seed, replications, warmup, horizon } = SANDBOX_DEFAULTS;
  const cfg = toNetworkCfg(net);
  const bucket = (horizon - warmup) / SANDBOX_TELEMETRY_POINTS;
  const out: RunResult[] = [];
  for (let r = 0; r < replications; r++) {
    out.push(simulate(cfg, {
      seed, replication: r, warmup, horizon,
      telemetry: { bucket }, distribution: distCfgFor(threshold),
    }));
  }
  return out;
}
function view(d: LeadDistribution, threshold: number | null): string {
  return renderToStaticMarkup(createElement(DistributionView, {
    leadDist: d, threshold, replications: SANDBOX_DEFAULTS.replications,
  }));
}

const би = pooledLeadDist(reps(bimodalScene(), 20), distCfgFor(20));
const бли = pooledLeadDist(reps(unimodalTwinScene(), 20), distCfgFor(20));

/**
 * THE PROBE ITSELF IS LOCKED. Otherwise a future edit would move the lock back onto `DistributionPanel`,
 * it would again draw "no run" and again check nothing — while a red test
 * shows that the markup still cannot be locked through the store.
 */
describe('Ф51-Б1 ревью: почему замок рендерит View, а не Panel', () => {
  it('панель на серверном рендере отдаёт НАЧАЛЬНОЕ состояние — числа туда не доезжают', () => {
    const html = renderToStaticMarkup(createElement(DistributionPanel));
    expect(html).toContain('Сначала ▶ Прогон');
    expect(html).not.toContain('dist-p95');
  });

  it('а чистая View на тех же данных числа ПЕЧАТАЕТ', () => {
    const html = view(би, 20);
    expect(html).toContain('dist-p95');
    expect(html).toContain(би.p95.toFixed(3));
  });
});

/**
 * ONE SCREEN HAD TWO DIFFERENT p95 UNDER ONE NAME.
 * The run summary printed `mean(reps.map(r => r.leadP95))` as "p95", and this
 * panel right under it — the quantile of the pooled sample, also as "p95".
 */
describe('Ф51-Б1 ревью: p95 панели НАЗВАН объединённой выборкой', () => {
  const html = view(би, 20);

  it('имя величины стоит рядом с числом, а не подразумевается', () => {
    expect(html).toContain('По p95 объединённой выборки');
    // and it is EXACTLY the pool quantile, not the mean over replications
    const среднееРеплик = reps(bimodalScene(), 20).reduce((a, r) => a + r.leadP95, 0) / SANDBOX_DEFAULTS.replications;
    expect(html).toContain(би.p95.toFixed(3));
    expect(html).not.toContain(среднееРеплик.toFixed(3));
    // ⚠ the scene is not degenerate: the two numbers DIFFER (measured: 7.7701 versus 7.4493)
    expect(Math.abs(среднееРеплик - би.p95) / би.p95).toBeGreaterThan(0.02);
  });

  it('подпись говорит, ГДЕ в выгрузке искать эти числа (прежняя обещала «та же форма»)', () => {
    expect(html).toContain('replication=pool');
    expect(html).toContain('с экраном НЕ совпадают');
  });
});

/**
 * THE "CONCLUSIONS DIFFER" BANNER USED TO FIRE ON A UNIMODAL SCENE TOO.
 * Live proof of the earlier defect — on the twin with SLO 20 it shouted about
 * "8 observations, 0.036 %". Here the MARKUP ITSELF is checked, not only the flag.
 */
describe('Ф51-Б1 ревью: громкая плашка появляется только по существу', () => {
  it('на бимодальной сцене плашка ЕСТЬ и несёт числа', () => {
    const html = view(би, 20);
    expect(html).toContain('dist-disagree');
    expect(html).toContain('ВЫВОДЫ РАЗНЫЕ');
    expect(html).not.toContain('dist-disagree-minor');
    expect(би.slo[0]!.overAmongCompleted).toBeGreaterThan(DISAGREE_MIN_SHARE);
  });

  it('на одногорбой сцене плашки НЕТ — но числа с экрана не пропали', () => {
    const html = view(бли, 20);
    // the loud banner used to be here with 0.036 % beyond the threshold
    expect(html).not.toContain('ВЫВОДЫ РАЗНЫЕ');
    // …and there is no silence either: a quiet line names both the number and why it is not a shout
    expect(html).toContain('dist-disagree-minor');
    expect(html).toContain('НЕсущественно');
    expect(html).toContain(`${бли.slo[0]!.over} шт.`);
    // the scene is really that one: someone is beyond the threshold, but few and not far
    expect(бли.slo[0]!.over).toBeGreaterThan(0);
    expect(бли.slo[0]!.overAmongCompleted).toBeLessThan(DISAGREE_MIN_SHARE);
    expect(бли.max / 20).toBeLessThan(DISAGREE_MIN_WORST);
  });

  it('без порога панель не выдумывает долю', () => {
    const html = view(би, null);
    expect(html).toContain('dist-verdict-none');
    expect(html).not.toContain('ВЫВОДЫ РАЗНЫЕ');
    expect(html).not.toContain('dist-disagree-minor');
  });
});
