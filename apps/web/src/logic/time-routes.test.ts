/**
 * Time windows on edges (app side): conversion to the engine, lossless import/export,
 * garbage is rejected loudly, the pre-run check (same as the engine's, at the node), merge and removal,
 * the analytics refuses, the run sees routing by the hour.
 */
import { describe, it, expect } from 'vitest';
import {
  toNetworkCfg, exportSandbox, importSandbox, validateSandbox, analyticOverlay, addStation, addBranch,
  removeStationBlockReason, SANDBOX_SINK, type SandboxNet,
} from './sandbox.js';
import { opsRunScene } from '../cli/ops-run.js';

const NIGHT = { period: 24, windows: [[22, 6]] as Array<[number, number]> };
const DAY = { period: 24, windows: [[6, 22]] as Array<[number, number]> };
const net = (dayWin = DAY): SandboxNet => ({
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'GATE', serviceMean: 0.1, serviceCv: 1, servers: 3, out: [{ to: 'NIGHT', prob: 0.5, when: NIGHT }, { to: 'DAY', prob: 0.5, when: dayWin }] },
    { id: 'NIGHT', serviceMean: 0.2, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'DAY', serviceMean: 0.2, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});
const errors = (n: SandboxNet) => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => `${i.where}: ${i.text}`);

describe('У8 (приложение): маршрут по времени', () => {
  it('едет в движок; импорт/экспорт без потерь; валидная сеть — без ошибок', () => {
    const gate = toNetworkCfg(net()).nodes.find((n) => n.id === 'GATE') as { out: Array<{ when?: unknown }> };
    expect(gate.out.map((e) => e.when)).toEqual([NIGHT, DAY]);
    expect(importSandbox(exportSandbox(net())).net.stations[0]!.out.map((e) => e.when)).toEqual([NIGHT, DAY]);
    expect(errors(net())).toEqual([]);
  });

  it('мусор — громкий отказ импорта', () => {
    const j = JSON.parse(exportSandbox(net())) as { net: { stations: Array<{ out: Array<Record<string, unknown>> }> } };
    j.net.stations[0]!.out[0]!['when'] = { period: 24, windows: '22-6' };
    expect(() => importSandbox(JSON.stringify(j))).toThrow(/\.when — нужно/);
  });

  it('дыра во времени — ошибка до кнопки у узла', () => {
    expect(errors(net({ period: 24, windows: [[8, 22]] }))).toEqual([expect.stringMatching(/^GATE: узел «GATE»: в момент ≈7 \(цикл 24\) некуда идти/)]);
  });

  it('вставка шага (склейка дублей) окна не теряет; ветка-копия их несёт; удаление шага с окнами — остановлено', () => {
    const n = net();
    n.stations[0]!.out.push({ to: SANDBOX_SINK, prob: 0 }, { to: SANDBOX_SINK, prob: 0 });
    const g = addStation(n, null).stations[0]!;
    expect(g.out.filter((e) => e.when !== undefined).map((e) => e.when)).toEqual([NIGHT, DAY]);
    const b = addBranch(net(), 'GATE').stations.find((s) => s.id === 'GATE')!;
    expect(b.out.filter((e) => e.when !== undefined)).toHaveLength(2);
    expect(removeStationBlockReason(net(), 'NIGHT')).toMatch(/окна времени/);
  });

  it('два ребра в ОДНУ цель с разными окнами — не склеиваются в одно (иначе окно одного потерялось бы)', () => {
    const n = net();
    n.stations[0]!.out = [
      { to: 'NIGHT', prob: 0.5, when: NIGHT }, { to: 'NIGHT', prob: 0.5, when: DAY },
      { to: SANDBOX_SINK, prob: 0 }, { to: SANDBOX_SINK, prob: 0 },
    ];
    const g = addStation(n, null).stations[0]!;
    expect(g.out.filter((e) => e.to === 'NIGHT').map((e) => e.when)).toEqual([NIGHT, DAY]);
  });

  it('аналитика честно отказывает', () => {
    expect(analyticOverlay(net()).unavailable).toMatch(/окнами времени/);
  });

  it('прогон: ночной шаг получает ≈ 8/24 потока', async () => {
    const { code, doc } = await opsRunScene(exportSandbox(net()), 't.json', { net: 't.json', out: '-', full: false, replications: 3, seed: 3, warmup: 48, horizon: 24 * 200 });
    expect(code).toBe(0);
    const served = (id: string) => doc.result!.perStation!.find((s) => s.id === id)!.served;
    expect(Math.abs(served('NIGHT') / (served('NIGHT') + served('DAY')) - 8 / 24)).toBeLessThan(0.02);
  });
});
