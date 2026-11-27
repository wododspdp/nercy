/**
 * Regression locks for the pool analytics.
 *
 * The main thing checked here is NOT the formula but an honest refusal: where
 * no closed form exists, the module must say so in words and not slip in a
 * number. Second in importance — the envelope must not be vacuous: a bound
 * "Wq from 0 to ∞" is formally true and useless.
 */
import { describe, it, expect } from 'vitest';
import { poolingBounds, PoolingError, type PoolingPerson } from './pooling.js';
import { mmc, mm1 } from './queues.js';

const line = (id: string, lambda = 0.8, meanService = 1) => ({ id, lambda, meanService });
const who = (id: string, skills: Record<string, number>): PoolingPerson => ({ id, skills });

describe('Ф50-Б3 аналитика пула: точка там, где форма есть', () => {
  it('все умеют всё с равной скоростью — это M/M/c, значение ТОЧНОЕ', () => {
    const v = poolingBounds(
      [line('L1'), line('L2')],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(v.applicable).toBe(true);
    expect(v.exactWq).not.toBeNull();
    // an independent route to the same number: M/M/2 with a total flow of 1.6
    expect(v.exactWq!).toBeCloseTo(mmc(1.6, 1, 2).Wq, 12);
    expect(v.reason).toMatch(/ТОЧНОЕ/);
  });

  it('выигрыш объединения назван числом: Wq 4.00 → 1.78, то есть ×0.444', () => {
    const v = poolingBounds(
      [line('L1'), line('L2')],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    );
    // upper bound — two independent M/M/1 at ρ=0.8
    expect(v.upperWq).toBeCloseTo(mm1(0.8, 1).Wq, 12);
    expect(v.boundRatio).toBeCloseTo(mmc(1.6, 1, 2).Wq / mm1(0.8, 1).Wq, 12);
    // numbers stated explicitly: 1.7778 / 4.0 = 0.4444 — "the pool saves more than half of the wait"
    expect(v.upperWq).toBeCloseTo(4, 10);
    expect(v.lowerWq).toBeCloseTo(1.7778, 4);
    expect(v.boundRatio).toBeCloseTo(0.4444, 4);
    // the envelope is NOT degenerate: the ends differ by more than a factor of two
    expect(v.upperWq / v.lowerWq).toBeGreaterThan(2);
  });
});

describe('Ф50-Б3 аналитика пула: отказ ГРОМКИЙ и с причиной', () => {
  it('частичное перекрытие навыков — числа НЕТ, причина названа', () => {
    const v = poolingBounds(
      [line('L1'), line('L2')],
      [who('U1', { L1: 1 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(v.applicable).toBe(false);
    expect(v.exactWq).toBeNull();
    expect(Number.isNaN(v.lowerWq)).toBe(true);
    expect(Number.isNaN(v.upperWq)).toBe(true);
    expect(v.reason).toMatch(/перекрываются частично/);
    expect(v.reason).toMatch(/замер/); // it says what to use instead of a formula
  });

  /**
   * Both scenes used to get a refusal although a closed form EXISTS — checks
   * needed only by the UPPER bound ran before the point value was computed.
   * Hiding an existing anchor is no better than inventing a non-existent one.
   */
  it('линии с РАЗНОЙ нагрузкой при полном пуле — это M/M/c по суммарному потоку', () => {
    const v = poolingBounds(
      [line('L1', 0.4), line('L2', 1.2)],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(v.applicable).toBe(true);
    // superposition of Poisson flows: λ = 0.4 + 1.2 = 1.6 on two servers with μ=1
    expect(v.exactWq!).toBeCloseTo(mmc(1.6, 1, 2).Wq, 12);
    // there is no upper bound (the separate scheme) under unequal load — and that is stated
    expect(v.upperWq).toBe(Number.POSITIVE_INFINITY);
    expect(v.reason).toMatch(/Верхней границы/);
  });

  /**
   * The `!symmetric` branch is reachable only with a heterogeneous crew — there
   * is no point value there and no envelope either. Without this lock the check
   * itself would be dead code (a mutation would pass bit for bit).
   */
  it('разная нагрузка И разные скорости — ни точки, ни рамки', () => {
    const v = poolingBounds(
      [line('L1', 0.4), line('L2', 1.2)],
      [who('U1', { L1: 2, L2: 2 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(v.applicable).toBe(false);
    expect(v.exactWq).toBeNull();
    expect(v.reason).toMatch(/различаются по нагрузке/);
  });

  it('люди не делятся нацело на линии — точка ЕСТЬ, а раздельной схемы нет', () => {
    const v = poolingBounds(
      [line('L1'), line('L2')],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 }), who('U3', { L1: 1, L2: 1 })],
    );
    expect(v.applicable).toBe(true);
    expect(v.exactWq!).toBeCloseTo(mmc(1.6, 1, 3).Wq, 12);   // exactly M/M/3
    expect(v.upperWq).toBe(Number.POSITIVE_INFINITY);
  });

  it('разброс НЕ экспоненциальный — «ТОЧНОГО» M/M/c не бывает (замер выходил за рамку)', () => {
    const v = poolingBounds(
      [{ ...line('L1'), serviceCv: 2 }, { ...line('L2'), serviceCv: 2 }],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(v.applicable).toBe(false);
    expect(v.exactWq).toBeNull();
    expect(v.reason).toMatch(/разброс не экспоненциальный/);
    // and a non-Poisson INPUT rules out the formula just the same
    const v2 = poolingBounds(
      [{ ...line('L1'), arrivalCv: 3 }, { ...line('L2'), arrivalCv: 3 }],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(v2.applicable).toBe(false);
    // Cv=1 given as an explicit number is still a legitimate M/M/c
    expect(poolingBounds(
      [{ ...line('L1'), serviceCv: 1, arrivalCv: 1 }, { ...line('L2'), serviceCv: 1, arrivalCv: 1 }],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    ).exactWq).not.toBeNull();
  });

  /**
   * A hole found by mutation testing: without this lock, removing the check
   * passed bit for bit, and the upper bound would silently be computed from
   * whichever of the person's rates happened to come first.
   */
  it('у человека РАЗНАЯ скорость по линиям — верхняя граница не определена', () => {
    const v = poolingBounds(
      [line('L1'), line('L2')],
      [who('U1', { L1: 2, L2: 1 }), who('U2', { L1: 1, L2: 2 })],
    );
    expect(v.applicable).toBe(false);
    expect(v.exactWq).toBeNull();
    expect(v.reason).toMatch(/различается ПО ЛИНИЯМ/);
    // and when the person has one rate across all lines, there is a verdict
    const ok = poolingBounds(
      [line('L1'), line('L2')],
      [who('U1', { L1: 2, L2: 2 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(ok.applicable).toBe(true);
  });

  it('нестационарный режим — не «большое число», а отказ с объяснением', () => {
    const v = poolingBounds(
      [line('L1', 1.4), line('L2', 1.4)],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(v.applicable).toBe(false);
    expect(v.reason).toMatch(/нестационарно/);
    expect(v.reason).toMatch(/растёт неограниченно/);
  });

  it('разные скорости — точки НЕТ, но рамка есть и она содержательна', () => {
    const v = poolingBounds(
      [line('L1'), line('L2')],
      [who('U1', { L1: 2, L2: 2 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(v.applicable).toBe(true);
    expect(v.exactWq).toBeNull();           // a number must not be invented
    expect(v.reason).toMatch(/точной формулы нет/);
    expect(v.lowerWq).toBeLessThan(v.upperWq);
    expect(Number.isFinite(v.lowerWq)).toBe(true);
    expect(Number.isFinite(v.upperWq)).toBe(true);
  });
});

describe('Ф50-Б3 аналитика пула: негодный вход падает, а не считается', () => {
  it.each([
    ['без линий', [], [who('U1', { L1: 1 })]],
    ['без людей', [line('L1')], []],
  ])('%s', (_name, lines, people) => {
    expect(() => poolingBounds(lines as never, people as never)).toThrow(PoolingError);
  });

  it('λ ≤ 0, время ≤ 0, скорость ≤ 0, навык в никуда, дубликаты — каждое падает', () => {
    expect(() => poolingBounds([line('L1', 0)], [who('U1', { L1: 1 })])).toThrow(/λ=0/);
    expect(() => poolingBounds([line('L1', 1, 0)], [who('U1', { L1: 1 })])).toThrow(/время обслуживания 0/);
    expect(() => poolingBounds([line('L1')], [who('U1', { L1: -1 })])).toThrow(/скорость на «L1» = -1/);
    expect(() => poolingBounds([line('L1')], [who('U1', { L9: 1 })])).toThrow(/неизвестную линию «L9»/);
    expect(() => poolingBounds([line('L1'), line('L1')], [who('U1', { L1: 1 })])).toThrow(/линия «L1» повторяется/);
    expect(() => poolingBounds([line('L1')], [who('U1', { L1: 1 }), who('U1', { L1: 1 })]))
      .toThrow(/человек «U1» повторяется/);
    expect(() => poolingBounds([line('L1')], [who('U1', {})])).toThrow(/нет навыков/);
  });
});
