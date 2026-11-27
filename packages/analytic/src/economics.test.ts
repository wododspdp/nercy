import { describe, it, expect } from 'vitest';
import {
  waitingMultiplier,
  unitCostAtUtilization,
  optimalUtilization,
  squareRootStaffing,
  optimalStaffing,
  paybackPeriod,
} from './economics.js';
import { mmc } from './queues.js';

describe('Ф24: цена загрузки — ручные числа', () => {
  it('множитель ожидания: 0.5 → 1, 0.95 → 19 (а не «в 1.9 раза»)', () => {
    expect(waitingMultiplier(0.5)).toBeCloseTo(1, 12);
    expect(waitingMultiplier(0.95)).toBeCloseTo(19, 12);
    expect(waitingMultiplier(0.8)).toBeCloseTo(4, 12);
    expect(waitingMultiplier(1)).toBe(Number.POSITIVE_INFINITY);
    expect(waitingMultiplier(1.5)).toBe(Number.POSITIVE_INFINITY);
  });

  it('кривая себестоимости имеет ВНУТРЕННИЙ минимум, а не край', () => {
    const mu = 1;
    const k = 1;
    const h = 0.31; // ratio from the reference corpus: with it, full unit cost gives "up to 3×"
    const grid = Array.from({ length: 97 }, (_, i) => 0.02 + i * 0.01);
    const costs = grid.map((rho) => unitCostAtUtilization(rho, mu, k, h));
    const minIdx = costs.indexOf(Math.min(...costs));
    expect(minIdx).toBeGreaterThan(0); // the minimum is not at the left edge
    expect(minIdx).toBeLessThan(grid.length - 1); // nor at the right one
    // and it matches the closed form ρ* = 1/(1+√(h/k))
    expect(grid[minIdx]!).toBeCloseTo(optimalUtilization(h, k), 2);
  });

  it('оптимальная загрузка зависит ТОЛЬКО от отношения цен (μ сокращается)', () => {
    // an earlier write-up of the formula had a spurious μ — check that it is absent
    const rho1 = optimalUtilization(0.31, 1);
    for (const mu of [0.5, 1, 7]) {
      const grid = Array.from({ length: 197 }, (_, i) => 0.01 + i * 0.005);
      const costs = grid.map((rho) => unitCostAtUtilization(rho, mu, 1, 0.31));
      const best = grid[costs.indexOf(Math.min(...costs))]!;
      expect(best).toBeCloseTo(rho1, 2);
    }
  });

  it('дороже ожидание — ниже оптимальная загрузка', () => {
    expect(optimalUtilization(0.01, 1)).toBeGreaterThan(optimalUtilization(1, 1));
    expect(optimalUtilization(1, 1)).toBeCloseTo(0.5, 12); // h=k → ρ*=1/2
    expect(optimalUtilization(0, 1)).toBe(1); // waiting is free → load to the limit
  });
});

describe('Ф24: сколько серверов — из цен, а не из SLA', () => {
  it('оптимум по деньгам совпадает с прямым перебором стоимости', () => {
    const lambda = 100;
    const mu = 1;
    const opt = optimalStaffing(lambda, mu, 1, 2); // waiting costs twice as much as a server
    const costOf = (c: number): number => c * 1 + 2 * mmc(lambda, mu, c).Lq;
    for (let c = opt.minStable; c <= opt.servers + 10; c++) {
      expect(costOf(c)).toBeGreaterThanOrEqual(opt.cost - 1e-9);
    }
  });

  it('запас растёт как КОРЕНЬ нагрузки: β почти не меняется при росте λ в 100 раз', () => {
    const betas = [10, 100, 1000].map((lambda) => optimalStaffing(lambda, 1, 1, 2).beta);
    for (const b of betas) {
      expect(b).toBeGreaterThan(0.3);
      expect(b).toBeLessThan(2);
    }
    // yet the absolute safety margin grows as √R, not proportionally
    const s10 = optimalStaffing(10, 1, 1, 2);
    const s1000 = optimalStaffing(1000, 1, 1, 2);
    expect(s10.servers - 10).toBeLessThan(s1000.servers - 1000);
    expect((s1000.servers - 1000) / (s10.servers - 10)).toBeLessThan(20); // not ×100
  });

  it('формула c* = R + β√R воспроизводит перебор с точностью до сервера', () => {
    const R = 100;
    const opt = optimalStaffing(R, 1, 1, 2);
    expect(squareRootStaffing(R, opt.beta)).toBeCloseTo(opt.servers, 9);
    expect(opt.servers).toBeGreaterThan(R); // there is a margin
    expect(opt.rho).toBeLessThan(1);
  });

  it('дорогое ожидание покупает больше серверов', () => {
    const cheap = optimalStaffing(50, 1, 1, 0.2);
    const pricey = optimalStaffing(50, 1, 1, 20);
    expect(pricey.servers).toBeGreaterThan(cheap.servers);
    expect(pricey.rho).toBeLessThan(cheap.rho);
  });

  it('мусор на входе отбивается', () => {
    expect(() => optimalStaffing(0, 1, 1, 1)).toThrow();
    expect(() => optimalStaffing(1, 0, 1, 1)).toThrow();
    expect(() => optimalUtilization(1, 0)).toThrow();
    expect(() => unitCostAtUtilization(0.5, 0, 1, 1)).toThrow();
  });
});

describe('Ф41: окупаемость — границы, на которых наивная формула врёт', () => {
  it('обычный случай: цена ÷ выгода', () => {
    const p = paybackPeriod(1000, 250);
    expect(p.kind).toBe('periods');
    expect(p.periods).toBeCloseTo(4, 12);
  });

  it('убыточная интервенция НЕ окупается — а не «окупилась пять периодов назад»', () => {
    const p = paybackPeriod(1000, -200);
    expect(p.kind).toBe('never');
    expect(p.periods).toBe(Number.POSITIVE_INFINITY);
    // a negative period would read as "already paid back in the past"
    expect(p.periods).not.toBeLessThan(0);
    expect(paybackPeriod(1000, 0).kind).toBe('never');
  });

  it('бесплатная, но убыточная — это НЕ «окупается сразу»', () => {
    expect(paybackPeriod(0, -1).kind).toBe('never');
    expect(paybackPeriod(0, 250).kind).toBe('immediate');
    expect(paybackPeriod(0, 250).periods).toBe(0);
  });

  it('интервал выгоды, накрывающий ноль → срок сверху не ограничен', () => {
    const p = paybackPeriod(1000, 100, { lo: -50, hi: 300 });
    expect(p.kind).toBe('uncertain');
    expect(p.periods).toBeCloseTo(10, 12);
    expect(p.range!.lo).toBeCloseTo(1000 / 300, 12); // in the best outcome — quickly
    expect(p.range!.hi).toBe(Number.POSITIVE_INFINITY); // in the worst outcome — never
  });

  it('интервал целиком положителен → срок диапазоном, БОЛЬШЕЙ выгоде — меньший срок', () => {
    const p = paybackPeriod(1000, 100, { lo: 50, hi: 200 });
    expect(p.kind).toBe('periods');
    expect(p.range!.lo).toBeCloseTo(5, 12);
    expect(p.range!.hi).toBeCloseTo(20, 12);
    expect(p.range!.lo).toBeLessThan(p.range!.hi);
  });

  it('мусор на входе отбивается, а не превращается в NaN-срок', () => {
    expect(() => paybackPeriod(-1, 100)).toThrow();
    expect(() => paybackPeriod(NaN, 100)).toThrow();
    expect(() => paybackPeriod(100, NaN)).toThrow();
    expect(() => paybackPeriod(100, 10, { lo: 20, hi: 5 })).toThrow();
  });
});

describe('Ф41 · ревью M-13: бесплатно ≠ «выгода гарантирована»', () => {
  it('capex=0 и интервал выгоды через ноль → срок 0, но неопределённость не стёрта', () => {
    const p = paybackPeriod(0, 100, { lo: -50, hi: 300 });
    expect(p.kind).toBe('immediate');
    expect(p.periods).toBe(0);
    // nothing to pay back, but in the unfavourable outcome there may be no gain at all
    expect(p.range).toEqual({ lo: 0, hi: Number.POSITIVE_INFINITY });
  });

  it('capex=0 и интервал целиком положителен → неопределённости нет', () => {
    expect(paybackPeriod(0, 100, { lo: 20, hi: 300 }).range).toBeUndefined();
    expect(paybackPeriod(0, 100).range).toBeUndefined();
  });
});
