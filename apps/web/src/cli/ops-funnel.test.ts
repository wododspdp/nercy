/**
 * `ops funnel` and `ops staff-dynamics` — shared envelope (contract/output.schema.json), input schemas
 * (contract/funnel.schema.json, contract/staff-dynamics.schema.json), examples equal live output bit for bit,
 * refusal on overload, argument and read errors, marks → assumptions.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsFunnel, opsStaffDynamics, parseModuleArgs } from './ops-funnel.js';
import { opsMain, toJson } from './ops-run.js';
import { validateFunnel } from '../logic/b2b-funnel.js';
import { validateStaff } from '../logic/staff-dynamics.js';

const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
// git on Windows checks samples out with CRLF (autocrlf) — compare by LF, as the command writes
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const outSchema = ajv.compile(JSON.parse(read('output.schema.json')) as object);
const funnelSchema = ajv.compile(JSON.parse(read('funnel.schema.json')) as object);
const staffSchema = ajv.compile(JSON.parse(read('staff-dynamics.schema.json')) as object);
const okOut = (doc: unknown): string | true => (outSchema(doc) ? true : ajv.errorsText(outSchema.errors));
const written = (d: unknown): unknown => JSON.parse(toJson(d));

const FUNNEL = read('examples/modules/funnel-agency.json');
const STAFF = read('examples/modules/staff-support.json');

async function cli(argv: string[]): Promise<{ code: number; out: string; log: string }> {
  let out = ''; let log = '';
  const code = await opsMain(argv, (s) => { log += s + '\n'; }, (s) => { out += s; });
  return { code, out, log };
}

describe('П7б: входные схемы и проверка смысла согласованы', () => {
  it('примеры входа проходят схему и проверку смысла', () => {
    expect(funnelSchema(JSON.parse(FUNNEL)), ajv.errorsText(funnelSchema.errors)).toBe(true);
    expect(validateFunnel(JSON.parse(FUNNEL)).ok).toBe(true);
    expect(staffSchema(JSON.parse(STAFF)), ajv.errorsText(staffSchema.errors)).toBe(true);
    expect(validateStaff(JSON.parse(STAFF)).ok).toBe(true);
  });
  it('нарушения формы отвергают и схема, и проверка', () => {
    const f = (m: (x: Record<string, any>) => void) => { const x = JSON.parse(FUNNEL) as Record<string, any>; m(x); return x; };
    for (const bad of [f((x) => { x['kind'] = 'x'; }), f((x) => { x['leads'].rate = 0; }), f((x) => { x['stages'] = []; }),
      f((x) => { x['stages'][0].conversion = 2; }), f((x) => { x['stages'][0].sellers = 0; }), f((x) => { x['stages'][0].id = '1a'; })]) {
      expect(funnelSchema(bad)).toBe(false);
      expect(validateFunnel(bad).ok).toBe(false);
    }
    const s = (m: (x: Record<string, any>) => void) => { const x = JSON.parse(STAFF) as Record<string, any>; m(x); return x; };
    for (const bad of [s((x) => { x['positions'] = 0; }), s((x) => { x['attrition'].rate = -1; }), s((x) => { x['rampUp'].shape = 'exp'; }), s((x) => { delete x['rampUp']; })]) {
      expect(staffSchema(bad)).toBe(false);
      expect(validateStaff(bad).ok).toBe(false);
    }
  });
});

describe('П7б: ops funnel', () => {
  it('конверт ok проходит схему вывода; формула и движок согласны', () => {
    const d = opsFunnel(FUNNEL, 'funnel-agency.json', { seed: 1, R: 3 });
    expect(d.status).toBe('ok');
    expect(okOut(written(d))).toBe(true);
    const r = d.result!;
    expect(Math.abs(r.agreement!.wonRateGap)).toBeLessThan(0.05);
    expect(Math.abs(r.agreement!.cycleGap!)).toBeLessThan(0.08);
    expect(r.agreement!.littleGap).toBeLessThan(0.01);
    expect(d.meta).toMatchObject({ tool: 'ops funnel', file: 'funnel-agency.json', seed: 1, R: 3, warmup: 320, horizon: 6720 });
  });

  it('метки едут в вывод; числа без метки — допущения «условно» (метка объекта покрывает его числа)', () => {
    const r = opsFunnel(FUNNEL, 'f.json', { noSim: true });
    const paths = r.result!.assumptions.map((a) => a.path);
    expect(r.result!.marks).toEqual(JSON.parse(FUNNEL).marks);
    expect(paths).not.toContain('/leads/rate');
    expect(paths).not.toContain('/stages/0/conversion');
    expect(paths.some((p) => p.startsWith('/classes'))).toBe(false);
    expect(paths).toContain('/stages/1/conversion');
    expect(paths).toContain('/dealValue');
    expect(r.warnings.map((w) => w.code)).toEqual(['E_ASSUMED']);
    expect(r.warnings[0]!.text).toContain(String(paths.length));
    expect(r.result!.sim).toBeNull();
    expect(r.result!.agreement).toBeNull();
    expect(okOut(written(r))).toBe(true);
  });

  it('пример вывода в contract/examples/output — живой выход бит-в-бит', async () => {
    const live = await cli(['funnel', join(ROOT, 'examples/modules/funnel-agency.json'), '--R', '3', '--seed', '1']);
    expect(live.code).toBe(0);
    expect(live.out).toBe(read('examples/output/funnel-agency.json'));
  });

  it('перегруз — refused E_OVERLOAD с путём и подсказкой, не «ответ»', () => {
    const x = JSON.parse(FUNNEL); x.leads.rate = 10;
    const d = opsFunnel(JSON.stringify(x), 'over.json');
    expect(d.status).toBe('refused');
    expect(d.code).toBe(1);
    expect(d.errors).toEqual([expect.objectContaining({ code: 'E_OVERLOAD', path: '/stages/2/sellers', hint: 'продавцов этапа нужно не меньше 3' })]);
    expect(okOut(written(d))).toBe(true);
    const pool = JSON.parse(FUNNEL); pool.sellers = { count: 1 }; for (const s of pool.stages) delete s.sellers;
    const p = opsFunnel(JSON.stringify(pool), 'pool.json');
    expect(p.errors).toEqual([expect.objectContaining({ code: 'E_OVERLOAD', path: '/sellers/count', hint: 'продавцов нужно не меньше 2' })]);
  });

  it('граница: загрузка ровно 1 — уже отказ', () => {
    const one = { kind: 'ops-architect/funnel', leads: { rate: 1 }, stages: [{ id: 'A', work: { mean: 1 }, conversion: 0.5, sellers: 1 }] };
    expect(opsFunnel(JSON.stringify(one), 'one.json').status).toBe('refused');
    one.stages[0]!.work.mean = 0.999;
    expect(opsFunnel(JSON.stringify(one), 'one.json', { noSim: true }).status).toBe('ok');
  });

  it('сид по умолчанию — 1 (в meta), у обеих команд', () => {
    const d = opsFunnel(FUNNEL, 'f.json', { R: 1, horizon: 400 });
    expect(d.meta['seed']).toBe(1);
    expect(JSON.stringify(d.result)).toBe(JSON.stringify(opsFunnel(FUNNEL, 'f.json', { R: 1, horizon: 400, seed: 1 }).result));
    expect(opsStaffDynamics(STAFF, 's.json', { runs: 2 }).meta['seed']).toBe(1);
  });

  it('без точной формулы ожидания — предупреждение E_NO_FORMULA', () => {
    const x = JSON.parse(FUNNEL); x.leads.cv = 0.5;
    expect(opsFunnel(JSON.stringify(x), 'f.json', { noSim: true }).warnings.map((w) => w.code)).toEqual(['E_ASSUMED', 'E_NO_FORMULA']);
  });

  it('невалидный вход и не-JSON — invalid с кодами', () => {
    const x = JSON.parse(FUNNEL); x.classes[0].share = 0.5;
    const d = opsFunnel(JSON.stringify(x), 'f.json');
    expect(d.status).toBe('invalid');
    expect(d.errors.map((e) => e.code)).toEqual(['E_FUNNEL_SHARES']);
    expect(okOut(written(d))).toBe(true);
    expect(opsFunnel('{', 'f.json').errors.map((e) => e.code)).toEqual(['E_JSON']);
  });

  it('прогрев ≥ горизонта — error E_ARGS', () => {
    const d = opsFunnel(FUNNEL, 'f.json', { warmup: 10, horizon: 5 });
    expect(d.status).toBe('error');
    expect(d.errors[0]!.code).toBe('E_ARGS');
  });
});

describe('П7б: ops staff-dynamics', () => {
  it('конверт ok проходит схему; стационар и траектория', () => {
    const d = opsStaffDynamics(STAFF, 'staff-support.json', { seed: 1 });
    expect(d.status).toBe('ok');
    expect(okOut(written(d))).toBe(true);
    expect(d.result!.path!.runs).toBe(400);
    expect(d.meta).toMatchObject({ tool: 'ops staff-dynamics', seed: 1, runs: 400 });
    expect(d.result!.assumptions.map((a) => a.path)).not.toContain('/hiring/mean');
    expect(d.result!.assumptions.map((a) => a.path)).toContain('/positions');
  });

  it('--runs перекрывает path.runs; без path — только стационар и E_NO_PATH', () => {
    expect(opsStaffDynamics(STAFF, 's.json', { runs: 3 }).result!.path!.runs).toBe(3);
    const x = JSON.parse(STAFF); delete x.path;
    const d = opsStaffDynamics(JSON.stringify(x), 's.json');
    expect(d.result!.path).toBeNull();
    expect(d.warnings.map((w) => w.code)).toContain('E_NO_PATH');
    expect(okOut(written(d))).toBe(true);
  });

  it('пример вывода — живой выход бит-в-бит; невалидный — invalid', async () => {
    const live = await cli(['staff-dynamics', join(ROOT, 'examples/modules/staff-support.json'), '--seed', '1']);
    expect(live.code).toBe(0);
    expect(live.out).toBe(read('examples/output/staff-dynamics-support.json'));
    const x = JSON.parse(STAFF); x.absence.sick = 0.95;
    expect(opsStaffDynamics(JSON.stringify(x), 's.json').errors.map((e) => e.code)).toEqual(['E_STAFF_ABSENCE']);
  });
});

describe('П7б: аргументы и файлы', () => {
  it('разбор: флаги, числа, ровно один файл', () => {
    expect(parseModuleArgs(['funnel', 'a.json', '--R', '4', '--seed', '0', '--no-sim'])).toEqual({ ok: true, args: { cmd: 'funnel', file: 'a.json', out: '-', R: 4, seed: 0, noSim: true } });
    expect(parseModuleArgs(['staff-dynamics', 'a.json', '--runs', '9', '--out', 'x.json'])).toEqual({ ok: true, args: { cmd: 'staff-dynamics', file: 'a.json', out: 'x.json', runs: 9 } });
    const err = (argv: string[]) => { const p = parseModuleArgs(argv); return p.ok ? null : p.error; };
    expect(err(['funnel'])).toMatch(/ровно один файл/);
    expect(err(['funnel', 'a', 'b'])).toMatch(/ровно один файл/);
    expect(err(['staff-dynamics', 'a', '--no-sim'])).toMatch(/неизвестный флаг/);
    expect(err(['staff-dynamics', 'a', '--R', '3'])).toMatch(/неизвестный флаг/);
    expect(err(['funnel', 'a', '--R', '0'])).toMatch(/--R/);
    expect(err(['funnel', 'a', '--R', '1.5'])).toMatch(/--R/);
    expect(err(['funnel', 'a', '--R', '201'])).toMatch(/200/);
    expect(err(['funnel', 'a', '--seed', '-1'])).toMatch(/--seed/);
    expect(err(['funnel', 'a', '--horizon', '0'])).toMatch(/--horizon/);
    expect(err(['funnel', 'a', '--warmup', '-1'])).toMatch(/--warmup/);
    expect(err(['funnel', 'a', '--warmup', '5', '--horizon', '5'])).toMatch(/меньше/);
    expect(err(['funnel', 'a', '--seed'])).toMatch(/нужно число/);
    expect(err(['funnel', 'a', '--out'])).toMatch(/--out/);
    expect(err(['staff-dynamics', 'a', '--runs', '10001'])).toMatch(/10 000/);
  });

  it('ошибка аргументов и нечитаемый файл — конверт error (код 2) в stdout', async () => {
    const a = await cli(['funnel', 'x.json', '--bogus']);
    expect(a.code).toBe(2);
    const d = JSON.parse(a.out);
    expect(d).toMatchObject({ status: 'error', code: 2, meta: { tool: 'ops funnel' } });
    expect(okOut(d)).toBe(true);
    const b = await cli(['staff-dynamics', join(ROOT, 'нет-такого.json')]);
    expect(b.code).toBe(2);
    expect(JSON.parse(b.out).errors[0].code).toBe('E_READ');
    expect(b.out).not.toContain(ROOT);
  });

  it('тот же сид — бит-в-бит; другой сид — другое', async () => {
    const f = join(ROOT, 'examples/modules/funnel-agency.json');
    const a = await cli(['funnel', f, '--R', '2', '--seed', '5', '--horizon', '2000']);
    const b = await cli(['funnel', f, '--R', '2', '--seed', '5', '--horizon', '2000']);
    const c = await cli(['funnel', f, '--R', '2', '--seed', '6', '--horizon', '2000']);
    expect(a.out).toBe(b.out);
    expect(c.out).not.toBe(a.out);
  });
});
