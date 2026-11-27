/**
 * П5.4 — подбор формы времени РАБОТЫ по шагам журнала (конец − начало) и график «данные против подобранного».
 * Схема здесь не меняется: форму в схему переносит `ops apply-fit` (Б-51) по файлу `--fit-out`. Числа — кодом (`fit-dist.ts`).
 * Б-507: у шага с ≥ 50 наблюдениями — точки эмпирической формы (квантили журнала) для `shape: quantiles`.
 * Б-52: проверка неоднородности времени работы по типам заявок, исполнителям и часам суток (`heterogeneity.ts`).
 */
import type { LogRecord } from './import-log.js';
import { fitShapes, qqTable, empiricalPoints, SHAPE_LABEL, type ShapeFit, type ShapeReport } from './fit-dist.js';
import { serviceSplits, splitLine, fmtP, type SplitTest } from './heterogeneity.js';
import type { WeekClock } from './log-profile.js';
import { quantilePointsMoments } from '@ops/core';
import { performerSpeeds, performersLine, type StepPerformers } from './performer-speeds.js'; // U2-П2

export interface StepFitRow {
  step: string;
  /** наблюдений «конец − начало» */
  n: number;
  /** подбор не сделан — почему */
  refused?: string;
  best?: FitOut;
  candidates?: FitOut[];
  tail?: ShapeReport['tail'];
  notes?: string[];
  qq?: Array<{ p: number; data: number; fitted: number }>;
  /** Б-507: точки эмпирической формы `[q, x]` (единицы модели) и их среднее/cv; или почему их нет */
  quantiles?: { points: Array<[number, number]>; mean: number; cv: number } | { refused: string };
  /** Б-52: проверки неоднородности времени работы (тип заявки, исполнитель, часы суток) */
  splits?: SplitTest[];
  /** U2-П2 (Б-505): скорость по исполнителям (только если в журнале есть колонка исполнителя) */
  performers?: StepPerformers;
}

export interface FitOut { kind: string; label: string; params: Record<string, number>; mean: number; cv: number; aic: number; ks: number; fits: boolean }

const outOf = (f: ShapeFit): FitOut => ({ kind: f.kind, label: SHAPE_LABEL[f.kind], params: f.params, mean: f.mean, cv: f.cv, aic: f.aic, ks: f.ks, fits: f.fits });

/** Выборки работы по шагам (в единицах модели), шаги — по имени. */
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
 * `clock` — часы журнала (как у `discoverNet`): без него разбиение «по часам суток» пропускается с причиной.
 */
export function stepFits(records: readonly LogRecord[], unitSec: number, clock?: WeekClock): { rows: StepFitRow[]; fits: Map<string, { xs: number[]; rep: ShapeReport }> } {
  const rows: StepFitRow[] = [];
  const fits = new Map<string, { xs: number[]; rep: ShapeReport }>();
  // U2-П2 (Б-505): без колонки исполнителя список пуст — блока нет, файл подбора прежний до бита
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

/** Строка консоли по шагу. */
export function fitLine(r: StepFitRow): string {
  if (r.best === undefined) return `форма работы «${r.step}»: не подобрана — ${r.refused ?? ''}`;
  const p = Object.entries(r.best.params).map(([k, v]) => `${k}=${+v.toPrecision(3)}`).join(', ');
  const alt = (r.candidates ?? []).slice(1).map((c) => `${c.label} ΔAIC ${Number.isFinite(c.aic - r.best!.aic) ? (c.aic - r.best!.aic).toFixed(1) : '—'}`).join('; ');
  const het = (r.splits ?? []).filter((s) => s.heterogeneous === true).map((s) => `${s.by} (p ${fmtP(s.p!)})`);
  return `форма работы «${r.step}» (n=${r.n}): ${r.best.label} (${p}), KS ${r.best.ks.toFixed(3)}${r.best.fits ? '' : ' — ОТВЕРГАЕТСЯ'}; хвост ${r.tail!.verdict}${alt !== '' ? `; другие: ${alt}` : ''}`
    + (het.length > 0 ? `; ⚠ НЕОДНОРОДНО: ${het.join(', ')}` : '');
}

/** Б-52: строка формы + строки-предупреждения по неоднородным разбиениям (для отчёта, где ⚠ — предупреждение). */
export function fitLines(r: StepFitRow): string[] {
  return [fitLine(r), ...(r.splits ?? []).map((s) => splitLine(r.step, s)).filter((x): x is string => x !== undefined),
    // U2-П2 (Б-505): различимые скорости людей — строкой отчёта (без ⚠: это не предупреждение, а находка с интервалом)
    ...(r.performers?.verdict === 'distinct' || r.performers?.mix?.verdict === 'distinct' ? [performersLine(r.performers)] : []) /* U3-П13 (Б-722): и скрытая составом разница */];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (x: number) => (Math.round(x * 100) / 100).toFixed(2);

/**
 * SVG: по панели на шаг — эмпирическая функция распределения журнала (ступеньки) против CDF выбранной формы.
 * Ось x — от 0 до p99 журнала × 1,2 (дальний хвост — в таблице квантилей отчёта).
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
    // ЭФР: не более 400 точек ступенек (прореживание по рангу)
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
      `<text x="${ox + pad.l}" y="${oy + 20}" font-size="13" fill="#1d2939">${esc(step)}: ${esc(SHAPE_LABEL[rep.best.kind])}, n=${rep.n}, хвост ${esc(rep.tail.verdict)}</text>`,
      `<polyline fill="none" stroke="#344054" stroke-width="1.5" points="${emp.join(' ')}"/>`,
      `<polyline fill="none" stroke="#d92d20" stroke-width="1.5" stroke-dasharray="5 3" points="${fit.join(' ')}"/>`,
      `<text x="${ox + pad.l}" y="${oy + H - 12}" font-size="11" fill="#667085">0</text>`,
      `<text x="${ox + W - pad.r}" y="${oy + H - 12}" font-size="11" fill="#667085" text-anchor="end">${num(xmax)} ч</text>`,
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
    `<text x="12" y="${h - 8}" font-size="11" fill="#667085">сплошная — журнал (эмпирическая функция распределения); пунктир — выбранная форма</text>`,
    `</svg>`,
  ].join('\n') + '\n';
}
