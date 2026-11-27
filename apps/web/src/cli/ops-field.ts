/**
 * Field questions and the import of answers back (`logic/field-questions.ts`).
 *
 *   ops field-questions <net.json> [variant.json…] [--voi <readiness --voi envelope>] [--gaps <gaps.json of ops draft>] [--max n] [--md task.md]
 *     [--form form.csv|form.json] [--out envelope.json] [--title "…"] [--date DD.MM.YYYY]
 *     [--metric m] [--min-effect %] [--R n] [--seed n] [--warmup t] [--horizon t]
 *   ops field-answers <net.json> --questions <field-questions envelope> --answers <form.csv|json>
 *     [--net-out model.json] [--date YYYY-MM-DD] [--out envelope.json]
 *
 * field-questions: value of information is a ready `ops readiness --voi` envelope (--voi) or is computed here along the
 * same path (`opsReadinessVoi`; variants are files or model levers). The document for the performer (--md) goes
 * through the leak filter as a whole: if a leak is found the document is not written (refusal with a reason). The
 * envelope (--out) is the key to the form: the plan with model numbers and "not asked" with reasons; it is what
 * field-answers takes.
 *
 * field-answers: form → model numbers with a mark and a source; rows not understood (rejectedRows), questions not
 * imported (notImported) and incomplete ones (short) are separate lists; a before/after diff. The model with answers
 * goes to --net-out (in the same form as the input: a 1.0 package or a 0.x designer file); without --net-out there is
 * only the report.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { outPathError, writeAtomic, packageAsSandboxText, type OpsRunArgs } from './ops-run.js';
import { samePath } from './ops-migrate.js';
import { emitDoc } from './ops-calibrate-journal.js';
import { opsReadinessVoi } from './ops-voi.js';
import { importSandbox, exportSandbox, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, type SandboxNet } from '../logic/sandbox.js';
import { migrate, fnv, timeUnitOfWeek, PACKAGE_KIND, type ModelPackage, type TimeUnit } from '../contract/migrate.js';
import type { VoiReport } from '../logic/voi.js';
import { paramValue } from '../logic/param-marks.js';
import {
  fieldPlan, draftGapPaths, fieldMarkdown, fieldFormCsv, fieldFormJson, fieldDocLeaks, parseFieldForm, applyFieldAnswers, fieldDate,
  FIELD_MAX_QUESTIONS, type FieldPlan, type FieldImport,
} from '../logic/field-questions.js';

export const FIELD_Q_USAGE = 'usage: ops field-questions <net.json> [вариант.json…] [--voi <конверт readiness --voi>] [--gaps <gaps.json ops draft>] [--max n] [--md задание.md] [--form бланк.csv|бланк.json] [--out конверт.json] [--title «…»] [--date ДД.ММ.ГГГГ] [--metric m] [--min-effect %] [--R n] [--seed n] [--warmup t] [--horizon t]';
export const FIELD_A_USAGE = 'usage: ops field-answers <net.json> --questions <конверт field-questions> --answers <бланк.csv|json> [--net-out модель.json] [--date ГГГГ-ММ-ДД] [--out конверт.json]';

const HOURS_PER: Record<TimeUnit, number> = { minute: 1 / 60, hour: 1, day: 24, week: 168 };

export interface FieldQArgs {
  nets: string[]; voi?: string; gaps?: string; max?: number; md?: string; form?: string; out: string; title?: string; date?: string;
  metric?: string; minEffect?: number; replications?: number; seed?: number; warmup?: number; horizon?: number;
}
export interface FieldAArgs { net: string; questions: string; answers: string; netOut?: string; date?: string; out: string }

type Parsed<T> = { ok: true; a: T } | { ok: false; error: string };

/** Shared parsing: positionals + flags with a value; a repeated flag is an error. */
function flags(argv: readonly string[], known: readonly string[]): { pos: string[]; v: Record<string, string> } | { error: string } {
  const pos: string[] = []; const v: Record<string, string> = {};
  for (let i = 1; i < argv.length; i++) {
    let f = argv[i]!;
    let val: string | undefined;
    if (!f.startsWith('--')) { pos.push(f); continue; }
    const eq = f.indexOf('=');
    if (eq > 0) { val = f.slice(eq + 1); f = f.slice(0, eq); }
    if (!known.includes(f)) return { error: `неизвестный флаг ${f}` };
    if (v[f] !== undefined) return { error: `флаг ${f} повторён` };
    if (val === undefined) { val = argv[i + 1]; i++; }
    if (val === undefined || val === '' || (val.startsWith('--') && f !== '--title')) return { error: `${f}: нужно значение` };
    v[f] = val;
  }
  return { pos, v };
}

export function parseFieldQArgs(argv: readonly string[]): Parsed<FieldQArgs> {
  const p = flags(argv, ['--voi', '--gaps', '--max', '--md', '--form', '--out', '--title', '--date', '--metric', '--min-effect', '--R', '--seed', '--warmup', '--horizon']);
  if ('error' in p) return { ok: false, error: p.error };
  const { pos, v } = p;
  if (pos.length === 0) return { ok: false, error: 'не задана модель: ops field-questions <net.json>' };
  const a: FieldQArgs = { nets: pos, out: v['--out'] ?? '-' };
  const int = (f: string, min: number): number | string | undefined => {
    const x = v[f]; if (x === undefined) return undefined;
    return /^\d+$/.test(x) && Number(x) >= min ? Number(x) : `${f} — целое ≥ ${min}, получено «${x}»`;
  };
  const pos0 = (f: string, strict: boolean): number | string | undefined => {
    const x = v[f]; if (x === undefined) return undefined;
    const n = Number(x); return Number.isFinite(n) && (strict ? n > 0 : n >= 0) ? n : `${f} — число ${strict ? '> 0' : '≥ 0'}, получено «${x}»`;
  };
  const set = <K extends keyof FieldQArgs>(k: K, x: number | string | undefined): string | null => { if (typeof x === 'string') return x; if (x !== undefined) (a as unknown as Record<string, unknown>)[k] = x; return null; };
  for (const e of [set('max', int('--max', 1)), set('replications', int('--R', 2)), set('seed', int('--seed', 0)), set('warmup', pos0('--warmup', false)), set('horizon', pos0('--horizon', true)), set('minEffect', pos0('--min-effect', false))]) if (e !== null) return { ok: false, error: e };
  if (v['--voi'] !== undefined) {
    a.voi = v['--voi'];
    const run = ['--metric', '--min-effect', '--R', '--seed', '--warmup', '--horizon'].filter((f) => v[f] !== undefined);
    if (run.length > 0) return { ok: false, error: `${run.join(', ')} — вместе с --voi не нужны: ценность информации уже посчитана в конверте` };
    if (pos.length > 1) return { ok: false, error: 'варианты — вместе с --voi не нужны: они уже учтены в конверте' };
  }
  for (const k of ['--md', '--form', '--title', '--date', '--metric', '--gaps'] as const) if (v[k] !== undefined) (a as unknown as Record<string, string>)[({ '--md': 'md', '--form': 'form', '--title': 'title', '--date': 'date', '--metric': 'metric', '--gaps': 'gaps' })[k]] = v[k]!;
  if (a.form !== undefined && !/\.(csv|json)$/i.test(a.form)) return { ok: false, error: '--form: бланк — .csv или .json' };
  for (const [f, path] of [['--md', a.md], ['--form', a.form], ['--out', a.out]] as const) {
    if (path === undefined || path === '-') continue;
    if (pos.some((n) => samePath(n, path)) || [a.voi, a.gaps].some((x) => x !== undefined && samePath(x, path))) return { ok: false, error: `${f} совпадает со входным файлом — вход не перезаписывается` };
  }
  return { ok: true, a };
}

export function parseFieldAArgs(argv: readonly string[]): Parsed<FieldAArgs> {
  const p = flags(argv, ['--questions', '--answers', '--net-out', '--date', '--out']);
  if ('error' in p) return { ok: false, error: p.error };
  const { pos, v } = p;
  if (pos.length !== 1) return { ok: false, error: `нужна ровно одна модель, получено ${pos.length}` };
  if (v['--questions'] === undefined) return { ok: false, error: 'нужен --questions <конверт ops field-questions> — без него ответы не к чему привязать' };
  if (v['--answers'] === undefined) return { ok: false, error: 'нужен --answers <бланк.csv|json>' };
  if (v['--date'] !== undefined && fieldDate(v['--date']) === null) return { ok: false, error: `--date: ГГГГ-ММ-ДД или ДД.ММ.ГГГГ, получено «${v['--date']}»` };
  const a: FieldAArgs = { net: pos[0]!, questions: v['--questions'], answers: v['--answers'], out: v['--out'] ?? '-', ...(v['--net-out'] !== undefined ? { netOut: v['--net-out'] } : {}), ...(v['--date'] !== undefined ? { date: v['--date'] } : {}) };
  for (const [f, path] of [['--net-out', a.netOut], ['--out', a.out]] as const) {
    if (path === undefined || path === '-') continue;
    if ([a.questions, a.answers].some((x) => samePath(x, path))) return { ok: false, error: `${f} совпадает с конвертом вопросов или бланком` };
  }
  if (a.netOut !== undefined && samePath(a.netOut, a.net)) return { ok: false, error: '--net-out совпадает с моделью — вход не перезаписывается (модель с ответами — новым файлом)' };
  if (a.netOut !== undefined && a.out !== '-' && samePath(a.netOut, a.out)) return { ok: false, error: '--net-out совпадает с --out' };
  return { ok: true, a };
}

/** Model → network, hours per unit, source form (for writing back). */
interface Loaded { net: SandboxNet; hoursPerUnit: number | null; pkg?: ModelPackage; positions: Record<string, unknown>; people: Record<string, unknown> }
function loadModel(text: string): Loaded | { error: string } {
  let pkg: ModelPackage | undefined;
  try { const j = JSON.parse(text) as { kind?: unknown } | null; if (j?.kind === PACKAGE_KIND) pkg = j as ModelPackage; } catch { /* importSandbox will report it */ }
  const t = packageAsSandboxText(text);
  if ('error' in t) return { error: t.error };
  try {
    const imp = importSandbox(t.text);
    const unit: TimeUnit | null = pkg?.model.timeUnit ?? timeUnitOfWeek(imp.net.costs?.unitsPerWeek);
    return { net: imp.net, hoursPerUnit: unit === null ? null : HOURS_PER[unit], ...(pkg !== undefined ? { pkg } : {}), positions: imp.positions as Record<string, unknown>, people: (imp.people ?? {}) as Record<string, unknown> };
  } catch (e) { return { error: `модель не загружена: ${e instanceof Error ? e.message : String(e)}` }; }
}

/** Network → text in the input form (package: marks of changed numbers and hashes recomputed, everything else as in the input). */
export function modelText(l: Loaded, net: SandboxNet, changed: readonly string[]): string {
  if (l.pkg === undefined) return exportSandbox(net, l.positions as never, l.people as never);
  const m = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: l.positions as never, ...(Object.keys(l.people).length > 0 ? { people: l.people as never } : {}) }, { packageId: l.pkg.manifest.packageId, createdAt: l.pkg.manifest.createdAt });
  const parameters = { ...l.pkg.parameters };
  for (const p of changed) if (m.parameters[p] !== undefined) parameters[p] = m.parameters[p]!;
  const { blockUses: _b, ...rest } = m.model as Record<string, unknown>;
  const model = { ...rest, timeUnit: l.pkg.model.timeUnit } as ModelPackage['model'];
  return JSON.stringify({ ...l.pkg, manifest: { ...l.pkg.manifest, hashes: { model: fnv(model), parameters: fnv(parameters) } }, model, parameters }, null, 2) + '\n';
}

export interface FieldQResult { plan: FieldPlan; markdown: string; form: string; formKind: 'csv' | 'json'; model: string; voiFrom: 'file' | 'computed' }

/** Pure part of field-questions (the caller reads the files). */
export async function opsFieldQuestions(inputs: ReadonlyArray<{ text: string; file: string }>, a: FieldQArgs, voiText?: string, gapsText?: string): Promise<OpsDoc<FieldQResult>> {
  const meta = opsMeta('field-questions', { model: basename(inputs[0]!.file) });
  const l = loadModel(inputs[0]!.text);
  if ('error' in l) return envelope('invalid', meta, [issue('E_MODEL', l.error)]);
  let voi: VoiReport;
  const warnings: OpsIssue[] = [];
  if (voiText !== undefined) {
    let d: { meta?: { tool?: string; model?: string; files?: string[] }; status?: string; result?: { voi?: VoiReport } };
    try { d = JSON.parse(voiText.charCodeAt(0) === 0xfeff ? voiText.slice(1) : voiText) as typeof d; } catch (e) { return envelope('error', meta, [issue('E_ARGS', `--voi — не JSON: ${e instanceof Error ? e.message : String(e)}`)]); }
    if (d?.meta?.tool !== 'ops readiness' || d.result?.voi === undefined) return envelope('error', meta, [issue('E_ARGS', '--voi — не конверт ops readiness --voi (нет meta.tool «ops readiness» или result.voi)')]);
    if (d.status !== 'ok') return envelope('refused', meta, [issue('E_VOI', `конверт --voi со статусом «${String(d.status)}» — ценности информации в нём нет`)]);
    voi = d.result.voi;
    // the envelope's paths must exist in this model — otherwise the envelope is from another model
    const foreign = voi.items.map((i) => i.path).filter((p) => paramValue(l.net, p) === undefined);
    if (foreign.length > 0) return envelope('refused', meta, [issue('E_VOI', `конверт --voi — от другой модели: чисел ${foreign.slice(0, 5).join(', ')}${foreign.length > 5 ? ' и др.' : ''} в ней нет`)]);
    const was = voi.items.filter((i) => { const v = paramValue(l.net, i.path); return v !== undefined && Math.abs(v - i.value) > 1e-9 * Math.max(1, Math.abs(v)); });
    if (was.length > 0) warnings.push(warnIssue('E_FIELD_VOI_STALE', `числа модели изменились после расчёта --voi (${was.slice(0, 5).map((i) => i.path).join(', ')}) — порядок вопросов может быть устаревшим; пересчитайте ops readiness --voi`));
  } else {
    const run: OpsRunArgs = { net: inputs[0]!.file, out: '-', ...(a.metric !== undefined ? { metric: a.metric } : {}), ...(a.minEffect !== undefined ? { minEffect: a.minEffect } : {}), ...(a.replications !== undefined ? { replications: a.replications } : {}), ...(a.seed !== undefined ? { seed: a.seed } : {}), ...(a.warmup !== undefined ? { warmup: a.warmup } : {}), ...(a.horizon !== undefined ? { horizon: a.horizon } : {}) } as OpsRunArgs;
    const doc = await opsReadinessVoi(inputs, run);
    if (doc.status !== 'ok' || doc.result === undefined) return envelope(doc.status === 'error' ? 'error' : 'refused', { ...meta, ...doc.meta, tool: meta.tool }, doc.errors.length > 0 ? doc.errors : [issue('E_VOI', 'ценность информации не посчитана')], doc.warnings);
    voi = doc.result.voi;
    Object.assign(meta, { metric: voi.metric, seed: voi.seed, replications: voi.R, warmup: voi.warmup, horizon: voi.horizon });
    warnings.push(...doc.warnings);
  }
  // gaps of an ops draft go as a tail after value of information
  let gaps: ReturnType<typeof draftGapPaths> | undefined;
  if (gapsText !== undefined) {
    try { gaps = draftGapPaths(JSON.parse(gapsText.charCodeAt(0) === 0xfeff ? gapsText.slice(1) : gapsText)); } catch (e) { return envelope('error', meta, [issue('E_ARGS', `--gaps — не JSON: ${e instanceof Error ? e.message : String(e)}`)]); }
    if ('error' in gaps) return envelope('error', meta, [issue('E_ARGS', `--gaps: ${gaps.error}`)]);
  }
  const plan = fieldPlan(l.net, voi, { hoursPerUnit: l.hoursPerUnit, max: a.max ?? FIELD_MAX_QUESTIONS, ...(gaps !== undefined && !('error' in gaps) ? { gaps: gaps.gaps } : {}) });
  if (gaps !== undefined && !('error' in gaps)) plan.notAsked.push(...gaps.skipped);
  const markdown = fieldMarkdown(plan, { ...(a.title !== undefined ? { title: a.title } : {}), ...(a.date !== undefined ? { date: a.date } : {}) });
  const leaks = fieldDocLeaks(markdown, l.net);
  if (leaks.length > 0) return envelope('refused', meta, leaks.map((x) => issue('E_FIELD_LEAK', `в документе исполнителю утечка (${x.leaks.map((k) => `${k.what}: «${k.match}»`).join(', ')}) — документ не записан; строка: ${x.line}`)));
  for (const n of plan.notAsked) warnings.push(warnIssue('E_FIELD_NOT_ASKED', `${n.path}: ${n.why}`));
  for (const q of plan.questions) for (const c of q.caveats ?? []) warnings.push(warnIssue('E_FIELD_CAVEAT', `${q.id} (${q.paths.join(', ')}): ${c}`));
  if (l.hoursPerUnit === null) warnings.push(warnIssue('E_FIELD_UNIT', 'единица времени модели не задана — вопросы о времени и потоке не составлены'));
  const formKind = a.form !== undefined && /\.json$/i.test(a.form) ? 'json' : 'csv';
  const form = formKind === 'json' ? JSON.stringify(fieldFormJson(plan), null, 2) + '\n' : fieldFormCsv(plan);
  Object.assign(meta, { blank: plan.blank, questions: plan.questions.length });
  return envelope('ok', meta, [], warnings, { plan, markdown, form, formKind, model: basename(inputs[0]!.file), voiFrom: voiText !== undefined ? 'file' : 'computed' });
}

export interface FieldAResult { blank: string; import: Omit<FieldImport, 'net'>; model: string; text: string[]; netOut?: string }

/** Pure part of field-answers: texts → envelope and the new model text. */
export function opsFieldAnswers(modelTextIn: string, questionsText: string, answersText: string, a: Pick<FieldAArgs, 'date'> & { modelFile: string }): { doc: OpsDoc<FieldAResult>; netText?: string } {
  const meta = opsMeta('field-answers', { model: basename(a.modelFile) });
  const l = loadModel(modelTextIn);
  if ('error' in l) return { doc: envelope('invalid', meta, [issue('E_MODEL', l.error)]) };
  let plan: FieldPlan;
  try {
    const d = JSON.parse(questionsText.charCodeAt(0) === 0xfeff ? questionsText.slice(1) : questionsText) as { meta?: { tool?: string }; result?: { plan?: FieldPlan } };
    if (d?.meta?.tool !== 'ops field-questions' || d.result?.plan?.kind !== 'ops-field-plan') return { doc: envelope('error', meta, [issue('E_ARGS', '--questions — не конверт ops field-questions (нет meta.tool или result.plan)')]) };
    plan = d.result.plan;
  } catch (e) { return { doc: envelope('error', meta, [issue('E_ARGS', `--questions — не JSON: ${e instanceof Error ? e.message : String(e)}`)]) }; }
  const f = parseFieldForm(answersText);
  if ('error' in f) return { doc: envelope('invalid', meta, [issue('E_FIELD_FORM', f.error)]) };
  const r = applyFieldAnswers(l.net, plan, f.rows, { hoursPerUnit: l.hoursPerUnit, ...(a.date !== undefined ? { date: a.date } : {}) });
  const { net, ...rest } = r;
  const warnings: OpsIssue[] = [
    ...r.rejectedRows.map((x) => warnIssue('E_FIELD_ROW', `строка ${x.line}${x.question !== '' ? ` (${x.question})` : ''}: ${x.why}`)),
    ...r.notImported.map((x) => warnIssue('E_FIELD_NOT_IMPORTED', `${x.question}${x.path !== undefined ? ` (${x.path})` : ''}: ${x.why}`)),
    ...r.short.map((x) => warnIssue('E_FIELD_SHORT', `${x.question}: наблюдений ${x.got} из ${x.asked} — число и вилка обновлены, метка «замер» не поставлена`)),
  ];
  const fmt = (x: number | null | undefined): string => (x === null || x === undefined ? '—' : String(+x.toPrecision(4)));
  const text = [
    `Бланк ${plan.blank}: перенесено вопросов ${r.applied.length} из ${plan.questions.length}; строк не понято ${r.rejectedRows.length}; не перенесено ${r.notImported.filter((x) => x.path === undefined).length}; неполных ${r.short.length}`,
    ...r.diff.map((d) => `  ${d.path}: ${fmt(d.before.value)} (${d.before.tag ?? 'без метки'}) → ${fmt(d.after.value)} [${fmt(d.after.lo)}…${fmt(d.after.hi)}] (${d.after.tag ?? 'без метки'})`),
  ];
  // nothing transferred although the form is filled in — a refusal, not "ok" with the old model
  if (r.applied.length === 0 && f.rows.some((x) => x.value !== '' || x.note !== '')) {
    return { doc: envelope('refused', meta, [issue('E_FIELD_NOTHING', `из бланка не перенесено ни одного ответа (строк не понято ${r.rejectedRows.length}, вопросов не перенесено ${r.notImported.length}) — модель не записана`)], warnings) };
  }
  const changed = r.diff.map((d) => d.path);
  const netText = modelText(l, net, changed);
  Object.assign(meta, { blank: plan.blank, applied: r.applied.length, changed: changed.length });
  return { doc: envelope('ok', meta, [], warnings, { blank: plan.blank, import: rest, model: basename(a.modelFile), text }), netText };
}

const readText = (f: string): string | { error: string } => { try { return readFileSync(f, 'utf-8'); } catch (e) { return { error: `${f} не читается: ${e instanceof Error ? e.message : String(e)}` }; } };

export async function opsFieldMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  if (argv[0] === 'field-questions') {
    const p = parseFieldQArgs(argv);
    if (!p.ok) { log(`ops: ${p.error}\n${FIELD_Q_USAGE}`); return emitDoc(envelope('error', opsMeta('field-questions'), [issue('E_ARGS', p.error)]), '-', log, stdout); }
    const a = p.a;
    for (const f of [a.out, a.md, a.form]) { const e = f === undefined || f === '-' ? null : outPathError(f); if (e !== null) return emitDoc(envelope('error', opsMeta('field-questions'), [issue('E_ARGS', e)]), '-', log, stdout); }
    const inputs: Array<{ text: string; file: string }> = [];
    for (const f of a.nets) { const t = readText(f); if (typeof t !== 'string') return emitDoc(envelope('error', opsMeta('field-questions'), [issue('E_ARGS', t.error)]), a.out, log, stdout); inputs.push({ text: t, file: f }); }
    let voiText: string | undefined;
    if (a.voi !== undefined) { const t = readText(a.voi); if (typeof t !== 'string') return emitDoc(envelope('error', opsMeta('field-questions'), [issue('E_ARGS', t.error)]), a.out, log, stdout); voiText = t; }
    let gapsText: string | undefined;
    if (a.gaps !== undefined) { const t = readText(a.gaps); if (typeof t !== 'string') return emitDoc(envelope('error', opsMeta('field-questions'), [issue('E_ARGS', t.error)]), a.out, log, stdout); gapsText = t; }
    const doc = await opsFieldQuestions(inputs, a, voiText, gapsText);
    if (doc.status === 'ok' && doc.result !== undefined) {
      try {
        if (a.md !== undefined) writeAtomic(a.md, doc.result.markdown);
        if (a.form !== undefined) writeAtomic(a.form, doc.result.form);
      } catch (e) { log(`ops: документ или бланк не записан: ${e instanceof Error ? e.message : String(e)}`); return 3; }
      log(`ops field-questions: вопросов ${doc.result.plan.questions.length}, бланк ${doc.result.plan.blank}, не спрошено ${doc.result.plan.notAsked.length}`);
    }
    return emitDoc(doc, a.out, log, stdout);
  }
  const p = parseFieldAArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${FIELD_A_USAGE}`); return emitDoc(envelope('error', opsMeta('field-answers'), [issue('E_ARGS', p.error)]), '-', log, stdout); }
  const a = p.a;
  for (const f of [a.out, a.netOut]) { const e = f === undefined || f === '-' ? null : outPathError(f); if (e !== null) return emitDoc(envelope('error', opsMeta('field-answers'), [issue('E_ARGS', e)]), '-', log, stdout); }
  const texts: string[] = [];
  for (const f of [a.net, a.questions, a.answers]) { const t = readText(f); if (typeof t !== 'string') return emitDoc(envelope('error', opsMeta('field-answers'), [issue('E_ARGS', t.error)]), a.out, log, stdout); texts.push(t); }
  const { doc, netText } = opsFieldAnswers(texts[0]!, texts[1]!, texts[2]!, { modelFile: a.net, ...(a.date !== undefined ? { date: a.date } : {}) });
  if (doc.status === 'ok' && doc.result !== undefined) {
    for (const l of doc.result.text) log(l);
    if (a.netOut !== undefined && netText !== undefined) {
      try { writeAtomic(a.netOut, netText); doc.result.netOut = basename(a.netOut); } catch (e) { log(`ops: модель не записана в ${a.netOut}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
    }
  }
  return emitDoc(doc, a.out, log, stdout);
}
