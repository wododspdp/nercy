/**
 * П2 шаг 2.7 — БУФЕРЫ И БЛОКИРОВКА. Принцип 4: проверка по известному ответу.
 *
 * Семантика движка (её и стерегут замки): у шага `inputCap` — мест в очереди ПЕРЕД шагом (без поля — ∞).
 * Шаг принимает заявку, если у него есть свободный исполнитель ИЛИ место в очереди. Источник, упёршийся в
 * полный шаг, теряет заявку (`dropped`). Внутренний шаг, упёршийся в полный следующий, БЛОКИРУЕТСЯ ПОСЛЕ
 * ОБСЛУЖИВАНИЯ: работа сделана, исполнитель стоит с готовым в руках и новую не берёт, пока следующий шаг не
 * примет (освободился прибор → первым забирает самый ранний заблокированный).
 *
 * Известные ответы — цепи Маркова (все времена экспоненциальны), решаются численно здесь же, в тесте:
 *
 *  1. Тандем M → [S0, буфер K] → [S1, буфер 0]. Состояние (n, b, m): n — заявок у S0 (в очереди + в работе +
 *     заблокированная), m ∈ {0,1} — занят ли S1, b ∈ {0,1} — S0 стоит с готовым (только при m = 1). Переходы:
 *       приход λ:        n < K+1 → n+1 (иначе потеря);
 *       конец S0 μ1:     b = 0, n ≥ 1: m = 0 → (n−1, 0, 1); m = 1 → (n, 1, 1);
 *       конец S1 μ2:     b = 1 → (n−1, 0, 1) (заблокированная переходит в S1); b = 0 → m = 0.
 *     Пропускная способность TH = μ2·P(m = 1); потери λ·P(n = K+1) (PASTA); доля блокировки S0 = P(b = 1).
 *     Предел насыщения (λ → ∞, у S0 всегда есть работа) — закрытая формула: три состояния
 *     «S0 работает, S1 пуст» / «оба работают» / «S0 заблокирован», баланс π₁ = r·π₀, π₂ = r²·π₀, r = μ1/μ2:
 *         TH_sat = μ2 · (r + r²) / (1 + r + r²)     (при μ1 = μ2 = μ — классические 2/3·μ, Ф2).
 *  2. Блокировка держит ОБЩЕЕ: A (буфер 0) → B (буфер 0, свой прибор); C (буфер 0) — отдельный поток. A и C делят
 *     одно место — либо кабинет (`needs`, П2.5), либо единственного человека пула. Состояние места:
 *     свободно / A работает / A стоит с готовым / C работает; × занят ли B. Если место в блокировке ОТПУСКАТЬ,
 *     цепь другая (C работала бы, пока A ждёт B) — замок различает это числом.
 */
import { describe, it, expect } from 'vitest';
import { isDeepStrictEqual } from 'node:util';
import { simulate, type NetworkCfg, type RunResult } from './index.js';

const EXP = (mean: number) => ({ kind: 'exponential' as const, mean });

/* ───────────── решатель цепи Маркова: π·Q = 0, Σπ = 1 (Гаусс с выбором ведущего) ───────────── */

type Tr = [from: number, to: number, rate: number];
function stationary(n: number, trs: Tr[]): number[] {
  // A = Qᵀ, последнее уравнение заменено нормировкой
  const A = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
  for (const [i, j, q] of trs) {
    if (i === j || q === 0) continue;
    A[j]![i]! += q;
    A[i]![i]! -= q;
  }
  for (let k = 0; k <= n; k++) A[n - 1]![k] = 1;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[p]![c]!)) p = r;
    [A[c], A[p]] = [A[p]!, A[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r]![c]! / A[c]![c]!;
      if (f !== 0) for (let k = c; k <= n; k++) A[r]![k]! -= f * A[c]![k]!;
    }
  }
  return A.map((row, i) => row[n]! / row[i]!);
}

/** тандем с буфером K перед S0 и нулевым буфером перед S1 — см. шапку, п. 1 */
function tandemChain(lam: number, mu1: number, mu2: number, K: number): { th: number; loss: number; blocked: number; rho1: number } {
  const idx = new Map<string, number>();
  const key = (n: number, b: number, m: number) => `${n},${b},${m}`;
  for (let n = 0; n <= K + 1; n++) {
    for (const m of [0, 1]) {
      idx.set(key(n, 0, m), idx.size);
      if (m === 1 && n >= 1) idx.set(key(n, 1, 1), idx.size);
    }
  }
  const trs: Tr[] = [];
  const at = (n: number, b: number, m: number) => idx.get(key(n, b, m))!;
  for (const k of idx.keys()) {
    const [n, b, m] = k.split(',').map(Number) as [number, number, number];
    const s = at(n, b, m);
    if (n < K + 1) trs.push([s, at(n + 1, b, m), lam]);
    if (b === 0 && n >= 1) trs.push([s, m === 0 ? at(n - 1, 0, 1) : at(n, 1, 1), mu1]);
    if (m === 1) trs.push([s, b === 1 ? at(n - 1, 0, 1) : at(n, 0, 0), mu2]);
  }
  const pi = stationary(idx.size, trs);
  let pm = 0;
  let pFull = 0;
  let pb = 0;
  for (const [k, i] of idx) {
    const [n, b, m] = k.split(',').map(Number) as [number, number, number];
    if (m === 1) pm += pi[i]!;
    if (n === K + 1) pFull += pi[i]!;
    if (b === 1) pb += pi[i]!;
  }
  return { th: mu2 * pm, loss: pFull, blocked: pb, rho1: pm };
}

/** закрытая формула насыщенной линии из двух M-приборов без буфера между ними */
const saturatedTh = (mu1: number, mu2: number): number => {
  const r = mu1 / mu2;
  return (mu2 * (r + r * r)) / (1 + r + r * r);
};

const tandemNet = (lam: number, mu1: number, mu2: number, K: number): NetworkCfg => ({
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: EXP(1 / lam), route: 'S0' },
    { id: 'S0', kind: 'station', servers: 1, inputCap: K, service: EXP(1 / mu1), out: [{ to: 'S1', prob: 1 }] },
    { id: 'S1', kind: 'station', servers: 1, inputCap: 0, service: EXP(1 / mu2), out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
});

const SEEDS = [271, 828, 1828];
const RUN = (seed: number) => ({ seed, warmup: 5_000, horizon: 205_000 });

describe('П2.7: решатель и закрытая формула согласны между собой (чистая математика)', () => {
  it('предел насыщения цепи = μ2(r + r²)/(1 + r + r²); при μ1 = μ2 — 2/3·μ', () => {
    for (const [m1, m2] of [[1, 1], [1.3, 0.8], [0.6, 1.5]] as const) {
      expect(tandemChain(1e7, m1, m2, 0).th).toBeCloseTo(saturatedTh(m1, m2), 5);
    }
    expect(saturatedTh(1, 1)).toBeCloseTo(2 / 3, 15);
  });
  it('без блокировки (μ2 → ∞) цепь вырождается в M/M/1/K+1: потери по формуле Эрланга-B для K = 0', () => {
    const c = tandemChain(0.7, 1, 1e9, 0);
    expect(c.loss).toBeCloseTo(0.7 / 1.7, 6);
    expect(c.blocked).toBeLessThan(1e-6);
  });
});

describe('П2.7: тандем двух M-приборов с буфером 0 — DES против цепи Маркова (3 сида)', () => {
  const cases: Array<[lam: number, mu1: number, mu2: number, K: number]> = [
    [1, 1.3, 0.8, 0], // всё без буферов: потери на входе и блокировка S0
    [1, 1.3, 0.8, 2], // буфер перед S0, нулевой — между шагами
    [0.9, 1, 1, 0],
  ];
  for (const [lam, mu1, mu2, K] of cases) {
    const exact = tandemChain(lam, mu1, mu2, K);
    const runs = SEEDS.map((s) => simulate(tandemNet(lam, mu1, mu2, K), RUN(s)));
    it(`λ=${lam} μ1=${mu1} μ2=${mu2} K=${K}: TH ${exact.th.toFixed(4)}, потери ${exact.loss.toFixed(4)}, блокировка S0 ${exact.blocked.toFixed(4)}`, () => {
      expect(exact.blocked).toBeGreaterThan(0.05); // сцена содержательна: блокировка реальна
      for (const r of runs) {
        const s0 = r.stations.find((s) => s.id === 'S0')!;
        const s1 = r.stations.find((s) => s.id === 'S1')!;
        expect(Math.abs(r.throughput / exact.th - 1)).toBeLessThan(0.02);
        expect(Math.abs(r.dropped / r.arrivals - exact.loss)).toBeLessThan(0.01);
        expect(Math.abs(s0.blockedShare - exact.blocked)).toBeLessThan(0.01);
        expect(Math.abs(s1.rho - exact.rho1)).toBeLessThan(0.01);
        expect(s1.blockedShare).toBe(0); // у последнего шага блокироваться некуда
      }
      // и среднее по сидам — точнее
      const m = runs.reduce((a, r) => a + r.throughput, 0) / runs.length;
      expect(Math.abs(m / exact.th - 1)).toBeLessThan(0.01);
    });
  }

  it('насыщенная линия μ1 ≠ μ2: DES против закрытой формулы (λ = 6, буфер S0 = 6 — S0 почти не голодает)', () => {
    const exactSat = saturatedTh(1.3, 0.8);
    const exactChain = tandemChain(6, 1.3, 0.8, 6).th;
    // голодовка S0 при таком входе — доли процента: цепь и предел почти совпадают
    expect(Math.abs(exactChain / exactSat - 1)).toBeLessThan(0.005);
    for (const s of SEEDS) {
      const r = simulate(tandemNet(6, 1.3, 0.8, 6), RUN(s));
      expect(Math.abs(r.throughput / exactChain - 1)).toBeLessThan(0.02);
    }
  });
});

/* ───────────── блокировка на ПУЛЕ людей: человек держится, пока заявку не примут ───────────── */

const strip = (r: RunResult): unknown => {
  // у пула есть свой раздел `resources` — его у выделенных приборов нет по определению
  // и `poolLoad` у станции пула («сколько людей съедал шаг») — он сверяется ниже отдельно
  const { resources: _r, ...rest } = r;
  return { ...rest, stations: rest.stations.map(({ poolLoad: _p, ...st }) => st) };
};

describe('П2.7: шаг из пула → шаг со своим прибором и inputCap — те же правила, что у своего прибора', () => {
  const net = (pool: boolean, people: number, cap: number): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: EXP(1 / 0.55), route: 'A' },
      {
        id: 'A', kind: 'station', servers: people, service: EXP(1 / 1.3), out: [{ to: 'B', prob: 1 }],
        ...(pool ? { staffedBy: 'pool' as const } : {}),
      },
      { id: 'B', kind: 'station', servers: 1, inputCap: cap, service: EXP(1 / 0.8), out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
    ...(pool ? { resources: Array.from({ length: people }, (_, i) => ({ id: `p${i}`, skills: { A: 1 } })) } : {}),
  });
  for (const [people, cap] of [[1, 0], [2, 0], [2, 1]] as const) {
    it(`людей ${people}, буфер B ${cap}: бит-в-бит как ${people} своих прибора (вкл. долю блокировки)`, () => {
      const run = { seed: 77, warmup: 1_000, horizon: 60_000 };
      const own = simulate(net(false, people, cap), run);
      const pool = simulate(net(true, people, cap), run);
      expect(own.stations[0]!.blockedShare).toBeGreaterThan(0.02); // блокировка реальна
      expect(pool.stations[0]!.blockedShare).toBe(own.stations[0]!.blockedShare);
      expect(isDeepStrictEqual(strip(pool), strip(own))).toBe(true);
      // и человек в блокировке ЗАНЯТ: его загрузка = работа + стояние с готовым
      const u = pool.resources!.reduce((a, x) => a + x.utilization, 0);
      const st = own.stations[0]!;
      expect(u).toBeCloseTo((st.rho + st.blockedShare) * people, 9);
      expect(pool.stations[0]!.poolLoad).toBeCloseTo((st.rho + st.blockedShare) * people, 9);
      expect(st.rho + st.blockedShare).toBeLessThan(0.95); // сцена устойчива: очередь A конечна
    });
  }
});

/* ───────────── общее место (кабинет или единственный человек) держится в блокировке ───────────── */

const LA = 0.8;
const LC = 0.5;
const MA = 1;
const MB = 0.7;
const MC = 1.2;

/** цепь п. 2 шапки: место ∈ {0 своб., 1 A работает, 2 A стоит с готовым, 3 C работает} × B ∈ {0,1} */
function sharedChain(): { p0: number; aw: number; ab: number; cw: number; b: number } {
  const id = (room: number, b: number) => room * 2 + b;
  const trs: Tr[] = [];
  for (const b of [0, 1]) {
    trs.push([id(0, b), id(1, b), LA]);
    trs.push([id(0, b), id(3, b), LC]);
    trs.push([id(3, b), id(0, b), MC]);
    if (b === 0) trs.push([id(1, 0), id(0, 1), MA]);
  }
  // A кончил, B занят: A стоит с готовым и ДЕРЖИТ место
  trs.push([id(1, 1), id(2, 1), MA]);
  trs.push([id(1, 1), id(1, 0), MB]);
  trs.push([id(2, 1), id(0, 1), MB]);
  trs.push([id(0, 1), id(0, 0), MB]);
  trs.push([id(3, 1), id(3, 0), MB]);
  // «A стоит с готовым при пустом B» недостижимо; выход без входа даёт ему π = 0 и снимает вырожденность
  trs.push([id(2, 0), id(0, 0), 1]);
  const pi = stationary(8, trs);
  const P = (room: number) => pi[id(room, 0)]! + pi[id(room, 1)]!;
  return { p0: P(0), aw: P(1), ab: P(2), cw: P(3), b: pi[id(0, 1)]! + pi[id(1, 1)]! + pi[id(2, 1)]! + pi[id(3, 1)]! };
}

const sharedNet = (via: 'asset' | 'pool'): NetworkCfg => ({
  nodes: [
    { id: 'SA', kind: 'source', interarrival: EXP(1 / LA), route: 'A' },
    { id: 'SC', kind: 'source', interarrival: EXP(1 / LC), route: 'C' },
    {
      id: 'A', kind: 'station', servers: 1, inputCap: 0, service: EXP(1 / MA), out: [{ to: 'B', prob: 1 }],
      ...(via === 'asset' ? { needs: ['room'] } : { staffedBy: 'pool' as const }),
    },
    { id: 'B', kind: 'station', servers: 1, inputCap: 0, service: EXP(1 / MB), out: [{ to: 'OUT', prob: 1 }] },
    {
      id: 'C', kind: 'station', servers: 1, inputCap: 0, service: EXP(1 / MC), out: [{ to: 'OUT', prob: 1 }],
      ...(via === 'asset' ? { needs: ['room'] } : { staffedBy: 'pool' as const }),
    },
    { id: 'OUT', kind: 'sink' },
  ],
  ...(via === 'asset'
    ? { assets: [{ id: 'room', capacity: 1 }] }
    : { resources: [{ id: 'p', skills: { A: 1, C: 1 } }] }),
});

describe('П2.7: блокировка держит общее место — кабинет (needs) и человека пула (3 сида)', () => {
  const ex = sharedChain();
  for (const via of ['asset', 'pool'] as const) {
    it(`${via === 'asset' ? 'кабинет' : 'человек пула'}: P(своб.) ${ex.p0.toFixed(4)}, A стоит с готовым ${ex.ab.toFixed(4)}, C работает ${ex.cw.toFixed(4)}`, () => {
      expect(ex.ab).toBeGreaterThan(0.05);
      for (const seed of SEEDS) {
        const r = simulate(sharedNet(via), { ...RUN(seed), telemetry: { bucket: 500 } });
        const pts = r.series!;
        const avg = (node: string, f: 'busy' | 'blocked') =>
          pts.filter((p) => p.node === node).reduce((a, p) => a + p[f] * p.dt, 0) / r.windowLen;
        const aw = avg('A', 'busy');
        const ab = avg('A', 'blocked');
        const cw = avg('C', 'busy');
        expect(Math.abs(aw - ex.aw)).toBeLessThan(0.01);
        expect(Math.abs(ab - ex.ab)).toBeLessThan(0.01);
        expect(Math.abs(cw - ex.cw)).toBeLessThan(0.01);
        expect(Math.abs(avg('B', 'busy') - ex.b)).toBeLessThan(0.01);
        // приходы теряются ровно тогда, когда место не свободно (оба шага без буфера)
        expect(Math.abs(r.dropped / r.arrivals - (1 - ex.p0))).toBeLessThan(0.01);
        // ИНВАРИАНТ: место занято = A работает + A стоит с готовым + C работает (до 9 знаков; в каждой точке ≤ 1)
        if (via === 'asset') {
          expect(r.assets![0]!.usedMax).toBe(1);
          expect(r.assets![0]!.usedMean).toBeCloseTo(aw + ab + cw, 9);
        } else {
          expect(r.resources![0]!.utilization).toBeCloseTo(aw + ab + cw, 9);
        }
        const tA = pts.filter((p) => p.node === 'A');
        const tC = pts.filter((p) => p.node === 'C');
        for (let i = 0; i < tA.length; i++) {
          expect(tA[i]!.busy + tA[i]!.blocked + tC[i]!.busy).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
    });
  }
  it('кабинет и человек пула — одна и та же цепь: прогоны совпадают бит-в-бит по потоку', () => {
    const a = simulate(sharedNet('asset'), RUN(SEEDS[0]!));
    const p = simulate(sharedNet('pool'), RUN(SEEDS[0]!));
    expect(p.throughput).toBe(a.throughput);
    expect(p.dropped).toBe(a.dropped);
    expect(p.leadTimes).toEqual(a.leadTimes);
  });
});

/* ───────────── передача набора с заявкой (П2.5) на шаг пула и мимо очереди — находки ревью ядра ───────────── */

describe('П2.7 ревью ядра: передача кабинета вместе с заявкой', () => {
  /** «консультация → процедура в том же кабинете», буфер 0; A и B — свои приборы или пул */
  const consult = (aPool: boolean, bPool: boolean): NetworkCfg => ({
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: EXP(2), route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: EXP(0.5), needs: ['room'], ...(aPool ? { staffedBy: 'pool' as const } : {}), out: [{ to: 'B', prob: 1 }] },
      { id: 'B', kind: 'station', servers: 1, service: EXP(0.5), needs: ['room'], inputCap: 0, ...(bPool ? { staffedBy: 'pool' as const } : {}), out: [{ to: 'OUT', prob: 1 }] },
      { id: 'OUT', kind: 'sink' },
    ],
    ...(aPool || bPool
      ? { resources: [{ id: 'p1', skills: aPool ? { A: 1, B: 1 } : { B: 1 } }, { id: 'p2', skills: aPool ? { A: 1, B: 1 } : { B: 1 } }] }
      : {}),
    assets: [{ id: 'room', capacity: 1 }],
  });
  const RUN5K = { seed: 1, warmup: 0, horizon: 5_000 };

  it('BLOCKER: свой прибор → шаг пула с общим кабинетом и буфером 0 не встаёт (было 0 уходов)', () => {
    const ownOwn = simulate(consult(false, false), RUN5K);
    const ownPool = simulate(consult(false, true), RUN5K);
    expect(ownOwn.departures).toBeGreaterThan(2_000);
    // кабинет один и идёт с заявкой, людей на B хватает всегда — поток тот же бит-в-бит
    expect(ownPool.departures).toBe(ownOwn.departures);
    expect(ownPool.leadTimes).toEqual(ownOwn.leadTimes);
    expect(ownPool.assets![0]!.usedMax).toBe(1);
  });

  it('BLOCKER, вторая сторона: пул с двумя навыками → пул, каждый с набором — поток как у «свой → свой»', () => {
    // «пул → пул» шёл через другую ветку (человек сам продолжает работу) — правка её не задевает
    const ownOwn = simulate(consult(false, false), RUN5K);
    const poolPool = simulate(consult(true, true), RUN5K);
    expect(poolPool.departures).toBeGreaterThan(2_000);
    expect(Math.abs(poolPool.departures / ownOwn.departures - 1)).toBeLessThan(0.05);
  });

  /** A (2 прибора) → B (1 прибор, буфер 1), два кабинета на оба шага */
  const handoff = (o: { bPool?: boolean; patience?: boolean; classes?: boolean } = {}): NetworkCfg => ({
    nodes: [
      {
        id: 'SRC', kind: 'source', interarrival: EXP(1 / 1.6), route: 'A', ...(o.patience ? { patience: EXP(3) } : {}),
        ...(o.classes ? { classes: [{ id: 'vip', share: 0.3, priority: 1 }, { id: 'mass', share: 0.7, priority: 2 }] } : {}),
      },
      { id: 'A', kind: 'station', servers: 2, service: EXP(1), needs: ['room'], out: [{ to: 'B', prob: 1 }] },
      {
        id: 'B', kind: 'station', servers: 1, service: EXP(0.3), needs: ['room'], inputCap: 1, out: [{ to: 'OUT', prob: 1 }],
        ...(o.bPool ? { staffedBy: 'pool' as const } : {}),
      },
      { id: 'OUT', kind: 'sink' },
    ],
    assets: [{ id: 'room', capacity: 2 }],
    ...(o.bPool ? { resources: [{ id: 'p', skills: { B: 1 } }] } : {}),
  });

  for (const o of [{}, { bPool: true }, { patience: true }, { classes: true }]) {
    it(`HIGH: переданный кабинет берёт старшая ждущая цели — на B ни одного обгона (было 10 на 3000 ч) ${JSON.stringify(o)}`, () => {
      for (const seed of [2, ...SEEDS]) {
        const r = simulate(handoff(o), { seed, warmup: 0, horizon: 3_000, telemetry: { bucket: 100, eventLog: true } });
        const b = r.eventLog!.filter((v) => v.node === 'B').sort((x, y) => x.arrival - y.arrival);
        expect(b.length).toBeGreaterThan(400);
        // FIFO внутри класса (без классов — по всем; между классами решает приоритет)
        let inv = 0;
        for (const cls of new Set(b.map((v) => v.cls))) {
          const bc = b.filter((v) => v.cls === cls);
          for (let i = 1; i < bc.length; i++) if (bc[i]!.start < bc[i - 1]!.start) inv++;
        }
        expect(inv).toBe(0);
        // сцена содержательна: на B действительно ждали
        const waited = b.filter((v) => v.start > v.arrival + 1e-9);
        expect(waited.length).toBeGreaterThan(10);
        // ожидание записано тем, кто реально ждал: Wq станции = среднее (начало − приход на B) по журналу
        const st = r.stations.find((s) => s.id === 'B')!;
        const wLog = b.reduce((a, v) => a + (v.start - v.arrival), 0) / b.length;
        expect(Math.abs(st.Wq / wLog - 1)).toBeLessThan(0.02);
        expect(r.assets![0]!.usedMax).toBe(2);
        // сохранение: каждый пришедший либо ушёл, либо отвергнут, либо ушёл по нетерпению, либо ещё внутри
        // (A без буфера и перегружена — очередь A растёт, верхней границы нет)
        expect(r.arrivals - r.departures - r.dropped - (r.abandoned ?? 0)).toBeGreaterThanOrEqual(0);
        if (o.patience) expect(r.abandoned!).toBeGreaterThan(0);
      }
    });
  }
});
