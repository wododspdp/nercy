/**
 * Ф50-Б3 — замки на аналитику пула.
 *
 * Главное, что здесь проверяется, — НЕ формула, а честность отказа: там, где
 * закрытой формы нет, модуль обязан сказать это словами и не подсунуть число.
 * Второе по важности — рамка не должна быть пустой: граница «Wq от 0 до ∞»
 * формально верна и бесполезна.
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
    // независимый маршрут к тому же числу: M/M/2 с суммарным потоком 1.6
    expect(v.exactWq!).toBeCloseTo(mmc(1.6, 1, 2).Wq, 12);
    expect(v.reason).toMatch(/ТОЧНОЕ/);
  });

  it('выигрыш объединения назван числом: Wq 4.00 → 1.78, то есть ×0.444', () => {
    const v = poolingBounds(
      [line('L1'), line('L2')],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    );
    // верхняя граница — две независимые M/M/1 при ρ=0.8
    expect(v.upperWq).toBeCloseTo(mm1(0.8, 1).Wq, 12);
    expect(v.boundRatio).toBeCloseTo(mmc(1.6, 1, 2).Wq / mm1(0.8, 1).Wq, 12);
    // числа названы явно: 1.7778 / 4.0 = 0.4444 — «пул экономит больше половины ожидания»
    expect(v.upperWq).toBeCloseTo(4, 10);
    expect(v.lowerWq).toBeCloseTo(1.7778, 4);
    expect(v.boundRatio).toBeCloseTo(0.4444, 4);
    // рамка НЕ вырождена: разница между краями больше чем вдвое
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
    expect(v.reason).toMatch(/замер/); // сказано, чем пользоваться вместо формулы
  });

  /**
   * 🔴 Ревью-Б3 (MEDIUM): обе сцены раньше получали отказ, хотя закрытая форма
   * ЕСТЬ — проверки, нужные только ВЕРХНЕЙ границе, стояли до расчёта точки.
   * Прятать существующий якорь не лучше, чем выдумывать несуществующий.
   */
  it('линии с РАЗНОЙ нагрузкой при полном пуле — это M/M/c по суммарному потоку', () => {
    const v = poolingBounds(
      [line('L1', 0.4), line('L2', 1.2)],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(v.applicable).toBe(true);
    // суперпозиция пуассонов: λ = 0.4 + 1.2 = 1.6 на двух приборах μ=1
    expect(v.exactWq!).toBeCloseTo(mmc(1.6, 1, 2).Wq, 12);
    // верхней границы (раздельная схема) при разной нагрузке нет — и это сказано
    expect(v.upperWq).toBe(Number.POSITIVE_INFINITY);
    expect(v.reason).toMatch(/Верхней границы/);
  });

  /**
   * После починки M4 ветка `!symmetric` достижима только при неоднородном
   * составе — там точки нет, и рамка тоже не строится. Без этого замка сама
   * проверка стала бы мёртвым кодом (мутация проходила бы побитово).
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
    expect(v.exactWq!).toBeCloseTo(mmc(1.6, 1, 3).Wq, 12);   // ровно M/M/3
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
    // и не-пуассоновский ВХОД закрывает формулу так же
    const v2 = poolingBounds(
      [{ ...line('L1'), arrivalCv: 3 }, { ...line('L2'), arrivalCv: 3 }],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    );
    expect(v2.applicable).toBe(false);
    // Cv=1 явным числом — это по-прежнему законный M/M/c
    expect(poolingBounds(
      [{ ...line('L1'), serviceCv: 1, arrivalCv: 1 }, { ...line('L2'), serviceCv: 1, arrivalCv: 1 }],
      [who('U1', { L1: 1, L2: 1 }), who('U2', { L1: 1, L2: 1 })],
    ).exactWq).not.toBeNull();
  });

  /**
   * Дыра, найденная мутационным пруфом: без этого замка снятие проверки
   * проходило побитово, а верхняя граница молча считалась бы по «первой
   * попавшейся» скорости человека.
   */
  it('у человека РАЗНАЯ скорость по линиям — верхняя граница не определена', () => {
    const v = poolingBounds(
      [line('L1'), line('L2')],
      [who('U1', { L1: 2, L2: 1 }), who('U2', { L1: 1, L2: 2 })],
    );
    expect(v.applicable).toBe(false);
    expect(v.exactWq).toBeNull();
    expect(v.reason).toMatch(/различается ПО ЛИНИЯМ/);
    // а когда скорость одна на все линии человека — вердикт есть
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
    expect(v.exactWq).toBeNull();           // выдумывать число нельзя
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
