/**
 * `ops next <model.json | workspace-dir> [--json] [--log <events.csv>] [--voi] [--exception <class>] [--out f]
 *          [--R n] [--seed n] [--warmup t] [--horizon t]`
 *
 * The single "where are we" report of the founder's-agent loop (docs/agent/INTERFACE.md, docs/agent/next.md):
 * completeness score with parts, what sticks out, what is missing (ranked), what cannot be claimed yet, and 1–3 next
 * quests. The command only RUNS existing commands and hands their outputs to the pure `buildNextReport`:
 *
 *   ops validate (lint) · ops readiness · ops agent-fit · ops explain --no-levers · [ops readiness --voi] · [ops backtest --log]
 *
 * `--voi` is opt-in: the value of information costs a set of runs (minutes on a case model). Without `--json` the
 * human summary goes to stdout; with `--json` — the envelope (command name `next`). In a workspace the envelope is
 * also written to `<dir>/out/next.json` (the UI picture mode reads the same data).
 */
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tr } from '@ops/core';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { opsValidate, opsBacktestRun, packageAsSandboxText, outPathError, toJson, writeAtomic, type OpsRunArgs } from './ops-run.js';
import { loadNet, opsReadiness, opsExplain } from './ops-more.js';
import { opsAgentFit } from './ops-agent-fit.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { buildNextReport, type NextReport, type NextInput, type NextPackageView } from '../logic/next-report.js';

export const nextUsage = (): string => tr(
  'usage: ops next <model.json | рабочая-папка> [--json] [--log <журнал.csv>] [--voi] [--exception класс] [--out f] [--R n] [--seed n] [--warmup t] [--horizon t]',
  'usage: ops next <model.json | workspace-dir> [--json] [--log <journal.csv>] [--voi] [--exception class] [--out f] [--R n] [--seed n] [--warmup t] [--horizon t]',
);

export interface NextArgs {
  target: string; json: boolean; out?: string; log?: string; voi: boolean; exception?: string;
  R?: number; seed?: number; warmup?: number; horizon?: number;
}

export function parseNextArgs(argv: readonly string[]): { ok: true; args: NextArgs } | { ok: false; error: string } {
  const rest = argv.slice(1);
  const pos: string[] = [];
  const s: Record<string, string> = {};
  let json = false; let voi = false;
  const NUMS = new Set(['R', 'seed', 'warmup', 'horizon']);
  const STRS = new Set(['out', 'log', 'exception']);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--json') { json = true; continue; }
    if (a === '--voi') { voi = true; continue; }
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const name = a.slice(2);
    if (!NUMS.has(name) && !STRS.has(name)) return { ok: false, error: tr(`неизвестный флаг ${a}`, `unknown flag ${a}`) };
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('--')) return { ok: false, error: tr(`${a}: нет значения`, `${a}: missing value`) };
    if (s[name] !== undefined) return { ok: false, error: tr(`${a} указан дважды`, `${a} given twice`) };
    s[name] = v; i++;
  }
  if (pos.length !== 1) return { ok: false, error: tr(`ops next: нужен ровно один вход (model.json или рабочая папка), получено ${pos.length}`, `ops next: exactly one input expected (model.json or a workspace), got ${pos.length}`) };
  const n: Record<string, number> = {};
  for (const k of NUMS) {
    if (s[k] === undefined) continue;
    const x = Number(s[k]);
    if (s[k]!.trim() === '' || !Number.isFinite(x)) return { ok: false, error: tr(`--${k}: число, получено «${s[k]}»`, `--${k}: a number expected, got "${s[k]}"`) };
    n[k] = x;
  }
  if (n['R'] !== undefined && !(Number.isInteger(n['R']) && n['R'] >= 2)) return { ok: false, error: tr('--R: целое ≥ 2 (интервал по одному повтору не построить)', '--R: an integer ≥ 2 (no interval from a single replication)') };
  return {
    ok: true,
    args: {
      target: pos[0]!, json, voi,
      ...(s['out'] !== undefined ? { out: s['out'] } : {}), ...(s['log'] !== undefined ? { log: s['log'] } : {}), ...(s['exception'] !== undefined ? { exception: s['exception'] } : {}),
      ...(n['R'] !== undefined ? { R: n['R'] } : {}), ...(n['seed'] !== undefined ? { seed: n['seed'] } : {}),
      ...(n['warmup'] !== undefined ? { warmup: n['warmup'] } : {}), ...(n['horizon'] !== undefined ? { horizon: n['horizon'] } : {}),
    },
  };
}

/** Workspace dir → its model file (nercy.json `model`, else model.json); a file → itself. `workspace` — only a dir with nercy.json. */
export function resolveTarget(target: string): { file: string; workspace: string | null } | { error: string } {
  let isDir = false;
  try { isDir = statSync(target).isDirectory(); } catch { return { error: tr(`«${basename(target)}» не найден`, `"${basename(target)}" not found`) }; }
  if (!isDir) return { file: target, workspace: null };
  let model = 'model.json';
  const ws = join(target, 'nercy.json');
  if (existsSync(ws)) {
    try {
      const j = JSON.parse(readFileSync(ws, 'utf-8')) as { nercyWorkspace?: unknown; model?: unknown };
      if (j.nercyWorkspace !== 1) return { error: tr(`nercy.json в «${basename(target)}»: нужен "nercyWorkspace": 1`, `nercy.json in "${basename(target)}": "nercyWorkspace": 1 expected`) };
      if (typeof j.model === 'string' && j.model.trim() !== '') model = j.model;
    } catch (e) { return { error: tr(`nercy.json в «${basename(target)}» не читается: `, `nercy.json in "${basename(target)}" is unreadable: `) + (e instanceof Error ? e.message : String(e)) }; }
  }
  const file = join(target, model);
  if (!existsSync(file)) return { error: tr(`в «${basename(target)}» нет модели ${model} (рабочую папку создаёт ops start <каталог>)`, `"${basename(target)}" has no model ${model} (ops start <dir> creates a workspace)`) };
  // a directory without nercy.json (a case folder) is read, but it is not a workspace: nothing is written into it
  return { file, workspace: existsSync(ws) ? target : null };
}

function packageView(text: string): NextPackageView | null {
  try {
    const raw = JSON.parse(text) as { kind?: unknown; model?: { timeUnit?: unknown }; parameters?: unknown; informalPaths?: unknown; assumptions?: unknown };
    if (raw.kind !== 'ops-architect/model-package') return null;
    const informal = Array.isArray(raw.informalPaths) ? (raw.informalPaths as Array<{ id?: unknown; description?: unknown; decision?: unknown }>) : [];
    const assumptions = Array.isArray(raw.assumptions) ? (raw.assumptions as Array<{ id?: unknown; paths?: unknown; origin?: unknown }>) : [];
    return {
      timeUnit: typeof raw.model?.timeUnit === 'string' ? raw.model.timeUnit : null,
      parameters: (raw.parameters !== null && typeof raw.parameters === 'object' ? raw.parameters : {}) as NextPackageView['parameters'],
      informalPaths: informal.length,
      informal: informal.map((p) => ({ id: String(p?.id ?? ''), description: typeof p?.description === 'string' ? p.description : '', decision: typeof p?.decision === 'string' ? p.decision : '' })),
      assumptions: assumptions.map((a) => ({
        id: String(a?.id ?? ''), paths: Array.isArray(a?.paths) ? (a.paths as unknown[]).filter((x): x is string => typeof x === 'string') : [],
        ...(typeof a?.origin === 'string' ? { origin: a.origin } : {}),
      })),
    };
  } catch { return null; }
}

const refusalOf = (d: OpsDoc): { refused: string } => ({ refused: d.errors.map((e) => `${e.code} ${e.text}`).join('; ') || d.status });

/** Runs the existing commands and builds the report. Text in, envelope out (the file system only for `--log`). */
export async function opsNext(text: string, file: string, a: NextArgs, readText: (p: string) => string = (p) => readFileSync(p, 'utf-8')): Promise<OpsDoc<NextReport>> {
  const seed = a.seed ?? SANDBOX_DEFAULTS.seed;
  const warmup = a.warmup ?? SANDBOX_DEFAULTS.warmup;
  const horizon = a.horizon ?? SANDBOX_DEFAULTS.horizon;
  const meta = opsMeta('next', { file: basename(file), seed, warmup, horizon, ...(a.R !== undefined ? { replications: a.R } : {}), voi: a.voi, ...(a.log !== undefined ? { log: basename(a.log) } : {}) });
  const l = loadNet(text);
  if (Array.isArray(l)) return envelope('invalid', meta, l);
  const v = opsValidate(text, file);
  const lint = { errors: v.doc.errors, warnings: v.doc.warnings };
  const rd = opsReadiness(text, file);
  if (rd.result === undefined) return envelope('invalid', meta, rd.errors);
  const warnings: OpsIssue[] = [];
  const runArgs: OpsRunArgs = { net: file, out: '-', full: false, seed, warmup, horizon, ...(a.R !== undefined ? { replications: a.R } : {}) };
  // agent-fit and explain may refuse (a broken model, an event budget) — that is a part of the picture, not a crash
  const af = opsAgentFit(text, { file, out: '-', metric: 'leadMean', seed, warmup, horizon, ...(a.R !== undefined ? { R: a.R } : {}), ...(a.exception !== undefined ? { exception: a.exception } : {}) }, readText);
  const agentFit: NextInput['agentFit'] = af.status === 'ok' && af.result !== undefined ? af.result : refusalOf(af);
  if (af.result?.exceptionPriceRefused != null && a.exception !== undefined) warnings.push(warnIssue('W_NEXT_EXCEPTION', tr(`цена исключения «${a.exception}» не посчитана: `, `the price of exception "${a.exception}" is not computed: `) + af.result.exceptionPriceRefused));
  let explain: NextInput['explain'];
  try {
    const ex = await opsExplain(text, file, runArgs, { levers: false });
    explain = ex.status === 'ok' && ex.result !== undefined ? ex.result : refusalOf(ex);
  } catch (e) { explain = { refused: e instanceof Error ? e.message : String(e) }; }
  let voi: NextInput['voi'] = null;
  if (a.voi) {
    const { opsReadinessVoi } = await import('./ops-voi.js');
    const vd = await opsReadinessVoi([{ text, file }], runArgs);
    voi = vd.status === 'ok' && vd.result !== undefined ? vd.result.voi : refusalOf(vd);
  }
  let backtest: NextInput['backtest'] = null;
  if (a.log !== undefined) {
    const lg = basename(a.log);
    let csv: string | null = null;
    try { csv = readText(a.log); } catch (e) { backtest = { refused: tr(`журнал «${lg}» не читается`, `journal "${lg}" is unreadable`) + (typeof (e as { code?: unknown }).code === 'string' ? ` (${(e as { code: string }).code})` : ''), log: lg }; }
    if (csv !== null) {
      const net = packageAsSandboxText(text);
      if ('error' in net) backtest = { refused: net.error, log: lg };
      else {
        const { horizon: _h, ...btArgs } = runArgs; // the journal sets the window of a backtest
        const r = await opsBacktestRun(net.text, csv, btArgs as OpsRunArgs);
        backtest = r.report !== undefined ? { report: r.report, log: lg } : { refused: r.error ?? tr('сверка не выполнена', 'the check did not run'), log: lg };
      }
    }
  }
  for (const [name, x] of [['agent-fit', agentFit], ['explain', explain], ['readiness --voi', voi], ['backtest', backtest]] as const) {
    if (x !== null && 'refused' in x) warnings.push(warnIssue('W_NEXT_INPUT', tr(`ops ${name} не посчитан: `, `ops ${name} was not computed: `) + x.refused));
  }
  const rep = buildNextReport({ file: basename(file), target: a.target, net: l.net, pkg: packageView(text), lint, readiness: rd.result, agentFit, explain, voi, backtest });
  if (!('refused' in agentFit)) Object.assign(meta, { replications: agentFit.R });
  return envelope('ok', meta, [], warnings, rep);
}

export async function opsNextMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const p = parseNextArgs(argv);
  const fail = (doc: OpsDoc, json: boolean): number => {
    if (json) stdout(toJson(doc)); else stdout(`ops next: ${doc.errors.map((e) => e.text).join('; ')}\n`);
    log(`ops: ops next — ${doc.status}: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}`);
    return doc.code;
  };
  if (!p.ok) { log(nextUsage()); return fail(envelope('error', opsMeta('next'), [issue('E_ARGS', p.error)]), argv.includes('--json')); }
  const a = p.args;
  if (a.out !== undefined) {
    const err = outPathError(a.out);
    if (err !== null) return fail(envelope('error', opsMeta('next'), [issue('E_ARGS', err)]), a.json);
  }
  const t = resolveTarget(a.target);
  if ('error' in t) return fail(envelope('error', opsMeta('next', { file: basename(a.target) }), [issue('E_READ', t.error)]), a.json);
  let text: string;
  try { text = readFileSync(t.file, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return fail(envelope('error', opsMeta('next', { file: basename(t.file) }), [issue('E_READ', tr(`файл «${basename(t.file)}» не читается`, `file "${basename(t.file)}" is unreadable`) + (typeof why === 'string' ? ` (${why})` : ''))]), a.json);
  }
  const doc = await opsNext(text, t.file, a);
  if (t.workspace !== null) Object.assign(doc.meta, { workspace: basename(t.workspace) });
  const json = toJson(doc);
  const writes: string[] = [];
  if (a.out !== undefined) writes.push(a.out);
  // a workspace (dir with nercy.json) ALWAYS gets <dir>/out/next.json — the UI picture mode (ops view) reads it
  if (t.workspace !== null && doc.status === 'ok') {
    try { mkdirSync(join(t.workspace, 'out'), { recursive: true }); } catch { /* writeAtomic below reports it */ }
    writes.push(join(t.workspace, 'out', 'next.json'));
  }
  for (const w of writes) {
    try { writeAtomic(w, json); } catch (e) { log(`ops: ${tr(`результат не записан в ${w}`, `result not written to ${w}`)}: ${e instanceof Error ? e.message : String(e)}`); return 3; }
  }
  if (a.json) stdout(json);
  else if (doc.result !== undefined) stdout(doc.result.text.join('\n') + '\n');
  else stdout(`ops next: ${doc.errors.map((e) => e.text).join('; ')}\n`);
  log(`ops: ops next — ${doc.status}${writes.length > 0 ? ` → ${writes.join(', ')}` : ''}`);
  return doc.code;
}
