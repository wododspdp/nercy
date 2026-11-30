/**
 * Fitting the shape of the WORK time per log step (end − start) and the "data versus fitted" chart.
 * The scheme is not changed here: `ops apply-fit` transfers the shape into the scheme from the `--fit-out` file.
 * The numbers are computed in code (`fit-dist.ts`).
 * A step with ≥ 50 observations also gets the points of the empirical shape (log quantiles) for `shape: quantiles`.
 * Heterogeneity of the work time is checked by job type, worker and hour of day (`heterogeneity.ts`).
 */
import type { LogRecord } from './import-log.js';
import { fitShapes, qqTable, empiricalPoints, SHAPE_LABEL, shapeLabel, shapeWord, tailWord, type ShapeFit, type ShapeReport } from './fit-dist.js';
import { byWord, serviceSplits, splitLine, fmtP, type SplitTest } from './heterogeneity.js';
import type { WeekClock } from './log-profile.js';
import { quantilePointsMoments, tr } from '@ops/core';
import { performerSpeeds, performersLine, type StepPerformers } from './performer-speeds.js';

export interface StepFitRow {
  step: string;
  /** number of "end − start" observations */
  n: number;
  /** no fit was made — why */
  refused?: string;
  best?: FitOut;
  candidates?: FitOut[];
  tail?: ShapeReport['tail'];
  notes?: string[];
  qq?: Array<{ p: number; data: number; fitted: number }>;
  /** points of the empirical shape `[q, x]` (model units) and their mean/cv; or why there are none */
  quantiles?: { points: Array<[number, number]>; mean: number; cv: number } | { refused: string };
  /** heterogeneity checks of the work time (job type, worker, hour of day) */
  splits?: SplitTest[];
  /** speed per worker (only if the log has a worker column) */
  performers?: StepPerformers;
}

export interface FitOut { kind: string; label: string; params: Record<string, number>; mean: number; cv: number; aic: number; ks: number; fits: boolean }

const outOf = (f: ShapeFit): FitOut => ({ kind: f.kind, label: SHAPE_LABEL[f.kind], params: f.params, mean: f.mean, cv: f.cv, aic: f.aic, ks: f.ks, fits: f.fits });

/** Work-time samples per step (in model units), steps sorted by name. */
export function serviceSamples(records: readonly LogRecord[], unitSec: number): Map<string, number[]> {
  const m = new Map<string, number[]>();
  for (const r of records) {
    if (r.start === undefined || r.end === undefined) continue;
    const x = (r.end - r.start) / unitSec;
    if (!Number.isFinite(x)) continue;
    (m.get(r.node) ?? m.set(r.node, []).get(r.node)!).push(x);
  }
  return new Map([...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}

/**
 * `clock` — the log clock (as in `discoverNet`): without it the "by hour of day" split is skipped with a reason.
 */
export function stepFits(records: readonly LogRecord[], unitSec: number, clock?: WeekClock): { rows: StepFitRow[]; fits: Map<string, { xs: number[]; rep: ShapeReport }> } {
  const rows: StepFitRow[] = [];
  const fits = new Map<string, { xs: number[]; rep: ShapeReport }>();
  // without a worker column the list is empty — no block, and the fit file stays bit-for-bit the same
  const perf = new Map(performerSpeeds(records, unitSec).map((x) => [x.step, x]));
  for (const [step, xs] of serviceSamples(records, unitSec)) {
    const splits = serviceSplits(records.filter((r) => r.node === step), unitSec, clock);
    const pf = perf.get(step);
    const performers = pf !== undefined ? { performers: pf } : {};
    let rep: ShapeReport;
    try { rep = fitShapes(xs); } catch (e) { rows.push({ step, n: xs.length, refused: e instanceof Error ? e.message : String(e), splits, ...performers }); continue; }
    fits.set(step, { xs, rep });
    const ep = empiricalPoints(xs);
    const quantiles = 'refused' in ep ? ep : { points: ep.points, ...quantilePointsMoments(ep.points) };
    rows.push({ step, n: rep.n, best: outOf(rep.best), candidates: rep.candidates.map(outOf), tail: rep.tail, notes: rep.notes, qq: qqTable(xs, rep.best), quantiles, splits, ...performers });
  }
  return { rows, fits };
}

/** Console line for a step. */
export function fitLine(r: StepFitRow): string {
  if (r.best === undefined) return tr(`форма работы «${r.step}»: не подобрана — ${r.refused ?? ''}`, `work shape "${r.step}": not fitted: ${r.refused ?? ''}`);
  const p = Object.entries(r.best.params).map(([k, v]) => `${k}=${+v.toPrecision(3)}`).join(', ');
  const alt = (r.candidates ?? []).slice(1).map((c) => `${shapeWord(c.label)} ΔAIC ${Number.isFinite(c.aic - r.best!.aic) ? (c.aic - r.best!.aic).toFixed(1) : '—'}`).join('; ');
  const het = (r.splits ?? []).filter((s) => s.heterogeneous === true).map((s) => `${byWord(s.by)} (p ${fmtP(s.p!)})`);
  return tr(`форма работы «${r.step}» (n=${r.n}): ${r.best.label} (${p}), KS ${r.best.ks.toFixed(3)}${r.best.fits ? '' : ' — ОТВЕРГАЕТСЯ'}; хвост ${r.tail!.verdict}${alt !== '' ? `; другие: ${alt}` : ''}`, `work shape "${r.step}" (n=${r.n}): ${shapeWord(r.best.label)} (${p}), KS ${r.best.ks.toFixed(3)}${r.best.fits ? '' : ', REJECTED'}; tail ${tailWord(r.tail!.verdict)}${alt !== '' ? `; others: ${alt}` : ''}`)
    + (het.length > 0 ? tr(`; ⚠ НЕОДНОРОДНО: ${het.join(', ')}`, `; ⚠ NOT HOMOGENEOUS: ${het.join(', ')}`) : '');
}

/** The shape line + warning lines for heterogeneous splits (for the report, where ⚠ marks a warning). */
export function fitLines(r: StepFitRow): string[] {
  return [fitLine(r), ...(r.splits ?? []).map((s) => splitLine(r.step, s)).filter((x): x is string => x !== undefined),
    // distinguishable speeds of people go as a report line (no ⚠: not a warning but a finding with an interval)
    ...(r.performers?.verdict === 'distinct' || r.performers?.mix?.verdict === 'distinct' ? [performersLine(r.performers)] : []) /* also a difference hidden by the task mix */];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (x: number) => (Math.round(x * 100) / 100).toFixed(2);

/**
 * SVG: one panel per step — the empirical distribution function of the log (steps) against the CDF of the chosen shape.
 * The x axis runs from 0 to the log's p99 × 1.2 (the far tail is in the report's quantile table).
 */
export function fitsSvg(fits: Map<string, { xs: number[]; rep: ShapeReport }>, title: string): string {
  const W = 360; const H = 220; const pad = { l: 44, r: 12, t: 34, b: 34 };
  const cols = Math.min(2, Math.max(1, fits.size));
  const rowsN = Math.max(1, Math.ceil(fits.size / cols));
  const parts: string[] = [];
  let i = 0;
  for (const [step, { xs, rep }] of fits) {
    const ox = (i % cols) * W; const oy = 28 + Math.floor(i / cols) * H; i++;
    const sorted = [...xs].sort((a, b) => a - b);
    const xmax = Math.max(rep.tail.empP99 * 1.2, sorted[0]! * 1.05, 1e-9);
    const pw = W - pad.l - pad.r; const ph = H - pad.t - pad.b;
    const X = (x: number) => ox + pad.l + Math.min(1, x / xmax) * pw;
    const Y = (f: number) => oy + pad.t + (1 - f) * ph;
    // ECDF: at most 400 step points (thinned by rank)
    const stepN = Math.min(sorted.length, 400);
    const emp: string[] = [`${num(X(0))},${num(Y(0))}`];
    for (let k = 0; k < stepN; k++) {
      const j = Math.floor((k * (sorted.length - 1)) / Math.max(1, stepN - 1));
      const x = sorted[j]!;
      if (x > xmax) break;
      emp.push(`${num(X(x))},${num(Y(j / sorted.length))}`, `${num(X(x))},${num(Y((j + 1) / sorted.length))}`);
    }
    const fit: string[] = [];
    for (let k = 0; k <= 120; k++) { const x = (k / 120) * xmax; fit.push(`${num(X(x))},${num(Y(rep.best.cdf(x)))}`); }
    parts.push(
      `<g>`,
      `<rect x="${ox + pad.l}" y="${oy + pad.t}" width="${pw}" height="${ph}" fill="#ffffff" stroke="#d0d5dd"/>`,
      `<text x="${ox + pad.l}" y="${oy + 20}" font-size="13" fill="#1d2939">${esc(step)}: ${esc(shapeLabel(rep.best.kind))}, n=${rep.n}, ${tr('хвост', 'tail')} ${esc(tailWord(rep.tail.verdict))}</text>`,
      `<polyline fill="none" stroke="#344054" stroke-width="1.5" points="${emp.join(' ')}"/>`,
      `<polyline fill="none" stroke="#d92d20" stroke-width="1.5" stroke-dasharray="5 3" points="${fit.join(' ')}"/>`,
      `<text x="${ox + pad.l}" y="${oy + H - 12}" font-size="11" fill="#667085">0</text>`,
      `<text x="${ox + W - pad.r}" y="${oy + H - 12}" font-size="11" fill="#667085" text-anchor="end">${num(xmax)} ${tr('ч', 'h')}</text>`,
      `<text x="${ox + pad.l - 6}" y="${oy + pad.t + 4}" font-size="11" fill="#667085" text-anchor="end">1</text>`,
      `<text x="${ox + pad.l - 6}" y="${oy + pad.t + ph}" font-size="11" fill="#667085" text-anchor="end">0</text>`,
      `</g>`,
    );
  }
  const w = cols * W; const h = 28 + rowsN * H + 24;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="sans-serif">`,
    `<rect width="${w}" height="${h}" fill="#f9fafb"/>`,
    `<text x="12" y="20" font-size="14" fill="#1d2939">${esc(title)}</text>`,
    ...parts,
    `<text x="12" y="${h - 8}" font-size="11" fill="#667085">${tr('сплошная — журнал (эмпирическая функция распределения); пунктир — выбранная форма', 'solid: the journal (empirical distribution function); dashed: the chosen shape')}</text>`,
    `</svg>`,
  ].join('\n') + '\n';
}
