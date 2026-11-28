/**
 * Inventory: the simulator against exact formulas (`@ops/analytic` inventory-exact) and laws.
 * Deterministic cases — equality to 1e-9 (the accounting window = an integer number of cycles); random ones — by the SE of replications.
 */
import { describe, it, expect } from 'vitest';
import { deterministicRQ, exactSsPoissonL0, exactBaseStockPoisson, eoq } from '@ops/analytic';
import { parseInventory, simulateInventory, sampleInt, orderQty, meanSe, INVENTORY_KIND, type InventoryInput } from './inventory-sim.js';
import { mulberry32 } from '@ops/core';

const base = (over: Record<string, unknown>): Record<string, unknown> => ({ kind: INVENTORY_KIND, version: 1, ...over });
const inp = (over: Record<string, unknown>): InventoryInput => {
  const p = parseInventory(base(over));
  if (!p.ok) throw new Error(JSON.stringify(p.errors));
  return p.input;
};
const m = (r: ReturnType<typeof simulateInventory>, k: keyof ReturnType<typeof simulateInventory>['metrics']): number => r.metrics[k].mean!;
const near = (sim: number, exact: number, se: number | null, floor: number): void => {
  expect(Math.abs(sim - exact), `сим ${sim} против точного ${exact} (SE ${se})`).toBeLessThanOrEqual(Math.max(4 * (se ?? 0), floor));
};

describe('П7 запасы: (R,Q) при постоянном спросе = точные формулы', () => {
  const det = (R: number, Q: number, L: number, shortage: string, periods: number, warmup = 60) => simulateInventory(inp({
    periods, warmup, replications: 1, demand: { kind: 'const', value: 10 }, leadTime: { kind: 'const', value: L },
    policy: { kind: 'RQ', reorderPoint: R, orderQty: Q }, shortage, money: { unitCost: 2, holdingPerUnitPeriod: 1, orderFixed: 80 },
  }));

  it('ss = 0: пила EOQ — середина Q/2, конец (Q−d)/2, заказов d/Q, fill 1', () => {
    const r = det(20, 100, 2, 'backorder', 60 + 1000);
    const x = deterministicRQ(10, 2, 20, 100, 'backorder');
    expect([x.avgOnHandMid, x.avgOnHandEnd, x.ordersPerPeriod, x.fillRate, x.cycle]).toEqual([50, 45, 0.1, 1, 10]);
    expect(m(r, 'avgOnHandMid')).toBeCloseTo(50, 9);
    expect(m(r, 'avgOnHandEnd')).toBeCloseTo(45, 9);
    expect(m(r, 'ordersPerPeriod')).toBeCloseTo(0.1, 9);
    expect(m(r, 'fillRate')).toBe(1);
    expect(m(r, 'readyRate')).toBe(1);
    // money: holding h·midpoint, capital c·midpoint, purchasing c·d
    expect(m(r, 'costHolding')).toBeCloseTo(50, 9);
    expect(m(r, 'capital')).toBeCloseTo(100, 9);
    expect(m(r, 'costPurchase')).toBeCloseTo(20, 9);
    expect(m(r, 'costOrdering')).toBeCloseTo(8, 9);
  });

  it('страховой запас ss = R − d·L сдвигает пилу ровно на ss', () => {
    const r = det(30, 100, 2, 'backorder', 60 + 1000);
    expect(m(r, 'avgOnHandMid')).toBeCloseTo(60, 9);
    expect(m(r, 'avgOnHandEnd')).toBeCloseTo(55, 9);
    // several orders in transit at once (Q/d < L+1) — the formula is the same
    const r2 = det(50, 20, 4, 'backorder', 60 + 1000);
    const x2 = deterministicRQ(10, 4, 50, 20, 'backorder');
    expect(m(r2, 'avgOnHandMid')).toBeCloseTo(x2.avgOnHandMid, 9);
    expect(x2.avgOnHandMid).toBe(20);
  });

  it('R < d·L, заказ ждёт: fill = 1 − (d·L − R)/Q, отложенное — по точной сумме', () => {
    const r = det(10, 100, 2, 'backorder', 60 + 1000);
    const x = deterministicRQ(10, 2, 10, 100, 'backorder');
    expect(x.fillRate).toBeCloseTo(0.9, 12);
    expect(m(r, 'fillRate')).toBeCloseTo(0.9, 9);
    expect(m(r, 'avgBacklog')).toBeCloseTo(x.avgBacklog, 9);
    expect(m(r, 'avgOnHandEnd')).toBeCloseTo(x.avgOnHandEnd, 9);
    expect(m(r, 'avgOnHandMid')).toBeCloseTo(x.avgOnHandMid, 9);
    expect(m(r, 'lostPerPeriod')).toBe(0);
  });

  it('R < d·L, продажа потеряна: цикл (Q + d·L − R)/d, потеряно d·L − R за цикл, fill = Q/(Q + d·L − R)', () => {
    const r = det(10, 100, 2, 'lost', 66 + 1100, 66);
    const x = deterministicRQ(10, 2, 10, 100, 'lost');
    expect([x.cycle, x.lostPerCycle]).toEqual([11, 10]);
    expect(m(r, 'fillRate')).toBeCloseTo(100 / 110, 9);
    expect(m(r, 'lostPerPeriod')).toBeCloseTo(10 / 11, 9);
    expect(m(r, 'ordersPerPeriod')).toBeCloseTo(1 / 11, 9);
    expect(m(r, 'avgOnHandEnd')).toBeCloseTo(x.avgOnHandEnd, 9);
    expect(m(r, 'avgOnHandMid')).toBeCloseTo(x.avgOnHandMid, 9);
    expect(m(r, 'avgBacklog')).toBe(0);
  });

  it('EOQ: hQ/2 + Kd/Q минимальна при Q* = √(2Kd/h) = 40; симулятор даёт ровно эти стоимости', () => {
    expect(eoq(10, 80, 1)).toBe(40);
    const cost = (Q: number): number => { const r = det(10, Q, 1, 'backorder', 60 + 600); return m(r, 'costHolding') + m(r, 'costOrdering'); };
    for (const Q of [30, 40, 50, 60]) expect(cost(Q)).toBeCloseTo(Q / 2 + 800 / Q, 9);
    expect(cost(40)).toBeLessThan(cost(30));
    expect(cost(40)).toBeLessThan(cost(50));
  });
});

describe('П7 запасы: (s,S), Пуассон, срок 0 — против точной цепи Маркова', () => {
  const x = exactSsPoissonL0(4, 3, 10);
  it('цепь: распределение суммируется в 1, все вероятности ≥ 0', () => {
    expect(x.probs.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(x.probs.every((p) => p >= 0)).toBe(true);
    expect(x.levels).toEqual([4, 5, 6, 7, 8, 9, 10]);
  });
  for (const shortage of ['lost', 'backorder'] as const) {
    it(`${shortage}: уровень сервиса, fill rate, заказы, запас — в пределах 4 SE`, () => {
      const r = simulateInventory(inp({
        periods: 20_100, warmup: 100, replications: 10, seed: 7, demand: { kind: 'poisson', mean: 4 }, leadTime: { kind: 'const', value: 0 },
        policy: { kind: 'sS', s: 3, S: 10 }, shortage,
      }));
      near(m(r, 'readyRate'), x.readyRate, r.metrics.readyRate.se, 0.004);
      near(m(r, 'fillRate'), x.fillRate, r.metrics.fillRate.se, 0.004);
      near(m(r, 'ordersPerPeriod'), x.ordersPerPeriod, r.metrics.ordersPerPeriod.se, 0.004);
      near(m(r, 'avgOnHandEnd'), x.avgOnHandEnd, r.metrics.avgOnHandEnd.se, 0.02);
      near(m(r, 'avgOnHandMid'), x.avgOnHandMid, r.metrics.avgOnHandMid.se, 0.02);
      const short = shortage === 'lost' ? m(r, 'lostPerPeriod') : m(r, 'avgBacklog');
      near(short, x.shortPerPeriod, (shortage === 'lost' ? r.metrics.lostPerPeriod : r.metrics.avgBacklog).se, 0.004);
    });
  }
  it('сверка различает: точное значение для S = 9 отличается от симуляции S = 10 больше допуска', () => {
    const y = exactSsPoissonL0(4, 3, 9);
    expect(Math.abs(y.readyRate - x.readyRate)).toBeGreaterThan(0.008); // twice as wide as the reconciliation tolerance
  });
});

describe('П7 запасы: случайный срок поставки (base-stock, ожидание) — точная свёртка «спрос + в пути»', () => {
  const cases: Array<[string, Record<string, unknown>, number, number[]]> = [
    ['discrete {0, 2, 5}', { kind: 'discrete', values: [0, 2, 5], probs: [0.3, 0.5, 0.2] }, 2, [0.3, 0, 0.5, 0, 0, 0.2]],
    ['uniform 1…4', { kind: 'uniform', min: 1, max: 4 }, 2.5, [0, 0.25, 0.25, 0.25, 0.25]],
    ['const 2', { kind: 'const', value: 2 }, 2, [0, 0, 1]],
  ];
  for (const [name, lt, mean, probs] of cases) {
    it(`${name}: P(нет отложенных), E[отложено], E[на руках] = точные`, () => {
      const r = simulateInventory(inp({
        periods: 20_050, warmup: 50, replications: 10, seed: 11, demand: { kind: 'poisson', mean: 3 }, leadTime: lt,
        policy: { kind: 'sS', s: 11, S: 12 }, shortage: 'backorder',
      }));
      expect(r.leadTimeMean).toBeCloseTo(mean, 12);
      const x = exactBaseStockPoisson(3, 12, probs);
      expect(x.mean).toBeCloseTo(3 * (mean + 1), 12);
      near(m(r, 'noBacklogShare'), x.probNoBacklog, r.metrics.noBacklogShare.se, 0.005);
      near(m(r, 'avgBacklog'), x.avgBacklog, r.metrics.avgBacklog.se, 0.02);
      near(m(r, 'avgOnHandEnd'), x.avgOnHandEnd, r.metrics.avgOnHandEnd.se, 0.03);
    });
  }
  it('эталон: постоянный срок = Пуассон(λ(L+1)); случайный срок — НЕ Пуассон с тем же средним (заказ едет целиком)', () => {
    const c = exactBaseStockPoisson(3, 12, [0, 0, 1]);
    let cdf = 0; let p = Math.exp(-9);
    for (let k = 0; k <= 12; k++) { cdf += p; p *= 9 / (k + 1); }
    expect(c.probNoBacklog).toBeCloseTo(cdf, 12);
    const u = exactBaseStockPoisson(3, 12, [0, 0.25, 0.25, 0.25, 0.25]);
    let cdf2 = 0; let p2 = Math.exp(-10.5);
    for (let k = 0; k <= 12; k++) { cdf2 += p2; p2 *= 10.5 / (k + 1); }
    expect(cdf2 - u.probNoBacklog).toBeGreaterThan(0.02);
  });
  it('срок без разброса (discrete из одного значения) = const бит-в-бит', () => {
    const a = { periods: 3000, warmup: 100, replications: 3, seed: 5, demand: { kind: 'poisson', mean: 6 }, policy: { kind: 'RQ', reorderPoint: 25, orderQty: 30 }, shortage: 'lost' };
    const r1 = simulateInventory(inp({ ...a, leadTime: { kind: 'const', value: 3 } }));
    const r2 = simulateInventory(inp({ ...a, leadTime: { kind: 'discrete', values: [3], probs: [1] } }));
    const r3 = simulateInventory(inp({ ...a, leadTime: { kind: 'uniform', min: 3, max: 3 } }));
    expect(JSON.stringify(r2.metrics)).toBe(JSON.stringify(r1.metrics));
    expect(JSON.stringify(r3.metrics)).toBe(JSON.stringify(r1.metrics));
  });
});

describe('П7 запасы: дефицит при нулевом запасе и списания по сроку', () => {
  it('нулевой запас, заказа нет: потеряно = весь спрос, fill = 0', () => {
    const r = simulateInventory(inp({ periods: 500, replications: 2, initialStock: 0, demand: { kind: 'poisson', mean: 5 }, leadTime: { kind: 'const', value: 1 }, policy: { kind: 'sS', s: -1, S: 0 }, shortage: 'lost', money: { lostPenalty: 3 } }));
    expect(m(r, 'fillRate')).toBe(0);
    expect(m(r, 'lostPerPeriod')).toBe(m(r, 'demandPerPeriod'));
    expect(m(r, 'ordersPerPeriod')).toBe(0);
    expect(m(r, 'avgOnHandEnd')).toBe(0);
    expect(m(r, 'costShortage')).toBeCloseTo(3 * m(r, 'demandPerPeriod'), 9);
  });
  it('нулевой запас, заказа нет, ожидание: отложенное = накопленный спрос, среднее d(N+1)/2', () => {
    const r = simulateInventory(inp({ periods: 400, replications: 1, initialStock: 0, demand: { kind: 'const', value: 5 }, leadTime: { kind: 'const', value: 1 }, policy: { kind: 'RQ', reorderPoint: -1_000_000, orderQty: 1 }, shortage: 'backorder' }));
    expect(m(r, 'avgBacklog')).toBeCloseTo(5 * 401 / 2, 9);
    expect(m(r, 'noBacklogShare')).toBe(0);
    expect(m(r, 'lostPerPeriod')).toBe(0);
  });
  it('«без отложенных» ≠ «без нехватки»: отложенное переживает период с нулевым спросом', () => {
    // no orders, demand 0 or 5 equally: after the first non-zero demand there is always a backlog,
    // and without a shortage — every period with zero demand (≈ half)
    const r = simulateInventory(inp({ periods: 4000, replications: 1, seed: 3, initialStock: 0, demand: { kind: 'discrete', values: [0, 5], probs: [0.5, 0.5] }, leadTime: { kind: 'const', value: 1 }, policy: { kind: 'RQ', reorderPoint: -1_000_000, orderQty: 1 }, shortage: 'backorder' }));
    expect(m(r, 'noBacklogShare')).toBeLessThan(0.01);
    expect(Math.abs(m(r, 'readyRate') - 0.5)).toBeLessThan(0.04);
  });
  it('срок годности T < Q/d: списано Q − d·T за цикл из T+1 периодов, деньги списания = c·штук', () => {
    const p = parseInventory(base({ periods: 600, replications: 1, demand: { kind: 'const', value: 10 }, leadTime: { kind: 'const', value: 0 }, policy: { kind: 'RQ', reorderPoint: 0, orderQty: 100 }, shortage: 'lost', shelfLife: 5, money: { unitCost: 4 } }));
    if (!p.ok) throw new Error('вход');
    const r = simulateInventory(p.input, p.assumptions);
    expect(m(r, 'writeOffPerPeriod')).toBeCloseTo(50 / 6, 9);
    expect(m(r, 'lostPerPeriod')).toBeCloseTo(10 / 6, 9);
    expect(m(r, 'costWriteOff')).toBeCloseTo(4 * 50 / 6, 9);
    expect(r.assumptions).toContain('money.writeOffCost = unitCost (условно)');
    // shelf life with a margin (T ≥ Q/d) — no write-offs
    const r2 = simulateInventory(inp({ periods: 600, replications: 1, demand: { kind: 'const', value: 10 }, leadTime: { kind: 'const', value: 0 }, policy: { kind: 'RQ', reorderPoint: 0, orderQty: 100 }, shortage: 'lost', shelfLife: 10 }));
    expect(m(r2, 'writeOffPerPeriod')).toBe(0);
  });
  it('FIFO: при нескольких партиях на руках первой уходит старая — свежий подвоз не губит остаток', () => {
    // 25 at the start, every period a delivery of 10 and a demand of 10: under FIFO the old batch is used up by t=2 — no write-offs;
    // under LIFO the old one (25) would lie until expiry and be written off
    const r = simulateInventory(inp({ periods: 200, replications: 1, initialStock: 25, demand: { kind: 'const', value: 10 }, leadTime: { kind: 'const', value: 0 }, policy: { kind: 'RQ', reorderPoint: 20, orderQty: 10 }, shortage: 'lost', shelfLife: 3 }));
    expect(m(r, 'writeOffPerPeriod')).toBe(0);
    expect(m(r, 'fillRate')).toBe(1);
  });
  it('начальный запас по умолчанию: S у (s,S), R + Q у (R,Q) — в допущениях', () => {
    const p1 = parseInventory(base({ periods: 10, demand: { kind: 'const', value: 1 }, leadTime: { kind: 'const', value: 0 }, policy: { kind: 'RQ', reorderPoint: 20, orderQty: 100 }, shortage: 'lost' }));
    const p2 = parseInventory(base({ periods: 10, demand: { kind: 'const', value: 1 }, leadTime: { kind: 'const', value: 0 }, policy: { kind: 'sS', s: 5, S: 30 }, shortage: 'lost' }));
    expect(p1.ok && [p1.input.initialStock, p1.assumptions.includes('initialStock = 120 (условно: R + Q)')]).toEqual([120, true]);
    expect(p2.ok && [p2.input.initialStock, p2.assumptions.includes('initialStock = 30 (условно: S)')]).toEqual([30, true]);
  });
  it('ревью П7: потеря при R ≥ Q — эталон отказывает (в пути несколько заказов), симулятор: цикл 6, fill 2/3', () => {
    expect(() => deterministicRQ(10, 5, 30, 10, 'lost')).toThrow(/R < Q/);
    const r = simulateInventory(inp({ periods: 60 + 600, warmup: 60, replications: 1, demand: { kind: 'const', value: 10 }, leadTime: { kind: 'const', value: 5 }, policy: { kind: 'RQ', reorderPoint: 30, orderQty: 10 }, shortage: 'lost' }));
    expect(m(r, 'fillRate')).toBeCloseTo(2 / 3, 9);
    expect(m(r, 'lostPerPeriod')).toBeCloseTo(10 / 3, 9);
  });
  it('пересмотр раз в 5 периодов, до S = 50, спрос 10, срок 0: пила 40…0, заказ 50 раз в 5 периодов', () => {
    const r = simulateInventory(inp({ periods: 10 + 500, warmup: 10, replications: 1, initialStock: 50, reviewEvery: 5, demand: { kind: 'const', value: 10 }, leadTime: { kind: 'const', value: 0 }, policy: { kind: 'sS', s: 45, S: 50 }, shortage: 'backorder' }));
    expect(m(r, 'ordersPerPeriod')).toBeCloseTo(0.2, 12);
    expect(m(r, 'unitsOrderedPerPeriod')).toBeCloseTo(10, 12);
    expect(m(r, 'avgOnHandEnd')).toBeCloseTo(20, 12);
    expect(m(r, 'fillRate')).toBe(1);
    // phase: review at t = 0, 5, 10, … — over t = 0…2 exactly one order of 10 (at t = 0)
    const r3 = simulateInventory(inp({ periods: 3, replications: 1, initialStock: 50, reviewEvery: 5, demand: { kind: 'const', value: 10 }, leadTime: { kind: 'const', value: 0 }, policy: { kind: 'sS', s: 45, S: 50 }, shortage: 'backorder' }));
    expect(m(r3, 'unitsOrderedPerPeriod') * 3).toBeCloseTo(10, 12);
  });
  it('эталон (R,Q) при потере без дефицита (ss ≥ 0) = эталон при ожидании', () => {
    expect(deterministicRQ(10, 2, 30, 100, 'lost')).toEqual(deterministicRQ(10, 2, 30, 100, 'backorder'));
    expect(deterministicRQ(10, 2, 30, 100, 'lost').lostPerCycle).toBe(0);
  });
});

describe('П7 запасы: детерминизм, политики, вход', () => {
  const a = { periods: 2000, warmup: 100, replications: 4, seed: 9, demand: { kind: 'poisson', mean: 6 }, leadTime: { kind: 'uniform', min: 1, max: 3 }, policy: { kind: 'sS', s: 15, S: 40 }, shortage: 'backorder' };
  it('тот же вход и сид → бит-в-бит; другой сид → другое', () => {
    expect(JSON.stringify(simulateInventory(inp(a)))).toBe(JSON.stringify(simulateInventory(inp(a))));
    expect(JSON.stringify(simulateInventory(inp({ ...a, seed: 10 })).metrics)).not.toBe(JSON.stringify(simulateInventory(inp(a)).metrics));
  });
  it('общие случайные числа: путь спроса одинаков у разных политик на одном сиде', () => {
    const r1 = simulateInventory(inp(a));
    const r2 = simulateInventory(inp({ ...a, policy: { kind: 'RQ', reorderPoint: 20, orderQty: 25 } }));
    expect(r2.metrics.demandPerPeriod).toEqual(r1.metrics.demandPerPeriod);
  });
  it('orderQty: (s,S) до S при IP ≤ s; (R,Q) — минимальное k·Q, чтобы IP > R', () => {
    expect(orderQty({ kind: 'sS', s: 5, S: 20 }, 5)).toBe(15);
    expect(orderQty({ kind: 'sS', s: 5, S: 20 }, 6)).toBe(0);
    expect(orderQty({ kind: 'sS', s: 5, S: 20 }, -3)).toBe(23);
    expect(orderQty({ kind: 'RQ', reorderPoint: 10, orderQty: 4 }, 10)).toBe(4);
    expect(orderQty({ kind: 'RQ', reorderPoint: 10, orderQty: 4 }, 11)).toBe(0);
    expect(orderQty({ kind: 'RQ', reorderPoint: 10, orderQty: 4 }, 2)).toBe(12);
    expect(orderQty({ kind: 'RQ', reorderPoint: 10, orderQty: 4 }, 3)).toBe(8);
  });
  it('пересмотр раз в R периодов: заказов не больше 1/R за период', () => {
    const r = simulateInventory(inp({ ...a, reviewEvery: 5 }));
    expect(m(r, 'ordersPerPeriod')).toBeLessThanOrEqual(0.2 + 1e-12);
    expect(m(r, 'ordersPerPeriod')).toBeGreaterThan(0.1);
  });
  it('сэмплеры: средние совпадают с заданными (Пуассон, дискретное, равномерное)', () => {
    const rng = mulberry32(42);
    const avg = (d: Parameters<typeof sampleInt>[0]): number => { let s = 0; for (let i = 0; i < 100_000; i++) s += sampleInt(d, rng); return s / 100_000; };
    expect(avg({ kind: 'poisson', mean: 3.5 })).toBeCloseTo(3.5, 1);
    expect(avg({ kind: 'poisson', mean: 200 })).toBeCloseTo(200, 0);
    expect(avg({ kind: 'discrete', values: [1, 4], probs: [0.25, 0.75] })).toBeCloseTo(3.25, 1);
    expect(avg({ kind: 'uniform', min: 2, max: 6 })).toBeCloseTo(4, 1);
  });
  it('meanSe: SE = s/√n; один повтор — SE null', () => {
    expect(meanSe([1, 3])).toEqual({ mean: 2, se: 1 });
    expect(meanSe([5])).toEqual({ mean: 5, se: null });
    expect(meanSe([null, 2, 4])).toEqual({ mean: 3, se: 1 });
  });
  it('вход: строгие ошибки с путями', () => {
    const bad = (over: Record<string, unknown>): string[] => { const p = parseInventory(base({ ...a, ...over })); return p.ok ? [] : p.errors.map((e) => e.path); };
    expect(bad({})).toEqual([]);
    expect(bad({ extra: 1 })).toEqual(['/extra']);
    expect(bad({ warmup: 2000 })).toEqual(['/warmup']);
    expect(bad({ policy: { kind: 'sS', s: 10, S: 10 } })).toEqual(['/policy/S']);
    expect(bad({ demand: { kind: 'discrete', values: [1, 2], probs: [0.5, 0.4] } })).toEqual(['/demand/probs']);
    expect(bad({ demand: { kind: 'uniform', min: 1, max: 2 } })).toEqual(['/demand/kind']);
    expect(bad({ leadTime: { kind: 'poisson', mean: 2 } })).toEqual(['/leadTime/kind']);
    expect(bad({ shortage: 'wait' })).toEqual(['/shortage']);
    expect(bad({ shelfLife: 0 })).toEqual(['/shelfLife']);
    expect(bad({ money: { unitCost: -1 } })).toEqual(['/money/unitCost']);
    expect(bad({ policy: { kind: 'RQ', reorderPoint: 1.5, orderQty: 0 } })).toEqual(['/policy/reorderPoint', '/policy/orderQty']);
    expect(parseInventory(base({ ...a, kind: 'x' })).ok).toBe(false);
    const ok = parseInventory(base({ ...a, replications: undefined, marks: { '/demand/mean': { source: 'замер' } } }));
    expect(ok.ok && ok.assumptions.includes('replications = 10 (условно: по умолчанию)')).toBe(true);
    expect(ok.ok && simulateInventory(ok.input).marks).toEqual({ '/demand/mean': { source: 'замер' } });
  });
});
