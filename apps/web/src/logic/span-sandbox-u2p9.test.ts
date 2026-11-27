/**
 * New sandbox and package fields reach every layer (the physics is verified in the core: `span-hold.test.ts`,
 * `step-patience.test.ts`, `fork-transit.test.ts`):
 *  - `keep`/`release` holding: validation (same as the engine's), engine, file/package, schema;
 *  - a step's own patience `patienceMean`: validation, engine, the Erlang A reference for a single step, file/package;
 *  - a parallel branch through a road: the sandbox check no longer says "bypasses the barrier";
 *  - levers/marks: `asset.<id>.capacity`, `<road>.capacity`, `<step>.patienceMean`, `source.patienceMean`.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type StationCfg } from '@ops/core';
import {
  toNetworkCfg, validateSandbox, exportSandbox, importSandbox, patienceReference, estimateEventCount, SANDBOX_SINK, type SandboxNet,
} from './sandbox.js';
import { paramValue, withParam } from './param-marks.js';
import { applyLever, leverProblems } from './optimize.js';
import { checkPackageShape } from '../contract/validate.js';
import { migrate } from '../contract/migrate.js';

const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);

/** clinic: registration → chair (takes and holds it) → wait for anaesthesia (road) → treatment (releases the chair) */
const clinic = (): SandboxNet => ({
  source: { lambda: 1.5, cv: 1 },
  stations: [
    { id: 'REG', serviceMean: 0.1, serviceCv: 1, servers: 2, out: [{ to: 'SEAT', prob: 1 }] },
    { id: 'SEAT', serviceMean: 0.1, serviceCv: 1, servers: 4, needs: ['chair'], keep: ['chair'], out: [{ to: 'WAIT', prob: 1 }] },
    { id: 'CURE', serviceMean: 0.5, serviceCv: 1, servers: 2, release: ['chair'], out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  transits: [{ id: 'WAIT', meanTime: 0.3, cv: 1, out: [{ to: 'CURE', prob: 1 }] }],
  assets: [{ id: 'chair', capacity: 3 }],
});

describe('Б-860: удержание на отрезке — песочница', () => {
  it('годная сеть: проверка чиста, поля едут в движок, кресло держится от SEAT до CURE', () => {
    expect(errors(clinic())).toEqual([]);
    const cfg = toNetworkCfg(clinic());
    const seat = cfg.nodes.find((n) => n.id === 'SEAT') as StationCfg;
    expect(seat.keep).toEqual(['chair']);
    expect((cfg.nodes.find((n) => n.id === 'CURE') as StationCfg).release).toEqual(['chair']);
    const r = simulate(cfg, { seed: 2, warmup: 500, horizon: 20_500 });
    // Little's law for the chair: occupied = λ·(SEAT + road + CURE wait and work) — more than one SEAT time
    const a = r.assets![0]!;
    const cure = r.stations.find((s) => s.id === 'CURE')!;
    const seatM = r.stations.find((s) => s.id === 'SEAT')!;
    const expected = 1.5 * (0.1 + 0.3 + cure.Wq + 0.5);
    expect(Math.abs(a.usedMean - expected) / expected).toBeLessThan(0.05);
    expect(seatM.Wq).toBeGreaterThan(0); // waiting for the chair
  });

  it('ошибка движка — та же у песочницы: шаг на отрезке захватывает', () => {
    const n = clinic();
    n.assets!.push({ id: 'room', capacity: 1 });
    n.stations[2]!.needs = ['room'];
    expect(errors(n).join('\n')).toMatch(/станция «CURE» берёт «room», а заявка уже может держать «chair» \(взят на «SEAT»\)/);
    const n2 = clinic();
    delete n2.stations[1]!.keep;
    expect(errors(n2).join('\n')).toMatch(/отдать \(release\) «chair» — ни один шаг его не держит/);
  });

  it('файл и пакет: keep / release / patienceMean переживают круг, схема пакета их принимает', () => {
    const n = clinic();
    n.stations[2]!.patienceMean = 4;
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.stations[1]!.keep).toEqual(['chair']);
    expect(back.stations[2]!.release).toEqual(['chair']);
    expect(back.stations[2]!.patienceMean).toBe(4);
    const pkg = migrate(JSON.parse(exportSandbox(n)), { packageId: 'u2p9', createdAt: '2026-11-26T00:00:00Z' });
    expect(checkPackageShape(pkg).ok).toBe(true);
    const bad = structuredClone(pkg) as unknown as { model: { stations: Array<Record<string, unknown>> } };
    bad.model.stations[2]!['patienceMean'] = -1;
    expect(checkPackageShape(bad).ok).toBe(false);
  });

  it('бюджет событий растёт на отдачу (событие раздачи) и на своё терпение', () => {
    // without the road: the visit estimate (`visitRatios`) does not pass through a road — steps behind the road get zero in the budget
    const direct = (): SandboxNet => { const n = clinic(); n.stations[1]!.out = [{ to: 'CURE', prob: 1 }]; delete n.transits; return n; };
    const plain = direct();
    delete plain.stations[1]!.keep;
    delete plain.stations[2]!.release;
    const withSpan = estimateEventCount(direct(), 1000, 1);
    expect(withSpan).toBeGreaterThan(estimateEventCount(plain, 1000, 1));
    const pat = direct();
    pat.stations[2]!.patienceMean = 3;
    expect(estimateEventCount(pat, 1000, 1)).toBeGreaterThan(withSpan);
  });
});

describe('Б-861: своё терпение шага — песочница', () => {
  const one = (pm?: number): SandboxNet => ({
    source: { lambda: 12, cv: 1 },
    stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 10, ...(pm !== undefined ? { patienceMean: pm } : {}), out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  });
  it('едет в движок экспонентой; ≤ 0 не едет; отрицательное — ошибка проверки', () => {
    expect((toNetworkCfg(one(2)).nodes.find((n) => n.id === 'S') as StationCfg).patience).toEqual({ kind: 'exponential', mean: 2 });
    expect((toNetworkCfg(one(0)).nodes.find((n) => n.id === 'S') as StationCfg).patience).toBeUndefined();
    expect(errors(one(-1)).join('\n')).toMatch(/Терпение на шаге/);
  });
  it('эталон Erlang A — и для своего терпения единственного шага (у источника терпения нет)', () => {
    const card = patienceReference(one(2));
    expect(card).not.toBeNull();
    expect(card!.applicable).toBe(true);
    expect(patienceReference(one())).toBeNull();
  });
});

describe('Б-862: ветвь параллели через дорогу — песочница', () => {
  const mfg = (startWithRoad: boolean): SandboxNet => ({
    source: { lambda: 0.2, cv: 1, route: 'F' },
    stations: [
      { id: 'CUT', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: 'J', prob: 1 }] },
      ...(startWithRoad ? [] : [{ id: 'BUY', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: 'SUP', prob: 1 }] }]),
      { id: 'ASM', serviceMean: 1, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    transits: [{ id: 'SUP', meanTime: 3, cv: 1, out: [{ to: 'J', prob: 1 }] }],
    forks: [{ id: 'F', branches: ['CUT', startWithRoad ? 'SUP' : 'BUY'] }],
    joins: [{ id: 'J', out: [{ to: 'ASM', prob: 1 }] }],
  });
  it('«закупка → дорога поставщика → сборка» — без «мимо барьера», движок собирает', () => {
    expect(errors(mfg(false)).filter((t) => /барьер/.test(t))).toEqual([]);
    const r = simulate(toNetworkCfg(mfg(false)), { seed: 4, warmup: 200, horizon: 10_200 });
    expect(r.forkJoin!.assembled).toBeGreaterThan(1000);
  });
  it('ветвь, начинающаяся дорогой, — законна', () => {
    expect(errors(mfg(true)).filter((t) => /барьер|не станция/.test(t))).toEqual([]);
  });
  it('дорога в ветви уходит на выход — по-прежнему «мимо барьера»', () => {
    const n = mfg(false);
    n.transits![0]!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    expect(errors(n).join('\n')).toMatch(/ветвь «BUY» уходит мимо барьера/);
  });
});

describe('Б-863: рычаги на места и терпение', () => {
  it('asset.<id>.capacity — число модели; рычаг меняет ёмкость; дробное — отказ', () => {
    const n = clinic();
    expect(paramValue(n, 'asset.chair.capacity')).toBe(3);
    expect(withParam(n, 'asset.chair.capacity', 4).assets![0]!.capacity).toBe(4);
    expect(() => withParam(n, 'asset.chair.capacity', 3.5)).toThrow(/мест целое/);
    const lv = { id: 'chair4', cost: 100, ops: [{ set: 'asset.chair.capacity', value: 4 }] };
    expect(leverProblems(n, lv)).toEqual([]);
    expect(applyLever(n, lv).assets![0]!.capacity).toBe(4);
    expect(paramValue(n, 'asset.nope.capacity')).toBeUndefined();
  });
  it('у ресурса с расписанием ёмкость не действует — отказ с причиной, а не «изменено»', () => {
    const n = clinic();
    n.assets![0]!.schedule = { steps: [{ until: 24, servers: 3 }], period: 24 };
    const probs = leverProblems(n, { id: 'x', cost: 1, ops: [{ set: 'asset.chair.capacity', value: 4 }] });
    expect(probs.map((p) => p.text).join('\n')).toMatch(/расписание \(schedule\)/);
  });
  it('<дорога>.capacity — только если вместимость задана; <шаг>.patienceMean и source.patienceMean — только если заданы', () => {
    const n = clinic();
    expect(paramValue(n, 'WAIT.capacity')).toBeUndefined();
    n.transits![0]!.capacity = 10;
    expect(withParam(n, 'WAIT.capacity', 12).transits![0]!.capacity).toBe(12);
    expect(paramValue(n, 'CURE.patienceMean')).toBeUndefined();
    n.stations[2]!.patienceMean = 4;
    expect(withParam(n, 'CURE.patienceMean', 8).stations[2]!.patienceMean).toBe(8);
    expect(paramValue(n, 'source.patienceMean')).toBeUndefined();
    n.source.patienceMean = 2;
    expect(withParam(n, 'source.patienceMean', 3).source.patienceMean).toBe(3);
    // road time was already a lever target, and the lever works
    expect(leverProblems(n, { id: 'fast', cost: 1, ops: [{ scale: 'WAIT.meanTime', by: 0.5 }] })).toEqual([]);
  });
});

describe('U2-П9 ревью (LOW-2): рычаг мест — не меньше одного (общая проверка числа)', () => {
  it('asset.<id>.capacity = 0 / −1 — отказ', () => {
    expect(() => withParam(clinic(), 'asset.chair.capacity', 0)).toThrow(/asset\.chair\.capacity: 0/);
    expect(() => withParam(clinic(), 'asset.chair.capacity', -1)).toThrow(/asset\.chair\.capacity: -1/);
  });
});
