/**
 * `ops migrate` — 0.x → 1.0 package with a time unit, currency, marks from `.meta.json` and a departments draft.
 * Judges: the engine input (`toNetworkCfg`) after converting back is the same as for the source file (numbers do not
 * change); the package passes `ops validate`; refusals are in words, without silent overwriting.
 * The input is a designer file written by `exportSandbox` (the same producer as the private reference case builder).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMigrateApply, departmentsDraftOf, sensitiveMetaField, samePath } from './ops-migrate.js';
import { opsMain } from './ops-run.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, toNetworkCfg, type SandboxNet, type PeopleExport } from '../logic/sandbox.js';
import { unmigrate, MIGRATION_TIME_UNIT_ID, type ModelPackage } from '../contract/migrate.js';

const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const outSchema = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object);

/** a warehouse without a recorded time unit — like the private reference case v4 files */
function warehouse(): SandboxNet {
  const n = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-warehouse')!.make();
  delete n.costs;
  if (n.params !== undefined) delete n.params['costs.unitsPerWeek'];
  return n;
}
const PEOPLE: PeopleExport = { PICK: { family: 'склад' }, PACK: { family: 'упаковка' } };
const FIX = { packageId: 'wh', createdAt: '2026-11-24T00:00:00.000Z' };

describe('ops migrate: единица и валюта — подписи; числа движка те же', () => {
  it('--time-unit hour --currency ₾: costs записаны, допущения «час» нет, вход движка бит-в-бит', () => {
    const net = warehouse();
    const r = opsMigrateApply(exportSandbox(net, {}, PEOPLE), 'wh.json', { timeUnit: 'hour', currency: '₾', ...FIX });
    expect(r.doc.status, JSON.stringify(r.doc.errors)).toBe('ok');
    expect(outSchema(r.doc), ajv.errorsText(outSchema.errors)).toBe(true);
    const pkg = JSON.parse(r.pkgText!) as ModelPackage;
    expect(pkg.model.timeUnit).toBe('hour');
    expect(pkg.model['costs']).toEqual({ unitsPerWeek: 168, currency: '₾' });
    expect(pkg.assumptions.map((x) => x.id)).not.toContain(MIGRATION_TIME_UNIT_ID);
    expect(r.doc.result).toMatchObject({ timeUnit: 'hour', timeUnitSource: 'flag', currency: '₾' });
    expect(r.doc.result!.changes.join(' ')).toMatch(/час.*168.*₾/);
    // the engine input is the same as for the source file
    expect(toNetworkCfg(unmigrate(pkg).net)).toEqual(toNetworkCfg(net));
  });

  it('без флагов: «час» — допущение и предупреждение; единица из файла — источник «file», без предупреждения', () => {
    const r = opsMigrateApply(exportSandbox(warehouse()), 'wh.json', FIX);
    expect(r.doc.result).toMatchObject({ timeUnit: 'hour', timeUnitSource: 'assumed', currency: null });
    expect(r.doc.warnings.map((w) => w.code)).toContain('E_TIME_UNIT');
    expect((JSON.parse(r.pkgText!) as ModelPackage).assumptions.map((x) => x.id)).toContain(MIGRATION_TIME_UNIT_ID);
    const days = { ...warehouse(), costs: { unitsPerWeek: 7 } };
    const d = opsMigrateApply(exportSandbox(days), 'wh.json', FIX);
    expect(d.doc.result).toMatchObject({ timeUnit: 'day', timeUnitSource: 'file' });
    expect(d.doc.warnings.map((w) => w.code)).not.toContain('E_TIME_UNIT');
    // the same flag as in the file — neither a refusal nor a "change"
    const same = opsMigrateApply(exportSandbox(days), 'wh.json', { timeUnit: 'day', ...FIX });
    expect(same.doc.result).toMatchObject({ timeUnit: 'day', timeUnitSource: 'file' });
    expect(same.doc.result!.changes).toEqual(['только перевод формата: подписи, единица и метки — как в файле']);
  });

  it('другая единица или валюта уже записаны — отказ словами (молча не переписываем); пакет на входе — отказ', () => {
    const days = { ...warehouse(), costs: { unitsPerWeek: 7, currency: '$' } };
    const u = opsMigrateApply(exportSandbox(days), 'wh.json', { timeUnit: 'hour', ...FIX });
    expect(u.doc).toMatchObject({ status: 'invalid', code: 1 });
    expect(u.doc.errors[0]).toMatchObject({ code: 'E_MIGRATE', path: '/net/costs/unitsPerWeek' });
    expect(u.doc.errors[0]!.text).toMatch(/unitsPerWeek = 7 \(день\)/);
    const c = opsMigrateApply(exportSandbox(days), 'wh.json', { currency: '₾', ...FIX });
    expect(c.doc.errors[0]).toMatchObject({ code: 'E_MIGRATE', path: '/net/costs/currency' });
    const sameCur = opsMigrateApply(exportSandbox(days), 'wh.json', { currency: '$', ...FIX });
    expect(sameCur.doc.status).toBe('ok');
    const pkgText = opsMigrateApply(exportSandbox(warehouse()), 'wh.json', FIX).pkgText!;
    expect(opsMigrateApply(pkgText, 'p.json', FIX).doc.errors[0]).toMatchObject({ code: 'E_MIGRATE', path: '/kind' });
    expect(opsMigrateApply('{ битый', 'x.json', FIX).doc.errors[0]!.code).toBe('L000_SHAPE');
  });
});

describe('ops migrate: .meta.json рядом', () => {
  const META = JSON.stringify({
    city: 'city-a', season: 'peak', postH: 72, seniorsOnly: false, flags: [], shares: { skipP: 0.19 }, calibrationTargets: null,
    params: {
      'PICK.serviceCv': { tag: 'interview', lo: 0.5, hi: 1.5, sources: [{ kind: 'interview', role: 'старший смены' }] },
      'PICK.serviceMean': { tag: 'measured' },
      'NOPE.serviceMean': { tag: 'measured' },
      'PACK.serviceCv': { tag: 'чушь' },
    },
  });
  it('метки — где у числа метки нет; своя метка файла сохраняется; чужой путь назван; простые поля — допущением', () => {
    const net = warehouse();
    delete net.params!['PICK.serviceCv']; // the spread has no mark — .meta.json will supply it
    delete net.params!['PACK.serviceCv']; // import will drop a malformed mark from .meta.json
    const own = net.params!['PICK.serviceMean'];
    const r = opsMigrateApply(exportSandbox(net), 'wh.json', { meta: { text: META, file: 'C:/x/wh.meta.json' }, ...FIX });
    expect(r.doc.status, JSON.stringify(r.doc.errors)).toBe('ok');
    const m = r.doc.result!.meta!;
    expect(m.file).toBe('wh.meta.json');
    expect(m.keptMarks).toEqual(['PICK.serviceMean']);
    expect(m.unknownMarks).toEqual(['NOPE.serviceMean', 'PACK.serviceCv']);
    expect(m.facts).toEqual(['city=city-a', 'season=peak', 'postH=72', 'seniorsOnly=false']);
    expect(m.notCarried).toEqual(['flags', 'shares']);
    const pkg = JSON.parse(r.pkgText!) as ModelPackage;
    const back = unmigrate(pkg).net;
    expect(m.adoptedMarks).toEqual(['PICK.serviceCv']);
    expect(back.params!['PICK.serviceCv']).toMatchObject({ tag: 'interview', lo: 0.5, hi: 1.5, sources: [{ kind: 'interview', role: 'старший смены' }] });
    expect(r.doc.result!.changes).toContain('метки из wh.meta.json: PICK.serviceCv');
    expect(back.params!['PICK.serviceMean']!.tag).toBe(own!.tag);
    expect(back.params!['NOPE.serviceMean']).toBeUndefined(); // a mark without a number did not get into the model
    expect(pkg.assumptions.find((x) => x.id === 'migration-meta-facts')!.text).toBe('Сведения построения (wh.meta.json): city=city-a; season=peak; postH=72; seniorsOnly=false');
    const codes = r.doc.warnings.filter((w) => w.code === 'E_META').map((w) => w.text);
    expect(codes.some((t) => /«PICK\.serviceMean» не перенесена — в файле у числа своя метка/.test(t))).toBe(true);
    expect(codes.some((t) => /«NOPE\.serviceMean» не перенесена — такого числа/.test(t))).toBe(true);
    expect(codes.some((t) => /вложенные сведения не перенесены .*: flags, shares/.test(t))).toBe(true);
    // engine numbers are not touched by marks either
    expect(toNetworkCfg(back)).toEqual(toNetworkCfg(net));
  });

  it('CLI: x.meta.json рядом подхватывается сам; --no-meta — нет; аргументы — конверт с кодом 2', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-migrate-'));
    try {
      const f = join(dir, 'wh.json');
      writeFileSync(f, exportSandbox(warehouse(), {}, PEOPLE));
      writeFileSync(join(dir, 'wh.meta.json'), META);
      const run = async (argv: string[]) => { let out = ''; const logs: string[] = []; const code = await opsMain(argv, (l) => logs.push(l), (t) => { out += t; }); return { code, env: JSON.parse(out) as { status: string; result?: Record<string, unknown>; errors: Array<{ code: string }> }, log: logs.join('\n') }; };
      const a = await run(['migrate', f, '--out', join(dir, 'p.json'), '--time-unit', 'hour', '--currency', '₾', '--departments-draft']);
      expect(a.code, a.log).toBe(0);
      expect(outSchema(a.env), ajv.errorsText(outSchema.errors)).toBe(true);
      expect((a.env.result!['meta'] as { file: string }).file).toBe('wh.meta.json');
      expect(a.log).toMatch(/единица: час; валюта: ₾; сделано: .*черновик отделов/);
      const v = await run(['validate', join(dir, 'p.json')]);
      expect(v.code, v.log).toBe(0);
      const b = await run(['migrate', f, '--out', '-', '--no-meta']);
      expect(b.code).toBe(0);
      expect(b.env.result!['meta']).toBeNull();
      expect((b.env.result!['net'] as ModelPackage).kind).toBe('ops-architect/model-package');
      for (const bad of [['migrate', f], ['migrate', f, '--out', '-', '--time-unit', 'sec'], ['migrate', f, '--out', '-', '--meta', 'x', '--no-meta'], ['migrate', f, '--out', '-', '--bogus', '1'], ['migrate', f, '--out', '-', '--currency', 'ABCDEFGHIJ'], ['migrate', f, '--out', '-', '--currency', ' ']]) {
        const e = await run(bad);
        expect(e.code, bad.join(' ')).toBe(2);
        expect(e.env.errors[0]!.code).toBe('E_ARGS');
        expect(outSchema(e.env), ajv.errorsText(outSchema.errors)).toBe(true);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('ops migrate: черновик отделов по семьям шагов', () => {
  it('отдел на семью; человек — в семье, где у него больше навыков (равенство — первая семья); отделы — не физика', () => {
    const net = warehouse();
    net.resources!.find((r) => r.id === 'p4')!.skills = { PACK: 1 };
    const d = departmentsDraftOf(net, PEOPLE)!;
    expect(d.map((x) => [x.title, x.stations, x.people])).toEqual([['склад', ['PICK'], ['p1', 'p2', 'p3']], ['упаковка', ['PACK'], ['p4']]]);
    const r = opsMigrateApply(exportSandbox(net, {}, PEOPLE), 'wh.json', { departmentsDraft: true, ...FIX });
    const back = unmigrate(JSON.parse(r.pkgText!) as ModelPackage).net;
    expect(back.departments!.map((x) => x.title)).toEqual(['склад', 'упаковка']);
    expect(back.stations.map((s) => s.department)).toEqual([d[0]!.id, d[1]!.id]);
    expect(back.resources!.map((x) => x.department)).toEqual([d[0]!.id, d[0]!.id, d[0]!.id, d[1]!.id]);
    expect(toNetworkCfg(back)).toEqual(toNetworkCfg(net));
    // no families — a warning, no departments appear; departments already exist — left alone
    const none = opsMigrateApply(exportSandbox(net), 'wh.json', { departmentsDraft: true, ...FIX });
    expect(none.doc.warnings.find((w) => w.code === 'E_DEPARTMENTS')!.text).toMatch(/нет «семей»/);
    expect(none.doc.result!.departmentsDraft).toBeNull();
    const has = { ...net, departments: [{ id: 'x', title: 'Свой' }] };
    expect(departmentsDraftOf(has, PEOPLE)).toBeNull();
    const kept = opsMigrateApply(exportSandbox(has, {}, PEOPLE), 'wh.json', { departmentsDraft: true, ...FIX });
    expect(kept.doc.warnings.find((w) => w.code === 'E_DEPARTMENTS')!.text).toMatch(/уже есть/);
    expect(unmigrate(JSON.parse(kept.pkgText!) as ModelPackage).net.departments).toEqual([{ id: 'x', title: 'Свой' }]);
  });
});

describe('ревью: секреты и персональные данные из .meta.json в пакет не идут; --out не стирает вход', () => {
  // values are assembled from parts so that the repository secret scan does not take the test for a leak
  const JWT = 'ey' + 'JhbGciOiJIUzI1NiJ9.e30.x';
  const GH = 'gh' + 'p_' + 'a'.repeat(30);
  const LONG = 'A1b2C3d4E5f6G7h8I9j0K1l2M3';
  const META = JSON.stringify({
    city: 'city-a', hotelCount: 3, planning: 'peak', postH: 72,
    author: 'Анна Петрова', apiToken: 'abc', ownerEmail: 'x', db_password: 'p', apitoken: 'q',
    note: 'пишите на anna@example.com', dispatch: '+995 555 12 34 56', build: JWT, ci: GH, sig: LONG, bank: 'GE29NB0000000101904917',
  });
  const VALUES = ['Анна Петрова', 'anna@example.com', '+995 555 12 34 56', JWT, GH, LONG, 'GE29NB0000000101904917'];

  it('поля с именем или значением секрета/PII пропущены и названы (без значений); безобидные — перенесены', () => {
    const r = opsMigrateApply(exportSandbox(warehouse()), 'wh.json', { meta: { text: META, file: 'wh.meta.json' }, ...FIX });
    expect(r.doc.status, JSON.stringify(r.doc.errors)).toBe('ok');
    const m = r.doc.result!.meta!;
    expect(m.facts).toEqual(['city=city-a', 'hotelCount=3', 'planning=peak', 'postH=72']);
    expect(m.skipped).toEqual([
      { field: 'author', why: 'имя поля' }, { field: 'apiToken', why: 'имя поля' }, { field: 'ownerEmail', why: 'имя поля' },
      { field: 'db_password', why: 'имя поля' }, { field: 'apitoken', why: 'имя поля' },
      { field: 'note', why: 'значение похоже на e-mail' }, { field: 'dispatch', why: 'значение похоже на телефон' },
      { field: 'build', why: 'значение похоже на JWT' }, { field: 'ci', why: 'значение похоже на ключ API' },
      { field: 'sig', why: 'значение похоже на ключ или токен' }, { field: 'bank', why: 'значение похоже на номер счёта (IBAN)' },
    ]);
    const w = r.doc.warnings.find((x) => /секрет или персональные/.test(x.text))!;
    expect(w.text).toMatch(/^wh\.meta\.json: не перенесены — .*: author \(имя поля\), apiToken .* bank \(значение похоже на номер счёта \(IBAN\)\)$/);
    const all = r.pkgText! + JSON.stringify(r.doc);
    for (const v of VALUES) expect(all.includes(v), v).toBe(false);
  });

  it('sensitiveMetaField: целыми словами (hotel ≠ tel, planning ≠ inn); не строка — только по имени', () => {
    for (const k of ['token', 'apiKey', 'client_secret', 'pass', 'auth', 'sessionCookie', 'userName', 'phone', 'tel', 'login', 'name', 'contact', 'address', 'iban', 'card', 'account', 'passport', 'inn', 'snils', 'myEmail', 'bearerX', 'credentials', 'ownerId', 'clientPhone', 'Author']) {
      expect(sensitiveMetaField(k, 1), k).toBe('имя поля');
    }
    for (const k of ['hotel', 'planning', 'monkeyCount', 'season', 'postH', 'shares', 'telemetryOff']) expect(sensitiveMetaField(k, 'ok'), k).toBeNull();
    expect(sensitiveMetaField('x', 12345678901)).toBeNull();
    expect(sensitiveMetaField('x', '  -----BEGIN RSA')).toBe('значение похоже на закрытый ключ');
    expect(sensitiveMetaField('x', 'AIza' + 'b'.repeat(10))).toBe('значение похоже на ключ API');
    expect(sensitiveMetaField('x', 'sk-' + 'b'.repeat(10))).toBe('значение похоже на ключ API');
    expect(sensitiveMetaField('x', 'task-12')).toBeNull(); // "sk-" inside a word is not a key
    expect(sensitiveMetaField('x', '2026-11-24')).toBeNull(); // a date is not a phone number (8 digits < 9)
    expect(sensitiveMetaField('x', '8 900 123 45 67')).toBe('значение похоже на телефон');
    expect(sensitiveMetaField('x', '  GE29NB0000000101904917  ')).toBe('значение похоже на номер счёта (IBAN)'); // with spaces around
    expect(sensitiveMetaField('x', '1234567890_1234567890_1234')).toBeNull(); // no letters — not a token
    expect(sensitiveMetaField('x', 'a'.repeat(30))).toBeNull(); // long without digits — not a token
    expect(sensitiveMetaField('x', '1'.repeat(30))).toBe('значение похоже на телефон'); // a long run of digits (card, account) is not transferred either
  });

  it('CLI: --out = вход (тем же путём, через «..», другим регистром на Windows) или = .meta.json — отказ E_ARGS, файл цел', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-migrate-out-'));
    try {
      const f = join(dir, 'wh.json');
      const src = exportSandbox(warehouse());
      writeFileSync(f, src);
      writeFileSync(join(dir, 'wh.meta.json'), META);
      const run = async (argv: string[]) => { let out = ''; const code = await opsMain(argv, () => {}, (t) => { out += t; }); return { code, env: JSON.parse(out) as { errors: Array<{ code: string; text: string }> } }; };
      for (const o of [f, join(dir, 'sub', '..', 'wh.json'), join(dir, 'wh.meta.json')]) {
        const e = await run(['migrate', f, '--out', o]);
        expect(e.code, o).toBe(2);
        expect(e.env.errors[0]).toMatchObject({ code: 'E_ARGS' });
        expect(e.env.errors[0]!.text).toMatch(/^--out совпадает с входом/);
      }
      // --no-meta: .meta.json is not an input — writing there is allowed
      expect((await run(['migrate', f, '--no-meta', '--out', join(dir, 'wh.meta.json')])).code).toBe(0);
      // --meta another file: that one is guarded
      writeFileSync(join(dir, 'm2.json'), META);
      expect((await run(['migrate', f, '--meta', join(dir, 'm2.json'), '--out', join(dir, 'm2.json')])).code).toBe(2);
      expect(readFileSync(f, 'utf8')).toBe(src);
      expect(samePath(f.toUpperCase(), f, 'win32')).toBe(true);
      // the file does not exist yet (realpath cannot help): case — only on Windows, ".." and relative paths — via resolve
      expect(samePath(join(dir, 'NEW.json'), join(dir, 'new.json'), 'win32')).toBe(true);
      expect(samePath(join(dir, 'NEW.json'), join(dir, 'new.json'), 'linux')).toBe(false);
      expect(samePath(`${dir}/x/../new.json`, join(dir, 'new.json'), 'linux')).toBe(true);
      expect(samePath('rel-new.json', join(process.cwd(), 'rel-new.json'), 'linux')).toBe(true);
      expect(samePath(join(dir, 'A.json'), join(dir, 'a.json'), 'linux')).toBe(false);
      expect(samePath(join(dir, 'x', '..', 'wh.json'), f, 'linux')).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
