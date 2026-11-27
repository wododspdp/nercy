/**
 * Е5: вход отчёта из состояния прогона — те же источники, что у экранов (итог словами — как «Сводка», деньги — как
 * экономика прогона, согласования/планёрки/контуры — итоги прогона, решение — карточка решения). Ничего не считает
 * заново, кроме среднего экономики по повторам (тем же `evaluateEconomics`, что и экран денег).
 */
import type { SandboxNet } from './sandbox.js';
import type { SandboxRunResult } from '../sandbox-store.js';
import type { DecisionArtifact } from './decision.js';
import { paybackText } from './decision.js';
import { runHeadline } from './run-headline.js';
import { currencyOf, evaluateEconomics, lossesText, trainingPricesNote, type EconomicsSpec } from './economics.js';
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
  // сквозной прогон private reference case (11.11): без своих цен отчёт печатал «прибыль» — суммы по учебным ценам
  // тренажёра заказчику не показываются вовсе (оговорка остаётся в условностях)
  const noPrices = trainingPricesNote(a.economics)?.startsWith('Цены не заданы') === true;
  const ev = reps.length > 0 ? evaluateEconomics(net, reps, a.economics, a.run.warmup) : null;
  const e = noPrices ? null : ev;
  // Б-2: потери — та же строка, что на экране денег; по своим ценам сети показываются и без цен экрана денег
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
      // ревью Е5 (M2): оговорки карточки — до чисел отчёта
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
    // W4b (М2): отделы/роли и узлы обезличивание не трогает — CLI и панель «Отчёт» берут одно и то же
    ...(anonKeep(net).length > 0 ? { keep: anonKeep(net) } : {}),
  };
}
