/**
 * Leftover fixes — acceptance by a REAL `opsMain` call (the same entry as
 * `pnpm ops …`), as in `acceptance.test.ts`: the exit code + the envelope / file. The input — the clinic acceptance packages
 * (`contract/acceptance/clinic/steps/02-fixed.json`) and small networks.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { simulate } from '@ops/core';
import { opsMain, opsRunScene, toJson } from '../cli/ops-run.js';
import { modelLogCsv } from '../logic/backtest.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { PACKAGE_KIND, unmigrate, type ModelPackage } from './migrate.js';

const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const FIXED = join(ROOT, 'acceptance', 'clinic', 'steps', '02-fixed.json');
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const outSchema = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object);
const conforms = (doc: unknown): string | true => (outSchema(doc) ? true : ajv.errorsText(outSchema.errors));

interface Env { status: string; code: number; meta: { tool: string }; errors: Array<{ code: string; path: string; text: string; hint?: string }>; warnings: unknown[]; result?: Record<string, unknown> }

/** A CLI call: the exit code, stdout and the stderr lines. */
async function ops(argv: string[]): Promise<{ code: number; stdout: string; log: string }> {
  let stdout = '';
  const logs: string[] = [];
  const code = await opsMain(argv, (l) => logs.push(l), (t) => { stdout += t; });
  return { code, stdout, log: logs.join('\n') };
}

const fixed = (): ModelPackage => JSON.parse(readFileSync(FIXED, 'utf8')) as ModelPackage;
const levers = (p: ModelPackage): Array<{ id: string; cost: number; ops: unknown[] }> => p.model['levers'] as never;
const srcAppt = (p: ModelPackage): Record<string, unknown> => (p.model['source'] as { appointment: Record<string, unknown> }).appointment;

function withTmp<T>(f: (dir: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'ops-p1t-'));
  return f(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}
const put = (dir: string, name: string, x: unknown): string => {
  const f = join(dir, name);
  writeFileSync(f, typeof x === 'string' ? x : JSON.stringify(x, null, 2));
  return f;
};

describe('Б-23: ops variant на пакете 1.0 пишет пакет 1.0, на 0.x — 0.x; формат назван', () => {
  it('пакет → пакет: проходит validate, след у изменённого числа, формат в выводе и в конверте', () => withTmp(async (dir) => {
    const v = join(dir, 'v.json');
    const r = await ops(['variant', FIXED, '--levers', 'templates', '--out', v]);
    expect(r.code, r.log).toBe(0);
    expect(r.log).toMatch(/формат: пакет модели 1\.0\.0 \(ops-architect\/model-package\)/);
    const pkg = JSON.parse(readFileSync(v, 'utf8')) as ModelPackage;
    expect(pkg.kind).toBe(PACKAGE_KIND);
    expect(pkg.parameters['DOC.serviceMean']!.trail?.map((e) => [e.step, e.from, e.to])).toEqual([['variant', 0.4, 0.35]]);
    // untouched — bit for bit as in the input; the assumptions and the time unit are the input's
    expect(pkg.parameters['source.lambda']).toEqual(fixed().parameters['source.lambda']);
    expect(pkg.assumptions).toEqual(fixed().assumptions);
    expect(pkg.model.timeUnit).toBe(fixed().model.timeUnit);
    const val = await ops(['validate', v]);
    expect(val.code, val.stdout).toBe(0);
    expect((JSON.parse(val.stdout) as Env).status).toBe('ok');
    // the envelope (the only output kind): the artifact goes to a file, the envelope to stdout
    const e = await ops(['variant', FIXED, '--levers', 'templates', '--out', join(dir, 'v2.json')]);
    const env = JSON.parse(e.stdout) as Env;
    expect(e.code).toBe(0);
    expect(conforms(env)).toBe(true);
    expect(env.result).toMatchObject({ format: 'package', changed: ['DOC.serviceMean'], out: 'v2.json' });
    expect(readFileSync(join(dir, 'v2.json'), 'utf8')).toBe(readFileSync(v, 'utf8'));
  }));

  it('0.x → 0.x (как раньше), формат назван', () => withTmp(async (dir) => {
    const f = put(dir, 'n.json', JSON.stringify(unmigrate(fixed())));
    const r = await ops(['variant', f, '--levers', 'templates', '--out', join(dir, 'v.json')]);
    expect(r.code, r.log).toBe(0);
    expect((JSON.parse(readFileSync(join(dir, 'v.json'), 'utf8')) as { kind: string }).kind).toBe('ops-architect/sandbox-net');
    expect((JSON.parse(r.stdout) as Env).result!['format']).toBe('sandbox-net-0.x');
    expect(r.log).toMatch(/формат: файл конструктора 0\.x/);
  }));
});

describe('Б-24: битый рычаг ловит ops validate', () => {
  it('{set, to} вместо {set, value} — форма (L000) по пути рычага', () => withTmp(async (dir) => {
    const p = fixed();
    levers(p)[0]!.ops = [{ set: 'DOC.serviceMean', to: 0.35 }];
    const r = await ops(['validate', put(dir, 'p.json', p)]);
    const env = JSON.parse(r.stdout) as Env;
    expect(r.code).toBe(1);
    expect(env.status).toBe('invalid');
    expect(env.errors.some((x) => x.code === 'L000_SHAPE' && x.path.startsWith('/model/levers/0/ops/0'))).toBe(true);
  }));

  it('путь, которого нет в ЭТОЙ сети, — L022 с подсказкой и путями этой сети; найм без образца — L022', () => withTmp(async (dir) => {
    const p = fixed();
    levers(p).push({ id: 'ghost', cost: 1, ops: [{ set: 'S1.serviceMean', value: 1 }] });
    levers(p).push({ id: 'hire', cost: 1, ops: [{ hire: { id: 'n1', like: 'nobody' } }] });
    const r = await ops(['validate', put(dir, 'p.json', p)]);
    const env = JSON.parse(r.stdout) as Env;
    expect(r.code).toBe(1);
    const l22 = env.errors.filter((x) => x.code === 'L022_LEVER_BROKEN');
    expect(l22.map((x) => x.path)).toEqual(['/model/levers/1/ops/0', '/model/levers/2/ops/0']);
    expect(l22[0]!.text).toMatch(/в сети нет «S1\.serviceMean» \(пути этой сети: .*DOC\.serviceMean/);
    expect(l22[0]!.text).not.toMatch(/S1\.serviceCv/);
    expect(l22[1]!.text).toMatch(/образца «nobody»/);
    expect(l22[0]!.hint).toMatch(/рычаг/);
    // the same lever in variant — the same reason, the paths of this network
    const v = await ops(['variant', put(dir, 'p2.json', p), '--levers', 'ghost', '--out', join(dir, 'v.json')]);
    expect(v.code).toBe(1);
    expect((JSON.parse(v.stdout) as Env).errors[0]!.text).toMatch(/пути этой сети: .*DOC\.serviceMean/);
  }));

  it('Б2 (сквозная 24.11): часы рычага — [[21,24],[0,9]] без daily → L043 «только понедельник»; с daily — нет; variant печатает часы', () => withTmp(async (dir) => {
    // the private reference case shape: a 0.x constructor file, a line person with a weekly schedule, the levers "night" and "call the senior"
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1, route: 'S' },
      stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      resources: [
        { id: 'line1', skills: { S: 1 }, staffing: { period: 168, steps: [{ until: 9, servers: 0 }, { until: 21, servers: 1 }, { until: 168, servers: 0 }] } },
        { id: 'senior', skills: { S: 1 } },
      ],
      levers: [
        { id: 'night_line', cost: 300, ops: [{ hire: { id: 'night1', like: 'line1', hours: [[21, 24], [0, 9]] } }] },
        { id: 'night_daily', cost: 300, ops: [{ hire: { id: 'night1', like: 'line1', hours: [[21, 24], [0, 9]], daily: true } }] },
        { id: 'senior_oncall', cost: 60, ops: [{ resource: 'line1', hours: [[21, 24]], daily: true, mode: 'onCall', response: 0.5 }] },
      ],
    } as SandboxNet;
    const f = put(dir, 'n.json', exportSandbox(net));
    const val = await ops(['validate', f]);
    const env = JSON.parse(val.stdout) as Env;
    expect(val.code, val.log).toBe(0);
    const l43 = (env.warnings as Array<{ code: string; path: string; text: string }>).filter((w) => w.code === 'L043_LEVER_WEEK_HOURS');
    expect(l43.map((w) => w.path)).toEqual(['/model/levers/0/ops/0']);
    expect(l43[0]!.text).toMatch(/только понедельник/);
    expect(conforms(env)).toBe(true);
    const v = await ops(['variant', f, '--levers', 'night_daily,senior_oncall', '--out', join(dir, 'v.json')]);
    expect(v.code, v.log).toBe(0);
    expect(v.log).toMatch(/изменены часы: line1: на месте 12 ч\/нед → на месте 12 ч\/нед, по вызову 21 ч\/нед; night1: новый, на месте 84 ч\/нед/);
    const venv = JSON.parse(v.stdout) as Env;
    expect(venv.result!['changedHours']).toEqual(['line1: на месте 12 ч/нед → на месте 12 ч/нед, по вызову 21 ч/нед', 'night1: новый, на месте 84 ч/нед']);
    expect(conforms(venv)).toBe(true);
    // a lever without daily keeps the earlier meaning: 12 hours on Monday only, and the output shows it
    const w = await ops(['variant', f, '--levers', 'night_line', '--out', join(dir, 'w.json')]);
    expect(w.log).toMatch(/изменены часы: night1: новый, на месте 12 ч\/нед/);
  }));

  it('файл 0.x: рычаг, отброшенный импортом (цена < 0), — L022, а не молчание', () => withTmp(async (dir) => {
    const exp = unmigrate(fixed()) as unknown as { net: { levers: Array<{ cost: number }> } };
    exp.net.levers[0]!.cost = -5;
    const r = await ops(['validate', put(dir, 'n.json', exp)]);
    const env = JSON.parse(r.stdout) as Env;
    expect(r.code).toBe(1);
    expect(env.errors.map((x) => x.code)).toContain('L022_LEVER_BROKEN');
  }));
});

describe('Б-28: форма записи — validate отклоняет то же, что run', () => {
  it('measureAt без at: validate invalid (по пути measureAt) и run отклоняет; с at — оба принимают', () => withTmp(async (dir) => {
    const p = fixed();
    srcAppt(p)['measureAt'] = { station: 'DOC' };
    const f = put(dir, 'p.json', p);
    const r = await ops(['validate', f]);
    const env = JSON.parse(r.stdout) as Env;
    expect(r.code).toBe(1);
    expect(env.errors.some((x) => x.code === 'L000_SHAPE' && x.path === '/model/source/appointment/measureAt')).toBe(true);
    expect((await ops(['run', f, '--R', '2', '--out', join(dir, 'r.json')])).code).toBe(1);
    srcAppt(p)['measureAt'] = { station: 'DOC', at: 'start' };
    const g = put(dir, 'q.json', p);
    expect((await ops(['validate', g])).code).toBe(0);
  }));

  it('форма вне схемы (профиль): то, что отклоняет импорт прогона, — L000 у validate, а не «внутренняя ошибка»', () => withTmp(async (dir) => {
    for (const [profile, why] of [[{ kind: 'piecewise', steps: 'x' }, /импорт прогона отклонил модель: .*steps/], [{ kind: 'nope' }, /модель не разобрана/]] as const) {
      const p = fixed();
      (p.model['source'] as Record<string, unknown>)['profile'] = profile;
      const f = put(dir, 'p.json', p);
      const r = await ops(['validate', f]);
      expect(r.code, JSON.stringify(profile)).toBe(1);
      const env = JSON.parse(r.stdout) as Env;
      expect(env.errors.map((x) => x.code)).toEqual(['L000_SHAPE']);
      expect(env.errors[0]!.text).toMatch(why);
      expect((await ops(['run', f, '--R', '2', '--out', join(dir, 'r.json')])).code, JSON.stringify(profile)).toBe(1);
    }
  }));

  it('опоздание lognormal без cv — форма; неизвестный вид — форма', () => withTmp(async (dir) => {
    for (const lateness of [{ kind: 'lognormal', mean: 0.1 }, { kind: 'gauss', mean: 0 }]) {
      const p = fixed();
      srcAppt(p)['lateness'] = lateness;
      const r = await ops(['validate', put(dir, 'p.json', p)]);
      expect(r.code, lateness.kind).toBe(1);
      expect((JSON.parse(r.stdout) as Env).errors.some((x) => x.code === 'L000_SHAPE' && x.path.startsWith('/model/source/appointment/lateness')), lateness.kind).toBe(true);
    }
  }));
});

describe('Б-30: ops compare --metric appointment', () => {
  it('клиника: ожидание к записи сравнивается; модель без записи — refused с причиной', () => withTmp(async (dir) => {
    // the owner's question — "how long do they wait after the appointment time for the doctor": measured at the start of the visit (as the blind agent did)
    const p = fixed();
    srcAppt(p)['measureAt'] = { station: 'DOC', at: 'start' };
    const base = put(dir, 'base.json', p);
    const v = join(dir, 'v.json');
    expect((await ops(['variant', base, '--levers', 'templates', '--out', v])).code).toBe(0);
    const r = await ops(['compare', base, v, '--metric', 'appointment', '--R', '4', '--seed', '11']);
    const env = JSON.parse(r.stdout) as Env;
    expect(r.code, r.log).toBe(0);
    expect(conforms(env)).toBe(true);
    const rows = env.result!['rows'] as Array<{ mean: number; diff: number }>;
    expect(env.result!['metric']).toBe('appointment');
    expect(rows).toHaveLength(2);
    expect(rows.every((x) => Number.isFinite(x.mean) && x.mean > 0)).toBe(true);
    // a faster visit — a shorter wait
    expect(rows[1]!.mean).toBeLessThan(rows[0]!.mean);
    const ws = put(dir, 'ws.json', exportSandbox(BUSINESS_TEMPLATES.find((t) => t.id === 'biz-workshop')!.make()));
    const no = await ops(['compare', ws, ws, '--metric', 'appointment', '--R', '2']);
    const e2 = JSON.parse(no.stdout) as Env;
    expect(no.code).toBe(1);
    expect(e2.status).toBe('refused');
    expect(e2.errors[0]!.text).toMatch(/нет прихода по записи/);
  }), 300_000);
});

const small: SandboxNet = { source: { lambda: 0.5, cv: 1 }, stations: [{ id: 'S', serviceMean: 0.6, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };

describe('Б-31: --out - = stdout у всех команд', () => {
  it('run, scenes, variant, discover: в stdout, файла «-» нет', () => withTmp(async (dir) => {
    const dash = resolve('-');
    const had = existsSync(dash);
    const n = put(dir, 'n.json', exportSandbox({ ...small, levers: [{ id: 'x', cost: 1, ops: [{ set: 'S.serviceMean', value: 0.5 }] }] }));
    // one output kind — the envelope; "-" = stdout
    const run = await ops(['run', n, '--R', '2', '--out', '-']);
    expect(run.code, run.log).toBe(0);
    expect((JSON.parse(run.stdout) as Env)).toMatchObject({ status: 'ok', code: 0 });
    const set = put(dir, 'set.json', { kind: 'ops-scenes', axes: [{ name: 'v', values: { a: [], b: [{ scale: 'source.lambda', by: 0.5 }] } }] });
    const scE = await ops(['scenes', set, '--template', n, '--R', '2', '--out', '-']);
    expect(scE.code, scE.log).toBe(0);
    expect((JSON.parse(scE.stdout) as Env).result!['scenes']).toHaveLength(2);
    const vaE = await ops(['variant', n, '--levers', 'x', '--out', '-']);
    expect(vaE.code).toBe(0);
    expect((JSON.parse(vaE.stdout) as Env).result!['net']).toMatchObject({ kind: 'ops-architect/sandbox-net' });
    const csv = put(dir, 'l.csv', modelLogCsv(simulate(toNetworkCfg(small), { seed: 8, warmup: 0, horizon: 300, telemetry: { bucket: 100, eventLog: true } })));
    const diE = await ops(['discover', csv, '--unit', 'hour', '--out', '-']);
    expect(diE.code, diE.log).toBe(0);
    expect((JSON.parse(diE.stdout) as Env).result!['net']).toMatchObject({ kind: 'ops-architect/sandbox-net' });
    // an argument error of an old command with --out - goes to stdout too (not into a file named "-")
    const badE = await ops(['run', n, '--R', 'abc', '--out', '-']);
    expect([badE.code, (JSON.parse(badE.stdout) as Env).errors[0]!.code]).toEqual([2, 'E_ARGS']);
    expect(existsSync(dash)).toBe(had);
  }), 120_000);
});

describe('Б-12: единый конверт у старых команд (по умолчанию) и code у validate', () => {
  it('run: ok / invalid (L006) / error (E_READ, код 2) / E_ARGS с meta.tool «ops run» — все по схеме вывода', () => withTmp(async (dir) => {
    const ok = await ops(['run', put(dir, 'n.json', exportSandbox(small)), '--R', '2', '--out', '-']);
    const e1 = JSON.parse(ok.stdout) as Env;
    expect([ok.code, e1.status, e1.code, e1.meta.tool]).toEqual([0, 'ok', 0, 'ops run']);
    expect(typeof e1.result!['leadP95']).toBe('number');
    const over = put(dir, 'o.json', exportSandbox({ ...small, source: { lambda: 9, cv: 1 } }));
    const bad = await ops(['run', over, '--R', '2', '--out', join(dir, 'r.json')]);
    const e2 = JSON.parse(readFileSync(join(dir, 'r.json'), 'utf8')) as Env;
    expect([bad.code, e2.status, e2.code, e2.errors[0]!.code]).toEqual([1, 'invalid', 1, 'L006_OVERLOAD']);
    const miss = await ops(['run', join(dir, 'нет.json'), '--out', '-']);
    const e3 = JSON.parse(miss.stdout) as Env;
    expect([miss.code, e3.status, e3.errors[0]!.code]).toEqual([2, 'error', 'E_READ']);
    const args = await ops(['run', join(dir, 'n.json'), '--R', 'x']);
    const e4 = JSON.parse(args.stdout) as Env;
    expect([args.code, e4.status, e4.errors[0]!.code, e4.meta.tool]).toEqual([2, 'error', 'E_ARGS', 'ops run']);
    const args2 = await ops(['calibrate', join(dir, 'n.json')]);
    expect((JSON.parse(args2.stdout) as Env).meta.tool).toBe('ops calibrate');
    for (const d of [e1, e2, e3, e4]) expect(conforms(d), d.status).toBe(true);
  }), 120_000);

  it('validate: code в документе; ok — с result; нечитаемый файл — error E_READ, код 2', () => withTmp(async (dir) => {
    const ok = await ops(['validate', FIXED]);
    const e1 = JSON.parse(ok.stdout) as Env;
    expect([ok.code, e1.code, e1.result]).toEqual([0, 0, { input: 'package' }]);
    const miss = await ops(['validate', join(dir, 'нет.json')]);
    const e2 = JSON.parse(miss.stdout) as Env;
    expect([miss.code, e2.status, e2.code, e2.errors[0]!.code]).toEqual([2, 'error', 2, 'E_READ']);
    const p = fixed(); levers(p)[0]!.ops = [{ set: 'DOC.serviceMean', to: 1 }];
    const inv = JSON.parse((await ops(['validate', put(dir, 'p.json', p)])).stdout) as Env;
    expect(inv.code).toBe(1);
    for (const d of [e1, e2, inv]) expect(conforms(d), d.status).toBe(true);
  }));

  it('scenes, calibrate, optimize, backtest, discover, log, variant: конверт по схеме (ok и отказ)', () => withTmp(async (dir) => {
    const docs: Env[] = [];
    const take = async (argv: string[], file?: string): Promise<Env> => {
      const r = await ops(argv);
      const d = JSON.parse(file !== undefined ? readFileSync(file, 'utf8') : r.stdout) as Env;
      expect(r.code, `${argv[0]}: ${r.log}`).toBe(d.code);
      docs.push(d);
      return d;
    };
    const n = put(dir, 'n.json', exportSandbox(small));
    const set = put(dir, 'set.json', { kind: 'ops-scenes', axes: [{ name: 'v', values: { a: [], b: [{ scale: 'source.lambda', by: 0.5 }] } }] });
    expect((await take(['scenes', set, '--template', n, '--R', '2', '--out', '-'])).status).toBe('ok');
    const badSet = put(dir, 'bs.json', { kind: 'ops-scenes', axes: [{ name: 'v', values: { a: [{ set: 'S9.servers', value: 2 }] } }] });
    expect((await take(['scenes', badSet, '--template', n, '--R', '2', '--out', '-'])).status).toBe('invalid');
    const cal = put(dir, 'c.json', exportSandbox({ ...small, params: { 'S.serviceMean': { tag: 'assumed', lo: 0.5, hi: 1.5 } }, calibration: [{ metric: 'S.wq', target: 1.0, tol: 0.2 }] }));
    const c = await take(['calibrate', cal, '--R', '3', '--budget', '6', '--warmup', '200', '--horizon', '5200', '--out', '-']);
    expect(c.status).toBe('ok');
    expect(['matched', 'partial']).toContain(c.result!['verdict']);
    expect((await take(['calibrate', n, '--R', '2', '--out', '-'])).status).toBe('refused');
    const opt = put(dir, 'op.json', exportSandbox({ ...small, levers: [{ id: 'b', cost: 1, ops: [{ scale: 'S.serviceMean', by: 0.8 }] }], optimize: { objective: 'S.wq' } }));
    expect((await take(['optimize', opt, '--R', '2', '--out', join(dir, 'o.json')], join(dir, 'o.json'))).status).toBe('ok');
    expect((await take(['optimize', n, '--R', '2', '--out', '-'])).status).toBe('refused');
    const csv = put(dir, 'l.csv', modelLogCsv(simulate(toNetworkCfg(small), { seed: 8, warmup: 0, horizon: 300, telemetry: { bucket: 100, eventLog: true } })));
    expect((await take(['backtest', n, '--log', csv, '--unit', 'hour', '--R', '2', '--out', '-'])).status).toBe('ok');
    expect((await take(['backtest', n, '--log', put(dir, 'e.csv', 'x\n'), '--R', '2', '--out', '-'])).status).toBe('invalid');
    const d = await take(['discover', csv, '--unit', 'hour', '--out', join(dir, 'd.json')]);
    expect([d.status, d.result!['out']]).toEqual(['ok', 'd.json']);
    expect((await take(['discover', put(dir, 'z.csv', 'a,b\n1,2\n'), '--out', join(dir, 'd2.json')])).status).toBe('invalid');
    const lg = await take(['log', csv, '--template', n, '--unit', 'hour', '--out', '-']);
    expect(lg.status).toBe('ok');
    expect((lg.result!['net'] as { kind: string }).kind).toBe('ops-architect/sandbox-net');
    expect((await take(['variant', n, '--levers', 'нет', '--out', join(dir, 'v.json')])).status).toBe('invalid');
    for (const x of docs) expect(conforms(x), `${x.meta.tool} ${x.status}: ${JSON.stringify(x.errors)}`).toBe(true);
  }), 300_000);
});

describe('Б-12 / Б-263: конверт — единственный вид; числа те же, что у документа прогона, бит-в-бит', () => {
  // references: a small network, the clinic acceptance package (ok) and an overload (a linter refusal) — three shapes of the run answer
  const models = (dir: string): Array<[string, string]> => [
    ['small', put(dir, 'n.json', exportSandbox(small))],
    ['clinic', FIXED],
    ['over', put(dir, 'o.json', exportSandbox({ ...small, source: { lambda: 9, cv: 1 } }))],
  ];
  it('run: result конверта = result документа прогона (`opsRunScene`) бит-в-бит, код выхода тот же', () => withTmp(async (dir) => {
    for (const [name, f] of models(dir)) {
      const argv = ['run', f, '--R', '3', '--seed', '5', '--out', '-'];
      const { code, doc } = await opsRunScene(readFileSync(f, 'utf8'), f, { net: f, out: '-', full: false, replications: 3, seed: 5 }, { lintGate: true });
      const def = await ops(argv);
      const e = JSON.parse(def.stdout) as Env;
      expect(conforms(e), name).toBe(true);
      expect([def.code, e.code], name).toEqual([code, code]);
      // the numbers are the same: the envelope's result = the run document's result — both as an object and as JSON text
      if (doc.result !== undefined) {
        expect(e.result, name).toEqual(JSON.parse(toJson(doc.result)));
        expect(JSON.stringify(e.result), name).toBe(JSON.stringify(JSON.parse(toJson(doc.result))));
      } else expect(e.result, name).toBeUndefined();
    }
  }), 300_000);
});

describe('Б-263 / Б-222: --legacy и --envelope убраны — ошибка аргументов с подсказкой', () => {
  it('у любой команды, со значением и без: код 2, конверт E_ARGS «флаг … убран: формат вывода всегда конверт»', async () => {
    const cases: string[][] = [
      ['run', FIXED, '--out', '-', '--legacy'], ['run', FIXED, '--out', '-', '--envelope'], ['run', FIXED, '--out', '-', '--legacy=1'],
      ['scenes', FIXED, '--template', FIXED, '--out', '-', '--legacy'], ['variant', FIXED, '--levers', 'templates', '--out', '-', '--envelope'],
      ['validate', FIXED, '--legacy'], ['explain', FIXED, '--envelope'], ['readiness', FIXED, '--legacy'],
    ];
    for (const argv of cases) {
      const flag = argv.at(-1)!.replace(/=.*$/, '');
      const r = await ops(argv);
      const e = JSON.parse(r.stdout) as Env;
      expect([r.code, e.status, e.code, e.errors[0]!.code], argv.join(' ')).toEqual([2, 'error', 2, 'E_ARGS']);
      expect(e.errors[0]!.text, argv.join(' ')).toBe(`флаг ${flag} убран: формат вывода всегда конверт (contract/output.schema.json) — уберите флаг`);
      expect(e.meta.tool, argv.join(' ')).toBe(`ops ${argv[0]}`);
      expect(conforms(e), argv.join(' ')).toBe(true);
      // in stderr — the same hint as the first line, the "will become obsolete" warnings are gone
      expect(r.log.split('\n')[0], argv.join(' ')).toBe(`ops: флаг ${flag} убран: формат вывода всегда конверт (contract/output.schema.json) — уберите флаг`);
      expect(r.log).not.toMatch(/устареет/);
    }
  });

  it('без флага — успешный прогон без строк «устареет»; справка называет конверт единственным видом', async () => {
    const r = await ops(['readiness', FIXED]);
    expect(r.log).not.toMatch(/устареет/);
    const help = await ops(['--help']);
    expect(help.stdout).toContain('--legacy и --envelope убраны (Б-263): формат всегда конверт');
    expect(help.stdout).not.toMatch(/--legacy — прежний вид/);
  });
});
