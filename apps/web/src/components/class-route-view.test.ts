/**
 * ROUTING BY REQUEST TYPE ON SCREEN, in the engine config and in the diagnosis.
 *
 * Why the lock is on the screen and not a layer below. The physics of routing by
 * class is covered by `packages/core/src/class-routes.test.ts` — it measures the
 * flow composition. Here something else is checked: that a person SEES whom an
 * edge is open to, that their mistake is named before the run button, and that
 * the analytic reference honestly refuses instead of computing from wrong λ.
 *
 * Visibility is checked with `visibleText` — tag stripping, not `toContain` on
 * the markup: text living in `title` or under `<details>` does not exist for a
 * person reading the screen, and a lock on the markup does not tell the difference.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  toNetworkCfg, validateSandbox, classFrame, importSandbox, analyticOverlay,
  addBranch, removeStation, zeroServedReason, SANDBOX_SINK, type SandboxNet,
} from '../logic/sandbox.js';
import { listSensitivityParams } from '../logic/sensitivity.js';
import { peakLoad } from '../logic/peak-load.js';
import { CHALLENGES, applyChallengePhysics } from '../logic/sandbox-challenges.js';
import { EdgeClassToggles } from './SandboxPanel.js';
import { visibleText } from './Why.js';

/** Intake with a fork: urgent requests take their own branch, ordinary ones theirs. */
function routedNet(fast?: string[], slow?: string[]): SandboxNet {
  return {
    source: {
      lambda: 0.8,
      cv: 1,
      classes: [
        { id: 'срочный', share: 0.25, priority: 1 },
        { id: 'обычный', share: 0.75, priority: 2 },
      ],
    },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 1,
        serviceCv: 1,
        servers: 4,
        out: [
          { to: 'FAST', prob: 0.5, ...(fast ? { classes: fast } : {}) },
          { to: 'SLOW', prob: 0.5, ...(slow ? { classes: slow } : {}) },
        ],
      },
      { id: 'FAST', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      { id: 'SLOW', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  };
}

/**
 * Visible text of the "whom the edge is open to" block for a station of the network.
 *
 * ⚠ The component is rendered by PROPS, not through the store.
 * `renderToStaticMarkup` in SSR reads the INITIAL state from zustand, so a lock
 * that sets the network through `setState` would check the default network
 * S1 → SINK and stay green on any markup.
 */
function togglesText(net: SandboxNet, stationId: string): string {
  const st = net.stations.find((s) => s.id === stationId)!;
  return visibleText(renderToStaticMarkup(createElement(EdgeClassToggles, {
    stationId: st.id,
    out: st.out,
    classes: net.source.classes ?? [],
    setEdge: () => {},
  })));
}

describe('Ф54-cls на экране: кому открыто ребро', () => {
  it('состояние ребра названо СЛОВАМИ, а не только подсветкой кнопки', () => {
    const text = togglesText(routedNet(['срочный'], undefined), 'ПРИЁМ');
    /*
     * Highlighting and `title` are not an answer: a person reading the screen must
     * be able to read WHOM the edge is open to. The visible text of both rows is
     * checked at once, because an "only: urgent" label without the neighbouring
     * "everyone" does not tell a closed edge from a shared one.
     */
    expect(text).toContain('Кому открыто ребро');
    expect(text).toContain('только: срочный');
    expect(text).toContain('всем');
  });

  it('🔴 подпись стоит В СВОЕЙ строке, а не где-то в блоке', () => {
    /*
     * The lock used to scan the WHOLE block with `toContain`, and a swap of the
     * labels between the rows was invisible to it — the WRONG branch was declared
     * closed on screen. The order of appearance is checked: the "only: urgent"
     * label must stand between "→ FAST" and the next row.
     */
    const text = togglesText(routedNet(['срочный'], ['обычный']), 'ПРИЁМ');
    const iFast = text.indexOf('→ FAST');
    const iSlow = text.indexOf('→ SLOW');
    const iOnlyFast = text.indexOf('только: срочный');
    const iOnlySlow = text.indexOf('только: обычный');
    // the scene is not degenerate: both rows and both labels are really there
    expect(Math.min(iFast, iSlow, iOnlyFast, iOnlySlow)).toBeGreaterThan(-1);
    expect(iFast).toBeLessThan(iOnlyFast);
    expect(iOnlyFast).toBeLessThan(iSlow);
    expect(iSlow).toBeLessThan(iOnlySlow);
  });

  it('мёртвое ребро (никому) названо ЯВНО, а не выглядит как обычное', () => {
    const text = togglesText(routedNet([], undefined), 'ПРИЁМ');
    expect(text).toContain('никому — ребро мёртвое');
  });

  it('без классов блок НЕ появляется — иначе это обещание отсутствующей фичи', () => {
    const plain = routedNet();
    delete (plain.source as { classes?: unknown }).classes;
    expect(togglesText(plain, 'ПРИЁМ')).not.toContain('Кому открыто ребро');
  });

  it('закрытый класс остаётся кнопкой В СВОЕЙ строке — иначе его не вернуть', () => {
    /*
     * The lock was rewritten after the MUTATION "show only open classes": it
     * survived the earlier version because the scene had TWO edges — the urgent
     * class was visible in the FAST row, the ordinary one in the SLOW row, and
     * `toContain` over the whole block found both words on a fully broken screen.
     *
     * Now the scene is ONE edge row, closed to the urgent class. The name of the
     * ordinary class must be in it: without a button the class cannot be brought
     * back, and the state looks irreversible.
     */
    const net = routedNet(['срочный'], ['обычный']);
    net.stations[0]!.out = [{ to: 'FAST', prob: 1, classes: ['срочный'] }];
    const text = togglesText(net, 'ПРИЁМ');
    expect(text).toContain('срочный');
    expect(text).toContain('обычный');
  });
});

describe('Ф54-cls: маршрут доезжает до движка, а не остаётся в UI', () => {
  it('classes ребра попадают в конфиг сети', () => {
    const cfg = toNetworkCfg(routedNet(['срочный'], ['обычный']));
    const st = cfg.nodes.find((n) => n.id === 'ПРИЁМ') as { out: Array<{ to: string; classes?: string[] }> };
    expect(st.out.find((e) => e.to === 'FAST')!.classes).toEqual(['срочный']);
    expect(st.out.find((e) => e.to === 'SLOW')!.classes).toEqual(['обычный']);
  });

  it('маршрут ПЕРЕЖИВАЕТ сохранение и загрузку сети', () => {
    /*
     * Found NOT by a mutation or a test but by the question "what about the file
     * life cycle": the import parser works by an allow-list, and `classes` was not
     * in it — a saved network would come back with SHARED edges. The network looks
     * the same, the physics differs; exactly this defect was once caught in the file on `retry`.
     */
    const net = routedNet(['срочный'], ['обычный']);
    const back = importSandbox(JSON.stringify({ net, positions: {} })).net;
    expect(back.stations[0]!.out.map((e) => e.classes)).toEqual([['срочный'], ['обычный']]);
    // and a shared edge comes back shared, not as "a list of everyone"
    const mixed = importSandbox(JSON.stringify({ net: routedNet(['срочный'], undefined), positions: {} })).net;
    expect(mixed.stations[0]!.out[1]!.classes).toBeUndefined();
  });

  it('битый classes в файле — ГРОМКАЯ ошибка, а не тихая потеря маршрута', () => {
    const broken = JSON.stringify({
      net: { ...routedNet(['срочный'], ['обычный']), stations: [
        { id: 'ПРИЁМ', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1, classes: 'срочный' }] },
      ] },
      positions: {},
    });
    expect(() => importSandbox(broken)).toThrow(/classes должен быть массивом строк/);
  });

  it('общее ребро едет БЕЗ поля, а не с полным списком', () => {
    const cfg = toNetworkCfg(routedNet(['срочный'], undefined));
    const st = cfg.nodes.find((n) => n.id === 'ПРИЁМ') as { out: Array<{ to: string; classes?: string[] }> };
    expect(st.out.find((e) => e.to === 'SLOW')!.classes).toBeUndefined();
  });
});

describe('Ф54-cls: диагноз ДО кнопки «Прогон»', () => {
  const texts = (net: SandboxNet): string[] => validateSandbox(net).map((i) => i.text);

  it('опечатка в id класса названа, а не даёт молча пустую ветку', () => {
    expect(texts(routedNet(['сроный'], ['обычный']).valueOf() as SandboxNet).join(' '))
      .toContain('класса «сроный» у источника нет');
  });

  it('класс без единого выхода назван вместе с узлом', () => {
    const issues = validateSandbox(routedNet(['срочный'], ['срочный']));
    const hit = issues.find((i) => i.text.includes('не открыто ни одно исходящее ребро'))!;
    expect(hit.text).toContain('обычный');
    expect(hit.where).toBe('ПРИЁМ');
  });

  it('пустой список классов на ребре назван ошибкой', () => {
    // found by a MUTATION: the on-screen label "nobody — the edge is dead" existed, but
    // there was no diagnosis before the run — a person would see the warning and
    // calmly press the run button
    expect(texts(routedNet([], ['обычный'])).join(' ')).toContain('список классов пуст');
  });

  it('маршрут по классам в сети без классов назван ошибкой', () => {
    const net = routedNet(['срочный'], ['обычный']);
    delete (net.source as { classes?: unknown }).classes;
    expect(texts(net).join(' ')).toContain('классов у источника нет');
  });

  it('🔴 ребро с prob=0, единственное доступное классу, НЕ делает станцию недостижимой', () => {
    /*
     * Found by a LIVE MEASUREMENT in the browser, not by a test: "+ edge" creates an
     * edge with prob = 0, and the network "urgent → FAST, ordinary → SLOW" at once
     * got "SLOW station is unreachable from the source", although the engine does
     * send requests along this edge — with a single exit available to a class
     * `prob` is not drawn at all.
     */
    const net = routedNet(['срочный'], ['обычный']);
    net.stations[0]!.out = [
      { to: 'FAST', prob: 1, classes: ['срочный'] },
      { to: 'SLOW', prob: 0, classes: ['обычный'] },
    ];
    expect(validateSandbox(net).map((i) => i.text).join(' ')).not.toContain('недостижима');
  });

  it('но БЕЗ классов ребро с prob=0 по-прежнему не путь', () => {
    // guard against "let everything through": an ordinary network with a zero branch is an error, as before
    const plain = routedNet();
    plain.stations[0]!.out = [{ to: 'FAST', prob: 1 }, { to: 'SLOW', prob: 0 }];
    expect(validateSandbox(plain).map((i) => i.text).join(' ')).toContain('недостижима');
  });

  it('исправная сеть с маршрутами по классу ошибок НЕ даёт', () => {
    /*
     * The reverse side of the lock: a check that always complains "catches" any
     * scene and means nothing.
     */
    expect(validateSandbox(routedNet(['срочный'], ['обычный']))).toEqual([]);
  });
});

describe('Ф54-cls: аналитический эталон ОТКАЗЫВАЕТСЯ, а не считает по неверным λ', () => {
  it('при маршрутах по классу Cobham не показывается, и причина названа', () => {
    const frame = classFrame(routedNet(['срочный'], ['обычный']), 'FAST')!;
    expect(frame.cobham).toBeUndefined();
    expect(frame.unavailable).toContain('состав потока на узле задаёт МАРШРУТ');
  });

  it('без маршрутов по классу эталон по-прежнему СЧИТАЕТСЯ (отказ не проглатывает всё)', () => {
    /*
     * A lock against a stub refusal: "never show" would pass the test above and
     * kill the whole priority-classes feature. The scene is one station with one
     * server, where the Cobham preconditions hold.
     */
    const net: SandboxNet = {
      source: {
        lambda: 0.8,
        cv: 1,
        classes: [
          { id: 'срочный', share: 0.25, priority: 1 },
          { id: 'обычный', share: 0.75, priority: 2 },
        ],
      },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const frame = classFrame(net, 'S1')!;
    expect(frame.unavailable).toBeUndefined();
    expect(frame.cobham).toBeDefined();
  });
});

/**
 * Findings along the "configuration life cycle" axis.
 *
 * All defects below are of one class: the `classes` field lives in the model, while
 * sandbox operations rebuild edges as `{to, prob}` and SILENTLY lose it. The
 * network looks the same, the physics differs, there are no errors. So each lock
 * checks not "the function ran" but that the route SURVIVED to the end of the operation.
 */
describe('Ф54-cls: операции конструктора не теряют маршрут', () => {
  const clsOf = (net: SandboxNet, id = 'ПРИЁМ'): Array<string[] | undefined> =>
    net.stations.find((s) => s.id === id)!.out.map((e) => e.classes);

  it('«+ ветка» сохраняет «кому открыто» и у родителя, и у копии', () => {
    // measured BEFORE the fix: [["FAST",null],["SLOW",null],["S1",null]]
    const after = addBranch(routedNet(['срочный'], ['обычный']), 'ПРИЁМ');
    expect(clsOf(after)).toEqual([['срочный'], ['обычный'], undefined]);
    const copy = after.stations.find((s) => s.id !== 'ПРИЁМ' && s.out.length === 2)!;
    expect(copy.out.map((e) => e.classes)).toEqual([['срочный'], ['обычный']]);
  });

  it('удаление станции склеивает пути через ПЕРЕСЕЧЕНИЕ доступностей', () => {
    /*
     * Measured BEFORE the fix: removing FAST gave
     * [[hand-out station, null], ["SLOW", [ordinary]]] — the urgent class lost its dedicated
     * path, and the edge opened to everyone without a single error.
     */
    const net = routedNet(['срочный'], ['обычный']);
    net.stations.push({ id: 'ВЫДАЧА', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    net.stations.find((s) => s.id === 'FAST')!.out = [{ to: 'ВЫДАЧА', prob: 1 }];
    const after = removeStation(net, 'FAST');
    expect(clsOf(after)).toEqual([['срочный'], ['обычный']]);
  });

  it('склейка несовместимых половин НЕ создаёт мёртвого ребра', () => {
    // an "urgent only" entry × an "ordinary only" exit = a path nobody takes;
    // such an edge must not appear at all
    const net = routedNet(['срочный'], ['обычный']);
    net.stations.push({ id: 'ВЫДАЧА', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    net.stations.find((s) => s.id === 'FAST')!.out = [{ to: 'ВЫДАЧА', prob: 1, classes: ['обычный'] }];
    const after = removeStation(net, 'FAST');
    expect(clsOf(after)).toEqual([['обычный']]);
  });
});

describe('Ф54-cls: барьер (fork/join) — маршрут доезжает и проверяется', () => {
  /** A join with edges marked by class (as the "parallel" operation leaves them). */
  const joinNet = (): SandboxNet => {
    const base = routedNet(['срочный'], ['обычный']);
    return {
      ...base,
      // the branches must converge at the join, otherwise the parent will not wait for assembly
      stations: base.stations.map((s) => (s.id === 'ПРИЁМ'
        ? { ...s, out: [{ to: 'F1', prob: 1 }] }
        : { ...s, out: [{ to: 'J1', prob: 1 }] })),
      forks: [{ id: 'F1', branches: ['FAST', 'SLOW'] }],
      joins: [{ id: 'J1', out: [
        { to: SANDBOX_SINK, prob: 0.5, classes: ['срочный'] },
        { to: 'ПРИЁМ', prob: 0.5, classes: ['обычный'] },
      ] }],
    };
  };

  it('classes рёбер барьера доезжают до движка (BLOCKER ревью)', () => {
    /*
     * Measured BEFORE the fix: in the network `joins[0].out` had classes, in the
     * engine config — `[{to:'FAST',prob:0.5},{to:'SLOW',prob:0.5}]`, validation empty.
     * A person pressed "parallel + join" — and the restriction vanished silently.
     */
    const cfg = toNetworkCfg(joinNet());
    const jn = cfg.nodes.find((n) => n.kind === 'join') as { out: Array<{ classes?: string[] }> };
    expect(jn.out.map((e) => e.classes)).toEqual([['срочный'], ['обычный']]);
  });

  it('рёбра барьера ПРОВЕРЯЮТСЯ валидацией, а не только станции', () => {
    const net = joinNet();
    net.joins![0]!.out = [{ to: SANDBOX_SINK, prob: 1, classes: ['сроный'] }];
    expect(validateSandbox(net).map((i) => i.text).join(' ')).toContain('класса «сроный» у источника нет');
  });

  it('маршрут на барьере переживает сохранение и загрузку', () => {
    const back = importSandbox(JSON.stringify({ net: joinNet(), positions: {} })).net;
    expect(back.joins?.[0]?.out.map((e) => e.classes)).toEqual([['срочный'], ['обычный']]);
  });

  it('битый classes у барьера — ГРОМКАЯ ошибка, а не тихая потеря', () => {
    const net = joinNet();
    (net.joins![0]!.out[0] as { classes: unknown }).classes = 'срочный';
    expect(() => importSandbox(JSON.stringify({ net, positions: {} }))).toThrow(/classes должен быть массивом строк/);
  });
});

describe('Ф54-cls: сдача челленджа считает ТУ ЖЕ систему, что видел игрок', () => {
  const rework = CHALLENGES.find((c) => (c.reworkP ?? 0) > 0)!;

  /**
   * The scene hits THE branch that the defect physics rewrites: an edge → SINK.
   *
   * Mutations SURVIVED the first version of the lock: it looked at the intake
   * station, whose edges lead to FAST/SLOW, i.e. the `e.to === SANDBOX_SINK`
   * branch was not executed in it at all. The lock stood next to the defect, not on it.
   */
  const sinkRouted = (): SandboxNet => {
    const net = routedNet(['срочный'], ['обычный']);
    net.stations.find((s) => s.id === 'FAST')!.out = [
      { to: SANDBOX_SINK, prob: 0.5, classes: ['срочный'] },
      { to: SANDBOX_SINK, prob: 0.5, classes: ['обычный'] },
    ];
    return net;
  };

  it('физика брака не стирает маршрут по классу (BLOCKER ревью)', () => {
    /*
     * Measured BEFORE the fix on `c3-rework-margin`: FAST served 3283 versus
     * 1591, ρ 0.228 versus 0.111, p95 2.941 versus 3.181 — the verdict is set
     * by p95, i.e. for a system the player did not build.
     */
    const fast = applyChallengePhysics(sinkRouted(), rework).stations.find((s) => s.id === 'FAST')!;
    // both the edge to the sink and the rework return edge keep "whom it is open to"
    const toSink = fast.out.filter((e) => e.to === SANDBOX_SINK).map((e) => e.classes);
    const back = fast.out.filter((e) => e.to === 'FAST').map((e) => e.classes);
    expect(toSink).toEqual([['срочный'], ['обычный']]);
    expect(back).toEqual([['срочный'], ['обычный']]);
  });

  it('рёбра с РАЗНЫМИ классами не сливаются в одно при пересчёте', () => {
    // the merge key is the pair (target, whom it is open to); otherwise "0.5 for urgent" and
    // "0.5 for ordinary" would collapse into one edge "1.0 for everyone"
    const fast = applyChallengePhysics(sinkRouted(), rework).stations.find((s) => s.id === 'FAST')!;
    expect(fast.out.filter((e) => e.to === SANDBOX_SINK)).toHaveLength(2);
  });

  it('физика брака не выбрасывает остальные части сети', () => {
    // forks/joins/transits/resources/rules used to be lost together with classes
    const net: SandboxNet = {
      ...routedNet(['срочный'], ['обычный']),
      rules: [{ id: 'верёвка', watch: { kind: 'queue', station: 'FAST' }, above: 5 }],
    };
    expect(applyChallengePhysics(net, rework).rules).toHaveLength(1);
  });

  it('сцена не вырождена: физика брака реально меняет рёбра', () => {
    const before = routedNet(['срочный'], ['обычный']);
    const after = applyChallengePhysics(before, rework);
    expect(JSON.stringify(after.stations)).not.toEqual(JSON.stringify(before.stations));
  });
});

describe('Ф54-cls: аналитика и рычаги при маршрутах по классу', () => {
  it('оверлей ОТКАЗЫВАЕТСЯ, а не показывает запас на стоящей станции (HIGH ревью)', () => {
    /*
     * Measured BEFORE the fix: the flow equations gave λ 0.8/0.8 with the true
     * 0.4/1.2, the overlay printed `SLOW ρ=0.800 Wq=4.000`, while the DES measured
     * `ρ=1.000, Lq=6289`. The screen said "there is a margin" where the system is stuck.
     */
    const ov = analyticOverlay(routedNet(['срочный'], ['обычный']));
    expect(ov.unavailable).toContain('НЕ знают, что часть заявок этим путём не идёт');
    expect(ov.stations).toEqual({});
  });

  it('без маршрутов по классу оверлей по-прежнему СЧИТАЕТ (отказ не проглатывает всё)', () => {
    const plain = routedNet();
    expect(analyticOverlay(plain).unavailable).toBeUndefined();
    expect(Object.keys(analyticOverlay(plain).stations).length).toBeGreaterThan(0);
  });

  it('рычаг доли на мёртвой развилке ЗАБЛОКИРОВАН с причиной (MEDIUM ревью)', () => {
    // measured: a share shift 0.5→0.7 gave a bit-identical run
    const route = listSensitivityParams(routedNet(['срочный'], ['обычный']))
      .find((p) => p.id === 'ПРИЁМ>FAST.route')!;
    expect(route.blocked).toContain('каждому типу здесь доступен ровно один выход');
  });

  it('рычаг доли ЖИВ, когда класс реально выбирает между двумя рёбрами', () => {
    // guard against "always block": the ordinary class has two available exits — the share works
    const route = listSensitivityParams(routedNet(['срочный'], undefined))
      .find((p) => p.id === 'ПРИЁМ>FAST.route')!;
    expect(route.blocked).toBeUndefined();
  });
});

/**
 * Findings along the "screen honesty" axis.
 *
 * The common class: the tool REFUSED to compute in one panel and confidently
 * asserted in another — from the very same wrong number. A refusal not spread
 * to all panels fed by one λ is worse than no refusal: it gives the impression
 * that the remaining numbers are checked.
 */
describe('Ф54-cls: панели, кормящиеся от λ уравнений потока, замолкают вместе', () => {
  /** The scene: 10 % urgent requests take the "wide" edge, 90 % ordinary ones the "narrow" edge. */
  const skewed = (): SandboxNet => ({
    source: {
      lambda: 1,
      cv: 1,
      classes: [
        { id: 'срочный', share: 0.1, priority: 1 },
        { id: 'обычный', share: 0.9, priority: 2 },
      ],
    },
    stations: [
      {
        id: 'ПРИЁМ',
        serviceMean: 0.05,
        serviceCv: 1,
        servers: 1,
        out: [
          { to: 'FAST', prob: 0.99, classes: ['срочный'] },
          { to: 'SLOW', prob: 0.01, classes: ['обычный'] },
        ],
      },
      { id: 'FAST', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      { id: 'SLOW', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
  });

  it('предупреждение о загрузке МОЛЧИТ вместо ложной тревоги на пустом узле', () => {
    /*
     * Measured BEFORE the fix: "[warn] FAST: analytic ρ=0.99 ≥ 0.95 — the node is
     * on the verge of saturation" with FAST measured at ρ=0.10, and not a word about
     * SLOW with ρ=0.90 and Wq=8.7. A false alarm on one node plus silence about the
     * real one is worse than silence about both.
     */
    const warns = validateSandbox(skewed()).filter((i) => i.severity === 'warn').map((i) => i.text);
    expect(warns.join(' ')).not.toContain('насыщения');
  });

  it('но БЕЗ маршрутов по классу предупреждение по-прежнему приходит', () => {
    // guard against "silent forever": the same overloaded node without class marking
    const plain = skewed();
    plain.stations[0]!.out = [{ to: 'FAST', prob: 1 }];
    plain.stations[1]!.serviceMean = 20;
    plain.stations[2]!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    plain.stations = plain.stations.filter((s) => s.id !== 'SLOW');
    expect(validateSandbox(plain).map((i) => i.text).join(' ')).toContain('насыщения');
  });

  it('диагноз пика ОТКАЗЫВАЕТСЯ называть узкое место и запас', () => {
    /*
     * Measured BEFORE the fix: the panel named FAST as the bottleneck
     * (ρ 0.99, "the flow can be raised to ×1.01"), while the measurement gives FAST 0.10 and
     * SLOW 0.90 — another node, a margin three times larger.
     */
    const diag = peakLoad(skewed(), { kind: 'sinusoid', base: 1, amp: 0.5, period: 100 });
    expect(diag.unavailable).toContain('Узкое место и запас были бы названы');
  });

  it('без маршрутов по классу диагноз пика СЧИТАЕТСЯ', () => {
    const plain = skewed();
    plain.stations[0]!.out = [{ to: 'FAST', prob: 1 }];
    expect(peakLoad(plain, { kind: 'sinusoid', base: 1, amp: 0.5, period: 100 }).unavailable).toBeUndefined();
  });
});

describe('Ф54-cls: ноль обслуженных объясняется ПРАВИЛЬНОЙ причиной', () => {
  it('класс, который сюда не ходит, — это маршрут, а не мощность', () => {
    // measured: the screen printed "capacity does not reach them" where the
    // person had closed the edge themselves, and sent them to fix servers
    expect(zeroServedReason(routedNet(['срочный'], ['обычный']), 'FAST', 'обычный')).toBe('no-route');
  });

  it('класс, который сюда ходит, — это уже мощность', () => {
    expect(zeroServedReason(routedNet(['срочный'], ['обычный']), 'FAST', 'срочный')).toBe('starved');
  });

  it('без маршрутов по классу причина всегда «мощность»', () => {
    expect(zeroServedReason(routedNet(), 'FAST', 'обычный')).toBe('starved');
  });
});
