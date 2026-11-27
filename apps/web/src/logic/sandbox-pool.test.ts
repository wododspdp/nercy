/**
 * Ф50-Б3 — замки на ПУЛ ЛЮДЕЙ в интерфейсном слое.
 *
 * Ядро проверено в `packages/core/src/resources.test.ts`; здесь — то, что
 * человек видит и чем щёлкает: диагнозы до прогона, честный отказ аналитики,
 * рамка вместо числа и поведение переключателя.
 *
 * Главный принцип: ошибка модели обязана быть НАЗВАНА до «▶ Прогон». Ошибка,
 * прилетающая исключением из движка, выглядит как поломка инструмента, а не как
 * незаполненная модель — и человек чинит не то.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  defaultSandboxNet, validateSandbox, analyticOverlay, toNetworkCfg,
  poolFrame, shiftShare, usesResourcePool, poolIsShared, exportSandbox, importSandbox,
  estimateEventCount, removeStation, classFrame, classConservationOfMeasured, makeParallel, sourceRoute,
  classMixtureAt, overlayCaveats, conservationVerdict, conservationBreakers,
  type SandboxNet, type SandboxClass,
} from './sandbox.js';
import { simulate } from '@ops/core';
import { candidateInterventions } from './interventions.js';
import { useSandboxStore, meanDefined } from '../sandbox-store.js';

/**
 * Два этапа одной заявки (L1 → L2). Источник в конструкторе ОДИН, поэтому
 * «два направления» выражаются тандемом: через оба этапа идёт один и тот же
 * поток, и вопрос «хватит ли людей на оба» — ровно тот, ради которого фаза.
 */
function twoLines(resources: SandboxNet['resources']): SandboxNet {
  return {
    source: { lambda: 0.8, cv: 1, route: 'L1' },
    stations: [
      { id: 'L1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'L2', prob: 1 }] },
      { id: 'L2', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'SINK', prob: 1 }] },
    ],
    ...(resources ? { resources } : {}),
  };
}

/**
 * НЕЗАВИСИМЫЕ направления: распределитель D (со своими приборами) шлёт поток
 * 50/50 в две пулевые линии. Только для такой формы выведена рамка — тандем
 * (этапы одной заявки) она описывать не имеет права.
 */
function parallelLines(resources: SandboxNet['resources']): SandboxNet {
  return {
    source: { lambda: 1.6, cv: 1, route: 'D' },
    stations: [
      { id: 'D', serviceMean: 0.05, serviceCv: 1, servers: 4, out: [{ to: 'L1', prob: 0.5 }, { to: 'L2', prob: 0.5 }] },
      { id: 'L1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'SINK', prob: 1 }] },
      { id: 'L2', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'SINK', prob: 1 }] },
    ],
    ...(resources ? { resources } : {}),
  };
}

const errorsOf = (net: SandboxNet): string[] =>
  validateSandbox(net).filter((i) => i.severity === 'error').map((i) => i.text);

describe('Ф50-Б3 UI: диагноз ДО прогона, а не исключение из движка', () => {
  it('станция берёт людей из пула, но никто не умеет — ошибка названа', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1 } }]);
    expect(errorsOf(net).some((t) => t.includes('L2') && t.includes('не обслужит'))).toBe(true);
  });

  it('навык на станцию со своими приборами — ошибка (иначе навык молча мёртв)', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    delete net.stations[1]!.staffedBy;
    expect(errorsOf(net).some((t) => t.includes('навык не действует'))).toBe(true);
  });

  it('смены станции вместе с пулом — ошибка: смена принадлежит человеку', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    net.stations[0]!.staffing = { period: 24, steps: [{ until: 24, servers: 1 }] };
    expect(errorsOf(net).some((t) => t.includes('смена принадлежит человеку'))).toBe(true);
  });

  it('человек без навыков, дубликат id, id станции, скорость ≤ 0 — каждое своя ошибка', () => {
    expect(errorsOf(twoLines([
      { id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: {} },
    ])).some((t) => t.includes('нет ни одного навыка'))).toBe(true);

    expect(errorsOf(twoLines([
      { id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R1', skills: { L1: 1 } },
    ])).some((t) => t.includes('дублирующийся id человека'))).toBe(true);

    expect(errorsOf(twoLines([{ id: 'L1', skills: { L1: 1, L2: 1 } }]))
      .some((t) => t.includes('человек это не узел'))).toBe(true);

    expect(errorsOf(twoLines([{ id: 'R1', skills: { L1: 0, L2: 1 } }]))
      .some((t) => t.includes('должна быть числом > 0'))).toBe(true);
  });

  it('ступень смены человека — только 0 или 1', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    net.resources![0]!.staffing = { period: 24, steps: [{ until: 24, servers: 2 }] };
    expect(errorsOf(net).some((t) => t.includes('в смене 1 или не в смене 0'))).toBe(true);
  });

  /**
   * 🔴 Ревью-Б3 (MEDIUM): прежняя версия этого замка была ДЕКОРАЦИЕЙ — она
   * называлась «но НЕ ошибка», а сеть в ней содержала ошибку («нет навыков»),
   * чего тест не проверял. Теперь сцена честная: у человека навык ЕСТЬ, а
   * станция его не берёт — и проверяется ровно то, что заявлено.
   */
  it('люди есть, а пула нет — это ОШИБКА про мёртвый навык плюс предупреждение', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    delete net.stations[0]!.staffedBy;
    delete net.stations[1]!.staffedBy;
    const issues = validateSandbox(net);
    expect(issues.some((i) => i.severity === 'error' && i.text.includes('навык не действует'))).toBe(true);
    expect(issues.some((i) => i.severity === 'warn' && i.text.includes('пул в прогоне не участвует'))).toBe(true);
  });

  it('часть станций на своих приборах при живом пуле — предупреждение, но НЕ ошибка', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1 } }]);
    delete net.stations[1]!.staffedBy;      // L2 осталась со своими приборами
    const issues = validateSandbox(net);
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(issues.some((i) => i.severity === 'warn' && i.where === 'L2' && i.text.includes('своими приборами'))).toBe(true);
  });

  it('загрузка ПУЛА предупреждается одним числом, а не ложной ρ по станциям', () => {
    // один человек на два этапа: спрос 0.8+0.8 = 1.6 человеко-часа против 1 человека
    const net = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    const issues = validateSandbox(net);
    expect(issues.some((i) => i.severity === 'warn' && i.text.includes('загрузка ПУЛА'))).toBe(true);
    // и НЕ появляется поштучная ρ станции: приборов у неё нет
    expect(issues.some((i) => i.text.includes('аналитическая ρ='))).toBe(false);
  });
});

describe('Ф50-Б3 UI: аналитика молчит вслух', () => {
  it('люди делятся между станциями — оверлей объявляет себя недоступным', () => {
    const ov = analyticOverlay(twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]));
    expect(ov.unavailable).toBeDefined();
    expect(ov.unavailable).toMatch(/закрытой формы/);
    expect(Object.keys(ov.stations)).toEqual([]); // пустых чисел рядом с замером не будет
  });

  it('выделенные люди — числа есть, и мощность берётся ПО ЛЮДЯМ, а не по servers', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1 } }, { id: 'R2', skills: { L2: 1 } }]);
    // servers у пулевой станции не действует: ставим заведомо абсурдное число
    net.stations[0]!.servers = 99;
    const ov = analyticOverlay(net);
    expect(ov.unavailable).toBeUndefined();
    // ρ = λ·τ / (число людей) = 0.8·1/1, а не 0.8/99
    expect(ov.stations['L1']!.rho).toBeCloseTo(0.8, 9);
  });

  it('квалификация делит время обслуживания и в оверлее тоже', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 2 } }, { id: 'R2', skills: { L2: 1 } }]);
    const ov = analyticOverlay(net);
    expect(ov.stations['L1']!.rho).toBeCloseTo(0.4, 9); // вдвое быстрее — вдвое меньше загрузка
  });

  it('разная скорость ВНУТРИ станции — оверлей отказывается, а не усредняет', () => {
    const net = twoLines([
      { id: 'R1', skills: { L1: 2 } }, { id: 'R2', skills: { L1: 1 } }, { id: 'R3', skills: { L2: 1 } },
    ]);
    const ov = analyticOverlay(net);
    expect(ov.unavailable).toMatch(/РАЗНОЙ скоростью/);
  });
});

describe('Ф50-Б3 UI: рамка вместо числа', () => {
  it('без пула рамки нет вовсе (работает обычный оверлей)', () => {
    expect(poolFrame(defaultSandboxNet())).toBeNull();
  });

  it('полное объединение НЕЗАВИСИМЫХ линий — точка; частичное перекрытие — отказ', () => {
    const full = poolFrame(parallelLines([
      { id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } },
    ]));
    expect(full!.applicable).toBe(true);
    expect(full!.exactWq).not.toBeNull();

    const part = poolFrame(parallelLines([
      { id: 'R1', skills: { L1: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } },
    ]));
    expect(part!.applicable).toBe(false);
    expect(part!.reason).toMatch(/перекрываются частично/);
  });

  /**
   * 🔴 Находка ЖИВОГО замера в браузере: на тандеме панель печатала
   * «Wq = 1.78 (M/M/c), значение ТОЧНОЕ» рядом с фактическим 2.40. Формула
   * выведена для параллельных линий, а станции были ЭТАПАМИ одной заявки.
   */
  it('станции пула ОДНА ЗА ДРУГОЙ — рамка отказывается (это этапы, а не линии)', () => {
    const v = poolFrame(twoLines([
      { id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } },
    ]));
    expect(v!.applicable).toBe(false);
    expect(v!.exactWq).toBeNull();
    expect(v!.reason).toMatch(/ОДНА ЗА ДРУГОЙ/);
    // а на параллельных линиях та же конфигурация людей число даёт
    expect(poolFrame(parallelLines([
      { id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } },
    ]))!.applicable).toBe(true);
  });

  it('при сменах рамка ПРЕДУПРЕЖДАЕТ, что смен она не учитывает', () => {
    const net = parallelLines([
      { id: 'R1', skills: { L1: 1, L2: 1 }, staffing: { period: 24, steps: [{ until: 12, servers: 1 }, { until: 24, servers: 0 }] } },
      { id: 'R2', skills: { L1: 1, L2: 1 } },
    ]);
    expect(poolFrame(net)!.reason).toMatch(/Смены людей рамка НЕ учитывает/);
  });
});

/**
 * Находки НЕЗАВИСИМОГО РЕВЬЮ Б3 (2 BLOCKER, 4 HIGH, 7 MEDIUM, 4 LOW).
 * Каждая — со своим замком: без них починки держались бы на слове.
 */
describe('Ф50-Б3 ревью: BLOCKER', () => {
  it('B1: рамка не имеет права БРОСАТЬ — иначе падает весь рендер (ErrorBoundary нет)', () => {
    // сцена ревьюера: источник ведёт в fork, visitRatios бросает
    const net: SandboxNet = {
      source: { lambda: 0.8, cv: 1, route: 'FS1' },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'JS1', prob: 1 }] },
        { id: 'S1_2', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'JS1', prob: 1 }] },
      ],
      forks: [{ id: 'FS1', branches: ['S1', 'S1_2'] }],
      joins: [{ id: 'JS1', out: [{ to: 'SINK', prob: 1 }] }],
      resources: [{ id: 'R1', skills: { S1: 1, S1_2: 1 } }],
    };
    let v: ReturnType<typeof poolFrame> = null;
    expect(() => { v = poolFrame(net); }).not.toThrow();
    expect(v!.applicable).toBe(false);
    expect(v!.reason.length).toBeGreaterThan(10);   // причина названа, а не пустая строка
  });

  it('B2: разброс обслуживания cv≠1 — «ТОЧНОГО» M/M/c не бывает', () => {
    const net = parallelLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } }]);
    // при cv=1 формула законна
    expect(poolFrame(net)!.exactWq).not.toBeNull();
    // а при cv=3 — нет: замер ревьюера давал «ТОЧНОЕ 1.08» против Кингмана 5.54
    for (const s of net.stations) if (s.staffedBy === 'pool') s.serviceCv = 3;
    const v = poolFrame(net)!;
    expect(v.applicable).toBe(false);
    expect(v.exactWq).toBeNull();
    expect(v.reason).toMatch(/разброс обслуживания/);
    // и разброс ВХОДА тоже закрывает формулу
    const net2 = parallelLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } }]);
    net2.source.cv = 2;
    expect(poolFrame(net2)!.reason).toMatch(/разброс входа/);
  });
});

describe('Ф50-Б3 ревью: HIGH', () => {
  it('H1: id человека, совпадающий с ЛЮБЫМ узлом (SINK/SRC/DLQ/fork/join), — ошибка в UI', () => {
    for (const bad of ['SINK', 'SRC', 'DLQ']) {
      const net = twoLines([{ id: bad, skills: { L1: 1, L2: 1 } }]);
      expect(errorsOf(net).some((t) => t.includes('занят узлом сети'))).toBe(true);
    }
    // и служебное имя JS-прототипа тоже (ядро его пропускает — UI обязан ловить)
    expect(errorsOf(twoLines([{ id: '__proto__', skills: { L1: 1, L2: 1 } }]))
      .some((t) => t.includes('запрещён'))).toBe(true);
  });

  it('H2: расписание человека проверяется ПОЛНОСТЬЮ, а не только значением ступени', () => {
    const bad = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    bad.resources![0]!.staffing = { period: 5, steps: [{ until: 10, servers: 1 }, { until: 4, servers: 0 }] };
    expect(errorsOf(bad).some((t) => t.includes('расписание «R1»'))).toBe(true);

    const empty = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    empty.resources![0]!.staffing = { steps: [] };
    expect(errorsOf(empty).some((t) => t.includes('расписание «R1»'))).toBe(true);

    const never = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    never.resources![0]!.staffing = { period: 24, steps: [{ until: 24, servers: 0 }] };
    expect(errorsOf(never).some((t) => t.includes('расписание «R1»'))).toBe(true);
  });

  it('H3: смены ЛЮДЕЙ переводят оверлей в режим «знаю не всё»', () => {
    const net = twoLines([
      { id: 'R1', skills: { L1: 1 }, staffing: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] } },
      { id: 'R2', skills: { L2: 1 } },
    ]);
    expect(analyticOverlay(net).ignoresStaffing).toBe(true);
    // без смен флага нет — иначе он бы стоял всегда и ничего не значил
    const plain = twoLines([{ id: 'R1', skills: { L1: 1 } }, { id: 'R2', skills: { L2: 1 } }]);
    expect(analyticOverlay(plain).ignoresStaffing).toBeUndefined();
  });

  it('H4: рычаги «±1 прибор» НЕ предлагаются для станции из пула', () => {
    const pooledNet = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } }]);
    const ivs = candidateInterventions(pooledNet).map((i) => i.kind);
    expect(ivs).not.toContain('add-server');
    expect(ivs).not.toContain('remove-server');
    // положительный контроль: на станции СО СВОИМИ приборами рычаг остаётся
    const own = twoLines([{ id: 'R1', skills: { L1: 1 } }]);
    delete own.stations[1]!.staffedBy;
    own.stations[1]!.servers = 2;
    const kinds = candidateInterventions(own).map((i) => i.kind);
    expect(kinds).toContain('add-server');
    expect(kinds).toContain('remove-server');
  });
});

describe('Ф50-Б3 ревью: MEDIUM и LOW', () => {
  it('M1: cd² вниз по потоку не зависит от «недействующего» servers пулевой станции', () => {
    const build = (servers: number): SandboxNet => {
      const net = twoLines([{ id: 'R1', skills: { L1: 1 } }, { id: 'R2', skills: { L2: 1 } }]);
      /*
       * Разброс обязателен: при Cv=1 линковка Уитта даёт cd² = 1 при ЛЮБОМ
       * числе приборов, и сцена не отличала бы `cOf` от `servers` — первая
       * версия этого замка была ровно такой и мутацию не ловила.
       */
      net.stations[0]!.serviceCv = 2;
      net.stations[0]!.servers = servers;   // поле, которого при пуле «не существует»
      return net;
    };
    const a = analyticOverlay(build(1)).stations['L2']!;
    const b = analyticOverlay(build(16)).stations['L2']!;
    expect(b.wq).toBe(a.wq);
    expect(b.ca2).toBe(a.ca2);
  });

  it('M5: рамка предупреждает про буфер — при блокировке пул может быть ХУЖЕ раздельных', () => {
    const net = parallelLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } }]);
    expect(poolFrame(net)!.reason).not.toMatch(/конечный буфер/);
    net.stations[1]!.inputCap = 1;   // у линии появился конечный буфер
    const v = poolFrame(net)!;
    expect(v.reason).toMatch(/конечный буфер/);
    expect(v.reason).toMatch(/ХУЖЕ раздельных/);
  });

  it('M3: reachable ходит через fork/join — станции за барьером не «независимы»', () => {
    const net: SandboxNet = {
      source: { lambda: 0.8, cv: 1, route: 'A' },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'F1', prob: 1 }] },
        { id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'J1', prob: 1 }] },
        { id: 'C', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'J1', prob: 1 }] },
        { id: 'D', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'SINK', prob: 1 }] },
      ],
      forks: [{ id: 'F1', branches: ['B', 'C'] }],
      joins: [{ id: 'J1', out: [{ to: 'D', prob: 1 }] }],
      resources: [{ id: 'R1', skills: { A: 1, D: 1 } }],
    };
    // A и D разделены барьером, но это ЭТАПЫ одной заявки, а не линии
    expect(poolFrame(net)!.reason).toMatch(/ОДНА ЗА ДРУГОЙ/);
  });

  it('M7: пересменки ЛЮДЕЙ входят в бюджет событий', () => {
    const plain = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    const shifted = twoLines([{
      id: 'R1',
      skills: { L1: 1, L2: 1 },
      staffing: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] },
    }]);
    expect(estimateEventCount(shifted, 24000, 5)).toBeGreaterThan(estimateEventCount(plain, 24000, 5));
  });

  it('L4: битый resources в JSON падает, а не игнорируется молча', () => {
    const net = parallelLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    const raw = JSON.parse(exportSandbox(net)) as { net: Record<string, unknown> };
    raw.net['resources'] = { R1: { L1: 1 } };   // объект вместо массива
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/ожидался массив/);
  });
});

describe('Ф50-Б4 UI: многозадачность и цена переключения', () => {
  const multi = (concurrency?: number, switchCost?: number): SandboxNet =>
    twoLines([{
      id: 'R1',
      skills: { L1: 1, L2: 1 },
      ...(concurrency !== undefined ? { concurrency } : {}),
      ...(switchCost !== undefined ? { switchCost } : {}),
    }]);

  it('диагноз ДО прогона: дробные дела, отрицательная цена, цена при одном деле', () => {
    expect(errorsOf(multi(1.5))).toContainEqual(expect.stringContaining('нужно целое ≥ 1'));
    expect(errorsOf(multi(0))).toContainEqual(expect.stringContaining('нужно целое ≥ 1'));
    expect(errorsOf(multi(3, -1))).toContainEqual(expect.stringContaining('нужно число ≥ 0'));
    expect(errorsOf(multi(1, 0.5))).toContainEqual(expect.stringContaining('переключаться не с чего'));
    // а законная конфигурация проходит молча
    expect(errorsOf(multi(5, 0.2))).toEqual([]);
  });

  it('в движок едет только ЗАДАННАЯ многозадачность (условность полей)', () => {
    expect(toNetworkCfg(multi()).resources![0]!.concurrency).toBeUndefined();
    expect(toNetworkCfg(multi(1)).resources![0]!.concurrency).toBeUndefined();   // 1 = как прежде
    expect(toNetworkCfg(multi(5)).resources![0]!.concurrency).toBe(5);
    expect(toNetworkCfg(multi(5, 0.3)).resources![0]!.switchCost).toBe(0.3);
  });

  it('круг через JSON не теряет ни дел в руках, ни цены подхвата', () => {
    const net = multi(5, 0.3);
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.resources![0]!.concurrency).toBe(5);
    expect(back.resources![0]!.switchCost).toBe(0.3);
  });

  /**
   * 🔴 Ревью Б4 (HIGH): оверлей не смотрел на многозадачность и печатал Кингмана
   * (FCFS) рядом с PS-замером — при пяти делах в руках формула давала ожидание,
   * которого в системе нет, и молчала об этом.
   */
  it('многозадачность переводит оверлей в «числа НЕТ» с причиной', () => {
    /*
     * Человек ВЫДЕЛЕН одной станции: иначе сработал бы гейт разделяемого пула
     * (Б3), и замок проверял бы не то, что заявлено в названии.
     */
    const one = (concurrency?: number): SandboxNet =>
      twoLines([{ id: 'R1', skills: { L1: 1 } }, { id: 'R2', skills: { L2: 1 }, ...(concurrency ? { concurrency } : {}) }]);
    const ov = analyticOverlay(one(5));
    expect(ov.unavailable).toMatch(/processor sharing/);
    expect(Object.keys(ov.stations)).toEqual([]);
    // положительный контроль: без многозадачности оверлей по-прежнему считает
    expect(analyticOverlay(one()).unavailable).toBeUndefined();
    expect(analyticOverlay(one(1)).unavailable).toBeUndefined();
  });

  it('переключатель в сторе: 1 дело стирает цену, правка сбрасывает результат', () => {
    useSandboxStore.getState().reset();
    useSandboxStore.getState().addResource();
    useSandboxStore.getState().setMultitask('R1', { concurrency: 4 });
    useSandboxStore.getState().setMultitask('R1', { switchCost: 0.5 });
    expect(useSandboxStore.getState().net.resources![0]!.concurrency).toBe(4);
    expect(useSandboxStore.getState().net.resources![0]!.switchCost).toBe(0.5);
    const fake = { leadP95: 1 } as never;
    useSandboxStore.setState({ result: fake });
    // возврат к одному делу убирает цену: платить стало не за что
    useSandboxStore.getState().setMultitask('R1', { concurrency: 1 });
    expect(useSandboxStore.getState().net.resources![0]!.concurrency).toBeUndefined();
    expect(useSandboxStore.getState().net.resources![0]!.switchCost).toBeUndefined();
    expect(useSandboxStore.getState().result).toBeNull();   // это физика, не косметика
    expect(validateSandbox(useSandboxStore.getState().net).filter((i) => i.severity === 'error')).toEqual([]);
  });
});

describe('Ф50-Б6 UI: классы заявок и приоритеты', () => {
  const withClasses = (patch: Partial<SandboxClass>[] = []): SandboxNet => {
    const net = defaultSandboxNet();
    net.source.lambda = 0.8;
    net.source.classes = [
      { id: 'важный', share: 0.25, priority: 1, ...patch[0] },
      { id: 'обычный', share: 0.75, priority: 2, ...patch[1] },
    ];
    return net;
  };

  it('диагноз ДО прогона: доля ≤ 0, пустой список; одинаковый приоритет — НЕ ошибка (У5: движок В5 — общий уровень)', () => {
    expect(errorsOf(withClasses([{}, { priority: 1 }]))).toEqual([]);
    expect(errorsOf(withClasses([{ share: 0 }]))).toContainEqual(expect.stringContaining('доля должна быть числом > 0'));
    const empty = withClasses();
    empty.source.classes = [];
    expect(errorsOf(empty)).toContainEqual(expect.stringContaining('пустым списком'));
    expect(errorsOf(withClasses())).toEqual([]);
  });

  it('классы доезжают до движка и МЕНЯЮТ дисциплину', () => {
    const cfg = toNetworkCfg(withClasses());
    const src = cfg.nodes[0] as { classes?: Array<{ id: string; priority: number }> };
    expect(src.classes).toHaveLength(2);
    expect(src.classes![0]!.priority).toBe(1);
    // без классов поля нет (условность)
    expect((toNetworkCfg(defaultSandboxNet()).nodes[0] as { classes?: unknown }).classes).toBeUndefined();
    // и замер показывает разрез по классам
    const r = simulate(cfg, { seed: 9, warmup: 3000, horizon: 43000 });
    const byClass = r.stations[0]!.byClass!;
    expect(byClass).toHaveLength(2);
    expect(byClass[0]!.Wq).toBeLessThan(byClass[1]!.Wq / 2);   // важный ждёт заметно меньше
  });

  /**
   * 🔴 ТРЕТЬЕ РЕВЬЮ: прежняя версия этого замка была ЦИРКУЛЯРНОЙ.
   *
   * Стояло `expect(frame.conservation.gap).toBeLessThan(1e-9)` — но `gap`
   * считается на ожиданиях, которые Cobham сам же и выдал, а для Cobham
   * тождество выполняется всегда (замер ревьюера: 2.78e-16). Такой замок не
   * упадёт ни от какой мутации внутри формулы: она поедет вместе с проверкой.
   *
   * Заменено на ДВА независимых утверждения: инвариант сверяется с числом,
   * посчитанным ЗДЕСЬ по определению, а «проверка вообще что-то проверяет»
   * доказывается заведомо ЛОЖНЫМИ ожиданиями.
   */
  it('эталон Cobham и закон сохранения считаются для UI-сети', () => {
    const net = withClasses();
    const frame = classFrame(net)!;
    expect(frame.cobham!.classes[0]!.Wq).toBeLessThan(frame.cobham!.classes[1]!.Wq);
    expect(frame.conservation!.applicable).toBe(true);

    /*
     * λ=0.8, τ=1, cv=1 у обоих классов → ρ=0.8, R = Σ λ_k·τ²(cv²+1)/2 = 0.8,
     * инвариант ρR/(1−ρ) = 0.8·0.8/0.2 = 3.2. Число посчитано на бумаге, а не
     * взято из проверяемой функции.
     */
    expect(frame.conservation!.invariant).toBeCloseTo(3.2, 9);
    expect(frame.cobham!.residual).toBeCloseTo(0.8, 9);

    // и на ЛОЖНЫХ ожиданиях невязка велика — иначе проверка пустая
    const ложь = classConservationOfMeasured(net, { важный: 0, обычный: 0 })!;
    expect(ложь.gap).toBeCloseTo(1, 9);

    // без классов рамки нет вовсе
    expect(classFrame(defaultSandboxNet())).toBeNull();
  });

  /**
   * 🔴 Ф50-Б6, BLOCKER второго ревью: ОТКАЗ С ПРИЧИНОЙ ВМЕСТО ИСКЛЮЧЕНИЯ В РЕНДЕР.
   *
   * На форк-сети вход источника — расщепитель, а не станция, и `visitRatios`
   * бросал «вход источника не найден среди станций». Бросок происходил внутри
   * `ClassResults` → БЕЛЫЙ ЭКРАН вместо панели результатов. `analyticOverlay`
   * этот случай гардил, `classFrame` — нет.
   *
   * Замок держит ДВА разных утверждения, и оба нужны:
   *   1. не бросает (иначе рендер падает);
   *   2. отказ НАЗВАН словами (иначе пустое место читается как «всё хорошо» —
   *      это прямой запрет фазы, а `null` здесь означал бы «классов нет»).
   */
  it('форк-сеть: эталон по классам ОТКАЗЫВАЕТСЯ с причиной, а не бросает в рендер', () => {
    const base = withClasses();
    const fork = makeParallel(base, sourceRoute(base), 2);
    expect(fork.forks, 'сцена обязана быть форковой, иначе замок вырожден').toBeDefined();

    const frame = (() => {
      try {
        return classFrame(fork);
      } catch (e) {
        return { threw: String(e) };
      }
    })();
    expect(frame, 'классы есть — это не «рамки нет вовсе»').not.toBeNull();
    expect(frame).not.toHaveProperty('threw');
    const f = frame as { unavailable?: string; cobham?: unknown };
    expect(f.unavailable, 'отказ обязан быть НАЗВАН').toEqual(expect.stringMatching(/барьер|fork/i));
    expect(f.cobham, 'числа при отказе быть не должно').toBeUndefined();

    // тот же гард на второй двери: панель зовёт и эту функцию тоже
    const cons = classConservationOfMeasured(fork, { важный: 1, обычный: 2 });
    expect(cons).not.toBeNull();
    expect(cons!.applicable).toBe(false);
    expect(cons!.reason).toEqual(expect.stringMatching(/барьер|fork/i));

    // и НЕ форковая сеть с теми же классами по-прежнему считается — отказ не тотальный
    expect(classFrame(withClasses())!.cobham).toBeDefined();
  });

  it('закон сохранения проверяется на ЗАМЕРЕННЫХ ожиданиях (не на формуле)', () => {
    const net = withClasses();
    /*
     * ТОЧНАЯ проверка инварианта живёт в ядре (`classes.test.ts`, экспоненциальные
     * распределения, невязка < 5%). Здесь сеть идёт через `toNetworkCfg`, то есть
     * с логнормальными распределениями, и на одном сиде невязка доходит до 8% —
     * это шум замера. Замок UI проверяет ПРОВОДКУ: что закон вообще считается по
     * замеренным ожиданиям и даёт осмысленное число, а не подгоняет порог.
     */
    const r = simulate(toNetworkCfg(net), { seed: 9, warmup: 5000, horizon: 105000 });
    const wq: Record<string, number> = {};
    for (const c of r.stations[0]!.byClass!) wq[c.id] = c.Wq;
    const check = classConservationOfMeasured(net, wq)!;
    expect(check.applicable).toBe(true);
    expect(check.gap).toBeLessThan(0.15);
    // и на заведомо ложных ожиданиях невязка велика — иначе проверка пустая
    expect(classConservationOfMeasured(net, { важный: 0, обычный: 0 })!.gap).toBeCloseTo(1, 6);
  });

  /**
   * 🔴 Ревью Б6 (HIGH, найдено внешним ревьюером): `cv` для своего распределения
   * класса брался у ПЕРВОЙ станции массива, а не у станции МАРШРУТА. На сети,
   * где вход не в `stations[0]`, движок получал чужой разброс (E[S²] = 5 вместо
   * 1), аналитика считала по правильному, и расхождение читалось как «шум».
   */
  it('cv класса берётся у станции МАРШРУТА, а не у первой в списке', () => {
    const net: SandboxNet = {
      source: { lambda: 0.6, cv: 1, route: 'S2', classes: [
        { id: 'важный', share: 0.3, priority: 1, serviceMean: 1 },
        { id: 'обычный', share: 0.7, priority: 2, serviceMean: 1 },
      ] },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 2, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 0.25, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    const src = toNetworkCfg(net).nodes[0] as { classes: Array<{ service?: { cv: number } }> };
    // маршрут ведёт в S2 → cv обязан быть 0.25, а не 2 от «первой» станции
    expect(src.classes[0]!.service!.cv).toBe(0.25);
    // и аналитика считает по тому же cv — иначе сравнение шло бы по разной физике
    expect(classFrame(net)!.cobham!.residual).toBeCloseTo(
      0.6 * 1 * (0.25 * 0.25 + 1) / 2, 12,
    );
  });

  it('свой РАЗБРОС класса задаётся и переживает круг через JSON', () => {
    const net = withClasses([{ serviceMean: 0.5, serviceCv: 3 }]);
    const src = toNetworkCfg(net).nodes[0] as { classes: Array<{ service?: { mean: number; cv: number } }> };
    expect(src.classes[0]!.service).toEqual({ kind: 'lognormal', mean: 0.5, cv: 3 });
    expect(importSandbox(exportSandbox(net)).net.source.classes).toEqual(net.source.classes);
    /*
     * Разброс класса входит во ВТОРОЙ МОМЕНТ: E[S²] = mean²(cv²+1). Сравниваем
     * ОДИН и тот же класс при cv=3 и cv=0 — вклад в остаточную работу обязан
     * различаться в (9+1)/(0+1) = 10 раз.
     */
    const spread3 = classFrame(withClasses([{ serviceMean: 0.5, serviceCv: 3 }]))!.cobham!.residual;
    const spread0 = classFrame(withClasses([{ serviceMean: 0.5, serviceCv: 0 }]))!.cobham!.residual;
    const lam = 0.8 * 0.25;                       // λ важного класса
    expect(spread3 - spread0).toBeCloseTo(lam * (0.25 * 10 - 0.25 * 1) / 2, 12);
  });

  /**
   * 🔴 Ф50-Б6 (HIGH второго ревью): ОВЕРЛЕЙ ОБЯЗАН СЧИТАТЬ СМЕСЬ ПО КЛАССАМ.
   *
   * Он брал τ станции и не знал про своё время классов. Ложь замером: классы
   * {0.25 @ τ=0.2} и {0.75 @ τ=2} при λ=0.8 — реальная работа 1.55, то есть
   * ρ=1.24, система СТОИТ. Экран показывал ρ=0.80 / Wq=4.00, и `validateSandbox`
   * молчал: его порог считал по тому же τ станции.
   *
   * Сверка идёт с ЗАМЕРОМ DES и с ЧИСЛОМ, посчитанным в самом тесте по
   * определению смеси — не с выводом проверяемой функции.
   */
  const bimodal = (lambda: number): SandboxNet => {
    const net = defaultSandboxNet();
    net.source.lambda = lambda;
    net.source.classes = [
      { id: 'важный', share: 0.25, priority: 1, serviceMean: 0.2 },
      { id: 'обычный', share: 0.75, priority: 2, serviceMean: 2 },
    ];
    return net;
  };

  it('смесь считается по МОМЕНТАМ: τ=1.55 и cv из E[S²], а не τ станции', () => {
    const net = bimodal(0.8);
    const entry = net.stations.find((s) => s.id === sourceRoute(net))!;
    expect(entry.serviceMean).toBe(1);          // у станции своё τ=1 — и оно тут не при чём
    const mix = classMixtureAt(net, entry)!;
    // независимый пересчёт по определению, а не вызов той же функции
    const m1 = 0.25 * 0.2 + 0.75 * 2;
    const m2 = 0.25 * 0.2 * 0.2 * 2 + 0.75 * 2 * 2 * 2;   // τ²(cv²+1), cv=1 у обоих
    expect(mix.mean).toBeCloseTo(m1, 12);
    expect(mix.mean).toBeCloseTo(1.55, 12);
    expect(mix.cv).toBeCloseTo(Math.sqrt(m2 / (m1 * m1) - 1), 12);
    // смесь двух классов с cv=1 каждый даёт cv БОЛЬШЕ единицы — это бимодальность
    expect(mix.cv).toBeGreaterThan(1.2);
    // без классов смеси нет вовсе
    expect(classMixtureAt(defaultSandboxNet(), entry)).toBeNull();
  });

  /**
   * 🔴 ТРЕТЬЕ РЕВЬЮ: конъюнкт «у класса задан ТОЛЬКО cv» не был заперт НИГДЕ.
   *
   * Правило «есть ли у класса своё время» продублировано в ТРЁХ местах
   * (`toNetworkCfg`, `classMixtureAt`, `buildPriorityClasses`), и ни одна сцена
   * не создавала класс, у которого задан один `serviceCv`. Мутация «убрать
   * `|| c.serviceCv !== undefined` в двух из трёх» была бы зелёной, а разъезд
   * реален: движок считал бы одну физику, аналитика — другую.
   */
  it('класс, у которого задан ТОЛЬКО cv: движок и аналитика считают ОДНО И ТО ЖЕ', () => {
    const net = defaultSandboxNet();
    net.source.lambda = 0.6;
    net.source.classes = [
      { id: 'ровный', share: 0.5, priority: 1, serviceCv: 0.25 },
      { id: 'рваный', share: 0.5, priority: 2, serviceCv: 3 },
    ];
    const entry = net.stations.find((s) => s.id === sourceRoute(net))!;
    // у класса своё время НЕ задано → mean наследуется от станции входа (τ=1)
    const src = toNetworkCfg(net).nodes[0] as { classes: Array<{ service?: { mean: number; cv: number } }> };
    expect(src.classes[0]!.service).toEqual({ kind: 'lognormal', mean: entry.serviceMean, cv: 0.25 });
    expect(src.classes[1]!.service).toEqual({ kind: 'lognormal', mean: entry.serviceMean, cv: 3 });

    // смесь считает ТО ЖЕ САМОЕ: τ=1, а второй момент — по своим cv классов
    const mix = classMixtureAt(net, entry)!;
    const m2 = 0.5 * 1 * (0.25 * 0.25 + 1) + 0.5 * 1 * (3 * 3 + 1);
    expect(mix.mean).toBeCloseTo(1, 12);
    expect(mix.cv).toBeCloseTo(Math.sqrt(m2 - 1), 12);
    // и эталон по классам берёт те же cv (иначе R разъедется с движком)
    const cob = classFrame(net)!.cobham!;
    expect(cob.residual).toBeCloseTo((0.3 * (0.0625 + 1) + 0.3 * (9 + 1)) / 2, 12);

    // ЗАМЕР подтверждает: ρ сходится с оверлеем (τ смеси = 1, а не 2.24 и не 0)
    const des = simulate(toNetworkCfg(net), { seed: 5150, warmup: 5000, horizon: 105000 })
      .stations.find((s) => s.id === entry.id)!;
    expect(Math.abs(analyticOverlay(net).stations[entry.id]!.rho - des.rho) / des.rho).toBeLessThan(0.03);
  });

  it('ρ оверлея сходится с ЗАМЕРОМ DES (λ=0.4) — было бы 0.4 вместо 0.62', () => {
    const net = bimodal(0.4);
    const entry = sourceRoute(net);
    const ov = analyticOverlay(net);
    const des = simulate(toNetworkCfg(net), { seed: 5150, warmup: 5000, horizon: 105000 })
      .stations.find((s) => s.id === entry)!;
    expect(ov.stations[entry]!.rho).toBeCloseTo(0.62, 6);     // 0.4 × 1.55
    expect(des.rho).toBeGreaterThan(0.60);                    // замер: 0.6224
    expect(Math.abs(ov.stations[entry]!.rho - des.rho) / des.rho).toBeLessThan(0.02);
  });

  it('λ=0.8: оверлей ОБЪЯВЛЯЕТ перегрузку, и валидатор больше не молчит', () => {
    const net = bimodal(0.8);
    const entry = sourceRoute(net);
    const ov = analyticOverlay(net);
    expect(ov.stations[entry]!.rho).toBeCloseTo(1.24, 6);
    expect(ov.stations[entry]!.wq).toBe(Number.POSITIVE_INFINITY);
    // а DES на этой сцене стоит: ρ упирается в 1, ожидание в тысячах
    const des = simulate(toNetworkCfg(net), { seed: 5150, warmup: 5000, horizon: 105000 })
      .stations.find((s) => s.id === entry)!;
    expect(des.rho).toBeGreaterThan(0.999);
    expect(des.Wq).toBeGreaterThan(1000);                     // замер: 7779.7
    // порог перегрузки считается по ТОЙ ЖЕ смеси — иначе проверка проверяла бы себя
    expect(validateSandbox(net).map((i) => i.text))
      .toContainEqual(expect.stringContaining('ρ=1.24'));
  });

  it('оверлей ПРИЗНАЁТ, что показывает агрегат, а не ожидание класса', () => {
    expect(analyticOverlay(withClasses()).aggregatesClasses).toBe(true);
    expect(analyticOverlay(defaultSandboxNet()).aggregatesClasses).toBeUndefined();
  });

  /**
   * 🔴 Ф50-Б6 (MEDIUM второго ревью): ЭТАЛОН СТРОИТСЯ ПОД СВОЮ СТАНЦИЮ.
   *
   * Раньше `buildPriorityClasses` зашивал станцию ВХОДА, а панель применяла
   * результат к любой станции с классами. На тандеме это давало чудовищную
   * невязку на второй станции — и читалось как «закон сохранения не работает»,
   * хотя не работало СРАВНЕНИЕ: у S2 своя λ (коэффициент посещений) и своё τ.
   */
  const tandemClasses = (): SandboxNet => ({
    source: {
      lambda: 0.6,
      cv: 1,
      route: 'S1',
      classes: [
        { id: 'важный', share: 0.3, priority: 1 },
        { id: 'обычный', share: 0.7, priority: 2 },
      ],
    },
    stations: [
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
    ],
  });

  it('на тандеме закон проверяется ПО СВОЕЙ станции: 88.7% → 20.9%', () => {
    const net = tandemClasses();
    const r = simulate(toNetworkCfg(net), { seed: 5150, warmup: 5000, horizon: 205000 });
    const s2 = r.stations.find((s) => s.id === 'S2')!;
    const wq: Record<string, number> = {};
    for (const c of s2.byClass!) wq[c.id] = c.Wq;

    const свой = classConservationOfMeasured(net, wq, 'S2')!;
    const поВходу = classConservationOfMeasured(net, wq, 'S1')!;
    expect(свой.applicable).toBe(true);
    expect(поВходу.applicable).toBe(true);
    // замер: 20.9% против 88.7% — эталон чужой станции хуже в разы
    expect(свой.gap).toBeLessThan(0.30);
    expect(поВходу.gap).toBeGreaterThan(0.7);
    expect(свой.gap).toBeLessThan(поВходу.gap / 3);
    // и τ класса на S2 берётся у S2 (0.5), а не у станции входа (1)
    const cob = classFrame(net, 'S2')!.cobham!;
    expect(cob.rho).toBeCloseTo(0.6 * 0.5, 9);
    expect(classFrame(net, 'S1')!.cobham!.rho).toBeCloseTo(0.6 * 1, 9);
  });

  /**
   * 🔴 BLOCKER ТРЕТЬЕГО РЕВЬЮ: Cobham — формула ОДНОГО прибора.
   *
   * Отказ смотрел только на вердикт оверлея, и `servers > 1` туда не попадал:
   * эталон считался по M/G/1 и объявлял ГОЛОДАНИЕ на классе, который движок
   * обслуживал сотнями тысяч раз. Все сцены с классами имели `servers = 1` —
   * вырожденная сцена, четвёртая за фазу.
   *
   * Замок держит сцену, где ошибка КАЧЕСТВЕННАЯ, а не на проценты: при c=2
   * Cobham давал ρ=1.20 против DES 0.603.
   */
  const multiServer = (servers: number): SandboxNet => ({
    source: {
      lambda: 0.6 * servers,
      cv: 1,
      route: 'S1',
      classes: [
        { id: 'важный', share: 0.25, priority: 1 },
        { id: 'обычный', share: 0.75, priority: 2 },
      ],
    },
    stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers, out: [{ to: 'SINK', prob: 1 }] }],
  });

  it('servers > 1: эталон по классам ОТКАЗЫВАЕТСЯ — M/G/1 тут другая система', () => {
    // на одном приборе он по-прежнему считается и сходится с замером
    const one = classFrame(multiServer(1))!;
    expect(one.unavailable).toBeUndefined();
    expect(one.cobham!.rho).toBeCloseTo(0.6, 9);

    for (const c of [2, 4]) {
      const f = classFrame(multiServer(c))!;
      expect(f.unavailable, `servers=${c}`).toEqual(expect.stringMatching(/прибора|M\/G\/1/));
      expect(f.cobham, `servers=${c}: числа быть не должно`).toBeUndefined();
      // и закон сохранения на той же сцене тоже отказывается, а не печатает невязку
      expect(classConservationOfMeasured(multiServer(c), { важный: 1, обычный: 2 })!.applicable).toBe(false);
    }

    /*
     * ПОЧЕМУ ЭТО НЕ ПРИДИРКА, а качественная ошибка: замер (сид 5150, окно
     * 220000) при c=2 давал DES ρ=0.603 и «обычный» Wq=0.564 при 180 557
     * обслуженных, а M/G/1-формула на тех же входных — ρ=1.20 и ГОЛОДАНИЕ.
     */
    const st = simulate(toNetworkCfg(multiServer(2)), { seed: 5150, warmup: 20000, horizon: 220000 })
      .stations[0]!;
    const low = st.byClass!.find((c) => c.id === 'обычный')!;
    expect(st.rho).toBeLessThan(0.7);
    expect(low.served).toBeGreaterThan(100000);
    expect(Number.isFinite(low.Wq)).toBe(true);
  });

  /**
   * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ: за конъюнктом `staffedBy !== 'pool'` пряталась НАСТОЯЩАЯ
   * дыра. У пулевой станции поле `servers` не действует, поэтому проверка по
   * нему пропускала станцию, на которой работают ДВОЕ, — а это ровно такая же
   * многосерверная система, и M/G/1 к ней так же неприменим.
   *
   * Замок держит ОБЕ стороны: один человек — эталон считается, двое — отказ.
   * Односторонний замок не отличал бы «конъюнкт работает» от «отказ всегда».
   */
  const poolNet = (people: number): SandboxNet => ({
    source: {
      lambda: 0.5 * people,
      cv: 1,
      route: 'P',
      classes: [
        { id: 'важный', share: 0.3, priority: 1 },
        { id: 'обычный', share: 0.7, priority: 2 },
      ],
    },
    // servers намеренно абсурдный: у пулевой станции он не действует вовсе
    stations: [{ id: 'P', serviceMean: 1, serviceCv: 1, servers: 9, staffedBy: 'pool', out: [{ to: 'SINK', prob: 1 }] }],
    resources: Array.from({ length: people }, (_, i) => ({ id: `R${i + 1}`, skills: { P: 1 } })),
  });

  it('пул: ОДИН человек — эталон считается; ДВОЕ — отказ (servers тут ни при чём)', () => {
    const один = classFrame(poolNet(1))!;
    expect(один.unavailable, 'при одном человеке это честный M/G/1').toBeUndefined();
    expect(один.cobham!.rho).toBeCloseTo(0.5, 9);

    const двое = classFrame(poolNet(2))!;
    expect(двое.unavailable).toEqual(expect.stringMatching(/2 человека|M\/G\/1/));
    expect(двое.cobham).toBeUndefined();
  });

  it('расписание смен: эталон по классам тоже ОТКАЗЫВАЕТСЯ', () => {
    const net = multiServer(1);
    net.stations[0]!.staffing = { period: 24, steps: [{ until: 12, servers: 1 }, { until: 24, servers: 0 }] };
    const f = classFrame(net)!;
    expect(f.unavailable).toEqual(expect.stringMatching(/расписание смен|во времени/));
    expect(f.cobham).toBeUndefined();
  });

  /**
   * 🔴 Ф50-Б6: интерфейс показывает ТОЛЬКО сверенный с движком эталон.
   *
   * `preemptiveResumeWq` формулу имеет, а физики в движке — нет; именно там жила
   * ложная теорема. Замок не даёт подсунуть непроверенное число в панель молча:
   * чтобы это сделать, придётся снять его СОЗНАТЕЛЬНО.
   */
  it('панель берёт эталон, помеченный как сверенный с движком', () => {
    const f = classFrame(withClasses())!;
    expect(f.cobham!.verifiedAgainstEngine).toBe(true);
    expect(f.cobham!.discipline).toBe('non-preemptive');
  });

  /**
   * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ (ось «мутации»), ДВА BLOCKER: сцена тандема была ВЫРОЖДЕНА
   * СРАЗУ ПО ДВУМ ОСЯМ, и «эталон строится под свою станцию» проверялся только
   * по τ.
   *
   *   • у тандема `prob = 1`, значит коэффициент посещений S2 тождественно 1 и
   *     `lam[S2] === lam[S1]` — подмена λ станции на λ входа НИЧЕГО не меняла;
   *   • у всех станций во всех сценах `serviceCv = 1` — подмена cv станции на cv
   *     входа тоже не меняла ничего.
   *
   * Обе мутации выживали на ПОЛНОМ наборе. Числа (сид 5150, окно 205000):
   *   λ по входу вместо своей → ρ(S2) 0.120 → **0.300** (DES даёт 0.1201);
   *   cv по входу вместо своего → остаточная работа 0.300 → **0.060**, невязка
   *   15.1% → **324.6%**, вердикт 🟡 → 🔴.
   *
   * Пятый раз за фазу замок держался на вырожденной сцене.
   */
  const splitNet = (cvS2 = 1): SandboxNet => ({
    source: {
      lambda: 0.6,
      cv: 1,
      route: 'S1',
      classes: [
        { id: 'важный', share: 0.3, priority: 1 },
        { id: 'обычный', share: 0.7, priority: 2 },
      ],
    },
    stations: [
      // ⚠ prob=0.4, а НЕ 1: только так коэффициент посещений S2 отличается от единицы
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0.4 }, { to: 'SINK', prob: 0.6 }] },
      { id: 'S2', serviceMean: 0.5, serviceCv: cvS2, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
    ],
  });

  it('λ эталона берётся у СВОЕЙ станции: prob=0.4 даёт ρ 0.12, а не 0.30', () => {
    const net = splitNet();
    const s2 = classFrame(net, 'S2')!.cobham!;
    // λ(S2) = 0.6 × 0.4 = 0.24; ρ = 0.24 × 0.5 = 0.12. По входу вышло бы 0.6×0.5 = 0.30
    expect(s2.rho).toBeCloseTo(0.12, 9);
    expect(s2.rho).not.toBeCloseTo(0.30, 2);
    // и это сходится с ЗАМЕРОМ, а не только само с собой
    const des = simulate(toNetworkCfg(net), { seed: 5150, warmup: 5000, horizon: 205000 })
      .stations.find((s) => s.id === 'S2')!;
    expect(Math.abs(s2.rho - des.rho) / des.rho).toBeLessThan(0.02);   // замер: 0.1201
    // у станции входа своя λ — 0.6, а не 0.24
    expect(classFrame(net, 'S1')!.cobham!.rho).toBeCloseTo(0.6, 9);
  });

  it('cv эталона берётся у СВОЕЙ станции: разный разброс — разная остаточная работа', () => {
    const ровно = classFrame(splitNet(1), 'S2')!.cobham!.residual;
    const рвано = classFrame(splitNet(3), 'S2')!.cobham!.residual;
    // R = Σ λ_k·τ²(cv²+1)/2 — при cv=3 второй момент в (9+1)/(1+1) = 5 раз больше
    expect(рвано / ровно).toBeCloseTo(5, 9);
    // и смесь для оверлея тоже видит cv СВОЕЙ станции, а не входа
    const st2 = splitNet(3).stations.find((s) => s.id === 'S2')!;
    expect(classMixtureAt(splitNet(3), st2)!.cv).toBeCloseTo(3, 9);
  });

  /**
   * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ (HIGH): НОРМИРОВКА ДОЛЕЙ не заперта ни в одном из ДВУХ мест.
   *
   * Конструктор доли не нормирует — человек вправе написать 1 и 3. Мутация
   * `total = 1` выживала и в `buildPriorityClasses`, и в `classMixtureAt`:
   * суммарная ρ 0.600 → **2.400**, и экран печатал «ГОЛОДАЕТ» на системе,
   * загруженной на 60%.
   */
  it('доли нормируются: 1 и 3 — это 25/75, а не 100/300', () => {
    const net = defaultSandboxNet();
    net.source.lambda = 0.6;
    net.source.classes = [
      { id: 'важный', share: 1, priority: 1 },
      { id: 'обычный', share: 3, priority: 2 },
    ];
    const cob = classFrame(net)!.cobham!;
    expect(cob.rho).toBeCloseTo(0.6, 9);              // без нормировки вышло бы 2.4
    expect(cob.classes.every((c) => !c.starved)).toBe(true);
    expect(cob.classes.find((c) => c.id === 'важный')!.rho).toBeCloseTo(0.6 * 0.25, 9);

    // второе место — смесь для оверлея
    const entry = net.stations.find((s) => s.id === sourceRoute(net))!;
    expect(classMixtureAt(net, entry)!.mean).toBeCloseTo(entry.serviceMean, 9);
    expect(analyticOverlay(net).stations[entry.id]!.rho).toBeCloseTo(0.6, 9);
  });

  /**
   * 🔴 Вердикт словами, а не голое число: «13.6%» и «205%» печатались ОДНИМ
   * текстом «правая часть не зависит от дисциплины».
   *
   * Средняя полоса ОБЯЗАНА называть причину, а не списывать на шум: замер
   * показал, что расхождение систематическое (не уходит с окном) и вызвано
   * непуассоновским входом. Замок держит это словом — иначе ложь вернётся.
   */
  it('вердикт по невязке: порог, знак и НАЗВАННАЯ причина', () => {
    expect(conservationVerdict(0.05).ok).toBe(true);
    expect(conservationVerdict(0.05).text).toContain('сходится');

    const mid = conservationVerdict(0.15);
    expect(mid.ok).toBe(true);
    expect(mid.text).toMatch(/пуассонов/);

    const bad = conservationVerdict(2.05);
    expect(bad.ok).toBe(false);                       // сцена ревьюера: 205%
    expect(bad.text).toContain('объяснить это нечем');
    expect(conservationVerdict(Number.NaN).ok).toBe(false);
    // 🔴 третье ревью, LOW: отрицательная невязка печаталась как «✅ сходится (−50.0%)»
    expect(conservationVerdict(-0.5).ok).toBe(false);

    // у неголовной станции причина ДРУГАЯ и названа отдельно
    expect(conservationVerdict(0.2, { atEntry: false }).text).toContain('поток УХОДОВ');
  });

  /**
   * 🔴 ТРЕТЬЕ РЕВЬЮ (декоративность): пороги вердикта можно было двигать
   * 0.10 → 0.14 и 0.25 → 0.70, и ни один замок не краснел — замки видели только
   * точки 0.05, 0.15, 0.2, 0.725, 2.05, то есть далеко от границ.
   *
   * Границы пинятся ПАРАМИ по обе стороны: сдвиг любого порога в любую сторону
   * обязан переключить вердикт хотя бы на одной из точек.
   */
  it('пороги 0.10 и 0.25 ЗАПЕРТЫ парами по обе стороны границы', () => {
    const чисто = { atEntry: true as const, sourceCv: 1 };
    const знак = (gap: number): string => {
      const t = conservationVerdict(gap, чисто).text;
      return t.startsWith('✅') ? '✅' : t.startsWith('🟡') ? '🟡' : '🔴';
    };
    // граница «сходится / ожидаемая полоса» — ВКЛЮЧАЮЩАЯ слева
    expect(знак(0.10)).toBe('✅');
    expect(знак(0.1000001)).toBe('🟡');
    // граница «полоса / расходится» — тоже включающая слева
    expect(знак(0.25)).toBe('🟡');
    expect(знак(0.2500001)).toBe('🔴');
    // и внутри полос вердикт не скачет
    expect(знак(0.0999)).toBe('✅');
    expect(знак(0.2499)).toBe('🟡');
    expect(знак(0.30)).toBe('🔴');
  });

  /**
   * 🔴 ТРЕТЬЕ РЕВЬЮ, ДВА BLOCKER/HIGH В ОДНОЙ ФУНКЦИИ: вердикт уверенно называл
   * причину, которой не было, и молчал о причине, которая была.
   *
   * Замок держит СПИСОК ломающих предпосылки обстоятельств: пустой список —
   * единственное основание сказать «объяснить нечем».
   */
  it('вердикт НАЗЫВАЕТ каждую ломающую предпосылку и не выдумывает лишних', () => {
    // смены: невязка 1087% при плашке «смены он не учитывает» на том же экране
    const смены = conservationVerdict(10.87, { staffing: true });
    expect(смены.ok).toBe(false);
    expect(смены.text).toContain('расписание смен');
    expect(смены.text).not.toContain('объяснить это нечем');

    // cv источника далёк от пуассоновского — при 0.2 и 2.5 невязка 50–166%
    expect(conservationVerdict(0.62, { sourceCv: 0.2 }).text).toMatch(/cv=0\.20/);
    expect(conservationVerdict(1.66, { sourceCv: 2.5 }).text).toMatch(/cv=2\.50/);
    // а cv ровно 1 лишней причины НЕ добавляет
    expect(conservationBreakers({ sourceCv: 1 })).toEqual([]);

    /*
     * ВХОДНАЯ станция с терпением: выше по течению нет НИЧЕГО, и «λ завышена» —
     * ложь. Настоящая причина — Wq по дождавшимся. Живой замер ревьюера: λ=0.9,
     * терпение 2, одна станция, расхождение 95.5% и текст про несуществующий
     * апстрим.
     */
    const вход = conservationVerdict(0.955, { atEntry: true, lossesHere: true });
    expect(вход.text).toContain('по ДОЖДАВШИМСЯ');
    expect(вход.text).not.toContain('ВЫШЕ по течению');

    // а вот НЕвходная станция с потерями апстрима — там «λ завышена» правда
    const ниже = conservationVerdict(0.725, { atEntry: false, lossesUpstream: true });
    expect(ниже.text).toContain('ВЫШЕ по течению');
    expect(ниже.text).toContain('λ этой станции завышена');

    // пустая сцена — и только тогда «объяснить нечем»
    expect(conservationBreakers({ atEntry: true, sourceCv: 1 })).toEqual([]);
    expect(conservationVerdict(0.9, { atEntry: true, sourceCv: 1 }).text).toContain('объяснить это нечем');
  });

  /**
   * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ (MEDIUM): порог «cv далёк от пуассоновского» не заперт —
   * мутация `> 0.25` → `> 0.5` выживала. Значит при cv=1.3 вердикт сказал бы
   * «объяснить нечем» ровно там, где причина есть.
   */
  it('порог отклонения cv заперт СЦЕНОЙ В ПОЛОСЕ (0.25, 0.5)', () => {
    expect(conservationBreakers({ sourceCv: 1.3 })).toHaveLength(1);
    expect(conservationBreakers({ sourceCv: 0.7 })).toHaveLength(1);
    // ровно на границе и внутри — причины нет
    expect(conservationBreakers({ sourceCv: 1.25 })).toEqual([]);
    expect(conservationBreakers({ sourceCv: 1 })).toEqual([]);
  });

  /**
   * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ: `aggregatesClasses` ставился при `> 1` классе, и мутация
   * на `> 0` выживала — оговорка появлялась бы там, где усреднять нечего.
   */
  it('оговорка про классы НЕ появляется, когда класс один', () => {
    const net = defaultSandboxNet();
    net.source.classes = [{ id: 'все', share: 1, priority: 1 }];
    expect(analyticOverlay(net).aggregatesClasses).toBeUndefined();
    expect(overlayCaveats(analyticOverlay(net)).join(' ')).not.toContain('Классы он усредняет');
  });

  /**
   * 🔴 ЧЕТВЁРТОЕ РЕВЬЮ (HIGH): откат `meanDefined` → обычный `mean` в сборке
   * `byClass` выживал. А это откат уже задокументированного дефекта: ОДНА
   * репликация без обслуженных стирала результат остальных.
   *
   * Сцена ревьюера: λ=1.02, классы 0.995/0.005 — редкий класс обслуживается не
   * в каждой репликации.
   */
  it('стор: класс, обслуженный НЕ ВО ВСЕХ репликациях, даёт число и знаменатель', async () => {
    const st0 = useSandboxStore.getState();
    st0.reset();
    st0.setSeed(42);
    st0.setReplications(10);
    st0.addClass();
    const net = useSandboxStore.getState().net;
    net.source.lambda = 1.02;
    net.source.classes = [
      { id: 'массовый', share: 0.995, priority: 1 },
      { id: 'редкий', share: 0.005, priority: 2 },
    ];
    useSandboxStore.setState({ net: { ...net } });
    await useSandboxStore.getState().run();

    const rows = useSandboxStore.getState().result!.perStation.find((p) => p.byClass !== undefined)!.byClass!;
    const редкий = rows.find((c) => c.id === 'редкий')!;
    expect(редкий.replications).toBe(10);
    // сцена не вырождена: данные есть НЕ во всех репликациях
    expect(редкий.replicationsWithData).toBeGreaterThan(0);
    expect(редкий.replicationsWithData).toBeLessThan(10);
    // и при этом ожидание — ЧИСЛО, а не NaN, стёртый одной пустой репликацией
    expect(Number.isFinite(редкий.Wq), 'обычный mean дал бы NaN').toBe(true);
    expect(редкий.Wq).toBeGreaterThan(0);
  });

  /**
   * 🔴 НАЙДЕНО ЖИВЫМ ЗАМЕРОМ, а не тестами: вердикт спорил с плашкой.
   *
   * На тандеме с терпением и перегруженной S1 экран печатал по S2 «РАСХОДИТСЯ
   * 72.5%, этого не объяснить ни входом, ни окном» — а объяснение стояло абзацем
   * выше: оверлей считает, что доходят ВСЕ, тогда как S1 теряла клиентов, и λ
   * второй станции завышена (инвариант 0.60 против замеренных 0.17).
   *
   * Два честных сообщения, противоречащих друг другу, хуже одного молчания.
   */
  it('при потерях выше по течению вердикт НАЗЫВАЕТ причину (регресс третьего ревью)', () => {
    const сПотерями = conservationVerdict(0.725, { atEntry: false, lossesUpstream: true });
    expect(сПотерями.ok).toBe(false);
    expect(сПотерями.text).toContain('причина НАЗВАНА');
    expect(сПотерями.text).toMatch(/λ этой станции завышена/);
    expect(сПотерями.text).not.toContain('объяснить это нечем');

    // без потерь на чистой сцене текст прежний — «объяснить нечем»
    expect(conservationVerdict(0.725, { atEntry: true, sourceCv: 1 }).text).toContain('объяснить это нечем');
    // и на малой невязке потери ничего не меняют: вердикт остаётся зелёным
    expect(conservationVerdict(0.05, { lossesUpstream: true }).ok).toBe(true);
  });

  /**
   * 🔴 HIGH ТРЕТЬЕГО РЕВЬЮ: ВЕСЬ ПУТЬ «стор → таблица классов» был декоративен.
   *
   * Ревьюер показал мутацией: если в `sandbox-store` не класть `byClass` в
   * результат (`...(false && ms[0]?.byClass !== undefined`), таблица «🎫 Классы»
   * ИСЧЕЗАЕТ с экрана целиком — и ПОЛНЫЙ набор из 2478 тестов остаётся зелёным.
   * То же со второй мутацией: колонка «ушли» не доезжает, все зелёные.
   *
   * Корень — компонентных тестов нет вовсе (`environment: 'node'`, `.test.tsx`
   * ноль). Пока их нет, замок обязан стоять на СТОРЕ: это последняя точка, где
   * величина ещё существует и уже проверяема.
   */
  it('стор ДОВОЗИТ разрез по классам и уходы до того, что рисует панель', async () => {
    const st0 = useSandboxStore.getState();
    st0.reset();
    st0.setSeed(42);
    st0.setReplications(3);
    st0.addClass();                                  // «+ разделить поток» → два класса
    const net = useSandboxStore.getState().net;
    expect(net.source.classes, 'сцена: классы должны появиться').toHaveLength(2);
    net.source.lambda = 1.2;
    net.source.patienceMean = 5;                     // чтобы появились уходы
    useSandboxStore.setState({ net: { ...net } });

    await useSandboxStore.getState().run();
    const res = useSandboxStore.getState().result;
    expect(res, 'прогон обязан дать результат').not.toBeNull();

    const withCls = res!.perStation.filter((p) => p.byClass !== undefined);
    expect(withCls.length, 'без byClass таблица «🎫 Классы» не рисуется вовсе').toBeGreaterThan(0);

    const rows = withCls[0]!.byClass!;
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(typeof r.id).toBe('string');
      expect(Number.isFinite(r.priority)).toBe(true);
      expect(Number.isFinite(r.served)).toBe(true);
      // колонка «ушли, не дождавшись» — поле обязано доехать при терпении
      expect(r.abandonedCls, `класс ${r.id}: колонка «ушли» не доехала`).toBeDefined();
      expect(Number.isFinite(r.abandonedCls!)).toBe(true);
    }
    // и уходы реально есть — иначе сцена вырождена и замок ничего не различает
    expect(rows.reduce((a, r) => a + (r.abandonedCls ?? 0), 0)).toBeGreaterThan(0);
  });

  /**
   * 🔴 ТРЕТЬЕ РЕВЬЮ (MEDIUM): усреднение по репликациям съедало класс.
   *
   * Обычный `mean` не игнорирует NaN, поэтому ОДНА репликация без обслуженных
   * стирала результат остальных, и таблица печатала самопротиворечивую строку
   * «обслужено 11 · Wq — · p95 —». Замер ревьюера: `served` изгоя по
   * репликациям [37,0,0,28,20,0,7,0,0,0] — данные есть в ЧЕТЫРЁХ из десяти.
   */
  it('среднее по репликациям С ДАННЫМИ, и их число названо', () => {
    // четыре репликации с данными из десяти — ровно сцена ревьюера
    const выборка = [1959, NaN, NaN, 1900, 2000, NaN, 2100, NaN, NaN, NaN];
    const m = meanDefined(выборка);
    expect(m.n).toBe(4);
    expect(m.value).toBeCloseTo((1959 + 1900 + 2000 + 2100) / 4, 9);
    // прежнее поведение дало бы NaN и стёрло бы всё
    expect(Number.isNaN(выборка.reduce((a, b) => a + b, 0) / выборка.length)).toBe(true);

    // а если данных нет НИ В ОДНОЙ — это честный NaN, а не ноль
    const пусто = meanDefined([NaN, NaN]);
    expect(пусто.n).toBe(0);
    expect(Number.isNaN(пусто.value)).toBe(true);
    // ±∞ данными не считается: бесконечность не усредняется
    expect(meanDefined([Number.POSITIVE_INFINITY, 4]).n).toBe(1);
  });

  /**
   * 🔴 Ф50-Б6 (HIGH второго ревью): замок на ВИДИМУЮ СТРОКУ, а не на поле.
   *
   * Флаг `aggregatesClasses` выставлялся и не читался нигде: плашка «оверлей
   * знает НЕ ВСЁ» перечисляла терпение и смены, а про классы молчала — то есть
   * умолчанием ВРАЛА. Прежний тест этого не ловил, потому что проверял, что поле
   * выставлено, а не что человек его видит.
   */
  it('плашка «оверлей знает НЕ ВСЁ» НАЗЫВАЕТ классы, а не только терпение и смены', () => {
    const texts = overlayCaveats(analyticOverlay(withClasses()));
    expect(texts.join(' ')).toContain('Классы он усредняет');
    expect(texts.join(' ')).toContain('таблице «🎫 Классы»');
    // без классов этой строки нет — плашка не пугает тем, чего в сети не бывает
    const plain = defaultSandboxNet();
    plain.source.patienceMean = 5;
    expect(overlayCaveats(analyticOverlay(plain)).join(' ')).not.toContain('Классы он усредняет');
    // а терпение по-прежнему называется — список не подменён, а дополнен
    expect(overlayCaveats(analyticOverlay(plain)).join(' ')).toContain('Терпение он не учитывает');
    // на сети вообще без оговорок плашки нет вовсе
    expect(overlayCaveats(analyticOverlay(defaultSandboxNet()))).toEqual([]);
  });

  it('круг через JSON сохраняет классы и физику прогона', () => {
    const net = withClasses([{ serviceMean: 0.5 }]);
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.source.classes).toEqual(net.source.classes);
    const a = simulate(toNetworkCfg(net), { seed: 4, warmup: 500, horizon: 10500 });
    const b = simulate(toNetworkCfg(back), { seed: 4, warmup: 500, horizon: 10500 });
    expect(b.leadTimes).toEqual(a.leadTimes);
    // битый список падает, а не игнорируется
    const raw = JSON.parse(exportSandbox(net)) as { net: { source: Record<string, unknown> } };
    raw.net.source['classes'] = { важный: 1 };
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/ожидался массив классов/);
  });

  it('экшены стора: разделить поток даёт СРАЗУ два класса, удаление последнего снимает поле', () => {
    useSandboxStore.getState().reset();
    useSandboxStore.getState().addClass();
    const cls = useSandboxStore.getState().net.source.classes!;
    // один класс = отсутствие классов, поэтому создаются два с РАЗНЫМИ приоритетами
    expect(cls).toHaveLength(2);
    expect(new Set(cls.map((c) => c.priority)).size).toBe(2);
    expect(validateSandbox(useSandboxStore.getState().net).filter((i) => i.severity === 'error')).toEqual([]);

    const fake = { leadP95: 1 } as never;
    useSandboxStore.setState({ result: fake });
    useSandboxStore.getState().updateClass(cls[0]!.id, { priority: 5 });
    expect(useSandboxStore.getState().result).toBeNull();     // это физика

    useSandboxStore.getState().removeClass(cls[0]!.id);
    // остался бы один класс — поле снимается целиком
    expect(useSandboxStore.getState().net.source.classes).toBeUndefined();
  });
});

describe('Ф50-Б5 UI: правила запуска («верёвка»)', () => {
  const withRule = (patch: Partial<{ above: number; below: number; station: string }> = {}): SandboxNet => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    net.rules = [{
      id: 'верёвка',
      watch: patch.station === '__wip' ? { kind: 'wip' } : { kind: 'queue', station: patch.station ?? 'L2' },
      above: patch.above ?? 8,
      ...(patch.below !== undefined ? { below: patch.below } : { below: 4 }),
    }];
    return net;
  };

  it('диагноз ДО прогона: несуществующая станция, порог отпускания выше порога включения', () => {
    expect(errorsOf(withRule({ station: 'НЕТУ' }))).toContainEqual(expect.stringContaining('а её нет'));
    expect(errorsOf(withRule({ above: 3, below: 9 }))).toContainEqual(expect.stringContaining('не отпустит никогда'));
    expect(errorsOf(withRule())).toEqual([]);
  });

  it('правило доезжает до движка и держит ИМЕННО источник сети', () => {
    const cfg = toNetworkCfg(withRule({ above: 6, below: 2 }));
    expect(cfg.rules).toHaveLength(1);
    expect(cfg.rules![0]!.when).toEqual({ kind: 'queue', station: 'L2', above: 6, below: 2 });
    expect(cfg.rules![0]!.then).toEqual({ kind: 'hold', source: 'SRC' });
    // без правил поле в конфиг НЕ попадает (условность)
    expect(toNetworkCfg(twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }])).rules).toBeUndefined();
  });

  /**
   * 🔴 Находка ЖИВОГО замера: правило доезжало до движка только в сети С ПУЛОМ.
   * В обычной сети верёвка молча пропадала — на экране «срабатываний 0» при
   * очереди вдвое выше порога. Прежний замок этого не видел, потому что его
   * фикстура была пулевой: сцена решает, что вообще можно различить.
   */
  it('правило доезжает и в сети БЕЗ пула (там дефект и жил)', () => {
    const plain: SandboxNet = {
      source: { lambda: 0.85, cv: 1, route: 'S1' },
      stations: [
        { id: 'S1', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      ],
      rules: [{ id: 'верёвка', watch: { kind: 'queue', station: 'S2' }, above: 8, below: 4 }],
    };
    const cfg = toNetworkCfg(plain);
    expect(cfg.resources).toBeUndefined();          // пула здесь нет
    expect(cfg.rules).toHaveLength(1);              // а правило — есть
    // и оно РАБОТАЕТ: на этой сцене срабатывает много раз
    const r = simulate(cfg, { seed: 4242, warmup: 2000, horizon: 42000 });
    expect(r.rules![0]!.fired).toBeGreaterThan(10);
    expect(r.hold![0]!.heldMean).toBeGreaterThan(0.1);
  });

  it('правило переводит оверлей в «числа НЕТ»: стационарной формулы для него нет', () => {
    const ov = analyticOverlay(withRule());
    expect(ov.unavailable).toMatch(/управляет собой во времени/);
    expect(Object.keys(ov.stations)).toEqual([]);
  });

  it('круг через JSON не теряет правило (иначе управляемая система станет неуправляемой)', () => {
    const net = withRule({ above: 7, below: 3, station: '__wip' });
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.rules).toEqual(net.rules);
    // битый список падает, а не игнорируется молча
    const raw = JSON.parse(exportSandbox(net)) as { net: Record<string, unknown> };
    raw.net['rules'] = { верёвка: 1 };
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/ожидался массив правил/);
  });

  /**
   * 🔴 Ревью Б5 (MEDIUM): удаление станции оставляло правило, следившее за ней, —
   * и `validateSandbox` объявлял сеть невалидной. Инструмент ломал модель сам.
   */
  it('удаление станции убирает правила, которые за ней следили', () => {
    const net = withRule({ station: 'L2' });
    const after = removeStation(net, 'L2');
    expect(after.stations.some((s) => s.id === 'L2')).toBe(false);
    expect(after.rules ?? []).toEqual([]);
    expect(validateSandbox(after).filter((i) => i.severity === 'error')).toEqual([]);
    // правило на ДРУГУЮ станцию и правило по незавершёнке — остаются
    const keepWip = removeStation(withRule({ station: '__wip' }), 'L2');
    expect(keepWip.rules).toHaveLength(1);
  });

  /**
   * Ревью Б5 (LOW): замок круга через JSON сравнивал только объекты и только
   * вид `wip`. Проверяем ФИЗИКУ и вид `queue` — как это сделано в Б3.
   */
  it('круг через JSON сохраняет и вид queue, и ФИЗИКУ прогона', () => {
    const net = withRule({ station: 'L2', above: 6, below: 2 });
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.rules).toEqual(net.rules);
    const a = simulate(toNetworkCfg(net), { seed: 77, warmup: 500, horizon: 10500 });
    const b = simulate(toNetworkCfg(back), { seed: 77, warmup: 500, horizon: 10500 });
    expect(b.leadTimes).toEqual(a.leadTimes);
    expect(b.rules![0]!.fired).toBe(a.rules![0]!.fired);
  });

  /** Ревью Б5 (LOW): `perRule`/`perHold` в сторе не были покрыты ничем. */
  it('стор усредняет итоги правил по репликациям', async () => {
    const net = withRule({ station: 'L2', above: 3, below: 1 });
    useSandboxStore.setState({ net, issues: validateSandbox(net), result: null });
    useSandboxStore.getState().setReplications(2);
    await useSandboxStore.getState().run();
    const res = useSandboxStore.getState().result!;
    expect(res.perRule).toHaveLength(1);
    expect(res.perRule[0]!.fired).toBeGreaterThan(0);
    expect(res.perHold).toHaveLength(1);
    expect(res.perHold[0]!.source).toBe('SRC');
    // знаменатель на месте: пришло ≥ задержано
    expect(res.perHold[0]!.offered).toBeGreaterThanOrEqual(res.perHold[0]!.held);
    // а на сети без правил обе таблицы пусты
    const plain = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    useSandboxStore.setState({ net: plain, issues: validateSandbox(plain), result: null });
    await useSandboxStore.getState().run();
    expect(useSandboxStore.getState().result!.perRule).toEqual([]);
    expect(useSandboxStore.getState().result!.perHold).toEqual([]);
  });

  it('экшены стора: добавить, поправить пороги, убрать — и всё это ФИЗИКА', () => {
    useSandboxStore.getState().reset();
    useSandboxStore.getState().addRule();
    const rule = useSandboxStore.getState().net.rules![0]!;
    expect(rule.above).toBeGreaterThan(rule.below!);   // гистерезис по умолчанию есть
    const fake = { leadP95: 1 } as never;
    useSandboxStore.setState({ result: fake });
    useSandboxStore.getState().updateRule(rule.id, { above: 12 });
    expect(useSandboxStore.getState().result).toBeNull();
    expect(useSandboxStore.getState().net.rules![0]!.above).toBe(12);
    useSandboxStore.getState().removeRule(rule.id);
    expect(useSandboxStore.getState().net.rules).toEqual([]);
  });
});

describe('Ф50-Б3 UI: доля смены считается арифметически', () => {
  it('с 8 до 18 в сутках = 10/24', () => {
    expect(shiftShare({ period: 24, steps: [{ until: 8, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] }))
      .toBeCloseTo(10 / 24, 12);
  });
  it('без расписания человек доступен всегда', () => {
    expect(shiftShare(undefined)).toBe(1);
  });
});

describe('Ф50-Б3 UI: мост в движок', () => {
  it('без пула поля resources в конфиге НЕТ (условность = отпечатки целы)', () => {
    expect(toNetworkCfg(defaultSandboxNet()).resources).toBeUndefined();
    expect(usesResourcePool(defaultSandboxNet())).toBe(false);
  });

  it('с пулом — люди и признак станции доезжают до движка', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1, L2: 2 } }]);
    const cfg = toNetworkCfg(net);
    expect(cfg.resources).toEqual([{ id: 'R1', skills: { L1: 1, L2: 2 } }]);
    const st = cfg.nodes.find((n) => n.id === 'L2') as { staffedBy?: string };
    expect(st.staffedBy).toBe('pool');
    expect(poolIsShared(net)).toBe(true);
  });

  it('люди заданы, но пулевых станций нет — в движок пул НЕ едет', () => {
    const net = twoLines([{ id: 'R1', skills: {} }]);
    delete net.stations[0]!.staffedBy;
    delete net.stations[1]!.staffedBy;
    expect(toNetworkCfg(net).resources).toBeUndefined();
  });
});

/**
 * 🔴 Найдено при подготовке живого замера: allow-list импорта не знал ни
 * `staffedBy`, ни `resources` — сеть после круга через JSON выглядела ТОЙ ЖЕ,
 * а физика становилась другой (станции молча возвращали себе `servers`).
 * Ровно та же история, что с профилем λ(t) в Ф49 и со сменами в Б2.
 */
describe('Ф50-Б3 UI: пул переживает круг через JSON', () => {
  it('экспорт → импорт возвращает и признак пула, и людей со скоростями и сменой', () => {
    const net = parallelLines([
      { id: 'R1', label: 'Анна', skills: { L1: 1, L2: 2 } },
      { id: 'R2', skills: { L1: 1, L2: 1 }, staffing: { period: 24, steps: [{ until: 12, servers: 1 }, { until: 24, servers: 0 }] } },
    ]);
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.stations.find((s) => s.id === 'L1')!.staffedBy).toBe('pool');
    expect(back.resources).toEqual(net.resources);
    // и физика после круга та же: рамка даёт тот же вердикт
    expect(poolFrame(back)!.reason).toBe(poolFrame(net)!.reason);
  });

  it('битый пул падает на импорте, а не превращается в «сеть без людей»', () => {
    const net = parallelLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    const raw = JSON.parse(exportSandbox(net)) as { net: { resources: unknown[] } };
    raw.net.resources = [{ id: 'R1', skills: { L1: 'быстро' } }];
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/скорость на «L1» не число/);
  });
});

describe('Ф50-Б3 UI: переключатель — это и есть триггер фазы', () => {
  beforeEach(() => {
    useSandboxStore.getState().reset();
  });

  it('«+ человек» на сети без пула сам включает пул первой станции', () => {
    useSandboxStore.getState().addResource();
    const net = useSandboxStore.getState().net;
    expect(net.resources).toHaveLength(1);
    expect(net.stations[0]!.staffedBy).toBe('pool');
    expect(net.resources![0]!.skills[net.stations[0]!.id]).toBe(1);
    // модель осталась валидной — человек не должен чинить то, что создал инструмент
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('возврат станции на свои приборы снимает навыки на неё (иначе — мёртвый навык)', () => {
    const s = useSandboxStore.getState();
    s.addResource();
    const id = useSandboxStore.getState().net.stations[0]!.id;
    useSandboxStore.getState().setStationPooled(id, false);
    const net = useSandboxStore.getState().net;
    expect(net.stations[0]!.staffedBy).toBeUndefined();
    // человек без навыков не остаётся висеть ошибкой
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('M2: «+ человек» включает пул у ВЫБРАННОЙ станции и снимает её смены', () => {
    const s = useSandboxStore.getState();
    s.addStation(null);                    // теперь в сети две станции
    const second = useSandboxStore.getState().net.stations[1]!.id;
    useSandboxStore.getState().updateStation(second, { staffing: { period: 24, steps: [{ until: 24, servers: 2 }] } });
    useSandboxStore.setState({ selectedId: second });
    useSandboxStore.getState().addResource();
    const net = useSandboxStore.getState().net;
    // пул включён там, куда смотрит человек, а не «всегда у первой»
    expect(net.stations.find((x) => x.id === second)!.staffedBy).toBe('pool');
    expect(net.stations[0]!.staffedBy).toBeUndefined();
    // и модель осталась валидной: смены станции сняты вместе с включением пула
    expect(net.stations.find((x) => x.id === second)!.staffing).toBeUndefined();
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('M4: потеря человека при возврате станции на свои приборы НАЗВАНА', () => {
    useSandboxStore.getState().addResource();
    const id = useSandboxStore.getState().net.stations[0]!.id;
    useSandboxStore.getState().setResourceLabel('R1', 'Анна');
    useSandboxStore.getState().setStationPooled(id, false);
    expect(useSandboxStore.getState().net.resources).toEqual([]);
    expect(useSandboxStore.getState().message).toMatch(/убрано из пула/);
    // а когда терять некого — лишнего сообщения нет
    useSandboxStore.getState().reset();
    const only = useSandboxStore.getState().net.stations[0]!.id;
    useSandboxStore.setState({ message: 'исходное' });
    useSandboxStore.getState().setStationPooled(only, true);
    expect(useSandboxStore.getState().message).not.toMatch(/убрано из пула/);
  });

  it('включение пула снимает смены станции (они принадлежат человеку)', () => {
    const id = useSandboxStore.getState().net.stations[0]!.id;
    useSandboxStore.getState().updateStation(id, { staffing: { period: 24, steps: [{ until: 24, servers: 2 }] } });
    expect(useSandboxStore.getState().net.stations[0]!.staffing).toBeDefined();
    useSandboxStore.getState().setStationPooled(id, true);
    expect(useSandboxStore.getState().net.stations[0]!.staffing).toBeUndefined();
  });

  /**
   * 🔴 Находка ЖИВОГО замера: колонки «ρ ан.» и «Wq≈King» печатали 0.00, когда
   * оверлей объявил себя НЕДОСТУПНЫМ. Ноль рядом с замером 2.40 читается как
   * «аналитика говорит, что всё хорошо» — то самое правдоподобное враньё.
   */
  it('оверлей недоступен → в таблице NaN (прочерк), а не 0.00', async () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } }]);
    useSandboxStore.setState({ net, issues: validateSandbox(net), result: null });
    useSandboxStore.getState().setReplications(2);
    await useSandboxStore.getState().run();
    const res = useSandboxStore.getState().result!;
    expect(res.overlay.unavailable).toBeDefined();
    for (const s of res.perStation) {
      expect(Number.isNaN(s.rhoAn)).toBe(true);
      expect(Number.isNaN(s.wqAn)).toBe(true);
    }
    // при этом ЗАМЕР есть и он не ноль — прочерк стоит только там, где данных нет
    expect(res.perStation[0]!.wq).toBeGreaterThan(0);
  });

  it('правка навыка сбрасывает прошлый результат, а правка имени — НЕТ', () => {
    useSandboxStore.getState().addResource();
    const st = useSandboxStore.getState().net.stations[0]!.id;
    const fake = { leadP95: 1 } as never;
    useSandboxStore.setState({ result: fake });
    useSandboxStore.getState().setResourceLabel('R1', 'Анна');
    expect(useSandboxStore.getState().result).toBe(fake);          // имя — косметика
    expect(useSandboxStore.getState().net.resources![0]!.label).toBe('Анна');
    useSandboxStore.getState().setSkill('R1', st, 2);
    expect(useSandboxStore.getState().result).toBeNull();          // скорость — физика
  });

  it('смену человека можно поставить и убрать', () => {
    useSandboxStore.getState().addResource();
    useSandboxStore.getState().setResourceShift('R1', { period: 24, steps: [{ until: 12, servers: 1 }, { until: 24, servers: 0 }] });
    expect(shiftShare(useSandboxStore.getState().net.resources![0]!.staffing)).toBeCloseTo(0.5, 12);
    useSandboxStore.getState().setResourceShift('R1', undefined);
    expect(useSandboxStore.getState().net.resources![0]!.staffing).toBeUndefined();
  });
});
