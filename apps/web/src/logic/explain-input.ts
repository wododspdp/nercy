import type { Task, Config } from '@ops/tasks';
import { configCost } from '@ops/solver';
import { PRINCIPLE_SOURCES } from '@ops/tasks';
import type { RunSummary } from './summary.js';
import type { DiagnosisGrade } from './diagnosis.js';

export interface ExplainInput {
  task: { id: string; title: string; tier: number; slo: number; budget: number; principles: string[]; sources: string[] };
  graph: Array<{ id: string; servers: number; buffer?: number; serviceMean: number; serviceCv: number }>;
  metrics: { pass: boolean; passRate: number; p95: number; slo: number; cost: number; budget: number };
  topNodes: Array<{ id: string; rho: number; WqP95: number; delayContribution: number; blockedShare: number }>;
  frontierDiff: { playerCost: number; frontierCost: number; ratio: number } | null;
  diagnosis: { node: string; correct: boolean; trueNode: string | null; trueCause: string | null } | null;
  practiceOnly?: boolean;
}

/** Builds a compact aggregate for the debrief (the engine provides the numbers, the LLM interprets). */
export function buildExplainInput(
  task: Task,
  config: Config,
  summary: RunSummary,
  diagnosis: DiagnosisGrade | null,
): ExplainInput {
  const topNodes = [...summary.stations]
    .sort((a, b) => b.delayContribution - a.delayContribution)
    .slice(0, 5)
    .map((s) => ({ id: s.id, rho: round(s.rho), WqP95: round(s.WqP95), delayContribution: Math.round(s.delayContribution), blockedShare: round(s.blockedShare) }));

  // the cheapest frontier point that satisfies p95 ≤ SLO
  const feasibleFront = task.frontier.filter((f) => f.p95 <= task.slo.p95LeadTime);
  const frontCost = feasibleFront.length ? Math.min(...feasibleFront.map((f) => f.cost)) : null;
  const playerCost = configCost(task, config);
  const frontierDiff = frontCost != null && frontCost > 0 ? { playerCost, frontierCost: frontCost, ratio: round(playerCost / frontCost) } : null;

  return {
    task: {
      id: task.id, title: task.title, tier: task.tier, slo: task.slo.p95LeadTime, budget: task.budget,
      principles: task.principleTags,
      sources: task.principleTags.map((p) => PRINCIPLE_SOURCES[p]),
    },
    graph: task.stations.map((st) => ({
      id: st.id,
      servers: config.servers[st.id] ?? st.servers.min,
      ...(st.buffer ? { buffer: config.buffer[st.id] ?? st.buffer.min } : {}),
      serviceMean: st.serviceMean,
      serviceCv: st.serviceCv,
    })),
    metrics: { pass: summary.pass, passRate: round(summary.passRate), p95: round(summary.p95), slo: summary.slo, cost: summary.cost, budget: summary.budget },
    topNodes,
    frontierDiff,
    diagnosis: diagnosis ? { node: diagnosis.trueNode ?? '', correct: diagnosis.correct, trueNode: diagnosis.trueNode, trueCause: diagnosis.trueCause } : null,
  };
}

/** Fallback debrief from engine numbers when the LLM is unavailable (bullet points). */
export function fallbackReview(input: ExplainInput): string {
  const b = input.topNodes[0];
  const lines = [
    `Физика: узел ${b?.id ?? '—'} ρ=${b?.rho ?? '—'}, вклад ${b?.delayContribution ?? '—'} (топ по задержке).`,
    `Метрики: p95=${input.metrics.p95}/${input.metrics.slo}, pass_rate=${Math.round(input.metrics.passRate * 100)}%, cost=${input.metrics.cost}/${input.metrics.budget}.`,
  ];
  if (input.frontierDiff && input.frontierDiff.ratio > 1.1) {
    lines.push(`Экономика: прошёл, но в ${input.frontierDiff.ratio}× дороже фронтира (${input.frontierDiff.frontierCost}).`);
  }
  lines.push(`Теория: ${input.task.sources[0] ?? '—'}.`);
  lines.push('(LLM-разбор недоступен — показаны факты движка.)');
  return lines.join('\n');
}

function round(x: number): number {
  return Math.round(x * 100) / 100;
}
