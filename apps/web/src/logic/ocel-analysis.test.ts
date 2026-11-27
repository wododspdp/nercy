/** Сквозной разбор OCEL (экзамен, раунд 1): каждый механизм — против ручного подсчёта на синтетике. */
import { describe, it, expect, afterAll } from 'vitest';
import { mulberry32 } from '@ops/core';
import type { Ocel, OcelEvent } from './ocel.js';
import {
  percentile, indexLog, mainObjectType, activitiesPerType, mainRoute, transitions, objectTypeLinks, interarrivals,
  waitsBefore, calendar, resourceTypes, bottlenecks, anomalies as rawAnomalies, detectorOf, stepsOf, matchNorm, logMetricsOf, replay, sampleLog, people, distribution, cutoffOf,
  entryType, stableLinkKeys, subsampleSeries, loops, stableLoopOut, stabilitySeries, beforeLog, REPLAY_NOTE, LITTLE_NOTE,
  workingClock, distributionCal, partialCalendar, longLived, preferWorkingTime, nonCaseTypes, quantiles99,
} from './ocel-analysis.js';
import { examOutput } from './ocel-exam.js';
import type { OcelImportReport } from './ocel.js';
import type { Fit } from './log-map.js';
import { CANDIDATE_LABEL, COMMON_CAUSE_NOTE, type LaggedLink, type LoopCandidate } from './log-loops.js';

/**
 * Замок сверки с нормой (rationale §6): каждая находка несёт СВОЙ детектор — по нему выбираются категории правил.
 * Все аномалии этого файла проходят через проверку «подпись → детектор»; в конце — все 10 детекторов встречены.
 */
const DETECTOR_BY_LABEL: Array<[RegExp, string]> = [
  [/^повтор «/, 'repeat'], [/^пропущен «/, 'skip'], [/^щупальце: «/, 'tentacle'], [/^долгое ожидание перед «/, 'wait'],
  [/^порядок нарушен: «/, 'order'], [/^шаг после закрытия «/, 'after-close'], [/^не дошёл до «/, 'unfinished'],
  [/^у «[^»]+» несколько «/, 'multiplicity'], [/^нет связанного «/, 'no-link'], [/^один исполнитель на «/, 'sod'],
];
const seenDetectors = new Set<string>();
const anomalies: typeof rawAnomalies = (...args) => {
  const out = rawAnomalies(...args);
  for (const a of out) {
    const want = DETECTOR_BY_LABEL.filter(([re]) => re.test(a.label)).map(([, d]) => d);
    expect(want, a.label).toHaveLength(1);
    expect(detectorOf(a), a.label).toBe(want[0]);
    // ревью норм: шаги находки — явным полем; сверка с подписью для КАЖДОГО детектора
    const q = [...a.label.matchAll(/«([^»]+)»/g)].map((x) => x[1]!);
    const st = stepsOf(a);
    const d = want[0]!;
    if (d === 'multiplicity' || d === 'no-link') expect(st, a.label).toEqual([]);
    else if (d === 'order' || d === 'sod') expect(st, a.label).toEqual([q[0], q[1]]);
    else expect(st, a.label).toEqual([q[0]]);
    seenDetectors.add(want[0]!);
  }
  return out;
};
afterAll(() => {
  expect([...seenDetectors].sort()).toEqual(DETECTOR_BY_LABEL.map(([, d]) => d).sort());
});

const T0 = Date.UTC(2026, 0, 5, 8); // понедельник 08:00
const at = (h: number): string => new Date(T0 + h * 3600e3).toISOString();

/**
 * Заказы o1..oN идут «принять → проверить → отгрузить», у каждого свой кладовщик-объект (k1/k2)
 * на «проверить» и «отгрузить»; счёт на заказ один (у o3 — два). o2 — «проверить» дважды; o4 — без «проверить».
 */
function fixture(n = 30): Ocel {
  const objects: Ocel['objects'] = [
    { id: 'k1', type: 'кладовщик', attributes: [], relationships: [] },
    { id: 'k2', type: 'кладовщик', attributes: [], relationships: [] },
  ];
  const events: OcelEvent[] = [];
  let e = 0;
  const ev = (type: string, h: number, ids: string[], res?: string): void => {
    events.push({ id: `e${String(++e).padStart(4, '0')}`, type, time: at(h), attributes: res === undefined ? [] : [{ name: 'resource', value: res }], relationships: ids.map((objectId) => ({ objectId, qualifier: '' })) });
  };
  for (let i = 1; i <= n; i++) {
    const o = `o${i}`;
    const k = i % 2 === 0 ? 'k2' : 'k1';
    const inv = `i${i}`;
    objects.push({ id: o, type: 'заказ', attributes: [], relationships: [{ objectId: inv, qualifier: 'счёт' }] });
    objects.push({ id: inv, type: 'счёт', attributes: [], relationships: [] });
    const s = (i - 1) * 5; // поступление каждые 5 ч
    ev('принять', s, [o]); // раунд 5: исполнитель — на шагах ПОСЛЕ открытия случая (R2)
    if (i !== 4) ev('проверить', s + 1 + (i === 7 ? 40 : (i % 3)), [o, k]);
    if (i === 2) ev('проверить', s + 3.5, [o, k]);
    ev('отгрузить', s + 4 + (i === 7 ? 40 : 0), [o, k, inv]);
  }
  objects.push({ id: 'i3b', type: 'счёт', attributes: [], relationships: [] });
  objects.find((o) => o.id === 'o3')!.relationships.push({ objectId: 'i3b', qualifier: 'счёт' });
  return {
    objectTypes: [{ name: 'заказ', attributes: [] }, { name: 'счёт', attributes: [] }, { name: 'кладовщик', attributes: [] }],
    eventTypes: [{ name: 'принять', attributes: [] }, { name: 'проверить', attributes: [] }, { name: 'отгрузить', attributes: [] }],
    objects, events,
  };
}

describe('сквозной разбор OCEL', () => {
  it('перцентиль — как numpy linear', () => {
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(percentile([10, 0, 5], 0.9)).toBeCloseTo(9);
    expect(percentile([7], 0.9)).toBe(7);
  });

  it('главный тип — самый широкий жизненный цикл; активности, маршрут, переходы, связи типов', () => {
    const ix = indexLog(fixture());
    expect(mainObjectType(ix)).toBe('заказ'); // у кладовщика 2 активности из 3
    expect(activitiesPerType(ix).get('счёт')).toEqual(['отгрузить']);
    expect(mainRoute(ix, 'заказ')).toEqual(['принять', 'проверить', 'отгрузить']);
    expect(transitions(ix, 'заказ')).toEqual([['принять', 'отгрузить'], ['принять', 'проверить'], ['проверить', 'отгрузить'], ['проверить', 'проверить']]);
    expect(objectTypeLinks(ix).map((l) => `${l.a}|${l.b}`)).toEqual(['заказ|кладовщик', 'заказ|счёт', 'кладовщик|счёт']);
  });

  it('раунд 5: при равной ширине главный тип — по числу событий, затем по имени', () => {
    const m = mk('б-тип', { b1: [['X', 0], ['Y', 1]], b2: [['X', 2], ['Y', 3]] });
    m.objectTypes.push({ name: 'а-тип', attributes: [] });
    m.objects.push({ id: 'a1', type: 'а-тип', attributes: [], relationships: [] });
    m.events.push({ id: 'a-x', type: 'X', time: at(5), attributes: [], relationships: [{ objectId: 'a1', qualifier: '' }] });
    m.events.push({ id: 'a-y', type: 'Y', time: at(6), attributes: [], relationships: [{ objectId: 'a1', qualifier: '' }] });
    expect(mainObjectType(indexLog(m))).toBe('б-тип'); // 4 события против 2
    m.events.push({ id: 'a-x2', type: 'X', time: at(7), attributes: [], relationships: [{ objectId: 'a1', qualifier: '' }] }, { id: 'a-y2', type: 'Y', time: at(8), attributes: [], relationships: [{ objectId: 'a1', qualifier: '' }] });
    expect(mainObjectType(indexLog(m))).toBe('а-тип'); // 4 против 4 — по имени
  });

  it('поступления, ожидания, окно подбора, календарь', () => {
    const ix = indexLog(fixture());
    expect(interarrivals(ix, 'заказ')).toEqual(new Array(29).fill(5));
    const w = waitsBefore(ix, 'заказ');
    expect(w.get('отгрузить')!.find((x) => x.id === 'o4')!.h).toBe(4); // o4 без проверки: с «принять»
    expect(w.get('проверить')!.filter((x) => x.id === 'o2').map((x) => x.h)).toEqual([3, 0.5]);
    // граница — первое + 0.7 × окно; ожидания после неё не считаются
    const cut = cutoffOf(ix, 0.7);
    expect(cut).toBe(ix.t0 + 0.7 * (ix.t1 - ix.t0));
    const before = [...waitsBefore(ix, 'заказ', cut).values()].flat().length;
    expect(before).toBeLessThan([...w.values()].flat().length);
    expect(before).toBeGreaterThan(0);
    const cal = calendar(ix);
    expect(cal.working_weekdays).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].filter((d) => cal.working_weekdays.includes(d)));
    expect(cal.working_weekdays[0]).toBe('Mon');
  });

  it('распределение: константа узнаётся, квантили p1…p99 есть всегда, мало точек — только квантили', () => {
    const d = distribution(new Array(30).fill(5));
    expect(d.family).toBe('deterministic');
    expect(Object.keys((d.params as { quantiles_h: object }).quantiles_h)).toHaveLength(99);
    expect(distribution([1, 2, 3]).family).toBe('empirical');
  });

  it('тип-ресурс: кладовщики (много разных заказов на объект), счёт — не ресурс', () => {
    expect(resourceTypes(indexLog(fixture()), 'заказ')).toEqual(['кладовщик']);
  });

  it('узкое место — по доле суммарного ожидания главного типа; загрузки в сумме 1', () => {
    const b = bottlenecks(indexLog(fixture()), 'заказ');
    // руками по параметрам фикстуры: «проверить» ждёт 1 + i mod 3 (+40 у o7, +0.5 второй раз у o2),
    // «отгрузить» — от последнего шага до s + 4 (+40 у o7)
    let chk = 0; let shp = 0;
    for (let i = 1; i <= 30; i++) {
      if (i === 4) { shp += 4; continue; }
      const c = 1 + (i === 7 ? 40 : i % 3);
      chk += c;
      if (i === 2) { chk += 0.5; shp += 4 - 3.5; } else shp += 4 + (i === 7 ? 40 : 0) - c;
    }
    expect(b.map((x) => x.activity)).toEqual(['проверить', 'отгрузить']);
    expect(b[0]!.load).toBeCloseTo(chk / (chk + shp), 12);
    expect(b.reduce((a, x) => a + x.load, 0)).toBeCloseTo(1);
  });

  it('аномалии по id: повтор, пропуск при продолжении, кратность связи, долгое ожидание', () => {
    const an = anomalies(indexLog(fixture()));
    const ids = (label: string, type = 'заказ') => an.find((a) => a.label === label && a.object_type === type)?.object_ids;
    expect(ids('повтор «проверить»')).toEqual(['o2']);
    expect(ids('пропущен «проверить», процесс пошёл дальше')).toEqual(['o4']);
    expect(ids('у «заказ» несколько «счёт» при норме один')).toEqual(['o3']);
    expect(ids('долгое ожидание перед «проверить» (> Q3 + 1.5·IQR)')).toEqual(['o7']);
    // ревью норм: у кратности в «…» — ТИПЫ объектов, шагов у находки нет; правило на «шаг» с именем типа — мимо
    const mult = an.find((a) => a.label === 'у «заказ» несколько «счёт» при норме один')!;
    expect(stepsOf(mult)).toEqual([]);
    const lim = (where: Array<{ kind: 'node' | 'case-kind'; id: string }>) => ({ id: 'L', text: 'один счёт', formal: true, hardness: 'internal' as const, sources: [{ kind: 'document' as const }], where, precedence: 1, subject: 'счётов на заказ', requirement: { kind: 'value' as const, value: 1 }, category: 'limit' as const, written: true, enforced: 'unknown' as const });
    expect(matchNorm(mult, 'multiplicity', [lim([{ kind: 'node', id: 'счёт' }])])).toBeUndefined();
    expect(matchNorm(mult, 'multiplicity', [lim([{ kind: 'case-kind', id: 'заказ' }])])?.id).toBe('L');
    expect(stepsOf(an.find((a) => a.label === 'долгое ожидание перед «проверить» (> Q3 + 1.5·IQR)')!)).toEqual(['проверить']);
    for (const a of an) expect(a.count).toBe(a.object_ids.length);
  });

  it('обратный прогон: тот же seed — тот же ответ, пропускная способность = как в логе, метрики близки к логу', () => {
    const ix = indexLog(fixture());
    expect(replay(ix, 'заказ', 3)).toEqual(replay(ix, 'заказ', 3));
    const log = logMetricsOf(ix, 'заказ');
    const r = replay(ix, 'заказ', 3);
    expect(r.throughput_per_week).toBeCloseTo(log.throughput_per_week);
    expect(r.cycle_time_h.p50).toBeGreaterThan(0);
  });

  it('подлог 80 %: доля объектов главного типа, события только их, чужие ссылки сняты', () => {
    const m = fixture(50);
    const s = sampleLog(m, 'заказ', 0.8, 1);
    const orders = s.objects.filter((o) => o.type === 'заказ');
    expect(orders).toHaveLength(40);
    const keep = new Set(orders.map((o) => o.id));
    for (const e of s.events) expect(e.relationships.some((r) => keep.has(r.objectId))).toBe(true);
    expect(sampleLog(m, 'заказ', 0.8, 1)).toEqual(s);
    expect(sampleLog(m, 'заказ', 0.8, 2)).not.toEqual(s);
  });

  it('люди: без атрибута resource — объекты типов-ресурсов, счётчики точные; с атрибутом — по нему, служебные в матрице остаются', () => {
    const ix = indexLog(fixture());
    expect(people(ix, 'заказ').resources).toEqual([]); // раунд 8: без подтверждённого списка объектов-исполнителей нет
    const p = people(ix, 'заказ', [], ['кладовщик']);
    expect(p.resources).toEqual(['k1', 'k2']);
    const cell = (r: string, a: string) => p.matrix.find((c) => c.resource === r && c.activity === a)?.count;
    expect(cell('k1', 'принять')).toBeUndefined(); // кладовщик не открывает заказ
    expect(cell('k1', 'проверить')).toBe(15);
    expect(cell('k2', 'проверить')).toBe(15); // o4 (k2) без проверки, o2 (k2) — дважды
    expect(p.service_accounts).toEqual([]);
    const m = fixture();
    for (const e of m.events) e.attributes = [{ name: 'resource', value: e.type === 'принять' ? 'robot-intake' : 'Анна' }];
    const q = people(indexLog(m), 'заказ');
    expect(q.resources).toEqual(['robot-intake', 'Анна']);
    expect(q.matrix.find((c) => c.resource === 'robot-intake')!.count).toBe(30);
    expect(q.service_accounts).toEqual([]); // раунд 5: служебные — только по явному списку
    expect(people(indexLog(m), 'заказ', ['robot-intake', 'нет-такого']).service_accounts).toEqual(['robot-intake']);
  });

  it('раунд 2: связи типов — только пары РАЗНЫХ типов, даже если объекты одного типа связаны между собой', () => {
    const m = fixture();
    m.objects.find((o) => o.id === 'o1')!.relationships.push({ objectId: 'o2', qualifier: 'связан' });
    m.events[0]!.relationships.push({ objectId: 'o5', qualifier: '' });
    expect(objectTypeLinks(indexLog(m)).map((l) => `${l.a}|${l.b}`)).toEqual(['заказ|кладовщик', 'заказ|счёт', 'кладовщик|счёт']);
  });

  it('раунд 2: входящий поток — тип, который появляется раньше связанного объекта главного типа', () => {
    const m = fixture();
    expect(entryType(indexLog(m), 'заказ')).toBe('заказ'); // заказ и кладовщик приходят одним событием — ничья в пользу главного
    // у каждого заказа — заявка, созданная за 2 ч до «принять»
    m.objectTypes.push({ name: 'заявка', attributes: [] });
    m.eventTypes.push({ name: 'создать заявку', attributes: [] });
    for (const o of m.objects.filter((x) => x.type === 'заказ')) {
      m.objects.push({ id: `z-${o.id}`, type: 'заявка', attributes: [], relationships: [{ objectId: o.id, qualifier: 'для' }] });
      const acc = m.events.find((e) => e.type === 'принять' && e.relationships.some((r) => r.objectId === o.id))!;
      m.events.push({ id: `z${o.id}`, type: 'создать заявку', time: new Date(Date.parse(acc.time) - 2 * 3600e3).toISOString(), attributes: [], relationships: [{ objectId: `z-${o.id}`, qualifier: '' }] });
    }
    expect(entryType(indexLog(m), 'заказ')).toBe('заявка');
  });

  it('раунд 2: тип-ресурс переиспользуется во времени — короткоживущий носитель с многими соседями ресурсом не считается', () => {
    const m = fixture();
    // «рейс» на каждые 5 заказов: много разных соседей и событий, но живёт одну пятую окна
    m.objectTypes.push({ name: 'рейс', attributes: [] });
    for (let r = 0; r < 6; r++) m.objects.push({ id: `r${r}`, type: 'рейс', attributes: [], relationships: [] });
    for (const e of m.events) { const o = e.relationships.find((x) => x.objectId.startsWith('o'))!; const i = Number(o.objectId.slice(1)) - 1; e.relationships.push({ objectId: `r${Math.floor(i / 5)}`, qualifier: '' }); }
    const ix = indexLog(m);
    expect(resourceTypes(ix, 'заказ')).toEqual(['кладовщик']);
  });

  it('раунд 2: щупальце — шаг вне главного маршрута типа, по id', () => {
    const m = fixture();
    m.eventTypes.push({ name: 'перевзвесить', attributes: [] });
    for (const id of ['o5', 'o9']) m.events.push({ id: `x-${id}`, type: 'перевзвесить', time: at(Number(id.slice(1)) * 5 - 2.5), attributes: [], relationships: [{ objectId: id, qualifier: '' }] });
    const an = anomalies(indexLog(m));
    expect(an.find((a) => a.label === 'щупальце: «перевзвесить» вне главного маршрута' && a.object_type === 'заказ')?.object_ids).toEqual(['o5', 'o9']);
  });

  it('раунд 2: подлог 80 % сохраняет события без объектов главного типа', () => {
    const m = fixture(50);
    m.events.push({ id: 'solo', type: 'принять', time: at(1), attributes: [], relationships: [{ objectId: 'k1', qualifier: '' }] });
    expect(sampleLog(m, 'заказ', 0.8, 1).events.some((e) => e.id === 'solo')).toBe(true);
  });

});

/** Мини-лог: объект → [активность, час]; каждый объект — своего типа `type`. */
function mk(type: string, lives: Record<string, Array<[string, number]>>, extra: Partial<Ocel> = {}): Ocel {
  const acts = new Set<string>();
  const events: OcelEvent[] = [];
  let k = 0;
  for (const [id, steps] of Object.entries(lives)) for (const [a, h] of steps) {
    acts.add(a);
    events.push({ id: `m${String(++k).padStart(5, '0')}`, type: a, time: at(h), attributes: [], relationships: [{ objectId: id, qualifier: '' }] });
  }
  return {
    objectTypes: [{ name: type, attributes: [] }, ...(extra.objectTypes ?? [])],
    eventTypes: [...[...acts].map((name): Ocel['eventTypes'][number] => ({ name, attributes: [] })), ...(extra.eventTypes ?? [])],
    objects: [...Object.keys(lives).map((id): Ocel['objects'][number] => ({ id, type, attributes: [], relationships: [] })), ...(extra.objects ?? [])],
    events: events.concat(extra.events ?? []),
  };
}

describe('замки по выжившим мутациям (mut-ocel-exam)', () => {
  it('равное время — порядок по id события, не по порядку в файле', () => {
    const m = mk('заказ', { a: [['Б', 0], ['А', 0]] });
    // в файле «Б» раньше «А», но id «Б» больше (m00001 < m00002 — переставим id)
    m.events[0]!.id = 'z2'; m.events[1]!.id = 'z1';
    expect(transitions(indexLog(m), 'заказ')).toEqual([['А', 'Б']]);
  });

  it('главный маршрут — самый частый НЕПУСТОЙ вариант, даже если объектов без событий больше', () => {
    const m = fixture();
    for (let i = 0; i < 40; i++) m.objects.push({ id: `пустой${i}`, type: 'счёт', attributes: [], relationships: [] });
    expect(mainRoute(indexLog(m), 'счёт')).toEqual(['отгрузить']);
  });

  it('распределение: все кандидаты отвергнуты KS — «empirical», а не лучший из плохих', () => {
    const xs = [...new Array(200).fill(1), ...new Array(200).fill(100)];
    expect(distribution(xs).family).toBe('empirical');
  });

  it('поступления и календарь — только до границы окна подбора', () => {
    const ix = indexLog(fixture());
    const cut = cutoffOf(ix, 0.7);
    const n = interarrivals(ix, 'заказ', cut).length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(interarrivals(ix, 'заказ').length);
  });

  it('календарь: день с долей событий < 2 % — не рабочий', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 100; i++) lives[`o${i}`] = [['шаг', 0.01 * i]]; // понедельник
    lives['вс'] = [['шаг', 6 * 24]]; // воскресенье, 1 из 101
    expect(calendar(indexLog(mk('заказ', lives))).working_weekdays).toEqual(['Mon']);
  });

  it('тип-ресурс: долгоживущий объект с малым числом соседей или событий — не ресурс', () => {
    const m = fixture();
    // «датчик»: 10 событий по всему окну, соседей нет
    m.objectTypes.push({ name: 'датчик', attributes: [] }, { name: 'склад', attributes: [] });
    m.eventTypes.push({ name: 'замер', attributes: [] });
    m.objects.push({ id: 'd1', type: 'датчик', attributes: [], relationships: [] }, { id: 's1', type: 'склад', attributes: [], relationships: [] });
    for (let i = 0; i < 10; i++) m.events.push({ id: `d${i}`, type: 'замер', time: at(i * 16), attributes: [], relationships: [{ objectId: 'd1', qualifier: '' }] });
    // «склад»: два события в начале и в конце окна, по 3 заказа в каждом — 6 соседей, но 2 события
    m.events.push({ id: 's-a', type: 'замер', time: at(0), attributes: [], relationships: ['s1', 'o1', 'o2', 'o3'].map((objectId) => ({ objectId, qualifier: '' })) });
    m.events.push({ id: 's-b', type: 'замер', time: at(149), attributes: [], relationships: ['s1', 'o28', 'o29', 'o30'].map((objectId) => ({ objectId, qualifier: '' })) });
    expect(resourceTypes(indexLog(m), 'заказ')).toEqual(['кладовщик']);
  });

  it('входящий поток: ничья по времени — в пользу главного типа', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'заявка', attributes: [] });
    for (const o of m.objects.filter((x) => x.type === 'заказ')) {
      m.objects.push({ id: `z-${o.id}`, type: 'заявка', attributes: [], relationships: [] });
      m.events.find((e) => e.type === 'принять' && e.relationships.some((r) => r.objectId === o.id))!.relationships.push({ objectId: `z-${o.id}`, qualifier: '' });
    }
    expect(entryType(indexLog(m), 'заказ')).toBe('заказ');
  });

  it('пропуск шага: «обычно после» — в ≥ 90 %, и нужно ≥ 20 объектов с обоими шагами', () => {
    // «Б» после «А» лишь у 60 % — не «обычно после»
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = i < 18 ? [['А', 0], ['Б', 1]] : i < 28 ? [['Б', 0], ['А', 1]] : [['Б', 0]];
    expect(anomalies(indexLog(mk('заказ', lives))).some((a) => a.label.startsWith('пропущен'))).toBe(false);
    // «Б» после «А» всегда, но объектов с обоими шагами 15 < 20
    const few: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 16; i++) few[`o${i}`] = i < 15 ? [['А', 0], ['Б', 1]] : [['Б', 0]];
    expect(anomalies(indexLog(mk('заказ', few))).some((a) => a.label.startsWith('пропущен'))).toBe(false);
  });

  it('щупальце — только шаги ВНЕ главного маршрута (шаг магистрали, пропущенный кем-то, щупальцем не зовётся)', () => {
    const an = anomalies(indexLog(fixture()));
    expect(an.some((a) => a.label.startsWith('щупальце') && a.object_type === 'заказ')).toBe(false);
  });

  it('долгое ожидание: строго — выше Q3 + 1.5·IQR, не выше Q3 + IQR', () => {
    // ожидания 1…3 ч (Q1 = 1.x, Q3 = 3): один случай между Q3 + IQR и Q3 + 1.5·IQR
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 40; i++) lives[`o${i}`] = [['А', 0], ['Б', 1 + (i % 3)]];
    const ix0 = indexLog(mk('заказ', lives));
    const w = waitsBefore(ix0, 'заказ').get('Б')!.map((x) => x.h);
    const q1 = percentile(w, 0.25); const q3 = percentile(w, 0.75);
    lives['между'] = [['А', 0], ['Б', q3 + 1.25 * (q3 - q1)]];
    lives['выше'] = [['А', 0], ['Б', q3 + 3 * (q3 - q1)]];
    const strict = anomalies(indexLog(mk('заказ', lives))).find((a) => a.label === 'долгое ожидание перед «Б» (> Q3 + 1.5·IQR)');
    expect(strict?.object_ids).toEqual(['выше']);
  });

  it('незавершённые — последний шаг не финал главного маршрута', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 10; i++) lives[`o${i}`] = i < 8 ? [['А', 0], ['Б', 1]] : [['А', 0]];
    const an = anomalies(indexLog(mk('заказ', lives)));
    expect(an.find((a) => a.label === 'не дошёл до «Б»')?.object_ids).toEqual(['o8', 'o9']);
  });

  it('кратность связи: если «один» — не норма (≥ 90 %), несколько связанных — не аномалия', () => {
    const m = fixture();
    // у 20 из 30 заказов — по два счёта
    for (let i = 1; i <= 20; i++) { m.objects.push({ id: `i${i}x`, type: 'счёт', attributes: [], relationships: [] }); m.objects.find((o) => o.id === `o${i}`)!.relationships.push({ objectId: `i${i}x`, qualifier: '' }); }
    expect(anomalies(indexLog(m)).some((a) => a.label === 'у «заказ» несколько «счёт» при норме один')).toBe(false);
  });

  it('обратный прогон: WIP реплик — того же порядка, что WIP лога (среднее по репликам, а не сумма)', () => {
    const ix = indexLog(fixture(60));
    const log = logMetricsOf(ix, 'заказ').wip;
    const r = replay(ix, 'заказ', 1).wip;
    expect(Math.abs(r - log) / log).toBeLessThan(0.25);
  });

  it('повторный цикл: повтор у < 1 % объектов типа — не цикл, у ≥ 1 % — цикл', () => {
    const ids = (n: number) => loops(indexLog(fixture(n)), 'заказ').filter((l) => l.kind === 'rework').map((l) => l.id);
    expect(ids(30)).toContain('rework:заказ:проверить'); // 1 из 30
    expect(ids(150)).not.toContain('rework:заказ:проверить'); // 1 из 150 < 1 %
  });
});

describe('ревью раунда 3', () => {
  /** n случаев с заданными векторами шагов; поступления — каждый час. */
  function cases(vectors: number[][]): Ocel {
    const lives: Record<string, Array<[string, number]>> = {};
    vectors.forEach((v, i) => {
      let t = i;
      const steps: Array<[string, number]> = [['старт', t]];
      v.forEach((d, j) => { t += d; steps.push([`шаг${j + 1}`, t]); });
      lives[`c${String(i).padStart(3, '0')}`] = steps;
    });
    return mk('случай', lives);
  }

  it('HIGH-1: прогон сохраняет связь шагов внутри случая — P90 цикла как в логе на всех seed', () => {
    // 25 % случаев — все шаги долгие: P90 лога = 300 ч (не на разрыве); склейка шагов разных случаев дала бы 102/201
    const v = Array.from({ length: 100 }, (_, i) => (i % 4 === 0 ? [100, 100, 100] : [1, 1, 1]));
    const ix = indexLog(cases(v));
    const log = logMetricsOf(ix, 'случай').cycle_time_h.p90;
    for (let seed = 1; seed <= 10; seed++) expect(Math.abs(replay(ix, 'случай', seed).cycle_time_h.p90 - log) / log).toBeLessThan(0.1);
  });

  it('HIGH-2: WIP прогона — Σ(цикл) / окно без усечения: не ниже лога систематически (было 196/200 ниже)', () => {
    let below = 0;
    for (let k = 0; k < 20; k++) {
      const v = Array.from({ length: 100 }, (_, i) => [1 + ((i * 7 + k) % 13), 2 + ((i * 3 + k) % 5)]);
      const ix = indexLog(cases(v));
      if (replay(ix, 'случай', k + 1).wip < logMetricsOf(ix, 'случай').wip) below++;
    }
    expect(below).toBeGreaterThan(3);
    expect(below).toBeLessThan(17);
  });

  it('раунд 4: прогон по трассе — пропускная способность равна логу даже при пакетных поступлениях, и это сказано явно', () => {
    // пакеты по 10 одновременных поступлений: процесс восстановления давал ×1.19…×1.33
    const v = Array.from({ length: 100 }, (_, i) => [1 + (i % 7)]);
    const m = cases(v);
    m.events.forEach((e) => { const i = Number(e.relationships[0]!.objectId.slice(1)); const d = Date.parse(e.time) - Date.parse(at(i)); e.time = new Date(Date.parse(at(Math.floor(i / 10) * 10)) + d).toISOString(); });
    const ix = indexLog(m);
    const log = logMetricsOf(ix, 'случай');
    for (let sd = 1; sd <= 5; sd++) {
      const r = replay(ix, 'случай', sd);
      expect(r.throughput_per_week).toBe(log.throughput_per_week);
      expect(Math.abs(r.wip - log.wip) / log.wip).toBeLessThan(0.05);
    }
    expect(REPLAY_NOTE).toMatch(/по построению/);
  });
  it('MED-4: отбор по устойчивости — счёт по наборам: 8 из 10 проходит, 7 из 10 — нет', () => {
    const link = { from: 'x', to: 'y' };
    const other = { from: 'y', to: 'z' };
    const sets = Array.from({ length: 10 }, (_, i) => [...(i < 8 ? [link] : []), ...(i < 7 ? [other] : []), link]);
    const st = stableLinkKeys(sets);
    expect([...st]).toEqual(['x\u0000y\u0000']); // ключ: откуда, куда, знак (здесь знака нет)
  });

  it('MED-4: подвыборка рядов — 80 % объектов главного типа, ряды пересчитаны (не NaN-дни)', () => {
    const m = fixture(50);
    const full = subsampleSeries(m, 'заказ', { period: 'day' }, 0);
    const sub = subsampleSeries(m, 'заказ', { period: 'day' }, 3);
    const sum = (xs: number[]) => xs.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
    expect(sum(sub.series['объём']!)).toBe(40);
    expect(sum(full.series['объём']!)).toBe(40); // seed 0 — тоже 80 %
    expect(sub.series['объём']!.every((x) => Number.isFinite(x))).toBe(true);
  });

  it('MED-7: подлог 80 % — ни одной ссылки события на отсутствующий объект', () => {
    const m = fixture(50);
    m.events.push({ id: 'общее', type: 'отгрузить', time: at(10), attributes: [], relationships: Array.from({ length: 10 }, (_, i) => ({ objectId: `o${i + 1}`, qualifier: '' })) });
    const s = sampleLog(m, 'заказ', 0.8, 1);
    const ids = new Set(s.objects.map((o) => o.id));
    for (const e of s.events) for (const r of e.relationships) expect(ids.has(r.objectId)).toBe(true);
  });

  it('MED-8: у типа-ресурса повтор шага — не повторный цикл и не аномалия «повтор»', () => {
    const ix = indexLog(fixture());
    expect(loops(ix, 'заказ').filter((l) => l.kind === 'rework').map((l) => l.object_type)).not.toContain('кладовщик');
    expect(anomalies(ix, 'заказ').some((a) => a.object_type === 'кладовщик' && a.label.startsWith('повтор'))).toBe(false);
    // (контроль «без главного типа повтор виден» снят: повтор у ВСЕХ кладовщиков — норма, Н30-5)
  });

  it('MED-6: записи «долгое ожидание (> Q3)» нет', () => {
    expect(anomalies(indexLog(fixture()), 'заказ').some((a) => a.label.endsWith('(> Q3)'))).toBe(false);
  });

  it('LOW: входящий поток — только по объектам главного типа, пришедшим до границы окна', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'заявка', attributes: [] });
    m.eventTypes.push({ name: 'создать заявку', attributes: [] });
    // заявки — только у заказов 11…30 (поступают с 50-го часа)
    for (const o of m.objects.filter((x) => x.type === 'заказ' && Number(x.id.slice(1)) > 10)) {
      m.objects.push({ id: `z-${o.id}`, type: 'заявка', attributes: [], relationships: [{ objectId: o.id, qualifier: 'для' }] });
      const acc = m.events.find((e) => e.type === 'принять' && e.relationships.some((r) => r.objectId === o.id))!;
      m.events.push({ id: `z${o.id}`, type: 'создать заявку', time: new Date(Date.parse(acc.time) - 2 * 3600e3).toISOString(), attributes: [], relationships: [{ objectId: `z-${o.id}`, qualifier: '' }] });
    }
    const ix = indexLog(m);
    expect(entryType(ix, 'заказ')).toBe('заявка'); // весь лог: 20 с заявкой против 10 без
    // граница на 45-м часе: пришли только заказы 1…10, заявок у них нет
    expect(entryType(ix, 'заказ', Date.parse(at(45)))).toBe('заказ');
  });
});

describe('замки по выжившим мутациям раунда 3', () => {
  it('подлог: общее событие остаётся, если хоть один его объект главного типа оставлен', () => {
    const m = fixture(50);
    m.events.push({ id: 'общее', type: 'отгрузить', time: at(10), attributes: [], relationships: Array.from({ length: 10 }, (_, i) => ({ objectId: `o${i + 1}`, qualifier: '' })) });
    const s = sampleLog(m, 'заказ', 0.8, 1);
    const kept = new Set(s.objects.filter((o) => o.type === 'заказ').map((o) => o.id));
    expect(Array.from({ length: 10 }, (_, i) => `o${i + 1}`).some((id) => !kept.has(id))).toBe(true); // сценарий: кто-то выброшен
    expect(s.events.some((e) => e.id === 'общее')).toBe(true);
  });

  it('связь типов только через O2O (без общих событий) — тоже связь из данных', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'договор', attributes: [] });
    m.objects.push({ id: 'д1', type: 'договор', attributes: [], relationships: [{ objectId: 'o1', qualifier: 'по' }] });
    expect(objectTypeLinks(indexLog(m)).map((l) => `${l.a}|${l.b}`)).toContain('договор|заказ');
  });

  it('логнормаль: mu — среднее логарифмов (не со знаком «+» у поправки)', () => {
    // детерминированная «логнормальная» выборка: exp(μ + σ·z) по квантилям нормали
    const zs = [-1.28, -0.84, -0.52, -0.25, 0, 0.25, 0.52, 0.84, 1.28];
    const xs = Array.from({ length: 90 }, (_, i) => Math.exp(1 + 0.5 * zs[i % 9]!));
    const d = distribution(xs);
    expect(d.family).toBe('lognormal');
    expect((d.params as { mu: number }).mu).toBeCloseTo(1, 1);
  });

  it('жизнь объекта: объект, упомянутый в событии дважды, получает шаг один раз', () => {
    const m = fixture();
    m.events[0]!.relationships.push({ objectId: 'o1', qualifier: 'ещё раз' });
    expect(indexLog(m).life.get('o1')!.map((x) => x.type)).toEqual(['принять', 'проверить', 'отгрузить']);
  });

  it('поступления: первое событие ровно на границе окна — уже после неё', () => {
    const ix = indexLog(fixture());
    const t10 = ix.life.get('o10')![0]!.t;
    expect(interarrivals(ix, 'заказ', t10)).toHaveLength(8); // o1…o9 до границы → 8 интервалов
  });
});

describe('раунд 4 (второе ревью)', () => {
  const L = (from: string, to: string, note?: typeof COMMON_CAUSE_NOTE): LaggedLink => ({ from, to, lag: 1, r: 0.4, p: 0.01, sign: 1, n: 100, ...(note !== undefined ? { note } : {}), label: CANDIDATE_LABEL, confirmed: false });
  const C = (links: LaggedLink[], note?: string): LoopCandidate => ({ id: `кандидат:${links.map((x) => x.from).join('→')}`, nodes: links.map((x) => x.from), links, type: 'balancing', ...(note !== undefined ? { note } : {}), label: CANDIDATE_LABEL, confirmed: false });
  const ten = (f: (i: number) => Array<{ from: string; to: string }>) => Array.from({ length: 10 }, (_, i) => f(i));

  it('место применения: неустойчивая связь не выдаётся, устойчивая — выдаётся', () => {
    const xy = L('x', 'y'); const yz = L('y', 'z');
    const out = stableLoopOut({ links: [xy, yz], candidates: [] }, ten((i) => [xy, ...(i < 7 ? [yz] : [])]), 'заказ');
    expect(out.map((o) => o.id)).toEqual(['link:x->y']);
  });

  it('место применения: дубль связи внутри одного набора считается один раз', () => {
    const xy = L('x', 'y');
    // в 4 наборах из 10 — по два раза: без дедупа 8 ≥ 8 прошло бы
    const out = stableLoopOut({ links: [xy], candidates: [] }, ten((i) => (i < 4 ? [xy, xy] : [])), 'заказ');
    expect(out).toEqual([]);
  });

  it('место применения: петля — только если устойчивы ВСЕ звенья', () => {
    const xy = L('x', 'y'); const yx = L('y', 'x');
    const loop = C([xy, yx]);
    const half = stableLoopOut({ links: [xy, yx], candidates: [loop] }, ten(() => [xy]), 'заказ');
    expect(half.filter((o) => o.kind === 'feedback')).toEqual([]);
    const full = stableLoopOut({ links: [xy, yx], candidates: [loop] }, ten(() => [xy, yx]), 'заказ');
    expect(full.filter((o) => o.kind === 'feedback').map((o) => o.id)).toEqual([loop.id]);
  });

  it('подвыборок для устойчивости — ровно 10, и они разные', () => {
    const ss = stabilitySeries(fixture(50), 'заказ', { period: 'day' });
    expect(ss).toHaveLength(10);
    expect(new Set(ss.map((x) => JSON.stringify(x.series['время цикла, ч']))).size).toBeGreaterThan(1);
  });

  it('пометка Литтла: у связи двух метрик Литтла — есть; у связи Литтл → другая метрика — нет', () => {
    const lw = L('объём', 'WIP'); const lx = L('объём', 'x'); const xw = L('x', 'WIP');
    const out = stableLoopOut({ links: [lw, lx, xw], candidates: [] }, ten(() => [lw, lx, xw]), 'заказ');
    const d = (id: string) => out.find((o) => o.id === id)!.description;
    expect(d('link:объём->WIP')).toContain(LITTLE_NOTE);
    expect(d('link:объём->x')).not.toContain(LITTLE_NOTE);
    expect(d('link:x->WIP')).not.toContain(LITTLE_NOTE);
  });

  it('пометка звена и петли попадает в описание', () => {
    const a = L('x', 'y', COMMON_CAUSE_NOTE); const b = L('y', 'x');
    const out = stableLoopOut({ links: [a, b], candidates: [C([a, b], COMMON_CAUSE_NOTE)] }, ten(() => [a, b]), 'заказ');
    expect(out.find((o) => o.id === 'link:x->y')!.description).toContain(COMMON_CAUSE_NOTE);
    expect(out.find((o) => o.kind === 'feedback')!.description).toContain(COMMON_CAUSE_NOTE);
  });

  it('входящий поток по окну: связь, появившаяся после границы, не влияет', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'заявка', attributes: [] });
    m.eventTypes.push({ name: 'создать заявку', attributes: [] });
    const cut = Date.parse(at(60));
    // заявки заведены РАНЬШЕ заказов, но связаны с ними событием уже после границы
    for (const o of m.objects.filter((x) => x.type === 'заказ')) {
      const zid = `z-${o.id}`;
      m.objects.push({ id: zid, type: 'заявка', attributes: [], relationships: [] });
      const acc = m.events.find((e) => e.type === 'принять' && e.relationships.some((r) => r.objectId === o.id))!;
      m.events.push({ id: `zc${o.id}`, type: 'создать заявку', time: new Date(Date.parse(acc.time) - 3600e3).toISOString(), attributes: [], relationships: [{ objectId: zid, qualifier: '' }] });
      m.events.push({ id: `zl${o.id}`, type: 'создать заявку', time: at(140), attributes: [], relationships: [{ objectId: zid, qualifier: '' }, { objectId: o.id, qualifier: '' }] });
    }
    expect(entryType(indexLog(m), 'заказ', cut)).toBe('заявка'); // весь лог видит связь
    expect(entryType(indexLog(beforeLog(m, cut)), 'заказ', cut)).toBe('заказ'); // окно — нет
    expect(beforeLog(m, cut).events.every((e) => Date.parse(e.time) < cut)).toBe(true);
  });

  it('подлог: объект не главного типа без событий остаётся, висячих O2O нет', () => {
    const m = fixture(50);
    m.objectTypes.push({ name: 'клиент', attributes: [] });
    m.objects.push({ id: 'cust', type: 'клиент', attributes: [], relationships: [] });
    for (const o of m.objects.filter((x) => x.type === 'заказ')) o.relationships.push({ objectId: 'cust', qualifier: 'клиент' });
    // O2O главный → главный: каждый заказ ссылается на следующий — часть ссылок ведёт на выброшенные
    for (let i = 1; i < 50; i++) m.objects.find((o) => o.id === `o${i}`)!.relationships.push({ objectId: `o${i + 1}`, qualifier: 'следом' });
    const s = sampleLog(m, 'заказ', 0.8, 1);
    const ids = new Set(s.objects.map((o) => o.id));
    expect(ids.has('cust')).toBe(true);
    for (const o of s.objects) for (const r of o.relationships) expect(ids.has(r.objectId)).toBe(true);
    expect(objectTypeLinks(indexLog(s)).map((l) => `${l.a}|${l.b}`)).toContain('заказ|клиент');
  });
});

describe('раунд 5: исполнитель или справочник (R1, R2)', () => {
  it('R1: тип, который в событиях перечисляется списком (несколько на событие), — справочник, не ресурс', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'товар', attributes: [] });
    for (let p = 1; p <= 3; p++) m.objects.push({ id: `p${p}`, type: 'товар', attributes: [], relationships: [] });
    // в каждой «проверить» и «отгрузить» — два товара сразу
    for (const e of m.events) if (e.type !== 'принять') e.relationships.push({ objectId: 'p1', qualifier: '' }, { objectId: e.id.endsWith('0') ? 'p2' : 'p3', qualifier: '' });
    const ix = indexLog(m);
    expect(resourceTypes(ix, 'заказ')).toEqual(['кладовщик']);
  });

  it('R2: тип, присутствующий при открытии случаев (клиент), — справочник, не ресурс', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'клиент', attributes: [] });
    m.objects.push({ id: 'c1', type: 'клиент', attributes: [], relationships: [] }, { id: 'c2', type: 'клиент', attributes: [], relationships: [] });
    // клиент — в «принять» (открытие заказа) и в «отгрузить»
    for (const e of m.events) if (e.type === 'принять' || e.type === 'отгрузить') { const i = Number(e.relationships[0]!.objectId.slice(1)); e.relationships.push({ objectId: i % 3 === 0 ? 'c1' : 'c2', qualifier: '' }); }
    expect(resourceTypes(indexLog(m), 'заказ')).toEqual(['кладовщик']);
  });

  it('ИЗВЕСТНОЕ ОГРАНИЧЕНИЕ R2: исполнитель, который сам открывает случаи, ресурсом не считается (по структуре неотличим от клиента)', () => {
    const m = fixture();
    for (const e of m.events) if (e.type === 'принять') { const i = Number(e.relationships[0]!.objectId.slice(1)); e.relationships.push({ objectId: i % 2 === 0 ? 'k2' : 'k1', qualifier: '' }); }
    expect(resourceTypes(indexLog(m), 'заказ')).toEqual([]);
  });
});

describe('раунд 5: рабочее время', () => {
  const MON = Date.UTC(2026, 0, 5); // понедельник 00:00 UTC
  const Hh = 3600e3;
  const cal = { working_weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], working_hours: [9, 10, 11, 12, 13, 14, 15, 16] };

  it('рабочие часы: внутри дня, через ночь, через выходные — как руками', () => {
    const W = workingClock(cal);
    const wh = (a: number, b: number) => W(b) - W(a);
    expect(wh(MON + 9 * Hh, MON + 17 * Hh)).toBeCloseTo(8); // рабочий день
    expect(wh(MON + 16.5 * Hh, MON + 24 * Hh + 9.5 * Hh)).toBeCloseTo(1); // 0.5 вечером + 0.5 утром
    expect(wh(MON + 4 * 24 * Hh + 16 * Hh, MON + 7 * 24 * Hh + 10 * Hh)).toBeCloseTo(2); // пт 16–17 и пн 9–10
    expect(wh(MON + 5 * 24 * Hh, MON + 7 * 24 * Hh)).toBe(0); // выходные
    expect(partialCalendar(cal)).toBe(true);
    expect(partialCalendar({ working_weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], working_hours: Array.from({ length: 24 }, (_, i) => i) })).toBe(false);
  });

  it('поступления, равномерные в РАБОЧЕМ времени, — calendar_modulated с базой «константа»; квантили в календарных часах', () => {
    // заявка каждый рабочий час, 4 недели
    const t: number[] = [];
    for (let d = 0; d < 28; d++) for (const h of cal.working_hours) { const dow = (d % 7); if (dow < 5) t.push(MON + d * 24 * Hh + h * Hh); }
    const spans = t.slice(1).map((b, i) => ({ a: t[i]!, b }));
    const d = distributionCal(spans, cal);
    expect(d.family).toBe('calendar_modulated');
    expect((d.params as { base_family: string }).base_family).toBe('deterministic');
    const q = (d.params as { quantiles_h: Record<string, number> }).quantiles_h;
    expect(q['p99']).toBeGreaterThan(24); // ночные и выходные разрывы — в календарных часах
    // полный календарь — обычный подбор
    expect(distributionCal(spans, { working_weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], working_hours: Array.from({ length: 24 }, (_, i) => i) }).family).not.toBe('calendar_modulated');
  });

  it('если в календарном времени модель уже подходит лучше — calendar_modulated не выдаётся', () => {
    const t = Array.from({ length: 200 }, (_, i) => MON + i * 5 * Hh); // ровно каждые 5 ч круглосуточно
    const spans = t.slice(1).map((b, i) => ({ a: t[i]!, b }));
    expect(distributionCal(spans, cal).family).toBe('deterministic');
  });
});

describe('раунд 5: каталог бизнес-аномалий (A3, A4, A8, A9)', () => {
  it('A3 нарушение порядка: «отгрузить» раньше «проверить» — у тех, у кого так', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = i < 2 ? [['принять', 0], ['отгрузить', 1], ['проверить', 2]] : [['принять', 0], ['проверить', 1], ['отгрузить', 2]];
    const an = anomalies(indexLog(mk('заказ', lives)));
    expect(an.find((a) => a.label === 'порядок нарушен: «отгрузить» раньше «проверить»')?.object_ids).toEqual(['o0', 'o1']);
    // порядок без нормы (50/50) — не аномалия
    const half: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) half[`o${i}`] = i % 2 === 0 ? [['А', 0], ['Б', 1]] : [['Б', 0], ['А', 1]];
    expect(anomalies(indexLog(mk('заказ', half))).some((a) => a.label.startsWith('порядок нарушен'))).toBe(false);
  });

  it('A4 шаг после закрытия: событие после финала главного маршрута', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = i === 5 ? [['А', 0], ['Б', 1], ['В', 2]] : [['А', 0], ['Б', 1]];
    const an = anomalies(indexLog(mk('заказ', lives)));
    expect(an.find((a) => a.label === 'шаг после закрытия «Б»')?.object_ids).toEqual(['o5']);
  });

  it('A8 нет обязательного связанного объекта: заказ без счёта, когда у остальных он есть', () => {
    const m = fixture();
    // o9: снять связь со счётом (O2O и участие счёта в отгрузке)
    m.objects.find((o) => o.id === 'o9')!.relationships = [];
    const ship = m.events.find((e) => e.type === 'отгрузить' && e.relationships.some((r) => r.objectId === 'o9'))!;
    ship.relationships = ship.relationships.filter((r) => r.objectId !== 'i9');
    const an = anomalies(indexLog(m), 'заказ');
    expect(an.find((a) => a.label === 'нет связанного «счёт»' && a.object_type === 'заказ')?.object_ids).toEqual(['o9']);
  });

  it('A9 разделение обязанностей: один исполнитель на двух шагах, которые обычно делают разные', () => {
    const m = fixture(40);
    for (const e of m.events) {
      const i = Number(e.relationships[0]!.objectId.slice(1));
      e.attributes = [{ name: 'resource', value: e.type === 'проверить' ? (i === 7 ? 'Анна' : 'Борис') : 'Анна' }];
    }
    const an = anomalies(indexLog(m), 'заказ');
    expect(an.find((a) => a.label === 'один исполнитель на «отгрузить» и «проверить»')?.object_ids).toEqual(['o7']);
    // без главного типа (неизвестны ресурсы) — детектор по атрибуту resource всё равно работает только при main
    expect(anomalies(indexLog(m)).some((a) => a.label.startsWith('один исполнитель'))).toBe(false);
    // ревью ФИНАЛА-3: исполнитель — табельный номер (число): тот же вывод
    for (const e of m.events) e.attributes = [{ name: 'resource', value: (e.attributes[0]!.value === 'Анна' ? 101 : 102) as unknown as string }];
    expect(anomalies(indexLog(m), 'заказ').find((a) => a.label === 'один исполнитель на «отгрузить» и «проверить»')?.object_ids).toEqual(['o7']);
  });
});

describe('раунд 5: входящий поток — не справочник', () => {
  it('долгоживущий справочник (товар с первых часов лога) входящим потоком не становится', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'товар', attributes: [] });
    m.objects.push({ id: 'p1', type: 'товар', attributes: [], relationships: [] });
    // товар «существует» с часа −1 и упомянут в каждом «принять»
    m.events.push({ id: 'p-start', type: 'принять', time: at(-1), attributes: [], relationships: [{ objectId: 'p1', qualifier: '' }] });
    for (const e of m.events) if (e.type === 'принять' && e.id !== 'p-start') e.relationships.push({ objectId: 'p1', qualifier: '' });
    const ix = indexLog(m);
    expect(longLived(ix)).toContain('товар');
    expect(entryType(ix, 'заказ')).toBe('заказ');
  });
});

describe('замки по выжившим мутациям раунда 5', () => {
  const ev = (id: string, type: string, h: number, ids: string[]) => ({ id, type, time: at(h), attributes: [], relationships: ids.map((objectId) => ({ objectId, qualifier: '' })) });

  it('ресурс: решает условие «≥ 5 соседей» (долгоживущий, один на событие, не на открытии, 10 событий — но сосед один)', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'датчик', attributes: [] });
    m.objects.push({ id: 'd1', type: 'датчик', attributes: [], relationships: [] });
    for (let i = 0; i < 10; i++) m.events.push(ev(`d${i}`, 'проверить', 1 + i * 14, ['d1', 'o1']));
    expect(resourceTypes(indexLog(m), 'заказ')).toEqual(['кладовщик']);
  });

  it('ресурс: решает условие «≥ 5 событий» (5 соседей, долгоживущий, не на открытии — но 2 события)', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'склад', attributes: [] });
    m.objects.push({ id: 's1', type: 'склад', attributes: [], relationships: [] });
    m.events.push(ev('s-a', 'проверить', 10, ['s1', 'o1', 'o2']), ev('s-b', 'проверить', 140, ['s1', 'o20', 'o21', 'o22']));
    expect(resourceTypes(indexLog(m), 'заказ')).toEqual(['кладовщик']);
  });

  it('ресурс: решает условие «живёт ≥ ½ окна» (рейс на шагах после открытия — много соседей и событий, но живёт недолго)', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'рейс', attributes: [] });
    for (let r = 0; r < 6; r++) m.objects.push({ id: `r${r}`, type: 'рейс', attributes: [], relationships: [] });
    for (const e of m.events) {
      if (e.type === 'принять') continue;
      const o = e.relationships.find((x) => /^o\d+$/.test(x.objectId))!;
      e.relationships.push({ objectId: `r${Math.floor((Number(o.objectId.slice(1)) - 1) / 5)}`, qualifier: '' });
    }
    expect(resourceTypes(indexLog(m), 'заказ')).toEqual(['кладовщик']);
  });

  it('R1: порог 0.9 — тип, который в 30 % событий идёт парой, не ресурс', () => {
    const m = fixture();
    let n = 0;
    for (const e of m.events) {
      if (!e.relationships.some((r) => r.objectId === 'k1')) continue;
      if (n++ % 10 < 3) e.relationships.push({ objectId: 'k2', qualifier: '' });
    }
    expect(resourceTypes(indexLog(m), 'заказ')).toEqual([]);
  });

  it('рабочие часы: дробная часть часа — 9:30 → 10:15 = 0.75 ч', () => {
    const W = workingClock({ working_weekdays: ['Mon'], working_hours: [9, 10] });
    const mon = Date.UTC(2026, 0, 5);
    expect(W(mon + 10.25 * 3600e3) - W(mon + 9.5 * 3600e3)).toBeCloseTo(0.75);
  });

  it('выбор рабочего времени: только если модель в рабочих часах подходит и не хуже подходящей календарной', () => {
    const f = (ks: number, fits: boolean): Fit => ({ kind: 'exponential', mean: 1, cv: 1, ks, n: 100, fits });
    expect(preferWorkingTime(f(0.02, true))).toBe(true);
    expect(preferWorkingTime(f(0.02, false))).toBe(false); // отвергнута KS
    expect(preferWorkingTime(f(0.03, true), f(0.02, true))).toBe(false); // календарная подходит и лучше
    expect(preferWorkingTime(f(0.02, true), f(0.03, true))).toBe(true); // рабочая лучше
    expect(preferWorkingTime(f(0.03, true), f(0.01, false))).toBe(true); // календарная лучше по KS, но отвергнута
  });

  it('A3: меньше 20 объектов с обоими шагами — не аномалия', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 12; i++) lives[`o${i}`] = i === 0 ? [['Б', 0], ['А', 1]] : [['А', 0], ['Б', 1]];
    expect(anomalies(indexLog(mk('заказ', lives))).some((a) => a.label.startsWith('порядок нарушен'))).toBe(false);
  });

  it('A4: после финала что-то есть у трети — не «шаг после закрытия»; меньше 20 дошедших — тоже нет', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = i < 10 ? [['А', 0], ['Б', 1], ['В', 2]] : [['А', 0], ['Б', 1]];
    expect(anomalies(indexLog(mk('заказ', lives))).some((a) => a.label.startsWith('шаг после закрытия'))).toBe(false);
    const few: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 12; i++) few[`o${i}`] = i === 0 ? [['А', 0], ['Б', 1], ['В', 2]] : [['А', 0], ['Б', 1]];
    expect(anomalies(indexLog(mk('заказ', few))).some((a) => a.label.startsWith('шаг после закрытия'))).toBe(false);
  });

  it('A8: связь есть у двух третей — не «обязательная»; меньше 20 объектов — не проверяется', () => {
    const m = fixture();
    for (let i = 1; i <= 10; i++) {
      m.objects.find((o) => o.id === `o${i}`)!.relationships = [];
      const ship = m.events.find((e) => e.type === 'отгрузить' && e.relationships.some((r) => r.objectId === `o${i}`))!;
      ship.relationships = ship.relationships.filter((r) => r.objectId !== `i${i}`);
    }
    expect(anomalies(indexLog(m), 'заказ').some((a) => a.label === 'нет связанного «счёт»' && a.object_type === 'заказ')).toBe(false);
    const small = fixture(12);
    small.objects.find((o) => o.id === 'o9')!.relationships = [];
    const ship = small.events.find((e) => e.type === 'отгрузить' && e.relationships.some((r) => r.objectId === 'o9'))!;
    ship.relationships = ship.relationships.filter((r) => r.objectId !== 'i9');
    expect(anomalies(indexLog(small), 'заказ').some((a) => a.label === 'нет связанного «счёт»' && a.object_type === 'заказ')).toBe(false);
  });

  it('A9: у трети случаев один исполнитель на двух шагах — это не норма «разные»; меньше 20 случаев — не проверяется', () => {
    const m = fixture(30);
    for (const e of m.events) { const i = Number(e.relationships[0]!.objectId.slice(1)); e.attributes = [{ name: 'resource', value: e.type === 'проверить' ? (i <= 10 ? 'Анна' : 'Борис') : 'Анна' }]; }
    expect(anomalies(indexLog(m), 'заказ').some((a) => a.label.startsWith('один исполнитель'))).toBe(false);
    const small = fixture(12);
    for (const e of small.events) { const i = Number(e.relationships[0]!.objectId.slice(1)); e.attributes = [{ name: 'resource', value: e.type === 'проверить' ? (i === 7 ? 'Анна' : 'Борис') : 'Анна' }]; }
    expect(anomalies(indexLog(small), 'заказ').some((a) => a.label.startsWith('один исполнитель'))).toBe(false);
  });
});

describe('раунд 6 (ревью раунда 5)', () => {
  /** фикстура + справочник «товар» p1..p3: живёт весь лог, в «проверить» по одному, повторяется у каждого товара */
  function withProducts(): Ocel {
    const m = fixture();
    m.objectTypes.push({ name: 'товар', attributes: [] });
    for (let p = 1; p <= 3; p++) m.objects.push({ id: `p${p}`, type: 'товар', attributes: [], relationships: [] });
    for (const e of m.events) if (e.type === 'проверить') { const i = Number(e.relationships[0]!.objectId.slice(1)); e.relationships.push({ objectId: `p${1 + (i % 3)}`, qualifier: '' }); }
    m.events.push({ id: 'p-early', type: 'принять', time: at(-2), attributes: [], relationships: [{ objectId: 'p1', qualifier: '' }] });
    return m;
  }

  it('H1: справочник — «не случай»: без повторного цикла, без «повтора», без нарушения порядка', () => {
    const ix = indexLog(withProducts());
    expect(nonCaseTypes(ix, 'заказ').has('товар')).toBe(true);
    expect(loops(ix, 'заказ').some((l) => l.object_type === 'товар')).toBe(false);
    expect(anomalies(ix, 'заказ').some((a) => a.object_type === 'товар' && (a.label.startsWith('повтор') || a.label.startsWith('порядок')))).toBe(false);
    // без главного типа «не случай» не определён — повторы у товара видны
    // (контроль по «повтору» снят: у многократного справочника повтор у всех — норма, Н30-5)
  });

  it('H1: ожидания в выходе — только по типам-случаям', () => {
    const m = withProducts();
    const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
    const out = examOutput(m, rep, { log: 'синтетика', commit: 'x', input: 'mem' }, { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'] });
    const tset = new Set(out['3_params'].activities!.map((a) => a.object_type));
    expect(tset.has('заказ')).toBe(true);
    expect(tset.has('счёт')).toBe(false); // у счёта одно событие — ожиданий нет
    expect(tset.has('товар')).toBe(false);
    expect(tset.has('кладовщик')).toBe(false);
    expect(out['8_people']!.service_accounts).toEqual([]);
    expect(Object.keys(out['3_params'].arrival!.distribution.params)).toContain('quantiles_h');
    expect(out['7_stability']!.runs).toHaveLength(6);
    expect(out['6_replay']!.note).toBe(REPLAY_NOTE);
  });

  it('H1: ожидания в выходе — по ВСЕМ типам-случаям, не только главному', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 25; i++) lives[`o${i}`] = [['А', i], ['Б', i + 1]];
    const m = mk('заказ', lives);
    m.objectTypes.push({ name: 'посылка', attributes: [] });
    for (let i = 0; i < 25; i++) {
      m.objects.push({ id: `pk${i}`, type: 'посылка', attributes: [], relationships: [] });
      m.events.push({ id: `pk${i}a`, type: 'собрать', time: at(i + 0.5), attributes: [], relationships: [{ objectId: `pk${i}`, qualifier: '' }] });
      m.events.push({ id: `pk${i}b`, type: 'отправить', time: at(i + 0.9), attributes: [], relationships: [{ objectId: `pk${i}`, qualifier: '' }] });
    }
    m.eventTypes.push({ name: 'собрать', attributes: [] }, { name: 'отправить', attributes: [] });
    const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
    const acts = examOutput(m, rep, { log: 'синтетика', commit: 'x', input: 'mem' }, { main_object_type: 'заказ' })['3_params'].activities!;
    expect(acts.map((a) => `${a.object_type}:${a.activity}`).sort()).toEqual(['заказ:Б', 'посылка:отправить']);
  });

  it('ИЗВЕСТНОЕ ОГРАНИЧЕНИЕ (раунд 7, M-2): исполнитель, не встречающийся с главным типом, ресурсом НЕ признаётся', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'посылка', attributes: [] }, { name: 'курьер', attributes: [] });
    m.eventTypes.push({ name: 'доставить', attributes: [] });
    for (let c = 1; c <= 2; c++) m.objects.push({ id: `c${c}`, type: 'курьер', attributes: [], relationships: [] });
    for (let i = 1; i <= 30; i++) {
      m.objects.push({ id: `pk${i}`, type: 'посылка', attributes: [], relationships: [] });
      m.events.push({ id: `pa${i}`, type: 'доставить', time: at(i * 5 - 1), attributes: [], relationships: [{ objectId: `pk${i}`, qualifier: '' }] });
      m.events.push({ id: `pb${i}`, type: 'доставить', time: at(i * 5 - 0.5), attributes: [], relationships: [{ objectId: `pk${i}`, qualifier: '' }, { objectId: `c${1 + (i % 2)}`, qualifier: '' }] });
    }
    expect(resourceTypes(indexLog(m), 'заказ')).toEqual(['кладовщик']); // курьер работает только с посылками
    expect(resourceTypes(indexLog(m), 'посылка')).toContain('курьер'); // при другом главном типе — ресурс
  });

  it('M3: повтор финала (финал, отклонение, снова финал) — штатное закрытие, не «шаг после закрытия»', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = i < 3 ? [['А', 0], ['Б', 1], ['В', 2], ['Б', 3]] : i === 5 ? [['А', 0], ['Б', 1], ['Г', 2]] : [['А', 0], ['Б', 1]];
    const a = anomalies(indexLog(mk('заказ', lives))).find((x) => x.label === 'шаг после закрытия «Б»');
    expect(a?.object_ids).toEqual(['o5']);
  });

  it('M4: порядок проверяется только для соседних шагов главного маршрута', () => {
    // главный маршрут А→Б→В (10); шаг Г вне маршрута обычно после А (24 из 26), у o0/o1 — раньше А
    const lives: Record<string, Array<[string, number]>> = {};
    const V: Array<Array<[string, number]>> = [
      ...Array.from({ length: 10 }, (): Array<[string, number]> => [['А', 0], ['Б', 1], ['В', 2]]),
      ...Array.from({ length: 8 }, (): Array<[string, number]> => [['А', 0], ['Г', 0.5], ['Б', 1], ['В', 2]]),
      ...Array.from({ length: 8 }, (): Array<[string, number]> => [['А', 0], ['Б', 1], ['Г', 1.5], ['В', 2]]),
      ...Array.from({ length: 8 }, (): Array<[string, number]> => [['А', 0], ['Б', 1], ['В', 2], ['Г', 3]]),
      [['Г', 0], ['А', 1], ['Б', 2], ['В', 3]], [['Г', 0], ['А', 1], ['Б', 2], ['В', 3]],
    ];
    V.forEach((l, i) => { lives[`o${String(i).padStart(2, '0')}`] = l; });
    const ix = indexLog(mk('заказ', lives));
    expect(mainRoute(ix, 'заказ')).toEqual(['А', 'Б', 'В']);
    const labels = anomalies(ix).filter((x) => x.label.startsWith('порядок нарушен')).map((x) => x.label);
    expect(labels).toEqual([]); // «Г раньше А» — пара вне главного маршрута, не проверяется
  });

  it('M4: соседняя пара главного маршрута — нарушение ловится; пары по первым вхождениям', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = i < 2 ? [['А', 0], ['В', 1], ['Б', 2], ['В', 3]] : [['А', 0], ['Б', 1], ['В', 2]];
    const a = anomalies(indexLog(mk('заказ', lives))).find((x) => x.label === 'порядок нарушен: «В» раньше «Б»');
    expect(a?.object_ids).toEqual(['o0', 'o1']);
  });

  it('M2: A8 — только среди дошедших до финала (незавершённые без связи — цензура, не аномалия)', () => {
    const m = fixture();
    // o30 (последний) не дошёл до «отгрузить» и не связан со счётом — не A8
    m.events = m.events.filter((e) => !(e.type === 'отгрузить' && e.relationships.some((r) => r.objectId === 'o30')));
    m.objects.find((o) => o.id === 'o30')!.relationships = [];
    expect(anomalies(indexLog(m), 'заказ').some((a) => a.label === 'нет связанного «счёт»' && a.object_ids.includes('o30'))).toBe(false);
  });

  it('кэш ресурсов отдаёт копию, разный главный тип — разный ответ', () => {
    const ix = indexLog(fixture());
    resourceTypes(ix, 'заказ'); // заполнить кэш
    const r = resourceTypes(ix, 'заказ'); // из кэша
    r.push('X');
    expect(resourceTypes(ix, 'заказ')).toEqual(['кладовщик']);
    expect(resourceTypes(ix, 'кладовщик')).toEqual([]);
  });

  it('quantiles99 — та же формула, что percentile', () => {
    const xs = [5, 1, 9, 3, 3, 7, 2, 8, 0.5, 11];
    const q = quantiles99(xs);
    for (const p of [1, 25, 50, 73, 99]) expect(q[`p${p}`]).toBeCloseTo(percentile(xs, p / 100), 12);
  });

  it('longLived: живёт ≥ ½ окна — да, треть окна — нет', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'полгода', attributes: [] }, { name: 'треть', attributes: [] });
    m.objects.push({ id: 'h1', type: 'полгода', attributes: [], relationships: [] }, { id: 't1', type: 'треть', attributes: [], relationships: [] });
    m.events.push(
      { id: 'h-a', type: 'принять', time: at(0), attributes: [], relationships: [{ objectId: 'h1', qualifier: '' }] },
      { id: 'h-b', type: 'принять', time: at(90), attributes: [], relationships: [{ objectId: 'h1', qualifier: '' }] },
      { id: 't-a', type: 'принять', time: at(0), attributes: [], relationships: [{ objectId: 't1', qualifier: '' }] },
      { id: 't-b', type: 'принять', time: at(50), attributes: [], relationships: [{ objectId: 't1', qualifier: '' }] },
    );
    const ll = longLived(indexLog(m));
    expect(ll).toContain('полгода');
    expect(ll).not.toContain('треть');
  });

  it('calendar_modulated: base_params — те же числа, что подбор в рабочих часах', () => {
    const MON = Date.UTC(2026, 0, 5); const Hh = 3600e3;
    const cal = { working_weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], working_hours: [9, 10, 11, 12, 13, 14, 15, 16] };
    const t: number[] = [];
    for (let d = 0; d < 28; d++) for (const h of cal.working_hours) if (d % 7 < 5) t.push(MON + d * 24 * Hh + h * Hh);
    const d = distributionCal(t.slice(1).map((b, i) => ({ a: t[i]!, b })), cal);
    expect(d.params['base_params']).toEqual({ value_h: 1 });
    // экспоненциальные в рабочем времени: база — экспонента со средним в РАБОЧИХ часах
    const W = workingClock(cal);
    const rng = mulberry32(3);
    const arr: number[] = [MON + 9 * Hh];
    // идём по рабочему времени: шаг экспоненциальный в рабочих часах, переводим в календарный момент перебором по минутам
    let w = W(arr[0]!);
    let cur = arr[0]!;
    for (let i = 0; i < 400; i++) { w += -Math.log(1 - rng()) * 2; while (W(cur) < w) cur += 60e3; arr.push(cur); }
    const e = distributionCal(arr.slice(1).map((b, i) => ({ a: arr[i]!, b })), cal);
    expect(e.family).toBe('calendar_modulated');
    const bp = e.params['base_params'] as Record<string, number>;
    const mean = arr.slice(1).reduce((s0, b, i) => s0 + (W(b) - W(arr[i]!)), 0) / 400;
    if ('mean_h' in bp) expect(bp['mean_h']).toBeCloseTo(mean, 6);
    else { expect(Math.exp(bp['mu']! + bp['sigma']! ** 2 / 2)).toBeCloseTo(mean, 6); }
  });

  it('A9: исполнитель — объект типа-ресурса (без атрибута resource)', () => {
    const m = fixture(40);
    // «отгрузить» делает другой кладовщик k3/k4 (не тот, что проверял), кроме o7
    m.objects.push({ id: 'k3', type: 'кладовщик', attributes: [], relationships: [] }, { id: 'k4', type: 'кладовщик', attributes: [], relationships: [] });
    for (const e of m.events) {
      if (e.type !== 'отгрузить') continue;
      const i = Number(e.relationships[0]!.objectId.slice(1));
      if (i === 7) continue;
      e.relationships = e.relationships.map((r) => (r.objectId === 'k1' || r.objectId === 'k2' ? { objectId: i % 2 === 0 ? 'k3' : 'k4', qualifier: '' } : r));
    }
    // раунд 8: исполнитель-объект — только подтверждённого типа
    expect(anomalies(indexLog(m), 'заказ').some((x) => x.label.startsWith('один исполнитель'))).toBe(false);
    const a = anomalies(indexLog(m), 'заказ', ['кладовщик']).find((x) => x.label === 'один исполнитель на «отгрузить» и «проверить»');
    expect(a?.object_ids).toEqual(['o7']);
    expect(anomalies(indexLog(m), 'заказ', ['кладовщик']).some((x) => x.object_type === 'кладовщик' && x.label.startsWith('один исполнитель'))).toBe(false);
  });
});

describe('замки по выжившим мутациям раунда 6', () => {
  const E = (id: string, type: string, h: number, ids: string[], attrs: Array<{ name: string; value: string }> = []) => ({ id, type, time: at(h), attributes: attrs, relationships: ids.map((objectId) => ({ objectId, qualifier: '' })) });
  /** 25 товаров-справочников: живут весь лог, соседей нет (не ресурс), X ×6, потом Y ×6 (многократно); у двух — Y раньше X */
  function withCatalog(): Ocel {
    const m = fixture();
    m.objectTypes.push({ name: 'товар', attributes: [] });
    m.eventTypes.push({ name: 'X', attributes: [] }, { name: 'Y', attributes: [] });
    for (let p = 0; p < 25; p++) {
      m.objects.push({ id: `p${p}`, type: 'товар', attributes: [], relationships: [] });
      const [early, late] = p < 2 ? ['Y', 'X'] : ['X', 'Y'];
      for (let r = 0; r < 6; r++) m.events.push(E(`p${p}e${r}`, early, 0.1 + r * 0.1, [`p${p}`]), E(`p${p}l${r}`, late, 140 + r * 0.1, [`p${p}`]));
    }
    return m;
  }

  it('справочник без соседей (не ресурс, но долгоживущий) — «не случай»: без цикла, «повтора», порядка; контроль — без главного типа видны', () => {
    const ix = indexLog(withCatalog());
    expect(resourceTypes(ix, 'заказ')).not.toContain('товар');
    expect(nonCaseTypes(ix, 'заказ').has('товар')).toBe(true);
    expect(loops(ix, 'заказ').some((l) => l.object_type === 'товар')).toBe(false);
    const an = anomalies(ix, 'заказ').filter((a) => a.object_type === 'товар');
    expect(an.some((a) => a.label.startsWith('повтор') || a.label.startsWith('порядок'))).toBe(false);
    const ctrl = anomalies(ix).filter((a) => a.object_type === 'товар');
    // контроль по «повтору» снят (повтор у всех товаров — норма, Н30-5); по порядку (2 из 25) — остаётся
    expect(ctrl.some((a) => a.label.startsWith('порядок'))).toBe(true);
  });

  it('главный тип «не случаем» не становится, даже если живёт долго', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = i < 3 ? [['А', i * 0.1], ['Б', 100 + i * 0.1], ['Б', 101 + i * 0.1]] : [['А', i * 0.1], ['Б', 100 + i * 0.1]];
    const ix = indexLog(mk('заказ', lives));
    expect(longLived(ix)).toContain('заказ');
    expect(nonCaseTypes(ix, 'заказ').has('заказ')).toBe(false);
    expect(loops(ix, 'заказ').map((l) => l.id)).toContain('rework:заказ:Б');
  });

  it('calendar_modulated с логнормальной базой: exp(mu + σ²/2) = среднее в рабочих часах', () => {
    const MON = Date.UTC(2026, 0, 5); const Hh = 3600e3;
    const cal = { working_weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'], working_hours: [9, 10, 11, 12, 13, 14, 15, 16] };
    const W = workingClock(cal);
    const rng = mulberry32(11);
    const z = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
    const arr: number[] = [MON + 9 * Hh];
    let w = W(arr[0]!);
    let cur = arr[0]!;
    for (let i = 0; i < 400; i++) { w += Math.exp(0.3 + 0.9 * z()); while (W(cur) < w) cur += 30e3; arr.push(cur); }
    const d = distributionCal(arr.slice(1).map((b, i) => ({ a: arr[i]!, b })), cal);
    expect(d.family).toBe('calendar_modulated');
    expect(d.params['base_family']).toBe('lognormal');
    const bp = d.params['base_params'] as { mu: number; sigma: number };
    const mean = arr.slice(1).reduce((s0, b, i) => s0 + (W(b) - W(arr[i]!)), 0) / 400;
    expect(Math.exp(bp.mu + bp.sigma ** 2 / 2)).toBeCloseTo(mean, 1);
  });

  it('A9: типы-ресурсы как «случаи» не проверяются', () => {
    const m = fixture(120);
    m.objects = m.objects.filter((o) => o.type !== 'кладовщик');
    for (let j = 0; j < 24; j++) m.objects.push({ id: `k${j}`, type: 'кладовщик', attributes: [], relationships: [] });
    for (const e of m.events) {
      const o = e.relationships.find((r) => /^o\d+$/.test(r.objectId));
      if (o === undefined) continue;
      const i = Number(o.objectId.slice(1));
      e.relationships = e.relationships.filter((r) => !/^k\d+$/.test(r.objectId));
      if (e.type !== 'принять') e.relationships.push({ objectId: `k${i % 24}`, qualifier: '' });
      e.attributes = [{ name: 'resource', value: e.type === 'проверить' ? `P${i % 2}` : e.type === 'отгрузить' ? (i === 7 ? 'P1' : 'S') : 'R' }];
    }
    const ix = indexLog(m);
    expect(resourceTypes(ix, 'заказ')).toContain('кладовщик');
    const an = anomalies(ix, 'заказ');
    expect(an.find((a) => a.object_type === 'заказ' && a.label === 'один исполнитель на «отгрузить» и «проверить»')?.object_ids).toEqual(['o7']);
    expect(an.some((a) => a.object_type === 'кладовщик' && a.label.startsWith('один исполнитель'))).toBe(false);
  });

  it('выход: служебные — пусто даже при исполнителе, похожем на робота', () => {
    const m = fixture();
    for (const e of m.events) e.attributes = [{ name: 'resource', value: e.type === 'принять' ? 'robot-intake' : 'Анна' }];
    const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
    const out = examOutput(m, rep, { log: 'синтетика', commit: 'x', input: 'mem' });
    expect(out['8_people']!.resources).toContain('robot-intake');
    expect(out['8_people']!.service_accounts).toEqual([]);
  });
});

describe('раунд 7 (ревью раунда 6)', () => {
  it('H-1: долгоживущий, но НЕ многократный тип-случай (счёт с долгой отсрочкой) — случай: повторы, порядок, цикл, ожидания видны', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = [['А', i], ['Б', i + 1]];
    const m = mk('позиция', lives);
    m.objectTypes.push({ name: 'счёт', attributes: [] });
    m.eventTypes.push({ name: 'выставить', attributes: [] }, { name: 'напомнить', attributes: [] }, { name: 'оплатить', attributes: [] });
    for (let k = 0; k < 25; k++) {
      m.objects.push({ id: `s${k}`, type: 'счёт', attributes: [], relationships: [] });
      const t0 = k * 0.2;
      const ev = (id: string, type: string, h: number) => m.events.push({ id, type, time: at(h), attributes: [], relationships: [{ objectId: `s${k}`, qualifier: '' }] });
      if (k < 2) { ev(`s${k}c`, 'оплатить', t0); ev(`s${k}a`, 'выставить', t0 + 1); ev(`s${k}b`, 'напомнить', t0 + 2); } else {
        ev(`s${k}a`, 'выставить', t0); ev(`s${k}b`, 'напомнить', t0 + 10);
        if (k % 5 === 0) ev(`s${k}b2`, 'напомнить', t0 + 12);
        ev(`s${k}c`, 'оплатить', t0 + 25);
      }
    }
    const ix = indexLog(m);
    expect(longLived(ix)).toContain('счёт');
    expect(nonCaseTypes(ix, 'позиция').has('счёт')).toBe(false);
    const an = anomalies(ix, 'позиция').filter((a) => a.object_type === 'счёт');
    expect(an.some((a) => a.label === 'повтор «напомнить»')).toBe(true);
    expect(an.some((a) => a.label.startsWith('порядок нарушен'))).toBe(true);
    expect(loops(ix, 'позиция').map((l) => l.id)).toContain('rework:счёт:напомнить');
  });

  it('M-1: у «не случая» аномалий нет вовсе (ни ожиданий, ни щупалец, ни незавершённых, ни кратности, ни A8)', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = [['А', i], ['Б', i + 1]];
    const m = mk('заказ', lives);
    m.objectTypes.push({ name: 'товар', attributes: [] });
    m.eventTypes.push({ name: 'X', attributes: [] }, { name: 'Y', attributes: [] }, { name: 'Z', attributes: [] });
    for (let p = 0; p < 25; p++) {
      m.objects.push({ id: `p${p}`, type: 'товар', attributes: [], relationships: [] });
      for (let r = 0; r < 12; r++) m.events.push({ id: `p${p}r${r}`, type: p === 3 && r === 5 ? 'Z' : r % 2 === 0 ? 'X' : 'Y', time: at(r * 2.5), attributes: [], relationships: [{ objectId: `p${p}`, qualifier: '' }] });
    }
    const ix = indexLog(m);
    expect(nonCaseTypes(ix, 'заказ').has('товар')).toBe(true);
    expect(anomalies(ix, 'заказ').filter((a) => a.object_type === 'товар')).toEqual([]);
    expect(anomalies(ix).filter((a) => a.object_type === 'товар').length).toBeGreaterThan(0); // контроль
  });

  it('L-1: A3 — повтор шага в главном маршруте не подряд даёт одну запись', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 27; i++) lives[`o${i}`] = i < 2 ? [['B', 0], ['A', 1], ['B', 2]] : [['A', 0], ['B', 1], ['A', 2], ['B', 3]];
    const a = anomalies(indexLog(mk('заказ', lives))).filter((x) => x.label === 'порядок нарушен: «B» раньше «A»');
    expect(a).toHaveLength(1);
  });
});

describe('раунд 7: сборка выхода — разделы против прямых вызовов (граница окна меняет ответ)', () => {
  /** поступления: первые 20 — каждый час, после — каждые 10 ч (граница 70 % меняет статистику) */
  function build(): Ocel {
    const lives: Record<string, Array<[string, number]>> = {};
    let t = 0;
    for (let i = 0; i < 40; i++) { lives[`o${String(i).padStart(2, '0')}`] = [['принять', t], ['проверить', t + 0.5 + (i % 3)], ['отгрузить', t + 4 + (i % 5)]]; t += i < 20 ? 1 : 10; }
    const m = mk('заказ', lives);
    // исполнители — «кладовщики» k0..k5: на «проверить»/«отгрузить», весь лог
    m.objectTypes.push({ name: 'кладовщик', attributes: [] });
    for (let k = 0; k < 6; k++) m.objects.push({ id: `k${k}`, type: 'кладовщик', attributes: [], relationships: [] });
    m.events.forEach((e, i) => { if (e.type !== 'принять') e.relationships.push({ objectId: `k${i % 6}`, qualifier: '' }); });
    return m;
  }
  const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };

  it('каждый раздел = прямой вызов с границей окна', () => {
    const m = build();
    const out = examOutput(m, rep, { log: 'синтетика', commit: 'x', input: 'mem' }, { main_object_type: 'заказ', non_case_types: ['кладовщик'] });
    const ix = indexLog(m);
    const cut = cutoffOf(ix, 0.7);
    const ia = interarrivals(ix, 'заказ', cut);
    expect(ia.length).toBeLessThan(interarrivals(ix, 'заказ').length); // граница режет
    expect(out['3_params'].arrival!.interarrival_h.mean).toBeCloseTo(ia.reduce((a, b) => a + b, 0) / ia.length, 12);
    expect(out['3_params'].arrival!.object_type).toBe('заказ'); // литерал, не зеркало вызова (ревью)
    const wb = waitsBefore(ix, 'заказ', cut);
    const check = out['3_params'].activities!.find((a) => a.object_type === 'заказ' && a.activity === 'проверить')!;
    expect(check.wait_before_h.mean).toBeCloseTo(wb.get('проверить')!.reduce((a, b) => a + b.h, 0) / wb.get('проверить')!.length, 12);
    expect(out['3_params'].activities!.map((a) => `${a.object_type}:${a.activity}`)).toEqual(['заказ:отгрузить', 'заказ:проверить']);
    expect(out['3_params'].calendar).toEqual(calendar(ix, cut));
    // раунд 8: без подтверждённого списка мощностей нет, эвристика — только кандидаты; с подтверждением — есть
    expect(out['3_params'].capacities).toEqual([]);
    expect(out['8_people']!.resource_type_candidates).toEqual(['кладовщик']);
    expect(out['8_people']!.resources).toEqual([]);
    const conf = examOutput(m, rep, { log: 'синтетика', commit: 'x', input: 'mem' }, { main_object_type: 'заказ', resource_types: ['кладовщик'] });
    expect(conf['3_params'].capacities).toEqual([{ resource: 'кладовщик', count: 4 }]); // на шагах «проверить»/«отгрузить» — k1, k2, k4, k5
    expect(conf['8_people']!.resources).toEqual(['k1', 'k2', 'k4', 'k5']);
    expect(out['4_bottlenecks']!.map((b) => b.load)).toEqual(bottlenecks(ix, 'заказ', cut).map((b) => b.load));
    expect(out['6_replay']!.per_type['кладовщик']).toEqual(replay(ix, 'кладовщик', 1));
    expect(out['6_replay']!.per_type['заказ']).toEqual(replay(ix, 'заказ', 1));
    const runs = out['7_stability']!.runs;
    expect(runs.map((r) => r.sample_fraction)).toEqual([1, 1, 1, 1, 1, 0.8]);
    expect(runs.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(runs[5]!.metrics.throughput_per_week).toBeLessThan(runs[0]!.metrics.throughput_per_week);
  });
});

describe('замки по выжившим мутациям раунда 7', () => {
  const E = (id: string, type: string, h: number, ids: string[]) => ({ id, type, time: at(h), attributes: [], relationships: ids.map((objectId) => ({ objectId, qualifier: '' })) });

  it('главный тип не «не случай», даже если долгоживущий И многократный: его повторный цикл виден', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 25; i++) lives[`a${i}`] = Array.from({ length: 12 }, (_, r): [string, number] => [r % 2 === 0 ? 'вход' : 'выход', r * 10 + i * 0.01]);
    const ix = indexLog(mk('аккаунт', lives));
    expect(longLived(ix)).toContain('аккаунт');
    expect(nonCaseTypes(ix, 'аккаунт').has('аккаунт')).toBe(false);
    expect(loops(ix, 'аккаунт').map((l) => l.id)).toContain('rework:аккаунт:вход');
  });

  /** справочник «товар» (долгоживущий, многократный) со связями O2O к «поставщику»: у p1 — два поставщика, у p2 — ни одного */
  function catalogWithSuppliers(): Ocel {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = [['А', i], ['Б', i + 1]];
    const m = mk('заказ', lives);
    m.objectTypes.push({ name: 'товар', attributes: [] }, { name: 'поставщик', attributes: [] });
    m.eventTypes.push({ name: 'X', attributes: [] }, { name: 'Y', attributes: [] });
    m.objects.push({ id: 's1', type: 'поставщик', attributes: [], relationships: [] }, { id: 's2', type: 'поставщик', attributes: [], relationships: [] });
    for (let p = 0; p < 25; p++) {
      const rel = p === 2 ? [] : p === 1 ? [{ objectId: 's1', qualifier: '' }, { objectId: 's2', qualifier: '' }] : [{ objectId: 's1', qualifier: '' }];
      m.objects.push({ id: `p${p}`, type: 'товар', attributes: [], relationships: rel });
      for (let r = 0; r < 12; r++) m.events.push(E(`p${p}r${r}`, r < 6 ? 'X' : 'Y', r * 2.5, [`p${p}`]));
    }
    return m;
  }

  it('у «не случая» нет ни «кратности», ни «нет связанного»; контроль без главного типа — есть оба', () => {
    const ix = indexLog(catalogWithSuppliers());
    expect(nonCaseTypes(ix, 'заказ').has('товар')).toBe(true);
    const an = anomalies(ix, 'заказ').filter((a) => a.object_type === 'товар');
    expect(an).toEqual([]);
    const ctrl = anomalies(ix).filter((a) => a.object_type === 'товар').map((a) => a.label);
    expect(ctrl).toContain('у «товар» несколько «поставщик» при норме один');
    expect(ctrl).toContain('нет связанного «поставщик»');
  });

  it('A4: ровно 20 дошедших до финала — уже проверяется', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 20; i++) lives[`o${i}`] = i === 0 ? [['А', 0], ['Б', 1], ['В', 2]] : [['А', 0], ['Б', 1]];
    expect(anomalies(indexLog(mk('заказ', lives))).find((a) => a.label === 'шаг после закрытия «Б»')?.object_ids).toEqual(['o0']);
  });

  it('A8: «дошёл до финала» — финал был, даже если после него что-то ещё', () => {
    const m = fixture(25);
    m.eventTypes.push({ name: 'доп', attributes: [] });
    m.objects.find((o) => o.id === 'o9')!.relationships = [];
    const ship = m.events.find((e) => e.type === 'отгрузить' && e.relationships.some((r) => r.objectId === 'o9'))!;
    ship.relationships = ship.relationships.filter((r) => r.objectId !== 'i9');
    m.events.push(E('o9-doп', 'доп', 9 * 5 - 5 + 4.5, ['o9']));
    expect(anomalies(indexLog(m), 'заказ').find((a) => a.label === 'нет связанного «счёт»' && a.object_type === 'заказ')?.object_ids).toEqual(['o9']);
  });

  it('выход: входящий поток — по логу ДО границы окна (связь после границы не влияет)', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'заявка', attributes: [] });
    m.eventTypes.push({ name: 'создать заявку', attributes: [] });
    for (const o of m.objects.filter((x) => x.type === 'заказ')) {
      const zid = `z-${o.id}`;
      m.objects.push({ id: zid, type: 'заявка', attributes: [], relationships: [] });
      const acc = m.events.find((e) => e.type === 'принять' && e.relationships.some((r) => r.objectId === o.id))!;
      m.events.push({ id: `zc${o.id}`, type: 'создать заявку', time: new Date(Date.parse(acc.time) - 3600e3).toISOString(), attributes: [], relationships: [{ objectId: zid, qualifier: '' }] });
      // связь — сразу после границы окна (≈104 ч): заявки не становятся долгоживущими (медиана жизни ≈37 ч)
      m.events.push({ id: `zl${o.id}`, type: 'создать заявку', time: at(106), attributes: [], relationships: [{ objectId: zid, qualifier: '' }, { objectId: o.id, qualifier: '' }] });
    }
    const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
    expect(entryType(indexLog(m), 'заказ')).toBe('заявка'); // по всему логу — заявка
    expect(examOutput(m, rep, { log: 'синтетика', commit: 'x', input: 'mem' }, { main_object_type: 'заказ', resource_types: ['кладовщик'] })['3_params'].arrival!.object_type).toBe('заказ');
  });
});

describe('замки по выжившим мутациям раунда 8', () => {
  it('A9: подтверждённый тип-ресурс как «случай» не проверяется, даже если сам по себе он случай (короткий, не многократный)', () => {
    const m = fixture(30);
    m.objectTypes.push({ name: 'бригада', attributes: [] });
    for (const e of m.events) {
      const i = Number(e.relationships[0]!.objectId.slice(1));
      if (e.type !== 'принять') {
        if (!m.objects.some((o) => o.id === `b${i}`)) m.objects.push({ id: `b${i}`, type: 'бригада', attributes: [], relationships: [] });
        e.relationships.push({ objectId: `b${i}`, qualifier: '' });
      }
      e.attributes = [{ name: 'resource', value: e.type === 'проверить' ? (i === 7 ? 'P' : 'Q') : 'P' }];
    }
    const ix = indexLog(m);
    expect(nonCaseTypes(ix, 'заказ').has('бригада')).toBe(false); // по форме — случай
    const ctrl = anomalies(ix, 'заказ').filter((a) => a.object_type === 'бригада' && a.label.startsWith('один исполнитель'));
    expect(ctrl.length).toBeGreaterThan(0); // без подтверждения — проверяется как случай
    expect(anomalies(ix, 'заказ', ['бригада']).some((a) => a.object_type === 'бригада' && a.label.startsWith('один исполнитель'))).toBe(false);
  });

  it('выход: подтверждённые типы-ресурсы доходят до A9 (исполнитель-объект)', () => {
    const m = fixture(40);
    m.objects.push({ id: 'k3', type: 'кладовщик', attributes: [], relationships: [] }, { id: 'k4', type: 'кладовщик', attributes: [], relationships: [] });
    for (const e of m.events) {
      if (e.type !== 'отгрузить') continue;
      const i = Number(e.relationships[0]!.objectId.slice(1));
      if (i === 7) continue;
      e.relationships = e.relationships.map((r) => (r.objectId === 'k1' || r.objectId === 'k2' ? { objectId: i % 2 === 0 ? 'k3' : 'k4', qualifier: '' } : r));
    }
    const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
    const out = examOutput(m, rep, { log: 'синтетика', commit: 'x', input: 'mem' }, { main_object_type: 'заказ', resource_types: ['кладовщик'] });
    expect(out['5_anomalies']!.find((a) => a.label === 'один исполнитель на «отгрузить» и «проверить»')?.object_ids).toEqual(['o7']);
    const none = examOutput(m, rep, { log: 'синтетика', commit: 'x', input: 'mem' }, { main_object_type: 'заказ' });
    expect(none['5_anomalies']!.some((a) => a.label.startsWith('один исполнитель'))).toBe(false);
  });

  it('выход: служебные — из подтверждённого списка', () => {
    const m = fixture();
    for (const e of m.events) e.attributes = [{ name: 'resource', value: e.type === 'принять' ? 'robot-intake' : 'Анна' }];
    const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
    expect(examOutput(m, rep, { log: 'синтетика', commit: 'x', input: 'mem' }, { main_object_type: 'заказ', service_accounts: ['robot-intake'] })['8_people']!.service_accounts).toEqual(['robot-intake']);
  });
});

describe('ревью раундов 7–8: правки Н30-5, Н30-6 и выжившие мутации', () => {
  it('Н30-5: находка у большинства объектов типа — не аномалия (повтор у 60 %), у меньшинства — аномалия (у 20 %)', () => {
    const mkRep = (k: number) => {
      const lives: Record<string, Array<[string, number]>> = {};
      for (let i = 0; i < 25; i++) lives[`o${i}`] = i < k ? [['А', i], ['Б', i + 0.5], ['Б', i + 0.7]] : [['А', i], ['Б', i + 0.5]];
      return anomalies(indexLog(mk('заказ', lives))).some((a) => a.label === 'повтор «Б»');
    };
    expect(mkRep(15)).toBe(false);
    expect(mkRep(5)).toBe(true);
    expect(mkRep(12)).toBe(true); // 12 из 25 < 50 %
    expect(mkRep(13)).toBe(false); // 13 из 25 ≥ 50 %
  });

  it('Н30-6: подтверждённый тип-ресурс — «не случай»: без повторного цикла и аномалий', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = [['А', i], ['Б', i + 1]];
    const m = mk('заказ', lives);
    m.objectTypes.push({ name: 'рейс', attributes: [] });
    // 25 рейсов-«случаев» по форме (короткие, не многократные); у 3 — повтор «погрузить»
    for (let r = 0; r < 25; r++) {
      m.objects.push({ id: `r${r}`, type: 'рейс', attributes: [], relationships: [] });
      const ev = (id: string, h: number) => m.events.push({ id, type: 'погрузить', time: at(h), attributes: [], relationships: [{ objectId: `r${r}`, qualifier: '' }] });
      ev(`r${r}a`, r); if (r < 3) ev(`r${r}b`, r + 0.2);
    }
    m.eventTypes.push({ name: 'погрузить', attributes: [] });
    const ix = indexLog(m);
    expect(loops(ix, 'заказ').map((l) => l.id)).toContain('rework:рейс:погрузить'); // без подтверждения — случай
    expect(loops(ix, 'заказ', ['рейс']).some((l) => l.object_type === 'рейс')).toBe(false);
    expect(anomalies(ix, 'заказ', ['рейс']).some((a) => a.object_type === 'рейс')).toBe(false);
    expect(nonCaseTypes(ix, 'заказ', ['рейс']).has('рейс')).toBe(true);
  });

  it('L-3: опечатка в подтверждённом списке ресурсов или главный тип в нём — громкая ошибка', () => {
    const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
    // контракт входа (после ФИНАЛА-3): выход собирается; опечатка — предупреждение, главный тип в списке — ошибка уровня 2
    const typo = examOutput(fixture(), rep, { log: 'с', commit: 'x', input: 'mem' }, { main_object_type: 'заказ', resource_types: ['кладовщек'] });
    expect(typo.input_check.warnings.join(' ')).toMatch(/в логе нет типа «кладовщек»/);
    const self = examOutput(fixture(), rep, { log: 'с', commit: 'x', input: 'mem' }, { main_object_type: 'заказ', resource_types: ['заказ'] });
    expect(self.input_check.errors.join(' ')).toMatch(/главный тип/);
    expect(self['5_anomalies']).toBeNull();
  });

  it('многократность: граница 5 по медиане объектов — ровно 5 — «не случай», 4.5 — случай; медиана, а не нижний квартиль', () => {
    const build = (perObj: (p: number) => number) => {
      const lives: Record<string, Array<[string, number]>> = {};
      for (let i = 0; i < 30; i++) lives[`o${i}`] = [['А', i], ['Б', i + 1]];
      const m = mk('заказ', lives);
      m.objectTypes.push({ name: 'справка', attributes: [] });
      m.eventTypes.push({ name: 'X', attributes: [] }, { name: 'Y', attributes: [] });
      for (let p = 0; p < 20; p++) {
        m.objects.push({ id: `s${p}`, type: 'справка', attributes: [], relationships: [] });
        const n = perObj(p); // событий у объекта при 2 шагах
        for (let r = 0; r < n; r++) m.events.push({ id: `s${p}r${r}`, type: r % 2 === 0 ? 'X' : 'Y', time: at((r / (n - 1)) * 29), attributes: [], relationships: [{ objectId: `s${p}`, qualifier: '' }] });
      }
      return nonCaseTypes(indexLog(m), 'заказ').has('справка');
    };
    expect(build(() => 10)).toBe(true); // 10 / 2 = 5
    expect(build(() => 9)).toBe(false); // 9 / 2 = 4.5
    expect(build((p) => (p < 12 ? 10 : 9))).toBe(true); // медиана 5; нижний квартиль был бы 4.5
  });

  it('входящий поток: долгоживущий НЕмногократный тип (договор до и после) — не кандидат', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'договор', attributes: [] });
    m.eventTypes.push({ name: 'подписать', attributes: [] }, { name: 'закрыть', attributes: [] });
    for (const o of m.objects.filter((x) => x.type === 'заказ')) {
      const d = `d-${o.id}`;
      m.objects.push({ id: d, type: 'договор', attributes: [], relationships: [{ objectId: o.id, qualifier: '' }] });
      m.events.push({ id: `${d}a`, type: 'подписать', time: at(-1), attributes: [], relationships: [{ objectId: d, qualifier: '' }] });
      m.events.push({ id: `${d}b`, type: 'закрыть', time: at(149), attributes: [], relationships: [{ objectId: d, qualifier: '' }] });
    }
    const ix = indexLog(m);
    expect(longLived(ix)).toContain('договор');
    expect(nonCaseTypes(ix, 'заказ').has('договор')).toBe(false); // не многократный
    expect(entryType(ix, 'заказ')).toBe('заказ'); // долгоживущий — не «поступает»
  });
});

describe('замки после Н30-5 (находка у большинства отсекается): сцены с долей нарушителей между порогом детектора и 50 %', () => {
  it('A3: порядок соблюдён у 70 % — не норма (порог 90 %), нарушение у 30 % — не аномалия', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = i < 9 ? [['Б', 0], ['А', 1]] : [['А', 0], ['Б', 1]];
    expect(anomalies(indexLog(mk('заказ', lives))).some((a) => a.label.startsWith('порядок нарушен'))).toBe(false);
  });

  it('кратность: «ровно один» у 75 % — не норма (порог 90 %), у 25 % с двумя — не аномалия', () => {
    const m = fixture(40);
    for (let i = 1; i <= 10; i++) { m.objects.push({ id: `i${i}x`, type: 'счёт', attributes: [], relationships: [] }); m.objects.find((o) => o.id === `o${i}`)!.relationships.push({ objectId: `i${i}x`, qualifier: '' }); }
    expect(anomalies(indexLog(m), 'заказ').some((a) => a.label === 'у «заказ» несколько «счёт» при норме один')).toBe(false);
  });

  it('щупальце: шаг главного маршрута, который есть лишь у 40 % объектов, щупальцем не зовётся', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    let k = 0;
    const add = (n: number, r: Array<[string, number]>) => { for (let i = 0; i < n; i++) lives[`o${k++}`] = r; };
    add(12, [['А', 0], ['Б', 1]]); add(10, [['А', 0], ['В', 1]]); add(8, [['А', 0], ['Г', 1]]);
    const ix = indexLog(mk('заказ', lives));
    expect(mainRoute(ix, 'заказ')).toEqual(['А', 'Б']);
    const labels = anomalies(ix).map((a) => a.label);
    expect(labels).not.toContain('щупальце: «Б» вне главного маршрута');
    expect(labels).toContain('щупальце: «Г» вне главного маршрута'); // контроль: 8 из 30
  });

  it('выход: подтверждённый тип-ресурс — без повторного цикла в 8_loops', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = [['А', i], ['Б', i + 1]];
    const m = mk('заказ', lives);
    m.objectTypes.push({ name: 'рейс', attributes: [] });
    m.eventTypes.push({ name: 'погрузить', attributes: [] });
    for (let r = 0; r < 25; r++) {
      m.objects.push({ id: `r${r}`, type: 'рейс', attributes: [], relationships: [] });
      m.events.push({ id: `r${r}a`, type: 'погрузить', time: at(r), attributes: [], relationships: [{ objectId: `r${r}`, qualifier: '' }] });
      if (r < 3) m.events.push({ id: `r${r}b`, type: 'погрузить', time: at(r + 0.2), attributes: [], relationships: [{ objectId: `r${r}`, qualifier: '' }] });
    }
    const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
    expect(examOutput(m, rep, { log: 'с', commit: 'x', input: 'mem' }, { main_object_type: 'заказ' })['8_loops']!.map((l) => l.id)).toContain('rework:рейс:погрузить');
    expect(examOutput(m, rep, { log: 'с', commit: 'x', input: 'mem' }, { main_object_type: 'заказ', resource_types: ['рейс'] })['8_loops']!.some((l) => l.object_type === 'рейс')).toBe(false);
  });
});
