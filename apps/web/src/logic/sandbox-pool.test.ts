/**
 * Locks for the PEOPLE POOL in the interface layer.
 *
 * The core is verified in `packages/core/src/resources.test.ts`; here we cover what
 * a person sees and clicks: pre-run diagnoses, an honest refusal of the analytics,
 * a frame instead of a number, and the behaviour of the toggle.
 *
 * The main principle: a model error must be NAMED before "▶ Run". An error
 * arriving as an exception from the engine looks like a broken tool, not like an
 * incomplete model — and the person fixes the wrong thing.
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
 * Two stages of one job (L1 → L2). The builder has ONE source, so
 * "two lines" are expressed as a tandem: the same flow goes through both
 * stages, and the question "are there enough people for both" is exactly the one the feature exists for.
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
 * INDEPENDENT lines: a dispatcher D (with its own servers) sends the flow
 * 50/50 to two pool lines. The frame is derived only for this shape — it has
 * no right to describe a tandem (stages of one job).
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
   * An earlier version of this lock was DECORATION: it
   * was called "but NOT an error" while its network did contain an error ("no skills"),
   * which the test did not check. Now the scene is honest: the person HAS the skill but
   * the station does not draw on it — and exactly what is claimed gets checked.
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
    delete net.stations[1]!.staffedBy;      // L2 keeps its own servers
    const issues = validateSandbox(net);
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(issues.some((i) => i.severity === 'warn' && i.where === 'L2' && i.text.includes('своими приборами'))).toBe(true);
  });

  it('загрузка ПУЛА предупреждается одним числом, а не ложной ρ по станциям', () => {
    // one person for two stages: demand 0.8+0.8 = 1.6 person-hours against 1 person
    const net = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]);
    const issues = validateSandbox(net);
    expect(issues.some((i) => i.severity === 'warn' && i.text.includes('загрузка ПУЛА'))).toBe(true);
    // and NO per-station ρ appears: the station has no servers
    expect(issues.some((i) => i.text.includes('аналитическая ρ='))).toBe(false);
  });
});

describe('Ф50-Б3 UI: аналитика молчит вслух', () => {
  it('люди делятся между станциями — оверлей объявляет себя недоступным', () => {
    const ov = analyticOverlay(twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }]));
    expect(ov.unavailable).toBeDefined();
    expect(ov.unavailable).toMatch(/закрытой формы/);
    expect(Object.keys(ov.stations)).toEqual([]); // there will be no empty numbers next to the measurement
  });

  it('выделенные люди — числа есть, и мощность берётся ПО ЛЮДЯМ, а не по servers', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 1 } }, { id: 'R2', skills: { L2: 1 } }]);
    // servers has no effect on a pool station: set a deliberately absurd number
    net.stations[0]!.servers = 99;
    const ov = analyticOverlay(net);
    expect(ov.unavailable).toBeUndefined();
    // ρ = λ·τ / (number of people) = 0.8·1/1, not 0.8/99
    expect(ov.stations['L1']!.rho).toBeCloseTo(0.8, 9);
  });

  it('квалификация делит время обслуживания и в оверлее тоже', () => {
    const net = twoLines([{ id: 'R1', skills: { L1: 2 } }, { id: 'R2', skills: { L2: 1 } }]);
    const ov = analyticOverlay(net);
    expect(ov.stations['L1']!.rho).toBeCloseTo(0.4, 9); // twice as fast — half the utilization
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
   * Found by a LIVE measurement in the browser: on a tandem the panel printed
   * "Wq = 1.78 (M/M/c), the value is EXACT" next to an actual 2.40. The formula
   * is derived for parallel lines, while the stations were STAGES of one job.
   */
  it('станции пула ОДНА ЗА ДРУГОЙ — рамка отказывается (это этапы, а не линии)', () => {
    const v = poolFrame(twoLines([
      { id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } },
    ]));
    expect(v!.applicable).toBe(false);
    expect(v!.exactWq).toBeNull();
    expect(v!.reason).toMatch(/ОДНА ЗА ДРУГОЙ/);
    // and on parallel lines the same people configuration does give a number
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
 * Locks for defects found by an independent review of the pool feature.
 * Each has its own lock: without them the fixes would rest on a promise.
 */
describe('Ф50-Б3 ревью: BLOCKER', () => {
  it('B1: рамка не имеет права БРОСАТЬ — иначе падает весь рендер (ErrorBoundary нет)', () => {
    // the reviewer's scene: the source leads into a fork, visitRatios throws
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
    expect(v!.reason.length).toBeGreaterThan(10);   // a reason is given, not an empty string
  });

  it('B2: разброс обслуживания cv≠1 — «ТОЧНОГО» M/M/c не бывает', () => {
    const net = parallelLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } }]);
    // at cv=1 the formula is legitimate
    expect(poolFrame(net)!.exactWq).not.toBeNull();
    // but at cv=3 it is not: a measurement showed "EXACT 1.08" against Kingman's 5.54
    for (const s of net.stations) if (s.staffedBy === 'pool') s.serviceCv = 3;
    const v = poolFrame(net)!;
    expect(v.applicable).toBe(false);
    expect(v.exactWq).toBeNull();
    expect(v.reason).toMatch(/разброс обслуживания/);
    // and INPUT variability rules the formula out as well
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
    // and a reserved JS prototype name too (the core lets it through — the UI must catch it)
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
    // without shifts there is no flag — otherwise it would always be set and mean nothing
    const plain = twoLines([{ id: 'R1', skills: { L1: 1 } }, { id: 'R2', skills: { L2: 1 } }]);
    expect(analyticOverlay(plain).ignoresStaffing).toBeUndefined();
  });

  it('H4: рычаги «±1 прибор» НЕ предлагаются для станции из пула', () => {
    const pooledNet = twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }, { id: 'R2', skills: { L1: 1, L2: 1 } }]);
    const ivs = candidateInterventions(pooledNet).map((i) => i.kind);
    expect(ivs).not.toContain('add-server');
    expect(ivs).not.toContain('remove-server');
    // positive control: on a station WITH ITS OWN servers the lever remains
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
       * Variability is required: at Cv=1 Whitt's linking gives cd² = 1 for ANY
       * number of servers, and the scene would not distinguish `cOf` from `servers` — the first
       * version of this lock was exactly like that and did not catch the mutation.
       */
      net.stations[0]!.serviceCv = 2;
      net.stations[0]!.servers = servers;   // a field that "does not exist" under a pool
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
    net.stations[1]!.inputCap = 1;   // the line got a finite buffer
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
    // A and D are separated by a barrier, but these are STAGES of one job, not lines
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
    raw.net['resources'] = { R1: { L1: 1 } };   // an object instead of an array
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
    // and a legitimate configuration passes silently
    expect(errorsOf(multi(5, 0.2))).toEqual([]);
  });

  it('в движок едет только ЗАДАННАЯ многозадачность (условность полей)', () => {
    expect(toNetworkCfg(multi()).resources![0]!.concurrency).toBeUndefined();
    expect(toNetworkCfg(multi(1)).resources![0]!.concurrency).toBeUndefined();   // 1 = as before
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
   * The overlay ignored multitasking and printed Kingman
   * (FCFS) next to a PS measurement — with five jobs in hand the formula gave a wait
   * that does not exist in the system, and said nothing about it.
   */
  it('многозадачность переводит оверлей в «числа НЕТ» с причиной', () => {
    /*
     * The person is DEDICATED to one station: otherwise the shared-pool gate
     * would fire, and the lock would not check what its name claims.
     */
    const one = (concurrency?: number): SandboxNet =>
      twoLines([{ id: 'R1', skills: { L1: 1 } }, { id: 'R2', skills: { L2: 1 }, ...(concurrency ? { concurrency } : {}) }]);
    const ov = analyticOverlay(one(5));
    expect(ov.unavailable).toMatch(/processor sharing/);
    expect(Object.keys(ov.stations)).toEqual([]);
    // positive control: without multitasking the overlay still computes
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
    // going back to one job removes the price: there is nothing left to pay for
    useSandboxStore.getState().setMultitask('R1', { concurrency: 1 });
    expect(useSandboxStore.getState().net.resources![0]!.concurrency).toBeUndefined();
    expect(useSandboxStore.getState().net.resources![0]!.switchCost).toBeUndefined();
    expect(useSandboxStore.getState().result).toBeNull();   // this is physics, not cosmetics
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
    // without classes the field is absent (by convention)
    expect((toNetworkCfg(defaultSandboxNet()).nodes[0] as { classes?: unknown }).classes).toBeUndefined();
    // and the measurement shows the per-class breakdown
    const r = simulate(cfg, { seed: 9, warmup: 3000, horizon: 43000 });
    const byClass = r.stations[0]!.byClass!;
    expect(byClass).toHaveLength(2);
    expect(byClass[0]!.Wq).toBeLessThan(byClass[1]!.Wq / 2);   // the important class waits noticeably less
  });

  /**
   * An earlier version of this lock was CIRCULAR.
   *
   * It had `expect(frame.conservation.gap).toBeLessThan(1e-9)` — but `gap`
   * is computed on waits that Cobham itself produced, and for Cobham
   * the identity always holds (measured: 2.78e-16). Such a lock would not
   * fail on any mutation inside the formula: it would move together with the check.
   *
   * Replaced by TWO independent assertions: the invariant is compared with a number
   * computed HERE by definition, and "the check checks anything at all"
   * is proven with deliberately FALSE waits.
   */
  it('эталон Cobham и закон сохранения считаются для UI-сети', () => {
    const net = withClasses();
    const frame = classFrame(net)!;
    expect(frame.cobham!.classes[0]!.Wq).toBeLessThan(frame.cobham!.classes[1]!.Wq);
    expect(frame.conservation!.applicable).toBe(true);

    /*
     * λ=0.8, τ=1, cv=1 for both classes → ρ=0.8, R = Σ λ_k·τ²(cv²+1)/2 = 0.8,
     * invariant ρR/(1−ρ) = 0.8·0.8/0.2 = 3.2. The number is computed on paper, not
     * taken from the function under test.
     */
    expect(frame.conservation!.invariant).toBeCloseTo(3.2, 9);
    expect(frame.cobham!.residual).toBeCloseTo(0.8, 9);

    // and on FALSE waits the residual is large — otherwise the check is empty
    const ложь = classConservationOfMeasured(net, { важный: 0, обычный: 0 })!;
    expect(ложь.gap).toBeCloseTo(1, 9);

    // without classes there is no frame at all
    expect(classFrame(defaultSandboxNet())).toBeNull();
  });

  /**
   * A REFUSAL WITH A REASON INSTEAD OF AN EXCEPTION INTO RENDERING.
   *
   * On a fork network the source's entry is a splitter, not a station, and `visitRatios`
   * threw "source entry not found among stations". The throw happened inside
   * `ClassResults` → a WHITE SCREEN instead of the results panel. `analyticOverlay`
   * guarded this case, `classFrame` did not.
   *
   * The lock holds TWO different assertions, and both are needed:
   *   1. it does not throw (otherwise rendering crashes);
   *   2. the refusal is NAMED in words (otherwise an empty spot reads as "all good" —
   *      and `null` here would mean "there are no classes").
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

    // the same guard on the second door: the panel calls this function as well
    const cons = classConservationOfMeasured(fork, { важный: 1, обычный: 2 });
    expect(cons).not.toBeNull();
    expect(cons!.applicable).toBe(false);
    expect(cons!.reason).toEqual(expect.stringMatching(/барьер|fork/i));

    // and a NON-fork network with the same classes still computes — the refusal is not total
    expect(classFrame(withClasses())!.cobham).toBeDefined();
  });

  it('закон сохранения проверяется на ЗАМЕРЕННЫХ ожиданиях (не на формуле)', () => {
    const net = withClasses();
    /*
     * The EXACT invariant check lives in the core (`classes.test.ts`, exponential
     * distributions, residual < 5%). Here the network goes through `toNetworkCfg`, i.e.
     * with lognormal distributions, and on a single seed the residual reaches 8% —
     * that is measurement noise. The UI lock checks the WIRING: that the law is computed from
     * measured waits and gives a meaningful number, rather than tuning a threshold.
     */
    const r = simulate(toNetworkCfg(net), { seed: 9, warmup: 5000, horizon: 105000 });
    const wq: Record<string, number> = {};
    for (const c of r.stations[0]!.byClass!) wq[c.id] = c.Wq;
    const check = classConservationOfMeasured(net, wq)!;
    expect(check.applicable).toBe(true);
    expect(check.gap).toBeLessThan(0.15);
    // and on deliberately false waits the residual is large — otherwise the check is empty
    expect(classConservationOfMeasured(net, { важный: 0, обычный: 0 })!.gap).toBeCloseTo(1, 6);
  });

  /**
   * The `cv` of a class's own distribution
   * was taken from the FIRST station of the array, not from the station on the ROUTE. On a network
   * whose entry is not `stations[0]` the engine got a foreign variability (E[S²] = 5 instead of
   * 1), the analytics used the right one, and the discrepancy read as "noise".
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
    // the route leads to S2 → cv must be 0.25, not 2 from the "first" station
    expect(src.classes[0]!.service!.cv).toBe(0.25);
    // and the analytics uses the same cv — otherwise the comparison would mix different physics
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
     * Class variability enters the SECOND MOMENT: E[S²] = mean²(cv²+1). We compare
     * THE SAME class at cv=3 and cv=0 — the contribution to residual work must
     * differ by a factor of (9+1)/(0+1) = 10.
     */
    const spread3 = classFrame(withClasses([{ serviceMean: 0.5, serviceCv: 3 }]))!.cobham!.residual;
    const spread0 = classFrame(withClasses([{ serviceMean: 0.5, serviceCv: 0 }]))!.cobham!.residual;
    const lam = 0.8 * 0.25;                       // λ of the important class
    expect(spread3 - spread0).toBeCloseTo(lam * (0.25 * 10 - 0.25 * 1) / 2, 12);
  });

  /**
   * THE OVERLAY MUST COMPUTE THE MIXTURE OVER CLASSES.
   *
   * It used the station's τ and did not know about per-class service times. The lie, measured: classes
   * {0.25 @ τ=0.2} and {0.75 @ τ=2} at λ=0.8 — the real work is 1.55, i.e.
   * ρ=1.24, the system is OVERLOADED. The screen showed ρ=0.80 / Wq=4.00, and `validateSandbox`
   * was silent: its threshold used the same station τ.
   *
   * The check is against a DES MEASUREMENT and against a NUMBER computed in the test itself from
   * the definition of a mixture — not against the output of the function under test.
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
    expect(entry.serviceMean).toBe(1);          // the station has its own τ=1 — and it is irrelevant here
    const mix = classMixtureAt(net, entry)!;
    // an independent recomputation by definition, not a call of the same function
    const m1 = 0.25 * 0.2 + 0.75 * 2;
    const m2 = 0.25 * 0.2 * 0.2 * 2 + 0.75 * 2 * 2 * 2;   // τ²(cv²+1), cv=1 for both
    expect(mix.mean).toBeCloseTo(m1, 12);
    expect(mix.mean).toBeCloseTo(1.55, 12);
    expect(mix.cv).toBeCloseTo(Math.sqrt(m2 / (m1 * m1) - 1), 12);
    // a mixture of two classes with cv=1 each gives cv ABOVE one — that is bimodality
    expect(mix.cv).toBeGreaterThan(1.2);
    // without classes there is no mixture at all
    expect(classMixtureAt(defaultSandboxNet(), entry)).toBeNull();
  });

  /**
   * The conjunct "the class has ONLY cv set" was not locked ANYWHERE.
   *
   * The rule "does the class have its own time" is duplicated in THREE places
   * (`toNetworkCfg`, `classMixtureAt`, `buildPriorityClasses`), and no scene
   * created a class with only `serviceCv` set. The mutation "remove
   * `|| c.serviceCv !== undefined` in two of the three" would be green, yet the divergence
   * is real: the engine would compute one physics and the analytics another.
   */
  it('класс, у которого задан ТОЛЬКО cv: движок и аналитика считают ОДНО И ТО ЖЕ', () => {
    const net = defaultSandboxNet();
    net.source.lambda = 0.6;
    net.source.classes = [
      { id: 'ровный', share: 0.5, priority: 1, serviceCv: 0.25 },
      { id: 'рваный', share: 0.5, priority: 2, serviceCv: 3 },
    ];
    const entry = net.stations.find((s) => s.id === sourceRoute(net))!;
    // the class has NO own time → mean is inherited from the entry station (τ=1)
    const src = toNetworkCfg(net).nodes[0] as { classes: Array<{ service?: { mean: number; cv: number } }> };
    expect(src.classes[0]!.service).toEqual({ kind: 'lognormal', mean: entry.serviceMean, cv: 0.25 });
    expect(src.classes[1]!.service).toEqual({ kind: 'lognormal', mean: entry.serviceMean, cv: 3 });

    // the mixture computes THE SAME: τ=1, and the second moment from the classes' own cv
    const mix = classMixtureAt(net, entry)!;
    const m2 = 0.5 * 1 * (0.25 * 0.25 + 1) + 0.5 * 1 * (3 * 3 + 1);
    expect(mix.mean).toBeCloseTo(1, 12);
    expect(mix.cv).toBeCloseTo(Math.sqrt(m2 - 1), 12);
    // and the per-class reference takes the same cv (otherwise R would diverge from the engine)
    const cob = classFrame(net)!.cobham!;
    expect(cob.residual).toBeCloseTo((0.3 * (0.0625 + 1) + 0.3 * (9 + 1)) / 2, 12);

    // the MEASUREMENT confirms: ρ agrees with the overlay (mixture τ = 1, not 2.24 and not 0)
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
    expect(des.rho).toBeGreaterThan(0.60);                    // measured: 0.6224
    expect(Math.abs(ov.stations[entry]!.rho - des.rho) / des.rho).toBeLessThan(0.02);
  });

  it('λ=0.8: оверлей ОБЪЯВЛЯЕТ перегрузку, и валидатор больше не молчит', () => {
    const net = bimodal(0.8);
    const entry = sourceRoute(net);
    const ov = analyticOverlay(net);
    expect(ov.stations[entry]!.rho).toBeCloseTo(1.24, 6);
    expect(ov.stations[entry]!.wq).toBe(Number.POSITIVE_INFINITY);
    // and the DES on this scene is overloaded: ρ hits 1, the wait is in the thousands
    const des = simulate(toNetworkCfg(net), { seed: 5150, warmup: 5000, horizon: 105000 })
      .stations.find((s) => s.id === entry)!;
    expect(des.rho).toBeGreaterThan(0.999);
    expect(des.Wq).toBeGreaterThan(1000);                     // measured: 7779.7
    // the overload threshold uses THE SAME mixture — otherwise the check would be checking itself
    expect(validateSandbox(net).map((i) => i.text))
      .toContainEqual(expect.stringContaining('ρ=1.24'));
  });

  it('оверлей ПРИЗНАЁТ, что показывает агрегат, а не ожидание класса', () => {
    expect(analyticOverlay(withClasses()).aggregatesClasses).toBe(true);
    expect(analyticOverlay(defaultSandboxNet()).aggregatesClasses).toBeUndefined();
  });

  /**
   * THE REFERENCE IS BUILT FOR ITS OWN STATION.
   *
   * `buildPriorityClasses` used to hard-wire the ENTRY station, and the panel applied
   * the result to any station with classes. On a tandem this gave a monstrous
   * residual on the second station — and read as "the conservation law does not work",
   * although it was the COMPARISON that did not work: S2 has its own λ (visit ratio) and its own τ.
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
    // measured: 20.9% against 88.7% — a foreign station's reference is several times worse
    expect(свой.gap).toBeLessThan(0.30);
    expect(поВходу.gap).toBeGreaterThan(0.7);
    expect(свой.gap).toBeLessThan(поВходу.gap / 3);
    // and the class τ on S2 is taken from S2 (0.5), not from the entry station (1)
    const cob = classFrame(net, 'S2')!.cobham!;
    expect(cob.rho).toBeCloseTo(0.6 * 0.5, 9);
    expect(classFrame(net, 'S1')!.cobham!.rho).toBeCloseTo(0.6 * 1, 9);
  });

  /**
   * Cobham is a SINGLE-server formula.
   *
   * The refusal looked only at the overlay verdict, and `servers > 1` was not covered:
   * the reference was computed as M/G/1 and declared STARVATION for a class the engine
   * served hundreds of thousands of times. Every scene with classes had `servers = 1` —
   * a degenerate scene.
   *
   * The lock holds a scene where the error is QUALITATIVE, not a few percent: at c=2
   * Cobham gave ρ=1.20 against DES 0.603.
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
    // on one server it is still computed and agrees with the measurement
    const one = classFrame(multiServer(1))!;
    expect(one.unavailable).toBeUndefined();
    expect(one.cobham!.rho).toBeCloseTo(0.6, 9);

    for (const c of [2, 4]) {
      const f = classFrame(multiServer(c))!;
      expect(f.unavailable, `servers=${c}`).toEqual(expect.stringMatching(/прибора|M\/G\/1/));
      expect(f.cobham, `servers=${c}: числа быть не должно`).toBeUndefined();
      // and the conservation law on the same scene refuses too instead of printing a residual
      expect(classConservationOfMeasured(multiServer(c), { важный: 1, обычный: 2 })!.applicable).toBe(false);
    }

    /*
     * WHY THIS IS NOT NITPICKING but a qualitative error: a measurement (seed 5150, window
     * 220000) at c=2 gave DES ρ=0.603 and Wq=0.564 for the ordinary class with 180 557
     * served, while the M/G/1 formula on the same inputs gave ρ=1.20 and STARVATION.
     */
    const st = simulate(toNetworkCfg(multiServer(2)), { seed: 5150, warmup: 20000, horizon: 220000 })
      .stations[0]!;
    const low = st.byClass!.find((c) => c.id === 'обычный')!;
    expect(st.rho).toBeLessThan(0.7);
    expect(low.served).toBeGreaterThan(100000);
    expect(Number.isFinite(low.Wq)).toBe(true);
  });

  /**
   * Behind the conjunct `staffedBy !== 'pool'` there was a REAL
   * hole. On a pool station the `servers` field has no effect, so a check based on
   * it let through a station served by TWO people — which is just as much a
   * multi-server system, and M/G/1 is just as inapplicable to it.
   *
   * The lock holds BOTH sides: one person — the reference is computed, two — a refusal.
   * A one-sided lock would not distinguish "the conjunct works" from "always refuses".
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
    // servers is deliberately absurd: on a pool station it has no effect at all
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
   * The interface shows ONLY a reference verified against the engine.
   *
   * `preemptiveResumeWq` has a formula but the engine has no such physics; that is where
   * a false theorem lived. The lock prevents slipping an unverified number into the panel silently:
   * to do that one would have to remove it DELIBERATELY.
   */
  it('панель берёт эталон, помеченный как сверенный с движком', () => {
    const f = classFrame(withClasses())!;
    expect(f.cobham!.verifiedAgainstEngine).toBe(true);
    expect(f.cobham!.discipline).toBe('non-preemptive');
  });

  /**
   * The tandem scene was DEGENERATE
   * ON TWO AXES AT ONCE, and "the reference is built for its own station" was checked only
   * through τ.
   *
   *   • the tandem has `prob = 1`, so the visit ratio of S2 is identically 1 and
   *     `lam[S2] === lam[S1]` — replacing the station λ with the entry λ changed NOTHING;
   *   • every station in every scene had `serviceCv = 1` — replacing the station cv with the
   *     entry cv changed nothing either.
   *
   * Both mutations survived the FULL suite. Numbers (seed 5150, window 205000):
   *   entry λ instead of its own → ρ(S2) 0.120 → **0.300** (DES gives 0.1201);
   *   entry cv instead of its own → residual work 0.300 → **0.060**, residual
   *   15.1% → **324.6%**, verdict 🟡 → 🔴.
   *
   * Hence the non-degenerate scene below.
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
      // ⚠ prob=0.4, NOT 1: only then does the visit ratio of S2 differ from one
      { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 0.4 }, { to: 'SINK', prob: 0.6 }] },
      { id: 'S2', serviceMean: 0.5, serviceCv: cvS2, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
    ],
  });

  it('λ эталона берётся у СВОЕЙ станции: prob=0.4 даёт ρ 0.12, а не 0.30', () => {
    const net = splitNet();
    const s2 = classFrame(net, 'S2')!.cobham!;
    // λ(S2) = 0.6 × 0.4 = 0.24; ρ = 0.24 × 0.5 = 0.12. With the entry λ it would be 0.6×0.5 = 0.30
    expect(s2.rho).toBeCloseTo(0.12, 9);
    expect(s2.rho).not.toBeCloseTo(0.30, 2);
    // and this agrees with the MEASUREMENT, not only with itself
    const des = simulate(toNetworkCfg(net), { seed: 5150, warmup: 5000, horizon: 205000 })
      .stations.find((s) => s.id === 'S2')!;
    expect(Math.abs(s2.rho - des.rho) / des.rho).toBeLessThan(0.02);   // measured: 0.1201
    // the entry station has its own λ — 0.6, not 0.24
    expect(classFrame(net, 'S1')!.cobham!.rho).toBeCloseTo(0.6, 9);
  });

  it('cv эталона берётся у СВОЕЙ станции: разный разброс — разная остаточная работа', () => {
    const ровно = classFrame(splitNet(1), 'S2')!.cobham!.residual;
    const рвано = classFrame(splitNet(3), 'S2')!.cobham!.residual;
    // R = Σ λ_k·τ²(cv²+1)/2 — at cv=3 the second moment is (9+1)/(1+1) = 5 times larger
    expect(рвано / ровно).toBeCloseTo(5, 9);
    // and the overlay mixture also sees the cv of ITS OWN station, not of the entry
    const st2 = splitNet(3).stations.find((s) => s.id === 'S2')!;
    expect(classMixtureAt(splitNet(3), st2)!.cv).toBeCloseTo(3, 9);
  });

  /**
   * SHARE NORMALIZATION was not locked in either of the TWO places.
   *
   * The builder does not normalize shares — a person may write 1 and 3. The mutation
   * `total = 1` survived in both `buildPriorityClasses` and `classMixtureAt`:
   * total ρ 0.600 → **2.400**, and the screen printed "STARVING" for a system
   * loaded at 60%.
   */
  it('доли нормируются: 1 и 3 — это 25/75, а не 100/300', () => {
    const net = defaultSandboxNet();
    net.source.lambda = 0.6;
    net.source.classes = [
      { id: 'важный', share: 1, priority: 1 },
      { id: 'обычный', share: 3, priority: 2 },
    ];
    const cob = classFrame(net)!.cobham!;
    expect(cob.rho).toBeCloseTo(0.6, 9);              // without normalization it would be 2.4
    expect(cob.classes.every((c) => !c.starved)).toBe(true);
    expect(cob.classes.find((c) => c.id === 'важный')!.rho).toBeCloseTo(0.6 * 0.25, 9);

    // the second place — the overlay mixture
    const entry = net.stations.find((s) => s.id === sourceRoute(net))!;
    expect(classMixtureAt(net, entry)!.mean).toBeCloseTo(entry.serviceMean, 9);
    expect(analyticOverlay(net).stations[entry.id]!.rho).toBeCloseTo(0.6, 9);
  });

  /**
   * A verdict in words, not a bare number: "13.6%" and "205%" used to be printed with THE SAME
   * text "the right-hand side does not depend on the discipline".
   *
   * The middle band MUST name a cause instead of blaming noise: a measurement
   * showed the discrepancy is systematic (does not vanish with the window) and is caused
   * by non-Poisson input. The lock pins this in words — otherwise the lie comes back.
   */
  it('вердикт по невязке: порог, знак и НАЗВАННАЯ причина', () => {
    expect(conservationVerdict(0.05).ok).toBe(true);
    expect(conservationVerdict(0.05).text).toContain('сходится');

    const mid = conservationVerdict(0.15);
    expect(mid.ok).toBe(true);
    expect(mid.text).toMatch(/пуассонов/);

    const bad = conservationVerdict(2.05);
    expect(bad.ok).toBe(false);                       // the reviewer's scene: 205%
    expect(bad.text).toContain('объяснить это нечем');
    expect(conservationVerdict(Number.NaN).ok).toBe(false);
    // a negative residual used to be printed as "✅ agrees (−50.0%)"
    expect(conservationVerdict(-0.5).ok).toBe(false);

    // for a non-entry station the cause is DIFFERENT and is named separately
    expect(conservationVerdict(0.2, { atEntry: false }).text).toContain('поток УХОДОВ');
  });

  /**
   * The verdict thresholds could be moved
   * 0.10 → 0.14 and 0.25 → 0.70 with no lock going red — the locks only saw
   * the points 0.05, 0.15, 0.2, 0.725, 2.05, i.e. far from the boundaries.
   *
   * The boundaries are pinned in PAIRS on both sides: shifting any threshold in any direction
   * must switch the verdict at one of the points at least.
   */
  it('пороги 0.10 и 0.25 ЗАПЕРТЫ парами по обе стороны границы', () => {
    const чисто = { atEntry: true as const, sourceCv: 1 };
    const знак = (gap: number): string => {
      const t = conservationVerdict(gap, чисто).text;
      return t.startsWith('✅') ? '✅' : t.startsWith('🟡') ? '🟡' : '🔴';
    };
    // the "agrees / expected band" boundary is INCLUSIVE on the left
    expect(знак(0.10)).toBe('✅');
    expect(знак(0.1000001)).toBe('🟡');
    // the "band / diverges" boundary is inclusive on the left too
    expect(знак(0.25)).toBe('🟡');
    expect(знак(0.2500001)).toBe('🔴');
    // and inside the bands the verdict does not jump
    expect(знак(0.0999)).toBe('✅');
    expect(знак(0.2499)).toBe('🟡');
    expect(знак(0.30)).toBe('🔴');
  });

  /**
   * The verdict confidently named
   * a cause that was not there and was silent about a cause that was.
   *
   * The lock holds a LIST of circumstances that break the assumptions: an empty list is
   * the only ground for saying "nothing explains it".
   */
  it('вердикт НАЗЫВАЕТ каждую ломающую предпосылку и не выдумывает лишних', () => {
    // shifts: a residual of 1087% with the "it ignores shifts" caveat on the same screen
    const смены = conservationVerdict(10.87, { staffing: true });
    expect(смены.ok).toBe(false);
    expect(смены.text).toContain('расписание смен');
    expect(смены.text).not.toContain('объяснить это нечем');

    // source cv far from Poisson — at 0.2 and 2.5 the residual is 50–166%
    expect(conservationVerdict(0.62, { sourceCv: 0.2 }).text).toMatch(/cv=0\.20/);
    expect(conservationVerdict(1.66, { sourceCv: 2.5 }).text).toMatch(/cv=2\.50/);
    // and cv exactly 1 does NOT add a spurious cause
    expect(conservationBreakers({ sourceCv: 1 })).toEqual([]);

    /*
     * An ENTRY station with patience: there is NOTHING upstream, and "λ is overstated" is
     * false. The real cause is Wq over those who waited it out. Live measurement: λ=0.9,
     * patience 2, one station, discrepancy 95.5% and a text about a non-existent
     * upstream.
     */
    const вход = conservationVerdict(0.955, { atEntry: true, lossesHere: true });
    expect(вход.text).toContain('по ДОЖДАВШИМСЯ');
    expect(вход.text).not.toContain('ВЫШЕ по течению');

    // but for a NON-entry station with upstream losses "λ is overstated" is true
    const ниже = conservationVerdict(0.725, { atEntry: false, lossesUpstream: true });
    expect(ниже.text).toContain('ВЫШЕ по течению');
    expect(ниже.text).toContain('λ этой станции завышена');

    // an empty scene — and only then "nothing explains it"
    expect(conservationBreakers({ atEntry: true, sourceCv: 1 })).toEqual([]);
    expect(conservationVerdict(0.9, { atEntry: true, sourceCv: 1 }).text).toContain('объяснить это нечем');
  });

  /**
   * The "cv far from Poisson" threshold was not locked —
   * the mutation `> 0.25` → `> 0.5` survived. So at cv=1.3 the verdict would say
   * "nothing explains it" exactly where there is a cause.
   */
  it('порог отклонения cv заперт СЦЕНОЙ В ПОЛОСЕ (0.25, 0.5)', () => {
    expect(conservationBreakers({ sourceCv: 1.3 })).toHaveLength(1);
    expect(conservationBreakers({ sourceCv: 0.7 })).toHaveLength(1);
    // exactly at the boundary and inside — no cause
    expect(conservationBreakers({ sourceCv: 1.25 })).toEqual([]);
    expect(conservationBreakers({ sourceCv: 1 })).toEqual([]);
  });

  /**
   * `aggregatesClasses` was set for `> 1` class, and the mutation
   * to `> 0` survived — the caveat would appear where there is nothing to average.
   */
  it('оговорка про классы НЕ появляется, когда класс один', () => {
    const net = defaultSandboxNet();
    net.source.classes = [{ id: 'все', share: 1, priority: 1 }];
    expect(analyticOverlay(net).aggregatesClasses).toBeUndefined();
    expect(overlayCaveats(analyticOverlay(net)).join(' ')).not.toContain('Классы он усредняет');
  });

  /**
   * Reverting `meanDefined` to a plain `mean` when building
   * `byClass` survived. That would bring back a known defect: ONE
   * replication with nobody served wiped out the result of the others.
   *
   * The scene: λ=1.02, classes 0.995/0.005 — the rare class is not served
   * in every replication.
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
    // the scene is not degenerate: NOT all replications have data
    expect(редкий.replicationsWithData).toBeGreaterThan(0);
    expect(редкий.replicationsWithData).toBeLessThan(10);
    // and yet the wait is a NUMBER, not a NaN wiped out by one empty replication
    expect(Number.isFinite(редкий.Wq), 'обычный mean дал бы NaN').toBe(true);
    expect(редкий.Wq).toBeGreaterThan(0);
  });

  /**
   * FOUND BY A LIVE MEASUREMENT, not by tests: the verdict argued with the caveat.
   *
   * On a tandem with patience and an overloaded S1 the screen printed for S2 "DIVERGES
   * 72.5%, neither the input nor the window explains this" — while the explanation stood a paragraph
   * above: the overlay assumes EVERYONE gets through, whereas S1 was losing customers, and the λ
   * of the second station is overstated (invariant 0.60 against a measured 0.17).
   *
   * Two honest messages contradicting each other are worse than one silence.
   */
  it('при потерях выше по течению вердикт НАЗЫВАЕТ причину (регресс третьего ревью)', () => {
    const сПотерями = conservationVerdict(0.725, { atEntry: false, lossesUpstream: true });
    expect(сПотерями.ok).toBe(false);
    expect(сПотерями.text).toContain('причина НАЗВАНА');
    expect(сПотерями.text).toMatch(/λ этой станции завышена/);
    expect(сПотерями.text).not.toContain('объяснить это нечем');

    // without losses on a clean scene the text is unchanged — "nothing explains it"
    expect(conservationVerdict(0.725, { atEntry: true, sourceCv: 1 }).text).toContain('объяснить это нечем');
    // and at a small residual losses change nothing: the verdict stays green
    expect(conservationVerdict(0.05, { lossesUpstream: true }).ok).toBe(true);
  });

  /**
   * THE WHOLE "store → class table" PATH was decorative.
   *
   * Shown by mutation: if `sandbox-store` does not put `byClass` into
   * the result (`...(false && ms[0]?.byClass !== undefined`), the "🎫 Classes" table
   * DISAPPEARS from the screen entirely — and the FULL test suite stays green.
   * The same with a second mutation: the "abandoned" column does not arrive, all green.
   *
   * The root cause — there are no component tests at all (`environment: 'node'`, zero
   * `.test.tsx`). Until there are, the lock must sit on the STORE: it is the last point where
   * the value still exists and can be checked.
   */
  it('стор ДОВОЗИТ разрез по классам и уходы до того, что рисует панель', async () => {
    const st0 = useSandboxStore.getState();
    st0.reset();
    st0.setSeed(42);
    st0.setReplications(3);
    st0.addClass();                                  // "+ split the flow" → two classes
    const net = useSandboxStore.getState().net;
    expect(net.source.classes, 'сцена: классы должны появиться').toHaveLength(2);
    net.source.lambda = 1.2;
    net.source.patienceMean = 5;                     // so that abandonments appear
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
      // the "abandoned without waiting" column — the field must arrive when patience is set
      expect(r.abandonedCls, `класс ${r.id}: колонка «ушли» не доехала`).toBeDefined();
      expect(Number.isFinite(r.abandonedCls!)).toBe(true);
    }
    // and there really are abandonments — otherwise the scene is degenerate and the lock distinguishes nothing
    expect(rows.reduce((a, r) => a + (r.abandonedCls ?? 0), 0)).toBeGreaterThan(0);
  });

  /**
   * Averaging over replications swallowed a class.
   *
   * A plain `mean` does not ignore NaN, so ONE replication with nobody served
   * wiped out the result of the others, and the table printed the self-contradictory row
   * "served 11 · Wq — · p95 —". Measured: `served` of the outlier across
   * replications [37,0,0,28,20,0,7,0,0,0] — data in FOUR out of ten.
   */
  it('среднее по репликациям С ДАННЫМИ, и их число названо', () => {
    // four replications with data out of ten — exactly the scene above
    const выборка = [1959, NaN, NaN, 1900, 2000, NaN, 2100, NaN, NaN, NaN];
    const m = meanDefined(выборка);
    expect(m.n).toBe(4);
    expect(m.value).toBeCloseTo((1959 + 1900 + 2000 + 2100) / 4, 9);
    // the previous behaviour would give NaN and wipe everything out
    expect(Number.isNaN(выборка.reduce((a, b) => a + b, 0) / выборка.length)).toBe(true);

    // and if NO replication has data, it is an honest NaN, not zero
    const пусто = meanDefined([NaN, NaN]);
    expect(пусто.n).toBe(0);
    expect(Number.isNaN(пусто.value)).toBe(true);
    // ±∞ does not count as data: infinity is not averaged
    expect(meanDefined([Number.POSITIVE_INFINITY, 4]).n).toBe(1);
  });

  /**
   * A lock on the VISIBLE LINE, not on the field.
   *
   * The `aggregatesClasses` flag was set and never read: the "the overlay does NOT
   * know everything" caveat listed patience and shifts and said nothing about classes — i.e.
   * it LIED by omission. The earlier test did not catch this because it checked that the field
   * was set, not that a person sees it.
   */
  it('плашка «оверлей знает НЕ ВСЁ» НАЗЫВАЕТ классы, а не только терпение и смены', () => {
    const texts = overlayCaveats(analyticOverlay(withClasses()));
    expect(texts.join(' ')).toContain('Классы он усредняет');
    expect(texts.join(' ')).toContain('таблице «🎫 Классы»');
    // without classes this line is absent — the caveat does not warn about what the network does not have
    const plain = defaultSandboxNet();
    plain.source.patienceMean = 5;
    expect(overlayCaveats(analyticOverlay(plain)).join(' ')).not.toContain('Классы он усредняет');
    // and patience is still named — the list is extended, not replaced
    expect(overlayCaveats(analyticOverlay(plain)).join(' ')).toContain('Терпение он не учитывает');
    // on a network with no caveats there is no caveat block at all
    expect(overlayCaveats(analyticOverlay(defaultSandboxNet()))).toEqual([]);
  });

  it('круг через JSON сохраняет классы и физику прогона', () => {
    const net = withClasses([{ serviceMean: 0.5 }]);
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.source.classes).toEqual(net.source.classes);
    const a = simulate(toNetworkCfg(net), { seed: 4, warmup: 500, horizon: 10500 });
    const b = simulate(toNetworkCfg(back), { seed: 4, warmup: 500, horizon: 10500 });
    expect(b.leadTimes).toEqual(a.leadTimes);
    // a broken list fails instead of being ignored
    const raw = JSON.parse(exportSandbox(net)) as { net: { source: Record<string, unknown> } };
    raw.net.source['classes'] = { важный: 1 };
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/ожидался массив классов/);
  });

  it('экшены стора: разделить поток даёт СРАЗУ два класса, удаление последнего снимает поле', () => {
    useSandboxStore.getState().reset();
    useSandboxStore.getState().addClass();
    const cls = useSandboxStore.getState().net.source.classes!;
    // one class = no classes, so two are created with DIFFERENT priorities
    expect(cls).toHaveLength(2);
    expect(new Set(cls.map((c) => c.priority)).size).toBe(2);
    expect(validateSandbox(useSandboxStore.getState().net).filter((i) => i.severity === 'error')).toEqual([]);

    const fake = { leadP95: 1 } as never;
    useSandboxStore.setState({ result: fake });
    useSandboxStore.getState().updateClass(cls[0]!.id, { priority: 5 });
    expect(useSandboxStore.getState().result).toBeNull();     // this is physics

    useSandboxStore.getState().removeClass(cls[0]!.id);
    // only one class would remain — the field is removed entirely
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
    // without rules the field does NOT get into the config (by convention)
    expect(toNetworkCfg(twoLines([{ id: 'R1', skills: { L1: 1, L2: 1 } }])).rules).toBeUndefined();
  });

  /**
   * Found by a LIVE measurement: the rule reached the engine only in a network WITH A POOL.
   * In an ordinary network the rope silently vanished — the screen showed "fired 0 times" with a
   * queue twice above the threshold. The earlier lock did not see it because its
   * fixture had a pool: the scene decides what can be distinguished at all.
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
    expect(cfg.resources).toBeUndefined();          // no pool here
    expect(cfg.rules).toHaveLength(1);              // but the rule is there
    // and it WORKS: on this scene it fires many times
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
    // a broken list fails instead of being silently ignored
    const raw = JSON.parse(exportSandbox(net)) as { net: Record<string, unknown> };
    raw.net['rules'] = { верёвка: 1 };
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/ожидался массив правил/);
  });

  /**
   * Removing a station left behind the rule that watched it —
   * and `validateSandbox` declared the network invalid. The tool broke the model by itself.
   */
  it('удаление станции убирает правила, которые за ней следили', () => {
    const net = withRule({ station: 'L2' });
    const after = removeStation(net, 'L2');
    expect(after.stations.some((s) => s.id === 'L2')).toBe(false);
    expect(after.rules ?? []).toEqual([]);
    expect(validateSandbox(after).filter((i) => i.severity === 'error')).toEqual([]);
    // a rule on ANOTHER station and a WIP rule stay
    const keepWip = removeStation(withRule({ station: '__wip' }), 'L2');
    expect(keepWip.rules).toHaveLength(1);
  });

  /**
   * The JSON round-trip lock compared only objects and only
   * the `wip` kind. We check the PHYSICS and the `queue` kind as well.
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

  /** Covers `perRule`/`perHold` in the store. */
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
    // the denominator is right: offered ≥ held
    expect(res.perHold[0]!.offered).toBeGreaterThanOrEqual(res.perHold[0]!.held);
    // and on a network without rules both tables are empty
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
    expect(rule.above).toBeGreaterThan(rule.below!);   // hysteresis is on by default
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
 * The import allow-list knew neither
 * `staffedBy` nor `resources` — after a JSON round trip the network looked THE SAME
 * while the physics became different (stations silently got their `servers` back).
 * The same kind of defect as with the λ(t) profile and with shifts.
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
    // and the physics after the round trip is the same: the frame gives the same verdict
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
    // the model stays valid — a person must not have to fix what the tool created
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('возврат станции на свои приборы снимает навыки на неё (иначе — мёртвый навык)', () => {
    const s = useSandboxStore.getState();
    s.addResource();
    const id = useSandboxStore.getState().net.stations[0]!.id;
    useSandboxStore.getState().setStationPooled(id, false);
    const net = useSandboxStore.getState().net;
    expect(net.stations[0]!.staffedBy).toBeUndefined();
    // a person without skills is not left hanging as an error
    expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('M2: «+ человек» включает пул у ВЫБРАННОЙ станции и снимает её смены', () => {
    const s = useSandboxStore.getState();
    s.addStation(null);                    // now the network has two stations
    const second = useSandboxStore.getState().net.stations[1]!.id;
    useSandboxStore.getState().updateStation(second, { staffing: { period: 24, steps: [{ until: 24, servers: 2 }] } });
    useSandboxStore.setState({ selectedId: second });
    useSandboxStore.getState().addResource();
    const net = useSandboxStore.getState().net;
    // the pool is enabled where the person is looking, not "always on the first one"
    expect(net.stations.find((x) => x.id === second)!.staffedBy).toBe('pool');
    expect(net.stations[0]!.staffedBy).toBeUndefined();
    // and the model stays valid: the station's shifts are removed when the pool is enabled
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
    // and when there is nobody to lose there is no extra message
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
   * Found by a LIVE measurement: the "ρ an." and "Wq≈King" columns printed 0.00 when
   * the overlay declared itself UNAVAILABLE. A zero next to a measured 2.40 reads as
   * "the analytics says all is well" — a plausible lie.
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
    // meanwhile the MEASUREMENT exists and is not zero — the dash appears only where there is no data
    expect(res.perStation[0]!.wq).toBeGreaterThan(0);
  });

  it('правка навыка сбрасывает прошлый результат, а правка имени — НЕТ', () => {
    useSandboxStore.getState().addResource();
    const st = useSandboxStore.getState().net.stations[0]!.id;
    const fake = { leadP95: 1 } as never;
    useSandboxStore.setState({ result: fake });
    useSandboxStore.getState().setResourceLabel('R1', 'Анна');
    expect(useSandboxStore.getState().result).toBe(fake);          // the name is cosmetics
    expect(useSandboxStore.getState().net.resources![0]!.label).toBe('Анна');
    useSandboxStore.getState().setSkill('R1', st, 2);
    expect(useSandboxStore.getState().result).toBeNull();          // the speed is physics
  });

  it('смену человека можно поставить и убрать', () => {
    useSandboxStore.getState().addResource();
    useSandboxStore.getState().setResourceShift('R1', { period: 24, steps: [{ until: 12, servers: 1 }, { until: 24, servers: 0 }] });
    expect(shiftShare(useSandboxStore.getState().net.resources![0]!.staffing)).toBeCloseTo(0.5, 12);
    useSandboxStore.getState().setResourceShift('R1', undefined);
    expect(useSandboxStore.getState().net.resources![0]!.staffing).toBeUndefined();
  });
});
