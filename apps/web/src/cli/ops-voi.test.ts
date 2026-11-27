/**
 * `ops readiness --voi` on real case models (docs/cases): the clinic (model levers are the variants, profit is the
 * default metric, arrival profile) and the warehouse (variants are case files, no revenue → p95). The envelope
 * follows the schema, readiness fields are bit-for-bit as without --voi, the output is deterministic by seed.
 *
 * Run: npx vitest run apps/web/src/cli/ops-voi.test.ts --minWorkers=1 --maxWorkers=1
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMain, parseOpsArgs } from './ops-run.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'output.schema.json'), 'utf8')) as object);

async function ops(argv: string[]): Promise<{ code: number; env: any; err: string[] }> {
  let out = '';
  const err: string[] = [];
  const code = await opsMain(argv, (s) => { err.push(s); }, (s) => { out += s; });
  return { code, env: JSON.parse(out), err };
}

const CLINIC = `${CASES}clinic/model.json`;
const W = ['--R', '3', '--seed', '1', '--warmup', '168', '--horizon', '840'];

describe('U2-П1: ops readiness --voi — клиника (рычаги модели)', async () => {
  const a = await ops(['readiness', CLINIC, '--voi', ...W]);
  const v = a.env.result?.voi;
  it('ok, по схеме; meta говорит, что считалось', () => {
    expect(a.env.status, JSON.stringify(a.env.errors)).toBe('ok');
    expect(a.code).toBe(0);
    expect(check(a.env), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    expect(a.env.meta).toMatchObject({ tool: 'ops readiness', voi: true, metric: 'profit', seed: 1, replications: 3, variants: 'levers' });
  });
  it('варианты — рычаги модели по одному; решение названо', () => {
    expect(v.alternatives.map((x: any) => x.id)).toEqual(['v0', 'lever:draw_evening', 'lever:hire_ther']);
    expect(v.decision).not.toBeNull();
    expect(v.alternatives.filter((x: any) => x.verdict === 'рекомендовано' || (x.verdict === 'база' && v.decision.id === 'v0')).length).toBe(1);
  });
  it('мёртвое число (cv входа при профиле) — вне счёта с причиной; без вилки — допущение ±25 %', () => {
    expect(v.excluded.find((e: any) => e.path === 'source.cv')).toMatchObject({ kind: 'dead' });
    expect(v.items.length).toBeGreaterThan(0);
    for (const x of v.items) if (x.rangeBasis === 'default') expect(x.hi / x.value).toBeLessThanOrEqual(1.25 + 1e-12);
    expect(v.text.join('\n')).toMatch(/±25 % — допущение/);
  });
  it('стоп-критерий согласован с «мерить первым»; объём — число или отказ с причиной', () => {
    // the choice never changes — nothing to measure first; if there is something to measure — it changes the choice
    if (v.items.every((x: any) => x.switchShare === 0)) expect(v.measureFirst).toBeNull();
    else expect(v.items.find((x: any) => x.path === v.measureFirst).switchShare).toBeGreaterThan(0);
    for (const x of v.items) {
      if (x.threshold === null) expect(x.sample.n === 0 || x.sample.n === null).toBe(true);
      else expect(x.sample.n !== null || typeof x.sample.refused === 'string').toBe(true);
      if (x.evppi > 0) expect(x.switchShare).toBeGreaterThan(0);
    }
    // the text goes to stderr
    expect(a.err.some((l) => l.startsWith('ops: Ценность информации по метрике «прибыль за окно»'))).toBe(true);
  });
  it('поля readiness — бит-в-бит как без --voi; второй прогон — бит-в-бит', async () => {
    const plain = await ops(['readiness', CLINIC]);
    const { voi: _v, ...rest } = a.env.result;
    expect(JSON.stringify(rest)).toBe(JSON.stringify(plain.env.result));
    const b = await ops(['readiness', CLINIC, '--voi', ...W]);
    expect(JSON.stringify(b.env.result.voi)).toBe(JSON.stringify(v));
  });
});

describe('U2-П1: ops readiness --voi — склад (варианты файлами)', async () => {
  const d = `${CASES}warehouse-delivery/`;
  const a = await ops(['readiness', `${d}net.json`, `${d}net-3waves.json`, `${d}net-am7.json`, '--voi', '--R', '3', '--seed', '1', '--warmup', '168', '--horizon', '504']);
  const v = a.env.result?.voi;
  it('ok, по схеме; без выручки — p95; варианты — файлы', () => {
    expect(a.env.status, JSON.stringify(a.env.errors)).toBe('ok');
    expect(check(a.env), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    expect(a.env.meta).toMatchObject({ metric: 'leadP95', variants: 'files', files: ['net.json', 'net-3waves.json', 'net-am7.json'] });
    expect(v.alternatives.map((x: any) => x.label)).toEqual(['net.json', 'net-3waves.json', 'net-am7.json']);
  });
  it('единица времени — не кандидат; люди без вилки — структура', () => {
    expect(v.items.some((x: any) => x.path === 'costs.unitsPerWeek')).toBe(false);
    expect(v.excluded.some((e: any) => e.kind === 'structural' && /\.servers$/.test(e.path))).toBe(true);
  });
});

describe('U2-П1: аргументы --voi', () => {
  it('--voi только у readiness; метрика у readiness — только с --voi; без --voi флаги прогона — отказ как раньше', () => {
    expect(parseOpsArgs(['explain', 'a.json', '--voi'])).toMatchObject({ ok: false, error: '--voi — только для ops readiness' });
    expect(parseOpsArgs(['readiness', 'a.json', '--metric', 'leadMean'])).toMatchObject({ ok: false, error: '--metric у ops readiness — только вместе с --voi' });
    expect(parseOpsArgs(['readiness', 'a.json', '--R', '3'])).toMatchObject({ ok: false, error: 'ops readiness: флаги прогона не нужны — команда без прогона' });
    expect(parseOpsArgs(['readiness', 'a.json', 'b.json'])).toMatchObject({ ok: false });
    expect(parseOpsArgs(['readiness', 'a.json', '--voi', '--slo-within', '5', '--slo-share', '0.9'])).toMatchObject({ ok: false, error: '--slo-within — только для ops optimize' });
    const p = parseOpsArgs(['readiness', 'a.json', 'b.json', '--voi', '--metric', 'leadMean', '--R', '4', '--min-effect', '2']);
    expect(p).toMatchObject({ ok: true, args: { cmd: 'readiness', voi: true, nets: ['a.json', 'b.json'], metric: 'leadMean', replications: 4, minEffect: 2 } });
  });
  it('неизвестная метрика — E_ARGS в конверте', async () => {
    const r = await ops(['readiness', CLINIC, '--voi', '--metric', 'nope', ...W]);
    expect(r.env.status).toBe('error');
    expect(r.env.errors[0].code).toBe('E_ARGS');
  });
});
