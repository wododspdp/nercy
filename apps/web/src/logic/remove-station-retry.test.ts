/** Removing a station carries retries over; shows what is carried over and what is lost; a conflict is loud, with a choice. */
import { describe, it, expect } from 'vitest';
import {
  SANDBOX_SINK, removeStation, removeStationPlan, removeStationRetryBlock, validateSandbox,
  makeParallel, makeParallelBlockReason, addStation, addStationRetryNote,
  type SandboxNet, type SandboxRetry,
} from './sandbox.js';
import { confirmRemove, removePlanText } from '../components/sandbox-tools.js';
import { useSandboxStore } from '../sandbox-store.js';

const R3: SandboxRetry = { maxAttempts: 3, backoff: { kind: 'const', delay: 2 } };
const R5: SandboxRetry = { maxAttempts: 5 };

/** S1 → S2 → S3 → SINK; retries by parameters */
function chain(inRetry?: SandboxRetry, outRetry?: SandboxRetry, selfRetry?: SandboxRetry): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1, route: 'S1' },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1, ...(inRetry ? { retry: inRetry } : {}) }] },
      {
        id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1,
        out: [
          { to: 'S3', prob: selfRetry ? 0.9 : 1, ...(outRetry ? { retry: outRetry } : {}) },
          ...(selfRetry ? [{ to: 'S2', prob: 0.1, retry: selfRetry }] : []),
        ],
      },
      { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
}
const edge = (n: SandboxNet, from: string, to: string) => n.stations.find((s) => s.id === from)!.out.find((e) => e.to === to);

describe('У3: удаление станции и повторы', () => {
  it('повторы выхода удаляемой станции переносятся на склеенный путь (раньше терялись молча)', () => {
    const net = chain(undefined, R3);
    expect(removeStationPlan(net, 'S2')).toEqual({ carried: ['S1→S3: 3 попыт., пауза 2 (выход S2→S3)'], lost: [], conflicts: [] });
    const next = removeStation(net, 'S2');
    expect(edge(next, 'S1', 'S3')!.retry).toEqual(R3);
    expect(validateSandbox(next).filter((i) => i.severity === 'error')).toEqual([]);
    // a copy, not a shared object
    edge(next, 'S1', 'S3')!.retry!.maxAttempts = 9;
    expect(edge(net, 'S2', 'S3')!.retry!.maxAttempts).toBe(3);
  });

  it('повторы входа — как раньше; одинаковые у входа и выхода — не конфликт', () => {
    expect(edge(removeStation(chain(R5), 'S2'), 'S1', 'S3')!.retry).toEqual(R5);
    const same = chain(R3, { ...R3, backoff: { kind: 'const', delay: 2 } });
    expect(removeStationPlan(same, 'S2').conflicts).toEqual([]);
    expect(edge(removeStation(same, 'S2'), 'S1', 'S3')!.retry).toEqual(R3);
  });

  it('разные повторы входа и выхода — без выбора удаление громко остановлено; выбор решает', () => {
    const net = chain(R5, R3);
    expect(removeStationPlan(net, 'S2').conflicts).toEqual([{ from: 'S1', to: 'S3', incoming: '5 попыт.', outgoing: '3 попыт., пауза 2' }]);
    expect(removeStationRetryBlock(net, 'S2')).toMatch(/разные политики повторов/);
    expect(removeStation(net, 'S2')).toBe(net);
    expect(edge(removeStation(net, 'S2', 'incoming'), 'S1', 'S3')!.retry).toEqual(R5);
    expect(edge(removeStation(net, 'S2', 'outgoing'), 'S1', 'S3')!.retry).toEqual(R3);
    // the store: without a choice — a message, the network is unchanged
    useSandboxStore.getState().reset();
    useSandboxStore.setState({ net });
    useSandboxStore.getState().removeStation('S2');
    expect(useSandboxStore.getState().net.stations.map((s) => s.id)).toEqual(['S1', 'S2', 'S3']);
    expect(useSandboxStore.getState().message).toMatch(/разные политики повторов/);
    useSandboxStore.getState().removeStation('S2', 'outgoing');
    expect(useSandboxStore.getState().net.stations.map((s) => s.id)).toEqual(['S1', 'S3']);
  });

  it('теряется и это названо: повторы петли удаляемой станции', () => {
    const plan = removeStationPlan(chain(undefined, undefined, R5), 'S2');
    expect(plan.lost).toEqual(['S2→S2: 5 попыт. (петля удаляемой станции)']);
  });

  it('теряется и это названо: путь, которым никто не идёт (классы не пересекаются)', () => {
    const net = chain(R5);
    net.stations[0]!.out[0]!.classes = ['срочные'];
    net.stations[1]!.out[0]!.classes = ['обычные'];
    net.stations[1]!.out.push({ to: SANDBOX_SINK, prob: 0, classes: ['срочные'] });
    expect(removeStationPlan(net, 'S2').lost).toEqual(['S1→S3: 5 попыт. (вход S1→S2; путём никто не идёт)']);
  });

  it('кнопка: показывает план; без повторов — сразу; конфликт — выбор входа, выхода или отказ', () => {
    const calls: Array<[string, string | undefined]> = [];
    const rm = (id: string, c?: 'incoming' | 'outgoing') => { calls.push([id, c]); };
    confirmRemove(chain(), 'S2', rm, () => { throw new Error('не должен спрашивать'); });
    const asked: string[] = [];
    confirmRemove(chain(undefined, R3), 'S2', rm, (t) => { asked.push(t); return true; });
    expect(asked[0]).toMatch(/Переносятся повторы:\n• S1→S3: 3 попыт/);
    confirmRemove(chain(R5, R3), 'S2', rm, () => true);
    let n = 0;
    confirmRemove(chain(R5, R3), 'S2', rm, () => (n++ === 1));
    confirmRemove(chain(R5, R3), 'S2', rm, () => false);
    expect(calls).toEqual([['S2', undefined], ['S2', undefined], ['S2', 'incoming'], ['S2', 'outgoing']]);
    expect(removePlanText('S2', removeStationPlan(chain(R5, R3), 'S2'))).toMatch(/КОНФЛИКТ/);
  });
});

describe('У4: «параллельно + сборка» на станции с повторами выхода — заблокировано заранее', () => {
  it('причина названа, правка не делается; без повторов и с повтором только на петле — можно', () => {
    const net = chain(undefined, R3);
    expect(makeParallelBlockReason(net, 'S2')).toMatch(/повторы на выходе барьера запрещены/);
    expect(makeParallel(net, 'S2', 2)).toBe(net);
    expect(makeParallelBlockReason(chain(), 'S2')).toBeNull();
    expect(makeParallel(chain(), 'S2', 2)).not.toBe(chain());
    useSandboxStore.getState().reset();
    useSandboxStore.setState({ net });
    useSandboxStore.getState().makeParallel('S2', 2);
    expect(useSandboxStore.getState().message).toMatch(/повторы/);
    expect(useSandboxStore.getState().net.stations.length).toBe(3);
  });
});

describe('У5: «+ станция после S2» — повторы остаются на S2 → новая (попытку делает S2)', () => {
  it('одна политика — на ребре after→новая, у новой снята; петля after не трогается', () => {
    const next = addStation(chain(undefined, R3), 'S2');
    const nova = next.stations.find((s) => !['S1', 'S2', 'S3'].includes(s.id))!;
    expect(edge(next, 'S2', nova.id)!.retry).toEqual(R3);
    expect(edge(next, nova.id, 'S3')!.retry).toBeUndefined();
    expect(addStationRetryNote(chain(undefined, R3), 'S2')).toBeNull();
  });

  it('разные политики на выходах — остаются у новой, это названо', () => {
    const net = chain(undefined, R3);
    net.stations[1]!.out = [{ to: 'S3', prob: 0.5, retry: R3 }, { to: SANDBOX_SINK, prob: 0.5, retry: R5 }];
    expect(addStationRetryNote(net, 'S2')).toMatch(/разные политики повторов/);
    const next = addStation(net, 'S2');
    const nova = next.stations.find((s) => !['S1', 'S2', 'S3'].includes(s.id))!;
    expect(edge(next, 'S2', nova.id)!.retry).toBeUndefined();
    expect(edge(next, nova.id, 'S3')!.retry).toEqual(R3);
    expect(edge(next, nova.id, SANDBOX_SINK)!.retry).toEqual(R5);
  });
});

describe('ревью пачки У: повторы не теряются и не расширяются молча', () => {
  it('У4: петля на себя с повторами тоже блокирует «параллельно+сборка»', () => {
    const net = chain(undefined, undefined, R5);
    expect(makeParallelBlockReason(net, 'S2')).toMatch(/S2→S2/);
    expect(makeParallel(net, 'S2', 2)).toBe(net);
  });

  it('У3: источник входит в удаляемую — повторы её выхода названы потерянными', () => {
    const net = chain(undefined, R3);
    net.source.route = 'S2';
    net.stations[0]!.out = [{ to: 'S3', prob: 1 }];
    expect(removeStationPlan(net, 'S2').lost).toEqual(['источник→S3: 3 попыт., пауза 2 (выход S2→S3; у источника повторов нет)']);
  });

  it('У3: дорога входит в удаляемую — повторы её выхода названы потерянными', () => {
    const net = chain(undefined, R3);
    net.stations[0]!.out = [{ to: 'T', prob: 1 }];
    net.transits = [{ id: 'T', meanTime: 1, cv: 0, out: [{ to: 'S2', prob: 1 }] } as never];
    expect(removeStationPlan(net, 'S2').lost).toEqual(['T→S3: 3 попыт., пауза 2 (выход S2→S3; у дороги повторов нет)']);
  });

  it('У5: повторы не у всех выходов — не переносятся на after→новая (иначе чужой поток получил бы повторы)', () => {
    const net = chain();
    net.stations[1]!.out = [{ to: 'S3', prob: 0.5, retry: R3 }, { to: SANDBOX_SINK, prob: 0.5 }];
    expect(addStationRetryNote(net, 'S2')).toMatch(/повторы не у всех/);
    const next = addStation(net, 'S2');
    const nova = next.stations.find((s) => !['S1', 'S2', 'S3'].includes(s.id))!;
    expect(edge(next, 'S2', nova.id)!.retry).toBeUndefined();
    expect(edge(next, nova.id, 'S3')!.retry).toEqual(R3);
    expect(edge(next, nova.id, SANDBOX_SINK)!.retry).toBeUndefined();
  });
});
