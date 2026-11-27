/**
 * Б-165 (ревью П2.7, HIGH) — у шага ИЗ ПУЛА с конечным `inputCap` живая очередь не превышает буфер НИКОГДА.
 *
 * Дыра: ветки «примет после отдачи» — `wouldAcceptAfterAssetRelease` (П2.7, отдаётся кабинет) и
 * `wouldAcceptAfterRelease` (Ф50-Б3, освобождается человек) — клали заявку в очередь цели сверх буфера в
 * расчёте, что освобождённое достанется ей. Глобальный FIFO пула отдавал его более старой заявке соседа W,
 * пришедшая оставалась ждать при `inputCap: 0` (замер ревьюера: до 11 ждущих, B.Lq ≈ 0.55).
 *
 * Свойство меряется по журналу визитов (`telemetry.eventLog`): ждущий = пришёл, но ещё не начат. Сети —
 * ревьюера: (1) с кабинетом, источник со своим прибором; (2) без ресурсов, всё из пула; плюс буфер 1.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const E = (mean: number) => ({ kind: 'exponential' as const, mean });

/** A (свой прибор, кабинет) → B (пул, кабинет, буфер cap); W (пул, кабинет) — свой поток; один человек, один кабинет */
const withRoom = (cap: number): NetworkCfg => ({
  nodes: [
    { id: 'S1', kind: 'source', interarrival: E(1.5), route: 'A' },
    { id: 'S2', kind: 'source', interarrival: E(2), route: 'W' },
    { id: 'A', kind: 'station', servers: 1, needs: ['room'], service: E(0.4), out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', needs: ['room'], inputCap: cap, service: E(0.4), out: [{ to: 'K', prob: 1 }] },
    { id: 'W', kind: 'station', servers: 1, staffedBy: 'pool', needs: ['room'], service: E(0.4), out: [{ to: 'K', prob: 1 }] },
    { id: 'K', kind: 'sink' },
  ],
  resources: [{ id: 'p', skills: { B: 1, W: 1 } }],
  assets: [{ id: 'room', capacity: 1 }],
} as NetworkCfg);

/** A (пул) → B (пул, буфер cap); W (пул) — свой поток; один человек на всё, ресурсов нет (путь Ф50-Б3) */
const poolOnly = (cap: number): NetworkCfg => ({
  nodes: [
    { id: 'S1', kind: 'source', interarrival: E(1.5), route: 'A' },
    { id: 'S2', kind: 'source', interarrival: E(2), route: 'W' },
    { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.4), out: [{ to: 'B', prob: 1 }] },
    { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: cap, service: E(0.4), out: [{ to: 'K', prob: 1 }] },
    { id: 'W', kind: 'station', servers: 1, staffedBy: 'pool', service: E(0.4), out: [{ to: 'K', prob: 1 }] },
    { id: 'K', kind: 'sink' },
  ],
  resources: [{ id: 'p', skills: { A: 1, B: 1, W: 1 } }],
} as NetworkCfg);

/** максимум одновременно ЖДУЩИХ на узле по журналу: +1 в момент прихода, −1 в момент начала */
function maxWaiting(r: RunResult, node: string): number {
  const ev: Array<[number, number]> = [];
  for (const v of r.eventLog!) {
    if (v.node === node && v.start > v.arrival) {
      ev.push([v.arrival, +1]);
      ev.push([v.start, -1]);
    }
  }
  // ничья по времени: сначала начало, потом приход — мгновенная передача очередь не раздувает
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let q = 0;
  let mx = 0;
  for (const [, d] of ev) {
    q += d;
    if (q > mx) mx = q;
  }
  return mx;
}

const run = (net: NetworkCfg, seed: number): RunResult => simulate(net, {
  seed, warmup: 0, horizon: 3000, telemetry: { bucket: 100, eventLog: true },
});

describe('Б-165: живая очередь шага из пула ≤ inputCap', () => {
  for (const [name, make] of [['с кабинетом (П2.7)', withRoom], ['без ресурсов (Ф50-Б3)', poolOnly]] as const) {
    for (const cap of [0, 1]) {
      it(`${name}, inputCap ${cap}: на сидах 1/2/3/7 не больше ${cap} ждущих, сеть течёт`, () => {
        for (const seed of [1, 2, 3, 7]) {
          const r = run(make(cap), seed);
          expect(maxWaiting(r, 'B'), `seed ${seed}`).toBeLessThanOrEqual(cap);
          const B = r.stations.find((s) => s.id === 'B')!;
          if (cap === 0) expect(B.Lq, `seed ${seed}: B.Lq при буфере 0`).toBe(0);
          // не вернулся тупик, который чинила П2.7 (там было 0 уходов): поток через систему ≈ приходам
          const arrivals = 3000 / 1.5 + 3000 / 2;
          expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.85 * arrivals);
          expect(B.served, `seed ${seed}`).toBeGreaterThan(0.85 * (3000 / 1.5));
        }
      });
    }
  }
});
