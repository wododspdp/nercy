/**
 * `ops agent-fit <model.json>`: where to put an AI agent, where a script or rule is enough, and where the process has
 * to be formalized first. Every step of the model gets a class (formalize-first | rule-or-script | agent-candidate |
 * no-gain) with reasons and numbers; the order follows the expected gain for the whole process. The logic lives in
 * `logic/agent-fit.ts` (it reuses the `agent-step` mechanics, the chaos-price twins of `node-risks`, and the "measured"
 * rule of `search`/VOI). No LLM is involved.
 *
 *   ops agent-fit <model.json> [--metric leadMean|leadP95] [--config thresholds.json]
 *        [--R n] [--seed n] [--warmup t] [--horizon t] [--out f]
 *
 * Default thresholds and agent numbers come from `contract/agent-fit.json` (or `--config`); the thresholds are printed
 * in the output (`result.thresholds`). The human-readable text is `result.text` (the CLI prints it to stderr).
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envelope, opsMeta, issue, type OpsDoc } from './envelope.js';
import { outPathError, toJson, writeAtomic } from './ops-run.js';
import { loadNet } from './ops-more.js';
import { SANDBOX_DEFAULTS } from '../sandbox-store.js';
import { agentFit, parseAgentFitConfig, type AgentFitReport, type FitMetric } from '../logic/agent-fit.js';

/** the default config — in the repository next to the contract */
export const DEFAULT_AGENT_FIT_CONFIG = fileURLToPath(new URL('../../../../contract/agent-fit.json', import.meta.url));

export interface AgentFitArgs { file: string; out: string; metric: FitMetric; config?: string; exception?: string; R?: number; seed?: number; warmup?: number; horizon?: number }

export function parseAgentFitArgs(argv: readonly string[]): { ok: true; args: AgentFitArgs } | { ok: false; error: string; out?: string } {
  const rest = argv.slice(1);
  let out = '-';
  const pos: string[] = [];
  const s: Record<string, string> = {};
  const NUMS = new Set(['R', 'seed', 'warmup', 'horizon']);
  const STRS = new Set(['out', 'metric', 'config', 'exception']);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const name = a.slice(2);
    if (!NUMS.has(name) && !STRS.has(name)) return { ok: false, error: `неизвестный флаг ${a}`, out };
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('--')) return { ok: false, error: `${a}: нет значения`, out };
    i++;
    if (s[name] !== undefined) return { ok: false, error: `${a} указан дважды`, out };
    s[name] = v;
    if (name === 'out') out = v;
  }
  const n: Record<string, number> = {};
  for (const k of NUMS) {
    if (s[k] === undefined) continue;
    const x = Number(s[k]);
    if (s[k]!.trim() === '' || !Number.isFinite(x)) return { ok: false, error: `--${k}: число, получено «${s[k]}»`, out };
    n[k] = x;
  }
  if (pos.length !== 1) return { ok: false, error: `ops agent-fit: нужен ровно один файл модели, получено ${pos.length}`, out };
  if (n['R'] !== undefined && !(Number.isInteger(n['R']) && n['R'] >= 2)) return { ok: false, error: '--R: целое ≥ 2 (интервал по одному повтору не построить)', out };
  if (s['metric'] !== undefined && s['metric'] !== 'leadMean' && s['metric'] !== 'leadP95') return { ok: false, error: `--metric: leadMean | leadP95 (время прохода; поток и потери считаются всегда), получено «${s['metric']}»`, out };
  return {
    ok: true,
    args: {
      file: pos[0]!, out, metric: (s['metric'] ?? 'leadMean') as FitMetric,
      ...(s['config'] !== undefined ? { config: s['config'] } : {}), ...(s['exception'] !== undefined ? { exception: s['exception'] } : {}),
      ...(n['R'] !== undefined ? { R: n['R'] } : {}), ...(n['seed'] !== undefined ? { seed: n['seed'] } : {}),
      ...(n['warmup'] !== undefined ? { warmup: n['warmup'] } : {}), ...(n['horizon'] !== undefined ? { horizon: n['horizon'] } : {}),
    },
  };
}

export function opsAgentFit(text: string, a: AgentFitArgs, readText: (p: string) => string = (p) => readFileSync(p, 'utf-8')): OpsDoc<AgentFitReport> {
  const cfgPath = a.config ?? DEFAULT_AGENT_FIT_CONFIG;
  const meta = opsMeta('agent-fit', { file: basename(a.file), metric: a.metric, config: basename(cfgPath) });
  const l = loadNet(text);
  if (Array.isArray(l)) return envelope('invalid', meta, l);
  // the thresholds config is required: without a threshold there is nothing to name a class by — refuse rather than fall back to "built-in" numbers
  let cfg: ReturnType<typeof parseAgentFitConfig>;
  try { cfg = parseAgentFitConfig(JSON.parse(readText(cfgPath))); } catch (e) { cfg = { error: `конфиг «${basename(cfgPath)}» не прочитан (${e instanceof Error ? e.message : String(e)})` }; }
  if ('error' in cfg) return envelope('error', meta, [issue('E_CONFIG', cfg.error)]);
  const seed = a.seed ?? SANDBOX_DEFAULTS.seed;
  const warmup = a.warmup ?? SANDBOX_DEFAULTS.warmup;
  const horizon = a.horizon ?? SANDBOX_DEFAULTS.horizon;
  const R = a.R ?? cfg.run.R;
  Object.assign(meta, { seed, warmup, horizon, replications: R });
  let rep: ReturnType<typeof agentFit>;
  // the engine or the flow equations may throw on a degenerate network — that is a refusal in words, not a crash of the command
  try { rep = agentFit(l.net, { seed, R, warmup, horizon, metric: a.metric, config: cfg, file: basename(a.file), ...(a.exception !== undefined ? { exceptionClass: a.exception } : {}) }); } catch (e) { rep = { refused: `расчёт не выполнен: ${e instanceof Error ? e.message : String(e)}` }; }
  if ('refused' in rep) return envelope('refused', meta, [issue('E_AGENT_FIT', rep.refused)]);
  return envelope('ok', meta, [], [], rep);
}

export async function opsAgentFitMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const emit = (doc: OpsDoc, out: string): number => {
    const json = toJson(doc);
    if (out === '-') stdout(json);
    else { try { writeAtomic(out, json); } catch (e) { log(`ops: результат не записан в ${out}: ${e instanceof Error ? e.message : String(e)}`); return 3; } }
    log(`ops: ops agent-fit — ${doc.status}${doc.errors.length > 0 ? `: ${doc.errors.map((e) => `${e.code} ${e.text}`).join(' | ')}` : ''}`);
    return doc.code;
  };
  const p = parseAgentFitArgs(argv);
  if (!p.ok) return emit(envelope('error', opsMeta('agent-fit'), [issue('E_ARGS', p.error)]), p.out !== undefined && outPathError(p.out) === null ? p.out : '-');
  const a = p.args;
  const err = a.out === '-' ? null : outPathError(a.out);
  if (err !== null) return emit(envelope('error', opsMeta('agent-fit'), [issue('E_ARGS', err)]), '-');
  let text: string;
  try { text = readFileSync(a.file, 'utf-8'); } catch (e) {
    const why = (e as { code?: unknown }).code;
    return emit(envelope('error', opsMeta('agent-fit', { file: basename(a.file) }), [issue('E_READ', `файл «${basename(a.file)}» не читается${typeof why === 'string' ? ` (${why})` : ''}`)]), a.out);
  }
  const doc = opsAgentFit(text, a);
  for (const line of doc.result?.text ?? []) log(`ops: ${line}`);
  return emit(doc, a.out);
}
