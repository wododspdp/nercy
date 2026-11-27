/**
 * П4 через CLI (`ops optimize`): тот же прогон хранилища, что `ops run`.
 *  - без новых настроек — отчёт и сеть `--net-out` бит-в-бит как до П4 (sha сняты на fc7e24a, ДО правок);
 *  - SLO отсекает и называет причину; флаги — только у optimize и парой.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain, opsOptimizeRun, opsRunScene, parseOpsArgs, type OpsRunArgs } from './ops-run.js';
import { exportSandbox, toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { optimize } from '../logic/optimize.js';
import type { RunResult } from '@ops/core';
import { useSandboxStore, currentRepExecutor } from '../sandbox-store.js';
import { syncExecutor } from '../logic/rep-pool.js';

const net: SandboxNet = {
  source: { lambda: 0.9, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  levers: [
    { id: 'второй', cost: 100, ops: [{ set: 'S.servers', value: 2 }] },
    { id: 'быстрее', cost: 30, ops: [{ scale: 'S.serviceMean', by: 0.8 }] },
  ],
  optimize: { objective: 'S.wq', budget: 50 },
};
const A: OpsRunArgs = { net: 'n.json', out: '-', full: false, replications: 4, seed: 9, warmup: 200, horizon: 10200 };
const sha = (r: { report?: unknown; netText?: string }) => createHash('sha256').update(JSON.stringify(r.report) + '\n' + r.netText).digest('hex');

describe('П4: ops optimize — прежний вывод без новых настроек', () => {
  it('полный перебор: sha отчёта и сети как на fc7e24a', async () => {
    expect(sha(await opsOptimizeRun(exportSandbox(net), 'n.json', A))).toBe('c6e583eca62f1a26f3205d766005ac0a2d9316afe616f0d865f31dd4d6046792');
  });
  it('жадный (> 8 рычагов): sha как на fc7e24a', async () => {
    const many = { ...net, levers: [...net.levers!, ...Array.from({ length: 8 }, (_, i) => ({ id: `ш${i}`, cost: 1 + i, ops: [{ scale: 'S.serviceMean', by: 0.99 - i * 0.01 }] }))], optimize: { objective: 'leadP95' } } as SandboxNet;
    const r = await opsOptimizeRun(exportSandbox(many), 'n.json', { ...A, replications: 3, seed: 5, horizon: 5200 });
    expect(r.report!.search).toBe('жадный');
    expect(sha(r)).toBe('a350c190b7f1b4ff086ffedf8faf69e48d5af7995ea36ec32a6068ba81c603c5');
  });
});

/**
 * Настоящая модель (не подстроенная): M/G/1, ρ = 0,9, два рычага одной цены — «быстрее» (обслуживание ×0,9) и
 * «ровнее» (cv обслуживания 1 → 0,5). На сиде 2 при R=2 лидер первых прогонов — «ровнее»; на перепроверке (R=30,
 * новый сид) — «быстрее». Сид найден перебором 1…30 (5 из 30 сидов дают переворот лидера при R=2).
 */
const flip: SandboxNet = {
  source: { lambda: 0.9, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  levers: [
    { id: 'быстрее', cost: 30, ops: [{ scale: 'S.serviceMean', by: 0.9 }] },
    { id: 'ровнее', cost: 30, ops: [{ set: 'S.serviceCv', value: 0.5 }] },
  ],
  optimize: { objective: 'leadP95', budget: 40 },
};
const F: OpsRunArgs = { net: 'n.json', out: '-', full: false, replications: 2, seed: 2, warmup: 200, horizon: 3200 };

describe('П4.2: перепроверка через CLI на настоящей модели', () => {
  it('лидер первых прогонов «ровнее» хуже на перепроверке — итог «быстрее», это названо; --net-out — сеть итога', async () => {
    const r = await opsOptimizeRun(exportSandbox(flip), 'n.json', { ...F, recheck: 2, recheckR: 30 });
    const rep = r.report!;
    expect(rep.best!.levers).toEqual(['ровнее']);
    expect(rep.final!.levers).toEqual(['быстрее']);
    expect(rep.recheck!.changed).toBe(true);
    expect(rep.recheck!.verdict).toMatch(/^по первым прогонам \(R=2\) лучшим был «ровнее» \(\d+,\d\d\), после перепроверки на новом сиде — «быстрее» \(\d+,\d\d против \d+,\d\d у «ровнее», R=30\)$/);
    expect(rep.recheck!.candidates.every((c) => c.R === 30)).toBe(true);
    // сеть итога: обслуживание ×0,9, cv не тронут
    const st = (JSON.parse(r.netText!) as { net: SandboxNet }).net.stations[0]!;
    expect(st.serviceMean).toBeCloseTo(0.9, 12);
    expect(st.serviceCv).toBe(1);
  });

  it('тот же сид — тот же вывод бит-в-бит (отчёт и сеть)', async () => {
    const a = await opsOptimizeRun(exportSandbox(flip), 'n.json', { ...F, recheck: 2, recheckR: 30 });
    const b = await opsOptimizeRun(exportSandbox(flip), 'n.json', { ...F, recheck: 2, recheckR: 30 });
    expect(sha(a)).toBe(sha(b));
  });

  it('конверт на диске: status ok, recheck и final рядом с прежними полями; в строках CLI — ИТОГ и гарантия', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsp4-'));
    writeFileSync(join(dir, 'n.json'), exportSandbox(flip));
    const lines: string[] = [];
    const argv = ['optimize', join(dir, 'n.json'), '--out', join(dir, 't.json'), '--net-out', join(dir, 'best.json'), '--R', '2', '--seed', '2', '--warmup', '200', '--horizon', '3200', '--recheck', '2', '--recheck-R', '30'];
    expect(await opsMain(argv, (s) => lines.push(s))).toBe(0);
    // Б-263: всегда конверт — поля отчёта в result, тот же порядок
    const env = JSON.parse(readFileSync(join(dir, 't.json'), 'utf-8')) as { status: string; code: number; result: Record<string, unknown> & { final: { levers: string[] }; recheck: { changed: boolean; guaranteed: boolean } } };
    expect([env.status, env.code]).toEqual(['ok', 0]);
    const doc = env.result;
    expect(Object.keys(doc)).toEqual(['objective', 'budget', 'base', 'rows', 'best', 'search', 'evals', 'notes', 'recheck', 'final', 'card']); // W4b (М5): + карточка словами модели
    expect(doc.final.levers).toEqual(['быстрее']);
    expect(doc.recheck.changed && doc.recheck.guaranteed).toBe(true);
    const text = lines.join('\n');
    expect(text).toMatch(/ops: ИТОГ: по первым прогонам \(R=2\) лучшим был «ровнее»/);
    expect(text).toMatch(/выбыл ровнее — KN: хуже «быстрее»/);
    expect(text).toMatch(/отбор KN: лучший с уверенностью 95,0%/);
    expect((JSON.parse(readFileSync(join(dir, 'best.json'), 'utf-8')) as { net: SandboxNet }).net.stations[0]!.serviceMean).toBeCloseTo(0.9, 12);
  });

  it('Б-86: в строках CLI ★ — у ИТОГА перепроверки, лидер первых прогонов назван; без --recheck ★ — у лидера', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'opsp4-'));
    writeFileSync(join(dir, 'n.json'), exportSandbox(flip));
    const run = async (extra: string[]): Promise<string[]> => {
      const lines: string[] = [];
      expect(await opsMain(['optimize', join(dir, 'n.json'), '--out', join(dir, 't.json'), '--R', '2', '--seed', '2', '--warmup', '200', '--horizon', '3200', ...extra], (s) => lines.push(s))).toBe(0);
      return lines;
    };
    const re = await run(['--recheck', '2', '--recheck-R', '30']);
    const row = (ls: string[], id: string): string => ls.find((l) => new RegExp(`^ops: [★·] ${id} — цена`).test(l)) ?? `нет строки ${id}: ${ls.join(' | ')}`;
    expect(row(re, 'быстрее')).toMatch(/^ops: ★ быстрее — цена 30/);
    expect(row(re, 'ровнее')).toMatch(/^ops: · ровнее — цена 30.*\(лидер первых прогонов, не итог\)$/);
    expect(re.filter((l) => l.startsWith('ops: ★'))).toHaveLength(1);
    const plain = await run([]);
    expect(row(plain, 'ровнее')).toMatch(/^ops: ★ ровнее — цена 30/);
    expect(plain.join(' | ')).not.toContain('лидер первых прогонов');
    expect(plain.filter((l) => l.startsWith('ops: ★'))).toHaveLength(1);
  });

  it('без --recheck: прежний вывод — полей recheck/final нет, лучший — лидер первых прогонов', async () => {
    const r = await opsOptimizeRun(exportSandbox(flip), 'n.json', F);
    expect(r.report!.best!.levers).toEqual(['ровнее']);
    expect('recheck' in r.report! || 'final' in r.report!).toBe(false);
  });
});

/**
 * Б-82: добор KN через CLI гоняет только новые повторы (с номера from) — отчёт тот же, что у прогона пачек с нуля
 * (кроме счёта прогнанных повторов), а повторов вдвое меньше. Модель «близнецы»: два рычага почти одного действия,
 * δ мала — KN доходит до потолка (раунды 10 → 20 → 40).
 */
describe('Б-82: перепроверка через CLI — добор только новых повторов', () => {
  const twins: SandboxNet = {
    ...flip,
    levers: [
      { id: 'быстрее', cost: 30, ops: [{ scale: 'S.serviceMean', by: 0.9 }] },
      { id: 'чуть быстрее', cost: 30, ops: [{ scale: 'S.serviceMean', by: 0.901 }] },
    ],
    optimize: { objective: 'leadP95', budget: 40, recheck: { top: 2, R: 10, maxR: 40, indifference: 1e-6 } },
  };
  it('раунды 10/20/40; повторов 80 вместо 140; числа — как у пачек с нуля', async () => {
    const a: OpsRunArgs = { ...F, recheck: 2 };
    const inc = await opsOptimizeRun(exportSandbox(twins), 'n.json', a);
    expect(inc.code, inc.error).toBe(0);
    const rc = inc.report!.recheck!;
    expect(rc.rounds.map((r) => r.R)).toEqual([10, 20, 40]);
    expect(rc.replications).toBe(80);
    // последний прогон перепроверки (R = 40, добор с 20) прогнал в хранилище ровно 20 новых, а не 40
    expect(useSandboxStore.getState().result!.replications).toBe(20);
    // тот же поиск, но прогон, НЕ знающий from: каждая пачка — с нуля, через тот же opsRunScene
    const asked: number[] = [];
    const full = async (n: SandboxNet, o?: { seed: number; replications: number; from?: number }): Promise<RunResult[]> => {
      if (o !== undefined) asked.push(o.replications);
      const { doc } = await opsRunScene(exportSandbox(n), 'n.json', { ...a, full: true, ...(o !== undefined ? { seed: o.seed, replications: o.replications } : {}) });
      return doc.result!.reps!;
    };
    const ref = await optimize(twins, full, F.horizon! - F.warmup!, { seed: F.seed!, recheck: { ...twins.optimize!.recheck!, top: 2 } });
    expect(asked).toEqual([10, 10, 20, 20, 40, 40]);
    expect(ref.recheck!.replications).toBe(80); // счёт — новых (лишние отброшены), сами прогоны были 140
    expect(JSON.stringify({ ...inc.report, card: undefined })).toBe(JSON.stringify({ ...ref, card: undefined }));
  });

  it('opsRunScene с firstReplication: повторы 5…9 — те же, что хвост пачки 0…9', async () => {
    const one = { ...F, full: true, replications: 10 };
    const all = (await opsRunScene(exportSandbox(flip), 'n.json', one)).doc.result!.reps!;
    const tail = (await opsRunScene(exportSandbox(flip), 'n.json', { ...one, replications: 5 }, { firstReplication: 5 })).doc.result!.reps!;
    expect(tail).toHaveLength(5);
    expect(tail.map((r) => r.leadP95)).toEqual(all.slice(5).map((r) => r.leadP95));
    expect(tail[0]!.leadP95).not.toBe(all[0]!.leadP95);
  });

  it('ревью волны 2 (Б-82): после прогона с firstReplication исполнитель процесса — обычный (и после отказа)', async () => {
    const cfg = toNetworkCfg(flip);
    const run0 = { seed: 2, replication: 0, warmup: 200, horizon: 3200 };
    const plain = (await syncExecutor.run(cfg, run0)).leadP95;
    const shifted = (await syncExecutor.run(cfg, { ...run0, replication: 5 })).leadP95;
    expect(shifted).not.toBe(plain); // предпосылка: сдвиг виден по числу
    const ok = await opsRunScene(exportSandbox(flip), 'n.json', { ...F, full: true, replications: 2 }, { firstReplication: 5 });
    expect(ok.code).toBe(0);
    expect((await currentRepExecutor().run(cfg, run0)).leadP95).toBe(plain);
    const bad = await opsRunScene('{"не сеть": 1}', 'n.json', { ...F, full: true, replications: 2 }, { firstReplication: 5 });
    expect(bad.code).not.toBe(0);
    expect((await currentRepExecutor().run(cfg, run0)).leadP95).toBe(plain);
  });
});

describe('П4.1: SLO через CLI', () => {
  it('ρ = 0,9: база (≈63% в срок 10) отсечена с причиной, «быстрее» (≈97%) — лучший; флаг = поле файла', async () => {
    const byFlag = await opsOptimizeRun(exportSandbox(net), 'n.json', { ...A, sloWithin: 10, sloShare: 0.9 });
    expect(byFlag.code).toBe(0);
    const rep = byFlag.report!;
    expect(rep.best!.levers).toEqual(['быстрее']);
    expect(rep.cut!.map((c) => c.levers)).toEqual([[]]);
    expect(rep.cut![0]!.reason).toMatch(/^доля в сроке ≤ 10,00: (5\d|6\d|7\d),\d% < 90,0% \(ДИ /);
    expect(rep.rows.find((r) => r.levers.join() === 'быстрее')!.slo!.share).toBeGreaterThan(0.9);
    const byFile = await opsOptimizeRun(exportSandbox({ ...net, optimize: { ...net.optimize!, slo: { within: 10, share: 0.9 } } }), 'n.json', A);
    // отчёт тот же; сеть --net-out отличается только тем, что у файла в net.optimize лежит slo
    expect(JSON.stringify(byFile.report)).toBe(JSON.stringify(byFlag.report));
  });

  it('флаги перепроверки: --recheck-R только с --recheck; k ≥ 1; R ≥ 2', () => {
    expect(parseOpsArgs(['optimize', 'n.json', '--out', 'o.json', '--recheck', '2', '--recheck-R', '20']).ok).toBe(true);
    expect(parseOpsArgs(['optimize', 'n.json', '--out', 'o.json', '--recheck-R', '20'])).toMatchObject({ ok: false, error: expect.stringMatching(/только вместе с --recheck/) });
    expect(parseOpsArgs(['optimize', 'n.json', '--out', 'o.json', '--recheck', '0'])).toMatchObject({ ok: false, error: expect.stringMatching(/--recheck: нужно ≥ 1/) });
    expect(parseOpsArgs(['optimize', 'n.json', '--out', 'o.json', '--recheck', '2', '--recheck-R', '1'])).toMatchObject({ ok: false, error: expect.stringMatching(/--recheck-R: нужно ≥ 2/) });
    expect(parseOpsArgs(['optimize', 'n.json', '--out', 'o.json', '--recheck', '1.5'])).toMatchObject({ ok: false, error: expect.stringMatching(/целое/) });
    expect(parseOpsArgs(['scenes', 's.json', '--template', 't.json', '--out', 'o.json', '--recheck', '2'])).toMatchObject({ ok: false, error: expect.stringMatching(/только для ops optimize/) });
  });

  it('флаги: только у optimize, SLO парой, доля в (0; 1]', () => {
    expect(parseOpsArgs(['optimize', 'n.json', '--out', 'o.json', '--slo-within', '10', '--slo-share', '0.9']).ok).toBe(true);
    expect(parseOpsArgs(['optimize', 'n.json', '--out', 'o.json', '--slo-within', '10'])).toMatchObject({ ok: false, error: expect.stringMatching(/парой/) });
    expect(parseOpsArgs(['optimize', 'n.json', '--out', 'o.json', '--slo-within', '10', '--slo-share', '1.5'])).toMatchObject({ ok: false, error: expect.stringMatching(/доля/) });
    expect(parseOpsArgs(['optimize', 'n.json', '--out', 'o.json', '--slo-within', '0', '--slo-share', '0.5'])).toMatchObject({ ok: false, error: expect.stringMatching(/срок > 0/) });
    expect(parseOpsArgs(['run', 'n.json', '--out', 'o.json', '--slo-within', '10', '--slo-share', '0.9'])).toMatchObject({ ok: false, error: expect.stringMatching(/только для ops optimize/) });
  });
});
