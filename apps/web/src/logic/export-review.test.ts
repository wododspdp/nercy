/**
 * Ф51-Б5, НАХОДКИ АДВЕРСАРИАЛЬНОГО РЕВЬЮ по оси «честность выгрузки».
 *
 * Ревьюер опроверг главное заявление коммита 772c8c0 — «число по выгрузке =
 * число панели»: оно было доказано на ВЫРОЖДЕННОЙ сцене `c = 1`, где деление на
 * знаменатель не исполняется ни разу. Здесь сцены с `c ≠ 1`, со сменами станции,
 * со сменами ЛЮДЕЙ в пуле и со сменой в НОЛЬ приборов.
 *
 * Плюс замки на три дыры, которые пережили и мои семь мутаций, и весь набор:
 * колонка `replication`, колонка `dt` в разрезах и полное отсутствие `servers`.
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

/** Станция с расписанием смен: мощность c(t) реально меняется. */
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
    // штат конфигурации (1) втрое меньше правды — печатать его значило бы дать
    // знаменатель, на котором панель уже ошибалась втрое
    expect(rows[0]![header.indexOf('servers')]).toBe('');
  });
});

describe('🔴 ревью BLOCKER: смена в НОЛЬ приборов не роняет разбор', () => {
  // ночь без людей — ровно пресет «+ рабочий день»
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
    // доля считается от СМЕННОГО времени: занятость не размазана по ночам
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
    // деление на штат 2 и на фактическую мощность дают РАЗНЫЕ ответы —
    // без колонки выбрать правильный знаменатель было нечем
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
    // и это РАЗНЫЕ данные: одинаковая метка при разных числах была бы ложью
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
    // мутант «p.dt → p.t» пережил весь набор: замок сверял t и value, dt не смотрел.
    // Панель взвешивает разрезы по dt, и подмена дала бы мусор при зелёных тестах
    const { header, rows } = parseCsv(seriesSlicesCsv([reps[0]!])!);
    const iT = header.indexOf('t');
    const iDt = header.indexOf('dt');
    const pts = (reps[0]!.series ?? []).filter((p) => p.node === 'A');
    const byT = new Map(pts.map((p) => [p.t, p.dt]));
    for (const r of rows) {
      expect(Number(r[iDt])).toBeCloseTo(byT.get(Number(r[iT]))!, 12);
    }
    // t и dt обязаны быть РАЗНЫМИ величинами, иначе подмена незаметна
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
    // гейт, стоящий на выдуманном числе, хуже отсутствия гейта
    for (const [st, cls] of [[3, 2], [8, 5]] as const) {
      const net = bigNet(st, cls);
      const rs = reps(net, 2);
      const est = estimateSeriesRows(rs);
      const realSeries = seriesCsv(rs).trimEnd().split('\n').length - 1;
      const realSlices = seriesSlicesCsv(rs)!.trimEnd().split('\n').length - 1;
      expect(est.series).toBe(realSeries);
      expect(est.slices).toBe(realSlices);
    }

    // 🔴 и на сцене с ПУЛОМ: мутация «оценка игнорирует людей» пережила первый
    //   заход замка — сцен с исполнителями в нём не было вовсе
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

    // сцена под порогом: файл настоящий
    expect(slices.rows! < EXPORT_ROWS_HARD_LIMIT).toBe(true);
    expect(slices.content().startsWith('﻿')).toBe(true);

    // а вот отказ — это текст с ЧИСЛОМ и с тем, что делать
    const refusal = tooBigRefusal('series-slices.csv', 3_200_000);
    expect(refusal).toContain('3');
    expect(refusal).toContain('не собран');
    expect(refusal).toMatch(/уменьшить|увеличить/);
    // и он НЕ выдаёт себя за CSV: ни BOM, ни шапки колонок
    expect(refusal.startsWith('﻿')).toBe(false);
    expect(refusal).not.toContain('replication,t,dt');
  });

  it('предел Excel — внешний якорь, он ниже предела выдачи', () => {
    // предупреждать надо раньше, чем отказывать: файл ещё выдаётся, но лист его не откроет
    expect(EXCEL_ROW_LIMIT).toBe(1_048_576);
    expect(EXPORT_ROWS_HARD_LIMIT).toBeLessThan(EXCEL_ROW_LIMIT);
  });
});

describe('🔴 предел выдачи СРАБАТЫВАЕТ, а не просто объявлен', () => {
  /**
   * Синтетический результат: гонять движок ради миллиона строк дорого и не нужно —
   * `runExportFiles` чистая, и её решение зависит только от формы данных.
   * 200 точек × 4 метрики × 1200 классов = 960 000 строк, это выше предела.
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
    expect(out).not.toContain('replication,t,dt'); // шапки CSV нет — это не таблица
    expect(out.length).toBeLessThan(1_000); // и это отказ, а не файл
  });

  it('под порогом та же кнопка отдаёт НАСТОЯЩИЙ файл', () => {
    const ok = fake(200, 100); // 80 000 строк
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
    /* 🔴 Ф52 п.4: у `run.json` цена НЕ в строках. Прежде он объявлял `rows` —
       и это было двойной ложью: число не про этот файл (1010 «строк» при 21 957
       физических), а гейт в тех же единицах давал отказ только на ~450 МБ при
       пороге, который ставился ради 31 МБ. Теперь он меряется весом. */
    const json = files.find((x) => x.name === 'run.json')!;
    expect(json.rows).toBeUndefined();
    expect(json.bytes).toBeGreaterThan(0);
  });

  it('🔴 объявленное число совпадает с ФАКТОМ (гейт на выдуманном числе бесполезен)', () => {
    const files = runExportFiles(netA, rs, META);
    const lead = files.find((f) => f.name === 'lead-times.csv')!;
    const waits = files.find((f) => f.name === 'station-waits.csv')!;
    // −1 на шапку: rows считает СТРОКИ ДАННЫХ
    expect(lead.content().trimEnd().split(String.fromCharCode(10)).length - 1).toBe(lead.rows);
    expect(waits.content().trimEnd().split(String.fromCharCode(10)).length - 1).toBe(waits.rows);
    // и это не вырожденные единицы
    expect(lead.rows).toBeGreaterThan(1_000);
  });

  it('🔴 lead-times за пределом отдаёт ОТКАЗ, а не 24 МБ в текстовое поле', () => {
    // синтетика: гонять R=50 ради миллиона ожиданий дорого, а решение зависит
    // только от длины массива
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
    expect(json.rows).toBeUndefined();          // у JSON строк нет
    expect(json.content().startsWith('{')).toBe(true); // под порогом — настоящий JSON
    const factBytes = Buffer.byteLength(json.content(), 'utf8');
    expect(json.bytes!).toBeGreaterThanOrEqual(factBytes);
  });

  /**
   * 🔴 ЗАМОК, КОТОРЫЙ ПОЙМАЛ БЫ ПРЕЖНЮЮ ОШИБКУ.
   *
   * Оценка веса была константой `600 Б на элемент`, замеренной на ТРЁХ ПОХОЖИХ
   * сценах (583.7 / 586.7 / 586.9 — «разброс меньше процента»). Ревью перемерило
   * шире: `stationReservoir: 1000` даёт 877 Б, сеть с классами — 1044 Б, а без
   * телеметрии цена «элемента» уходит в сотни тысяч. Репро ревью: файл 41.6 МБ
   * при пороге 25 МБ выдавался БЕЗ отказа, кнопка печатала «~24.7 МБ».
   *
   * Поэтому проверяется не одна сцена, а СЕМЬЯ структурно разных: с рядом и без
   * него, с богатой выборкой ожиданий и с бедной, с классами и без. Оценка
   * обязана не занижать НИ НА ОДНОЙ — занижение возвращает ровно тот дефект.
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
      // и не завышает вдвое — иначе гейт начнёт врать в другую сторону
      expect(est, `оценка завышает вдвое на сцене «${name}»`).toBeLessThan(fact * 2);
      seen.push(fact / reps.reduce((a, r) => a + (r.series?.length ?? 0) + r.stations.length, 0));
    }
    /* Сцены НЕ ПОХОЖИ друг на друга — иначе замок повторил бы прежнюю ошибку и
       мерил бы одно и то же пять раз. Цена «элемента» между ними расходится в
       разы: именно это и убивало константу. */
    expect(Math.max(...seen) / Math.min(...seen)).toBeGreaterThan(3);
  });

  it('🔴 Ф52: гейт series.csv РЕАЛЬНО отказывает — условие не живёт отдельно', () => {
    /* Ревью Ф52: условие стояло здесь отдельно от `gated()`, и мутация
       «выключить гейт» пережила весь набор — ветка отказа была настоящей, но её
       не держало ничто. */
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
    /* Ревью Ф52: сравнение было написано дважды (в сборке файлов и на кнопке),
       мутация `>` → `>=` пережила набор, и РОВНО НА ПОРОГЕ экран печатал
       «25.0 МБ» без ⛔, а содержимое отдавало отказ. Решение свели в одну
       функцию — здесь проверяется сама граница. */
    expect(tooHeavyForExport(EXPORT_BYTES_HARD_LIMIT - 1)).toBe(false);
    expect(tooHeavyForExport(EXPORT_BYTES_HARD_LIMIT)).toBe(false); // ровно предел ещё выдаём
    expect(tooHeavyForExport(EXPORT_BYTES_HARD_LIMIT + 1)).toBe(true);
  });

  it('🔴 Ф52: отказ называет НАСТОЯЩИЙ предел, а не любое число', () => {
    // мутация «предел в отказе назван нулём» пережила набор: проверялся только
    // размер файла, а сам порог в тексте — никем
    const out = tooHeavyRefusal('run.json', EXPORT_BYTES_HARD_LIMIT * 3);
    expect(out).toContain(`Предел выгрузки — ${(EXPORT_BYTES_HARD_LIMIT / 1048576).toFixed(0)} МБ`);
    expect(out).not.toContain('— 0 МБ');
  });

  /**
   * 🔴 ВТОРОЙ КРУГ ТОЙ ЖЕ ОШИБКИ, найден независимым ревью.
   *
   * Предыдущая версия этого замка гоняла «14 структурно разных сцен» — но все
   * они варьировали только параметры ПРОГОНА на ОДНОЙ сети и все были
   * стационарны. Образец брал ПЕРВЫЕ 64 точки, а точки идут «бакет × узел»:
   * при 31 станции это 3 бакета из 100, то есть 3 % окна. Репро ревью: 31
   * станция + профиль λ(t) → кнопка «~23.8 МБ», отказа нет, факт 25.6 МБ при
   * пределе 25. И отдельно 200 станций с длинными именами после 64-й → 0.685.
   *
   * Поэтому семья сцен теперь варьирует САМУ СЕТЬ и ВРЕМЯ: узкая и широкая,
   * стационарная и с профилем λ(t), короткие имена и длинные кириллические.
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
    /* 🔴 ПОЧЕМУ ЭТОТ ЗАМОК ПОНАДОБИЛСЯ. Мутация «поднять предел веса в сто раз»
       ПЕРЕЖИЛА первую версию набора: тяжёлая сцена строилась ИЗ САМОГО ПОРОГА,
       и вместе с ним просто масштабировалась. Порог, от которого зависит сцена,
       непроверяем по построению — его надо привязывать к внешнему основанию.
       Здесь основание — уже принятая цена: предел в 800 000 строк тяжёлого CSV.
       Замер по series.csv даёт ~31.6 Б на строку, то есть те же ~25 МБ. */
    const files = runExportFiles(netA, rs, META);
    const series = files.find((f) => f.name === 'series.csv')!;
    const bytesPerRow = Buffer.byteLength(series.content(), 'utf8') / series.rows!;
    const impliedBytes = EXPORT_ROWS_HARD_LIMIT * bytesPerRow;
    expect(bytesPerRow).toBeGreaterThan(10); // сцена не вырождена
    expect(EXPORT_BYTES_HARD_LIMIT).toBeGreaterThan(impliedBytes * 0.7);
    expect(EXPORT_BYTES_HARD_LIMIT).toBeLessThan(impliedBytes * 1.4);
  });

  it('🔴 Ф52: за пределом веса run.json отдаёт ОТКАЗ с числом в мегабайтах', () => {
    // столько элементов, что оценка заведомо выше предела — сцена от ПОРОГА,
    // а не от круглого числа
    /* Сколько стоит ОДНА ДОБАВЛЕННАЯ реплика — разностью, а не делением: в
       оценке одной реплики сидит ещё и шапка, и деление на неё занижает число
       реплик (первая версия сцены не дотянула до порога: 24.99 МБ из 25). */
    const marginal = estimateJsonBytes(netA, [rs[0]!, rs[0]!], META)
      - estimateJsonBytes(netA, [rs[0]!], META);
    const heavy = Array.from({ length: Math.ceil(EXPORT_BYTES_HARD_LIMIT / marginal) + 1 }, () => rs[0]!);
    const json = runExportFiles(netA, heavy, META).find((f) => f.name === 'run.json')!;
    expect(json.bytes!).toBeGreaterThan(EXPORT_BYTES_HARD_LIMIT);
    const out = json.content();
    expect(out).toContain('не собран');
    /* ⚠ «содержит МБ» — НЕ проверка: мутация «вместо числа слово» её пережила.
       Отказ обязан назвать РАЗМЕР, а не единицу измерения. */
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

    expect(row.closedShare).toBeGreaterThan(0.3); // сцена не вырождена
    expect(row.hasLoad).toBe(true);
    expect(row.summary).toContain('СМЕННОГО времени');
    expect(row.summary).toContain('закрыта');
    // и прямо сказано, что в таблице/выгрузке живёт ДРУГОЕ число
    expect(row.summary).toMatch(/ρ по плану смен/);
  });

  it('🔴 всё окно в закрытой смене: «нет данных», а не «порог не пробит»', () => {
    const net = shiftNet([{ until: 500, servers: 0 }, { until: 1_000, servers: 3 }], 1_000);
    const run = simulate(net, { seed: 3, warmup: 0, horizon: 400, telemetry: { bucket: 8 } });
    const row = analyzeSeries(run, { A: 3 }).find((n) => n.node === 'A')!;

    expect(row.hasLoad).toBe(false);
    expect(row.summary).toContain('НЕ ПОСЧИТАНА');
    // ровно то, что печаталось раньше под полной очередью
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
    // мутация «слагаемое servers выброшено» переживала набор: ни одна сцена
    // проверки оценки не имела расписания, а именно там появляется 6-й канал
    const net = shiftNet([{ until: 60, servers: 3 }, { until: 100, servers: 2 }], 100);
    const rs = [0, 1].map((replication) => simulate(net, {
      seed: 7, replication, warmup: 200, horizon: 4_000, telemetry: { bucket: 40 },
    }));
    expect(rs[0]!.series![0]!.servers).toBeDefined();  // сцена не вырождена

    const est = estimateSeriesRows(rs);
    const real = seriesCsv(rs).trimEnd().split(String.fromCharCode(10)).length - 1;
    expect(est.series).toBe(real);

    // и это ровно на шестую часть больше, чем без канала мощности
    const pts = rs.reduce((a, r) => a + (r.series?.length ?? 0), 0);
    expect(est.series).toBe(pts * 6);
  });
});
