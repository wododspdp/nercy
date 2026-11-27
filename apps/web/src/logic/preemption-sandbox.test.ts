/**
 * П2 шаг 2.4 — прерывание по приоритету в песочнице и пакете: `preemption` (resume | repeat),
 * `preemptionSetup` (цена временем), `costs.perPreemption` (цена деньгами).
 *
 * Физика сверена в ядре (`packages/core/src/preemption-repeat.test.ts`, `preemption.test.ts`); здесь —
 * что поле доходит по всем слоям: проверка, движок, бюджет событий, файл/пакет, деньги отчёта.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import {
  toNetworkCfg, validateSandbox, exportSandbox, importSandbox, estimateEventCount, SANDBOX_SINK, type SandboxNet,
} from './sandbox.js';
import { moneyOfFindings, parseCosts } from './findings-money.js';
import { checkPackageShape } from '../contract/validate.js';
import { migrate } from '../contract/migrate.js';

const net = (over: Partial<SandboxNet['stations'][number]> = {}, classes = true): SandboxNet => ({
  source: {
    lambda: 0.5, cv: 1,
    ...(classes ? { classes: [{ id: 'hi', share: 0.6, priority: 1, serviceMean: 0.5 }, { id: 'lo', share: 0.4, priority: 2, serviceMean: 1.5 }] } : {}),
  },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }], ...over }],
});
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);
const RUN = { seed: 3, warmup: 500, horizon: 40_500 };

describe('П2.4 песочница: поле доходит до движка', () => {
  it('без поля — «срочная ждёт»: прерываний нет и полей в метриках нет', () => {
    const m = simulate(toNetworkCfg(net()), RUN).stations[0]!;
    expect(m.preemptions).toBeUndefined();
    expect(m.preemptLost).toBeUndefined();
  });

  it('resume / repeat / переналадка — в движке как заданы', () => {
    const res = simulate(toNetworkCfg(net({ preemption: 'resume' })), RUN).stations[0]!;
    const rep = simulate(toNetworkCfg(net({ preemption: 'repeat' })), RUN).stations[0]!;
    const su = simulate(toNetworkCfg(net({ preemption: 'resume', preemptionSetup: 0.3 })), RUN).stations[0]!;
    expect(res.preemptions).toBeGreaterThan(1_000);
    expect(res.preemptLost).toBeUndefined();
    expect(rep.preemptLost!).toBeGreaterThan(0);
    // перезапуск переделывает работу — прибор занят дольше, чем при дозавершении
    expect(rep.rho).toBeGreaterThan(res.rho + 0.02);
    // переналадка: ровно 0,3 за каждое прерывание (с точностью до краёв окна)
    expect(Math.abs(su.preemptLost! - 0.3 * su.preemptions!)).toBeLessThan(0.3 * 5);
  });
});

describe('П2.4 проверка словами на шаге', () => {
  it('без классов, на пуле, неизвестный режим, переналадка без режима или < 0 — ошибки', () => {
    expect(errors(net({ preemption: 'resume' }, false)).join()).toMatch(/без классов/);
    expect(errors(net({ preemption: 'repeat', staffedBy: 'pool' })).join()).toMatch(/пула людей/);
    expect(errors(net({ preemption: 'restart' as never })).join()).toMatch(/resume или repeat/);
    expect(errors(net({ preemptionSetup: 1 })).join()).toMatch(/без режима/);
    expect(errors(net({ preemption: 'repeat', preemptionSetup: -1 })).join()).toMatch(/≥ 0/);
    expect(errors(net({ preemption: 'repeat', preemptionSetup: Number.POSITIVE_INFINITY })).join()).toMatch(/≥ 0/);
    expect(errors(net({ preemption: 'repeat', preemptionSetup: 0.5 }))).toEqual([]);
    expect(errors(net({ preemption: 'resume' }))).toEqual([]);
  });
});

describe('П2.4 бюджет событий знает о прерываниях', () => {
  it('+2 события на визит в прерывающий шаг; без поля — прежняя оценка', () => {
    const a = estimateEventCount(net(), 1000, 1);
    const b = estimateEventCount(net({ preemption: 'repeat' }), 1000, 1);
    expect(b - a).toBeCloseTo(0.5 * 1000 * 2, 6);
    // верхняя граница: реальных событий-прерываний (×2) не больше слагаемого
    const m = simulate(toNetworkCfg(net({ preemption: 'repeat' })), { seed: 1, warmup: 0, horizon: 1000 }).stations[0]!;
    expect(2 * m.preemptions!).toBeLessThanOrEqual(b - a);
  });
});

describe('П2.4 файл и пакет', () => {
  it('поля переживают круг через файл и проходят схему контракта; опечатка в режиме — не проходит', () => {
    const n = { ...net({ preemption: 'repeat', preemptionSetup: 0.25 }), costs: { perPreemption: 40 } };
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.stations[0]!.preemption).toBe('repeat');
    expect(back.stations[0]!.preemptionSetup).toBe(0.25);
    expect(back.costs?.perPreemption).toBe(40);
    const pkg = migrate(JSON.parse(exportSandbox(n)), { packageId: 'pre', createdAt: '2026-11-22T00:00:00Z' });
    expect(checkPackageShape(pkg).ok).toBe(true);
    const broken = structuredClone(pkg) as unknown as { model: { stations: Array<Record<string, unknown>> } };
    broken.model.stations[0]!['preemption'] = 'restart';
    expect(checkPackageShape(broken).ok).toBe(false);
    const neg = structuredClone(pkg) as unknown as { model: { stations: Array<Record<string, unknown>> } };
    neg.model.stations[0]!['preemptionSetup'] = -1;
    expect(checkPackageShape(neg).ok).toBe(false);
  });

  it('импорт: неизвестный режим и нечисловая переналадка — громко', () => {
    const raw = JSON.parse(exportSandbox(net({ preemption: 'resume' }))) as { net: { stations: Array<Record<string, unknown>> } };
    raw.net.stations[0]!['preemption'] = 'restart';
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/preemption/);
    raw.net.stations[0]!['preemption'] = 'resume';
    raw.net.stations[0]!['preemptionSetup'] = 'быстро';
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/preemptionSetup/);
  });
});

describe('П2.4 цена прерывания деньгами (costs.perPreemption)', () => {
  const W = 40_000;
  const reps = (n: SandboxNet) => [0, 1, 2].map((r) => simulate(toNetworkCfg(n), { seed: 9, replication: r, warmup: 500, horizon: 500 + W }));

  it('строка денег = цена × прерываний / окно × неделя', () => {
    const n: SandboxNet = { ...net({ preemption: 'resume' }), costs: { perPreemption: 40, unitsPerWeek: 168 } };
    const rs = reps(n);
    const money = moneyOfFindings(n, rs, W)!;
    const line = money.lines.find((l) => l.kind === 'preempt')!;
    const expected = rs.reduce((a, r) => a + 40 * (r.stations[0]!.preemptions! / W) * 168, 0) / rs.length;
    expect(line.subject).toContain('S');
    expect(line.perWeek).toBeCloseTo(expected, 6);
    expect(money.total.perWeek).toBeCloseTo(expected, 6);
  });

  it('цена есть, прерываний нет — не применена и сказано в заметках', () => {
    const n: SandboxNet = { ...net(), costs: { perPreemption: 40, unitsPerWeek: 168 } };
    const money = moneyOfFindings(n, reps(n), W)!;
    expect(money.lines.filter((l) => l.kind === 'preempt')).toEqual([]);
    expect(money.notes.join()).toMatch(/ни один шаг не прерывает/);
  });

  it('разбор цен: отрицательная цена прерывания отброшена с предупреждением', () => {
    const w: string[] = [];
    expect(parseCosts({ perPreemption: -5 }, w)).toBeUndefined();
    expect(w.join()).toMatch(/perPreemption/);
    expect(parseCosts({ perPreemption: 5 }, [])).toEqual({ perPreemption: 5 });
  });
});
