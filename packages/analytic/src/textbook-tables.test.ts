import { describe, it, expect } from 'vitest';
import {
  mm1, mmc, mm1k, mmck, erlangB, erlangC, kingmanWq, little,
  poolingComparison, departureScv,
} from './queues.js';
import {
  criticalFractile, newsvendorNormal, normInv, eoq,
} from './newsvendor.js';
import { confidenceInterval, confidenceIntervalT, tCritical95 } from './stats.js';
import { checkExact, checkAnalytic } from './tolerance.js';

/**
 * BLOCKING validation of analytic against external anchors.
 *
 * Anti-circularity principle: NOT "a function against itself", but against
 *  (1) published / hand-computed table values,
 *  (2) an INDEPENDENT second derivation route (another algorithm → same answer),
 *  (3) external theorems (Pollaczek–Khinchine, Burke, Erlang B) and z/t tables.
 * Discrepancies are stated as numbers (checkExact for identities, checkAnalytic
 * for closed forms). G/G approximations (Kingman/Sakasegawa) are validated
 * against DES in core — see docs/validation-discrepancies.md (discrepancies are
 * documented as numbers).
 */

describe('Erlang B (M/M/c/c потери): опубликованная таблица (внешний якорь)', () => {
  // Standard telephony table values (manual Erlang recursion):
  const table: Array<[a: number, c: number, expected: number]> = [
    [1, 1, 0.5],       // a/(1+a)
    [1, 2, 0.2],
    [2, 2, 0.4],
    [3, 2, 9 / 17],    // 0.529412
    [1, 3, 0.0625],
  ];
  for (const [a, c, expected] of table) {
    it(`erlangB(a=${a}, c=${c}) = ${expected.toFixed(6)}`, () => {
      expect(checkExact(erlangB(a, c), expected).ok).toBe(true);
    });
  }
});

// independent route for Erlang C: C = c·B/(c − a(1−B)) via the packaged erlangB
// (the Erlang B recursion is a DIFFERENT algorithm from the direct series sum in erlangC()).
function erlangCviaB(a: number, c: number): number {
  const b = erlangB(a, c);
  return (c * b) / (c - a * (1 - b));
}

describe('Erlang C: таблица опубликованных значений + независимый маршрут (через Erlang B)', () => {
  const table: Array<[a: number, c: number, expected: number, label: string]> = [
    [0.5, 1, 0.5,            'c=1 → C=ρ'],
    [1.0, 2, 1 / 3,          'a=1,c=2 → 1/3'],
    [1.2, 2, 0.45,           'a=1.2,c=2 → 0.45'],
    [2.0, 3, 4 / 9,          'a=2,c=3 → 4/9'],
    [3.0, 4, 13.5 / 26.5,    'a=3,c=4 → 13.5/26.5'],
  ];
  for (const [a, c, expected, label] of table) {
    it(`${label}: erlangC=${erlangC(a, c).toFixed(6)} (пин)`, () => {
      expect(checkExact(erlangC(a, c), expected).ok).toBe(true);
    });
    it(`${label}: erlangC ≡ Erlang-B-маршрут (независимый алгоритм)`, () => {
      expect(checkExact(erlangC(a, c), erlangCviaB(a, c), 1e-9).ok).toBe(true);
    });
  }
});

describe('M/M/c: Wq/Lq/L против ручного расчёта (a=2, c=3, μ=1)', () => {
  // C(2,3)=4/9. Wq=C/(cμ−λ)=(4/9)/(3−2)=4/9. Lq=λWq=8/9. W=Wq+1/μ=13/9. L=λW=26/9.
  const r = mmc(2, 1, 3);
  it(`Wq=${r.Wq.toFixed(6)} = 4/9`, () => expect(checkExact(r.Wq, 4 / 9).ok).toBe(true));
  it(`Lq=${r.Lq.toFixed(6)} = 8/9`, () => expect(checkExact(r.Lq, 8 / 9).ok).toBe(true));
  it(`W=${r.W.toFixed(6)} = 13/9`,  () => expect(checkExact(r.W, 13 / 9).ok).toBe(true));
  it(`L=${r.L.toFixed(6)} = 26/9`,  () => expect(checkExact(r.L, 26 / 9).ok).toBe(true));
  it('Little на M/M/c: L=λW и Lq=λWq (тождество, точно)', () => {
    expect(checkExact(little(2, r.W), r.L).ok).toBe(true);
    expect(checkExact(little(2, r.Wq), r.Lq).ok).toBe(true);
  });
});

describe('M/M/c/K: два НЕЗАВИСИМЫХ предельных случая', () => {
  it('c=1 → M/M/1/K: mmck ≡ mm1k (ρ=0.5, K=3)', () => {
    const a = mmck(0.5, 1, 1, 3);
    const b = mm1k(0.5, 1, 3);
    expect(checkExact(a.pBlock, b.pK).ok).toBe(true);
    expect(checkExact(a.p0, b.p0).ok).toBe(true);
    expect(checkExact(a.throughput, b.throughput).ok).toBe(true);
  });
  it('K=c → M/M/c/c: mmck.pBlock ≡ Erlang B (a=2,c=2 → 0.4; a=3,c=2 → 9/17)', () => {
    expect(checkExact(mmck(2, 1, 2, 2).pBlock, erlangB(2, 2)).ok).toBe(true);
    expect(checkExact(mmck(2, 1, 2, 2).pBlock, 0.4).ok).toBe(true);
    expect(checkExact(mmck(3, 1, 2, 2).pBlock, erlangB(3, 2)).ok).toBe(true);
    expect(checkExact(mmck(3, 1, 2, 2).pBlock, 9 / 17).ok).toBe(true);
  });
  it('M/M/c/c без очереди: Lq=0 (заявки не ждут — либо сервер, либо отказ)', () => {
    expect(checkExact(mmck(2, 1, 2, 2).Lq, 0).ok).toBe(true);
  });
});

describe('M/D/1 (детерминированный сервис): независимая форма Lq=ρ²/(2(1−ρ))', () => {
  // Kingman(cs²=0) must match the classic M/D/1 (a different closed form).
  for (const rho of [0.5, 0.7, 0.9] as const) {
    const te = 1; // μ=1 → λ=ρ
    const lqMD1 = (rho * rho) / (2 * (1 - rho)); // independent M/D/1 formula
    const wqMD1 = lqMD1 / rho;                    // Wq=Lq/λ, λ=ρ
    it(`ρ=${rho}: kingmanWq(cs²=0) ≡ M/D/1 Wq=${wqMD1.toFixed(5)}`, () => {
      expect(checkExact(kingmanWq(rho, 1, 0, te), wqMD1).ok).toBe(true);
    });
  }
});

describe('Kingman для M/G/1 (ca²=1): 2 НЕЗАВИСИМЫХ якоря на концах отрезка', () => {
  // Kingman with ca²=1 is algebraically EXACTLY Pollaczek–Khinchine: Wq=(ρ/(1−ρ))·((1+cs²)/2)·te.
  // Wq is linear in cs² → two independent endpoints FULLY determine the line. Interior
  // cs² points are validated INDEPENDENTLY through DES (the M/G/1 exactness test in core/kingman.test.ts),
  // not by rewriting the same VUT formula (removes the remaining circularity).
  const rho = 0.7, te = 1;
  it('якорь cs²=0 (M/D/1): kingmanWq ≡ Lq/λ, Lq=ρ²/(2(1−ρ)) = 1.16667', () => {
    const mdq = (rho * rho) / (2 * (1 - rho)) / rho;
    expect(checkExact(kingmanWq(rho, 1, 0, te), mdq).ok).toBe(true);
    expect(checkExact(mdq, 1.16667, 1e-4).ok).toBe(true);
  });
  it('якорь cs²=1 (M/M/1): kingmanWq ≡ mm1.Wq, Wq=ρ/(μ−λ) = 2.33333', () => {
    expect(checkExact(kingmanWq(rho, 1, 1, te), mm1(rho, 1).Wq).ok).toBe(true);
    expect(checkExact(mm1(rho, 1).Wq, 2.33333, 1e-4).ok).toBe(true);
  });
});

describe('SCV потока уходов (Whitt) — теорема Бёрка как внешний якорь', () => {
  it('M/M/1: cd²=1 при ЛЮБОМ ρ (Бёрк: уходы пуассоновские)', () => {
    for (const rho of [0.3, 0.5, 0.7, 0.9] as const) {
      expect(checkExact(departureScv(rho, 1, 1, 1), 1).ok).toBe(true);
    }
  });
  it('M/D/1 (cs²=0, ca²=1): cd² = 1−ρ² (ρ=0.5→0.75, ρ=0.8→0.36)', () => {
    expect(checkExact(departureScv(0.5, 1, 0, 1), 0.75).ok).toBe(true);
    expect(checkExact(departureScv(0.8, 1, 0, 1), 1 - 0.64).ok).toBe(true);
  });
  it('мультисервер c=4, ca²=cs²=1: cd²=1 (члены вариабельности зануляются)', () => {
    expect(checkExact(departureScv(0.6, 1, 1, 4), 1).ok).toBe(true);
  });
});

describe('M/M/1/K: пин + НЕЗАВИСИМЫЙ маршрут (прямая нормировка)', () => {
  it('ρ=0.5, K=3: p0=0.53333, pK=0.066667, thr=0.46667 (ручной + нормировка)', () => {
    const r = mm1k(0.5, 1, 3);
    let S = 0; for (let i = 0; i <= 3; i++) S += Math.pow(0.5, i); // independent sum
    expect(checkExact(r.p0, 1 / S).ok).toBe(true);
    expect(checkExact(r.pK, Math.pow(0.5, 3) / S).ok).toBe(true);
    expect(checkExact(r.p0, 0.533333, 1e-4).ok).toBe(true);
    expect(checkExact(r.pK, 0.066667, 1e-4).ok).toBe(true);
    expect(checkExact(r.throughput, 0.466667, 1e-4).ok).toBe(true);
  });
  it('ρ=1 (вырожденный): равновероятные состояния p0=pK=1/(K+1)', () => {
    const r = mm1k(1, 1, 4);
    expect(checkExact(r.p0, 0.2).ok).toBe(true);
    expect(checkExact(r.pK, 0.2).ok).toBe(true);
    expect(checkExact(r.throughput, 0.8).ok).toBe(true);
  });
});

describe('Newsvendor: worked-пример + внешние z-таблицы (Acklam normInv)', () => {
  const zTable: Array<[p: number, z: number]> = [
    [0.80,  0.841621],
    [0.90,  1.281552],
    [0.95,  1.644854],
    [0.975, 1.959964],
    [0.99,  2.326348],
  ];
  for (const [p, z] of zTable) {
    it(`normInv(${p}) = ${z} (z-таблица)`, () => {
      expect(checkExact(normInv(p), z, 1e-4).ok).toBe(true);
    });
  }
  it('newsvendor (структура Cachon–Terwiesch): Cu=80,Co=20 → CR=0.8; μ=3192,σ=1181 → Q*≈4186', () => {
    expect(checkExact(criticalFractile(80, 20), 0.8).ok).toBe(true);
    const q = newsvendorNormal(3192, 1181, 80, 20);
    expect(checkAnalytic(q, 3192 + 0.841621 * 1181, 0.001).ok).toBe(true);
    expect(checkAnalytic(q, 4186, 0.01).ok).toBe(true);
  });
  it('CR=0.5 → Q*=μ ровно (симметрия, независимо от σ)', () => {
    expect(checkExact(newsvendorNormal(500, 120, 1, 1), 500, 1e-6).ok).toBe(true);
  });
});

describe('EOQ: пин + НЕЗАВИСИМАЯ проверка через условие оптимальности', () => {
  it('D=12000, K=100, h=5 → 692.820', () => {
    expect(checkAnalytic(eoq(12000, 100, 5), 692.820, 0.001).ok).toBe(true);
  });
  it('в точке Q* стоимость заказа D·K/Q = стоимость хранения h·Q/2 (др. соотношение)', () => {
    // NOT the sqrt formula: the balance condition for the minimum of total cost.
    for (const [D, K, h] of [[1000, 10, 2], [12000, 100, 5], [800, 25, 4]] as const) {
      const q = eoq(D, K, h);
      const orderCostRate = (D * K) / q;
      const holdCostRate = (h * q) / 2;
      expect(checkExact(orderCostRate, holdCostRate, 1e-6).ok).toBe(true);
    }
  });
});

describe('Pooling: пул M/M/2 режет ожидание против двух раздельных M/M/1', () => {
  // λ=0.6, μ=1, m=2. Separate: Wq=mm1(0.6,1).Wq=ρ/(μ−λ)=0.6/0.4=1.5. Pooled: mmc(1.2,1,2).Wq=0.5625.
  const p = poolingComparison(0.6, 1, 2);
  it(`separate=${p.wqSeparate.toFixed(4)}=1.5, pooled=${p.wqPooled.toFixed(4)}=0.5625, ratio=${p.ratio.toFixed(3)}`, () => {
    expect(checkExact(p.wqSeparate, 0.6 / 0.4).ok).toBe(true); // 1.5
    expect(checkExact(p.wqPooled, 0.5625).ok).toBe(true);
    expect(p.ratio).toBeLessThan(1);
    expect(checkAnalytic(p.ratio, 0.5625 / 1.5, 1e-6).ok).toBe(true); // 0.375
  });
});

describe('Доверительные интервалы: z (большие n) и t (малые n)', () => {
  it('z-CI(10, se=2, z=2) = [6, 14]', () => {
    const ci = confidenceInterval(10, 2, 2);
    expect(checkExact(ci.lo, 6).ok).toBe(true);
    expect(checkExact(ci.hi, 14).ok).toBe(true);
  });
  it('tCritical95 vs таблица Стьюдента: df=1→12.706, df=10→2.228, df>30→z=1.960', () => {
    expect(checkExact(tCritical95(1), 12.7062).ok).toBe(true);
    expect(checkExact(tCritical95(10), 2.2281).ok).toBe(true);
    expect(checkExact(tCritical95(30), 2.0423).ok).toBe(true);
    expect(checkExact(tCritical95(31), 1.959964).ok).toBe(true);
    expect(checkExact(tCritical95(5000), 1.959964).ok).toBe(true);
  });
  it('t-CI на малой выборке [8,12]: x̄=10, se=2, df=1 → [−15.412, 35.412] и ШИРЕ z-CI', () => {
    const ci = confidenceIntervalT([8, 12]); // se=sd/√n=2.8284/√2=2.0
    expect(checkExact(ci.lo, 10 - 12.7062 * 2).ok).toBe(true);
    expect(checkExact(ci.hi, 10 + 12.7062 * 2).ok).toBe(true);
    const zHalf = 1.959964 * 2;
    const tHalf = ci.hi - 10;
    expect(tHalf).toBeGreaterThan(zHalf); // t is wider than z for small n
  });
});
