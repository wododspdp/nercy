/**
 * Locks for task bounds under the full merge of the Trainer and the Builder.
 *
 * The risk of "a full merge without restrictions": if
 * the network can be extended, "fit the budget for the given network" stops being
 * a constraint, and the mastery ladder would count as passed tasks solved
 * by sidestepping the condition. Freedom is kept full — so the protection moves to
 * ACCOUNTING: leaving the bounds must be counted, distinguished by class, and
 * must block the transfer back where the task is already a different one.
 */
import { describe, it, expect } from 'vitest';
import { checkTaskBounds, taskSpend, breachSeverity, configFromNet, describeBreaches } from './task-bounds.js';
import { taskToSandboxNet, type SandboxNet } from './sandbox.js';
import type { Task, Config } from '@ops/tasks';

const EMPTY: Config = { servers: {}, buffer: {} };

/** A task with two stations: servers are decided on both, the buffer only on S2. */
const TASK = {
  id: 'bounds-fixture',
  tier: 1,
  title: 'фикстура границ',
  domain: 'support',
  narrative: 'две станции подряд',
  source: { route: 'S1' },
  stations: [
    {
      id: 'S1', serviceMean: 2, serviceCv: 1,
      servers: { min: 1, max: 4, costPerServer: 100 },
      out: [{ to: 'S2', prob: 1 }],
    },
    {
      id: 'S2', serviceMean: 1, serviceCv: 1,
      servers: { min: 1, max: 3, costPerServer: 50 },
      buffer: { min: 0, max: 10, costPerUnit: 5 },
      out: [{ to: 'SINK', prob: 1 }],
    },
  ],
  demand: { lambda: 0.4, cv: 1 },
  slo: { p95LeadTime: 20, passRate: 0.9 },
  budget: 500,
  hidden: { seeds: 100, lambdaJitter: 0.1 },
  principleTags: ['queueing'],
  frontier: [],
  solutionExists: true,
  mode: 'design',
} as unknown as Task;

const CONFIG: Config = { servers: { S1: 2, S2: 2 }, buffer: { S2: 4 } };

function loaded(): SandboxNet {
  return taskToSandboxNet(TASK, CONFIG);
}

function withStation(net: SandboxNet, id: string, patch: Partial<SandboxNet['stations'][number]>): SandboxNet {
  return { ...net, stations: net.stations.map((s) => (s.id === id ? { ...s, ...patch } : s)) };
}

describe('загруженная задача сама по себе в границах', () => {
  it('перенос задача → сеть → проверка не порождает нарушений', () => {
    const r = checkTaskBounds(TASK, loaded(), CONFIG);
    expect(r.breaches).toEqual([]);
    expect(r.withinTask).toBe(true);
    expect(r.summary).toBe('Решение получено в условиях задачи.');
  });

  it('стоимость считается по прайсу задачи, а не по числу узлов', () => {
    // S1: 2 servers × 100 = 200; S2: 2 × 50 = 100; buffer 4 × 5 = 20 → 320
    expect(taskSpend(TASK, loaded())).toBeCloseTo(320, 9);
  });
});

describe('класс отклонения различается', () => {
  it('перебор приборов — это «дорого/вне диапазона», задача та же', () => {
    const net = withStation(loaded(), 'S1', { servers: 9 });
    const r = checkTaskBounds(TASK, net, CONFIG);
    expect(r.breaches.some((b) => b.kind === 'servers-out-of-range')).toBe(true);
    expect(breachSeverity(r.breaches)).toBe('over-budget');
  });

  it('изменённое время обслуживания — ПОДМЕНА УСЛОВИЯ, а не дорогое решение', () => {
    const net = withStation(loaded(), 'S1', { serviceMean: 0.5 });
    const r = checkTaskBounds(TASK, net, CONFIG);
    expect(r.breaches).toContainEqual({ kind: 'service-changed', station: 'S1', from: 2, to: 0.5 });
    expect(breachSeverity(r.breaches)).toBe('changed-problem');
  });

  it('изменённая интенсивность потока — тоже подмена условия', () => {
    const net = loaded();
    const r = checkTaskBounds(TASK, { ...net, source: { ...net.source, lambda: 0.1 } }, CONFIG);
    expect(r.breaches).toContainEqual({ kind: 'source-changed', from: 0.4, to: 0.1 });
    expect(breachSeverity(r.breaches)).toBe('changed-problem');
  });

  it('дорисованная станция — подмена условия (ровно тот обход, которого боялись)', () => {
    const net = loaded();
    const extra = { ...net.stations[0]!, id: 'S9' };
    const r = checkTaskBounds(TASK, { ...net, stations: [...net.stations, extra] }, CONFIG);
    expect(r.breaches).toContainEqual({ kind: 'topology-added', detail: 'S9' });
    expect(breachSeverity(r.breaches)).toBe('changed-problem');
  });

  it('убранная станция считается отдельно от добавленной', () => {
    const net = loaded();
    const r = checkTaskBounds(TASK, { ...net, stations: [net.stations[0]!] }, CONFIG);
    expect(r.breaches).toContainEqual({ kind: 'topology-removed', detail: 'S2' });
  });
});

describe('замки на дыры, найденные ревью (мутации выживали)', () => {
  it('УДАЛЁННАЯ станция задачи — подмена условия, а не «дороже»', () => {
    // the mutation "remove topology-removed from breachSeverity" used to survive:
    // a solution with a station thrown out would become transferable to the journal
    const net = loaded();
    const cut: SandboxNet = { ...net, stations: [net.stations[0]!] };
    expect(breachSeverity(checkTaskBounds(TASK, cut, CONFIG).breaches)).toBe('changed-problem');
    expect(configFromNet(TASK, cut)).toBeNull();
  });

  it('приборов МЕНЬШЕ минимума — тоже вне диапазона (не только «больше максимума»)', () => {
    // the mutation "remove st.servers < min" used to survive
    const net = withStation(loaded(), 'S1', { servers: 0 });
    const r = checkTaskBounds(TASK, net, CONFIG);
    expect(r.breaches).toContainEqual({ kind: 'servers-out-of-range', station: 'S1', value: 0, min: 1, max: 4 });
  });

  it('буфер вне диапазона порождает нарушение — обе границы', () => {
    // the buffer-out-of-range branch was not produced by ANY test: both halves
    // of the check could be removed with impunity, and the text in describeBreaches was dead
    const over = withStation(loaded(), 'S2', { inputCap: 99 });
    const rOver = checkTaskBounds(TASK, over, CONFIG);
    expect(rOver.breaches).toContainEqual({ kind: 'buffer-out-of-range', station: 'S2', value: 99, min: 0, max: 10 });
    expect(rOver.summary).toMatch(/буфер на «S2»: 99 вне диапазона 0…10/);

    // and the lower bound: the task allows from 0, set −1
    const under = withStation(loaded(), 'S2', { inputCap: -1 });
    expect(checkTaskBounds(TASK, under, CONFIG).breaches
      .some((b) => b.kind === 'buffer-out-of-range')).toBe(true);
  });
});

describe('сообщается ВСЁ, а не первое', () => {
  it('дорисовал станцию и вышел за бюджет — обе причины, иначе игрок решит, что починил', () => {
    const net = withStation(loaded(), 'S1', { servers: 4 }); // 400 + 100 + 20 = 520 > 500
    const extra = { ...net.stations[0]!, id: 'S9' };
    const r = checkTaskBounds(TASK, { ...net, stations: [...net.stations, extra] }, CONFIG);
    const kinds = r.breaches.map((b) => b.kind).sort();
    expect(kinds).toContain('over-budget');
    expect(kinds).toContain('topology-added');
    expect(r.summary).toMatch(/добавлена станция «S9»/);
    expect(r.summary).toMatch(/бюджет превышен: 520 против 500/);
  });

  it('текст называет ЧИСЛА, а не «есть нарушения»', () => {
    const s = describeBreaches([
      { kind: 'servers-out-of-range', station: 'S2', value: 7, min: 1, max: 3 },
      { kind: 'over-budget', spent: 640, budget: 500 },
    ]);
    expect(s).toMatch(/приборов на «S2»: 7 вне диапазона 1…3/);
    expect(s).toMatch(/640 против 500/);
  });
});

describe('граница бюджета', () => {
  it('ровно в бюджет — не нарушение, на копейку выше — нарушение', () => {
    // S1=4 (400) + S2=1 (50) + buffer 10 (50) = 500 — exactly the budget
    let net = withStation(loaded(), 'S1', { servers: 4 });
    net = withStation(net, 'S2', { servers: 1, inputCap: 10 });
    expect(taskSpend(TASK, net)).toBeCloseTo(500, 9);
    expect(checkTaskBounds(TASK, net, CONFIG).breaches.some((b) => b.kind === 'over-budget')).toBe(false);

    const over = withStation(net, 'S2', { servers: 2, inputCap: 10 });
    expect(checkTaskBounds(TASK, over, CONFIG).breaches.some((b) => b.kind === 'over-budget')).toBe(true);
  });
});

describe('обратный перенос в задачу', () => {
  it('снимает приборы и буфер обратно в Config — цикл замыкается без потери решения', () => {
    let net = withStation(loaded(), 'S1', { servers: 3 });
    net = withStation(net, 'S2', { servers: 1, inputCap: 7 });
    expect(configFromNet(TASK, net)).toEqual({ servers: { S1: 3, S2: 1 }, buffer: { S2: 7 } });
  });

  it('перенос ЗАПРЕЩЁН, когда задача подменена — иначе журнал зачтёт обход условия', () => {
    const net = loaded();
    const extra = { ...net.stations[0]!, id: 'S9' };
    expect(configFromNet(TASK, { ...net, stations: [...net.stations, extra] })).toBeNull();
    expect(configFromNet(TASK, withStation(net, 'S1', { serviceMean: 0.5 }))).toBeNull();
    expect(configFromNet(TASK, { ...net, source: { ...net.source, lambda: 0.9 } })).toBeNull();
  });

  it('перерасход бюджета переносу НЕ мешает: задача та же, решение просто дорогое', () => {
    // this is not leniency: the submission computes the cost itself and fails on budget —
    // blocking the transfer would hide the failure instead of showing it
    const net = withStation(loaded(), 'S1', { servers: 4 });
    const cfg = configFromNet(TASK, withStation(net, 'S2', { servers: 3, inputCap: 10 }));
    expect(cfg).not.toBeNull();
    expect(cfg!.servers['S1']).toBe(4);
  });

  it('не выдумывает ключи для станций, у которых задача решения не спрашивала', () => {
    // the buffer is decided only on S2 — S1 must not get into the transfer
    const cfg = configFromNet(TASK, withStation(loaded(), 'S2', { inputCap: 7 }));
    expect(cfg).not.toBeNull();
    expect(Object.keys(cfg!.buffer)).toEqual(['S2']);
  });

  it('🔴 буфер на станции, где задача его не решает, — подмена условия, а не молчаливый пропуск (ревью 17.09)', () => {
    // previously the transfer went through while the submission assumed an infinite queue where the diagram has a finite one
    const net = withStation(loaded(), 'S1', { inputCap: 5 });
    expect(configFromNet(TASK, net)).toBeNull();
    expect(checkTaskBounds(TASK, net, CONFIG).breaches).toContainEqual({ kind: 'buffer-added', station: 'S1' });
  });

  it('перенос обратим: config → сеть → config даёт то же решение', () => {
    const net = taskToSandboxNet(TASK, CONFIG);
    expect(configFromNet(TASK, net)).toEqual(CONFIG);
  });
});

describe('пустой config не подменяет проверку', () => {
  it('checkTaskBounds судит по СЕТИ, а не по переданному config', () => {
    // if the check looked into config, with an empty one it would "find no" breaches
    const net = withStation(loaded(), 'S1', { servers: 9 });
    expect(checkTaskBounds(TASK, net, EMPTY).withinTask).toBe(false);
  });
});

import { canvasTaskDiff } from './task-bounds.js';

describe('🔴 схема ↔ сдаваемое решение (проверка 17.09)', () => {
  it('только что загруженная схема совпадает с решением задачи', () => {
    expect(canvasTaskDiff(TASK, loaded(), CONFIG)).toEqual({ kind: 'same' });
  });

  it('приборы на холсте изменены, а в задачу не перенесены → расхождение названо', () => {
    const net = withStation(loaded(), 'S2', { servers: 1 });
    expect(canvasTaskDiff(TASK, net, CONFIG)).toEqual({ kind: 'differs', diffs: ['приборы S2: на схеме 1, сдаётся 2'] });
  });

  it('буфер на холсте изменён → расхождение названо', () => {
    const net = withStation(loaded(), 'S2', { inputCap: 1 });
    expect(canvasTaskDiff(TASK, net, CONFIG)).toEqual({ kind: 'differs', diffs: ['буфер S2: на схеме 1, сдаётся 4'] });
  });

  it('сравнение с тем, что получит раннер: отсутствующий ключ = минимум', () => {
    const net = withStation(withStation(loaded(), 'S1', { servers: 1 }), 'S2', { servers: 1, inputCap: 0 });
    expect(canvasTaskDiff(TASK, net, EMPTY)).toEqual({ kind: 'same' });
  });

  it('постановка изменена на холсте → не «расхождение решения», а другая задача', () => {
    const net = withStation(loaded(), 'S1', { serviceMean: 1 });
    expect(canvasTaskDiff(TASK, net, CONFIG)).toEqual({ kind: 'changed-problem' });
  });
});

import { CURATED } from '@ops/tasks';

describe('🔴 сверка видит условие целиком (ревью 17.09)', () => {
  it('ложных нарушений нет: любая задача банка, только что перенесённая в конструктор, в границах', () => {
    for (const t of CURATED) {
      const cfg: Config = {
        servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])),
        buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
      };
      const r = checkTaskBounds(t, taskToSandboxNet(t, cfg), cfg);
      expect(r.breaches, t.id).toEqual([]);
    }
  });

  it('стёртый буфер (∞) — выход за диапазон, схема ≠ сдача', () => {
    const net = withStation(loaded(), 'S2', { inputCap: undefined });
    expect(checkTaskBounds(TASK, net, CONFIG).breaches).toContainEqual(
      { kind: 'buffer-out-of-range', station: 'S2', value: Infinity, min: 0, max: 10 });
    expect(canvasTaskDiff(TASK, net, CONFIG).kind).not.toBe('same');
  });

  it('изменённый разброс обслуживания — другая задача', () => {
    const net = withStation(loaded(), 'S2', { serviceCv: 3 });
    expect(canvasTaskDiff(TASK, net, CONFIG)).toEqual({ kind: 'changed-problem' });
  });

  it('изменённый разброс прихода — другая задача', () => {
    const net = { ...loaded(), source: { ...loaded().source, cv: 4 } };
    expect(canvasTaskDiff(TASK, net, CONFIG)).toEqual({ kind: 'changed-problem' });
  });

  it('изменённые доли сплита — другая задача (t1-split-operators 60/40 → 95/5)', () => {
    const t = CURATED.find((x) => x.id === 't1-split-operators')!;
    const cfg: Config = { servers: { DISP: 1, A: 1, B: 1 }, buffer: {} };
    const base = taskToSandboxNet(t, cfg);
    expect(canvasTaskDiff(t, base, cfg)).toEqual({ kind: 'same' });
    const net = { ...base, stations: base.stations.map((s) => (s.id === 'DISP'
      ? { ...s, out: s.out.map((e) => ({ ...e, prob: e.to === 'A' ? 0.95 : 0.05 })) } : s)) };
    expect(canvasTaskDiff(t, net, cfg)).toEqual({ kind: 'changed-problem' });
  });

  it('изменённое число попыток повтора — другая задача', () => {
    const t = CURATED.find((x) => x.stations.some((s) => s.out.some((e) => e.retry)))!;
    const cfg: Config = { servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])), buffer: {} };
    const base = taskToSandboxNet(t, cfg);
    const net = { ...base, stations: base.stations.map((s) => ({
      ...s, out: s.out.map((e) => (e.retry ? { ...e, retry: { ...e.retry, maxAttempts: e.retry.maxAttempts + 5 } } : e)) })) };
    expect(canvasTaskDiff(t, net, cfg)).toEqual({ kind: 'changed-problem' });
  });
});
