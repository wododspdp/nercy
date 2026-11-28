/**
 * `ops risks <model.json>` — risks per node (best / mean / worst — by the engine, over replications and ranges of
 * unmeasured numbers), price of chaos per node (a twin without spread or with reduced cv) and the contribution of
 * risk events (breakdowns, no-shows, hourly flow peaks). Logic — `logic/node-risks.ts`; envelope — shared (`envelope.ts`).
 *
 *   ops risks <model.json> [--R n] [--seed n] [--warmup t] [--horizon t] [--samples k] [--default-rel r]
 *        [--cv-factor f] [--no-chaos] [--no-events] [--out f|-]
 *
 * `--samples 0`, or `--default-rel 0` without range marks — one world (numbers as in the model), the spread is pure randomness.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { envelope, opsMeta, issue, type OpsDoc } from './envelope.js';
import { outPathError, toJson, writeAtomic } from './ops-run.js';
import { loadNet } from './ops-more.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { estimateEventCount } from '../logic/sandbox.js';
import { nodeRisks, chaosNodes, RISK_R, RISK_SAMPLES, type NodeRisksReport } from '../logic/node-risks.js';

export interface RisksArgs {
  file: string; out: string; seed?: number; R?: number; warmup?: number; horizon?: number;
  samples?: number; defaultRel?: number; cvFactor?: number; chaos: boolean; events: boolean;
}

export function parseRisksArgs(argv: readonly string[]): { ok: true; args: RisksArgs } | { ok: false; error: string; out?: string } {
  const rest = argv.slice(1);
  let out = '-';
  const pos: string[] = [];
  const nums: Record<string, number> = {};
  const NUMS = new Set(['seed', 'R', 'warmup', 'horizon', 'samples', 'default-rel', 'cv-factor']);
  const seen = new Set<string>();
  let chaos = true; let events = true;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const name = a.slice(2);
    if (seen.has(name)) return { ok: false, error: `${a} указан дважды`, out };
    seen.add(name);
    if (name === 'no-chaos') { chaos = false; continue; }
    if (name === 'no-events') { events = false; continue; }
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('--')) return { ok: false, error: `${a}: нет значения`, out };
    i++;
    if (name === 'out') out = v;
    else if (NUMS.has(name)) {
      const x = Number(v);
      if (v.trim() === '' || !Number.isFinite(x)) return { ok: false, error: `${a}: число, получено «${v}»`, out };
      nums[name] = x;
    } else return { ok: false, error: `неизвестный флаг ${a}`, out };
  }
  if (pos.length !== 1) return { ok: false, error: 'ops risks: нужен ровно один файл модели', out };
  if (nums['R'] !== undefined && !(nums['R'] >= 2)) return { ok: false, error: '--R: нужно ≥ 2 (интервалы считаются по повторам)', out };
  if (nums['samples'] !== undefined && !(nums['samples'] >= 0)) return { ok: false, error: '--samples: ≥ 0', out };
  return {
    ok: true,
    args: {
      file: pos[0]!, out, chaos, events,
      ...(nums['seed'] !== undefined ? { seed: nums['seed'] } : {}),
      ...(nums['R'] !== undefined ? { R: nums['R'] } : {}),
      ...(nums['warmup'] !== undefined ? { warmup: nums['warmup'] } : {}),
      ...(nums['horizon'] !== undefined ? { horizon: nums['horizon'] } : {}),
      ...(nums['samples'] !== undefined ? { samples: nums['samples'] } : {}),
      ...(nums['default-rel'] !== undefined ? { defaultRel: nums['default-rel'] } : {}),
      ...(nums['cv-factor'] !== undefined ? { cvFactor: nums['cv-factor'] } : {}),
    },
  };
}

export function opsRisks(text: string, a: RisksArgs, log: (s: string) => void = () => {}): OpsDoc<NodeRisksReport> {
  const seed = a.seed ?? SANDBOX_DEFAULTS.seed;
  const warmup = a.warmup ?? SANDBOX_DEFAULTS.warmup;
  const horizon = a.horizon ?? SANDBOX_DEFAULTS.horizon;
  const R = Math.trunc(a.R ?? RISK_R);
  const meta = opsMeta('risks', { file: basename(a.file), seed, replications: R, warmup, horizon });
  const l = loadNet(text);
  if (Array.isArray(l)) return envelope('invalid', meta, l);
  const samples = Math.trunc(a.samples ?? RISK_SAMPLES);
  // estimate before computing: runs (base + worlds + twins) × events per run
  const twins = (a.chaos ? chaosNodes(l.net).length + 1 : 0) + (a.events ? 3 : 0);
  const est = estimateEventCount(l.net, horizon, R) * (1 + samples + twins);
  log(`ops: risks — до ${1 + samples + twins} наборов × R ${R}, ≈ ${Math.round(est / 1e6)} млн событий (≈ ${Math.max(1, Math.round(est / 4e5))} с)`);
  const rep = nodeRisks(l.net, {
    seed, R, warmup, horizon, samples, chaos: a.chaos, events: a.events,
    ...(a.defaultRel !== undefined ? { defaultRel: a.defaultRel } : {}),
    ...(a.cvFactor !== undefined ? { cvFactor: a.cvFactor } : {}),
  });
  if ('refused' in rep) return envelope('refused', meta, [issue('E_RISKS', rep.refused)]);
  Object.assign(meta, { samples, worlds: rep.worlds, runs: rep.runs });
  return envelope('ok', meta, [], [], rep);
}

export async function opsRisksMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const emit = (doc: OpsDoc, out: string): number => {
    const json = toJson(doc);
    if (out === '-') stdout(json);
    else { try { writeAtomic(out, json); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; } }
    log(`ops: ops risks — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
    return doc.code;
  };
  const p = parseRisksArgs(argv);
  if (!p.ok) return emit(envelope('error', opsMeta('risks'), [issue('E_ARGS', p.error)]), p.out !== undefined && outPathError(p.out) === null ? p.out : '-');
  const a = p.args;
  if (a.out !== '-') { const err = outPathError(a.out); if (err !== null) return emit(envelope('error', opsMeta('risks'), [issue('E_ARGS', err)]), '-'); }
  let text: string;
  try { text = readFileSync(a.file, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return emit(envelope('error', opsMeta('risks', { file: basename(a.file) }), [issue('E_READ', `файл «${basename(a.file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a.out);
  }
  const doc = opsRisks(text, a, log);
  for (const t of doc.result?.text ?? []) log(`ops: ${t}`);
  return emit(doc, a.out);
}
