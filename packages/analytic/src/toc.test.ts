import { describe, it, expect } from 'vitest';
import {
  type TocSystem,
  type MixProduct,
  type MixResource,
  rawCapacity,
  systemCapacities,
  identifyConstraint,
  throughput,
  fluidLine,
  ropeReleaseRate,
  pushReleaseRate,
  exploitConstraint,
  subordinateRelease,
  elevateConstraint,
  inertiaCheck,
  fiveFocusingSteps,
  speedUpEffect,
  bufferProtection,
  resourceLoads,
  evaluateMix,
  tocHeuristicMix,
  bestSingleConstraintMix,
  lpMix,
  compareMix,
  rhsRange,
  elevationPrice,
  scaleStation,
} from './toc.js';
import { simplexMax } from './lp.js';

// ─────────────────────────────────────────────────────────────────────────────
// Якоря
// ─────────────────────────────────────────────────────────────────────────────

/** Базовая цепь: S1 быстрее, S2 — горлышко, S3 самый быстрый. Спрос выше всех. */
const LINE: TocSystem = {
  demand: 30,
  stations: [
    { id: 'S1', servers: 1, rate: 12 },
    { id: 'S2', servers: 1, rate: 10 },
    { id: 'S3', servers: 1, rate: 20 },
  ],
};

/** Ловушка ToC №2: самая МЕДЛЕННАЯ станция — не горлышко, решают visit ratio. */
const VISITS: TocSystem = {
  demand: 20,
  stations: [
    { id: 'A', servers: 1, rate: 12 },
    { id: 'B', servers: 1, rate: 20, visits: 3 }, // 20/3 = 6.667 — вот кто рвётся
    { id: 'C', servers: 1, rate: 10 }, // самая медленная по μ, но НЕ горлышко
  ],
};

/** Линия с браком и повторными визитами — для сверки закрытой формы с рекурсией. */
const YIELDS: TocSystem = {
  demand: 50,
  stations: [
    { id: 'Y1', servers: 1, rate: 20, yield: 0.9 },
    { id: 'Y2', servers: 1, rate: 10, yield: 0.8 },
    { id: 'Y3', servers: 1, rate: 15, visits: 2, yield: 0.95 },
  ],
};

/** P&Q (Goldratt) — ОДНО ограничение: здесь эвристика ToC даёт ВЕРНЫЙ ответ. */
const PQ_PRODUCTS: MixProduct[] = [
  { id: 'P', throughputPerUnit: 45, usage: [15], demand: 100 },
  { id: 'Q', throughputPerUnit: 60, usage: [30], demand: 50 },
];
const PQ_RESOURCES: MixResource[] = [{ id: 'B', capacity: 2400 }];
const PQ_OPERATING_EXPENSE = 6000;

/** Два связывающих ограничения — здесь эвристика ломается (аддендум §4.4). */
const XY_PRODUCTS: MixProduct[] = [
  { id: 'X', throughputPerUnit: 60, usage: [2, 1], demand: 60 },
  { id: 'Y', throughputPerUnit: 50, usage: [1, 2], demand: 60 },
];
const XY_RESOURCES: MixResource[] = [
  { id: 'R1', capacity: 120 },
  { id: 'R2', capacity: 120 },
];

/** Wyndor Glass (Hillier & Lieberman) — канонический якорь для теневых цен. */
const WYNDOR = { c: [3, 5], A: [[1, 0], [0, 2], [3, 2]], b: [4, 12, 18] };

/**
 * НЕЗАВИСИМЫЙ маршрут для задач с двумя переменными: оптимум ЛП лежит в вершине,
 * поэтому перебираем пересечения всех пар граничных прямых (включая оси).
 * Симплекс здесь не участвует — иначе тест доказывал бы согласие кода с самим собой.
 */
function bruteForce2D(c: number[], A: number[][], b: number[]): number {
  const rows: Array<[number, number, number]> = [
    ...A.map((r, i) => [r[0]!, r[1]!, b[i]!] as [number, number, number]),
    [1, 0, 0],
    [0, 1, 0],
  ];
  let best = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const [a1, b1, c1] = rows[i]!;
      const [a2, b2, c2] = rows[j]!;
      const det = a1 * b2 - a2 * b1;
      if (Math.abs(det) < 1e-12) continue;
      const x = (c1 * b2 - c2 * b1) / det;
      const y = (a1 * c2 - a2 * c1) / det;
      if (x < -1e-9 || y < -1e-9) continue;
      let ok = true;
      for (let k = 0; k < A.length; k++) {
        if (A[k]![0]! * x + A[k]![1]! * y > b[k]! + 1e-9) { ok = false; break; }
      }
      if (!ok) continue;
      best = Math.max(best, c[0]! * x + c[1]! * y);
    }
  }
  return best;
}

// ─────────────────────────────────────────────────────────────────────────────
// ШАГ 1 — НАЙТИ ОГРАНИЧЕНИЕ
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф33 шаг 1: найти ограничение', () => {
  it('мощность станции = c·μ·A/v, а не голое μ', () => {
    expect(rawCapacity({ id: 'x', servers: 2, rate: 10 })).toBeCloseTo(20, 12);
    expect(rawCapacity({ id: 'x', servers: 2, rate: 10, visits: 4 })).toBeCloseTo(5, 12);
    expect(rawCapacity({ id: 'x', servers: 2, rate: 10, availability: 0.85 })).toBeCloseTo(17, 12);
  });

  it('базовая цепь: горлышко S2, TH_max = 10, отрыв по ρ больше 0.1', () => {
    const r = identifyConstraint(LINE);
    expect(r.kind).toBe('station');
    expect(r.stationId).toBe('S2');
    expect(r.thMax).toBeCloseTo(10, 12);
    expect(r.capacities).toEqual([12, 10, 20]);
    expect(r.loads[1]).toBeCloseTo(3, 12); // 30/10
    expect(r.gap).toBeCloseTo(3 - 2.5, 12); // ρ(S2)=3.0 против ρ(S1)=2.5
    expect(r.gap).toBeGreaterThan(0.1); // требование анти-гейминга генератора
    expect(r.nextStationIndex).toBe(0);
    expect(r.nextLimit).toBeCloseTo(12, 12);
  });

  it('🔴 ЛОВУШКА: самая медленная станция ≠ горлышко — решает visit ratio', () => {
    const r = identifyConstraint(VISITS);
    expect(r.stationId).toBe('B');
    expect(r.thMax).toBeCloseTo(20 / 3, 12);

    // МУТАЦИЯ: наивное правило «горлышко = минимальный μ» указывает на другую станцию.
    // Если бы toc.ts делил не на visits, тест выше зеленел бы на неверном ответе.
    const naiveSlowest = VISITS.stations.reduce((bi, st, i, all) => (st.rate < all[bi]!.rate ? i : bi), 0);
    expect(VISITS.stations[naiveSlowest]!.id).toBe('C');
    expect(naiveSlowest).not.toBe(r.stationIndex);
  });

  it('🔴 ЛОВУШКА: ограничение — РЫНОК, и покупка станка даёт ровно ноль', () => {
    const market: TocSystem = { ...LINE, demand: 5 };
    const r = identifyConstraint(market);
    expect(r.kind).toBe('market');
    expect(r.thMax).toBeCloseTo(5, 12);

    const bought = elevateConstraint(market, 2); // удвоили самую слабую станцию
    expect(bought.thAfter).toBeCloseTo(5, 12);
    expect(bought.gain).toBeCloseTo(0, 12);
    // вся купленная мощность — в мусор: 10 ед./ч сверх точки, где она перестаёт помогать
    expect(bought.wastedCapacity).toBeCloseTo(10 * (2 - 0.5), 12);

    // МУТАЦИЯ второго конъюнкта: при спросе выше мощности та же покупка ДАЁТ прирост
    const scarce = elevateConstraint({ ...LINE, demand: 30 }, 1.1);
    expect(scarce.gain).toBeCloseTo(1, 12);
  });

  it('ДВА МАРШРУТА: закрытая форма мощностей == флюид-рекурсия при полном запуске', () => {
    // маршрут 1 — формула capacity_j = raw_j · Π_{k≥j} y_k
    const caps = systemCapacities(YIELDS.stations);
    expect(caps[0]).toBeCloseTo(20 * 0.9 * 0.8 * 0.95, 12); // 13.68
    expect(caps[1]).toBeCloseTo(10 * 0.8 * 0.95, 12); // 7.6
    expect(caps[2]).toBeCloseTo((15 / 2) * 0.95, 12); // 7.125
    expect(throughput(YIELDS)).toBeCloseTo(7.125, 12);

    // маршрут 2 — пошаговая рекурсия потока, формулой не пользуется вовсе
    const flow = fluidLine(YIELDS, pushReleaseRate(YIELDS), 1);
    expect(flow.outputRate).toBeCloseTo(7.125, 12);
    expect(identifyConstraint(YIELDS).stationId).toBe('Y3');
  });

  it('вырожденные входы отвергаются, а не считаются молча', () => {
    expect(() => identifyConstraint({ demand: 10, stations: [] })).toThrow();
    expect(() => identifyConstraint({ demand: 0, stations: LINE.stations })).toThrow();
    expect(() => identifyConstraint({ demand: 10, stations: [{ id: 'a', servers: 1, rate: 1, yield: 1.5 }] })).toThrow();
    expect(() => identifyConstraint({ demand: 10, stations: [{ id: 'a', servers: 1, rate: 1, visits: 0 }] })).toThrow();
    expect(() => fluidLine(LINE, Number.POSITIVE_INFINITY)).toThrow();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ШАГ 2 — ВЫЖАТЬ (exploit)
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф33 шаг 2: выжать ограничение — и только его', () => {
  it('доступность горлышка 0.8 → 1.0 поднимает выход ровно на 25%', () => {
    const sys: TocSystem = { ...LINE, stations: LINE.stations.map((s, i) => (i === 1 ? { ...s, availability: 0.8 } : s)) };
    expect(throughput(sys)).toBeCloseTo(8, 12);
    const r = exploitConstraint(sys, { availability: 1 });
    expect(r.wasConstraint).toBe(true);
    expect(r.thBefore).toBeCloseTo(8, 12);
    expect(r.thAfter).toBeCloseTo(10, 12);
    expect(r.gain).toBeCloseTo(2, 12);
  });

  it('🔴 ТОТ ЖЕ выжим на НЕ-горлышке даёт ровно 0 — «час на не-горлышке это мираж»', () => {
    const sys: TocSystem = {
      ...LINE,
      stations: [
        { id: 'S1', servers: 1, rate: 15, availability: 0.8 }, // 12 — всё ещё не горлышко
        { id: 'S2', servers: 1, rate: 10 },
        { id: 'S3', servers: 1, rate: 20, availability: 0.8 }, // 16 — тем более
      ],
    };
    expect(identifyConstraint(sys).stationId).toBe('S2');
    for (const idx of [0, 2]) {
      const r = exploitConstraint(sys, { availability: 1 }, idx);
      expect(r.wasConstraint).toBe(false);
      expect(r.gain).toBeCloseTo(0, 12);
    }
    // МУТАЦИЯ: тот же выжим на индексе 1 (горлышко) прирост ДАЁТ — значит нулевой
    // результат выше не следствие сломанной функции
    expect(exploitConstraint(sys, { availability: 0.5 }, 1).gain).toBeCloseTo(-5, 12);
  });

  it('годность горлышка входит в выход системы мультипликативно', () => {
    const sys: TocSystem = { ...LINE, stations: LINE.stations.map((s, i) => (i === 1 ? { ...s, yield: 0.9 } : s)) };
    expect(throughput(sys)).toBeCloseTo(9, 12);
    expect(exploitConstraint(sys, { yield: 1 }).gain).toBeCloseTo(1, 12);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ШАГ 3 — ПОДЧИНИТЬ + DBR
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф33 шаг 3 / DBR: неограниченный запуск не покупает ни одной единицы выпуска', () => {
  it('push против rope: выпуск ИДЕНТИЧЕН, запас растёт на 20 ед./ч', () => {
    const r = subordinateRelease(LINE, 1);
    expect(r.drumRate).toBeCloseTo(10, 12);
    expect(r.push.releaseRate).toBeCloseTo(30, 12);
    expect(r.rope.releaseRate).toBeCloseTo(10, 12);
    expect(r.push.outputRate).toBeCloseTo(10, 12);
    expect(r.rope.outputRate).toBeCloseTo(10, 12);

    // КОНЪЮНКТ 1: выпуск не изменился
    expect(r.outputGain).toBeCloseTo(0, 12);
    // КОНЪЮНКТ 2: за это заплачено запасом
    expect(r.wipPenalty).toBeCloseTo(20, 12); // 30 запущено − 10 вышло
    expect(r.inProcessPenalty).toBeCloseTo(2, 12); // из них 2 ед./ч стоят в цехе перед S2
    expect(r.rope.wipGrowthRate).toBeCloseTo(0, 12);
  });

  it('за 8 часов толкающий запуск замораживает 160 единиц и не даёт ни одной лишней', () => {
    const r = subordinateRelease(LINE, 8);
    expect(r.push.totalOutput).toBeCloseTo(80, 12);
    expect(r.rope.totalOutput).toBeCloseTo(80, 12);
    expect(r.wipPenalty).toBeCloseTo(160, 12);
  });

  it('тождество сохранения: запас = запуск − выпуск (иначе движок теряет материю)', () => {
    for (const rate of [5, 10, 12, 30, 100]) {
      const f = fluidLine(LINE, rate, 3);
      expect(f.wipGrowthRate).toBeCloseTo(f.releaseRate - f.outputRate, 12);
      expect(f.wipAtHorizon).toBeCloseTo((f.releaseRate - f.outputRate) * 3, 12);
      expect(f.backlogGrowthRate + f.inProcessGrowthRate).toBeCloseTo(f.wipGrowthRate, 12);
    }
  });

  it('🔴 МУТАЦИЯ: движок без потолка мощности отчитался бы о выпуске 30 вместо 10', () => {
    /**
     * Мутируем ровно тот конъюнкт, который делает всё утверждение содержательным, —
     * срез потока по мощности станции. Без него `outputGain` перестаёт быть нулём,
     * и весь тест выше падает. Значит, ноль там не пустой.
     */
    const mutated = (sys: TocSystem, release: number): number => {
      let flow = release;
      for (const st of sys.stations) flow = flow * (st.yield ?? 1); // p_j = a_j, потолка нет
      return flow;
    };
    expect(mutated(LINE, 30)).toBeCloseTo(30, 12);
    expect(fluidLine(LINE, 30, 1).outputRate).toBeCloseTo(10, 12);
  });

  it('когда ограничивает рынок, верёвка и толкание совпадают — штраф ноль', () => {
    // МУТАЦИЯ второго конъюнкта: wipPenalty > 0 верно НЕ всегда, а при спросе выше мощности
    const r = subordinateRelease({ ...LINE, demand: 8 }, 1);
    expect(r.outputGain).toBeCloseTo(0, 12);
    expect(r.wipPenalty).toBeCloseTo(0, 12);
  });
});

describe('Ф33 DBR: разгон не-горлышка', () => {
  it('🔴 +50% НЕ-горлышку выше по потоку: выпуск +0, НЗП в цехе ×4', () => {
    const r = speedUpEffect(LINE, 0, 1.5, 1);
    expect(r.isConstraint).toBe(false);
    expect(r.upstream).toBe(true);
    // КОНЪЮНКТ 1 — выпуск не сдвинулся
    expect(r.thBefore).toBeCloseTo(10, 12);
    expect(r.thAfter).toBeCloseTo(10, 12);
    expect(r.thGain).toBeCloseTo(0, 12);
    // КОНЪЮНКТ 2 — НЗП внутри линии выросло с 2 до 8 ед./ч
    expect(r.inProcessBefore).toBeCloseTo(2, 12);
    expect(r.inProcessAfter).toBeCloseTo(8, 12);
    expect(r.inProcessGain).toBeCloseTo(6, 12);
    // а ВЕСЬ запас не изменился: сырьё просто переехало со двора в цех
    expect(r.wipGain).toBeCloseTo(0, 12);
  });

  it('🔴 МУТАЦИЯ конъюнкта 1: тот же разгон ГОРЛЫШКА выпуск увеличивает', () => {
    const r = speedUpEffect(LINE, 1, 1.1, 1);
    expect(r.isConstraint).toBe(true);
    expect(r.thGain).toBeCloseTo(1, 12); // +10% мощности горлышка → +10% выхода
    expect(r.inProcessGain).toBeCloseTo(-1, 12); // и НЗП при этом ПАДАЕТ
  });

  it('🔴 МУТАЦИЯ конъюнкта 2: разгон не-горлышка НИЖЕ по потоку не меняет вообще ничего', () => {
    const r = speedUpEffect(LINE, 2, 2, 1);
    expect(r.upstream).toBe(false);
    expect(r.thGain).toBeCloseTo(0, 12);
    expect(r.inProcessGain).toBeCloseTo(0, 12); // второй конъюнкт нарушен — и это ожидаемо
  });

  it('машинный пруф афоризма: +50% ЛЮБОМУ не-горлышку даёт ΔTH < 1e-12', () => {
    const base = identifyConstraint(LINE);
    for (let i = 0; i < LINE.stations.length; i++) {
      if (i === base.stationIndex) continue;
      expect(throughput(scaleStation(LINE, i, 1.5)) - base.thMax).toBeLessThan(1e-12);
    }
    // и та же проверка на цепи с браком/визитами — чтобы утверждение не было
    // артефактом одной конфигурации
    const b2 = identifyConstraint(YIELDS);
    for (let i = 0; i < YIELDS.stations.length; i++) {
      if (i === b2.stationIndex) continue;
      expect(throughput(scaleStation(YIELDS, i, 1.5)) - b2.thMax).toBeLessThan(1e-12);
    }
    // ×1.05 — внутри точки переезда (она здесь 7.6/7.125 = 1.0667), прирост линеен
    expect(throughput(scaleStation(YIELDS, b2.stationIndex, 1.05)) / b2.thMax).toBeCloseTo(1.05, 10);
  });
});

describe('Ф33 DBR: буфер защищает временем, а не штуками', () => {
  it('буфер 20 ед. при барабане 10 ед./ч = 2 часа защиты; сбой 3 ч съедает 10 единиц выпуска', () => {
    const r = bufferProtection({ drumRate: 10, bufferUnits: 20, upstreamCapacity: 12, disruptionHours: 3 });
    expect(r.bufferHours).toBeCloseTo(2, 12);
    expect(r.starvationHours).toBeCloseTo(1, 12);
    expect(r.lostOutput).toBeCloseTo(10, 12);
    expect(r.protectedFully).toBe(false);
    expect(r.minBufferUnits).toBeCloseTo(30, 12);
    expect(r.refillHours).toBeCloseTo(10, 12); // 20 ед. при защитной мощности 2 ед./ч
  });

  it('буфер ровно в 30 единиц закрывает сбой полностью — граница проверена с обеих сторон', () => {
    expect(bufferProtection({ drumRate: 10, bufferUnits: 30, upstreamCapacity: 12, disruptionHours: 3 }).protectedFully).toBe(true);
    expect(bufferProtection({ drumRate: 10, bufferUnits: 29.99, upstreamCapacity: 12, disruptionHours: 3 }).protectedFully).toBe(false);
    expect(bufferProtection({ drumRate: 10, bufferUnits: 29.99, upstreamCapacity: 12, disruptionHours: 3 }).lostOutput).toBeCloseTo(0.01, 9);
  });

  it('🔴 МУТАЦИЯ: правило «буфер в штуках ≥ длительность сбоя» даёт ЛОЖНУЮ защиту', () => {
    const p = { drumRate: 10, bufferUnits: 20, upstreamCapacity: 12, disruptionHours: 3 };
    const naiveSaysProtected = p.bufferUnits >= p.disruptionHours; // 20 ≥ 3 — «всё нормально»
    expect(naiveSaysProtected).toBe(true);
    expect(bufferProtection(p).protectedFully).toBe(false); // а на деле 10 единиц потеряно
  });

  it('🔴 подчинение «под ноль» убивает буфер: без защитной мощности он не восстановится НИКОГДА', () => {
    const cut = bufferProtection({ drumRate: 10, bufferUnits: 30, upstreamCapacity: 10, disruptionHours: 3 });
    expect(cut.protectiveCapacity).toBeCloseTo(0, 12);
    expect(cut.refillHours).toBe(Number.POSITIVE_INFINITY);
    expect(cut.protectedFully).toBe(true); // первый сбой пережили — и на этом всё
    // мутация конъюнкта: 20% защитной мощности возвращают восстановление в конечное время
    const kept = bufferProtection({ drumRate: 10, bufferUnits: 30, upstreamCapacity: 12, disruptionHours: 3 });
    expect(kept.refillHours).toBeCloseTo(15, 12);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ШАГИ 4 и 5 — РАСШИРИТЬ и НЕ ДАТЬ ИНЕРЦИИ
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф33 шаг 4: расширить — и увидеть, куда ограничение переехало', () => {
  it('+10% мощности горлышка = +10% выхода, ограничение на месте', () => {
    const r = elevateConstraint(LINE, 1.1);
    expect(r.stationIndex).toBe(1);
    expect(r.thAfter).toBeCloseTo(11, 12);
    expect(r.gain).toBeCloseTo(1, 12);
    expect(r.migrated).toBe(false);
    expect(r.wastedCapacity).toBeCloseTo(0, 12);
  });

  it('за точкой переезда (×1.2) каждая купленная единица мощности бесполезна', () => {
    const r = elevateConstraint(LINE, 1.5);
    expect(r.migrationFactor).toBeCloseTo(1.2, 12); // закрытая форма: nextLimit/capacity = 12/10
    expect(r.thAfter).toBeCloseTo(12, 12); // упёрлись в S1, а не в 15
    expect(r.gain).toBeCloseTo(2, 12);
    expect(r.migrated).toBe(true);
    expect(r.after.stationId).toBe('S1');
    expect(r.wastedCapacity).toBeCloseTo(3, 12); // 10·(1.5 − 1.2)
  });

  it('ДВА МАРШРУТА к точке переезда: закрытая форма == численно найденный излом', () => {
    const closed = elevateConstraint(LINE, 1.5).migrationFactor;
    // численный маршрут: сканируем коэффициент и ищем, где производная выхода обнуляется
    let breakpoint = Number.NaN;
    const h = 1e-4;
    for (let f = 1; f <= 2; f += h) {
      const d = (throughput(scaleStation(LINE, 1, f + h)) - throughput(scaleStation(LINE, 1, f))) / h;
      if (d < 1e-9) { breakpoint = f; break; }
    }
    expect(breakpoint).toBeCloseTo(closed, 3);
    expect(closed).toBeCloseTo(1.2, 12);
  });
});

describe('Ф33 шаг 5: инерция становится новым ограничением', () => {
  it('🔴 мощность куплена, верёвка осталась старой → получено 0% прироста', () => {
    const r = inertiaCheck(LINE, 1.5, 1);
    expect(r.staleDrumRate).toBeCloseTo(10, 12);
    expect(r.achievable).toBeCloseTo(12, 12);
    expect(r.loss).toBeCloseTo(2, 12);
    expect(r.lossShare).toBeCloseTo(1, 12); // ВЕСЬ прирост потерян политикой
    expect(r.wipUnderStalePolicy).toBeCloseTo(0, 12); // и НЗП тоже нет — просто нет выпуска
  });

  it('МУТАЦИЯ: верёвка, перевязанная на новый барабан, отдаёт прирост целиком', () => {
    const after = elevateConstraint(LINE, 1.5).system;
    const retied = fluidLine(after, ropeReleaseRate(after), 1);
    expect(retied.outputRate).toBeCloseTo(12, 12);
    expect(retied.wipGrowthRate).toBeCloseTo(0, 12);
  });

  it('пять шагов одним прогоном дают согласованную трассу', () => {
    const sys: TocSystem = { ...LINE, stations: LINE.stations.map((s, i) => (i === 1 ? { ...s, availability: 0.8 } : s)) };
    const t = fiveFocusingSteps(sys, { exploit: { availability: 1 }, elevateFactor: 1.5, horizon: 1 });
    expect(t.identify.stationId).toBe('S2');
    expect(t.identify.thMax).toBeCloseTo(8, 12);
    expect(t.exploit!.gain).toBeCloseTo(2, 12); // 8 → 10 без покупки мощности
    expect(t.subordinate.outputGain).toBeCloseTo(0, 12);
    expect(t.elevate!.thAfter).toBeCloseTo(12, 12);
    expect(t.inertia!.lossShare).toBeCloseTo(1, 12);
    expect(t.thFinal).toBeCloseTo(12, 12);
    // порядок шагов не декоративный: выжим (бесплатный) дал 2, покупка — ещё 2
    expect(t.exploit!.gain + t.elevate!.gain).toBeCloseTo(t.thFinal - t.identify.thMax, 12);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// М33.3 — ПРОДУКТОВЫЙ МИКС: где эвристика ToC верна и где она ломается
// ─────────────────────────────────────────────────────────────────────────────

describe('М33.3 якорь P&Q: одно ограничение — эвристика ToC ДАЁТ ВЕРНЫЙ ОТВЕТ', () => {
  it('ресурс B перегружен на 125%, T/CU: P = $3/мин против Q = $2/мин', () => {
    expect(resourceLoads(PQ_PRODUCTS, PQ_RESOURCES)[0]).toBeCloseTo(1.25, 12);
    const h = tocHeuristicMix(PQ_PRODUCTS, PQ_RESOURCES);
    expect(h.ratios[0]).toBeCloseTo(3, 12);
    expect(h.ratios[1]).toBeCloseTo(2, 12);
    expect(h.order).toEqual([0, 1]);
  });

  it('приоритет P: x=(100,30), проход 6300, чистая прибыль +$300/нед', () => {
    const cmp = compareMix(PQ_PRODUCTS, PQ_RESOURCES);
    expect(cmp.heuristic.x[0]).toBeCloseTo(100, 9);
    expect(cmp.heuristic.x[1]).toBeCloseTo(30, 9);
    expect(cmp.heuristic.throughput).toBeCloseTo(6300, 9);
    expect(cmp.heuristic.throughput - PQ_OPERATING_EXPENSE).toBeCloseTo(300, 9);
    expect(cmp.lp.throughput).toBeCloseTo(6300, 9);
    expect(cmp.heuristicOptimal).toBe(true);
    expect(cmp.gap).toBeCloseTo(0, 9);
    expect(cmp.overloadedResources).toBe(1);
  });

  it('🔴 МУТАЦИЯ «мир себестоимости»: сортировка по МАРЖЕ вместо T/CU даёт −$300', () => {
    /**
     * Маржа Q выше ($60 против $45) — и именно поэтому учёт себестоимости
     * рекомендует Q. Правило T/CU даёт обратный ответ, и разница между ними
     * ровно $600/нед: прибыль +300 против убытка −300.
     */
    const byMargin = [...PQ_PRODUCTS].sort((a, b) => b.throughputPerUnit - a.throughputPerUnit);
    let capacity = PQ_RESOURCES[0]!.capacity;
    let th = 0;
    for (const p of byMargin) {
      const qty = Math.min(p.demand, capacity / p.usage[0]!);
      capacity -= qty * p.usage[0]!;
      th += qty * p.throughputPerUnit;
    }
    expect(byMargin[0]!.id).toBe('Q');
    expect(th).toBeCloseTo(5700, 9);
    expect(th - PQ_OPERATING_EXPENSE).toBeCloseTo(-300, 9);
    expect(tocHeuristicMix(PQ_PRODUCTS, PQ_RESOURCES).throughput - th).toBeCloseTo(600, 9);
  });

  it('reduced cost объясняет, почему Q не добрал спрос', () => {
    const lp = lpMix(PQ_PRODUCTS, PQ_RESOURCES);
    expect(lp.x[1]).toBeCloseTo(30, 9);
    expect(lp.demandPrices[0]).toBeCloseTo(15, 9); // за право продать ещё одну P дают $15
    expect(lp.demandPrices[1]).toBeCloseTo(0, 9); // спрос на Q не выбран — его цена ноль
  });
});

describe('🔴 М33.3 ЯДРО ФАЗЫ: конфигурация, где эвристика ToC расходится с ЛП', () => {
  it('ЛП: x=y=40, Z*=4400 — подтверждено перебором вершин и двойственными', () => {
    const lp = lpMix(XY_PRODUCTS, XY_RESOURCES);
    expect(lp.throughput).toBeCloseTo(4400, 9);
    expect(lp.x[0]).toBeCloseTo(40, 9);
    expect(lp.x[1]).toBeCloseTo(40, 9);

    // МАРШРУТ 2 — перебор вершин, симплекс не участвует
    const A = [[2, 1], [1, 2], [1, 0], [0, 1]];
    const b = [120, 120, 60, 60];
    expect(bruteForce2D([60, 50], A, b)).toBeCloseTo(4400, 9);

    // МАРШРУТ 3 — двойственные посчитаны руками: 2u+v=60, u+2v=50 ⇒ u=70/3, v=40/3
    expect(lp.shadowPrices[0]).toBeCloseTo(70 / 3, 9);
    expect(lp.shadowPrices[1]).toBeCloseTo(40 / 3, 9);
    expect(120 * (70 / 3) + 120 * (40 / 3)).toBeCloseTo(4400, 9);
    expect(lp.demandPrices.every((p) => Math.abs(p) < 1e-9)).toBe(true); // спрос не связывает
  });

  it('ОБА ресурса перегружены одинаково (ρ = 1.5) — «одно горлышко» назвать нельзя', () => {
    expect(resourceLoads(XY_PRODUCTS, XY_RESOURCES)).toEqual([1.5, 1.5]);
    expect(compareMix(XY_PRODUCTS, XY_RESOURCES).overloadedResources).toBe(2);
    expect(compareMix(XY_PRODUCTS, XY_RESOURCES).bindingResources).toEqual([0, 1]);
  });

  it('🔴 назначили горлышком R1 → 3000 против 4400 у ЛП: потеря 1400 (−31.8%)', () => {
    const cmp = compareMix(XY_PRODUCTS, XY_RESOURCES, 0);
    expect(cmp.heuristic.x).toEqual([0, 60]); // T/CU на R1: Y=50 > X=30 ⇒ грузим Y
    expect(cmp.heuristic.throughput).toBeCloseTo(3000, 9);
    expect(cmp.heuristic.feasible).toBe(true); // план допустим — сравнение честное
    expect(cmp.gap).toBeCloseTo(1400, 9);
    expect(cmp.gapPct).toBeCloseTo(31.818, 3);
    expect(cmp.heuristicOptimal).toBe(false);
  });

  it('🔴 назначили горлышком R2 → 3600 против 4400: потеря 800 (−18.2%)', () => {
    const cmp = compareMix(XY_PRODUCTS, XY_RESOURCES, 1);
    expect(cmp.heuristic.x).toEqual([60, 0]);
    expect(cmp.heuristic.throughput).toBeCloseTo(3600, 9);
    expect(cmp.gap).toBeCloseTo(800, 9);
    expect(cmp.gapPct).toBeCloseTo(18.1818, 3);
  });

  it('🔴 ЛЮБОЙ выбор ОДНОГО горлышка проигрывает — дело не в «выбрали не тот ресурс»', () => {
    const best = bestSingleConstraintMix(XY_PRODUCTS, XY_RESOURCES);
    expect(best.byConstraint).toEqual([3000, 3600]);
    expect(best.best.throughput).toBeCloseTo(3600, 9);
    expect(lpMix(XY_PRODUCTS, XY_RESOURCES).throughput - best.best.throughput).toBeCloseTo(800, 9);
    // мутация: на P&Q (одно ограничение) лучший выбор совпадает с ЛП — правило не сломано вообще
    const pq = bestSingleConstraintMix(PQ_PRODUCTS, PQ_RESOURCES);
    expect(pq.best.throughput).toBeCloseTo(lpMix(PQ_PRODUCTS, PQ_RESOURCES).throughput, 9);
  });

  it('анти-гейминг: план ЛП допустим, спрос не превышен, отрицательный выпуск отвергается', () => {
    const lp = lpMix(XY_PRODUCTS, XY_RESOURCES);
    expect(lp.feasible).toBe(true);
    expect(lp.resourceUsed).toEqual([120, 120]);
    const cheat = evaluateMix(XY_PRODUCTS, XY_RESOURCES, [60, 60]);
    expect(cheat.feasible).toBe(false);
    expect(cheat.violations.length).toBe(2); // оба ресурса превышены
    const negative = evaluateMix(XY_PRODUCTS, XY_RESOURCES, [-1, 10]);
    expect(negative.feasible).toBe(false);
    /**
     * 🔴 Ревью мутацией: первая редакция проверяла превышение спроса планом [0, 61]
     * при мощностях 120 — но он нарушает и ресурс R2 (122 > 120), поэтому мутант
     * «не проверять спрос вовсе» оставался зелёным. Ловушка «мутируй КАЖДЫЙ конъюнкт»
     * в чистом виде. Ресурсы здесь заведомо не связывают, чтобы отвечал ровно спрос.
     */
    const roomy: MixResource[] = [{ id: 'R1', capacity: 1000 }, { id: 'R2', capacity: 1000 }];
    const overDemand = evaluateMix(XY_PRODUCTS, roomy, [0, 61]);
    expect(overDemand.feasible).toBe(false);
    expect(overDemand.violations).toEqual(['Y: выпуск 61 выше спроса 60']);
    expect(evaluateMix(XY_PRODUCTS, roomy, [0, 60]).feasible).toBe(true); // граница проходима
  });
});

describe('🔴 М33.3 перебор: насколько часто эвристика ToC расходится с ЛП', () => {
  /**
   * Одиночный якорь мог бы оказаться курьёзом. Поэтому — сплошной перебор сетки:
   * два продукта × два ресурса, все комбинации проходов, норм расхода и мощности.
   * Проверяются три утверждения, и все три — замером, а не верой.
   */
  const T_GRID = [40, 50, 60];
  const A_GRID = [1, 2, 3];
  const CAP2_GRID = [100, 120, 150];

  interface Row { gap: number; overloaded: number }
  const rows: Row[] = [];
  for (const t1 of T_GRID) for (const t2 of T_GRID)
    for (const a11 of A_GRID) for (const a12 of A_GRID)
      for (const a21 of A_GRID) for (const a22 of A_GRID)
        for (const cap2 of CAP2_GRID) {
          const products: MixProduct[] = [
            { id: 'X', throughputPerUnit: t1, usage: [a11, a21], demand: 60 },
            { id: 'Y', throughputPerUnit: t2, usage: [a12, a22], demand: 60 },
          ];
          const resources: MixResource[] = [{ id: 'R1', capacity: 120 }, { id: 'R2', capacity: cap2 }];
          const cmp = compareMix(products, resources);
          rows.push({ gap: cmp.gap, overloaded: cmp.overloadedResources });
        }

  it(`перебрано ${rows.length} конфигураций; эвристика НИ РАЗУ не превзошла ЛП`, () => {
    expect(rows.length).toBe(2187);
    for (const r of rows) expect(r.gap).toBeGreaterThan(-1e-7);
  });

  it('ЗАМЕР: расходятся 466 из 2187 (21.3%), максимальная потеря — 1600 (40% от ЛП)', () => {
    /**
     * Числа пиннуются как ЗАМЕР, а не как оценка: перебор детерминирован, и любой
     * сдвиг в эвристике, в симплексе или в определении загрузки будет виден сразу.
     */
    const diverging = rows.filter((r) => r.gap > 1e-7);
    expect(diverging.length).toBe(466);
    expect(rows.filter((r) => r.overloaded === 0).length).toBe(18);
    const worst = Math.max(...diverging.map((r) => r.gap));
    expect(worst).toBeCloseTo(1600, 6);
  });

  it('худшая найденная конфигурация: эвристика 2400 против 4000 у ЛП', () => {
    /**
     * X: T=40, 1 ч на R1, 2 ч на R2. Y: T=60, 2 ч на R1, 1 ч на R2. Оба ресурса
     * по 120 ч, спрос по 60. Загрузки равны (1.5 и 1.5) — «горлышко» назвать нельзя
     * в принципе. Эвристика на R1 берёт X (T/CU 40 против 30) и выедает R2 досуха;
     * ЛП делает по 40 каждого и получает на 66.7% больше.
     */
    const products: MixProduct[] = [
      { id: 'X', throughputPerUnit: 40, usage: [1, 2], demand: 60 },
      { id: 'Y', throughputPerUnit: 60, usage: [2, 1], demand: 60 },
    ];
    const resources: MixResource[] = [{ id: 'R1', capacity: 120 }, { id: 'R2', capacity: 120 }];
    const cmp = compareMix(products, resources);
    expect(cmp.heuristic.x).toEqual([60, 0]);
    expect(cmp.heuristic.throughput).toBeCloseTo(2400, 9);
    expect(cmp.lp.x[0]).toBeCloseTo(40, 9);
    expect(cmp.lp.x[1]).toBeCloseTo(40, 9);
    expect(cmp.lp.throughput).toBeCloseTo(4000, 9);
    expect(cmp.gap).toBeCloseTo(1600, 9);
    expect(cmp.gapPct).toBeCloseTo(40, 6);
    // независимый маршрут — перебор вершин
    expect(bruteForce2D([40, 60], [[1, 2], [2, 1], [1, 0], [0, 1]], [120, 120, 60, 60])).toBeCloseTo(4000, 9);
    // и снова: лучший выбор ОДНОГО горлышка тоже не спасает
    expect(Math.max(...bestSingleConstraintMix(products, resources).byConstraint)).toBeLessThan(4000 - 1e-6);
  });

  it('🔴 ТЕОРЕМА замером: при ОДНОМ перегруженном ресурсе расхождений НЕТ ни одного', () => {
    /**
     * Это не совпадение: с единственным связывающим ограничением правило T/CU —
     * в точности жадный алгоритм дробного рюкзака, а он доказуемо оптимален.
     * Ломается именно множественность ограничений, а не сама идея приоритета.
     */
    const single = rows.filter((r) => r.overloaded === 1);
    expect(single.length).toBe(369);
    expect(single.filter((r) => r.gap > 1e-7).length).toBe(0);

    // МУТАЦИЯ: та же выборка при ДВУХ перегруженных ресурсах расхождения содержит —
    // значит ноль выше не следствие того, что расхождений нет вообще нигде
    const multi = rows.filter((r) => r.overloaded >= 2);
    expect(multi.length).toBe(1800);
    expect(multi.filter((r) => r.gap > 1e-7).length).toBe(466);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ТЕНЕВЫЕ ЦЕНЫ: цена расширения горлышка и границы её действия
// ─────────────────────────────────────────────────────────────────────────────

describe('Ф33 теневая цена = цена расширения горлышка, но только В ДИАПАЗОНЕ', () => {
  it('Wyndor, ограничение 2: цена 1.5 действует на [6, 18] — выведено руками', () => {
    /**
     * Ручной вывод (независимый маршрут): пока x₁ ≤ 4 и x₁ ≥ 0, оптимум даёт
     * x₂ = b₂/2, x₁ = (18−b₂)/3, z = 18 + 1.5·b₂. Условие x₁ ≤ 4 ⇒ b₂ ≥ 6;
     * условие x₁ ≥ 0 ⇒ b₂ ≤ 18. Значит диапазон b₂ ∈ [6, 18], то есть −6/+6.
     */
    const r = rhsRange(WYNDOR.c, WYNDOR.A, WYNDOR.b, 1);
    expect(r.shadowPrice).toBeCloseTo(1.5, 9);
    expect(r.allowableIncrease).toBeCloseTo(6, 6);
    expect(r.allowableDecrease).toBeCloseTo(6, 6);
    expect(r.upper).toBeCloseTo(18, 6);
    expect(r.lower).toBeCloseTo(6, 6);
  });

  it('ПОЛОВИНА 1 — внутри диапазона прирост ровно y·δ на каждом шаге', () => {
    const base = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b);
    for (const delta of [0.5, 1, 3, 5.9, 6]) {
      const b = [...WYNDOR.b];
      b[1] += delta;
      expect(simplexMax(WYNDOR.c, WYNDOR.A, b).z - base.z).toBeCloseTo(1.5 * delta, 6);
    }
    expect(simplexMax(WYNDOR.c, WYNDOR.A, [4, 18, 18]).z).toBeCloseTo(45, 9);
  });

  it('🔴 ПОЛОВИНА 2 — за границей цена НЕ действует: сверху 0, снизу 2.5', () => {
    const r = rhsRange(WYNDOR.c, WYNDOR.A, WYNDOR.b, 1);
    expect(r.rateAbove).toBeCloseTo(0, 6);
    expect(r.rateAbove).toBeLessThan(r.shadowPrice - 1e-6);
    expect(r.rateBelow).toBeCloseTo(2.5, 6);
    expect(r.rateBelow).toBeGreaterThan(r.shadowPrice + 1e-6);

    // прямая проверка: за верхней границей +6 единиц ресурса дают НОЛЬ, а не +9
    const base = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b).z;
    expect(simplexMax(WYNDOR.c, WYNDOR.A, [4, 24, 18]).z - base).toBeCloseTo(9, 9);
    expect(simplexMax(WYNDOR.c, WYNDOR.A, [4, 24, 18]).z - base).not.toBeCloseTo(1.5 * 12, 3);
    // а под нижней границей (b₂ = 6) потери идут БЫСТРЕЕ обещанного:
    // следующие −2 единицы стоят 5, а не 3 = 1.5·2
    const atLower = simplexMax(WYNDOR.c, WYNDOR.A, [4, 6, 18]).z;
    expect(atLower).toBeCloseTo(27, 9);
    expect(base - atLower).toBeCloseTo(1.5 * 6, 9); // внутри диапазона — ровно по цене
    expect(atLower - simplexMax(WYNDOR.c, WYNDOR.A, [4, 4, 18]).z).toBeCloseTo(5, 9);
  });

  it('неактивное ограничение: цена 0, вверх без предела, вниз только до 2', () => {
    const r = rhsRange(WYNDOR.c, WYNDOR.A, WYNDOR.b, 0);
    expect(r.shadowPrice).toBeCloseTo(0, 9);
    expect(r.allowableIncrease).toBe(Number.POSITIVE_INFINITY);
    expect(r.increaseCapped).toBe(true);
    expect(r.allowableDecrease).toBeCloseTo(2, 6); // x₁ = 2 в оптимуме — вот и весь запас
    expect(r.rateBelow).toBeCloseTo(3, 6); // ниже 2 каждая единица стоит уже 3
  });

  it('🔴 МУТАЦИЯ: подмена теневой цены схлопывает диапазон в ноль', () => {
    /**
     * Если бы цена была посчитана неверно (например, 1.6 вместо 1.5), предикат
     * «прогноз держится» ломался бы сразу же, и диапазон вырождался. Проверяем это
     * локальной копией поиска с подменённой ценой — сам rhsRange не трогаем.
     */
    const rangeWith = (y: number): number => {
      const base = simplexMax(WYNDOR.c, WYNDOR.A, WYNDOR.b).z;
      const holds = (d: number): boolean => {
        const b = [...WYNDOR.b];
        b[1] = WYNDOR.b[1]! + d;
        return Math.abs(simplexMax(WYNDOR.c, WYNDOR.A, b).z - (base + y * d)) <= 1e-9 * Math.max(1, base);
      };
      let lo = 0;
      let hi = 16;
      for (let k = 0; k < 60; k++) {
        const mid = (lo + hi) / 2;
        if (holds(mid)) lo = mid; else hi = mid;
      }
      return lo;
    };
    expect(rangeWith(1.5)).toBeCloseTo(6, 6);
    expect(rangeWith(1.6)).toBeLessThan(1e-6);
    expect(rangeWith(1.4)).toBeLessThan(1e-6);
  });
});

describe('🔴 Ф33 стык ToC и двойственности: теневая цена — это T/CU маржинального продукта', () => {
  it('P&Q: цена минуты ресурса B = $2 = T/CU продукта Q, а не самого выгодного P', () => {
    const e = elevationPrice(PQ_PRODUCTS, PQ_RESOURCES, 0);
    expect(e.resourceId).toBe('B');
    expect(e.shadowPrice).toBeCloseTo(2, 9); // = 60/30, T/CU продукта Q
    expect(e.shadowPrice).not.toBeCloseTo(3, 6); // а НЕ 45/15 — это ловушка
  });

  it('диапазон покупки мощности: +600 мин имеют смысл, дальше цена падает до нуля', () => {
    const e = elevationPrice(PQ_PRODUCTS, PQ_RESOURCES, 0);
    expect(e.allowableIncrease).toBeCloseTo(600, 4); // спрос на Q кончится при 3000 мин
    expect(e.worthBuying).toBeCloseTo(600, 4);
    expect(e.maxGain).toBeCloseTo(1200, 3);
    expect(e.rateAbove).toBeCloseTo(0, 4);

    // независимая сверка: при 3000 мин весь спрос закрыт, проход 7500 = 6300 + 1200
    const wider = lpMix(PQ_PRODUCTS, [{ id: 'B', capacity: 3000 }]);
    expect(wider.throughput).toBeCloseTo(7500, 9);
    expect(wider.x).toEqual([100, 50]);
    // а ещё +600 сверху не дают уже ничего
    expect(lpMix(PQ_PRODUCTS, [{ id: 'B', capacity: 3600 }]).throughput).toBeCloseTo(7500, 9);
  });

  it('🔴 ниже диапазона цена минуты РАСТЁТ до $3 — это T/CU уже продукта P', () => {
    const e = elevationPrice(PQ_PRODUCTS, PQ_RESOURCES, 0);
    expect(e.allowableDecrease).toBeCloseTo(900, 4); // при 1500 мин Q уходит в ноль
    expect(e.rateBelow).toBeCloseTo(3, 4);
    // сверка руками: при 1500 мин делается только P, 100 шт, проход 4500
    const tight = lpMix(PQ_PRODUCTS, [{ id: 'B', capacity: 1500 }]);
    expect(tight.throughput).toBeCloseTo(4500, 9);
    expect(tight.x).toEqual([100, 0]);
    expect(6300 - tight.throughput).toBeCloseTo(2 * 900, 9); // ровно y·Δ, диапазон соблюдён
    // а ещё ниже — уже по 3 за минуту: с 1500 до 1200 теряем 900, а не 600
    expect(tight.throughput - lpMix(PQ_PRODUCTS, [{ id: 'B', capacity: 1200 }]).throughput).toBeCloseTo(900, 9);
  });

  it('на конфигурации X/Y цены обоих ресурсов положительны — расширять надо ОБА', () => {
    const e1 = elevationPrice(XY_PRODUCTS, XY_RESOURCES, 0);
    const e2 = elevationPrice(XY_PRODUCTS, XY_RESOURCES, 1);
    expect(e1.shadowPrice).toBeCloseTo(70 / 3, 9);
    expect(e2.shadowPrice).toBeCloseTo(40 / 3, 9);
    expect(e1.allowableIncrease).toBeGreaterThan(0);
    expect(e2.allowableIncrease).toBeGreaterThan(0);
    // и это ровно то, чего одномерная эвристика ToC сказать не может
    expect(compareMix(XY_PRODUCTS, XY_RESOURCES).heuristicOptimal).toBe(false);
  });
});
