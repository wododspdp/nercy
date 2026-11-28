/**
 * `ops diff` names the `ops compare` metrics an edit can move — without a run, from the engine input (`netHash`, the
 * same as `meta.netHash` of run). Checked against a run: where it says "input unchanged" the run numbers (time, flow,
 * losses) are bit-for-bit the same; where it says "changed" the run moves them.
 */
import { describe, it, expect } from 'vitest';
import { opsDiff } from './ops-more.js';
import { opsRunScene, type OpsRunArgs } from './ops-run.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { evaluateRunEconomics, DEFAULT_ECONOMICS } from '../logic/economics.js';

const RUN: OpsRunArgs = { net: 'n.json', out: '-', full: false, seed: 3, replications: 2, warmup: 50, horizon: 1500 };
const tpl = (id: string): SandboxNet => BUSINESS_TEMPLATES.find((t) => t.id === id)!.make();
const FLOW = ['leadMean', 'leadP95', 'throughput', 'wip', 'lossShare', 'profit'];
const diff = (a: SandboxNet, f: (n: SandboxNet) => void) => {
  const b = structuredClone(a); f(b);
  return opsDiff({ text: exportSandbox(a), file: 'a' }, { text: exportSandbox(b), file: 'b' }).result!;
};
/** run numbers that do not depend on money */
const flowNumbers = async (n: SandboxNet) => {
  const { code, doc } = await opsRunScene(exportSandbox(n), 'n.json', RUN, { lintGate: true });
  expect(code).toBe(0);
  // the whole run result except money on findings (`money` depends on rates and prices): time, flow, losses, per step and per person
  const { money: _money, ...rest } = doc.result!;
  expect(typeof rest.leadP95).toBe('number');
  return { hash: doc.meta['netHash'], nums: JSON.stringify(rest) };
};

describe('Б-16: ops diff — метрики, на которые влияет правка', () => {
  it('без правки — ни одной; netHash версий один', () => {
    const r = diff(tpl('biz-workshop'), () => {});
    expect([r.affectedMetrics, r.metricsWhy]).toEqual([[], 'без изменений модели']);
    expect(r.netHash[0]).toBe(r.netHash[1]);
  });

  it('число приборов шага — время, поток, потери и прибыль; netHash = meta.netHash прогона; прогон числа сдвигает', async () => {
    const a = tpl('biz-workshop');
    const step = a.stations[1]!.id;
    const r = diff(a, (n) => { n.stations[1]!.servers += 1; });
    expect(r.affectedNodes).toEqual([step]);
    expect(r.affectedMetrics).toEqual(FLOW);
    expect(r.metricsWhy).toMatch(/^изменился вход движка \(netHash \S+ → \S+\)/);
    const b = structuredClone(a); b.stations[1]!.servers += 1;
    const [fa, fb] = [await flowNumbers(a), await flowNumbers(b)];
    expect([fa.hash, fb.hash]).toEqual(r.netHash);
    expect(fb.nums).not.toEqual(fa.nums);
  }, 120_000);

  it('ставка шага и человека, затраты — только прибыль; прогон: время и поток бит-в-бит те же', async () => {
    const a = tpl('biz-warehouse');
    expect(a.resources?.length).toBeGreaterThan(0);
    for (const [f, why] of [
      [(n: SandboxNet) => { n.stations[0]!.rate = 777; }, /^вход движка тот же .*только прибыль$/],
      [(n: SandboxNet) => { n.resources![0]!.rate = 999; }, /^вход движка тот же .*только прибыль$/],
      // the hourly wait price also moves the wait money of departments and incentives — not "profit only"
      [(n: SandboxNet) => { n.costs = { ...(n.costs ?? {}), waitPerHour: { '*': 12 } } as SandboxNet['costs']; },
        /^вход движка тот же .*сдвигается прибыль и деньги ожидания разделов «Отделы» и «Мотивация ролей» \(цена часа ожидания costs\.waitPerHour\)$/],
    ] as const) {
      const r = diff(a, f);
      expect(r.empty).toBe(false);
      expect(r.affectedMetrics).toEqual(['profit']);
      expect(r.metricsWhy).toMatch(why);
      const b = structuredClone(a); f(b);
      expect((await flowNumbers(b)).nums).toEqual((await flowNumbers(a)).nums);
    }
  }, 240_000);

  it('подпись, отдел, метка числа — ни одной метрики (узел назван — задет описанием)', () => {
    const a = tpl('biz-workshop');
    const id = a.stations[0]!.id;
    for (const f of [
      (n: SandboxNet) => { n.stations[0]!.label = 'Новое имя'; },
      (n: SandboxNet) => { n.departments = [{ id: 'd1', title: 'Цех' }] as SandboxNet['departments']; n.stations[0]!.department = 'd1'; },
      (n: SandboxNet) => { n.params = { ...(n.params ?? {}), [`${id}.serviceMean`]: { tag: 'measured' } }; },
    ]) {
      const r = diff(a, f);
      expect(r.empty).toBe(false);
      expect(r.affectedMetrics).toEqual([]);
      expect(r.metricsWhy).toMatch(/^вход движка тот же .*числа прогона те же$/);
    }
  });

  it('Б-284: доход роли или человека — ни одной метрики, но сказано, что сдвигаются деньги мотивации', () => {
    const a = tpl('biz-warehouse');
    a.departments = [{ id: 'd1', title: 'Склад' }] as SandboxNet['departments'];
    a.resources![0]!.department = 'd1';
    const INCOME = /^вход движка тот же \(netHash \S+\): числа прогона и прибыль те же; правка дохода сдвигает деньги раздела «Мотивация ролей»/;
    for (const f of [
      (n: SandboxNet) => { n.departments![0]!.income = { base: 1000 }; },
      (n: SandboxNet) => { n.resources![0]!.income = { base: 900, roleBonusPct: 10 }; },
    ]) {
      const r = diff(a, f);
      expect(r.empty).toBe(false);
      expect(r.affectedMetrics).toEqual([]);
      expect(r.metricsWhy).toMatch(INCOME);
    }
    // income and rate together — profit and incentive money
    const both = diff(a, (n) => { n.departments![0]!.income = { base: 1000 }; n.stations[0]!.rate = 777; });
    expect(both.affectedMetrics).toEqual(['profit']);
    expect(both.metricsWhy).toMatch(/только прибыль; правка дохода сдвигает деньги раздела «Мотивация ролей»/);
    // a department label without income — still "does not touch money"
    expect(diff(a, (n) => { n.departments![0]!.title = 'Цех'; }).metricsWhy).toMatch(/^вход движка тот же .*числа прогона те же$/);
  });

  it('Б-293: единица времени costs.unitsPerWeek — прибыль та же (прогон), сказано про «в неделю»/«в месяц» отделов и мотивации', async () => {
    const a = tpl('biz-warehouse');
    a.costs = { ...(a.costs ?? {}), unitsPerWeek: 168, waitPerHour: { '*': 12 } } as SandboxNet['costs'];
    const f = (n: SandboxNet) => { n.costs = { ...n.costs!, unitsPerWeek: 24 }; };
    const r = diff(a, f);
    expect(r.empty).toBe(false);
    expect(r.affectedMetrics).toEqual([]);
    expect(r.metricsWhy).toMatch(/^вход движка тот же \(netHash \S+\): числа прогона и прибыль те же; правка единицы времени сдвигает «в неделю» и «в месяц» разделов «Отделы» и «Мотивация ролей» \(единица времени costs\.unitsPerWeek\)$/);
    expect(r.metricsWhy).not.toMatch(/только прибыль/);
    // run: time and flow are the same; profit per window (same formula as the compare `profit` metric) is the same on every replication
    const b = structuredClone(a); f(b);
    expect((await flowNumbers(b)).nums).toEqual((await flowNumbers(a)).nums);
    const profits = async (n: SandboxNet) => {
      const { doc } = await opsRunScene(exportSandbox(n), 'n.json', { ...RUN, full: true }, { lintGate: true });
      return doc.result!.reps!.map((x) => evaluateRunEconomics(n, x, DEFAULT_ECONOMICS, RUN.warmup).profit);
    };
    expect(await profits(b)).toEqual(await profits(a));
    // together with a cost price — profit and both sections; with a wait price — all three
    const both = diff(a, (n) => { f(n); n.costs = { ...n.costs!, perLost: 5 }; });
    expect(both.affectedMetrics).toEqual(['profit']);
    expect(both.metricsWhy).toMatch(/сдвигается прибыль и «в неделю» и «в месяц» разделов «Отделы» и «Мотивация ролей» \(единица времени costs\.unitsPerWeek\)$/);
    const three = diff(a, (n) => { f(n); n.costs = { ...n.costs!, waitPerHour: { '*': 13 } }; });
    expect(three.metricsWhy).toMatch(/сдвигается прибыль и деньги ожидания .*costs\.waitPerHour\); «в неделю» и «в месяц» .*costs\.unitsPerWeek\)$/);
    // time unit together with income — both are reported, profit is the same
    const inc = diff(a, (n) => { f(n); n.resources![0]!.income = { base: 900 }; });
    expect(inc.affectedMetrics).toEqual([]);
    expect(inc.metricsWhy).toMatch(/прибыль те же; правка единицы времени .*; правка дохода сдвигает/);
  }, 240_000);

  it('Б-426: правка только валюты costs.currency — меняется только подпись валюты, числа те же (прогон)', async () => {
    const a = tpl('biz-warehouse');
    a.costs = { ...(a.costs ?? {}), currency: '$' } as SandboxNet['costs'];
    const f = (n: SandboxNet) => { n.costs = { ...n.costs!, currency: '₾' }; };
    const r = diff(a, f);
    expect(r.empty).toBe(false);
    expect(r.affectedMetrics).toEqual([]);
    expect(r.metricsWhy).toMatch(/^вход движка тот же \(netHash \S+\): числа прогона и прибыль те же; меняется только подпись валюты \(costs\.currency «\$» → «₾»\), числа те же$/);
    expect(r.metricsWhy).not.toMatch(/сдвигается/);
    // a currency appearing for the first time is also just a label
    const none = tpl('biz-warehouse');
    delete (none.costs as { currency?: string } | undefined)?.currency;
    expect(diff(none, f).metricsWhy).toMatch(/меняется только подпись валюты \(costs\.currency «нет» → «₾»\), числа те же$/);
    // run: time and flow are the same; profit per window is the same on every replication
    const b = structuredClone(a); f(b);
    expect((await flowNumbers(b)).nums).toEqual((await flowNumbers(a)).nums);
    const profits = async (n: SandboxNet) => {
      const { doc } = await opsRunScene(exportSandbox(n), 'n.json', { ...RUN, full: true }, { lintGate: true });
      return doc.result!.reps!.map((x) => evaluateRunEconomics(n, x, DEFAULT_ECONOMICS, RUN.warmup).profit);
    };
    expect(await profits(b)).toEqual(await profits(a));
    // currency together with a cost price — profit moves, and the currency is reported
    const both = diff(a, (n) => { f(n); n.costs = { ...n.costs!, perLost: 5 }; });
    expect(both.affectedMetrics).toEqual(['profit']);
    expect(both.metricsWhy).toMatch(/сдвигается только прибыль; меняется подпись валюты \(costs\.currency «\$» → «₾»\)$/);
    // currency together with the time unit — both are reported, profit is the same
    const units = diff(a, (n) => { f(n); n.costs = { ...n.costs!, unitsPerWeek: 24 }; });
    expect(units.affectedMetrics).toEqual([]);
    expect(units.metricsWhy).toMatch(/прибыль те же; правка единицы времени сдвигает .*; меняется подпись валюты \(costs\.currency «\$» → «₾»\)$/);
  }, 240_000);

  it('модель с приходом по записи — плюс appointment', () => {
    const a = tpl('biz-workshop');
    a.source = { ...a.source, appointment: { lateness: { kind: 'empirical', points: [[0, -0.2], [0.5, 0], [1, 0.3]] } } } as SandboxNet['source'];
    const r = diff(a, (n) => { n.stations[0]!.servers += 1; });
    expect(r.affectedMetrics).toEqual([...FLOW, 'appointment']);
  });
});
