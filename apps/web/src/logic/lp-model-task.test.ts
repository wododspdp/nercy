import { describe, it, expect } from 'vitest';
import {
  generateModelTask, gradeModel, isModelTaskHonest, type ModelScenario,
} from './lp-model-task.js';

const SEEDS = Array.from({ length: 80 }, (_, i) => 8000 + i * 29);

/** passRate of a constraint-selection policy given as CODE. */
function passRate(policy: (sc: ModelScenario) => string[]): number {
  let pass = 0;
  for (const seed of SEEDS) {
    const sc = generateModelTask(seed);
    if (gradeModel(sc, policy(sc)).pass) pass++;
  }
  return pass / SEEDS.length;
}

describe('Ф32 · М32.1: генератор даёт ЧЕСТНЫЕ задачи', () => {
  it('каждый инстанс проходит оба инварианта значимости', () => {
    for (const seed of SEEDS.slice(0, 40)) {
      expect(isModelTaskHonest(generateModelTask(seed))).toBe(true);
    }
  });

  it('🔴 каждое правильное ограничение НЕОБХОДИМО: без него план невыполним', () => {
    for (const seed of SEEDS.slice(0, 30)) {
      const sc = generateModelTask(seed);
      for (const id of sc.correctIds) {
        const v = gradeModel(sc, sc.correctIds.filter((x) => x !== id));
        expect(v.kind, `сид ${seed}, без ${id}`).toBe('infeasible');
        expect(v.pass).toBe(false);
      }
    }
  });

  it('🔴 каждый дистрактор ЗНАЧИМ: с ним оптимум падает', () => {
    for (const seed of SEEDS.slice(0, 30)) {
      const sc = generateModelTask(seed);
      for (const d of sc.pool.filter((c) => !c.correct)) {
        const v = gradeModel(sc, [...sc.correctIds, d.id]);
        expect(v.kind, `сид ${seed}, с ${d.id}`).toBe('feasible-suboptimal');
        expect(v.playerZunderRef).toBeLessThan(v.refZ);
      }
    }
  });

  it('в пуле есть и правильные, и дистракторы', () => {
    for (const seed of SEEDS.slice(0, 20)) {
      const sc = generateModelTask(seed);
      expect(sc.pool.filter((c) => c.correct).length).toBe(3);
      expect(sc.pool.filter((c) => !c.correct).length).toBe(2);
    }
  });
});

describe('Ф32 · М32.1: АНТИ-ГЕЙМИНГ — судим поведение, а не текст', () => {
  it('честный игрок (верный набор) проходит всегда', () => {
    expect(passRate((sc) => sc.correctIds)).toBe(1);
  });

  it('🔴 «выбрать ВСЁ из пула» — 0%: лишние ограничения режут прибыль', () => {
    expect(passRate((sc) => sc.pool.map((c) => c.id))).toBe(0);
  });

  it('🔴 «выбрать ничего» — 0%: задача становится неограниченной', () => {
    expect(passRate(() => [])).toBe(0);
    const v = gradeModel(generateModelTask(8001), []);
    expect(v.kind).toBe('infeasible');
    expect(v.hint).toMatch(/не ограничивает выпуск/);
  });

  it('🔴 «взять два ограничения из трёх» — 0%', () => {
    expect(passRate((sc) => sc.correctIds.slice(0, 2))).toBe(0);
  });

  it('🔴 «взять первые три из пула» (порядок вместо смысла) — почти никогда', () => {
    // the pool is shuffled, so "the first three" only sometimes coincide with the right ones
    expect(passRate((sc) => sc.pool.slice(0, 3).map((c) => c.id))).toBeLessThan(0.35);
  });
});

describe('Ф32 · М32.1: три исхода различаются и объясняются', () => {
  const sc = generateModelTask(8003);

  it('пропуск ограничения → infeasible, и это назван ХУДШИЙ род ошибки', () => {
    const v = gradeModel(sc, sc.correctIds.slice(1));
    expect(v.kind).toBe('infeasible');
    expect(v.playerFeasibleInRef).toBe(false);
    expect(v.hint).toMatch(/НЕВЫПОЛНИМ/);
    expect(v.missing.length).toBeGreaterThan(0);
  });

  it('лишнее ограничение → feasible-suboptimal с числом потерь', () => {
    const distractor = sc.pool.find((c) => !c.correct)!;
    const v = gradeModel(sc, [...sc.correctIds, distractor.id]);
    expect(v.kind).toBe('feasible-suboptimal');
    expect(v.playerFeasibleInRef).toBe(true);
    expect(v.refFeasibleInPlayer).toBe(false); // the reference plan is cut off
    expect(v.playerZunderRef).toBeLessThan(v.refZ);
    expect(v.hint).toMatch(/беднее возможного/);
    expect(v.extra).toContain(distractor.label);
  });

  it('верный набор → equivalent, обе кросс-подстановки сходятся', () => {
    const v = gradeModel(sc, sc.correctIds);
    expect(v.kind).toBe('equivalent');
    expect(v.pass).toBe(true);
    expect(v.playerFeasibleInRef).toBe(true);
    expect(v.refFeasibleInPlayer).toBe(true);
    expect(v.playerZunderRef).toBeCloseTo(v.refZ, 9);
    expect(v.missing).toEqual([]);
    expect(v.extra).toEqual([]);
  });

  it('порядок выбора не влияет на вердикт — судится модель, а не последовательность', () => {
    const a = gradeModel(sc, sc.correctIds);
    const b = gradeModel(sc, [...sc.correctIds].reverse());
    expect(b.kind).toBe(a.kind);
    expect(b.refZ).toBeCloseTo(a.refZ, 12);
  });
});
