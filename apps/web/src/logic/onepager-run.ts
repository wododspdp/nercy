/**
 * The report input built from the run state — the same sources as the screens (the result in words — as in "Summary", the
 * money — as the run economics, approvals/meetings/loops — the run summaries, the decision — the decision card). It recomputes
 * nothing except the mean of the economics over replications (with the same `evaluateEconomics` as the money screen).
 */
import type { SandboxNet } from './sandbox.js';
import type { SandboxRunResult } from '../sandbox-store.js';
import type { DecisionArtifact } from './decision.js';
import { paybackText } from './decision.js';
import { runHeadline } from './run-headline.js';
import { currencyOf, evaluateEconomics, lossesText, trainingPricesNote, NO_PRICES_NOTE, type EconomicsSpec } from './economics.js';
import { startsWithPair } from '@ops/core';
import { assumptionsOf } from './assumptions.js';
import { anonKeep } from './onepager.js';
import type { OnePagerInput } from './onepager.js';

export function onePagerFromRun(a: {
  net: SandboxNet;
  result: SandboxRunResult | null;
  economics: EconomicsSpec;
  decision: DecisionArtifact | null;
  run: { seed: number; replications: number; warmup: number; horizon: number };
  title: string;
  date: string;
  anonymize: boolean;
}): OnePagerInput {
  const { net, result } = a;
  let headline: OnePagerInput['headline'] = [];
  let unitKnown = false;
  if (result !== null) {
    const h = runHeadline(result, net);
    headline = h.lines;
    unitKnown = h.unitKnown;
  }
  const reps = result?.ctx.reps ?? [];
  // without own prices the report used to print "profit −$11,571" — amounts at the simulator's teaching prices
  // are not shown to a customer at all (the caveat stays in the assumptions)
  const note = trainingPricesNote(a.economics);
  const noPrices = note !== null && startsWithPair(note, NO_PRICES_NOTE);
  const ev = reps.length > 0 ? evaluateEconomics(net, reps, a.economics, a.run.warmup) : null;
  const e = noPrices ? null : ev;
  // losses — the same line as on the money screen; with the network's own prices they are shown even without money-screen prices
  const losses = ev !== null && (!noPrices || ev.losses.source === 'costs') ? lossesText(ev.losses, ev.lost) : null;
  const rec = a.decision?.recommended ?? null;
  return {
    title: a.title,
    date: a.date,
    run: a.run,
    headline,
    unitKnown,
    money: e === null ? null : { revenue: e.revenue, totalCost: e.totalCost, payroll: e.serverCost, profit: e.profit, ...(currencyOf(net) !== '$' ? { currency: currencyOf(net) } : {}) },
    ...(noPrices && reps.length > 0 ? { moneyHidden: true } : {}),
    ...(losses !== null ? { losses } : {}),
    pricesNote: trainingPricesNote(a.economics),
    approvals: result?.perApproval ?? [],
    meetings: result?.perMeeting ?? [],
    rules: result?.perRule ?? [],
    decision: a.decision === null ? null : {
      recommended: rec?.intervention.label ?? null,
      verdict: a.decision.verdict.text,
      payback: rec?.payback !== undefined ? paybackText(rec.payback, a.decision.baseline.windowLen) : null,
      // the card's caveats go before the report numbers
      notes: [
        ...(a.decision.marksNote !== null ? [a.decision.marksNote] : []),
        ...(a.decision.confidenceNote !== null ? [a.decision.confidenceNote] : []),
        ...a.decision.warnings.slice(0, 3),
      ],
    },
    assumptions: assumptionsOf(net, a.economics),
    people: (net.resources ?? []).map((r) => ({ id: r.id, ...(r.label !== undefined ? { label: r.label } : {}) })),
    steps: net.stations.map((s) => ({ id: s.id, ...(s.label !== undefined ? { label: s.label } : {}) })),
    anonymize: a.anonymize,
    // anonymization does not touch departments/roles and nodes — the CLI and the "Report" panel take the same list
    ...(anonKeep(net).length > 0 ? { keep: anonKeep(net) } : {}),
  };
}
