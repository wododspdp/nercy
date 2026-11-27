/**
 * П1 шаг 1.4 — замки агентного CLI: `ops validate`, перегруз больше не «ok», справка и версия, машинные находки.
 */
import { describe, it, expect, vi } from 'vitest';

// П1.4: машина «на 2 ядра» — бюджет CLI обязан остаться 8 (на 16 ядрах старая формула min(8, ядра−1) тоже дала бы 8,
// и мутант «вернуть зависимость от ядер» был бы здесь неотличим)
vi.mock('node:os', async (orig) => ({ ...(await orig<typeof import('node:os')>()), availableParallelism: () => 2, cpus: () => [{}, {}] }));
import { mkdtempSync, readFileSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsMain, opsRunScene, opsValidate, OPS_USAGE } from './ops-run.js';
import { exportSandbox, SANDBOX_PRESETS, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { CONTRACT_VERSION } from '../contract/validate.js';
import { ENGINE_VERSION } from '@ops/core';

const RUN = { seed: 7, replications: 2, warmup: 100, horizon: 1100 };
const args = { net: 'n.json', out: 'x.json', full: false, ...RUN };
/** репро находки 8 аудита 16.11: λ = 9 при одной станции τ = 0,2 → ρ = 1,8 */
const OVERLOAD: SandboxNet = {
  source: { lambda: 9, cv: 1, route: 'S1' },
  stations: [{ id: 'S1', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
};
const GATE = { lintGate: true } as const;
const EX = fileURLToPath(new URL('../../../../contract/examples/', import.meta.url));

describe('П1.4: прогон перегруженной сети — отказ с кодом, а не «ok»', () => {
  it('🔴 репро аудита: ρ = 1,8 → status rejected, код выхода 1, находка L006 с путём и подсказкой', async () => {
    const { code, doc } = await opsRunScene(exportSandbox(OVERLOAD), 'over.json', args, GATE);
    expect(code).toBe(1);
    expect(doc.status).toBe('rejected');
    expect(doc.result).toBeUndefined();
    expect(doc.issues).toEqual([expect.objectContaining({ code: 'L006_OVERLOAD', level: 'error', path: '/model/stations/0' })]);
    expect(doc.errors![0]).toMatch(/^L006_OVERLOAD: «S1»: загрузка ρ = 1\.80 ≥ 1$/);
  });

  it('нормальная сеть идёт как раньше; предупреждения линтера — в выходе (раньше терялись)', async () => {
    const net = SANDBOX_PRESETS.find((p) => p.id === 'preset-tandem3')!.make();
    const { code, doc } = await opsRunScene(exportSandbox(net), 't.json', args, GATE);
    expect(code).toBe(0);
    expect(doc.meta['budgetParallel']).toBe(8); // машина «на 2 ядра» (mock) — бюджет тот же

    expect(doc.status).toBe('ok');
    expect(doc.warnings?.length ?? 0).toBeGreaterThan(0); // пресет без меток — L007 на каждом числе
    expect(doc.warnings!.every((w) => w.level === 'warn' && w.path.startsWith('/'))).toBe(true);
    // ревью 8a9e9b3 (MED-13): «нет метки» — одной строкой со счётом, а не по строке на число
    expect(doc.warnings!.filter((w) => w.code === 'L007_PARAM_NO_SOURCE')).toHaveLength(1);
  });

  it('ревью HIGH-5: без lintGate (кандидаты optimize / calibrate / scenes) перегруз не валит прогон', async () => {
    const { code, doc } = await opsRunScene(exportSandbox(OVERLOAD), 'cand.json', args);
    expect(code).toBe(0);
    expect(doc.status).toBe('ok');
  });

  it('ревью HIGH-1: терпение разгружает очередь — ρ не выдумывается: L014, прогон идёт', async () => {
    const net: SandboxNet = { ...OVERLOAD, source: { ...OVERLOAD.source, lambda: 1.5, patienceMean: 2 } as SandboxNet['source'] };
    net.stations = [{ ...net.stations[0]!, serviceMean: 1 }];
    const { code, doc } = await opsRunScene(exportSandbox(net), 'pat.json', args, GATE);
    expect(code).toBe(0);
    expect(doc.warnings!.map((w) => w.code)).toContain('L014_LOAD_NOT_CHECKED');
  });

  it('ревью MED-6: run принимает пакет 1.0 (то, что прошло validate)', async () => {
    const pkg = readFileSync(join(EX, 'valid', 'minimal.json'), 'utf8');
    const { code, doc } = await opsRunScene(pkg, 'minimal.json', args, GATE);
    expect(code, String(doc.errors)).toBe(0);
    expect(doc.meta['input']).toBe('package');
  });
});

describe('П1.4: ops validate — проверка без прогона', () => {
  it('валидный пакет из contract/examples → ok, код 0, вход «package»', () => {
    const { code, doc } = opsValidate(readFileSync(join(EX, 'valid', 'minimal.json'), 'utf8'), 'minimal.json');
    expect(code).toBe(0);
    expect(doc).toMatchObject({ status: 'ok', errors: [], meta: { tool: 'ops validate', input: 'package', contract: CONTRACT_VERSION } });
  });

  it('каждый невалидный пример → invalid, код 1, ошибки L000 с путём', () => {
    for (const f of readdirSync(join(EX, 'invalid'))) {
      const { code, doc } = opsValidate(readFileSync(join(EX, 'invalid', f), 'utf8'), f);
      expect(code, f).toBe(1);
      expect(doc.errors.length, f).toBeGreaterThan(0);
      expect(doc.errors.every((e) => e.code === 'L000_SHAPE' && e.path.startsWith('/')), f).toBe(true);
    }
  });

  it('файл конструктора 0.x мигрируется сам; перегруз ловится L006', () => {
    const { code, doc } = opsValidate(exportSandbox(OVERLOAD), 'over.json');
    expect(code).toBe(1);
    expect(doc.meta.input).toBe('sandbox-net-0.x');
    expect(doc.errors.map((e) => e.code)).toEqual(['L006_OVERLOAD']);
  });

  it('не JSON → L000 «не JSON», код 1', () => {
    const { code, doc } = opsValidate('{ битый', 'x.json');
    expect(code).toBe(1);
    expect(doc.errors).toEqual([expect.objectContaining({ code: 'L000_SHAPE', path: '/' })]);
  });

  it('через opsMain: без --out — JSON в stdout; с --out — в файл; код выхода = статус', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-validate-'));
    try {
      const f = join(dir, 'over.json');
      writeFileSync(f, exportSandbox(OVERLOAD));
      let out = '';
      const code = await opsMain(['validate', f], () => {}, (s) => { out += s; });
      expect(code).toBe(1);
      expect(JSON.parse(out)).toMatchObject({ status: 'invalid', errors: [{ code: 'L006_OVERLOAD' }] });
      const o = join(dir, 'r.json');
      expect(await opsMain(['validate', f, '--out', o], () => {}, () => {})).toBe(1);
      expect(JSON.parse(readFileSync(o, 'utf8')).status).toBe('invalid');
      // флаги прогона у validate — ошибка аргументов (код 2), а не молча проигнорированы
      expect(await opsMain(['validate', f, '--R', '5'], () => {}, () => {})).toBe(2);
      // ревью MED-10: «-» — stdout, файл с именем «-» в текущем каталоге не появляется
      expect(existsSync('-')).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('П1.4: справка и версия для агента', () => {
  it('--help → usage в stdout, код 0; --version → JSON {engine, contract}', async () => {
    let out = '';
    expect(await opsMain(['--help'], () => {}, (s) => { out += s; })).toBe(0);
    expect(out).toContain(OPS_USAGE);
    expect(out).toMatch(/ops validate/);
    out = '';
    expect(await opsMain(['--version'], () => {}, (s) => { out += s; })).toBe(0);
    expect(JSON.parse(out)).toEqual({ engine: ENGINE_VERSION, contract: CONTRACT_VERSION });
  });
});
