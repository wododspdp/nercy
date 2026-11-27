/**
 * Ф50-Б2 — замки на смены.
 *
 * Два уровня: арифметика расписания (чистая, проверяется на бумаге) и физика
 * в движке. Главный замок физики — ЗНАМЕНАТЕЛЬ загрузки: ∫c(t)dt, посчитанный
 * симулятором событие за событием, обязан совпасть с аналитическим интегралом
 * по ступеням. Это два РАЗНЫХ маршрута к одному числу.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type StaffingSchedule } from './sim.js';
import {
  validateStaffing, serversAt, nextChange, capacityIntegral, meanServers, StaffingError,
} from './staffing.js';
import { replicate, acrossReps } from './replicate.js';
import { psaSchedule } from '@ops/analytic';

/** «7 в штате = 3 в смене»: сутки = 24, день 8–18 три прибора, вечер 18–22 один, ночь ноль. */
const DAY: StaffingSchedule = {
  period: 24,
  steps: [
    { until: 8, servers: 0 },
    { until: 18, servers: 3 },
    { until: 22, servers: 1 },
    { until: 24, servers: 0 },
  ],
};

describe('Ф50-Б2 арифметика расписания', () => {
  it('кто в смене: границы ступеней принадлежат СЛЕДУЮЩЕЙ ступени', () => {
    expect(serversAt(DAY, 0)).toBe(0);
    expect(serversAt(DAY, 7.99)).toBe(0);
    expect(serversAt(DAY, 8)).toBe(3);      // ровно в 8 смена уже началась
    expect(serversAt(DAY, 17.99)).toBe(3);
    expect(serversAt(DAY, 18)).toBe(1);
    expect(serversAt(DAY, 22)).toBe(0);
    expect(serversAt(DAY, 24 + 9)).toBe(3); // следующие сутки — тот же цикл
  });

  it('следующая пересменка', () => {
    expect(nextChange(DAY, 0)).toBe(8);
    expect(nextChange(DAY, 8)).toBe(18);
    expect(nextChange(DAY, 23)).toBe(24);
    expect(nextChange(DAY, 24)).toBe(32);
  });

  it('без периода расписание одноразовое: после последней ступени приборов НЕТ', () => {
    const once: StaffingSchedule = { steps: [{ until: 10, servers: 2 }] };
    expect(serversAt(once, 5)).toBe(2);
    expect(serversAt(once, 10)).toBe(0);   // молчаливое продление смены = ночная работа
    expect(nextChange(once, 5)).toBe(10);
    expect(nextChange(once, 10)).toBe(Infinity);
  });

  it('∫c dt за сутки = 3·10 + 1·4 = 34, средняя мощность 34/24', () => {
    expect(capacityIntegral(DAY, 0, 24)).toBeCloseTo(34, 12);
    expect(meanServers(DAY, 0, 24)).toBeCloseTo(34 / 24, 12);
    // за трое суток — ровно втрое, без накопления ошибки фазы
    expect(capacityIntegral(DAY, 0, 72)).toBeCloseTo(102, 12);
  });

  it('интеграл по КУСКУ внутри ступени и через границу', () => {
    expect(capacityIntegral(DAY, 9, 10)).toBeCloseTo(3, 12);
    expect(capacityIntegral(DAY, 17, 19)).toBeCloseTo(3 * 1 + 1 * 1, 12);
    expect(capacityIntegral(DAY, 20, 26)).toBeCloseTo(1 * 2 + 0 * 2 + 0 * 2, 12);
  });

  it('битое расписание отвергается ГРОМКО, а не считается', () => {
    expect(() => validateStaffing({ steps: [] })).toThrow(StaffingError);
    expect(() => validateStaffing({ steps: [{ until: 5, servers: 1 }, { until: 5, servers: 2 }] })).toThrow(/строго рас/);
    expect(() => validateStaffing({ steps: [{ until: 5, servers: 1.5 }] })).toThrow(/целое/);
    expect(() => validateStaffing({ steps: [{ until: 5, servers: -1 }] })).toThrow(/целое/);
    expect(() => validateStaffing({ steps: [{ until: 5, servers: 0 }] })).toThrow(/НИКОГДА/);
    expect(() => validateStaffing({ period: 4, steps: [{ until: 5, servers: 1 }] })).toThrow(/короче/);
  });
});

/* ───────────────────────── физика ───────────────────────── */

function net(staffing?: StaffingSchedule, servers = 3): NetworkCfg {
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 2 }, route: 'S' },
      {
        id: 'S', kind: 'station', servers,
        service: { kind: 'exponential', mean: 1 },
        out: [{ to: 'SINK', prob: 1 }],
        ...(staffing ? { staffing } : {}),
      },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const RUN = { seed: 777, warmup: 0, horizon: 240 } as const; // 10 суток

describe('Ф50-Б2 знаменатель загрузки: ∫c dt двумя независимыми маршрутами', () => {
  it('серверо-время из движка совпадает с аналитическим интегралом по ступеням', () => {
    const r = simulate(net(DAY), RUN);
    const s = r.stations[0]!;
    // движок отдаёт среднее; аналитика — интеграл по ступеням, посчитанный иначе
    expect(s.serversMean! * (RUN.horizon - RUN.warmup)).toBeCloseTo(capacityIntegral(DAY, 0, 240), 9);
    expect(s.serversMean!).toBeCloseTo(34 / 24, 9);
    expect(s.serversMax).toBe(3);
  });

  it('🔴 средняя мощность ПРЯЧЕТ провал: та же ρ, другая очередь', () => {
    // 34/24 = 1.4167 прибора в среднем. Сравниваем со СТАЦИОНАРНОЙ станцией той
    // же средней мощности — но там c должно быть целым, поэтому берём 1 и 2 в вилку
    const withShifts = simulate(net(DAY), RUN).stations[0]!;
    const flat1 = simulate(net(undefined, 1), RUN).stations[0]!;
    const flat2 = simulate(net(undefined, 2), RUN).stations[0]!;
    // при сменах очередь копится в НЕРАБОЧИЕ часы, и она длиннее, чем у ровной
    // станции с бо́льшей мощностью
    expect(withShifts.Lq).toBeGreaterThan(flat2.Lq);
    expect(withShifts.rho).toBeGreaterThan(0);
    expect(flat1.Lq).toBeGreaterThan(0);
  });

  it('🔴 ЗАМЕР ПОПРАВИЛ ОЖИДАНИЕ: при сменах ρ > 1 законна — это ПЕРЕРАБОТКА', () => {
    /**
     * Я ждал ρ ≤ 1 и был неправ. Заявка, взятая в 17:59 при трёх приборах,
     * доигрывается в 18:05, когда по расписанию остался один: отработанное
     * серверо-время ВЫХОДИТ за пределы запланированного. Знаменатель — план,
     * числитель — факт, поэтому их отношение больше единицы означает работу
     * сверх смены, и прятать это (например, делить на max(план, факт)) значило
     * бы стереть с экрана настоящий операционный факт.
     */
    const r = simulate(net(DAY), RUN);
    const rho = r.stations[0]!.rho;
    expect(rho).toBeGreaterThan(1);
    expect(rho).toBeLessThan(1.2); // но переработка умеренная, а не «в разы»
  });

  it('положительный контроль: без сокращений смены ρ ≤ 1', () => {
    // постоянное расписание = та же станция, что и без него: переработке взяться неоткуда
    const flat: StaffingSchedule = { steps: [{ until: 1e9, servers: 3 }] };
    expect(simulate(net(flat), RUN).stations[0]!.rho).toBeLessThanOrEqual(1);
  });
});

describe('Ф50-Б2 сокращение смены не отнимает начатую работу', () => {
  it('заявка, взятая до пересменки, доигрывается — труд не исчезает в 18:00', () => {
    /**
     * Детерминированная сцена: обслуживание 5, смена кончается в 3.
     * Заявка входит в 1, начинает обслуживание сразу, конец — в 6, уже «ночью».
     * Если бы работа отнималась, заявка не вышла бы вовсе.
     */
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'S', limit: 1 },
        {
          id: 'S', kind: 'station', servers: 1,
          service: { kind: 'deterministic', mean: 5 },
          out: [{ to: 'SINK', prob: 1 }],
          staffing: { steps: [{ until: 3, servers: 1 }] },
        },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 50 });
    expect(r.departures).toBe(1);
    expect(r.leadTimes[0]).toBeCloseTo(5, 9); // ждать не пришлось, работа доиграна
  });

  it('после закрытия смены НОВЫЕ заявки не начинают обслуживание', () => {
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'S', limit: 5 },
        {
          id: 'S', kind: 'station', servers: 1,
          service: { kind: 'deterministic', mean: 0.5 },
          out: [{ to: 'SINK', prob: 1 }],
          staffing: { steps: [{ until: 2.5, servers: 1 }] }, // работаем только до 2.5
        },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 50 });
    // приходы в 1,2,3,4,5 — успевают обслужиться только первые два
    expect(r.departures).toBe(2);
    expect(r.stations[0]!.Lq).toBeGreaterThan(0); // остальные стоят в очереди навсегда
  });

  it('расширение смены немедленно разбирает очередь', () => {
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'deterministic', mean: 1 }, route: 'S', limit: 3 },
        {
          id: 'S', kind: 'station', servers: 1,
          service: { kind: 'deterministic', mean: 0.5 },
          out: [{ to: 'SINK', prob: 1 }],
          // до 10 закрыто, потом открыто: все трое ждут и обслуживаются после 10
          staffing: { steps: [{ until: 10, servers: 0 }, { until: 100, servers: 3 }] },
        },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 50 });
    expect(r.departures).toBe(3);
    // все трое дождались открытия: первый ждал 9, второй 8, третий 7
    expect(r.stations[0]!.Wq).toBeCloseTo((9 + 8 + 7) / 3, 9);
  });
});

describe('Ф50-Б2 совместимость: сеть без расписания не меняется ни на бит', () => {
  it('полей serversMean/serversMax НЕТ вовсе', () => {
    const s = simulate(net(undefined, 3), RUN).stations[0]!;
    expect(s.serversMean).toBeUndefined();
    expect(s.serversMax).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(s, 'serversMean')).toBe(false);
  });

  it('поля появляются РОВНО при расписании', () => {
    const s = simulate(net(DAY), RUN).stations[0]!;
    expect(typeof s.serversMean).toBe('number');
    expect(typeof s.serversMax).toBe('number');
  });

  it('расписание не трогает ГСЧ: поток приходов тот же, что без него', () => {
    expect(simulate(net(DAY), RUN).arrivals).toBe(simulate(net(undefined, 3), RUN).arrivals);
  });
});

/* ─────────── PSA против DES: цена приближения ЗАМЕРЕНА, а не объявлена ─────────── */

describe('Ф50-Б2 PSA ↔ DES', () => {
  /** Две ДЛИННЫЕ смены без перегрузки — режим, где приближение обязано работать. */
  const LONG: StaffingSchedule = { period: 100, steps: [{ until: 50, servers: 3 }, { until: 100, servers: 2 }] };

  const mmcNet = (staffing: StaffingSchedule, lambda: number): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'S' },
      {
        id: 'S', kind: 'station', servers: 3,
        service: { kind: 'exponential', mean: 1 },
        out: [{ to: 'SINK', prob: 1 }],
        staffing,
      },
      { id: 'SINK', kind: 'sink' },
    ],
  });

  it('в применимом режиме PSA сходится с замером — расхождение НАЗВАНО числом', () => {
    const truth = psaSchedule(LONG, 1.5, 1);
    expect(truth.applicable).toBe(true);
    const rs = replicate(mmcNet(LONG, 1.5), { seed: 4242, R: 6, warmup: 2_000, horizon: 22_000 });
    const lq = acrossReps(rs, (r) => r.stations[0]!.Lq);
    const rel = Math.abs(lq.mean - truth.Lq) / truth.Lq;
    /**
     * 🔴 ЗАМЕР ПОПРАВИЛ ОЖИДАНИЕ (второй раз в блоке). Я писал «PSA занижает,
     * потому что не знает про перенос очереди» — на деле она ЗАВЫШАЕТ: замер
     * DES 0.960 против PSA 1.083, то есть +11.4%.
     *
     * Причина: тяжёлую смену (c=2, ρ=0.75) система входит с КОРОТКОЙ очередью,
     * доставшейся от лёгкой (c=3), и большую часть смены очередь ещё растёт к
     * своему стационарному уровню, не достигнув его. Стационарная формула берёт
     * конечный уровень целиком — отсюда перебор. Обратный эффект на лёгкой смене
     * слабее, потому что ответ очереди на загрузку выпуклый.
     *
     * ПИН ЧИСЛОМ (правило R6): и знак, и порядок величины, а не «задокументировали».
     */
    expect(rel).toBeGreaterThan(0.05); // расхождение РЕАЛЬНО есть — не «формула против себя»
    expect(rel).toBeLessThan(0.25);
    expect(lq.mean).toBeLessThan(truth.Lq); // PSA систематически ЗАВЫШАЕТ на длинных сменах
  });

  it('🔴 там, где PSA отказывается, DES даёт КОНЕЧНУЮ очередь — отказ не пустая осторожность', () => {
    // ночь без приборов: стационарная формула на этой ступени даёт бесконечность
    const withNight: StaffingSchedule = {
      period: 24,
      steps: [{ until: 8, servers: 0 }, { until: 18, servers: 3 }, { until: 24, servers: 1 }],
    };
    const psa = psaSchedule(withNight, 1.5, 1);
    expect(psa.applicable).toBe(false);
    expect(Number.isNaN(psa.Lq)).toBe(true);

    const r = simulate(mmcNet(withNight, 1.5), { seed: 9, warmup: 0, horizon: 2_400 });
    expect(Number.isFinite(r.stations[0]!.Lq)).toBe(true);
    expect(r.stations[0]!.Lq).toBeGreaterThan(0);
  });
});

/* ───────── замки на мутации, названные независимым ревью ───────── */

describe('Ф50-Б2 мутации из отчёта ревью', () => {
  it('🔴 М1: blockedShare при сменах делится на ОТРАБОТАННОЕ серверо-время', () => {
    /**
     * Ревьюер: ни один тест не строил сеть, где есть И расписание, И блокировка,
     * поэтому тернарку `blockedShare` можно было заменить на прежний знаменатель
     * безнаказанно.
     *
     * 🔴 И ПЕРВАЯ ВЕРСИЯ ЭТОГО ЗАМКА ТОЖЕ БЫЛА ДЕКОРАЦИЕЙ: я сравнивал
     * `blockedShare` с величиной, ВЫЧИСЛЕННОЙ ИЗ НЕГО ЖЕ, — такое неравенство
     * верно при любом значении. Мутация проходила 0/0. Здесь пин ЗАМЕРОМ:
     * штат 4, в смене в среднем 1, поэтому прежний знаменатель занизил бы долю
     * ровно вчетверо (1.72 → 0.43).
     */
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.5 }, route: 'A' },
        {
          id: 'A', kind: 'station', servers: 4,
          service: { kind: 'exponential', mean: 0.3 },
          out: [{ to: 'B', prob: 1 }],
          staffing: { period: 24, steps: [{ until: 6, servers: 4 }, { until: 24, servers: 0 }] },
        },
        { id: 'B', kind: 'station', servers: 1, inputCap: 0, service: { kind: 'exponential', mean: 2 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 3, warmup: 0, horizon: 960 });

    const a = r.stations.find((s) => s.id === 'A')!;
    expect(a.serversMean).toBeCloseTo(1, 9);
    // замер: 1.7202 при правильном знаменателе, 0.43 при «штатном»
    expect(a.blockedShare).toBeGreaterThan(1.2);
    expect(a.blockedShare).toBeLessThan(2.5);
  });

  it('🔴 М2: serversMax — это ПИК расписания, а не поле `servers`', () => {
    // прежний замок гонялся на сети, где servers и максимум ступени совпадали (3 и 3)
    const r = simulate({
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 }, route: 'S' },
        {
          id: 'S', kind: 'station', servers: 1, // штат МЕНЬШЕ пика расписания
          service: { kind: 'exponential', mean: 0.5 },
          out: [{ to: 'SINK', prob: 1 }],
          staffing: { period: 10, steps: [{ until: 5, servers: 4 }, { until: 10, servers: 2 }] },
        },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 100 });
    expect(r.stations[0]!.serversMax).toBe(4);
    expect(r.stations[0]!.serversMean).toBeCloseTo(3, 6);
  });
});
