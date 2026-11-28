/**
 * Approval as a property of a step, not a separately drawn step.
 *
 * The step declares: what share of requests needs approval after it, WHO approves (a pool person — with their own
 * shifts, presence and main work) and how long it takes. The engine is unchanged: before a run the network is
 * EXPANDED into an ordinary one — each edge of the step is split into "straight on" (share × (1 − p)) and "via
 * approval" (share × p) with a hidden approval step run by the approver. Shares by request class and by tag are
 * scaled the same way, so all share sums are preserved and the route after approval is the same as without it.
 *
 * A stated limitation: an edge with retries cannot carry an approval — the retry belongs to the step, and moving
 * it across the approval would change its meaning.
 */
import type { RunResult } from '@ops/core';
import type { SandboxEdge, SandboxNet, SandboxStation } from './sandbox.js';
import { expandAgents } from './agent.js';

export interface SandboxApproval {
  /** share of requests that need approval after the step, (0; 1] */
  share: number;
  /** id of the pool person who approves */
  by: string;
  /** mean duration of the approval itself, time units (> 0) */
  mean: number;
  /** spread of the approval time (cv ≥ 0); default 1 */
  cv?: number;
}

const MARK = '~согласование~';

/** id of the hidden approval step after step `stationId` on its `i`-th edge */
export const approvalNodeId = (stationId: string, i: number): string => `${stationId}${MARK}${i}`;

/** is this a hidden approval step? → id of the step it follows */
export function approvalOwner(nodeId: string): string | null {
  const at = nodeId.indexOf(MARK);
  return at < 0 ? null : nodeId.slice(0, at);
}

export const hasApprovals = (net: SandboxNet): boolean => net.stations.some((s) => s.approval !== undefined);

const scale = (r: Record<string, number> | undefined, k: number): Record<string, number> | undefined =>
  (r === undefined ? undefined : Object.fromEntries(Object.entries(r).map(([c, v]) => [c, v * k])));

/** An edge with the same conditions (classes, windows, tag) but with shares × k and a different target. */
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

/**
 * Expansion: a network without `approval` is the same network (the same object). Otherwise — a new network with
 * hidden approval steps and the approver's skills on them. Checks (share, person, retries) live in
 * `validateSandbox`; this function only builds.
 */
export function expandApprovals(net: SandboxNet): SandboxNet {
  // an agent on a step is expanded FIRST — everyone who sees the expanded network (engine, event estimate, overlay,
  // payroll) sees it too; without agents it is the same object
  net = expandAgents(net);
  if (!hasApprovals(net)) return net;
  const extra: SandboxStation[] = [];
  const skillsOf = new Map<string, string[]>();
  const stations = net.stations.map((st) => {
    const a = st.approval;
    if (a === undefined) return st;
    const { approval: _a, ...rest } = st;
    const out: SandboxEdge[] = [];
    st.out.forEach((e, i) => {
      const via = approvalNodeId(st.id, i);
      if (a.share < 1) out.push(splitEdge(e, 1 - a.share, e.to, true));
      out.push(splitEdge(e, a.share, via, false));
      extra.push({
        id: via,
        label: `Согласование после «${st.label?.trim() || st.id}»`,
        serviceMean: a.mean,
        serviceCv: a.cv ?? 1,
        // the spread shape is the same as the step's; otherwise "gamma everywhere" would silently leave the approval
        // lognormal and the assumption list would not see it
        ...(st.shape !== undefined ? { shape: st.shape } : {}),
        servers: 1,
        staffedBy: 'pool',
        out: [{ to: e.to, prob: 1 }],
      });
      skillsOf.set(a.by, [...(skillsOf.get(a.by) ?? []), via]);
    });
    return { ...rest, out };
  });
  const resources = (net.resources ?? []).map((r) => {
    const add = skillsOf.get(r.id);
    if (add === undefined) return r;
    return { ...r, skills: { ...r.skills, ...Object.fromEntries(add.map((id) => [id, 1])) } };
  });
  return { ...net, stations: [...stations, ...extra], ...(net.resources !== undefined ? { resources } : {}) };
}

/** Approval summary after one step (a single replication or the mean over replications). */
export interface ApprovalSummary {
  station: string;
  label: string;
  /** who approves */
  by: string;
  byLabel: string;
  /** how many requests passed approval within the window */
  approved: number;
  /** mean wait for the approver (before the approval starts) per approved request */
  waitMean: number;
  /** mean total time in approval (wait + the approval itself) */
  timeMean: number;
  /** share of all request time in the system consumed by this approval */
  leadShare: number;
  /** approver utilisation (all of their work, not only approvals); NaN — undefined */
  approverUtil: number;
}

/**
 * Approval summaries of a run. Numbers come from the engine only: the wait and the approved count are metrics of
 * the hidden steps, the approval time itself is the configured mean (the approver's speed is 1), utilisation is
 * the person's metric. Share of the path = Σ (approved × time in approval) ÷ total request time in the system.
 */
export function approvalSummary(net: SandboxNet, r: RunResult): ApprovalSummary[] {
  const out: ApprovalSummary[] = [];
  // all request time in the system over the window, not "departed × lead time"
  const totalTime = r.Lsystem * r.windowLen;
  for (const st of net.stations) {
    const a = st.approval;
    if (a === undefined) continue;
    const nodes = st.out.map((_, i) => r.stations.find((x) => x.id === approvalNodeId(st.id, i))).filter((x) => x !== undefined);
    const approved = nodes.reduce((acc, x) => acc + x!.served, 0);
    const waitMean = approved > 0 ? nodes.reduce((acc, x) => acc + x!.served * x!.Wq, 0) / approved : NaN;
    const timeMean = Number.isFinite(waitMean) ? waitMean + a.mean : NaN;
    const who = (net.resources ?? []).find((x) => x.id === a.by);
    const util = r.resources?.find((x) => x.id === a.by)?.utilization;
    out.push({
      station: st.id,
      label: st.label?.trim() || st.id,
      by: a.by,
      byLabel: who?.label?.trim() || a.by,
      approved,
      waitMean,
      timeMean,
      leadShare: totalTime > 0 && Number.isFinite(timeMean) ? (approved * timeMean) / totalTime : NaN,
      approverUtil: util ?? NaN,
    });
  }
  return out;
}

/** Mean of the summaries over replications (like the other run summaries). */
export function approvalSummaryMean(net: SandboxNet, reps: readonly RunResult[]): ApprovalSummary[] {
  const each = reps.map((r) => approvalSummary(net, r));
  if (each.length === 0) return [];
  const avg = (i: number, f: (x: ApprovalSummary) => number): number => {
    const xs = each.map((e) => f(e[i]!)).filter((v) => Number.isFinite(v));
    return xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
  };
  return each[0]!.map((first, i) => ({
    ...first,
    approved: avg(i, (x) => x.approved),
    waitMean: avg(i, (x) => x.waitMean),
    timeMean: avg(i, (x) => x.timeMean),
    leadShare: avg(i, (x) => x.leadShare),
    approverUtil: avg(i, (x) => x.approverUtil),
  }));
}

/**
 * Human-readable node name — a hidden step is titled "согласование после «…»" (approval after "…") instead of the
 * raw id `B~согласование~0`. Without a network — derived from the owner step's id.
 */
export function nodeTitle(id: string, net?: SandboxNet): string {
  // a hidden meeting step — handled the same way
  const mAt = id.indexOf('~планёрка~');
  if (mAt >= 0) {
    const ms = net?.stations.find((s) => s.id === id.slice(0, mAt));
    return `планёрка после «${ms?.label?.trim() || id.slice(0, mAt)}»`;
  }
  const owner = approvalOwner(id);
  if (owner === null) return net?.stations.find((s) => s.id === id)?.label?.trim() || id;
  const st = net?.stations.find((s) => s.id === owner);
  return `согласование после «${st?.label?.trim() || owner}»`;
}
