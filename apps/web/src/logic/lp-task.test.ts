import { describe, it, expect } from 'vitest';
import {
  generateLp, generateLpSet, lpTruth, gradeLp, gradeLpSet, isWellPosed,
  LP_MIN_SINGLE_BOTTLENECK, LP_MIN_MULTI_BOTTLENECK,
  type LpScenario, type LpPrediction,
} from './lp-task.js';
import { simplexMax, kktCertificate } from '@ops/analytic';

const SEEDS = Array.from({ length: 120 }, (_, i) => 7000 + i * 19);

/** passRate of a policy given by CODE, over the sets. */
function passRate(policy: (sc: LpScenario) => LpPrediction): number {
  let pass = 0;
  for (const seed of SEEDS) {
    const set = generateLpSet(seed);
    if (gradeLpSet(set, set.map(policy)).pass) pass++;
  }
  return pass / SEEDS.length;
}

describe('Ф32 · М32.2: генератор даёт ЧЕСТНЫЕ задачи', () => {
  it('каждый инстанс проходит KKT и имеет устойчивые теневые цены', () => {
    for (const seed of SEEDS.slice(0, 60)) {
      const sc = generateLp(seed);
      expect(isWellPosed(sc)).toBe(true);
      const r = simplexMax(sc.profit, sc.usage, sc.capacity);
      expect(kktCertificate(sc.profit, sc.usage, sc.capacity, r).ok).toBe(true);
    }
  });

  it('теневые цены РАЗЛИЧИМЫ — иначе вопрос «у какого выше» не имеет ответа', () => {
    for (const seed of SEEDS.slice(0, 60)) {
      const t = lpTruth(generateLp(seed));
      const sorted = [...t.solution.dual].sort((a, b) => b - a);
      expect(sorted[0]! - sorted[1]!).toBeGreaterThanOrEqual(0.05);
    }
  });

  it('🔴 теневая цена в задаче — настоящая производная (тот же критерий, что в DoD)', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      const sc = generateLp(seed);
      const t = lpTruth(sc);
      for (const i of t.bottlenecks) {
        const cap = [...sc.capacity];
        cap[i]! += 0.25;
        const bumped = simplexMax(sc.profit, sc.usage, cap);
        expect(bumped.z - t.solution.z).toBeCloseTo(t.solution.dual[i]! * 0.25, 6);
      }
    }
  });

  it('у неактивного ресурса теневая цена нулевая (комплементарная нежёсткость)', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      const sc = generateLp(seed);
      const t = lpTruth(sc);
      for (let i = 0; i < sc.resources.length; i++) {
        if (t.bottlenecks.includes(i)) continue;
        expect(Math.abs(t.solution.dual[i]!)).toBeLessThan(1e-7);
      }
    }
  });

  it('набор содержит и одиночные, и множественные узкие места', () => {
    for (const seed of SEEDS.slice(0, 30)) {
      const set = generateLpSet(seed);
      const counts = set.map((sc) => lpTruth(sc).bottlenecks.length);
      expect(counts.filter((c) => c === 1).length).toBeGreaterThanOrEqual(LP_MIN_SINGLE_BOTTLENECK);
      expect(counts.filter((c) => c > 1).length).toBeGreaterThanOrEqual(LP_MIN_MULTI_BOTTLENECK);
    }
  });
});

describe('Ф32 · М32.2: АНТИ-ГЕЙМИНГ замерен политиками-читерами', () => {
  it('честный игрок (знает истину) проходит всегда', () => {
    expect(passRate((sc) => {
      const t = lpTruth(sc);
      return { bottlenecks: t.bottlenecks, dearest: t.dearestResource, excluded: t.excludedProduct };
    })).toBe(1);
  });

  it('🔴 «отметить ВСЕ ресурсы как узкие» — 0%', () => {
    expect(passRate((sc) => {
      const t = lpTruth(sc);
      return {
        bottlenecks: sc.resources.map((_, i) => i),
        dearest: t.dearestResource,
        excluded: t.excludedProduct,
      };
    })).toBe(0);
  });

  it('🔴 «всегда ровно одно узкое место» — 0% (в наборе есть задачи с несколькими)', () => {
    expect(passRate((sc) => {
      const t = lpTruth(sc);
      return { bottlenecks: [t.dearestResource], dearest: t.dearestResource, excluded: t.excludedProduct };
    })).toBe(0);
  });

  it('🔴 «самый дефицитный ресурс = самый дорогой» — наивная эвристика не проходит', () => {
    // "the costlier one is the one with the smaller stock" — plausible and wrong
    expect(passRate((sc) => {
      const t = lpTruth(sc);
      let smallest = 0;
      for (let i = 1; i < sc.capacity.length; i++) if (sc.capacity[i]! < sc.capacity[smallest]!) smallest = i;
      return { bottlenecks: t.bottlenecks, dearest: smallest, excluded: t.excludedProduct };
    })).toBeLessThan(0.5);
  });

  it('🔴 «всегда входят оба продукта» не проходит', () => {
    expect(passRate((sc) => {
      const t = lpTruth(sc);
      return { bottlenecks: t.bottlenecks, dearest: t.dearestResource, excluded: null };
    })).toBeLessThan(0.7);
  });

  it('вердикт называет ошибку «отметил всё» отдельно от прочих', () => {
    const sc = generateLp(7001);
    const t = lpTruth(sc);
    const v = gradeLp(sc, {
      bottlenecks: sc.resources.map((_, i) => i),
      dearest: t.dearestResource,
      excluded: t.excludedProduct,
    });
    if (t.bottlenecks.length < sc.resources.length) {
      expect(v.pass).toBe(false);
      expect(v.hint).toMatch(/комплементарная нежёсткость/);
    }
  });

  it('пустое предсказание — провал, а не «засчитаем»', () => {
    const set = generateLpSet(7003);
    expect(gradeLpSet(set, []).pass).toBe(false);
  });
});

describe('Ф32 · М32.2: вердикт учит, а не только судит', () => {
  it('при неверном «дороже всего» объясняет, что теневая цена ≠ дефицитность', () => {
    const sc = generateLp(7007);
    const t = lpTruth(sc);
    const other = sc.resources.map((_, i) => i).find((i) => i !== t.dearestResource)!;
    const v = gradeLp(sc, { bottlenecks: t.bottlenecks, dearest: other, excluded: t.excludedProduct });
    expect(v.pass).toBe(false);
    expect(v.dearestOk).toBe(false);
    expect(v.hint).toMatch(/не про дефицитность/);
  });

  it('при верном ответе называет теневую цену числом', () => {
    const sc = generateLp(7011);
    const t = lpTruth(sc);
    const v = gradeLp(sc, { bottlenecks: t.bottlenecks, dearest: t.dearestResource, excluded: t.excludedProduct });
    expect(v.pass).toBe(true);
    expect(v.hint).toMatch(/теневая цена \d/);
  });
});
