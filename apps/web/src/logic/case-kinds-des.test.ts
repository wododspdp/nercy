import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from '@ops/core';
import { splitCaseKinds, caseKindClasses, OTHER_KIND } from './case-kinds.js';

const det = (mean: number) => ({ kind: 'deterministic' as const, mean });

describe('В5: виды случаев → классы DES (один приоритет, время «вид × станция»)', () => {
  const split = splitCaseKinds({ обычный: 50, срочный: 20, рецептурный: 10, возврат: 12, претензия: 8 });

  it('каждый вид (и «прочее») — класс с долей = счётчик, приоритет у всех ОДИН', () => {
    const cls = caseKindClasses(split, { срочный: { S: det(2) }, [OTHER_KIND]: { S: det(5) } });
    expect(cls).toEqual([
      { id: 'обычный', share: 50, priority: 0 },
      { id: 'срочный', share: 20, priority: 0, serviceAt: { S: det(2) } },
      { id: 'возврат', share: 12, priority: 0 },
      { id: OTHER_KIND, share: 18, priority: 0, serviceAt: { S: det(5) } },
    ]);
  });

  it('время на вид, слитый в «прочее», — громкий отказ с подсказкой', () => {
    expect(() => caseKindClasses(split, { претензия: { S: det(1) } })).toThrow(/«претензия».*слит в «прочее»/);
    expect(() => caseKindClasses(split, { опечатка: { S: det(1) } })).toThrow(/«опечатка»/);
    expect(() => caseKindClasses(split, {}, Number.NaN)).toThrow(/приоритет/);
  });

  it('запись времени скопирована, а не разделена с вызывающим', () => {
    const t = { срочный: { S: det(2) } };
    const cls = caseKindClasses(split, t);
    t.срочный.S = det(9);
    expect(cls[1]!.serviceAt).toEqual({ S: det(2) });
  });

  it('вид с именем «constructor» без времени — без serviceAt (не функция прототипа)', () => {
    const s = splitCaseKinds({ constructor: 5, а: 5 }, 1);
    const cls = caseKindClasses(s, { а: { S: det(1) } });
    expect(cls.find((c) => c.id === 'constructor')).toEqual({ id: 'constructor', share: 5, priority: 0 });
  });

  it('классы идут в движок: виды с общим приоритетом прогоняются, у каждого вида своё ожидание', () => {
    const two = splitCaseKinds({ а: 60, б: 40 }, 1);
    const net: NetworkCfg = {
      nodes: [
        {
          id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S',
          classes: caseKindClasses(two, { а: { S: det(0.4) }, б: { S: det(1.4) } }),
        },
        { id: 'S', kind: 'station', servers: 1, service: det(100), out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(net, { seed: 3, warmup: 200, horizon: 20000 });
    const st = r.stations[0]!;
    // ρ = 0.6·0.4 + 0.4·1.4 = 0.8 — the station time (100) does not take part
    expect(st.rho).toBeGreaterThan(0.75);
    expect(st.rho).toBeLessThan(0.85);
    // a shared queue: the wait of the kinds is the same on average (FIFO does not distinguish kinds), ±10 %
    const [a, b] = st.byClass!;
    expect(Math.abs(a!.Wq - b!.Wq) / st.Wq).toBeLessThan(0.1);
  });
});

describe('ревью В5: битые записи времени и вид с нулём случаев', () => {
  const split = splitCaseKinds({ обычный: 50, срочный: 20, пустой: 0 });
  it('null, число, массив, пустой объект — громкий отказ, а не молчаливое «время станции»', () => {
    for (const bad of [null, undefined, 5, [det(1)], {}]) {
      expect(() => caseKindClasses(split, { срочный: bad as never })).toThrow(/нужен объект «станция → распределение»/);
    }
  });
  it('время для вида с нулём случаев — отказ с подсказкой', () => {
    expect(() => caseKindClasses(split, { пустой: { S: det(1) } })).toThrow(/ноль случаев/);
  });
});
