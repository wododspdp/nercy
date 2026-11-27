/**
 * `ops slow` — the "train / replace the slow one" variant and a lever with a price. The model is a pool with a slow
 * person; the target is the peers' median; the comparison is a real `ops compare` (the same path the owner uses).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsSlowApply, parseSlowArgs } from './ops-slow.js';
import { opsMain } from './ops-run.js';
import { importSandbox, exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { paramValue } from '../logic/param-marks.js';
import { migrate } from '../contract/migrate.js';
import { checkPackageShape } from '../contract/validate.js';

const net = (): SandboxNet => ({
  source: { lambda: 1.6, cv: 1 },
  stations: [
    { id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'T', prob: 1 }], dispatch: { mode: 'priority', order: ['C', 'A', 'B'] } },
    { id: 'T', serviceMean: 0.2, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [
    { id: 'A', skills: { S: 1, T: 1 } },
    { id: 'B', skills: { S: 1.2 } },
    { id: 'C', label: 'Сева', skills: { S: 0.4, T: 0.5 }, skillCv: { S: 1.5 }, rate: 300 },
  ],
});
const res = (text: string) => importSandbox(text).net.resources!;

describe('U2-П2: ops slow', () => {
  it('train: медленный по умолчанию — C; цель — медиана коллег (1 и 1,2 → 1,1); остальное как было; разброс — сказано', () => {
    const r = opsSlowApply(exportSandbox(net()), { step: 'S' });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    expect(r.change).toMatchObject({ person: 'C', from: 0.4, to: 1.1, mode: 'train' });
    const c = res(r.text!).find((x) => x.id === 'C')!;
    expect(c.skills).toEqual({ S: 1.1, T: 0.5 });
    expect(c.skillCv).toEqual({ S: 1.5 });
    expect(r.warnings.join('\n')).toMatch(/меняет темп, не разброс/);
    expect(r.warnings.join('\n')).toMatch(/ДОПУЩЕНИЕ/);
  });

  it('replace: новый человек C-new с медианой коллег на КАЖДОМ шаге; смены/ставка — те же; ссылки раздачи переписаны', () => {
    const r = opsSlowApply(exportSandbox(net()), { step: 'S', mode: 'replace' });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    const n = importSandbox(r.text!).net;
    expect(n.resources!.map((x) => x.id)).toEqual(['A', 'B', 'C-new']);
    const c = n.resources![2]!;
    expect(c.skills).toEqual({ S: 1.1, T: 1 }); // there is one peer at T (A ×1)
    expect(c.rate).toBe(300);
    expect(c.skillCv).toBeUndefined();
    expect(c.label).toBe('замена «Сева»');
    expect(n.stations[0]!.dispatch).toEqual({ mode: 'priority', order: ['C-new', 'A', 'B'] });
  });

  it('отказы: шаг своими людьми, один человек, не медленнее цели, нет человека, replace с рычагом', () => {
    const own: SandboxNet = { source: { lambda: 1, cv: 1 }, stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    expect(opsSlowApply(exportSandbox(own), { step: 'S' }).errors[0]).toMatch(/своими людьми .* --to-pool/);
    expect(opsSlowApply(exportSandbox(net()), { step: 'T', person: 'A', to: 0.9 }).errors[0]).toMatch(/не медленнее цели/);
    expect(opsSlowApply(exportSandbox(net()), { step: 'S', person: 'Z' }).errors[0]).toMatch(/«Z» нет среди людей шага/);
    expect(opsSlowApply(exportSandbox(net()), { step: 'S', mode: 'replace', asLever: 10 }).errors[0]).toMatch(/только для --mode train/);
    const solo = net(); solo.resources = [solo.resources![0]!]; delete solo.stations[0]!.dispatch;
    expect(opsSlowApply(exportSandbox(solo), { step: 'T' }).errors[0]).toMatch(/1 чел\. — медленного не с кем сравнить/);
  });

  it('--as-lever: рычаг в net.levers с заданной ценой, правка — person.C.skill.S; сама модель не тронута', () => {
    const r = opsSlowApply(exportSandbox(net()), { step: 'S', asLever: 50 });
    const n = importSandbox(r.text!).net;
    expect(n.levers).toEqual([{ id: 'train-slow-C-S', label: expect.stringMatching(/обучить «Сева»/), cost: 50, ops: [{ set: 'person.C.skill.S', value: 1.1 }] }]);
    expect(paramValue(n, 'person.C.skill.S')).toBe(0.4);
  });

  it('пакет 1.0: допущение slow-train-C-S с путём, форма пакета по контракту', () => {
    const pkg = JSON.stringify(migrate(JSON.parse(exportSandbox(net())), { packageId: 'p', createdAt: '2026-11-26T00:00:00Z' }));
    const r = opsSlowApply(pkg, { step: 'S' });
    const out = JSON.parse(r.text!) as { assumptions: Array<{ id: string; paths?: string[] }> };
    expect(out.assumptions.find((a) => a.id === 'slow-train-C-S')!.paths).toEqual(['person.C.skill.S']);
    expect(checkPackageShape(out).ok).toBe(true);
  });

  it('аргументы', () => {
    expect(parseSlowArgs(['slow', 'm.json', '--step', 'S', '--out', 'v.json', '--to', '1.5', '--mode', 'replace'])).toEqual({ ok: true, file: 'm.json', out: 'v.json', opts: { step: 'S', to: 1.5, mode: 'replace' } });
    expect(parseSlowArgs(['slow', 'm.json', '--out', 'v.json'])).toMatchObject({ ok: false, error: expect.stringMatching(/нужен --step/) });
    expect(parseSlowArgs(['slow', 'm.json', '--step', 'S', '--out', 'v.json', '--to', '-1'])).toMatchObject({ ok: false });
    expect(parseSlowArgs(['slow', 'm.json', '--step', 'S', '--out', 'v.json', '--mode', 'fire'])).toMatchObject({ ok: false, error: expect.stringMatching(/train \| replace/) });
  });

  it('сквозной: ops slow → ops compare — обученный медленный сокращает ожидание (вариант лучше базы)', async () => {
    const d = mkdtempSync(join(tmpdir(), 'slow-'));
    writeFileSync(join(d, 'base.json'), exportSandbox(net()));
    const log: string[] = [];
    expect(await opsMain(['slow', join(d, 'base.json'), '--step', 'S', '--out', join(d, 'v.json')], (s) => log.push(s), () => {})).toBe(0);
    expect(res(readFileSync(join(d, 'v.json'), 'utf-8')).find((x) => x.id === 'C')!.skills['S']).toBe(1.1);
    const out: string[] = [];
    const code = await opsMain(['compare', join(d, 'base.json'), join(d, 'v.json'), '--out', '-', '--metric', 'leadMean', '--R', '10', '--warmup', '100', '--horizon', '2100'], () => {}, (s) => out.push(s));
    expect(code).toBe(0);
    const doc = JSON.parse(out.join('')) as { result: { rows: Array<{ mean: number; verdict?: string }> } };
    const [b, v] = doc.result.rows;
    expect(v!.mean).toBeLessThan(b!.mean);
    expect(v!.verdict).toBe('better');
  }, 240_000);
});
