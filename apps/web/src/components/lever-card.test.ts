/**
 * "What to change" comes from the levers of the MODEL ITSELF (`net.levers`) in the CLI
 * (`ops optimize`: the card in the envelope and in the log) and in the decision tab; the decision card money is in the model
 * currency (the label only: the number is the same). The input is a real `optimize` search (through `opsOptimizeRun`) and `buildDecision`.
 */
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { replicate } from '@ops/core';
import { opsOptimizeRun, type OpsRunArgs } from '../cli/ops-run.js';
import { exportSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { leverCard } from '../logic/lever-card.js';
import { DEFAULT_ECONOMICS, money } from '../logic/economics.js';
import { buildDecision, renderDecisionMarkdown } from '../logic/decision.js';
import { candidateInterventions } from '../logic/interventions.js';
import { buildScenarios } from '../logic/uncertainty.js';
import { useSandboxStore } from '../sandbox-store.js';
import { DecisionPanel, LeverCardView, ModelLeversView } from './DecisionPanel.js';

const SP = new RegExp('[' + String.fromCharCode(0xa0, 0x202f) + ']', 'g');
const sp = (t: string): string => t.replace(SP, ' ');
const net: SandboxNet = {
  source: { lambda: 0.9, cv: 1 },
  stations: [{ id: 'S', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  levers: [
    { id: 'второй', label: 'Второй человек на выдаче', cost: 100, ops: [{ set: 'S.servers', value: 2 }] },
    { id: 'хуже', label: 'Медленнее', cost: 10, ops: [{ scale: 'S.serviceMean', by: 1.05 }] },
  ],
  costs: { currency: '₾' },
};
const A: OpsRunArgs = { net: 'n.json', out: '-', full: false, replications: 4, seed: 9, warmup: 200, horizon: 10200 };

describe('W4b М5: карточка «что изменить» из рычагов модели', () => {
  it('ops optimize: карточка словами модели — подпись рычага, цена в ₾, цель словами; числа — из перебора', async () => {
    const r = await opsOptimizeRun(exportSandbox(net), 'n.json', A);
    const c = r.card!;
    const best = r.report!.best!;
    expect(best.levers).toEqual(['второй']);
    expect(sp(c.verdict)).toBe(`Сделать: «Второй человек на выдаче» — 100 ₾/нед; время прохода (p95) ${r.report!.base.mean.toLocaleString('ru-RU', { maximumFractionDigits: 2 }).replace(SP, ' ')} → ${best.mean.toLocaleString('ru-RU', { maximumFractionDigits: 2 }).replace(SP, ' ')} ед. времени (−${Math.abs(Math.round((best.mean / r.report!.base.mean - 1) * 100))} %)`);
    const L = c.lines.map(sp).join('\n');
    expect(L).toContain('★ «Второй человек на выдаче»: 100 ₾/нед →');
    expect(L).not.toContain('«Медленнее»'); // not on the Pareto front: nothing costs more, and it is worse than the base
    expect(L).toContain('Метод: перебор рычагов модели');
    // the `--min-effect` threshold from the CLI reaches the card
    const hi = await opsOptimizeRun(exportSandbox(net), 'n.json', { ...A, minEffect: 99.9 });
    expect(hi.card!.verdict).toMatch(/^Не существенно: лучший набор «Второй человек на выдаче».*меньше порога существенности 99,9 % от базы/);
  }, 120_000);

  it('лучше базы нет — «Менять нечего»; в пределах шума — «не доказано»; без валюты — оговорка', () => {
    const base = { mean: 5, lo: 4.8, hi: 5.2 };
    const rep = { objective: 'leadP95', base, rows: [{ levers: [], cost: 0, ...base, deltaPct: 0, pareto: true, inBudget: true }], best: { levers: [], cost: 0, ...base, deltaPct: 0, pareto: true, inBudget: true }, search: 'полный перебор' as const, evals: 1, notes: [] };
    expect(leverCard(net, rep).verdict).toMatch(/^Менять нечего: ни один набор рычагов модели не улучшает время прохода \(p95\)/);
    const near = { levers: ['второй'], cost: 100, mean: 4.6, lo: 4.4, hi: 5.1, deltaPct: -8, pareto: true, inBudget: true };
    const c = leverCard({ ...net, costs: {} }, { ...rep, rows: [...rep.rows, near], best: near });
    expect(c.verdict).toMatch(/— в пределах шума прогона, не доказано$/);
    expect(c.lines.join('\n')).toContain('от базы не отличить');
    expect(c.lines.at(-1)).toContain('(валюта не задана: costs.currency)');
    expect(c.verdict).toContain('100/нед');
    // on re-check the outcome is `final`, not the leader of the first runs; an outcome worse than the base — "nothing to change", not "do"
    const fin = { levers: ['второй'], cost: 100, mean: 5.5, lo: 5.4, hi: 5.6, R: 30, screening: base };
    expect(leverCard(net, { ...rep, rows: [...rep.rows, near], best: near, recheck: {} as never, final: fin }).verdict).toMatch(/^Менять нечего/);
    expect(leverCard(net, { ...rep, rows: [...rep.rows, near], best: rep.best, recheck: {} as never, final: { ...fin, mean: 4, lo: 3.9, hi: 4.1 } }).verdict).toMatch(/^Сделать: «Второй человек на выдаче» — 100 ₾\/нед; время прохода \(p95\) 5 → 4 /);
    // the "no change" row is not a lever (there is none), out of budget — said so, near zero — with tenths ("−0,2 %", not "±0 %")
    const far = { levers: ['хуже'], cost: 10, mean: 4.99, lo: 4.9, hi: 5.08, deltaPct: -0.2, pareto: true, inBudget: false };
    const c2 = leverCard(net, { ...rep, rows: [...rep.rows, far], best: far });
    const L2 = c2.lines.map(sp).join('\n');
    expect(L2).not.toContain('без изменений:');
    expect(L2).toContain('★ «Медленнее»: 10 ₾/нед → 4,99 ед. времени [95% ДИ 4,9–5,08] (−0,2 %) — вне бюджета; от базы не отличить (ДИ перекрываются)');
  });

  it('ревью W4: сдвиг меньше порога существенности (--min-effect, 5 % как у compare) — не «Сделать», а «не существенно»', () => {
    const base = { mean: 5, lo: 4.98, hi: 5.02 };
    const row0 = { levers: [], cost: 0, ...base, deltaPct: 0, pareto: true, inBudget: true };
    const rep = { objective: 'leadP95', base, rows: [row0], best: row0, search: 'полный перебор' as const, evals: 1, notes: [] };
    // −0,4 %, distinguishable (the CIs do not overlap) — earlier "do: … (±0 %)"
    const tiny = { levers: ['второй'], cost: 100, mean: 4.98, lo: 4.97, hi: 4.975, deltaPct: -0.4, pareto: true, inBudget: true };
    const c = leverCard(net, { ...rep, rows: [row0, tiny], best: tiny });
    expect(sp(c.verdict)).toBe('Не существенно: лучший набор «Второй человек на выдаче» — 100 ₾/нед; время прохода (p95) 5 → 4,98 ед. времени (−0,4 %) — меньше порога существенности 5 % от базы (--min-effect); менять ради этого не нужно');
    // the threshold is set by the flag — 0,3 %: this is already "do"
    expect(leverCard(net, { ...rep, rows: [row0, tiny], best: tiny }, 0.3).verdict).toMatch(/^Сделать: «Второй человек на выдаче»/);
    // exactly at the threshold (−5 %) — material; slightly less (−4,9 %) — not
    const at = (m: number): string => leverCard(net, { ...rep, rows: [row0, { ...tiny, mean: m, lo: m - 0.01, hi: m + 0.01 }], best: { ...tiny, mean: m, lo: m - 0.01, hi: m + 0.01 } }).verdict;
    expect(at(4.75)).toMatch(/^Сделать/);
    expect(at(4.755)).toMatch(/^Не существенно/);
  });

  it('вкладка «Решение»: рычаги модели с ценой в ₾ и карточка — те же строки', async () => {
    const r = await opsOptimizeRun(exportSandbox(net), 'n.json', A);
    const html = renderToStaticMarkup(React.createElement(LeverCardView, { card: r.card! }));
    for (const l of [r.card!.verdict, ...r.card!.lines]) expect(html).toContain(l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));
    // the container reads the store (in the browser); in a render test — the same view with the same data
    const view = (n: SandboxNet, lc: { net: SandboxNet; card: typeof r.card } | null): string =>
      sp(renderToStaticMarkup(React.createElement(ModelLeversView, { net: n, run: { seed: 9, replications: 4, warmup: 200, horizon: 10200 }, leverCard: (lc === null ? null : { ...lc, run: { seed: 9, replications: 4, warmup: 200, horizon: 10200 } }) as never, running: false, onBuild: () => {} })));
    const panel = view(net, { net, card: r.card! });
    expect(panel).toContain('«Второй человек на выдаче» — 100 ₾/нед');
    expect(panel).toContain('«Медленнее» — 10 ₾/нед');
    expect(panel).toContain('data-testid="lever-card"');
    expect(panel).toContain('Перебрать рычаги модели');
    // the model changed — the card is not shown as fresh
    const stale = view({ ...net }, { net, card: r.card! });
    expect(stale).not.toContain('data-testid="lever-card"');
    expect(stale).toContain('Модель изменилась после перебора');
    // no model levers — no block
    expect(view({ ...net, levers: undefined }, null)).toBe('');
    // the whole panel renders (the container is wired)
    expect(renderToStaticMarkup(React.createElement(DecisionPanel))).toContain('Артефакт решения');
  }, 120_000);

  it('стор: перебор рычагов модели — те же числа, что ops optimize на том же сиде/окне', async () => {
    useSandboxStore.setState({ net, seed: 9, replications: 4, warmup: 200, horizon: 10200, leverCard: null });
    await useSandboxStore.getState().buildLeverCard();
    const st = useSandboxStore.getState().leverCard!;
    const cli = await opsOptimizeRun(exportSandbox(net), 'n.json', A);
    expect(st.report.rows.map((x) => [x.levers, x.mean])).toEqual(cli.report!.rows.map((x) => [x.levers, x.mean]));
    expect(st.card).toEqual(cli.card);
  }, 120_000);
});

describe('W4b М5: деньги карточки решения — в валюте модели (только подпись)', () => {
  it('money: валюта модели — после числа; без валюты или «$» — как было', () => {
    expect(sp(money(1234.4, '₾'))).toBe('1 234 ₾');
    expect(sp(money(-5, '₾'))).toBe('−5 ₾');
    expect(sp(money(1234.4))).toBe('$1 234');
    expect(sp(money(1234.4, '$'))).toBe('$1 234');
    expect(sp(money(1234.4, ''))).toBe('$1 234');
  });

  it('buildDecision: вердикт и Markdown — в ₾, числа те же, что без валюты', async () => {
    const one: SandboxNet = { source: { lambda: 0.6, cv: 1, route: 'S1' }, stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const R = { seed: 7, R: 2, warmup: 50, horizon: 400 };
    const build = (n: SandboxNet) => buildDecision({
      net: n, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(n).slice(0, 2), scenarios: buildScenarios(n),
      run: async (v: SandboxNet) => replicate(toNetworkCfg(v), R), meta: { seed: R.seed, replications: R.R, warmup: R.warmup, horizon: R.horizon, source: 'тест' },
    });
    const usd = await build(one);
    const gel = await build({ ...one, costs: { currency: '₾' } });
    expect(gel.currency).toBe('₾');
    expect('currency' in usd).toBe(false);
    expect(gel.ranked.map((e) => e.gain)).toEqual(usd.ranked.map((e) => e.gain));
    const md = renderDecisionMarkdown(gel);
    expect(md.split('\n').filter((l) => l.includes('$'))).toEqual([]);
    expect(md).toContain(' ₾');
    expect(renderDecisionMarkdown(usd)).toContain('$');
    // the verdict text is the same phrase with another label
    expect(gel.verdict.text.replace(/ ₾/g, '').replace(/\$/g, '')).toBe(usd.verdict.text.replace(/\$/g, ''));
  }, 120_000);
});
