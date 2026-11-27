/**
 * MEASURED NUMBERS → GPI NODE METRICS.
 *
 * Before this step the patch declared `metrics: 'not-exported'` — honest, but it
 * meant the business map was pretty and empty in substance: texts arrived, the
 * physics stayed in the builder.
 *
 * Three things are product decisions, not choices made here:
 *
 *  1. **TIME = Wq + τ** (time to pass the node), not service alone. GPI calls the
 *     metric "Time / operation, min" — for the business it is "how long a job
 *     waits at this step", and queue waiting must not be dropped from it.
 *  2. **MONEY IS NOT EXPORTED.** GPI's unit is ₾/month, the model's rates are
 *     notional (in "$" of its own scale). Converting "notional to lari" would
 *     produce a plausible number about nothing, shown by GPI next to real
 *     build prices.
 *  3. **MANUAL HOURS — ONLY BY THE NODE FLAG** (`BusinessInfo.manual`). A server
 *     in the model is both an operator and a bot; the engine cannot tell them apart.
 *
 * THE MAIN THING THAT IS ABSENT HERE: A DEFAULT CALIBRATION. Model time is
 * DIMENSIONLESS, and "1 unit = 1 minute" is not a harmless default but a ready-made
 * lie on a manager's map: the same run with τ=6 gives "6 minutes" and "36 minutes"
 * under two different, equally plausible calibrations. So without an explicitly
 * entered calibration the metrics are NOT BUILT AT ALL (`buildGpiMetrics` throws)
 * rather than built "as is".
 *
 * Invariant of the link: GPI COMPUTES NOTHING. Everything is computed here and
 * shipped as a final number together with its provenance (seed, window, replications,
 * engine version, network fingerprint, the calibration itself) — otherwise two
 * computations on different stacks would diverge in a way indistinguishable from a bug.
 *
 * An empty field ≠ zero. In GPI zero means "no losses", "no manual labour", and
 * `dir: down` paints it green. So an unobservable metric is shipped as `null`,
 * with the reason as a string in `notMeasured`, visible to both the human and GPI.
 */
import { ENGINE_VERSION, hashNetwork, type RunResult } from '@ops/core';
import { toNetworkCfg, type SandboxNet } from './sandbox.js';
import { businessNodeIds } from './business-info.js';
import type { RunExportMeta } from './export-run.js';

/** GPI metrics and their units — verbatim from GPI's METRIC_DEFS. */
export const GPI_METRIC_UNITS = {
  time: 'мин / операция',
  volume: 'шт / мес',
  lossPct: '%',
  manualHours: 'ч / мес',
  cost: '₾ / мес',
} as const;

/**
 * Conversion of model time into the business calendar. Both numbers are entered by a
 * human: they CANNOT be derived from the model (see the file header).
 */
export interface GpiCalibration {
  /** how many REAL minutes there are in one unit of model time */
  minutesPerUnit: number;
  /** how many hours a month this system WORKS (shift × days), not the 720 calendar hours */
  hoursPerMonth: number;
}

/**
 * A hint for the screen, NOT a default value: 8 hours × 21 working days.
 * It lives here so that the number on the screen and the number in the test are one number.
 */
export const GPI_HOURS_PER_MONTH_HINT = 168;

/** GPI slot: "Before" (baseline) or "After" (current) — chosen in the panel. */
export type GpiMetricsSlot = 'baseline' | 'current';

export const GPI_SLOT_LABEL: Readonly<Record<GpiMetricsSlot, string>> = {
  baseline: 'Было',
  current: 'Стало',
};

/** Numbers of ONE node in GPI units. `null` — not measured (the reason is in `notMeasured`). */
export interface GpiNodeMetrics {
  time: number | null;
  volume: number | null;
  lossPct: number | null;
  manualHours: number | null;
  /** always `null`: money is kept in GPI */
  cost: null;
}

export interface GpiMetricsProvenance {
  tool: 'ops-architect';
  engineVersion: string;
  /**
   * Fingerprint of the network PHYSICS (`toNetworkCfg`), not of the whole model.
   *
   * Hashing the whole `SandboxNet` would include the business description: editing one
   * letter in a node title would change "the fingerprint of the network the numbers
   * were obtained on" although no number changed (the description deliberately does
   * not reset the run — `setBusiness` bypasses invalidation). Provenance must name
   * what determines the numbers, or it cannot be used for reconciliation: it would
   * change by itself.
   *
   * Side benefit: the value matches `netHash` of the run export — that one is also
   * computed over `NetworkCfg`, so two files about one measurement are reconciled
   * by one field.
   */
  netHash: string;
  seed: number;
  replications: number;
  warmup: number;
  horizon: number;
  /** telemetry resolution: without it the volume cannot be reproduced from the series */
  telemetryBucket?: number;
  /** where the run comes from (task, challenge, builder) */
  source?: string;
  /** timestamp — PASSED IN FROM OUTSIDE, the module stays deterministic */
  measuredAt?: string;
}

export interface GpiMetricsPayload {
  slot: GpiMetricsSlot;
  calibration: GpiCalibration & {
    /** how many units of model time fit into a month — the multiplier for "/month" */
    unitsPerMonth: number;
  };
  provenance: GpiMetricsProvenance;
  /**
   * A ready "which run produced this" line — from the same function that prints it on the builder screen.
   *
   * Why duplicate the provenance fields as a string: the caption under the numbers must read THE SAME in
   * both products. If GPI assembled it from the fields itself, it would get its own version of the truth
   * about our measurement, which would diverge with the first added field.
   */
  provenanceLine: string;
  byNode: Record<string, GpiNodeMetrics>;
  /**
   * What is NOT measured and why. Shipped in the file rather than left on the screen: otherwise
   * the receiving side sees a dash and decides the tool is broken.
   */
  notMeasured: string[];
}

export function unitsPerMonth(cal: GpiCalibration): number {
  return (cal.hoursPerMonth * 60) / cal.minutesPerUnit;
}

/**
 * A calibration is valid only if BOTH numbers are positive, finite and within bounds.
 * The bounds are arithmetic, not taste.
 *
 * "Positive and finite" let through `1e308` (the volume overflowed to `Infinity` and
 * the time collapsed to EXACT ZERO — "the operation is instant") and `1e-320`
 * (`unitsPerMonth = Infinity`, volume `null` with no reason). The upper bound for
 * hours is 744: a month has no more hours even for a round-the-clock system, and a
 * larger number means a typo, not a working mode.
 */
export const GPI_MINUTES_PER_UNIT_MAX = 1e6;
export const GPI_HOURS_PER_MONTH_MAX = 744;

export function calibrationError(cal: GpiCalibration): string | null {
  if (!Number.isFinite(cal.minutesPerUnit) || cal.minutesPerUnit <= 0) {
    return 'минут в единице модели: нужно положительное число (сколько реальных минут длится 1 единица времени модели)';
  }
  if (cal.minutesPerUnit > GPI_MINUTES_PER_UNIT_MAX) {
    return `минут в единице модели: ${cal.minutesPerUnit} — это больше двух лет на одну единицу; проверьте масштаб (предел ${GPI_MINUTES_PER_UNIT_MAX})`;
  }
  if (!Number.isFinite(cal.hoursPerMonth) || cal.hoursPerMonth <= 0) {
    return 'часов в месяце: нужно положительное число (сколько часов в месяце система работает)';
  }
  if (cal.hoursPerMonth > GPI_HOURS_PER_MONTH_MAX) {
    return `часов в месяце: ${cal.hoursPerMonth} — в месяце их не больше ${GPI_HOURS_PER_MONTH_MAX} даже у круглосуточной системы`;
  }
  if (!Number.isFinite(unitsPerMonth(cal))) {
    return 'калибровка даёт бесконечность единиц модели в месяце — проверьте оба числа';
  }
  return null;
}

/**
 * Strict parsing of a calibration field. `Number('0x10')` gives 16, `Number('1e999')`
 * gives `Infinity`: ordinary input does not look like that, and the map would receive a
 * number the human never typed. Only decimal notation is accepted.
 */
export function parseCalibrationField(raw: string): number {
  const t = raw.trim();
  if (!/^[0-9]*[.]?[0-9]+([eE][+-]?[0-9]+)?$/.test(t)) return NaN;
  const n = Number(t);
  // "1e999" looks valid but gives Infinity — the map would receive a number that does not exist
  return Number.isFinite(n) ? n : NaN;
}

function mean(xs: number[]): number {
  return xs.length === 0 ? NaN : xs.reduce((a, x) => a + x, 0) / xs.length;
}

/**
 * Rounding to 4 significant digits BEFORE sending to GPI.
 *
 * The GPI node card prints the number AS IS, in an input field, so the manager's map
 * showed "14.78536228110174 min / operation". That is not precision but noise: beyond
 * the first significant digits there is replication spread, not knowledge. Worse, such
 * a look invites reading the number as measured to a femtominute — and makes the
 * "seed, window, replications" caption meaningless.
 *
 * We round HERE, not in GPI: the invariant of the link is that numbers arrive final,
 * and the decision "how many digits are significant" belongs to whoever computed them.
 */
export function roundForGpi(x: number): number {
  if (!Number.isFinite(x) || x === 0) return x;
  /*
   * Hand-rolled arithmetic via `10 ** digits` was wrong in BOTH directions — above 10⁴
   * `digits` became zero and the number left with all seven significant digits
   * ("810467 pcs / month"), and below 5e-13 it hit `Math.min(digits, 12)` and
   * collapsed to EXACT ZERO, which GPI reads as "no losses".
   * `toPrecision` counts significant digits by definition and covers both branches.
   */
  return Number(x.toPrecision(4));
}

const orNull = (x: number | null): number | null => (x === null ? null : roundForGpi(x));

/**
 * Node throughput (see `nodeThroughput`) is taken from the ACTUAL OUTPUT in the
 * telemetry series, not from `served`.
 *
 * Why not `served`: its semantics is "taken into service" (see `sim.ts`). At a node
 * that blocks at its output "taken" and "left" are different numbers, and the monthly
 * volume must be computed from those that left: that is what the business received.
 *
 * `null` — no series (a run without telemetry): the volume is then NOT exported.
 */
/** Minimum observations per NODE: below it the node's percentiles and means mean nothing (project threshold). */
export const GPI_NODE_MIN_OBSERVATIONS = 20;

/**
 * Observable quantities of a NODE — all from one source, the telemetry series.
 *
 * An earlier version took the time as `Wq + station.serviceMean`, i.e. WAITING FROM
 * THE MEASUREMENT PLUS SERVICE FROM THE CONFIG. Measured discrepancies:
 *   • class mix (τ 0.1 and 10 half-and-half with `serviceMean: 1`) — 117.7 versus the
 *     honest 142, with the service component itself overstated fivefold;
 *   • a pool with skill ×2 — 6.595 versus 3.578 (+84 %);
 *   • multitasking c=4 — 1.228 versus 2.281 (understated ×1.86);
 *   • blocking at the output — 2.085 versus 2.446 (−17.3 %; the formula has no blocking at all).
 * In all four cases the number went to the map with full measurement provenance
 * while being half a model input parameter.
 *
 * These quantities follow LITTLE'S LAW on what is observed: `W = L / λ`, where
 * `L = queue + in service + blocked` and `λ` is the node's actual output.
 * Such a computation knows nothing about classes, skills or multitasking — which is
 * exactly why it holds in all four cases.
 *
 * ⚠ LIMIT, inherited by the time as well: Little's law on a FINITE window holds for a
 * drained system. As ρ→1 the queue has no time to dissipate, and `L/λ` shows the
 * actual (growing) system time, not the stationary one — more honest than the config,
 * but such a number must not be read as "it will always be like this".
 */
export interface NodeObservables {
  /** mean number of jobs IN THE NODE (queue + service + blocking), time-average */
  inNode: number;
  /** mean number of BUSY servers, including those holding finished work (blocking) */
  busyServers: number;
  /** actual node output per unit of model time */
  throughput: number;
  /** how many jobs the node released over the window — the denominator of trust in the node's numbers */
  departures: number;
}

export function nodeObservables(reps: RunResult[], id: string): NodeObservables | null {
  // the same completeness guard as for the volume: averaging over a PART of the replications is not allowed
  if (reps.length === 0 || reps.some((r) => r.series === undefined)) return null;
  const per: NodeObservables[] = [];
  for (const r of reps) {
    let dt = 0, qInt = 0, busyInt = 0, blockedInt = 0, dep = 0;
    for (const p of r.series!) {
      if (p.node !== id) continue;
      dt += p.dt;
      // qLen/busy/blocked are bucket MEANS, so weight them by the bucket length
      qInt += p.qLen * p.dt;
      busyInt += p.busy * p.dt;
      blockedInt += p.blocked * p.dt;
      dep += p.departures;
    }
    if (!(dt > 0) || !(r.windowLen > 0)) return null;
    per.push({
      inNode: (qInt + busyInt + blockedInt) / dt,
      busyServers: (busyInt + blockedInt) / dt,
      throughput: dep / r.windowLen,
      departures: dep,
    });
  }
  return {
    inNode: mean(per.map((x) => x.inNode)),
    busyServers: mean(per.map((x) => x.busyServers)),
    throughput: mean(per.map((x) => x.throughput)),
    departures: mean(per.map((x) => x.departures)),
  };
}

/**
 * Whether the replication set is heterogeneous — i.e. computed on DIFFERENT physics.
 *
 * The completeness guard used to sit only inside the loss formula, so `volume` and
 * `manualHours` were silently computed over an incompatible set. Measured: a network
 * with patience gave a volume of 5883 and 97.13 h/month, the same one without patience
 * 9105 and 152.1; a mixed set (2+1) produced 6957 and 115.5 — an average of two
 * different physics, +18 % to one truth and −24 % to the other, with NOT A WORD on the screen.
 *
 * The sign: a conditional field is present in only PART of the replications. The
 * conditions for its presence are TOPOLOGICAL (patience at the source; for `refusedIn`
 * and `toDlq` also the station itself: a source target with a finite input, its own
 * edge to the dead-letter queue, a reachable circulation breaker). None of them depends
 * on the random draw, so a difference across replications means different run
 * configurations, not chance. The `refusedIn`/`toDlq` flags are per station, not
 * network-wide.
 */
function repsInconsistent(reps: RunResult[]): string | null {
  if (reps.length < 2) return null;
  const keys = ['abandoned', 'refusedIn', 'toDlq'] as const;
  const ids = new Set(reps.flatMap((r) => r.stations.map((s) => s.id)));
  for (const id of ids) {
    for (const key of keys) {
      let present = 0, seen = 0;
      for (const r of reps) {
        const st = r.stations.find((s) => s.id === id);
        if (st === undefined) continue;
        seen++;
        if (st[key] !== undefined) present++;
      }
      if (seen > 0 && present > 0 && present < seen) {
        return `реплики посчитаны на РАЗНОЙ физике: у узла ${id} поле «${key}» есть в ${present} из ${seen} прогонов. Усреднять такой набор нельзя — ни время, ни объём, ни ручные часы`;
      }
    }
  }
  return null;
}

export function nodeThroughput(reps: RunResult[], id: string): number | null {
  /*
   * "return null" versus "continue" matters here. A set entirely WITHOUT telemetry
   * gives `null` either way. But a MIXED set (some replications with a series, some
   * without — it happens when replications are assembled from two runs) would, with
   * `continue`, give an average over PART of the replications disguised as an
   * average over all. That is a "survivor metric", so the denominator is checked explicitly.
   */
  const withSeries = reps.filter((r) => r.series !== undefined);
  if (withSeries.length !== reps.length) return null;
  const per: number[] = [];
  for (const r of withSeries) {
    let dep = 0;
    for (const p of r.series!) if (p.node === id) dep += p.departures;
    if (!(r.windowLen > 0)) return null;
    per.push(dep / r.windowLen);
  }
  return per.length === 0 ? null : mean(per);
}

/**
 * Mean of a station field over the replications.
 *
 * DENOMINATOR COMPLETENESS GUARD. Replications without the field used to be silently
 * skipped — and in `nodeLossPct` the numerator was averaged over 2 replications and
 * the denominator over 3. Measured on such a set: 34.91 % versus 32.96 %, with not a
 * line about it in the file. Now the field is used only if ALL replications have it.
 */
function stationMean(reps: RunResult[], id: string, pick: (s: RunResult['stations'][number]) => number | undefined): number | null {
  if (reps.length === 0) return null;
  const xs: number[] = [];
  for (const r of reps) {
    const st = r.stations.find((s) => s.id === id);
    const v = st === undefined ? undefined : pick(st);
    /*
     * THE ONLY completeness guard: a replication without the value means refusal for the WHOLE set.
     *
     * There used to be two checks here, and a mutation run showed that they made each
     * other undetectable: removing either changed nothing. The `Number.isFinite` check
     * was removed as well: all current consumers are COUNTERS (`served`, `abandoned`),
     * which do not produce NaN, so the guard protected the unreachable.
     * Bring it back TOGETHER with the first consumer that can yield NaN
     * (e.g. `rho` with a shared people pool — it is undefined there).
     */
    if (v === undefined) return null;
    xs.push(v);
  }
  return mean(xs);
}

/**
 * Loss share AT THE NODE (see `nodeLossPct`) — what the engine attributes to the node:
 *   • abandonment by impatience (`abandoned`, present only when patience is set);
 *   • admission refusal "no room" (`refusedIn`, present only when the finite
 *     capacity is at the node the source targets).
 *
 * Both terms are CONDITIONAL and independent: a network may have one, the other, both
 * or none. So a missing field means "the network has no losses of this kind", not
 * "no data": if NEITHER of the two is present, the node percentage is not exported.
 *
 * WHAT IS STILL MISSING HERE. A job that died in the DLQ is attributed to the DLQ
 * node, not to the node whose edge it left by. While the run has such losses, the node
 * percentage is not exported at all (`unattributedLoss`): in GPI a zero instead of an
 * empty field goes with `dir: 'down'` and is painted GREEN as "no losses".
 */
/*
 * A loss term the network may not have AT ALL.
 *
 * Three outcomes, not two, and they must not be confused:
 *   'value'  — ALL replications have the field, the mean is meaningful;
 *   'absent' — NONE has it: the network has no losses of this kind, which is an
 *              honest zero, not missing data;
 *   'mixed'  — some have it: the set is incomplete and MUST NOT be used.
 *
 * Writing `stationMean(...) ?? 0` would collapse 'mixed' into zero — silently
 * understating losses on a mixed set (a metric over an incomplete denominator).
 * The test "a set of replications with and without the field is refused" guards this.
 */
type Optional = { kind: 'value'; v: number } | { kind: 'absent' } | { kind: 'mixed' };

function optionalStationMean(
  reps: RunResult[],
  id: string,
  pick: (s: RunResult['stations'][number]) => number | undefined,
): Optional {
  let present = 0;
  for (const r of reps) {
    const st = r.stations.find((s) => s.id === id);
    if (st !== undefined && pick(st) !== undefined) present++;
  }
  if (present === 0) return { kind: 'absent' };
  if (present !== reps.length) return { kind: 'mixed' };
  const v = stationMean(reps, id, pick);
  return v === null ? { kind: 'mixed' } : { kind: 'value', v };
}

function nodeLossPct(reps: RunResult[], id: string): number | null {
  const ab = optionalStationMean(reps, id, (s) => s.abandoned);
  const refused = optionalStationMean(reps, id, (s) => s.refusedIn);
  const dlq = optionalStationMean(reps, id, (s) => s.toDlq);
  if (ab.kind === 'mixed' || refused.kind === 'mixed' || dlq.kind === 'mixed') return null;
  // no patience, no finite input, no dead-letter queue — there are no losses of this kind at all
  if (ab.kind === 'absent' && refused.kind === 'absent' && dlq.kind === 'absent') return null;
  const served = stationMean(reps, id, (s) => s.served);
  if (served === null) return null;
  const val = (o: Optional): number => (o.kind === 'value' ? o.v : 0);
  /*
   * THE DENOMINATOR AND THE NUMERATOR DIFFER, and that is not a slip.
   *
   * Offered to the node = served + abandoned + refused.
   * Lost = abandoned + refused + died in the DLQ. Those that died in the DLQ were
   * ALREADY served by the node — they are inside `served`; adding them to the
   * denominator too would count the same job twice, and the loss share would be
   * understated the more, the more defects the node produces.
   */
  const offered = served + val(ab) + val(refused);
  const lost = val(ab) + val(refused) + val(dlq);
  if (offered <= 0) return null;
  /*
   * A loss share of 164.1 % once reached the map. `toDlq <= served` is NOT an
   * invariant: `served` grows at the START of service, `toDlq` at the moment of death,
   * and each has its own window gate. A job started before the warm-up and dead within
   * the window gets into the numerator but not into the denominator. The defect
   * degrades continuously (99.57 % in a neighbouring window), so a plausible 90–99 %
   * would pass unnoticed.
   *
   * Clamping here would be a lie: "100 %" reads as "lost everything" while in fact the
   * counters are incomparable. Hence a refusal with a named reason — as everywhere in this file.
   */
  if (lost > offered) return null;
  return (lost / offered) * 100;
}

/**
 * LOSSES THIS METRIC DOES NOT SEE.
 *
 * `abandoned` appears at ALL stations as soon as patience is set anywhere in the
 * network (`sim.ts`, the flag is network-wide). So `lossPct` was computed as a NUMBER
 * and went to the map, while the incompleteness warning was printed only when there
 * was NO number. Measured: a node with `inputCap: 3` reported `lossPct = 0.00056 %`
 * while 18,720 of 73,391 got "no room" — **25.5 % of demand**; in a second scene 35 %
 * went to the DLQ with `lossPct = 0` at both nodes. GPI uses `dir: 'down'`, and such a
 * zero is painted GREEN as "no losses".
 *
 * Therefore: if the run knows of losses the engine did not attribute to nodes
 * (admission refusal, DLQ), the node percentage is NOT EXPORTED AT ALL. An empty
 * field with a named reason is more honest than a plausible zero.
 */
function unattributedLoss(reps: RunResult[]): { dropped: number; dlq: number } | null {
  if (reps.length === 0) return null;
  /*
   * Part of `dropped` is ATTRIBUTED to nodes (`refusedIn`) and must be subtracted —
   * otherwise an attributed loss would keep locking the export for everyone.
   *
   * Subtract PER REPLICATION, not "mean minus mean": a set where some replications
   * lack the field would give a negative remainder and silently open the gate.
   * A negative remainder is impossible by construction (the sum of refusals over nodes
   * is part of the same counter), but `Math.max` stays: if THAT equality is ever
   * broken, it is more honest to show 0 unattributed and fail on the equality lock
   * in `refused-in.test.ts` than to go negative and open the gate with a negative number.
   */
  const dropped = mean(reps.map((r) => {
    const attributed = r.stations.reduce((acc, s) => acc + (s.refusedIn ?? 0), 0);
    return Math.max(0, r.dropped - attributed);
  }));
  // the same for the dead-letter queue — subtract what is named by its source node
  const dlq = mean(reps.map((r) => {
    const attributed = r.stations.reduce((acc, s) => acc + (s.toDlq ?? 0), 0);
    return Math.max(0, r.dlqCount - attributed);
  }));
  return dropped > 0 || dlq > 0 ? { dropped, dlq } : null;
}

/**
 * The model's calendar versus the business calendar.
 *
 * `hoursPerMonth` is documented as "hours when the system WORKS", while the denominator
 * of all measurements is the model window. If nights and weekends are ALREADY modelled
 * (a shift schedule or a demand profile), the shift is counted twice. Measured:
 * understatement ×3 and ×4.286 (=720/168) in volume and in manual hours, without a
 * word on the screen.
 */
function modelHasCalendar(net: SandboxNet): string[] {
  const withShift = net.stations.filter((s) => s.staffing !== undefined).map((s) => s.id);
  const reasons: string[] = [];
  if (withShift.length > 0) reasons.push(`расписание смен у ${withShift.join(', ')}`);
  if (net.source.profile !== undefined) reasons.push('профиль спроса у источника (день/ночь)');
  const pooled = (net.resources ?? []).filter((r) => r.staffing !== undefined).map((r) => r.id);
  if (pooled.length > 0) reasons.push(`расписание людей: ${pooled.join(', ')}`);
  return reasons;
}

export interface BuildGpiMetricsArgs {
  net: SandboxNet;
  /** raw replications of THE run shown on the screen */
  reps: RunResult[];
  meta: RunExportMeta;
  cal: GpiCalibration;
  slot: GpiMetricsSlot;
  /** measurement timestamp; passed in from outside to keep the module deterministic */
  measuredAt?: string;
}

/**
 * Builds node metrics for the patch. A pure function: the same replications and the
 * same calibration give the same file (a bit-for-bit lock in the tests).
 *
 * Throws on an invalid calibration and on an empty replication set: "building
 * metrics without a measurement" is exactly that plausible-looking screen.
 */
export function buildGpiMetrics(args: BuildGpiMetricsArgs): GpiMetricsPayload {
  const { net, reps, meta, cal, slot } = args;
  const err = calibrationError(cal);
  if (err !== null) throw new Error(`калибровка не задана — ${err}`);
  if (reps.length === 0) throw new Error('метрики без прогона не собираются: сначала прогон, потом выгрузка чисел');

  const upm = unitsPerMonth(cal);
  const ids = [...businessNodeIds(net)];
  const byNode: Record<string, GpiNodeMetrics> = {};
  const notMeasured: string[] = [];

  // A heterogeneous replication set poisons ALL quantities, not only losses
  const inconsistent = repsInconsistent(reps);

  const noVolume: string[] = [];
  const noLoss: string[] = [];
  const notManual: string[] = [];
  const noManualData: string[] = [];
  const noTime: string[] = [];
  const tooFew: string[] = [];
  const revisited: string[] = [];

  const unattributed = unattributedLoss(reps);
  const calendar = modelHasCalendar(net);
  // system output = how many JOBS the business passes; the node volume counts VISITS
  const systemThroughput = mean(reps.map((r) => r.throughput));

  for (const id of ids) {
    const obs = nodeObservables(reps, id);

    /*
     * A NODE NO JOB EVER REACHED. `Wq` of an untouched station is `meanOf([]) = 0`,
     * not `undefined`, so the "time" would be 0 + τ from the config. Measured: a node
     * without incoming edges went to the map as "42 min / operation" and "0 h/month of
     * manual labour" — work that never happened looked measured.
     *
     * The same threshold also covers a "rare branch": 19 observations are not a
     * measurement but an anecdote, and the global "nothing to measure on" sign does not
     * see it (it looks at the flow into the Sink as a whole).
     */
    if (inconsistent !== null) {
      byNode[id] = { time: null, volume: null, lossPct: null, manualHours: null, cost: null };
      continue;
    }
    const served = stationMean(reps, id, (s) => s.served) ?? 0;
    const abandoned = stationMean(reps, id, (s) => s.abandoned) ?? 0;
    if (obs === null || served + abandoned < GPI_NODE_MIN_OBSERVATIONS || !(obs.throughput > 0)) {
      byNode[id] = { time: null, volume: null, lossPct: null, manualHours: null, cost: null };
      if (obs === null) noVolume.push(id);
      else tooFew.push(`${id} (${Math.round(served + abandoned)})`);
      continue;
    }

    /*
     * TIME = TIME OF A SUCCESSFUL OPERATION. The GPI card is called "Time / operation,
     * min", and that is exactly the question it must answer.
     *
     * Formula: waiting of those who were served + actual time on the server (including
     * blocking at the output — the job is still in the node). BOTH terms come from the
     * MEASUREMENT: `Wq` is the waiting series, service is the occupancy integral divided
     * by the number served. No term uses the config, so the time is never "half measured".
     *
     * WHY NOT LITTLE'S LAW. Both earlier versions answered the wrong question.
     * Measured (seed 4242, window 40,000, mu=1, reference = Wq + actual service):
     *
     *   lambda/patience | left  | operation | L/output | L/entered
     *   0.9 / 0.3       | 41 %  |  1.0402   | +18.4 %  |  -30.2 %
     *   1.6 / 0.3       | 56 %  |  1.0722   | +32.7 %  |  -41.8 %
     *   2.5 / 0.2       | 68 %  |  1.0534   | +38.7 %  |  -56.2 %
     *   3.0 / 0.1       | 74 %  |  1.0213   | +26.2 %  |  -66.6 %
     *   no patience     |  0 %  | 15.0287   |  -0.0 %  |   -0.0 %
     *
     * `L/output` mixed populations (numerator — everyone, denominator — survivors) and
     * overstated; `L/entered` is honest as a quantity but UNDERSTATED by up to 66 %, i.e.
     * it painted over the bottleneck — an error in the dangerous direction. Without
     * abandonment all three formulas agree to the last digit.
     *
     * LIMIT, stated out loud: this is a metric OVER THOSE WHO WERE SERVED. Whoever left
     * without being served is not in it, and under strong impatience the node looks
     * faster than the client experiences it. A line about this goes to `notMeasured`.
     */
    const wq = stationMean(reps, id, (s) => s.Wq);
    const windowLen = mean(reps.map((r) => r.windowLen));
    // actual service per ONE served job; busyServers already includes blocking.
    // A node with `served = 0` used to send "10.3 min / operation" to the map — the mean
    // waiting of those who LEFT, none of whom received the operation. The observation
    // threshold let it through: 55 abandoned jobs are observations too.
    const svcPerServed = served > 0 ? (obs.busyServers * windowLen) / served : null;
    const time = wq === null || svcPerServed === null ? null : (wq + svcPerServed) * cal.minutesPerUnit;
    const volume = obs.throughput * upm;
    // visits versus jobs: a rework loop makes the node volume larger than the system one
    if (systemThroughput > 0 && obs.throughput > systemThroughput * 1.02) revisited.push(id);

    // losses: only where the engine attributes them to the node AND there are no unattributed losses
    const lossPct = unattributed === null ? nodeLossPct(reps, id) : null;
    if (lossPct === null) noLoss.push(id);

    let manualHours: number | null = null;
    if (net.business?.[id]?.manual === true) {
      // occupancy includes BLOCKING: a person holding finished work in front of a closed
      // door is busy. Dedicated servers used to lose it while the pool did not: measured
      // 105.6 versus 168.0 h/month on the very same physics
      manualHours = obs.busyServers * cal.hoursPerMonth;
    } else {
      notManual.push(id);
    }

    const fin = (x: number | null): number | null => (x === null || !Number.isFinite(x) ? null : x);
    byNode[id] = {
      time: orNull(fin(time)), volume: orNull(fin(volume)), lossPct: orNull(fin(lossPct)),
      manualHours: orNull(fin(manualHours)), cost: null,
    };
    if (byNode[id]!.time === null) noTime.push(id);
  }

  if (tooFew.length > 0) {
    notMeasured.push(
      `узлы без чисел (наблюдений меньше ${GPI_NODE_MIN_OBSERVATIONS}): ${tooFew.join(', ')} — по такой горстке нельзя судить ни о времени, ни о загрузке; узел с НУЛЁМ заявок раньше получал время из настройки модели и выглядел измеренным`,
    );
  }
  if (calendar.length > 0) {
    notMeasured.push(
      `⚠ КАЛЕНДАРЬ УЖЕ В МОДЕЛИ (${calendar.join('; ')}): «часов в месяце» здесь обязано быть КАЛЕНДАРНЫМ числом (для месяца ≈720), иначе смена учтётся дважды и «/мес» занижается в разы`,
    );
  }
  if (unattributed !== null) {
    notMeasured.push(
      `потери НЕ выгружены ни у одного узла: в прогоне остались потери, которые движок не смог назвать по узлу — отказ, где отказал не узел, а развилка или дорога: ${unattributed.dropped.toFixed(1)}/репл.; гибель, ушедшая в мёртвую очередь с дороги: ${unattributed.dlq.toFixed(1)}/репл. Узловой процент показал бы «почти ноль» там, где теряется заметная доля спроса`,
    );
  }
  if (revisited.length > 0) {
    notMeasured.push(
      `объём у ${revisited.join(', ')} — это ВИЗИТЫ, а не заявки: через узел проходят повторные заходы (возврат на доработку), поэтому число больше, чем заявок у бизнеса (${roundForGpi(systemThroughput * upm)} шт/мес)`,
    );
  }
  if (inconsistent !== null) {
    notMeasured.push(`числа не выгружены НИ У ОДНОГО узла: ${inconsistent}`);
  }
  if (noTime.length > 0) {
    notMeasured.push(`время не измерено у ${noTime.join(', ')}: закон Литтла не дал конечного числа (проверьте калибровку и поток через узел)`);
  }
  if (noVolume.length > 0) {
    notMeasured.push(
      `объём не измерен у ${noVolume.join(', ')}: прогон без ряда телеметрии — объём считается по РЕАЛЬНОМУ выходу узла, а не по «взято в обслуживание»`,
    );
  }
  if (noLoss.length > 0 && unattributed === null) {
    notMeasured.push(
      `потери не измерены у ${noLoss.join(', ')}: в этой сети нет ни одного вида потерь, который движок относит к узлу (уход не дождавшись, отказ «мест нет», гибель в мёртвой очереди). Пусто здесь означает «неизвестно», а не «потерь нет»`,
    );
  }
  if (notManual.length > 0) {
    notMeasured.push(
      `ручные часы не выгружены у ${notManual.join(', ')}: не отмечено «работу делают люди» — прибор модели это и оператор, и бот, и различить их движок не может`,
    );
  }
  if (noManualData.length > 0) {
    notMeasured.push(`ручные часы не измерены у ${noManualData.join(', ')}: загрузка узла не определена (общий пул людей без данных)`);
  }
  notMeasured.push('деньги (₾/мес) не выгружаются: ставки модели условные, у GPI — настоящие лари; решение владельца');
  notMeasured.push(
    'время — это длительность УСПЕШНОЙ операции (ожидание дождавшихся + фактическое время на приборе, оба из замера). Метрика ПО ДОЖДАВШИМСЯ: тот, кто ушёл не дождавшись, в неё не входит, поэтому при большом нетерпении узел выглядит быстрее, чем его переживает клиент',
  );

  const calibration = { ...cal, unitsPerMonth: upm };
  const provenance: GpiMetricsProvenance = {
    tool: 'ops-architect',
    engineVersion: ENGINE_VERSION,
    netHash: hashNetwork(toNetworkCfg(net)),
    seed: meta.seed,
    replications: reps.length,
    warmup: meta.warmup,
    horizon: meta.horizon,
    ...(meta.telemetryBucket !== undefined ? { telemetryBucket: meta.telemetryBucket } : {}),
    ...(meta.source !== undefined ? { source: meta.source } : {}),
    ...(args.measuredAt !== undefined ? { measuredAt: args.measuredAt } : {}),
  };

  return {
    slot,
    calibration,
    provenance,
    provenanceLine: provenanceLine(provenance, calibration),
    byNode,
    notMeasured,
  };
}

/**
 * WHY THERE WILL BE NO NUMBERS — as a pure function, not a condition inside JSX.
 *
 * A refusal text living in the markup is checked by nothing — the panel could print
 * "the numbers will be sent" over a file without numbers, and no test would go red.
 *
 * Three refusals, each naming its REASON:
 *  • there is no run (or the network was edited — the store sets `result: null`):
 *    numbers about another network are worse than no numbers;
 *  • the calibration is not entered or invalid (there is no default — see the file header);
 *  • "nothing to measure on" (`scarce`): exporting a measurement about which the tool
 *    itself says "too few observations" means sending noise to a manager's map —
 *    and GPI has no place for such a note.
 *
 * `null` — no obstacles, the numbers can be built.
 */
export function metricsBlockReason(args: {
  /** whether there is a fresh run result (`result !== null` in the store) */
  hasResult: boolean;
  /** the "nothing to measure on" sign from the run result */
  scarce: { observed: number; perReplication: number; threshold: number } | null;
  /** raw strings of the calibration fields — an empty string = the field is not filled in */
  raw: { minutesPerUnit: string; hoursPerMonth: string };
}): string | null {
  if (!args.hasResult) return 'прогона нет или сеть правилась после него — нажмите ▶ Прогон';
  if (args.raw.minutesPerUnit.trim() === '' || args.raw.hoursPerMonth.trim() === '') {
    return 'калибровка не задана — введите «1 ед. модели = … мин» и «часов в месяце»';
  }
  const err = calibrationError({
    minutesPerUnit: parseCalibrationField(args.raw.minutesPerUnit),
    hoursPerMonth: parseCalibrationField(args.raw.hoursPerMonth),
  });
  if (err !== null) return err;
  if (args.scarce !== null) {
    return `мерить не на чем: дошло ${args.scarce.observed} (${args.scarce.perReplication.toFixed(1)}/репл. при пороге ${args.scarce.threshold}) — увеличьте окно или репликации`;
  }
  return null;
}

/**
 * Human-readable provenance line — ONE function for the builder screen and for the
 * caption in GPI, so that "which run produced this" reads the same in both products.
 */
export function provenanceLine(p: GpiMetricsProvenance, cal: GpiMetricsPayload['calibration']): string {
  const parts = [
    `конструктор (движок ${p.engineVersion})`,
    `сид ${p.seed}`,
    `окно ${p.horizon}`,
    `прогрев ${p.warmup}`,
    `репликаций ${p.replications}`,
    `1 ед. модели = ${cal.minutesPerUnit} мин`,
    `${cal.hoursPerMonth} ч/мес`,
    `сеть ${p.netHash}`,
  ];
  if (p.measuredAt !== undefined) parts.push(`замер ${p.measuredAt}`);
  return parts.join(' · ');
}
