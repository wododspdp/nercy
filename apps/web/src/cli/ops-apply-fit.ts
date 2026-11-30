/**
 * `ops apply-fit` — transfers the service-time SHAPE fitted from a journal (`ops discover --fit-out`) into the model:
 * `station.shape` (+ `serviceQuantiles` for a quantile-based shape).
 *
 *   ops apply-fit <model.json> --fits <fits.json> --out <model-with-shape.json> [--shape auto|best|quantiles] [--steps A,B]
 *
 * Only the SHAPE is transferred. The step mean and cv (`serviceMean` / `serviceCv`) stay as the model's numbers — they
 * have their own marks (measured, fitted, edited by hand) and the shape does not overwrite them; a gap between the fit
 * and the model above 10% is reported. A quantile shape is scaled by the step mean (`serviceMean`), so the time unit of
 * the points does not affect the run; points are converted to the model unit only for human reading.
 *
 * Shape choice (`--shape`):
 *  - `auto` (default): the best parametric shape by AIC, if KS does not reject it AND it does not underestimate the
 *    journal p99 by more than 15%; otherwise the journal quantile shape (if there are enough points); otherwise the
 *    step is left untouched, with a reason;
 *  - `best`: always the best by AIC (rejected by KS — with a warning);
 *  - `quantiles`: the quantile shape for every step that has points.
 * An exponential is transferred as `gamma`: at cv = 1 it is exactly the exponential (Erlang coincides); if the model
 * cv ≠ 1, that is reported. A constant (all values equal) is not transferred: that is `serviceCv = 0`, not a shape.
 * A step whose time is heterogeneous across types/performers/hours is transferred with a warning — one shape per step
 * mixes the groups.
 *
 * Input — a 0.x designer file or a 1.0 package; output in the same form. Engine numbers of steps without a new shape are unchanged.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { emitArtifactEnvelope, outPathError, packageAsSandboxText } from './ops-run.js';
import { samePath } from './ops-migrate.js';
import {
  importSandbox, exportSandbox, validateSandbox, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, SHAPE_WORD, distShapeWord,
  type DistShape, type SandboxNet,
} from '../logic/sandbox.js';
import { migrate, fnv, timeUnitOfWeek, PACKAGE_KIND, type ModelPackage, type TimeUnit } from '../contract/migrate.js';
import { quantilePointsMoments, tr } from '@ops/core';
import { shapeWord } from '../logic/fit-dist.js';
import { byWord } from '../logic/heterogeneity.js';
import type { StepFitRow } from '../logic/step-fits.js';
import type { PresenceResult } from '../logic/log-profile.js';
import { applyPerformers, PERFORMERS_MODES, type PerformersMode, type PerformerRow } from './ops-apply-performers.js';
import { PERFORMERS_MIX, PERFORMERS_DISPATCH, type PerformersMix, type PerformersDispatch } from './ops-apply-performers.js';

// `none` — do not transfer the shape (only people speeds via --performers)
export type ApplyFitMode = 'auto' | 'best' | 'quantiles' | 'none';
export const APPLY_FIT_MODES: readonly ApplyFitMode[] = ['auto', 'best', 'quantiles', 'none'];
/** gap between the fitted and the model mean/cv above which a warning is issued (fraction) */
export const FIT_SCHEMA_GAP = 0.1;
/** journal p99 underestimate by the shape above which `auto` takes quantiles (same as the fit's `TAIL_UNDER_PCT`) */
export const AUTO_TAIL_UNDER_PCT = 15;
/** hours per model unit */
const HOURS_PER: Record<TimeUnit, number> = { minute: 1 / 60, hour: 1, day: 24, week: 168 };

export interface ApplyFitRow {
  step: string;
  /** what was done: applied / kept */
  status: 'applied' | 'kept';
  from?: DistShape | null;
  to?: DistShape;
  /** why this shape (or why the step was left untouched) */
  why: string;
  /** fit: n, KS, best shape */
  n?: number;
}

export interface ApplyFitResult {
  code: 0 | 1;
  text?: string;
  rows: ApplyFitRow[];
  errors: string[];
  warnings: string[];
  format?: 'package' | 'sandbox-net-0.x';
  /** per-performer speed — what was done per step (only with --performers) */
  performers?: PerformerRow[];
}

const pct = (x: number): string => `${(x * 100).toFixed(0)}%`;

/** What to transfer to a step given its fit row. `to` undefined — the step is left untouched (reason in `why`). */
export function chooseShape(row: StepFitRow, mode: ApplyFitMode): { to?: DistShape; why: string; warn?: string } {
  if (mode === 'none') return { why: tr('форма не переносится (--shape none)', 'the shape is not moved (--shape none)') };
  if (row.best === undefined) return { why: tr(`подбор не сделан: ${row.refused ?? 'нет данных'}`, `not fitted: ${row.refused ?? 'no data'}`) };
  const q = row.quantiles !== undefined && 'points' in row.quantiles ? row.quantiles : undefined;
  const qWhy = row.quantiles !== undefined && 'refused' in row.quantiles ? row.quantiles.refused : tr('точек формы нет в файле подбора', 'the fit file has no shape points');
  const tailGap = row.tail?.p99GapPct ?? 0;
  const param = (): { to?: DistShape; why: string; warn?: string } => {
    const k = row.best!.kind;
    const ks = `KS ${row.best!.ks.toFixed(3)}${row.best!.fits ? tr(', не отвергается', ', not rejected') : tr(', ОТВЕРГАЕТСЯ', ', REJECTED')}`;
    const warn = row.best!.fits ? undefined : tr(`шаг «${row.step}»: форма «${row.best!.label}» отвергается KS — перенесена по --shape best`, `step "${row.step}": the shape "${shapeWord(row.best!.label)}" is rejected by KS; moved because of --shape best`);
    if (k === 'deterministic') return { why: tr('все значения журнала одинаковы — это serviceCv = 0, а не форма; не перенесено', 'all journal values are equal: that is serviceCv = 0, not a shape; not moved') };
    if (k === 'exponential') return { to: 'gamma', why: tr(`экспонента по журналу (AIC, ${ks}) → gamma: при cv = 1 это ровно экспонента`, `exponential by the journal (AIC, ${ks}) → gamma: with cv = 1 it is exactly the exponential`), ...(warn !== undefined ? { warn } : {}) };
    return { to: k as DistShape, why: tr(`${row.best!.label} — лучшая по AIC (${ks})`, `${shapeWord(row.best!.label)}: the best by AIC (${ks})`), ...(warn !== undefined ? { warn } : {}) };
  };
  if (mode === 'quantiles') return q !== undefined ? { to: 'quantiles', why: tr(`по квантилям журнала (${q.points.length} точек, n = ${row.n}) — по --shape quantiles`, `by the journal quantiles (${q.points.length} points, n = ${row.n}), because of --shape quantiles`) } : { why: tr(`форма по квантилям: ${qWhy}`, `quantile shape: ${qWhy}`) };
  if (mode === 'best') return param();
  // auto
  if (row.best.kind === 'deterministic') return param();
  const under = tailGap < -AUTO_TAIL_UNDER_PCT;
  if (row.best.fits && !under) return param();
  const reason = !row.best.fits
    ? tr(`лучшая параметрическая форма «${row.best.label}» отвергается KS (${row.best.ks.toFixed(3)})`, `the best parametric shape "${shapeWord(row.best.label)}" is rejected by KS (${row.best.ks.toFixed(3)})`)
    : tr(`«${row.best.label}» занижает p99 журнала на ${(-tailGap).toFixed(0)}%`, `"${shapeWord(row.best.label)}" understates the journal p99 by ${(-tailGap).toFixed(0)}%`);
  if (q !== undefined) return { to: 'quantiles', why: tr(`${reason} → по квантилям журнала (${q.points.length} точек, n = ${row.n}): хвост как в данных`, `${reason} → by the journal quantiles (${q.points.length} points, n = ${row.n}): the tail as in the data`) };
  return { why: tr(`${reason}, а форма по квантилям недоступна (${qWhy}) — шаг не тронут`, `${reason}, and the quantile shape is not available (${qWhy}); the step is not touched`) };
}

/** Pure part: model + fit file → model with the shape. */
export function opsApplyFitApply(modelText: string, fitsText: string, fitsFile: string, opts: { mode?: ApplyFitMode; steps?: string[]; performers?: PerformersMode; toPool?: boolean; performersMix?: PerformersMix; performersDispatch?: PerformersDispatch } = {}): ApplyFitResult {
  const mode = opts.mode ?? 'auto';
  const errors: string[] = [];
  const warnings: string[] = [];
  // the fit file is real `ops discover --fit-out` output
  let fits: { meta?: Record<string, unknown>; steps?: unknown };
  try { fits = JSON.parse(fitsText) as typeof fits; } catch (e) { return { code: 1, rows: [], errors: [tr(`файл подбора не JSON: ${e instanceof Error ? e.message : String(e)}`, `the fit file is not JSON: ${e instanceof Error ? e.message : String(e)}`)], warnings }; }
  if (fits === null || typeof fits !== 'object' || fits.meta?.['tool'] !== 'ops discover --fit-out' || !Array.isArray(fits.steps)) {
    return { code: 1, rows: [], errors: [tr('файл подбора — не выход ops discover --fit-out (нет meta.tool или steps)', 'the fit file is not ops discover --fit-out output (no meta.tool or steps)')], warnings };
  }
  if (fits.meta['unit'] !== 'ч') return { code: 1, rows: [], errors: [tr(`файл подбора: единица «${String(fits.meta['unit'])}» — ожидались часы («ч»)`, `fit file: unit "${String(fits.meta['unit'])}", hours ("ч") expected`)], warnings };
  const rowsIn = fits.steps as StepFitRow[];

  // model: 1.0 package or 0.x
  let inPkg: ModelPackage | undefined;
  try { const k = (JSON.parse(modelText) as { kind?: unknown } | null)?.kind; if (k === PACKAGE_KIND) inPkg = JSON.parse(modelText) as ModelPackage; } catch { /* the parse below will report it */ }
  const t = packageAsSandboxText(modelText);
  if ('error' in t) return { code: 1, rows: [], errors: [t.error], warnings };
  let imp: ReturnType<typeof importSandbox>;
  try { imp = importSandbox(t.text); } catch (e) { return { code: 1, rows: [], errors: [tr(`модель не загружена: ${e instanceof Error ? e.message : String(e)}`, `the model is not loaded: ${e instanceof Error ? e.message : String(e)}`)], warnings }; }
  const net0 = imp.net;
  const unit: TimeUnit = inPkg?.model.timeUnit ?? timeUnitOfWeek(net0.costs?.unitsPerWeek) ?? 'hour';
  const unitUnknown = inPkg === undefined && timeUnitOfWeek(net0.costs?.unitsPerWeek) === null;
  const UNIT_NOTE = tr('единица времени модели не записана — точки формы по квантилям записаны в часах (как у ops discover); на прогон это не влияет: форму масштабирует serviceMean', 'the model time unit is not recorded; the quantile shape points are written in hours (as ops discover does); this does not affect the run: serviceMean scales the shape');

  const wanted = opts.steps !== undefined ? new Set(opts.steps) : undefined;
  for (const s of wanted ?? []) if (!net0.stations.some((st) => st.id === s)) errors.push(tr(`--steps: шага «${s}» в модели нет`, `--steps: the model has no step "${s}"`));
  if (errors.length > 0) return { code: 1, rows: [], errors, warnings };

  const rows: ApplyFitRow[] = [];
  const stations = net0.stations.map((st) => ({ ...st }));
  for (const row of rowsIn) {
    if (typeof row?.step !== 'string') continue;
    if (wanted !== undefined && !wanted.has(row.step)) continue;
    const st = stations.find((s) => s.id === row.step);
    if (st === undefined) { warnings.push(tr(`в файле подбора шаг «${row.step}», которого нет в модели — пропущен`, `the fit file has step "${row.step}" that is not in the model; skipped`)); continue; }
    const c = chooseShape(row, mode);
    if (c.warn !== undefined) warnings.push(c.warn);
    if (c.to === undefined) { rows.push({ step: row.step, status: 'kept', from: st.shape ?? null, why: c.why, n: row.n }); continue; }
    // one shape for a heterogeneous step — name it
    for (const sp of row.splits ?? []) {
      if (sp.heterogeneous === true) warnings.push(tr(`шаг «${row.step}»: время работы неоднородно (${sp.by}) — одна форма на шаг смешивает группы; см. --fit-out, splits`, `step "${row.step}": work time is not homogeneous (${byWord(sp.by)}); one shape per step mixes the groups; see --fit-out, splits`));
    }
    // the shape is transferred, the model numbers are not; a fit-vs-model gap above 10% is reported
    if (row.best !== undefined && c.to !== 'quantiles') {
      const meanGap = st.serviceMean > 0 ? row.best.mean * (1 / HOURS_PER[unit]) / st.serviceMean - 1 : 0;
      if (Math.abs(meanGap) > FIT_SCHEMA_GAP) warnings.push(tr(`шаг «${row.step}»: среднее по журналу ${+(row.best.mean / HOURS_PER[unit]).toPrecision(4)} против ${st.serviceMean} в схеме (${meanGap > 0 ? '+' : ''}${pct(meanGap)}) — схему могли поправить после журнала; форма перенесена, числа не тронуты`, `step "${row.step}": the journal mean ${+(row.best.mean / HOURS_PER[unit]).toPrecision(4)} vs ${st.serviceMean} in the scheme (${meanGap > 0 ? '+' : ''}${pct(meanGap)}); the scheme may have been edited after the journal; the shape is moved, the numbers are not touched`));
      const cvRef = c.to === 'gamma' && row.best.kind === 'exponential' ? 1 : row.best.cv;
      if (Math.abs(st.serviceCv - cvRef) > FIT_SCHEMA_GAP * Math.max(cvRef, 1e-9)) warnings.push(tr(`шаг «${row.step}»: разброс по журналу cv ${+cvRef.toPrecision(3)} против ${st.serviceCv} в схеме — форма «${SHAPE_WORD[c.to]}» возьмёт cv схемы`, `step "${row.step}": the journal spread cv ${+cvRef.toPrecision(3)} vs ${st.serviceCv} in the scheme; the shape "${distShapeWord(c.to)}" takes the scheme cv`));
    }
    const from = st.shape ?? null;
    st.shape = c.to;
    if (c.to === 'quantiles') {
      const q = row.quantiles as { points: Array<[number, number]> };
      const k = 1 / HOURS_PER[unit];
      if (unitUnknown && !warnings.includes(UNIT_NOTE)) warnings.push(UNIT_NOTE);
      st.serviceQuantiles = q.points.map(([p, x]) => [p, +(x * k).toPrecision(6)] as [number, number]);
      const m = quantilePointsMoments(st.serviceQuantiles);
      if (Math.abs(st.serviceCv - m.cv) > FIT_SCHEMA_GAP * Math.max(m.cv, 1e-9)) warnings.push(tr(`шаг «${row.step}»: разброс точек cv ${+m.cv.toPrecision(3)} против serviceCv ${st.serviceCv} в схеме — симуляция возьмёт точки, формулы (Кингман, Эрланг) — serviceCv`, `step "${row.step}": the points spread cv ${+m.cv.toPrecision(3)} vs serviceCv ${st.serviceCv} in the scheme; the simulation takes the points, the formulas (Kingman, Erlang) take serviceCv`));
    } else delete st.serviceQuantiles;
    rows.push({ step: row.step, status: 'applied', from, to: c.to, why: c.why, n: row.n });
  }
  for (const st of stations) {
    if (wanted !== undefined && !wanted.has(st.id)) continue;
    if (!rowsIn.some((r) => r?.step === st.id)) rows.push({ step: st.id, status: 'kept', from: st.shape ?? null, why: tr('шага нет в файле подбора (не было записей «начало — конец»)', 'the step is not in the fit file (no "start to end" records)') });
  }
  let net: SandboxNet = { ...net0, stations };
  // the shape was fitted on a different training part than the network's split — the split is dropped, with a warning
  if (net.logSplit !== undefined && fits.meta['holdout'] !== net.logSplit.holdout) {
    warnings.push(tr(`срез журнала (net.logSplit, доля ${net.logSplit.holdout}) снят: файл подбора построен ${typeof fits.meta['holdout'] === 'number' ? `с другой долей (${fits.meta['holdout']})` : 'по журналу целиком'} — сверка по прежнему срезу ничего не докажет`, `the journal split (net.logSplit, share ${net.logSplit.holdout}) is removed: the fit file is built ${typeof fits.meta['holdout'] === 'number' ? `with another share (${fits.meta['holdout']})` : 'on the whole journal'}; a check on the old split would prove nothing`));
    const { logSplit: _ls, ...rest } = net; net = rest as SandboxNet;
  }
  // per-performer speed — same path, after the shape; without the flag this branch does not run
  const perf = opts.performers !== undefined
    ? applyPerformers(net, rowsIn, { mode: opts.performers, toPool: opts.toPool === true, ...(wanted !== undefined ? { steps: wanted } : {}), file: basename(fitsFile), ...(Array.isArray((fits as { presence?: unknown }).presence) ? { presence: (fits as { presence: PresenceResult[] }).presence, unitPerHour: 1 / HOURS_PER[unit] } : {}) /* presence */, ...(opts.performersMix !== undefined ? { mix: opts.performersMix } : {}), ...(opts.performersDispatch !== undefined ? { dispatch: opts.performersDispatch } : {}) /* mix, dispatch */ })
    : undefined;
  if (perf !== undefined) {
    net = perf.net;
    warnings.push(...perf.warnings);
    if (!rowsIn.some((r) => r?.performers !== undefined)) warnings.push(tr('в файле подбора нет скоростей по исполнителям (в журнале нет колонки исполнителя) — --performers ничего не перенёс', 'the fit file has no speeds per performer (the journal has no performer column); --performers moved nothing'));
  }
  const pr = perf !== undefined ? { performers: perf.rows } : {};
  const bad = validateSandbox(net).filter((i) => i.severity === 'error');
  if (bad.length > 0) return { code: 1, rows, errors: bad.map((i) => `${i.where !== undefined ? `«${i.where}»: ` : ''}${i.text}`), warnings, ...pr };

  if (inPkg === undefined) return { code: 0, text: exportSandbox(net, imp.positions, imp.people), rows, errors, warnings, format: 'sandbox-net-0.x', ...pr };
  // package → package: everything beyond the model stays as in the input; model gets the shape; unit as in the input; hashes recomputed
  const m = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: imp.positions, ...(Object.keys(imp.people).length > 0 ? { people: imp.people } : {}) }, { packageId: inPkg.manifest.packageId, createdAt: inPkg.manifest.createdAt });
  const { blockUses: _b, ...rest } = m.model as Record<string, unknown>;
  const model = { ...rest, timeUnit: inPkg.model.timeUnit } as ModelPackage['model'];
  const applied = rows.filter((r) => r.status === 'applied');
  const assumptions = [
    ...inPkg.assumptions.filter((a) => !applied.some((r) => a.id === `apply-fit-${r.step}`)),
    ...applied.map((r) => ({ id: `apply-fit-${r.step}`, text: tr(`форма времени работы «${r.step}» — ${distShapeWord(r.to!)} по журналу (${basename(fitsFile)}, n = ${r.n ?? '—'}): ${r.why}`, `work time shape "${r.step}": ${distShapeWord(r.to!)} from the journal (${basename(fitsFile)}, n = ${r.n ?? '—'}): ${r.why}`), paths: [`${r.step}.serviceMean`, `${r.step}.serviceCv`], origin: 'log-import' as const })),
  ].filter((a) => !(perf?.assumptions ?? []).some((x) => x.id === a.id)); // a repeated transfer replaces its own assumption
  for (const a of perf?.assumptions ?? []) assumptions.push({ ...a, origin: 'log-import' as const });
  const pkg: ModelPackage = { ...inPkg, manifest: { ...inPkg.manifest, hashes: { model: fnv(model), parameters: fnv(inPkg.parameters) } }, model, assumptions };
  return { code: 0, text: JSON.stringify(pkg, null, 2) + '\n', rows, errors, warnings, format: 'package', ...pr };
}

type Parsed = { ok: true; file: string; fits: string; out: string; mode: ApplyFitMode; steps?: string[]; performers?: PerformersMode; toPool?: boolean; performersMix?: PerformersMix; performersDispatch?: PerformersDispatch } | { ok: false; error: string };

export function parseApplyFitArgs(argv: readonly string[]): Parsed {
  let file: string | undefined; let fits: string | undefined; let out: string | undefined; let mode: ApplyFitMode = 'auto'; let steps: string[] | undefined;
  let performers: PerformersMode | undefined; let toPool = false;
  let performersMix: PerformersMix | undefined;
  let performersDispatch: PerformersDispatch | undefined;
  const seen = new Set<string>();
  for (let i = 1; i < argv.length; i++) {
    const f = argv[i]!;
    if (!f.startsWith('--')) { if (file !== undefined) return { ok: false, error: tr(`нужен ровно один файл модели, лишний «${f}»`, `exactly one model file is needed, extra "${f}"`) }; file = f; continue; }
    if (seen.has(f)) return { ok: false, error: tr(`флаг ${f} повторён`, `flag ${f} repeated`) };
    seen.add(f);
    if (f === '--to-pool') { toPool = true; continue; } // flag without a value
    if (f !== '--fits' && f !== '--out' && f !== '--shape' && f !== '--steps' && f !== '--performers' && f !== '--performers-mix' && f !== '--performers-dispatch') return { ok: false, error: tr(`неизвестный флаг ${f} (у ops apply-fit: --fits, --out, --shape, --steps, --performers, --performers-mix, --performers-dispatch, --to-pool)`, `unknown flag ${f} (ops apply-fit has: --fits, --out, --shape, --steps, --performers, --performers-mix, --performers-dispatch, --to-pool)`) };
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--') || v === '') return { ok: false, error: tr(`${f}: нужно значение`, `${f}: a value is needed`) };
    i++;
    if (f === '--fits') fits = v;
    else if (f === '--out') out = v;
    else if (f === '--performers') { if (!(PERFORMERS_MODES as readonly string[]).includes(v)) return { ok: false, error: tr(`--performers: ${PERFORMERS_MODES.join(' | ')}, получено «${v}»`, `--performers: ${PERFORMERS_MODES.join(' | ')}, got "${v}"`) }; performers = v as PerformersMode; }
    else if (f === '--performers-dispatch') { if (!(PERFORMERS_DISPATCH as readonly string[]).includes(v)) return { ok: false, error: tr(`--performers-dispatch: ${PERFORMERS_DISPATCH.join(' | ')}, получено «${v}»`, `--performers-dispatch: ${PERFORMERS_DISPATCH.join(' | ')}, got "${v}"`) }; performersDispatch = v as PerformersDispatch; }
    else if (f === '--performers-mix') { if (!(PERFORMERS_MIX as readonly string[]).includes(v)) return { ok: false, error: tr(`--performers-mix: ${PERFORMERS_MIX.join(' | ')}, получено «${v}»`, `--performers-mix: ${PERFORMERS_MIX.join(' | ')}, got "${v}"`) }; performersMix = v as PerformersMix; }
    else if (f === '--shape') { if (!(APPLY_FIT_MODES as readonly string[]).includes(v)) return { ok: false, error: tr(`--shape: ${APPLY_FIT_MODES.join(' | ')}, получено «${v}»`, `--shape: ${APPLY_FIT_MODES.join(' | ')}, got "${v}"`) }; mode = v as ApplyFitMode; }
    else { steps = v.split(',').map((s) => s.trim()).filter((s) => s !== ''); if (steps.length === 0) return { ok: false, error: tr('--steps: пустой список', '--steps: an empty list') }; }
  }
  if (file === undefined) return { ok: false, error: tr('ops apply-fit: нужен файл модели', 'ops apply-fit: a model file is needed') };
  if (fits === undefined) return { ok: false, error: tr('ops apply-fit: нужен --fits <формы.json> (выход ops discover --fit-out)', 'ops apply-fit: --fits <shapes.json> is needed (the ops discover --fit-out output)') };
  if (out === undefined) return { ok: false, error: tr('ops apply-fit: нужен --out <модель.json> (или --out - — модель внутри конверта)', 'ops apply-fit: --out <model.json> is needed (or --out -, the model inside the envelope)') };
  if (toPool && performers === undefined) return { ok: false, error: tr('--to-pool — только вместе с --performers speed|speed+cv', '--to-pool only together with --performers speed|speed+cv') };
  if (performersDispatch !== undefined && performers === undefined) return { ok: false, error: tr('--performers-dispatch — только вместе с --performers speed|speed+cv', '--performers-dispatch only together with --performers speed|speed+cv') };
  if (performersMix !== undefined && performers === undefined) return { ok: false, error: tr('--performers-mix — только вместе с --performers speed|speed+cv', '--performers-mix only together with --performers speed|speed+cv') };
  if (mode === 'none' && performers === undefined) return { ok: false, error: tr('--shape none без --performers — переносить нечего', '--shape none without --performers: nothing to move') };
  return { ok: true, file, fits, out, mode, ...(steps !== undefined ? { steps } : {}), ...(performers !== undefined ? { performers, ...(toPool ? { toPool } : {}), ...(performersMix !== undefined ? { performersMix } : {}), ...(performersDispatch !== undefined ? { performersDispatch } : {}) } : {}) };
}

export function opsApplyFitMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const fail = (doc: OpsDoc): number => { stdout(JSON.stringify(doc, null, 2) + '\n'); log(`ops: ops apply-fit — ${doc.status}: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}`); return doc.code; };
  const p = parseApplyFitArgs(argv);
  if (!p.ok) return fail(envelope('error', opsMeta('apply-fit'), [issue('E_ARGS', p.error)]));
  const meta = opsMeta('apply-fit', { file: basename(p.file), fits: basename(p.fits), shape: p.mode, ...(p.performers !== undefined ? { performers: p.performers, ...(p.toPool === true ? { toPool: true } : {}) } : {}) });
  const outErr = p.out === '-' ? null : outPathError(p.out);
  if (outErr !== null) return fail(envelope('error', meta, [issue('E_ARGS', outErr)]));
  for (const [what, src] of [[tr('модель', 'model'), p.file], [tr('файл подбора', 'fit file'), p.fits]] as const) {
    if (p.out !== '-' && samePath(p.out, src)) return fail(envelope('error', meta, [issue('E_ARGS', tr(`--out совпадает с входом (${what} «${basename(src)}») — стёр бы его; укажите другой файл`, `--out is the same as an input (${what} "${basename(src)}") and would erase it; give another file`))]));
  }
  const read = (f: string): string | OpsIssue => {
    try { return readFileSync(f, 'utf-8'); } catch (e) { const why = (e as { code?: unknown }).code; return issue('E_READ', tr(`файл «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`, `file "${basename(f)}" is not readable${typeof why === 'string' ? ` (${why})` : ''}`)); }
  };
  const mt = read(p.file);
  if (typeof mt !== 'string') return fail(envelope('error', meta, [mt]));
  const ft = read(p.fits);
  if (typeof ft !== 'string') return fail(envelope('error', meta, [ft]));
  const r = opsApplyFitApply(mt, ft, p.fits, { mode: p.mode, ...(p.steps !== undefined ? { steps: p.steps } : {}), ...(p.performers !== undefined ? { performers: p.performers, toPool: p.toPool === true, ...(p.performersMix !== undefined ? { performersMix: p.performersMix } : {}), ...(p.performersDispatch !== undefined ? { performersDispatch: p.performersDispatch } : {}) } : {}) });
  const warns = r.warnings.map((w) => warnIssue('E_FIT', w));
  if (r.code !== 0 || r.text === undefined) return fail(envelope('invalid', meta, r.errors.map((e) => issue('E_FIT', e)), warns, { rows: r.rows, ...(r.performers !== undefined ? { performers: r.performers } : {}) }));
  for (const row of r.performers ?? []) log(tr(`ops: скорость людей «${row.step}»: ${row.status === 'applied' ? 'перенесена' : 'не тронута'} — ${row.why}`, `ops: people speed "${row.step}": ${row.status === 'applied' ? 'moved' : 'not touched'}: ${row.why}`));
  for (const row of r.rows) log(tr(`ops: шаг «${row.step}»: ${row.status === 'applied' ? `${row.from === null ? 'форма не выбрана' : SHAPE_WORD[row.from!]} → ${SHAPE_WORD[row.to!]}` : 'не тронут'} — ${row.why}`, `ops: step "${row.step}": ${row.status === 'applied' ? `${row.from === null ? 'no shape chosen' : distShapeWord(row.from!)} → ${distShapeWord(row.to!)}` : 'not touched'}: ${row.why}`));
  for (const w of r.warnings) log(`ops: ⚠ ${w}`);
  return emitArtifactEnvelope(envelope('ok', meta, [], warns, { format: r.format, rows: r.rows, ...(r.performers !== undefined ? { performers: r.performers } : {}) }) as unknown as OpsDoc<Record<string, unknown>>, r.text, p.out, log, stdout);
}
