/** Аудит этапа 0 (07.11): карточка решения не выдаёт учебные цены тренажёра за деньги бизнеса. */
import { describe, it, expect } from 'vitest';
import { DEFAULT_ECONOMICS, trainingPricesNote } from './economics.js';
import { buildDecision, renderDecisionMarkdown } from './decision.js';
import { replicate } from '@ops/core';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { candidateInterventions } from './interventions.js';
import { buildScenarios } from './uncertainty.js';

describe('учебные цены в карточке решения', () => {
  it('все цены учебные — «цены не заданы»', () => {
    expect(trainingPricesNote(DEFAULT_ECONOMICS)).toMatch(/^Цены не заданы: все суммы посчитаны по учебным ценам/);
  });
  it('часть своих — называет оставшиеся учебными словами', () => {
    const n = trainingPricesNote({ ...DEFAULT_ECONOMICS, costPerServer: 7, costOfDelayPerUnitTime: 9 });
    expect(n).toMatch(/^Учебными \(не заданными\) остались: /);
    expect(n).not.toMatch(/цена прибора|цена ожидания/);
    expect(n).toMatch(/выручка с заявки/);
  });
  it('обещание по времени — не цена: его правка не делает цены «своими»', () => {
    expect(trainingPricesNote({ ...DEFAULT_ECONOMICS, sloLeadTime: 99 })).toMatch(/^Цены не заданы/);
  });
  it('все свои — молчит', () => {
    const own = { ...DEFAULT_ECONOMICS };
    for (const k of Object.keys(own) as (keyof typeof own)[]) own[k] = DEFAULT_ECONOMICS[k] + 1;
    expect(trainingPricesNote(own)).toBeNull();
  });
  it('карточка несёт признак, отчёт ставит его до вердикта; свои цены — признака нет', async () => {
    const net: SandboxNet = { source: { lambda: 0.6, cv: 1, route: 'S1' }, stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const R = { seed: 7, R: 2, warmup: 50, horizon: 400 };
    const build = (spec: typeof DEFAULT_ECONOMICS) => buildDecision({
      net, spec, candidates: candidateInterventions(net).slice(0, 2), scenarios: buildScenarios(net),
      run: async (n: SandboxNet) => replicate(toNetworkCfg(n), R), meta: { seed: R.seed, replications: R.R, warmup: R.warmup, horizon: R.horizon, source: 'тест' },
    });
    const a = await build(DEFAULT_ECONOMICS);
    expect(a.pricesNote).toMatch(/^Цены не заданы/);
    const md = renderDecisionMarkdown(a);
    expect(md.indexOf('> ⚠ Цены не заданы')).toBeGreaterThan(-1);
    expect(md.indexOf('> ⚠ Цены не заданы')).toBeLessThan(md.indexOf('**Вердикт.**'));
    const own = { ...DEFAULT_ECONOMICS };
    for (const k of Object.keys(own) as (keyof typeof own)[]) own[k] = DEFAULT_ECONOMICS[k] + 1;
    const b = await build(own);
    expect(b.pricesNote).toBeNull();
    expect(renderDecisionMarkdown(b)).not.toContain('⚠ Цены не заданы');
  }, 120_000);
});
