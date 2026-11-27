/**
 * Payroll from people and shifts — rate × paid time of each person, over the run window.
 *
 *   • a step's own people (not the pool): mean headcount over the step's shifts (`staffing`; no shifts — `servers`) × window × the step's
 *     rate (`station.rate` — per time unit of one person);
 *   • pool people: share of time ON SHIFT × probability of showing up (`presence`) × window × the person's rate (`resource.rate`);
 *     "on-call" duty is NOT counted as paid time (a rule of the tool — named in the breakdown);
 *   • no rate — the training "server price" (`costPerServer`) is used and the row is flagged as "rate not set".
 *
 * Previously "servers" were costed as Σ servers × costPerServer × window: ignoring shifts (an 8-of-24 h shift cost a full day) and
 * counting servers of pool steps that the engine does not read (pool people cost nothing). Numbers come only from the model.
 */
import type { SandboxNet } from './sandbox.js';
import { expandHidden } from './meeting.js';
import { expandBreaks } from '@ops/core';

export interface PayrollLine {
  /** id of the step or of the pool person */
  id: string;
  kind: 'station' | 'person';
  label: string;
  /** paid time over the window (person time units) */
  paid: number;
  /** rate per time unit */
  rate: number;
  /** own rate (true) or the training server price (false) */
  rateKnown: boolean;
  cost: number;
}

export interface Payroll {
  total: number;
  lines: PayrollLine[];
  /** how many rows use the training rate */
  unknownRates: number;
  /** whether pool people have "on-call" duty (unpaid — a rule of the tool) */
  onCallUnpaid: boolean;
  /** external pool executors (not in payroll — their price is in the contract) */
  externalSkipped: string[];
}

type Step = { until: number; servers: number; presence?: number; onCall?: unknown };

/**
 * Paid time is the integral of the schedule over the ACTUAL window [from, from + window], as in the
 * engine (`packages/core/src/staffing.ts`: phase t mod period; a step holds while phase < until; after the last step
 * to the end of the period — 0; WITHOUT a period the schedule is one-off — 0 forever after the last step). The mean
 * share per period was wrong on a window that is not a multiple of the period (by up to 25 %) and on a one-off shift (it paid for an empty window).
 */
export function scheduleIntegral(steps: readonly Step[], period: number | undefined, from: number, to: number, w: (s: Step) => number): number {
  if (!(to > from) || steps.length === 0) return 0;
  // F(x) — ∫ from 0 to x in the one-off reading (x ≥ 0)
  const once = (x: number): number => {
    let prev = 0;
    let acc = 0;
    for (const st of steps) {
      const hi = Math.min(st.until, x);
      if (hi > prev) acc += w(st) * (hi - prev);
      prev = st.until;
      if (prev >= x) break;
    }
    return acc;
  };
  if (period === undefined || !(period > 0)) return once(Math.max(0, to)) - once(Math.max(0, from));
  const full = once(period);
  const G = (t: number): number => {
    const k = Math.floor(t / period);
    return k * full + once(t - k * period);
  };
  return G(to) - G(from);
}

/**
 * Mean rate of a person (weighted by paid time) — the "server" price in the optimal-load
 * hint. No rates — the training server price; no people — the same.
 */
export function meanRate(net: SandboxNet, fallbackRate: number, from: number, window: number): { rate: number; known: boolean } {
  // weights are paid time over the run window (shifts!), not over an arbitrary segment
  const p = payroll(net, window, fallbackRate, from);
  const paid = p.lines.reduce((a, l) => a + l.paid, 0);
  if (!(paid > 0) || p.unknownRates === p.lines.length) return { rate: fallbackRate, known: false };
  return { rate: p.total / paid, known: p.unknownRates === 0 };
}

/** Payroll over the window [from, from + window] (model time units; from is the warm-up). `fallbackRate` is the training server price. */
export function payroll(net: SandboxNet, window: number, fallbackRate: number, from = 0): Payroll {
  // an approver from the pool works even when every step has its own people: payroll is computed on the expanded network
  net = expandHidden(net);
  const lines: PayrollLine[] = [];
  const to = from + window;
  const usesPoolNet = net.stations.some((s) => s.staffedBy === 'pool');
  for (const st of net.stations) {
    if (st.staffedBy === 'pool') continue; // the engine does not read the people of a pool step — we pay the pool people
    const paid = st.staffing === undefined || st.staffing.steps.length === 0
      ? st.servers * window
      // a break (lunch) uses the same steps as the engine: nobody is there during lunch, so nobody is paid
      : scheduleIntegral(expandBreaks(st.staffing).steps, st.staffing.period, from, to, (x) => Math.max(0, x.servers));
    const rateKnown = st.rate !== undefined;
    const rate = st.rate ?? fallbackRate;
    lines.push({ id: st.id, kind: 'station', label: st.label?.trim() || st.id, paid, rate, rateKnown, cost: paid * rate });
  }
  let onCallUnpaid = false;
  const externalSkipped: string[] = [];
  if (usesPoolNet) {
    for (const r of net.resources ?? []) {
      // an external executor is not our payroll (its price is the contract with the participant, not rate × shifts)
      if (r.external !== undefined) { externalSkipped.push(r.label?.trim() || r.id); continue; }
      const paid = r.staffing === undefined || r.staffing.steps.length === 0
        ? window
        : scheduleIntegral(expandBreaks(r.staffing).steps, r.staffing.period, from, to, (x) => (x.servers > 0 ? (x.presence ?? 1) : 0));
      if ((r.staffing?.steps ?? []).some((s) => s.servers <= 0 && s.onCall !== undefined)) onCallUnpaid = true;
      // by owner decision, a pool agent without a rate has payroll 0 (not a person; a subscription is set via rate)
      const agentFree = r.executorType === 'agent' && r.rate === undefined;
      const rateKnown = r.rate !== undefined || agentFree;
      const rate = r.rate ?? (agentFree ? 0 : fallbackRate);
      lines.push({ id: r.id, kind: 'person', label: r.label?.trim() || r.id, paid, rate, rateKnown, cost: paid * rate });
    }
  }
  return {
    total: lines.reduce((a, l) => a + l.cost, 0),
    lines,
    unknownRates: lines.filter((l) => !l.rateKnown).length,
    onCallUnpaid,
    externalSkipped,
  };
}
