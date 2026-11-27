/**
 * A stand-up meeting as a decision window: a property of a step, not a drawn node.
 *
 * After the step some jobs need a decision that is made only at the meeting: it runs with period `period`,
 * the first one at moment `at` (for example, once every 24 h at 10:00), and the decision is ready `mean` after it starts.
 * Everything accumulated before the meeting waits for it and leaves ALL AT ONCE — that is the price of a "once a day" rhythm.
 *
 * ⚠ Limitations: the engine's series and event log record steps only, so waiting for the meeting is not
 * visible on the heatmap, in the "bottleneck" or in the run record — it is in the meeting summary; the step formula does not know about it.
 *
 * The engine is not changed: before a run the network is expanded — every edge of the step is split into "straight on"
 * (share × (1 − p)) and "via the meeting" (share × p) with a hidden "road" batch that has a release schedule
 * (a scheduled batch leaves all at once). Shares by class and by tag are scaled the same way, and sums are preserved.
 */
import type { RunResult } from '@ops/core';
import type { SandboxEdge, SandboxNet, SandboxTransit } from './sandbox.js';
import { expandApprovals } from './approval.js';

export interface SandboxMeeting {
  /** share of jobs that need a meeting decision after the step, (0; 1] */
  share: number;
  /** how often the meeting runs, time units (> 0): 24 — once a day when the unit is hours */
  period: number;
  /** when the first meeting is (0 ≤ at < period): 10 — at 10:00 when the unit is hours */
  at: number;
  /** how long after the meeting starts the decision is ready (> 0) */
  mean: number;
}

const MARK = '~планёрка~';

export const meetingNodeId = (stationId: string, i: number): string => `${stationId}${MARK}${i}`;

export function meetingOwner(nodeId: string): string | null {
  const at = nodeId.indexOf(MARK);
  return at < 0 ? null : nodeId.slice(0, at);
}

export const hasMeetings = (net: SandboxNet): boolean => net.stations.some((s) => s.meeting !== undefined);

const scale = (r: Record<string, number> | undefined, k: number): Record<string, number> | undefined =>
  (r === undefined ? undefined : Object.fromEntries(Object.entries(r).map(([c, v]) => [c, v * k])));

function splitEdge(e: SandboxEdge, k: number, to: string, keepKey: boolean): SandboxEdge {
  const pc = scale(e.probByClass, k);
  const pt = scale(e.probByTag, k);
  return {
    to,
    prob: e.prob * k,
    ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
    ...(pc !== undefined ? { probByClass: pc } : {}),
    ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
    ...(e.tag !== undefined ? { tag: e.tag } : {}),
    ...(pt !== undefined ? { probByTag: pt } : {}),
    ...(keepKey && e.key !== undefined ? { key: e.key } : {}),
  };
}

/** Expands meetings; without them — the same object. */
export function expandMeetings(net: SandboxNet): SandboxNet {
  if (!hasMeetings(net)) return net;
  const extra: SandboxTransit[] = [];
  const stations = net.stations.map((st) => {
    const m = st.meeting;
    if (m === undefined) return st;
    const { meeting: _m, ...rest } = st;
    const out: SandboxEdge[] = [];
    st.out.forEach((e, i) => {
      const via = meetingNodeId(st.id, i);
      if (m.share < 1) out.push(splitEdge(e, 1 - m.share, e.to, true));
      out.push(splitEdge(e, m.share, via, false));
      extra.push({
        id: via,
        label: `Планёрка после «${st.label?.trim() || st.id}»`,
        meanTime: m.mean,
        cv: 0,
        batch: { period: m.period, offset: m.at },
        out: [{ to: e.to, prob: 1 }],
      });
    });
    return { ...rest, out };
  });
  return { ...net, stations, transits: [...(net.transits ?? []), ...extra] };
}

/**
 * All hidden nodes at once: approvals and meetings. Everyone who checks the network against what the engine runs (assembly,
 * estimates, series, payroll) must call THIS function: every consumer that skipped it either crashed or gave wrong results.
 */
export function expandHidden(net: SandboxNet): SandboxNet {
  return expandMeetings(expandApprovals(net));
}

export interface MeetingSummary {
  station: string;
  label: string;
  period: number;
  at: number;
  /** how many decisions went through the meeting over the window */
  decided: number;
  /** how many meetings there were over the window (window length ÷ period) */
  meetings: number;
  /** average decisions per meeting */
  perMeeting: number;
  /** mean time from the end of the step to the decision (waiting for the meeting + `mean`) */
  waitMean: number;
  /** share of all job time in the system (mean number in the system × window) consumed by waiting for the meeting */
  leadShare: number;
}

/** Meeting summary of a run — from the engine only (metrics of the hidden batches). */
export function meetingSummary(net: SandboxNet, r: RunResult): MeetingSummary[] {
  const out: MeetingSummary[] = [];
  // the denominator is all job time in the system over the window (mean number in the system × window), not
  // "departed × lead time": with losses and stuck jobs the latter gave 972 %
  const totalTime = r.Lsystem * r.windowLen;
  for (const st of net.stations) {
    const m = st.meeting;
    if (m === undefined) continue;
    const nodes = st.out.map((_, i) => r.transits?.find((x) => x.id === meetingNodeId(st.id, i))).filter((x) => x !== undefined);
    const decided = nodes.reduce((a, x) => a + x!.exited, 0);
    // all meetings of the window (empty ones too): window length ÷ period — counting by batches would see only meetings with decisions
    const meetings = r.windowLen / m.period;
    const waitMean = decided > 0 ? nodes.reduce((a, x) => a + x!.exited * x!.meanTime, 0) / decided : NaN;
    out.push({
      station: st.id,
      label: st.label?.trim() || st.id,
      period: m.period,
      at: m.at,
      decided,
      meetings,
      perMeeting: meetings > 0 ? decided / meetings : NaN,
      waitMean,
      leadShare: totalTime > 0 && Number.isFinite(waitMean) ? (decided * waitMean) / totalTime : NaN,
    });
  }
  return out;
}

export function meetingSummaryMean(net: SandboxNet, reps: readonly RunResult[]): MeetingSummary[] {
  const each = reps.map((r) => meetingSummary(net, r));
  if (each.length === 0) return [];
  const avg = (i: number, f: (x: MeetingSummary) => number): number => {
    const xs = each.map((e) => f(e[i]!)).filter((v) => Number.isFinite(v));
    return xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
  };
  return each[0]!.map((first, i) => ({
    ...first,
    decided: avg(i, (x) => x.decided),
    meetings: avg(i, (x) => x.meetings),
    perMeeting: avg(i, (x) => x.perMeeting),
    waitMean: avg(i, (x) => x.waitMean),
    leadShare: avg(i, (x) => x.leadShare),
  }));
}
