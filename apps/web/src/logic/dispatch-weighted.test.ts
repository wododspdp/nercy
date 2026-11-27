/**
 * The "random idle by weights" mode of a pool step (app side): it reaches the engine, import/export is
 * lossless, garbage is rejected loudly, the pre-run check and the linter (L100) are the same as in the engine; the package schema
 * knows the shape; "directions" clean the weights of removed performers; an `ops run` shows the share.
 */
import { describe, it, expect } from 'vitest';
import { toNetworkCfg, exportSandbox, importSandbox, validateSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { directionVariants } from './directions.js';
import { opsRunScene } from '../cli/ops-run.js';
import { migrate } from '../contract/migrate.js';
import { checkPackageShape } from '../contract/validate.js';
import { lintPackage } from '../contract/lint.js';

const net = (dispatch?: SandboxNet['stations'][number]['dispatch'], gapRate = 0.02): SandboxNet => ({
  source: { lambda: gapRate, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }], ...(dispatch ? { dispatch } : {}) }],
  resources: [{ id: 'A', skills: { S: 1 } }, { id: 'B', skills: { S: 1 } }],
});
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => `${i.where}: ${i.text}`);
const W = { mode: 'weighted', weights: { B: 3 } } as const;
const pkgOf = (n: SandboxNet): unknown => migrate(JSON.parse(exportSandbox(n)), { packageId: 'b273', createdAt: '2026-11-25T00:00:00Z' });

describe('Б-273 (приложение): случайный свободный по весам', () => {
  it('едет в движок; импорт/экспорт без потерь (с порядком и без)', () => {
    const st = toNetworkCfg(net(W)).nodes.find((x) => x.id === 'S') as { dispatch?: unknown };
    expect(st.dispatch).toEqual(W);
    expect(importSandbox(exportSandbox(net(W))).net.stations[0]!.dispatch).toEqual(W);
    const wo: SandboxNet['stations'][number]['dispatch'] = { mode: 'weighted', weights: { B: 2 }, order: ['A'] };
    expect(importSandbox(exportSandbox(net(wo))).net.stations[0]!.dispatch).toEqual(wo);
  });

  it('мусор — громкий отказ импорта', () => {
    for (const bad of [{ mode: 'weighted' }, { mode: 'weighted', weights: { A: '2' } }, { mode: 'weighted', weights: {}, order: 'A' }]) {
      const j = JSON.parse(exportSandbox(net())) as { net: { stations: Array<Record<string, unknown>> } };
      j.net.stations[0]!['dispatch'] = bad;
      expect(() => importSandbox(JSON.stringify(j))).toThrow(/dispatch — .*weighted/);
    }
  });

  it('проверка до кнопки и линтер — те же, что в движке', () => {
    expect(errors(net({ mode: 'weighted', weights: { X: 1 } }))).toEqual([expect.stringMatching(/^S: .*«X» нет среди людей с навыком/)]);
    expect(errors(net({ mode: 'weighted', weights: { A: -1 } })).join(' | ')).toMatch(/вес «A» = -1/);
    expect(errors(net(W))).toEqual([]);
    const lint = lintPackage(pkgOf(net({ mode: 'weighted', weights: { A: 0, B: 0 } })));
    expect(lint.issues.filter((i) => i.code === 'L100_MODEL_ERROR').map((i) => i.text).join(' | ')).toMatch(/вес 0/);
    expect(lintPackage(pkgOf(net(W))).issues.filter((i) => i.level === 'error')).toEqual([]);
  });

  it('схема пакета: форма weighted принята, вес < 0 и лишнее поле — отказ формы', () => {
    expect(checkPackageShape(pkgOf(net(W)))).toEqual({ ok: true });
    const neg = pkgOf(net(W)) as { model: { stations: Array<{ dispatch: { weights: Record<string, number> } }> } };
    neg.model.stations[0]!.dispatch.weights['B'] = -1;
    expect(checkPackageShape(neg).ok).toBe(false);
    const extra = pkgOf(net(W)) as { model: { stations: Array<{ dispatch: Record<string, unknown> }> } };
    extra.model.stations[0]!.dispatch['shares'] = { A: 1 };
    expect(checkPackageShape(extra).ok).toBe(false);
  });

  it('направления: ушедший из пула уходит и из весов', () => {
    const n = net({ mode: 'weighted', weights: { A: 2, B: 3, AI: 5 } });
    n.resources!.push({ id: 'AI', skills: { S: 1 }, executorType: 'agent', agent: {} } as never);
    expect(errors(n)).toEqual([]);
    const v = directionVariants(n);
    if (typeof v === 'string') throw new Error(v);
    expect(v.people.stations[0]!.dispatch).toEqual({ mode: 'weighted', weights: { A: 2, B: 3 } });
  });

  it('ревью калибровки п.7: все оставшиеся люди в порядке — порядок A→B сохранён (priority), а не снят вместе с режимом', async () => {
    const n = net({ mode: 'weighted', weights: { AI: 5 }, order: ['B', 'AI', 'A'] });
    n.resources!.push({ id: 'AI', skills: { S: 1 }, executorType: 'agent', agent: {} } as never);
    expect(errors(n)).toEqual([]);
    const v = directionVariants(n);
    if (typeof v === 'string') throw new Error(v);
    expect(v.people.stations[0]!.dispatch).toEqual({ mode: 'priority', order: ['B', 'A'] });
    expect(errors(v.people)).toEqual([]);
    // those left outside the order have weight 0 — no draw, and the order is preserved too
    const z = net({ mode: 'weighted', weights: { A: 0, AI: 5 }, order: ['B'] });
    z.resources!.push({ id: 'AI', skills: { S: 1 }, executorType: 'agent', agent: {} } as never);
    const vz = directionVariants(z);
    if (typeof vz === 'string') throw new Error(vz);
    expect(vz.people.stations[0]!.dispatch).toEqual({ mode: 'priority', order: ['B'] });
    // the order B→A changes the run outcome: in an almost empty system B does almost everything (without the mode — A)
    const opts = { out: '-', full: false, replications: 2, seed: 11, warmup: 200, horizon: 20200 } as const;
    const r = await opsRunScene(exportSandbox(v.people), 'p.json', { net: 'p.json', ...opts });
    expect(r.code).toBe(0);
    const pr = r.doc.result!.perResource! as Array<{ id: string; served: number }>;
    expect(pr.find((p) => p.id === 'B')!.served / pr.reduce((a, p) => a + p.served, 0)).toBeGreaterThan(0.95);
  });

  it('прогон видит режим: доля B ≈ 3/4 при почти пустой системе; без режима — почти ноль', async () => {
    const opts = { out: '-', full: false, replications: 4, seed: 11, warmup: 200, horizon: 50200 } as const;
    const share = (d: Awaited<ReturnType<typeof opsRunScene>>): number => {
      const pr = d.doc.result!.perResource! as Array<{ id: string; served: number }>;
      return pr.find((p) => p.id === 'B')!.served / pr.reduce((a, p) => a + p.served, 0);
    };
    const any = await opsRunScene(exportSandbox(net()), 'a.json', { net: 'a.json', ...opts });
    const w = await opsRunScene(exportSandbox(net(W)), 'w.json', { net: 'w.json', ...opts });
    expect(any.code).toBe(0); expect(w.code).toBe(0);
    expect(share(any)).toBeLessThan(0.05);
    expect(Math.abs(share(w) - 0.75)).toBeLessThan(0.04);
  });
});
