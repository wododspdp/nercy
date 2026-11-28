/**
 * The run Summary — ONE function for the screen (Summary), the one-page report and `ops explain`. Previously the same
 * computation of loops and the bottleneck was copied in `SystemSummary.tsx` and `onepager-run.ts`; a third copy in the CLI could have
 * silently diverged from the screen.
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
