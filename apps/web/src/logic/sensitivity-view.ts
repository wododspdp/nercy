/**
 * VIEW of the "Where the uncertainty comes from" panel: the decisions "what to
 * show and AS WHICH number" are taken out of the JSX.
 *
 * WHY. A `throw new Error(...)` inserted into the body of `SensitivityPanel`
 * did not fail a single test of the whole suite: the component was not
 * executed by any test. The panel's numbers (elasticities, variance shares, run
 * cost, the "report is for a different window" banner) lived right in the
 * markup, and whatever lives in the markup is not checked by ANYTHING in this
 * project — and silently diverges from what the engine computed.
 *
 * This module is formatting and selection only, not arithmetic: the numbers are
 * computed by `sensitivity.ts` and `window-freshness.ts`; this module decides
 * which of them reaches the user's screen and in what form. After the
 * extraction the panel is just wiring store → `SensitivityView`, and both
 * halves are covered by `sensitivity-panel.test.ts`.
 */
import { fmtMetric } from './sandbox.js';
import {
  tornadoRowText, uncertaintyVerdict, shiftedText, TORNADO_EVENT_BUDGET, VARIANCE_RESIDUAL_ID,
  type TornadoPlan, type SensRunCfg, type SensMetricId, type TornadoReport, type VarianceDecomposition, type UncertaintySplit,
} from './sensitivity.js';
import { staleWindowNote, type RunWindow } from './window-freshness.js';

/**
 * Tornado settings of the "Sensitivity" tab — one function for the screen and for `ops explain` (the strongest
 * lever in the CLI comes from the same computation as the tornado bar on screen). Mark ranges give arms to their edges.
 */
export function tornadoCfg(run: { seed: number; R: number; warmup: number; horizon: number }, metric: SensMetricId = 'leadMean', shiftPct = 10): SensRunCfg {
  return { seed: run.seed, R: Math.max(2, Math.round(run.R)), warmup: run.warmup, horizon: run.horizon, metric, shift: Math.abs(shiftPct) / 100, useRanges: true };
}

/**
 * Engine speed on the development machine as measured by the budget test in
 * `sensitivity.test.ts`: ≈1.8M events per second. Needed for one thing only —
 * to say IN ADVANCE how long the tab will freeze. A wait that was announced and
 * a wait that was not are different events.
 */
export const EVENTS_PER_SEC = 1_800_000;

export const pct = (x: number, d = 0): string => (Number.isFinite(x) ? `${(x * 100).toFixed(d)} %` : '—');
export const num = (x: number, d = 2): string => (Number.isFinite(x) ? x.toFixed(d) : '—');

/* ── header and cost ── */

/** Live run window in the header: the report numbers sit under it, and they may come from a DIFFERENT window. */
export function runWindowLine(seed: number, warmup: number, horizon: number): string {
  return `seed=${seed} · прогрев ${warmup} · окно ${horizon}`;
}

/**
 * The "report was computed for a different window" banner. While there is no
 * report there is nothing to compare — and there must be no warning: a banner
 * out of nowhere devalues the banner that matters.
 */
export function reportStaleNote(
  rep: TornadoReport | null,
  snapshot: RunWindow | null,
  current: RunWindow,
): string | null {
  if (rep === null) return null;
  return staleWindowNote(snapshot, current);
}

export interface CostLine {
  /** the tornado is not started — the cost gives way to the reason */
  refused: boolean;
  head: string;
  text: string;
  /** how long the tab will freeze; empty for a refusal */
  secondsText: string;
}

/** Run cost AS A NUMBER before the start, not after: seconds are computed from the plan's events. */
export function costLine(plan: TornadoPlan): CostLine {
  if (plan.refusal !== undefined) {
    return { refused: true, head: '⛔ Торнадо не запускается.', text: plan.refusal, secondsText: '' };
  }
  const seconds = plan.events / EVENTS_PER_SEC;
  return {
    refused: false,
    head: 'Цена:',
    text: `${plan.params.length} рычагов × 2 плеча + база = ${plan.runs} прогонов, `
      + `~${Math.round(plan.events).toLocaleString('ru-RU')} событий `
      + `(бюджет ${TORNADO_EVENT_BUDGET.toLocaleString('ru-RU')}) — вкладка замрёт примерно на`,
    secondsText: `${seconds < 1 ? '<1' : String(Math.round(seconds))} с`,
  };
}

export interface ParamsNote { header: string; text: string; }

/**
 * Blocked levers are ALWAYS shown, even before the start: an empty slot in the
 * tornado reads as "the parameter does not matter", while it may simply be non-shiftable.
 */
export function blockedNote(plan: TornadoPlan): ParamsNote | null {
  if (plan.blocked.length === 0) return null;
  return {
    header: `Не двигаются (${plan.blocked.length}):`,
    text: plan.blocked.map((p) => `${p.label} — ${p.blocked ?? ''}`).join('; '),
  };
}

/** Levers cut off by the lever limit are named too: they are neither in the tornado nor in the parametric part. */
export function droppedNote(plan: TornadoPlan): ParamsNote | null {
  if (plan.dropped.length === 0) return null;
  return {
    header: `⚠ Отрезаны лимитом рычагов (${plan.dropped.length}):`,
    text: plan.dropped.map((p) => p.label).join(', '),
  };
}

/* ── tornado ── */

export interface TornadoBar {
  paramId: string;
  label: string;
  /** the elasticity as printed to the right of the bar */
  value: string;
  /** bar width in percent of the HALF-AXIS (the largest absolute value takes the whole half) */
  widthPct: string;
  /** bar to the left of zero: "parameter up — outcome DOWN" */
  negative: boolean;
  significant: boolean;
  /** significance and caveats IN WORDS: colour alone carries no information (WCAG 1.4.1) */
  rowText: string;
}

/**
 * Bar geometry. An empty list = nothing to draw (no finite elasticity at all,
 * or all zeros) — that is not an "empty chart" but its absence.
 */
export function tornadoBars(rep: TornadoReport): TornadoBar[] {
  const finite = rep.entries.filter((e) => Number.isFinite(e.elasticity));
  if (finite.length === 0) return [];
  // by ranges the rank is by the swing of the outcome, so the bar length follows it too (otherwise the tornado is not decreasing)
  const byRange = rep.entries.some((e) => e.range !== undefined);
  const size = (e: TornadoReport['entries'][number]): number => (byRange ? (Number.isFinite(e.swing) ? e.swing : 0) : Math.abs(e.elasticity));
  const max = Math.max(...finite.map(size));
  if (!(max > 0)) return [];
  return rep.entries.map((e) => {
    const ok = Number.isFinite(e.elasticity);
    const frac = ok ? size(e) / max : 0;
    return {
      paramId: e.param.id,
      label: e.param.label,
      value: ok ? e.elasticity.toFixed(2) : '—',
      widthPct: `${(frac * 50).toFixed(2)}%`,
      negative: ok && e.elasticity < 0,
      significant: e.significant,
      rowText: tornadoRowText(e),
    };
  });
}

/* ── variance decomposition ── */

export interface VarianceRow {
  nodeId: string;
  /** the row of the identity's residual — auxiliary, not a network node */
  residual: boolean;
  /** "← source of spread" / "← where it is slow": the answers DIFFER, and both are visible */
  marks: Array<{ text: string; warn: boolean }>;
  share: string;
  delay: string;
  level: string;
}

export interface VarianceView {
  /** non-empty string = there is no decomposition, and this is why (then there is no table either) */
  note: string | null;
  rows: VarianceRow[];
  footer: string;
}

export function varianceView(vd: VarianceDecomposition): VarianceView {
  if (vd.note !== undefined && vd.shares.length === 0) {
    return { note: vd.note, rows: [], footer: '' };
  }
  const rows = vd.shares.map((s) => {
    const residual = s.nodeId === VARIANCE_RESIDUAL_ID;
    const marks: Array<{ text: string; warn: boolean }> = [];
    if (s.nodeId === vd.topVarianceNodeId) marks.push({ text: '← источник разброса', warn: true });
    if (s.nodeId === vd.bottleneckNodeId) marks.push({ text: '← где долго', warn: false });
    return {
      nodeId: s.nodeId,
      residual,
      marks,
      share: pct(s.share, 1),
      // the identity's residual has no total waiting by construction — "—", not 0
      delay: residual ? '—' : num(s.delayContribution, 0),
      level: num(s.meanLevel, 3),
    };
  });
  return { note: null, rows, footer: `Ковариации оценены по ${vd.R} репликациям.` };
}

/* ── two sources of uncertainty ── */

export interface TermRow {
  paramId: string;
  label: string;
  elasticity: string;
  relSe: string;
  contribution: string;
}

export interface OmittedView {
  header: string;
  items: Array<{ paramId: string; text: string }>;
}

export interface UncertaintyView {
  verdict: string;
  terms: TermRow[];
  /** null = nothing was left out; otherwise ±X is a LOWER BOUND, and that is stated */
  omitted: OmittedView | null;
  /** numbers without a usable inaccuracy (range not around the number / "on a measurement" without accuracy) — as a list, not only in the verdict line */
  gaps: OmittedView | null;
}

export function uncertaintyView(u: UncertaintySplit): UncertaintyView {
  const measured = u.terms.filter((t) => Number.isFinite(t.contribution));
  return {
    verdict: uncertaintyVerdict(u),
    terms: measured.map((t) => ({
      paramId: t.paramId,
      label: t.label,
      elasticity: num(t.elasticity),
      relSe: pct(t.relSe, 1) + (t.basis?.kind === 'range' ? ' (вилка)' : ''),
      contribution: pct(t.contribution, 1),
    })),
    omitted: u.omitted.length === 0 ? null : {
      header: `⚠ Неточность известна, но в сумму НЕ вошли (${u.omitted.length}):`,
      items: u.omitted.map((o) => ({
        paramId: o.paramId,
        text: `${o.label} — ${o.basis?.kind === 'range' ? `по вилке ${num(o.basis.lo)}…${num(o.basis.hi)}` : 'SE замера'} ${pct(o.relSe, 1)}; ${o.reason}`,
      })),
    },
    gaps: u.shifted.length + u.unsized.length === 0 ? null : {
      header: `⚠ Неточность не посчитана — в сумму НЕ вошли (${u.shifted.length + u.unsized.length}):`,
      items: [
        ...u.shifted.map((x) => ({ paramId: x.paramId, text: `${x.label} — ${shiftedText(x)}: вилка не вокруг числа, это сдвиг, а не разброс` })),
        ...u.unsized.map((x) => ({ paramId: x.paramId, text: `${x.label} — на замере, но точность неизвестна: задай вилку вокруг числа` })),
      ],
    },
  };
}

/** Panel footer: the outcome metric. No report — "—", not a made-up zero. */
export function metricFooter(rep: TornadoReport | null): string {
  return `Метрика итога: ${fmtMetric(rep?.baseMean ?? NaN, 3)}.`;
}
