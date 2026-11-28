/**
 * Locks for parallel branches with a join in the Builder (sandbox layer).
 *
 * The most important one is not about topology but about silence: `visitRatios` solves
 * the flow equations over stations and knows nothing about the barrier, so on a network with a fork
 * the branches would get v = 0, i.e. ρ = 0 and Wq = 0 WITHOUT an error. An empty
 * analytic reference next to an honest DES measurement reads as "the analytics
 * says all is well" — a plausible lie of the worst kind. So
 * the overlay must declare itself unavailable instead of showing zeros.
 */
import { describe, it, expect } from 'vitest';
import {
  defaultSandboxNet, makeParallel, unmakeParallel, hasForkJoin, analyticOverlay,
  validateSandbox, toNetworkCfg, exportSandbox, importSandbox, SANDBOX_SINK, type SandboxNet,
} from './sandbox.js';
import { simulate } from '@ops/core';

function threeStations(): SandboxNet {
  return {
    source: { lambda: 0.3, cv: 1, route: 'S1' },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S3', prob: 1 }] },
      { id: 'S3', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
}

describe('превращение шага в параллельные ветки', () => {
  it('вход и выход шага сохраняются: правка меняет СХЕМУ, а не задачу', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    expect(hasForkJoin(net)).toBe(true);
    // whoever led to S2 now leads to the splitter
    expect(net.stations.find((s) => s.id === 'S1')!.out).toEqual([{ to: 'FS2', prob: 1 }]);
    // the step's output moved to the barrier
    expect(net.joins![0]!.out).toEqual([{ to: 'S3', prob: 1 }]);
    // both branches go to the barrier
    expect(net.forks![0]!.branches).toEqual(['S2', 'S2_2']);
    for (const b of net.forks![0]!.branches) {
      expect(net.stations.find((s) => s.id === b)!.out).toEqual([{ to: 'JS2', prob: 1 }]);
    }
  });

  it('ветви — РОВНЫЕ копии: урок «ждём самую медленную» виден там, где ждать нечего', () => {
    const net = makeParallel(threeStations(), 'S2', 3);
    const branches = net.forks![0]!.branches.map((id) => net.stations.find((s) => s.id === id)!);
    expect(branches).toHaveLength(3);
    for (const b of branches) {
      expect(b.serviceMean).toBe(1);
      expect(b.serviceCv).toBe(1);
      expect(b.servers).toBe(1);
    }
  });

  it('вход источника переезжает на расщепитель, если резали первую станцию', () => {
    const net = makeParallel(threeStations(), 'S1', 2);
    expect(net.source.route).toBe('FS1');
  });

  it('вход переезжает и когда он НЕ задан явно — подразумеваемый вход тоже вход', () => {
    // exactly this case broke live: for a network without route the field check was silent,
    // the splitter stayed aside, and the branches were declared unreachable
    const implicit = defaultSandboxNet(); // route is not set, the entry = the first station
    expect(implicit.source.route).toBeUndefined();
    const net = makeParallel(implicit, implicit.stations[0]!.id, 2);
    expect(net.source.route).toBe(`F${implicit.stations[0]!.id}`);
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('разбор возвращает исходную сеть', () => {
    const before = threeStations();
    const after = unmakeParallel(makeParallel(before, 'S2', 2));
    expect(hasForkJoin(after)).toBe(false);
    expect(after.stations.map((s) => s.id)).toEqual(['S1', 'S2', 'S3']);
    expect(after.stations.find((s) => s.id === 'S1')!.out).toEqual([{ to: 'S2', prob: 1 }]);
    expect(after.stations.find((s) => s.id === 'S2')!.out).toEqual([{ to: 'S3', prob: 1 }]);
    expect(after.source.route).toBe('S1');
  });

  it('вторая сборка не создаётся поверх первой — вложенность не поддержана и молчать нельзя', () => {
    const once = makeParallel(threeStations(), 'S2', 2);
    expect(makeParallel(once, 'S3', 2)).toBe(once); // same reference — no edit happened
  });

  it('копия сети не делит ветви с оригиналом', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const copy = makeParallel(net, 'S3', 2); // a refusal returns the same object
    expect(copy).toBe(net);
    // whereas cloneNet inside reducers must be deep:
    const other = unmakeParallel(net);
    expect(net.forks![0]!.branches).toEqual(['S2', 'S2_2']); // the source is untouched
    expect(other.forks).toBeUndefined();
  });
});

describe('аналитический эталон на сети с барьером', () => {
  it('объявляет себя НЕДОСТУПНЫМ, а не показывает нули', () => {
    const overlay = analyticOverlay(makeParallel(threeStations(), 'S2', 2));
    expect(overlay.unavailable).toBeDefined();
    expect(overlay.unavailable).toMatch(/барьер/);
    expect(Object.keys(overlay.stations)).toHaveLength(0);
  });

  it('НЕДОСТУПЕН и при половине сборки — каждый признак ловится сам по себе', () => {
    // a mutation survived exactly here: the reducer always adds fork and join together,
    // so the "has join" check alone masked the missing "has fork" check.
    // Such a network is invalid, but the overlay is called BEFORE validation — it has time to lie with zeros.
    const full = makeParallel(threeStations(), 'S2', 2);
    const forkOnly: SandboxNet = { ...full, joins: [] };
    const joinOnly: SandboxNet = { ...full, forks: [] };
    expect(hasForkJoin(forkOnly)).toBe(true);
    expect(hasForkJoin(joinOnly)).toBe(true);
    expect(analyticOverlay(forkOnly).unavailable).toBeDefined();
    expect(analyticOverlay(joinOnly).unavailable).toBeDefined();
  });

  it('на обычной сети эталон как был — гард не «выключил аналитику вообще»', () => {
    const overlay = analyticOverlay(threeStations());
    expect(overlay.unavailable).toBeUndefined();
    expect(overlay.stations['S2']!.rho).toBeCloseTo(0.3, 9);
  });
});

describe('валидация сборки', () => {
  const errorsOf = (net: SandboxNet): string[] =>
    validateSandbox(net).filter((i) => i.severity === 'error').map((i) => i.text);

  it('корректная сборка проходит', () => {
    expect(errorsOf(makeParallel(threeStations(), 'S2', 2))).toEqual([]);
  });

  it('расщепитель без барьера — ошибка: родитель не соберётся', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    expect(errorsOf({ ...net, joins: [] }).join(' ')).toMatch(/нет барьера/);
  });

  it('барьер без расщепителя — ошибка: собирать нечего', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    expect(errorsOf({ ...net, forks: [] }).join(' ')).toMatch(/нет расщепителя/);
  });

  it('ветвь, которой нет среди станций, — ошибка, а не тихо потерянная заявка', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const broken = { ...net, forks: [{ ...net.forks![0]!, branches: ['S2', 'НЕТ_ТАКОЙ'] }] };
    expect(errorsOf(broken).join(' ')).toMatch(/ветвь «НЕТ_ТАКОЙ» не станция/);
  });

  it('одна ветвь — не параллельность', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const broken = { ...net, forks: [{ ...net.forks![0]!, branches: ['S2'] }] };
    expect(errorsOf(broken).join(' ')).toMatch(/ветвей меньше двух/);
  });

  it('барьер ждёт больше ветвей, чем есть — заявка не выйдет НИКОГДА', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const broken = { ...net, joins: [{ ...net.joins![0]!, require: 5 }] };
    expect(errorsOf(broken).join(' ')).toMatch(/ждёт 5 ветвей, а кормящий расщепитель даёт 2/);
  });

  it('барьер без выхода — ошибка: собранная заявка исчезнет', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const broken = { ...net, joins: [{ ...net.joins![0]!, out: [] }] };
    expect(errorsOf(broken).join(' ')).toMatch(/нет выхода/);
  });
});

describe('круг «экспорт → импорт» ничего не теряет (ревью: HIGH 4)', () => {
  it('сборка переживает JSON — раньше импорт своего же экспорта падал', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const back = importSandbox(exportSandbox(net)).net;
    expect(hasForkJoin(back)).toBe(true);
    expect(back.forks).toEqual(net.forks);
    expect(back.joins).toEqual(net.joins);
    expect(validateSandbox(back).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('профиль λ(t) переживает JSON — раньше исчезал МОЛЧА', () => {
    // the most dangerous kind of loss: the network "looks the same" but the flow is flat instead of peaked
    const base = threeStations();
    const withProfile: SandboxNet = {
      ...base,
      source: {
        ...base.source,
        profile: { kind: 'piecewise', steps: [{ until: 3000, rate: 0.15 }, { until: 8000, rate: 0.39 }], after: 'repeat' },
      },
    };
    const back = importSandbox(exportSandbox(withProfile)).net;
    expect(back.source.profile).toEqual(withProfile.source.profile);
  });

  it('синусоида переживает JSON', () => {
    const base = threeStations();
    const wave: SandboxNet = {
      ...base,
      source: { ...base.source, profile: { kind: 'sinusoid', base: 0.3, amp: 0.2, period: 4000 } },
    };
    expect(importSandbox(exportSandbox(wave)).net.source.profile)
      .toEqual({ kind: 'sinusoid', base: 0.3, amp: 0.2, period: 4000 });
  });

  it('битый профиль — ОШИБКА, а не тихое «нет профиля»', () => {
    const json = JSON.stringify({
      net: { source: { lambda: 0.3, cv: 1, route: 'S1', profile: { kind: 'sinusoid', base: 0.3 } }, stations: threeStations().stations },
      positions: {},
    });
    expect(() => importSandbox(json)).toThrow(/profile/);
  });
});

describe('замки на дыры валидации (ревью: мутации выживали)', () => {
  const errorsOf = (net: SandboxNet): string[] =>
    validateSandbox(net).filter((i) => i.severity === 'error').map((i) => i.text);

  it('дубль ветви в расщепителе — ошибка', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const dup = { ...net, forks: [{ ...net.forks![0]!, branches: ['S2', 'S2'] }] };
    expect(errorsOf(dup).join(' ')).toMatch(/одна ветвь указана дважды/);
  });

  it('ВЕТВЬ МИМО БАРЬЕРА — ошибка (комментарий обещал, проверки не было)', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const past: SandboxNet = {
      ...net,
      stations: net.stations.map((st) => (st.id === 'S2_2' ? { ...st, out: [{ to: SANDBOX_SINK, prob: 1 }] } : st)),
    };
    expect(errorsOf(past).join(' ')).toMatch(/уходит мимо барьера/);
  });

  it('rework-петля родителя переезжает на РАСЩЕПИТЕЛЬ, а не остаётся в выходе барьера', () => {
    // the barrier used to send the assembled parent back into a branch past the fork —
    // validation was silent, the engine crashed only at run time
    const base = threeStations();
    const withLoop: SandboxNet = {
      ...base,
      stations: base.stations.map((st) =>
        st.id === 'S2' ? { ...st, out: [{ to: 'S2', prob: 0.2 }, { to: 'S3', prob: 0.8 }] } : st),
    };
    const net = makeParallel(withLoop, 'S2', 2);
    expect(net.joins![0]!.out).toEqual([{ to: 'FS2', prob: 0.2 }, { to: 'S3', prob: 0.8 }]);
    expect(errorsOf(net)).toEqual([]);
    // and above all — the engine accepts such a network
    expect(() => simulate(toNetworkCfg(net), { seed: 5, replication: 0, warmup: 200, horizon: 3000 })).not.toThrow();
  });

  it('require сверяется со СВОИМ расщепителем, а не с максимумом по всем', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const bad = { ...net, joins: [{ ...net.joins![0]!, require: 3 }] };
    expect(errorsOf(bad).join(' ')).toMatch(/ждёт 3 ветвей, а кормящий расщепитель даёт 2/);
  });

  it('makeParallel отказывает при k < 2 — «одна ветвь» не параллельность', () => {
    const net = threeStations();
    expect(makeParallel(net, 'S2', 1)).toBe(net);
    expect(makeParallel(net, 'S2', 0)).toBe(net);
  });
});

describe('замки по находкам верификатора', () => {
  const errorsOf = (net: SandboxNet): string[] =>
    validateSandbox(net).filter((i) => i.severity === 'error').map((i) => i.text);

  it('H1: круг «сделать сборку → разобрать» на сети с rework-петлёй даёт ВАЛИДНУЮ сеть', () => {
    // an earlier fix moved the loop onto the fork, while un-parallelizing copied the barrier's
    // output verbatim → a dangling edge into the removed FS1 and a lost loop
    const base = threeStations();
    const withLoop: SandboxNet = {
      ...base,
      stations: base.stations.map((st) =>
        st.id === 'S2' ? { ...st, out: [{ to: 'S2', prob: 0.25 }, { to: 'S3', prob: 0.75 }] } : st),
    };
    const back = unmakeParallel(makeParallel(withLoop, 'S2', 2));
    expect(hasForkJoin(back)).toBe(false);
    expect(errorsOf(back)).toEqual([]);
    // the loop is restored onto the station itself, neither lost nor left on FS2
    expect(back.stations.find((s) => s.id === 'S2')!.out)
      .toEqual([{ to: 'S2', prob: 0.25 }, { to: 'S3', prob: 0.75 }]);
    const dangling = back.stations.flatMap((st) => st.out).filter((e) => e.to.startsWith('F') || e.to.startsWith('J'));
    expect(dangling).toEqual([]);
  });

  it('H2: ветвь ЧЕРЕЗ промежуточную станцию — законна, а не ошибка', () => {
    // "⑂ parallel + join", then "+ station" on a branch: S1_2 → S2 → JS1
    const net = makeParallel(threeStations(), 'S2', 2);
    const chained: SandboxNet = {
      ...net,
      stations: [
        ...net.stations.map((st) => (st.id === 'S2_2' ? { ...st, out: [{ to: 'MID', prob: 1 }] } : st)),
        { id: 'MID', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'JS2', prob: 1 }] },
      ],
    };
    expect(errorsOf(chained)).toEqual([]);
  });

  it('M3: ребро в барьер с prob = 0 не считается достижением барьера', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const zero: SandboxNet = {
      ...net,
      stations: net.stations.map((st) =>
        st.id === 'S2_2' ? { ...st, out: [{ to: 'JS2', prob: 0 }, { to: SANDBOX_SINK, prob: 1 }] } : st),
    };
    expect(errorsOf(zero).join(' ')).toMatch(/уходит мимо барьера/);
  });

  it('M2: retry на выходе барьера при импорте — ОШИБКА, а не тихая потеря', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const raw = JSON.parse(exportSandbox(net)) as { net: { joins: Array<{ out: unknown[] }> } };
    raw.net.joins[0]!.out[0] = { to: 'S3', prob: 1, retry: { maxAttempts: 3 } };
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/повторов на выходе барьера/);
  });

  it('M4: require сверяется с КОРМЯЩИМ расщепителем при ДВУХ расщепителях', () => {
    // the mutation "max over all forks instead of min over the feeding ones" used to survive:
    // no test built a network with two splitters
    const net = makeParallel(threeStations(), 'S2', 2);
    const twoForks: SandboxNet = {
      ...net,
      forks: [
        ...net.forks!,
        { id: 'FX', branches: ['S3', 'X1', 'X2'] }, // три ветви, но кормит ДРУГОЙ барьер
      ],
      joins: [{ ...net.joins![0]!, require: 3 }],
      stations: [
        ...net.stations,
        { id: 'X1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'JX', prob: 1 }] },
        { id: 'X2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'JX', prob: 1 }] },
      ],
    };
    const withJx: SandboxNet = {
      ...twoForks,
      joins: [...twoForks.joins!, { id: 'JX', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    // barrier JS2 is fed by the two-branch FS2, so require=3 is unreachable
    expect(errorsOf(withJx).join(' ')).toMatch(/ждёт 3 ветвей, а кормящий расщепитель даёт 2/);
  });
});

describe('сеть доезжает до движка и барьер РАБОТАЕТ', () => {
  it('движок принимает конфиг и считает метрики сборки', () => {
    const cfg = toNetworkCfg(makeParallel(threeStations(), 'S2', 2));
    const kinds = cfg.nodes.map((n) => n.kind);
    expect(kinds).toContain('fork');
    expect(kinds).toContain('join');

    const res = simulate(cfg, { seed: 7, replication: 0, warmup: 200, horizon: 4000 });
    expect(res.forkJoin).toBeDefined();
    expect(res.joins).toBeDefined();
    expect(res.joins!.length).toBeGreaterThan(0);
  });

  it('ЗАМЕР: время сборки ≥ времени самой медленной ветви — суть барьера', () => {
    const cfg = toNetworkCfg(makeParallel(threeStations(), 'S2', 2));
    const res = simulate(cfg, { seed: 11, replication: 0, warmup: 200, horizon: 6000 });
    const j = res.joins![0]!;
    const slowest = Math.max(...j.branchSojournMean);
    // the join waits for the maximum over branches: it cannot be faster than the slowest one
    expect(j.assemblyMean).toBeGreaterThanOrEqual(slowest * 0.999);
    // and no worse than the sum — the other half of the bound max ≤ W_join ≤ Σ
    expect(j.assemblyMean).toBeLessThanOrEqual(j.branchSojournMean.reduce((a, b) => a + b, 0) * 1.001);
  });

  it('ЗАМЕР: две РОВНЫЕ ветви дают сборку ДОЛЬШЕ одной ветви — параллельность не бесплатна', () => {
    const cfg = toNetworkCfg(makeParallel(threeStations(), 'S2', 2));
    const res = simulate(cfg, { seed: 11, replication: 0, warmup: 200, horizon: 6000 });
    const j = res.joins![0]!;
    const meanBranch = j.branchSojournMean.reduce((a, b) => a + b, 0) / j.branchSojournMean.length;
    // the intuition "two branches = twice as fast" breaks here: we wait for the maximum, not the mean
    expect(j.assemblyMean).toBeGreaterThan(meanBranch);
  });
});
