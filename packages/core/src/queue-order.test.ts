/**
 * Фаза 8: порядок очереди «старое — первым» (`order: 'oldest'`).
 *
 * DoD: «срочное → документы → старое» — порядок обслуживания совпадает с РУЧНОЙ
 * трассой. Сеть полностью детерминирована: источники с постоянным интервалом,
 * дорога с постоянным временем, шаг с постоянным обслуживанием и одним прибором.
 * Ручная трасса — независимый расчёт очереди здесь же (без движка); сверяется
 * время в системе каждой ушедшей заявки в порядке ухода.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from './sim.js';

interface Arr { born: number; at: number; prio: number }

/** Ручная трасса одного прибора: берём самого важного класса, внутри — по правилу. */
function handTrace(arrivals: Arr[], service: number, rule: 'fifo' | 'oldest', horizon: number): number[] {
  const q: Arr[] = [];
  const pending = [...arrivals].sort((a, b) => a.at - b.at || a.born - b.born);
  let t = 0;
  let busyUntil = 0;
  const leads: number[] = [];
  let i = 0;
  while (true) {
    // все приходы до освобождения прибора — в очередь
    const free = Math.max(t, busyUntil);
    while (i < pending.length && pending[i]!.at <= free) q.push(pending[i++]!);
    if (q.length === 0) {
      if (i >= pending.length) break;
      t = pending[i]!.at;
      continue;
    }
    q.sort((a, b) => a.prio - b.prio || (rule === 'oldest' ? a.born - b.born : a.at - b.at));
    const e = q.shift()!;
    const start = Math.max(free, e.at);
    const end = start + service;
    if (end > horizon) break;
    leads.push(end - e.born);
    busyUntil = end;
    t = end;
  }
  return leads;
}

/**
 * A: каждые 2 ед., идёт через дорогу 7 (приходит «старым»); B: каждые 2 ед.,
 * прямо на шаг M. Обслуживание 3 — очередь копится, порядок решает правило.
 */
function net(order: 'fifo' | 'oldest' | undefined, classes: boolean): NetworkCfg {
  const cls = (id: string, priority: number) => (classes ? { classes: [{ id, share: 1, priority }] } : {});
  return {
    nodes: [
      { id: 'A', kind: 'source', interarrival: { kind: 'deterministic', mean: 2 }, route: 'T', ...cls('документы', 1) },
      { id: 'B', kind: 'source', interarrival: { kind: 'deterministic', mean: 2 }, route: 'M', ...cls('обычное', 2) },
      { id: 'T', kind: 'transit', time: { kind: 'deterministic', mean: 7 }, out: [{ to: 'M', prob: 1 }] },
      {
        id: 'M', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 3 },
        out: [{ to: 'SINK', prob: 1 }], ...(order !== undefined ? { order } : {}),
      },
      { id: 'SINK', kind: 'sink' },
    ],
  } as NetworkCfg;
}

function arrivals(horizon: number, classes: boolean): Arr[] {
  const out: Arr[] = [];
  for (let k = 1; 2 * k <= horizon; k++) {
    out.push({ born: 2 * k, at: 2 * k + 7, prio: classes ? 1 : 0 });
    out.push({ born: 2 * k, at: 2 * k, prio: classes ? 2 : 0 });
  }
  return out;
}

const H = 90;
const run = (n: NetworkCfg): number[] => simulate(n, { seed: 1, warmup: 0, horizon: H }).leadTimes;

describe('Ф8: порядок очереди «старое — первым»', () => {
  it('без поля и fifo — как ручная FIFO-трасса; oldest — как ручная трасса «по возрасту»', () => {
    const fifo = handTrace(arrivals(H, false), 3, 'fifo', H);
    const oldest = handTrace(arrivals(H, false), 3, 'oldest', H);
    expect(fifo).not.toEqual(oldest); // сцена различает правила
    expect(run(net(undefined, false))).toEqual(fifo);
    expect(run(net('fifo', false))).toEqual(fifo);
    expect(run(net('oldest', false))).toEqual(oldest);
  });

  it('«срочное → документы → старое»: класс важнее возраста, внутри класса — по возрасту', () => {
    // срочное — каждые 6 прямо; документы — каждые 2 через дорогу 7; обычное — каждые 2 прямо
    // И каждые 4 через дорогу 9 (внутри класса «обычное» приход ≠ возраст — правило различимо)
    const n4 = (order: 'fifo' | 'oldest'): NetworkCfg => ({
      nodes: [
        { id: 'U', kind: 'source', interarrival: { kind: 'deterministic', mean: 6 }, route: 'M', classes: [{ id: 'срочное', share: 1, priority: 0 }] },
        { id: 'D', kind: 'source', interarrival: { kind: 'deterministic', mean: 2 }, route: 'T7', classes: [{ id: 'документы', share: 1, priority: 1 }] },
        { id: 'B', kind: 'source', interarrival: { kind: 'deterministic', mean: 2 }, route: 'M', classes: [{ id: 'обычное', share: 1, priority: 2 }] },
        { id: 'C', kind: 'source', interarrival: { kind: 'deterministic', mean: 4 }, route: 'T9', classes: [{ id: 'обычное', share: 1, priority: 2 }] },
        { id: 'T7', kind: 'transit', time: { kind: 'deterministic', mean: 7 }, out: [{ to: 'M', prob: 1 }] },
        { id: 'T9', kind: 'transit', time: { kind: 'deterministic', mean: 9 }, out: [{ to: 'M', prob: 1 }] },
        { id: 'M', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 1.1 }, out: [{ to: 'SINK', prob: 1 }], order },
        { id: 'SINK', kind: 'sink' },
      ],
    } as NetworkCfg);
    const arr: Arr[] = [];
    for (let k = 1; 6 * k <= H; k++) arr.push({ born: 6 * k, at: 6 * k, prio: 0 });
    for (let k = 1; 2 * k <= H; k++) arr.push({ born: 2 * k, at: 2 * k + 7, prio: 1 }, { born: 2 * k, at: 2 * k, prio: 2 });
    for (let k = 1; 4 * k <= H; k++) arr.push({ born: 4 * k, at: 4 * k + 9, prio: 2 });
    const handOld = handTrace(arr, 1.1, 'oldest', H);
    const handFifo = handTrace(arr, 1.1, 'fifo', H);
    expect(handOld).not.toEqual(handFifo); // внутри класса правило различимо
    expect(run(n4('oldest'))).toEqual(handOld);
    expect(run(n4('fifo'))).toEqual(handFifo);
  });

  it('мусор в порядке — громко', () => {
    const bad = net(undefined, false);
    (bad.nodes[3] as { order?: string }).order = 'lifo';
    expect(() => simulate(bad, { seed: 1, warmup: 0, horizon: 10 })).toThrow(/порядок очереди/);
  });
});
