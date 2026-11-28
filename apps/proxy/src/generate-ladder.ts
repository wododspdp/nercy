import { DemandSpecSchema } from '@ops/tasks';
import { fitObservables, demandSeries } from '@ops/solver';
import { mae, seasonalNaive } from '@ops/analytic';
import type { NetworkCfg } from '@ops/core';
import { callAnthropic, type LlmFn } from './llm.js';
import { SYSTEM_GENERATE_M3, SYSTEM_GENERATE_M4 } from './prompts.js';
import { extractJson } from './generate.js';

/**
 * Ladder generator. The LLM supplies the STRUCTURE (the true model for M3 / the demand
 * pattern for M4) + a messy legend + a red herring. The engine holds the truth and computes
 * EVERYTHING (log, metrics, scoring). Validation is per level, on the engine's true model.
 * Invariant: the LLM computes no reference numbers (no frontier/answer/fit-score in its output).
 */

export interface LadderResult {
  ok: boolean;
  level: 'M3' | 'M4';
  task?: unknown;
  attempts: number;
  rejections: string[];
}

// ── M3: the true network built from the LLM structure ─────────────────────
interface M3Gen {
  id: string; title: string; narrative: string; lambda: number; demandCv: number; slo: number;
  sourceRoute: string; redHerring: string;
  stations: Array<{ id: string; serviceMean: number; serviceCv: number; servers: number; out: Array<{ to: string; prob: number }> }>;
}

function buildTrueNet(g: M3Gen): NetworkCfg {
  const nodes: NetworkCfg['nodes'] = [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / g.lambda }, route: g.sourceRoute },
  ];
  for (const s of g.stations) {
    nodes.push({
      id: s.id, kind: 'station', servers: Math.max(1, Math.round(s.servers)),
      service: s.serviceCv === 1 ? { kind: 'exponential', mean: s.serviceMean } : { kind: 'lognormal', mean: s.serviceMean, cv: s.serviceCv },
      out: s.out.map((e) => ({ to: e.to, prob: e.prob })),
    });
  }
  nodes.push({ id: 'SINK', kind: 'sink' });
  return { nodes };
}

const M3_KEYS = new Set(['id', 'title', 'narrative', 'lambda', 'demandCv', 'slo', 'sourceRoute', 'stations', 'redHerring']);

/** M3 validation: build the true network, check stability + non-triviality. */
function validateM3(json: unknown): { ok: boolean; reason?: string } {
  const g = json as M3Gen;
  // Allow-list BARRIER: any extra key is an attempt to smuggle in a reference answer or junk.
  if (typeof g !== 'object' || g === null) return { ok: false, reason: 'не объект' };
  for (const k of Object.keys(g)) if (!M3_KEYS.has(k)) return { ok: false, reason: `лишнее поле "${k}" (барьер/allow-list)` };
  if (!g.stations?.length || !g.sourceRoute || !(g.lambda > 0)) return { ok: false, reason: 'нет структуры/λ/route' };
  if (!g.redHerring || g.redHerring.length < 3) return { ok: false, reason: 'нет red herring' };
  // non-triviality: ≥2 stations OR a self-loop
  const hasLoop = g.stations.some((s) => s.out?.some((e) => e.to === s.id));
  if (g.stations.length < 2 && !hasLoop) return { ok: false, reason: 'тривиальна (1 станция без петли)' };
  const ids = new Set(g.stations.map((s) => s.id));
  for (const s of g.stations) {
    // Station PHYSICS: serviceMean>0, servers≥1, serviceCv≥0
    if (!(s.serviceMean > 0)) return { ok: false, reason: `serviceMean ${s.id} ≤ 0 (нефизично)` };
    if (!Number.isInteger(s.servers) || s.servers < 1) return { ok: false, reason: `servers ${s.id} не целое ≥1` };
    if (!(s.serviceCv >= 0)) return { ok: false, reason: `serviceCv ${s.id} < 0` };
    if (!s.out?.length) return { ok: false, reason: `нет out у ${s.id}` };
    const sum = s.out.reduce((a, e) => a + e.prob, 0);
    if (Math.abs(sum - 1) > 1e-6) return { ok: false, reason: `Σprob ${s.id}≠1` };
    // reachability: out.to → a station or SINK, not a phantom
    for (const e of s.out) if (e.to !== 'SINK' && !ids.has(e.to)) return { ok: false, reason: `out.to "${e.to}" — не станция/SINK` };
  }
  let net: NetworkCfg;
  try { net = buildTrueNet(g); } catch (e) { return { ok: false, reason: `сборка: ${e instanceof Error ? e.message : e}` }; }
  // STABILITY (engine): throughput≈λ (the flow leaves) and CT is finite/reasonable
  let obs;
  try { obs = fitObservables(net, { seed: 55, R: 8, warmup: 2_000, horizon: 30_000 }); }
  catch (e) { return { ok: false, reason: `сим: ${e instanceof Error ? e.message : e}` }; }
  if (obs.throughput.mean < 0.85 * g.lambda) return { ok: false, reason: `нестабильна (throughput ${obs.throughput.mean.toFixed(2)}≪λ ${g.lambda})` };
  if (!Number.isFinite(obs.ctP95.mean) || obs.ctP95.mean > 500) return { ok: false, reason: `CT взрывается (${obs.ctP95.mean})` };
  return { ok: true };
}

// ── M4: the demand pattern from the LLM spec ───────────────────────────────
interface M4Gen { id: string; title: string; narrative: string; trainLen: number; horizon: number; period: number; seed: number; spec: unknown; }

const M4_KEYS = new Set(['id', 'title', 'narrative', 'trainLen', 'horizon', 'period', 'seed', 'spec']);

function validateM4(json: unknown): { ok: boolean; reason?: string } {
  const g = json as M4Gen;
  if (typeof g !== 'object' || g === null) return { ok: false, reason: 'не объект' };
  for (const k of Object.keys(g)) if (!M4_KEYS.has(k)) return { ok: false, reason: `лишнее поле "${k}" (барьер/allow-list)` };
  const parsed = DemandSpecSchema.safeParse(g?.spec);
  if (!parsed.success) return { ok: false, reason: `spec невалидна: ${parsed.error.issues[0]?.message}` };
  const spec = parsed.data;
  const trainLen = g.trainLen ?? 35, horizon = g.horizon ?? 7, period = g.period ?? 7, seed = g.seed ?? 1;
  if (trainLen < 2 * period) return { ok: false, reason: 'trainLen < 2 периодов' };
  // REAL structure (rejects an empty seasonal:{} / a flat weekly / a phantom spike):
  const hasTrend = !!spec.trend && spec.trend.slope !== 0;
  const weekly = spec.seasonal?.weekly;
  const hasSeason = !!weekly && weekly.length > 0 && Math.max(...weekly) - Math.min(...weekly) > 0.1;
  const hasSpike = !!spec.spikes?.some((sp) => sp.magnitude !== 0 && sp.at >= trainLen && sp.at < trainLen + horizon);
  const hasSegments = !!spec.segments && spec.segments.length > 1;
  if (!(hasTrend || hasSeason || hasSpike || hasSegments)) return { ok: false, reason: 'нет обучаемой структуры (плоско/фантом-spike)' };
  // SKILL WITH A MARGIN: the true pattern beats the naive one by a clear margin (≥10%), otherwise the task is empty.
  const s = demandSeries(spec, trainLen + horizon, seed);
  const baseline = seasonalNaive(s.actual.slice(0, trainLen), period, horizon);
  const actual = s.actual.slice(trainLen);
  const truth = s.truthLevel.slice(trainLen);
  if (mae(truth, actual) > 0.9 * mae(baseline, actual)) return { ok: false, reason: 'навык над наивным < 10% (задача почти пуста)' };
  return { ok: true };
}

export async function generateLadder(
  level: 'M3' | 'M4', domain: string, deps: { llm?: LlmFn; maxAttempts?: number } = {},
): Promise<LadderResult> {
  const llm = deps.llm ?? callAnthropic;
  const maxAttempts = deps.maxAttempts ?? 3;
  const rejections: string[] = [];
  const system = level === 'M3' ? SYSTEM_GENERATE_M3 : SYSTEM_GENERATE_M4;
  const validate = level === 'M3' ? validateM3 : validateM4;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const text = await llm(system, JSON.stringify({ domain }), { maxTokens: 1600 });
      const json = extractJson(text);
      const v = validate(json);
      if (!v.ok) { rejections.push(`#${attempt}: ${v.reason}`); continue; }
      return { ok: true, level, task: json, attempts: attempt, rejections };
    } catch (e) {
      rejections.push(`#${attempt}: сбой — ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { ok: false, level, attempts: maxAttempts, rejections };
}
