/**
 * `ops calibrate --log` — calibration targets from the generic event journal (training part), checked on the
 * hold-out. The journal is ENGINE visits (the real producer) of the true model converted to the generic journal
 * (eventsCsv, ISO time). Truth: an M/M/1 clinic in minutes, λ = 1/20, service 15 min → Wq = ρ/(μ−λ) = 45 min.
 * Assumed model: service 10 min, range 8–20 — calibration on the journal must arrive at ≈ 15.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain, parseOpsArgs } from './ops-run.js';
import { eventsCsv, type JEvent } from '../logic/event-journal.js';
import { quantileTol, wilsonHalf, splitWindows, journalTargets } from '../logic/journal-targets.js';
import { parseLog } from '../logic/import-log.js';
import { splitLogByTime } from '../logic/holdout.js';
import { visitLogRep } from '../logic/org-view.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import type { JournalCal } from './ops-calibrate-log.js';

const clinic = (mean: number, assumed = false): SandboxNet => ({
  source: { lambda: 0.05, cv: 1, shape: 'gamma' },
  stations: [{ id: 'priem', label: 'Приём', serviceMean: mean, serviceCv: 1, shape: 'gamma', servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  costs: { unitsPerWeek: 10080 },
  ...(assumed ? { params: { 'priem.serviceMean': { tag: 'assumed', lo: 8, hi: 20, source: 'со слов администратора' } } } : {}),
});
const T0 = Date.parse('2026-08-01T00:00:00Z') / 1000;
const DAY = 1440;
/** engine visits for `days` days starting at `startDay` (model minutes → ISO seconds) */
const journal = (mean: number, seed: number, startDay: number, days: number): JEvent[] => {
  const rep = visitLogRep(clinic(mean), { seed, warmup: 2000, horizon: 2000 + days * DAY }, 0);
  return (rep.eventLog ?? []).map((e) => ({ case: `s${seed}-${e.id}`, step: 'Приём', arrival: T0 + (startDay * DAY + e.arrival - 2000) * 60, start: T0 + (startDay * DAY + e.start - 2000) * 60, end: T0 + (startDay * DAY + e.end - 2000) * 60 }));
};
const RUN = ['--R', '5', '--warmup', '2000', '--horizon', '102000', '--budget', '14'];

describe('Б-53: допуски целей — из выборки', () => {
  it('квантиль: ранги n·p ± 1,96·√(n·p(1−p)); доля — Уилсон', () => {
    const xs = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(quantileTol(xs, 0.5)).toEqual({ q: 50.5, tol: 10.5 });
    expect(wilsonHalf(15, 100)).toBeCloseTo(0.0828, 4); // Wilson 15/100: [0.0931; 0.2328] → the larger side 0.2328 − 0.15
  });
  it('цели по журналу: ожидание шага и время прохода; меньше 20 наблюдений — не цель, с причиной', () => {
    const p = parseLog(eventsCsv(journal(15, 1, 0, 3)));
    const { targets, notes } = journalTargets(p.records, clinic(10), { unitSec: 60, source: 'j' });
    expect(targets.map((t) => t.metric)).toEqual(['priem.wq', 'leadP50', 'leadP95']);
    for (const t of targets) expect(t.tol).toBeGreaterThan(0);
    const few = parseLog(eventsCsv(journal(15, 1, 0, 3).slice(0, 10)));
    expect(journalTargets(few.records, clinic(10), { unitSec: 60, source: 'j' }).notes.join(' ')).toMatch(/10 ожиданий < 20/);
    expect(notes).toEqual([]);
  });
  it('Б-54: восстановленные времена в цель не идут — ни ожидание, ни время прохода заявки', () => {
    const evs = journal(15, 1, 0, 3);
    const n0 = journalTargets(parseLog(eventsCsv(evs)).records, clinic(10), { unitSec: 60, source: 'j' }).targets;
    const marked = evs.map((e, i): JEvent => (i % 4 === 0 ? { ...e, restored: ['start'] } : e));
    const n1 = journalTargets(parseLog(eventsCsv(marked)).records, clinic(10), { unitSec: 60, source: 'j' }).targets;
    const k = evs.filter((_, i) => i % 4 === 0).length;
    expect(n1.find((t) => t.metric === 'priem.wq')!.n).toBe(n0.find((t) => t.metric === 'priem.wq')!.n - k);
    expect(n1.find((t) => t.metric === 'leadP50')!.n).toBe(n0.find((t) => t.metric === 'leadP50')!.n - k);
  });
  it('допуск ожидания — не уже ДИ по пачкам: при загрузке соседние ожидания связаны, iid-формула занижает', () => {
    const p = parseLog(eventsCsv(journal(15, 3, 0, 30)));
    const t = journalTargets(p.records, clinic(10), { unitSec: 60, source: 'j' }).targets.find((x) => x.metric === 'priem.wq')!;
    const xs = p.records.map((r) => (r.start! - r.arrival) / 60);
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const iid = 1.96 * Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)) / Math.sqrt(xs.length);
    expect(t.tol).toBeGreaterThan(2 * iid); // ρ = 0.75: batches are several times wider than iid
  });
});

describe('ревью U1P1: исключённое — с причиной и числом (цензура справа, ошибки журнала, строки без номера)', () => {
  const base = journal(15, 1, 0, 3);
  const T = base[base.length - 1]!.arrival;
  it('открытые к концу и закрытые без взятия — заметка с числами; «взято» раньше «поступления» — заметка; censored', () => {
    const evs: JEvent[] = [...base,
      { case: 'open1', step: 'Приём', arrival: T + 60 }, { case: 'open2', step: 'Приём', arrival: T + 120 },
      { case: 'left', step: 'Приём', arrival: T + 180, end: T + 400, outcome: 'ушёл' },
      { case: 'neg', step: 'Приём', arrival: T + 500, start: T + 400, end: T + 900 }];
    const r = journalTargets(parseLog(eventsCsv(evs)).records, clinic(10), { unitSec: 60, source: 'j' });
    expect(r.notes).toContainEqual(expect.stringMatching(/priem\.wq: визитов без «взято» 3 \(открыто к концу журнала 2, закрыто без взятия 1\).*занижено/));
    expect(r.notes).toContainEqual(expect.stringMatching(/priem\.wq: у 1 визитов «взято» раньше «поступления»/));
    expect(r.notes).toContainEqual(expect.stringMatching(/незавершённых заявок 2/));
    expect(r.censored).toEqual({ openVisits: 2, openCases: 2 });
    expect(r.targets.find((t) => t.metric === 'priem.wq')!.n).toBe(base.length);
  });
  it('CLI: открытые к концу журнала в отложенной части — E_CENSORED с числами; censored в check', async () => {
    const j = journal(15, 7, 0, 30);
    const L = j[j.length - 1]!.arrival;
    const d = mkdtempSync(join(tmpdir(), 'calog-'));
    writeFileSync(join(d, 'net.json'), exportSandbox(clinic(10, true)));
    writeFileSync(join(d, 'ev.csv'), eventsCsv([...j, { case: 'o1', step: 'Приём', arrival: L + 60 }, { case: 'o2', step: 'Приём', arrival: L + 90 }]));
    const out: string[] = [];
    expect(await opsMain(['calibrate', join(d, 'net.json'), '--log', join(d, 'ev.csv'), '--holdout', '0.25', '--out', '-', ...RUN], () => {}, (s) => out.push(s))).toBe(0);
    const doc = JSON.parse(out.join('')) as { warnings: Array<{ code: string; text: string }>; result: { journal: JournalCal } };
    expect(doc.result.journal.check[0]!.censored).toEqual({ openVisits: 2, openCases: 2 });
    expect(doc.warnings.find((w) => w.code === 'E_CENSORED')!.text).toMatch(/отложенное окно 2: открыто к концу журнала визитов 2, заявок 2/);
  }, 180_000);
  it('восстановленная строка БЕЗ номера заявки не попадает во время прохода (смешанный журнал)', () => {
    const csv = eventsCsv(base);
    const lines = csv.trimEnd().split('\n');
    // the last row has no number and a restored "finished" time
    const head = lines[0]!.split(',');
    const last = lines[lines.length - 1]!.split(',');
    last[head.indexOf('заявка')] = '';
    last[head.indexOf('восстановлено')] = 'завершено';
    const mixed = [...lines.slice(0, -1), last.join(',')].join('\n') + '\n';
    const n0 = journalTargets(parseLog(csv).records, clinic(10), { unitSec: 60, source: 'j' }).targets.find((t) => t.metric === 'leadP50')!.n;
    const n1 = journalTargets(parseLog(mixed).records, clinic(10), { unitSec: 60, source: 'j' }).targets.find((t) => t.metric === 'leadP50')!.n;
    expect(n1).toBe(n0 - 1);
  });
});

describe('Б-53: ops calibrate --log --holdout — журнал → цели → подгонка → проверка на отложенной части', () => {
  it('приём 10 → ≈15 мин; отложенная четверть совпала; цель — из обучающей части, источник назван', async () => {
    const d = mkdtempSync(join(tmpdir(), 'calog-'));
    // the model's split was made with another share (0.5) — calibration with --holdout 0.25 drops it with a warning
    writeFileSync(join(d, 'net.json'), exportSandbox({ ...clinic(10, true), logSplit: { holdout: 0.5, cut: T0 + 30 * 86400, iso: true, trainCases: 1, testCases: 1, label: 'x' } }));
    writeFileSync(join(d, 'ev.csv'), eventsCsv(journal(15, 7, 0, 60)));
    const out: string[] = [];
    const code = await opsMain(['calibrate', join(d, 'net.json'), '--log', join(d, 'ev.csv'), '--holdout', '0.25', '--out', '-', '--net-out', join(d, 'fit.json'), ...RUN], () => {}, (s) => out.push(s));
    const doc = JSON.parse(out.join('')) as { status: string; result: { verdict: string; params: Array<{ path: string; fitted: number }>; journal: JournalCal } };
    expect(code).toBe(0);
    const fitted = doc.result.params.find((p) => p.path === 'priem.serviceMean')!.fitted;
    expect(fitted).toBeGreaterThan(13.5);
    expect(fitted).toBeLessThan(16.5);
    const j = doc.result.journal;
    expect(j.split).toBe('holdout');
    expect(j.windows.map((w) => w.role)).toEqual(['train', 'test']);
    expect(j.targets.find((t) => t.metric === 'priem.wq')!.source).toMatch(/обучающая часть/);
    expect(j.check).toHaveLength(1);
    expect(j.check[0]!.matched).toBe(j.check[0]!.total);
    expect(j.check[0]!.total).toBe(3);
    // the target uses exactly the training part (not the whole journal): n waits = visits of the training part
    const sp = splitLogByTime(parseLog(readFileSync(join(d, 'ev.csv'), 'utf-8')).records, 0.25);
    expect(j.targets.find((t) => t.metric === 'priem.wq')!.n).toBe(sp.train.filter((r) => r.start !== undefined).length);
    expect(JSON.parse(readFileSync(join(d, 'fit.json'), 'utf-8')).net.params['priem.serviceMean'].source).toMatch(/подогнано калибровкой к priem\.wq=/);
    expect(JSON.parse(readFileSync(join(d, 'fit.json'), 'utf-8')).net.logSplit).toBeUndefined();
    expect((doc as unknown as { warnings: Array<{ text: string }> }).warnings.some((w) => /^срез журнала \(net\.logSplit, доля 0\.5\) снят: цели калибровки взяты с другой долей \(--holdout 0\.25\)/.test(w.text))).toBe(true);
  }, 180_000);
});

describe('Б-509: окна — цели пулом обучающих окон, проверка на отложенных; нетипичное окно видно', () => {
  // 20-day windows: 1, 3, 4 — the true clinic (service 12: ρ = 0.6, Wq = 18 min), 2 — an atypical month (service 8:
  // Wq ≈ 5.3 min). Load is lower than in the hold-out test: at ρ = 0.75 a 20-day window wanders by ±25 % on its own
  // (measured: windows of one model 35 and 33 against 45) — a queue property, not a defect; the window tolerance
  // accounts for it through batches.
  const evs = [...journal(12, 11, 0, 20), ...journal(8, 12, 20, 20), ...journal(12, 13, 40, 20), ...journal(12, 14, 60, 20)];
  it('разрез: заявка, перешедшая границу окон, — целиком в окне первого поступления', () => {
    const t = (h: number): number => T0 + h * 3600;
    const evs2: JEvent[] = [
      { case: 'a', step: 'Приём', arrival: t(0), start: t(1), end: t(2) },
      { case: 'x', step: 'Приём', arrival: t(9), start: t(9.5), end: t(10) },
      { case: 'x', step: 'Приём', arrival: t(11), start: t(11.5), end: t(12) }, // the second visit of x already falls into window 2 by time
      { case: 'b', step: 'Приём', arrival: t(19), start: t(19.5), end: t(20) }];
    const w = splitWindows(parseLog(eventsCsv(evs2)).records, 2, [2]);
    if (typeof w === 'string') throw new Error(w);
    expect(w.map((x) => x.records.map((r) => r.id))).toEqual([['a', 'x', 'x'], ['b']]);
    expect(w.map((x) => x.cases)).toEqual([2, 1]);
  });
  it('разрез: заявка — в окне первого поступления; отложенные — по номерам', () => {
    const p = parseLog(eventsCsv(evs));
    const w = splitWindows(p.records, 4, [2, 4]);
    if (typeof w === 'string') throw new Error(w);
    expect(w.map((x) => x.role)).toEqual(['train', 'test', 'train', 'test']);
    expect(w.reduce((a, x) => a + x.records.length, 0)).toBe(p.records.length);
    expect(splitWindows(p.records, 4, [1, 2, 3, 4])).toMatch(/не все/);
    expect(splitWindows(p.records, 1, [1])).toMatch(/≥ 2/);
  });
  it('нетипичное окно в обучении — E_ATYPICAL; отложено — на нём промах, на типичном — совпадение', async () => {
    const d = mkdtempSync(join(tmpdir(), 'calog-'));
    writeFileSync(join(d, 'net.json'), exportSandbox(clinic(10, true)));
    writeFileSync(join(d, 'ev.csv'), eventsCsv(evs));
    const out: string[] = [];
    expect(await opsMain(['calibrate', join(d, 'net.json'), '--log', join(d, 'ev.csv'), '--windows', '4', '--out', '-', ...RUN], () => {}, (s) => out.push(s))).toBe(0);
    const a = JSON.parse(out.pop()!) as { warnings: Array<{ code: string; text: string }>; result: { journal: JournalCal } };
    expect(a.result.journal.atypical.map((x) => [x.window, x.metric])).toContainEqual([2, 'priem.wq']);
    expect(a.warnings.some((w) => w.code === 'E_ATYPICAL' && /окно 2/.test(w.text))).toBe(true);
    expect(new Set(a.result.journal.atypical.map((x) => x.window))).toEqual(new Set([2])); // neighbours are not flagged (median, not pool)
    const wq = a.result.journal.windows.map((w) => w.values['priem.wq']!);
    expect(wq[1]!).toBeLessThan(wq[0]! / 2); // per-window table: the atypical window is visible as a number
    expect(await opsMain(['calibrate', join(d, 'net.json'), '--log', join(d, 'ev.csv'), '--windows', '4', '--test-windows', '2,4', '--out', '-', ...RUN], () => {}, (s) => out.push(s))).toBe(0);
    const b = JSON.parse(out.pop()!) as { result: { journal: JournalCal } };
    expect(b.result.journal.atypical).toEqual([]);
    // targets use exactly the training windows (1, 3): hold-out windows do not leak into targets
    const ws = splitWindows(parseLog(eventsCsv(evs)).records, 4, [2, 4]);
    if (typeof ws === 'string') throw new Error(ws);
    const want = journalTargets(ws.filter((w) => w.role === 'train').flatMap((w) => w.records), clinic(10), { unitSec: 60, source: 'x' }).targets;
    expect(b.result.journal.targets.map((t) => [t.metric, t.target, t.n])).toEqual(want.map((t) => [t.metric, t.target, t.n]));
    const byW = new Map(b.result.journal.check.map((c) => [c.window, c]));
    expect(byW.get(4)!.rows.find((r) => r.metric === 'priem.wq')!.matched).toBe(true);
    expect(byW.get(2)!.rows.find((r) => r.metric === 'priem.wq')!.matched).toBe(false);
  }, 300_000);
});

describe('Б-53: цели журнала заменяют одноимённые цели модели, прочие остаются с предупреждением', () => {
  it('priem.wq модели (999) заменён журнальным; throughput модели остался', async () => {
    const d = mkdtempSync(join(tmpdir(), 'calog-'));
    writeFileSync(join(d, 'net.json'), exportSandbox({ ...clinic(10, true), calibration: [{ metric: 'priem.wq', target: 999, tol: 1 }, { metric: 'throughput', target: 0.05, tol: 0.01 }] }));
    writeFileSync(join(d, 'ev.csv'), eventsCsv(journal(15, 7, 0, 30)));
    const out: string[] = [];
    await opsMain(['calibrate', join(d, 'net.json'), '--log', join(d, 'ev.csv'), '--holdout', '0.25', '--out', '-', ...RUN], () => {}, (s) => out.push(s));
    const doc = JSON.parse(out.join('')) as { warnings: Array<{ text: string }>; result: { targets: Array<{ metric: string; target: number }> } };
    expect(doc.result.targets.map((t) => t.metric).sort()).toEqual(['leadP50', 'leadP95', 'priem.wq', 'throughput']);
    expect(doc.result.targets.find((t) => t.metric === 'priem.wq')!.target).toBeLessThan(200);
    expect(doc.warnings.some((w) => /цели модели без пары в журнале остаются: throughput/.test(w.text))).toBe(true);
  }, 180_000);
});

describe('Б-533: единица модели не записана — отказ, а не скрытый час', () => {
  it('refused / E_TIME_UNIT, целей нет', async () => {
    const d = mkdtempSync(join(tmpdir(), 'calog-'));
    const { costs: _c, ...noUnit } = clinic(10, true);
    writeFileSync(join(d, 'net.json'), exportSandbox(noUnit));
    writeFileSync(join(d, 'ev.csv'), eventsCsv(journal(15, 7, 0, 3)));
    const out: string[] = [];
    expect(await opsMain(['calibrate', join(d, 'net.json'), '--log', join(d, 'ev.csv'), '--out', '-', ...RUN], () => {}, (s) => out.push(s))).toBe(1);
    const doc = JSON.parse(out.join('')) as { status: string; errors: Array<{ code: string }> };
    expect(doc.status).toBe('refused');
    expect(doc.errors.map((e) => e.code)).toEqual(['E_TIME_UNIT']);
  });
});

describe('Б-53: аргументы', () => {
  it('журнальные флаги — только с --log; --holdout и --windows — одно из двух; --test-windows — с --windows', () => {
    const b = ['calibrate', 'n.json', '--out', 'r.json'];
    expect(parseOpsArgs([...b, '--holdout', '0.25'])).toMatchObject({ ok: false, error: expect.stringMatching(/только с журналом/) });
    expect(parseOpsArgs([...b, '--log', 'e.csv', '--holdout', '0.25', '--windows', '3'])).toMatchObject({ ok: false, error: expect.stringMatching(/одно из двух/) });
    expect(parseOpsArgs([...b, '--log', 'e.csv', '--test-windows', '2'])).toMatchObject({ ok: false, error: expect.stringMatching(/вместе с --windows/) });
    expect(parseOpsArgs([...b, '--log', 'e.csv', '--share', 'Старший'])).toMatchObject({ ok: false, error: expect.stringMatching(/человек@шаг/) });
    expect(parseOpsArgs([...b, '--log', 'e.csv', '--windows', '3', '--test-windows', '1,3', '--share', 'A@x,y;B@x'])).toMatchObject({ ok: true, args: { log: 'e.csv', windows: 3, testWindows: [1, 3], share: ['A@x,y', 'B@x'] } });
    expect(parseOpsArgs(['run', 'n.json', '--out', 'r.json', '--windows', '3'])).toMatchObject({ ok: false });
  });
});

describe('Б-605 (решение владельца): отложенная часть без единой цели — «не проверено», а не ok', () => {
  const run = async (evs: JEvent[], split: string[], withNet = false): Promise<{ code: number; doc: any; netWritten: boolean }> => {
    const d = mkdtempSync(join(tmpdir(), 'calog-605-'));
    writeFileSync(join(d, 'net.json'), exportSandbox(clinic(10, true)));
    writeFileSync(join(d, 'ev.csv'), eventsCsv(evs));
    const out: string[] = [];
    const code = await opsMain(['calibrate', join(d, 'net.json'), '--log', join(d, 'ev.csv'), ...split, '--out', '-', ...(withNet ? ['--net-out', join(d, 'fit.json')] : []), ...RUN], () => {}, (s) => out.push(s));
    let netWritten = true;
    try { readFileSync(join(d, 'fit.json')); } catch { netWritten = false; }
    return { code, doc: JSON.parse(out.join('')), netWritten };
  };
  /** engine visits with arrival no earlier than day `day` (no warm-up tail — windows do not overlap) */
  const from = (evs: JEvent[], day: number): JEvent[] => evs.filter((e) => e.arrival >= T0 + day * DAY * 60);
  /** a small batch of visits (fewer than 20 — not a target) on day `day` */
  const few = (day: number, n: number): JEvent[] => from(journal(15, 40 + day, day, 1), day).slice(0, n);

  it('--holdout 0.05 на 3 сутках: в отложенной части < 20 наблюдений — refused E_CHECK с причиной, модель не записана', async () => {
    const r = await run(from(journal(15, 7, 0, 3), 0), ['--holdout', '0.05'], true);
    expect(r.code).toBe(1);
    expect(r.doc.status).toBe('refused');
    expect(r.doc.result).toBeUndefined();
    expect(r.doc.errors.map((e: any) => e.code)).toEqual(['E_CHECK']);
    expect(r.doc.errors[0].text).toMatch(/^калибровка не проверена: в отложенной части ни одной цели .*окно 2: заявок \d+ .*увеличьте долю --holdout/);
    expect(r.doc.warnings.some((w: any) => w.code === 'E_CHECK')).toBe(false);
    expect(r.netWritten).toBe(false);
  }, 180_000);

  it('тот же журнал с --holdout 0.5 — цели в отложенной части есть: ok, проверка выполнена', async () => {
    const r = await run(from(journal(15, 7, 0, 3), 0), ['--holdout', '0.5']);
    expect(r.code).toBe(0);
    expect(r.doc.status).toBe('ok');
    expect(r.doc.result.journal.check[0].total).toBeGreaterThan(0);
  }, 180_000);

  it('окна: одно отложенное без целей, другое с целями — частичная проверка: ok + предупреждение E_CHECK', async () => {
    const evs = [...from(journal(15, 7, 0, 3), 0), ...few(4, 5), ...few(7, 5), ...from(journal(15, 8, 9, 3), 9)];
    const r = await run(evs, ['--windows', '4', '--test-windows', '3,4']);
    expect(r.doc.status, JSON.stringify(r.doc.errors)).toBe('ok');
    const c = r.doc.result.journal.check;
    expect(c.map((x: any) => [x.window, x.total > 0])).toEqual([[3, false], [4, true]]);
    expect(r.doc.warnings.some((w: any) => w.code === 'E_CHECK' && /окно 3/.test(w.text))).toBe(true);
  }, 180_000);
});
