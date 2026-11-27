/**
 * Two features:
 *   • model numbers the engine does not read (people of a pool step, input cv under a profile, the share of a type with its own profile) —
 *     `ops readiness` names them in `unread` with a reason; a marked dead number additionally gets the R003 warning. The input is
 *     the case models in docs/cases (clinic: pool steps).
 *   • `--voi-interior k`: probes inside the range catch a non-monotone switch of the choice when the bounds agree.
 *     The decision surface is mocked here (vi.mock `scenarioReport`): the real simulator does not guarantee a non-monotone
 *     response on a case; the VOI code (screening, grid, threshold) is real. Without the flag the behaviour is unchanged (same numbers).
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unreadPaths } from './assumptions.js';
import { opsReadiness, loadNet } from '../cli/ops-more.js';
import { exportSandbox, type SandboxNet } from './sandbox.js';
import { paramValue, setMark } from './param-marks.js';
import { parseOpsArgs } from '../cli/ops-run.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const clinicText = readFileSync(join(CASES, 'clinic', 'model.json'), 'utf8');
const clinic = (): SandboxNet => { const l = loadNet(clinicText); if (Array.isArray(l)) throw new Error('clinic'); return l.net; };

/* ── mocking the decision surface (only for --voi-interior) ── */
const SURF = vi.hoisted(() => ({ path: '', lo: 0, hi: 0 }));
vi.mock('./scenarios.js', async (orig) => {
  const actual = await orig<typeof import('./scenarios.js')>();
  const { paramValue: pv } = await import('./param-marks.js');
  return {
    ...actual,
    scenarioReport: (specs: Array<{ id: string; net: SandboxNet; baseline?: boolean }>) => {
      if (SURF.path === '') throw new Error('поверхность не задана');
      const v = pv(specs[0]!.net, SURF.path) ?? NaN;
      const win = v > SURF.lo && v < SURF.hi; // the variant beats the baseline ONLY inside a narrow window of the range
      const base = [100, 100.2, 99.8, 100.1];
      const rows = specs.map((s, i) => {
        const per = i === 0 ? base : base.map((x) => (win ? x - 20 : x + 0.5));
        const mean = per.reduce((a, x) => a + x, 0) / per.length;
        return { id: s.id, per, mean };
      });
      const b = rows[0]!.mean;
      return {
        rows: rows.map((r, i) => ({ id: r.id, mean: r.mean, diff: r.mean - b, verdict: i === 0 ? 'same' : win ? 'better' : 'worse' })),
        run: { scenarios: rows.map((r) => ({ id: r.id, mean: r.mean, perRep: r.per, engineKey: undefined })) },
      };
    },
  };
});

describe('U3-П2 Б-701: мёртвые числа — сказать, а не молчать', () => {
  it('клиника: люди шагов пула названы в readiness.unread с причиной; в markablePaths их нет', () => {
    const net = clinic();
    const u = unreadPaths(net);
    const pools = net.stations.filter((s) => s.staffedBy === 'pool').map((s) => `${s.id}.servers`);
    expect(pools.length).toBeGreaterThan(0);
    expect(u.map((x) => x.path)).toEqual(expect.arrayContaining(pools));
    for (const x of u) expect(x.why).toMatch(/не действует/);
    const doc = opsReadiness(clinicText, 'model.json');
    expect(doc.status).toBe('ok');
    expect(doc.result!.unread!.map((x) => x.path)).toEqual(u.map((x) => x.path));
    expect(doc.result!.unread![0]!.value).toBe(paramValue(net, u[0]!.path));
    expect(doc.result!.params.some((p) => pools.includes(p.path))).toBe(false); // the "where the number comes from" screen does not list them — now this is stated separately
    // a finding on a real case: the clinic's arrivals are an hourly profile while the input cv is marked — a mark on a dead number → R003;
    // the people of pool steps are not marked — they only get a line in unread
    const marked = doc.result!.unread!.filter((x) => x.tag !== null).map((x) => x.path);
    expect(marked).toContain('source.cv');
    expect(doc.warnings.filter((w) => w.code === 'R003_UNREAD_MARKED').map((w) => w.paramId)).toEqual(marked);
    expect(marked.some((x) => pools.includes(x))).toBe(false);
  });
  it('помеченное мёртвое число — предупреждение R003 (метка ни на что не влияет)', () => {
    const net = clinic();
    const p = net.stations.find((s) => s.staffedBy === 'pool')!.id + '.servers';
    const marked = setMark(net, p, { tag: 'measured', source: 'пересчёт' });
    const doc = opsReadiness(exportSandbox(marked), 'm.json');
    const w = doc.warnings.filter((x) => x.code === 'R003_UNREAD_MARKED');
    expect(w.map((x) => x.paramId)).toContain(p);
    expect(opsReadiness(clinicText, 'model.json').warnings.some((x) => x.paramId === p)).toBe(false);
    expect(doc.result!.unread!.find((x) => x.path === p)!.tag).toBe('measured');
  });
  it('модель без мёртвых чисел — поля unread нет (вывод прежний до бита)', () => {
    // synthetic-log has no pool: a step's people are the servers number (effective), and there is no arrival profile
    const l = loadNet(readFileSync(join(CASES, 'synthetic-log', 'net.json'), 'utf8'));
    if (Array.isArray(l)) throw new Error('synthetic-log');
    expect(unreadPaths(l.net).map((x) => x.path)).toEqual(['GATE.servers']);
    const alive: SandboxNet = { ...l.net, stations: l.net.stations.map((x) => ({ ...x, staffedBy: undefined })), resources: [] };
    expect(unreadPaths(alive)).toEqual([]);
    const text = exportSandbox(alive);
    const doc = opsReadiness(text, 'net.json');
    expect(doc.status).toBe('ok');
    expect('unread' in doc.result!).toBe(false);
  });
});

describe('U3-П2 Б-703: --voi-interior', () => {
  it('разбор: k 1…4, только вместе с --voi', () => {
    expect(parseOpsArgs(['readiness', 'n.json', '--voi', '--voi-interior', '2'])).toMatchObject({ ok: true, args: { voi: true, voiInterior: 2 } });
    expect(parseOpsArgs(['readiness', 'n.json', '--voi-interior', '2'])).toMatchObject({ ok: false, error: expect.stringMatching(/только вместе с --voi/) });
    expect(parseOpsArgs(['readiness', 'n.json', '--voi', '--voi-interior', '5'])).toMatchObject({ ok: false });
    expect(parseOpsArgs(['readiness', 'n.json', '--voi', '--voi-interior', '0'])).toMatchObject({ ok: false });
    expect(parseOpsArgs(['run', 'n.json', '--out', 'o', '--voi-interior', '1'])).toMatchObject({ ok: false });
  });
  it('выбор меняется только внутри вилки: без проб — пропуск, с пробами — пойман, порог и замер названы', async () => {
    const { valueOfInformation } = await import('./voi.js');
    const net = clinic();
    const path = net.stations.find((s) => s.staffedBy !== 'pool')!.id + '.serviceMean';
    const v = paramValue(net, path)!;
    // range ±25 % (an assumption without a range): bounds v·0.75 and v·1.25; the k=1 probe — v·1.125 — is inside the window (v·1.11; v·1.13);
    // the grid (q 0.1…0.9 of the triangular) — ≈v·0.862, 0.944, 1, 1.056, 1.138 — MISSES the window
    Object.assign(SURF, { path, lo: v * 1.11, hi: v * 1.13 });
    const specs = [{ id: 'base', label: 'база', net, baseline: true }, { id: 'v1', label: 'вариант', net }];
    const cfg = { seed: 1, R: 4, warmup: 10, horizon: 100, metric: 'leadMean' as const, minEffectPct: 5 };
    const off = valueOfInformation(specs, cfg);
    if ('refused' in off) throw new Error(off.refused);
    const itOff = off.items.find((x) => x.path === path)!;
    expect(itOff.edges).toEqual({ lo: 'base', hi: 'base' });
    expect(itOff.evppi).toBe(0);
    expect(itOff.interiorSwitch).toBeUndefined();
    expect(off.interior).toBeUndefined();
    expect(off.method).toMatch(/немонотонное переключение внутри вилки при одинаковых краях не ловится/);
    const on = valueOfInformation(specs, { ...cfg, interior: 1 });
    if ('refused' in on) throw new Error(on.refused);
    const it1 = on.items.find((x) => x.path === path)!;
    expect(it1.interiorSwitch).toEqual({ value: expect.closeTo(v * 1.125, 9), recommended: 'v1' });
    expect(it1.threshold).not.toBeNull();
    expect(it1.threshold!.beyond).toBe('v1');
    expect(it1.why).toMatch(/немонотонное/);
    expect(on.interior).toBe(1);
    expect(on.measureFirst).toBe(path);
    // the grid misses the window: the loss by the grid is 0, but that is not "does not pay off" — it is stated as underestimated
    expect(it1.switchShare).toBe(0);
    expect(it1.why).toMatch(/прошла мимо/);
    expect(on.stop.stop).toBe(false);
    expect(on.stop.why).toMatch(/не доказано «не окупается».*прошла мимо/);
    expect(on.runs).toBeGreaterThan(off.runs);
    // other numbers: probes exist but there is no switch — their rows are the same as without probes
    for (const x of off.items.filter((y) => y.path !== path)) expect(on.items.find((y) => y.path === x.path)!).toEqual(x);
  }, 120_000);
});
