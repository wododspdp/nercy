import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from '@ops/core';
import {
  buildTimeline,
  heatOf,
  maxQueue,
  queueScale,
  hottestOfFrame,
  bottleneckOfTimeline,
  bottleneckTrace,
  migrationCount,
  playbackDisclaimer,
  compareBottleneck,
  idleShare,
  HEAT_LEGEND,
  HEAT_UNKNOWN,
} from './heatmap.js';

/** Тандем с ЯВНЫМ узким местом в середине: S1 медленнее соседей вдвое. */
const net: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1.25 }, route: 'S0' },
    { id: 'S0', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.4, cv: 0.5 }, out: [{ to: 'S1', prob: 1 }] },
    { id: 'S1', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 1.05, cv: 0.5 }, out: [{ to: 'S2', prob: 1 }] },
    { id: 'S2', kind: 'station', servers: 1, service: { kind: 'lognormal', mean: 0.4, cv: 0.5 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};
const SERVERS = { S0: 1, S1: 1, S2: 1 };
const result = simulate(net, { seed: 424242, warmup: 1_000, horizon: 40_000, telemetry: { bucket: 200 } });
const timeline = buildTimeline(result, SERVERS);

describe('Ф23 DoD: запись и итоги — где сходятся и где ОБЯЗАНЫ разойтись', () => {
  it('на дренированной сети (ρ<1) вердикты совпадают', () => {
    const byAggregate = [...result.stations].sort((a, b) => b.delayContribution - a.delayContribution)[0]!.id;
    expect(byAggregate).toBe('S1'); // сеть построена так, что ответ известен заранее
    expect(bottleneckOfTimeline(timeline)).toBe(byAggregate);
    const agr = compareBottleneck(timeline, result.stations);
    expect(agr.agree).toBe(true);
    expect(agr.aggregateCoverage).toBeGreaterThan(0.95); // итоги увидели почти всё ожидание
  });

  it('🔴 при насыщении вердикты РАСХОДЯТСЯ — и это не баг записи', () => {
    /**
     * Находка ревью-1. `delayContribution` копится в момент СТАРТА обслуживания:
     * заявки, оставшиеся в очереди на горизонте, в него не попадают. Закон Литтла
     * L=λW верен для дренированной стационарной системы; при ρ→1 на конечном окне
     * он не выполняется. Честнее ЗАПИСЬ: она видит застрявших, итоги — только
     * дождавшихся (тот же дефект «метрики по выжившим», что закрывали в Ф29).
     */
    const split: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'SPLIT' },
        { id: 'SPLIT', kind: 'station', servers: 20, service: { kind: 'exponential', mean: 0.01 },
          out: [{ to: 'SLOW', prob: 0.05 }, { to: 'FAST', prob: 0.95 }] },
        { id: 'SLOW', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 80 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'FAST', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1.06 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(split, { seed: 42, warmup: 1_000, horizon: 8_000, telemetry: { bucket: 70 } });
    const tl = buildTimeline(r, { SPLIT: 20, SLOW: 1, FAST: 1 });
    const agr = compareBottleneck(tl, r.stations);

    // замер: dc SLOW=260423 против FAST=306634, интеграл очереди — наоборот
    expect(agr.bySeries).toBe('SLOW'); // запись: очередь копится у тяжёлой ветки
    expect(agr.byAggregate).toBe('FAST'); // итоги: у неё больше ДОЖДАВШИХСЯ
    expect(agr.agree).toBe(false);
    // и объяснение честно называет долю учтённого ожидания — здесь итоги видят 41%
    expect(agr.aggregateCoverage).toBeLessThan(0.5);
    expect(agr.reason).toMatch(/застрявш|дождавш/);
  });

  it('вырожденный случай: узел, где ещё никто не дообслужился, виден записи', () => {
    // delayContribution = 0 (ни одного старта), а очередь копится — итоги слепы
    const frozen: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 1e5 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(frozen, { seed: 1, warmup: 100, horizon: 5_000, telemetry: { bucket: 100 } });
    const tl = buildTimeline(r, { A: 1 });
    expect(r.stations[0]!.delayContribution).toBe(0); // итоги: «ожидания не было»
    expect(bottleneckOfTimeline(tl)).toBe('A'); // запись: очередь растёт
  });

  it('интеграл очереди по записи сходится с Lq агрегатов (Литтл на своих данных)', () => {
    for (const st of result.stations) {
      const integral = timeline.reduce((a, f) => a + (f.nodes.find((n) => n.id === st.id)?.qLen ?? 0) * f.dt, 0);
      expect(integral / result.windowLen).toBeCloseTo(st.Lq, 9);
    }
  });

  it('ρ кадров усредняется в агрегатное ρ — цвет не врёт про загрузку', () => {
    for (const st of result.stations) {
      const w = timeline.reduce((a, f) => a + (f.nodes.find((n) => n.id === st.id)?.rho ?? 0) * f.dt, 0);
      expect(w / result.windowLen).toBeCloseTo(st.rho, 9);
    }
  });

  it('многосерверный узел: ρ = busy/c, а не число занятых серверов', () => {
    const multi: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 4, service: { kind: 'exponential', mean: 3 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(multi, { seed: 5, warmup: 500, horizon: 20_000, telemetry: { bucket: 250 } });
    const tl = buildTimeline(r, { A: 4 });
    const w = tl.reduce((a, f) => a + f.nodes[0]!.rho * f.dt, 0) / r.windowLen;
    expect(w).toBeCloseTo(r.stations[0]!.rho, 9);
    expect(w).toBeLessThan(1); // 3 занятых сервера из 4 — это ρ=0.75, а не 3
  });
});

describe('Ф23 (ревью): блокировка красит правильный узел', () => {
  /** UP быстрее DOWN, у DOWN буфера нет → UP стоит заблокированным. */
  const blockedNet: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'UP' },
      { id: 'UP', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.5 }, out: [{ to: 'DOWN', prob: 1 }] },
      { id: 'DOWN', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.9 }, inputCap: 0, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  const r = simulate(blockedNet, { seed: 3, warmup: 1_000, horizon: 8_000, telemetry: { bucket: 70 } });
  const tl = buildTimeline(r, { UP: 1, DOWN: 1 });

  it('заблокированный узел горит, а не числится свободным', () => {
    // ревью-3: цвет считался по одному busy, и UP (истинное узкое место с Lq=300)
    // показывался «запас есть» в 98 кадрах из 100
    const up = r.stations.find((s) => s.id === 'UP')!;
    expect(up.blockedShare).toBeGreaterThan(0.3); // блокировка реально массовая
    expect(up.Lq).toBeGreaterThan(10); // и очередь перед ним огромна

    const hotFrames = tl.filter((f) => heatOf(f.nodes.find((n) => n.id === 'UP')!.utilization).level >= 2).length;
    const coldByBusyOnly = tl.filter((f) => heatOf(f.nodes.find((n) => n.id === 'UP')!.rho).level === 0).length;
    expect(hotFrames).toBeGreaterThan(tl.length * 0.8); // по занятости — горит
    expect(coldByBusyOnly).toBeGreaterThan(tl.length * 0.8); // по одному busy — «свободен»
  });

  it('доля блокировки в ряду сходится с агрегатным blockedShare', () => {
    for (const st of r.stations) {
      const w = tl.reduce((a, f) => a + f.nodes.find((n) => n.id === st.id)!.blocked * f.dt, 0) / r.windowLen;
      expect(w).toBeCloseTo(st.blockedShare, 9);
    }
  });
});

describe('Ф23: цвет и размер — разные каналы, и оба читаются без цвета', () => {
  it('пороги шкалы пинятся ТОЧНО — сдвиг любого ловится', () => {
    // мутанты «0.9 → 0.86» и «0.8 → 0.65» раньше проходили: проверялись только
    // значения вдали от границ
    expect(heatOf(0.5999).level).toBe(0);
    expect(heatOf(0.6).level).toBe(1);
    expect(heatOf(0.7999).level).toBe(1);
    expect(heatOf(0.8).level).toBe(2);
    expect(heatOf(0.8999).level).toBe(2);
    expect(heatOf(0.9).level).toBe(3);
    expect(heatOf(0.9999).level).toBe(3);
  });

  it('ρ≥1 — отдельный уровень: «расходится», а не «очень загружен»', () => {
    // ревью-10: heatOf(0.92) и heatOf(5) были неразличимы, хотя ρ≥1 означает
    // отсутствие стационарного режима
    expect(heatOf(1).level).toBe(4);
    expect(heatOf(5).level).toBe(4);
    expect(heatOf(Infinity).level).toBe(4);
    expect(heatOf(0.95).level).toBe(3);
    expect(heatOf(1).mark).not.toBe(heatOf(0.95).mark);
  });

  it('нет данных — это не «всё хорошо»: NaN не проваливается в зелёный и не врёт красным', () => {
    // ревью-L3: heatOf(NaN) давал «насыщен», rhoColor(NaN) — зелёный; шкалы противоречили
    expect(heatOf(NaN)).toBe(HEAT_UNKNOWN);
    expect(heatOf(-1)).toBe(HEAT_UNKNOWN);
    expect(HEAT_UNKNOWN.mark).toBe('—');
  });

  it('у каждого уровня свой значок и своя штриховка (WCAG 1.4.1)', () => {
    expect(new Set(HEAT_LEGEND.map((h) => h.mark)).size).toBe(HEAT_LEGEND.length);
    expect(new Set(HEAT_LEGEND.map((h) => h.pattern)).size).toBe(HEAT_LEGEND.length);
    expect(new Set(HEAT_LEGEND.map((h) => h.color)).size).toBe(HEAT_LEGEND.length);
    expect(HEAT_LEGEND.every((h) => h.label.length > 0)).toBe(true);
  });

  it('размер очереди не подменяет цвет: горячий узел может быть без очереди', () => {
    // ρ высокая, но буфер обрезан — очередь короткая: сливать эти каналы нельзя
    const capped: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.95 }, inputCap: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const r = simulate(capped, { seed: 9, warmup: 500, horizon: 20_000, telemetry: { bucket: 200 } });
    const tl = buildTimeline(r, { A: 1 });
    const rhoAvg = tl.reduce((a, f) => a + f.nodes[0]!.rho * f.dt, 0) / r.windowLen;
    expect(heatOf(rhoAvg).level).toBeGreaterThanOrEqual(1); // цвет: узел загружен
    expect(maxQueue(tl)).toBeLessThanOrEqual(1); // размер: очереди почти нет (cap=1)
  });

  it('шкала размера: корневая, монотонная, без деления на ноль и без выхода за 100%', () => {
    expect(queueScale(0, 10)).toBe(0);
    expect(queueScale(5, 0)).toBe(0);
    expect(queueScale(10, 10)).toBe(1);
    expect(queueScale(2.5, 10)).toBeCloseTo(0.5, 9);
    expect(queueScale(1, 100)).toBeGreaterThan(1 / 100); // мелкая очередь не исчезает
    expect(queueScale(4, 10)).toBeGreaterThan(queueScale(1, 10));
    // мутант «убрать Math.min» раньше проходил: полоса вылезала за 100%
    expect(queueScale(40, 10)).toBe(1);
    expect(queueScale(1e9, 1)).toBe(1);
  });

  it('масштаб очереди — именно максимум записи (а не любое число)', () => {
    // мутант «maxQueue → max*2» проходил: точное значение никто не сверял
    const frames = [
      { t: 0, dt: 1, nodes: [{ id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 3, busy: 0, arrivals: 0, departures: 0 }] },
      { t: 1, dt: 1, nodes: [{ id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 7.5, busy: 0, arrivals: 0, departures: 0 }] },
    ];
    expect(maxQueue(frames)).toBe(7.5);
    expect(queueScale(7.5, maxQueue(frames))).toBe(1);
  });
});

describe('Ф23: затор рождается и переползает', () => {
  it('след узкого места: соседние отрезки НИКОГДА не повторяют узел', () => {
    // прошлый тест шёл по записи с одним-единственным отрезком, и цикл не
    // исполнялся ни разу (ревью-5). Берём мелкий бакет — отрезков много
    const fine = buildTimeline(
      simulate(net, { seed: 424242, warmup: 1_000, horizon: 40_000, telemetry: { bucket: 20 } }),
      SERVERS,
    );
    const trace = bottleneckTrace(fine);
    expect(trace.length).toBeGreaterThan(3); // цикл ниже действительно работает
    for (let i = 1; i < trace.length; i++) {
      expect(trace[i]!.from).toBeGreaterThanOrEqual(trace[i - 1]!.to);
      expect(trace[i]!.node).not.toBe(trace[i - 1]!.node);
    }
    expect(trace[trace.length - 1]!.to).toBeLessThanOrEqual(40_000);
  });

  it('возврат того же узла после пустых кадров — НЕ переезд', () => {
    /**
     * Ревью-4: кадры без очередей рвали склейку, и «переездом» считался возврат
     * того же узла. На слабо загруженной сети так набегало 918 «переездов»,
     * из которых 53 — ложные.
     */
    const frames = [
      { t: 0, dt: 1, nodes: [{ id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 5, busy: 0, arrivals: 0, departures: 0 }] },
      { t: 1, dt: 1, nodes: [{ id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 0, busy: 0, arrivals: 0, departures: 0 }] },
      { t: 2, dt: 1, nodes: [{ id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 4, busy: 0, arrivals: 0, departures: 0 }] },
    ];
    expect(bottleneckTrace(frames)).toHaveLength(1);
    expect(migrationCount(frames)).toBe(0);
    expect(idleShare(frames)).toBeCloseTo(1 / 3, 9);

    // на реальной слабо загруженной сети ложных переездов тоже больше нет
    const light: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 5 }, route: 'A' },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 2 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const tl = buildTimeline(simulate(light, { seed: 7, warmup: 500, horizon: 20_000, telemetry: { bucket: 20 } }), { A: 1 });
    expect(idleShare(tl)).toBeGreaterThan(0.2); // система реально простаивает
    expect(migrationCount(tl)).toBe(0); // узел один — переезжать некуда, дыры не в счёт
  });

  it('migrationCount не уходит в минус на пустой записи', () => {
    // мутант «Math.max(0,·) → len-1» давал −1
    expect(migrationCount([])).toBe(0);
    expect(idleShare([])).toBe(0);
  });

  it('интеграл очереди взвешен по dt, а не просто сумма', () => {
    // мутант «qLen * dt → qLen» проходил: в тестовой записи все dt были равны
    const frames = [
      { t: 0, dt: 10, nodes: [
        { id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 1, busy: 0, arrivals: 0, departures: 0 },
        { id: 'B', rho: 0, utilization: 0, blocked: 0, qLen: 3, busy: 0, arrivals: 0, departures: 0 },
      ] },
      { t: 10, dt: 1, nodes: [
        { id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 40, busy: 0, arrivals: 0, departures: 0 },
        { id: 'B', rho: 0, utilization: 0, blocked: 0, qLen: 5, busy: 0, arrivals: 0, departures: 0 },
      ] },
    ];
    // по сумме qLen выиграл бы A (41 против 8), по интегралу — B (35 против 50)… считаем:
    // A = 1·10 + 40·1 = 50; B = 3·10 + 5·1 = 35 → A. А без dt: A=41, B=8 → тоже A.
    // Поэтому берём случай, где ответы РАСХОДЯТСЯ:
    const tricky = [
      { t: 0, dt: 100, nodes: [
        { id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 1, busy: 0, arrivals: 0, departures: 0 },
        { id: 'B', rho: 0, utilization: 0, blocked: 0, qLen: 0, busy: 0, arrivals: 0, departures: 0 },
      ] },
      { t: 100, dt: 1, nodes: [
        { id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 0, busy: 0, arrivals: 0, departures: 0 },
        { id: 'B', rho: 0, utilization: 0, blocked: 0, qLen: 50, busy: 0, arrivals: 0, departures: 0 },
      ] },
    ];
    expect(bottleneckOfTimeline(tricky)).toBe('A'); // 100 против 50 по интегралу
    void frames;
  });

  it('при равных очередях лидер стабилен (первый по порядку), а не случаен', () => {
    // мутант «> → >=» менял победителя ничьей; поведение должно быть определено
    const tie = { t: 0, dt: 1, nodes: [
      { id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 4, busy: 0, arrivals: 0, departures: 0 },
      { id: 'B', rho: 0, utilization: 0, blocked: 0, qLen: 4, busy: 0, arrivals: 0, departures: 0 },
    ] };
    expect(hottestOfFrame(tie)).toBe('A');
  });

  it('горлышко НЕ стоит на месте: на коротком масштабе оно мигрирует', () => {
    // средняя загрузка этого не показывает — запись показывает (Roser et al., WSC 2002).
    // Масштаб наблюдения решает: при бакете 200 переезды усредняются в ноль,
    // при бакете 20 они видны — и это отдельный урок про выбор разрешения.
    const fine = buildTimeline(
      simulate(net, { seed: 424242, warmup: 1_000, horizon: 40_000, telemetry: { bucket: 20 } }),
      SERVERS,
    );
    expect(migrationCount(fine)).toBeGreaterThan(0);
    expect(migrationCount(timeline)).toBe(0); // крупный бакет прячет миграцию

    // но большую часть времени лидирует истинное узкое место
    const trace = bottleneckTrace(fine);
    const total = trace.reduce((a, s) => a + (s.to - s.from), 0);
    const s1 = trace.filter((s) => s.node === 'S1').reduce((a, s) => a + (s.to - s.from), 0);
    expect(s1 / total).toBeGreaterThan(0.5);
    expect(bottleneckOfTimeline(fine)).toBe('S1'); // вердикт от разрешения не зависит
  });

  it('в кадре без очередей горячего узла нет (а не «первый попавшийся»)', () => {
    expect(hottestOfFrame({ t: 0, dt: 1, nodes: [
      { id: 'A', rho: 0, utilization: 0, blocked: 0, qLen: 0, busy: 0, arrivals: 0, departures: 0 },
      { id: 'B', rho: 0, utilization: 0, blocked: 0, qLen: 0, busy: 0, arrivals: 0, departures: 0 },
    ] })).toBeNull();
    expect(bottleneckOfTimeline([])).toBeNull();
  });

  it('подпись честно предупреждает про кадры, мелкий бакет и номер реплики', () => {
    const text = playbackDisclaimer(200);
    expect(text).toContain('200');
    expect(text).toMatch(/событийн/);
    // мутант «toFixed(1) всегда» проходил: бакет 0.07 подписывался как «0.1»
    expect(playbackDisclaimer(0.07)).toContain('0.070');
    expect(playbackDisclaimer(0.07)).not.toContain('0.1 ед');
    // ревью-2: показывается ОДНА реплика, а таблица усреднена по всем — это надо сказать
    expect(playbackDisclaimer(70, 5)).toMatch(/РЕПЛИКА 1 из 5/);
    expect(playbackDisclaimer(70, 1)).not.toMatch(/РЕПЛИКА/);
  });
});

describe('Ф23: кадры собираются из рядов корректно', () => {
  it('кадров столько же, сколько бакетов; узлы в каждом кадре все', () => {
    const buckets = new Set(result.series!.map((p) => p.t)).size;
    expect(timeline).toHaveLength(buckets);
    for (const f of timeline) expect(f.nodes.map((n) => n.id).sort()).toEqual(['S0', 'S1', 'S2']);
    for (let i = 1; i < timeline.length; i++) expect(timeline[i]!.t).toBeGreaterThan(timeline[i - 1]!.t);
  });

  it('без телеметрии запись пустая, а не сломанная', () => {
    const plain = simulate(net, { seed: 1, warmup: 100, horizon: 2_000 });
    expect(buildTimeline(plain, SERVERS)).toEqual([]);
    expect(maxQueue([])).toBe(0);
  });

  it('неизвестное число серверов — ошибка, а не тихо посчитанная ложь', () => {
    // ревью-L4: дефолт «1» давал ρ=3.94 вместо 0.79 на узле с c=5 — уровень 3 вместо 1.
    // Мутант «?? 1 → ?? 4» тоже проходил незамеченным
    expect(() => buildTimeline(result, { S0: 1, S1: 1 })).toThrow(/число серверов/);
    expect(() => buildTimeline(result, { ...SERVERS, S2: 0 })).toThrow(/число серверов/);
  });

  it('смешанные ряды двух прогонов отбиваются, а не склеиваются молча', () => {
    // ревью-L5: дубль (t, node) удваивал интеграл очереди
    const doubled = { ...result, series: [...result.series!, ...result.series!] };
    expect(() => buildTimeline(doubled, SERVERS)).toThrow(/дважды/);
  });
});
