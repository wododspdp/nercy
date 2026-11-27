/**
 * LOCKS: measurement numbers → GPI node metrics.
 *
 * What is checked is not "the function returned something" but exactly the places where such a translation
 * lies plausibly:
 *  • calibration sets the SCALE — without it the numbers must not be released at all;
 *  • "empty" ≠ "zero": in GPI zero means "no losses"/"no manual labour";
 *  • node time = waiting + service, not service alone;
 *  • volume is counted by the REAL output, not by "taken into service";
 *  • provenance names the PHYSICS: editing a description does not move it.
 */
import { describe, it, expect } from 'vitest';
import { simulate, hashNetwork, ENGINE_VERSION, type RunResult } from '@ops/core';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { setBusinessInfo } from './business-info.js';
import {
  buildGpiMetrics, calibrationError, unitsPerMonth, nodeThroughput, provenanceLine, metricsBlockReason, roundForGpi, parseCalibrationField,
  GPI_HOURS_PER_MONTH_HINT, type GpiCalibration,
} from './gpi-metrics.js';
import { buildGpiPatch, gpiExportWarnings, mergeGpiBuilds, mergeSummary } from './export-gpi.js';
import type { RunExportMeta } from './export-run.js';

const SEED = 42;
const WARMUP = 1000;
const HORIZON = 8000;
const BUCKET = HORIZON / 100;

const CAL: GpiCalibration = { minutesPerUnit: 6, hoursPerMonth: GPI_HOURS_PER_MONTH_HINT };

const META: RunExportMeta = {
  seed: SEED, replications: 3, warmup: WARMUP, horizon: HORIZON, telemetryBucket: BUCKET, source: 'sandbox',
};

/** Two steps and a return loop: the same scene the GPI export locks use. */
const net = (): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'QC', prob: 1 }] },
    { id: 'QC', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] },
  ],
});

function runReps(n: SandboxNet, R = 3, telemetry = true): RunResult[] {
  const cfg = toNetworkCfg(n);
  const out: RunResult[] = [];
  for (let r = 0; r < R; r++) {
    out.push(simulate(cfg, {
      seed: SEED, replication: r, warmup: WARMUP, horizon: HORIZON,
      ...(telemetry ? { telemetry: { bucket: BUCKET } } : {}),
    }));
  }
  return out;
}

describe('калибровка — обязательна, а не «по умолчанию»', () => {
  it('🔴 без положительных чисел метрики НЕ собираются: масштаб выдумывать нельзя', () => {
    const reps = runReps(net());
    for (const bad of [{ minutesPerUnit: 0, hoursPerMonth: 168 }, { minutesPerUnit: -1, hoursPerMonth: 168 },
      { minutesPerUnit: NaN, hoursPerMonth: 168 }, { minutesPerUnit: 6, hoursPerMonth: 0 }]) {
      expect(calibrationError(bad)).not.toBeNull();
      expect(() => buildGpiMetrics({ net: net(), reps, meta: META, cal: bad, slot: 'current' }))
        .toThrow(/калибровка/);
    }
    expect(calibrationError(CAL)).toBeNull();
    /*
     * A MUTATION SURVIVED: "`<= 0` → `< 0`" passed green because zero was caught by
     * the NEIGHBOURING guard (infinite units per month) — with a different reason on screen.
     * A person with a zero in the field would read a complaint about calibration as a whole instead of
     * a complaint about their field. A lock on the TEXT, not on "anything non-null".
     */
    expect(calibrationError({ minutesPerUnit: 0, hoursPerMonth: 168 })).toContain('минут в единице модели');
    expect(calibrationError({ minutesPerUnit: 6, hoursPerMonth: 0 })).toContain('часов в месяце');
  });

  it('метрики без прогона — отказ, а не пустая таблица', () => {
    expect(() => buildGpiMetrics({ net: net(), reps: [], meta: META, cal: CAL, slot: 'current' }))
      .toThrow(/без прогона/);
  });

  /**
   * A LOCK ON THE SCALE ITSELF. If calibration gets "lost" somewhere (e.g.
   * multiplying by 1 instead of `minutesPerUnit`), all numbers stay plausible
   * — exactly the class of defect guarded here. So a PROPORTION is checked: a minute twice
   * as long — twice as many minutes per operation, and HALF as many model
   * units per month, i.e. the volume halves for an unchanged run.
   */
  it('🔴 масштаб действует: ×2 минуты в единице → время ×2, объём ÷2', () => {
    const reps = runReps(net());
    const a = buildGpiMetrics({ net: net(), reps, meta: META, cal: { minutesPerUnit: 6, hoursPerMonth: 168 }, slot: 'current' });
    const b = buildGpiMetrics({ net: net(), reps, meta: META, cal: { minutesPerUnit: 12, hoursPerMonth: 168 }, slot: 'current' });
    expect(b.byNode['S1']!.time! / a.byNode['S1']!.time!).toBeCloseTo(2, 3);
    expect(b.byNode['S1']!.volume! / a.byNode['S1']!.volume!).toBeCloseTo(0.5, 3);
    // hours per month move ONLY "/month", not the operation time
    const c = buildGpiMetrics({ net: net(), reps, meta: META, cal: { minutesPerUnit: 6, hoursPerMonth: 336 }, slot: 'current' });
    expect(c.byNode['S1']!.time).toBeCloseTo(a.byNode['S1']!.time!, 6);
    expect(c.byNode['S1']!.volume! / a.byNode['S1']!.volume!).toBeCloseTo(2, 3);
    expect(unitsPerMonth(CAL)).toBeCloseTo((168 * 60) / 6, 9);
  });
});

describe('числа уезжают округлёнными до значащих цифр', () => {
  /**
   * FOUND BY A LIVE ROUND TRIP: the GPI card prints the number as is, and the map
   * showed "14.78536228110174 min / operation". Beyond the first significant digits there is
   * only replication spread, and a "down to the femtominute" look lies about measurement precision.
   */
  it('в файл уходит 4 значащих, а не 17 знаков', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' });
    for (const v of Object.values(m.byNode)) {
      for (const x of [v.time, v.volume, v.lossPct, v.manualHours]) {
        if (x === null) continue;
        expect(String(x).replace('-', '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '').length).toBeLessThanOrEqual(4);
      }
    }
    expect(roundForGpi(14.78536228110174)).toBe(14.79);
    expect(roundForGpi(1045.104)).toBe(1045);
    expect(roundForGpi(0.00123456)).toBe(0.001235);
    expect(roundForGpi(0)).toBe(0);
  });
});

describe('время узла — из ЗАМЕРА, а не из настройки модели', () => {
  /**
   * AN ANTI-CIRCULAR RECONCILIATION. Time is computed by Little's law over the telemetry series
   * (L/λ). We check it by a SECOND, independent route — `Wq + τ` from the engine
   * aggregates. On a simple scene (one class, own servers, no blocking) the two
   * routes must agree: they measure the same thing in different ways.
   */
  it('на простой сцене Литтл сходится с Wq+τ (два независимых маршрута)', () => {
    const reps = runReps(net());
    const m = buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' });
    const wq = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'S1')!.Wq, 0) / reps.length;
    const viaConfig = (wq + 1) * CAL.minutesPerUnit;
    expect(m.byNode['S1']!.time!).toBeGreaterThan(viaConfig * 0.95);
    expect(m.byNode['S1']!.time!).toBeLessThan(viaConfig * 1.05);
    // the scene is not degenerate: waiting is comparable with service, otherwise the lock is blind
    expect(wq).toBeGreaterThan(0.5);
  });

  /**
   * FOUND BY TWO INDEPENDENT REVIEWS. The previous formula took service FROM
   * the station CONFIG. With a class mix (τ 0.1 and 10 in halves) the configured
   * one unit is irrelevant: the actual service is five times larger,
   * and the map received a number half made of an input parameter.
   */
  it('🔴 смесь классов: время идёт от ФАКТА, а не от serviceMean станции', () => {
    const mixed: SandboxNet = {
      source: {
        lambda: 0.15, cv: 1,
        classes: [
          { id: 'fast', share: 0.5, priority: 1, serviceMean: 0.1 },
          { id: 'slow', share: 0.5, priority: 2, serviceMean: 10 },
        ],
      },
      stations: [{ id: 'MIX', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const reps = runReps(mixed, 3);
    const m = buildGpiMetrics({ net: mixed, reps, meta: META, cal: CAL, slot: 'current' });
    /*
     * AN INDEPENDENT ROUTE: in a network of ONE station the time a job spends in
     * the system is the time in the node, and `leadTimes` are collected from the jobs themselves —
     * not by integrals, as our Little is. Two different methods must agree.
     */
    const leadMean = reps.reduce((a, r) => a + r.leadMean, 0) / reps.length;
    const honest = leadMean * CAL.minutesPerUnit;
    expect(m.byNode['MIX']!.time!).toBeGreaterThan(honest * 0.9);
    expect(m.byNode['MIX']!.time!).toBeLessThan(honest * 1.1);

    // while the config-based formula (Wq + the station's serviceMean) is FAR from the honest number:
    // the actual service is ≈ 5 units against the single unit recorded at the station
    const wq = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'MIX')!.Wq, 0) / reps.length;
    const busyPerJob = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'MIX')!.rho, 0) / reps.length / (0.15);
    expect(busyPerJob).toBeGreaterThan(3); // the scene really is "heavy", not degenerate
    expect(Math.abs((wq + 1) * CAL.minutesPerUnit - honest) / honest).toBeGreaterThan(0.1);
  });

  /**
   * A node without a single job used to get its "time" from the config and "0 h/month"
   * of manual labour — work that never happened looked measured, and GPI colours zero
   * green as "no manual labour".
   */
  it('🔴 узел, до которого не дошла ни одна заявка, НЕ выгружается вовсе', () => {
    const orphaned: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'MAIN', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'ORPHAN', serviceMean: 7, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const marked = setBusinessInfo(orphaned, 'ORPHAN', { manual: true });
    const m = buildGpiMetrics({ net: marked, reps: runReps(marked), meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['ORPHAN']).toEqual({ time: null, volume: null, lossPct: null, manualHours: null, cost: null });
    expect(m.notMeasured.join(' ')).toContain('наблюдений меньше 20');
    // while the working node got its numbers — the guard did not wipe out everything
    expect(m.byNode['MAIN']!.time).not.toBeNull();
  });
});

describe('гарды, найденные ревью', () => {
  /**
   * A MUTATION SURVIVED: "remove blocking from occupancy" passed green — the suite had no
   * scene with blocking. A person holding finished work in front of a closed
   * door is BUSY: measured 105.6 against 168.0 h/month on the same physics, and
   * the difference depended only on whether the station had its own servers or a shared pool.
   */
  it('🔴 ручные часы включают БЛОКИРОВКУ на выходе', () => {
    const blocked: SandboxNet = {
      source: { lambda: 0.7, cv: 1 },
      stations: [
        { id: 'UP', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'DOWN', prob: 1 }] },
        { id: 'DOWN', serviceMean: 1.2, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const marked = setBusinessInfo(blocked, 'UP', { manual: true });
    const reps = runReps(marked);
    const blockedShare = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'UP')!.blockedShare, 0) / reps.length;
    const rho = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'UP')!.rho, 0) / reps.length;
    expect(blockedShare).toBeGreaterThan(0.2); // the scene really blocks, otherwise the lock is empty
    const m = buildGpiMetrics({ net: marked, reps, meta: META, cal: CAL, slot: 'current' });
    // hours = (occupancy + blocking) × hours per month, NOT occupancy alone
    expect(m.byNode['UP']!.manualHours!).toBeGreaterThan(rho * CAL.hoursPerMonth * 1.2);
    expect(m.byNode['UP']!.manualHours!).toBeCloseTo(roundForGpi((rho + blockedShare) * CAL.hoursPerMonth), 0);
  });

  it('🔴 календарь в модели назван: расписание смен → «часов в месяце» обязано быть календарным', () => {
    const shifted: SandboxNet = {
      source: { lambda: 0.3, cv: 1 },
      stations: [{
        id: 'SHIFT', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }],
        staffing: { steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0 }], period: 24 },
      }],
    };
    const m = buildGpiMetrics({ net: shifted, reps: runReps(shifted), meta: META, cal: CAL, slot: 'current' });
    const why = m.notMeasured.join(' ');
    expect(why).toContain('КАЛЕНДАРЬ УЖЕ В МОДЕЛИ');
    expect(why).toContain('720');
    // and on a network without a schedule this line is absent — the warning is not "always on"
    expect(buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' })
      .notMeasured.join(' ')).not.toContain('КАЛЕНДАРЬ УЖЕ В МОДЕЛИ');
  });

  /**
   * `abandoned` is present on ALL stations as soon as patience is set anywhere
   * in the network. So losses were computed as a number ≈0 and went out green while "no room"
   * was refusing a quarter of the demand.
   */
  /*
   * Half of this limit has since been lifted. The test used to pin "there is an admission refusal →
   * the percentage is exported to NOBODY": the engine counted "no room" with one global
   * counter. Now the refusal is broken down by node (`StationMetrics.refusedIn`), and
   * hiding what has been computed would be a lie in the other direction — "no losses visible" where
   * they are measured by name.
   *
   * What remains unattributed and still blocks the export is death in the DLQ
   * (attributed to the DLQ node, not to the one whose edge the job left by). That is the second test.
   */
  it('Ф54 отказ приёма разложен по узлам → узловой процент ВЫГРУЖАЕТСЯ и он не ноль', () => {
    const tight: SandboxNet = {
      // an admission refusal happens AT THE NETWORK ENTRY: the source cannot put a job into
      // a full buffer (in front of a node with inputCap the upstream simply blocks rather than loses)
      source: { lambda: 1.4, cv: 1, patienceMean: 1e6 },
      stations: [
        { id: 'TIGHT', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const reps = runReps(tight);
    expect(reps.reduce((a, r) => a + r.dropped, 0)).toBeGreaterThan(0); // the scene really loses jobs
    // the whole refusal is attributed by name — that is what opens the gate
    for (const r of reps) {
      expect(r.stations.reduce((a, s) => a + (s.refusedIn ?? 0), 0)).toBe(r.dropped);
    }
    const m = buildGpiMetrics({ net: tight, reps, meta: META, cal: CAL, slot: 'current' });
    const loss = m.byNode['TIGHT']!.lossPct;
    expect(loss).not.toBeNull();
    // the main point: not "almost zero". The earlier version gave 0.00056 % where
    // a quarter of the demand was refused, and GPI coloured such a zero green.
    expect(loss!).toBeGreaterThan(5);
    /*
     * And the FORMULA itself is tied to an independent count over the same replications. Without this
     * the lock guarded only "non-zero": the mutation "remove the refusal from the DENOMINATOR"
     * overstated the share (the lost were divided only by the served) and passed the
     * "> 5" threshold unnoticed.
     */
    const avg = (pick: (s: (typeof reps)[number]['stations'][number]) => number | undefined): number =>
      reps.reduce((a, r) => a + (pick(r.stations.find((s) => s.id === 'TIGHT')!) ?? 0), 0) / reps.length;
    const lost = avg((s) => s.abandoned) + avg((s) => s.refusedIn);
    const сырое = (lost / (avg((s) => s.served) + lost)) * 100;
    // the export rounds to 4 significant digits BEFORE sending (a "down to the
    // femtopercent" look would lie about measurement precision) — we compare with the same rounding
    expect(loss!).toBe(Number(сырое.toPrecision(4)));
    expect(m.notMeasured.join(' ')).not.toContain('потери НЕ выгружены ни у одного узла');
  });

  /*
   * LITTLE'S DENOMINATOR. The numerator L counts EVERYONE in the node, including those who
   * wait and will leave unserved. Dividing by the node's OUTPUT mixes populations.
   * Measured (λ=0.9, μ=1, patience lognormal 1.2/0.6): L/output = 1.7035 against
   * L/entered = 1.1844, an overstatement of 43.8 %. Meanwhile the screen warned about
   * UNDERSTATEMENT — the text was left over from the earlier Wq+τ formula and pointed the other way.
   */
  it('🔴 время = длительность УСПЕШНОЙ операции, а не средняя по узлу', () => {
    const net: SandboxNet = {
      source: { lambda: 0.9, cv: 1, patienceMean: 1.2 },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const reps = runReps(net);
    const st = (r: (typeof reps)[number]): (typeof reps)[number]['stations'][number] =>
      r.stations.find((s) => s.id === 'A')!;
    // the scene really loses jobs: without abandonment the lock would guard nothing
    expect(reps.reduce((a, r) => a + (st(r).abandoned ?? 0), 0)).toBeGreaterThan(0);

    const avg = (f: (r: (typeof reps)[number]) => number): number =>
      reps.reduce((a, r) => a + f(r), 0) / reps.length;
    const Lof = (r: (typeof reps)[number]): number => {
      let dt = 0, num = 0;
      for (const p of r.series!) {
        if (p.node !== 'A') continue;
        dt += p.dt; num += (p.qLen + p.busy + p.blocked) * p.dt;
      }
      return num / dt;
    };
    const L = avg(Lof);
    const вошедшие = avg((r) => st(r).served + (st(r).abandoned ?? 0));
    const вышедшие = avg((r) => r.series!.filter((p) => p.node === 'A').reduce((a, p) => a + p.departures, 0));
    const окно = avg((r) => r.windowLen);

    const m = buildGpiMetrics({ net, reps, meta: META, cal: CAL, slot: 'current' });

    // the reference: waiting of the served + actual service — BOTH from the measurement
    const busyOf = (r: (typeof reps)[number]): number => {
      let dt = 0, num = 0;
      for (const p of r.series!) { if (p.node !== 'A') continue; dt += p.dt; num += (p.busy + p.blocked) * p.dt; }
      return num / dt;
    };
    const операция = (avg((r) => st(r).Wq) + (avg(busyOf) * окно) / avg((r) => st(r).served)) * CAL.minutesPerUnit;
    const поВошедшим = (L / (вошедшие / окно)) * CAL.minutesPerUnit;
    const поВышедшим = (L / (вышедшие / окно)) * CAL.minutesPerUnit;

    // the three formulas must differ noticeably, otherwise the lock is green by chance:
    // L/output overstates, L/entered understates and paints over the bottleneck
    expect(поВышедшим / операция).toBeGreaterThan(1.1);
    expect(поВошедшим / операция).toBeLessThan(0.95);
    expect(m.byNode['A']!.time).toBe(Number(операция.toPrecision(4)));
    expect(m.byNode['A']!.time).not.toBe(Number(поВошедшим.toPrecision(4)));
    expect(m.byNode['A']!.time).not.toBe(Number(поВышедшим.toPrecision(4)));
  });

  it('🔴 набор из реплик С уходами и БЕЗ — не считается НИЧЕГО (включая объём и часы)', () => {
    const patient: SandboxNet = {
      source: { lambda: 0.9, cv: 1, patienceMean: 1.2 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const calm: SandboxNet = {
      source: { lambda: 0.9, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const withAb = runReps(patient);
    const without = runReps(calm);
    // one replication without the field makes the denominator incomplete for the WHOLE set
    const mixed = [withAb[0]!, withAb[1]!, without[0]!];
    const m = buildGpiMetrics({ net: patient, reps: mixed, meta: META, cal: CAL, slot: 'current' });
    // only time and losses used to be blocked, while volume and manualHours
    // were silently computed over an incompatible set — an average of two different physics
    expect(m.byNode['A']).toEqual({ time: null, volume: null, lossPct: null, manualHours: null, cost: null });
    expect(m.notMeasured.join(' ')).toContain('числа не выгружены НИ У ОДНОГО узла');
    expect(m.notMeasured.join(' ')).toContain('РАЗНОЙ физике');
  });

  it('без нетерпения обе формулы совпадают — правка ничего не двигает', () => {
    const net: SandboxNet = {
      source: { lambda: 0.9, cv: 1 },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const reps = runReps(net);
    for (const r of reps) expect(r.stations.find((s) => s.id === 'A')!.abandoned).toBeUndefined();
    const m = buildGpiMetrics({ net, reps, meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['A']!.time).not.toBeNull();
  });

  it('🔴 исчерпание повторов: процент не выгружается НИКОМУ — ни горлышку, ни отправителю', () => {
    // retries on an edge: exhausting the attempts sends the job to the DLQ. In the sandbox this
    // is the ONLY way to get a dead-letter queue (`toNetworkCfg` creates the DLQ node
    // only when a retry policy exists), so the scene is representative for the GPI map.
    const net: SandboxNet = {
      source: { lambda: 1.2, cv: 1, patienceMean: 1e6 },
      stations: [
        { id: 'A', serviceMean: 0.6, serviceCv: 1, servers: 2, out: [{ to: 'B', prob: 1, retry: { maxAttempts: 1 } }] },
        { id: 'B', serviceMean: 1.4, serviceCv: 1, servers: 1, inputCap: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const reps = runReps(net);
    expect(reps.reduce((a, r) => a + r.dlqCount, 0)).toBeGreaterThan(0); // the scene really buries jobs
    // the deaths are NOT attributed to a node — the sum lags behind the total counter, and that blocks the export
    for (const r of reps) {
      expect(r.stations.reduce((a, s) => a + (s.toDlq ?? 0), 0)).toBeLessThan(r.dlqCount);
    }
    const m = buildGpiMetrics({ net, reps, meta: META, cal: CAL, slot: 'current' });
    /*
     * On the earlier code this scene gave A = 42.94 % and B = 0.00 % —
     * the bottleneck that kills 43 % of the flow was coloured GREEN, and the blame
     * went to the sender that was duly offering work. Attributing the loss
     * to the target is not possible either: the dead were not served by it and are not in its denominator.
     * So percentages are exported to NOBODY, and the reason is named.
     */
    for (const v of Object.values(m.byNode)) expect(v.lossPct).toBeNull();
    expect(m.notMeasured.join(' ')).toContain('потери НЕ выгружены ни у одного узла');
  });

  it('🔴 гибель в DLQ, источник которой движок не назвал → узловой процент не выгружается', () => {
    const net: SandboxNet = {
      source: { lambda: 1.4, cv: 1, patienceMean: 1e6 },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    // the DLQ count is put into the result directly: what matters is the GATE's behaviour with an unattributed
    // loss, not which node of the scene produced it
    const reps = runReps(net).map((r) => ({ ...r, dlqCount: 7 }));
    const m = buildGpiMetrics({ net, reps, meta: META, cal: CAL, slot: 'current' });
    for (const v of Object.values(m.byNode)) expect(v.lossPct).toBeNull();
    const why = m.notMeasured.join(' ');
    expect(why).toContain('потери НЕ выгружены ни у одного узла');
    expect(why).toContain('мёртвую очередь');
  });

  it('🔴 объём в петле назван ВИЗИТАМИ, и сказано, сколько заявок у бизнеса', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' });
    const why = m.notMeasured.join(' ');
    expect(why).toContain('ВИЗИТЫ, а не заявки');
    expect(why).toMatch(/\d+ шт\/мес/);
  });

  it('🔴 калибровка-край отвергается: 1e308, 1e-320, 745 часов, «0x10»', () => {
    expect(calibrationError({ minutesPerUnit: 1e308, hoursPerMonth: 168 })).not.toBeNull();
    expect(calibrationError({ minutesPerUnit: 1e-320, hoursPerMonth: 168 })).not.toBeNull();
    expect(calibrationError({ minutesPerUnit: 6, hoursPerMonth: 745 })).not.toBeNull();
    expect(calibrationError({ minutesPerUnit: 6, hoursPerMonth: 744 })).toBeNull();
    expect(parseCalibrationField('0x10')).toBeNaN();
    expect(parseCalibrationField('1e999')).toBeNaN(); // Infinity does not get through the strict parsing
    expect(parseCalibrationField(' 6 ')).toBe(6);
    expect(parseCalibrationField('6,5')).toBeNaN();
    expect(metricsBlockReason({ hasResult: true, scarce: null, raw: { minutesPerUnit: '0x10', hoursPerMonth: '168' } })).not.toBeNull();
  });

  it('🔴 малое число не схлопывается в нуль, большое режется до 4 значащих', () => {
    expect(roundForGpi(1e-13)).toBe(1e-13);
    expect(roundForGpi(12345.678)).toBe(12350);
    expect(roundForGpi(1234567.89)).toBe(1235000);
  });

  /**
   * The completeness guard stood only on volume, while station averages were silently
   * averaged over part of the replications — the numerator over 2, the denominator over 3.
   */
  it('🔴 реплики РАЗНЫХ сетей: станции нет в части реплик → метрик нет', () => {
    const onlyS1: SandboxNet = {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const mixedNets = [...runReps(net(), 2), ...runReps(onlyS1, 1)];
    // QC exists only in two replications out of three — averaging over a part is not allowed
    const m = buildGpiMetrics({ net: net(), reps: mixedNets, meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['QC']!.lossPct).toBeNull();
    expect(m.byNode['QC']!.time).toBeNull();
  });

  it('🔴 смешанный набор реплик не даёт НИ ОДНОЙ метрики станции', () => {
    const patient: SandboxNet = { ...net(), source: { lambda: 0.8, cv: 1, patienceMean: 2 } };
    const withPatience = runReps(patient, 2);
    const without = runReps(net(), 1);
    const mixed = [withPatience[0]!, withPatience[1]!, without[0]!];
    const m = buildGpiMetrics({ net: patient, reps: mixed, meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.lossPct).toBeNull();
  });
});

describe('объём — по реальному выходу узла', () => {
  it('пропускная способность узла сходится с потоком через него (петля 20% → визитов больше единицы)', () => {
    const reps = runReps(net());
    const thS1 = nodeThroughput(reps, 'S1')!;
    const thQC = nodeThroughput(reps, 'QC')!;
    // λ=0.8, a loop from QC to S1 with share 0.2 → λ/(1−0.2) arrives at S1
    expect(thS1).toBeCloseTo(0.8 / 0.8, 1);
    expect(thQC).toBeCloseTo(thS1, 1);
    const m = buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.volume).toBe(roundForGpi(thS1 * unitsPerMonth(CAL)));
  });

  it('🔴 прогон БЕЗ телеметрии не даёт объём — и говорит об этом, а не подставляет «взято в обслуживание»', () => {
    const reps = runReps(net(), 2, false);
    expect(nodeThroughput(reps, 'S1')).toBeNull();
    const m = buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.volume).toBeNull();
    expect(m.notMeasured.join(' ')).toContain('объём не измерен');
  });

  /**
   * FOUND BY MUTATION ("return null" → "continue" survived the earlier lock).
   * A set entirely WITHOUT series and a set with MIXED replications are different cases:
   * in the second, "continue" would return the mean over PART of the replications posing as the mean
   * over all. The denominator must be complete, otherwise this is again a metric over
   * survivors.
   */
  it('🔴 смешанный набор реплик (часть без ряда) НЕ усредняется по части', () => {
    const withSeries = runReps(net(), 2, true);
    const without = runReps(net(), 1, false);
    const mixed = [withSeries[0]!, without[0]!];
    expect(mixed[0]!.series).toBeDefined();
    expect(mixed[1]!.series).toBeUndefined();
    expect(nodeThroughput(mixed, 'S1')).toBeNull();
    // and on a complete set it still computes
    expect(nodeThroughput(withSeries, 'S1')).not.toBeNull();
  });
});

describe('пусто ≠ нуль', () => {
  it('🔴 потери без нетерпения — null, и причина названа («неизвестно», а не «потерь нет»)', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.lossPct).toBeNull();
    expect(m.byNode['QC']!.lossPct).toBeNull();
    const why = m.notMeasured.join(' ');
    expect(why).toContain('потери не измерены');
    expect(why).toContain('а не «потерь нет»');
  });

  it('потери ИЗМЕРЯЮТСЯ там, где движок относит их к узлу (нетерпение)', () => {
    const impatient: SandboxNet = { ...net(), source: { lambda: 0.8, cv: 1, patienceMean: 2 } };
    const m = buildGpiMetrics({ net: impatient, reps: runReps(impatient), meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.lossPct).not.toBeNull();
    expect(m.byNode['S1']!.lossPct!).toBeGreaterThan(0);
    expect(m.byNode['S1']!.lossPct!).toBeLessThanOrEqual(100);
  });

  it('🔴 ручные часы — только по флагу узла; без флага null и сказано почему', () => {
    const reps = runReps(net());
    const plain = buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' });
    expect(plain.byNode['S1']!.manualHours).toBeNull();
    expect(plain.notMeasured.join(' ')).toContain('ручные часы не выгружены');

    const marked = setBusinessInfo(net(), 'S1', { manual: true });
    const m = buildGpiMetrics({ net: marked, reps, meta: META, cal: CAL, slot: 'current' });
    const rho = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'S1')!.rho, 0) / reps.length;
    // person-hours = mean number of busy servers × hours per month
    expect(m.byNode['S1']!.manualHours).toBe(roundForGpi(rho * 1 * CAL.hoursPerMonth));
    // the neighbour has no flag — it is still empty
    expect(m.byNode['QC']!.manualHours).toBeNull();
  });

  /**
   * A SCENE WITH TWO SERVERS. With `servers: 1` the mutation "use ρ instead of
   * ρ×servers" is indistinguishable from the truth: 1 multiplies without a trace.
   * A scene where the mutation does not execute proves nothing, so the node here
   * holds two people, and the number of servers in the formula is checkable.
   */
  it('🔴 ручные часы считают ЧИСЛО занятых приборов, а не долю загрузки', () => {
    const two: SandboxNet = {
      source: { lambda: 1.4, cv: 1 },
      stations: [{ id: 'DUO', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const marked = setBusinessInfo(two, 'DUO', { manual: true });
    const reps = runReps(marked);
    const m = buildGpiMetrics({ net: marked, reps, meta: META, cal: CAL, slot: 'current' });
    const rho = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'DUO')!.rho, 0) / reps.length;
    expect(m.byNode['DUO']!.manualHours).toBe(roundForGpi(rho * 2 * CAL.hoursPerMonth));
    // and this is TWICE the erroneous "ρ × hours" — the difference is distinguishable, not in the noise
    expect(m.byNode['DUO']!.manualHours! / (rho * CAL.hoursPerMonth)).toBeCloseTo(2, 3);
    // the scene is not degenerate: utilization is neither 0 nor 1
    expect(rho).toBeGreaterThan(0.5);
    expect(rho).toBeLessThan(0.95);
  });

  it('деньги не выгружаются НИКОГДА — и это сказано в файле', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' });
    for (const v of Object.values(m.byNode)) expect(v.cost).toBeNull();
    expect(m.notMeasured.join(' ')).toContain('деньги (₾/мес) не выгружаются');
  });
});

describe('провенанс называет физику и переживает круг', () => {
  it('🔴 правка описания НЕ двигает отпечаток замера (иначе он менялся бы сам собой)', () => {
    const reps = runReps(net());
    const a = buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' });
    const described = setBusinessInfo(setBusinessInfo(net(), 'S1', { title: 'Приёмка заявок', outcome: 'Заявка в системе' }), 'QC', { manual: true });
    const b = buildGpiMetrics({ net: described, reps, meta: META, cal: CAL, slot: 'current' });
    expect(b.provenance.netHash).toBe(a.provenance.netHash);
    // and this is EXACTLY the physics fingerprint — the same as in the run export
    expect(a.provenance.netHash).toBe(hashNetwork(toNetworkCfg(net())));
    // and editing the physics changes it
    const faster: SandboxNet = { ...net(), stations: net().stations.map((s) => (s.id === 'S1' ? { ...s, serviceMean: 0.5 } : s)) };
    expect(buildGpiMetrics({ net: faster, reps: runReps(faster), meta: META, cal: CAL, slot: 'current' }).provenance.netHash)
      .not.toBe(a.provenance.netHash);
  });

  it('в провенансе есть всё, чем прогон повторяется, и версия движка', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'baseline', measuredAt: '2026-08-12T10:00:00Z' });
    expect(m.provenance).toMatchObject({
      tool: 'ops-architect', engineVersion: ENGINE_VERSION, seed: SEED, warmup: WARMUP, horizon: HORIZON,
      replications: 3, telemetryBucket: BUCKET, source: 'sandbox', measuredAt: '2026-08-12T10:00:00Z',
    });
    const line = provenanceLine(m.provenance, m.calibration);
    for (const part of ['сид 42', 'окно 8000', 'репликаций 3', '1 ед. модели = 6 мин', '168 ч/мес']) {
      expect(line).toContain(part);
    }
    /*
     * FOUND BY MUTATION (an empty string survived the whole suite): the caption travels IN THE FILE
     * as a ready string, and GPI prints exactly it next to the numbers. If GPI assembled it itself,
     * it would have its own version of the truth about our measurement. So the field must be
     * the same string our screen prints, not "some string".
     */
    expect(m.provenanceLine).toBe(line);
    expect(m.provenanceLine).toContain('сид 42');
    expect(m.provenanceLine).toContain('движок');
  });

  it('файл детерминирован: те же репликации и калибровка — тот же JSON бит-в-бит', () => {
    const reps = runReps(net());
    const one = JSON.stringify(buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' }));
    const two = JSON.stringify(buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' }));
    expect(two).toBe(one);
  });
});

/**
 * THE GATE "why there will be no numbers" — as a pure function, because such texts used to
 * live in the markup and were checked by nothing.
 */
describe('гейт выгрузки чисел называет причину', () => {
  const raw = { minutesPerUnit: '6', hoursPerMonth: '168' };
  const ok = { hasResult: true, scarce: null, raw };

  it('нет прогона — числа не едут, и сказано что нажать', () => {
    expect(metricsBlockReason({ ...ok, hasResult: false })).toContain('▶ Прогон');
  });

  /**
   * FOUND BY MUTATION: removing the SECOND conjunct ("|| hoursPerMonth is empty")
   * survived the earlier lock, because an empty string then turned into
   * `Number('') = 0` and was caught by the next barrier — but with ANOTHER text: "a positive
   * number is required" instead of "calibration is not set". A person with an empty field
   * would read a complaint about a value they never entered. So EXACTLY
   * the "not set" text is checked for EACH of the two fields (mutate every
   * conjunct — both are locked).
   */
  it('🔴 пустое ЛЮБОЕ из двух полей = «калибровка не задана» с обоими названиями', () => {
    for (const raw2 of [{ minutesPerUnit: '', hoursPerMonth: '168' }, { minutesPerUnit: '6', hoursPerMonth: '' },
      { minutesPerUnit: '  ', hoursPerMonth: '168' }, { minutesPerUnit: '6', hoursPerMonth: ' ' }]) {
      const t = metricsBlockReason({ ...ok, raw: raw2 })!;
      expect(t).toContain('калибровка не задана');
      expect(t).toContain('1 ед. модели');
      expect(t).toContain('часов в месяце');
    }
  });

  it('🔴 негодная калибровка (ноль, минус, мусор) — отказ, а не «0 минут»', () => {
    for (const bad of ['0', '-3', 'abc']) {
      expect(metricsBlockReason({ ...ok, raw: { minutesPerUnit: bad, hoursPerMonth: '168' } })).not.toBeNull();
      expect(metricsBlockReason({ ...ok, raw: { minutesPerUnit: '6', hoursPerMonth: bad } })).not.toBeNull();
    }
  });

  /**
   * "Nothing to measure on" is caught EXACTLY here. GPI has no place for a
   * "few observations" note: a number on the map looks equally honest at 50 000
   * jobs and at seven. So noise must not be exported at all.
   */
  it('🔴 мусорный прогон (мерить не на чем) не выгружается, и названы числа', () => {
    const t = metricsBlockReason({ ...ok, scarce: { observed: 12, perReplication: 4, threshold: 30 } })!;
    expect(t).toContain('мерить не на чем');
    expect(t).toContain('12');
    expect(t).toContain('30');
  });

  it('всё в порядке — препятствий нет', () => {
    expect(metricsBlockReason(ok)).toBeNull();
  });
});

describe('патч и предупреждения знают о числах', () => {
  it('без метрик поле остаётся строкой — принимающая сторона не гадает «нули или пусто»', () => {
    expect(buildGpiPatch(net()).metrics).toBe('not-exported');
  });

  it('с метриками патч несёт слот, калибровку и провенанс; ключа nodes в нём по-прежнему НЕТ', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'baseline' });
    const patch = buildGpiPatch(net(), m);
    expect(typeof patch.metrics).not.toBe('string');
    expect(patch.metrics).toMatchObject({ slot: 'baseline' });
    expect(Object.keys(patch)).not.toContain('nodes');
    expect(JSON.stringify(patch)).not.toContain('"nodes"');
  });

  it('экран/файл называет слот и не обещает второй', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'baseline' });
    const w = gpiExportWarnings(net(), m).join(' ');
    expect(w).toContain('слот «Было»');
    expect(w).toContain('второй слот GPI не тронется');
    expect(w).not.toContain('метрики узлов НЕ выгружаются');
  });

  /**
   * MEASURED ON FOREIGN CODE: the GPI metrics endpoint trims ids, while the map
   * node itself is saved as is. So a malformed id is not "ugly" but
   * numbers sent to another node.
   */
  it('🔴 кривой id с метриками = отдельное ⛔ про «числа уедут не туда»', () => {
    const weird: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S 1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const reps = runReps(weird);
    const m = buildGpiMetrics({ net: weird, reps, meta: META, cal: CAL, slot: 'current' });
    const withNumbers = gpiExportWarnings(weird, m).join(' ');
    expect(withNumbers).toContain('ЧИСЛА УЕДУТ НЕ ТУДА');
    // without numbers this is still only about the node id, no extra alarm
    expect(gpiExportWarnings(weird).join(' ')).not.toContain('ЧИСЛА УЕДУТ НЕ ТУДА');
  });

  it('🔴 слияние ЗДЕСЬ признаётся, что чисел не применяет (они живут в другом месте GPI)', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' });
    const report = mergeGpiBuilds([{ id: 'S1', title: 'Старое', costMin: 600 }], buildGpiPatch(net(), m));
    expect(report.metricsSlot).toBe('current');
    const text = mergeSummary(report, 1, 'x.json');
    expect(text).toContain('ЧИСЛА НЕ СЛИТЫ');
    expect(text).toContain('импортом патча В GPI');
    // the foreign price is intact — the merge contract has not changed
    expect(report.builds.find((b) => b.id === 'S1')?.['costMin']).toBe(600);
    // and without numbers there is no extra line
    const plain = mergeSummary(mergeGpiBuilds([{ id: 'S1' }], buildGpiPatch(net())), 1, 'x.json');
    expect(plain).not.toContain('ЧИСЛА НЕ СЛИТЫ');
  });
});

describe('круг через собственный файл не теряет флаг «делают люди»', () => {
  it('🔴 manual переживает экспорт → импорт сети (allow-list разбора)', async () => {
    const { exportSandbox, importSandbox } = await import('./sandbox.js');
    const marked = setBusinessInfo(net(), 'S1', { manual: true, title: 'Приёмка' });
    const { net: back } = importSandbox(exportSandbox(marked));
    expect(back.business?.['S1']?.manual).toBe(true);
    // and manual hours are still exported after the round trip
    const m = buildGpiMetrics({ net: back, reps: runReps(back), meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.manualHours).not.toBeNull();
  });

  it('чужой файл с мусором в manual — описание узла отброшено с причиной (не молча; 01.10)', async () => {
    const { importSandbox, exportSandbox } = await import('./sandbox.js');
    const raw = JSON.parse(exportSandbox(setBusinessInfo(net(), 'S1', { title: 'x' }))) as { net: { business: Record<string, unknown> } };
    raw.net.business['S1'] = { manual: 'да' };
    const r = importSandbox(JSON.stringify(raw));
    expect(r.net.business?.['S1']).toBeUndefined();
    expect(r.warnings.join(' ')).toMatch(/business\["S1"\]\.manual: ожидалось true\/false — отброшено/);
  });
});
