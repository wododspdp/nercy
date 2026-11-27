/**
 * Locks for defects found by an adversarial review of export honesty.
 *
 * The claim "the number from the export = the number in the panel"
 * had been proven on a DEGENERATE scene `c = 1`, where the division by
 * the denominator never executes. Here the scenes have `c ≠ 1`, station shifts,
 * shifts of PEOPLE in a pool, and a shift with ZERO servers.
 *
 * Plus locks for three holes that survived both the earlier mutations and the whole suite:
 * the `replication` column, the `dt` column in slices, and the complete absence of `servers`.
 */
import { describe, it, expect } from 'vitest';
import { simulate, singleStationNet, tandemNet, type NetworkCfg, type RunResult } from '@ops/core';
import {
  seriesCsv, seriesSlicesCsv, stationsCsv, runExportFiles, estimateSeriesRows,
  tooBigRefusal, EXPORT_ROWS_HARD_LIMIT, EXCEL_ROW_LIMIT,
  EXPORT_BYTES_HARD_LIMIT, estimateJsonBytes, runExportToJson, tooHeavyForExport, tooHeavyRefusal,
} from './export-run.js';
import { analyzeSeries } from './series-analysis.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

function parseCsv(text: string): { header: string[]; rows: string[][] } {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = body.trimEnd().split('\n');
  return { header: lines[0]!.split(','), rows: lines.slice(1).map((l) => l.split(',')) };
}

/** A station with a shift schedule: capacity c(t) really changes. */
function shiftNet(steps: Array<{ until: number; servers: number }>, period: number): NetworkCfg {
  const net = singleStationNet({ kind: 'exponential', mean: 1 }, { kind: 'exponential', mean: 1.6 }, 3);
  const st = net.nodes.find((n) => n.id === 'A') as { staffing?: unknown };
  st.staffing = { steps, period };
  return net;
}

describe('🔴 ревью HIGH-3: знаменатель есть в выгрузке (сцена c ≠ 1)', () => {
  const net = tandemNet(
    { kind: 'exponential', mean: 1 },
    [{ kind: 'lognormal', mean: 2.4, cv: 0.5 }, { kind: 'exponential', mean: 0.5 }],
  );
  (net.nodes.find((n) => n.id === 'S0') as { servers: number }).servers = 3;
  const run = simulate(net, { seed: 4242, warmup: 500, horizon: 20_000, telemetry: { bucket: 200 } });

  it('сцена не вырождена: приборов три, и без деления число втрое больше', () => {
    const pts = (run.series ?? []).filter((p) => p.node === 'S0');
    const win = pts.reduce((a, p) => a + p.dt, 0);
    const noDiv = pts.reduce((a, p) => a + (p.busy + p.blocked) * p.dt, 0) / win;
    const panel = analyzeSeries(run, { S0: 3, S1: 1 }).find((n) => n.node === 'S0')!;
    expect(noDiv / panel.meanUtilization).toBeCloseTo(3, 6);
  });

  it('🔴 stations.csv несёт `servers` — по нему занятость восстанавливается точно', () => {
    const { header, rows } = parseCsv(stationsCsv(net, [run]));
    const iN = header.indexOf('node');
    const iC = header.indexOf('servers');
    expect(iC).toBeGreaterThanOrEqual(0);
    const c = Number(rows.find((r) => r[iN] === 'S0')![iC]);
    expect(c).toBe(3);

    const pts = (run.series ?? []).filter((p) => p.node === 'S0');
    const win = pts.reduce((a, p) => a + p.dt, 0);
    const fromCsv = pts.reduce((a, p) => a + (p.busy + p.blocked) * p.dt, 0) / win / c;
    const panel = analyzeSeries(run, { S0: 3, S1: 1 }).find((n) => n.node === 'S0')!;
    expect(fromCsv).toBeCloseTo(panel.meanUtilization, 9);
  });

  it('у станции НА ПУЛЕ штат не печатается: там это мёртвое число', () => {
    const pooled = singleStationNet({ kind: 'exponential', mean: 1 }, { kind: 'exponential', mean: 1 }, 1);
    (pooled.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' }).staffedBy = 'pool';
    pooled.resources = [
      { id: 'R1', skills: { A: 1 } }, { id: 'R2', skills: { A: 1 } }, { id: 'R3', skills: { A: 1 } },
    ] as never;
    const r = simulate(pooled, { seed: 7, warmup: 500, horizon: 20_000 });
    const { header, rows } = parseCsv(stationsCsv(pooled, [r]));
    // the configured staff (1) is a third of the truth — printing it would give
    // a denominator on which the panel was already off threefold
    expect(rows[0]![header.indexOf('servers')]).toBe('');
  });
});

describe('🔴 ревью BLOCKER: смена в НОЛЬ приборов не роняет разбор', () => {
  // a night without people — exactly the "+ working day" preset
  const net = shiftNet([{ until: 8, servers: 0 }, { until: 18, servers: 3 }, { until: 24, servers: 0 }], 24);
  const run = simulate(net, { seed: 11, warmup: 240, horizon: 2_400, telemetry: { bucket: 6 } });

  it('сцена не вырождена: в ряду ЕСТЬ бакеты с нулевой мощностью', () => {
    const zeros = (run.series ?? []).filter((p) => p.node === 'A' && p.servers === 0).length;
    expect(zeros).toBeGreaterThan(0);
  });

  it('панель считает и НЕ бросает, а нулевые смены не идут в знаменатель', () => {
    const rows = analyzeSeries(run, { A: 3 });
    const a = rows.find((n) => n.node === 'A')!;
    expect(Number.isFinite(a.meanUtilization)).toBe(true);
    // the share is computed over SHIFT time: occupancy is not smeared over the nights
    expect(a.meanUtilization).toBeGreaterThan(0);
    expect(a.meanUtilization).toBeLessThanOrEqual(1.000001);
  });

  it('канал servers в выгрузке честно показывает ноль там, где мощности не было', () => {
    const { rows, header } = parseCsv(seriesCsv([run]));
    const iM = header.indexOf('metric');
    const zeros = rows.filter((r) => r[iM] === 'servers' && Number(r[header.indexOf('value')]) === 0);
    expect(zeros.length).toBeGreaterThan(0);
  });
});

describe('🔴 ревью HIGH-2: пул со сменами ЛЮДЕЙ — мощность меняется, знаменатель обязан быть', () => {
  const net = singleStationNet({ kind: 'exponential', mean: 1 }, { kind: 'exponential', mean: 1 }, 2);
  (net.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' }).staffedBy = 'pool';
  net.resources = [
    { id: 'R1', skills: { A: 1 } },
    { id: 'R2', skills: { A: 1 }, staffing: { steps: [{ until: 50, servers: 1 }, { until: 100, servers: 0 }], period: 100 } },
  ] as never;
  const run = simulate(net, { seed: 42, warmup: 200, horizon: 4_000, telemetry: { bucket: 25, byResource: true } });

  it('сцена не вырождена: фактическая мощность НЕ равна штату', () => {
    const st = run.stations[0]!;
    expect(st.serversMean).toBeDefined();
    expect(st.serversMean).toBeLessThan(2);
    expect(st.serversMean).toBeGreaterThan(1);
  });

  it('🔴 serversMean доезжает до stations.csv — иначе делят на штат и врут на 16 п.п.', () => {
    const { header, rows } = parseCsv(stationsCsv(net, [run]));
    expect(header).toContain('serversMean');
    const mean = Number(rows[0]![header.indexOf('serversMean')]);
    expect(mean).toBeCloseTo(run.stations[0]!.serversMean!, 9);

    const pts = (run.series ?? []).filter((p) => p.node === 'A');
    const win = pts.reduce((a, p) => a + p.dt, 0);
    const work = pts.reduce((a, p) => a + (p.busy + p.blocked) * p.dt, 0) / win;
    // dividing by staff 2 and by the actual capacity give DIFFERENT answers —
    // without the column there was nothing to pick the right denominator with
    expect(Math.abs(work / 2 - work / mean)).toBeGreaterThan(0.05);
  });

  it('без расписаний колонки serversMean НЕТ (иначе дубликат штата)', () => {
    const plain = tandemNet({ kind: 'exponential', mean: 1 }, [{ kind: 'exponential', mean: 0.7 }]);
    const r = simulate(plain, { seed: 1, warmup: 200, horizon: 5_000 });
    expect(parseCsv(stationsCsv(plain, [r])).header).not.toContain('serversMean');
  });
});

describe('🔴 ревью MED-5/MED-6: колонки dt и replication проверены', () => {
  const net = singleStationNet({ kind: 'exponential', mean: 1 / 1.2 }, { kind: 'exponential', mean: 1 }, 2);
  (net.nodes.find((n) => n.kind === 'source') as { classes?: unknown }).classes = [
    { id: 'VIP', share: 0.3, priority: 0, service: { kind: 'exponential', mean: 0.6 } },
    { id: 'MASS', share: 0.7, priority: 1, service: { kind: 'exponential', mean: 1.2 } },
  ];
  const reps = [0, 1, 2].map((replication) => simulate(net, {
    seed: 20260806, replication, warmup: 500, horizon: 8_000,
    telemetry: { bucket: 200, byClass: true },
  }));

  it('replication в series.csv различает прогоны, а не стоит нулём', () => {
    const { header, rows } = parseCsv(seriesCsv(reps));
    const iR = header.indexOf('replication');
    expect(new Set(rows.map((r) => r[iR]))).toEqual(new Set(['0', '1', '2']));
    // and these are DIFFERENT data: the same label with different numbers would be a lie
    const q0 = rows.filter((r) => r[iR] === '0' && r[header.indexOf('metric')] === 'qLen');
    const q1 = rows.filter((r) => r[iR] === '1' && r[header.indexOf('metric')] === 'qLen');
    expect(q0.map((r) => r[header.indexOf('value')]))
      .not.toEqual(q1.map((r) => r[header.indexOf('value')]));
  });

  it('replication в series-slices.csv тоже различает прогоны', () => {
    const { header, rows } = parseCsv(seriesSlicesCsv(reps)!);
    const iR = header.indexOf('replication');
    expect(new Set(rows.map((r) => r[iR]))).toEqual(new Set(['0', '1', '2']));
    const v0 = rows.filter((r) => r[iR] === '0').map((r) => r[header.indexOf('value')]);
    const v2 = rows.filter((r) => r[iR] === '2').map((r) => r[header.indexOf('value')]);
    expect(v0).not.toEqual(v2);
  });

  it('🔴 dt в строках разрезов — ДЛИТЕЛЬНОСТЬ бакета, а не его начало', () => {
    // the mutant "p.dt → p.t" survived the whole suite: the lock compared t and value and did not look at dt.
    // The panel weights slices by dt, and the substitution would give garbage with green tests
    const { header, rows } = parseCsv(seriesSlicesCsv([reps[0]!])!);
    const iT = header.indexOf('t');
    const iDt = header.indexOf('dt');
    const pts = (reps[0]!.series ?? []).filter((p) => p.node === 'A');
    const byT = new Map(pts.map((p) => [p.t, p.dt]));
    for (const r of rows) {
      expect(Number(r[iDt])).toBeCloseTo(byT.get(Number(r[iT]))!, 12);
    }
    // t and dt must be DIFFERENT quantities, otherwise the substitution is invisible
    const someT = Number(rows[rows.length - 1]![iT]);
    expect(someT).not.toBeCloseTo(byT.get(someT)!, 6);
  });
});

describe('🔴 ревью BLOCKER-1: цена выгрузки названа ЧИСЛОМ и есть предел', () => {
  function bigNet(stations: number, classes: number): NetworkCfg {
    const net = tandemNet(
      { kind: 'exponential', mean: 1 },
      Array.from({ length: stations }, () => ({ kind: 'exponential' as const, mean: 0.5 })),
    );
    (net.nodes.find((n) => n.kind === 'source') as { classes?: unknown }).classes =
      Array.from({ length: classes }, (_, i) => ({
        id: `C${i}`, share: 1 / classes, priority: i, service: { kind: 'exponential', mean: 0.5 },
      }));
    return net;
  }
  const META = { seed: 42, replications: 2, warmup: 1_000, horizon: 8_000, source: 'тест' };
  const reps = (net: NetworkCfg, R: number) => Array.from({ length: R }, (_, r) => simulate(net, {
    seed: 42, replication: r, warmup: 1_000, horizon: 8_000,
    telemetry: { bucket: 70, byClass: true },
  }));

  it('🔴 оценка строк НЕ ВРЁТ: сходится с реально собранным файлом', () => {
    // a gate resting on an invented number is worse than no gate
    for (const [st, cls] of [[3, 2], [8, 5]] as const) {
      const net = bigNet(st, cls);
      const rs = reps(net, 2);
      const est = estimateSeriesRows(rs);
      const realSeries = seriesCsv(rs).trimEnd().split('\n').length - 1;
      const realSlices = seriesSlicesCsv(rs)!.trimEnd().split('\n').length - 1;
      expect(est.series).toBe(realSeries);
      expect(est.slices).toBe(realSlices);
    }

    // and on a scene with a POOL: the mutation "the estimate ignores people" survived the first
    //   version of the lock — it had no scenes with performers at all
    const pooled = singleStationNet({ kind: 'exponential', mean: 1 / 1.2 }, { kind: 'exponential', mean: 1 }, 2);
    (pooled.nodes.find((n) => n.id === 'A') as { staffedBy?: 'pool' }).staffedBy = 'pool';
    pooled.resources = [
      { id: 'R1', skills: { A: 1 } }, { id: 'R2', skills: { A: 1.3 } }, { id: 'R3', skills: { A: 0.8 } },
    ] as never;
    const pr = [simulate(pooled, {
      seed: 42, warmup: 500, horizon: 8_000, telemetry: { bucket: 70, byResource: true },
    })];
    const estP = estimateSeriesRows(pr);
    expect(estP.slices).toBe(seriesSlicesCsv(pr)!.trimEnd().split(String.fromCharCode(10)).length - 1);
    expect(estP.slices).toBeGreaterThan(0);
  });

  it('число строк доезжает до кнопки, а не считается заново на клик', () => {
    const net = bigNet(3, 2);
    const files = runExportFiles(net, reps(net, 2), META);
    const slices = files.find((f) => f.name === 'series-slices.csv')!;
    expect(slices.rows).toBeGreaterThan(1_000);
    expect(slices.rows).toBe(estimateSeriesRows(reps(net, 2)).slices);
  });

  it('🔴 за пределом выдачи файл НЕ СОБИРАЕТСЯ — отказ с причиной и советом', () => {
    const net = bigNet(3, 2);
    const rs = reps(net, 2);
    const files = runExportFiles(net, rs, META);
    const slices = files.find((f) => f.name === 'series-slices.csv')!;

    // a scene below the threshold: the file is real
    expect(slices.rows! < EXPORT_ROWS_HARD_LIMIT).toBe(true);
    expect(slices.content().startsWith('﻿')).toBe(true);

    // whereas a refusal is a text with a NUMBER and with what to do
    const refusal = tooBigRefusal('series-slices.csv', 3_200_000);
    expect(refusal).toContain('3');
    expect(refusal).toContain('не собран');
    expect(refusal).toMatch(/уменьшить|увеличить/);
    // and it does NOT pose as CSV: no BOM, no column header
    expect(refusal.startsWith('﻿')).toBe(false);
    expect(refusal).not.toContain('replication,t,dt');
  });

  it('предел Excel — внешний якорь, он ниже предела выдачи', () => {
    // the warning must come before the refusal: the file is still produced, but a spreadsheet will not open it
    expect(EXCEL_ROW_LIMIT).toBe(1_048_576);
    expect(EXPORT_ROWS_HARD_LIMIT).toBeLessThan(EXCEL_ROW_LIMIT);
  });
});

describe('🔴 предел выдачи СРАБАТЫВАЕТ, а не просто объявлен', () => {
  /**
   * A synthetic result: running the engine for a million rows is expensive and unnecessary —
   * `runExportFiles` is pure, and its decision depends only on the shape of the data.
   * 200 points × 4 metrics × 1200 classes = 960 000 rows, which is above the limit.
   */
  function fake(points: number, classes: number): RunResult {
    const zeros = Array.from({ length: classes }, () => 0.1);
    const series = Array.from({ length: points }, (_, i) => ({
      t: i * 10, dt: 10, node: 'A', qLen: 1, busy: 0.5, blocked: 0, arrivals: 1, departures: 1,
      qLenByClass: zeros, busyByClass: zeros, arrivalsByClass: zeros, departuresByClass: zeros,
    }));
    return {
      ...base, series,
      stations: [{ ...base.stations[0]!, id: 'A' }],
    } as RunResult;
  }
  const netA = singleStationNet({ kind: 'exponential', mean: 1 }, { kind: 'exponential', mean: 0.8 }, 1);
  const base = simulate(netA, { seed: 3, warmup: 100, horizon: 2_000 });
  const META = { seed: 3, replications: 1, warmup: 100, horizon: 2_000, source: 'тест' };

  it('над порогом кнопка отдаёт ОТКАЗ, а не 30 МБ в текстовое поле', () => {
    const big = fake(200, 1_200);
    const est = estimateSeriesRows([big]);
    expect(est.slices).toBeGreaterThan(EXPORT_ROWS_HARD_LIMIT);

    const f = runExportFiles(netA, [big], META).find((x) => x.name === 'series-slices.csv')!;
    expect(f.rows).toBe(est.slices);
    const out = f.content();
    expect(out).toContain('не собран');
    expect(out).not.toContain('replication,t,dt'); // no CSV header — this is not a table
    expect(out.length).toBeLessThan(1_000); // and it is a refusal, not a file
  });

  it('под порогом та же кнопка отдаёт НАСТОЯЩИЙ файл', () => {
    const ok = fake(200, 100); // 80 000 rows
    const f = runExportFiles(netA, [ok], META).find((x) => x.name === 'series-slices.csv')!;
    expect(f.rows!).toBeLessThan(EXPORT_ROWS_HARD_LIMIT);
    const out = f.content();
    expect(out.startsWith('﻿')).toBe(true);
    expect(out).toContain('replication,t,dt');
    expect(out.trimEnd().split('\n').length - 1).toBe(f.rows);
  });
});

describe('🔴 РЕВЬЮ-2 (HIGH): предел стоит на ВСЕХ тяжёлых файлах, а не на самом лёгком', () => {
  const netA = tandemNet(
    { kind: 'exponential', mean: 1 },
    [{ kind: 'exponential', mean: 0.8 }],
  );
  const META = { seed: 5, replications: 2, warmup: 500, horizon: 5_000, source: 'тест' };
  const rs = [0, 1].map((replication) => simulate(netA, {
    seed: 5, replication, warmup: 500, horizon: 5_000,
    telemetry: { bucket: 100 }, distribution: { stationReservoir: 50 },
  }));

  it('цена объявлена у КАЖДОГО тяжёлого файла, а не только у ряда', () => {
    const files = runExportFiles(netA, rs, META);
    for (const name of ['lead-times.csv', 'station-waits.csv', 'series.csv']) {
      const f = files.find((x) => x.name === name);
      expect(f, `нет файла ${name}`).toBeDefined();
      expect(f!.rows, `${name} без числа строк`).toBeGreaterThan(0);
    }
    /* The cost of `run.json` is NOT in rows. It used to declare `rows` —
       a double lie: the number was not about this file (1010 "rows" for 21 957
       physical lines), and a gate in the same units refused only at ~450 MB with
       a threshold that had been set for 31 MB. Now it is measured by weight. */
    const json = files.find((x) => x.name === 'run.json')!;
    expect(json.rows).toBeUndefined();
    expect(json.bytes).toBeGreaterThan(0);
  });

  it('🔴 объявленное число совпадает с ФАКТОМ (гейт на выдуманном числе бесполезен)', () => {
    const files = runExportFiles(netA, rs, META);
    const lead = files.find((f) => f.name === 'lead-times.csv')!;
    const waits = files.find((f) => f.name === 'station-waits.csv')!;
    // −1 for the header: rows counts DATA ROWS
    expect(lead.content().trimEnd().split(String.fromCharCode(10)).length - 1).toBe(lead.rows);
    expect(waits.content().trimEnd().split(String.fromCharCode(10)).length - 1).toBe(waits.rows);
    // and these are not degenerate ones
    expect(lead.rows).toBeGreaterThan(1_000);
  });

  it('🔴 lead-times за пределом отдаёт ОТКАЗ, а не 24 МБ в текстовое поле', () => {
    // synthetic: running R=50 for a million waits is expensive, and the decision depends
    // only on the array length
    const huge: RunResult[] = [{
      ...rs[0]!,
      leadTimes: new Array<number>(EXPORT_ROWS_HARD_LIMIT + 1).fill(1.5),
    }];
    const f = runExportFiles(netA, huge, META).find((x) => x.name === 'lead-times.csv')!;
    expect(f.rows).toBeGreaterThan(EXPORT_ROWS_HARD_LIMIT);
    const out = f.content();
    expect(out).toContain('не собран');
    expect(out).not.toContain('replication,index,leadTime');
    expect(out.length).toBeLessThan(1_000);
  });

  it('🔴 Ф52: run.json под пределом ВЕСА, и оценка не занижает факт', () => {
    const files = runExportFiles(netA, rs, META);
    const json = files.find((f) => f.name === 'run.json')!;
    expect(json.rows).toBeUndefined();          // JSON has no rows
    expect(json.content().startsWith('{')).toBe(true); // below the threshold — real JSON
    const factBytes = Buffer.byteLength(json.content(), 'utf8');
    expect(json.bytes!).toBeGreaterThanOrEqual(factBytes);
  });

  /**
   * A LOCK THAT WOULD HAVE CAUGHT THE EARLIER MISTAKE.
   *
   * The weight estimate was a constant `600 B per element` measured on THREE SIMILAR
   * scenes (583.7 / 586.7 / 586.9 — "spread under a percent"). A wider re-measurement:
   * `stationReservoir: 1000` gives 877 B, a network with classes 1044 B, and without
   * telemetry the price of an "element" goes into hundreds of thousands. Repro: a 41.6 MB file
   * with a 25 MB threshold was produced WITHOUT a refusal, the button printed "~24.7 MB".
   *
   * So not one scene is checked but a FAMILY of structurally different ones: with a series and without
   * it, with a rich sample of waits and a poor one, with classes and without. The estimate
   * must not underestimate on ANY of them — underestimation brings back exactly that defect.
   */
  it('🔴 Ф52: оценка не занижает НИ НА ОДНОЙ из структурно разных сцен', () => {
    const cfgs: Array<{ name: string; cfg: Parameters<typeof simulate>[1] }> = [
      { name: 'ряд + бедная выборка', cfg: { seed: 5, warmup: 500, horizon: 5_000, telemetry: { bucket: 100 }, distribution: { stationReservoir: 50 } } },
      { name: 'ряд + богатая выборка', cfg: { seed: 5, warmup: 500, horizon: 5_000, telemetry: { bucket: 50 }, distribution: { stationReservoir: 1_000 } } },
      { name: 'БЕЗ ряда, богатая выборка', cfg: { seed: 5, warmup: 500, horizon: 5_000, distribution: { stationReservoir: 1_000 } } },
      { name: 'голый прогон', cfg: { seed: 5, warmup: 500, horizon: 5_000 } },
      { name: 'частый бакет', cfg: { seed: 5, warmup: 500, horizon: 5_000, telemetry: { bucket: 10 } } },
    ];
    const seen: number[] = [];
    for (const { name, cfg } of cfgs) {
      const reps = [0, 1].map((replication) => simulate(netA, { ...cfg, replication }));
      const est = estimateJsonBytes(netA, reps, META);
      const fact = Buffer.byteLength(runExportToJson(netA, reps, META), 'utf8');
      expect(est, `оценка занижает на сцене «${name}»`).toBeGreaterThanOrEqual(fact);
      // and does not overestimate twofold — otherwise the gate starts lying in the other direction
      expect(est, `оценка завышает вдвое на сцене «${name}»`).toBeLessThan(fact * 2);
      seen.push(fact / reps.reduce((a, r) => a + (r.series?.length ?? 0) + r.stations.length, 0));
    }
    /* The scenes are NOT ALIKE — otherwise the lock would repeat the earlier mistake and
       measure the same thing five times. The price of an "element" differs between them
       several-fold: that is exactly what killed the constant. */
    expect(Math.max(...seen) / Math.min(...seen)).toBeGreaterThan(3);
  });

  it('🔴 Ф52: гейт series.csv РЕАЛЬНО отказывает — условие не живёт отдельно', () => {
    /* The condition used to stand here apart from `gated()`, and the mutation
       "turn the gate off" survived the whole suite — the refusal branch was real but
       nothing held it. */
    const pt = rs[0]!.series![0]!;
    const huge = [{ ...rs[0]!, series: new Array(EXPORT_ROWS_HARD_LIMIT + 10).fill(pt) }];
    const f = runExportFiles(netA, huge, META).find((x) => x.name === 'series.csv')!;
    expect(f.rows!).toBeGreaterThan(EXPORT_ROWS_HARD_LIMIT);
    const out = f.content();
    expect(out).toContain('не собран');
    expect(out).not.toContain('replication,t,dt,node');
    expect(out.length).toBeLessThan(1_000);
  });

  it('🔴 Ф52: ГРАНИЦА предела — одна для экрана и для файла', () => {
    /* The comparison was written twice (in file assembly and on the button);
       the mutation `>` → `>=` survived the suite, and EXACTLY AT THE THRESHOLD the screen printed
       "25.0 MB" without ⛔ while the content returned a refusal. The decision was reduced to one
       function — here the boundary itself is checked. */
    expect(tooHeavyForExport(EXPORT_BYTES_HARD_LIMIT - 1)).toBe(false);
    expect(tooHeavyForExport(EXPORT_BYTES_HARD_LIMIT)).toBe(false); // exactly at the limit we still produce the file
    expect(tooHeavyForExport(EXPORT_BYTES_HARD_LIMIT + 1)).toBe(true);
  });

  it('🔴 Ф52: отказ называет НАСТОЯЩИЙ предел, а не любое число', () => {
    // the mutation "the limit in the refusal is named as zero" survived the suite: only
    // the file size was checked, the threshold in the text — by nobody
    const out = tooHeavyRefusal('run.json', EXPORT_BYTES_HARD_LIMIT * 3);
    expect(out).toContain(`Предел выгрузки — ${(EXPORT_BYTES_HARD_LIMIT / 1048576).toFixed(0)} МБ`);
    expect(out).not.toContain('— 0 МБ');
  });

  /**
   * THE SAME MISTAKE, SECOND ROUND.
   *
   * An earlier version of this lock ran "14 structurally different scenes" — but all
   * of them varied only RUN parameters on ONE network and all were
   * stationary. The sample took the FIRST 64 points, and points go "bucket × node":
   * with 31 stations that is 3 buckets of 100, i.e. 3 % of the window. Repro: 31
   * stations + a λ(t) profile → the button says "~23.8 MB", no refusal, actual 25.6 MB with
   * a limit of 25. And separately 200 stations with long names after the 64th → 0.685.
   *
   * So the family of scenes now varies THE NETWORK ITSELF and TIME: narrow and wide,
   * stationary and with a λ(t) profile, short names and long Cyrillic ones.
   */
  it('🔴 Ф52: оценка не занижает на НЕСТАЦИОНАРНЫХ и ШИРОКИХ сетях', () => {
    const chain = (n: number, longFrom: number, profile?: unknown): SandboxNet => {
      const id = (i: number): string => (i >= longFrom
        ? `станция-с-очень-длинным-кириллическим-именем-номер-${i}` : `S${i}`);
      return {
        source: { lambda: 0.8, cv: 1, ...(profile !== undefined ? { profile } : {}) },
        stations: Array.from({ length: n }, (_, i) => ({
          id: id(i), serviceMean: 0.1, serviceCv: 1, servers: 1,
          out: [{ to: i + 1 < n ? id(i + 1) : SANDBOX_SINK, prob: 1 }],
        })),
      } as SandboxNet;
    };
    const prof = {
      kind: 'piecewise' as const, after: 'repeat' as const,
      steps: [{ until: 8, rate: 0.1 }, { until: 20, rate: 2.0 }, { until: 24, rate: 0.2 }],
    };
    const family: Array<{ name: string; net: SandboxNet; cfg: Parameters<typeof simulate>[1] }> = [
      { name: 'широкая + λ(t), без прогрева', net: chain(31, Infinity, prof), cfg: { seed: 5, warmup: 0, horizon: 8_000, telemetry: { bucket: 200 } } },
      { name: 'узкая + λ(t)', net: chain(1, Infinity, prof), cfg: { seed: 5, warmup: 0, horizon: 8_000, telemetry: { bucket: 200 } } },
      { name: 'широкая, длинные имена после 64-й', net: chain(80, 64), cfg: { seed: 5, warmup: 0, horizon: 1_000, telemetry: { bucket: 20 } } },
      { name: 'широкая, стационарная', net: chain(31, Infinity), cfg: { seed: 5, warmup: 500, horizon: 8_000, telemetry: { bucket: 200 } } },
    ];
    for (const { name, net, cfg } of family) {
      const core = toNetworkCfg(net);
      const meta = { seed: 5, replications: 2, warmup: 0, horizon: 8_000 };
      const reps = [0, 1].map((replication) => simulate(core, { ...cfg, replication }));
      const est = estimateJsonBytes(core, reps, meta);
      const fact = Buffer.byteLength(runExportToJson(core, reps, meta), 'utf8');
      expect(est, `оценка ЗАНИЖАЕТ на сцене «${name}»`).toBeGreaterThanOrEqual(fact);
      expect(est, `оценка завышает вдвое на сцене «${name}»`).toBeLessThan(fact * 2);
    }
  });

  it('🔴 Ф52: предел ВЕСА и предел СТРОК — одна и та же цена, а не два порога', () => {
    /* WHY THIS LOCK WAS NEEDED. The mutation "raise the weight limit a hundredfold"
       SURVIVED the first version of the suite: the heavy scene was built FROM THE THRESHOLD ITSELF
       and simply scaled with it. A threshold the scene depends on
       is uncheckable by construction — it must be tied to an external basis.
       Here the basis is an already accepted price: the limit of 800 000 rows of a heavy CSV.
       Measured on series.csv it is ~31.6 B per row, i.e. the same ~25 MB. */
    const files = runExportFiles(netA, rs, META);
    const series = files.find((f) => f.name === 'series.csv')!;
    const bytesPerRow = Buffer.byteLength(series.content(), 'utf8') / series.rows!;
    const impliedBytes = EXPORT_ROWS_HARD_LIMIT * bytesPerRow;
    expect(bytesPerRow).toBeGreaterThan(10); // the scene is not degenerate
    expect(EXPORT_BYTES_HARD_LIMIT).toBeGreaterThan(impliedBytes * 0.7);
    expect(EXPORT_BYTES_HARD_LIMIT).toBeLessThan(impliedBytes * 1.4);
  });

  it('🔴 Ф52: за пределом веса run.json отдаёт ОТКАЗ с числом в мегабайтах', () => {
    // so many elements that the estimate is certainly above the limit — the scene is derived from the THRESHOLD,
    // not from a round number
    /* The cost of ONE ADDED replication — by difference, not by division: the
       estimate of one replication also contains the header, and dividing by it understates the number
       of replications (the first version of the scene fell short of the threshold: 24.99 MB of 25). */
    const marginal = estimateJsonBytes(netA, [rs[0]!, rs[0]!], META)
      - estimateJsonBytes(netA, [rs[0]!], META);
    const heavy = Array.from({ length: Math.ceil(EXPORT_BYTES_HARD_LIMIT / marginal) + 1 }, () => rs[0]!);
    const json = runExportFiles(netA, heavy, META).find((f) => f.name === 'run.json')!;
    expect(json.bytes!).toBeGreaterThan(EXPORT_BYTES_HARD_LIMIT);
    const out = json.content();
    expect(out).toContain('не собран');
    /* ⚠ "contains the unit" is NOT a check: the mutation "a word instead of the number" survived it.
       The refusal must name the SIZE, not the unit of measurement. */
    expect(out).toMatch(/~\d+\.\d+ МБ/);
    expect(out).toContain(`~${(json.bytes! / 1048576).toFixed(1)} МБ`);
    expect(out.startsWith('{')).toBe(false);
    expect(out.length).toBeLessThan(1_000);
  });
});

describe('🔴 РЕВЬЮ-2 (HIGH/MED): смены названы на экране, а «нет данных» ≠ «всё хорошо»', () => {
  it('🔴 закрытая половина суток: доля названа числом, и сказано про ρ в таблице', () => {
    const net = shiftNet([{ until: 12, servers: 3 }, { until: 24, servers: 0 }], 24);
    const run = simulate(net, { seed: 3, warmup: 240, horizon: 2_400, telemetry: { bucket: 6 } });
    const row = analyzeSeries(run, { A: 3 }).find((n) => n.node === 'A')!;

    expect(row.closedShare).toBeGreaterThan(0.3); // the scene is not degenerate
    expect(row.hasLoad).toBe(true);
    expect(row.summary).toContain('СМЕННОГО времени');
    expect(row.summary).toContain('закрыта');
    // and it is stated outright that the table/export holds a DIFFERENT number
    expect(row.summary).toMatch(/ρ по плану смен/);
  });

  it('🔴 всё окно в закрытой смене: «нет данных», а не «порог не пробит»', () => {
    const net = shiftNet([{ until: 500, servers: 0 }, { until: 1_000, servers: 3 }], 1_000);
    const run = simulate(net, { seed: 3, warmup: 0, horizon: 400, telemetry: { bucket: 8 } });
    const row = analyzeSeries(run, { A: 3 }).find((n) => n.node === 'A')!;

    expect(row.hasLoad).toBe(false);
    expect(row.summary).toContain('НЕ ПОСЧИТАНА');
    // exactly what used to be printed under a full queue
    expect(row.summary).not.toContain('не пробит ни разу');
  });

  it('обычная сеть без смен: ни слова про смены — предупреждение не должно стать фоном', () => {
    const plain = tandemNet({ kind: 'exponential', mean: 1 }, [{ kind: 'exponential', mean: 0.7 }]);
    const run = simulate(plain, { seed: 1, warmup: 200, horizon: 5_000, telemetry: { bucket: 50 } });
    const row = analyzeSeries(run, { S0: 1 })[0]!;
    expect(row.closedShare).toBe(0);
    expect(row.summary).not.toContain('СМЕННОГО времени');
  });

  it('🔴 отрицательная и неопределённая мощность — ошибка, а не тихая занятость −0.5', () => {
    const plain = tandemNet({ kind: 'exponential', mean: 1 }, [{ kind: 'exponential', mean: 0.7 }]);
    const run = simulate(plain, { seed: 1, warmup: 200, horizon: 2_000, telemetry: { bucket: 50 } });
    expect(() => analyzeSeries(run, { S0: -2 })).toThrow(/не мощность/);
    expect(() => analyzeSeries(run, { S0: Number.NaN })).toThrow(/не мощность/);
  });
});

describe('🔴 РЕВЬЮ-3 (M10): оценка строк учитывает канал servers', () => {
  it('на сети СО СМЕНАМИ оценка совпадает с фактом — иначе занижена на 1/6', () => {
    // the mutation "the servers term is dropped" survived the suite: no scene
    // checking the estimate had a schedule, and that is exactly where the 6th channel appears
    const net = shiftNet([{ until: 60, servers: 3 }, { until: 100, servers: 2 }], 100);
    const rs = [0, 1].map((replication) => simulate(net, {
      seed: 7, replication, warmup: 200, horizon: 4_000, telemetry: { bucket: 40 },
    }));
    expect(rs[0]!.series![0]!.servers).toBeDefined();  // the scene is not degenerate

    const est = estimateSeriesRows(rs);
    const real = seriesCsv(rs).trimEnd().split(String.fromCharCode(10)).length - 1;
    expect(est.series).toBe(real);

    // and this is exactly one sixth more than without the capacity channel
    const pts = rs.reduce((a, r) => a + (r.series?.length ?? 0), 0);
    expect(est.series).toBe(pts * 6);
  });
});
