/**
 * Ревью 23.11 (ветка d2-money-compare) — замки на две починки ядра (решение владельца 22.11: «буфер соблюдается
 * всегда», «как в реальной жизни, даже если результаты хуже»):
 *
 *  Б-231 (MEDIUM) → своя станция со сменой стояла вечно. Передача кабинета вместе с заявкой (П2.7) у СВОЕЙ цели
 *    проверялась только в миг завершения у источника; ночью у цели нет прибора — заявка вставала, держа кабинет,
 *    а утром её никто не будил (Б-166 будил только цели из пула). Сеть C ревьюера: 0 уходов на 3000 ч.
 *  Б-230 / Б-232 / Б-233 (MEDIUM) → fork в шаги пула нарушал буфер: ветви проверялись порознь (один свободный
 *    человек засчитывался обеим); fork принимал следующую заявку посреди расщепления текущей; держащий готовую
 *    заявку перед fork не считался исполнителем ветви, а освобождённого его забирала старшая заявка соседа.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const E = (mean: number) => ({ kind: 'exponential' as const, mean });
const SH = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 1 }, { until: 24, servers: 0 }] };

/** наибольшее число одновременно ЖДУЩИХ (пришли, не начаты) визитов шага — по журналу событий */
function maxWaiting(r: RunResult, node: string): number {
  const ev: Array<[number, number]> = [];
  for (const v of r.eventLog!) if (v.node === node && v.start > v.arrival + 1e-12) { ev.push([v.arrival, 1]); ev.push([v.start, -1]); }
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let q = 0;
  let m = 0;
  for (const [, d] of ev) { q += d; if (q > m) m = q; }
  return m;
}
const log = (seed: number, horizon: number) => ({ seed, warmup: 0, horizon, telemetry: { bucket: 100, eventLog: true } });

/** сеть C ревьюера: O (свои ×oSrv, кабинет) → T (свой ×1, тот же кабинет, буфер tCap, смена 8–20), кабинетов rooms */
function ownShiftNet(opts: { tCap?: number; rooms?: number; oSrv?: number; tPool?: boolean } = {}): NetworkCfg {
  const T: Record<string, unknown> = {
    id: 'T', kind: 'station', servers: 1, needs: ['room'], inputCap: opts.tCap ?? 0, service: E(0.5), out: [{ to: 'K', prob: 1 }],
  };
  if (opts.tPool) T.staffedBy = 'pool';
  else T.staffing = SH;
  return {
    nodes: [
      { id: 'S', kind: 'source', interarrival: E(1.5), route: 'O' },
      { id: 'O', kind: 'station', servers: opts.oSrv ?? 2, needs: ['room'], inputCap: 1, service: E(0.5), out: [{ to: 'T', prob: 0.7 }, { to: 'K', prob: 0.3 }] },
      T,
      { id: 'K', kind: 'sink' },
    ],
    ...(opts.tPool ? { resources: [{ id: 'r', skills: { T: 1 }, staffing: SH }] } : {}),
    assets: [{ id: 'room', capacity: opts.rooms ?? 1 }],
  } as unknown as NetworkCfg;
}

describe('Б-231: своя цель со сменой — заявку с кабинетом будит появление прибора', () => {
  it('сеть C ревьюера: поток идёт на сидах 1..5 (было 0 уходов на 3000 ч), буфер T не нарушен', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const r = simulate(ownShiftNet(), log(seed, 3000));
      expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.45 * r.arrivals);
      expect(maxWaiting(r, 'T'), `seed ${seed}`).toBe(0);
      expect('deadlock' in r, `seed ${seed}`).toBe(false);
    }
  });
  it('сеть C, сид 1: 1017 ушедших из 2031 за 3000 ч (замер этой ветки)', () => {
    const r = simulate(ownShiftNet(), { seed: 1, warmup: 0, horizon: 3000 });
    expect([r.arrivals, r.departures]).toEqual([2031, 1017]);
  });
  it('у T буфер 1: в очереди T ждёт не больше одной (кабинет берёт старшая, пришедшая встаёт за ней)', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const r = simulate(ownShiftNet({ tCap: 1 }), log(seed, 3000));
      expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.45 * r.arrivals);
      expect(maxWaiting(r, 'T'), `seed ${seed}`).toBeLessThanOrEqual(1);
    }
  });
  it('у T буфер 1: пришедшая с кабинетом не обгоняет ждущую в очереди T (П2.7, `startHeadForHandoff`)', () => {
    const r = simulate(ownShiftNet({ tCap: 1 }), log(1, 3000));
    const vs = r.eventLog!.filter((v) => v.node === 'T').sort((a, b) => a.arrival - b.arrival);
    let overtakes = 0;
    for (let i = 0; i < vs.length; i++) for (let j = i + 1; j < vs.length && vs[j]!.arrival < vs[i]!.start; j++) if (vs[j]!.start < vs[i]!.start) overtakes++;
    expect(overtakes).toBe(0);
  });
  it('источник держит ДРУГОЙ ресурс, кабинет цели занят третьим шагом — передачи нет, буфер T не нарушен', () => {
    const net = {
      nodes: [
        { id: 'S', kind: 'source', interarrival: E(1), route: 'O' },
        { id: 'S2', kind: 'source', interarrival: E(2), route: 'X' },
        { id: 'O', kind: 'station', servers: 1, needs: ['desk'], inputCap: 0, service: E(0.4), out: [{ to: 'T', prob: 1 }] },
        { id: 'T', kind: 'station', servers: 1, needs: ['room'], inputCap: 0, service: E(0.4), out: [{ to: 'K', prob: 1 }] },
        { id: 'X', kind: 'station', servers: 1, needs: ['room'], service: E(0.8), out: [{ to: 'K', prob: 1 }] },
        { id: 'K', kind: 'sink' },
      ],
      assets: [{ id: 'room', capacity: 1 }, { id: 'desk', capacity: 1 }],
    } as unknown as NetworkCfg;
    const r = simulate(net, log(1, 1000));
    expect(maxWaiting(r, 'T')).toBe(0);
    expect(r.departures).toBeGreaterThan(0);
  });
  it('O с одним прибором — тот же путь, поток идёт', () => {
    const r = simulate(ownShiftNet({ oSrv: 1 }), log(1, 3000));
    expect(r.departures).toBeGreaterThan(0.45 * r.arrivals);
    expect(maxWaiting(r, 'T')).toBe(0);
  });
  it('цель из пула (Б-166) — прежний путь, тоже идёт', () => {
    const r = simulate(ownShiftNet({ tPool: true }), log(1, 3000));
    expect(r.departures).toBeGreaterThan(0.45 * r.arrivals);
    expect(maxWaiting(r, 'T')).toBe(0);
  });
});

/** S → F[FA, FB] → J → K, ветви из пула с буфером cap; люди — по навыкам */
function forkPoolNet(people: Array<Record<string, number>>, cap = 0, ia = 3): NetworkCfg {
  return {
    nodes: [
      { id: 'S', kind: 'source', interarrival: E(ia), route: 'F' },
      { id: 'F', kind: 'fork', branches: ['FA', 'FB'] },
      { id: 'FA', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: cap, service: E(0.5), out: [{ to: 'J', prob: 1 }] },
      { id: 'FB', kind: 'station', servers: 1, staffedBy: 'pool', inputCap: cap, service: E(0.5), out: [{ to: 'J', prob: 1 }] },
      { id: 'J', kind: 'join', from: 'F', out: [{ to: 'K', prob: 1 }] },
      { id: 'K', kind: 'sink' },
    ],
    resources: people.map((skills, i) => ({ id: `r${i}`, skills })),
  } as NetworkCfg;
}
const NETS = JSON.parse(readFileSync(new URL('./__fixtures__/fork-wake-nets.json', import.meta.url), 'utf-8')) as Record<string, NetworkCfg>;

describe('Б-230: fork в шаги пула — ветви проверяются совместно', () => {
  it('сеть ревьюера (один человек на FA и FB, буфер 0): ни одна ветвь не ждёт — fork не расщепляет вовсе (было 503 из 503)', () => {
    const r = simulate(forkPoolNet([{ FA: 1, FB: 1 }]), log(1, 2000));
    expect(maxWaiting(r, 'FA')).toBe(0);
    expect(maxWaiting(r, 'FB')).toBe(0);
    // цена буфера 0, названная владельцу: одного человека на две ветви без места не хватает никогда
    expect(r.departures).toBe(0);
    expect(r.dropped).toBe(r.arrivals);
  });
  it('два человека на обе ветви: поток идёт, буфер 0 не нарушен', () => {
    for (let seed = 1; seed <= 3; seed++) {
      const r = simulate(forkPoolNet([{ FA: 1, FB: 1 }, { FA: 1, FB: 1 }]), log(seed, 2000));
      expect(r.departures, `seed ${seed}`).toBeGreaterThan(0.5 * r.arrivals);
      expect(maxWaiting(r, 'FA') + maxWaiting(r, 'FB'), `seed ${seed}`).toBe(0);
    }
  });
  it('буфер 1 у ветвей, один человек: расщепляет, ждущих не больше одной на ветвь', () => {
    const r = simulate(forkPoolNet([{ FA: 1, FB: 1 }], 1), log(1, 2000));
    expect(r.departures).toBeGreaterThan(0.5 * r.arrivals);
    expect(maxWaiting(r, 'FA')).toBeLessThanOrEqual(1);
    expect(maxWaiting(r, 'FB')).toBeLessThanOrEqual(1);
  });
  it('свои станции ветвей на общем кабинете (1 шт., буфер 0): ветвь не ждёт', () => {
    const net = {
      nodes: [
        { id: 'S', kind: 'source', interarrival: E(2), route: 'F' },
        { id: 'F', kind: 'fork', branches: ['A', 'B'] },
        { id: 'A', kind: 'station', servers: 1, needs: ['room'], inputCap: 0, service: E(0.3), out: [{ to: 'J', prob: 1 }] },
        { id: 'B', kind: 'station', servers: 1, needs: ['room'], inputCap: 0, service: E(0.3), out: [{ to: 'J', prob: 1 }] },
        { id: 'J', kind: 'join', from: 'F', out: [{ to: 'K', prob: 1 }] },
        { id: 'K', kind: 'sink' },
      ],
      assets: [{ id: 'room', capacity: 1 }],
    } as NetworkCfg;
    const r = simulate(net, log(1, 1000));
    expect(maxWaiting(r, 'A') + maxWaiting(r, 'B')).toBe(0);
    const r2 = simulate({ ...net, assets: [{ id: 'room', capacity: 2 }] } as NetworkCfg, log(1, 1000));
    expect(r2.departures).toBeGreaterThan(0.7 * r2.arrivals);
    expect(maxWaiting(r2, 'A') + maxWaiting(r2, 'B')).toBe(0);
  });
  it('один человек с двумя руками (многозадачность): обе ветви без буфера начинаются сразу', () => {
    const net = forkPoolNet([{ FA: 1, FB: 1 }]);
    (net.resources![0] as { concurrency?: number }).concurrency = 2;
    const r = simulate(net, log(1, 2000));
    expect(r.departures).toBeGreaterThan(0.5 * r.arrivals);
    expect(maxWaiting(r, 'FA') + maxWaiting(r, 'FB')).toBe(0);
  });
  /** F[A × copies] — одна и та же своя станция в нескольких ветвях */
  const dupNet = (copies: number, servers: number, cap: number): NetworkCfg => ({
    nodes: [
      { id: 'S', kind: 'source', interarrival: E(2), route: 'F' },
      { id: 'F', kind: 'fork', branches: Array.from({ length: copies }, () => 'A') },
      { id: 'A', kind: 'station', servers, inputCap: cap, service: E(0.3), out: [{ to: 'J', prob: 1 }] },
      { id: 'J', kind: 'join', from: 'F', out: [{ to: 'K', prob: 1 }] },
      { id: 'K', kind: 'sink' },
    ],
  } as NetworkCfg);
  it('одна своя станция в двух ветвях: два прибора — расщепляет без ожидания, один прибор и буфер 0 — не расщепляет', () => {
    const r2 = simulate(dupNet(2, 2, 0), log(1, 1000));
    expect(r2.departures).toBeGreaterThan(0.5 * r2.arrivals);
    expect(maxWaiting(r2, 'A')).toBe(0);
    const r1 = simulate(dupNet(2, 1, 0), log(1, 1000));
    expect(maxWaiting(r1, 'A')).toBe(0);
    expect(r1.departures).toBe(0);
  });
  it('одна своя станция в трёх ветвях, прибор 1 и буфер 1: не больше одной ждущей', () => {
    const r = simulate(dupNet(3, 1, 1), log(1, 1000));
    expect(maxWaiting(r, 'A')).toBeLessThanOrEqual(1);
    const r2 = simulate(dupNet(3, 1, 2), log(1, 1000));
    expect(r2.departures).toBeGreaterThan(0.3 * r2.arrivals);
    expect(maxWaiting(r2, 'A')).toBeLessThanOrEqual(2);
  });
  it('корпус № 590: сначала ветвь без буфера — иначе ветвь с буфером забирала единственного умеющего (1741 из 1741)', () => {
    const r = simulate(structuredClone(NETS.corpus590!), log(591, 1500));
    expect([r.arrivals, r.departures]).toEqual([1741, 1741]);
    expect(maxWaiting(r, 'N2')).toBe(0);
    expect(maxWaiting(r, 'N1')).toBeLessThanOrEqual(1);
  });
});

/**
 * Сети фаззера ревью (fuzz2.ts, сид = номер, окно 1500 ч): числа — замер этой ветки (`82c0db0`). Каждая стережёт
 * условие, которое замки выше не различают (мутации выжили на них, различил прогон 300 сетей фаззера):
 *  № 231 — после передачи кабинета источник из пула раздаёт освободившегося человека (`pump(u)`);
 *  № 18  — держащий при многозадачности отдаёт в fork одну руку (`+1` к рукам держащего);
 *  № 300 — держащий вне смены в fork сам не отдаёт (`r.available`, как Ф50-Б3 у шага);
 *  № 281 — пока ветви входят, заявки из блокировки не впускаются (иначе N1 получал заявку сверх буфера 0);
 *  № 101 — после расщепления — обычная раздача пула;
 *  № 94  — держащий, отдав заявку в fork при завершении, — под защитой расщепления (`splitHeld`);
 *  № 55  — ветви с общим человеком — под защитой расщепления без держащего.
 */
describe('Б-231…Б-233: сети фаззера — числа этой ветки', () => {
  const sumWait = (r: RunResult): number => { let w = 0; for (const v of r.eventLog!) w += v.start - v.arrival; return w; };
  const run = (s: number) => simulate(structuredClone(NETS[`fuzz${s}`]!), log(s, 1500));
  for (const [s, arr, dep, w] of [[231, 639, 604, 19543.337243], [18, 669, 667, 50.978191], [300, 1137, 377, 11774.085863],
    [101, 824, 824, 103.749122], [94, 1166, 910, 117.782888], [55, 754, 748, 926.584244]] as const) {
    it(`№ ${s}: ${dep} ушедших из ${arr}, суммарное ожидание ${w}`, () => {
      const r = run(s);
      expect([r.arrivals, r.departures]).toEqual([arr, dep]);
      expect(sumWait(r)).toBeCloseTo(w, 5);
    });
  }
  it('№ 281: ни один шаг с буфером 0 не получает ждущих (поток стоит и на базе b2a165d — 69 ушедших, Б-234)', () => {
    const r = run(281);
    for (const n of ['N0', 'N1', 'FB']) expect(maxWaiting(r, n), n).toBe(0);
    expect(r.departures).toBe(69);
  });
});

describe('Б-232 / Б-233: расщепление целиком и держащий перед fork', () => {
  it('фаззер № 206: fork не принимает следующую заявку посреди расщепления — FB не ждёт при буфере 0', () => {
    const r = simulate(structuredClone(NETS.fuzz206!), log(206, 1500));
    expect(maxWaiting(r, 'FB')).toBe(0);
    expect(r.departures).toBeGreaterThan(0.9 * r.arrivals);
  });
  it('фаззер № 176: держащий готовую заявку берёт ветвь сам — поток идёт (494 ушедших из 738; с одной совместной проверкой было 12)', () => {
    const r = simulate(structuredClone(NETS.fuzz176!), log(176, 1500));
    expect([r.arrivals, r.departures]).toEqual([738, 494]);
    expect(maxWaiting(r, 'FA') + maxWaiting(r, 'FB')).toBe(0);
  });
  it('фаззер № 52: освобождённого держащего не забирает старшая заявка соседа — FB не ждёт', () => {
    const r = simulate(structuredClone(NETS.fuzz52!), log(52, 1500));
    expect(maxWaiting(r, 'FB')).toBe(0);
    expect(maxWaiting(r, 'FA')).toBe(0);
  });
});
