/**
 * Industry priors — `logic/industry-priors.ts`.
 *
 *   ops priors build <card.json>… [--store f] [--aggregate]
 *   ops priors status [--store f] [--industry id] [--allow-synthetic] [--min-cases n]
 *   ops priors apply <net.json> --out <f> (--industry id | --card card.json) [--store f] [--allow-synthetic] [--min-cases n]
 *
 * The default store is OUTSIDE the repository: `$OPS_PRIORS_STORE`, otherwise `~/.ops-architect/industry-priors.json`.
 * The full store holds case names and number paths (it is the owner's "black box" and must answer "which case gave
 * this number"); placing it inside a git repository when it contains a REAL case is refused. Only `--aggregate` may
 * go into a repository: per industry and number type — sorted case medians, without names and paths. A prior mark in
 * a client's model never carries names of other cases (only the industry and the number of cases).
 */
import { readFileSync, existsSync, mkdirSync, statSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { emitDoc, isImportNote } from './ops-calibrate-journal.js';
import { outPathError, packageAsSandboxText, writeAtomic } from './ops-run.js';
import { importSandbox, exportSandbox, validateSandbox, hashableNet, SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, type SandboxNet } from '../logic/sandbox.js';
import { migrate, fnv, timeUnitOfWeek, PACKAGE_KIND, MIGRATION_TIME_UNIT_ID, type ModelPackage, type TimeUnit } from '../contract/migrate.js';
import {
  PRIOR_STORE_KIND, aggregate, applyPriors, casePoints, industryGate, labelsOf, parseCard, parseStore, priorsCfg, storeAggregate, typeIdProblem,
  type ApplyItem, type GateResult, type PriorCard, type PriorStore, type StoreCase,
} from '../logic/industry-priors.js';
import { PRIORS_CONFIG, PRIORS_STORE_DEFAULT, PRIORS_STORE_ENV } from '../logic/priors-config.js';

export const PRIORS_USAGE = 'usage: ops priors build <карточка.json>… [--store f] [--aggregate]\n'
  + '       ops priors status [--store f] [--industry id] [--allow-synthetic] [--min-cases n]\n'
  + '       ops priors apply <net.json> --out <f> (--industry id | --card карточка.json) [--store f] [--allow-synthetic] [--min-cases n]\n'
  + `  гейт: приор отрасли — при ≥ ${PRIORS_CONFIG.minCases} РЕАЛЬНЫХ кейсах отрасли (синтетика не засчитывается); по числу — замер в ≥ ${PRIORS_CONFIG.minMeasuredCases} кейсах; замер/журнал/интервью/своя вилка приором не перекрываются\n`
  + `  хранилище по умолчанию — вне репозитория: $${PRIORS_STORE_ENV} или ~/${PRIORS_STORE_DEFAULT}; в git-репозиторий — только --aggregate (без имён)`;

export const defaultStorePath = (): string => process.env[PRIORS_STORE_ENV] ?? join(homedir(), PRIORS_STORE_DEFAULT);

/** Path inside a git working tree (it or an ancestor has `.git` — a directory or a worktree file). */
export function insideGitRepo(path: string): boolean {
  let d = dirname(resolve(path));
  // a directory link (junction) from outside into a repository — resolved by the real path of the nearest existing ancestor
  for (let x = d; ; x = dirname(x)) {
    if (existsSync(x)) { try { d = join(realpathSync.native(x), relative(x, d)); } catch { /* как есть */ } break; }
    if (dirname(x) === x) break;
  }
  for (;;) {
    if (existsSync(join(d, '.git'))) return true;
    const up = dirname(d);
    if (up === d) return false;
    d = up;
  }
}

/** Model time unit: `model.timeUnit` for a package, by `costs.unitsPerWeek` for a 0.x file; null — not recorded. */
export function unitOfModel(text: string, net: SandboxNet): TimeUnit | null {
  try {
    const raw = JSON.parse(text) as { kind?: unknown; model?: { timeUnit?: TimeUnit }; assumptions?: Array<{ id?: unknown }> };
    if (raw.kind === PACKAGE_KIND) {
      // migration from 0.x without a unit writes "hour" as a guess (assumption migration-time-unit) — that is not knowledge
      if ((raw.assumptions ?? []).some((a) => a?.id === MIGRATION_TIME_UNIT_ID)) return null;
      if (raw.model?.timeUnit !== undefined) return raw.model.timeUnit;
    }
  } catch { /* ниже */ }
  return timeUnitOfWeek(net.costs?.unitsPerWeek);
}

function loadModel(text: string): { net: SandboxNet; imp: ReturnType<typeof importSandbox>; pkg?: ModelPackage } | string {
  let pkg: ModelPackage | undefined;
  try { const k = (JSON.parse(text) as { kind?: unknown } | null)?.kind; if (k === PACKAGE_KIND) pkg = JSON.parse(text) as ModelPackage; } catch { return 'модель — не JSON'; }
  const t = packageAsSandboxText(text);
  if ('error' in t) return t.error;
  let imp: ReturnType<typeof importSandbox>;
  try { imp = importSandbox(t.text); } catch (e) { return `модель не загружена: ${e instanceof Error ? e.message : String(e)}`; }
  // import silently dropped part of the model (journal, node descriptions…) — no prior is placed on top of a lost journal
  const lost = [...imp.warnings.filter((w) => !isImportNote(w)), ...imp.peopleWarnings];
  if (lost.length > 0) return `при загрузке модели часть отброшена — приоры не строю и не применяю: ${lost.slice(0, 3).join(' | ')}${lost.length > 3 ? ` и ещё ${lost.length - 3}` : ''}`;
  return { net: imp.net, imp, ...(pkg !== undefined ? { pkg } : {}) };
}

type PArgs = { sub: 'build' | 'status' | 'apply'; files: string[]; store: string; aggregate: boolean; industry?: string; card?: string; out?: string; allowSynthetic: boolean; minCases?: number };

export function parsePriorsArgs(argv: readonly string[]): { ok: true; a: PArgs } | { ok: false; error: string } {
  const sub = argv[1];
  if (sub !== 'build' && sub !== 'status' && sub !== 'apply') return { ok: false, error: 'ops priors: подкоманда build | status | apply' };
  const a: PArgs = { sub, files: [], store: defaultStorePath(), aggregate: false, allowSynthetic: false };
  for (let i = 2; i < argv.length; i++) {
    const x = argv[i]!;
    if (x === '--aggregate') { if (sub !== 'build') return { ok: false, error: '--aggregate — только для ops priors build' }; a.aggregate = true; continue; }
    if (x === '--allow-synthetic') { if (sub === 'build') return { ok: false, error: '--allow-synthetic — для status и apply' }; a.allowSynthetic = true; continue; }
    if (x.startsWith('--')) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) return { ok: false, error: `${x}: нужно значение` };
      i++;
      if (x === '--store') a.store = v;
      else if (x === '--industry' && sub !== 'build') { const p = typeIdProblem(v); if (p !== null) return { ok: false, error: `--industry: ${p}` }; a.industry = v; }
      else if (x === '--card' && sub === 'apply') a.card = v;
      else if (x === '--out' && sub === 'apply') a.out = v;
      else if (x === '--min-cases' && sub !== 'build') {
        const n = Number(v);
        // the threshold is in the config: the CLI can only raise it (the gate cannot be lowered by a flag)
        if (!Number.isInteger(n) || n < PRIORS_CONFIG.minCases) return { ok: false, error: `--min-cases: целое ≥ ${PRIORS_CONFIG.minCases} (порог конфига; опустить нельзя)` };
        a.minCases = n;
      } else return { ok: false, error: `${x}: неизвестный флаг для ops priors ${sub}` };
      continue;
    }
    a.files.push(x);
  }
  if (sub === 'build' && a.files.length === 0) return { ok: false, error: 'ops priors build: нужны карточки кейсов' };
  if (sub === 'status' && a.files.length > 0) return { ok: false, error: 'ops priors status: файлы не нужны' };
  if (sub === 'apply') {
    if (a.files.length !== 1) return { ok: false, error: 'ops priors apply: нужен ровно один файл модели' };
    if (a.out === undefined) return { ok: false, error: 'ops priors apply: нужен --out' };
    if (a.industry === undefined && a.card === undefined) return { ok: false, error: 'ops priors apply: нужна отрасль — --industry или --card' };
  }
  return { ok: true, a };
}

const readText = (f: string): string | { error: string } => {
  try { return readFileSync(f, 'utf-8'); } catch (e) { const c = (e as { code?: unknown }).code; return { error: `файл «${basename(f)}» не читается${typeof c === 'string' ? ` (${c})` : ''}` }; }
};

export interface BuildResult { store: string; aggregated: boolean; cases: Array<{ caseId: string; industry: string; origin: string; points: number; measured: number; skipped: number }>; gates: GateResult[] }

function build(a: PArgs): OpsDoc<BuildResult> {
  const meta = opsMeta('priors build', { store: basename(a.store), aggregated: a.aggregate });
  const errors: OpsIssue[] = []; const warnings: OpsIssue[] = [];
  const cases: StoreCase[] = [];
  const seenModel = new Map<string, string>(); // the same model under two caseIds is one business, not two
  for (const f of a.files) {
    const t = readText(f);
    if (typeof t !== 'string') { errors.push(issue('E_READ', t.error)); continue; }
    const card = parseCard(t);
    if (typeof card === 'string') { errors.push(issue('E_CARD', `${basename(f)}: ${card}`)); continue; }
    if (cases.some((c) => c.caseId === card.caseId)) { errors.push(issue('E_CARD', `${basename(f)}: кейс «${card.caseId}» уже есть — один кейс, один голос`)); continue; }
    const mt = readText(resolve(dirname(f), card.model));
    if (typeof mt !== 'string') { errors.push(issue('E_READ', `${basename(f)}: ${mt.error}`)); continue; }
    const m = loadModel(mt);
    if (typeof m === 'string') { errors.push(issue('E_MODEL', `${basename(f)}: ${m}`)); continue; }
    const fp = fnv(hashableNet(m.net, { descriptive: true }));
    const twin = seenModel.get(fp);
    if (twin !== undefined) { errors.push(issue('E_CARD', `${basename(f)}: модель кейса «${card.caseId}» та же, что у «${twin}» — один бизнес засчитывается один раз`)); continue; }
    seenModel.set(fp, card.caseId);
    const labels = labelsOf(m.net, card);
    if ('errors' in labels) { for (const e of labels.errors) errors.push(issue('E_LABELS', `${basename(f)}: ${e}`)); continue; }
    const unit = unitOfModel(mt, m.net);
    const pts = casePoints(m.net, unit, labels);
    if (pts.points.length === 0) warnings.push(warnIssue('W_PRIOR_EMPTY', `${basename(f)}: у кейса «${card.caseId}» ни одного числа с меткой типа — в приоры он даст только счёт кейсов`));
    cases.push({ caseId: card.caseId, industry: card.industry, origin: card.origin, points: pts.points, skipped: pts.skipped });
  }
  if (errors.length > 0) return envelope('invalid', meta, errors, warnings);
  // an empty build does not wipe the store (cards yielding 0 cases is a refusal, not "no cases")
  if (cases.length === 0) return envelope('refused', meta, [issue('E_PRIOR_EMPTY', 'ни одного кейса — хранилище не перезаписано')], warnings);
  const hasReal = cases.some((c) => c.origin === 'real');
  if (hasReal && !a.aggregate && insideGitRepo(a.store)) {
    return envelope('refused', meta, [issue('E_PRIOR_REPO', `в хранилище реальные кейсы клиентов (имена, пути) — в git-репозиторий не пишу; держите его вне репо ($${PRIORS_STORE_ENV} / ~/${PRIORS_STORE_DEFAULT}) или соберите --aggregate (без имён)`)], warnings);
  }
  const agg = aggregate(cases);
  const store: PriorStore = a.aggregate
    ? { kind: PRIOR_STORE_KIND, version: 1, aggregated: true, industries: agg }
    : { kind: PRIOR_STORE_KIND, version: 1, aggregated: false, cases };
  const err = outPathError(a.store);
  if (err !== null) {
    if (a.store === defaultStorePath() && !existsSync(dirname(resolve(a.store)))) mkdirSync(dirname(resolve(a.store)), { recursive: true });
    else return envelope('error', meta, [issue('E_ARGS', err.replace('--out', '--store'))], warnings);
  }
  try { writeAtomic(a.store, JSON.stringify(store, null, 2) + '\n'); } catch (e) { return envelope('error', meta, [issue('E_WRITE', `хранилище не записано: ${e instanceof Error ? e.message : String(e)}`)], warnings); }
  const cfg = priorsCfg();
  const result: BuildResult = {
    store: basename(a.store), aggregated: a.aggregate,
    cases: cases.map((c) => ({ caseId: a.aggregate ? '—' : c.caseId, industry: c.industry, origin: c.origin, points: c.points.length, measured: c.points.filter((p) => p.basis === 'measured').length, skipped: c.skipped.length })),
    gates: Object.keys(agg).sort().map((ind) => industryGate(agg, ind, cfg)),
  };
  return envelope('ok', meta, [], warnings, result);
}

function loadStore(path: string): { agg: ReturnType<typeof storeAggregate>; store: PriorStore } | string {
  if (!existsSync(path)) return `хранилища приоров нет (${basename(path)}) — соберите: ops priors build <карточки> --store …`;
  try { if (statSync(path).isDirectory()) return `--store указывает на каталог`; } catch { /* ниже */ }
  const t = readText(path);
  if (typeof t !== 'string') return t.error;
  const s = parseStore(t);
  return typeof s === 'string' ? s : { agg: storeAggregate(s), store: s };
}

function status(a: PArgs): OpsDoc<{ gates: GateResult[] }> {
  const meta = opsMeta('priors status', { store: basename(a.store), allowSynthetic: a.allowSynthetic });
  const s = loadStore(a.store);
  if (typeof s === 'string') return envelope('error', meta, [issue('E_PRIOR_STORE', s)]);
  const cfg = priorsCfg({ allowSynthetic: a.allowSynthetic, ...(a.minCases !== undefined ? { minCases: a.minCases } : {}) });
  const inds = a.industry !== undefined ? [a.industry] : Object.keys(s.agg).sort();
  return envelope('ok', meta, [], [], { gates: inds.map((i) => industryGate(s.agg, i, cfg)) });
}

export interface ApplyResult { industry: string; gate: GateResult; items: ApplyItem[]; applied: number; out: string | null; text: string[] }

export function applyText(r: { industry: string; gate: GateResult; items: ApplyItem[] }): string[] {
  const L = [`Приор отрасли «${r.industry}»: ${r.gate.why}`];
  for (const x of r.items) {
    const w = x.status === 'applied' ? `вилка ${x.lo}–${x.hi} (${x.n} кейсов)` : x.status;
    L.push(`  ${x.path} [${x.key}]: ${w} — ${x.why}`);
  }
  if (r.gate.synthetic_used) L.push('⚠ СИНТЕТИКА: вилки — из синтетических кейсов, это показ механизма, не знание об отрасли');
  return L;
}

function apply(a: PArgs): OpsDoc<ApplyResult> {
  const file = a.files[0]!;
  const meta = opsMeta('priors apply', { file: basename(file), store: basename(a.store), allowSynthetic: a.allowSynthetic });
  const oe = outPathError(a.out!);
  if (oe !== null) return envelope('error', meta, [issue('E_ARGS', oe)]);
  let card: PriorCard | undefined;
  if (a.card !== undefined) {
    const ct = readText(a.card);
    if (typeof ct !== 'string') return envelope('error', meta, [issue('E_READ', ct.error)]);
    const c = parseCard(ct);
    if (typeof c === 'string') return envelope('invalid', meta, [issue('E_CARD', c)]);
    if (a.industry !== undefined && a.industry !== c.industry) return envelope('invalid', meta, [issue('E_ARGS', `--industry «${a.industry}» спорит с карточкой («${c.industry}»)`)]);
    card = c;
  }
  const industry = a.industry ?? card!.industry;
  const s = loadStore(a.store);
  if (typeof s === 'string') return envelope('error', meta, [issue('E_PRIOR_STORE', s)]);
  const mt = readText(file);
  if (typeof mt !== 'string') return envelope('error', meta, [issue('E_READ', mt.error)]);
  const m = loadModel(mt);
  if (typeof m === 'string') return envelope('invalid', meta, [issue('E_MODEL', m)]);
  const labels = labelsOf(m.net, card);
  if ('errors' in labels) return envelope('invalid', meta, labels.errors.map((e) => issue('E_LABELS', e)));
  const cfg = priorsCfg({ allowSynthetic: a.allowSynthetic, ...(a.minCases !== undefined ? { minCases: a.minCases } : {}) });
  const unit = unitOfModel(mt, m.net);
  const r = applyPriors(m.net, unit, labels, s.agg, industry, cfg);
  const applied = r.items.filter((x) => x.status === 'applied');
  const base = { industry, gate: r.gate, items: r.items, applied: applied.length };
  // GATE: not passed — the model is not written, refusal with a reason
  if (!r.gate.ok) return envelope('refused', meta, [issue('E_PRIOR_GATE', r.gate.why)]); // a refusal has no result (contract)
  const warnings = r.items.filter((x) => x.status === 'refused' || x.status === 'dead').map((x) => warnIssue('W_PRIOR_SKIP', `${x.path}: ${x.why}`, x.path));
  if (applied.length === 0) return envelope('refused', meta, [issue('E_PRIOR_NONE', 'ни одно число не получило приор — модель не записана')], warnings); // per-number reasons go to warnings
  const bad = validateSandbox(r.net).filter((i) => i.severity === 'error');
  if (bad.length > 0) return envelope('invalid', meta, bad.map((i) => issue('E_MODEL', i.text)), warnings);
  let text: string;
  if (m.pkg === undefined) text = exportSandbox(r.net, m.imp.positions, m.imp.people);
  else {
    // package → package: marks of affected numbers are rebuilt from the network; other marks, assumptions, form — as in the input
    const mg = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net: r.net, positions: m.imp.positions, ...(Object.keys(m.imp.people).length > 0 ? { people: m.imp.people } : {}) }, { packageId: m.pkg.manifest.packageId, createdAt: m.pkg.manifest.createdAt });
    const { blockUses: _b, ...rest } = mg.model as Record<string, unknown>;
    const model = { ...rest, timeUnit: m.pkg.model.timeUnit } as ModelPackage['model'];
    const parameters = { ...m.pkg.parameters };
    for (const x of applied) parameters[x.path] = mg.parameters[x.path]!;
    const assumptions = [
      ...m.pkg.assumptions.filter((x) => !applied.some((y) => x.id === `prior-${y.path}`)),
      ...applied.map((x) => ({ id: `prior-${x.path}`, text: `${x.path}: ${mg.parameters[x.path]?.note ?? 'приор отрасли'} — разброс между бизнесами, не замер этого бизнеса`, paths: [x.path], origin: 'human' as const })),
    ];
    const pkg: ModelPackage = { ...m.pkg, manifest: { ...m.pkg.manifest, hashes: { model: fnv(model), parameters: fnv(parameters) } }, model, parameters, assumptions };
    text = JSON.stringify(pkg, null, 2) + '\n';
  }
  try { writeAtomic(a.out!, text); } catch (e) { return envelope('error', meta, [issue('E_WRITE', `модель не записана: ${e instanceof Error ? e.message : String(e)}`)], warnings); }
  return envelope('ok', meta, [], warnings, { ...base, out: basename(a.out!), text: applyText(base) });
}

export function opsPriorsMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const p = parsePriorsArgs(argv);
  if (!p.ok) { log(`ops: ${p.error}\n${PRIORS_USAGE}`); return emitDoc(envelope('error', opsMeta('priors'), [issue('E_ARGS', p.error)]), '-', log, stdout); }
  const doc = p.a.sub === 'build' ? build(p.a) : p.a.sub === 'status' ? status(p.a) : apply(p.a);
  const r = doc.result as Partial<ApplyResult & BuildResult> | undefined;
  for (const l of r?.text ?? []) log(`ops: ${l}`);
  for (const g of r?.gates ?? []) log(`ops: ${g.why}`);
  return emitDoc(doc, '-', log, stdout);
}
