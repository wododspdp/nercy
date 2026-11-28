import { describe, it, expect } from 'vitest';
import { replicate, simulate, hashNetwork, ENGINE_VERSION, type NetworkCfg, type RunResult } from '@ops/core';
import { tandemNet } from '@ops/core';
import {
  buildRunExport,
  runExportToJson,
  metaCsv,
  stationsCsv,
  classesCsv,
  seriesCsv,
  leadTimesCsv,
  seriesDeparturesByNode,
  runExportFiles,
  runCfgFromMeta,
  hashRun,
  leadDistCsv,
  leadHistCsv,
  sloCsv,
  stationWaitsCsv,
  POOL_LABEL,
  type RunExport,
  type RunExportMeta,
} from './export-run.js';
import { pooledLeadDist } from './dist-view.js';

const net: NetworkCfg = tandemNet(
  { kind: 'exponential', mean: 1 },
  [
    { kind: 'lognormal', mean: 0.8, cv: 0.5 },
    { kind: 'lognormal', mean: 0.7, cv: 0.5 },
  ],
);
const META = { seed: 20260728, replications: 3, warmup: 500, horizon: 12_000, source: 'конструктор' };
const results = replicate(net, { seed: META.seed, R: META.replications, warmup: META.warmup, horizon: META.horizon });
const teleResults = [
  simulate(net, { seed: META.seed, warmup: META.warmup, horizon: META.horizon, telemetry: { bucket: 200 } }),
];

/** A CSV parse sufficient for the checks: our data never contains quotes. */
function parseCsv(text: string): { bom: boolean; header: string[]; rows: string[][] } {
  const bom = text.charCodeAt(0) === 0xfeff;
  const body = bom ? text.slice(1) : text;
  const lines = body.trimEnd().split('\n');
  return { bom, header: lines[0]!.split(','), rows: lines.slice(1).map((l) => l.split(',')) };
}

describe('Ф22: выгрузку можно повторить', () => {
  it('шапка несёт seed, окно, версию движка и хэш сети', () => {
    const e = buildRunExport(net, results, META);
    expect(e.run.seed).toBe(META.seed);
    expect(e.run.warmup).toBe(500);
    expect(e.run.horizon).toBe(12_000);
    expect(e.engine.version).toBe(ENGINE_VERSION);
    expect(e.engine.netHash).toBe(hashNetwork(net));
    expect(e.engine.netHash).toMatch(/^[0-9a-f]{16}$/);
    expect(e.engine.runHash).toBe(hashRun(net, META));
  });

  it('хэш сети различает эксперименты, которые иначе выглядят одинаково', () => {
    const other = tandemNet({ kind: 'exponential', mean: 1 }, [
      { kind: 'lognormal', mean: 0.8, cv: 0.5 },
      { kind: 'lognormal', mean: 0.9, cv: 0.5 }, // отличается только сервисом второй станции
    ]);
    expect(hashNetwork(other)).not.toBe(hashNetwork(net));
    expect(hashNetwork(net)).toBe(hashNetwork(tandemNet({ kind: 'exponential', mean: 1 }, [
      { kind: 'lognormal', mean: 0.8, cv: 0.5 },
      { kind: 'lognormal', mean: 0.7, cv: 0.5 },
    ])));
  });

  it('по выгрузке прогон воспроизводится бит-в-бит — ИМЕННО тем путём, которым ходит приложение', () => {
    // the test checked a run WITHOUT telemetry while the builder always runs WITH it,
    // and bucket was absent from the header — "reproducible" was a lie for any real export
    const meta = { ...META, replications: 1, telemetryBucket: 200 };
    const e = buildRunExport(net, teleResults, meta, { includeLeadTimes: true });
    const cfg = runCfgFromMeta(e.run);
    const again = simulate(e.net, cfg);
    expect(JSON.stringify(again)).toBe(JSON.stringify(e.replicationsData[0]));
    expect(again.series!.length).toBe(teleResults[0]!.series!.length);
  });

  it('параметры, меняющие числа, попадают и в шапку, и в хэш прогона', () => {
    // maxVisits changed throughput by 14% and dropped from 0 to 4699,
    // while meta.csv of the two runs was byte for byte the same
    const loop: NetworkCfg = {
      nodes: [
        { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1.4 }, route: 'A' },
        {
          id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 },
          out: [{ to: 'SINK', prob: 0.7 }, { to: 'A', prob: 0.3 }],
        },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const base = { seed: 5, replications: 1, warmup: 500, horizon: 20_000 };
    const capped = { ...base, maxVisits: 2 };
    const rBase = simulate(loop, runCfgFromMeta(base));
    const rCap = simulate(loop, runCfgFromMeta(capped));
    expect(rCap.dropped).toBeGreaterThan(0);
    expect(rBase.throughput).not.toBeCloseTo(rCap.throughput, 3); // the physics really differs
    expect(metaCsv(loop, base)).not.toBe(metaCsv(loop, capped)); // the headers are distinguishable
    expect(hashRun(loop, base)).not.toBe(hashRun(loop, capped)); // and the run hash too
    expect(hashNetwork(loop)).toBe(hashNetwork(loop)); // while the network is one and the same
  });

  it('хэш не зависит от порядка ключей и различает близкие сети', () => {
    // JSON.stringify is sensitive to field order — physically identical
    // networks gave different hashes; and 32 bits are too few for parametric sweeps
    const a = { nodes: [{ id: 'A', kind: 'sink' }] };
    const b = { nodes: [{ kind: 'sink', id: 'A' }] };
    expect(hashNetwork(a)).toBe(hashNetwork(b));
    expect(hashNetwork(net)).toMatch(/^[0-9a-f]{16}$/); // 64 bits, not 32
    const seen = new Map<string, number>();
    for (let i = 0; i < 20_000; i++) {
      const mean = 1 + i * 1e-6;
      const h = hashNetwork(tandemNet({ kind: 'exponential', mean: 1 }, [{ kind: 'lognormal', mean, cv: 0.5 }]));
      expect(seen.has(h)).toBe(false); // at 32 bits a sweep gave a collision
      seen.set(h, i);
    }
  });

  it('JSON выгрузки — валидный и самодостаточный', () => {
    const parsed = JSON.parse(runExportToJson(net, results, META)) as { kind: string; net: NetworkCfg; replicationsData: unknown[] };
    expect(parsed.kind).toBe('ops-architect/run-export');
    expect(parsed.net.nodes.length).toBe(net.nodes.length);
    expect(parsed.replicationsData).toHaveLength(3);
  });
});

describe('Ф22: CSV открывается в таблице без ручной правки', () => {
  it('BOM на месте, разделитель — запятая, десятичная точка', () => {
    for (const csv of [metaCsv(net, META), stationsCsv(net, results), leadTimesCsv(results), seriesCsv(teleResults)]) {
      const { bom, header } = parseCsv(csv);
      expect(bom).toBe(true); // without a BOM Excel breaks Cyrillic in the header
      expect(header.length).toBeGreaterThan(1);
      expect(csv).not.toMatch(/\d+,\d+;/); // neither a semicolon as the separator nor a comma in numbers
    }
    expect(stationsCsv(net, results)).toMatch(/\d\.\d/); // numbers with a dot
  });

  it('таблица узлов: КАЖДАЯ колонка несёт своё значение, а не соседнее', () => {
    // the mutant "swap Lq↔Wq and WqP50↔WqP95" went unnoticed: only
    // node and rho of the first row were compared
    const { header, rows } = parseCsv(stationsCsv(net, results));
    // the table got the DENOMINATOR `servers` — without it
    // occupancy from the export was computed without dividing by the servers (an error of ×c)
    const cols = ['replication', 'node', 'servers', 'rho', 'Lq', 'Wq', 'WqP50', 'WqP95', 'blockedShare', 'served', 'delayContribution'];
    expect(header).toEqual(cols);
    expect(rows).toHaveLength(results.length * results[0]!.stations.length);
    rows.forEach((row, i) => {
      const rep = results[Math.floor(i / results[0]!.stations.length)]!;
      const st = rep.stations[i % rep.stations.length]!;
      expect(row[1]).toBe(st.id);
      const expected: Record<string, number> = {
        rho: st.rho, Lq: st.Lq, Wq: st.Wq, WqP50: st.WqP50, WqP95: st.WqP95,
        blockedShare: st.blockedShare, served: st.served, delayContribution: st.delayContribution,
      };
      for (const [name, value] of Object.entries(expected)) {
        expect(Number(row[cols.indexOf(name)])).toBeCloseTo(value, 12);
      }
    });
    // and the values in the columns really differ — otherwise a swap is not caught
    expect(results[0]!.stations[0]!.Lq).not.toBeCloseTo(results[0]!.stations[0]!.Wq, 6);
  });

  it('шапка несёт версию движка, оба хэша и параметры физики — построчно', () => {
    // the mutant "drop engineVersion and netHash from meta.csv" passed: only
    // BOM and header.length > 1 were checked
    const rows = parseCsv(metaCsv(net, META)).rows;
    const map = new Map(rows.map((r) => [r[0]!, r[1]!]));
    expect(map.get('seed')).toBe(String(META.seed));
    expect(map.get('warmup')).toBe(String(META.warmup));
    expect(map.get('horizon')).toBe(String(META.horizon));
    expect(map.get('engineVersion')).toBe(ENGINE_VERSION);
    expect(map.get('netHash')).toBe(hashNetwork(net));
    expect(map.get('runHash')).toBe(hashRun(net, META));
    expect(map.has('maxVisits')).toBe(true);
    expect(map.has('telemetryBucket')).toBe(true);
  });

  it('CSV не ломается на id со спецсимволами и различает NaN и бесконечность', () => {
    // the mutant "csvCell → String(x)" passed: in all test networks the ids were S0/S1
    // and the numbers finite, so neither the escaping nor the NaN branch was executed
    const weird: RunResult[] = [{
      ...results[0]!,
      stations: [
        { id: 'S,1', rho: 0.5, Lq: NaN, Wq: Infinity, WqP50: -Infinity, WqP95: 1, blockedShare: 0, delayContribution: 0, served: 0 },
        { id: 'S"2', rho: 0.5, Lq: 1, Wq: 1, WqP50: 1, WqP95: 1, blockedShare: 0, delayContribution: 0, served: 0 },
        { id: 'S\r3', rho: 0.5, Lq: 1, Wq: 1, WqP50: 1, WqP95: 1, blockedShare: 0, delayContribution: 0, served: 0 },
        { id: 'Станция №4', rho: 0.5, Lq: 1, Wq: 1, WqP50: 1, WqP95: 1, blockedShare: 0, delayContribution: 0, served: 0 },
      ],
    }];
    const csv = stationsCsv(net, weird);
    expect(csv).toContain('"S,1"');
    expect(csv).toContain('"S""2"');
    expect(csv).toContain('"S\r3"'); // \r must be quoted too
    expect(csv).toContain('Станция №4');
    // NaN/∞ are checked on a station with a plain id — otherwise the naive split(',') in the test's
    // parser trips over quotes and the columns shift (a test artifact, not an export one)
    const plain: RunResult[] = [{
      ...results[0]!,
      stations: [{ id: 'A', rho: 0.5, Lq: NaN, Wq: Infinity, WqP50: -Infinity, WqP95: 1, blockedShare: 0, delayContribution: 0, served: 0 }],
    }];
    const plainCsv = parseCsv(stationsCsv(net, plain));
    const cells = plainCsv.rows[0]!;
    // by column name, not by position: inserting the denominator shifted the indices
    expect(cells[plainCsv.header.indexOf('Lq')]).toBe(''); // NaN — "there were no observations"
    expect(cells[plainCsv.header.indexOf('Wq')]).toBe('Infinity'); // ∞ — "unbounded", which is DIFFERENT
    expect(cells[plainCsv.header.indexOf('WqP50')]).toBe('-Infinity');
    // exactly 5 lines = header + 4 stations: neither \r nor \n inside quotes tore the table
    expect(csv.trimEnd().split('\n')).toHaveLength(5);
  });

  it('серии — длинным форматом; t, dt и value несут настоящие числа', () => {
    // the mutant "dt is always 0" passed: only the header, the row count and the metric names were checked
    const { header, rows } = parseCsv(seriesCsv(teleResults));
    expect(header).toEqual(['replication', 't', 'dt', 'node', 'metric', 'value']);
    /**
     * There are now FIVE channels — `blocked` was added. Without it
     * the screen occupancy `(busy + blocked) / c` could not be reconstructed from the table,
     * and the exported series repeated the heat-map defect "a blocked
     * node looks free". The set is listed explicitly: the lock must go red both
     * when a channel DISAPPEARS and when an undeclared one appears.
     */
    const CHANNELS = ['qLen', 'busy', 'blocked', 'arrivals', 'departures'] as const;
    expect(rows).toHaveLength(teleResults[0]!.series!.length * CHANNELS.length);
    expect(new Set(rows.map((r) => r[4]))).toEqual(new Set(CHANNELS));
    const pts = teleResults[0]!.series!;
    rows.forEach((row, i) => {
      const p = pts[Math.floor(i / CHANNELS.length)]!;
      expect(Number(row[1])).toBeCloseTo(p.t, 12);
      expect(Number(row[2])).toBeCloseTo(p.dt, 12);
      expect(Number(row[2])).toBeGreaterThan(0);
      expect(row[3]).toBe(p.node);
      const metric = row[4] as (typeof CHANNELS)[number];
      expect(Number(row[5])).toBeCloseTo(p[metric], 12);
    });
    // the sum of dt over one node == the window length: the series covers the whole window
    const totalDt = pts.filter((p) => p.node === pts[0]!.node).reduce((a, p) => a + p.dt, 0);
    expect(totalDt).toBeCloseTo(teleResults[0]!.windowLen, 9);
  });

  it('run.json по умолчанию не тащит сырые lead time (0.88 МБ на дефолтном прогоне)', () => {
    const lean = runExportToJson(net, results, META);
    const full = runExportToJson(net, results, META, { includeLeadTimes: true });
    expect(lean.length).toBeLessThan(full.length / 2);
    const parsed = JSON.parse(lean) as RunExport;
    expect(parsed.leadTimesIncluded).toBe(false);
    expect(parsed.replicationsData[0]!.leadTimes).toEqual([]);
    // but the raw data is not lost — it is in its own CSV
    expect(parseCsv(leadTimesCsv(results)).rows.length).toBe(results.reduce((a, r) => a + r.leadTimes.length, 0));
  });

  it('lead times выгружаются как есть — готовая выборка для своих квантилей', () => {
    const { rows } = parseCsv(leadTimesCsv(results));
    expect(rows).toHaveLength(results.reduce((a, r) => a + r.leadTimes.length, 0));
    expect(Number(rows[0]![2])).toBeCloseTo(results[0]!.leadTimes[0]!, 12);
  });

  it('без телеметрии файла серий нет, с телеметрией — есть', () => {
    expect(runExportFiles(net, results, META).map((f) => f.name)).toEqual([
      'run.json', 'meta.csv', 'stations.csv', 'lead-times.csv',
    ]);
    expect(runExportFiles(net, teleResults, META).map((f) => f.name)).toContain('series.csv');
  });
});

describe('Ф22 DoD: выгруженные серии сходятся с агрегатами', () => {
  it('сумма departures по ряду = обслуживаниям узла (расхождение ≤ 1 на сервер в работе)', () => {
    const bySeries = seriesDeparturesByNode(teleResults);
    for (const st of teleResults[0]!.stations) {
      expect(bySeries[st.id]).toBeGreaterThan(0);
      expect(st.served - bySeries[st.id]!).toBeGreaterThanOrEqual(0);
      expect(st.served - bySeries[st.id]!).toBeLessThanOrEqual(1);
    }
  });

  it('сумма arrivals по ряду = сумме departures вниз по тандему (поток не теряется)', () => {
    const pts = teleResults[0]!.series!;
    const arrivalsOf = (node: string): number => pts.filter((p) => p.node === node).reduce((a, p) => a + p.arrivals, 0);
    const departuresOf = (node: string): number => pts.filter((p) => p.node === node).reduce((a, p) => a + p.departures, 0);
    // everything that left S0 arrived at S1 (the tandem has no intermediate sinks)
    expect(Math.abs(arrivalsOf('S1') - departuresOf('S0'))).toBeLessThanOrEqual(1);
  });
});

/**
 * The export looked COMPLETE while being class-blind.
 *
 * `run.json` contained `byClass` and `abandonedCls`, while `stations.csv` — the very one
 * made "for Excel" — did not. A person exported "the table by nodes" and silently
 * lost the breakdown by class and the abandonments, i.e. exactly what the feature was built for.
 */
describe('Ф50-Б6 выгрузка: разрез по классам не теряется', () => {
  const withClasses: NetworkCfg = {
    nodes: [
      {
        id: 'SRC',
        kind: 'source',
        interarrival: { kind: 'exponential', mean: 1 / 0.9 },
        route: 'A',
        patience: { kind: 'exponential', mean: 4 },
        classes: [
          { id: 'важный', share: 0.3, priority: 1 },
          { id: 'обычный', share: 0.7, priority: 2 },
        ],
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  const clsResults = replicate(withClasses, { seed: 42, R: 2, warmup: 2000, horizon: 22_000 });

  it('classes.csv есть, содержит имена классов, приоритет и УХОДЫ', () => {
    const csv = classesCsv(clsResults)!;
    expect(csv).not.toBeNull();
    const { header, rows } = parseCsv(csv);
    expect(header).toEqual(['replication', 'node', 'class', 'priority', 'Wq', 'WqP95', 'served', 'abandoned']);
    // two replications × one station × two classes
    expect(rows).toHaveLength(4);
    expect(rows.map((r) => r[2])).toEqual(['важный', 'обычный', 'важный', 'обычный']);
    // abandonments are really exported as a number, not an empty cell
    for (const r of rows) expect(Number(r[7])).toBeGreaterThan(0);
  });

  /**
   * The mutation `abandonedCls ?? NaN` → `?? 0` survived.
   * A zero in the "abandoned" column on a network WITHOUT patience reads as "nobody left",
   * while the truth is "this model has no such quantity at all". That directly
   * violates the project invariant "no data = NaN and a caption, not a zero".
   */
  it('без терпения колонка «ушли» ПУСТА, а не ноль', () => {
    const noPatience: NetworkCfg = JSON.parse(JSON.stringify(withClasses)) as NetworkCfg;
    delete (noPatience.nodes[0] as { patience?: unknown }).patience;
    const { header, rows } = parseCsv(classesCsv(replicate(noPatience, { seed: 42, R: 1, warmup: 2000, horizon: 22_000 }))!);
    const col = header.indexOf('abandoned');
    expect(col).toBeGreaterThan(-1);
    for (const r of rows) {
      expect(r[col], 'ноль соврал бы «никто не уходил»').toBe('');
      expect(r[col]).not.toBe('0');
    }
    // while on a network WITH patience there are numbers there
    const { rows: сУходами } = parseCsv(classesCsv(clsResults)!);
    for (const r of сУходами) expect(Number(r[col])).toBeGreaterThan(0);
  });

  it('файл появляется в комплекте выгрузки — и ТОЛЬКО когда классы есть', () => {
    const names = runExportFiles(withClasses, clsResults, META).map((f) => f.name);
    expect(names).toContain('classes.csv');
    // on a network without classes there is no extra file (conditional, like the engine fields)
    expect(runExportFiles(net, results, META).map((f) => f.name)).not.toContain('classes.csv');
    expect(classesCsv(results)).toBeNull();
  });
});

/**
 * THE EXPORT GAVE THREE NUMBERS WHERE A SHAPE IS NEEDED.
 *
 * `run.json` and `stations.csv` carried `leadP50/leadP95` and `WqP50/WqP95`, i.e.
 * BOUNDS. No histogram, no CDF, no P99, no maximum, no share beyond a threshold, not
 * a single raw station wait was in the export — the shape had to be
 * reconstructed from `lead-times.csv` by hand, and for stations there was nothing
 * to reconstruct from at all.
 */
describe('Ф51-Б1 выгрузка: форма распределения, а не три числа', () => {
  const DIST = { bins: 8, slo: [1.5, 3], stationReservoir: 50 };
  const distMeta: RunExportMeta = { ...META, replications: 1, telemetryBucket: 200, distribution: DIST };
  // the run is made by THE SAME path by which a reader of the export will repeat it
  const distResults = [simulate(net, runCfgFromMeta(distMeta))];

  it('сцена не вырождена: форма посчитана, пороги посчитаны, выборка ожиданий собрана', () => {
    const d = distResults[0]!.leadDist!;
    expect(d.n).toBeGreaterThan(1000);
    expect(d.slo.map((s) => s.threshold)).toEqual([1.5, 3]);
    expect(d.hist.counts).toHaveLength(8);
    for (const st of distResults[0]!.stations) {
      expect(st.waitSample!.capacity).toBe(50);
      expect(st.waitSample!.seen).toBe(st.served);
    }
  });

  /* ── header ── */

  it('шапка несёт ВСЕ три параметра наблюдения по отдельности', () => {
    const map = new Map(parseCsv(metaCsv(net, distMeta)).rows.map((r) => [r[0]!, r[1]!]));
    expect(map.get('distBins')).toBe('8');
    expect(map.get('distSlo')).toBe('1.5;3'); // the separator is ';' — a comma would spill into the next column
    expect(map.get('distStationReservoir')).toBe('50');
    // without observation the rows EXIST and say "no": a reader of the header need not
    // distinguish "no field" from "switched off"
    const без = new Map(parseCsv(metaCsv(net, META)).rows.map((r) => [r[0]!, r[1]!]));
    expect(без.get('distBins')).toBe('нет');
    expect(без.get('distSlo')).toBe('нет');
    expect(без.get('distStationReservoir')).toBe('нет');
  });

  it('КАЖДЫЙ параметр наблюдения меняет и шапку, и хэш прогона', () => {
    // the mutant "put only the fact of enabling into the header" would otherwise survive: bins/slo/
    // reservoir give DIFFERENT tables while the header would be the same for all
    const пары: Array<[string, RunExportMeta]> = [
      ['bins', { ...distMeta, distribution: { ...DIST, bins: 40 } }],
      ['slo', { ...distMeta, distribution: { ...DIST, slo: [1.5, 4] } }],
      ['reservoir', { ...distMeta, distribution: { ...DIST, stationReservoir: 500 } }],
      ['выключено', { ...distMeta, distribution: undefined }],
    ];
    for (const [что, m] of пары) {
      expect(metaCsv(net, m), что).not.toBe(metaCsv(net, distMeta));
      expect(hashRun(net, m), что).not.toBe(hashRun(net, distMeta));
    }
    // and this is not "any edit changes the hash": the same setting as another object — the same hash
    expect(hashRun(net, { ...distMeta, distribution: { bins: 8, slo: [1.5, 3], stationReservoir: 50 } }))
      .toBe(hashRun(net, distMeta));
  });

  it('по выгрузке С РАСПРЕДЕЛЕНИЕМ прогон повторяется бит-в-бит — вместе с выборкой ожиданий', () => {
    const e = buildRunExport(net, distResults, distMeta, { includeLeadTimes: true });
    const again = simulate(e.net, runCfgFromMeta(e.run));
    expect(JSON.stringify(again)).toBe(JSON.stringify(e.replicationsData[0]));
    // and the repeat really CARRIES the shape, not an empty field
    expect(again.leadDist!.hist.counts.reduce((a, b) => a + b, 0)).toBe(again.leadDist!.n);
    expect(again.stations[0]!.waitSample!.values.length).toBeGreaterThan(0);
  });

  it('без настройки в шапке повтор даёт ДРУГОЙ результат — значит поле несущее', () => {
    // the mutant "do not put distribution into runCfgFromMeta" would otherwise survive: the test above
    // compares the repeat with the export, and both sides would lose the shape equally
    const слепой = simulate(net, runCfgFromMeta({ ...distMeta, distribution: undefined }));
    expect(слепой.leadDist).toBeUndefined();
    expect(JSON.stringify(слепой)).not.toBe(JSON.stringify(distResults[0]));
    // the physics is THE SAME: the observation was lost, not the run
    expect(JSON.stringify(слепой.leadTimes)).toBe(JSON.stringify(distResults[0]!.leadTimes));
    // the reservoir is part of the header too: another size gives another sample
    const другой = simulate(net, runCfgFromMeta({ ...distMeta, distribution: { ...DIST, stationReservoir: 20 } }));
    expect(другой.stations[0]!.waitSample!.values).toHaveLength(20);
    expect(JSON.stringify(другой.stations[0]!.waitSample!.values))
      .not.toBe(JSON.stringify(distResults[0]!.stations[0]!.waitSample!.values));
  });

  /* ── tables ── */

  it('форма выгружается длинным форматом, и КАЖДАЯ величина своя, а не соседняя', () => {
    const { bom, header, rows } = parseCsv(leadDistCsv(distResults)!);
    expect(bom).toBe(true);
    expect(header).toEqual(['replication', 'metric', 'value']);
    const d = distResults[0]!.leadDist!;
    const map = new Map(rows.map((r) => [r[1]!, Number(r[2])]));
    expect(map.get('n')).toBe(d.n);
    expect(map.get('mean')).toBeCloseTo(d.mean, 12);
    expect(map.get('sd')).toBeCloseTo(d.sd, 12);
    expect(map.get('p50')).toBeCloseTo(d.p50, 12);
    expect(map.get('p90')).toBeCloseTo(d.p90, 12);
    expect(map.get('p95')).toBeCloseTo(d.p95, 12);
    expect(map.get('p99')).toBeCloseTo(d.p99, 12);
    expect(map.get('max')).toBeCloseTo(d.max, 12);
    expect(map.get('skewness')).toBeCloseTo(d.skewness, 12);
    expect(map.get('tailRatio')).toBeCloseTo(d.tailRatio, 12);
    // the quantities really DIFFER — otherwise a row swap is not caught
    expect(new Set([map.get('p50'), map.get('p95'), map.get('p99'), map.get('max')]).size).toBe(4);
    // and P99/P50 is not a copied p99 but a ratio
    expect(map.get('tailRatio')).toBeCloseTo(map.get('p99')! / map.get('p50')!, 9);
  });

  it('гистограмма выгружается ОБЕИМИ границами корзины, счётом, долей и CDF', () => {
    const { header, rows } = parseCsv(leadHistCsv(distResults)!);
    expect(header).toEqual(['replication', 'bin', 'lo', 'hi', 'count', 'share', 'cdf']);
    const h = distResults[0]!.leadDist!.hist;
    expect(rows).toHaveLength(h.counts.length);
    let acc = 0;
    rows.forEach((r, i) => {
      const lo = Number(r[2]);
      const hi = Number(r[3]);
      const count = Number(r[4]);
      expect(hi).toBeGreaterThan(lo);
      if (i > 0) expect(lo).toBeCloseTo(Number(rows[i - 1]![3]), 12); // the bins are contiguous
      expect(count).toBe(h.counts[i]);
      expect(Number(r[5])).toBeCloseTo(count / h.n, 12);
      acc += count;
      expect(Number(r[6])).toBeCloseTo(acc / h.n, 12);
    });
    expect(acc).toBe(h.n); // Σ of bins = the number of observations
    expect(Number(rows[0]![2])).toBeCloseTo(h.lo, 12);
    expect(Number(rows[rows.length - 1]![3])).toBeCloseTo(h.hi, 12);
    expect(Number(rows[rows.length - 1]![6])).toBeCloseTo(1, 12);
  });

  it('доля за порогом выгружается с ОБОИМИ знаменателями и сходится с пересчётом по сырью', () => {
    const { header, rows } = parseCsv(sloCsv(distResults)!);
    expect(header).toEqual([
      'replication', 'threshold', 'over', 'completed', 'arrived', 'notCompleted',
      'overAmongCompleted', 'overAmongArrivedWorstCase',
    ]);
    expect(rows).toHaveLength(2); // two thresholds × one replication
    const r0 = distResults[0]!;
    rows.forEach((row, i) => {
      const t = Number(row[1]);
      expect(t).toBe(DIST.slo[i]);
      let over = 0;
      for (const lt of r0.leadTimes) if (lt > t) over++;
      expect(Number(row[2])).toBe(over); // an independent recount from the raw data
      expect(Number(row[3])).toBe(r0.leadTimes.length);
      expect(Number(row[4])).toBe(r0.arrivals);
      expect(Number(row[5])).toBe(r0.arrivals - r0.leadTimes.length);
      expect(Number(row[6])).toBeCloseTo(over / r0.leadTimes.length, 12);
      /**
       * The upper bound is STRICTLY greater than the estimate over survivors: this scene has
       * jobs that did not finish (checked by the line above), and the mutant "the second denominator = the first"
       * would otherwise pass — which is exactly a recurrence of "a metric over survivors".
       */
      expect(Number(row[5]), 'сцена без недошедших ничего не проверяет').toBeGreaterThan(0);
      expect(Number(row[7])).toBeGreaterThan(Number(row[6]));
      expect(Number(row[7])).toBeCloseTo((over + Number(row[5])) / r0.arrivals, 12);
    });
    // the thresholds give DIFFERENT shares (otherwise the threshold column means nothing)
    expect(Number(rows[0]![2])).toBeGreaterThan(Number(rows[1]![2]));
  });

  it('сырые ожидания станций выгружаются со ЗНАМЕНАТЕЛЕМ В КАЖДОЙ СТРОКЕ', () => {
    const { header, rows } = parseCsv(stationWaitsCsv(distResults)!);
    expect(header).toEqual(['replication', 'node', 'seen', 'capacity', 'index', 'wait']);
    const sts = distResults[0]!.stations;
    expect(rows).toHaveLength(sts.length * 50); // a reservoir of 50 per station
    for (const st of sts) {
      const свои = rows.filter((r) => r[1] === st.id);
      expect(свои).toHaveLength(st.waitSample!.values.length);
      // the denominator is NOT lost when filtering by node — it is in every row
      for (const r of свои) {
        expect(Number(r[2])).toBe(st.waitSample!.seen);
        expect(Number(r[3])).toBe(50);
        expect(Number(r[2])).toBeGreaterThan(50); // the sample is smaller than the population — the denominator is needed
      }
      свои.forEach((r, i) => {
        expect(Number(r[4])).toBe(i);
        expect(Number(r[5])).toBeCloseTo(st.waitSample!.values[i]!, 12);
      });
    }
  });

  it('станция БЕЗ единого ожидания даёт строку с пустыми ячейками, а не исчезает и не нулится', () => {
    const тихая: RunResult[] = [{
      ...distResults[0]!,
      stations: [{ ...distResults[0]!.stations[0]!, id: 'A', waitSample: { seen: 0, capacity: 50, values: [] } }],
    }];
    const { rows } = parseCsv(stationWaitsCsv(тихая)!);
    expect(rows).toHaveLength(1);
    expect(rows[0]![1]).toBe('A');
    expect(rows[0]![2]).toBe('0');
    expect(rows[0]![4], 'ноль соврал бы «это первое ожидание»').toBe('');
    expect(rows[0]![5], 'ноль соврал бы «ждали ноль»').toBe('');
    expect(rows[0]![5]).not.toBe('0');
  });

  it('хвост ожидания станции попадает в stations.csv — и только когда он посчитан', () => {
    // "A table for Excel" has no right to lose what
    // the feature was built for. But there are no empty columns on runs without observation either
    const { header, rows } = parseCsv(stationsCsv(net, distResults));
    expect(header).toEqual([
      'replication', 'node', 'servers', 'rho', 'Lq', 'Wq', 'WqP50', 'WqP95', 'WqP99', 'WqMax',
      'blockedShare', 'served', 'delayContribution',
    ]);
    // columns are looked up BY NAME: hard indices broke when the denominator was inserted
    const iP99 = header.indexOf('WqP99');
    const iMax = header.indexOf('WqMax');
    const iP95 = header.indexOf('WqP95');
    rows.forEach((row, i) => {
      const st = distResults[0]!.stations[i]!;
      expect(Number(row[iP99])).toBeCloseTo(st.WqP99!, 12);
      expect(Number(row[iMax])).toBeCloseTo(st.WqMax!, 12);
      // p99 and the maximum are DIFFERENT numbers, and both are beyond p95
      expect(Number(row[iP99])).toBeGreaterThan(Number(row[iP95]));
      expect(Number(row[iMax])).toBeGreaterThan(Number(row[iP99]));
    });
    expect(parseCsv(stationsCsv(net, results)).header).not.toContain('WqP99');
  });

  /* ── the file set ── */

  it('новые файлы появляются ТОЛЬКО при наблюдении, и все с BOM', () => {
    const files = runExportFiles(net, distResults, distMeta);
    const names = files.map((f) => f.name);
    for (const n of ['lead-dist.csv', 'lead-hist.csv', 'slo.csv', 'station-waits.csv']) {
      expect(names).toContain(n);
    }
    for (const f of files) {
      if (f.name.endsWith('.csv')) expect(parseCsv(f.content()).bom, f.name).toBe(true);
    }
    const без = runExportFiles(net, results, META).map((f) => f.name);
    for (const n of ['lead-dist.csv', 'lead-hist.csv', 'slo.csv', 'station-waits.csv']) {
      expect(без).not.toContain(n);
    }
    expect(leadDistCsv(results)).toBeNull();
    expect(leadHistCsv(results)).toBeNull();
    expect(sloCsv(results)).toBeNull();
    expect(stationWaitsCsv(results)).toBeNull();
  });

  it('файла долей нет, если порогов не задавали (выдумать порог выгрузка не вправе)', () => {
    const безПорога = [simulate(net, runCfgFromMeta({ ...distMeta, distribution: { bins: 8, stationReservoir: 50 } }))];
    expect(sloCsv(безПорога)).toBeNull();
    // while the shape and the sample are in place — "no threshold" does not cancel the distribution
    expect(leadDistCsv(безПорога)).not.toBeNull();
    expect(stationWaitsCsv(безПорога)).not.toBeNull();
  });
});

/**
 * THE EXPORT DID NOT CONTAIN A SINGLE NUMBER FROM THE SCREEN.
 *
 * The panel computes the shape from the POOLED sample of all replications, while all three
 * tables wrote strictly per replication. The measured divergence (Builder
 * defaults, seed 42, a bimodal scene): screen p95 = 7.4493 against replications
 * {9.199, 6.595, 7.542, 8.575, 6.940}; screen n = 17 452 against
 * {3536, 3506, 3543, 3422, 3445}; screen "share 3.048 %" against
 * {3.592, 2.424, 2.935, 3.098, 3.193} %. Meanwhile the caption under the panel promised
 * "the raw data and THE SAME SHAPE are in the export".
 */
describe('Ф51-Б1 ревью: пул на экране обязан быть и в выгрузке', () => {
  const DIST = { bins: 8, slo: [1.5, 3], stationReservoir: 50 };
  const poolMeta: RunExportMeta = { ...META, replications: 3, distribution: DIST };
  const poolResults = [0, 1, 2].map((r) => simulate(net, runCfgFromMeta(poolMeta, r)));
  const pooled = pooledLeadDist(poolResults, DIST);

  it('сцена не вырождена: репликации РАЗНЫЕ, и пул от каждой отличается', () => {
    const p95 = poolResults.map((r) => r.leadDist!.p95);
    expect(new Set(p95).size).toBe(3);
    for (const v of p95) expect(v).not.toBe(pooled.p95);
    expect(pooled.n).toBe(poolResults.reduce((a, r) => a + r.leadTimes.length, 0));
    expect(pooled.n).toBeGreaterThan(poolResults[0]!.leadTimes.length * 2);
  });

  it('lead-dist.csv несёт строки pool, и это ИМЕННО числа экрана', () => {
    const { rows } = parseCsv(leadDistCsv(poolResults, pooled)!);
    const pool = new Map(rows.filter((r) => r[0] === POOL_LABEL).map((r) => [r[1]!, Number(r[2])]));
    expect(pool.size).toBe(10); // n/mean/sd/p50/p90/p95/p99/max/skewness/tailRatio
    expect(pool.get('p95')).toBeCloseTo(pooled.p95, 12);
    expect(pool.get('n')).toBe(pooled.n);
    expect(pool.get('max')).toBeCloseTo(pooled.max, 12);
    expect(pool.get('tailRatio')).toBeCloseTo(pooled.tailRatio, 12);
    // and the per-replication rows went NOWHERE — the pool does not replace them
    expect(rows.filter((r) => r[0] === '0')).toHaveLength(10);
    expect(rows.filter((r) => r[0] === '2')).toHaveLength(10);
    // ⚠ the pool really DIFFERS from any replication, otherwise the lock checks nothing
    for (const rep of ['0', '1', '2']) {
      const p = rows.find((r) => r[0] === rep && r[1] === 'p95')!;
      expect(Number(p[2])).not.toBeCloseTo(pool.get('p95')!, 9);
    }
  });

  it('lead-hist.csv: гистограмма экрана восстановима ТОЛЬКО из строк pool', () => {
    const { rows } = parseCsv(leadHistCsv(poolResults, pooled)!);
    const pool = rows.filter((r) => r[0] === POOL_LABEL);
    expect(pool).toHaveLength(8);
    pool.forEach((r, i) => {
      expect(Number(r[4])).toBe(pooled.hist.counts[i]);
      expect(Number(r[3])).toBeCloseTo(pooled.hist.edges[i]!, 12);
      expect(Number(r[6])).toBeCloseTo(pooled.hist.cdf[i]!, 12);
    });
    expect(pool.reduce((a, r) => a + Number(r[4]), 0)).toBe(pooled.n);
    // the replications have THEIR OWN edges — they cannot be averaged row by row, that is what the pool is for
    const края = poolResults.map((r) => r.leadDist!.hist.hi);
    expect(new Set(края).size).toBe(3);
  });

  it('slo.csv: доля с экрана есть строкой pool по КАЖДОМУ порогу', () => {
    const { rows } = parseCsv(sloCsv(poolResults, pooled)!);
    const pool = rows.filter((r) => r[0] === POOL_LABEL);
    expect(pool).toHaveLength(2); // two thresholds
    pool.forEach((r, i) => {
      const s = pooled.slo[i]!;
      expect(Number(r[1])).toBe(s.threshold);
      expect(Number(r[2])).toBe(s.over);
      expect(Number(r[3])).toBe(s.completed);
      expect(Number(r[4])).toBe(s.arrived);
      expect(Number(r[6])).toBeCloseTo(s.overAmongCompleted, 12);
    });
    // the pool's denominator is the SUM over replications, not the first of them
    expect(Number(pool[0]![3])).toBe(poolResults.reduce((a, r) => a + r.leadTimes.length, 0));
    expect(Number(pool[0]![4])).toBe(poolResults.reduce((a, r) => a + r.arrivals, 0));
  });

  it('без пула строк pool нет вовсе — метка не берётся из воздуха', () => {
    for (const csv of [leadDistCsv(poolResults), leadHistCsv(poolResults), sloCsv(poolResults)]) {
      expect(parseCsv(csv!).rows.some((r) => r[0] === POOL_LABEL)).toBe(false);
    }
  });

  it('комплект выгрузки СОБИРАЕТ пул сам — «та же форма» обещана в подписи панели', () => {
    const files = runExportFiles(net, poolResults, poolMeta);
    for (const name of ['lead-dist.csv', 'lead-hist.csv', 'slo.csv']) {
      const f = files.find((x) => x.name === name)!;
      expect(parseCsv(f.content()).rows.some((r) => r[0] === POOL_LABEL), name).toBe(true);
    }
    // and this is exactly the number the panel shows
    const строки = parseCsv(files.find((f) => f.name === 'lead-dist.csv')!.content()).rows;
    const p95 = строки.find((r) => r[0] === POOL_LABEL && r[1] === 'p95')!;
    expect(Number(p95[2])).toBeCloseTo(pooled.p95, 12);
  });

  /**
   * A REPEAT FROM THE EXPORT REPRODUCED ONLY REPLICATION ZERO.
   * `runCfgFromMeta` did not carry `replication`, so with `replications: 3` in the header
   * the repeat loop gave the same thing three times.
   */
  it('повтор по шапке воспроизводит КАЖДУЮ репликацию, а не нулевую трижды', () => {
    const снова = [0, 1, 2].map((r) => simulate(net, runCfgFromMeta(poolMeta, r)));
    // bit for bit with the originals
    снова.forEach((r, i) => {
      expect(JSON.stringify(r.leadTimes)).toBe(JSON.stringify(poolResults[i]!.leadTimes));
    });
    // and they REALLY differ — otherwise the lock above is green for broken code too
    expect(new Set(снова.map((r) => r.leadTimes.length)).size).toBeGreaterThan(1);
    // without an index — the previous behaviour: replication zero
    const без = simulate(net, runCfgFromMeta(poolMeta));
    expect(JSON.stringify(без.leadTimes)).toBe(JSON.stringify(poolResults[0]!.leadTimes));
    expect('replication' in runCfgFromMeta(poolMeta)).toBe(false);
    expect(runCfgFromMeta(poolMeta, 2).replication).toBe(2);
  });

  /**
   * LAZINESS WAS DECLARED IN THE DOC BUT NOT DONE — five tables
   * were built BEFORE a single click, on every render of the panel.
   */
  it('файлы собираются ЛЕНИВО: список строится без единой сборки CSV', () => {
    /*
     * An independent oracle: we count accesses to `leadDist`/`stations`/`leadTimes`
     * through getters on a copy of the results. The previous code gave 5+ accesses for
     * BUILDING THE LIST; the lazy one must give zero.
     */
    let обращений = 0;
    const шпион = poolResults.map((r) => {
      const { leadDist, ...rest } = r;
      return Object.defineProperty({ ...rest } as RunResult, 'leadDist', {
        get() { обращений++; return leadDist; },
        enumerable: true,
      });
    });
    const files = runExportFiles(net, шпион, poolMeta);
    const наСписок = обращений;
    // the list knows its content by a CHEAP sign but still looks at the field —
    // no more than one look per replication per sign is acceptable
    expect(наСписок).toBeLessThanOrEqual(шпион.length * 2);
    const до = обращений;
    files.find((f) => f.name === 'lead-dist.csv')!.content();
    // while the BUILD must read the data — otherwise the "lazy" file is simply empty
    expect(обращений).toBeGreaterThan(до);
    // the content of the list did not change because of laziness
    for (const n of ['lead-dist.csv', 'lead-hist.csv', 'slo.csv', 'station-waits.csv']) {
      expect(files.map((f) => f.name)).toContain(n);
    }
  });
});

/**
 * THE STATION TAIL IS A METRIC OVER THOSE WHO WERE SERVED, AND THE DENOMINATOR WAS
 * NAMED NOWHERE. `st.waits` is filled at the START of service, so those who abandoned
 * out of impatience are not in `Wq*`/`WqMax`, and `WqMax` is capped by the patience itself.
 * Measured (patience det=5, λ=1.6, μ=1): served 98 487, abandoned 61 263 (38.3 %),
 * `WqMax = 4.999999`. `stations.csv` had no `abandoned` column at all.
 */
describe('Ф51-Б1 ревью: знаменатель хвоста станции назван в выгрузке', () => {
  const сТерпением: NetworkCfg = {
    nodes: [
      {
        id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 1.6 }, route: 'A',
        patience: { kind: 'deterministic', mean: 5 },
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  const потери = [simulate(сТерпением, { seed: 9, warmup: 5000, horizon: 55_000, distribution: { stationReservoir: 100 } })];
  const st = потери[0]!.stations[0]!;

  it('сцена не вырождена: ушедших ДЕЙСТВИТЕЛЬНО много, и WqMax прижат к терпению', () => {
    expect(st.abandoned!).toBeGreaterThan(10_000);
    expect(st.abandoned! / (st.served + st.abandoned!)).toBeGreaterThan(0.3);
    // ⚠ here is the ceiling: the worst wait cannot exceed the patience of 5
    expect(st.WqMax!).toBeLessThanOrEqual(5);
    expect(st.WqMax!).toBeGreaterThan(4.99);
    // the tail's denominator is exactly those who were served
    expect(st.waitSample!.seen).toBe(st.served);
  });

  it('stations.csv несёт abandoned РЯДОМ с served — иначе «худший ждал 5.0» = «все»', () => {
    const { header, rows } = parseCsv(stationsCsv(сТерпением, потери));
    expect(header).toContain('abandoned');
    // exactly NEXT to it: a denominator torn from the numerator is lost when filtering
    expect(header.indexOf('abandoned')).toBe(header.indexOf('served') + 1);
    const iA = header.indexOf('abandoned');
    const iS = header.indexOf('served');
    expect(Number(rows[0]![iA])).toBe(st.abandoned);
    expect(Number(rows[0]![iS])).toBe(st.served);
    // and the number is neither zero nor empty — otherwise the column exists but holds no truth
    expect(Number(rows[0]![iA])).toBeGreaterThan(10_000);
    // the tail is in the same rows — the reader sees both quantities at once
    expect(header).toContain('WqMax');
    expect(Number(rows[0]![header.indexOf('WqMax')])).toBeLessThanOrEqual(5);
  });

  it('без терпения колонки abandoned НЕТ вовсе (условность, как у полей движка)', () => {
    // a zero would read as "nobody left", while the truth is "there is no such quantity here"
    expect(parseCsv(stationsCsv(net, results)).header).not.toContain('abandoned');
  });
});
