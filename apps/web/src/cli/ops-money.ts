/**
 * `ops money <model.json> [--R n] [--seed n] [--warmup t] [--horizon t] [--out f]` — money layers computed by the
 * engine (`logic/money-layers.ts`):
 *  - informal bypass (`costs.bypass`): what the bypass costs (risk × frequency) and what a ban would cost (a second
 *    run: the work lands on the regular path, part of it leaves the system);
 *  - money by class and ABC (revenue / margin / load) + ABC of routes (`costs.revenueByClass/revenueByTag/directByClass`);
 *  - cash cycle per class (`costs.payment`: prepayment, delay, non-payment).
 * The envelope is the shared one (`envelope.ts`); the human text is `result.text` (printed to stderr).
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc } from './envelope.js';
import { loadNet } from './ops-more.js';
import { outPathError, toJson, writeAtomic } from './ops-run.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { parseCosts } from '../logic/findings-money.js';
import { moneyLayers, type MoneyLayersReport } from '../logic/money-layers.js';

export const MONEY_R = 10;
/** replication limit — without it `--R 100000` simply hangs */
export const MONEY_R_MAX = 200;

export interface MoneyArgs { file: string; out: string; R?: number; seed?: number; warmup?: number; horizon?: number }

export function parseMoneyArgs(argv: readonly string[]): { ok: true; args: MoneyArgs } | { ok: false; error: string; out?: string } {
  const rest = argv[0] === 'money' ? argv.slice(1) : [...argv];
  const files: string[] = [];
  const a: Partial<MoneyArgs> = {};
  for (let i = 0; i < rest.length; i++) {
    const x = rest[i]!;
    const flags: Record<string, keyof MoneyArgs> = { '--R': 'R', '--seed': 'seed', '--warmup': 'warmup', '--horizon': 'horizon' };
    if (x === '--out') { const v = rest[++i]; if (v === undefined) return { ok: false, error: '--out — нужен путь или «-»' }; a.out = v; continue; }
    if (x in flags) {
      const v = Number(rest[++i]);
      if (!Number.isFinite(v) || v < 0) return { ok: false, error: `${x} — нужно число ≥ 0`, ...(a.out !== undefined ? { out: a.out } : {}) };
      if ((x === '--R' || x === '--seed') && !Number.isInteger(v)) return { ok: false, error: `${x} — нужно целое`, ...(a.out !== undefined ? { out: a.out } : {}) };
      (a as Record<string, number>)[flags[x]!] = v;
      continue;
    }
    if (x.startsWith('--')) return { ok: false, error: `неизвестный флаг ${x} (ops money: --R --seed --warmup --horizon --out)`, ...(a.out !== undefined ? { out: a.out } : {}) };
    files.push(x);
  }
  if (a.R !== undefined && (a.R < 2 || a.R > MONEY_R_MAX)) return { ok: false, error: `--R — от 2 до ${MONEY_R_MAX}`, ...(a.out !== undefined ? { out: a.out } : {}) };
  if (files.length !== 1) return { ok: false, error: `нужен ровно один файл модели, получено ${files.length}`, ...(a.out !== undefined ? { out: a.out } : {}) };
  return { ok: true, args: { file: files[0]!, out: a.out ?? '-', ...a } as MoneyArgs };
}

export function opsMoney(text: string, file: string, a: Pick<MoneyArgs, 'R' | 'seed' | 'warmup' | 'horizon'>): OpsDoc<MoneyLayersReport> {
  const seed = a.seed ?? SANDBOX_DEFAULTS.seed;
  const warmup = a.warmup ?? SANDBOX_DEFAULTS.warmup;
  const horizon = a.horizon ?? SANDBOX_DEFAULTS.horizon;
  const R = a.R ?? MONEY_R;
  const meta = opsMeta('money', { file: basename(file), seed, R, warmup, horizon });
  const l = loadNet(text);
  if (Array.isArray(l)) return envelope('invalid', meta, l);
  const net = l.net;
  // prices come from the RAW input: a package brings them as is, while a designer file is already cleaned by import and
  // `loadNet` does not return its warnings — the parsing is the same, malformed entries are named and dropped
  const w: string[] = [];
  const raw = JSON.parse(text) as Record<string, unknown>;
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const rawCosts = l.input === 'package'
    ? (isObj(raw['model']) ? raw['model']['costs'] : undefined)
    : (isObj(raw['net']) ? raw['net']['costs'] : raw['costs']);
  const costs = parseCosts(rawCosts, w);
  if (costs === undefined) delete net.costs; else net.costs = costs;
  const warnings = w.map((t) => warnIssue('E_COSTS', t, '/model/costs'));
  const r = moneyLayers(net, { seed, R, warmup, horizon });
  if ('refused' in r) return envelope('refused', meta, [issue('E_MONEY', r.refused)], warnings);
  return envelope('ok', meta, [], warnings, r);
}

export async function opsMoneyMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const emit = (doc: OpsDoc, out: string): number => {
    const json = toJson(doc);
    if (out === '-') stdout(json);
    else { try { writeAtomic(out, json); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; } }
    log(`ops: ops money — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
    return doc.code;
  };
  const p = parseMoneyArgs(argv);
  if (!p.ok) return emit(envelope('error', opsMeta('money'), [issue('E_ARGS', p.error)]), p.out !== undefined && outPathError(p.out) === null ? p.out : '-');
  const a = p.args;
  if (a.out !== '-') { const err = outPathError(a.out); if (err !== null) return emit(envelope('error', opsMeta('money'), [issue('E_ARGS', err)]), '-'); }
  let text: string;
  try { text = readFileSync(a.file, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return emit(envelope('error', opsMeta('money', { file: basename(a.file) }), [issue('E_READ', `файл «${basename(a.file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a.out);
  }
  const doc = opsMoney(text, a.file, a);
  if (doc.result !== undefined) for (const t of doc.result.text) log(`ops: ${t}`);
  return emit(doc, a.out);
}
