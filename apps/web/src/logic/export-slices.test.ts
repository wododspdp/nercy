/**
 * Export of series slices and of the lost `blocked`/`servers` channels.
 *
 * The known gap was stated briefly — "slices are not exported to series.csv".
 * Measurements showed the hole is wider: the series table had no `blocked` either, i.e.
 * the OCCUPANCY the screen prints, `(busy + blocked) / c(t)`, could not be
 * reconstructed from the export at all. This is the same defect that made
 * a blocked node look free — only moved into the CSV.
 *
 * So the main lock here is NOT "the file has rows" but "the number computed
 * FROM THE EXPORT matches the number in the PANEL". A file from which the screen
 * cannot be recomputed is not an export of that screen.
 *
 * The second lock is PER CLASS, not total: the lesson in a number — the mutation "all
 * departures go to class 0" passes the check `Σ = departures`, because the sum
 * matches while the truth is lost.
 */
import { describe, it, expect } from 'vitest';
import { simulate, singleStationNet, tandemNet, type NetworkCfg, type RunResult } from '@ops/core';
import { seriesCsv, seriesSlicesCsv, runExportFiles } from './export-run.js';
import { analyzeSeries, OVERLOAD_THRESHOLD } from './series-analysis.js';

const CFG = { seed: 20260806, warmup: 500, horizon: 20_000, telemetry: { bucket: 200 } } as const;

/** CSV parsing: these data never contain quotes (verified by the export-run locks). */
function parseCsv(text: string): { header: string[]; rows: string[][] } {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = body.trimEnd().split('\n');
  return { header: lines[0]!.split(','), rows: lines.slice(1).map((l) => l.split(',')) };
}

/** Classes with DIFFERENT τ and different shares — otherwise a slice is indistinguishable from the overall series. */
function classesNet(): NetworkCfg {
  const net = singleStationNet(
    { kind: 'exponential', mean: 1 / 1.2 },
    { kind: 'exponential', mean: 1 },
    2,
  );
  const src = net.nodes.find((n) => n.kind === 'source') as { classes?: unknown };
  src.classes = [
    { id: 'VIP', share: 0.3, priority: 0, service: { kind: 'exponential', mean: 0.6 } },
    { id: 'MASS', share: 0.7, priority: 1, service: { kind: 'exponential', mean: 1.2 } },
  ];
  return net;
}

/** A pool of two unequal people: their work shares must differ. */
function poolNet(): NetworkCfg {
  const net = singleStationNet(
    { kind: 'exponential', mean: 1 / 1.2 },
    { kind: 'exponential', mean: 1 },
    2,
  );
  const st = net.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' };
  st.staffedBy = 'pool';
  net.resources = [
    { id: 'R1', skills: { A: 1 } },
    { id: 'R2', skills: { A: 1.4 } },
  ];
  return net;
}

/**
 * A tandem with a TIGHT buffer at the second station: the first one is idle not because
 * it has nothing to do but because it is not being accepted. On exactly such a scene
 * `busy/c` and `(busy+blocked)/c` diverge — that is where we check the export.
 */
function blockingNet(): NetworkCfg {
  return tandemNet(
    { kind: 'exponential', mean: 1 },
    [
      { kind: 'lognormal', mean: 0.7, cv: 0.4 },
      { kind: 'lognormal', mean: 0.95, cv: 0.4 },
    ],
    { inputCap: 1 },
  );
}

const clsRun = simulate(classesNet(), { ...CFG, telemetry: { bucket: 200, byClass: true } });
const poolRun = simulate(poolNet(), { ...CFG, telemetry: { bucket: 200, byResource: true } });
const blockRun = simulate(blockingNet(), CFG);

/* ───────────── 1. The scenes are not degenerate: without this the locks below are empty ───────────── */

describe('Ф51-Б5 выгрузка: сцены различающие', () => {
  it('на сцене с блокировкой busy/c и (busy+blocked)/c дают РАЗНЫЕ числа', () => {
    const pts = (blockRun.series ?? []).filter((p) => p.node === 'S0');
    expect(pts.length).toBeGreaterThan(10);
    const win = pts.reduce((a, p) => a + p.dt, 0);
    const busyOnly = pts.reduce((a, p) => a + p.busy * p.dt, 0) / win;
    const withBlocked = pts.reduce((a, p) => a + (p.busy + p.blocked) * p.dt, 0) / win;
    // blocking is real, not "0.001 %": otherwise the export lock catches nothing
    expect(withBlocked - busyOnly).toBeGreaterThan(0.05);
  });

  it('классы дают РАЗНЫЕ очереди, а исполнители — РАЗНЫЕ доли работы', () => {
    const st = clsRun.stations.find((s) => s.id === 'A')!;
    const [vip, mass] = analyzeSeries(clsRun, { A: st.rho > 0 ? 2 : 2 })[0]!.byClass!;
    expect(vip!.id).toBe('VIP');
    expect(mass!.meanQueue).toBeGreaterThan(vip!.meanQueue * 1.5);
    const res = analyzeSeries(poolRun, { A: 2 })[0]!.byResource!;
    expect(res).toHaveLength(2);
    expect(Math.abs(res[0]!.workShare - res[1]!.workShare)).toBeGreaterThan(0.02);
  });
});

/* ───────────── 2. THE MAIN POINT: the screen is recomputed from the export ───────────── */

describe('Ф51-Б5 выгрузка: число экрана восстанавливается ИЗ ТАБЛИЦЫ', () => {
  /** Building "node → series" strictly from the CSV, as a person would in a spreadsheet. */
  function seriesFromCsv(csv: string, node: string): Array<Record<string, number>> {
    const { header, rows } = parseCsv(csv);
    const iT = header.indexOf('t');
    const iDt = header.indexOf('dt');
    const iNode = header.indexOf('node');
    const iMetric = header.indexOf('metric');
    const iVal = header.indexOf('value');
    const byT = new Map<string, Record<string, number>>();
    for (const r of rows) {
      if (r[iNode] !== node) continue;
      const key = r[iT]!;
      const rec = byT.get(key) ?? { t: Number(r[iT]), dt: Number(r[iDt]) };
      rec[r[iMetric]!] = Number(r[iVal]);
      byT.set(key, rec);
    }
    return [...byT.values()];
  }

  it('🔴 занятость S0 из series.csv совпадает с панелью — и это НЕ busy/c', () => {
    const panel = analyzeSeries(blockRun, { S0: 1, S1: 1 }).find((n) => n.node === 'S0')!;
    const pts = seriesFromCsv(seriesCsv([blockRun]), 'S0');
    expect(pts.length).toBe((blockRun.series ?? []).filter((p) => p.node === 'S0').length);

    const win = pts.reduce((a, p) => a + p.dt!, 0);
    const fromCsv = pts.reduce((a, p) => a + (p.busy! + p.blocked!) * p.dt!, 0) / win;
    expect(fromCsv).toBeCloseTo(panel.meanUtilization, 9);

    // and the share of time in overload is the same number the panel prints
    const over = pts.filter((p) => (p.busy! + p.blocked!) >= OVERLOAD_THRESHOLD)
      .reduce((a, p) => a + p.dt!, 0) / win;
    expect(over).toBeCloseTo(panel.overload.share, 9);

    // ⚠ the mutation "drop blocked" must fail this lock: we compute "as it was"
    const naive = pts.reduce((a, p) => a + p.busy! * p.dt!, 0) / win;
    expect(Math.abs(naive - panel.meanUtilization)).toBeGreaterThan(0.05);
  });

  it('канал blocked есть в таблице у КАЖДОЙ точки, а не только у ненулевых', () => {
    const { rows, header } = parseCsv(seriesCsv([blockRun]));
    const iMetric = header.indexOf('metric');
    const pointCount = (blockRun.series ?? []).length;
    expect(rows.filter((r) => r[iMetric] === 'blocked')).toHaveLength(pointCount);
    // skipping zero rows would make the table sparse, and "no row"
    // would read as "no observation" rather than "there was no blocking"
    expect(rows.filter((r) => r[iMetric] === 'busy')).toHaveLength(pointCount);
  });

  it('servers печатается только там, где мощность правда меняется', () => {
    const { rows, header } = parseCsv(seriesCsv([blockRun]));
    const iMetric = header.indexOf('metric');
    // a network without a schedule has no such field in the series itself — a column of zeros would be a lie
    expect((blockRun.series ?? [])[0]!.servers).toBeUndefined();
    expect(rows.some((r) => r[iMetric] === 'servers')).toBe(false);
  });
});

/* ───────────── 3. Slices: PER CLASS, not by sum ───────────── */

describe('Ф51-Б5 выгрузка: разрезы отдельным файлом', () => {
  it('🔴 каждый класс в КАЖДОМ бакете совпадает с рядом (сумма не доказательство)', () => {
    const csv = seriesSlicesCsv([clsRun])!;
    const { header, rows } = parseCsv(csv);
    expect(header).toEqual(['replication', 't', 'dt', 'node', 'sliceKind', 'slice', 'metric', 'value']);

    const pts = (clsRun.series ?? []).filter((p) => p.node === 'A');
    const ids = clsRun.stations.find((s) => s.id === 'A')!.byClass!.map((c) => c.id);
    expect(ids).toEqual(['VIP', 'MASS']);

    let checked = 0;
    for (const p of pts) {
      for (const [metric, arr] of [
        ['qLen', p.qLenByClass], ['busy', p.busyByClass],
        ['arrivals', p.arrivalsByClass], ['departures', p.departuresByClass],
      ] as const) {
        arr!.forEach((v, i) => {
          const row = rows.find((r) => Number(r[1]) === p.t && r[3] === 'A'
            && r[4] === 'class' && r[5] === ids[i] && r[6] === metric);
          expect(row, `нет строки ${metric}/${ids[i]}/t=${p.t}`).toBeDefined();
          expect(Number(row![7])).toBeCloseTo(v, 12);
          checked++;
        });
      }
    }
    // the lock is not empty: the scene gave hundreds of compared values
    expect(checked).toBeGreaterThan(500);

    // ⚠ exactly what the Σ lock does not catch: "move everything into class 0" breaks
    // the per-class comparison while leaving the sum in place
    const vipDep = rows.filter((r) => r[5] === 'VIP' && r[6] === 'departures')
      .reduce((a, r) => a + Number(r[7]), 0);
    const massDep = rows.filter((r) => r[5] === 'MASS' && r[6] === 'departures')
      .reduce((a, r) => a + Number(r[7]), 0);
    expect(vipDep).toBeGreaterThan(0);
    expect(massDep).toBeGreaterThan(vipDep);
  });

  it('имена классов в файле — ТЕ ЖЕ, что на экране (не индексы и не своя нумерация)', () => {
    const panel = analyzeSeries(clsRun, { A: 2 })[0]!.byClass!.map((c) => c.id);
    const inCsv = new Set(parseCsv(seriesSlicesCsv([clsRun])!).rows.map((r) => r[5]));
    expect([...inCsv].sort()).toEqual([...panel].sort());
  });

  it('разрез по исполнителям: доля работы из файла = доля с экрана', () => {
    const rows = parseCsv(seriesSlicesCsv([poolRun])!).rows.filter((r) => r[4] === 'resource');
    expect(rows.length).toBeGreaterThan(0);
    const byRes = new Map<string, number>();
    for (const r of rows) {
      byRes.set(r[5]!, (byRes.get(r[5]!) ?? 0) + Number(r[7]) * Number(r[2]));
    }
    const grand = [...byRes.values()].reduce((a, b) => a + b, 0);
    const panel = analyzeSeries(poolRun, { A: 2 })[0]!.byResource!;
    for (const p of panel) {
      expect(byRes.get(p.id)! / grand).toBeCloseTo(p.workShare, 9);
    }
    // person and class are not glued into one column: the slice kind is named explicitly
    expect(new Set(parseCsv(seriesSlicesCsv([poolRun])!).rows.map((r) => r[4]))).toEqual(new Set(['resource']));
  });

  it('файла НЕТ, когда разрезов нет — и он ЕСТЬ, когда они есть', () => {
    expect(seriesSlicesCsv([blockRun])).toBeNull();
    const names = (rs: RunResult[]): string[] =>
      runExportFiles(blockingNet(), rs, { seed: 1, replications: 1, warmup: 500, horizon: 20_000, source: 'тест' })
        .map((f) => f.name);
    expect(names([blockRun])).not.toContain('series-slices.csv');
    expect(names([clsRun])).toContain('series-slices.csv');
    expect(names([poolRun])).toContain('series-slices.csv');
  });

  it('🔴 признак наличия файла смотрит ПЕРВЫЙ БАКЕТ: пул на НЕ первой станции', () => {
    // a network where only the second station has a per-person slice: checking the first
    // POINT would declare "no slices" with a full series of slices, while a pass over
    // the whole series would cost 0.5 ms per render where there is no file
    const net = tandemNet(
      { kind: 'exponential', mean: 1 },
      [{ kind: 'exponential', mean: 0.6 }, { kind: 'exponential', mean: 0.6 }],
    );
    const st2 = net.nodes.find((n) => n.id === 'S1') as { staffedBy?: 'pool' };
    st2.staffedBy = 'pool';
    net.resources = [{ id: 'R1', skills: { S1: 1 } }, { id: 'R2', skills: { S1: 1 } }];
    const run = simulate(net, { ...CFG, telemetry: { bucket: 200, byResource: true } });

    expect((run.series ?? [])[0]!.node).toBe('S0');
    expect((run.series ?? [])[0]!.busyByResource).toBeUndefined();
    const files = runExportFiles(net, [run], {
      seed: CFG.seed, replications: 1, warmup: CFG.warmup, horizon: CFG.horizon, source: 'тест',
    });
    expect(files.map((f) => f.name)).toContain('series-slices.csv');
    expect(parseCsv(files.find((f) => f.name === 'series-slices.csv')!.content()).rows.length)
      .toBeGreaterThan(0);
  });
});
