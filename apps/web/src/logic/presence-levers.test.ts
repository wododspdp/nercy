/**
 * People's presence within a shift is a model number (mark, range, tornado,
 * readiness); roads that eat the mean are named, and "holds" is measured by the work without roads.
 * The schedule comes from the real producer (`rulesToStaffing`: shift rules of a person's card → steps).
 */
import { describe, it, expect } from 'vitest';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { rulesToStaffing } from './mechanisms-edit.js';
import { paramValue, presenceMean, setMark, withParam, withPresenceMean } from './param-marks.js';
import { markablePaths } from './assumptions.js';
import { listSensitivityParams, markPathToParamId, originPathOf, planTornado, runTornado, shiftParam } from './sensitivity.js';
import { applyEdge, inputSpread, modelRobustness, roadShareOf, verdictFlips } from './robustness.js';
import { opsReadiness } from '../cli/ops-more.js';

// weekdays 9–18 "present" 0.6; weekends 10–14 always: (5·9·0.6 + 2·4·1) / (5·9 + 2·4) = 35/53
const STAFF = rulesToStaffing([
  { days: 'weekdays', from: 9, to: 18, mode: 'present', presence: 0.6 },
  { days: 'weekend', from: 10, to: 14, mode: 'present' },
]);
const NO_PRES = rulesToStaffing([{ days: 'all', from: 9, to: 18, mode: 'present' }]);

function net(): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1, route: 'A' },
    stations: [
      { id: 'A', label: 'Приём', serviceMean: 0.4, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [
      { id: 'p1', label: 'Старший', skills: { A: 1 }, staffing: STAFF },
      { id: 'p2', label: 'Линия', skills: { A: 1 }, staffing: NO_PRES },
      { id: 'p3', label: 'Всегда', skills: { A: 1 } },
    ],
  };
}

describe('W4b М4: присутствие — число модели', () => {
  it('среднее по часам смен; нет presence в расписании — числа нет', () => {
    expect(presenceMean(STAFF)).toBeCloseTo(35 / 53, 12);
    expect(presenceMean(NO_PRES)).toBeUndefined();
    expect(presenceMean(undefined)).toBeUndefined();
    expect(paramValue(net(), 'person.p1.presence')).toBeCloseTo(35 / 53, 12);
    expect(paramValue(net(), 'person.p2.presence')).toBeUndefined();
    expect(paramValue(net(), 'person.p3.presence')).toBeUndefined();
  });

  it('сдвиг среднего: вниз и вверх ровно до цели, вероятности в (0; 1], на месте — бит-в-бит', () => {
    for (const v of [0.2, 0.5, 0.9, 1]) {
      const s = withPresenceMean(STAFF, v)!;
      expect(presenceMean(s), String(v)).toBeCloseTo(v, 12);
      for (const st of s.steps) if (st.presence !== undefined) { expect(st.presence).toBeGreaterThan(0); expect(st.presence).toBeLessThanOrEqual(1); }
      // shift hours are not touched
      expect(s.steps.map((x) => [x.until, x.servers])).toEqual(STAFF.steps.map((x) => [x.until, x.servers]));
    }
    expect(withPresenceMean(STAFF, presenceMean(STAFF)!)).toEqual(STAFF);
    // down: a step without the field (always present) gets a share; the shape is preserved (the weekday/weekend ratio)
    const down = withPresenceMean(STAFF, 0.33)!;
    const wk = down.steps.find((x) => x.servers > 0 && x.until <= 24)!;
    const we = down.steps.filter((x) => x.servers > 0).at(-1)!;
    expect(wk.presence! / we.presence!).toBeCloseTo(0.6, 12);
    // up: absence shrinks — an "always" step stays without the field
    const up = withPresenceMean(STAFF, 0.9)!;
    expect(up.steps.filter((x) => x.servers > 0).at(-1)!.presence).toBeUndefined();
    expect(withPresenceMean(NO_PRES, 0.5)).toBeUndefined();
    expect(() => withPresenceMean(STAFF, 0)).toThrow(/больше 0/);
    expect(() => withPresenceMean(STAFF, 1.2)).toThrow(/не больше 1/);
  });

  it('путь метки: withParam, setMark с вилкой, отказ вне (0; 1], markablePaths — только где присутствие задано', () => {
    const n = withParam(net(), 'person.p1.presence', 0.5);
    expect(paramValue(n, 'person.p1.presence')).toBeCloseTo(0.5, 12);
    expect(() => withParam(net(), 'person.p2.presence', 0.5)).toThrow(/нет вероятности «на месте»/);
    const m = setMark(net(), 'person.p1.presence', { tag: 'assumed', lo: 0.4, hi: 0.8 });
    expect(m.params!['person.p1.presence']).toMatchObject({ lo: 0.4, hi: 0.8 });
    expect(() => setMark(net(), 'person.p1.presence', { tag: 'assumed', lo: 0.4, hi: 1.5 })).toThrow(/не больше 1/);
    expect(() => setMark(net(), 'person.p1.presence', { tag: 'assumed', lo: 0, hi: 0.5 })).toThrow(/больше 0/);
    const paths = markablePaths(net());
    expect(paths).toContain('person.p1.presence');
    expect(paths.filter((p) => p.endsWith('.presence'))).toEqual(['person.p1.presence']);
  });

  it('рычаг торнадо: есть, сдвиг ±10 %, путь ↔ id; без вилки — раньше прочих рычагов без вилки', () => {
    const lv = listSensitivityParams(net()).filter((p) => p.kind === 'presence');
    expect(lv.map((p) => p.id)).toEqual(['person.p1.presence']);
    expect(originPathOf(lv[0]!)).toBe('person.p1.presence');
    expect(markPathToParamId('person.p1.presence')).toBe('person.p1.presence');
    const sh = shiftParam(net(), 'person.p1.presence', 0.1);
    expect(sh.ok).toBe(true);
    if (sh.ok) { expect(sh.actualRel).toBeCloseTo(0.1, 12); expect(paramValue(sh.net, 'person.p1.presence')).toBeCloseTo((35 / 53) * 1.1, 12); }
    // hitting 1: the actual shift is smaller than requested and is named
    const big = shiftParam(net(), 'person.p1.presence', 0.9);
    expect(big.ok && big.actualRel).toBeCloseTo(1 / (35 / 53) - 1, 12);
    const full = withParam(net(), 'person.p1.presence', 1);
    expect(shiftParam(full, 'person.p1.presence', 0.1)).toMatchObject({ ok: false });
    // a limit of one lever: without ranges presence goes first, not τ/cv
    const plan = planTornado(net(), { seed: 1, R: 4, warmup: 10, horizon: 200, metric: 'leadMean', maxParams: 1 });
    expect(plan.params.map((p) => p.id)).toEqual(['person.p1.presence']);
    // with a range on τ — it is first (ranges go earlier), presence — right after it
    const ranged = setMark(net(), 'A.serviceMean', { tag: 'assumed', lo: 0.3, hi: 0.5 });
    const plan2 = planTornado(ranged, { seed: 1, R: 4, warmup: 10, horizon: 200, metric: 'leadMean', maxParams: 2, useRanges: true });
    expect(plan2.params.map((p) => p.id)).toEqual(['A.tau', 'person.p1.presence']);
  });

  it('readiness: присутствие — ядро (без метки → R001), смены — R002', () => {
    const r = opsReadiness(exportSandbox(net()), 'p.json');
    expect(r.result!.missing.map((m) => m.path)).toContain('person.p1.presence');
    expect(r.warnings.find((w) => w.paramId === 'person.p1.presence')!.text).toBe('присутствие в смене «Старший»: без метки — нужен замер или журнал');
    expect(r.warnings.filter((w) => w.code === 'R002_NOT_CHECKED').map((w) => w.path)).toEqual(['/model/resources/p1/staffing', '/model/resources/p2/staffing']);
    const ok = opsReadiness(exportSandbox(setMark(net(), 'person.p1.presence', { tag: 'measured' })), 'p.json').result!;
    expect(ok.missing.map((m) => m.path)).not.toContain('person.p1.presence');
  });
});

/** A road as long as 80 % of the mean: "holds" by the mean would speak about the road, not the work. */
function roadNet(roadMean: number): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1, route: 'A' },
    stations: [
      { id: 'A', label: 'Приём', serviceMean: 0.8, serviceCv: 1, servers: 1, out: [{ to: 'ROAD', prob: 1 }] },
    ],
    transits: [{ id: 'ROAD', label: 'Поздний штраф', meanTime: roadMean, cv: 0.2, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    params: { 'A.serviceMean': { tag: 'assumed', lo: 0.7, hi: 0.9 } },
  };
}
const CFG = { seed: 7, R: 20, warmup: 200, horizon: 3000, metric: 'leadMean' as const, useRanges: true };

describe('ревью W4: край вилки присутствия у варианта, поднявшего присутствие', () => {
  it('applyEdge упирается в 1, а не бросает; переворот вердикта число проверяет', () => {
    const base = setMark(net(), 'person.p1.presence', { tag: 'assumed', lo: 0.4, hi: 0.8 });
    const up = withParam(base, 'person.p1.presence', 0.9);
    // relatively: 0.9 × 0.8 / (35/53) ≈ 1.09 → 1
    expect(paramValue(applyEdge(up, base, 'person.p1.presence', 0.8), 'person.p1.presence')).toBe(1);
    // inside (0;1] — the relative shift as before: 0.9 × 0.4 / (35/53)
    expect(paramValue(applyEdge(up, base, 'person.p1.presence', 0.4), 'person.p1.presence')).toBeCloseTo(0.9 * 0.4 / (35 / 53), 12);
    const rep = verdictFlips([{ id: 'v0', label: 'как есть', net: base, baseline: true }, { id: 'v1', label: 'больше на месте', net: up }],
      { seed: 5, R: 4, warmup: 50, horizon: 1500, metric: 'leadMean' });
    expect(rep.notChecked.map((x) => x.path)).not.toContain('person.p1.presence');
    expect(rep.checks.some((c) => c.path === 'person.p1.presence' && c.variantId === 'v1')).toBe(true);
  }, 120_000);
});

describe('W4b М4: дороги в среднем названы, «держится» — по работе без дорог', () => {
  it('доля дорог по базовым повторам; без дорог — null', () => {
    const rep = runTornado(roadNet(20), CFG);
    const rs = roadShareOf(roadNet(20), rep.baseReps)!;
    expect(rs.top).toMatchObject({ id: 'ROAD', label: 'Поздний штраф', meanTime: 20 });
    // one road and everyone passes it: per job ≈ its mean (the window cuts the tail — tolerance 5 %)
    expect(rs.perJob / 20).toBeGreaterThan(0.95);
    expect(rs.perJob / 20).toBeLessThan(1.05);
    expect(rs.share).toBeGreaterThan(0.5);
    // half of the jobs pass the road: per departed job — half of its mean, not the whole mean
    const half: SandboxNet = { ...roadNet(20), stations: [{ ...roadNet(20).stations[0]!, out: [{ to: 'ROAD', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }] }] };
    const rh = roadShareOf(half, runTornado(half, CFG).baseReps)!;
    expect(rh.perJob / 10).toBeGreaterThan(0.85);
    expect(rh.perJob / 10).toBeLessThan(1.15);
    const noRoad: SandboxNet = { ...roadNet(20), transits: [], stations: [{ ...roadNet(20).stations[0]!, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    expect(roadShareOf(noRoad, rep.baseReps)).toBeNull();
  });

  it('дорога > половины среднего: отклонение — от работы без дорог, дорога названа', () => {
    const n = roadNet(20);
    const rep = runTornado(n, CFG);
    const r = modelRobustness(n, rep, null);
    const rs = roadShareOf(n, rep.baseReps)!;
    const e = rep.entries.find((x) => x.param.id === 'A.tau')!;
    const devWork = Math.max(Math.abs(e.yDown - rep.baseMean), Math.abs(e.yUp - rep.baseMean)) / (rep.baseMean - rs.perJob);
    const devAll = Math.max(Math.abs(e.yDown - rep.baseMean), Math.abs(e.yUp - rep.baseMean)) / rep.baseMean;
    // measured: by the mean with the road the shift drowns (< 10 %), by the work — it does not
    expect(devAll).toBeLessThan(0.1);
    expect(devWork).toBeGreaterThan(0.1);
    expect(r.holds).toBe(false);
    expect(r.headline).toContain('«среднее время в системе без дорог» уходит до');
    expect(r.headline).toContain(`до ${Math.round(devWork * 100)} %`);
    expect(r.headline).toContain('больше всех «Поздний штраф» (20 в пути');
    expect(r.headline).toContain('«держится» меряется по работе без дорог');
    expect(r.holdsIf[0]).toContain('работы без дорог');
  });

  it('короткая дорога (меньше половины) — мерка прежняя, дорога названа без смены мерки', () => {
    const n = roadNet(0.5);
    const rep = runTornado(n, CFG);
    const r = modelRobustness(n, rep, null);
    expect(r.headline).not.toContain('без дорог');
    expect(r.headline).toContain('больше всех «Поздний штраф»');
    expect(r.holdsIf[0]).not.toContain('работы без дорог');
  });

  it('разброс входа («все вилки сразу») — тоже от работы без дорог; дороги — только у метрики «среднее»', () => {
    const n: SandboxNet = { ...roadNet(20), params: { 'A.serviceMean': { tag: 'assumed', lo: 0.5, hi: 1.1 } } };
    const rep = runTornado(n, CFG);
    const inp = inputSpread(n, { seed: 7, R: 20, warmup: 200, horizon: 3000, metric: 'leadMean', samples: 8 }).spread!;
    const rs = roadShareOf(n, rep.baseReps)!;
    const dev = (d: number): number => Math.max(Math.abs(inp.fromInput.lo - inp.base), Math.abs(inp.fromInput.hi - inp.base)) / d;
    expect(dev(inp.base)).toBeLessThan(0.1);
    expect(dev(inp.base - rs.perJob)).toBeGreaterThan(0.1);
    // a tornado without levers — "holds" is decided only by the input spread
    const r = modelRobustness(n, { ...rep, entries: [] }, inp);
    expect(r.holds).toBe(false);
    expect(r.headline).toContain(`уходит до ${Math.round(dev(inp.base - rs.perJob) * 100)} %`);
    // throughput is not time: there are no roads in it
    const thr = runTornado(n, { ...CFG, metric: 'throughput' });
    expect(modelRobustness(n, thr, null).headline).not.toContain('дороги');
  });

  it('рычаг присутствия гоняется торнадо: оба плеча посчитаны', () => {
    const rep = runTornado(net(), { seed: 3, R: 6, warmup: 50, horizon: 1500, metric: 'leadMean', maxParams: 1 });
    const e = rep.entries.find((x) => x.param.kind === 'presence')!;
    expect(Number.isFinite(e.yDown) && Number.isFinite(e.yUp)).toBe(true);
    expect(e.relUp).toBeCloseTo(0.1, 12);
  });
});
