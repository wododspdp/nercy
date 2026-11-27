/** Map from a log and automatic distribution fitting — acceptance checks on synthetic data. */
import { describe, it, expect } from 'vitest';
import { mulberry32, sample } from '@ops/core';
import type { Ocel } from './ocel.js';
import { logMap, fitDistribution, ksCritical, suggestRouteSelection, routePredicate } from './log-map.js';

/** Log: 100 cases; a route is given as a list of steps, one event per hour, start time by case number. */
function logOf(routes: string[][], gapH: (k: number, i: number) => number = () => 1): Ocel {
  const acts = [...new Set(routes.flat())].sort();
  const events: Ocel['events'] = [];
  routes.forEach((r, k) => {
    let t = Date.UTC(2026, 8, 1) + k * 3600e3;
    r.forEach((a, i) => {
      t += gapH(k, i) * 3600e3;
      events.push({ id: `e${k}-${i}`, type: a, time: new Date(t).toISOString(), attributes: [], relationships: [{ objectId: `c${String(k).padStart(3, '0')}`, qualifier: '' }] });
    });
  });
  return {
    objectTypes: [{ name: 'заявка', attributes: [] }],
    eventTypes: acts.map((name) => ({ name, attributes: [] })),
    objects: routes.map((_, k) => ({ id: `c${String(k).padStart(3, '0')}`, type: 'заявка', attributes: [], relationships: [] })),
    events,
  };
}

const MAIN = ['приём', 'проверка', 'сборка', 'выдача'];

describe('Ф9: карта из лога', () => {
  it('DoD: известная доля магистрали 70 % = ручной подсчёт; щупальца, возвраты, пропуски, без финала', () => {
    const routes: string[][] = [
      ...Array.from({ length: 70 }, () => MAIN),
      ...Array.from({ length: 15 }, () => ['приём', 'проверка', 'доработка', 'проверка', 'сборка', 'выдача']), // return
      ...Array.from({ length: 10 }, () => ['приём', 'сборка', 'выдача']), // check skipped
      ...Array.from({ length: 3 }, () => ['приём', 'проверка']), // no final step
      ...Array.from({ length: 2 }, () => ['приём', 'проверка', 'сборка', 'выдача', 'претензия']), // после финала
    ];
    const m = logMap(logOf(routes), 'заявка');
    expect(m.cases).toBe(100);
    expect(m.mainline).toEqual(MAIN);
    expect(m.mainlineShare).toBe(0.7);
    expect(m.tentacles.map((t) => [t.count, t.divergeAt, t.significant])).toEqual([[15, 2, true], [10, 1, true], [3, 2, false], [2, 4, false]]);
    expect(Object.keys(m.returns)).toHaveLength(15);
    expect(Object.values(m.returns)[0]).toEqual(['проверка']);
    expect(Object.keys(m.skips)).toHaveLength(13); // 10 without the check + 3 without assembly and handover
    expect(m.unfinished).toHaveLength(3); // truncated; "complaint after handover" did reach the final step — a tentacle, not a truncation
  });

  it('порог существенности ровно 5 % — существенно; ответвление на первом шаге — с 0', () => {
    const routes = [
      ...Array.from({ length: 90 }, () => MAIN),
      ...Array.from({ length: 5 }, () => ['звонок', 'приём', 'проверка', 'сборка', 'выдача']),
      ...Array.from({ length: 5 }, () => ['приём', 'проверка', 'сборка']),
    ];
    const m = logMap(logOf(routes), 'заявка');
    const call = m.tentacles.find((t) => t.route[0] === 'звонок')!;
    expect(call.divergeAt).toBe(0);
    expect(call.significant).toBe(true);
  });

  it('ревью: случаи без событий — отдельно, не в знаменателе и не щупальце', () => {
    const lg = logOf([MAIN, MAIN]);
    lg.objects.push({ id: 'пустой', type: 'заявка', attributes: [], relationships: [] });
    const m = logMap(lg, 'заявка');
    expect(m.cases).toBe(2);
    expect(m.noEvents).toEqual(['пустой']);
    expect(m.mainlineShare).toBe(1);
    expect(m.tentacles).toEqual([]);
    expect(m.unfinished).toEqual([]);
  });

  it('тёмное время: промежуток длиннее порога — назван по случаю', () => {
    const m = logMap(logOf([MAIN, MAIN], (k, i) => (k === 1 && i === 2 ? 30 : 1)), 'заявка');
    expect(m.dark).toEqual({ c001: [30 * 3600e3] });
  });

  it('громко: нет случаев, нет событий', () => {
    expect(() => logMap(logOf([MAIN]), 'рейс')).toThrow(/случаев/);
    const empty = logOf([MAIN]);
    empty.events = [];
    expect(() => logMap(empty, 'заявка')).toThrow(/ни одного события/);
  });
});

describe('Ф9: автоподбор распределения', () => {
  const draw = (d: Parameters<typeof sample>[0], n: number, seed: number): number[] => {
    const rng = mulberry32(seed);
    return Array.from({ length: n }, () => sample(d, rng));
  };

  it('DoD: синтетика с известным распределением — возвращает его, KS в допуске', () => {
    for (const seed of [1, 2, 3]) {
      const e = fitDistribution(draw({ kind: 'exponential', mean: 5 }, 2000, seed));
      expect(e[0]!.kind).toBe('exponential');
      expect(e[0]!.ks).toBeLessThan(ksCritical(2000));
      expect(e[0]!.mean).toBeCloseTo(5, 0);
      const l = fitDistribution(draw({ kind: 'lognormal', mean: 3, cv: 0.4 }, 2000, seed));
      expect(l[0]!.kind).toBe('lognormal');
      expect(l[0]!.ks).toBeLessThan(ksCritical(2000));
      expect(l[0]!.cv).toBeCloseTo(0.4, 1);
      // mean, not median: the sample mean spread is ~0.03, the median e^μ ≈ 2.79 is distinguishable
      expect(Math.abs(l[0]!.mean - 3)).toBeLessThan(0.12);
    }
    expect(fitDistribution(Array.from({ length: 30 }, () => 7))[0]).toMatchObject({ kind: 'deterministic', mean: 7, ks: 0 });
  });

  it('ревью: лучший ≠ подходящий — «fits» по критическому KS; почти-постоянные — константа', () => {
    const half = [...Array.from({ length: 50 }, () => 0), ...Array.from({ length: 50 }, (_, i) => 1 + i)];
    const f = fitDistribution(half);
    expect(f[0]!.fits).toBe(false);
    const near = [...Array.from({ length: 19 }, () => 10), 10.000000001];
    expect(fitDistribution(near)[0]!.kind).toBe('deterministic');
  });

  it('громко: мало данных, отрицательное время', () => {
    expect(() => fitDistribution([1, 2, 3])).toThrow(/≥ 20/);
    expect(() => fitDistribution([...Array.from({ length: 25 }, () => 1), -1])).toThrow(/отрицательное/);
  });
});

describe('У6 (владелец 29.09): маршрут — по выбранным событиям, остальные — атрибуты случая', () => {
  const ev = (id: string, type: string, t: number, c: string) => ({ id, type, time: new Date(Date.UTC(2026, 8, 1, 0, t)).toISOString(), attributes: [], relationships: [{ objectId: c, qualifier: '' }] });
  const obj = (id: string) => ({ id, type: 'случай', attributes: [], relationships: [] });
  const log = (types: string[][]): Ocel => ({
    objectTypes: [{ name: 'случай', attributes: [] }], eventTypes: [...new Set(types.flat())].map((name) => ({ name, attributes: [] })),
    objects: types.map((_, i) => obj(`C${i}`)),
    events: types.flatMap((ts, i) => ts.map((t, k) => ev(`e${i}_${k}`, t, k, `C${i}`))),
  });
  const crm = log([
    ['Статус: новый', 'правка поля', 'Статус: в работе', 'заметка', 'Статус: закрыт'],
    ['Статус: новый', 'Статус: в работе', 'правка поля', 'правка поля', 'Статус: закрыт'],
    ['Статус: новый', 'заметка', 'Статус: в работе', 'Статус: закрыт'],
  ]);

  it('подсказка: «семья» типов «X: …» с ≥ 3 вариантами — маршрут по ней; иначе — все', () => {
    expect(suggestRouteSelection(crm)).toEqual({ kind: 'family', prefix: 'Статус' });
    expect(suggestRouteSelection(log([['приём', 'проверка', 'выдача']]))).toEqual({ kind: 'all' });
    expect(suggestRouteSelection(log([['А: 1', 'А: 2', 'выдача']]))).toEqual({ kind: 'all' }); // 2 variants are not a family
  });

  it('маршрут без «шума»: все три случая идут по магистрали; прочие события — атрибуты случая', () => {
    const m = logMap(crm, 'случай');
    expect(m.route).toEqual({ kind: 'family', prefix: 'Статус' });
    expect(m.mainline).toEqual(['Статус: новый', 'Статус: в работе', 'Статус: закрыт']);
    expect(m.mainlineShare).toBe(1);
    expect(m.caseAttributes).toEqual({ C0: { 'правка поля': 1, 'заметка': 1 }, C1: { 'правка поля': 2 }, C2: { 'заметка': 1 } });
    // no selection (all events) — three different routes, as before
    expect(logMap(crm, 'случай', { route: { kind: 'all' } }).mainlineShare).toBeCloseTo(1 / 3, 12);
  });

  it('выбранные типы можно включить в маршрут; явный список — главнее подсказки', () => {
    const m = logMap(crm, 'случай', { route: { kind: 'family', prefix: 'Статус', include: ['заметка'] } });
    expect(m.caseAttributes['C0']).toEqual({ 'правка поля': 1 });
    expect(m.caseAttributes['C2']).toBeUndefined();
    const t = logMap(crm, 'случай', { route: { kind: 'types', types: ['правка поля'] } });
    expect(t.mainline).toEqual(['правка поля']);
    expect(routePredicate({ kind: 'family', prefix: 'Статус' })({ type: 'Статусы: x' } as never)).toBe(false);
  });

  it('ревью: «семья» активностей, которая бывает раз на случай, — не статус; чужой тип случая не решает', () => {
    const acts = log([
      ['Create: order', 'Approve', 'Pack', 'Ship', 'Pay'],
      ['Create: invoice', 'Approve', 'Pack', 'Ship', 'Pay'],
      ['Create: memo', 'Approve', 'Pack', 'Ship', 'Pay'],
    ]);
    expect(suggestRouteSelection(acts, 'случай')).toEqual({ kind: 'all' });
    expect(logMap(acts, 'случай').mainline).toContain('Ship');
    // the family belongs to ANOTHER object type — the route of the "case" type is built from all its events
    const mixed: Ocel = {
      ...crm,
      objectTypes: [...crm.objectTypes, { name: 'товар', attributes: [] }],
      objects: [...crm.objects.map((o) => ({ ...o, type: 'товар' })), obj('Z')],
      events: [...crm.events, ev('z1', 'приём', 0, 'Z'), ev('z2', 'выдача', 1, 'Z')],
    };
    expect(suggestRouteSelection(mixed, 'случай')).toEqual({ kind: 'all' });
    expect(logMap(mixed, 'случай').mainline).toEqual(['приём', 'выдача']);
    // the "case" type has a family of 2 variants (repeated), the third variant exists only for a foreign type: not a family
    const two: Ocel = {
      objectTypes: [{ name: 'случай', attributes: [] }, { name: 'товар', attributes: [] }], eventTypes: [],
      objects: [obj('K1'), obj('K2'), { ...obj('T1'), type: 'товар' }],
      events: [
        ev('k1', 'Статус: А', 0, 'K1'), ev('k2', 'Статус: Б', 1, 'K1'), ev('k3', 'Статус: А', 2, 'K1'), ev('k4', 'шаг', 3, 'K1'),
        ev('k5', 'Статус: А', 0, 'K2'), ev('k6', 'Статус: Б', 1, 'K2'), ev('k7', 'шаг', 2, 'K2'),
        ev('t1', 'Статус: В', 0, 'T1'),
      ],
    };
    expect(suggestRouteSelection(two, 'случай')).toEqual({ kind: 'all' });
  });

  it('ревью: случай с событиями, но без шагов маршрута — «вне маршрута», а не «без событий»', () => {
    const withPlain: Ocel = { ...crm, objects: [...crm.objects, obj('C9'), obj('C10')], events: [...crm.events, ev('p1', 'заметка', 0, 'C9')] };
    const m = logMap(withPlain, 'случай', { route: { kind: 'family', prefix: 'Статус' } });
    expect(m.noRoute).toEqual(['C9']);
    expect(m.noEvents).toEqual(['C10']);
    expect(m.cases).toBe(3);
  });
});
