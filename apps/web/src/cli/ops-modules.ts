/**
 * Commands of the "inventory" and "projects" modules — the same envelope `{status, code, meta, errors[], warnings[], result?}`.
 *
 *   ops inventory <input.json> [--out f] [--seed n] [--R n]   — contract/inventory.schema.json
 *   ops project   <input.json> [--out f] [--seed n] [--R n]   — contract/project.schema.json
 *
 * Without --out the envelope goes to stdout. `--seed` / `--R` override `seed` / `replications` of the input (meta has the final values).
 * "Conditional" assumptions (defaults) are E_ASSUMPTION warnings (level warn); clipped load windows — E_LOAD.
 * Refusals: unreadable file — error / E_READ (code 2); arguments — error / E_ARGS (2); input — invalid / E_INPUT | E_CYCLE (1).
 * The numbers come from the deterministic module code (`logic/inventory-sim.ts`, `logic/project-sim.ts`).
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { hashNetwork } from '@ops/core';
import { envelope, opsMeta, issue, warnIssue, type OpsDoc, type OpsIssue } from './envelope.js';
import { parseInventory, simulateInventory } from '../logic/inventory-sim.js';
import { parseProject, simulateProjects } from '../logic/project-sim.js';
import { toJson, writeAtomic, outPathError } from './ops-run.js';

export const MODULE_CMDS = ['inventory', 'project'] as const;
export type ModuleCmd = (typeof MODULE_CMDS)[number];

export interface ModuleOpts { seed?: number; replications?: number }

const assumptionWarnings = (xs: readonly string[]): OpsIssue[] => xs.map((t) => warnIssue('E_ASSUMPTION', t));

function parseJson(text: string): { ok: true; raw: unknown } | { ok: false } {
  try { return { ok: true, raw: JSON.parse(text) as unknown }; } catch { return { ok: false }; }
}

function withOverrides(raw: unknown, o: ModuleOpts): unknown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  return { ...(raw as Record<string, unknown>), ...(o.seed !== undefined ? { seed: o.seed } : {}), ...(o.replications !== undefined ? { replications: o.replications } : {}) };
}

/** `ops inventory`: input text → envelope (pure function, no files) */
export function opsInventory(text: string, file: string, o: ModuleOpts = {}): OpsDoc {
  const j = parseJson(text);
  const meta0 = opsMeta('inventory', { file: basename(file) });
  if (!j.ok) return envelope('invalid', meta0, [issue('E_INPUT', 'это не JSON (синтаксическая ошибка разбора)')]);
  const raw = withOverrides(j.raw, o);
  const p = parseInventory(raw);
  if (!p.ok) return envelope('invalid', meta0, p.errors);
  const result = simulateInventory(p.input, p.assumptions);
  const meta = opsMeta('inventory', { file: basename(file), module: 'inventory', seed: p.input.seed, replications: p.input.replications, inputHash: hashNetwork(raw) });
  return envelope('ok', meta, [], assumptionWarnings(p.assumptions), result);
}

/** `ops project`: input text → envelope */
export function opsProject(text: string, file: string, o: ModuleOpts = {}): OpsDoc {
  const j = parseJson(text);
  const meta0 = opsMeta('project', { file: basename(file) });
  if (!j.ok) return envelope('invalid', meta0, [issue('E_INPUT', 'это не JSON (синтаксическая ошибка разбора)')]);
  const raw = withOverrides(j.raw, o);
  const p = parseProject(raw);
  if (!p.ok) return envelope('invalid', meta0, p.errors);
  const result = simulateProjects(p.input, p.assumptions);
  const meta = opsMeta('project', { file: basename(file), module: 'project', seed: p.input.seed, replications: p.input.replications, inputHash: hashNetwork(raw) });
  return envelope('ok', meta, [], [...assumptionWarnings(p.assumptions), ...result.warnings.map((t) => warnIssue('E_LOAD', t))], result);
}

type Parsed = { ok: true; cmd: ModuleCmd; file: string; out: string; opts: ModuleOpts } | { ok: false; cmd: ModuleCmd; out: string; error: string };

/** strict parsing: an unknown flag, a repeat or "1,5" is an error */
export function parseModuleArgs(argv: readonly string[]): Parsed {
  const cmd = argv[0] as ModuleCmd;
  let out: string | undefined; let file: string | undefined;
  const opts: ModuleOpts = {};
  const seen = new Set<string>();
  const fail = (error: string): Parsed => ({ ok: false, cmd, out: out ?? '-', error });
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      if (a !== '--out' && a !== '--seed' && a !== '--R') return fail(`неизвестный флаг ${a} (у ops ${cmd}: --out, --seed, --R)`);
      if (seen.has(a)) return fail(`флаг ${a} повторён`);
      seen.add(a);
      const v = argv[i + 1];
      if (v === undefined || (v.startsWith('--'))) return fail(`${a}: нужно значение`);
      i++;
      if (a === '--out') { out = v; continue; }
      if (!/^\d+$/.test(v)) return fail(`${a}: нужно целое ≥ 0, получено «${v}»`);
      const n = Number(v);
      if (a === '--seed' && n > 0xffffffff) return fail('--seed: целое 0…2³²−1');
      if (a === '--R' && n < 1) return fail('--R: целое ≥ 1');
      if (a === '--seed') opts.seed = n; else opts.replications = n;
      continue;
    }
    if (file !== undefined) return fail(`нужен ровно один файл входа, лишний «${a}»`);
    file = a;
  }
  if (file === undefined) return fail(`ops ${cmd}: нужен файл входа`);
  return { ok: true, cmd, file, out: out ?? '-', opts };
}

export function opsModulesMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): number {
  const p = parseModuleArgs(argv);
  const emit = (doc: OpsDoc, out: string): number => {
    const json = toJson(doc);
    if (out === '-') stdout(json);
    else { try { writeAtomic(out, json); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; } }
    log(`ops: ${doc.meta.tool} — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
    return doc.code;
  };
  if (!p.ok) return emit(envelope('error', opsMeta(p.cmd), [issue('E_ARGS', p.error)]), p.out === '-' || outPathError(p.out) !== null ? '-' : p.out);
  const outErr = p.out === '-' ? null : outPathError(p.out);
  if (outErr !== null) return emit(envelope('error', opsMeta(p.cmd), [issue('E_ARGS', outErr)]), '-');
  let text: string;
  try { text = readFileSync(p.file, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return emit(envelope('error', opsMeta(p.cmd, { file: basename(p.file) }), [issue('E_READ', `файл «${basename(p.file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), p.out);
  }
  return emit(p.cmd === 'inventory' ? opsInventory(text, p.file, p.opts) : opsProject(text, p.file, p.opts), p.out);
}
