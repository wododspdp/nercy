/** Levels — the expanded map gives the same run as the flat hand-made one. */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { SANDBOX_SINK, toNetworkCfg, validateSandbox, type SandboxNet } from './sandbox.js';
import { flattenLevels, LEVEL_OUT, APQC_ATTRIBUTION, type LeveledNet } from './levels.js';

const st = (id: string, mean: number, out: Array<{ to: string; prob: number }>, servers = 1) =>
  ({ id, serviceMean: mean, serviceCv: 1, servers, out });

/** Intake → [Processing = check → (assembly | rework→assembly)] → Handover */
const leveled: LeveledNet = {
  source: { lambda: 0.5, cv: 1, route: 'Приём' },
  stations: [
    st('Приём', 0.5, [{ to: 'Обработка', prob: 1 }]),
    st('Обработка', 1, [{ to: 'Выдача', prob: 0.9 }, { to: SANDBOX_SINK, prob: 0.1 }]),
    st('Выдача', 0.4, [{ to: SANDBOX_SINK, prob: 1 }]),
  ],
  subnets: {
    Обработка: {
      entry: 'проверка',
      pcf: { code: '4.3', name: 'Выполнить заказ' },
      stations: [
        st('проверка', 0.3, [{ to: 'сборка', prob: 0.7 }, { to: 'доработка', prob: 0.3 }]),
        st('доработка', 0.8, [{ to: 'сборка', prob: 1 }]),
        st('сборка', 0.6, [{ to: LEVEL_OUT, prob: 1 }], 2),
      ],
      subnets: {
        // one level down: assembly = picking → packing
        сборка: {
          entry: 'комплектация',
          stations: [
            st('комплектация', 0.3, [{ to: 'упаковка', prob: 1 }]),
            st('упаковка', 0.25, [{ to: LEVEL_OUT, prob: 1 }]),
          ],
        },
      },
    },
  },
};

/** The same by hand, flat. */
const flatByHand: SandboxNet = {
  source: { lambda: 0.5, cv: 1, route: 'Приём' },
  stations: [
    st('Приём', 0.5, [{ to: 'Обработка/проверка', prob: 1 }]),
    st('Обработка/проверка', 0.3, [{ to: 'Обработка/сборка/комплектация', prob: 0.7 }, { to: 'Обработка/доработка', prob: 0.3 }]),
    st('Обработка/доработка', 0.8, [{ to: 'Обработка/сборка/комплектация', prob: 1 }]),
    st('Обработка/сборка/комплектация', 0.3, [{ to: 'Обработка/сборка/упаковка', prob: 1 }]),
    st('Обработка/сборка/упаковка', 0.25, [{ to: 'Выдача', prob: 0.9 }, { to: SANDBOX_SINK, prob: 0.1 }]),
    st('Выдача', 0.4, [{ to: SANDBOX_SINK, prob: 1 }]),
  ],
};

describe('Ф6: уровни', () => {
  it('развёрнутая двухуровневая карта = плоская ручная: граф и прогон DES бит-в-бит', () => {
    const flat = flattenLevels(leveled);
    const norm = (n: SandboxNet) => n.stations.map((s) => ({ id: s.id, m: s.serviceMean, out: s.out.map((e) => [e.to, e.prob]) }));
    // the assembly on 2 servers is expanded into its own steps (the steps have their own servers — as in the hand-made one)
    expect(norm(flat)).toEqual(norm(flatByHand));
    expect(validateSandbox(flat).filter((i) => i.severity === 'error')).toEqual([]);
    const run = (n: SandboxNet) => simulate(toNetworkCfg(n), { seed: 9, warmup: 50, horizon: 1500 });
    const a = run(flat); const b = run(flatByHand);
    expect(a.stations.map((s) => [s.id, s.rho, s.Wq, s.served])).toEqual(b.stations.map((s) => [s.id, s.rho, s.Wq, s.served]));
    expect(a.leadTimes).toEqual(b.leadTimes);
  });

  it('сеть без раскрытий — тот же объект; пул: навык на раскрытом узле — на всех его шагах', () => {
    expect(flattenLevels(flatByHand)).toBe(flatByHand);
    const pooled: LeveledNet = {
      ...leveled,
      stations: leveled.stations.map((s) => ({ ...s, staffedBy: 'pool' as const })),
      resources: [{ id: 'R1', skills: { Обработка: 1, Выдача: 1 } }],
    };
    const f = flattenLevels(pooled);
    expect(Object.keys(f.resources![0]!.skills).sort()).toEqual(['Выдача', 'Обработка/доработка', 'Обработка/проверка', 'Обработка/сборка/комплектация', 'Обработка/сборка/упаковка']);
    expect(f.stations.every((s) => s.staffedBy === 'pool')).toBe(true);
  });

  it('громко: ссылка наружу мимо @out, нет входа, «/» в id, раскрыт несуществующий', () => {
    const bad = (sub: object): LeveledNet => ({ ...leveled, subnets: { Обработка: sub as never } });
    expect(() => flattenLevels(bad({ entry: 'x', stations: [st('x', 1, [{ to: 'Выдача', prob: 1 }])] }))).toThrow(/наружу только через/);
    expect(() => flattenLevels(bad({ entry: 'нет', stations: [st('x', 1, [{ to: LEVEL_OUT, prob: 1 }])] }))).toThrow(/вход/);
    expect(() => flattenLevels(bad({ entry: 'a/b', stations: [st('a/b', 1, [{ to: LEVEL_OUT, prob: 1 }])] }))).toThrow(/«\/»/);
    expect(() => flattenLevels({ ...leveled, subnets: { Нету: leveled.subnets!['Обработка']! } })).toThrow(/нет в сети/);
  });

  it('выход из уровня с долей < 1: доли перемножаются с выходами раскрытого узла', () => {
    const net: LeveledNet = {
      source: { lambda: 0.5, cv: 1, route: 'P' },
      stations: [st('P', 1, [{ to: 'A', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }]), st('A', 1, [{ to: SANDBOX_SINK, prob: 1 }])],
      subnets: { P: { entry: 'x', stations: [st('x', 1, [{ to: LEVEL_OUT, prob: 0.6 }, { to: 'y', prob: 0.4 }]), st('y', 1, [{ to: LEVEL_OUT, prob: 1 }])] } },
    };
    const f = flattenLevels(net);
    expect(f.stations.find((s) => s.id === 'P/x')!.out.map((e) => [e.to, e.prob])).toEqual([['A', 0.3], [SANDBOX_SINK, 0.3], ['P/y', 0.4]]);
    expect(validateSandbox(f).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('ревью HIGH: выходы по классам + выход частью потока — громкий отказ; единственным ребром — точно', () => {
    const cls = { classes: [{ id: 'a', share: 0.5, priority: 0 }, { id: 'b', share: 0.5, priority: 1 }] };
    const parentOut = [{ to: 'A', prob: 0.5 }, { to: 'B', prob: 0.5, classes: ['b'] }];
    const base = (sub: object): LeveledNet => ({
      source: { lambda: 0.5, cv: 1, route: 'P', ...cls },
      stations: [st('P', 1, parentOut), st('A', 1, [{ to: SANDBOX_SINK, prob: 1 }]), st('B', 1, [{ to: SANDBOX_SINK, prob: 1 }])],
      subnets: { P: sub as never },
    });
    expect(() => flattenLevels(base({ entry: 'x', stations: [st('x', 1, [{ to: 'y', prob: 0.5 }, { to: LEVEL_OUT, prob: 0.5 }]), st('y', 1, [{ to: LEVEL_OUT, prob: 1 }])] })))
      .toThrow(/выходит в @out частью потока/);
    const ok = flattenLevels(base({ entry: 'x', stations: [st('x', 1, [{ to: 'y', prob: 1 }]), st('y', 1, [{ to: LEVEL_OUT, prob: 1 }])] }));
    expect(ok.stations.find((s) => s.id === 'P/y')!.out).toEqual(parentOut);
    // @out only for "a", the parent's output only for "b" — there is no path at all (not an edge "for nobody")
    const none = flattenLevels(base({ entry: 'x', stations: [st('x', 1, [{ to: LEVEL_OUT, prob: 1, classes: ['a'] } as never])] }));
    expect(none.stations.find((s) => s.id === 'P/x')!.out).toEqual([{ to: 'A', prob: 0.5, classes: ['a'] }]);
  });

  it('ревью: правило «верёвки» на раскрытом узле и «/» в id верхнего уровня — громко; описание узла не висит в плоской сети', () => {
    const withRule: LeveledNet = { ...leveled, rules: [{ id: 'r', watch: { kind: 'queue', station: 'Обработка' }, above: 8, below: 4 }] };
    expect(() => flattenLevels(withRule)).toThrow(/следит за очередью раскрытого узла/);
    const slash: LeveledNet = { ...leveled, stations: [...leveled.stations, st('Обработка/проверка', 1, [{ to: SANDBOX_SINK, prob: 1 }])] };
    expect(() => flattenLevels(slash)).toThrow(/зарезервировано под путь/);
    const biz = flattenLevels({ ...leveled, business: { Обработка: { title: 'Обработка заказа' }, Выдача: { title: 'Выдача' } } });
    expect(Object.keys(biz.business!)).toEqual(['Выдача']);
  });

  it('APQC: атрибуция обязательна (лицензия) — текст на месте', () => {
    expect(APQC_ATTRIBUTION).toContain('APQC');
    expect(leveled.subnets!['Обработка']!.pcf).toEqual({ code: '4.3', name: 'Выполнить заказ' });
  });
});
