/**
 * Regression tests for two fixes:
 *  1) A finished item waiting to enter a POOL step was not woken when a person became free at another
 *    step or came on shift (an agent escalates into a step with inputCap 0 → the agent is busy forever; a person
 *    finished work after the end of the shift with a finished item in hand → "not free" in the morning, the step stopped).
 *  2) Lunch cancelled all of a station's overtime — both a lunch coinciding with the end of a shift and someone
 *    else's lunch in the middle of overtime. The rule: lunch does not extend work; the end of a shift and the calendar do.
 * Every test fails on the code before the fixes.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const DAY_SHIFT = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] };

/** A (pool) → K; B (pool, no buffer) — only person h can do it; the bot handles A. With an agent the bot escalates to B, without — an edge A→B. */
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
    // before the fix: the bot got stuck with a finished item — bot.served 31, B.served 3 over 5000 h (~6300 arrivals)
    expect(res(r, 'bot').served).toBeGreaterThan(3000);
    expect(stn(r, 'B').served).toBeGreaterThan(1000);
    // the same work defined by an edge — the same order of magnitude (measured: 5176 versus 4987)
    const edge = simulate(poolNet(false, false), RUN);
    expect(res(r, 'bot').served).toBeGreaterThan(0.8 * res(edge, 'bot').served);
  });

  it('Б-160: человек доработал после конца смены с готовой заявкой в шаг пула — наутро отдаёт её, шаг не встаёт', () => {
    const r = simulate(poolNet(false, true), RUN);
    // before the fix: on day 6 h held a finished item as "not free" forever — 344 departures out of ~6250
    expect(r.departures).toBeGreaterThan(3000);
    expect(stn(r, 'B').served).toBeGreaterThan(500);
  });

  it('Б-160: заявка, отданная наутро, встаёт в общий FIFO с момента блокировки — пришедшие позже её не обгоняют', () => {
    // only person h (shift 9–18): A → B (no buffer) with share 0.25
    const net = poolNet(false, true);
    net.resources = net.resources!.filter((x) => x.id === 'h');
    const r = simulate(net, { ...RUN, telemetry: { bucket: 24, eventLog: true } });
    const log = r.eventLog!;
    const morningB = log.filter((e) => e.node === 'B' && Math.abs((e.arrival % 24) - 9) < 1e-9);
    expect(morningB.length).toBeGreaterThan(5); // the scene really happens (measured: dozens of times)
    for (const b of morningB) {
      const since = log.find((e) => e.node === 'A' && e.id === b.id && e.end <= b.arrival)!.end;
      // before B the person took only what had been waiting earlier than the start of its blocking
      const jumped = log.filter((e) => e.node === 'A' && e.start >= b.arrival && e.start < b.start && e.arrival > since);
      expect(jumped).toEqual([]);
    }
  });

  // shift: 3 people 8–12, 1 person 12–17; "finish the queue"; λ = 2 at 1 h — there is always a queue by 12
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
  /** starts within the window [a, b) of the day and the largest number working simultaneously at the moment of such a start */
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
    expect(w.starts).toBeGreaterThan(0); // before the fix: 0 — lunch cancelled the overtime
    expect(w.maxBusy).toBeLessThanOrEqual(2); // nobody from lunch: only the two whose shift ended are working
  });

  it('Б-2.3/5: чужой обед посреди доработки её не обнуляет — двое продолжают, обедающего нет', () => {
    const w = window(simulate(lunchNet([{ from: 14, to: 15 }]), LRUN), 14, 15);
    expect(w.starts).toBeGreaterThan(0); // before the fix: 0 — the third person's lunch dismissed the two
    expect(w.maxBusy).toBeLessThanOrEqual(2);
  });

  it('Б-2.3/5: смена двоих кончилась, когда они уже на обеде, — домой с обеда, без доработки', () => {
    const net = lunchNet([{ from: 12, to: 13 }]);
    (net.nodes[1] as { staffing: { steps: Array<{ until: number; servers: number }> } }).staffing.steps = [{ until: 8, servers: 0 }, { until: 12.5, servers: 3 }, { until: 17, servers: 1 }, { until: 24, servers: 0 }];
    const r = simulate(net, LRUN);
    expect(window(r, 12, 13).starts).toBe(0);
    const after = window(r, 13, 17);
    expect(after.starts).toBeGreaterThan(0);
    expect(after.maxBusy).toBeLessThanOrEqual(1); // after lunch — only the one whose shift is on; those who left at lunch do no overtime
  });

  it('Б-2.3/5: очередь пуста в конец смены — доработки нет, и пришедшего на обеде не берут', () => {
    // arrivals are rarer than the work: there is never a queue; one arriving at 12–13 waits for the end of lunch
    const net = lunchNet([{ from: 12, to: 13 }]);
    (net.nodes[0] as { interarrival: unknown }).interarrival = { kind: 'deterministic', mean: 2.2 };
    (net.nodes[1] as { service: unknown }).service = { kind: 'deterministic', mean: 0.5 };
    const r = simulate(net, LRUN);
    expect(r.eventLog!.filter((e) => (e.arrival % 24) >= 12 && (e.arrival % 24) < 13).length).toBeGreaterThan(0);
    expect(window(r, 12, 13).starts).toBe(0);
  });

  it('Б-2.3/5: «перерыв», который людей не снимает, ≡ те же ступени руками — путь с перерывами бит-в-бит прежний', () => {
    // breaks 9–10 (3 of 3) and 13–14 (1 of 1) do not change the steps — expandBreaks gives exactly the manual steps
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
    // 3 people all day 8–17, lunch 12–13 for all: no starts during lunch
    const net = lunchNet([{ from: 12, to: 13 }]);
    (net.nodes[1] as { staffing: { steps: Array<{ until: number; servers: number }> } }).staffing.steps = [{ until: 8, servers: 0 }, { until: 17, servers: 3 }, { until: 24, servers: 0 }];
    const r = simulate(net, LRUN);
    expect(window(r, 12, 13).starts).toBe(0);
    expect(window(r, 17, 24).starts).toBeGreaterThan(0); // the end of the shift still extends
  });
});
