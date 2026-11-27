/**
 * Б-51 / Б-507: `ops apply-fit` — перенос подобранной по журналу ФОРМЫ времени работы (`ops discover --fit-out`)
 * в схему: `station.shape` (+ `serviceQuantiles` для формы по квантилям).
 *
 *   ops apply-fit <модель.json> --fits <формы.json> --out <модель-с-формой.json> [--shape auto|best|quantiles] [--steps A,B]
 *
 * Что переносится — только ФОРМА. Среднее и cv шага (`serviceMean` / `serviceCv`) остаются числами схемы — у них свои
 * метки (замер, подгонка, правка руками), и форма их не переписывает; расхождение подбора со схемой > 10% названо.
 * Форма по квантилям масштабируется средним шага (`serviceMean`), поэтому единица времени точек на прогон не влияет;
 * точки переводятся в единицу модели только для чтения глазами.
 *
 * Выбор формы (`--shape`):
 *  - `auto` (по умолчанию): лучшая по AIC параметрическая форма, если KS её не отвергает И она не занижает p99 журнала
 *    больше чем на 15%; иначе — форма по квантилям журнала (если точек хватило); иначе шаг не трогается, с причиной;
 *  - `best`: лучшая по AIC всегда (отвергнутая KS — с предупреждением);
 *  - `quantiles`: форма по квантилям у каждого шага, где точки есть.
 * Экспонента переносится как `gamma`: при cv = 1 это ровно экспонента (Эрланг совпадает); при cv схемы ≠ 1 — сказано.
 * Константа (все значения равны) не переносится: это `serviceCv = 0`, а не форма.
 * Б-52: шаг, время которого неоднородно по типам/исполнителям/часам, переносится с предупреждением — одна форма
 * на шаг смешивает группы.
 *
 * Вход — файл конструктора 0.x или пакет 1.0; выход — в том же виде. Числа движка у шагов без новой формы — те же.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { emitArtifactEnvelope, outPathError, packageAsSandboxText } from './ops-run.js';
import { samePath } from './ops-migrate.js';
import {
  importSandbox, exportSandbox, validateSandbox, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, SHAPE_WORD,
  type DistShape, type SandboxNet,
} from '../logic/sandbox.js';
import { migrate, fnv, timeUnitOfWeek, PACKAGE_KIND, type ModelPackage, type TimeUnit } from '../contract/migrate.js';
import { quantilePointsMoments } from '@ops/core';
import type { StepFitRow } from '../logic/step-fits.js';
import type { PresenceResult } from '../logic/log-profile.js'; // U3-П5 (Б-721)
import { applyPerformers, PERFORMERS_MODES, type PerformersMode, type PerformerRow } from './ops-apply-performers.js'; // U2-П2
import { PERFORMERS_MIX, PERFORMERS_DISPATCH, type PerformersMix, type PerformersDispatch } from './ops-apply-performers.js'; // U3-П13 (Б-722, Б-723)

// U2-П2 (Б-505): `none` — форму не переносить (только скорости людей по --performers)
export type ApplyFitMode = 'auto' | 'best' | 'quantiles' | 'none';
export const APPLY_FIT_MODES: readonly ApplyFitMode[] = ['auto', 'best', 'quantiles', 'none'];
/** расхождение среднего/cv подбора со схемой, после которого — предупреждение (доля) */
export const FIT_SCHEMA_GAP = 0.1;
/** занижение p99 журнала формой, после которого `auto` берёт квантили (как `TAIL_UNDER_PCT` подбора) */
export const AUTO_TAIL_UNDER_PCT = 15;
/** часов в единице модели */
const HOURS_PER: Record<TimeUnit, number> = { minute: 1 / 60, hour: 1, day: 24, week: 168 };

export interface ApplyFitRow {
  step: string;
  /** что сделано: перенесено / не тронуто */
  status: 'applied' | 'kept';
  from?: DistShape | null;
  to?: DistShape;
  /** почему эта форма (или почему шаг не тронут) */
  why: string;
  /** подбор: n, KS, лучшая форма */
  n?: number;
}

export interface ApplyFitResult {
  code: 0 | 1;
  text?: string;
  rows: ApplyFitRow[];
  errors: string[];
  warnings: string[];
  format?: 'package' | 'sandbox-net-0.x';
  /** U2-П2 (Б-505): скорость по исполнителю — что сделано по шагам (только с --performers) */
  performers?: PerformerRow[];
}

const pct = (x: number): string => `${(x * 100).toFixed(0)}%`;

/** Что перенести на шаг по строке подбора. `undefined` у `to` — шаг не трогается (причина в `why`). */
export function chooseShape(row: StepFitRow, mode: ApplyFitMode): { to?: DistShape; why: string; warn?: string } {
  if (mode === 'none') return { why: 'форма не переносится (--shape none)' }; // U2-П2
  if (row.best === undefined) return { why: `подбор не сделан: ${row.refused ?? 'нет данных'}` };
  const q = row.quantiles !== undefined && 'points' in row.quantiles ? row.quantiles : undefined;
  const qWhy = row.quantiles !== undefined && 'refused' in row.quantiles ? row.quantiles.refused : 'точек формы нет в файле подбора';
  const tailGap = row.tail?.p99GapPct ?? 0;
  const param = (): { to?: DistShape; why: string; warn?: string } => {
    const k = row.best!.kind;
    const ks = `KS ${row.best!.ks.toFixed(3)}${row.best!.fits ? ', не отвергается' : ', ОТВЕРГАЕТСЯ'}`;
    const warn = row.best!.fits ? undefined : `шаг «${row.step}»: форма «${row.best!.label}» отвергается KS — перенесена по --shape best`;
    if (k === 'deterministic') return { why: 'все значения журнала одинаковы — это serviceCv = 0, а не форма; не перенесено' };
    if (k === 'exponential') return { to: 'gamma', why: `экспонента по журналу (AIC, ${ks}) → gamma: при cv = 1 это ровно экспонента`, ...(warn !== undefined ? { warn } : {}) };
    return { to: k as DistShape, why: `${row.best!.label} — лучшая по AIC (${ks})`, ...(warn !== undefined ? { warn } : {}) };
  };
  if (mode === 'quantiles') return q !== undefined ? { to: 'quantiles', why: `по квантилям журнала (${q.points.length} точек, n = ${row.n}) — по --shape quantiles` } : { why: `форма по квантилям: ${qWhy}` };
  if (mode === 'best') return param();
  // auto
  if (row.best.kind === 'deterministic') return param();
  const under = tailGap < -AUTO_TAIL_UNDER_PCT;
  if (row.best.fits && !under) return param();
  const reason = !row.best.fits
    ? `лучшая параметрическая форма «${row.best.label}» отвергается KS (${row.best.ks.toFixed(3)})`
    : `«${row.best.label}» занижает p99 журнала на ${(-tailGap).toFixed(0)}%`;
  if (q !== undefined) return { to: 'quantiles', why: `${reason} → по квантилям журнала (${q.points.length} точек, n = ${row.n}): хвост как в данных` };
  return { why: `${reason}, а форма по квантилям недоступна (${qWhy}) — шаг не тронут` };
}

/** Чистая часть: модель + файл подбора → модель с формой. */
export function opsApplyFitApply(modelText: string, fitsText: string, fitsFile: string, opts: { mode?: ApplyFitMode; steps?: string[]; performers?: PerformersMode; toPool?: boolean; performersMix?: PerformersMix; performersDispatch?: PerformersDispatch } = {}): ApplyFitResult {
  const mode = opts.mode ?? 'auto';
  const errors: string[] = [];
  const warnings: string[] = [];
  // файл подбора — настоящий выход `ops discover --fit-out`
  let fits: { meta?: Record<string, unknown>; steps?: unknown };
  try { fits = JSON.parse(fitsText) as typeof fits; } catch (e) { return { code: 1, rows: [], errors: [`файл подбора не JSON: ${e instanceof Error ? e.message : String(e)}`], warnings }; }
  if (fits === null || typeof fits !== 'object' || fits.meta?.['tool'] !== 'ops discover --fit-out' || !Array.isArray(fits.steps)) {
    return { code: 1, rows: [], errors: ['файл подбора — не выход ops discover --fit-out (нет meta.tool или steps)'], warnings };
  }
  if (fits.meta['unit'] !== 'ч') return { code: 1, rows: [], errors: [`файл подбора: единица «${String(fits.meta['unit'])}» — ожидались часы («ч»)`], warnings };
  const rowsIn = fits.steps as StepFitRow[];

  // модель: пакет 1.0 или 0.x
  let inPkg: ModelPackage | undefined;
  try { const k = (JSON.parse(modelText) as { kind?: unknown } | null)?.kind; if (k === PACKAGE_KIND) inPkg = JSON.parse(modelText) as ModelPackage; } catch { /* разбор ниже скажет */ }
  const t = packageAsSandboxText(modelText);
  if ('error' in t) return { code: 1, rows: [], errors: [t.error], warnings };
  let imp: ReturnType<typeof importSandbox>;
  try { imp = importSandbox(t.text); } catch (e) { return { code: 1, rows: [], errors: [`модель не загружена: ${e instanceof Error ? e.message : String(e)}`], warnings }; }
  const net0 = imp.net;
  const unit: TimeUnit = inPkg?.model.timeUnit ?? timeUnitOfWeek(net0.costs?.unitsPerWeek) ?? 'hour';
  const unitUnknown = inPkg === undefined && timeUnitOfWeek(net0.costs?.unitsPerWeek) === null;
  const UNIT_NOTE = 'единица времени модели не записана — точки формы по квантилям записаны в часах (как у ops discover); на прогон это не влияет: форму масштабирует serviceMean';

  const wanted = opts.steps !== undefined ? new Set(opts.steps) : undefined;
  for (const s of wanted ?? []) if (!net0.stations.some((st) => st.id === s)) errors.push(`--steps: шага «${s}» в модели нет`);
  if (errors.length > 0) return { code: 1, rows: [], errors, warnings };

  const rows: ApplyFitRow[] = [];
  const stations = net0.stations.map((st) => ({ ...st }));
  for (const row of rowsIn) {
    if (typeof row?.step !== 'string') continue;
    if (wanted !== undefined && !wanted.has(row.step)) continue;
    const st = stations.find((s) => s.id === row.step);
    if (st === undefined) { warnings.push(`в файле подбора шаг «${row.step}», которого нет в модели — пропущен`); continue; }
    const c = chooseShape(row, mode);
    if (c.warn !== undefined) warnings.push(c.warn);
    if (c.to === undefined) { rows.push({ step: row.step, status: 'kept', from: st.shape ?? null, why: c.why, n: row.n }); continue; }
    // Б-52: одна форма на неоднородный шаг — назвать
    for (const sp of row.splits ?? []) {
      if (sp.heterogeneous === true) warnings.push(`шаг «${row.step}»: время работы неоднородно (${sp.by}) — одна форма на шаг смешивает группы; см. --fit-out, splits`);
    }
    // форма переносится, числа схемы — нет; расхождение подбора со схемой > 10% — сказать
    if (row.best !== undefined && c.to !== 'quantiles') {
      const meanGap = st.serviceMean > 0 ? row.best.mean * (1 / HOURS_PER[unit]) / st.serviceMean - 1 : 0;
      if (Math.abs(meanGap) > FIT_SCHEMA_GAP) warnings.push(`шаг «${row.step}»: среднее по журналу ${+(row.best.mean / HOURS_PER[unit]).toPrecision(4)} против ${st.serviceMean} в схеме (${meanGap > 0 ? '+' : ''}${pct(meanGap)}) — схему могли поправить после журнала; форма перенесена, числа не тронуты`);
      const cvRef = c.to === 'gamma' && row.best.kind === 'exponential' ? 1 : row.best.cv;
      if (Math.abs(st.serviceCv - cvRef) > FIT_SCHEMA_GAP * Math.max(cvRef, 1e-9)) warnings.push(`шаг «${row.step}»: разброс по журналу cv ${+cvRef.toPrecision(3)} против ${st.serviceCv} в схеме — форма «${SHAPE_WORD[c.to]}» возьмёт cv схемы`);
    }
    const from = st.shape ?? null;
    st.shape = c.to;
    if (c.to === 'quantiles') {
      const q = row.quantiles as { points: Array<[number, number]> };
      const k = 1 / HOURS_PER[unit];
      if (unitUnknown && !warnings.includes(UNIT_NOTE)) warnings.push(UNIT_NOTE);
      st.serviceQuantiles = q.points.map(([p, x]) => [p, +(x * k).toPrecision(6)] as [number, number]);
      const m = quantilePointsMoments(st.serviceQuantiles);
      if (Math.abs(st.serviceCv - m.cv) > FIT_SCHEMA_GAP * Math.max(m.cv, 1e-9)) warnings.push(`шаг «${row.step}»: разброс точек cv ${+m.cv.toPrecision(3)} против serviceCv ${st.serviceCv} в схеме — симуляция возьмёт точки, формулы (Кингман, Эрланг) — serviceCv`);
    } else delete st.serviceQuantiles;
    rows.push({ step: row.step, status: 'applied', from, to: c.to, why: c.why, n: row.n });
  }
  for (const st of stations) {
    if (wanted !== undefined && !wanted.has(st.id)) continue;
    if (!rowsIn.some((r) => r?.step === st.id)) rows.push({ step: st.id, status: 'kept', from: st.shape ?? null, why: 'шага нет в файле подбора (не было записей «начало — конец»)' });
  }
  let net: SandboxNet = { ...net0, stations };
  // U3-П5 (Б-50, ревью): форма подобрана не по той же обучающей части, что срез сети, — срез снимается, с предупреждением
  if (net.logSplit !== undefined && fits.meta['holdout'] !== net.logSplit.holdout) {
    warnings.push(`срез журнала (net.logSplit, доля ${net.logSplit.holdout}) снят: файл подбора построен ${typeof fits.meta['holdout'] === 'number' ? `с другой долей (${fits.meta['holdout']})` : 'по журналу целиком'} — сверка по прежнему срезу ничего не докажет`);
    const { logSplit: _ls, ...rest } = net; net = rest as SandboxNet;
  }
  // U2-П2 (Б-505): скорость по исполнителю — тем же путём, после формы; без флага ветка не исполняется
  const perf = opts.performers !== undefined
    ? applyPerformers(net, rowsIn, { mode: opts.performers, toPool: opts.toPool === true, ...(wanted !== undefined ? { steps: wanted } : {}), file: basename(fitsFile), ...(Array.isArray((fits as { presence?: unknown }).presence) ? { presence: (fits as { presence: PresenceResult[] }).presence, unitPerHour: 1 / HOURS_PER[unit] } : {}) /* U3-П5 (Б-721) */, ...(opts.performersMix !== undefined ? { mix: opts.performersMix } : {}), ...(opts.performersDispatch !== undefined ? { dispatch: opts.performersDispatch } : {}) /* U3-П13 */ })
    : undefined;
  if (perf !== undefined) {
    net = perf.net;
    warnings.push(...perf.warnings);
    if (!rowsIn.some((r) => r?.performers !== undefined)) warnings.push('в файле подбора нет скоростей по исполнителям (в журнале нет колонки исполнителя) — --performers ничего не перенёс');
  }
  const pr = perf !== undefined ? { performers: perf.rows } : {};
  const bad = validateSandbox(net).filter((i) => i.severity === 'error');
  if (bad.length > 0) return { code: 1, rows, errors: bad.map((i) => `${i.where !== undefined ? `«${i.where}»: ` : ''}${i.text}`), warnings, ...pr };

  if (inPkg === undefined) return { code: 0, text: exportSandbox(net, imp.positions, imp.people), rows, errors, warnings, format: 'sandbox-net-0.x', ...pr };
  // пакет → пакет: всё сверх модели — как во входе; модель — с формой; единица — входа; хэши пересчитаны
  const m = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: imp.positions, ...(Object.keys(imp.people).length > 0 ? { people: imp.people } : {}) }, { packageId: inPkg.manifest.packageId, createdAt: inPkg.manifest.createdAt });
  const { blockUses: _b, ...rest } = m.model as Record<string, unknown>;
  const model = { ...rest, timeUnit: inPkg.model.timeUnit } as ModelPackage['model'];
  const applied = rows.filter((r) => r.status === 'applied');
  const assumptions = [
    ...inPkg.assumptions.filter((a) => !applied.some((r) => a.id === `apply-fit-${r.step}`)),
    ...applied.map((r) => ({ id: `apply-fit-${r.step}`, text: `форма времени работы «${r.step}» — ${SHAPE_WORD[r.to!]} по журналу (${basename(fitsFile)}, n = ${r.n ?? '—'}): ${r.why}`, paths: [`${r.step}.serviceMean`, `${r.step}.serviceCv`], origin: 'log-import' as const })),
  ].filter((a) => !(perf?.assumptions ?? []).some((x) => x.id === a.id)); // U2-П2: повторный перенос заменяет своё допущение
  for (const a of perf?.assumptions ?? []) assumptions.push({ ...a, origin: 'log-import' as const });
  const pkg: ModelPackage = { ...inPkg, manifest: { ...inPkg.manifest, hashes: { model: fnv(model), parameters: fnv(inPkg.parameters) } }, model, assumptions };
  return { code: 0, text: JSON.stringify(pkg, null, 2) + '\n', rows, errors, warnings, format: 'package', ...pr };
}

type Parsed = { ok: true; file: string; fits: string; out: string; mode: ApplyFitMode; steps?: string[]; performers?: PerformersMode; toPool?: boolean; performersMix?: PerformersMix; performersDispatch?: PerformersDispatch } | { ok: false; error: string };

export function parseApplyFitArgs(argv: readonly string[]): Parsed {
  let file: string | undefined; let fits: string | undefined; let out: string | undefined; let mode: ApplyFitMode = 'auto'; let steps: string[] | undefined;
  let performers: PerformersMode | undefined; let toPool = false; // U2-П2
  let performersMix: PerformersMix | undefined; // U3-П13 (Б-722)
  let performersDispatch: PerformersDispatch | undefined; // U3-П13 (Б-723)
  const seen = new Set<string>();
  for (let i = 1; i < argv.length; i++) {
    const f = argv[i]!;
    if (!f.startsWith('--')) { if (file !== undefined) return { ok: false, error: `нужен ровно один файл модели, лишний «${f}»` }; file = f; continue; }
    if (seen.has(f)) return { ok: false, error: `флаг ${f} повторён` };
    seen.add(f);
    if (f === '--to-pool') { toPool = true; continue; } // U2-П2: флаг без значения
    if (f !== '--fits' && f !== '--out' && f !== '--shape' && f !== '--steps' && f !== '--performers' && f !== '--performers-mix' && f !== '--performers-dispatch') return { ok: false, error: `неизвестный флаг ${f} (у ops apply-fit: --fits, --out, --shape, --steps, --performers, --performers-mix, --performers-dispatch, --to-pool)` }; // U3-П13: --performers-mix, --performers-dispatch
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--') || v === '') return { ok: false, error: `${f}: нужно значение` };
    i++;
    if (f === '--fits') fits = v;
    else if (f === '--out') out = v;
    else if (f === '--performers') { if (!(PERFORMERS_MODES as readonly string[]).includes(v)) return { ok: false, error: `--performers: ${PERFORMERS_MODES.join(' | ')}, получено «${v}»` }; performers = v as PerformersMode; }
    else if (f === '--performers-dispatch') { if (!(PERFORMERS_DISPATCH as readonly string[]).includes(v)) return { ok: false, error: `--performers-dispatch: ${PERFORMERS_DISPATCH.join(' | ')}, получено «${v}»` }; performersDispatch = v as PerformersDispatch; } // U3-П13
    else if (f === '--performers-mix') { if (!(PERFORMERS_MIX as readonly string[]).includes(v)) return { ok: false, error: `--performers-mix: ${PERFORMERS_MIX.join(' | ')}, получено «${v}»` }; performersMix = v as PerformersMix; } // U3-П13
    else if (f === '--shape') { if (!(APPLY_FIT_MODES as readonly string[]).includes(v)) return { ok: false, error: `--shape: ${APPLY_FIT_MODES.join(' | ')}, получено «${v}»` }; mode = v as ApplyFitMode; }
    else { steps = v.split(',').map((s) => s.trim()).filter((s) => s !== ''); if (steps.length === 0) return { ok: false, error: '--steps: пустой список' }; }
  }
  if (file === undefined) return { ok: false, error: 'ops apply-fit: нужен файл модели' };
  if (fits === undefined) return { ok: false, error: 'ops apply-fit: нужен --fits <формы.json> (выход ops discover --fit-out)' };
  if (out === undefined) return { ok: false, error: 'ops apply-fit: нужен --out <модель.json> (или --out - — модель внутри конверта)' };
  if (toPool && performers === undefined) return { ok: false, error: '--to-pool — только вместе с --performers speed|speed+cv' };
  if (performersDispatch !== undefined && performers === undefined) return { ok: false, error: '--performers-dispatch — только вместе с --performers speed|speed+cv' }; // U3-П13
  if (performersMix !== undefined && performers === undefined) return { ok: false, error: '--performers-mix — только вместе с --performers speed|speed+cv' }; // U3-П13
  if (mode === 'none' && performers === undefined) return { ok: false, error: '--shape none без --performers — переносить нечего' };
  return { ok: true, file, fits, out, mode, ...(steps !== undefined ? { steps } : {}), ...(performers !== undefined ? { performers, ...(toPool ? { toPool } : {}), ...(performersMix !== undefined ? { performersMix } : {}), ...(performersDispatch !== undefined ? { performersDispatch } : {}) } : {}) };
}

export function opsApplyFitMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const fail = (doc: OpsDoc): number => { stdout(JSON.stringify(doc, null, 2) + '\n'); log(`ops: ops apply-fit — ${doc.status}: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}`); return doc.code; };
  const p = parseApplyFitArgs(argv);
  if (!p.ok) return fail(envelope('error', opsMeta('apply-fit'), [issue('E_ARGS', p.error)]));
  const meta = opsMeta('apply-fit', { file: basename(p.file), fits: basename(p.fits), shape: p.mode, ...(p.performers !== undefined ? { performers: p.performers, ...(p.toPool === true ? { toPool: true } : {}) } : {}) }); // U2-П2
  const outErr = p.out === '-' ? null : outPathError(p.out);
  if (outErr !== null) return fail(envelope('error', meta, [issue('E_ARGS', outErr)]));
  for (const [what, src] of [['модель', p.file], ['файл подбора', p.fits]] as const) {
    if (p.out !== '-' && samePath(p.out, src)) return fail(envelope('error', meta, [issue('E_ARGS', `--out совпадает с входом (${what} «${basename(src)}») — стёр бы его; укажите другой файл`)]));
  }
  const read = (f: string): string | OpsIssue => {
    try { return readFileSync(f, 'utf-8'); } catch (e) { const why = (e as { code?: unknown }).code; return issue('E_READ', `файл «${basename(f)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`); }
  };
  const mt = read(p.file);
  if (typeof mt !== 'string') return fail(envelope('error', meta, [mt]));
  const ft = read(p.fits);
  if (typeof ft !== 'string') return fail(envelope('error', meta, [ft]));
  const r = opsApplyFitApply(mt, ft, p.fits, { mode: p.mode, ...(p.steps !== undefined ? { steps: p.steps } : {}), ...(p.performers !== undefined ? { performers: p.performers, toPool: p.toPool === true, ...(p.performersMix !== undefined ? { performersMix: p.performersMix } : {}), ...(p.performersDispatch !== undefined ? { performersDispatch: p.performersDispatch } : {}) } : {}) });
  const warns = r.warnings.map((w) => warnIssue('E_FIT', w));
  if (r.code !== 0 || r.text === undefined) return fail(envelope('invalid', meta, r.errors.map((e) => issue('E_FIT', e)), warns, { rows: r.rows, ...(r.performers !== undefined ? { performers: r.performers } : {}) }));
  for (const row of r.performers ?? []) log(`ops: скорость людей «${row.step}»: ${row.status === 'applied' ? 'перенесена' : 'не тронута'} — ${row.why}`); // U2-П2
  for (const row of r.rows) log(`ops: шаг «${row.step}»: ${row.status === 'applied' ? `${row.from === null ? 'форма не выбрана' : SHAPE_WORD[row.from!]} → ${SHAPE_WORD[row.to!]}` : 'не тронут'} — ${row.why}`);
  for (const w of r.warnings) log(`ops: ⚠ ${w}`);
  return emitArtifactEnvelope(envelope('ok', meta, [], warns, { format: r.format, rows: r.rows, ...(r.performers !== undefined ? { performers: r.performers } : {}) }) as unknown as OpsDoc<Record<string, unknown>>, r.text, p.out, log, stdout);
}
