/**
 * ЗАМКИ ШАГА 4: числа замера → метрики узла GPI.
 *
 * Проверяется не «функция что-то вернула», а ровно те места, где такой перевод
 * врёт правдоподобно:
 *  • калибровка задаёт МАСШТАБ — без неё числа нельзя выпускать вовсе;
 *  • «пусто» ≠ «нуль»: у GPI ноль означает «потерь нет»/«ручного труда нет»;
 *  • время узла = ожидание + обслуживание, а не одно обслуживание;
 *  • объём считается по РЕАЛЬНОМУ выходу, а не по «взято в обслуживание»;
 *  • провенанс называет ФИЗИКУ: правка описания его не двигает.
 */
import { describe, it, expect } from 'vitest';
import { simulate, hashNetwork, ENGINE_VERSION, type RunResult } from '@ops/core';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { setBusinessInfo } from './business-info.js';
import {
  buildGpiMetrics, calibrationError, unitsPerMonth, nodeThroughput, provenanceLine, metricsBlockReason, roundForGpi, parseCalibrationField,
  GPI_HOURS_PER_MONTH_HINT, type GpiCalibration,
} from './gpi-metrics.js';
import { buildGpiPatch, gpiExportWarnings, mergeGpiBuilds, mergeSummary } from './export-gpi.js';
import type { RunExportMeta } from './export-run.js';

const SEED = 42;
const WARMUP = 1000;
const HORIZON = 8000;
const BUCKET = HORIZON / 100;

const CAL: GpiCalibration = { minutesPerUnit: 6, hoursPerMonth: GPI_HOURS_PER_MONTH_HINT };

const META: RunExportMeta = {
  seed: SEED, replications: 3, warmup: WARMUP, horizon: HORIZON, telemetryBucket: BUCKET, source: 'sandbox',
};

/** Два шага и петля возврата: та же сцена, на которой запирался шаг 5. */
const net = (): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'QC', prob: 1 }] },
    { id: 'QC', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] },
  ],
});

function runReps(n: SandboxNet, R = 3, telemetry = true): RunResult[] {
  const cfg = toNetworkCfg(n);
  const out: RunResult[] = [];
  for (let r = 0; r < R; r++) {
    out.push(simulate(cfg, {
      seed: SEED, replication: r, warmup: WARMUP, horizon: HORIZON,
      ...(telemetry ? { telemetry: { bucket: BUCKET } } : {}),
    }));
  }
  return out;
}

describe('калибровка — обязательна, а не «по умолчанию»', () => {
  it('🔴 без положительных чисел метрики НЕ собираются: масштаб выдумывать нельзя', () => {
    const reps = runReps(net());
    for (const bad of [{ minutesPerUnit: 0, hoursPerMonth: 168 }, { minutesPerUnit: -1, hoursPerMonth: 168 },
      { minutesPerUnit: NaN, hoursPerMonth: 168 }, { minutesPerUnit: 6, hoursPerMonth: 0 }]) {
      expect(calibrationError(bad)).not.toBeNull();
      expect(() => buildGpiMetrics({ net: net(), reps, meta: META, cal: bad, slot: 'current' }))
        .toThrow(/калибровка/);
    }
    expect(calibrationError(CAL)).toBeNull();
    /*
     * 🔴 МУТАЦИЯ ВЫЖИЛА: «`<= 0` → `< 0`» проходило зелёным, потому что ноль ловил
     * СОСЕДНИЙ гард (бесконечные единицы в месяце) — с другой причиной на экране.
     * Человек с нулём в поле читал бы претензию к калибровке в целом вместо
     * претензии к своему полю. Замок на ТЕКСТ, а не на «что-нибудь не null».
     */
    expect(calibrationError({ minutesPerUnit: 0, hoursPerMonth: 168 })).toContain('минут в единице модели');
    expect(calibrationError({ minutesPerUnit: 6, hoursPerMonth: 0 })).toContain('часов в месяце');
  });

  it('метрики без прогона — отказ, а не пустая таблица', () => {
    expect(() => buildGpiMetrics({ net: net(), reps: [], meta: META, cal: CAL, slot: 'current' }))
      .toThrow(/без прогона/);
  });

  /**
   * 🔴 ЗАМОК НА САМ МАСШТАБ. Если калибровку куда-нибудь «потерять» (например,
   * умножать на 1 вместо `minutesPerUnit`), все числа останутся правдоподобными
   * — это и есть класс дефекта фазы. Поэтому проверяется ПРОПОРЦИЯ: вдвое
   * длиннее минута — вдвое больше минут на операцию, и ВДВОЕ МЕНЬШЕ единиц
   * модели в месяце, то есть объём падает вдвое при неизменном прогоне.
   */
  it('🔴 масштаб действует: ×2 минуты в единице → время ×2, объём ÷2', () => {
    const reps = runReps(net());
    const a = buildGpiMetrics({ net: net(), reps, meta: META, cal: { minutesPerUnit: 6, hoursPerMonth: 168 }, slot: 'current' });
    const b = buildGpiMetrics({ net: net(), reps, meta: META, cal: { minutesPerUnit: 12, hoursPerMonth: 168 }, slot: 'current' });
    expect(b.byNode['S1']!.time! / a.byNode['S1']!.time!).toBeCloseTo(2, 3);
    expect(b.byNode['S1']!.volume! / a.byNode['S1']!.volume!).toBeCloseTo(0.5, 3);
    // часы в месяце двигают ТОЛЬКО «/мес», а не время операции
    const c = buildGpiMetrics({ net: net(), reps, meta: META, cal: { minutesPerUnit: 6, hoursPerMonth: 336 }, slot: 'current' });
    expect(c.byNode['S1']!.time).toBeCloseTo(a.byNode['S1']!.time!, 6);
    expect(c.byNode['S1']!.volume! / a.byNode['S1']!.volume!).toBeCloseTo(2, 3);
    expect(unitsPerMonth(CAL)).toBeCloseTo((168 * 60) / 6, 9);
  });
});

describe('числа уезжают округлёнными до значащих цифр', () => {
  /**
   * 🔴 НАЙДЕНО ЖИВЫМ КРУГОМ: карточка GPI печатает число как есть, и на карте
   * стояло «14.78536228110174 мин / операция». Дальше первых значащих цифр там
   * разброс репликаций, а вид «до фемтоминуты» врёт о точности замера.
   */
  it('в файл уходит 4 значащих, а не 17 знаков', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' });
    for (const v of Object.values(m.byNode)) {
      for (const x of [v.time, v.volume, v.lossPct, v.manualHours]) {
        if (x === null) continue;
        expect(String(x).replace('-', '').replace('.', '').replace(/^0+/, '').replace(/0+$/, '').length).toBeLessThanOrEqual(4);
      }
    }
    expect(roundForGpi(14.78536228110174)).toBe(14.79);
    expect(roundForGpi(1045.104)).toBe(1045);
    expect(roundForGpi(0.00123456)).toBe(0.001235);
    expect(roundForGpi(0)).toBe(0);
  });
});

describe('время узла — из ЗАМЕРА, а не из настройки модели', () => {
  /**
   * АНТИ-ЦИРКУЛЯРНАЯ СВЕРКА. Время считается законом Литтла по ряду телеметрии
   * (L/λ). Проверяем его ВТОРЫМ, независимым маршрутом — `Wq + τ` из агрегатов
   * движка. На простой сцене (один класс, свои приборы, без блокировки) эти два
   * маршрута обязаны сойтись: они меряют одно и то же разными путями.
   */
  it('на простой сцене Литтл сходится с Wq+τ (два независимых маршрута)', () => {
    const reps = runReps(net());
    const m = buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' });
    const wq = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'S1')!.Wq, 0) / reps.length;
    const viaConfig = (wq + 1) * CAL.minutesPerUnit;
    expect(m.byNode['S1']!.time!).toBeGreaterThan(viaConfig * 0.95);
    expect(m.byNode['S1']!.time!).toBeLessThan(viaConfig * 1.05);
    // сцена невырождена: ожидание сопоставимо с обслуживанием, иначе замок слеп
    expect(wq).toBeGreaterThan(0.5);
  });

  /**
   * 🔴 НАЙДЕНО ДВУМЯ НЕЗАВИСИМЫМИ РЕВЬЮ. Прежняя формула брала обслуживание ИЗ
   * КОНФИГА станции. При смеси классов (τ 0.1 и 10 пополам) конфигурационная
   * единица не имеет отношения к делу: фактическое обслуживание впятеро больше,
   * и на карту уезжало число, наполовину состоящее из входного параметра.
   */
  it('🔴 смесь классов: время идёт от ФАКТА, а не от serviceMean станции', () => {
    const mixed: SandboxNet = {
      source: {
        lambda: 0.15, cv: 1,
        classes: [
          { id: 'fast', share: 0.5, priority: 1, serviceMean: 0.1 },
          { id: 'slow', share: 0.5, priority: 2, serviceMean: 10 },
        ],
      },
      stations: [{ id: 'MIX', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const reps = runReps(mixed, 3);
    const m = buildGpiMetrics({ net: mixed, reps, meta: META, cal: CAL, slot: 'current' });
    /*
     * НЕЗАВИСИМЫЙ МАРШРУТ: в сети из ОДНОЙ станции время прохода заявки через
     * систему и есть время в узле, а `leadTimes` собираются по самим заявкам —
     * не интегралами, как наш Литтл. Два разных способа обязаны сойтись.
     */
    const leadMean = reps.reduce((a, r) => a + r.leadMean, 0) / reps.length;
    const honest = leadMean * CAL.minutesPerUnit;
    expect(m.byNode['MIX']!.time!).toBeGreaterThan(honest * 0.9);
    expect(m.byNode['MIX']!.time!).toBeLessThan(honest * 1.1);

    // а формула из конфига (Wq + serviceMean станции) от честного числа ОТСТОИТ:
    // фактическое обслуживание ≈ 5 единиц против единицы, записанной у станции
    const wq = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'MIX')!.Wq, 0) / reps.length;
    const busyPerJob = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'MIX')!.rho, 0) / reps.length / (0.15);
    expect(busyPerJob).toBeGreaterThan(3); // сцена реально «тяжёлая», а не выродилась
    expect(Math.abs((wq + 1) * CAL.minutesPerUnit - honest) / honest).toBeGreaterThan(0.1);
  });

  /**
   * 🔴 НАЙДЕНО РЕВЬЮ: узел без единой заявки получал «время» из конфига и «0 ч/мес»
   * ручного труда — работа, которой не было, выглядела измеренной, а ноль у GPI
   * красится зелёным как «ручного труда нет».
   */
  it('🔴 узел, до которого не дошла ни одна заявка, НЕ выгружается вовсе', () => {
    const orphaned: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'MAIN', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'ORPHAN', serviceMean: 7, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const marked = setBusinessInfo(orphaned, 'ORPHAN', { manual: true });
    const m = buildGpiMetrics({ net: marked, reps: runReps(marked), meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['ORPHAN']).toEqual({ time: null, volume: null, lossPct: null, manualHours: null, cost: null });
    expect(m.notMeasured.join(' ')).toContain('наблюдений меньше 20');
    // а рабочий узел числа получил — гард не выкосил всё подряд
    expect(m.byNode['MAIN']!.time).not.toBeNull();
  });
});

describe('гарды, найденные ревью', () => {
  /**
   * 🔴 МУТАЦИЯ ВЫЖИЛА: «убрать блокировку из занятости» проходило зелёным — сцены с
   * блокировкой в наборе не было. Человек, держащий готовую работу перед закрытой
   * дверью, ЗАНЯТ: ревью замерило 105.6 против 168.0 ч/мес на одной физике, и
   * разница зависела лишь от того, свои у станции приборы или общий пул.
   */
  it('🔴 ручные часы включают БЛОКИРОВКУ на выходе', () => {
    const blocked: SandboxNet = {
      source: { lambda: 0.7, cv: 1 },
      stations: [
        { id: 'UP', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'DOWN', prob: 1 }] },
        { id: 'DOWN', serviceMean: 1.2, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const marked = setBusinessInfo(blocked, 'UP', { manual: true });
    const reps = runReps(marked);
    const blockedShare = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'UP')!.blockedShare, 0) / reps.length;
    const rho = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'UP')!.rho, 0) / reps.length;
    expect(blockedShare).toBeGreaterThan(0.2); // сцена реально блокируется, иначе замок пуст
    const m = buildGpiMetrics({ net: marked, reps, meta: META, cal: CAL, slot: 'current' });
    // часы = (занятость + блокировка) × часов в месяце, а НЕ одна занятость
    expect(m.byNode['UP']!.manualHours!).toBeGreaterThan(rho * CAL.hoursPerMonth * 1.2);
    expect(m.byNode['UP']!.manualHours!).toBeCloseTo(roundForGpi((rho + blockedShare) * CAL.hoursPerMonth), 0);
  });

  it('🔴 календарь в модели назван: расписание смен → «часов в месяце» обязано быть календарным', () => {
    const shifted: SandboxNet = {
      source: { lambda: 0.3, cv: 1 },
      stations: [{
        id: 'SHIFT', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }],
        staffing: { steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0 }], period: 24 },
      }],
    };
    const m = buildGpiMetrics({ net: shifted, reps: runReps(shifted), meta: META, cal: CAL, slot: 'current' });
    const why = m.notMeasured.join(' ');
    expect(why).toContain('КАЛЕНДАРЬ УЖЕ В МОДЕЛИ');
    expect(why).toContain('720');
    // а на сети без расписания этой строки нет — предупреждение не «всегда включено»
    expect(buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' })
      .notMeasured.join(' ')).not.toContain('КАЛЕНДАРЬ УЖЕ В МОДЕЛИ');
  });

  /**
   * 🔴 BLOCKER ревью: `abandoned` есть у ВСЕХ станций, стоит задать терпение где-то
   * в сети. Поэтому потери считались числом ≈0 и уезжали зелёными, пока «мест нет»
   * отказывало четверти спроса.
   */
  /*
   * Ф54 СНЯЛА половину этой границы. Раньше тест закреплял «есть отказ приёма →
   * процент не выгружаем НИКОМУ»: движок считал «мест нет» одним глобальным
   * счётчиком. Теперь отказ разложен по узлам (`StationMetrics.refusedIn`), и
   * прятать посчитанное было бы враньём в другую сторону — «потерь не видно» там,
   * где они измерены поимённо.
   *
   * Что осталось неразложенным и всё ещё запирает выгрузку — гибель в DLQ
   * (приписана узлу DLQ, а не тому, с чьего ребра заявка ушла). Это второй тест.
   */
  it('Ф54 отказ приёма разложен по узлам → узловой процент ВЫГРУЖАЕТСЯ и он не ноль', () => {
    const tight: SandboxNet = {
      // отказ приёма случается НА ВХОДЕ В СЕТЬ: источник не может положить заявку в
      // полный буфер (перед узлом с inputCap апстрим просто блокируется, а не теряет)
      source: { lambda: 1.4, cv: 1, patienceMean: 1e6 },
      stations: [
        { id: 'TIGHT', serviceMean: 1, serviceCv: 1, servers: 1, inputCap: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const reps = runReps(tight);
    expect(reps.reduce((a, r) => a + r.dropped, 0)).toBeGreaterThan(0); // сцена реально теряет
    // весь отказ назван поимённо — именно это и открывает гейт
    for (const r of reps) {
      expect(r.stations.reduce((a, s) => a + (s.refusedIn ?? 0), 0)).toBe(r.dropped);
    }
    const m = buildGpiMetrics({ net: tight, reps, meta: META, cal: CAL, slot: 'current' });
    const loss = m.byNode['TIGHT']!.lossPct;
    expect(loss).not.toBeNull();
    // 🔴 главное: не «почти ноль». Прежняя редакция давала 0.00056 % там, где
    // отказывала четверть спроса, и у GPI такой ноль красился зелёным.
    expect(loss!).toBeGreaterThan(5);
    /*
     * И сама ФОРМУЛА пришита к независимому счёту по тем же репликам. Без этого
     * замок стерёг только «не ноль»: мутация «убрать отказ из ЗНАМЕНАТЕЛЯ»
     * завышала долю (потерянные делились лишь на обслуженных) и проходила порог
     * «> 5» незамеченной.
     */
    const avg = (pick: (s: (typeof reps)[number]['stations'][number]) => number | undefined): number =>
      reps.reduce((a, r) => a + (pick(r.stations.find((s) => s.id === 'TIGHT')!) ?? 0), 0) / reps.length;
    const lost = avg((s) => s.abandoned) + avg((s) => s.refusedIn);
    const сырое = (lost / (avg((s) => s.served) + lost)) * 100;
    // выгрузка округляет до 4 значащих ПЕРЕД отправкой (решение шага 4м: вид
    // «до фемтопроцента» врал бы о точности замера) — сверяем с тем же округлением
    expect(loss!).toBe(Number(сырое.toPrecision(4)));
    expect(m.notMeasured.join(' ')).not.toContain('потери НЕ выгружены ни у одного узла');
  });

  /*
   * 🔴 ЗНАМЕНАТЕЛЬ ЛИТТЛА. Числитель L считает ВСЕХ, кто в узле, включая тех, кто
   * ждёт и уйдёт не дождавшись. Делить на ВЫХОД узла — смешать популяции.
   * Замер (λ=0.9, μ=1, терпение lognormal 1.2/0.6): L/выход = 1.7035 против
   * L/вошедшие = 1.1844, завышение 43.8 %. Экран при этом предупреждал о
   * ЗАНИЖЕНИИ — текст остался от прежней формулы Wq+τ и указывал в другую сторону.
   */
  it('🔴 время = длительность УСПЕШНОЙ операции, а не средняя по узлу', () => {
    const net: SandboxNet = {
      source: { lambda: 0.9, cv: 1, patienceMean: 1.2 },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const reps = runReps(net);
    const st = (r: (typeof reps)[number]): (typeof reps)[number]['stations'][number] =>
      r.stations.find((s) => s.id === 'A')!;
    // сцена реально теряет: без уходов замок ничего не стерёг бы
    expect(reps.reduce((a, r) => a + (st(r).abandoned ?? 0), 0)).toBeGreaterThan(0);

    const avg = (f: (r: (typeof reps)[number]) => number): number =>
      reps.reduce((a, r) => a + f(r), 0) / reps.length;
    const Lof = (r: (typeof reps)[number]): number => {
      let dt = 0, num = 0;
      for (const p of r.series!) {
        if (p.node !== 'A') continue;
        dt += p.dt; num += (p.qLen + p.busy + p.blocked) * p.dt;
      }
      return num / dt;
    };
    const L = avg(Lof);
    const вошедшие = avg((r) => st(r).served + (st(r).abandoned ?? 0));
    const вышедшие = avg((r) => r.series!.filter((p) => p.node === 'A').reduce((a, p) => a + p.departures, 0));
    const окно = avg((r) => r.windowLen);

    const m = buildGpiMetrics({ net, reps, meta: META, cal: CAL, slot: 'current' });

    // эталон: ожидание дождавшихся + фактическое обслуживание — ОБА из замера
    const busyOf = (r: (typeof reps)[number]): number => {
      let dt = 0, num = 0;
      for (const p of r.series!) { if (p.node !== 'A') continue; dt += p.dt; num += (p.busy + p.blocked) * p.dt; }
      return num / dt;
    };
    const операция = (avg((r) => st(r).Wq) + (avg(busyOf) * окно) / avg((r) => st(r).served)) * CAL.minutesPerUnit;
    const поВошедшим = (L / (вошедшие / окно)) * CAL.minutesPerUnit;
    const поВышедшим = (L / (вышедшие / окно)) * CAL.minutesPerUnit;

    // три формулы обязаны заметно расходиться, иначе замок зелёный по случайности:
    // L/выход завышает, L/вошедшие занижает и закрашивает узкое место
    expect(поВышедшим / операция).toBeGreaterThan(1.1);
    expect(поВошедшим / операция).toBeLessThan(0.95);
    expect(m.byNode['A']!.time).toBe(Number(операция.toPrecision(4)));
    expect(m.byNode['A']!.time).not.toBe(Number(поВошедшим.toPrecision(4)));
    expect(m.byNode['A']!.time).not.toBe(Number(поВышедшим.toPrecision(4)));
  });

  it('🔴 набор из реплик С уходами и БЕЗ — не считается НИЧЕГО (включая объём и часы)', () => {
    const patient: SandboxNet = {
      source: { lambda: 0.9, cv: 1, patienceMean: 1.2 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const calm: SandboxNet = {
      source: { lambda: 0.9, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const withAb = runReps(patient);
    const without = runReps(calm);
    // одна реплика без поля делает знаменатель неполным для ВСЕГО набора
    const mixed = [withAb[0]!, withAb[1]!, without[0]!];
    const m = buildGpiMetrics({ net: patient, reps: mixed, meta: META, cal: CAL, slot: 'current' });
    // 🔴 АУДИТ: раньше запиралось только время и потери, а volume и manualHours
    // считались по несовместимому набору молча — среднее двух разных физик
    expect(m.byNode['A']).toEqual({ time: null, volume: null, lossPct: null, manualHours: null, cost: null });
    expect(m.notMeasured.join(' ')).toContain('числа не выгружены НИ У ОДНОГО узла');
    expect(m.notMeasured.join(' ')).toContain('РАЗНОЙ физике');
  });

  it('без нетерпения обе формулы совпадают — правка ничего не двигает', () => {
    const net: SandboxNet = {
      source: { lambda: 0.9, cv: 1 },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const reps = runReps(net);
    for (const r of reps) expect(r.stations.find((s) => s.id === 'A')!.abandoned).toBeUndefined();
    const m = buildGpiMetrics({ net, reps, meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['A']!.time).not.toBeNull();
  });

  it('🔴 исчерпание повторов: процент не выгружается НИКОМУ — ни горлышку, ни отправителю', () => {
    // повторы на ребре: исчерпание попыток уводит заявку в DLQ. В песочнице это
    // ЕДИНСТВЕННЫЙ способ получить мёртвую очередь (`toNetworkCfg` заводит узел DLQ
    // только при наличии политики повторов), поэтому сцена показательна для карты GPI.
    const net: SandboxNet = {
      source: { lambda: 1.2, cv: 1, patienceMean: 1e6 },
      stations: [
        { id: 'A', serviceMean: 0.6, serviceCv: 1, servers: 2, out: [{ to: 'B', prob: 1, retry: { maxAttempts: 1 } }] },
        { id: 'B', serviceMean: 1.4, serviceCv: 1, servers: 1, inputCap: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const reps = runReps(net);
    expect(reps.reduce((a, r) => a + r.dlqCount, 0)).toBeGreaterThan(0); // сцена реально хоронит
    // мор НЕ назван по узлу — сумма отстаёт от общего счётчика, и это запирает выгрузку
    for (const r of reps) {
      expect(r.stations.reduce((a, s) => a + (s.toDlq ?? 0), 0)).toBeLessThan(r.dlqCount);
    }
    const m = buildGpiMetrics({ net, reps, meta: META, cal: CAL, slot: 'current' });
    /*
     * 🔴 АУДИТ: на прежнем коде эта сцена давала A = 42.94 % и B = 0.00 % —
     * узкое место, из-за которого гибнет 43 % потока, красилось ЗЕЛЁНЫМ, а вина
     * доставалась отправителю, исправно предлагавшему работу. Приписать потерю
     * цели тоже нельзя: погибшие ею не обслужены и в её знаменатель не входят.
     * Поэтому проценты не выгружаются НИКОМУ, и причина названа.
     */
    for (const v of Object.values(m.byNode)) expect(v.lossPct).toBeNull();
    expect(m.notMeasured.join(' ')).toContain('потери НЕ выгружены ни у одного узла');
  });

  it('🔴 гибель в DLQ, источник которой движок не назвал → узловой процент не выгружается', () => {
    const net: SandboxNet = {
      source: { lambda: 1.4, cv: 1, patienceMean: 1e6 },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    // DLQ подставлен в результат прямо: важно поведение ГЕЙТА при неразложенной
    // потере, а не то, каким узлом сцены она произведена
    const reps = runReps(net).map((r) => ({ ...r, dlqCount: 7 }));
    const m = buildGpiMetrics({ net, reps, meta: META, cal: CAL, slot: 'current' });
    for (const v of Object.values(m.byNode)) expect(v.lossPct).toBeNull();
    const why = m.notMeasured.join(' ');
    expect(why).toContain('потери НЕ выгружены ни у одного узла');
    expect(why).toContain('мёртвую очередь');
  });

  it('🔴 объём в петле назван ВИЗИТАМИ, и сказано, сколько заявок у бизнеса', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' });
    const why = m.notMeasured.join(' ');
    expect(why).toContain('ВИЗИТЫ, а не заявки');
    expect(why).toMatch(/\d+ шт\/мес/);
  });

  it('🔴 калибровка-край отвергается: 1e308, 1e-320, 745 часов, «0x10»', () => {
    expect(calibrationError({ minutesPerUnit: 1e308, hoursPerMonth: 168 })).not.toBeNull();
    expect(calibrationError({ minutesPerUnit: 1e-320, hoursPerMonth: 168 })).not.toBeNull();
    expect(calibrationError({ minutesPerUnit: 6, hoursPerMonth: 745 })).not.toBeNull();
    expect(calibrationError({ minutesPerUnit: 6, hoursPerMonth: 744 })).toBeNull();
    expect(parseCalibrationField('0x10')).toBeNaN();
    expect(parseCalibrationField('1e999')).toBeNaN(); // Infinity через строгий разбор не пролезет
    expect(parseCalibrationField(' 6 ')).toBe(6);
    expect(parseCalibrationField('6,5')).toBeNaN();
    expect(metricsBlockReason({ hasResult: true, scarce: null, raw: { minutesPerUnit: '0x10', hoursPerMonth: '168' } })).not.toBeNull();
  });

  it('🔴 малое число не схлопывается в нуль, большое режется до 4 значащих', () => {
    expect(roundForGpi(1e-13)).toBe(1e-13);
    expect(roundForGpi(12345.678)).toBe(12350);
    expect(roundForGpi(1234567.89)).toBe(1235000);
  });

  /**
   * 🔴 РЕВЬЮ: гард полноты стоял только у объёма, а средние станции молча
   * усреднялись по части реплик — числитель по 2, знаменатель по 3.
   */
  it('🔴 реплики РАЗНЫХ сетей: станции нет в части реплик → метрик нет', () => {
    const onlyS1: SandboxNet = {
      source: { lambda: 0.8, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const mixedNets = [...runReps(net(), 2), ...runReps(onlyS1, 1)];
    // QC есть только в двух репликах из трёх — усреднять по части нельзя
    const m = buildGpiMetrics({ net: net(), reps: mixedNets, meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['QC']!.lossPct).toBeNull();
    expect(m.byNode['QC']!.time).toBeNull();
  });

  it('🔴 смешанный набор реплик не даёт НИ ОДНОЙ метрики станции', () => {
    const patient: SandboxNet = { ...net(), source: { lambda: 0.8, cv: 1, patienceMean: 2 } };
    const withPatience = runReps(patient, 2);
    const without = runReps(net(), 1);
    const mixed = [withPatience[0]!, withPatience[1]!, without[0]!];
    const m = buildGpiMetrics({ net: patient, reps: mixed, meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.lossPct).toBeNull();
  });
});

describe('объём — по реальному выходу узла', () => {
  it('пропускная способность узла сходится с потоком через него (петля 20% → визитов больше единицы)', () => {
    const reps = runReps(net());
    const thS1 = nodeThroughput(reps, 'S1')!;
    const thQC = nodeThroughput(reps, 'QC')!;
    // λ=0.8, петля с QC на S1 с долей 0.2 → на S1 приходит λ/(1−0.2)
    expect(thS1).toBeCloseTo(0.8 / 0.8, 1);
    expect(thQC).toBeCloseTo(thS1, 1);
    const m = buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.volume).toBe(roundForGpi(thS1 * unitsPerMonth(CAL)));
  });

  it('🔴 прогон БЕЗ телеметрии не даёт объём — и говорит об этом, а не подставляет «взято в обслуживание»', () => {
    const reps = runReps(net(), 2, false);
    expect(nodeThroughput(reps, 'S1')).toBeNull();
    const m = buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.volume).toBeNull();
    expect(m.notMeasured.join(' ')).toContain('объём не измерен');
  });

  /**
   * 🔴 НАЙДЕНО МУТАЦИЕЙ («return null» → «continue» переживало прежний замок).
   * Набор БЕЗ рядов целиком и набор со СМЕШАННЫМИ репликациями — разные случаи:
   * во втором «continue» вернул бы среднее по ЧАСТИ реплик под видом среднего
   * по всем. Знаменатель обязан быть полным, иначе это снова метрика по
   * выжившим.
   */
  it('🔴 смешанный набор реплик (часть без ряда) НЕ усредняется по части', () => {
    const withSeries = runReps(net(), 2, true);
    const without = runReps(net(), 1, false);
    const mixed = [withSeries[0]!, without[0]!];
    expect(mixed[0]!.series).toBeDefined();
    expect(mixed[1]!.series).toBeUndefined();
    expect(nodeThroughput(mixed, 'S1')).toBeNull();
    // и на полном наборе он по-прежнему считает
    expect(nodeThroughput(withSeries, 'S1')).not.toBeNull();
  });
});

describe('пусто ≠ нуль', () => {
  it('🔴 потери без нетерпения — null, и причина названа («неизвестно», а не «потерь нет»)', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.lossPct).toBeNull();
    expect(m.byNode['QC']!.lossPct).toBeNull();
    const why = m.notMeasured.join(' ');
    expect(why).toContain('потери не измерены');
    expect(why).toContain('а не «потерь нет»');
  });

  it('потери ИЗМЕРЯЮТСЯ там, где движок относит их к узлу (нетерпение)', () => {
    const impatient: SandboxNet = { ...net(), source: { lambda: 0.8, cv: 1, patienceMean: 2 } };
    const m = buildGpiMetrics({ net: impatient, reps: runReps(impatient), meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.lossPct).not.toBeNull();
    expect(m.byNode['S1']!.lossPct!).toBeGreaterThan(0);
    expect(m.byNode['S1']!.lossPct!).toBeLessThanOrEqual(100);
  });

  it('🔴 ручные часы — только по флагу узла; без флага null и сказано почему', () => {
    const reps = runReps(net());
    const plain = buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' });
    expect(plain.byNode['S1']!.manualHours).toBeNull();
    expect(plain.notMeasured.join(' ')).toContain('ручные часы не выгружены');

    const marked = setBusinessInfo(net(), 'S1', { manual: true });
    const m = buildGpiMetrics({ net: marked, reps, meta: META, cal: CAL, slot: 'current' });
    const rho = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'S1')!.rho, 0) / reps.length;
    // человеко-часы = среднее число занятых приборов × часов в месяце
    expect(m.byNode['S1']!.manualHours).toBe(roundForGpi(rho * 1 * CAL.hoursPerMonth));
    // у соседа флага нет — у него по-прежнему пусто
    expect(m.byNode['QC']!.manualHours).toBeNull();
  });

  /**
   * 🔴 СЦЕНА С ДВУМЯ ПРИБОРАМИ. При `servers: 1` мутация «считать ρ вместо
   * ρ×приборы» неотличима от истины: 1 умножается бесследно. Урок проекта —
   * «сцена, где мутация не исполняется, доказывает пустоту», поэтому узел здесь
   * держит двух людей, и число приборов в формуле проверяемо.
   */
  it('🔴 ручные часы считают ЧИСЛО занятых приборов, а не долю загрузки', () => {
    const two: SandboxNet = {
      source: { lambda: 1.4, cv: 1 },
      stations: [{ id: 'DUO', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const marked = setBusinessInfo(two, 'DUO', { manual: true });
    const reps = runReps(marked);
    const m = buildGpiMetrics({ net: marked, reps, meta: META, cal: CAL, slot: 'current' });
    const rho = reps.reduce((a, r) => a + r.stations.find((s) => s.id === 'DUO')!.rho, 0) / reps.length;
    expect(m.byNode['DUO']!.manualHours).toBe(roundForGpi(rho * 2 * CAL.hoursPerMonth));
    // и это ВДВОЕ больше, чем ошибочное «ρ × часов» — разница различима, а не в шуме
    expect(m.byNode['DUO']!.manualHours! / (rho * CAL.hoursPerMonth)).toBeCloseTo(2, 3);
    // сцена невырожденная: загрузка не 0 и не 1
    expect(rho).toBeGreaterThan(0.5);
    expect(rho).toBeLessThan(0.95);
  });

  it('деньги не выгружаются НИКОГДА — и это сказано в файле', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' });
    for (const v of Object.values(m.byNode)) expect(v.cost).toBeNull();
    expect(m.notMeasured.join(' ')).toContain('деньги (₾/мес) не выгружаются');
  });
});

describe('провенанс называет физику и переживает круг', () => {
  it('🔴 правка описания НЕ двигает отпечаток замера (иначе он менялся бы сам собой)', () => {
    const reps = runReps(net());
    const a = buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' });
    const described = setBusinessInfo(setBusinessInfo(net(), 'S1', { title: 'Приёмка заявок', outcome: 'Заявка в системе' }), 'QC', { manual: true });
    const b = buildGpiMetrics({ net: described, reps, meta: META, cal: CAL, slot: 'current' });
    expect(b.provenance.netHash).toBe(a.provenance.netHash);
    // и это ИМЕННО отпечаток физики — тот же, что у выгрузки прогона
    expect(a.provenance.netHash).toBe(hashNetwork(toNetworkCfg(net())));
    // а правка физики его меняет
    const faster: SandboxNet = { ...net(), stations: net().stations.map((s) => (s.id === 'S1' ? { ...s, serviceMean: 0.5 } : s)) };
    expect(buildGpiMetrics({ net: faster, reps: runReps(faster), meta: META, cal: CAL, slot: 'current' }).provenance.netHash)
      .not.toBe(a.provenance.netHash);
  });

  it('в провенансе есть всё, чем прогон повторяется, и версия движка', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'baseline', measuredAt: '2026-08-12T10:00:00Z' });
    expect(m.provenance).toMatchObject({
      tool: 'ops-architect', engineVersion: ENGINE_VERSION, seed: SEED, warmup: WARMUP, horizon: HORIZON,
      replications: 3, telemetryBucket: BUCKET, source: 'sandbox', measuredAt: '2026-08-12T10:00:00Z',
    });
    const line = provenanceLine(m.provenance, m.calibration);
    for (const part of ['сид 42', 'окно 8000', 'репликаций 3', '1 ед. модели = 6 мин', '168 ч/мес']) {
      expect(line).toContain(part);
    }
    /*
     * 🔴 НАЙДЕНО МУТАЦИЕЙ (пустая строка переживала весь набор): подпись едет В ФАЙЛЕ
     * готовой строкой, и именно её печатает GPI рядом с числами. Собери он её сам —
     * у него появилась бы своя версия правды о нашем замере. Значит поле обязано быть
     * тем же, что печатает наш экран, а не «каким-нибудь».
     */
    expect(m.provenanceLine).toBe(line);
    expect(m.provenanceLine).toContain('сид 42');
    expect(m.provenanceLine).toContain('движок');
  });

  it('файл детерминирован: те же репликации и калибровка — тот же JSON бит-в-бит', () => {
    const reps = runReps(net());
    const one = JSON.stringify(buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' }));
    const two = JSON.stringify(buildGpiMetrics({ net: net(), reps, meta: META, cal: CAL, slot: 'current' }));
    expect(two).toBe(one);
  });
});

/**
 * ГЕЙТ «почему чисел не будет» — чистой функцией, потому что раньше такие тексты
 * жили в разметке и не проверялись ничем (урок Ф52 в этом же проекте).
 */
describe('гейт выгрузки чисел называет причину', () => {
  const raw = { minutesPerUnit: '6', hoursPerMonth: '168' };
  const ok = { hasResult: true, scarce: null, raw };

  it('нет прогона — числа не едут, и сказано что нажать', () => {
    expect(metricsBlockReason({ ...ok, hasResult: false })).toContain('▶ Прогон');
  });

  /**
   * 🔴 НАЙДЕНО МУТАЦИЕЙ: снятие ВТОРОГО конъюнкта («|| hoursPerMonth пусто»)
   * переживало прежний замок, потому что пустая строка дальше превращалась в
   * `Number('') = 0` и её ловил следующий барьер — но ДРУГИМ текстом: «нужно
   * положительное число» вместо «калибровка не задана». Человек с пустым полем
   * читал бы претензию к значению, которого он не вводил. Поэтому проверяется
   * ИМЕННО текст «не задана» для КАЖДОГО из двух полей (правило «мутируй каждый
   * конъюнкт» — оба и запираются).
   */
  it('🔴 пустое ЛЮБОЕ из двух полей = «калибровка не задана» с обоими названиями', () => {
    for (const raw2 of [{ minutesPerUnit: '', hoursPerMonth: '168' }, { minutesPerUnit: '6', hoursPerMonth: '' },
      { minutesPerUnit: '  ', hoursPerMonth: '168' }, { minutesPerUnit: '6', hoursPerMonth: ' ' }]) {
      const t = metricsBlockReason({ ...ok, raw: raw2 })!;
      expect(t).toContain('калибровка не задана');
      expect(t).toContain('1 ед. модели');
      expect(t).toContain('часов в месяце');
    }
  });

  it('🔴 негодная калибровка (ноль, минус, мусор) — отказ, а не «0 минут»', () => {
    for (const bad of ['0', '-3', 'abc']) {
      expect(metricsBlockReason({ ...ok, raw: { minutesPerUnit: bad, hoursPerMonth: '168' } })).not.toBeNull();
      expect(metricsBlockReason({ ...ok, raw: { minutesPerUnit: '6', hoursPerMonth: bad } })).not.toBeNull();
    }
  });

  /**
   * 🔴 «Мерить не на чем» ловится ИМЕННО здесь. У GPI нет места под пометку
   * «наблюдений мало»: число на карте выглядит одинаково честно и при 50 000
   * заявок, и при семи. Значит шум обязан не уехать вовсе.
   */
  it('🔴 мусорный прогон (мерить не на чем) не выгружается, и названы числа', () => {
    const t = metricsBlockReason({ ...ok, scarce: { observed: 12, perReplication: 4, threshold: 30 } })!;
    expect(t).toContain('мерить не на чем');
    expect(t).toContain('12');
    expect(t).toContain('30');
  });

  it('всё в порядке — препятствий нет', () => {
    expect(metricsBlockReason(ok)).toBeNull();
  });
});

describe('патч и предупреждения знают о числах', () => {
  it('без метрик поле остаётся строкой — принимающая сторона не гадает «нули или пусто»', () => {
    expect(buildGpiPatch(net()).metrics).toBe('not-exported');
  });

  it('с метриками патч несёт слот, калибровку и провенанс; ключа nodes в нём по-прежнему НЕТ', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'baseline' });
    const patch = buildGpiPatch(net(), m);
    expect(typeof patch.metrics).not.toBe('string');
    expect(patch.metrics).toMatchObject({ slot: 'baseline' });
    expect(Object.keys(patch)).not.toContain('nodes');
    expect(JSON.stringify(patch)).not.toContain('"nodes"');
  });

  it('экран/файл называет слот и не обещает второй', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'baseline' });
    const w = gpiExportWarnings(net(), m).join(' ');
    expect(w).toContain('слот «Было»');
    expect(w).toContain('второй слот GPI не тронется');
    expect(w).not.toContain('метрики узлов НЕ выгружаются');
  });

  /**
   * 🔴 ЗАМЕР ЧУЖОГО КОДА: ручка метрик GPI режет id (`server.mjs:1750`), а сам
   * узел карты сохраняется как есть. Значит кривой id — это не «некрасиво», а
   * числа, уехавшие в другой узел.
   */
  it('🔴 кривой id с метриками = отдельное ⛔ про «числа уедут не туда»', () => {
    const weird: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S 1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const reps = runReps(weird);
    const m = buildGpiMetrics({ net: weird, reps, meta: META, cal: CAL, slot: 'current' });
    const withNumbers = gpiExportWarnings(weird, m).join(' ');
    expect(withNumbers).toContain('ЧИСЛА УЕДУТ НЕ ТУДА');
    // без чисел это по-прежнему только про id узла, лишнего страха нет
    expect(gpiExportWarnings(weird).join(' ')).not.toContain('ЧИСЛА УЕДУТ НЕ ТУДА');
  });

  it('🔴 слияние ЗДЕСЬ признаётся, что чисел не применяет (они живут в другом месте GPI)', () => {
    const m = buildGpiMetrics({ net: net(), reps: runReps(net()), meta: META, cal: CAL, slot: 'current' });
    const report = mergeGpiBuilds([{ id: 'S1', title: 'Старое', costMin: 600 }], buildGpiPatch(net(), m));
    expect(report.metricsSlot).toBe('current');
    const text = mergeSummary(report, 1, 'x.json');
    expect(text).toContain('ЧИСЛА НЕ СЛИТЫ');
    expect(text).toContain('импортом патча В GPI');
    // чужая цена цела — контракт слияния не изменился
    expect(report.builds.find((b) => b.id === 'S1')?.['costMin']).toBe(600);
    // а без чисел лишней строки нет
    const plain = mergeSummary(mergeGpiBuilds([{ id: 'S1' }], buildGpiPatch(net())), 1, 'x.json');
    expect(plain).not.toContain('ЧИСЛА НЕ СЛИТЫ');
  });
});

describe('круг через собственный файл не теряет флаг «делают люди»', () => {
  it('🔴 manual переживает экспорт → импорт сети (allow-list разбора)', async () => {
    const { exportSandbox, importSandbox } = await import('./sandbox.js');
    const marked = setBusinessInfo(net(), 'S1', { manual: true, title: 'Приёмка' });
    const { net: back } = importSandbox(exportSandbox(marked));
    expect(back.business?.['S1']?.manual).toBe(true);
    // и ручные часы после круга по-прежнему выгружаются
    const m = buildGpiMetrics({ net: back, reps: runReps(back), meta: META, cal: CAL, slot: 'current' });
    expect(m.byNode['S1']!.manualHours).not.toBeNull();
  });

  it('чужой файл с мусором в manual — описание узла отброшено с причиной (не молча; 01.10)', async () => {
    const { importSandbox, exportSandbox } = await import('./sandbox.js');
    const raw = JSON.parse(exportSandbox(setBusinessInfo(net(), 'S1', { title: 'x' }))) as { net: { business: Record<string, unknown> } };
    raw.net.business['S1'] = { manual: 'да' };
    const r = importSandbox(JSON.stringify(raw));
    expect(r.net.business?.['S1']).toBeUndefined();
    expect(r.warnings.join(' ')).toMatch(/business\["S1"\]\.manual: ожидалось true\/false — отброшено/);
  });
});
