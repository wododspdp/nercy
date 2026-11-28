/**
 * The failure price of a node without its own price is THE SAME "price of one lost job" as for the losses
 * of the money screen and the report (`losses.ts` lossPricesOf), not a second definition (`lostPenalty`).
 */
import { describe, it, expect } from 'vitest';
import { financeFieldsFor, nodeFailureCost, pricesSet } from './finance.js';
import { lossPricesOf } from '../losses.js';
import { DEFAULT_ECONOMICS, type EconomicsSpec } from '../economics.js';
import { SANDBOX_SINK, type SandboxNet } from '../sandbox.js';
import type { LayerInput } from './types.js';

const netOf = (costs?: SandboxNet['costs']): SandboxNet => ({
  source: { lambda: 1, cv: 1 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  ...(costs !== undefined ? { costs } : {}),
});
const inp = (net: SandboxNet, economics: EconomicsSpec = DEFAULT_ECONOMICS): LayerInput => ({
  systemId: 'sys', values: {}, net, economics, stations: [{ id: 'S1', rho: 0.9, wq: 1, lq: 1, abandoned: 4 }], window: 100,
} as unknown as LayerInput);

describe('Б-2 × слой «Финансы»: одна цена потерянной', () => {
  it('учебные цены: выручка + цена потери (= потери экрана денег)', () => {
    const i = inp(netOf());
    expect(financeFieldsFor(i, 'S1').failureCost).toBe(DEFAULT_ECONOMICS.revenuePerUnit + DEFAULT_ECONOMICS.lostPenalty);
    expect(financeFieldsFor(i, 'S1').failureCost).toBe(lossPricesOf(i.net, DEFAULT_ECONOMICS).perLost);
    expect(nodeFailureCost(i, 'S1')).toBeCloseTo(55 * 4 / 100, 12);
  });
  it('своя цена потерянной в таблице цен сети главнее и снимает «цены не заданы»', () => {
    const i = inp(netOf({ perLost: 30 }));
    expect(financeFieldsFor(i, 'S1').failureCost).toBe(30);
    expect(pricesSet(i)).toBe(true);
    expect(pricesSet(inp(netOf()))).toBe(false);
  });
  it('свои цены без цены потерянной — сбой не оценён (0), как у потерь экрана', () => {
    expect(financeFieldsFor(inp(netOf({ waitPerHour: { '*': 2 } })), 'S1').failureCost).toBe(0);
  });
  it('выручка — цена слоя: её правка снимает «цены не заданы» и меняет цену сбоя', () => {
    const eco = { ...DEFAULT_ECONOMICS, revenuePerUnit: 20 };
    expect(pricesSet(inp(netOf(), eco))).toBe(true);
    expect(financeFieldsFor(inp(netOf(), eco), 'S1').failureCost).toBe(20 + DEFAULT_ECONOMICS.lostPenalty);
  });
});
