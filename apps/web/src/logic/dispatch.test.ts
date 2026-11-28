/**
 * Work dispatch mode of a pool station (app side): conversion to the engine, lossless import/export,
 * garbage is rejected loudly, the pre-run check is the same as in the engine, the run sees the mode.
 */
import { describe, it, expect } from 'vitest';
import { toNetworkCfg, exportSandbox, importSandbox, validateSandbox, addStation, makeParallel, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';
import { opsRunScene } from '../cli/ops-run.js';

const net = (dispatch?: SandboxNet['stations'][number]['dispatch']): SandboxNet => ({
  source: { lambda: 1, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1.2, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }], ...(dispatch ? { dispatch } : {}) }],
  resources: [{ id: 'A', skills: { S: 1 } }, { id: 'B', skills: { S: 1 } }],
});
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => `${i.where}: ${i.text}`);

describe('У7 (приложение): раздача работы', () => {
  it('едет в движок; импорт/экспорт без потерь; правка копии не трогает исходную', () => {
    const n = net({ mode: 'owner', shares: { A: 0.5, B: 0.5 } });
    const st = toNetworkCfg(n).nodes.find((x) => x.id === 'S') as { dispatch?: unknown };
    expect(st.dispatch).toEqual({ mode: 'owner', shares: { A: 0.5, B: 0.5 } });
    expect(importSandbox(exportSandbox(n)).net.stations[0]!.dispatch).toEqual({ mode: 'owner', shares: { A: 0.5, B: 0.5 } });
    const pri = net({ mode: 'priority', order: ['B', 'A'] });
    const next = addStation(pri, 'S');
    (next.stations[0]!.dispatch as { order: string[] }).order.push('X');
    expect(pri.stations[0]!.dispatch).toEqual({ mode: 'priority', order: ['B', 'A'] });
  });

  it('мусор — громкий отказ импорта', () => {
    const j = JSON.parse(exportSandbox(net())) as { net: { stations: Array<Record<string, unknown>> } };
    j.net.stations[0]!['dispatch'] = { mode: 'priority', order: 'A,B' };
    expect(() => importSandbox(JSON.stringify(j))).toThrow(/dispatch — /);
  });

  it('проверка до кнопки — та же, что в движке, и у станции', () => {
    expect(errors(net({ mode: 'priority', order: ['X'] }))).toEqual([expect.stringMatching(/^S: .*«X» нет среди людей с навыком/)]);
    const capped = net({ mode: 'owner', shares: { A: 1 } }); capped.stations[0]!.inputCap = 3;
    expect(errors(capped).join(' | ')).toMatch(/конечном буфере/);
    expect(errors(net({ mode: 'owner', shares: { A: 1, B: 1 } }))).toEqual([]);
  });

  it('прогон видит режим: «ждать своего» дольше, чем «любой свободный»', async () => {
    const opts = { out: '-', full: false, replications: 4, seed: 11, warmup: 200, horizon: 20200 } as const;
    const any = await opsRunScene(exportSandbox(net()), 'a.json', { net: 'a.json', ...opts });
    const own = await opsRunScene(exportSandbox(net({ mode: 'owner', shares: { A: 1, B: 1 } })), 'o.json', { net: 'o.json', ...opts });
    expect(any.code).toBe(0); expect(own.code).toBe(0);
    const wq = (d: typeof any) => d.doc.result!.perStation!.find((s) => s.id === 'S')!.wq;
    // core references: M/M/2 ≈ 0.675, two M/M/1 ≈ 1.8
    expect(wq(own)).toBeGreaterThan(wq(any) * 2);
  });
});

describe('У7: находки ревью (приложение)', () => {
  it('LOW: копия станции (параллельно) — свой объект режима', () => {
    const p = makeParallel(net({ mode: 'priority', order: ['A', 'B'] }), 'S');
    const [a, b] = p.stations.filter((s) => s.dispatch !== undefined);
    expect(a!.dispatch).toEqual(b!.dispatch);
    expect(a!.dispatch).not.toBe(b!.dispatch);
  });

  it('LOW: снятие пула со станции убирает режим раздачи (иначе висящая ошибка без способа убрать)', () => {
    const st = useSandboxStore.getState();
    st.loadVariantNet(net({ mode: 'priority', order: ['A', 'B'] }), {}, 'тест');
    useSandboxStore.getState().setStationPooled('S', false);
    expect(useSandboxStore.getState().net.stations[0]!.dispatch).toBeUndefined();
  });
});
