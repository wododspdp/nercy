/** Values move to a new log's nodes only on confirmation. */
import { describe, it, expect } from 'vitest';
import { estimateFromLog, netFromEstimates } from './estimate-from-log.js';
import type { LogRecord } from './import-log.js';
import { layerKey } from './layers/types.js';
import { keepNetTargets } from './layers/system.js';
import { proposeRemap, applyRemap } from './log-remap.js';

function logOf(nodes: Array<{ node: string; n: number }>): LogRecord[] {
  const out: LogRecord[] = [];
  for (const { node, n } of nodes) {
    for (let k = 0; k < n; k++) {
      const arrival = k * 10 + (k % 3);
      const start = arrival + 0.5;
      const svc = 1 + (k % 4) * 0.1;
      out.push({ node, arrival, start, end: start + svc, service: svc, lead: start + svc - arrival, censored: false });
    }
  }
  return out;
}
const netOf = (nodes: Array<{ node: string; n: number }>) => netFromEstimates(estimateFromLog(logOf(nodes), { seed: 11, bootstrapResamples: 30 })).net;

describe('Ф9 R8: повторный импорт лога — сопоставление', () => {
  const old = netOf([{ node: 'Приёмка', n: 40 }, { node: 'Сборка', n: 30 }, { node: 'Упаковка', n: 20 }]);
  // in the new log the assembly step is renamed and a handover step is added
  const neu = netOf([{ node: 'Приёмка', n: 40 }, { node: 'Сборка изделий', n: 30 }, { node: 'Упаковка', n: 20 }, { node: 'Выдача', n: 10 }]);
  const sys = 'net:Цех';
  const values = {
    [layerKey(sys, 'finance', 'Приёмка')]: { unitCost: 1 },
    [layerKey(sys, 'finance', 'Сборка')]: { unitCost: 2 },
    [layerKey(sys, 'finance', 'Упаковка')]: { unitCost: 3 },
  };

  it('предложение по имени узла лога; переименованный — без пары с обеих сторон', () => {
    const p = proposeRemap(old, neu);
    expect(p.pairs.map((x) => `${x.from}→${x.to}`)).toEqual(['Приёмка→Приёмка', 'Упаковка→Упаковка']);
    expect(p.orphanOld).toEqual(['Сборка']);
    expect(p.newOnly).toEqual(['Выдача', 'Сборка изделий']);
  });

  it('DoD: значения переезжают только по подтверждению; неподтверждённое — сирота', () => {
    // the person confirmed only the assembly-step rename
    const moved = applyRemap(values, sys, [{ from: 'Сборка', to: 'Сборка изделий' }], neu);
    const kept = keepNetTargets(moved, sys, neu);
    expect(kept[layerKey(sys, 'finance', 'Сборка изделий')]).toEqual({ unitCost: 2 });
    expect(kept[layerKey(sys, 'finance', 'Сборка')]).toBeUndefined();
    // without confirmation nothing moved
    const none = keepNetTargets(applyRemap(values, sys, [], neu), sys, neu);
    expect(none[layerKey(sys, 'finance', 'Сборка изделий')]).toBeUndefined();
  });

  it('обмен A↔B одним проходом не сливает; две пары в одну цель и цель вне сети — громко', () => {
    const sw = applyRemap(values, sys, [{ from: 'Приёмка', to: 'Упаковка' }, { from: 'Упаковка', to: 'Приёмка' }], neu);
    expect(sw[layerKey(sys, 'finance', 'Приёмка')]).toEqual({ unitCost: 3 });
    expect(sw[layerKey(sys, 'finance', 'Упаковка')]).toEqual({ unitCost: 1 });
    expect(() => applyRemap(values, sys, [{ from: 'Приёмка', to: 'Выдача' }, { from: 'Сборка', to: 'Выдача' }], neu)).toThrow(/две пары/);
    expect(() => applyRemap(values, sys, [{ from: 'Сборка', to: 'Нету' }], neu)).toThrow(/нет в новой сети/);
    expect(() => proposeRemap({ ...old, provenance: undefined }, neu)).toThrow(/не из лога/);
  });
});

describe('Ф9 R8: пара — по имени узла лога, даже если id сменился', () => {
  it('старый id «S1», новый «Приёмка» — одно имя в логе → пара S1 → Приёмка', () => {
    const mk = (id: string) => ({
      source: { lambda: 1, cv: 1 },
      stations: [{ id, serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
      provenance: { kind: 'log-import' as const, records: 10, window: { from: 0, to: 1 }, stations: [{ id, logNode: 'Приёмка', records: 10 }], assumptions: [], diagnoses: [] },
    });
    const p = proposeRemap(mk('S1') as never, mk('Приёмка') as never);
    expect(p.pairs).toEqual([{ from: 'S1', to: 'Приёмка', logNode: 'Приёмка' }]);
    expect(p.orphanOld).toEqual([]);
  });
});

describe('ревью Ф9: значения рёбер переносятся по обоим концам', () => {
  it('S1>S2 при парах S1→T1, S2→T2 становится T1>T2', async () => {
    const { edgeTargetId } = await import('./layers/system.js');
    const newNet = { source: { lambda: 1, cv: 1 }, stations: ['T1', 'T2'].map((id) => ({ id, serviceMean: 1, serviceCv: 1, servers: 1, out: [] })) } as never;
    const v = { [layerKey('net:A', 'flow', edgeTargetId('S1', 'S2'))]: { x: 1 } };
    const out = applyRemap(v, 'net:A', [{ from: 'S1', to: 'T1' }, { from: 'S2', to: 'T2' }], newNet);
    expect(Object.keys(out)).toEqual([layerKey('net:A', 'flow', edgeTargetId('T1', 'T2'))]);
  });
});
