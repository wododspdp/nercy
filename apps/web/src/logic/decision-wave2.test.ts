/**
 * The decision sheet:
 *  • utilization is undefined (neither for steps nor for pool people) — "utilization is undefined", without "0.00" and a conclusion about excess;
 *  • the sheet's Markdown — without the pool person's name (the screen shows the name);
 *  • ρ* — at the same waiting price as the Δprofit table; the model's price (`costs.waitPerHour["*"]`) — as a note;
 *  • `buildDecisionArtifact` does not start while the busy flag is set (symmetric to `buildLeverCard`).
 * The input is real engine runs (`replicate`); only the utilization fields in them are substituted.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { replicate, type RunResult } from '@ops/core';
import { optimalUtilization } from '@ops/analytic';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { economicsOf, DEFAULT_ECONOMICS } from './economics.js';
import { candidateInterventions } from './interventions.js';
import { buildScenarios } from './uncertainty.js';
import { buildDecision, renderDecisionMarkdown, waitPriceGap } from './decision.js';
import { meanRate } from './payroll.js';
import { RENTAL_LIKE } from './motivation-rental.fixture.js';
import { useSandboxStore } from '../sandbox-store.js';

const RUN = { seed: 5, R: 3, warmup: 100, horizon: 1000 };
const meta = { seed: RUN.seed, replications: RUN.R, warmup: RUN.warmup, horizon: RUN.horizon, source: 'тест' };
const real = (net: SandboxNet): RunResult[] => replicate(toNetworkCfg(net), RUN);
const decide = (net: SandboxNet, base: RunResult[]) => buildDecision({
  net, spec: economicsOf(net), candidates: candidateInterventions(net).slice(0, 1), scenarios: buildScenarios(net), meta,
  run: async (n: SandboxNet, what?: string) => (what === 'база' ? base : real(n)),
});
const ONE: SandboxNet = {
  source: { lambda: 2.4, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 6, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};

describe('3а: загрузка не определена — вывода об избытке нет', () => {
  it('у шагов ρ = NaN, людей пула в прогоне нет — «загрузка не определена», ρ факт NaN', async () => {
    const base = real(RENTAL_LIKE).map((r) => ({ ...r, resources: [] }));
    expect(base.every((r) => r.stations.every((s) => Number.isNaN(s.rho)))).toBe(true); // precondition
    const a = await decide(RENTAL_LIKE, base);
    const t = a.economicContext.text;
    expect(t).toContain('; загрузка не определена ни у шагов, ни у людей общего пула — сравнивать с оптимумом нечего, вывода об избытке или нехватке мощности нет.');
    expect(t).not.toMatch(/работает на|избыточна|выше экономического оптимума|близка к экономическому/);
    expect(a.economicContext.rhoActual).toBeNaN();
    expect(a.economicContext.textNoNames).toBeUndefined();
    expect(renderDecisionMarkdown(a)).toContain(`_${t}_`);
  }, 120_000);

  it('загрузка ОПРЕДЕЛЕНА и равна нулю — это не «не определена»: прежняя фраза «работает на 0.00»', async () => {
    const base = real(ONE).map((r) => ({ ...r, stations: r.stations.map((s) => ({ ...s, rho: 0 })) }));
    const a = await decide(ONE, base);
    expect(a.economicContext.rhoActual).toBe(0);
    expect(a.economicContext.text).toContain(', а самый загруженный узел работает на 0.00. Система загружена НИЖЕ');
  }, 120_000);

  it('люди пула с загрузкой 0 (шаги NaN) — назван человек, не «не определена»', async () => {
    const base = real(RENTAL_LIKE).map((r) => ({ ...r, resources: r.resources!.map((p) => ({ ...p, utilization: 0 })) }));
    const a = await decide(RENTAL_LIKE, base);
    expect(a.economicContext.rhoActual).toBe(0);
    expect(a.economicContext.text).toMatch(/исполнитель общего пула \(«Менеджер А», доля сменного времени в работе\) работает на 0\.00\./);
  }, 120_000);
});

describe('3б: имя человека — на экране да, в Markdown листа нет', () => {
  it('RENTAL_LIKE: текст экрана называет «Старший Г», Markdown — «исполнитель общего пула» без имени', async () => {
    const a = await decide(RENTAL_LIKE, real(RENTAL_LIKE));
    expect(a.economicContext.text).toContain('самый загруженный исполнитель общего пула («Старший Г», доля сменного времени в работе) работает на');
    expect(a.economicContext.textNoNames).toBe(a.economicContext.text.replace('(«Старший Г», доля', '(доля'));
    const md = renderDecisionMarkdown(a);
    expect(md).toContain(`_${a.economicContext.textNoNames!}_`);
    expect(md).not.toContain('Старший Г');
  }, 120_000);
});

describe('Б-421 (ревью волны 2): ρ* — по цене таблицы, цена модели — пометкой', () => {
  it('RENTAL_LIKE (waitPerHour * = 2, своей цены экрана денег нет): ρ* по цене таблицы (3 ₾), пометка о 2 ₾ на листе и в Markdown', async () => {
    const a = await decide(RENTAL_LIKE, real(RENTAL_LIKE));
    const spec = economicsOf(RENTAL_LIKE);
    expect(spec.costOfDelayPerUnitTime).toBe(DEFAULT_ECONOMICS.costOfDelayPerUnitTime); // precondition: the table uses the training economics
    const rate = meanRate(RENTAL_LIKE, spec.costPerServer, RUN.warmup, RUN.horizon - RUN.warmup).rate;
    expect(a.economicContext.rhoStar).toBe(optimalUtilization(spec.costOfDelayPerUnitTime, rate));
    expect(a.economicContext.text).toMatch(/^При ваших ценах \(ожидание 3 ₾ против /);
    expect(a.economicContext.text).not.toContain('waitPerHour');
    const note = 'в модели цена часа ожидания 2 ₾ (costs.waitPerHour) — денежные расчёты листа пока по 3 ₾; чтобы учесть — задайте costs.costOfDelayPerUnitTime';
    expect(a.economicContext.waitNote).toBe(note);
    const md = renderDecisionMarkdown(a);
    expect(md.split(note).length - 1).toBe(1);
    expect(md).toContain(`_${a.economicContext.textNoNames!}_\n\n_${note}_`);
  }, 120_000);

  it('пометка: своя цена экрана денег → нет; waitPerHour["*"] ≠ цене таблицы → она; равна / по классам / битая / нет → нет', () => {
    const spec = { costOfDelayPerUnitTime: 7 };
    expect(waitPriceGap({ costs: { waitPerHour: { '*': 2 } } }, spec)).toBe(2);
    expect(waitPriceGap({ costs: { waitPerHour: { '*': 0 } } }, spec)).toBe(0);
    expect(waitPriceGap({ costs: { waitPerHour: { '*': 7 } } }, spec)).toBeNull();
    expect(waitPriceGap({ costs: { costOfDelayPerUnitTime: 7, waitPerHour: { '*': 2 } } }, spec)).toBeNull();
    expect(waitPriceGap({ costs: { costOfDelayPerUnitTime: -1, waitPerHour: { '*': 2 } } }, spec)).toBe(2);
    expect(waitPriceGap({ costs: { waitPerHour: { vip: 5 } } }, spec)).toBeNull();
    expect(waitPriceGap({ costs: { waitPerHour: { '*': -2 } } }, spec)).toBeNull();
    expect(waitPriceGap({ costs: { waitPerHour: { '*': NaN } } }, spec)).toBeNull();
    expect(waitPriceGap({ costs: { waitPerHour: { '*': Infinity } } }, spec)).toBeNull();
    expect(waitPriceGap({}, spec)).toBeNull();
  });

  it('учебная модель без своей цены — фраза прежняя (ожидание $3, ρ* = 0.37)', async () => {
    const a = await decide(ONE, real(ONE));
    expect(a.economicContext.text).toMatch(/^При ваших ценах \(ожидание \$3 против \$1 за человека в единицу времени — часть ставок не задана, по цене прибора\) экономически оптимальная загрузка ρ\* = 0\.37, а самый загруженный узел работает на 0\.\d\d\. /);
    expect(a.economicContext.textNoNames).toBeUndefined();
    expect(a.economicContext.waitNote).toBeUndefined();
    expect(renderDecisionMarkdown(a)).not.toContain('waitPerHour');
  }, 120_000);
});

describe('3в: артефакт решения при занятом флаге не стартует', () => {
  beforeEach(() => {
    useSandboxStore.setState({ net: ONE, seed: 1, replications: 2, warmup: 50, horizon: 400, decision: null, decisionRunning: false, message: '' });
  });
  it('флаг поднят (идёт перебор рычагов) — сообщение, флаг не снят, артефакта нет', async () => {
    useSandboxStore.setState({ decisionRunning: true, result: {} as never });
    await useSandboxStore.getState().buildDecisionArtifact();
    const s = useSandboxStore.getState();
    expect(s.message).toBe('⏳ Уже считается (перебор рычагов или артефакт решения) — дождитесь конца.');
    expect(s.decisionRunning).toBe(true);
    expect(s.decision).toBeNull();
  });
});
