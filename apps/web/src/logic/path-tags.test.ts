/**
 * Path marks and consequences: translation into the engine, lossless import/export,
 * junk — loudly, a check before the button (the same as in the engine, + the sum of shares of the marked = 1),
 * merging does not eat a mark, a branch splits the shares, removal is stopped, the analytics refuses,
 * the run sees the consequence and the total over the marked.
 */
import { describe, it, expect } from 'vitest';
import {
  toNetworkCfg, exportSandbox, importSandbox, validateSandbox, analyticOverlay, addStation, addBranch,
  removeStationBlockReason, SANDBOX_SINK, type SandboxNet,
} from './sandbox.js';
import { opsRunScene } from '../cli/ops-run.js';

const net = (): SandboxNet => ({
  source: { lambda: 1, cv: 1 },
  stations: [
    { id: 'GIVE', serviceMean: 0.1, serviceCv: 1, servers: 5, out: [{ to: 'RET', prob: 0.8 }, { to: 'SKIP', prob: 0.2, tag: 'без акта' }] },
    { id: 'SKIP', serviceMean: 0.1, serviceCv: 1, servers: 5, out: [{ to: 'RET', prob: 1 }] },
    { id: 'RET', serviceMean: 0.1, serviceCv: 1, servers: 5, out: [
      { to: SANDBOX_SINK, prob: 0.95, probByTag: { 'без акта': 0.6 } },
      { to: 'DISPUTE', prob: 0.05, probByTag: { 'без акта': 0.4 } },
    ] },
    { id: 'DISPUTE', serviceMean: 2, serviceCv: 1, servers: 5, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
});
const errors = (n: SandboxNet) => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => `${i.where}: ${i.text}`);

describe('У9 (приложение): память пути', () => {
  it('едет в движок; импорт/экспорт без потерь; валидная сеть — без ошибок', () => {
    const cfg = toNetworkCfg(net());
    const give = cfg.nodes.find((n) => n.id === 'GIVE') as { out: Array<{ tag?: string }> };
    const ret = cfg.nodes.find((n) => n.id === 'RET') as { out: Array<{ probByTag?: unknown }> };
    expect(give.out[1]!.tag).toBe('без акта');
    expect(ret.out.map((e) => e.probByTag)).toEqual([{ 'без акта': 0.6 }, { 'без акта': 0.4 }]);
    const back = importSandbox(exportSandbox(net())).net;
    expect(back.stations[0]!.out[1]!.tag).toBe('без акта');
    expect(back.stations[2]!.out[1]!.probByTag).toEqual({ 'без акта': 0.4 });
    expect(errors(net())).toEqual([]);
  });

  it('мусор — громкий отказ импорта', () => {
    const j = JSON.parse(exportSandbox(net())) as { net: { stations: Array<{ out: Array<Record<string, unknown>> }> } };
    j.net.stations[2]!.out[1]!['probByTag'] = { 'без акта': '40%' };
    expect(() => importSandbox(JSON.stringify(j))).toThrow(/probByTag\["без акта"\] должен быть числом/);
  });

  it('проверка до кнопки: опечатка в метке и сумма долей помеченных ≠ 1', () => {
    const typo = net(); typo.stations[2]!.out[1]!.probByTag = { 'без акт': 0.4 };
    expect(errors(typo).join(' | ')).toMatch(/метки «без акт», но её не ставит ни одно ребро/);
    const sum = net(); sum.stations[2]!.out[1]!.probByTag = { 'без акта': 0.6 };
    expect(errors(sum)).toEqual(['RET: метка «без акта»: доли открытых выходов в сумме 1.2000 ≠ 1']);
  });

  it('склейка дублей не съедает метку; ветка-копия делит доли помеченных пополам', () => {
    const n = net();
    n.stations[0]!.out = [{ to: 'RET', prob: 0.4 }, { to: 'RET', prob: 0.4 }, { to: 'SKIP', prob: 0.2, tag: 'без акта' }];
    const g = addStation(n, null).stations[0]!;
    expect(g.out.find((e) => e.to === 'SKIP')!.tag).toBe('без акта');
    const b = addBranch(net(), 'RET').stations.find((s) => s.id === 'RET')!;
    expect(b.out.find((e) => e.to === 'DISPUTE')!.probByTag).toEqual({ 'без акта': 0.2 });
    expect(errors(addBranch(net(), 'RET'))).toEqual([]);
  });

  it('ребро с меткой и такое же без метки в одну цель — не склеиваются (метка не пропадает)', () => {
    const n = net();
    n.stations[0]!.out = [{ to: 'RET', prob: 0.8 }, { to: 'RET', prob: 0.2, tag: 'без акта' }, { to: SANDBOX_SINK, prob: 0 }, { to: SANDBOX_SINK, prob: 0 }];
    const g = addStation(n, null).stations[0]!;
    expect(g.out.filter((e) => e.to === 'RET').map((e) => e.tag)).toEqual([undefined, 'без акта']);
  });

  it('ревью: сумма долей помеченных — по рёбрам, открытым классу (закрытое списком не в счёт)', () => {
    const n = net();
    n.source.classes = [{ id: 'u', share: 0.5, priority: 1 }, { id: 'v', share: 0.5, priority: 1 }];
    n.stations[2]!.out = [
      { to: 'DISPUTE', prob: 0.5, classes: ['u'], probByTag: { 'без акта': 0.5 } },
      { to: 'SKIP2', prob: 0.3, probByTag: { 'без акта': 0.3 } },
      { to: SANDBOX_SINK, prob: 0.2, probByTag: { 'без акта': 0.2 } },
    ];
    n.stations.push({ id: 'SKIP2', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    expect(errors(n).join(' | ')).toMatch(/метка «без акта», класс «v»: доли открытых выходов в сумме 0.5000 ≠ 1/);
  });

  it('ревью: застревание помеченных у класса — до кнопки (проверка движка получает классы)', () => {
    const n = net();
    n.source.classes = [{ id: 'u', share: 0.5, priority: 1 }, { id: 'v', share: 0.5, priority: 1 }];
    n.stations[2]!.out = [
      { to: 'DISPUTE', prob: 0.05, classes: ['u'], probByTag: { 'без акта': 1 } },
      { to: SANDBOX_SINK, prob: 0.95, probByTag: { 'без акта': 0 } },
    ];
    expect(errors(n).join(' | ')).toMatch(/с меткой «без акта» класса «v» все открытые выходы с долей 0/);
  });

  it('удаление шага с метками/последствиями — остановлено; аналитика отказывает', () => {
    expect(removeStationBlockReason(net(), 'SKIP')).toMatch(/метки или последствия/);
    expect(analyticOverlay(net()).unavailable).toMatch(/последствия пропуска шага/);
  });

  it('прогон: разборов ≈ 0.8·0.05 + 0.2·0.4 = 0.12; итог по помеченным в результате', async () => {
    const { code, doc } = await opsRunScene(exportSandbox(net()), 'g.json', { net: 'g.json', out: '-', full: false, replications: 3, seed: 9, warmup: 50, horizon: 20050 });
    expect(code).toBe(0);
    const served = (id: string) => doc.result!.perStation!.find((s) => s.id === id)!.served;
    expect(Math.abs(served('DISPUTE') / served('RET') - 0.12)).toBeLessThan(0.01);
    const t = doc.result!.tagged!.find((x) => x.tag === 'без акта')!;
    expect(t.departed).toBeGreaterThan(3000);
    expect(t.leadMean).toBeGreaterThan(0.5);
  });
});
