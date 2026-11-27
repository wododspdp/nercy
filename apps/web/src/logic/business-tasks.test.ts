/**
 * Locks for the tasks on the synthetic sales-team case.
 *
 * Three independent layers of checks, none repeating another:
 *  1. PROVENANCE. Every number marked as measured (`замер`) is recomputed HERE from
 *     the primary source (`docs/cases/sales-team/*.json`).
 *     If the source drifts, the task goes red instead of the error surfacing "somewhere in the model".
 *  2. REFERENCE. Answers are checked against the engine/analytics by an EXTERNAL route:
 *     number in transit — against λ·E[S] (M/G/∞), load — against the traffic equations,
 *     computed in the test separately from the task code.
 *  3. SOLVABILITY. Two tests per question: the correct answer passes and a
 *     plausible neighbouring one does NOT. An oracle that accepts everything
 *     is not an oracle.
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

/* ───────────────────── 1. PROVENANCE: numbers against the primary source ───────────── */

describe('Ф54: каждое «замер» пересчитывается из первоисточника', () => {
  it('поток обращений = talk_created живого замера', () => {
    expect(SALES_TALKS_PER_WEEK).toBe(live.perWeek.talksCreated);
    // and the same λ is in the case network — the two files must agree with each other
    expect(netLive.net.source.lambda).toBeCloseTo(SALES_TALKS_PER_WEEK / 168, 4);
  });

  it('τ и доли маршрутизации совпадают со станциями сети кейса', () => {
    for (const node of SALES_FLOW) {
      const st = netLive.net.stations.find((s) => s.id === node.id);
      expect(st, `узла ${node.id} нет в net-live.json`).toBeDefined();
      expect(node.tauHours).toBeCloseTo(st!.serviceMean, 6);
      // pool=true ⇔ the station takes people from the shared pool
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
    /* In the case, LOST and OPEN are outcome counters with a technical τ=0.02 h; in the teaching
       scene they are collapsed into the sink. The collapse must preserve the SUM of shares,
       otherwise part of the flow silently disappears and demand comes out lower. */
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
    // and nobody was lost along the way
    expect(SALES_SHIFTS.length).toBe(netLive.net.resources.length);
  });

  it('плечо доставки взято из фигур кейса, а не переписано на глаз', () => {
    expect(LEG_MEAN_DAYS).toBe(live.deliveryLeg.meanDays);
    expect(live.deliveryLeg.routes).toBeGreaterThan(0);
  });
});

/* ─────────────── 2. REFERENCE: an external route, not a retelling of the code ────────────── */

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
    // cards per week from visits = 330 cards in the sales stages by the case figures
    expect(v['SALES1']! * SALES_TALKS_PER_WEEK).toBeCloseTo(live.salesStageFlow.uniqueInSalesPerWeek, 0);
  });

  it('🔴 спрос на труд ЛЮДЕЙ и машинное время робота — разные числа', () => {
    const human = humanDemandHours(SALES_FLOW, 'INBOX', SALES_TALKS_PER_WEEK);
    const machine = machineHours(SALES_FLOW, 'INBOX', SALES_TALKS_PER_WEEK);
    /* The task asks about PEOPLE: 317.6 h/week. Together with the bot's machine
       time it is 324 h/week. The numbers differ, both are correct, and they must not be mixed up:
       the bot does not occupy people from the pool. */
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
    // and the addition brings utilization exactly to the target, not "roughly there"
    const after = t['demandHours']!.value / (t['capacityHours']!.value + t['addHours']!.value);
    expect(after).toBeCloseTo(load.targetRho, 12);
    expect(t['addHours']!.value).toBeGreaterThan(0);
  });

  it('🔴 сеть кейса не подменена: robot НЕ в пуле, счётчики в спрос не входят', () => {
    expect(SALES_FLOW.find((n) => n.id === 'BOT')!.pool).toBe(false);
    expect(SALES_FLOW.some((n) => n.id === 'LOST' || n.id === 'OPEN')).toBe(false);
    // if the bot is wrongly put into the pool, demand grows — so the lock is not a tautology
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
    expect(truth['inTransit']!.sd).toBeGreaterThan(0); // this is MEASURED from a run, not substituted
  });

  it('🔴 «приборов, чтобы подделать станцией» = то же λ·E[S], и это выше потолка конструктора', () => {
    expect(truth['serversToFake']!.value).toBe(Math.ceil(mgInfinity(LEG_LAMBDA_PER_DAY, LEG_MEAN_DAYS).L));
    expect(truth['serversToFake']!.value).toBeGreaterThan(16); // server cap in the builder
  });

  it('🔴 главный урок Ф53: дорога НЕ трогает загрузку станции — отношение ρ ровно 1', () => {
    expect(truth['rhoRatio']!.value).toBeCloseTo(1, 12);
    // and the scene is not degenerate: without the road, receiving is really loaded
    const noRoad = replicate(toNetworkCfg(leg.scenes['noRoad']!), { seed: 20_260_811, R: 8, warmup: 200, horizon: 2_000 });
    const rho = acrossReps(noRoad, (r) => r.stations[0]!.rho).mean;
    expect(rho).toBeGreaterThan(0.2);
    expect(rho).toBeLessThan(0.5);
  });

  it('🔴 форма срока не двигает парк в пути, но двигает обещание клиенту', () => {
    const t = spread.computeTruth();
    expect(t['inTransitRatio']!.value).toBeGreaterThan(0.97);
    expect(t['inTransitRatio']!.value).toBeLessThan(1.03);
    expect(t['p95Ratio']!.value).toBeGreaterThan(1.8); // an erratic road stretches the tail
  });

  it('🔴 копится не в дороге: в пути сотни, на разгрузке и в очереди — единицы', () => {
    const t = unload.computeTruth();
    expect(t['inTransit']!.value).toBeGreaterThan(200);
    expect(t['blocked']!.value).toBeGreaterThan(0);   // the scene is not degenerate
    expect(t['blocked']!.value).toBeLessThan(20);
    expect(t['queue']!.value).toBeGreaterThan(0);
    expect(t['queue']!.value).toBeLessThan(20);
  });
});

/* ─────────────── 3. SOLVABILITY: the correct one passes, the neighbour does not ───────────── */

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
        // the shift is deliberately larger than the band: max(10 % of the reference, 2·SD) with a ×3 margin
        const off = Math.max(Math.abs(tv.value) * 0.1, 2 * tv.sd) * 3;
        const answers = Object.fromEntries(t.questions.map((x) => [x.id, truth[x.id]!.value]));
        answers[q.id] = tv.value + off;
        const bad = checkBusiness(t, answers).find((v) => v.question === q.id)!;
        expect(bad.ok, `${t.id}/${q.id}: сдвиг ${off} прошёл — полоса слишком широкая`).toBe(false);
        // and the other questions stayed green (the error does not smear)
        for (const v of checkBusiness(t, answers)) if (v.question !== q.id) expect(v.ok).toBe(true);
      }
    });

    it(`${t.id}: пустой ответ НЕ проходит`, () => {
      for (const v of checkBusiness(t, {})) expect(v.ok).toBe(false);
    });
  }
});

/* ───────────────── package discipline: provenance and boundaries ─────────────────── */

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
      // EVERY question has a reference — otherwise checkBusiness would throw on the learner
      const truth = t.computeTruth();
      for (const q of t.questions) expect(truth[q.id], `${t.id}/${q.id}`).toBeDefined();
    }
  });

  it('🔴 условное число названо условным в САМОЙ легенде, а не только в таблице', () => {
    /* The trap this lock exists for: a mark in an internal field is not visible
       to the learner — they read the legend. A number without the word «условн» (assumed) in the task text
       looks like business data, and that is the worst outcome of the whole exercise. */
    for (const t of BUSINESS_TASKS) {
      if (!t.figures.some((f) => f.kind === 'условное')) continue;
      expect(t.narrative.toLowerCase(), t.id).toContain('условн');
    }
  });

  it('🔴 ни одна задача не строит сравнение RU против EU', () => {
    /* Case boundaries: the branches must not be compared by speed
       or conversion. The lock is structural: we look for BOTH names in one task text. */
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

/* ───────────────── M3 task on live data: fit and design ───────────────── */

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
    /* Without this pair the task would be "press the button": in the existing M3 tasks
       the true network meets the SLO by itself, and an empty solution passes the level. Here
       the 45 min threshold lies BETWEEN two measurements: 50.1 (as is) and 32.1 (with a
       second server on the first substantive contact). */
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
    /* Exactly the conclusion of the case the learner must obtain as a number: the bottleneck
       is not intake (the bot closes half of it there) but the first substantive contact. */
    const moreIntake = scoreM3Design({ INBOX: 5, CONSULT: 1, SALES1: 1 }, t);
    expect(moreIntake.pass).toBe(false);
    expect(moreIntake.p95).toBeGreaterThan(SALES_M3_SLO_MIN);
  });
});
