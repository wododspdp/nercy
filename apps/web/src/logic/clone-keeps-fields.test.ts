/**
 * Editing the diagram ("＋ step", "＋ branch", deletion, assembly) used to silently erase number marks,
 * prices and the time unit, levers, fitting and optimizer targets — `cloneNet` did not copy them.
 */
import { describe, it, expect } from 'vitest';
import { addStation, addBranch, removeStation, makeParallel, defaultSandboxNet, type SandboxNet } from './sandbox.js';

const KEPT = ['params', 'costs', 'levers', 'calibration', 'optimize'] as const;

function rich(): SandboxNet {
  const base = defaultSandboxNet();
  return {
    ...base,
    params: { 'S1.servers': { tag: 'measured', lo: 1, hi: 3 } },
    costs: { unitsPerWeek: 40 } as never,
    levers: [{ id: 'L1' }] as never,
    calibration: { targets: [] } as never,
    optimize: { budget: 5 } as never,
  };
}

describe('правка схемы не теряет поля сети', () => {
  const net = rich();
  const first = net.stations[0]!.id;
  const ops: Array<[string, (n: SandboxNet) => SandboxNet]> = [
    ['＋ шаг', (n) => addStation(n, first)],
    ['＋ шаг в начало', (n) => addStation(n, null)],
    ['＋ ветка', (n) => addBranch(n, first)],
    // delete ANOTHER step: the marks of the deleted step go away on purpose
    ['удалить шаг', (n) => { const two = addStation(n, first); return removeStation(two, two.stations.find((s) => s.id !== first)!.id); }],
    ['сборка', (n) => makeParallel(n, first, 2)],
  ];
  for (const [name, op] of ops) {
    it(name, () => {
      const out = op(net);
      expect(out).not.toBe(net);
      // assembly adds the copy's marks — the original ones must stay as they were
      for (const k of KEPT) expect(out[k], `${name}: ${k}`).toMatchObject(net[k] as object);
    });
  }

  it('копия глубокая: правка копии не трогает исходную', () => {
    const out = addStation(net, first);
    out.params!['S1.servers']!.lo = 2;
    (out.costs as unknown as { unitsPerWeek: number }).unitsPerWeek = 1;
    expect(net.params!['S1.servers']!.lo).toBe(1);
    expect((net.costs as unknown as { unitsPerWeek: number }).unitsPerWeek).toBe(40);
  });
});
