/** Layers on top of variables: "renaming does not break a layer", "Money is red for the top 20 %". */
import { describe, it, expect } from 'vitest';
import { layerKey, type LayerInput, type StationMetrics } from './types.js';
import { DEFAULT_LAYERS_CONFIG } from './config.js';
import { financeZone, financeFieldsFor, financeSummary } from './finance.js';
import { DEFAULT_ECONOMICS } from '../economics.js';
import { SANDBOX_SINK, type SandboxNet } from '../sandbox.js';
import { buildModel, computeAll, encodeInput } from '../vars/engine.js';
import { inputsOf } from '../vars/engine.js';
import type { VarDef, InputRecord } from '../vars/types.js';
import { financeFromVars } from './var-bind.js';

const N = 10;
const net: SandboxNet = {
  source: { lambda: 0.5, cv: 1 },
  stations: Array.from({ length: N }, (_, i) => ({
    id: `S${i + 1}`, serviceMean: 1, serviceCv: 1, servers: 1,
    out: [{ to: i + 1 < N ? `S${i + 2}` : SANDBOX_SINK, prob: 1 }],
  })),
};
const st = (id: string, lq: number): StationMetrics => ({ id, rho: 0.5, lq, wq: 0, served: 100 });
const v = (d: Partial<VarDef> & Pick<VarDef, 'id' | 'unit' | 'scope' | 'kind'>): VarDef => ({ name: d.id, meaning: '', ...d });
const num = (x: number): string => encodeInput({ value: { kind: 'number', value: x }, sources: [] } as InputRecord);

/** The cost of delay on node Si = i (money/h) — set by a VARIABLE; the queue is the same everywhere. */
function inputWith(defs: VarDef[]): LayerInput {
  const values: Record<string, Record<string, string>> = {};
  for (let i = 1; i <= N; i++) values[layerKey('sys', 'vars', `S${i}`)] = { delay: num(i) };
  const model = buildModel(defs, net);
  const vals = computeAll(model, inputsOf(values, 'sys'));
  const b = financeFromVars(defs, model, vals);
  return {
    systemId: 'sys', net,
    stations: net.stations.map((s) => st(s.id, 2)),
    bottleneckId: null, window: 100, economics: DEFAULT_ECONOMICS,
    values, config: DEFAULT_LAYERS_CONFIG,
    bound: { finance: b.fields, errors: b.errors },
  };
}

const DELAY = v({ id: 'delay', name: 'Цена часа ожидания', unit: 'деньги/ч', scope: 'node', kind: 'input', bind: 'finance.delayCostRate' });

describe('Ф10: слой «Финансы» читает переменные', () => {
  it('DoD: красная зона Денег = верхние 20 % (по цене задержки из переменной)', () => {
    const inp = inputWith([DELAY]);
    expect(financeFieldsFor(inp, 'S7').delayCostRate).toBe(7);
    const red = net.stations.map((s) => s.id).filter((id) => financeZone(inp, id) === 'red');
    expect(red).toEqual(['S9', 'S10']); // 20 % of 10 nodes — the two most expensive
  });

  it('DoD: переименование переменной не ломает слой (привязка по id)', () => {
    const before = inputWith([DELAY]);
    const after = inputWith([{ ...DELAY, name: 'Стоимость простоя очереди' }]);
    const zones = (x: LayerInput) => net.stations.map((s) => financeZone(x, s.id));
    expect(zones(after)).toEqual(zones(before));
    expect(financeFieldsFor(after, 'S3').delayCostRate).toBe(3);
  });

  it('привязка по id: другая переменная с ТЕМ ЖЕ именем, но без привязки, в поле не попадает', () => {
    const twin = v({ id: 'other', name: DELAY.name, unit: 'деньги/ч', scope: 'node', kind: 'formula', expr: 'delay * 100' });
    const inp = inputWith([DELAY, twin]);
    expect(financeFieldsFor(inp, 'S2').delayCostRate).toBe(2);
  });

  it('переменная главнее поля слоя; поле слоя — главнее умолчания экономики', () => {
    const inp = inputWith([DELAY]);
    inp.values[layerKey('sys', 'finance', 'S3')] = { delayCostRate: 100, unitCost: 5 };
    expect(financeFieldsFor(inp, 'S3').delayCostRate).toBe(3);
    expect(financeFieldsFor(inp, 'S3').unitCost).toBe(5);
    expect(financeFieldsFor(inp, 'S4').inherited.unitCost).toBe(true);
  });

  it('не та размерность, два на одно поле, не узел — громко в сводке, поле не подменено', () => {
    const wrong = inputWith([{ ...DELAY, unit: 'деньги' }]);
    expect(financeFieldsFor(wrong, 'S3').delayCostRate).toBe(DEFAULT_ECONOMICS.costOfDelayPerUnitTime);
    expect(financeSummary(wrong).find((f) => f.label.includes('Привязка'))!.value).toMatch(/деньги\/ч/);
    const twice = inputWith([DELAY, { ...DELAY, id: 'delay2' }]);
    expect(twice.bound!.errors[0]).toMatch(/нескольким переменным/);
    expect(financeFieldsFor(twice, 'S3').delayCostRate).toBe(DEFAULT_ECONOMICS.costOfDelayPerUnitTime);
    const sys = inputWith([{ ...DELAY, scope: 'system' }]);
    expect(sys.bound!.errors[0]).toMatch(/области «узел»/);
  });
});

describe('ревью Ф10: время модели, ошибки формулы, порядок проверок', () => {
  it('время модели «мин»: 60 деньги/ч → 1 за минуту модели; не время — громко', () => {
    const inp = inputWith([DELAY]);
    const model = buildModel([DELAY], net);
    const vals = computeAll(model, inputsOf(inp.values as Record<string, Record<string, string>>, 'sys'));
    expect(financeFromVars([DELAY], model, vals, 'мин').fields['S6']!.delayCostRate).toBeCloseTo(6 / 60, 12);
    expect(financeFromVars([DELAY], model, vals, 'шт').errors[0]).toMatch(/не единица времени/);
  });

  it('формула с ошибкой на узлах — названа, поле слоя на них', () => {
    const bad = v({ id: 'unit', name: 'Цена визита', unit: 'деньги', scope: 'node', kind: 'formula', expr: 'delay', bind: 'finance.unitCost' });
    const plainDelay = { ...DELAY, bind: undefined };
    const inp = inputWith([plainDelay, bad]);
    expect(inp.bound!.errors.some((e) => e.includes('«Цена визита»: не посчиталась'))).toBe(true);
  });

  it('неверная вторая привязка не отменяет верную первую', () => {
    const wrong = { ...DELAY, id: 'delay2', unit: 'деньги' };
    const inp = inputWith([DELAY, wrong]);
    expect(financeFieldsFor(inp, 'S3').delayCostRate).toBe(3);
  });
});
