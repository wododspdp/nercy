/**
 * `ops inventory` / `ops project` — envelope per contract/output.schema.json, input per contract/*.schema.json; the
 * schema and the parser agree on valid and broken input; examples in contract/examples/output equal a live run bit for bit.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsInventory, opsProject, parseModuleArgs } from './ops-modules.js';
import { opsMain, toJson, OPS_USAGE } from './ops-run.js';
import { parseInventory } from '../logic/inventory-sim.js';
import { parseProject } from '../logic/project-sim.js';

const ROOT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const outCheck = ajv.compile(JSON.parse(read('output.schema.json')) as object);
const invCheck = ajv.compile(JSON.parse(read('inventory.schema.json')) as object);
const prjCheck = ajv.compile(JSON.parse(read('project.schema.json')) as object);
const conforms = (d: unknown): string | true => (outCheck(JSON.parse(toJson(d))) ? true : ajv.errorsText(outCheck.errors));

const INV = read('examples/modules/inventory-bakery.json');
const PRJ = read('examples/modules/project-portfolio.json');

describe('П7 CLI: ops inventory / ops project', () => {
  it('примеры: ok, конверт по схеме вывода, метки и допущения на месте', () => {
    const a = opsInventory(INV, 'inventory-bakery.json');
    const b = opsProject(PRJ, 'project-portfolio.json');
    expect([a.status, a.code, a.meta.tool, b.status, b.code, b.meta.tool]).toEqual(['ok', 0, 'ops inventory', 'ok', 0, 'ops project']);
    expect(conforms(a)).toBe(true);
    expect(conforms(b)).toBe(true);
    expect((a.result as { marks: unknown }).marks).toEqual({ '/demand/mean': { source: 'условно', confidence: 'low' } });
    expect(a.warnings.map((w) => w.code)).toContain('E_ASSUMPTION');
    expect(a.meta['seed']).toBe(7);
    expect(typeof a.meta['inputHash']).toBe('string');
  });
  it('примеры в contract/examples/output — бит-в-бит с живым прогоном (тот же сид)', () => {
    expect(toJson(opsInventory(INV, 'inventory-bakery.json'))).toBe(read('examples/output/inventory-bakery.json').replace(/\r\n/g, '\n'));
    expect(toJson(opsProject(PRJ, 'project-portfolio.json'))).toBe(read('examples/output/project-portfolio.json').replace(/\r\n/g, '\n'));
  });
  it('--seed / --R перекрывают вход; в meta — итоговые', () => {
    const a = opsInventory(INV, 'x.json', { seed: 99, replications: 3 });
    expect([a.meta['seed'], a.meta['replications']]).toEqual([99, 3]);
    expect(JSON.stringify(a.result)).toBe(JSON.stringify(opsInventory(INV, 'x.json', { seed: 99, replications: 3 }).result));
    expect(JSON.stringify(a.result)).not.toBe(JSON.stringify(opsInventory(INV, 'x.json', { seed: 98, replications: 3 }).result));
  });
  it('битый вход → invalid / код 1 / находки с путями; не JSON → E_INPUT', () => {
    const bad = opsProject(JSON.stringify({ kind: 'ops-architect/project', version: 1, projects: [{ id: 'P', tasks: [{ id: 'A', duration: { kind: 'const', value: 1 }, deps: ['B'] }, { id: 'B', duration: { kind: 'const', value: 1 }, deps: ['A'] }] }] }), 'c.json');
    expect([bad.status, bad.code, bad.errors[0]!.code, bad.errors[0]!.path]).toEqual(['invalid', 1, 'E_CYCLE', '/projects/0/tasks']);
    expect(bad.result).toBeUndefined();
    expect(conforms(bad)).toBe(true);
    const nj = opsInventory('{', 'n.json');
    expect([nj.status, nj.errors[0]!.code]).toEqual(['invalid', 'E_INPUT']);
    expect(conforms(nj)).toBe(true);
  });
  it('разбор аргументов: строгий', () => {
    expect(parseModuleArgs(['inventory', 'a.json'])).toEqual({ ok: true, cmd: 'inventory', file: 'a.json', out: '-', opts: {} });
    expect(parseModuleArgs(['project', 'a.json', '--seed', '5', '--R', '10', '--out', 'o.json'])).toEqual({ ok: true, cmd: 'project', file: 'a.json', out: 'o.json', opts: { seed: 5, replications: 10 } });
    for (const argv of [['inventory'], ['inventory', 'a', 'b'], ['inventory', 'a', '--x', '1'], ['inventory', 'a', '--seed', '1,5'], ['inventory', 'a', '--seed', '1', '--seed', '2'], ['inventory', 'a', '--R'], ['inventory', 'a', '--R', '0'], ['inventory', 'a', '--seed', '4294967296']]) {
      expect(parseModuleArgs(argv).ok, argv.join(' ')).toBe(false);
    }
  });
  it('opsMain: файл → конверт в stdout; нечитаемый — error/E_READ код 2; аргументы — E_ARGS код 2; --out — файл', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'p7-'));
    try {
      const f = join(dir, 'inv.json');
      writeFileSync(f, INV);
      let out = '';
      const log = (): void => {};
      expect(await opsMain(['inventory', f, '--R', '2'], log, (s) => { out += s; })).toBe(0);
      expect(JSON.parse(out).meta.tool).toBe('ops inventory');
      out = '';
      expect(await opsMain(['project', join(dir, 'нет.json')], log, (s) => { out += s; })).toBe(2);
      expect(JSON.parse(out).errors[0].code).toBe('E_READ');
      expect(conforms(JSON.parse(out))).toBe(true);
      out = '';
      expect(await opsMain(['project', f, '--bogus', '1'], log, (s) => { out += s; })).toBe(2);
      expect([JSON.parse(out).status, JSON.parse(out).errors[0].code, JSON.parse(out).meta.tool]).toEqual(['error', 'E_ARGS', 'ops project']);
      out = '';
      // inventory input fed to project → invalid, code 1
      expect(await opsMain(['project', f], log, (s) => { out += s; })).toBe(1);
      const o = join(dir, 'o.json');
      expect(await opsMain(['inventory', f, '--R', '2', '--out', o], log, () => {})).toBe(0);
      expect(JSON.parse(readFileSync(o, 'utf8')).status).toBe('ok');
      expect(OPS_USAGE).toContain('ops inventory');
      expect(OPS_USAGE).toContain('ops project');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('П7: схемы входа contract/inventory.schema.json и project.schema.json', () => {
  it('примеры проходят схему и разборщик', () => {
    expect(invCheck(JSON.parse(INV)), ajv.errorsText(invCheck.errors)).toBe(true);
    expect(prjCheck(JSON.parse(PRJ)), ajv.errorsText(prjCheck.errors)).toBe(true);
    expect(parseInventory(JSON.parse(INV)).ok).toBe(true);
    expect(parseProject(JSON.parse(PRJ)).ok).toBe(true);
  });
  it('форменные нарушения отвергают ОБА — схема и разборщик (по одному на случай)', () => {
    const inv = JSON.parse(INV) as Record<string, unknown>;
    const invCases: Array<[string, Record<string, unknown>]> = [
      ['лишнее поле', { ...inv, extra: 1 }],
      ['нет policy', { ...inv, policy: undefined }],
      ['policy неизвестного вида', { ...inv, policy: { kind: 'EOQ', Q: 5 } }],
      ['спрос uniform', { ...inv, demand: { kind: 'uniform', min: 1, max: 2 } }],
      ['срок poisson', { ...inv, leadTime: { kind: 'poisson', mean: 2 } }],
      ['shortage', { ...inv, shortage: 'wait' }],
      ['дробный срок', { ...inv, leadTime: { kind: 'const', value: 1.5 } }],
      ['shelfLife 0', { ...inv, shelfLife: 0 }],
      ['деньги < 0', { ...inv, money: { unitCost: -1 } }],
      ['лишнее в money', { ...inv, money: { price: 1 } }],
      ['version 2', { ...inv, version: 2 }],
    ];
    for (const [name, x] of invCases) {
      const y = JSON.parse(JSON.stringify(x)) as unknown;
      expect(invCheck(y), `схема: ${name}`).toBe(false);
      expect(parseInventory(y).ok, `разборщик: ${name}`).toBe(false);
    }
    const prj = JSON.parse(PRJ) as { projects: Array<{ tasks: unknown[] }> } & Record<string, unknown>;
    const withTask = (t: unknown): unknown => ({ ...prj, projects: [{ id: 'P', tasks: [t] }] });
    const prjCases: Array<[string, unknown]> = [
      ['лишнее поле', { ...prj, extra: 1 }],
      ['пустой портфель', { ...prj, projects: [] }],
      ['пустой проект', { ...prj, projects: [{ id: 'P', tasks: [] }] }],
      ['длительность normal', withTask({ id: 'A', duration: { kind: 'normal', mean: 1 } })],
      ['длительность < 0', withTask({ id: 'A', duration: { kind: 'const', value: -1 } })],
      ['повтор в deps', withTask({ id: 'A', duration: { kind: 'const', value: 1 }, deps: ['B', 'B'] })],
      ['units 0', withTask({ id: 'A', duration: { kind: 'const', value: 1 }, needs: [{ role: 'dev', units: 0 }] })],
      ['p = 1', { ...prj, probabilities: [1] }],
      ['bucket 0', { ...prj, bucket: 0 }],
      ['пустой id', withTask({ id: '', duration: { kind: 'const', value: 1 } })],
    ];
    for (const [name, x] of prjCases) {
      expect(prjCheck(x), `схема: ${name}`).toBe(false);
      expect(parseProject(x).ok, `разборщик: ${name}`).toBe(false);
    }
  });
});
