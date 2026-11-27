/**
 * П1 шаг 1.5: «Сводка» прогона — ОДНА функция для экрана («Сводка»), отчёта на страницу и `ops explain`. Было: тот же
 * расчёт циклов и узкого места скопирован в `SystemSummary.tsx` и `onepager-run.ts`; третья копия в CLI могла бы
 * разойтись с экраном молча.
 */
import type { SandboxNet } from './sandbox.js';
import { systemHeadline, type HeadlineInput, type HeadlineLine } from './system-headline.js';
import { loopEdges, loopMultiplierInto, loopFormulaRefusal } from './loops.js';

export function runHeadline(
  result: HeadlineInput & { agreement: { bySeries?: string | null } },
  net: SandboxNet,
  bottleneckId: string | null = result.agreement.bySeries ?? null,
): { lines: HeadlineLine[]; unitKnown: boolean } {
  const edges = loopEdges(net);
  const rework = edges.filter((e) => !e.retry);
  const times = new Map([...new Set(rework.map((e) => e.to))].map((to) => [to, loopMultiplierInto(net, to, rework.filter((e) => e.to === to))] as const));
  return systemHeadline(result, net, bottleneckId, { edges, times, refusal: loopFormulaRefusal(net) });
}
