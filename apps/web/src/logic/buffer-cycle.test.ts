/**
 * Regression locks for linter rules L030 / L031 (linter hints only; core physics is unchanged).
 *
 *  L030 — "a cycle with no room for finished work": a static (structural) search for a cycle of holders that can only
 *    wait for each other. Checked against the core: on the corpus networks (same generator as `review-b166-cycle.test.ts`)
 *    every L030 finding sits on a network where the core deadlock detector sees a deadlock, and vice versa; lifting the
 *    buffer limit of one step in the cycle removes both the finding and the deadlock in the run.
 *  L031 — an edge "pool step → pool step without a buffer", the holder has no skill for the target, and the target's
 *    person is shared with the source (the bot escalates to B, h serves A and B, h works the 9–18 shift).
 *
 * Corpus networks — `__fixtures__/b189-corpus.json`: `net` is the engine input (NetworkCfg, as the corpus generator builds it),
 * `run` is the seed and window on which the core shows a deadlock (null — no deadlock). The linter reads the builder model —
 * the `fromCfg` conversion below is checked by the inverse `toNetworkCfg` (same engine input), so the lock does not rest on a made-up input.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { simulate, type NetworkCfg } from '@ops/core';
import { bufferProblems } from './buffer-cycle.js';
import { toNetworkCfg, SANDBOX_SINK, SANDBOX_SRC, type SandboxNet } from './sandbox.js';
import { lintPackage } from '../contract/lint.js';
import { migrate } from '../contract/migrate.js';
import { SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION } from './sandbox.js';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CORPUS = JSON.parse(readFileSync(new URL('./__fixtures__/b189-corpus.json', import.meta.url), 'utf-8')) as
  Record<string, { run: { seed: number; horizon: number; steps: string[]; at: number } | null; net: NetworkCfg }>;

/** corpus engine input → builder model (sink "K" → SINK) */
function fromCfg(cfg: NetworkCfg): SandboxNet {
  const sink = (to: string): string => (cfg.nodes.find((n) => n.id === to)?.kind === 'sink' ? SANDBOX_SINK : to);
  const edges = (out: Array<{ to: string; prob: number }>) => out.map((e) => ({ to: sink(e.to), prob: e.prob }));
  const src = cfg.nodes.find((n) => n.kind === 'source') as Any;
  const nodes = cfg.nodes as Any[];
  return {
    source: {
      lambda: 1 / src.interarrival.mean, cv: 1, route: src.route, ...(src.patience ? { patienceMean: src.patience.mean } : {}),
      ...(src.classes ? { classes: src.classes } : {}),
    },
    stations: nodes.filter((n) => n.kind === 'station').map((n) => ({
      id: n.id, serviceMean: n.service.mean, serviceCv: 1, servers: n.servers, out: edges(n.out),
      ...(n.inputCap !== undefined ? { inputCap: n.inputCap } : {}), ...(n.staffedBy ? { staffedBy: n.staffedBy } : {}),
      ...(n.staffing ? { staffing: n.staffing } : {}), ...(n.needs ? { needs: n.needs } : {}), ...(n.order ? { order: n.order } : {}),
      ...(n.preemption ? { preemption: n.preemption } : {}), ...(n.finishQueue ? { finishQueue: n.finishQueue } : {}),
    })),
    transits: nodes.filter((n) => n.kind === 'transit').map((n) => ({ id: n.id, meanTime: n.time.mean, cv: 1, out: edges(n.out), ...(n.capacity ? { capacity: n.capacity } : {}) })),
    forks: nodes.filter((n) => n.kind === 'fork').map((n) => ({ id: n.id, branches: n.branches })),
    joins: nodes.filter((n) => n.kind === 'join').map((n) => ({ id: n.id, out: edges(n.out) })),
    ...(cfg.assets ? { assets: cfg.assets } : {}),
    resources: ((cfg as Any).resources ?? []).map((r: Any) => ({
      id: r.id, skills: r.skills, ...(r.staffing ? { staffing: r.staffing } : {}), ...(r.concurrency ? { concurrency: r.concurrency } : {}),
      ...(r.agent ? { executorType: 'agent' as const, agent: r.agent } : {}),
    })),
  } as SandboxNet;
}
const l030 = (net: SandboxNet) => bufferProblems(net).filter((p) => p.code === 'L030_ZERO_BUFFER_CYCLE');
const l031 = (net: SandboxNet) => bufferProblems(net).filter((p) => p.code === 'L031_POOL_ZERO_BUFFER_SHARED');

describe('перевод корпуса в модель конструктора — тот же вход движка', () => {
  for (const [k, { net }] of Object.entries(CORPUS)) {
    it(`№ ${k}: шаги, буферы, навыки, рёбра — те же после toNetworkCfg`, () => {
      const back = toNetworkCfg(fromCfg(net));
      const pick = (c: NetworkCfg) => (c.nodes as Any[]).filter((n) => n.kind === 'station').map((n) => ({
        id: n.id, servers: n.servers, inputCap: n.inputCap, staffedBy: n.staffedBy, staffing: n.staffing,
        out: n.out.map((e: Any) => `${e.to === SANDBOX_SINK || e.to === 'K' ? '·' : e.to}:${e.prob}`),
      }));
      expect(pick(back)).toEqual(pick(net));
      expect(((back as Any).resources ?? []).map((r: Any) => [r.id, r.skills, r.agent?.escalateTo]))
        .toEqual(((net as Any).resources ?? []).map((r: Any) => [r.id, r.skills, r.agent?.escalateTo]));
    });
  }
});

describe('Б-189: L030 на сетях корпуса — находка там и только там, где ядро видит тупик', () => {
  for (const [k, { net, run }] of Object.entries(CORPUS)) {
    if (run === null) {
      it(`№ ${k}: тупика нет — и находки нет`, () => {
        expect(l030(fromCfg(net))).toEqual([]);
        const r = simulate(structuredClone(net), { seed: 1 + Number(k), warmup: 0, horizon: 1500 });
        expect('deadlock' in r).toBe(false);
      });
      continue;
    }
    it(`№ ${k}: тупик (сид ${run.seed}, ${run.horizon} ч) — L030; снять предел буфера у любого шага круга — ни находки, ни тупика`, () => {
      const r = simulate(structuredClone(net), { seed: run.seed, warmup: 0, horizon: run.horizon });
      expect(r.deadlock?.steps).toEqual(run.steps);
      const found = l030(fromCfg(net));
      expect(found.length).toBe(1);
      const steps = found[0]!.steps;
      expect(steps.length).toBeGreaterThanOrEqual(1);
      for (const s of steps) {
        const fixed = structuredClone(net);
        delete (fixed.nodes.find((n) => n.id === s) as { inputCap?: number }).inputCap;
        expect(l030(fromCfg(fixed)), `без предела у ${s}`).toEqual([]);
        const r2 = simulate(fixed, { seed: run.seed, warmup: 0, horizon: run.horizon });
        expect('deadlock' in r2, `без предела у ${s}`).toBe(false);
      }
    });
  }

  it('№ 243 (из бэклога): круг R0 ↔ свои N1 — текст называет держателей, шаги и рычаг', () => {
    const [p] = l030(fromCfg(CORPUS['243']!.net));
    expect(p!.steps).toEqual(['N1', 'N2']);
    expect(p!.path).toBe('/model/stations/1/inputCap');
    expect(p!.text).toContain('человек «R0» и приборы «N1» (2)');
    expect(p!.text).toContain('«R0» с «N0» → «N1»; «N1» → «N2»');
    expect(p!.text).toContain('«N1» (свои ×2, буфер 0), «N2» (шаг пула: «R0», буфер 0)');
    expect(p!.text).toContain('Рычаг: снимите предел буфера у одного из шагов «N1» / «N2»');
  });

  it('№ 27: держащий без навыка на цель (R1 с «N0») кругу не член — круг R0 ↔ свои N3', () => {
    const [p] = l030(fromCfg(CORPUS['27']!.net));
    expect(p!.steps).toEqual(['N1', 'N3']);
    expect(p!.text).toMatch(/^круг без места для готового: человек «R0» и приборы «N3» \(1\)/);
    expect(p!.text).not.toContain('«R1»');
  });
});

/** the classic: two dedicated stations without buffers returning to each other (like the core's `ownPairDeadlock`) */
function ownPair(capA: number | undefined, capB: number | undefined): SandboxNet {
  return {
    source: { lambda: 1, cv: 1, route: 'A' },
    stations: [
      { id: 'A', serviceMean: 0.5, serviceCv: 1, shape: 'gamma', servers: 1, ...(capA !== undefined ? { inputCap: capA } : {}), out: [{ to: 'B', prob: 0.6 }, { to: SANDBOX_SINK, prob: 0.4 }] },
      { id: 'B', serviceMean: 0.5, serviceCv: 1, shape: 'gamma', servers: 1, ...(capB !== undefined ? { inputCap: capB } : {}), out: [{ to: 'A', prob: 0.6 }, { to: SANDBOX_SINK, prob: 0.4 }] },
    ],
  };
}

describe('Б-189: L030 — две свои станции с возвратом и что круг размыкает', () => {
  it('обе без буфера: находка; ядро на той же модели встаёт (детектор Б-186)', () => {
    const [p] = l030(ownPair(0, 0));
    expect(p!.steps).toEqual(['A', 'B']);
    expect(p!.text).toContain('приборы «A» (1) и приборы «B» (1)');
    const r = simulate(toNetworkCfg(ownPair(0, 0)), { seed: 1, warmup: 0, horizon: 2000 });
    expect(r.deadlock?.steps).toEqual(['A', 'B']);
  });
  it('буфер 1 у одной — круг остаётся (конечный буфер тоже заполняется), находка есть', () => {
    expect(l030(ownPair(1, 0)).map((p) => p.steps)).toEqual([['A', 'B']]);
  });
  it('без предела у одной — круга нет', () => {
    expect(l030(ownPair(undefined, 0))).toEqual([]);
    expect(l030(ownPair(0, undefined))).toEqual([]);
  });
  it('смена у цели круг не размыкает: утром выходит тот же прибор, что держит готовое (ядро — так же, № 265)', () => {
    const n = ownPair(0, 0);
    n.stations[1]!.staffing = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 1 }, { until: 24, servers: 0 }] };
    expect(l030(n).map((p) => p.steps)).toEqual([['A', 'B']]);
    const r = simulate(toNetworkCfg(n), { seed: 1, warmup: 0, horizon: 2000 });
    expect(r.deadlock?.steps).toEqual(['A', 'B']);
  });
  it('правило «+люди» в сети — подвижно, как в ядре', () => {
    const n = ownPair(0, 0);
    n.rules = [{ id: 'r', watch: { kind: 'wip' }, above: 10 }] as SandboxNet['rules'];
    expect(l030(n)).toEqual([]);
  });
  it('терпение: при буфере ≥ 1 уход освобождает место — подвижно; при буфере 0 — нет', () => {
    const n = ownPair(1, 1);
    n.source.patienceMean = 5;
    expect(l030(n)).toEqual([]);
    const z = ownPair(0, 0);
    z.source.patienceMean = 5;
    expect(l030(z).length).toBe(1);
  });
});

/** corpus network 243 in the builder model: N0 (pool) → N1 (dedicated ×2, buffer 0) → N2 (pool, buffer 0); one person on N0 and N2 */
function n243(): SandboxNet {
  return {
    source: { lambda: 1 / 1.937, cv: 1, route: 'N0' },
    stations: [
      { id: 'N0', serviceMean: 0.2105, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'N1', prob: 0.3195 }, { to: SANDBOX_SINK, prob: 0.6805 }] },
      { id: 'N1', serviceMean: 0.7173, serviceCv: 1, servers: 2, inputCap: 0, out: [{ to: 'N2', prob: 0.5865 }, { to: SANDBOX_SINK, prob: 0.4135 }] },
      { id: 'N2', serviceMean: 0.7607, serviceCv: 1, servers: 1, staffedBy: 'pool', inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [{ id: 'R0', skills: { N0: 1, N2: 1 } }],
  };
}

describe('Б-189: L030 — человек пула и свои приборы', () => {
  it('№ 243: находка; второй человек на N2, который ничего не держит, — круга нет (его руки всегда освободятся)', () => {
    expect(l030(n243()).map((p) => p.steps)).toEqual([['N1', 'N2']]);
    const n = n243();
    n.resources!.push({ id: 'R1', skills: { N2: 1 } });
    expect(l030(n)).toEqual([]);
  });
  it('второй человек тоже ведёт N0 — оба могут застрять у N1, круг остаётся', () => {
    const n = n243();
    n.resources!.push({ id: 'R1', skills: { N0: 1, N2: 1 } });
    const [p] = l030(n);
    expect(p!.text).toContain('человек «R0» и человек «R1» и приборы «N1» (2)');
  });
  it('человек N2 не держит заявок к N1 (другой ведёт N0) — круга нет', () => {
    const n = n243();
    n.resources = [{ id: 'A0', skills: { N0: 1 } }, { id: 'R0', skills: { N2: 1 } }];
    // A0 waits for N1's servers, N1's servers wait for R0, and R0 waits for nobody — R0 is outside the cycle, the cycle is empty
    expect(l030(n)).toEqual([]);
  });
  it('у держащего навык на цель-пул — продолжает сам (Ф50-Б3), ребро не держит', () => {
    // N1 is a pool step too and R0 has every skill: the person carries the job through, there is nobody to wait for
    const n = n243();
    n.stations[1] = { ...n.stations[1]!, staffedBy: 'pool' };
    n.resources = [{ id: 'R0', skills: { N0: 1, N1: 1, N2: 1 } }];
    expect(l030(n)).toEqual([]);
  });
  it('раздача «ждать своего» на шаге пула — подвижно, как в ядре', () => {
    const n = n243();
    n.stations[2]!.dispatch = { mode: 'owner', shares: { R0: 1 } };
    expect(l030(n)).toEqual([]);
  });
  it('линтер пакета: L030 — предупреждение (пакет годен), путь — inputCap шага, подсказка по коду', () => {
    const pkg = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net: n243(), positions: {} }, { packageId: 'b189', createdAt: '2026-11-23T00:00:00Z' });
    const rep = lintPackage(pkg);
    const hit = rep.issues.filter((i) => i.code === 'L030_ZERO_BUFFER_CYCLE');
    expect(hit.length).toBe(1);
    expect(hit[0]!.level).toBe('warn');
    expect(hit[0]!.path).toBe('/model/stations/1/inputCap');
    expect(hit[0]!.hint).toMatch(/снимите предел буфера/);
    expect(rep.ok).toBe(true);
    expect(rep.issues.filter((i) => i.level === 'error')).toEqual([]);
  });
  it('ядро на той же модели встаёт (№ 243, сид 6 — как замок Б-186), без предела у N1 — нет', () => {
    const run = { seed: 6, warmup: 0, horizon: 2000 };
    let stuck = 0;
    for (let seed = 1; seed <= 5; seed++) if (simulate(toNetworkCfg(n243()), { ...run, seed }).deadlock !== undefined) stuck++;
    expect(stuck).toBeGreaterThan(0);
    const fixed = n243();
    delete fixed.stations[1]!.inputCap;
    for (let seed = 1; seed <= 5; seed++) expect(simulate(toNetworkCfg(fixed), { ...run, seed }).deadlock).toBeUndefined();
  });
});

const DAY = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] };
/** the escalation network (like `b161` in pool-fifo.test.ts): A (pool) → SINK; the bot escalates a quarter to B (pool, buffer 0); h serves A and B */
function b171(shift: boolean): SandboxNet {
  return {
    source: { lambda: 1 / 0.8, cv: 1, route: 'A' },
    stations: [
      { id: 'A', serviceMean: 0.3, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
      { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [
      { id: 'bot', skills: { A: 2 }, executorType: 'agent', agent: { escalateShare: 0.25, escalateTo: 'B' } },
      { id: 'h', skills: { A: 1, B: 1 }, ...(shift ? { staffing: DAY } : {}) },
    ],
  };
}

describe('Б-171: L031 — шаг пула без буфера ребром с общим человеком', () => {
  it('со сменой: находка на B, называет держателя, общего человека и смену', () => {
    const [p, ...rest] = l031(b171(true));
    expect(rest).toEqual([]);
    expect(p!.steps).toEqual(['B']);
    expect(p!.path).toBe('/model/stations/1/inputCap');
    expect(p!.text).toBe('«A» → «B» (шаг пула без буфера): «bot» держит готовое к «B» и ждёт «h», а он(и) же ведёт «A» — готовое стоит за всей очередью «A»; у «h» смена — за время вне смены очередь копится, и поток почти не лечится');
  });
  it('Б-213: без смены у общего человека — нет находки (эффект буфера почти нулевой)', () => {
    expect(l031(b171(false))).toEqual([]);
  });
  it('Б-213: двое общих, смена только у одного — находка, о смене назван только он', () => {
    const n = b171(true);
    n.resources!.push({ id: 'g', skills: { A: 1, B: 1 } });
    const [p, ...rest] = l031(n);
    expect(rest).toEqual([]);
    expect(p!.text).toContain('ждёт «h», «g»');
    expect(p!.text).toContain('; у «h» смена —');
    expect(p!.text).not.toContain('«g» смена');
  });
  it('буфер ≥ 1 у B — нет находки', () => {
    const n = b171(true); n.stations[1]!.inputCap = 1;
    expect(l031(n)).toEqual([]);
  });
  it('человек B не ведёт A (не общий) — нет находки', () => {
    const n = b171(true); n.resources![1] = { id: 'h', skills: { B: 1 }, staffing: DAY };
    expect(l031(n)).toEqual([]);
  });
  it('у держащего есть навык на B (продолжит сам) — нет находки', () => {
    const n = b171(true); n.resources![0] = { ...n.resources![0]!, skills: { A: 2, B: 1 } };
    expect(l031(n)).toEqual([]);
  });
  it('не эскалация, а обычное ребро A → B, держатель без навыка B — та же находка', () => {
    const n = b171(false);
    n.resources = [{ id: 'p', skills: { A: 1 } }, { id: 'h', skills: { A: 1, B: 1 }, staffing: DAY }];
    n.stations[0]!.out = [{ to: 'B', prob: 0.25 }, { to: SANDBOX_SINK, prob: 0.75 }];
    const found = l031(n);
    expect(found.length).toBe(1);
    expect(found[0]!.text).toMatch(/^«A» → «B» \(шаг пула без буфера\): «p» держит готовое к «B» и ждёт «h»/);
  });
  it('ребро с нулевой долей — не ребро', () => {
    const n = b171(false);
    n.resources = [{ id: 'p', skills: { A: 1 } }, { id: 'h', skills: { A: 1, B: 1 }, staffing: DAY }];
    n.stations[0]!.out = [{ to: 'B', prob: 0 }, { to: SANDBOX_SINK, prob: 1 }];
    expect(l031(n)).toEqual([]);
  });
  it('у B раздача «ждать своего» — нет находки', () => {
    const n = b171(true); n.stations[1]!.dispatch = { mode: 'owner', shares: { h: 1 } };
    expect(l031(n)).toEqual([]);
  });
  it('своя станция-источник (не пул) — L031 молчит (общего человека нет)', () => {
    const n = b171(true);
    n.stations[0] = { id: 'A', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.25 }, { to: SANDBOX_SINK, prob: 0.75 }] };
    n.resources = [{ id: 'h', skills: { B: 1 }, staffing: DAY }];
    expect(l031(n)).toEqual([]);
  });
  it('круга здесь нет: L030 молчит (Б-171 — физика буфера 0, не тупик)', () => {
    expect(l030(b171(true))).toEqual([]);
  });
});

describe('детерминизм и чистота', () => {
  it('тот же вход — те же находки; модель не меняется', () => {
    const n = n243();
    const before = JSON.stringify(n);
    expect(JSON.stringify(bufferProblems(n))).toBe(JSON.stringify(bufferProblems(n)));
    expect(JSON.stringify(n)).toBe(before);
  });
  it('сток и источник не шаги: ребро в SINK не держит', () => {
    const n = ownPair(0, 0);
    expect(bufferProblems(n).some((p) => p.steps.includes(SANDBOX_SINK) || p.steps.includes(SANDBOX_SRC))).toBe(false);
  });
});

describe('Б-189: L030 — переделка на себя и эскалация агента шага', () => {
  const single = (): SandboxNet => ({
    source: { lambda: 1, cv: 1, route: 'A' },
    stations: [{ id: 'A', serviceMean: 0.3, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: 'A', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] }],
  });
  it('своя станция без буфера с возвратом на себя: прибор берёт её сам — ни находки, ни тупика в ядре', () => {
    expect(l030(single())).toEqual([]);
    const r = simulate(toNetworkCfg(single()), { seed: 1, warmup: 0, horizon: 2000 });
    expect(r.deadlock).toBeUndefined();
    expect(r.departures).toBeGreaterThan(0.6 * r.arrivals);
  });
  it('эскалация агента шага — тоже ребро: A без рёбер в B, но агент эскалирует в B — круг A ↔ B', () => {
    const n = ownPair(0, 0);
    n.stations[0]!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    expect(l030(n)).toEqual([]);
    n.stations[0]!.agent = { escalateShare: 0.3, escalateTo: 'B' };
    expect(l030(n).map((p) => p.steps)).toEqual([['A', 'B']]);
  });
});

describe('Б-171: L031 — источник не шаг пула', () => {
  it('навык на свою станцию у человека ничего не значит (её ведут свои приборы) — L031 молчит', () => {
    const n = b171(true);
    n.stations[0] = { id: 'A', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.25 }, { to: SANDBOX_SINK, prob: 0.75 }] };
    n.resources = [{ id: 'p', skills: { A: 1 } }, { id: 'h', skills: { A: 1, B: 1 }, staffing: DAY }];
    expect(l031(n)).toEqual([]);
  });
});

describe('Б-189: L030 — границы (замки мутаций)', () => {
  const st = (id: string, out: Array<[string, number]>, extra: Partial<SandboxNet['stations'][number]> = {}): SandboxNet['stations'][number] =>
    ({ id, serviceMean: 0.5, serviceCv: 1, servers: 1, out: out.map(([to, prob]) => ({ to, prob })), ...extra });
  it('эскалация агента шага с долей 0 — не ребро', () => {
    const n = ownPair(0, 0);
    n.stations[0]!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    n.stations[0]!.agent = { escalateShare: 0, escalateTo: 'B' };
    expect(l030(n)).toEqual([]);
  });
  it('навык человека на СВОЮ станцию не делает её заявки его заявками (её держат свои приборы)', () => {
    // N0 (pool, A0) → N1 (dedicated, buffer 0) → N2 (pool, buffer 0, R0); Z (dedicated) → N1. R0 has a "skill" for Z — no cycle
    const n: SandboxNet = {
      source: { lambda: 0.5, cv: 1, route: 'N0' },
      stations: [
        st('N0', [['N1', 0.5], ['Z', 0.5]], { staffedBy: 'pool' }), st('N1', [['N2', 1]], { inputCap: 0 }),
        st('N2', [[SANDBOX_SINK, 1]], { staffedBy: 'pool', inputCap: 0 }), st('Z', [['N1', 1]]),
      ],
      resources: [{ id: 'A0', skills: { N0: 1 } }, { id: 'R0', skills: { N2: 1, Z: 1 } }],
    };
    expect(l030(n)).toEqual([]);
  });
  it('человек, чьё ожидание всегда разрешится, освобождается — и круг через общий с ним шаг распадается', () => {
    // O (pool, R2) ↔ T (pool, R0 and R1), both without buffers; R1 has the skill for O (continues by itself), its other wait is W (dedicated, buffer 0,
    // flows to the sink: its server will free up) — R1 will not get stuck, T always gets a person
    const n: SandboxNet = {
      source: { lambda: 0.5, cv: 1, route: 'O' },
      stations: [
        st('O', [['T', 0.5], ['Q', 0.5]], { staffedBy: 'pool', inputCap: 0 }), st('T', [['O', 0.3], [SANDBOX_SINK, 0.7]], { staffedBy: 'pool', inputCap: 0 }),
        st('Q', [['W', 1]], { staffedBy: 'pool' }), st('W', [[SANDBOX_SINK, 1]], { inputCap: 0 }),
      ],
      resources: [{ id: 'R2', skills: { O: 1 } }, { id: 'R0', skills: { T: 1 } }, { id: 'R1', skills: { T: 1, O: 1, Q: 1 } }],
    };
    expect(l030(n)).toEqual([]);
    // but if R1 has no skill for O, it also holds finished work for O, and the R0/R1 ↔ R2 cycle is real
    n.resources![2] = { id: 'R1', skills: { T: 1, Q: 1 } };
    expect(l030(n).map((p) => p.steps)).toEqual([['O', 'T']]);
  });
  it('два независимых круга — две находки, у каждой только свои шаги', () => {
    const n: SandboxNet = {
      source: { lambda: 0.5, cv: 1, route: 'A' },
      stations: [
        st('A', [['B', 0.4], ['C', 0.3], [SANDBOX_SINK, 0.3]], { inputCap: 0 }), st('B', [['A', 0.5], [SANDBOX_SINK, 0.5]], { inputCap: 0 }),
        st('C', [['D', 0.5], [SANDBOX_SINK, 0.5]], { inputCap: 0 }), st('D', [['C', 0.5], [SANDBOX_SINK, 0.5]], { inputCap: 0 }),
      ],
    };
    expect(l030(n).map((p) => p.steps)).toEqual([['A', 'B'], ['C', 'D']]);
  });
});

describe('Б-213: L031 на сетях корпуса — только со сменой у общего человека', () => {
  // On the full corpus (900 networks, generator corpus.ts, seed 777) the rule fires on 23 networks (23 findings, all with a shift).
  // Here — the b189 fixture (16 networks): findings only on networks 214 and 442.
  const strip = (net: NetworkCfg): NetworkCfg => {
    const n = structuredClone(net) as NetworkCfg & Any;
    for (const r of n.resources ?? []) delete r.staffing;
    return n;
  };
  it('находки — на № 214 и 442 (шаг N2, общий R0 со сменой)', () => {
    const hits = Object.entries(CORPUS).flatMap(([k, { net }]) => l031(fromCfg(net)).map((p) => `${k}:${p.steps.join()}`));
    expect(hits).toEqual(['214:N2', '442:N2']);
  });
  it('у людей убрали смены — ни одной находки на всём корпусе', () => {
    for (const [k, { net }] of Object.entries(CORPUS)) expect(l031(fromCfg(strip(net))), `№ ${k}`).toEqual([]);
  });
});

describe('Б-171: L031 — цель своя станция', () => {
  it('своя цель без буфера — не L031 (её ведут свои приборы, «общего человека» нет), даже если у кого-то «навык» на неё', () => {
    const n = b171(true);
    n.stations[1] = { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] };
    expect(l031(n)).toEqual([]);
  });
});
