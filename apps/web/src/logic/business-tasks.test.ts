/**
 * Ф54 — locks for the tasks on the synthetic sales-team case.
 *
 * Три независимых слоя проверки, и ни один не повторяет другой:
 *  1. ПРОВЕНАНС. Каждое число, помеченное `замер`, пересчитывается ЗДЕСЬ из
 *     первоисточника (`docs/cases/sales-team/*.json`).
 *     Разойдётся источник — покраснеет задача, а не «всплывёт в модели».
 *  2. ЭТАЛОН. Ответы сверяются с движком/аналитикой ВНЕШНИМ маршрутом:
 *     число в пути — против λ·E[S] (M/G/∞), нагрузка — против уравнений трафика,
 *     посчитанных в тесте отдельно от кода задачи.
 *  3. РЕШАЕМОСТЬ. По каждому вопросу два теста: верный ответ проходит, а
 *     соседний-правдоподобный НЕ проходит. Оракул, который принимает всё, —
 *     это не оракул (см. `feedback_test_oracle_false_solvability`).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { replicate, acrossReps } from '@ops/core';
import { mgInfinity } from '@ops/analytic';
import { validateSandbox, toNetworkCfg } from './sandbox.js';
import { scoreM3Fit, scoreM3Design, type M3Model, type M3Task } from './m3.js';
import { M3_TASKS } from './m3-tasks.js';
import {
  BUSINESS_TASKS, BUSINESS_M3_TASKS, SALES_FLOW, SALES_SHIFTS, SALES_TALKS_PER_WEEK,
  LEG_MEAN_DAYS, LEG_LAMBDA_PER_DAY, SALES_M3_LAMBDA_PER_MIN, SALES_M3_SLO_MIN,
  checkBusiness, visitRatios, humanDemandHours, machineHours, shiftCapacityHours,
  type BusinessTask, type TransitTask, type LoadTask,
} from './business-tasks.js';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../../docs/cases/sales-team');
const live = JSON.parse(readFileSync(join(DIR, 'case-figures.json'), 'utf8')) as {
  perWeek: { talksCreated: number };
  outgoingByAuthor: { total: number; bot: number };
  salesStageFlow: { uniqueInSalesPerWeek: number };
  tauFromChats: { p75WorkMin: number };
  deliveryLeg: { routes: number; meanDays: number };
};
const netLive = JSON.parse(readFileSync(join(DIR, 'net-live.json'), 'utf8')) as {
  net: {
    source: { lambda: number };
    stations: Array<{ id: string; serviceMean: number; staffedBy?: string; out: Array<{ to: string; prob: number }> }>;
    resources: Array<{ id: string; staffing: { steps: Array<{ until: number; servers: number }>; period: number } }>;
  };
};

const task = (id: string): BusinessTask => {
  const t = BUSINESS_TASKS.find((x) => x.id === id);
  if (!t) throw new Error(`нет задачи ${id}`);
  return t;
};
const leg = task('b1-leg-road-or-station') as TransitTask;
const spread = task('b2-leg-spread') as TransitTask;
const unload = task('b3-unload-not-road') as TransitTask;
const load = task('b4-sales-demand-vs-shifts') as LoadTask;

/* ───────────────────── 1. ПРОВЕНАНС: числа против первоисточника ───────────── */

describe('Ф54: каждое «замер» пересчитывается из первоисточника', () => {
  it('поток обращений = talk_created живого замера', () => {
    expect(SALES_TALKS_PER_WEEK).toBe(live.perWeek.talksCreated);
    // и та же λ стоит в сети кейса — два файла обязаны сойтись между собой
    expect(netLive.net.source.lambda).toBeCloseTo(SALES_TALKS_PER_WEEK / 168, 4);
  });

  it('τ и доли маршрутизации совпадают со станциями сети кейса', () => {
    for (const node of SALES_FLOW) {
      const st = netLive.net.stations.find((s) => s.id === node.id);
      expect(st, `узла ${node.id} нет в net-live.json`).toBeDefined();
      expect(node.tauHours).toBeCloseTo(st!.serviceMean, 6);
      // pool=true ⇔ станция берёт людей из общего пула
      expect(node.pool).toBe(st!.staffedBy === 'pool');
      for (const e of node.out) {
        if (e.to === 'SINK') continue;
        const src = st!.out.find((x) => x.to === e.to);
        expect(src, `ребра ${node.id}→${e.to} нет в net-live.json`).toBeDefined();
        expect(e.prob).toBeCloseTo(src!.prob, 6);
      }
    }
  });

  it('🔴 доля «в сток» у SALES1 и PUSH — это исходы LOST/OPEN кейса, а не округление', () => {
    /* В кейсе LOST и OPEN — счётчики исходов с технической τ=0.02 ч; в учебной
       сцене они схлопнуты в сток. Схлопывание обязано сохранять СУММУ долей,
       иначе часть потока молча исчезнет и спрос выйдет ниже. */
    for (const id of ['SALES1', 'PUSH1', 'PUSH2']) {
      const node = SALES_FLOW.find((n) => n.id === id)!;
      const st = netLive.net.stations.find((s) => s.id === id)!;
      const sinkShare = node.out.filter((e) => e.to === 'SINK').reduce((a, e) => a + e.prob, 0);
      const counters = st.out.filter((e) => e.to === 'LOST' || e.to === 'OPEN').reduce((a, e) => a + e.prob, 0);
      expect(sinkShare).toBeCloseTo(counters, 6);
      expect(node.out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 6);
    }
  });

  it('τ консультации — это замеренный p75 активной работы в чате', () => {
    const consult = SALES_FLOW.find((n) => n.id === 'CONSULT')!;
    expect(consult.tauHours * 60).toBeCloseTo(live.tauFromChats.p75WorkMin, 1);
  });

  it('доля робота выведена из замера исходящих, а не назначена', () => {
    const salesShare = live.salesStageFlow.uniqueInSalesPerWeek / live.perWeek.talksCreated;
    const botShare = live.outgoingByAuthor.bot / live.outgoingByAuthor.total;
    const inbox = SALES_FLOW.find((n) => n.id === 'INBOX')!;
    expect(inbox.out.find((e) => e.to === 'BOT')!.prob).toBeCloseTo((1 - salesShare) * botShare, 5);
    expect(inbox.out.find((e) => e.to === 'SALES1')!.prob).toBeCloseTo(salesShare, 5);
  });

  it('смены пересчитываются из staffing сети кейса, а не переписаны на глаз', () => {
    for (const row of SALES_SHIFTS) {
      const res = netLive.net.resources.find((r) => r.id === row.id);
      expect(res, `человека ${row.id} нет в net-live.json`).toBeDefined();
      const steps = res!.staffing.steps;
      let hours = 0;
      let days = 0;
      for (let i = 0; i < steps.length; i++) {
        if (steps[i]!.servers !== 1) continue;
        hours += steps[i]!.until - (i > 0 ? steps[i - 1]!.until : 0);
        days++;
      }
      expect(days).toBe(row.daysPerWeek);
      expect(hours).toBeCloseTo(row.hoursPerDay * row.daysPerWeek, 6);
    }
    // и никого не потеряли по дороге
    expect(SALES_SHIFTS.length).toBe(netLive.net.resources.length);
  });

  it('плечо доставки взято из фигур кейса, а не переписано на глаз', () => {
    expect(LEG_MEAN_DAYS).toBe(live.deliveryLeg.meanDays);
    expect(live.deliveryLeg.routes).toBeGreaterThan(0);
  });
});

/* ─────────────── 2. ЭТАЛОН: внешний маршрут, а не пересказ кода ────────────── */

describe('Ф54: спрос и мощность — независимый пересчёт', () => {
  it('мощность смен = 300 ч/нед и сходится с интегралом staffing', () => {
    const fromCase = netLive.net.resources.reduce((acc, r) => {
      const steps = r.staffing.steps;
      return acc + steps.reduce((a, s, i) => a + (s.servers === 1 ? s.until - (i > 0 ? steps[i - 1]!.until : 0) : 0), 0);
    }, 0);
    expect(shiftCapacityHours(SALES_SHIFTS)).toBeCloseTo(fromCase, 6);
    expect(shiftCapacityHours(SALES_SHIFTS)).toBe(300);
  });

  it('визиты считаются уравнением трафика, а руками выходит то же самое', () => {
    const v = visitRatios(SALES_FLOW, 'INBOX');
    expect(v['INBOX']).toBeCloseTo(1, 12);
    expect(v['SALES1']).toBeCloseTo(0.22, 9);
    expect(v['PUSH1']).toBeCloseTo(0.22 * 0.540051, 9);
    expect(v['PUSH2']).toBeCloseTo(0.22 * 0.540051 * 0.524162, 9);
    expect(v['PROD']).toBeCloseTo(
      0.22 * 0.249575
      + 0.22 * 0.540051 * 0.234513
      + 0.22 * 0.540051 * 0.524162 * 0.161778, 9);
    // карточек в неделю из визитов = 330 карточек в продажных стадиях по фигурам кейса
    expect(v['SALES1']! * SALES_TALKS_PER_WEEK).toBeCloseTo(live.salesStageFlow.uniqueInSalesPerWeek, 0);
  });

  it('🔴 спрос на труд ЛЮДЕЙ и машинное время робота — разные числа', () => {
    const human = humanDemandHours(SALES_FLOW, 'INBOX', SALES_TALKS_PER_WEEK);
    const machine = machineHours(SALES_FLOW, 'INBOX', SALES_TALKS_PER_WEEK);
    /* Задача спрашивает про ЛЮДЕЙ: 317.6 ч/нед. Вместе с машинным временем
       робота выходит 324 ч/нед. Числа разные, оба верны, и путать их нельзя:
       робот людей из пула не занимает. */
    expect(human).toBeGreaterThan(317);
    expect(human).toBeLessThan(318);
    expect(machine).toBeGreaterThan(6);
    expect(machine).toBeLessThan(7);
    expect(Math.round(human + machine)).toBe(324);
  });

  it('перегруз структурный: ρ по людям больше единицы', () => {
    const t = load.computeTruth();
    expect(t['rho']!.value).toBeGreaterThan(1);
    expect(t['rho']!.value).toBeCloseTo(t['demandHours']!.value / t['capacityHours']!.value, 12);
    // и добавка выводит ровно на целевую загрузку, а не «примерно туда»
    const after = t['demandHours']!.value / (t['capacityHours']!.value + t['addHours']!.value);
    expect(after).toBeCloseTo(load.targetRho, 12);
    expect(t['addHours']!.value).toBeGreaterThan(0);
  });

  it('🔴 сеть кейса не подменена: robot НЕ в пуле, счётчики в спрос не входят', () => {
    expect(SALES_FLOW.find((n) => n.id === 'BOT')!.pool).toBe(false);
    expect(SALES_FLOW.some((n) => n.id === 'LOST' || n.id === 'OPEN')).toBe(false);
    // если робота ошибочно записать в пул, спрос вырастет — значит замок не тавтология
    const wrong = humanDemandHours(SALES_FLOW.map((n) => (n.id === 'BOT' ? { ...n, pool: true } : n)), 'INBOX', SALES_TALKS_PER_WEEK);
    expect(wrong).toBeGreaterThan(humanDemandHours(SALES_FLOW, 'INBOX', SALES_TALKS_PER_WEEK) + 6);
  });
});

describe('Ф54: дорога — эталон M/G/∞ внешним маршрутом', () => {
  const truth = leg.computeTruth();

  it('число в пути сходится с λ·E[S] (Литтл при бесконечных приборах)', () => {
    const ref = mgInfinity(LEG_LAMBDA_PER_DAY, LEG_MEAN_DAYS);
    expect(truth['inTransit']!.value).toBeGreaterThan(ref.L * 0.95);
    expect(truth['inTransit']!.value).toBeLessThan(ref.L * 1.05);
    expect(truth['inTransit']!.sd).toBeGreaterThan(0); // это ЗАМЕР прогона, а не подстановка
  });

  it('🔴 «приборов, чтобы подделать станцией» = то же λ·E[S], и это выше потолка конструктора', () => {
    expect(truth['serversToFake']!.value).toBe(Math.ceil(mgInfinity(LEG_LAMBDA_PER_DAY, LEG_MEAN_DAYS).L));
    expect(truth['serversToFake']!.value).toBeGreaterThan(16); // потолок приборов в конструкторе
  });

  it('🔴 главный урок Ф53: дорога НЕ трогает загрузку станции — отношение ρ ровно 1', () => {
    expect(truth['rhoRatio']!.value).toBeCloseTo(1, 12);
    // и сцена не вырождена: без дороги приёмка реально загружена
    const noRoad = replicate(toNetworkCfg(leg.scenes['noRoad']!), { seed: 20_260_811, R: 8, warmup: 200, horizon: 2_000 });
    const rho = acrossReps(noRoad, (r) => r.stations[0]!.rho).mean;
    expect(rho).toBeGreaterThan(0.2);
    expect(rho).toBeLessThan(0.5);
  });

  it('🔴 форма срока не двигает парк в пути, но двигает обещание клиенту', () => {
    const t = spread.computeTruth();
    expect(t['inTransitRatio']!.value).toBeGreaterThan(0.97);
    expect(t['inTransitRatio']!.value).toBeLessThan(1.03);
    expect(t['p95Ratio']!.value).toBeGreaterThan(1.8); // рваная дорога рвёт хвост
  });

  it('🔴 копится не в дороге: в пути сотни, на разгрузке и в очереди — единицы', () => {
    const t = unload.computeTruth();
    expect(t['inTransit']!.value).toBeGreaterThan(200);
    expect(t['blocked']!.value).toBeGreaterThan(0);   // сцена не вырождена
    expect(t['blocked']!.value).toBeLessThan(20);
    expect(t['queue']!.value).toBeGreaterThan(0);
    expect(t['queue']!.value).toBeLessThan(20);
  });
});

/* ─────────────── 3. РЕШАЕМОСТЬ: верный проходит, соседний — нет ───────────── */

describe('Ф54: оракул различает верный ответ и правдоподобно-неверный', () => {
  for (const t of BUSINESS_TASKS) {
    it(`${t.id}: точный эталон проходит по ВСЕМ вопросам`, () => {
      const truth = t.computeTruth();
      const answers = Object.fromEntries(t.questions.map((q) => [q.id, truth[q.id]!.value]));
      for (const v of checkBusiness(t, answers)) expect(v.ok, `${v.question}: ${v.detail}`).toBe(true);
    });

    it(`${t.id}: ответ мимо полосы НЕ проходит — по каждому вопросу отдельно`, () => {
      const truth = t.computeTruth();
      for (const q of t.questions) {
        const tv = truth[q.id]!;
        // сдвиг заведомо больше полосы: max(10 % эталона, 2·SD) с запасом ×3
        const off = Math.max(Math.abs(tv.value) * 0.1, 2 * tv.sd) * 3;
        const answers = Object.fromEntries(t.questions.map((x) => [x.id, truth[x.id]!.value]));
        answers[q.id] = tv.value + off;
        const bad = checkBusiness(t, answers).find((v) => v.question === q.id)!;
        expect(bad.ok, `${t.id}/${q.id}: сдвиг ${off} прошёл — полоса слишком широкая`).toBe(false);
        // а остальные вопросы при этом остались зелёными (ошибка не размазывается)
        for (const v of checkBusiness(t, answers)) if (v.question !== q.id) expect(v.ok).toBe(true);
      }
    });

    it(`${t.id}: пустой ответ НЕ проходит`, () => {
      for (const v of checkBusiness(t, {})) expect(v.ok).toBe(false);
    });
  }
});

/* ───────────────── дисциплина пакета: провенанс и границы ─────────────────── */

describe('Ф54: дисциплина пакета', () => {
  it('у каждой задачи есть вопросы, границы и источник у КАЖДОГО числа', () => {
    expect(BUSINESS_TASKS.length).toBeGreaterThanOrEqual(4);
    for (const t of BUSINESS_TASKS) {
      expect(t.questions.length, t.id).toBeGreaterThan(0);
      expect(t.boundaries.length, t.id).toBeGreaterThan(0);
      expect(t.figures.length, t.id).toBeGreaterThan(0);
      for (const f of t.figures) {
        expect(['замер', 'условное']).toContain(f.kind);
        expect(f.source.length, `${t.id}/${f.label}`).toBeGreaterThan(10);
        expect(Number.isFinite(f.value)).toBe(true);
      }
      // эталон есть у КАЖДОГО вопроса — иначе checkBusiness бросит на ученике
      const truth = t.computeTruth();
      for (const q of t.questions) expect(truth[q.id], `${t.id}/${q.id}`).toBeDefined();
    }
  });

  it('🔴 условное число названо условным в САМОЙ легенде, а не только в таблице', () => {
    /* Ловушка, ради которой замок и стоит: пометка в служебном поле ученику не
       видна — он читает легенду. Число без слова «условн» в тексте задачи
       выглядит как данные бизнеса, и это худший исход всей работы. */
    for (const t of BUSINESS_TASKS) {
      if (!t.figures.some((f) => f.kind === 'условное')) continue;
      expect(t.narrative.toLowerCase(), t.id).toContain('условн');
    }
  });

  it('🔴 ни одна задача не строит сравнение RU против EU', () => {
    /* Границы кейса (владелец, 2026-08-07): ветки нельзя сравнивать по скорости
       и конверсии. Замок структурный: ищем ОБА имени в одном тексте задачи. */
    for (const t of BUSINESS_TASKS) {
      const text = `${t.title} ${t.narrative} ${t.lesson}`;
      const hasRu = /\bRU\b|Росси|русск/i.test(text);
      const hasEu = /\bEU\b|Европ|европ/i.test(text);
      expect(hasRu && hasEu, `${t.id}: легенда сталкивает RU и EU`).toBe(false);
    }
    for (const t of BUSINESS_M3_TASKS) {
      const text = `${t.title} ${t.narrative} ${t.redHerring}`;
      expect(/\bRU\b|Росси/i.test(text) && /\bEU\b|Европ/i.test(text), t.id).toBe(false);
    }
  });

  it('🔴 задачи на кейсе отдела продаж несут границы кейса дословно', () => {
    const sales = BUSINESS_TASKS.filter((t) => t.title.includes('отдела продаж'));
    expect(sales.length).toBeGreaterThan(0);
    for (const t of sales) {
      expect(t.boundaries.join(' ')).toContain('RU и EU — разные бизнесы');
      expect(t.boundaries.join(' ')).toContain('Календарь сделки');
    }
  });

  it('сети транзитных сцен валидны для конструктора', () => {
    for (const t of BUSINESS_TASKS) {
      if (t.kind !== 'transit') continue;
      for (const [name, net] of Object.entries(t.scenes)) {
        const errs = validateSandbox(net).filter((i) => i.severity === 'error').map((i) => i.text);
        expect(errs, `${t.id}/${name}`).toEqual([]);
      }
    }
  });
});

/* ───────────────── M3-задача на живых данных: fit и design ───────────────── */

describe('Ф54: M3 по логу первой линии отдела продаж', () => {
  const t: M3Task = BUSINESS_M3_TASKS[0]!;

  it('задача попала в общий список M3 и не вытеснила абстрактную четвёрку', () => {
    expect(M3_TASKS.filter((x) => x.id.startsWith('m3-') && !x.id.startsWith('m3-sales')).length).toBe(4);
    expect(M3_TASKS.map((x) => x.id)).toContain('m3-sales-front');
  });

  it('λ сцены — замеренный поток обращений, переведённый в минуты', () => {
    expect(SALES_M3_LAMBDA_PER_MIN).toBeCloseTo(live.perWeek.talksCreated / (7 * 24 * 60), 12);
    expect(t.lambda).toBe(SALES_M3_LAMBDA_PER_MIN);
  });

  it('τ станций сцены = замеры кейса, переведённые в минуты', () => {
    const svc = (id: string): number => {
      const n = t.trueNet.nodes.find((x) => x.id === id);
      if (!n || n.kind !== 'station') throw new Error(`нет станции ${id}`);
      return n.service.mean;
    };
    const caseTau = (id: string): number => netLive.net.stations.find((s) => s.id === id)!.serviceMean * 60;
    expect(svc('INBOX')).toBeCloseTo(caseTau('INBOX'), 6);
    expect(svc('CONSULT')).toBeCloseTo(caseTau('CONSULT'), 2);
    expect(svc('SALES1')).toBeCloseTo(caseTau('SALES1'), 6);
  });

  it('🔴 робот НЕ станция сцены — иначе штраф парсимонии достаётся правильной модели', () => {
    expect(t.trueNet.nodes.map((n) => n.id)).not.toContain('BOT');
    const inbox = t.trueNet.nodes.find((n) => n.id === 'INBOX')!;
    if (inbox.kind !== 'station') throw new Error('INBOX не станция');
    expect(inbox.out.find((e) => e.to === 'SINK')!.prob).toBeCloseTo(0.429, 6);
  });

  it('верная модель проходит fit', () => {
    const model: M3Model = {
      sourceRoute: 'INBOX',
      stations: t.trueNet.nodes.filter((n) => n.kind === 'station').map((n) => {
        if (n.kind !== 'station') throw new Error('не станция');
        return { id: n.id, serviceMean: n.service.mean, serviceCv: 1, servers: n.servers };
      }),
      edges: t.trueNet.nodes.flatMap((n) => (n.kind === 'station' ? n.out.map((e) => ({ from: n.id, to: e.to, prob: e.prob })) : [])),
    };
    const f = scoreM3Fit(model, t);
    expect(f.fit, f.verdicts.map((v) => `${v.metric}:${v.ok}`).join(' ')).toBe(true);
  });

  it('🔴 ДЕФОЛТ не проходит, ДОСТИЖИМОЕ решение проходит — SLO взят из своего замера', () => {
    /* Без этой пары задача была бы «нажми кнопку»: у существующих M3-задач
       истинная сеть держит SLO сама, и пустое решение сдаёт уровень. Здесь
       порог 45 мин лежит МЕЖДУ двумя замерами: 50.1 (как есть) и 32.1 (со
       вторым прибором на первый содержательный контакт). */
    const asIs = scoreM3Design({}, t);
    expect(asIs.applied).toBe(0);
    expect(asIs.p95).toBeGreaterThan(SALES_M3_SLO_MIN);
    expect(asIs.pass).toBe(false);

    const fixed = scoreM3Design({ INBOX: 3, CONSULT: 1, SALES1: 2 }, t);
    expect(fixed.applied).toBe(3);
    expect(fixed.p95).toBeLessThan(SALES_M3_SLO_MIN);
    expect(fixed.pass).toBe(true);
  });

  it('🔴 лечится НЕ приёмкой: лишний прибор на первую линию SLO не спасает', () => {
    /* Ровно тот вывод кейса, который ученик обязан получить числом: узкое место
       не приём (робот там половину закрывает), а первый содержательный контакт. */
    const moreIntake = scoreM3Design({ INBOX: 5, CONSULT: 1, SALES1: 1 }, t);
    expect(moreIntake.pass).toBe(false);
    expect(moreIntake.p95).toBeGreaterThan(SALES_M3_SLO_MIN);
  });
});
