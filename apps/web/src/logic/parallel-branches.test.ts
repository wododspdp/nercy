/**
 * Замки на параллельные ветки со сборкой в Конструкторе (Ф27, слой песочницы).
 *
 * Самый важный из них — не про топологию, а про молчание: `visitRatios` решает
 * уравнения потока по станциям и о барьере не знает, поэтому на сети с fork
 * ветви получили бы v = 0, то есть ρ = 0 и Wq = 0 БЕЗ ошибки. Пустой
 * аналитический эталон рядом с честным замером DES читается как «аналитика
 * говорит, что всё хорошо» — правдоподобное враньё худшего сорта. Поэтому
 * оверлей обязан объявлять себя недоступным, а не показывать нули.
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
    // тот, кто вёл в S2, теперь ведёт в расщепитель
    expect(net.stations.find((s) => s.id === 'S1')!.out).toEqual([{ to: 'FS2', prob: 1 }]);
    // выход шага перешёл на барьер
    expect(net.joins![0]!.out).toEqual([{ to: 'S3', prob: 1 }]);
    // обе ветви уходят в барьер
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
    // ровно этот случай ломался живьём: у сети без route проверка поля молчала,
    // расщепитель оставался в стороне, и ветви объявлялись недостижимыми
    const implicit = defaultSandboxNet(); // route не задан, вход = первая станция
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
    expect(makeParallel(once, 'S3', 2)).toBe(once); // ссылка та же — правки не было
  });

  it('копия сети не делит ветви с оригиналом', () => {
    const net = makeParallel(threeStations(), 'S2', 2);
    const copy = makeParallel(net, 'S3', 2); // отказ вернёт тот же объект
    expect(copy).toBe(net);
    // а вот cloneNet внутри редьюсеров обязан быть глубоким:
    const other = unmakeParallel(net);
    expect(net.forks![0]!.branches).toEqual(['S2', 'S2_2']); // исходник не тронут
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
    // мутация выжила ровно здесь: редьюсер всегда кладёт fork и join вместе,
    // поэтому проверка «есть join» одна маскировала пропажу проверки «есть fork».
    // Такая сеть невалидна, но overlay зовут ДО валидации — соврать нулями успеет.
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
    // самый опасный вид потери: сеть «выглядит той же», но поток ровный вместо пика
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
    // ревью: барьер отдавал собранного родителя обратно в ветвь мимо fork —
    // валидация молчала, движок падал уже на прогоне
    const base = threeStations();
    const withLoop: SandboxNet = {
      ...base,
      stations: base.stations.map((st) =>
        st.id === 'S2' ? { ...st, out: [{ to: 'S2', prob: 0.2 }, { to: 'S3', prob: 0.8 }] } : st),
    };
    const net = makeParallel(withLoop, 'S2', 2);
    expect(net.joins![0]!.out).toEqual([{ to: 'FS2', prob: 0.2 }, { to: 'S3', prob: 0.8 }]);
    expect(errorsOf(net)).toEqual([]);
    // и главное — движок такую сеть принимает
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
    // предыдущая починка перенесла петлю на fork, а разбор копировал выход
    // барьера дословно → висячее ребро в удалённый FS1 и потеря петли
    const base = threeStations();
    const withLoop: SandboxNet = {
      ...base,
      stations: base.stations.map((st) =>
        st.id === 'S2' ? { ...st, out: [{ to: 'S2', prob: 0.25 }, { to: 'S3', prob: 0.75 }] } : st),
    };
    const back = unmakeParallel(makeParallel(withLoop, 'S2', 2));
    expect(hasForkJoin(back)).toBe(false);
    expect(errorsOf(back)).toEqual([]);
    // петля восстановлена на саму станцию, а не потеряна и не оставлена на FS2
    expect(back.stations.find((s) => s.id === 'S2')!.out)
      .toEqual([{ to: 'S2', prob: 0.25 }, { to: 'S3', prob: 0.75 }]);
    const dangling = back.stations.flatMap((st) => st.out).filter((e) => e.to.startsWith('F') || e.to.startsWith('J'));
    expect(dangling).toEqual([]);
  });

  it('H2: ветвь ЧЕРЕЗ промежуточную станцию — законна, а не ошибка', () => {
    // «⑂ параллельно+сборка», затем «+ станция» на ветви: S1_2 → S2 → JS1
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
    // мутация «максимум по всем forks вместо минимума по кормящим» проходила
    // 29/29: ни один тест не строил сеть с двумя расщепителями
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
    // барьер JS2 кормится двухветвевым FS2, значит require=3 недостижим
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
    // сборка ждёт максимум по ветвям: она не может быть быстрее самой медленной
    expect(j.assemblyMean).toBeGreaterThanOrEqual(slowest * 0.999);
    // и не хуже суммы — вторая половина границы max ≤ W_join ≤ Σ
    expect(j.assemblyMean).toBeLessThanOrEqual(j.branchSojournMean.reduce((a, b) => a + b, 0) * 1.001);
  });

  it('ЗАМЕР: две РОВНЫЕ ветви дают сборку ДОЛЬШЕ одной ветви — параллельность не бесплатна', () => {
    const cfg = toNetworkCfg(makeParallel(threeStations(), 'S2', 2));
    const res = simulate(cfg, { seed: 11, replication: 0, warmup: 200, horizon: 6000 });
    const j = res.joins![0]!;
    const meanBranch = j.branchSojournMean.reduce((a, b) => a + b, 0) / j.branchSojournMean.length;
    // интуиция «две ветви = вдвое быстрее» ломается здесь: ждём максимум, а не среднее
    expect(j.assemblyMean).toBeGreaterThan(meanBranch);
  });
});
