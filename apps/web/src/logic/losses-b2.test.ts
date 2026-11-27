/**
 * Б-2 — ОДНО ОПРЕДЕЛЕНИЕ ДЕНЕГ ПОТЕРЬ. Замки:
 *  1. формула: потери = ожидание в очередях (Σ Lq × цена часа × окно) + потерянные (отброшены + DLQ + ушли)
 *     × цена одной потерянной; считается независимо от кода, по метрикам движка;
 *  2. цены — один список: свои цены сети (`net.costs`) главнее цен экрана денег;
 *  3. сверка витрин ОДНОЙ модели: экран денег (`lossesText(evaluateEconomics)`) = отчёт (`ops report`) =
 *     деньги находок и `ops run` (в неделю);
 *  4. прибыль экрана денег потерями не задета (потери — диагностика, второй раз не вычитаются);
 *  5. доля потерянного потока в сравнении вариантов — та же цифра потерь, с ушедшими.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulate, type RunResult } from '@ops/core';
import { lossMoneyOfRun, lossPricesOf } from './losses.js';
import { evaluateEconomics, lossesText, DEFAULT_ECONOMICS } from './economics.js';
import { moneyOfFindings } from './findings-money.js';
import { SCENARIO_METRICS } from './scenarios.js';
import { toNetworkCfg, exportSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { opsReport } from '../cli/ops-more.js';
import { opsMain } from '../cli/ops-run.js';
import { useSandboxStore } from '../sandbox-store.js';

const WARM = 100;
const W = 3000;
const run = (net: SandboxNet): RunResult[] => {
  const cfg = toNetworkCfg(net);
  return [0, 1, 2].map((r) => simulate(cfg, { seed: 5, replication: r, warmup: WARM, horizon: WARM + W }));
};

/** касса с терпением и тесным входом: есть и очередь, и отказы, и ушедшие */
const base = (): SandboxNet => ({
  source: { lambda: 1.6, cv: 1, patienceMean: 3 },
  stations: [
    { id: 'A', label: 'Приём', serviceMean: 0.5, serviceCv: 1, servers: 1, inputCap: 3, out: [{ to: 'B', prob: 1 }] },
    { id: 'B', label: 'Мастер', serviceMean: 0.9, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});
const priced = (): SandboxNet => ({ ...base(), costs: { currency: '₾', unitsPerWeek: 168, waitPerHour: { '*': 2 }, perLost: 30 } });

/** независимый счёт по метрикам движка (без кода losses.ts) */
const byHand = (r: RunResult, waitPrice: number, perLost: number): { wait: number; lost: number } => ({
  wait: waitPrice * r.stations.reduce((a, s) => a + s.Lq, 0) * r.windowLen,
  lost: perLost * (r.dropped + r.dlqCount + (r.abandoned ?? 0)),
});
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

describe('Б-2: одно определение денег потерь', () => {
  const reps = run(priced());

  it('сеть годится в судьи: очередь, отказы и ушедшие есть в каждом повторе', () => {
    for (const r of reps) {
      expect(r.dropped).toBeGreaterThan(0);
      expect(r.abandoned ?? 0).toBeGreaterThan(0);
      expect(r.stations.reduce((a, s) => a + s.Lq, 0)).toBeGreaterThan(0);
    }
  });

  it('формула: ожидание в очередях + потерянные (с ушедшими) × цена — своими ценами сети', () => {
    const e = evaluateEconomics(priced(), reps, DEFAULT_ECONOMICS, WARM);
    const hand = reps.map((r) => byHand(r, 2, 30));
    expect(e.losses.source).toBe('costs');
    expect(e.losses.currency).toBe('₾');
    expect(e.losses.wait).toBeCloseTo(mean(hand.map((h) => h.wait)), 6);
    expect(e.losses.lost!).toBeCloseTo(mean(hand.map((h) => h.lost)), 6);
    expect(e.losses.total).toBeCloseTo(e.losses.wait + e.losses.lost!, 6);
    expect(e.losses.perWeek!).toBeCloseTo(e.losses.total * 168 / W, 6);
  });

  it('без своих цен — цены экрана денег: цена ожидания и (выручка + цена потери) за потерянную', () => {
    const e = evaluateEconomics(base(), reps, DEFAULT_ECONOMICS, WARM);
    const d = DEFAULT_ECONOMICS;
    const hand = reps.map((r) => byHand(r, d.costOfDelayPerUnitTime, d.revenuePerUnit + d.lostPenalty));
    expect(e.losses.source).toBe('economics');
    expect(e.losses.perLost).toBe(d.revenuePerUnit + d.lostPenalty);
    expect(e.losses.wait).toBeCloseTo(mean(hand.map((h) => h.wait)), 6);
    expect(e.losses.lost!).toBeCloseTo(mean(hand.map((h) => h.lost)), 6);
    // нет единицы недели у сети — недельной суммы нет (не выдумываем 168)
    expect(e.losses.perWeek).toBeNull();
  });

  it('прибыль потерями не задета: profit = выручка − затраты, затраты — прежние статьи', () => {
    for (const net of [base(), priced()]) {
      const e = evaluateEconomics(net, reps, DEFAULT_ECONOMICS, WARM);
      expect(e.profit).toBeCloseTo(e.revenue - e.totalCost, 6);
      expect(e.totalCost).toBeCloseTo(e.serverCost + e.bufferCost + e.delayCost + e.visitCost + e.penaltyCost + e.lossCost, 6);
    }
    // и цены сети на прибыль не влияют (прибыль — по ценам экрана денег)
    expect(evaluateEconomics(priced(), reps, DEFAULT_ECONOMICS, WARM).profit).toBeCloseTo(evaluateEconomics(base(), reps, DEFAULT_ECONOMICS, WARM).profit, 6);
  });

  it('свои цены без цены потери: потерянные не переведены в деньги, но названы', () => {
    const net: SandboxNet = { ...base(), costs: { currency: '₾', unitsPerWeek: 168, waitPerHour: { '*': 2 } } };
    const e = evaluateEconomics(net, reps, DEFAULT_ECONOMICS, WARM);
    expect(e.losses.lost).toBeNull();
    expect(e.losses.total).toBeCloseTo(e.losses.wait, 9);
    expect(lossesText(e.losses, e.lost)).toContain('цены потери нет');
  });

  it('деньги находок = экран денег (в неделю): одна формула, одни цены', () => {
    const e = evaluateEconomics(priced(), reps, DEFAULT_ECONOMICS, WARM);
    const fm = moneyOfFindings(priced(), reps, W)!;
    expect(fm.losses!.total).toBeCloseTo(e.losses.perWeek!, 6);
    expect(fm.losses!.lost!).toBeCloseTo(e.losses.lost! * 168 / W, 6);
    // строки находок — разбивка той же суммы (без меток и прерываний — их тут нет)
    const lines = fm.lines.filter((l) => l.kind === 'wait' || l.kind === 'lost').reduce((a, l) => a + l.perWeek, 0);
    expect(lines).toBeCloseTo(fm.losses!.total, 6);
  });

  it('lossPricesOf: свои цены сети главнее цен экрана денег', () => {
    expect(lossPricesOf(priced(), DEFAULT_ECONOMICS)).toEqual({ waitPerHour: { '*': 2 }, perLost: 30, currency: '₾', source: 'costs' });
    expect(lossPricesOf({ costs: { perLost: 7 } }, DEFAULT_ECONOMICS)).toEqual({ waitPerHour: {}, perLost: 7, currency: '', source: 'costs' });
    expect(lossPricesOf({ costs: { unitsPerWeek: 168 } }, DEFAULT_ECONOMICS).source).toBe('economics');
  });

  it('lossMoneyOfRun: ушедшие входят в потерянные (базис «все»)', () => {
    const r = reps[0]!;
    const m = lossMoneyOfRun(r, r.windowLen, { waitPerHour: {}, perLost: 1 });
    expect(m.lostCount).toBe(r.dropped + r.dlqCount + (r.abandoned ?? 0));
    expect(m.wait).toBe(0);
  });

  it('доля потерянного потока в сравнении вариантов — с ушедшими, как экран денег', () => {
    const def = SCENARIO_METRICS.find((m) => m.id === 'lossShare')!;
    for (const r of reps) {
      expect(def.pick(r, { net: priced(), warmup: WARM, economics: DEFAULT_ECONOMICS })).toBeCloseTo((r.dropped + r.dlqCount + (r.abandoned ?? 0)) / r.arrivals, 12);
    }
  });
});

describe('Б-2: сверка витрин одной модели — экран денег = ops report = ops run', () => {
  it('одна модель со своими ценами: строка потерь экрана — в отчёте дословно, неделя — та же в ops run', async () => {
    const net = priced();
    const RUN = { net: 'n.json', out: '-', full: false, seed: 3, replications: 3, warmup: WARM, horizon: WARM + W } as const;
    const rep = await opsReport(exportSandbox(net), 'n.json', RUN);
    expect(rep.status, JSON.stringify(rep.errors)).toBe('ok');
    // экран денег — по тем же повторам, что прогнал отчёт
    const st = useSandboxStore.getState();
    const e = evaluateEconomics(st.net, st.result!.ctx.reps, st.economics, WARM);
    expect(e.losses.source).toBe('costs');
    const screen = lossesText(e.losses, e.lost);
    expect(rep.result!.markdown).toContain(screen);

    const dir = mkdtempSync(join(tmpdir(), 'ops-b2-'));
    try {
      writeFileSync(join(dir, 'n.json'), exportSandbox(net));
      const logs: string[] = [];
      const code = await opsMain(['run', join(dir, 'n.json'), '--R', '3', '--seed', '3', '--warmup', String(WARM), '--horizon', String(WARM + W), '--out', join(dir, 'r.json')], (s) => logs.push(s));
      expect(code).toBe(0);
      const doc = JSON.parse(readFileSync(join(dir, 'r.json'), 'utf-8')) as { result: { money: { losses: { total: number; wait: number; lost: number } } } };
      expect(doc.result.money.losses.total).toBeCloseTo(e.losses.perWeek!, 6);
      const line = logs.find((l) => l.startsWith('ops: потери ≈'));
      expect(line, logs.join('\n')).toBeDefined();
      expect(line).toContain(`${Math.round(e.losses.perWeek!).toLocaleString('ru-RU')} ₾/нед`);
      // и экран говорит ту же неделю
      expect(screen).toContain(`В неделю ≈ ${Math.round(e.losses.perWeek!).toLocaleString('ru-RU')} ₾`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('свои цены экрана денег (не учебные, Б-375 — в файле сети): отчёт печатает деньги И ту же строку потерь, что экран', async () => {
    const net: SandboxNet = { ...base(), costs: { costPerServer: 2, revenuePerUnit: 12, lostPenalty: 25, costOfDelayPerUnitTime: 1.5 } };
    const RUN = { net: 'n.json', out: '-', full: false, seed: 3, replications: 3, warmup: WARM, horizon: WARM + W } as const;
    const rep = await opsReport(exportSandbox(net), 'n.json', RUN);
    expect(rep.status, JSON.stringify(rep.errors)).toBe('ok');
    const st = useSandboxStore.getState();
    expect(st.economics.lostPenalty).toBe(25);
    const e = evaluateEconomics(st.net, st.result!.ctx.reps, st.economics, WARM);
    expect(e.losses.source).toBe('economics');
    expect(e.losses.perLost).toBe(37);
    expect(rep.result!.markdown).toContain('прибыль');
    expect(rep.result!.markdown).toContain(lossesText(e.losses, e.lost));
  }, 120_000);

  it('учебные цены и нет своих цен сети: сумм в отчёте нет — и строки потерь тоже', async () => {
    const RUN = { net: 'n.json', out: '-', full: false, seed: 3, replications: 3, warmup: WARM, horizon: WARM + W } as const;
    const rep = await opsReport(exportSandbox(base()), 'n.json', RUN);
    expect(rep.status).toBe('ok');
    expect(rep.result!.markdown).toContain('Свои цены не заданы');
    expect(rep.result!.markdown).not.toContain('Потери за окно');
  }, 120_000);
});
