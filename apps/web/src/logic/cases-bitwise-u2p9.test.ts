/**
 * U2-П9 — ЗАМОК «старые модели бит-в-бит» на ВСЕХ кейсах и примерах контракта (`docs/cases/**`, `contract/examples/**`).
 *
 * Отпечаток каждой модели: sha256 конфигурации движка, результата короткого прогона (seed 7), проверки песочницы и
 * эталонов. Файл отпечатков снят на коде ДО волны U2-П9 (основа 6f7824e: те же файлы ядра/песочницы, взятые из
 * основы, `U2P9_WRITE_FP=1`), и новый код обязан дать те же байты: новое поведение (удержание, своё терпение шага,
 * дорога в ветви, новые пути рычагов) по умолчанию выключено. Сеть, которую загрузить нельзя, — отпечаток ошибки.
 * Отладка: `U2P9_LOG=<файл>` — стадии по файлам, `U2P9_ONLY=<подстрока пути>` — один файл.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { simulate } from '@ops/core';
import { importSandbox, exportSandbox, toNetworkCfg, validateSandbox, analyticOverlay, analyticReferences, estimateEventCount } from './sandbox.js';
import { PACKAGE_KIND, unmigrate, type ModelPackage } from '../contract/migrate.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url)).replace(/[\\/]$/, '');
const FP = fileURLToPath(new URL('./__fixtures__/u2p9-fingerprints.json', import.meta.url));
const LOG = process.env['U2P9_LOG'];
const note = (m: string): void => { if (LOG !== undefined) appendFileSync(LOG, `${m}\n`); };

function walk(dir: string, out: string[]): void {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (f !== 'out' && f !== 'output') walk(p, out); continue; }
    if (f.endsWith('.json')) out.push(p);
  }
}

/**
 * Б-868: на этих моделях движок ВИСНЕТ (и на основе 6f7824e — не волна U2-П9): у `net-wait` пул со сменами по
 * суткам — до 4 сут считается за миллисекунды, на 8 сут не выходит (и без терпения). Горизонт замка — до зависания.
 */
const HANG_HORIZON: Record<string, number> = { 'docs/cases/sales-team/net-wait.json': 4 };

const sha = (x: unknown): string => createHash('sha256').update(JSON.stringify(x, (_k, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v))).digest('hex').slice(0, 16);

function fingerprint(file: string, key: string): Record<string, string> | string {
  let text = readFileSync(file, 'utf8');
  let kind: unknown;
  try { kind = (JSON.parse(text) as { kind?: unknown }).kind; } catch { return 'не JSON'; }
  try {
    if (kind === PACKAGE_KIND) { const b = unmigrate(JSON.parse(text) as ModelPackage); text = exportSandbox(b.net, b.positions, b.people); } else if (kind !== 'ops-architect/sandbox-net') return 'не модель';
    const net = importSandbox(text).net;
    note('  validate');
    const fp: Record<string, string> = { issues: sha(validateSandbox(net)) };
    note('  overlay');
    try { fp['overlay'] = sha(analyticOverlay(net)); } catch (e) { fp['overlay'] = `ERR ${String(e)}`; }
    note('  refs');
    try { fp['refs'] = sha(analyticReferences(net)); } catch (e) { fp['refs'] = `ERR ${String(e)}`; }
    note('  cfg');
    const cfg = toNetworkCfg(net);
    fp['cfg'] = sha(cfg);
    const lam = Math.max(1e-6, net.source.lambda);
    const horizon = HANG_HORIZON[key] ?? Math.min(500, 1_000 / lam);
    if (estimateEventCount(net, horizon, 1) > 300_000) return { ...fp, run: 'дорого' };
    note('  run');
    try { fp['run'] = sha(simulate(cfg, { seed: 7, warmup: 0, horizon })); } catch (e) { fp['run'] = `ERR ${e instanceof Error ? e.message : String(e)}`; }
    return fp;
  } catch (e) {
    return `ERR ${e instanceof Error ? e.message : String(e)}`;
  }
}

describe('U2-П9: старые модели кейсов и примеров — бит-в-бит', () => {
  const files: string[] = [];
  walk(join(ROOT, 'docs/cases'), files);
  walk(join(ROOT, 'contract/examples'), files);
  const only = process.env['U2P9_ONLY'];
  const now: Record<string, Record<string, string> | string> = {};
  for (const f of files.sort()) {
    const k = relative(ROOT, f).replace(/\\/g, '/');
    if (only !== undefined && !k.includes(only)) continue;
    const t0 = Date.now();
    note(`… ${k}`);
    now[k] = fingerprint(f, k);
    note(`${Date.now() - t0}ms ${k}`);
  }

  it('отпечатки совпадают с основой до волны', () => {
    if (process.env['U2P9_WRITE_FP'] === '1') writeFileSync(FP, `${JSON.stringify(now, null, 1)}\n`);
    expect(existsSync(FP)).toBe(true);
    const base = JSON.parse(readFileSync(FP, 'utf8')) as typeof now;
    const models = Object.entries(base).filter(([, v]) => typeof v !== 'string' || v.startsWith('ERR'));
    expect(models.length).toBeGreaterThan(20); // замок не пустой: моделей кейсов и примеров десятки
    expect(now).toEqual(base);
  }, 600_000);
});
