/**
 * Locks on composite blocks:
 *   • a block expands into primitives BIT FOR BIT like a manual assembly (the engine config hash and the run result);
 *   • a library with versions: a use takes its own version;
 *   • a broken block is caught by the linter with exactly its own code (L018 / L019 / L020), and the expanded model — by the same checks
 *     as a manual one (L008 on a block node).
 */
import { describe, it, expect } from 'vitest';
import { hashNetwork } from '@ops/core';
import { toNetworkCfg, exportSandbox, type SandboxNet } from '../logic/sandbox.js';
import { lintPackage } from './lint.js';
import { expandBlocks } from './blocks.js';
import { unmigrate, type ModelPackage } from './migrate.js';
import { opsRunScene, type OpsRunArgs } from '../cli/ops-run.js';

const RUN: OpsRunArgs = { net: 'n.json', out: '-', full: false, seed: 7, replications: 3, warmup: 50, horizon: 1500 };

const TRIAGE_1 = {
  id: 'triage', version: '1.0.0', label: 'Разбор', entry: 'A',
  nodes: [
    { id: 'A', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.7 }, { to: '@exit', prob: 0.3 }] },
    { id: 'B', serviceMean: 0.2, serviceCv: 0.5, servers: 2, out: [{ to: '@exit', prob: 0.9 }, { to: 'SINK', prob: 0.1 }] },
  ],
};
const TRIAGE_2 = { ...structuredClone(TRIAGE_1), version: '1.1.0', nodes: TRIAGE_1.nodes.map((n) => (n.id === 'A' ? { ...n, serviceMean: 0.15 } : n)) };

function pkgWith(over: { blocks?: unknown[]; uses?: unknown[]; stations?: unknown[] } = {}): ModelPackage {
  return {
    kind: 'ops-architect/model-package', contractVersion: '1.0.0',
    manifest: { packageId: 'blocks', createdAt: '2026-11-21T00:00:00Z', hashes: { model: 'sha256:' + '0'.repeat(64), parameters: 'sha256:' + '0'.repeat(64) } },
    model: {
      timeUnit: 'hour',
      source: { lambda: 1, cv: 1, route: 'S0' },
      stations: (over.stations ?? [
        { id: 'S0', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: 'T1', prob: 1 }] },
        { id: 'END', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      ]) as never,
      blockUses: (over.uses ?? [
        { id: 'T1', block: 'triage', version: '1.0.0', out: [{ to: 'T2', prob: 1 }] },
        { id: 'T2', block: 'triage', version: '1.1.0', out: [{ to: 'END', prob: 0.6 }, { to: 'SINK', prob: 0.4 }] },
      ]),
    },
    blocks: over.blocks ?? [TRIAGE_1, TRIAGE_2],
    parameters: {},
    assumptions: [],
  } as unknown as ModelPackage;
}

/** A manual assembly by the rule from the blocks.ts header — independent of expandBlocks. */
function manual(): SandboxNet {
  return {
    source: { lambda: 1, cv: 1, route: 'S0' },
    stations: [
      { id: 'S0', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: 'T1/A', prob: 1 }] },
      { id: 'END', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'T1/A', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: 'T1/B', prob: 0.7 }, { to: 'T2/A', prob: 0.3 * 1 }] },
      { id: 'T1/B', serviceMean: 0.2, serviceCv: 0.5, servers: 2, out: [{ to: 'T2/A', prob: 0.9 * 1 }, { to: 'SINK', prob: 0.1 }] },
      { id: 'T2/A', serviceMean: 0.15, serviceCv: 1, servers: 1, out: [{ to: 'T2/B', prob: 0.7 }, { to: 'END', prob: 0.3 * 0.6 }, { to: 'SINK', prob: 0.3 * 0.4 }] },
      // at T2/B "SINK" comes both from @exit (0.9·0.4) and by its own edge (0.1) — one target, the shares add up
      { id: 'T2/B', serviceMean: 0.2, serviceCv: 0.5, servers: 2, out: [{ to: 'END', prob: 0.9 * 0.6 }, { to: 'SINK', prob: 0.9 * 0.4 + 0.1 }] },
    ],
  } as SandboxNet;
}

const codes = (p: unknown): string[] => [...new Set(lintPackage(p).issues.filter((i) => i.level === 'error').map((i) => i.code))].sort();

describe('П1.7: составные блоки', () => {
  it('блок разворачивается бит-в-бит как ручная сборка: хэш движка и результат прогона', async () => {
    const net = unmigrate(pkgWith()).net;
    expect(hashNetwork(toNetworkCfg(net))).toBe(hashNetwork(toNetworkCfg(manual())));
    expect(codes(pkgWith())).toEqual([]);
    const a = await opsRunScene(JSON.stringify(pkgWith()), 'p.json', RUN);
    const b = await opsRunScene(exportSandbox(manual()), 'm.json', RUN);
    expect(a.code, JSON.stringify(a.doc.errors)).toBe(0);
    expect(b.code).toBe(0);
    expect(a.doc.meta['netHash']).toBe(b.doc.meta['netHash']);
    const ra = JSON.stringify(a.doc.result); const rb = JSON.stringify(b.doc.result);
    expect(ra.length, 'результат прогона пуст — сравнивать нечего').toBeGreaterThan(500);
    expect(ra).toBe(rb);
  }, 120_000);

  it('библиотека с версиями: вызов берёт свою версию, другая версия — другая модель', () => {
    const net = unmigrate(pkgWith()).net;
    expect(net.stations.find((s) => s.id === 'T1/A')!.serviceMean).toBe(0.1);
    expect(net.stations.find((s) => s.id === 'T2/A')!.serviceMean).toBe(0.15);
    const both1 = pkgWith({ uses: [
      { id: 'T1', block: 'triage', version: '1.0.0', out: [{ to: 'T2', prob: 1 }] },
      { id: 'T2', block: 'triage', version: '1.0.0', out: [{ to: 'END', prob: 0.6 }, { to: 'SINK', prob: 0.4 }] },
    ] });
    expect(hashNetwork(toNetworkCfg(unmigrate(both1).net))).not.toBe(hashNetwork(toNetworkCfg(net)));
    // a package without uses — the same object (nothing to expand)
    const plain = pkgWith({ uses: [], stations: [{ id: 'S0', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }] });
    expect(expandBlocks(plain).pkg).toBe(plain);
  });

  it('битый блок — ровно своим кодом', () => {
    const cases: Array<[string, ModelPackage, string]> = [
      ['нет блока', pkgWith({ blocks: [TRIAGE_2] }), 'L018_BLOCK_UNKNOWN'],
      ['нет версии', pkgWith({ blocks: [TRIAGE_1] }), 'L018_BLOCK_UNKNOWN'],
      ['вход не узел', pkgWith({ blocks: [{ ...TRIAGE_1, entry: 'Z' }, TRIAGE_2] }), 'L019_BLOCK_BROKEN'],
      ['ребро вне блока', pkgWith({ blocks: [{ ...TRIAGE_1, nodes: [TRIAGE_1.nodes[0], { ...TRIAGE_1.nodes[1], out: [{ to: 'END', prob: 0.1 }, { to: '@exit', prob: 0.9 }] }] }, TRIAGE_2] }), 'L019_BLOCK_BROKEN'],
      ['нет @exit', pkgWith({ blocks: [{ ...TRIAGE_1, nodes: TRIAGE_1.nodes.map((n) => ({ ...n, out: [{ to: 'SINK', prob: 1 }] })) }, TRIAGE_2] }), 'L019_BLOCK_BROKEN'],
      ['узел повторяется', pkgWith({ blocks: [{ ...TRIAGE_1, nodes: [...TRIAGE_1.nodes, TRIAGE_1.nodes[1]] }, TRIAGE_2] }), 'L019_BLOCK_BROKEN'],
      ['версия в библиотеке дважды', pkgWith({ blocks: [TRIAGE_1, TRIAGE_1, TRIAGE_2] }), 'L019_BLOCK_BROKEN'],
      ['выходы вызова не в сумме 1', pkgWith({ uses: [
        { id: 'T1', block: 'triage', version: '1.0.0', out: [{ to: 'T2', prob: 1 }] },
        { id: 'T2', block: 'triage', version: '1.1.0', out: [{ to: 'END', prob: 0.6 }] },
      ] }), 'L019_BLOCK_BROKEN'],
      ['@exit с классами', pkgWith({ blocks: [{ ...TRIAGE_1, nodes: [{ ...TRIAGE_1.nodes[0], out: [{ to: 'B', prob: 0.7 }, { to: '@exit', prob: 0.3, tag: 'x' }] }, TRIAGE_1.nodes[1]] }, TRIAGE_2] }), 'L019_BLOCK_BROKEN'],
      ['вызов = имя шага', pkgWith({ uses: [
        { id: 'END', block: 'triage', version: '1.0.0', out: [{ to: 'SINK', prob: 1 }] },
      ], stations: [{ id: 'S0', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: 'END', prob: 1 }] }, { id: 'END', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }] }), 'L020_BLOCK_ID_CLASH'],
      ['шаг блока уже есть', pkgWith({ stations: [
        { id: 'S0', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: 'T1', prob: 1 }] },
        { id: 'END', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'T1/A', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      ] }), 'L020_BLOCK_ID_CLASH'],
      ['вызов повторяется', pkgWith({ uses: [
        { id: 'T1', block: 'triage', version: '1.0.0', out: [{ to: 'T2', prob: 1 }] },
        { id: 'T1', block: 'triage', version: '1.1.0', out: [{ to: 'END', prob: 1 }] },
      ] }), 'L020_BLOCK_ID_CLASH'],
    ];
    for (const [name, p, code] of cases) expect(codes(p), name).toEqual([code]);
    // the reason is its own (one error, not a neighbouring one under the same code)
    const why = (p: ModelPackage): string => lintPackage(p).issues.filter((i) => i.level === 'error').map((i) => i.text).join(' | ');
    expect(why(cases.find((c) => c[0] === 'узел повторяется')![1])).toMatch(/^блок «triage@1\.0\.0»: узел «B» повторяется$/);
    // no such version — the text names which versions exist
    const miss = lintPackage(pkgWith({ blocks: [TRIAGE_1] })).issues.find((i) => i.code === 'L018_BLOCK_UNKNOWN')!;
    expect(miss.text).toMatch(/есть версии: 1\.0\.0/);
    expect(miss.path).toBe('/model/blockUses/1/block');
  });

  it('раскрытая модель — те же проверки, что ручная: время 0 на узле блока = L008 с путём к шагу', () => {
    const bad = { ...TRIAGE_1, nodes: [{ ...TRIAGE_1.nodes[0], serviceMean: 0 }, TRIAGE_1.nodes[1]] };
    const r = lintPackage(pkgWith({ blocks: [bad, TRIAGE_2] }));
    const l8 = r.issues.filter((i) => i.code === 'L008_BAD_DISTRIBUTION');
    expect(l8.length).toBeGreaterThan(0);
    expect(l8[0]!.text).toContain('T1/A');
    expect(r.ok).toBe(false);
  });

  it('метки чисел шагов блока — обычные пути «вызов/узел.поле»', () => {
    const p = pkgWith();
    p.parameters['T1/A.serviceMean'] = { value: { kind: 'point', value: 0.5 }, source: 'expert', status: 'assumed', confidence: 'draft' };
    expect(codes(p)).toEqual(['L013_PARAM_MISMATCH']);
    p.parameters['T1/A.serviceMean'] = { value: { kind: 'point', value: 0.1 }, source: 'expert', status: 'assumed', confidence: 'draft' };
    expect(codes(p)).toEqual([]);
  });

  it('ops run: битый блок — отказ с кодом, а не исключение', async () => {
    const r = await opsRunScene(JSON.stringify(pkgWith({ blocks: [TRIAGE_1] })), 'p.json', RUN);
    expect(r.code).toBe(1);
    expect(r.doc.errors!.join(' ')).toMatch(/L018_BLOCK_UNKNOWN/);
  });
});
