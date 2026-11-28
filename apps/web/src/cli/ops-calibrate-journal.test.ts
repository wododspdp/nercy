/**
 * `ops calibrate-journal` — shift-bot journal → step times. The fixture `__fixtures__/bot-journal-synth.jsonl` is
 * committed fixtures in the shift bot journal format (the generator stays with the bot; it runs `_journal` from a private shift bot (not in this repository));
 * plate numbers and people are made up. The judge of the numbers is the generator scenario (how many tasks, which
 * senior delays), not the command's code.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsMain } from './ops-run.js';
import { verifyBotJournal, calibrateJournalApply, stat, quantile, lifecycles, approvalRequests, seniorUnanswered, parseRaw, type CalJournalResult } from './ops-calibrate-journal.js';
import { exportSandbox, importSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { migrate } from '../contract/migrate.js';
import { SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION } from '../logic/sandbox.js';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'bot-journal-synth.jsonl');
const J = readFileSync(FIX, 'utf-8');
const lines = J.split('\n').filter((l) => l !== '');

export const geoNet = (): SandboxNet => ({
  source: { lambda: 0.6, cv: 1 },
  stations: [
    { id: 'P', label: 'Приемка', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'V', prob: 1 }], approval: { share: 0.3, by: 'senior', mean: 0.2 } },
    { id: 'V', label: 'Выдача', serviceMean: 0.4, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'm1', label: 'Линия', skills: { P: 1, V: 1 } }, { id: 'm2', label: 'Линия 2', skills: { P: 1, V: 1 } }, { id: 'senior', label: 'Старший', skills: {} }],
  costs: { unitsPerWeek: 168 },
});

describe('Б-495: цепочка хэшей журнала бота', () => {
  it('настоящий писатель → цепочка цела; дробные «12000.0» и экранирование строк — отпечаток по сырому тексту', () => {
    const r = verifyBotJournal(J);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.records).toHaveLength(209); // 199 + 10 self_start records (own task without a booking — as the bot writes it)
    expect(lines[0]).toContain('"km": 12000.0');
    expect(r.records[0]!['how']).toBe('текст с "кавычкой", \\ и\nпереносом\tтаб');
  });

  it('правка задним числом — отказ с местом; удалённая и вставленная запись — тоже', () => {
    const edited = [...lines]; edited[49] = edited[49]!.replace(/"ts": (\d+)\.(\d)/, (_m, a: string, b: string) => `"ts": ${a}.${(Number(b) + 1) % 10}`);
    expect(edited[49]).not.toBe(lines[49]);
    const r1 = verifyBotJournal(edited.join('\n') + '\n');
    expect(r1).toMatchObject({ ok: false, line: 50 });
    expect(!r1.ok && r1.why).toMatch(/изменена/);
    const del = lines.filter((_l, i) => i !== 29);
    expect(verifyBotJournal(del.join('\n') + '\n')).toMatchObject({ ok: false, line: 30 });
    const dup = [...lines.slice(0, 10), lines[5]!, ...lines.slice(10)];
    expect(verifyBotJournal(dup.join('\n') + '\n')).toMatchObject({ ok: false, line: 11 });
    // "5.0" and "5" are different bytes for Python: replacing a float with an int is an edit too
    const asInt = [...lines]; asInt[0] = asInt[0]!.replace('"km": 12000.0', '"km": 12000');
    expect(verifyBotJournal(asInt.join('\n') + '\n')).toMatchObject({ ok: false, line: 1 });
  });

  it('оборванная последняя строка — отказ (бот дописал бы journal_tail_repaired)', () => {
    expect(verifyBotJournal(J + '{"task": "1", "ki')).toMatchObject({ ok: false, line: 210 });
  });

  it('канон Python: ключи по порядку, «, » и «: »', () => {
    expect(parseRaw('{"b":1.0,"a":[true,null,"x\\"y"]}').py).toBe('{"a": [true, null, "x\\"y"], "b": 1.0}');
  });
});

describe('Б-495: времена задач и старший', () => {
  const recs = (() => { const r = verifyBotJournal(J); if (!r.ok) throw new Error('цепочка'); return r.records; })();

  it('квантили — тип 7 (как numpy)', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBeCloseTo(9.1, 10);
    expect(stat([2, 4]).cv).toBeCloseTo(Math.SQRT2 / 3, 10);
    expect(stat([]).median).toBeNull();
  });

  it('циклы задач: число по сценарию генератора (24 приёмки + 10 с согласованием, 8 выдач, 5 + 1 notdone штрафов)', () => {
    const { cycles } = lifecycles(recs);
    const by = (k: string) => cycles.filter((c) => c.kind === k);
    expect([by('приёмка').length, by('выдача').length, by('штраф').length]).toEqual([34, 8, 6]);
    // the 10 with approval are own tasks without a booking (self_start → started right away mid-journal): the start is
    // KNOWN, all 34 are visible from birth; only the 24 from the pool were in the queue (wait)
    expect(by('приёмка').filter((c) => c.seenFromBirth)).toHaveLength(34);
    expect(by('приёмка').filter((c) => c.firstState === 'pool')).toHaveLength(24);
    // one of the 10 never got an answer and is not closed
    expect(by('приёмка').filter((c) => c.closeState === 'done')).toHaveLength(33);
  });

  it('старший: 10 запросов; > 30 мин — 45, 90, 31 мин и один без ответа до конца журнала; отозванный за 3 мин — не в счёт', () => {
    const reqs = approvalRequests(recs);
    expect(reqs).toHaveLength(10);
    expect(reqs.map((q) => q.how).sort()).toEqual(['approved', 'approved', 'approved', 'approved', 'approved', 'approved', 'open', 'rejected', 'rejected', 'withdrawn']);
    const last = recs[recs.length - 1]!.ts;
    const s = seniorUnanswered(reqs, 1800, last);
    expect([s.over, s.counted, s.withdrawnEarly, s.openEarly]).toEqual([4, 9, 1, 0]);
    expect(s.share).toBeCloseTo(4 / 9, 12);
    // exactly 31 min already counts as "> 30"; a 31 min threshold cuts it off
    expect(seniorUnanswered(reqs, 31 * 60, last).over).toBe(3);
    // an open request younger than the threshold at the journal end — outcome unknown, not counted
    const early = seniorUnanswered(reqs, 1800, reqs.find((q) => q.how === 'open')!.at + 60);
    expect(early.openEarly).toBe(1);
  });
});

describe('Б-495: ops calibrate-journal', () => {
  const run = (o: { map?: Map<string, string>; tz?: number } = {}) => calibrateJournalApply(J, exportSandbox(geoNet()), { tz: 0, ...o });

  it('сопоставление по подписи шага (ё=е), мало данных — не правит, ≥ 20 — правит среднее и cv', () => {
    const r = run();
    expect(r.doc.status).toBe('ok');
    const x = r.doc.result!;
    const row = (k: string) => x.kinds.find((y) => y.kind === k)!;
    expect([row('приёмка').step, row('приёмка').matchedBy, row('выдача').step, row('штраф').step]).toEqual(['P', 'имя шага', 'V', null]);
    expect(x.unmatched).toEqual(['штраф']);
    expect(x.lowData).toEqual([{ step: 'V', n: 8 }]);
    expect(x.changes.map((c) => `${c.step}.${c.field}`)).toEqual(['P.serviceMean', 'P.serviceCv']);
    // lock: the bot created 10 acceptances with approval ITSELF mid-journal (self_start → started) — the start is known
    // and their work COUNTS: 24 from the pool + 9 closed own ones = 33. Treating everything not taken from the queue as
    // "before the journal" would discard real full cycles; the start is unknown only for carried-over "↻" tasks and
    // those before the first anchor (edge-case journal)
    expect(x.changes[0]!.n).toBe(33);
    // generator: acceptance work is lognormal with mean ≈ 40 min (24 tasks) and +15 min after the senior's answer for 9
    expect(x.changes[0]!.to).toBeGreaterThan(0.45);
    expect(x.changes[0]!.to).toBeLessThan(0.85);
    const out = importSandbox(r.netOut!).net;
    expect(out.stations.find((s) => s.id === 'P')!.serviceMean).toBe(x.changes[0]!.to);
    expect(out.stations.find((s) => s.id === 'V')!.serviceMean).toBe(0.4);
    expect(out.params?.['P.serviceMean']?.tag).toBe('measured');
    expect(x.senior.share).toBeCloseTo(4 / 9, 12);
    expect(r.doc.warnings.map((w) => w.code).sort()).toEqual(['E_LOW_DATA', 'E_OPEN_AT_END', 'E_UNMATCHED']); // an own task without the senior's answer is not closed
  });

  it('U3-П5 (Б-50, ревью): срез журнала в модели снимается — числа перекалиброваны по журналу целиком', () => {
    const r = calibrateJournalApply(J, exportSandbox({ ...geoNet(), logSplit: { holdout: 0.25, cut: 0, iso: true, trainCases: 1, testCases: 1, label: 'x' } }), { tz: 0 });
    expect(importSandbox(r.netOut!).net.logSplit).toBeUndefined();
    expect(r.doc.warnings.some((w) => w.code === 'E_SPLIT' && /^срез журнала \(net\.logSplit\) снят/.test(w.text))).toBe(true);
  });

  it('--map перекрывает имя; шага нет — ошибка аргументов', () => {
    const r = run({ map: new Map([['штраф', 'V']]) });
    const x = r.doc.result!;
    expect(x.kinds.find((y) => y.kind === 'штраф')).toMatchObject({ step: 'V', matchedBy: 'флаг' });
    expect(x.lowData).toEqual([{ step: 'V', n: 13 }]); // 8 hand-overs + 5 fines done (the sixth is notdone)
    expect(run({ map: new Map([['штраф', 'НЕТ']]) }).doc).toMatchObject({ status: 'error', code: 2 });
  });

  it('часы суток — по --tz', () => {
    const h0 = run().doc.result!.kinds.find((y) => y.kind === 'выдача')!.waitByHour.map((b) => b.hour);
    const h4 = run({ tz: 4 }).doc.result!.kinds.find((y) => y.kind === 'выдача')!.waitByHour.map((b) => b.hour);
    expect(h4).toEqual(h0.map((h) => (h + 4) % 24).sort((a, b) => a - b));
    expect(h0[0]).toBe(8);
  });

  it('файлы: без --write модель не тронута; --write — переписана; битая цепочка — отказ, модель не тронута', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opscj-'));
    const model = join(dir, 'net.json'); const jf = join(dir, 'j.jsonl');
    const text = exportSandbox(geoNet());
    writeFileSync(model, text); writeFileSync(jf, J);
    const log: string[] = [];
    expect(await opsMain(['calibrate-journal', jf, '--model', model, '--out', join(dir, 'r.json'), '--net-out', join(dir, 'p.json')], (s) => log.push(s))).toBe(0);
    expect(readFileSync(model, 'utf-8')).toBe(text);
    expect(importSandbox(readFileSync(join(dir, 'p.json'), 'utf-8')).net.stations[0]!.serviceMean).not.toBe(0.5);
    const rep = JSON.parse(readFileSync(join(dir, 'r.json'), 'utf-8')) as { status: string; meta: { tool: string }; result: CalJournalResult };
    expect([rep.status, rep.meta.tool, rep.result.written]).toEqual(['ok', 'ops calibrate-journal', false]);
    expect(log.join('\n')).toMatch(/P\.serviceMean: 0\.5 → /);

    expect(await opsMain(['calibrate-journal', jf, '--model', model, '--write', '--out', join(dir, 'r2.json')], () => {})).toBe(0);
    expect(importSandbox(readFileSync(model, 'utf-8')).net.stations[0]!.serviceMean).toBe(rep.result.changes[0]!.to);

    writeFileSync(model, text);
    const idx = lines.findIndex((l, i) => i >= 99 && l.includes('"Сотрудник-'));
    const bad = [...lines]; bad[idx] = bad[idx]!.replace('"Сотрудник-', '"Сотрудниk-');
    writeFileSync(jf, bad.join('\n') + '\n');
    expect(await opsMain(['calibrate-journal', jf, '--model', model, '--write', '--out', join(dir, 'r3.json')], () => {})).toBe(1);
    expect(readFileSync(model, 'utf-8')).toBe(text);
    const r3 = JSON.parse(readFileSync(join(dir, 'r3.json'), 'utf-8')) as { status: string; errors: Array<{ code: string; text: string }> };
    expect(r3.status).toBe('refused');
    expect(r3.errors[0]!.code).toBe('E_CHAIN');
    expect(r3.errors[0]!.text).toContain(`строка ${idx + 1} `);
  });

  it('пакет 1.0: предложение есть, --write не переписывает пакет (вид не меняется)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opscj-'));
    const pkg = migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net: geoNet(), positions: {} } as never, { packageId: 'p', createdAt: '2026-11-25T00:00:00Z' });
    const text = JSON.stringify(pkg, null, 2);
    writeFileSync(join(dir, 'pkg.json'), text); writeFileSync(join(dir, 'j.jsonl'), J);
    const out: string[] = [];
    expect(await opsMain(['calibrate-journal', join(dir, 'j.jsonl'), '--model', join(dir, 'pkg.json'), '--write'], () => {}, (s) => out.push(s))).toBe(0);
    expect(readFileSync(join(dir, 'pkg.json'), 'utf-8')).toBe(text);
    const doc = JSON.parse(out.join('')) as { warnings: Array<{ code: string }>; result: CalJournalResult };
    expect(doc.warnings.map((w) => w.code)).toContain('E_WRITE');
    expect(doc.result.written).toBe(false);
  });

  it('аргументы: без --model, лишний файл, неизвестный флаг, --out = модель — код 2', async () => {
    for (const argv of [['calibrate-journal', FIX], ['calibrate-journal', FIX, FIX, '--model', 'x.json'], ['calibrate-journal', FIX, '--model', 'x.json', '--bogus', '1'], ['calibrate-journal', FIX, '--model', 'x.json', '--out', 'x.json'], ['calibrate-journal', FIX, '--model', 'x.json', '--tz', '15']]) {
      const out: string[] = [];
      expect(await opsMain(argv, () => {}, (s) => out.push(s))).toBe(2);
      expect(JSON.parse(out.join('')).errors[0].code).toBe('E_ARGS');
    }
  });
});

/* ── locks for surviving mutants ────────────────────────────────────────────────── */

import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';

/** re-sign a line: edit a field + new hash (as a forger who knows the formula would) */
function resign(line: string, edit: (s: string) => string): string {
  const body = edit(line);
  const r = parseRaw(body);
  const canon = '{' + r.parts!.filter(([k]) => k !== 'hash').map(([k, p]) => `${JSON.stringify(k)}: ${p}`).join(', ') + '}';
  const h = createHash('sha256').update(canon, 'utf8').digest('hex');
  return body.replace(/"hash": "[0-9a-f]{64}"/, `"hash": "${h}"`);
}

describe('Б-495: цепочка — каждое условие стережёт своё', () => {
  it('переподписанная запись с чужим prev — отказ на ней (не на следующей)', () => {
    const bad = [...lines];
    bad[40] = resign(bad[40]!, (s) => s.replace(/"prev": "[0-9a-f]{64}"/, `"prev": "${'1'.repeat(64)}"`));
    const r = verifyBotJournal(bad.join('\n') + '\n');
    expect(r).toMatchObject({ ok: false, line: 41 });
    expect(!r.ok && r.why).toMatch(/prev/);
  });
  it('переподписанная запись с чужим номером — отказ на ней', () => {
    const bad = [...lines];
    bad[40] = resign(bad[40]!, (s) => s.replace(/"n": 41,/, '"n": 77,'));
    expect(bad[40]).toContain('"n": 77,');
    const r = verifyBotJournal(bad.join('\n') + '\n');
    expect(r).toMatchObject({ ok: false, line: 41 });
    expect(!r.ok && r.why).toMatch(/номер записи 77/);
  });
});

describe('Б-495: циклы задач — правила', () => {
  const t = (n: number, ts: number, state: string, extra: Record<string, unknown> = {}) => ({ n, ts, ev: 'task', task: '7', kind: 'приёмка', state, ...extra });
  it('повтор закрытия — не новый цикл; открытое после закрытия — новый; «взята» — ПЕРВАЯ traveling/started', () => {
    const { cycles, reused } = lifecycles([t(1, 0, 'pool'), t(2, 100, 'traveling'), t(3, 200, 'paused'), t(4, 300, 'started'), t(5, 400, 'done'), t(6, 401, 'done'), t(7, 500, 'accepted'), t(8, 600, 'started'), t(9, 700, 'notdone')]);
    expect(reused).toBe(1);
    expect(cycles.map((c) => [c.created, c.taken, c.closed, c.closeState])).toEqual([[0, 100, 400, 'done'], [500, 600, 700, 'notdone']]);
  });
  it('Б-530: переоткрытие после закрытия видно в журнале — начало известно, даже если первый цикл начался до журнала', () => {
    const { cycles } = lifecycles([t(1, 0, 'started'), t(2, 100, 'done'), t(3, 200, 'started'), t(4, 300, 'done')]);
    expect(cycles.map((c) => c.seenFromBirth)).toEqual([false, true]);
  });
  it('журнал без цепочки (просто JSONL) — отказ, а не числа', () => {
    const recs = [t(1, 0, 'pool'), t(2, 3600, 'started'), t(3, 7200, 'done')];
    expect(calibrateJournalApply(recsToJournal(recs), exportSandbox(geoNet()), { tz: 0 }).doc.status).toBe('refused');
  });
  it('в отчёте по фикстуре: приёмка — ожидание 24 (свои без брони не ждали в очереди), работа 33 (свои — в счёт), начало неизвестно — 0; штраф notdone в работу не идёт', () => {
    const x = calibrateJournalApply(J, exportSandbox(geoNet()), { tz: 0 }).doc.result!;
    const p = x.kinds.find((k) => k.kind === 'приёмка')!;
    // openAtEnd 1 — an own task whose approval was never resolved by the journal end: taken, not closed
    expect([p.wait.n, p.work.n, p.bornBefore, p.openAtEnd]).toEqual([24, 33, 0, 1]);
    const f = x.kinds.find((k) => k.kind === 'штраф')!;
    expect([f.cycles, f.wait.n, f.work.n]).toEqual([6, 6, 5]);
  });
  it('старший: устаревшая запись pending после approval_decided — не новый запрос', () => {
    const reqs = approvalRequests([
      t(1, 0, 'started', { approval: 'pending' }),
      { n: 2, ts: 600, ev: 'approval_decided', task: '7', state: 'approved' },
      t(3, 601, 'started', { approval: 'pending' }),
      t(4, 602, 'started', { approval: 'approved' }),
    ]);
    expect(reqs).toEqual([{ task: '7', at: 0, end: 600, how: 'approved' }]);
  });
});

function recsToJournal(recs: readonly object[]): string { return recs.map((r) => JSON.stringify(r)).join('\n') + '\n'; }

describe('Б-495: конверты по contract/output.schema.json', () => {
  const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  const check = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object);
  const ok = (d: unknown) => (check(d) ? true : ajv.errorsText(check.errors));
  it('ok, refused (цепочка), error (аргументы) проходят; испорченный результат — нет', async () => {
    const good = calibrateJournalApply(J, exportSandbox(geoNet()), { tz: 4 }).doc;
    expect(ok(JSON.parse(JSON.stringify(good)))).toBe(true);
    const broken = [...lines]; broken[3] = broken[3]!.replace('"pool"', '"poo1"');
    expect(ok(JSON.parse(JSON.stringify(calibrateJournalApply(broken.join('\n'), exportSandbox(geoNet()), { tz: 0 }).doc)))).toBe(true);
    const out: string[] = [];
    await opsMain(['calibrate-journal', FIX], () => {}, (s) => out.push(s));
    expect(ok(JSON.parse(out.join('')))).toBe(true);
    const bad = JSON.parse(JSON.stringify(good)) as { result: { changes: Array<{ n: number }> } };
    bad.result.changes[0]!.n = 5;
    expect(ok(bad)).not.toBe(true);
  });
});
