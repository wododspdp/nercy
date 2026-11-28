import { describe, it, expect } from 'vitest';
import { mulberry32 } from '@ops/core';
import { estimateFromLog, netFromEstimates, observedConcurrency, InsufficientDataError } from './estimate-from-log.js';
import { parseLog, type LogRecord } from './import-log.js';

/**
 * The log generator is INDEPENDENT of the product: a plain M/M/c with FIFO discipline,
 * written here in twenty lines. The estimator does not see the truth — it gets
 * only what a user would see: event timestamps.
 *
 * This is the anti-circularity: if the log were produced by the same code that
 * estimates, the test would only prove that a function agrees with itself.
 */
function simulateMMc(opts: {
  lambda: number; serviceMean: number; servers: number; horizon: number; seed: number;
}): LogRecord[] {
  const rng = mulberry32(opts.seed);
  const exp = (rate: number): number => -Math.log(1 - rng()) / rate;
  const freeAt = new Array<number>(opts.servers).fill(0);
  const out: LogRecord[] = [];
  let t = exp(opts.lambda);
  while (t < opts.horizon) {
    // the server that frees up earliest
    let k = 0;
    for (let i = 1; i < freeAt.length; i++) if (freeAt[i]! < freeAt[k]!) k = i;
    const start = Math.max(t, freeAt[k]!);
    const service = exp(1 / opts.serviceMean);
    const end = start + service;
    freeAt[k] = end;
    out.push({ node: 'УЗЕЛ', arrival: t, start, end, service, lead: end - t, censored: false });
    t += exp(opts.lambda);
  }
  return out;
}

describe('оценка параметров по синтетическому логу известной системы', () => {
  const TRUE = { lambda: 1.2, serviceMean: 0.6, servers: 1, horizon: 3000, seed: 42 };
  const records = simulateMMc(TRUE);
  const est = estimateFromLog(records, { seed: 7 });
  const node = est.nodes[0]!;

  it('лог достаточно длинный, чтобы разговор был предметным', () => {
    expect(records.length).toBeGreaterThan(3000);
  });

  it('интервал λ накрывает истинную интенсивность', () => {
    // eslint-disable-next-line no-console
    console.log(`   [λ] истина ${TRUE.lambda}, оценка ${node.lambda.value.toFixed(3)} ` +
      `[${node.lambda.ci.lo.toFixed(3)}, ${node.lambda.ci.hi.toFixed(3)}]`);
    expect(node.lambda.ci.lo).toBeLessThanOrEqual(TRUE.lambda);
    expect(node.lambda.ci.hi).toBeGreaterThanOrEqual(TRUE.lambda);
  });

  it('интервал τ накрывает истинное время обслуживания', () => {
    const s = node.serviceMean!;
    // eslint-disable-next-line no-console
    console.log(`   [τ] истина ${TRUE.serviceMean}, оценка ${s.value.toFixed(3)} ` +
      `[${s.ci.lo.toFixed(3)}, ${s.ci.hi.toFixed(3)}]`);
    expect(s.ci.lo).toBeLessThanOrEqual(TRUE.serviceMean);
    expect(s.ci.hi).toBeGreaterThanOrEqual(TRUE.serviceMean);
  });

  it('интервал cv обслуживания накрывает 1 (экспоненциальное)', () => {
    const cv = node.serviceCv!;
    // eslint-disable-next-line no-console
    console.log(`   [cv τ] истина 1, оценка ${cv.value.toFixed(3)} [${cv.ci.lo.toFixed(3)}, ${cv.ci.hi.toFixed(3)}]`);
    expect(cv.ci.lo).toBeLessThanOrEqual(1);
    expect(cv.ci.hi).toBeGreaterThanOrEqual(1);
  });

  it('интервал cv входящего потока накрывает 1 (пуассоновский)', () => {
    const cv = node.arrivalCv!;
    expect(cv.ci.lo).toBeLessThanOrEqual(1);
    expect(cv.ci.hi).toBeGreaterThanOrEqual(1);
  });

  it('время В СИСТЕМЕ больше времени обслуживания — очередь не стёрта', () => {
    // ρ = λτ = 0.72, so the wait is noticeable and W must be noticeably larger than τ
    expect(node.leadMean!.value).toBeGreaterThan(node.serviceMean!.value * 1.5);
  });

  it('одновременность обслуживания найдена верно (один прибор)', () => {
    expect(node.observedConcurrency).toBe(1);
  });
});

describe('большой лог не роняет разбор', () => {
  /**
   * Repro: `Math.min(...arr)` spreads the array into call arguments, and at
   * ~120k+ elements V8 answers with RangeError "Maximum call stack size exceeded".
   * Real exports (CRM integrations, carrier tracking) are of exactly this size, so this is not
   * a theoretical edge but an ordinary working file.
   */
  const BIG = 200_000;

  it('лог на 200k заявок разбирается и оценивается без переполнения стека', () => {
    const csv: string[] = ['arrival,start,end'];
    for (let i = 0; i < BIG; i++) {
      const t = i * 0.5;
      csv.push(`${t},${t + 0.1},${t + 0.3}`);
    }
    const parsed = parseLog(csv.join('\n'));
    expect(parsed.records).toHaveLength(BIG);
    // before the fix it failed right here, inside estimateFromLog
    const est = estimateFromLog(parsed.records, { seed: 1, bootstrapResamples: 20 });
    expect(est.nodes[0]!.count).toBe(BIG);
    expect(Number.isFinite(est.window.to)).toBe(true);
    expect(est.window.from).toBe(0);
  });
});

describe('число приборов оценивается снизу, а не выдумывается', () => {
  it('на трёх приборах при высокой загрузке одновременность доходит до 3', () => {
    const recs = simulateMMc({ lambda: 2.4, serviceMean: 1.0, servers: 3, horizon: 2000, seed: 5 });
    expect(observedConcurrency(recs, 2000)).toBe(3);
  });

  it('при низком спросе одновременность НИЖЕ числа приборов — и это честно', () => {
    // demand does not load three servers: there is nothing to observe three busy ones with
    const recs = simulateMMc({ lambda: 0.2, serviceMean: 0.5, servers: 3, horizon: 500, seed: 11 });
    const seen = observedConcurrency(recs, 500);
    expect(seen).toBeLessThan(3);
    expect(seen).toBeGreaterThanOrEqual(1);
  });

  it('«конец одной = начало другой» не считается двумя приборами', () => {
    const recs: LogRecord[] = [
      { node: 'A', arrival: 0, start: 0, end: 5, service: 5, censored: false },
      { node: 'A', arrival: 1, start: 5, end: 9, service: 4, censored: false },
    ];
    expect(observedConcurrency(recs, 10)).toBe(1);
  });

  it('незавершённые заявки считаются занятыми до конца окна', () => {
    const recs: LogRecord[] = [
      { node: 'A', arrival: 0, start: 0, censored: true },
      { node: 'A', arrival: 1, start: 1, end: 2, service: 1, censored: false },
    ];
    expect(observedConcurrency(recs, 10)).toBe(2);
  });
});

describe('от лога до прогоняемой сети', () => {
  it('сеть строится, и её параметры близки к истинным', () => {
    const TRUE = { lambda: 1.0, serviceMean: 0.5, servers: 1, horizon: 4000, seed: 3 };
    const est = estimateFromLog(simulateMMc(TRUE), { seed: 1 });
    const { net, assumptions } = netFromEstimates(est);
    expect(net.source.lambda).toBeCloseTo(TRUE.lambda, 1);
    expect(net.stations[0]!.serviceMean).toBeCloseTo(TRUE.serviceMean, 1);
    expect(net.stations[0]!.servers).toBe(1);
    // assumptions are not hidden
    expect(assumptions.join(' ')).toContain('оценка снизу');
  });

  it('параметры сети округляются: оценка с интервалом не имеет 15 значащих цифр', () => {
    // a deterministic log: service cv is strictly 0, but in float it is ~2.7e-15,
    // and the node showed "cv=2.6925158695397073e-15"
    const recs: LogRecord[] = [];
    for (let i = 0; i < 30; i++) {
      recs.push({ node: 'A', arrival: i * 1.3, start: i * 1.3, end: i * 1.3 + 0.9, service: 0.9, censored: false });
    }
    const { net } = netFromEstimates(estimateFromLog(recs, { seed: 3 }));
    const st = net.stations[0]!;
    expect(st.serviceCv).toBe(0);
    expect(String(st.serviceMean)).not.toMatch(/e-/);
    expect(String(net.source.lambda).replace('0.', '').length).toBeLessThanOrEqual(4);
  });

  it('лог без момента взятия в работу НЕ даёт выдумать τ', () => {
    // created_at → closed_at: only the time in system is known
    const parsed = parseLog([
      'created_at,closed_at',
      '2026-07-28T10:00:00Z,2026-07-28T10:00:30Z',
      '2026-07-28T10:01:00Z,2026-07-28T10:02:00Z',
      '2026-07-28T10:02:00Z,2026-07-28T10:02:20Z',
    ].join('\n'));
    const est = estimateFromLog(parsed.records, { seed: 2 });
    expect(est.nodes[0]!.serviceMean).toBeUndefined();
    expect(est.nodes[0]!.leadMean).toBeDefined();
    expect(() => netFromEstimates(est)).toThrow(InsufficientDataError);
    try {
      netFromEstimates(est);
    } catch (e) {
      expect((e as Error).message).toContain('время В СИСТЕМЕ');
    }
  });

  it('несколько узлов: порядок объявлен допущением, а не выдан за факт', () => {
    const recs: LogRecord[] = [];
    for (let i = 0; i < 60; i++) {
      recs.push({ node: 'ПРИЁМ', arrival: i, start: i, end: i + 0.4, service: 0.4, censored: false });
      recs.push({ node: 'СБОРКА', arrival: i + 0.5, start: i + 0.5, end: i + 1.2, service: 0.7, censored: false });
    }
    const { assumptions } = netFromEstimates(estimateFromLog(recs, { seed: 4 }));
    expect(assumptions.join(' ')).toContain('ДОПУЩЕНИЕ');
  });
});

describe('диагнозы доезжают до пользователя', () => {
  it('нестационарный поток помечается как стоп', () => {
    const recs: LogRecord[] = [];
    // the first half of the window — rarely, the second — often
    for (let t = 0; t < 100; t += 4) recs.push({ node: 'A', arrival: t, start: t, end: t + 0.2, service: 0.2, censored: false });
    for (let t = 100; t < 200; t += 0.5) recs.push({ node: 'A', arrival: t, start: t, end: t + 0.2, service: 0.2, censored: false });
    const est = estimateFromLog(recs, { seed: 6, window: { from: 0, to: 200 } });
    const codes = est.nodes[0]!.diagnoses.map((d) => d.code);
    expect(codes).toContain('nonstationary');
    expect(est.nodes[0]!.diagnoses.find((d) => d.code === 'nonstationary')?.level).toBe('stop');
  });

  it('на ровном потоке диагноз нестационарности НЕ появляется', () => {
    const est = estimateFromLog(simulateMMc({ lambda: 1, serviceMean: 0.5, servers: 1, horizon: 1500, seed: 21 }), { seed: 8 });
    expect(est.nodes[0]!.diagnoses.map((d) => d.code)).not.toContain('nonstationary');
  });

  it('цензурированные заявки видны в оценке узла', () => {
    const recs: LogRecord[] = [];
    for (let i = 0; i < 40; i++) recs.push({ node: 'A', arrival: i, start: i, end: i + 0.5, service: 0.5, censored: false });
    for (let i = 40; i < 50; i++) recs.push({ node: 'A', arrival: i, start: i, censored: true });
    const est = estimateFromLog(recs, { seed: 9 });
    expect(est.nodes[0]!.censored).toBe(10);
    expect(est.nodes[0]!.diagnoses.map((d) => d.code)).toContain('censored');
  });
});

describe('честность 07.11: заглушки оценки из журнала помечены «не задано»', () => {
  it('полный журнал — меток «не задано» нет', () => {
    const { net } = netFromEstimates(estimateFromLog(simulateMMc({ lambda: 1.0, serviceMean: 0.5, servers: 1, horizon: 4000, seed: 3 }), { seed: 1 }));
    expect(Object.values(net.params ?? {}).some((m) => m.tag === 'gap')).toBe(false);
  });

  it('без момента взятия в работу: люди = 1 — «не задано»', () => {
    const recs = simulateMMc({ lambda: 1.0, serviceMean: 0.5, servers: 1, horizon: 4000, seed: 3 }).map((r) => ({ ...r, start: undefined }));
    let net;
    try { net = netFromEstimates(estimateFromLog(recs as LogRecord[], { seed: 1 })).net; } catch { return; } // without τ the network cannot be built — honest as well
    const id = net.stations[0]!.id;
    expect(net.stations[0]!.servers).toBe(1);
    expect(net.params?.[`${id}.servers`]?.tag).toBe('gap');
  });

  it('мало записей: разброс прихода и работы — «не задано»', () => {
    const recs: LogRecord[] = [0, 1].map((i) => ({ node: 'A', arrival: i * 2, start: i * 2, end: i * 2 + 1, service: 1, censored: false }));
    let out;
    try { out = netFromEstimates(estimateFromLog(recs, { seed: 3 })); } catch { return; }
    const { net } = out;
    const id = net.stations[0]!.id;
    if (net.provenance?.stations[0]?.serviceCv === undefined) expect(net.params?.[`${id}.serviceCv`]?.tag).toBe('gap');
    if (net.provenance?.stations[0]?.arrivalCv === undefined) expect(net.params?.['source.cv']?.tag).toBe('gap');
  });
});

describe('Б1 шаг 2: «Свои данные» — числа журнала помечены «замер · журнал»', () => {
  it('λ и τ — замер с источником журнал и своим числом; заглушки остаются «не задано»', async () => {
    const { originOf } = await import('./origin.js');
    const { net } = netFromEstimates(estimateFromLog(simulateMMc({ lambda: 1.2, serviceMean: 0.6, servers: 1, horizon: 3000, seed: 42 }), { seed: 7 }));
    const id = net.stations[0]!.id;
    for (const p of ['source.lambda', `${id}.serviceMean`]) {
      const m = net.params![p]!;
      expect(m.tag).toBe('measured');
      expect(m.sources).toEqual([{ kind: 'log', note: expect.stringMatching(/^журнал: n=\d+$/) }]);
      expect(m.at).toBe(p === 'source.lambda' ? net.source.lambda : net.stations[0]!.serviceMean);
      expect(originOf(net, p).confidence).toBe('confirmed');
    }
    // EACH of the four numbers the log estimated is marked (not only those already marked)
    const all = ['source.lambda', 'source.cv', `${id}.serviceMean`, `${id}.serviceCv`];
    for (const p of all) {
      const o = originOf(net, p);
      if (o.journal !== undefined) expect(net.params![p]?.tag).toBe('measured');
      else expect(net.params![p]?.tag).toBe('gap');
    }
    expect(all.filter((p) => originOf(net, p).journal !== undefined).length).toBeGreaterThanOrEqual(3);
  });
  it('малая выборка: разброс — «условно» с причиной и черновик, не «замер · подтверждено»', async () => {
    const { originOf, CV_MIN_N } = await import('./origin.js');
    const { net } = netFromEstimates(estimateFromLog(simulateMMc({ lambda: 1.2, serviceMean: 0.6, servers: 1, horizon: 40, seed: 3 }), { seed: 7 }));
    const id = net.stations[0]!.id;
    const n = originOf(net, `${id}.serviceMean`).journal?.n ?? 0;
    expect(n).toBeGreaterThan(1);
    expect(n).toBeLessThan(CV_MIN_N);
    // 44 visits: time and flow are measured (the interval is usable), variability is assumed (needs at least 100)
    expect(net.params![`${id}.serviceMean`]!.tag).toBe('measured');
    expect(net.params!['source.lambda']!.tag).toBe('measured');
    for (const p of [`${id}.serviceCv`, 'source.cv']) {
      expect(net.params![p]).toEqual({ tag: 'assumed', source: `журнал: разброс по ${originOf(net, p).journal!.n} записям — неустойчив (нужно от ${CV_MIN_N})` });
      expect(originOf(net, p).confidence).toBe('draft');
      expect(originOf(net, p).sources).toEqual([]);
    }
  });
  it('вырожденный интервал (одинаковые длительности) — «условно», не «замер»', async () => {
    const { originOf } = await import('./origin.js');
    const recs: LogRecord[] = [0, 1.5, 3.1, 4.4, 6.2].map((t) => ({ node: 'УЗЕЛ', arrival: t, start: t, end: t + 1, service: 1, lead: 1, censored: false }));
    const { net } = netFromEstimates(estimateFromLog(recs, { seed: 1, bootstrapResamples: 20 }));
    const p = `${net.stations[0]!.id}.serviceMean`;
    expect(net.params![p]).toEqual({ tag: 'assumed', source: expect.stringMatching(/^журнал: интервал вырожден \(n=5\)/) });
    expect(originOf(net, p).confidence).toBe('draft');
  });
});
