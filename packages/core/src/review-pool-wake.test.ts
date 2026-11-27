/**
 * Ревью 22.11.2026 (после 3fb3d46) — замки на две находки:
 *  Б-160 (HIGH): готовая заявка, ждущая входа в шаг ПУЛА, не будилась, когда человек освобождался на другом
 *    шаге или выходил в смену (агент эскалирует в шаг с inputCap 0 → агент навсегда занят; человек доработал
 *    после конца смены с готовой заявкой в руках → наутро «не свободен», шаг встал).
 *  Б-2.3/5 (MEDIUM): обед гасил всю доработку станции — и совпавший с концом смены, и чужой обед посреди
 *    доработки. Правило владельца: обед не продлевает работу, конец смены и календарь — продлевают.
 * Каждый тест краснеет на 3fb3d46 (репро ревьюера).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const DAY_SHIFT = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] };

/** A (пул) → K; B (пул, без буфера) — только у человека h; бот ведёт A. С агентом бот эскалирует в B, без — ребро A→B. */
const poolNet = (agent: boolean, shift: boolean): NetworkCfg => ({
  nodes: [
    { id: 'S', kind: 'source', interarrival: EXP(0.8), route: 'A' },
    { id: 'A', kind: 'station', servers: 1, staffedBy: 'pool', service: EXP(0.3), out: agent ? [{ to: 'K', prob: 1 }] : [{ to: 'B', prob: 0.25 }, { to: 'K', prob: 0.75 }] },
    { id: 'B', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: 0, service: EXP(0.5), out: [{ to: 'K', prob: 1 }] },
    { id: 'K', kind: 'sink' },
  ],
  resources: [
    { id: 'bot', skills: { A: 2 }, ...(agent ? { agent: { escalateShare: 0.25, escalateTo: 'B' } } : {}) },
    { id: 'h', skills: { A: 1, B: 1 }, ...(shift ? { staffing: DAY_SHIFT } : {}) },
  ],
} as NetworkCfg);
const RUN = { seed: 5, warmup: 0, horizon: 5000 };
const res = (r: RunResult, id: string) => r.resources!.find((x) => x.id === id)!;
const stn = (r: RunResult, id: string) => r.stations.find((x) => x.id === id)!;

describe('ревью 22.11: пробуждение пула (Б-160) и обед при доработке (Б-2.3/5)', () => {
  it('Б-160: агент эскалирует в шаг пула без буфера — человек освободился на другом шаге и впускает заявку', () => {
    const r = simulate(poolNet(true, false), RUN);
    // до починки: бот застревал с готовой заявкой — bot.served 31, B.served 3 за 5000 ч (приходов ~6300)
    expect(res(r, 'bot').served).toBeGreaterThan(3000);
    expect(stn(r, 'B').served).toBeGreaterThan(1000);
    // та же работа, заданная ребром, — порядок величин тот же (замер: 5176 против 4987)
    const edge = simulate(poolNet(false, false), RUN);
    expect(res(r, 'bot').served).toBeGreaterThan(0.8 * res(edge, 'bot').served);
  });

  it('Б-160: человек доработал после конца смены с готовой заявкой в шаг пула — наутро отдаёт её, шаг не встаёт', () => {
    const r = simulate(poolNet(false, true), RUN);
    // до починки: на 6-е сутки h держал готовую заявку «не свободным» навсегда — 344 ушедших из ~6250
    expect(r.departures).toBeGreaterThan(3000);
    expect(stn(r, 'B').served).toBeGreaterThan(500);
  });

  it('Б-160: заявка, отданная наутро, встаёт в общий FIFO с момента блокировки — пришедшие позже её не обгоняют', () => {
    // только человек h (смена 9–18): A → B (без буфера) с долей 0,25
    const net = poolNet(false, true);
    net.resources = net.resources!.filter((x) => x.id === 'h');
    const r = simulate(net, { ...RUN, telemetry: { bucket: 24, eventLog: true } });
    const log = r.eventLog!;
    const morningB = log.filter((e) => e.node === 'B' && Math.abs((e.arrival % 24) - 9) < 1e-9);
    expect(morningB.length).toBeGreaterThan(5); // сцена реально случается (замер: десятки раз)
    for (const b of morningB) {
      const since = log.find((e) => e.node === 'A' && e.id === b.id && e.end <= b.arrival)!.end;
      // до B человек брал только то, что ждало раньше начала её блокировки
      const jumped = log.filter((e) => e.node === 'A' && e.start >= b.arrival && e.start < b.start && e.arrival > since);
      expect(jumped).toEqual([]);
    }
  });

  // смена: 3 человека 8–12, 1 человек 12–17; «доработать очередь»; λ = 2 при 1 ч — очередь к 12 есть всегда
  const lunchNet = (breaks: Array<{ from: number; to: number; servers?: number }>): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: EXP(0.5), route: 'A' },
      {
        id: 'A', kind: 'station', servers: 3, finishQueue: true, service: EXP(1),
        staffing: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 12, servers: 3 }, { until: 17, servers: 1 }, { until: 24, servers: 0 }], breaks },
        out: [{ to: 'K', prob: 1 }],
      },
      { id: 'K', kind: 'sink' },
    ],
  } as NetworkCfg);
  const LRUN = { seed: 1, warmup: 0, horizon: 24 * 30, telemetry: { bucket: 24, eventLog: true } };
  /** старты в окне [a, b) суток и наибольшее число одновременно работающих в момент такого старта */
  const window = (r: RunResult, a: number, b: number): { starts: number; maxBusy: number } => {
    const log = r.eventLog!.filter((e) => e.node === 'A');
    const inWin = log.filter((e) => (e.start % 24) >= a && (e.start % 24) < b);
    let maxBusy = 0;
    for (const s of inWin) {
      const busy = log.filter((e) => e.start <= s.start && s.start < e.end).length;
      if (busy > maxBusy) maxBusy = busy;
    }
    return { starts: inWin.length, maxBusy };
  };

  it('Б-2.3/5: обед совпал с концом смены двоих — двое дорабатывают, третий обедает', () => {
    const w = window(simulate(lunchNet([{ from: 12, to: 13 }]), LRUN), 12, 13);
    expect(w.starts).toBeGreaterThan(0); // до починки: 0 — доработку погасил обед
    expect(w.maxBusy).toBeLessThanOrEqual(2); // на обеде никого: работают только двое ушедших по смене
  });

  it('Б-2.3/5: чужой обед посреди доработки её не обнуляет — двое продолжают, обедающего нет', () => {
    const w = window(simulate(lunchNet([{ from: 14, to: 15 }]), LRUN), 14, 15);
    expect(w.starts).toBeGreaterThan(0); // до починки: 0 — обед третьего распустил двоих
    expect(w.maxBusy).toBeLessThanOrEqual(2);
  });

  it('Б-2.3/5: смена двоих кончилась, когда они уже на обеде, — домой с обеда, без доработки', () => {
    const net = lunchNet([{ from: 12, to: 13 }]);
    (net.nodes[1] as { staffing: { steps: Array<{ until: number; servers: number }> } }).staffing.steps = [{ until: 8, servers: 0 }, { until: 12.5, servers: 3 }, { until: 17, servers: 1 }, { until: 24, servers: 0 }];
    const r = simulate(net, LRUN);
    expect(window(r, 12, 13).starts).toBe(0);
    const after = window(r, 13, 17);
    expect(after.starts).toBeGreaterThan(0);
    expect(after.maxBusy).toBeLessThanOrEqual(1); // после обеда — только тот, чья смена идёт; ушедшие с обеда не дорабатывают
  });

  it('Б-2.3/5: очередь пуста в конец смены — доработки нет, и пришедшего на обеде не берут', () => {
    // приходы реже работы: очереди нет никогда; пришедший в 12–13 ждёт конца обеда
    const net = lunchNet([{ from: 12, to: 13 }]);
    (net.nodes[0] as { interarrival: unknown }).interarrival = { kind: 'deterministic', mean: 2.2 };
    (net.nodes[1] as { service: unknown }).service = { kind: 'deterministic', mean: 0.5 };
    const r = simulate(net, LRUN);
    expect(r.eventLog!.filter((e) => (e.arrival % 24) >= 12 && (e.arrival % 24) < 13).length).toBeGreaterThan(0);
    expect(window(r, 12, 13).starts).toBe(0);
  });

  it('Б-2.3/5: «перерыв», который людей не снимает, ≡ те же ступени руками — путь с перерывами бит-в-бит прежний', () => {
    // перерывы 9–10 (3 из 3) и 13–14 (1 из 1) ступеней не меняют — expandBreaks даёт ровно ручные ступени
    const manual = [{ until: 8, servers: 0 }, { until: 9, servers: 3 }, { until: 10, servers: 3 }, { until: 12, servers: 3 }, { until: 13, servers: 1 }, { until: 14, servers: 1 }, { until: 17, servers: 1 }, { until: 24, servers: 0 }];
    for (const ia of [0.5, 1, 2]) for (const seed of [1, 3]) {
      const withBreaks = lunchNet([{ from: 9, to: 10, servers: 3 }, { from: 13, to: 14, servers: 1 }]);
      const byHand = lunchNet([]);
      (byHand.nodes[1] as { staffing: { steps: unknown } }).staffing.steps = manual;
      for (const n of [withBreaks, byHand]) (n.nodes[0] as { interarrival: unknown }).interarrival = EXP(ia);
      const run = { seed, warmup: 0, horizon: 24 * 20 };
      expect(simulate(withBreaks, run)).toEqual(simulate(byHand, run));
    }
  });

  it('Б-2.3/5: только обед (без конца смены) — доработки нет, как в замке review-p2', () => {
    // 3 человека весь день 8–17, обед 12–13 у всех: на обеде стартов нет
    const net = lunchNet([{ from: 12, to: 13 }]);
    (net.nodes[1] as { staffing: { steps: Array<{ until: number; servers: number }> } }).staffing.steps = [{ until: 8, servers: 0 }, { until: 17, servers: 3 }, { until: 24, servers: 0 }];
    const r = simulate(net, LRUN);
    expect(window(r, 12, 13).starts).toBe(0);
    expect(window(r, 17, 24).starts).toBeGreaterThan(0); // конец смены по-прежнему продлевает
  });
});
