/**
 * "Arrival by appointment" in the Designer: the `appointment` field of the source and of a class survives a JSON
 * round trip (export → import), a broken one is caught by the validator BEFORE the run (with a reason), and `toNetworkCfg` carries
 * it into the engine — and the run gives the measure "lateness against the plan". Plus the CLI `ops run` prints it.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import {
  defaultSandboxNet, exportSandbox, importSandbox, toNetworkCfg, validateSandbox, type SandboxNet,
} from './sandbox.js';
import { opsRunScene } from '../cli/ops-run.js';

function withAppt(): SandboxNet {
  const net = defaultSandboxNet();
  net.source = {
    ...net.source,
    lambda: 0.5,
    appointment: { lateness: { kind: 'empirical', points: [[0, -2], [0.02, -1], [0.5, 1.2], [0.78, 3], [0.96, 12], [1, 30]] } },
    classes: [
      { id: 'выдача', share: 0.5, priority: 1 },
      { id: 'приёмка', share: 0.5, priority: 2, appointment: { lateness: { kind: 'deterministic', mean: 0.5 }, measureAt: { station: 'S1', at: 'start' }, thresholds: [-1, 3] } },
    ],
  };
  net.stations[0]!.servers = 3;
  return net;
}
const errs = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);

describe('приход по записи: Проектировщик', () => {
  it('круг JSON: поле у источника и у класса переживает экспорт → импорт без потерь и предупреждений', () => {
    const net = withAppt();
    const back = importSandbox(exportSandbox(net));
    expect(back.net.source.appointment).toEqual(net.source.appointment);
    expect(back.net.source.classes![1]!.appointment).toEqual(net.source.classes![1]!.appointment);
    expect(back.net.source.classes![0]!.appointment).toBeUndefined();
    expect(back.warnings.join(' ')).not.toMatch(/appointment/);
    expect(errs(back.net)).toEqual([]);
  });

  it('битое в файле — отказ импорта с причиной, а не молчаливая потеря', () => {
    const net = withAppt();
    const raw = JSON.parse(exportSandbox(net)) as { net: { source: Record<string, unknown> } };
    raw.net.source['appointment'] = { lateness: 'скоро' };
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/appointment/);
    raw.net.source['appointment'] = { lateness: { kind: 'deterministic', mean: 0 }, measureAt: { station: 'S1', at: 'потом' } };
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/measureAt/);
  });

  it('валидатор: битое — ошибка с причиной ДО прогона', () => {
    const a = withAppt();
    a.source.appointment = { lateness: { kind: 'empirical', points: [[0, 1], [0.5, 0], [1, 2]] } };
    expect(errs(a).join(' ')).toMatch(/по записи.*убыва/);
    const b = withAppt();
    b.source.classes![1]!.appointment!.measureAt = { station: 'НЕТ', at: 'start' };
    expect(errs(b).join(' ')).toMatch(/приёмка.*НЕТ/);
    const c = withAppt();
    c.source.appointment = { lateness: { kind: 'deterministic', mean: 0 }, thresholds: [Number.NaN] };
    expect(errs(c).join(' ')).toMatch(/порог/);
    const d = withAppt();
    d.source.appointment = { lateness: { kind: 'lognormal', mean: -1, cv: 1 } };
    expect(errs(d).join(' ')).toMatch(/по записи.*lognormal/);
  });

  it('копия сети глубокая: правка точек сдвига в копии не трогает оригинал', async () => {
    const { addStation } = await import('./sandbox.js');
    const net = withAppt();
    const copy = addStation(net, 'S1');
    const pts = (copy.source.appointment!.lateness as { points: Array<[number, number]> }).points;
    pts[0]![1] = -99;
    copy.source.classes![1]!.appointment!.thresholds!.push(99);
    expect((net.source.appointment!.lateness as { points: Array<[number, number]> }).points[0]![1]).toBe(-2);
    expect(net.source.classes![1]!.appointment!.thresholds).toEqual([-1, 3]);
  });

  it('toNetworkCfg везёт поле в движок; прогон даёт опоздание по классам', () => {
    const cfg = toNetworkCfg(withAppt());
    const src = cfg.nodes.find((n) => n.kind === 'source') as { appointment?: unknown; classes?: Array<{ appointment?: unknown }> };
    expect(src.appointment).toBeDefined();
    expect(src.classes![1]!.appointment).toBeDefined();
    const r = simulate(cfg, { seed: 2, warmup: 50, horizon: 3000 }).appointment!;
    expect(r.map((x) => x.id)).toEqual(['выдача', 'приёмка']);
    // intake: L = +0.5, at:start, three at the entry at λ=0.5 → the wait is small, lateness ≥ 0.5
    expect(r[1]!.min).toBeGreaterThanOrEqual(0.5 - 1e-9);
    expect(r[1]!.shares.map((s) => s.threshold)).toEqual([-1, 3]);
    // handover: by default — the end of the entry step, thresholds [−1, 3, 12]; the share "earlier by >1 h" is about 2% (shift) — no queue
    expect(r[0]!.station).toBe('S1');
    expect(r[0]!.at).toBe('end');
  });

  it('класс со своим профилем (отдельный источник SRC_<id>) несёт свою запись', () => {
    const net = withAppt();
    net.source.classes![1]!.profile = { kind: 'piecewise', steps: [{ until: 24, rate: 0.3 }], after: 'repeat' };
    const cfg = toNetworkCfg(net);
    const own = cfg.nodes.find((n) => n.id.endsWith('_приёмка')) as { appointment?: unknown; classes?: Array<{ appointment?: unknown }> };
    expect(own.classes![0]!.appointment).toEqual(net.source.classes![1]!.appointment);
    const r = simulate(cfg, { seed: 2, warmup: 50, horizon: 3000 }).appointment!;
    expect(r.map((x) => x.id)).toEqual(['выдача', 'приёмка']);
  });

  it('без поля — сеть движка без ключа appointment (хэш сценария прежний)', () => {
    const cfg = toNetworkCfg(defaultSandboxNet());
    expect(JSON.stringify(cfg)).not.toMatch(/appointment/);
  });

  it('CLI ops run: result.appointment — по классам, среднее по репликациям', async () => {
    const { code, doc } = await opsRunScene(exportSandbox(withAppt()), 'appt.json', { net: 'appt.json', out: 'x.json', replications: 3, seed: 5, warmup: 50, horizon: 1500, full: false });
    expect(code).toBe(0);
    const ap = (doc.result as { appointment?: Array<{ id: string; n: number; p50: number; shares: Array<{ threshold: number; share: number }> }> }).appointment!;
    expect(ap.map((x) => x.id)).toEqual(['выдача', 'приёмка']);
    expect(ap[0]!.n).toBeGreaterThan(100);
    expect(ap[0]!.shares.map((s) => s.threshold)).toEqual([-1, 3, 12]);
  });
});
