/**
 * Commands of the "B2B funnel" and "staff dynamics" modules.
 *
 *   ops funnel <funnel.json> [--out f] [--seed n] [--R n] [--warmup t] [--horizon t] [--no-sim]
 *   ops staff-dynamics <staff.json> [--out f] [--seed n] [--runs n]
 *
 * The envelope is the shared one (`envelope.ts`, contract/output.schema.json). Input — contract/funnel.schema.json
 * and contract/staff-dynamics.schema.json; errors are machine codes with a path and a hint. Numbers without a source
 * mark are "conditional" assumptions (`result.assumptions`) plus one `E_ASSUMED` warning.
 * Arguments are parsed here — the `ops-run.ts` dispatcher only forwards.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { toJson, writeAtomic, outPathError } from './ops-run.js';
import { validateFunnel, funnelFormula, funnelSimulate, funnelDefaultRun, type FunnelSpec, type FunnelFormula, type FunnelSim } from '../logic/b2b-funnel.js';
import { validateStaff, staffStationary, staffPath, type StaffSpec, type StaffStationary, type StaffPath } from '../logic/staff-dynamics.js';

export const MODULE_CMDS = ['funnel', 'staff-dynamics'] as const;
export type ModuleCmd = (typeof MODULE_CMDS)[number];

export interface ModuleArgs { cmd: ModuleCmd; file: string; out: string; seed?: number; R?: number; warmup?: number; horizon?: number; runs?: number; noSim?: boolean }

const NUM: Record<ModuleCmd, readonly string[]> = { funnel: ['--seed', '--R', '--warmup', '--horizon'], 'staff-dynamics': ['--seed', '--runs'] };
const INT_FLAGS = new Set(['--seed', '--R', '--runs']);

export function parseModuleArgs(argv: readonly string[]): { ok: true; args: ModuleArgs } | { ok: false; cmd: string; out?: string; error: string } {
  const cmd = argv[0] as ModuleCmd;
  const pos: string[] = [];
  const a: Partial<ModuleArgs> = {};
  let out: string | undefined;
  const fail = (error: string) => ({ ok: false as const, cmd, ...(out !== undefined ? { out } : {}), error });
  for (let i = 1; i < argv.length; i++) {
    const f = argv[i]!;
    if (!f.startsWith('--')) { pos.push(f); continue; }
    if (f === '--no-sim' && cmd === 'funnel') { a.noSim = true; continue; }
    const v = argv[i + 1];
    if (f === '--out') { if (v === undefined) return fail('--out: нужен путь или «-»'); out = v; i++; continue; }
    if (!NUM[cmd].includes(f)) return fail(`неизвестный флаг ${f} у ops ${cmd}`);
    if (v === undefined) return fail(`${f}: нужно число`);
    const n = Number(v);
    if (!Number.isFinite(n) || (INT_FLAGS.has(f) ? !Number.isInteger(n) || n < (f === '--seed' ? 0 : 1) : n < 0)) return fail(`${f}: ${INT_FLAGS.has(f) ? 'целое' : 'число'} ${f === '--seed' ? '≥ 0' : f === '--warmup' ? '≥ 0' : '> 0'}, получено «${v}»`);
    if (f === '--horizon' && n <= 0) return fail('--horizon: число > 0');
    if (f === '--R' && n > 200) return fail('--R: не больше 200 репликаций');
    if (f === '--runs' && n > 10_000) return fail('--runs: не больше 10 000 траекторий');
    const key = ({ '--seed': 'seed', '--R': 'R', '--warmup': 'warmup', '--horizon': 'horizon', '--runs': 'runs' } as const)[f as '--seed']!;
    (a as Record<string, number>)[key] = n;
    i++;
  }
  if (pos.length !== 1) return fail(`ops ${cmd}: нужен ровно один файл входа, получено ${pos.length}`);
  if (a.warmup !== undefined && a.horizon !== undefined && a.warmup >= a.horizon) return fail('--warmup должен быть меньше --horizon');
  return { ok: true, args: { ...a, cmd, file: pos[0]!, out: out ?? '-' } as ModuleArgs };
}

/* ── marks and assumptions ───────────────────────────────────────────── */

export interface Assumption { path: string; status: 'условно' }

/** all numeric leaves of the input (JSON Pointer), except service fields */
function numberPaths(x: unknown, base = ''): string[] {
  if (typeof x === 'number') return [base];
  if (Array.isArray(x)) return x.flatMap((v, i) => numberPaths(v, `${base}/${i}`));
  if (x !== null && typeof x === 'object') {
    return Object.entries(x as Record<string, unknown>).filter(([k]) => k !== 'marks' && k !== 'path').flatMap(([k, v]) => numberPaths(v, `${base}/${k}`));
  }
  return [];
}
/** a number without a mark is a "conditional" assumption; a mark on an object ("/stages/0/work") covers its leaves */
function assumptionsOf(spec: { marks?: Record<string, unknown> }): Assumption[] {
  const marked = Object.keys(spec.marks ?? {});
  return numberPaths(spec).filter((p) => !marked.some((m) => p === m || p.startsWith(`${m}/`))).map((path) => ({ path, status: 'условно' as const }));
}
const assumedWarning = (as: Assumption[]): OpsIssue[] => as.length > 0
  ? [warnIssue('E_ASSUMED', `чисел без метки источника: ${as.length} — считаются «условно» (result.assumptions)`)] : [];

function parseJson(text: string, tool: string, file: string): unknown | OpsDoc {
  try { return JSON.parse(text) as unknown; } catch {
    return envelope('invalid', opsMeta(tool, { file: basename(file) }), [issue('E_JSON', 'это не JSON (синтаксическая ошибка разбора)')]);
  }
}
const isDoc = (x: unknown): x is OpsDoc => x !== null && typeof x === 'object' && 'status' in x && 'meta' in x && 'errors' in x;

/* ── ops funnel ──────────────────────────────────────────────────────── */

export interface FunnelResult {
  formula: FunnelFormula;
  /** engine run; null — `--no-sim` */
  sim: FunnelSim | null;
  /** formula versus engine: won-deal flow, cycle time, Little's law */
  agreement: { wonRateGap: number; wonRateZ: number; cycleGap: number | null; littleGap: number } | null;
  marks: FunnelSpec['marks'] | null;
  assumptions: Assumption[];
}

export function opsFunnel(text: string, file: string, o: { seed?: number; R?: number; warmup?: number; horizon?: number; noSim?: boolean } = {}): OpsDoc<FunnelResult> {
  const raw = parseJson(text, 'funnel', file);
  if (isDoc(raw)) return raw as OpsDoc<FunnelResult>;
  const v = validateFunnel(raw);
  const baseMeta = { file: basename(file) };
  if (!v.ok) return envelope('invalid', opsMeta('funnel', baseMeta), v.issues);
  const spec = v.spec;
  const formula = funnelFormula(spec);
  if (formula.maxRho >= 1) {
    const errs: OpsIssue[] = [];
    if (formula.poolRho !== null && formula.poolRho >= 1) {
      const need = Math.floor(formula.stages.reduce((a, s) => a + s.load, 0)) + 1;
      errs.push(issue('E_OVERLOAD', `общий пул продавцов перегружен: загрузка ${formula.poolRho.toFixed(3)} ≥ 1 — очередь растёт без предела`, '/sellers/count', `продавцов нужно не меньше ${need}`));
    }
    formula.stages.forEach((s, i) => {
      if (s.rho !== null && s.rho >= 1) errs.push(issue('E_OVERLOAD', `этап «${s.id}» перегружен: загрузка ${s.rho.toFixed(3)} ≥ 1 — очередь растёт без предела`, `/stages/${i}/sellers`, `продавцов этапа нужно не меньше ${Math.floor(s.load) + 1}`));
    });
    return envelope('refused', opsMeta('funnel', baseMeta), errs);
  }
  const def = funnelDefaultRun(spec);
  const run = { seed: o.seed ?? 1, R: o.R ?? 5, warmup: o.warmup ?? def.warmup, horizon: o.horizon ?? def.horizon };
  if (run.warmup >= run.horizon) return envelope('error', opsMeta('funnel', baseMeta), [issue('E_ARGS', `прогрев ${run.warmup} не меньше горизонта ${run.horizon}`)]);
  const sim = o.noSim === true ? null : funnelSimulate(spec, run);
  const agreement = sim === null ? null : {
    wonRateGap: (sim.wonRate.mean - formula.wonRate) / formula.wonRate,
    wonRateZ: sim.wonRate.sd > 0 ? (sim.wonRate.mean - formula.wonRate) / (sim.wonRate.sd / Math.sqrt(run.R)) : 0,
    cycleGap: formula.cycle === null ? null : (sim.cycle.mean - formula.cycle) / formula.cycle,
    littleGap: sim.littleGap,
  };
  const assumptions = assumptionsOf(spec);
  const warnings = assumedWarning(assumptions);
  if (formula.wqWhyNot !== null) warnings.push(warnIssue('E_NO_FORMULA', `ожидание продавцов без формулы: ${formula.wqWhyNot}`));
  const meta = opsMeta('funnel', { ...baseMeta, ...(sim !== null ? { seed: run.seed, R: run.R, warmup: run.warmup, horizon: run.horizon } : {}) });
  return envelope('ok', meta, [], warnings, { formula, sim, agreement, marks: spec.marks ?? null, assumptions });
}

/* ── ops staff-dynamics ──────────────────────────────────────────────── */

export interface StaffResult {
  stationary: StaffStationary;
  /** trajectory; null — the input has no `path` */
  path: StaffPath | null;
  marks: StaffSpec['marks'] | null;
  assumptions: Assumption[];
}

export function opsStaffDynamics(text: string, file: string, o: { seed?: number; runs?: number } = {}): OpsDoc<StaffResult> {
  const raw = parseJson(text, 'staff-dynamics', file);
  if (isDoc(raw)) return raw as OpsDoc<StaffResult>;
  const v = validateStaff(raw);
  const baseMeta = { file: basename(file) };
  if (!v.ok) return envelope('invalid', opsMeta('staff-dynamics', baseMeta), v.issues);
  const spec: StaffSpec = o.runs !== undefined && v.spec.path !== undefined ? { ...v.spec, path: { ...v.spec.path, runs: o.runs } } : v.spec;
  const seed = o.seed ?? 1;
  const stationary = staffStationary(spec);
  const path = spec.path !== undefined ? staffPath(spec, seed) : null;
  const assumptions = assumptionsOf(spec);
  const warnings = assumedWarning(assumptions);
  if (path === null) warnings.push(warnIssue('E_NO_PATH', 'во входе нет path {horizon, step} — посчитан только стационар, ступеней staffing нет'));
  const meta = opsMeta('staff-dynamics', { ...baseMeta, ...(path !== null ? { seed, runs: path.runs } : {}) });
  return envelope('ok', meta, [], warnings, { stationary, path, marks: spec.marks ?? null, assumptions });
}

/* ── file plumbing ───────────────────────────────────────────────────── */

function emit(doc: OpsDoc, out: string, log: (s: string) => void, stdout: (s: string) => void): number {
  const json = toJson(doc);
  if (out === '-') stdout(json);
  else {
    try { writeAtomic(out, json); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
  }
  log(`ops: ${doc.meta.tool} — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
  return doc.code;
}

export const MODULES_USAGE = '       ops funnel <funnel.json> [--out f] [--seed n] [--R n] [--warmup t] [--horizon t] [--no-sim]\n'
  + '       ops staff-dynamics <staff.json> [--out f] [--seed n] [--runs n]\n';

export function opsModulesMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const p = parseModuleArgs(argv);
  if (!p.ok) {
    log(`ops: ${p.error}\n${MODULES_USAGE}`);
    const doc = envelope('error', opsMeta(p.cmd), [issue('E_ARGS', p.error)]);
    return emit(doc, p.out ?? '-', log, stdout) === 3 ? 3 : 2;
  }
  const a = p.args;
  const outErr = a.out === '-' ? null : outPathError(a.out);
  if (outErr !== null) return emit(envelope('error', opsMeta(a.cmd), [issue('E_ARGS', outErr)]), '-', log, stdout);
  let text: string;
  try { text = readFileSync(a.file, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return emit(envelope('error', opsMeta(a.cmd, { file: basename(a.file) }), [issue('E_READ', `файл «${basename(a.file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a.out, log, stdout);
  }
  const doc = a.cmd === 'funnel'
    ? opsFunnel(text, a.file, { ...(a.seed !== undefined ? { seed: a.seed } : {}), ...(a.R !== undefined ? { R: a.R } : {}), ...(a.warmup !== undefined ? { warmup: a.warmup } : {}), ...(a.horizon !== undefined ? { horizon: a.horizon } : {}), ...(a.noSim === true ? { noSim: true } : {}) })
    : opsStaffDynamics(text, a.file, { ...(a.seed !== undefined ? { seed: a.seed } : {}), ...(a.runs !== undefined ? { runs: a.runs } : {}) });
  return emit(doc, a.out, log, stdout);
}
