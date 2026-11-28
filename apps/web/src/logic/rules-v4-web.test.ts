/**
 * Web layer: the "+people" reaction and the delay of network rules — passing into the engine, validation before the run, the file,
 * editing in the store, run totals and money (added people go into payroll).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { simulate } from '@ops/core';
import {
  SANDBOX_SINK, SANDBOX_SRC, toNetworkCfg, validateSandbox, exportSandbox, importSandbox,
  type SandboxNet, type SandboxRule,
} from './sandbox.js';
import { boostCost, evaluateRunEconomics, DEFAULT_ECONOMICS } from './economics.js';
import { useSandboxStore } from '../sandbox-store.js';

const net = (rules: SandboxRule[], rate?: number): SandboxNet => ({
  source: { lambda: 1, cv: 1 },
  stations: [{ id: 'S', label: 'Осмотр', serviceMean: 1.5, serviceCv: 1, servers: 1, ...(rate !== undefined ? { rate } : {}), out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  rules,
});
const staff = (extra: Partial<SandboxRule> = {}): SandboxRule => ({
  id: 'R1', watch: { kind: 'queue', station: 'S' }, above: 3, below: 0, react: { kind: 'staff', station: 'S', add: 1 }, ...extra,
});
const errs = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);

describe('В4: в движок', () => {
  it('«+люди» и задержка доезжают; без реакции — «придержать вход», как было; без задержки — поля нет', () => {
    expect(toNetworkCfg(net([staff({ delay: 2 })])).rules).toEqual([
      { id: 'R1', when: { kind: 'queue', station: 'S', above: 3, below: 0 }, then: { kind: 'staff', station: 'S', add: 1 }, delay: 2 },
    ]);
    expect(toNetworkCfg(net([{ id: 'R2', watch: { kind: 'wip' }, above: 5 }])).rules).toEqual([
      { id: 'R2', when: { kind: 'wip', above: 5 }, then: { kind: 'hold', source: SANDBOX_SRC } },
    ]);
  });
});

describe('В4: проверка до прогона — словами', () => {
  it('нет шага, шаг пула, добавить не целое ≥ 1, задержка < 0', () => {
    expect(errs(net([staff({ react: { kind: 'staff', station: 'НЕТ', add: 1 } })])).join(' ')).toContain('шага «НЕТ» нет');
    const pooled: SandboxNet = { ...net([staff()]), stations: net([]).stations.map((s) => ({ ...s, staffedBy: 'pool' as const })) };
    expect(errs(pooled).join(' ')).toContain('ведут люди пула');
    expect(errs(net([staff({ react: { kind: 'staff', station: 'S', add: 0 } })])).join(' ')).toContain('целое число ≥ 1');
    expect(errs(net([staff({ react: { kind: 'staff', station: 'S', add: 1.5 } })])).join(' ')).toContain('целое число ≥ 1');
    expect(errs(net([staff({ delay: -1 })])).join(' ')).toContain('задержка реакции — число ≥ 0');
    expect(errs(net([staff({ delay: 2 })]))).toEqual([]);
  });
});

describe('В4: файл', () => {
  it('экспорт → импорт сохраняет реакцию и задержку', () => {
    const back = importSandbox(exportSandbox(net([staff({ delay: 2.5 })]))).net.rules;
    expect(back).toEqual([staff({ delay: 2.5 })]);
  });
  it('битая реакция или задержка — громкий отказ импорта', () => {
    const text = (rule: object): string => JSON.stringify({ kind: 'ops-architect/sandbox-net', version: 1, net: { ...net([]), rules: [rule] } });
    expect(() => importSandbox(text({ id: 'R', watch: { kind: 'wip' }, above: 1, react: { kind: 'boom' } }))).toThrow(/реакция неизвестна/);
    expect(() => importSandbox(text({ id: 'R', watch: { kind: 'wip' }, above: 1, react: { kind: 'staff', station: 'S', add: 'два' } }))).toThrow(/не число/);
    expect(() => importSandbox(text({ id: 'R', watch: { kind: 'wip' }, above: 1, delay: 'долго' }))).toThrow(/задержка реакции не число/);
  });
});

describe('В4: стор', () => {
  beforeEach(() => useSandboxStore.getState().reset());
  it('правка undefined снимает поле: реакция → обратно «придержать вход», задержка → мгновенно', () => {
    useSandboxStore.setState({ net: net([staff({ delay: 2 })]) });
    useSandboxStore.getState().updateRule('R1', { react: undefined, delay: undefined });
    const r = useSandboxStore.getState().net.rules![0]!;
    expect('react' in r).toBe(false);
    expect('delay' in r).toBe(false);
    expect(toNetworkCfg(useSandboxStore.getState().net).rules![0]!.then).toEqual({ kind: 'hold', source: SANDBOX_SRC });
  });

  it('прогон: итоги правила несут «снято до реакции» и «добавлено чел.-времени»', async () => {
    useSandboxStore.setState({ net: net([staff({ delay: 1 }), { id: 'R2', watch: { kind: 'wip' }, above: 50 }]), replications: 2, warmup: 100, horizon: 2100 });
    await useSandboxStore.getState().run();
    const pr = useSandboxStore.getState().result!.perRule;
    const r1 = pr.find((x) => x.id === 'R1')!;
    expect(r1.addedTime).toBeGreaterThan(0);
    expect(r1.cancelled).toBeGreaterThanOrEqual(0);
    const r2 = pr.find((x) => x.id === 'R2')!;
    expect('addedTime' in r2).toBe(false);
    expect('cancelled' in r2).toBe(false);
  }, 60_000);
  // the rules editor is checked in the browser (a static render of zustand sees the store's initial state)
});

describe('🔴 В4: добавленные люди — в деньгах', () => {
  it('цена = добавленное чел.-время × ставка шага (без ставки — цена прибора)', () => {
    for (const rate of [undefined, 7]) {
      const n = net([staff()], rate);
      const r = simulate(toNetworkCfg(n), { seed: 3, warmup: 200, horizon: 5200 });
      const added = r.rules![0]!.addedTime!;
      expect(added).toBeGreaterThan(0);
      expect(boostCost(n, r, 2)).toBeCloseTo(added * (rate ?? 2), 9);
      // and this sits in the economics payroll: the difference from the same network without the price of added people = boostCost
      const withRule = evaluateRunEconomics(n, r, { ...DEFAULT_ECONOMICS, costPerServer: 2 }, 200).serverCost;
      const plain = evaluateRunEconomics({ ...n, rules: [] }, r, { ...DEFAULT_ECONOMICS, costPerServer: 2 }, 200).serverCost;
      expect(withRule - plain).toBeCloseTo(added * (rate ?? 2), 6);
    }
  });
  it('«придержать вход» людей не добавляет — денег 0', () => {
    const n = net([{ id: 'R2', watch: { kind: 'wip' }, above: 3 }]);
    const r = simulate(toNetworkCfg(n), { seed: 3, warmup: 200, horizon: 5200 });
    expect(boostCost(n, r, 2)).toBe(0);
  });
});

describe('ревью 6aef862 (M1): удаление шага убирает и правило «+люди» на него', () => {
  it('правило следит за A, добавляет людей на S; S удалён — правило ушло, сеть валидна', async () => {
    const { removeStation } = await import('./sandbox.js');
    const n: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'A', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S', prob: 1 }] },
        { id: 'S', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      rules: [{ id: 'R', watch: { kind: 'queue', station: 'A' }, above: 3, react: { kind: 'staff', station: 'S', add: 1 } },
        { id: 'K', watch: { kind: 'queue', station: 'A' }, above: 3, react: { kind: 'staff', station: 'A', add: 1 } }],
    };
    const after = removeStation(n, 'S');
    expect(after.rules?.map((r) => r.id)).toEqual(['K']);
    expect(errs(after)).toEqual([]);
  });
});

describe('ревью 6aef862 (M1): снятие параллельных копий убирает «+люди» на исчезнувшую копию', () => {
  it('правило добавляло людей на копию — после снятия копий правила нет, сеть валидна', async () => {
    const { makeParallel, unmakeParallel } = await import('./sandbox.js');
    const base: SandboxNet = { source: { lambda: 0.5, cv: 1 }, stations: [{ id: 'S', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const par = makeParallel(base, 'S', 2);
    const copy = par.stations.find((s) => s.id !== 'S' && s.id.startsWith('S'))!.id;
    const withRule: SandboxNet = { ...par, rules: [{ id: 'R', watch: { kind: 'wip' }, above: 3, react: { kind: 'staff', station: copy, add: 1 } }] };
    expect(errs(withRule)).toEqual([]);
    const back = unmakeParallel(withRule);
    expect(back.stations.some((s) => s.id === copy)).toBe(false);
    expect(back.rules ?? []).toEqual([]);
    expect(errs(back)).toEqual([]);
  });
});
