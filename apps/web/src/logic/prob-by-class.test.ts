/**
 * A per-class edge share in the app: translation into the engine, validation before the run,
 * lossless import/export, step copy, a ban on deletions that corrupt shares, the analytics refusal.
 */
import { describe, it, expect } from 'vitest';
import {
  toNetworkCfg, exportSandbox, importSandbox, validateSandbox, analyticOverlay,
  makeParallel, addBranch, addStation, removeStationBlockReason, SANDBOX_SINK, type SandboxNet,
} from './sandbox.js';

const net = (pbcSenior: Record<string, number> = { P: 0.2, R: 0.7 }, pbcLine: Record<string, number> = { P: 0.8, R: 0.3 }): SandboxNet => ({
  source: { lambda: 0.5, cv: 1, classes: [{ id: 'P', share: 0.5, priority: 1 }, { id: 'R', share: 0.5, priority: 1 }] },
  stations: [
    { id: 'GATE', serviceMean: 0.2, serviceCv: 1, servers: 2, out: [
      { to: 'SENIOR', prob: 0.5, probByClass: pbcSenior },
      { to: 'LINE', prob: 0.5, probByClass: pbcLine },
    ] },
    { id: 'SENIOR', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'LINE', serviceMean: 0.5, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);

describe('У5 (приложение): своя доля ребра у класса', () => {
  it('едет в движок как есть', () => {
    const gate = toNetworkCfg(net()).nodes.find((n) => n.id === 'GATE') as { out: Array<{ to: string; probByClass?: unknown }> };
    expect(gate.out.map((e) => e.probByClass)).toEqual([{ P: 0.2, R: 0.7 }, { P: 0.8, R: 0.3 }]);
  });

  it('валидная сеть — без ошибок', () => {
    expect(errors(net())).toEqual([]);
  });

  it('проверка до прогона: опечатка, минус, противоречие со списком, сумма ≠ 1', () => {
    expect(errors(net({ X: 0.2, P: 0.2, R: 0.7 }))).toEqual(expect.arrayContaining([expect.stringMatching(/класса «X», а его у источника нет/)]));
    expect(errors(net({ P: -0.2, R: 0.7 }, { P: 1.2, R: 0.3 }))).toEqual(expect.arrayContaining([expect.stringMatching(/доля класса «P» = -0.2/)]));
    const contra = net();
    contra.stations[0]!.out[0]!.classes = ['P'];
    expect(errors(contra)).toEqual(expect.arrayContaining([expect.stringMatching(/ребро ему закрыто списком классов/)]));
    expect(errors(net({ P: 0.2, R: 0.7 }, { P: 0.5, R: 0.3 }))).toEqual(expect.arrayContaining([expect.stringMatching(/класс «P»: доли по открытым ему рёбрам в сумме 0.7000 ≠ 1/)]));
  });

  it('импорт/экспорт — без потерь; мусор — громкий отказ', () => {
    const back = importSandbox(exportSandbox(net())).net;
    expect(back.stations[0]!.out.map((e) => e.probByClass)).toEqual([{ P: 0.2, R: 0.7 }, { P: 0.8, R: 0.3 }]);
    const bad = JSON.parse(exportSandbox(net())) as { net: { stations: Array<{ out: Array<{ probByClass: unknown }> }> } };
    bad.net.stations[0]!.out[0]!.probByClass = { P: '0.2' };
    expect(() => importSandbox(JSON.stringify(bad))).toThrow(/probByClass\["P"\] должен быть числом/);
  });

  it('ветка-копия шага: доли классов делятся пополам, как общая, и сеть остаётся валидной', () => {
    const n = addBranch(net(), 'GATE');
    const gate = n.stations.find((s) => s.id === 'GATE')!;
    expect(gate.out.find((e) => e.to === 'SENIOR')!.probByClass).toEqual({ P: 0.1, R: 0.35 });
    expect(errors(n)).toEqual([]);
  });

  it('параллельно+сборка: выходы со своими долями переезжают на барьер целиком', () => {
    const n = makeParallel(net(), 'GATE');
    expect(n.joins![0]!.out.map((e) => e.probByClass)).toEqual([{ P: 0.2, R: 0.7 }, { P: 0.8, R: 0.3 }]);
    const join = toNetworkCfg(n).nodes.find((x) => x.kind === 'join') as { out: Array<{ probByClass?: unknown }> };
    expect(join.out.map((e) => e.probByClass)).toEqual([{ P: 0.2, R: 0.7 }, { P: 0.8, R: 0.3 }]);
  });

  it('удаление шага, у рёбер которого свои доли, — остановлено с причиной', () => {
    expect(removeStationBlockReason(net(), 'SENIOR')).toMatch(/свои доли классов/);
    expect(removeStationBlockReason(net(), 'GATE')).toMatch(/свои доли классов/);
  });

  it('аналитика честно отказывает (Джексон не знает долей по классам)', () => {
    expect(analyticOverlay(net()).unavailable).toBeTruthy();
  });
});

describe('У5: находки ревью', () => {
  it('HIGH: вставка шага склеивает дубли — соседние рёбра со своими долями их НЕ теряют', () => {
    const n = net();
    // two edges to SINK on the SENIOR branch: merging applies to them, while the GATE edges with shares are rebuilt
    n.stations[0]!.out = [
      { to: 'SENIOR', prob: 0.4, probByClass: { P: 0.2, R: 0.7 } },
      { to: 'LINE', prob: 0.4, probByClass: { P: 0.6, R: 0.1 } },
      { to: SANDBOX_SINK, prob: 0.1 }, { to: SANDBOX_SINK, prob: 0.1 },
    ];
    const gate = addStation(n, null).stations[0]!;
    expect(gate.out.filter((e) => e.probByClass !== undefined).map((e) => e.probByClass)).toEqual([{ P: 0.2, R: 0.7 }, { P: 0.6, R: 0.1 }]);
  });

  it('MED: ребро с prob 0, но с долей класса 1 — достижимо (нет ложного «недостижима»)', () => {
    const n = net();
    n.stations[0]!.out = [
      { to: 'SENIOR', prob: 1, probByClass: { P: 0, R: 1 } },
      { to: 'LINE', prob: 0, probByClass: { P: 1, R: 0 } },
    ];
    expect(errors(n)).toEqual([]);
  });

  it('MED: ребро с prob 1, но всем классам 0 — мёртвое: станция за ним недостижима', () => {
    const n = net();
    // Σprob = 1 and the class shares sum to 1 — no other errors, only the dead edge remains
    n.stations[0]!.out = [
      { to: 'SENIOR', prob: 0.5, probByClass: { P: 1, R: 1 } },
      { to: 'LINE', prob: 0.5, probByClass: { P: 0, R: 0 } },
    ];
    expect(validateSandbox(n).filter((i) => i.severity === 'error').map((i) => `${i.where}: ${i.text}`)).toEqual(['LINE: станция недостижима от источника']);
  });
});
