/**
 * FAILURES and PLANNED MAINTENANCE of a shared asset. Verified against known answers.
 *
 * The choice, stated explicitly: work interrupted by a failure FREEZES and is COMPLETED after the repair from where
 * it stopped (preemptive-resume); the item keeps the performer and the place. The failure clock is calendar time
 * (an idle asset fails too). Planned maintenance takes no new work and finishes work in progress.
 *
 *  - availability A = MTBF/(MTBF+MTTR): measured ≈ 0.9 at MTBF 9, MTTR 1;
 *  - ρ_eff = ρ/A: on M/M/1 with failures the share of the busy server ≈ 0.6/0.9 (±3%);
 *  - time in system — against the EXACT numerical solution of the Markov chain (n, up/down) (±4%): this catches
 *    both "work is lost on failure" (repeat) and "a failure does not stop the work";
 *  - deterministic schedule: work 4, failure at 3, repair 1 → ends at 6 (not at 5 and not at 8);
 *  - maintenance window [5, 10) over a cycle of 10: starts only outside the window; work started before the window
 *    is finished inside it;
 *  - without failures and windows — the run is bit-for-bit the same as with plain shared assets (the fields draw
 *    no RNG and produce no events).
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });
const DET = (mean: number) => ({ kind: 'deterministic' as const, mean });

const mm1 = (lam: number, failure?: { up: number; down: number }): NetworkCfg => ({
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / lam), route: 'S' },
    { id: 'S', kind: 'station', servers: 1, service: EXP(1), needs: ['m'], out: [{ to: 'OUT', prob: 1 }] },
    { id: 'OUT', kind: 'sink' },
  ],
  assets: [{ id: 'm', capacity: 1, ...(failure ? { failure: { up: EXP(failure.up), down: EXP(failure.down) } } : {}) }],
} as NetworkCfg);

/**
 * Exact answer: M/M/1 in an environment "up (failures ξ) / down (repair η)"; work freezes on failure.
 * States (n, s); the equilibrium is found by the power method on the uniformized chain for n ≤ N. Returns L.
 */
function exactL(lam: number, mu: number, xi: number, eta: number, N = 250): number {
  const L = lam + mu + xi + eta;
  let p = new Float64Array(2 * (N + 1));
  p[0] = 1;
  for (let it = 0; it < 200_000; it++) {
    const q = new Float64Array(p.length);
    for (let n = 0; n <= N; n++) {
      const up = p[2 * n]!;
      const dn = p[2 * n + 1]!;
      // up
      let stay = up;
      if (n < N) { q[2 * (n + 1)]! += up * lam / L; stay -= up * lam / L; }
      if (n > 0) { q[2 * (n - 1)]! += up * mu / L; stay -= up * mu / L; }
      q[2 * n + 1]! += up * xi / L; stay -= up * xi / L;
      q[2 * n]! += stay;
      // down
      let stayD = dn;
      if (n < N) { q[2 * (n + 1) + 1]! += dn * lam / L; stayD -= dn * lam / L; }
      q[2 * n]! += dn * eta / L; stayD -= dn * eta / L;
      q[2 * n + 1]! += stayD;
    }
    let diff = 0;
    for (let i = 0; i < q.length; i++) diff += Math.abs(q[i]! - p[i]!);
    p = q;
    if (diff < 1e-13) break;
  }
  let Ln = 0;
  for (let n = 0; n <= N; n++) Ln += n * (p[2 * n]! + p[2 * n + 1]!);
  return Ln;
}

describe('П2.6: поломки — известный ответ', () => {
  const RUN = { seed: 21, warmup: 5_000, horizon: 605_000 };
  const lam = 0.6;
  let r: RunResult;
  it('A = MTBF/(MTBF+MTTR) ≈ 0,9; ρ_eff = ρ/A ≈ 0,667 (±3%)', () => {
    r = simulate(mm1(lam, { up: 9, down: 1 }), RUN);
    const a = r.assets![0]!;
    expect(a.availability!).toBeGreaterThan(0.89);
    expect(a.availability!).toBeLessThan(0.91);
    expect(a.failures!).toBeGreaterThan(50_000);
    const rhoEff = r.stations[0]!.rho;
    expect(Math.abs(rhoEff - lam / 0.9) / (lam / 0.9), `ρ_eff ${rhoEff.toFixed(4)}`).toBeLessThan(0.03);
    // the place is occupied exactly when the server holds work (including frozen work)
    expect(a.usedMean).toBeCloseTo(rhoEff, 10);
    expect(a.availableMean).toBeCloseTo(a.availability!, 10);
  });

  it('время в системе = L/λ точной цепи (±4%), и оно больше, чем у исправного M/M/1', () => {
    const W = exactL(lam, 1, 1 / 9, 1) / lam;
    expect(Math.abs(r.leadMean - W) / W, `W DES ${r.leadMean.toFixed(3)} против ${W.toFixed(3)}`).toBeLessThan(0.04);
    expect(W).toBeGreaterThan(1 / (1 - lam) * 1.2);
  });

  it('без поломок — прогон 2.5 бит-в-бит (поле не тянет ГСЧ и не даёт событий)', () => {
    const a = simulate(mm1(lam), { seed: 3, warmup: 100, horizon: 20_000 });
    const b = simulate({ ...mm1(lam), assets: [{ id: 'm', capacity: 1 }] }, { seed: 3, warmup: 100, horizon: 20_000 });
    expect(a).toEqual(b);
    expect(a.assets![0]!.availability).toBeUndefined();
  });

  it('пока ресурс сломан, свободный исполнитель ждёт ресурс — причина «ресурс»', () => {
    const net = mm1(lam, { up: 9, down: 1 });
    (net.nodes[1] as { servers: number }).servers = 3; // people to spare — they wait only for the machine
    const w = simulate(net, { seed: 4, warmup: 1_000, horizon: 101_000, telemetry: { bucket: 1_000, waitCause: true } });
    expect(w.stations[0]!.waitCause!.asset!).toBeGreaterThan(0.99);
  });
});

describe('П2.6: дозавершение после ремонта — детерминированный расклад', () => {
  it('работа 4, поломка в 3, ремонт 1: конец в 6; следующая — 6 → поломка 7, ремонт до 8 → конец 11', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: DET(1), route: 'S', limit: 2 },
        { id: 'S', kind: 'station', servers: 1, service: DET(4), needs: ['m'], out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
      assets: [{ id: 'm', capacity: 1, failure: { up: DET(3), down: DET(1) } }],
    } as NetworkCfg;
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 50, telemetry: { bucket: 10, eventLog: true } });
    expect(r.eventLog!.map((e) => [e.start, e.end])).toEqual([[1, 6], [6, 11]]);
    expect(r.assets![0]!.failures).toBe(12); // failures at 3, 7, 11, … 47 — cycle of 4 (3 up + 1 repair); 51 is beyond the horizon
  });
});

describe('П2.6: две поломки набора внахлёст', () => {
  it('работа продолжается, только когда починены ОБА ресурса: 1,5 с 1 → замерла в 2 → ремонты в 5 и 6 → конец 6,5', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: DET(1), route: 'S', limit: 1 },
        { id: 'S', kind: 'station', servers: 1, service: DET(1.5), needs: ['m1', 'm2'], out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
      assets: [
        { id: 'm1', capacity: 1, failure: { up: DET(2), down: DET(3) } }, // fails at 2, up from 5
        { id: 'm2', capacity: 1, failure: { up: DET(3), down: DET(3) } }, // fails at 3, up from 6
      ],
    } as NetworkCfg;
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 20, telemetry: { bucket: 10, eventLog: true } });
    expect(r.eventLog!.map((e) => [e.start, e.end])).toEqual([[1, 6.5]]);
  });
});

describe('П2.6: плановое обслуживание', () => {
  it('окно [5, 10) по циклу 10: в окне не начинают, начатое до окна доделывают', () => {
    const net: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: DET(1), route: 'S', limit: 8 },
        { id: 'S', kind: 'station', servers: 1, service: DET(3), needs: ['room'], out: [{ to: 'OUT', prob: 1 }] },
        { id: 'OUT', kind: 'sink' },
      ],
      assets: [{ id: 'room', capacity: 1, maintenance: { period: 10, windows: [[5, 10]] } }],
    } as NetworkCfg;
    const r = simulate(net, { seed: 1, warmup: 0, horizon: 100, telemetry: { bucket: 10, eventLog: true } });
    expect(r.eventLog!.map((e) => e.start)).toEqual([1, 4, 10, 13, 20, 23, 30, 33]);
    expect(r.eventLog![1]!.end).toBe(7); // started at 4 — finished inside the window
    expect(r.assets![0]!.maintenanceShare).toBeCloseTo(0.5, 12);
    expect(r.assets![0]!.availableMean).toBeCloseTo(0.5, 12);
    // a window across the end of the cycle [8, 2): closed 8–10 and 0–2 — the first item (arrival at 1) starts only at 2
    (net.assets![0]!.maintenance!.windows) = [[8, 2]];
    const w = simulate(net, { seed: 1, warmup: 0, horizon: 100, telemetry: { bucket: 10, eventLog: true } });
    expect(w.eventLog!.map((e) => e.start)).toEqual([2, 5, 12, 15, 22, 25, 32, 35]);
    expect(w.assets![0]!.maintenanceShare).toBeCloseTo(0.4, 12);
  });
});

describe('П2.6: проверка конфигурации', () => {
  const run = (patch: Record<string, unknown>) => () => simulate(
    { ...mm1(0.5), assets: [{ id: 'm', capacity: 1, ...patch }] } as NetworkCfg, { seed: 1, warmup: 0, horizon: 10 },
  );
  it('битое распределение поломок и окна обслуживания — громко', () => {
    expect(run({ failure: { up: EXP(0), down: EXP(1) } })).toThrow(/поломки/);
    expect(run({ failure: { up: EXP(5) } })).toThrow(/поломки/);
    expect(run({ maintenance: { period: 10, windows: [[5, 12]] } })).toThrow(/окно обслуживания/);
    expect(run({ maintenance: { period: 10, windows: [[5, 5]] } })).toThrow(/окно обслуживания/);
    expect(run({ maintenance: { period: 0, windows: [[1, 2]] } })).toThrow(/обслуживание/);
  });
});
