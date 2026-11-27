/**
 * Ф50-Б7 — замки на ДВА долга фазы, оба про «инструмент врёт человеку молча».
 *
 * 1. `erlangA` / `psaSchedule` / `capacityIntegral` посчитаны верно и НЕ были
 *    подключены к интерфейсу: рядом с замером стоял Кингман, про которого мы
 *    сами пишем, что при терпении он даёт ∞ вместо потерь, а при сменах
 *    ошибается по ожиданию в 51 раз.
 * 2. Законная при сменах ρ>1 (ПЕРЕРАБОТКА) красилась тем же алармом, что и
 *    настоящее насыщение.
 *
 * Замки стоят на ВИДИМЫХ СТРОКАХ (`ReferenceCard.lines/note/reason`,
 * `RhoVerdict.text/tone`, текст warn'а валидации), а не на фактах «флаг
 * выставлен»: компонентных тестов в проекте нет вовсе (`environment: 'node'`),
 * и чистая функция — последняя точка, где величина ещё проверяема.
 */
import { describe, it, expect } from 'vitest';
import { replicate, capacityIntegral, type NetworkCfg, type StaffingSchedule } from '@ops/core';
import { erlangA } from '@ops/analytic';
import {
  analyticReferences, patienceReference, staffingReferences, erlangARefusal,
  psaScheduleChecked, averagingTrapChecked, scheduleInputProblem,
  rhoVerdict, stationLoadWarning, RHO_SATURATED,
  analyticOverlay, validateSandbox, overlayCaveats, ERLANG_A_TITLE, PSA_TITLE_PREFIX,
  HEADLINE_EXACT, HEADLINE_APPROX, HEADLINE_NONE,
  SANDBOX_SINK, defaultSandboxNet, toNetworkCfg,
  type SandboxNet, type SandboxStation, type ReferenceCard,
} from './sandbox.js';

/* ─────────────────────────── сцены ─────────────────────────── */

/** Одна станция с терпением: ровно та система, которую описывает M/M/c+M. */
function patienceNet(lambda = 1.2, patience = 5, over: Partial<SandboxStation> = {}): SandboxNet {
  return {
    source: { lambda, cv: 1, patienceMean: patience },
    stations: [{
      id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1,
      out: [{ to: SANDBOX_SINK, prob: 1 }], ...over,
    }],
  };
}

/** Две ДЛИННЫЕ смены без перегрузки — режим, где PSA обязана работать. */
const LONG: StaffingSchedule = { period: 100, steps: [{ until: 50, servers: 3 }, { until: 100, servers: 2 }] };
/** Сутки с ночью без людей — режим, где стационарной оценки НЕТ. */
const NIGHT: StaffingSchedule = {
  period: 24,
  steps: [{ until: 8, servers: 0 }, { until: 18, servers: 3 }, { until: 24, servers: 1 }],
};

function shiftNet(sched: StaffingSchedule | undefined, lambda = 1.5, over: Partial<SandboxStation> = {}): SandboxNet {
  const st: SandboxStation = {
    id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3,
    out: [{ to: SANDBOX_SINK, prob: 1 }], ...over,
  };
  if (sched !== undefined) st.staffing = sched;
  return { source: { lambda, cv: 1 }, stations: [st] };
}

const valuesOf = (c: ReferenceCard): string => c.lines.map((l) => `${l.label}=${l.value}`).join(' | ');

/* ════════ 1. Erlang A: там, где Кингман говорит ∞, эталон говорит «теряете 30%» ════════ */

describe('Ф50-Б7 Erlang A подключён и говорит ДРУГОЕ, чем Кингман', () => {
  it('ρ=1.2: Кингман даёт ∞, Erlang A — конечную очередь и 29.8% ушедших', () => {
    const card = patienceReference(patienceNet(1.2, 5))!;
    expect(card.applicable).toBe(true);
    expect(card.title).toBe(ERLANG_A_TITLE);
    const shown = valuesOf(card);
    // видимые строки, а не поля: именно их читает человек
    expect(shown).toContain('ушли, не дождавшись=29.8%');
    expect(shown).toContain('фактический поток (обслужено за единицу времени)=0.842');
    expect(shown).toContain('в очереди в среднем (Lq)=1.79');
    // Кингман на ТОЙ ЖЕ сцене — бесконечность; это и есть цена молчания
    expect(shown).toContain('Кингман, Wq (то же, что в колонке «Wq≈King»)=∞');
    expect(card.note).toContain('29.8%');
    expect(card.note).toContain('Wq=∞');
    // и оверлей, который стоит рядом в таблице, действительно даёт ∞
    expect(analyticOverlay(patienceNet(1.2, 5)).stations['S1']!.wq).toBe(Number.POSITIVE_INFINITY);
  });

  it('числа карточки — не пересказ, а сам эталон (сверка с erlangA напрямую)', () => {
    const r = erlangA(1.2, 1, 1, 1 / 5);
    expect(r.pAbandon).toBeCloseTo(0.2981, 3);
    expect(r.throughput).toBeCloseTo(0.8424, 3);
    // поток обслуженных МЕНЬШЕ входного: перегрузка оплачена потерей, а не ожиданием
    expect(r.throughput).toBeLessThan(1.2);
    expect(Number.isFinite(r.Lq)).toBe(true);
  });

  it('ρ<1: оба конечны, но говорят о РАЗНОМ (сцена не вырождена по этой оси)', () => {
    const card = patienceReference(patienceNet(0.8, 5))!;
    expect(card.applicable).toBe(true);
    const king = analyticOverlay(patienceNet(0.8, 5)).stations['S1']!.wq;
    const ea = erlangA(0.8, 1, 1, 1 / 5);
    expect(Number.isFinite(king)).toBe(true);
    // Кингман считает, что дожидаются ВСЕ → его ожидание ВЫШЕ
    expect(king).toBeGreaterThan(ea.Wq);
    expect(ea.pAbandon).toBeGreaterThan(0);
    expect(card.note).toContain('верхняя граница');
    expect(valuesOf(card)).toContain('Кингман, Wq (то же, что в колонке «Wq≈King»)=');
  });

  /**
   * 🔴 НАЙДЕНО МУТАЦИЕЙ (M51 выжила): во всех сценах стояло τ=1 и c=1, поэтому
   * `μ = 1/τ` можно было заменить на `μ = τ`, а `c` — на что угодно, и ни один
   * замок не краснел. Седьмой раз за фазу: сцена решает, что можно различить.
   * Здесь все четыре аргумента эталона РАЗНЫЕ по значению (λ=1.6, μ=2, c=2, θ=1/3).
   */
  it('проводка λ/μ/c/θ заперта сценой, где все четыре различимы', () => {
    const net: SandboxNet = {
      source: { lambda: 1.6, cv: 1, patienceMean: 3 },
      stations: [{ id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const shown = valuesOf(patienceReference(net)!);
    expect(shown).toContain('ушли, не дождавшись=2.4%');
    expect(shown).toContain('фактический поток (обслужено за единицу времени)=1.562');
    expect(shown).toContain('в очереди в среднем (Lq)=0.11');
    expect(shown).toContain('ρ по ФАКТИЧЕСКИ обслуженным=0.39');
    /*
     * Контрольные значения при ПЕРЕПУТАННЫХ аргументах — чтобы «2.4%» нельзя
     * было получить случайно: μ=τ даёт 42.4%, c=1 → 16.7%, θ=патience → 8.6%.
     */
    expect(erlangA(1.6, 0.5, 2, 1 / 3).pAbandon).toBeCloseTo(0.424, 2);
    expect(erlangA(1.6, 2, 1, 1 / 3).pAbandon).toBeCloseTo(0.167, 2);
    expect(erlangA(1.6, 2, 2, 3).pAbandon).toBeCloseTo(0.086, 2);
    expect(erlangA(1.6, 2, 2, 1 / 3).pAbandon).toBeCloseTo(0.024, 3);
  });

  it('положительный контроль: без терпения карточки НЕТ вовсе', () => {
    const net = patienceNet(1.2, 5);
    delete net.source.patienceMean;
    expect(patienceReference(net)).toBeNull();
    expect(analyticReferences(net)).toEqual([]);
    // и терпение 0 — это «ждёт сколько угодно», а не «мгновенно уходит»
    expect(patienceReference({ ...net, source: { ...net.source, patienceMean: 0 } })).toBeNull();
  });

  it('оговорка оверлея ВЕДЁТ к эталону, а не просто извиняется', () => {
    const caveats = overlayCaveats(analyticOverlay(patienceNet())).join(' ');
    expect(caveats).toContain('Терпение он не учитывает');
    expect(caveats).toContain(ERLANG_A_TITLE);
  });
});

/* ── по замку на КАЖДЫЙ конъюнкт отказа: снятие любого делает карточку числом ── */

describe('Ф50-Б7 Erlang A отказывается там, где описывает ЧУЖУЮ систему', () => {
  const scenes: Array<{ what: string; net: SandboxNet; says: string }> = [
    {
      what: 'две станции (терпение — бюджет на всю жизнь заявки)',
      says: 'ОДНУ очередь',
      net: {
        source: { lambda: 0.8, cv: 1, patienceMean: 5 },
        stations: [
          { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
          { id: 'S2', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        ],
      },
    },
    {
      what: 'расписание смен',
      says: 'расписание смен',
      net: patienceNet(1.2, 5, { staffing: LONG }),
    },
    {
      what: 'доработка (возврат в себя)',
      says: 'возврат/доработка',
      net: patienceNet(1.2, 5, { out: [{ to: 'S1', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] }),
    },
    {
      what: 'политика повторов',
      says: 'политика повторов',
      net: patienceNet(1.2, 5, { out: [{ to: SANDBOX_SINK, prob: 1, retry: { maxAttempts: 3, backoff: { kind: 'const', delay: 1 } } }] }),
    },
    {
      what: 'конечный буфер',
      says: 'конечный буфер',
      net: patienceNet(1.2, 5, { inputCap: 3 }),
    },
    {
      what: 'разброс входа cv≠1',
      says: 'ПУАССОНОВСКОГО входа',
      net: { source: { lambda: 1.2, cv: 2, patienceMean: 5 }, stations: patienceNet().stations },
    },
    {
      what: 'разброс обслуживания cv≠1',
      says: 'ЭКСПОНЕНЦИАЛЬНОГО обслуживания',
      net: patienceNet(1.2, 5, { serviceCv: 2.5 }),
    },
    {
      what: 'классы заявок',
      says: 'классы заявок',
      net: {
        source: {
          lambda: 1.2, cv: 1, patienceMean: 5,
          classes: [{ id: 'A', share: 0.3, priority: 1 }, { id: 'B', share: 0.7, priority: 2 }],
        },
        stations: patienceNet().stations,
      },
    },
    {
      what: 'профиль λ(t)',
      says: 'профиль λ(t)',
      net: {
        source: { lambda: 1.2, cv: 1, patienceMean: 5, profile: { kind: 'sinusoid', base: 1.2, amp: 0.5, period: 100 } },
        stations: patienceNet().stations,
      },
    },
    {
      what: 'правило «ЕСЛИ … ТО …»',
      says: 'ЕСЛИ … ТО',
      net: { ...patienceNet(), rules: [{ id: 'R', watch: { kind: 'wip' }, above: 5, below: 2 }] },
    },
    {
      what: 'пул людей',
      says: 'общего пула',
      net: {
        source: { lambda: 1.2, cv: 1, patienceMean: 5 },
        stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
        resources: [{ id: 'R1', skills: { S1: 1 } }],
      },
    },
    {
      what: 'барьер (fork/join)',
      says: 'барьер',
      net: {
        source: { lambda: 1.2, cv: 1, patienceMean: 5, route: 'F' },
        stations: [
          { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'J', prob: 1 }] },
          { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'J', prob: 1 }] },
        ],
        forks: [{ id: 'F', branches: ['S1', 'S2'] }],
        joins: [{ id: 'J', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      },
    },
  ];

  for (const s of scenes) {
    it(`${s.what} → числа НЕТ, и причина названа`, () => {
      const card = patienceReference(s.net)!;
      expect(card).not.toBeNull();
      expect(card.applicable).toBe(false);
      expect(card.lines).toEqual([]);          // правдоподобное число рядом с отказом запрещено
      expect(card.reason).toBeTruthy();
      expect(card.reason!).toContain(s.says);
      expect(erlangARefusal(s.net)).not.toBeNull();
    });
  }

  it('положительный контроль: базовая сцена без всего этого — ЧИСЛО, а не отказ', () => {
    expect(erlangARefusal(patienceNet())).toBeNull();
    expect(patienceReference(patienceNet())!.applicable).toBe(true);
  });

  it('инвариант: applicable=false ⇒ строк НЕТ и причина ЕСТЬ (по всем сценам)', () => {
    for (const s of [...scenes.map((x) => x.net), shiftNet(NIGHT), shiftNet(LONG, 1.5, { serviceCv: 3 })]) {
      for (const card of analyticReferences(s)) {
        if (card.applicable) {
          expect(card.lines.length).toBeGreaterThan(0);
        } else {
          expect(card.lines).toEqual([]);
          expect((card.reason ?? '').length).toBeGreaterThan(20);
        }
        expect(card.note.length).toBeGreaterThan(20);
      }
    }
  });

  it('терпение И смены одновременно — обе карточки отказывают (ни одного числа)', () => {
    const net = shiftNet(LONG);
    net.source.patienceMean = 5;
    const cards = analyticReferences(net);
    expect(cards.map((c) => c.id)).toEqual(['erlang-a', 'psa:S1']);
    expect(cards.every((c) => !c.applicable && c.lines.length === 0)).toBe(true);
    expect(cards[0]!.reason!).toContain('расписание смен');
    expect(cards[1]!.reason!).toContain('терпение');
  });
});

/* ════════ 2. PSA: поступенчатая оценка вместо «мощность постоянна» ════════ */

describe('Ф50-Б7 PSA подключена и показывает то, чего Кингман не видит', () => {
  it('длинные смены: ступени, ∫c dt и разрыв с Кингманом — числами', () => {
    const card = staffingReferences(shiftNet(LONG))[0]!;
    expect(card.applicable).toBe(true);
    expect(card.title).toContain(PSA_TITLE_PREFIX);
    const shown = valuesOf(card);
    // ∫c dt/период = (3·50 + 2·50)/100 = 2.5 — а Кингман берёт ШТАТ 3
    expect(shown).toContain('в смене в среднем (∫c dt / период)=2.50');
    expect(shown).toContain('штат станции (его и берёт Кингман)=3');
    // ступени РАЗНЫЕ по обеим осям (c и ρ) — сцена не вырождена
    expect(shown).toContain('ступень 1: 50.0 ед. времени · c=3=ρ=0.50 · Lq=0.24');
    expect(shown).toContain('ступень 2: 50.0 ед. времени · c=2=ρ=0.75 · Lq=1.93');
    expect(shown).toContain('Lq по PSA (взвешено по ВРЕМЕНИ ступеней)=1.08');
  });

  it('главный разрыв: Кингман по ШТАТУ занижает ожидание в 3.8 раза', () => {
    const net = shiftNet(LONG);
    const psa = psaScheduleChecked(LONG, 1.5, 1);
    const king = analyticOverlay(net).stations['S1']!.wq;
    const wqPsa = psa.Lq / 1.5;
    expect(king).toBeCloseTo(0.187, 2);
    expect(wqPsa).toBeCloseTo(0.722, 2);
    expect(wqPsa / king).toBeGreaterThan(3.5); // именно это и пряталось за колонкой «Wq≈King»
    expect(valuesOf(staffingReferences(net)[0]!)).toContain('Wq по PSA (Литтл: Lq/λ)=0.72');
  });

  it('ловушка усреднения названа числом: 4.57 раза', () => {
    const trap = averagingTrapChecked(LONG, 1.5, 1);
    expect(trap.applicable).toBe(true);
    expect(trap.naiveServers).toBe(3);      // ⌈2.5⌉ — наивной модели дана ФОРА
    expect(trap.naiveLq).toBeCloseTo(0.237, 2);
    expect(trap.ratio).toBeCloseTo(4.57, 1);
    expect(valuesOf(staffingReferences(shiftNet(LONG))[0]!)).toContain('во сколько раз усреднение ЗАНИЖАЕТ очередь=4.57');
  });

  it('ДВА независимых маршрута к средней мощности сходятся (∫c dt vs PSA)', () => {
    for (const [sched, expected] of [[LONG, 2.5], [NIGHT, 1.5]] as const) {
      const period = sched.period!;
      const byIntegral = capacityIntegral(sched, 0, period) / period;
      expect(byIntegral).toBeCloseTo(expected, 9);
      expect(byIntegral).toBeCloseTo(psaScheduleChecked(sched, 1.5, 1).meanServers, 9);
    }
  });

  it('11.4% — АППРОКСИМАЦИЯ ПИНИТСЯ ЧИСЛОМ, а не прозой (PSA против DES)', () => {
    const psa = psaScheduleChecked(LONG, 1.5, 1);
    const cfg: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.5 }, route: 'S' },
        {
          id: 'S', kind: 'station', servers: 3, service: { kind: 'exponential', mean: 1 },
          out: [{ to: 'SINK', prob: 1 }], staffing: LONG,
        },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const reps = replicate(cfg, { seed: 4242, R: 6, warmup: 2_000, horizon: 22_000 });
    const des = reps.reduce((a, r) => a + r.stations[0]!.Lq, 0) / reps.length;
    expect(psa.Lq).toBeCloseTo(1.083, 2);
    expect(des).toBeCloseTo(0.960, 2);
    // ЗАВЫШАЕТ (знак!), и ровно на столько, сколько написано на экране
    expect(psa.Lq).toBeGreaterThan(des);
    expect((psa.Lq - des) / psa.Lq).toBeCloseTo(0.114, 2);
    const note = staffingReferences(shiftNet(LONG))[0]!.note;
    expect(note).toContain('11.4% от собственной оценки');
    expect(note).toContain('PSA Lq=1.083 против замера DES 0.960');
    expect(note).toContain('12.8% сверх замера');
  });

  it('ночь без людей: чисел НЕТ, зато назван контрпример усреднения', () => {
    const card = staffingReferences(shiftNet(NIGHT))[0]!;
    expect(card.applicable).toBe(false);
    expect(card.lines).toEqual([]);
    expect(card.reason!).toContain('ρ ≥ 1');
    // усреднение показало бы СПОКОЙНОЕ число — оно и есть ловушка
    expect(card.reason!).toContain('Усреднение мощности (постоянные c=2) показало бы Lq=1.93');
    const trap = averagingTrapChecked(NIGHT, 1.5, 1);
    expect(trap.applicable).toBe(false);
    expect(Number.isNaN(trap.psaLq)).toBe(true);
    expect(Number.isNaN(trap.ratio)).toBe(true);
    expect(trap.reason).toBeTruthy();          // молчаливый NaN — дефект
    expect(Number.isFinite(trap.naiveLq)).toBe(true);
  });

  it('расписание БЕЗ периода: «после последней ступени приборов нет НИКОГДА»', () => {
    const card = staffingReferences(shiftNet({ steps: [{ until: 100, servers: 3 }] }))[0]!;
    expect(card.applicable).toBe(false);
    expect(card.reason!).toContain('без периода');
  });

  it('смены у ЛЮДЕЙ пула: карточка есть, чисел нет, причина названа', () => {
    const net: SandboxNet = {
      source: { lambda: 1.2, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [{ id: 'R1', skills: { S1: 1 }, staffing: { period: 24, steps: [{ until: 8, servers: 1 }, { until: 24, servers: 0 }] } }],
    };
    const cards = staffingReferences(net);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.applicable).toBe(false);
    expect(cards[0]!.reason!).toContain('принадлежат ЛЮДЯМ пула');
  });

  it('положительный контроль: без смен карточек PSA нет вовсе', () => {
    expect(staffingReferences(shiftNet(undefined))).toEqual([]);
    expect(analyticReferences(shiftNet(undefined))).toEqual([]);
  });

  it('оговорка «смены он не учитывает» ВЕДЁТ к поступенчатой оценке', () => {
    const caveats = overlayCaveats(analyticOverlay(shiftNet(LONG))).join(' ');
    expect(caveats).toContain('Смены он не учитывает');
    expect(caveats).toContain(PSA_TITLE_PREFIX);
  });

  it('на каждой станции со сменами — СВОЯ карточка со своей λ (не по станции входа)', () => {
    const net: SandboxNet = {
      source: { lambda: 2, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 0.4, serviceCv: 1, servers: 3, staffing: LONG, out: [{ to: 'S2', prob: 0.25 }, { to: SANDBOX_SINK, prob: 0.75 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 2, staffing: LONG, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const cards = staffingReferences(net);
    expect(cards.map((c) => c.id)).toEqual(['psa:S1', 'psa:S2']);
    // λ(S2) = 2·0.25 = 0.5 против λ(S1) = 2 — если эталон возьмёт чужую λ, числа поедут
    const s2 = psaScheduleChecked(LONG, 0.5, 1);
    expect(cards[1]!.applicable).toBe(true);
    expect(valuesOf(cards[1]!)).toContain(`Lq по PSA (взвешено по ВРЕМЕНИ ступеней)=${s2.Lq.toFixed(2)}`);
    expect(valuesOf(cards[1]!)).not.toContain('Lq по PSA (взвешено по ВРЕМЕНИ ступеней)=1.08');
  });
});

/* ── по замку на КАЖДЫЙ конъюнкт отказа PSA ── */

describe('Ф50-Б7 PSA отказывается там, где ступень — уже не M/M/c', () => {
  const scenes: Array<{ what: string; net: SandboxNet; says: string }> = [
    { what: 'разброс обслуживания cv≠1', says: 'разброс обслуживания', net: shiftNet(LONG, 1.5, { serviceCv: 3 }) },
    { what: 'конечный буфер', says: 'конечный буфер', net: shiftNet(LONG, 1.5, { inputCap: 5 }) },
    {
      what: 'политика повторов', says: 'политика повторов',
      net: shiftNet(LONG, 1.5, { out: [{ to: SANDBOX_SINK, prob: 1, retry: { maxAttempts: 3, backoff: { kind: 'const', delay: 1 } } }] }),
    },
    {
      what: 'разброс входа cv≠1', says: 'разброс входа',
      net: { source: { lambda: 1.5, cv: 2.2 }, stations: shiftNet(LONG).stations },
    },
    {
      what: 'классы заявок', says: 'классы заявок',
      net: {
        source: { lambda: 1.5, cv: 1, classes: [{ id: 'A', share: 0.4, priority: 1 }, { id: 'B', share: 0.6, priority: 2 }] },
        stations: shiftNet(LONG).stations,
      },
    },
    {
      what: 'профиль λ(t)', says: 'профиль λ(t)',
      net: {
        source: { lambda: 1.5, cv: 1, profile: { kind: 'sinusoid', base: 1.5, amp: 0.4, period: 100 } },
        stations: shiftNet(LONG).stations,
      },
    },
    {
      what: 'правило «ЕСЛИ … ТО …»', says: 'ЕСЛИ … ТО',
      net: { ...shiftNet(LONG), rules: [{ id: 'R', watch: { kind: 'queue', station: 'S1' }, above: 5, below: 2 }] },
    },
    { what: 'терпение', says: 'терпение', net: { ...shiftNet(LONG), source: { lambda: 1.5, cv: 1, patienceMean: 6 } } },
  ];

  for (const s of scenes) {
    it(`${s.what} → числа НЕТ, и причина названа`, () => {
      const card = staffingReferences(s.net)[0]!;
      expect(card.applicable).toBe(false);
      expect(card.lines).toEqual([]);
      expect(card.reason ?? '').toContain(s.says);
    });
  }

  /**
   * 🔴 НАЙДЕНО МУТАЦИЕЙ (M16b выжила): сцены «пул + станция СО СВОИМИ приборами
   * и сменами» не было ни одной, поэтому конъюнкт «в сети есть пул» в
   * `psaNetRefusal` можно было снять безнаказанно. А снимать его нельзя: λ такой
   * станции приходит через сеть, где узкое место — общие люди, и стационарная
   * M/M/c ступени этого не видит вовсе. Шестой раз за фазу — вырожденная сцена.
   */
  it('пул в сети + станция со своими приборами и сменами → отказ (дыра из мутации)', () => {
    const net: SandboxNet = {
      source: { lambda: 1.2, cv: 1 },
      stations: [
        { id: 'P1', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'S1', prob: 1 }] },
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 3, staffing: LONG, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      resources: [{ id: 'R1', skills: { P1: 1 } }],
    };
    const card = staffingReferences(net).find((c) => c.id === 'psa:S1')!;
    expect(card.applicable).toBe(false);
    expect(card.lines).toEqual([]);
    expect(card.reason ?? '').toContain('общем пуле людей');
    /*
     * ⚠ И это НЕ дубликат отказа оверлея: здесь пул не разделяемый (у человека
     * один навык), поэтому оверлей числа как раз даёт. Отказ PSA стоит на своей
     * причине — мощность и поток зависят от того, кто в смене.
     */
    expect(analyticOverlay(net).unavailable).toBeUndefined();
  });

  it('положительный контроль: та же станция без этих осложнений — ЧИСЛА', () => {
    const card = staffingReferences(shiftNet(LONG))[0]!;
    expect(card.applicable).toBe(true);
    expect(card.lines.length).toBeGreaterThan(4);
    expect(card.reason).toBeUndefined();
  });

  /**
   * 🔴 Обе ветки ниже найдены МУТАЦИЯМИ (M44/M47 выжили): их не проходила ни
   * одна сцена. За ними стоит не «шапка», а класс дефекта из Б3/Б6 — исключение
   * из рендера панели (белый экран поверх честного замера).
   */
  it('барьер + смены: карточка отказывает СВОЕЙ причиной и НЕ бросает', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1, route: 'F' },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, staffing: LONG, out: [{ to: 'J', prob: 1 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'J', prob: 1 }] },
      ],
      forks: [{ id: 'F', branches: ['S1', 'S2'] }],
      joins: [{ id: 'J', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    // сама λ на этой сети не считается вовсе — это и роняло рендер в Б6
    expect(() => analyticReferences(net)).not.toThrow();
    const card = staffingReferences(net)[0]!;
    expect(card.applicable).toBe(false);
    expect(card.headline).toBe(HEADLINE_NONE);
    expect(card.reason ?? '').toContain('барьер');   // причина СВОЯ, а не «уравнения не составляются»
  });

  it('сеть на полпути правки (петля без выхода): строка, а не исключение', () => {
    const net = shiftNet(LONG, 1.5, { out: [{ to: 'S1', prob: 1 }] });
    expect(() => staffingReferences(net)).not.toThrow();
    const card = staffingReferences(net)[0]!;
    expect(card.applicable).toBe(false);
    expect(card.headline).toBe(HEADLINE_NONE);
    expect(card.reason ?? '').toContain('уравнения потока не составляются');
  });

  it('эталон Erlang A может ОТКАЗАТЬСЯ считать — и это строка, а не NaN', () => {
    // терпение 1e7 → θ=1e-7: ряд не сходится за 100 000 состояний (это уже Erlang C)
    const card = patienceReference(patienceNet(1.2, 1e7))!;
    expect(card.applicable).toBe(false);
    expect(card.headline).toBe(HEADLINE_NONE);
    expect(card.lines).toEqual([]);
    expect(card.reason ?? '').toContain('эталон отказался считать');
    expect(card.reason ?? '').toContain('ряд не сошёлся');
  });

  it('PSA названа ПРИБЛИЖЕНИЕМ, а Erlang A — точным: разные слова в шапке', () => {
    const psa = staffingReferences(shiftNet(LONG))[0]!;
    // Б-72: «точное» — только когда форма при cv = 1 и есть экспонента (gamma); без формы шапка называет другую форму
    const pn = patienceNet(1.2, 5, { shape: 'gamma' });
    const ea = patienceReference({ ...pn, source: { ...pn.source, shape: 'gamma' } })!;
    expect(psa.headline).toBe(HEADLINE_APPROX);
    expect(psa.headline).toContain('ПРИБЛИЖЕНИЕ');
    expect(psa.headline).toContain('11.4%');
    expect(ea.headline).toBe(HEADLINE_EXACT);
    expect(ea.headline).toContain('ТОЧНОЕ');
    expect(psa.headline).not.toBe(ea.headline);
    // а там, где чисел нет, шапка не имеет права обещать значение
    expect(staffingReferences(shiftNet(NIGHT))[0]!.headline).toBe(HEADLINE_NONE);
    expect(patienceReference(patienceNet(1.2, 5, { inputCap: 2 }))!.headline).toBe(HEADLINE_NONE);
  });
});

/* ── валидация входа, которой у psaSchedule не было ── */

describe('Ф50-Б7 psaScheduleChecked проверяет вход (у соседей проверка есть, у неё не было)', () => {
  /**
   * ⚠ Замок обязан проверять ПРИЧИНУ, а не только флаг: почти на каждом
   * испорченном расписании `psaSchedule` и без проверки вернула бы
   * `applicable: false` — но со словами «на ступени не хватает мощности».
   * То есть человек чинил бы штат вместо опечатки в расписании, а замок на
   * голом флаге этого не отличал бы вовсе (проверено мутацией).
   */
  const bad: Array<{ what: string; s: StaffingSchedule; lambda?: number; mu?: number; says: string }> = [
    { what: 'пустой список ступеней', s: { period: 24, steps: [] }, says: 'нет ни одной ступени' },
    {
      what: 'ступени не растут', says: 'должен строго расти',
      s: { period: 24, steps: [{ until: 18, servers: 3 }, { until: 8, servers: 1 }] },
    },
    { what: 'отрицательные приборы', s: { period: 24, steps: [{ until: 24, servers: -2 }] }, says: 'нужно целое ≥ 0' },
    { what: 'дробные приборы', s: { period: 24, steps: [{ until: 24, servers: 1.5 }] }, says: 'нужно целое ≥ 0' },
    { what: 'период короче ступеней', s: { period: 5, steps: [{ until: 24, servers: 2 }] }, says: 'период' },
    { what: 'λ ≤ 0', s: LONG, lambda: 0, says: 'λ на станции' },
    { what: 'μ ≤ 0 (τ = ∞)', s: LONG, mu: 0, says: 'μ станции' },
    { what: 'λ = NaN', s: LONG, lambda: NaN, says: 'λ на станции' },
  ];
  for (const b of bad) {
    it(`${b.what} → отказ ПРО ВХОД, а не «мощности не хватает»`, () => {
      const r = psaScheduleChecked(b.s, b.lambda ?? 1.5, b.mu ?? 1);
      expect(r.applicable).toBe(false);
      expect(r.reason ?? '').toContain(b.says);
      // причина именно про ввод: слово про мощность здесь было бы ложным следом
      expect(r.reason ?? '').not.toContain('мощности не хватает');
      expect(Number.isNaN(r.Lq)).toBe(true);
      expect(scheduleInputProblem(b.s, b.lambda ?? 1.5, b.mu ?? 1)).not.toBeNull();
    });
  }

  it('положительный контроль: годный вход считается (иначе проверка запрещает всё)', () => {
    expect(scheduleInputProblem(LONG, 1.5, 1)).toBeNull();
    expect(psaScheduleChecked(LONG, 1.5, 1).applicable).toBe(true);
  });
});

/* ════════ 3. ПЕРЕРАБОТКА ≠ ПЕРЕГРУЗКА ════════ */

describe('Ф50-Б7 законная ρ>1 при сменах названа СВОИМ словом', () => {
  it('одно и то же число 1.05 читается по-разному: со сменами и без', () => {
    const withShifts = rhoVerdict(1.05, { scheduled: true });
    const without = rhoVerdict(1.05, {});
    expect(withShifts.kind).toBe('overtime');
    expect(withShifts.text).toBe('1.05 ⏱ переработка');
    expect(withShifts.tone).toBe('warn');
    expect(without.kind).toBe('saturated');
    expect(without.text).toBe('1.05 🔴 перегрузка');
    expect(without.tone).toBe('crit');
    // разные СЛОВА и разный ТОН при одном числе — в этом весь долг
    expect(withShifts.text).not.toBe(without.text);
    expect(withShifts.tone).not.toBe(without.tone);
    expect(withShifts.title).toContain('ПЛАН смен');
    expect(without.title).toContain('НЕ переработка');
  });

  it('граница ровно на 1: при сменах 1.00 — ещё не переработка', () => {
    const one = rhoVerdict(1, { scheduled: true });
    expect(one.kind).toBe('saturated');
    expect(one.text).toContain('перегрузка');
    expect(one.title).toContain('под завязку');   // но объяснение ДРУГОЕ, чем без смен
    expect(rhoVerdict(1.0001, { scheduled: true }).kind).toBe('overtime');
  });

  it('порог насыщения заперт числом с обеих сторон', () => {
    expect(RHO_SATURATED).toBe(0.98);
    expect(rhoVerdict(RHO_SATURATED - 0.001, {}).kind).toBe('load');
    expect(rhoVerdict(RHO_SATURATED, {}).kind).toBe('saturated');
    expect(rhoVerdict(0.97, {}).text).toBe('0.97');            // без слова — просто число
    expect(rhoVerdict(0.99, {}).text).toContain('перегрузка');
  });

  it('«нет данных» не имеет права быть зелёным (rhoColor(NaN) отдавал good)', () => {
    const nd = rhoVerdict(NaN, {});
    expect(nd.kind).toBe('no-data');
    expect(nd.text).toBe('—');
    expect(nd.tone).toBe('none');
    expect(rhoVerdict(Number.POSITIVE_INFINITY, { scheduled: true }).kind).toBe('no-data');
  });

  it('общий пул: ρ станции НЕ СУЩЕСТВУЕТ — прочерк с подписью, и он сильнее смен', () => {
    const v = rhoVerdict(1.4, { scheduled: true, sharedPool: true });
    expect(v.kind).toBe('shared-pool');
    expect(v.text).toBe('— общий пул');
    expect(v.tone).toBe('none');
  });

  it('ступени тона различимы по КАЖДОЙ границе (сцена не вырождена)', () => {
    expect(rhoVerdict(0.5, {}).tone).toBe('good');
    expect(rhoVerdict(0.6, {}).tone).toBe('caution');
    expect(rhoVerdict(0.8, {}).tone).toBe('warn');
    expect(rhoVerdict(0.9, {}).tone).toBe('crit');
    expect(new Set([0.5, 0.7, 0.85, 0.95].map((x) => rhoVerdict(x, {}).tone)).size).toBe(4);
  });
});

/* ── пред-прогонное предупреждение: у станции со сменами загрузок ДВЕ ── */

describe('Ф50-Б7 предупреждение о загрузке называет ОБЕ загрузки станции со сменами', () => {
  it('смена не покрывает поток: раньше валидатор молчал (ρ по штату 0.50)', () => {
    const net = shiftNet(NIGHT);              // ∫c dt/24 = 1.5, λ·τ = 1.5 → ρ_ср = 1.00
    const warn = validateSandbox(net).filter((i) => i.severity === 'warn');
    expect(warn).toHaveLength(1);
    expect(warn[0]!.where).toBe('S1');
    expect(warn[0]!.text).toContain('по СРЕДНЕЙ мощности смен ρ=1.00');
    expect(warn[0]!.text).toContain('в смене в среднем 1.50 приборов, а не 3 по штату');
    expect(warn[0]!.text).toContain('При ПОЛНОЙ смене ρ=0.50');
    // положительный контроль: та же станция БЕЗ расписания молчит законно
    expect(validateSandbox(shiftNet(undefined)).filter((i) => i.severity === 'warn')).toEqual([]);
  });

  it('запас по средней мощности есть → молчит (иначе предупреждение ничего не значит)', () => {
    expect(stationLoadWarning(shiftNet(LONG), shiftNet(LONG).stations[0]!, 1.5)).toBeNull();
  });

  it('штат УЖЕ средней смены: предупреждение о полной смене называет и среднюю', () => {
    // штат 1, а в смене по расписанию 3 — ρ по штату 0.96, по средней мощности 0.32
    const net = shiftNet({ period: 100, steps: [{ until: 100, servers: 3 }] }, 0.96, { servers: 1 });
    const text = stationLoadWarning(net, net.stations[0]!, 0.96)!;
    expect(text).toContain('при ПОЛНОЙ смене');
    expect(text).toContain('по средней мощности смен ρ=0.32');
  });

  it('обратная совместимость: станция без смен — прежний текст', () => {
    const net = shiftNet(undefined, 2.91);    // ρ = 2.91/3 = 0.97
    const warn = validateSandbox(net).filter((i) => i.severity === 'warn');
    expect(warn[0]!.text).toContain('аналитическая ρ=0.97 ≥ 0.95');
  });
});

/**
 * 🔴 АНДОН, оставленный агентом вытеснения (долг B): МИНА НА БУДУЩЕЕ.
 *
 * `estimateEventCount` — гейт против фриза вкладки: он оценивает, сколько
 * событий породит прогон, и не пускает заведомо неподъёмную сеть. Про
 * ВЫТЕСНЕНИЕ он не знает, а оно даёт **≈0.34 лишнего события на заявку**
 * (прерывание + возобновление + версионированное событие конца).
 *
 * Сегодня это безопасно ровно по одной причине: у `SandboxNet` поля
 * `preemption` НЕТ, значит из конструктора вытеснение не включить. Как только
 * его выведут в интерфейс, бюджет обязан получить своё слагаемое — иначе
 * повторится Ф29, где такое занижение стоило **×13.3** и грозило заморозкой
 * вкладки.
 *
 * Этот замок — не проверка поведения, а СТОП-КРАН: он падает в тот момент,
 * когда поле появится, и заставляет разобраться с бюджетом ОСОЗНАННО, а не
 * обнаружить фриз у владельца на экране.
 */
describe('андон: вытеснение и бюджет событий', () => {
  it('пока `preemption` не выведен в конструктор — бюджет трогать не нужно', () => {
    const net = defaultSandboxNet();
    const st = net.stations[0]! as unknown as Record<string, unknown>;
    expect(
      'preemption' in st,
      'Поле preemption появилось в SandboxStation. ОСТАНОВИСЬ: добавь слагаемое '
      + 'за прерывания в estimateEventCount (≈0.34 события на заявку) и только '
      + 'потом снимай этот замок. В Ф29 занижение бюджета стоило ×13.3.',
    ).toBe(false);

    // и в движок из конструктора вытеснение сейчас не уезжает
    const cfg = toNetworkCfg(net).nodes.find((n) => n.kind === 'station') as unknown as Record<string, unknown>;
    expect('preemption' in cfg).toBe(false);
  });
});

/**
 * 🔴 АУДИТ 4 (ось «живой экран»): ПОДПИСЬ СПОРИЛА С ЧИСЛОМ НА ТОМ ЖЕ ЭКРАНЕ.
 *
 * Текст «Кингман … поэтому он ЗАНИЖАЕТ загрузку и очередь» был СТАТИЧЕСКИМ, а
 * рядом в колонке «Wq≈King» стояло ∞ — максимальное ЗАВЫШЕНИЕ: у той станции
 * штат был 1 при средней смене 2.50. Одна подпись на оба случая — враньё в
 * половине сцен.
 *
 * Замок парный по построению: одна сцена с завышением, вторая с занижением.
 * Односторонний не отличал бы «направление выводится» от «подпись угадала».
 */
describe('аудит 4: направление ошибки Кингмана выводится из СЕТИ', () => {
  const withStaffing = (staff: number, steps: Array<{ until: number; servers: number }>): SandboxNet => {
    const net = defaultSandboxNet();
    net.source.lambda = 1.5;
    const st = net.stations[0]!;
    st.servers = staff;
    st.serviceMean = 1;
    st.staffing = { period: 100, steps };
    return net;
  };

  it('штат БОЛЬШЕ средней смены — Кингман занижает; МЕНЬШЕ — завышает', () => {
    // средняя мощность = (50·3 + 50·2)/100 = 2.5
    const шаги = [{ until: 50, servers: 3 }, { until: 100, servers: 2 }];

    const штат3 = staffingReferences(withStaffing(3, шаги))[0]!;
    expect(штат3.note).toContain('ЗАНИЖАЕТ');
    expect(штат3.note).not.toContain('ЗАВЫШАЕТ загрузку');
    expect(штат3.note, 'числа обязаны быть из СВОЕЙ сети').toContain('2.50');

    const штат1 = staffingReferences(withStaffing(1, шаги))[0]!;
    expect(штат1.note).toContain('ЗАВЫШАЕТ');
    expect(штат1.note).not.toContain('ЗАНИЖАЕТ');
  });

  it('числа ЧУЖОГО замера помечены как чужие, а не выданы за свойство сети', () => {
    const карточка = staffingReferences(withStaffing(3, [{ until: 50, servers: 3 }, { until: 100, servers: 2 }]))[0]!;
    // число осталось (правило проекта «аппроксимацию пинить ЧИСЛОМ»), но сказано, чьё оно
    expect(карточка.note).toContain('11.4%');
    expect(карточка.note).toContain('НА ЭТАЛОННОЙ СЦЕНЕ ПРОЕКТА');
    // и вшитого замера ЧУЖОЙ сцены рядом с живыми числами больше нет
    expect(карточка.note).not.toContain('мимо в 51 раз');
    expect(карточка.note).not.toContain('0.84 / 5.13');
  });

  it('округление «усреднённой» мощности названо, а совпадение с максимумом — помечено', () => {
    const карточка = staffingReferences(withStaffing(3, [{ until: 50, servers: 3 }, { until: 100, servers: 2 }]))[0]!;
    const строка = карточка.lines.find((l) => l.label.includes('усреднение мощности'))!;
    expect(строка.label).toContain('округлено вверх');
    // ceil(2.5) = 3 — это ровно лучшая ступень, и контраст был бы льстивым молча
    expect(строка.label).toContain('МАКСИМУМ расписания');
  });
});
