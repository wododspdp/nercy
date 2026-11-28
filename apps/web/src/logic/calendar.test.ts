/**
 * The calendar (holidays/closed days), lunch as one entry, "finish the queue", across the sandbox
 * layers: check, into the engine, copy, file, contract bundle, payroll. The physics is guarded by the core lock
 * (`packages/core/src/calendar.test.ts`); here — that the field arrives, and known answers on a sandbox network:
 *   • lunch `breaks` = manual shift steps — the whole run result is bit for bit (toEqual);
 *   • a holiday: in those hours not a single arrival and not a single start of work;
 *   • without the new fields — the same engine config and the same run;
 *   • "finish the queue": the waiting tail is hours, not a night.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import { toNetworkCfg, validateSandbox, exportSandbox, importSandbox, addStation, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { payroll } from './payroll.js';
import { checkPackageShape } from '../contract/validate.js';
import { migrate } from '../contract/migrate.js';

type St = SandboxNet['stations'][number];
const one = (over: Partial<St> = {}, net: Partial<SandboxNet> = {}, lambda = 2): SandboxNet => ({
  source: { lambda, cv: 1, shape: 'gamma' },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, shape: 'gamma', servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }], ...over }],
  ...net,
});
const RUN = { seed: 5, warmup: 0, horizon: 24 * 30 };
const run = (n: SandboxNet, extra: Record<string, unknown> = {}) => simulate(toNetworkCfg(n), { ...RUN, ...extra });
const errors = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);
const SHIFT = { period: 24, steps: [{ until: 8, servers: 0 }, { until: 20, servers: 3 }] };

describe('П2.3: обед одной записью', () => {
  it('обед = ручные ступени смен, весь результат бит-в-бит', () => {
    const a = run(one({ staffing: { ...SHIFT, breaks: [{ from: 13, to: 14, servers: 1 }] } }));
    const b = run(one({ staffing: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 13, servers: 3 }, { until: 14, servers: 1 }, { until: 20, servers: 3 }] } }));
    expect(a.departures).toBeGreaterThan(1000);
    expect(a).toEqual(b);
  });

  it('ФОТ: обед, на котором людей нет, не оплачивается (как у ручных ступеней)', () => {
    const a = payroll(one({ staffing: { ...SHIFT, breaks: [{ from: 13, to: 14 }] } }), 24 * 7, 10);
    const b = payroll(one({ staffing: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 13, servers: 3 }, { until: 14, servers: 0 }, { until: 20, servers: 3 }] } }), 24 * 7, 10);
    expect(a.lines[0]!.paid).toBe(b.lines[0]!.paid);
    expect(a.lines[0]!.paid).toBe(3 * 11 * 7);
  });

  it('кривой обед — ошибка проверки, а не исключение на прогоне', () => {
    expect(errors(one({ staffing: { ...SHIFT, breaks: [{ from: 19, to: 21 }] } })).join()).toMatch(/позже последней ступени/);
    expect(errors(one({ staffing: { ...SHIFT, breaks: [{ from: 13, to: 14, servers: 5000 }] } })).join()).toMatch(/максимум/);
    expect(errors(one({ staffing: { ...SHIFT, breaks: [{ from: 13, to: 14 }] } }))).toEqual([]);
  });
});

describe('П2.3: календарь — день-праздник', () => {
  const HOL: [number, number] = [24 * 2, 24 * 3];
  const inHol = (t: number) => t >= HOL[0] && t < HOL[1];

  for (const [name, over] of [['без смен', {}], ['со сменами', { staffing: SHIFT }]] as const) {
    it(`${name}: в праздник приходов 0 и людей 0 (ни одного начала работы)`, () => {
      const r = run(one(over, { calendar: { closedDays: [2] } }), { telemetry: { bucket: 24, eventLog: true } });
      const log = r.eventLog!;
      expect(log.filter((e) => inHol(e.arrival))).toEqual([]);
      expect(log.filter((e) => inHol(e.start))).toEqual([]);
      expect(log.filter((e) => e.start >= HOL[1] && e.start < HOL[1] + 24).length).toBeGreaterThan(10);
    });
  }

  it('без календаря и без новых полей — тот же конфиг движка и тот же прогон', () => {
    const n = one({ staffing: SHIFT });
    const cfg = toNetworkCfg(n);
    expect('calendar' in cfg).toBe(false);
    expect('finishQueue' in cfg.nodes.find((x) => x.id === 'S')!).toBe(false);
    // finishQueue: false — as without the field
    expect(toNetworkCfg(one({ staffing: SHIFT, finishQueue: false }))).toEqual(cfg);
    expect(run(one({ staffing: SHIFT, finishQueue: false }))).toEqual(run(n));
  });

  it('сеть с пулом: календарь и обед человека доезжают до движка; в праздник человек не работает', () => {
    const n: SandboxNet = {
      ...one({ staffedBy: 'pool', servers: 1 }, { calendar: { closedDays: [2] } }, 1),
      resources: [{ id: 'a', skills: { S: 2 }, staffing: { period: 24, steps: [{ until: 20, servers: 1 }], breaks: [{ from: 12, to: 13 }] } }],
    };
    expect(errors(n)).toEqual([]);
    const cfg = toNetworkCfg(n);
    expect(cfg.calendar).toEqual({ closedDays: [2] });
    expect(cfg.resources![0]!.staffing!.breaks).toEqual([{ from: 12, to: 13 }]);
    const log = run(n, { telemetry: { bucket: 24, eventLog: true } }).eventLog!;
    expect(log.filter((e) => inHol(e.start))).toEqual([]);
    // a person's payroll: lunch without people is not paid (20 h − 1 h of lunch)
    expect(payroll(n, 24 * 7, 10).lines.find((l) => l.id === 'a')!.paid).toBe(19 * 7);
    // a round trip through the file: the person's lunch is not lost
    expect(importSandbox(exportSandbox(n)).net.resources![0]!.staffing!.breaks).toEqual([{ from: 12, to: 13 }]);
    // a person's break — 0 or 1
    const bad = structuredClone(n);
    bad.resources![0]!.staffing!.breaks![0]!.servers = 2;
    expect(errors(bad).join()).toMatch(/перерыв 1/);
    expect(errors({ ...n, stations: [{ ...n.stations[0]!, finishQueue: true }] }).join()).toMatch(/из пула/);
  });

  it('кривой календарь — ошибка проверки', () => {
    expect(errors(one({}, { calendar: {} })).join()).toMatch(/ни одного/);
    expect(errors(one({}, { calendar: { closedDays: [1.5] } })).join()).toMatch(/целое ≥ 0/);
    expect(errors(one({}, { calendar: { closedDays: [1] } }))).toEqual([]);
  });
});

describe('П2.3 / Б-29: доработать очередь после конца смены', () => {
  const clinic = (finish: boolean): SandboxNet => one(
    { staffing: { period: 24, steps: [{ until: 8, servers: 0 }, { until: 21, servers: 3 }] }, ...(finish ? { finishQueue: true } : {}) },
    {
      source: {
        lambda: 1.5, cv: 1,
        profile: { kind: 'piecewise', after: 'repeat', steps: [{ until: 8, rate: 0 }, { until: 17, rate: 2.5 }, { until: 21, rate: 4 }, { until: 24, rate: 0 }] },
      },
    },
  );
  const maxWait = (n: SandboxNet) => {
    const log = run(n, { telemetry: { bucket: 24, eventLog: true } }).eventLog!;
    return Math.max(...log.map((e) => e.start - e.arrival));
  };

  it('без поля пришедший к концу смены ждёт утра; с полем хвост — часы', () => {
    expect(maxWait(clinic(false))).toBeGreaterThan(10);
    expect(maxWait(clinic(true))).toBeLessThan(8);
  });

  it('проверка: только со сменами (или календарём), не у пула, не с «+люди»', () => {
    expect(errors(one({ finishQueue: true })).join()).toMatch(/без смен/);
    expect(errors(one({ finishQueue: true }, { calendar: { closedDays: [3] } }))).toEqual([]);
    expect(errors(one({ staffing: SHIFT, finishQueue: true }, {
      rules: [{ id: 'R', watch: { kind: 'queue', station: 'S' }, above: 5, react: { kind: 'staff', station: 'S', add: 1 } }],
    } as Partial<SandboxNet>)).join()).toMatch(/«\+люди»/);
    expect(errors(one({ staffing: SHIFT, finishQueue: 'да' as unknown as boolean })).join()).toMatch(/да\/нет/);
    expect(errors(one({ staffing: SHIFT, finishQueue: true }))).toEqual([]);
  });
});

describe('П2.3: файл, копия и пакет контракта', () => {
  const n = one(
    { staffing: { ...SHIFT, breaks: [{ from: 13, to: 14 }] }, finishQueue: true },
    { calendar: { closedDays: [5, 6], closed: [[100, 110]] } },
  );

  it('поля переживают круг через файл', () => {
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.calendar).toEqual(n.calendar);
    expect(back.stations[0]!.staffing).toEqual(n.stations[0]!.staffing);
    expect(back.stations[0]!.finishQueue).toBe(true);
    expect(run(back)).toEqual(run(n));
  });

  it('правка схемы не теряет поля и не делит их с оригиналом (копия глубокая)', () => {
    const out = addStation(n, 'S');
    expect(out.calendar).toEqual(n.calendar);
    expect(out.calendar).not.toBe(n.calendar);
    const s = out.stations.find((x) => x.id === 'S')!;
    expect(s.staffing!.breaks).toEqual(n.stations[0]!.staffing!.breaks);
    expect(s.staffing!.breaks).not.toBe(n.stations[0]!.staffing!.breaks);
    expect(s.finishQueue).toBe(true);
  });

  it('мусор в файле — громкий отказ импорта', () => {
    const bad = (mut: (j: { net: Record<string, unknown> & { stations: Array<Record<string, unknown>> } }) => void) => {
      const j = JSON.parse(exportSandbox(n));
      mut(j);
      return () => importSandbox(JSON.stringify(j));
    };
    expect(bad((j) => { j.net['calendar'] = { closedDays: 'пн' }; })).toThrow(/closedDays/);
    expect(bad((j) => { j.net['calendar'] = { closed: [[1, 2, 3]] }; })).toThrow(/closed/);
    expect(bad((j) => { j.net.stations[0]!['finishQueue'] = 'да'; })).toThrow(/finishQueue/);
    expect(bad((j) => { (j.net.stations[0]!['staffing'] as Record<string, unknown>)['breaks'] = [{ from: 13 }]; })).toThrow(/breaks/);
  });

  it('пакет контракта: поля проходят схему; лишний ключ календаря — отказ', () => {
    const pkg = migrate(JSON.parse(exportSandbox(n)), { packageId: 'cal', createdAt: '2026-11-22T00:00:00Z' });
    expect(checkPackageShape(pkg).ok).toBe(true);
    const broken = structuredClone(pkg) as unknown as { model: { calendar: Record<string, unknown> } };
    broken.model.calendar['holidays'] = [1];
    expect(checkPackageShape(broken).ok).toBe(false);
    const broken2 = structuredClone(pkg) as unknown as { model: { stations: Array<Record<string, unknown>> } };
    broken2.model.stations[0]!['finishQueue'] = 'да';
    expect(checkPackageShape(broken2).ok).toBe(false);
  });
});
