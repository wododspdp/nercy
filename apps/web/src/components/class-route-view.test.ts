/**
 * Ф54-cls — МАРШРУТ ПО ТИПУ ЗАЯВКИ НА ЭКРАНЕ, в конфиге движка и в диагнозе.
 *
 * Почему замок стоит на экране, а не слоем ниже. Физику маршрута по классу
 * закрывает `packages/core/src/class-routes.test.ts` — там замер состава потока.
 * Здесь проверяется другое: что человек ВИДИТ, кому открыто ребро, что его
 * ошибку называют до кнопки «Прогон», и что аналитический эталон честно
 * отказывается, вместо того чтобы посчитать по неверным λ.
 *
 * Видимость проверяется `visibleText` — срезом тегов, а не `toContain` по
 * разметке: текст, живущий в `title` или под `<details>`, для человека,
 * читающего экран, не существует, а замок по разметке этого не различает.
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

/** Приём с развилкой: срочные — своей веткой, обычные — своей. */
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
 * Видимый текст блока «кому открыто ребро» для станции сети.
 *
 * ⚠ Компонент рендерится ПРОПСАМИ, а не через стор. Замер, стоивший этой сессии
 * получаса: `renderToStaticMarkup` в SSR читает у zustand НАЧАЛЬНОЕ состояние,
 * поэтому замок, который ставит сеть через `setState`, проверял бы дефолтную
 * сеть S1 → SINK и зеленел бы при любой разметке.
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
     * Подсветка и `title` — не ответ: человек, читающий экран, обязан прочесть,
     * КОМУ открыто ребро. Проверяется видимый текст обеих строк сразу, потому
     * что «только: срочный» без соседнего «всем» не отличает закрытое ребро от
     * общего.
     */
    expect(text).toContain('Кому открыто ребро');
    expect(text).toContain('только: срочный');
    expect(text).toContain('всем');
  });

  it('🔴 подпись стоит В СВОЕЙ строке, а не где-то в блоке', () => {
    /*
     * Найдено независимым ревью: замок сканировал ВЕСЬ блок через `toContain`,
     * и перестановка подписей между строками была ему невидима — на экране
     * закрытой объявлялась НЕ ТА ветка. Проверяется порядок появления: подпись
     * «только: срочный» обязана стоять между «→ FAST» и следующей строкой.
     */
    const text = togglesText(routedNet(['срочный'], ['обычный']), 'ПРИЁМ');
    const iFast = text.indexOf('→ FAST');
    const iSlow = text.indexOf('→ SLOW');
    const iOnlyFast = text.indexOf('только: срочный');
    const iOnlySlow = text.indexOf('только: обычный');
    // сцена не вырождена: обе строки и обе подписи реально есть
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
     * 🔴 Замок переписан после МУТАЦИИ «показывать только открытые классы»: она
     * пережила прежнюю версию, потому что сцена имела ДВА ребра — «срочный» был
     * виден в строке FAST, «обычный» в строке SLOW, и `toContain` по всему
     * блоку находил оба слова при полностью сломанном экране.
     *
     * Теперь сцена — ОДНА строка ребра, закрытого для «срочный». Имя «обычный»
     * обязано быть в ней: без кнопки класс не вернуть, и состояние выглядит
     * необратимым.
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
     * 🔴 Найдено НЕ мутацией и не тестом, а вопросом «что с жизненным циклом
     * файла»: парсер импорта работает по allow-list, и `classes` в нём не было —
     * сохранённая сеть возвращалась бы с ОБЩИМИ рёбрами. Сеть выглядит той же,
     * физика другая; ровно этот дефект в файле уже ловили на `retry`.
     */
    const net = routedNet(['срочный'], ['обычный']);
    const back = importSandbox(JSON.stringify({ net, positions: {} })).net;
    expect(back.stations[0]!.out.map((e) => e.classes)).toEqual([['срочный'], ['обычный']]);
    // и общее ребро возвращается общим, а не «списком всех»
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
    // найдено МУТАЦИЕЙ: экранная подпись «никому — ребро мёртвое» была, а
    // диагноза перед прогоном не было — человек видел бы предупреждение и
    // спокойно жал «Прогон»
    expect(texts(routedNet([], ['обычный'])).join(' ')).toContain('список классов пуст');
  });

  it('маршрут по классам в сети без классов назван ошибкой', () => {
    const net = routedNet(['срочный'], ['обычный']);
    delete (net.source as { classes?: unknown }).classes;
    expect(texts(net).join(' ')).toContain('классов у источника нет');
  });

  it('🔴 ребро с prob=0, единственное доступное классу, НЕ делает станцию недостижимой', () => {
    /*
     * Найдено ЖИВЫМ ЗАМЕРОМ в браузере (CDP), а не тестом: «+ ребро» создаёт
     * ребро с prob = 0, и сеть «срочные → FAST, обычные → SLOW» немедленно
     * получала «⛔ SLOW станция недостижима от источника», хотя движок по этому
     * ребру заявки пускает — при единственном доступном классу выходе `prob`
     * не разыгрывается вовсе.
     */
    const net = routedNet(['срочный'], ['обычный']);
    net.stations[0]!.out = [
      { to: 'FAST', prob: 1, classes: ['срочный'] },
      { to: 'SLOW', prob: 0, classes: ['обычный'] },
    ];
    expect(validateSandbox(net).map((i) => i.text).join(' ')).not.toContain('недостижима');
  });

  it('но БЕЗ классов ребро с prob=0 по-прежнему не путь', () => {
    // защита от «пропускаем всё»: обычная сеть с нулевой веткой — ошибка, как и была
    const plain = routedNet();
    plain.stations[0]!.out = [{ to: 'FAST', prob: 1 }, { to: 'SLOW', prob: 0 }];
    expect(validateSandbox(plain).map((i) => i.text).join(' ')).toContain('недостижима');
  });

  it('исправная сеть с маршрутами по классу ошибок НЕ даёт', () => {
    /*
     * Обратная сторона замка: проверка, которая ругается всегда, «ловит» любую
     * сцену и не значит ничего.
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
     * Замок против отказа-заглушки: «не показываем никогда» прошло бы верхний
     * тест и убило бы фичу Ф50-Б6 целиком. Сцена — одна станция с одним прибором,
     * где предпосылки Cobham выполнены.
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
 * Ф54-cls — находки НЕЗАВИСИМОГО РЕВЬЮ по оси «жизненный цикл конфигурации».
 *
 * Класс всех дефектов ниже один: поле `classes` живёт в модели, а операции
 * конструктора пересобирают рёбра как `{to, prob}` и МОЛЧА его теряют. Сеть
 * выглядит той же, физика другая, ошибок нет. Поэтому каждый замок проверяет не
 * «функция отработала», а что маршрут ДОЖИЛ до конца операции.
 */
describe('Ф54-cls: операции конструктора не теряют маршрут', () => {
  const clsOf = (net: SandboxNet, id = 'ПРИЁМ'): Array<string[] | undefined> =>
    net.stations.find((s) => s.id === id)!.out.map((e) => e.classes);

  it('«+ ветка» сохраняет «кому открыто» и у родителя, и у копии', () => {
    // замер ревьюера ДО починки: [["FAST",null],["SLOW",null],["S1",null]]
    const after = addBranch(routedNet(['срочный'], ['обычный']), 'ПРИЁМ');
    expect(clsOf(after)).toEqual([['срочный'], ['обычный'], undefined]);
    const copy = after.stations.find((s) => s.id !== 'ПРИЁМ' && s.out.length === 2)!;
    expect(copy.out.map((e) => e.classes)).toEqual([['срочный'], ['обычный']]);
  });

  it('удаление станции склеивает пути через ПЕРЕСЕЧЕНИЕ доступностей', () => {
    /*
     * Замер ревьюера ДО починки: удаление FAST давало
     * [["ВЫДАЧА",null],["SLOW",["обычный"]]] — «срочный» терял выделенный путь,
     * а ребро открывалось всем без единой ошибки.
     */
    const net = routedNet(['срочный'], ['обычный']);
    net.stations.push({ id: 'ВЫДАЧА', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    net.stations.find((s) => s.id === 'FAST')!.out = [{ to: 'ВЫДАЧА', prob: 1 }];
    const after = removeStation(net, 'FAST');
    expect(clsOf(after)).toEqual([['срочный'], ['обычный']]);
  });

  it('склейка несовместимых половин НЕ создаёт мёртвого ребра', () => {
    // вход «только срочные» × выход «только обычные» = путь, которым не идёт
    // никто; такое ребро не должно появляться вовсе
    const net = routedNet(['срочный'], ['обычный']);
    net.stations.push({ id: 'ВЫДАЧА', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    net.stations.find((s) => s.id === 'FAST')!.out = [{ to: 'ВЫДАЧА', prob: 1, classes: ['обычный'] }];
    const after = removeStation(net, 'FAST');
    expect(clsOf(after)).toEqual([['обычный']]);
  });
});

describe('Ф54-cls: барьер (fork/join) — маршрут доезжает и проверяется', () => {
  /** Барьер с рёбрами, размеченными по классу (так их оставляет «⑂ параллельно»). */
  const joinNet = (): SandboxNet => {
    const base = routedNet(['срочный'], ['обычный']);
    return {
      ...base,
      // ветви обязаны сходиться в барьер, иначе родитель не дождётся сборки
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
     * Замер ревьюера ДО починки: в сети `joins[0].out` имел classes, в конфиге
     * движка — `[{to:'FAST',prob:0.5},{to:'SLOW',prob:0.5}]`, валидация пуста.
     * Человек нажимал «⑂ параллельно+сборка» — ограничение исчезало молча.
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
   * Сцена бьёт в ТУ ветку, которую физика брака и переписывает: ребро → SINK.
   *
   * 🔴 Первая версия замка мутации ПЕРЕЖИЛИ: она смотрела на «ПРИЁМ», чьи рёбра
   * ведут в FAST/SLOW, то есть ветка `e.to === SANDBOX_SINK` в ней не
   * исполнялась вовсе. Замок стоял рядом с дефектом, а не на нём.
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
     * Замер ревьюера ДО починки на `c3-rework-margin`: FAST served 3283 против
     * 1591, ρ 0.228 против 0.111, p95 2.941 против 3.181 — вердикт выставляется
     * по p95, то есть за систему, которой игрок не строил.
     */
    const fast = applyChallengePhysics(sinkRouted(), rework).stations.find((s) => s.id === 'FAST')!;
    // и ребро в сток, и ребро возврата на доработку сохраняют «кому открыто»
    const toSink = fast.out.filter((e) => e.to === SANDBOX_SINK).map((e) => e.classes);
    const back = fast.out.filter((e) => e.to === 'FAST').map((e) => e.classes);
    expect(toSink).toEqual([['срочный'], ['обычный']]);
    expect(back).toEqual([['срочный'], ['обычный']]);
  });

  it('рёбра с РАЗНЫМИ классами не сливаются в одно при пересчёте', () => {
    // ключ слияния — пара (цель, кому открыто); иначе «для срочных 0.5» и «для
    // обычных 0.5» схлопнулись бы в одно ребро «для всех 1.0»
    const fast = applyChallengePhysics(sinkRouted(), rework).stations.find((s) => s.id === 'FAST')!;
    expect(fast.out.filter((e) => e.to === SANDBOX_SINK)).toHaveLength(2);
  });

  it('физика брака не выбрасывает остальные части сети', () => {
    // вместе с classes терялись forks/joins/transits/resources/rules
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
     * Замер ревьюера ДО починки: уравнения потока дали λ 0.8/0.8 при истинных
     * 0.4/1.2, оверлей печатал `SLOW ρ=0.800 Wq=4.000`, а замер DES — `ρ=1.000,
     * Lq=6289`. На экране «запас есть» там, где система стоит.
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
    // замер ревьюера: сдвиг доли 0.5→0.7 давал бит-в-бит тот же прогон
    const route = listSensitivityParams(routedNet(['срочный'], ['обычный']))
      .find((p) => p.id === 'ПРИЁМ>FAST.route')!;
    expect(route.blocked).toContain('каждому типу здесь доступен ровно один выход');
  });

  it('рычаг доли ЖИВ, когда класс реально выбирает между двумя рёбрами', () => {
    // защита от «блокируем всегда»: у обычных два доступных выхода — доля работает
    const route = listSensitivityParams(routedNet(['срочный'], undefined))
      .find((p) => p.id === 'ПРИЁМ>FAST.route')!;
    expect(route.blocked).toBeUndefined();
  });
});

/**
 * Ф54-cls — находки ВТОРОГО независимого ревью (ось «честность экрана»).
 *
 * Общий класс: инструмент ОТКАЗЫВАЛСЯ считать в одной панели и уверенно
 * утверждал в другой — из того же самого неверного числа. Отказ, который не
 * распространён на все панели, кормящиеся от одной λ, хуже отсутствия отказа:
 * он создаёт впечатление, что оставшиеся числа проверены.
 */
describe('Ф54-cls: панели, кормящиеся от λ уравнений потока, замолкают вместе', () => {
  /** Сцена ревьюера: 10 % срочных едут «широким» ребром, 90 % обычных — «узким». */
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
     * Замер ревьюера ДО починки: «[warn] FAST: аналитическая ρ=0.99 ≥ 0.95 —
     * узел на грани насыщения» при замере FAST ρ=0.10, и ни слова про SLOW с
     * ρ=0.90 и Wq=8.7. Ложная тревога на одном узле плюс молчание про
     * настоящий — хуже, чем молчание про оба.
     */
    const warns = validateSandbox(skewed()).filter((i) => i.severity === 'warn').map((i) => i.text);
    expect(warns.join(' ')).not.toContain('насыщения');
  });

  it('но БЕЗ маршрутов по классу предупреждение по-прежнему приходит', () => {
    // защита от «замолчали навсегда»: тот же перегруженный узел без разметки
    const plain = skewed();
    plain.stations[0]!.out = [{ to: 'FAST', prob: 1 }];
    plain.stations[1]!.serviceMean = 20;
    plain.stations[2]!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    plain.stations = plain.stations.filter((s) => s.id !== 'SLOW');
    expect(validateSandbox(plain).map((i) => i.text).join(' ')).toContain('насыщения');
  });

  it('диагноз пика ОТКАЗЫВАЕТСЯ называть узкое место и запас', () => {
    /*
     * Замер ревьюера ДО починки: панель называла узким местом FAST
     * (ρ 0.99, «поток можно поднять до ×1.01»), тогда как замер даёт FAST 0.10 и
     * SLOW 0.90 — узел другой, запас втрое больше.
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
    // замер ревьюера: экран печатал «до них не доходит мощность» там, где
    // человек сам закрыл ребро, и отправлял чинить приборы
    expect(zeroServedReason(routedNet(['срочный'], ['обычный']), 'FAST', 'обычный')).toBe('no-route');
  });

  it('класс, который сюда ходит, — это уже мощность', () => {
    expect(zeroServedReason(routedNet(['срочный'], ['обычный']), 'FAST', 'срочный')).toBe('starved');
  });

  it('без маршрутов по классу причина всегда «мощность»', () => {
    expect(zeroServedReason(routedNet(), 'FAST', 'обычный')).toBe('starved');
  });
});
