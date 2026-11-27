/**
 * Heat map over time: a recording of a run by time-series buckets.
 *
 * PURE functions, no React. Two principles this exists for:
 *
 * 1. **Colour and size are DIFFERENT channels.** Red stands for the utilization ρ (the node
 *    works at its limit), the indicator thickness for the queue length Lq (how much piled up).
 *    These are different things: a node with ρ=0.95 and a short buffer is hot but has almost no queue.
 * 2. **Colour is not the only carrier of meaning** (WCAG 1.4.1): every level has a
 *    glyph and a hatch pattern, so the map reads without telling red from green.
 */
import type { RunResult, SeriesPoint } from '@ops/core';

export type HeatLevel = 0 | 1 | 2 | 3 | 4;

export interface HeatStyle {
  level: HeatLevel;
  color: string;
  /** non-colour channel: level glyph (the primary one — readable in black and white) */
  mark: string;
  /** non-colour channel: fill hatch pattern */
  pattern: 'none' | 'sparse' | 'diagonal' | 'dense' | 'solid';
  label: string;
}

/**
 * The thresholds 0.6/0.8/0.9 are the same as in `rhoColor` in StationNode.
 * Level 4 is added on top of that scale: `ρ ≥ 1` is not "very busy" but the
 * ABSENCE of a steady state — the queue grows without bound. It must not be mixed
 * with 0.95, or a frame cannot tell "full" from "diverging".
 */
const HEAT: readonly HeatStyle[] = [
  { level: 0, color: '#16a34a', mark: '·', pattern: 'none', label: 'запас есть' },
  { level: 1, color: '#eab308', mark: '▪', pattern: 'sparse', label: 'загружен' },
  { level: 2, color: '#f59e0b', mark: '▲', pattern: 'diagonal', label: 'на пределе' },
  { level: 3, color: '#ef4444', mark: '⛔', pattern: 'dense', label: 'насыщен' },
  { level: 4, color: '#7f1d1d', mark: '∞', pattern: 'solid', label: 'расходится (ρ≥1)' },
];

/** No data is NOT "all good" and not "all bad". A separate state. */
/**
 * The level colour used to serve both as the border and as the TEXT of node metrics, and
 * "has slack" (#16a34a) on white gives 3.30:1 — below the 4.5:1 threshold for text.
 * 3:1 is enough for a border and a glyph (WCAG 1.4.11), not for text. The tokens below
 * are measured (styles.css): 6.76 / 4.79 / 6.21 / 6.66:1.
 */
export const HEAT_TEXT: readonly string[] = [
  'var(--good-text)', 'var(--caution-text)', 'var(--warn-text)', 'var(--crit-text)', 'var(--crit-text)',
];

/** TEXT colour for a level: chosen by level, not by fill. */
export function heatTextColor(level: number | undefined): string | undefined {
  return level === undefined ? undefined : HEAT_TEXT[level] ?? undefined;
}

export const HEAT_UNKNOWN: HeatStyle = {
  level: 0,
  color: '#94a3b8',
  mark: '—',
  pattern: 'none',
  label: 'нет данных',
};

export function heatOf(rho: number): HeatStyle {
  if (Number.isNaN(rho)) return HEAT_UNKNOWN;
  if (rho >= 1) return HEAT[4]!; // including +Infinity
  if (rho >= 0.9) return HEAT[3]!;
  if (rho >= 0.8) return HEAT[2]!;
  if (rho >= 0.6) return HEAT[1]!;
  if (rho < 0) return HEAT_UNKNOWN;
  return HEAT[0]!;
}

export const HEAT_LEGEND = HEAT;

export interface HeatFrameNode {
  id: string;
  /** service: busy / servers */
  rho: number;
  /**
   * OCCUPANCY of the node: `(busy + blocked) / servers`. This is what colours the node.
   * A server blocked at its output is not free — it holds a finished entity and
   * takes no one. While the colour used `busy` alone, a blocked node (the true
   * bottleneck) glowed green "has slack" in 98 frames out of 100.
   */
  utilization: number;
  /** share of servers standing blocked */
  blocked: number;
  /** mean queue length over the bucket */
  qLen: number;
  busy: number;
  arrivals: number;
  departures: number;
}

export interface HeatFrame {
  /** left edge of the bucket */
  t: number;
  dt: number;
  nodes: HeatFrameNode[];
}

/**
 * Time series → recording frames. `servers` is needed to get ρ: the series holds the
 * absolute number of busy servers, and dividing it by the server count is the job
 * of whoever knows the configuration, not of the engine.
 */
export function buildTimeline(result: RunResult, servers: Record<string, number>): HeatFrame[] {
  const series: SeriesPoint[] = result.series ?? [];
  const byTime = new Map<number, HeatFrame>();
  const seen = new Set<string>();
  for (const p of series) {
    // jidoka: an unknown server count used to be substituted with 1, and ρ of a node with c=5
    // was shown as 3.9 instead of 0.79 — a silent lie instead of an error.
    // With shifts the capacity changes over time, and dividing occupancy by the HEADCOUNT is
    // wrong — a jammed station gets painted "green". The series now carries the capacity of
    // the moment; the static number remains the fallback for networks without a schedule.
    // A zero from the SERIES is a shift in off hours (a state); a zero from the SETTING is a configuration error (fail loudly).
    const c0 = p.servers ?? servers[p.node];
    if (c0 === undefined || !(p.servers !== undefined ? c0 >= 0 : c0 > 0)) {
      throw new Error(`buildTimeline: не задано число серверов узла «${p.node}» — ρ посчитать не из чего`);
    }
    /*
     * A step with its own shifts has 0 people in off hours — that is a state, not "not set" (the run used to crash
     * for any business with closed hours). Nobody works — occupancy 0; started work being finished after the end of
     * the shift — full occupancy (divide by those still working).
     */
    const c = c0 > 0 ? c0 : Math.max(1, p.busy + p.blocked);
    const key = `${p.t}|${p.node}`;
    if (seen.has(key)) {
      throw new Error(`buildTimeline: точка ряда ${key} встречается дважды — ряды разных прогонов смешаны`);
    }
    seen.add(key);
    let frame = byTime.get(p.t);
    if (!frame) {
      frame = { t: p.t, dt: p.dt, nodes: [] };
      byTime.set(p.t, frame);
    }
    frame.nodes.push({
      id: p.node,
      rho: p.busy / c,
      utilization: (p.busy + p.blocked) / c,
      blocked: p.blocked / c,
      qLen: p.qLen,
      busy: p.busy,
      arrivals: p.arrivals,
      departures: p.departures,
    });
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

/** Maximum queue over the whole recording — the scale for the indicator thickness. */
export function maxQueue(timeline: HeatFrame[]): number {
  let max = 0;
  for (const f of timeline) for (const n of f.nodes) if (n.qLen > max) max = n.qLen;
  return max;
}

/**
 * A 0..1 share for the size of the queue indicator. Separate from colour: colour = ρ, size = Lq.
 * The scale is a square root — otherwise small but non-zero queues visually vanish next to the peak.
 */
export function queueScale(qLen: number, max: number): number {
  if (!(max > 0) || !(qLen > 0)) return 0;
  return Math.min(1, Math.sqrt(qLen / max));
}

/** The most congested node of a frame — by queue length, not by colour. */
export function hottestOfFrame(frame: HeatFrame): string | null {
  let best: string | null = null;
  let max = -Infinity;
  for (const n of frame.nodes) {
    if (n.qLen > max) {
      max = n.qLen;
      best = n.id;
    }
  }
  return max > 0 ? best : null;
}

/**
 * Bottleneck over the whole recording: the maximum of the queue integral `Σ qLen·dt`.
 * By Little's law this is the same as the total waiting at the node
 * (`delayContribution` of the aggregates) — so the recording and the diagnosis must agree,
 * and a mismatch means a visualization bug, not "another point of view".
 */
export function bottleneckOfTimeline(timeline: HeatFrame[]): string | null {
  const acc = new Map<string, number>();
  for (const f of timeline) {
    for (const n of f.nodes) acc.set(n.id, (acc.get(n.id) ?? 0) + n.qLen * f.dt);
  }
  let best: string | null = null;
  let max = -Infinity;
  for (const [id, v] of acc) {
    if (v > max) {
      max = v;
      best = id;
    }
  }
  return max > 0 ? best : null;
}

export interface BottleneckSpan {
  node: string;
  from: number;
  to: number;
}

/**
 * Trace of the bottleneck over time: where congestion is born and where it creeps to.
 * In a stochastic system the bottleneck does NOT stay put (Roser, Nakano, Tanaka, WSC 2002) —
 * mean utilization does not show this, the recording does.
 */
export function bottleneckTrace(timeline: HeatFrame[]): BottleneckSpan[] {
  const spans: BottleneckSpan[] = [];
  for (const f of timeline) {
    const node = hottestOfFrame(f);
    if (node === null) continue; // a frame without queues: nobody is congested
    const last = spans[spans.length - 1];
    // merge ACROSS a gap: if the same node leads after empty frames, that is
    // not a migration. Otherwise a lightly loaded network counted 918
    // "migrations", 53 of them returns of the same node
    if (last && last.node === node) last.to = f.t + f.dt;
    else spans.push({ node, from: f.t, to: f.t + f.dt });
  }
  return spans;
}

/** How many times the bottleneck moved to ANOTHER node during the recording. */
export function migrationCount(timeline: HeatFrame[]): number {
  return Math.max(0, bottleneckTrace(timeline).length - 1);
}

/** Share of the recording time when nobody was congested. */
export function idleShare(timeline: HeatFrame[]): number {
  let idle = 0;
  let total = 0;
  for (const f of timeline) {
    total += f.dt;
    if (hottestOfFrame(f) === null) idle += f.dt;
  }
  return total > 0 ? idle / total : 0;
}

export interface BottleneckAgreement {
  /** bottleneck by the recording: maximum of the queue integral */
  bySeries: string | null;
  /** bottleneck by the aggregates: maximum of `delayContribution` */
  byAggregate: string | null;
  agree: boolean;
  /**
   * Share of waiting the aggregate did NOT see: jobs still queued at the horizon
   * do not get into `delayContribution` (it accumulates at the START of
   * service). The closer ρ is to 1, the larger the truncation.
   */
  aggregateCoverage: number;
  reason: string;
}

/**
 * Reconciles the two verdicts — WITHOUT assuming they must coincide.
 *
 * A mismatch was reproduced on ordinary parameters: a network with a split where
 * the rare heavy branch (5%, τ=40) is saturated and the frequent light one is not. The
 * recording named SLOW (∫qLen·dt = 709,575), the aggregate named FAST (delayContribution = 507,206),
 * while for SLOW the aggregate saw only 48% of the actual waiting: the remaining jobs
 * were still in the queue at the horizon.
 *
 * Little's law `L = λ·W` holds for a drained stationary system; as `ρ → 1` on a finite
 * window it does not, and these metrics diverge LEGITIMATELY. The recording is the more
 * honest one here: it sees the stuck jobs, the aggregate counts only the completed ones —
 * the very "survivor metric" defect.
 */
export function compareBottleneck(
  timeline: HeatFrame[],
  stations: Array<{ id: string; delayContribution: number }>,
): BottleneckAgreement {
  const bySeries = bottleneckOfTimeline(timeline);
  let byAggregate: string | null = null;
  let max = -Infinity;
  for (const s of stations) {
    if (s.delayContribution > max) {
      max = s.delayContribution;
      byAggregate = s.id;
    }
  }
  const integral = new Map<string, number>();
  for (const f of timeline) {
    for (const n of f.nodes) integral.set(n.id, (integral.get(n.id) ?? 0) + n.qLen * f.dt);
  }
  const totalIntegral = [...integral.values()].reduce((a, b) => a + b, 0);
  const totalAggregate = stations.reduce((a, s) => a + s.delayContribution, 0);
  const coverage = totalIntegral > 0 ? Math.min(1, totalAggregate / totalIntegral) : 1;
  const agree = bySeries === byAggregate;
  return {
    bySeries,
    byAggregate,
    agree,
    aggregateCoverage: coverage,
    reason: agree
      ? 'запись и итоги указывают на один узел'
      : `запись видит накопленную очередь целиком, а итоги считают только дождавшихся: ими учтено ${(coverage * 100).toFixed(0)}% ожидания. При ρ→1 это расхождение закономерно — верить записи.`,
  };
}

/**
 * An honest caption for the playback: between frames the engine does NOTHING.
 * DES is event-driven; "smoothness" is a property of the drawing, not of the system; decisions
 * are made by the numbers, not by the cartoon.
 */
export function playbackDisclaimer(bucket: number, replications?: number): string {
  const digits = bucket < 1 ? 3 : 1;
  const rep =
    replications !== undefined && replications > 1
      ? ` Показана РЕПЛИКА 1 из ${replications} — таблица итогов усреднена по всем, поэтому вердикты могут не совпасть.`
      : '';
  return `Кадр = среднее за бакет ${bucket.toFixed(digits)} ед. времени. Между кадрами движок ничего не «доигрывает» — DES событийный, плавность здесь рисуется, а не происходит.${rep}`;
}
