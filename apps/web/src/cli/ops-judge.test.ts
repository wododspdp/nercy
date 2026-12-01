/**
 * `ops judge` — judgment registry. Judges: Python serialisation (strings and hashes computed by CPython `json.dumps(…,
 * ensure_ascii=False, sort_keys=True)` are fixed as constants); a registry written by a Python script (the real
 * producer of the format, __fixtures__/judge-python.jsonl, generated like register.py/append.py) verifies and can be
 * appended to; a byte changed → verify red; judge = author → refusal, file byte-for-byte; Brier on known numbers.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsJudgeMain } from './ops-judge.js';
import { opsMain } from './ops-run.js';
import { GENESIS_HASH, brier, judgeScore, pyDumps, pyFloatRepr, pyParse, verifyJudgeChain } from './judge-registry.js';

type Doc = { status: string; code: number; result?: Record<string, unknown>; errors: Array<{ code: string; text: string }>; warnings: Array<{ code: string; text: string }> };
const NOW = Date.parse('2026-12-01T09:00:00Z');
const run = async (argv: string[], now = NOW): Promise<{ code: number; doc: Doc; log: string[] }> => {
  const out: string[] = []; const log: string[] = [];
  const code = await opsJudgeMain(['judge', ...argv], (s) => log.push(s), (s) => out.push(s), () => now);
  return { code, doc: JSON.parse(out.join('')) as Doc, log };
};
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const FIXTURE = join(__dirname, '__fixtures__', 'judge-python.jsonl');
/** head of the fixture as computed by the Python script that wrote it */
const FIXTURE_HEAD = '098dfe5d8d1fc0e51c7412000ec082748ec87ea8a70ebb68394a74c286d3a092';
/** LINE SEPARATOR, kept out of the source as a literal */
const LS = String.fromCharCode(0x2028);

let dir = '';
let reg = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ops-judge-')); reg = join(dir, 'reg.jsonl'); });

const add = (id: string, p: string, extra: string[] = [], who: { author?: string; judge?: string } = {}) => run(['add', reg, '--id', id, '--text', `Прогноз ${id}`, '--event', `Событие ${id} наступило к сроку`, '--deadline', '2026-12-14', '--p', p, '--author', who.author ?? 'Агент А', '--judge', who.judge ?? 'Судья С', '--min-n', '8', ...extra]);
const resolve = (id: string, outcome: string, extra: string[] = ['--n', '10'], judge = 'Судья С') => run(['resolve', reg, '--id', id, '--outcome', outcome, '--basis', 'журнал за окно', '--judge', judge, ...extra], Date.parse('2026-12-15T09:00:00Z'));

describe('Python-совместимая сериализация', () => {
  it('float repr как у CPython (значения из python -c repr(x))', () => {
    const table: Array<[number, string]> = [
      [0.1, '0.1'], [1e-5, '1e-05'], [0.0001, '0.0001'], [1e16, '1e+16'], [999999999999999.9, '999999999999999.9'],
      [123456789012345.6, '123456789012345.6'], [1.5e-7, '1.5e-07'], [5e-324, '5e-324'], [1.7976931348623157e308, '1.7976931348623157e+308'],
      [1 / 3, '0.3333333333333333'], [2.5, '2.5'], [100, '100.0'], [1e22, '1e+22'], [-0, '-0.0'], [-1.25e-10, '-1.25e-10'], [0.85, '0.85'],
    ];
    for (const [x, py] of table) expect(pyFloatRepr(x)).toBe(py);
  });

  it('json.dumps(ensure_ascii=False, sort_keys=True) и sha256 — байт в байт со строкой, посчитанной Python', () => {
    // python: json.dumps(rec, ensure_ascii=False, sort_keys=True) for a record with Cyrillic, escapes, U+2028, an astral
    // character, int/float literals (1.0, 1e-05, 1e+16, -0.0, a 20-digit int) and keys that sort differently by UTF-16
    const PY = '{"Zk": 3, "ak": 0.1, "big": 1e+16, "bigint": 12345678901234567890, "fixed": 123456789012345.6, "kind": "judgment", '
      + '"neg0": -0.0, "nested": {"a": {}, "b": [1, 2.5, null, true, false], "c": []}, "one": 1.0, "p": 0.85, '
      + '"prev_hash": "0000000000000000000000000000000000000000000000000000000000000000", "seq": 3, '
      + '"text": "Доля «бот» < 80%\\n\\t\\"кавычки\\" \\\\ \\u0001 ' + LS + ' \u{1F600} é", "tiny": 1e-05, "k": 1, "\u{1F600}k": 2}';
    const PY_SHA = 'e1071217ca1ea3e61105deb602587b062d89295e12a44e26f81bec5cf8ae79fe';
    expect(pyDumps(pyParse(PY))).toBe(PY);
    expect(sha(Buffer.from(pyDumps(pyParse(PY)), 'utf-8'))).toBe(PY_SHA);
    // a plain JS object (as `ops judge add` builds it) dumps the same way: key order of insertion does not matter
    const js = { text: 'é', p: 0.85, seq: 3, tiny: 1e-5, '\u{1F600}k': 2, 'k': 1, Zk: 3, nested: { c: [], b: [1, 2.5, null, true, false], a: {} } };
    expect(pyDumps(js)).toBe('{"Zk": 3, "nested": {"a": {}, "b": [1, 2.5, null, true, false], "c": []}, "p": 0.85, "seq": 3, "text": "é", "tiny": 1e-05, "k": 1, "\u{1F600}k": 2}');
  });

  it('реестр, записанный Python-скриптом (CRLF), сходится; дозапись сохраняет CRLF, старые байты и цепочку', async () => {
    const lf = readFileSync(FIXTURE, 'utf-8').replace(/\r\n/g, '\n');
    const crlf = lf.replace(/\n/g, '\r\n');
    writeFileSync(reg, crlf, 'utf-8');
    const v = await run(['verify', reg]);
    expect(v.code).toBe(0);
    expect(v.doc.result).toMatchObject({ ok: true, records: 3, head: { seq: 3, hash: FIXTURE_HEAD }, file_sha256: sha(Buffer.from(crlf, 'utf-8')) });
    const a = await add('S-J1', '0.7');
    expect(a.code).toBe(0);
    const after = readFileSync(reg, 'utf-8');
    expect(after.startsWith(crlf)).toBe(true);
    expect(after.endsWith('\r\n')).toBe(true);
    expect(after.slice(crlf.length).split('\r\n').filter((l) => l !== '')).toHaveLength(1);
    const rec = a.doc.result!['record'] as Record<string, unknown>;
    expect(rec).toMatchObject({ seq: 4, prev_hash: FIXTURE_HEAD, kind: 'judgment', failure: 'negation', p: 0.7, min_n: 8 });
    expect(verifyJudgeChain(after)).toMatchObject({ ok: true, count: 4 });
  });
});

describe('ops judge: цепочка, отказы, исходы', () => {
  it('add → add → resolve: seq 1..3, первая prev_hash — 64 нуля, каждая запись цепляется к предыдущей, файл только растёт', async () => {
    expect((await add('J1', '0.8')).code).toBe(0);
    const t1 = readFileSync(reg, 'utf-8');
    expect((await add('J2', '0.3', ['--opponent', 'taskmap=0.1'])).code).toBe(0);
    const t2 = readFileSync(reg, 'utf-8');
    expect(t2.startsWith(t1)).toBe(true);
    const r = await resolve('J1', 'yes');
    expect(r.code).toBe(0);
    const t3 = readFileSync(reg, 'utf-8');
    expect(t3.startsWith(t2)).toBe(true);
    const recs = t3.split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(recs.map((x) => x['seq'])).toEqual([1, 2, 3]);
    expect(recs[0]!['prev_hash']).toBe(GENESIS_HASH);
    expect(recs[1]!['prev_hash']).toBe(recs[0]!['hash']);
    expect(recs[2]).toMatchObject({ kind: 'resolution', ref: 'J1', outcome: 'yes', n: 10, prev_hash: recs[1]!['hash'] });
    expect(String(recs[0]!['registered_at'])).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
    // every line is in the Python canonical form: re-dumping it gives the same text
    for (const l of t3.split('\n').filter((x) => x !== '')) expect(pyDumps(pyParse(l))).toBe(l);
    const v = await run(['verify', reg]);
    expect(v.doc.result).toMatchObject({ ok: true, records: 3, head: { seq: 3, hash: recs[2]!['hash'] } });
  });

  it('подмена одного байта → verify красный (exit 1), add на битый файл — отказ, файл не тронут', async () => {
    await add('J1', '0.8'); await add('J2', '0.3');
    const good = readFileSync(reg, 'utf-8');
    const bad = good.replace('Прогноз J1', 'Прогноз J7');
    expect(bad).not.toBe(good);
    writeFileSync(reg, bad, 'utf-8');
    const v = await run(['verify', reg]);
    expect(v.code).toBe(1);
    expect(v.doc.status).toBe('invalid');
    expect(v.doc.errors[0]!.code).toBe('E_JUDGE_CHAIN');
    expect(v.doc.result).toMatchObject({ ok: false, line: 1, seq: 1 });
    expect((await add('J3', '0.5')).doc.errors[0]!.code).toBe('E_JUDGE_CHAIN');
    expect(readFileSync(reg, 'utf-8')).toBe(bad);
    // a line removed from the middle — caught by seq/prev_hash
    const ls = good.split('\n');
    writeFileSync(reg, [ls[1], ''].join('\n'), 'utf-8');
    expect((await run(['verify', reg])).doc.result).toMatchObject({ ok: false, line: 1 });
  });

  it('судья = автор → отказ при add и при resolve (регистр и ё не спасают), файл байт в байт', async () => {
    const a = await add('J1', '0.8', [], { author: 'Агент Ёж', judge: '  агент еж ' });
    expect(a.code).toBe(1);
    expect(a.doc.status).toBe('refused');
    expect(a.doc.errors[0]!.code).toBe('E_JUDGE_IS_AUTHOR');
    expect(existsSync(reg)).toBe(false);
    await add('J1', '0.8');
    const before = readFileSync(reg);
    const r = await resolve('J1', 'yes', ['--n', '10'], 'агент а');
    expect(r.doc.errors[0]!.code).toBe('E_JUDGE_IS_AUTHOR');
    expect(readFileSync(reg).equals(before)).toBe(true);
  });

  it('ничья зона запрещена, недобор наблюдений — только undecidable, второй исход и повтор id — отказ', async () => {
    const dz = await run(['add', reg, '--id', 'J1', '--fail', '< 5%']);
    expect(dz.doc.errors[0]!.code).toBe('E_JUDGE_DEAD_ZONE');
    await add('J1', '0.8');
    expect((await add('J1', '0.6')).doc.errors[0]!.code).toBe('E_JUDGE_DUPLICATE');
    const few = await resolve('J1', 'no', ['--n', '5']);
    expect(few.doc.errors[0]!.code).toBe('E_JUDGE_N');
    expect((await resolve('J1', 'no', [])).doc.errors[0]!.code).toBe('E_JUDGE_N');
    expect((await resolve('J1', 'undecidable', ['--n', '5'])).code).toBe(0);
    expect((await resolve('J1', 'yes')).doc.errors[0]!.code).toBe('E_JUDGE_RESOLVED');
    expect((await resolve('J9', 'yes')).doc.errors[0]!.code).toBe('E_JUDGE_UNKNOWN');
  });

  it('score: Брайер на известных числах, оппонент на тех же событиях, предупреждение о малой выборке', async () => {
    await add('J1', '0.8', ['--opponent', 'taskmap=0.1']);
    await add('J2', '0.3', ['--opponent', 'taskmap=0.5', '--opponent', 'owner:Владелец=0.4']);
    await add('J3', '0.6', ['--opponent', 'taskmap=0.9']);
    await add('J4', '0.5');
    await resolve('J1', 'yes'); await resolve('J2', 'no'); await resolve('J3', 'undecidable', ['--n', '2']);
    const s = await run(['score', reg, '--today', '2026-12-20']);
    expect(s.code).toBe(0);
    // author: ((0.8-1)^2 + (0.3-0)^2)/2 = (0.04+0.09)/2 = 0.065
    // taskmap on J1,J2: ((0.1-1)^2 + 0.5^2)/2 = (0.81+0.25)/2 = 0.53; owner:Владелец on J2 only: 0.16 vs the author's 0.09
    expect(s.doc.result).toMatchObject({
      judgments: 4, decided: 2, undecidable: 1, unresolved: 1, overdue: ['J4'],
      authors: [{ author: 'Агент А', n: 2, brier: 0.065 }],
      opponents: [{ opponent: 'taskmap', n: 2, brier: 0.53, authorBrier: 0.065, delta: 0.465 }, { opponent: 'owner:Владелец', n: 1, brier: 0.16, authorBrier: 0.09, delta: 0.07 }],
    });
    expect(s.doc.warnings.map((w) => w.code)).toEqual(['W_JUDGE_SMALL_SAMPLE', 'W_JUDGE_OVERDUE']);
    expect(brier([{ p: 1, o: 1 }, { p: 0, o: 0 }])).toBe(0);
    expect(brier([])).toBeNull();
    expect(judgeScore([], '2026-12-20')).toMatchObject({ judgments: 0, decided: 0, authors: [], opponents: [] });
  });

  it('score: один автор в разных написаниях (регистр, ё/е, пробелы, невидимые символы) — одна выборка, показано первое написание', async () => {
    const ZW = String.fromCharCode(0x200b);
    await add('J1', '0.9', [], { author: 'Дима Ёлкин' });
    await add('J2', '0.1', [], { author: 'дима  елкин' });
    await add('J3', '0.8', [], { author: `Дима${ZW} Ёлкин` });
    await resolve('J1', 'yes'); await resolve('J2', 'no'); await resolve('J3', 'yes');
    const s = await run(['score', reg, '--today', '2026-12-20']);
    // (0.01 + 0.01 + 0.04) / 3 = 0.02
    expect(s.doc.result!['authors']).toEqual([{ author: 'Дима Ёлкин', n: 3, brier: 0.02 }]);
  });

  it('судья = автор: невидимый символ в имени не делает другого судью', async () => {
    const ZW = String.fromCharCode(0x200b);
    const a = await add('J1', '0.8', [], { author: 'Дима', judge: `Ди${ZW}ма` });
    expect(a.doc.errors[0]!.code).toBe('E_JUDGE_IS_AUTHOR');
    expect(existsSync(reg)).toBe(false);
  });

  it('anchor: head и sha256 файла, ничего не меняет; --lang en — английский текст, тот же JSON', async () => {
    await add('J1', '0.8');
    const bytes = readFileSync(reg);
    const a = await run(['anchor', reg]);
    const head = (a.doc.result!['head'] as { hash: string }).hash;
    expect(a.doc.result).toMatchObject({ file_sha256: sha(bytes), head: { seq: 1 } });
    expect(String(a.doc.result!['anchor'])).toContain(`head=${head}`);
    expect(readFileSync(reg).equals(bytes)).toBe(true);
    const out: string[] = []; const log: string[] = [];
    expect(await opsMain(['judge', 'verify', reg, '--lang', 'en'], (s) => log.push(s), (s) => out.push(s))).toBe(0);
    expect(log.join('\n')).toContain('chain intact, 1 records');
    expect((JSON.parse(out.join('')) as Doc).result).toMatchObject({ ok: true, records: 1, head: { hash: head } });
  });

  it('конверты всех подкоманд (ok, отказ, ошибка аргументов) проходят contract/output.schema.json', async () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
    const check = ajv.compile(JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contract/output.schema.json', import.meta.url)), 'utf8')) as object);
    const docs = [
      (await add('J1', '0.8', ['--opponent', 'premortem=0.6'])).doc, (await add('J1', '0.8')).doc, (await resolve('J1', 'yes')).doc,
      (await run(['verify', reg])).doc, (await run(['score', reg])).doc, (await run(['anchor', reg])).doc, (await run(['oops'])).doc,
    ];
    for (const d of docs) expect(check(d), JSON.stringify(check.errors)).toBe(true);
  });

  it('аргументы: срок в прошлом — отказ, неверная вероятность и подкоманда — exit 2', async () => {
    expect((await add('J1', '1.5')).code).toBe(2);
    expect((await run(['oops', reg])).code).toBe(2);
    const late = await run(['add', reg, '--id', 'J1', '--text', 't', '--event', 'e', '--deadline', '2026-11-01', '--p', '0.5', '--author', 'a', '--judge', 'b', '--min-n', '1']);
    expect(late.doc.errors[0]!.code).toBe('E_JUDGE_RETRO');
  });
});

describe('ops judge: поля окна, оппонент позже, кейсы, доступ судьи, справка (01.12)', () => {
  const D = (d: string): number => Date.parse(`${d}T09:00:00Z`);
  const addW = (id: string, p: string, extra: string[] = [], now = NOW) => run(['add', reg, '--id', id, '--text', `Прогноз ${id}`, '--event', `Событие ${id}`, '--deadline', '2026-12-14', '--p', p, '--author', 'Агент А', '--judge', 'Судья С', '--min-n', '8', ...extra], now);
  const oppose = (argv: string[], now = NOW) => run(['oppose', reg, ...argv], now);

  it('add: окно, способ измерения, правило недобора, кейс, доступ судьи — обычные ключи в Python-форме; seq в result', async () => {
    const a = await addW('J1', '0.7', ['--window-start', '2026-12-05', '--measure', 'доля смен в боте, журнал бота', '--undecided-rule', 'меньше 8 смен — undecidable', '--case', 'alpha', '--judge-access', 'no']);
    expect(a.code).toBe(0);
    expect(a.doc.result).toMatchObject({ seq: 1 });
    expect(a.doc.result!['record']).toMatchObject({ window_start: '2026-12-05', measure: 'доля смен в боте, журнал бота', undecided_rule: 'меньше 8 смен — undecidable', case: 'alpha', judge_access: 'no' });
    const line = readFileSync(reg, 'utf-8').split('\n')[0]!;
    expect(pyDumps(pyParse(line))).toBe(line);
    expect(line).toContain('"case": "alpha", "deadline"');
    expect((await run(['verify', reg])).doc.result).toMatchObject({ ok: true, records: 1 });
    // without the new flags the record has none of the new keys (old shape unchanged)
    const b = await addW('J2', '0.4');
    expect(Object.keys(b.doc.result!['record'] as object).sort()).toEqual(['author', 'deadline', 'event', 'failure', 'hash', 'id', 'judge', 'kind', 'min_n', 'p', 'prev_hash', 'registered_at', 'seq', 'text']);
    expect(b.log.join('\n')).toContain('seq 2');
    // argument errors
    expect((await addW('J3', '0.5', ['--window-start', '2026-12-20'])).doc.errors[0]!.code).toBe('E_ARGS');
    expect((await addW('J3', '0.5', ['--window-start', '2026-02-30'])).doc.errors[0]!.code).toBe('E_ARGS');
    expect((await addW('J3', '0.5', ['--judge-access', 'maybe'])).code).toBe(2);
  });

  it('resolve до начала окна и до срока — W_JUDGE_EARLY (одним кодом), после срока — без предупреждения', async () => {
    await addW('J1', '0.7', ['--window-start', '2026-12-05']);
    await addW('J2', '0.7', ['--window-start', '2026-12-05']);
    await addW('J3', '0.7', ['--window-start', '2026-12-05']);
    const r1 = await run(['resolve', reg, '--id', 'J1', '--outcome', 'undecidable', '--basis', 'x', '--judge', 'Судья С'], D('2026-12-03'));
    expect(r1.doc.warnings.map((w) => w.code)).toEqual(['W_JUDGE_EARLY']);
    expect(r1.doc.warnings[0]!.text).toContain('2026-12-05');
    const r2 = await run(['resolve', reg, '--id', 'J2', '--outcome', 'undecidable', '--basis', 'x', '--judge', 'Судья С'], D('2026-12-10'));
    expect(r2.doc.warnings.map((w) => w.code)).toEqual(['W_JUDGE_EARLY']);
    expect(r2.doc.warnings[0]!.text).toContain('2026-12-14');
    const r3 = await run(['resolve', reg, '--id', 'J3', '--outcome', 'undecidable', '--basis', 'x', '--judge', 'Судья С'], D('2026-12-15'));
    expect(r3.doc.warnings).toEqual([]);
  });

  it('oppose: отдельная запись opponent_forecast; только до окна/срока и до исхода; score — на общих событиях', async () => {
    await addW('J1', '0.8', ['--window-start', '2026-12-05']);
    await addW('J2', '0.3');
    await addW('J3', '0.6');
    const before = readFileSync(reg, 'utf-8');
    const o1 = await oppose(['--id', 'J1', '--opponent', 'Борис', '--p', '0.6', '--note', 'по карте задач']);
    expect(o1.code).toBe(0);
    expect(o1.doc.result!['record']).toMatchObject({ kind: 'opponent_forecast', ref: 'J1', opponent: 'Борис', p: 0.6, note: 'по карте задач', seq: 4 });
    expect(readFileSync(reg, 'utf-8').startsWith(before)).toBe(true);
    // the id may also be the second positional argument
    expect((await oppose(['J3', '--opponent', 'Борис', '--p', '0.9'], D('2026-12-10'))).code).toBe(0);
    // after the window opened (J1) / on the deadline day (J2) — refused, file unchanged
    const snap = readFileSync(reg);
    const late1 = await oppose(['--id', 'J1', '--opponent', 'Вера', '--p', '0.5'], D('2026-12-05'));
    expect(late1.doc.status).toBe('refused');
    expect(late1.doc.errors[0]!.code).toBe('E_JUDGE_OPPOSE_LATE');
    expect((await oppose(['--id', 'J2', '--opponent', 'Вера', '--p', '0.5'], D('2026-12-14'))).doc.errors[0]!.code).toBe('E_JUDGE_OPPOSE_LATE');
    expect((await oppose(['--id', 'J9', '--opponent', 'Вера', '--p', '0.5'])).doc.errors[0]!.code).toBe('E_JUDGE_UNKNOWN');
    expect((await oppose(['--id', 'J2', '--opponent', 'агент а', '--p', '0.5'])).doc.errors[0]!.code).toBe('E_JUDGE_OPPONENT_IS_AUTHOR');
    expect((await oppose(['--id', 'J1', '--opponent', ' борис ', '--p', '0.5'])).doc.errors[0]!.code).toBe('E_JUDGE_OPPONENT_DUPLICATE');
    expect((await oppose(['--id', 'J1', '--opponent', 'Вера', '--p', '1.5'])).code).toBe(2);
    expect(readFileSync(reg).equals(snap)).toBe(true);
    await resolve('J1', 'yes'); await resolve('J2', 'no'); await resolve('J3', 'yes');
    // after the outcome — refused even before the deadline clock
    expect((await oppose(['--id', 'J2', '--opponent', 'Вера', '--p', '0.5'])).doc.errors[0]!.code).toBe('E_JUDGE_RESOLVED');
    const s = await run(['score', reg, '--today', '2026-12-20']);
    // author on all three: (0.04 + 0.09 + 0.16) / 3 = 0.096667; Борис only on J1, J3: (0.16 + 0.01)/2 = 0.085 vs the author's (0.04 + 0.16)/2 = 0.1
    expect(s.doc.result).toMatchObject({ authors: [{ author: 'Агент А', n: 3, brier: 0.096667 }], opponents: [{ opponent: 'Борис', n: 2, brier: 0.085, authorBrier: 0.1, delta: -0.015 }] });
    expect(verifyJudgeChain(readFileSync(reg, 'utf-8'))).toMatchObject({ ok: true, kinds: { judgment: 3, opponent_forecast: 2, resolution: 3 } });
  });

  it('score --case и группировка по кейсам; старые записи без case — по префиксу id (--case-prefix)', async () => {
    await addW('A-1', '0.8', ['--case', 'alpha']);
    await addW('B-1', '0.2', ['--case', 'beta']);
    await addW('A-2', '0.6'); // an old record without case
    await resolve('A-1', 'yes'); await resolve('B-1', 'no'); await resolve('A-2', 'no');
    const all = await run(['score', reg, '--today', '2026-12-20', '--case-prefix', 'A-=alpha,B-=beta']);
    expect(all.code).toBe(0);
    expect(all.doc.result!['byCase']).toMatchObject([
      { case: 'alpha', judgments: 2, decided: 2, authors: [{ n: 2, brier: 0.2 }] },
      { case: 'beta', judgments: 1, decided: 1, authors: [{ n: 1, brier: 0.04 }] },
    ]);
    expect(all.doc.warnings.map((w) => w.code)).toContain('W_JUDGE_MIXED_CASES');
    const alpha = await run(['score', reg, '--today', '2026-12-20', '--case', 'alpha', '--case-prefix', 'A-=alpha']);
    expect(alpha.doc.result).toMatchObject({ case: 'alpha', judgments: 2, decided: 2, authors: [{ author: 'Агент А', n: 2, brier: 0.2 }] });
    expect(alpha.doc.warnings.map((w) => w.code)).not.toContain('W_JUDGE_MIXED_CASES');
    // without the prefix the old record has no case: --case alpha sees only A-1
    const alpha2 = await run(['score', reg, '--today', '2026-12-20', '--case', 'alpha']);
    expect(alpha2.doc.result).toMatchObject({ judgments: 1, authors: [{ n: 1, brier: 0.04 }] });
    // a registry without any case: no byCase field (old output)
    writeFileSync(reg, '');
    await addW('J1', '0.5');
    expect((await run(['score', reg])).doc.result!['byCase']).toBeUndefined();
  });

  it('--judge-access: score показывает, сколько открытых событий под риском «нельзя сказать»', async () => {
    await addW('J1', '0.5', ['--judge-access', 'no']);
    await addW('J2', '0.5', ['--judge-access', 'unknown']);
    await addW('J3', '0.5', ['--judge-access', 'yes']);
    await addW('J4', '0.5');
    await addW('J5', '0.5', ['--judge-access', 'no']);
    await resolve('J5', 'undecidable', []);
    const s = await run(['score', reg, '--today', '2026-12-10']);
    expect(s.doc.result!['judgeAccess']).toEqual({ yes: 1, no: 2, unknown: 1, notRecorded: 1, atRisk: ['J1', 'J2'] });
    expect(s.doc.warnings.map((w) => w.code)).toContain('W_JUDGE_ACCESS');
  });

  it('справка judge: ops judge --help и ops judge <sub> --help — своя, не общая; exit 0', async () => {
    for (const argv of [['judge', '--help'], ['judge', '-h'], ['judge', 'add', '--help'], ['judge', 'oppose', '--help'], ['judge', 'score', reg, '--help']]) {
      const out: string[] = [];
      expect(await opsMain(argv, () => {}, (s) => out.push(s)), argv.join(' ')).toBe(0);
      const t = out.join('');
      expect(t, argv.join(' ')).toContain('ops judge oppose');
      expect(t, argv.join(' ')).not.toContain('ops validate');
    }
  });

  it('--p 0 / --p 1 — предупреждение о крайней вероятности; --text-file — текст из файла (с %), вместе с --text — ошибка', async () => {
    const z = await addW('J0', '0');
    expect(z.code).toBe(0);
    expect(z.doc.warnings.map((w) => w.code)).toEqual(['W_JUDGE_EXTREME_P']);
    expect((await addW('J1', '1')).doc.warnings.map((w) => w.code)).toEqual(['W_JUDGE_EXTREME_P']);
    expect((await addW('J2', '0.5')).doc.warnings).toEqual([]);
    const tf = join(dir, 'text.txt');
    writeFileSync(tf, String.fromCharCode(0xfeff) + 'Доля «бот» < 80 %PATH% к 14.12\r\n', 'utf-8');
    const base = ['--event', 'e', '--deadline', '2026-12-14', '--p', '0.5', '--author', 'a', '--judge', 'b', '--min-n', '1'];
    const t = await run(['add', reg, '--id', 'T1', '--text-file', tf, ...base]);
    expect(t.code).toBe(0);
    expect((t.doc.result!['record'] as Record<string, unknown>)['text']).toBe('Доля «бот» < 80 %PATH% к 14.12');
    expect((await run(['add', reg, '--id', 'T2', '--text', 'x', '--text-file', tf, ...base])).code).toBe(2);
    const miss = await run(['add', reg, '--id', 'T3', '--text-file', join(dir, 'nope.txt'), ...base]);
    expect(miss.code).toBe(2);
    expect(miss.doc.errors[0]!.code).toBe('E_READ');
  });

  it('конверты oppose и score с кейсами проходят contract/output.schema.json', async () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
    const check = ajv.compile(JSON.parse(readFileSync(fileURLToPath(new URL('../../../../contract/output.schema.json', import.meta.url)), 'utf8')) as object);
    await addW('J1', '0.5', ['--case', 'alpha', '--judge-access', 'unknown']);
    const docs = [(await oppose(['--id', 'J1', '--opponent', 'Борис', '--p', '0.4'])).doc, (await oppose(['--id', 'J9', '--opponent', 'Борис', '--p', '0.4'])).doc, (await run(['score', reg, '--case', 'alpha'])).doc];
    for (const d of docs) expect(check(d), JSON.stringify(check.errors)).toBe(true);
  });
});
