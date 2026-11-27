/**
 * A draft model from a log. The judge is a log produced by a KNOWN model (`telemetry.eventLog`):
 * entry A; A → B 70% / C 30%; B → A 10% (rework) / exit 90%; C → exit; types P/R.
 * The draft must recover the steps, the edges with shares, the service time — and pass the backtest.
 */
import { describe, it, expect } from 'vitest';
import { simulate, type RunResult } from '@ops/core';
import { discoverNet } from './discover.js';
import { paramValue, withParam } from './param-marks.js';
import { originOf } from './origin.js';
import { backtest, modelLogRecords } from './backtest.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import type { WeekClock } from './log-profile.js';

const H = 3600;
const W = 8 * 168;
const TRUTH: SandboxNet = {
  source: { lambda: 1, cv: 1, classes: [{ id: 'P', share: 0.6, priority: 1 }, { id: 'R', share: 0.4, priority: 1 }] },
  stations: [
    { id: 'A', serviceMean: 0.4, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.7 }, { to: 'C', prob: 0.3 }] },
    { id: 'B', serviceMean: 0.9, serviceCv: 0.5, servers: 2, out: [{ to: 'A', prob: 0.1 }, { to: SANDBOX_SINK, prob: 0.9 }] },
    { id: 'C', serviceMean: 1.5, serviceCv: 1, servers: 3, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
const LOG = modelLogRecords(simulate(toNetworkCfg(TRUTH), { seed: 12, warmup: 0, horizon: W, telemetry: { bucket: 100, eventLog: true } }), H);
const CLOCK: WeekClock = { unitSec: H, iso: false };
const { net, report } = discoverNet(LOG, CLOCK);
const share = (from: string, to: string) => net.stations.find((s) => s.id === from)!.out.find((e) => e.to === to)?.prob ?? 0;

describe('П2: черновик схемы из журнала', () => {
  it('шаги, вход, связи с долями и доказательством (N заявок), время работы — как у модели, породившей журнал', () => {
    expect(net.stations.map((s) => s.id).sort()).toEqual(['A', 'B', 'C']);
    expect(net.source.route).toBe('A');
    expect(Math.abs(share('A', 'B') - 0.7)).toBeLessThan(0.02);
    expect(Math.abs(share('B', 'A') - 0.1)).toBeLessThan(0.02);
    expect(share('C', SANDBOX_SINK)).toBe(1);
    const ab = report.edges.find((e) => e.from === 'A' && e.to === 'B')!;
    expect(ab.n).toBeGreaterThan(800); // ≈ 1344 jobs in 8 weeks × 0.7 (+ rework)
    for (const [id, tau] of [['A', 0.4], ['B', 0.9], ['C', 1.5]] as const) {
      expect(Math.abs(net.stations.find((s) => s.id === id)!.serviceMean / tau - 1)).toBeLessThan(0.04);
    }
    expect(Math.abs(net.stations.find((s) => s.id === 'B')!.serviceCv - 0.5)).toBeLessThan(0.05);
    expect(net.params!['A.serviceMean']!.tag).toBe('measured');
    expect(net.params!['C.servers']!.tag).toBe('assumed');
    expect(report.errors).toEqual([]);
  });

  it('типы заявок и их доли восстановлены; наблюдённые приборы — не больше настоящих (оценка снизу)', () => {
    const p = net.source.classes!.find((c) => c.id === 'P')!;
    expect(Math.abs(p.share - 0.6)).toBeLessThan(0.03);
    expect(net.stations.find((s) => s.id === 'C')!.servers).toBeLessThanOrEqual(3);
    expect(report.assumptions.join(' ')).toMatch(/оценка снизу/);
  });

  it('черновик проходит проверку на прошлом (П1): «похоже»', () => {
    const reps: RunResult[] = [0, 1, 2, 3, 4].map((r) => simulate(toNetworkCfg(net), { seed: 5, replication: r, warmup: 100, horizon: 100 + W, telemetry: { bucket: 100, leadByClass: true } }));
    const bt = backtest(net, LOG, reps, { unitSec: H, windowLen: W });
    expect(bt.verdict).toBe('похоже');
  });

  it('редкий переход (< 1%) — не в схеме, а в отчёте; второй вход — назван; без этапа или номера заявки — отказ', () => {
    const extra = [...LOG, { id: 'z1', node: 'C', arrival: 10 * H, start: 10 * H, end: 11 * H, censored: false }, { id: 'z1', node: 'B', arrival: 11 * H, start: 11 * H, end: 12 * H, censored: false }];
    const r2 = discoverNet(extra, CLOCK);
    expect(r2.net.stations.find((s) => s.id === 'C')!.out.some((e) => e.to === 'B')).toBe(false);
    expect(r2.report.rare.some((e) => e.from === 'C' && e.to === 'B' && e.n === 1)).toBe(true);
    expect(r2.report.warnings.join(' ')).toMatch(/входов несколько/);
    // two entries → a technical entry node distributes by the measured shares (instead of sending everyone through the main entry)
    expect(r2.net.source.route).toBe('ВХОД');
    const entry = r2.net.stations.find((x) => x.id === 'ВХОД')!;
    expect(entry.out.find((e) => e.to === 'A')!.prob).toBeGreaterThan(0.99);
    expect(entry.out.find((e) => e.to === 'C')!.prob).toBeGreaterThan(0);
    expect(r2.report.errors).toEqual([]);
    // the order of rows in the file does not matter: transitions go by start time within a job
    const shuffled = [...LOG].reverse();
    const r3 = discoverNet(shuffled, CLOCK);
    expect(r3.report.edges.map((e) => `${e.from}>${e.to}:${e.n}`)).toEqual(report.edges.map((e) => `${e.from}>${e.to}:${e.n}`));
    expect(() => discoverNet(LOG.map(({ id: _i, ...r }) => r), CLOCK)).toThrow(/нет номера заявки/);
    expect(() => discoverNet(LOG.map((r) => ({ ...r, node: 'ВСЯ СИСТЕМА' })), CLOCK)).toThrow(/нет колонки этапа/);
  });
});

describe('П2: находки ревью', () => {
  const rec = (id: string, node: string, a: number, st: number, e?: number, cls?: string) => ({ id, node, arrival: a * H, start: st * H, ...(e !== undefined ? { end: e * H } : {}), ...(cls !== undefined ? { cls } : {}), censored: e === undefined });
  it('параллельные шаги (B и C одновременно) — громкое предупреждение с долей; ничья по началу — не от порядка строк', () => {
    const log = Array.from({ length: 200 }, (_, i) => [
      rec(`c${i}`, 'A', i * 3, i * 3, i * 3 + 0.5),
      rec(`c${i}`, 'B', i * 3 + 0.5, i * 3 + 0.5, i * 3 + 1.5),
      rec(`c${i}`, 'C', i * 3 + 0.5, i * 3 + 0.5, i * 3 + 1.2),
    ]).flat();
    const a = discoverNet(log, CLOCK);
    expect(a.report.warnings.join(' ')).toMatch(/шаги B ∥ C идут одновременно в 100% заявок/);
    const b = discoverNet([...log].reverse(), CLOCK);
    expect(b.report.edges.map((e) => `${e.from}>${e.to}:${e.n}`)).toEqual(a.report.edges.map((e) => `${e.from}>${e.to}:${e.n}`));
  });

  it('незавершённые записи не раздувают «одновременно»; без колонки «завершено» — сказано, последний шаг ведёт в выход', () => {
    const log = [...LOG, ...Array.from({ length: 300 }, (_, i) => rec(`open${i}`, 'C', 5 + i * 0.01, 5 + i * 0.01))];
    const d = discoverNet(log, CLOCK);
    expect(d.net.stations.find((s) => s.id === 'C')!.servers).toBeLessThanOrEqual(3);
    const noEnd = discoverNet(LOG.slice(0, 600).map(({ end: _e, service: _s, lead: _l, ...r }) => ({ ...r, censored: false })), CLOCK);
    expect(noEnd.report.warnings.join(' ')).toMatch(/нет колонки «завершено»/);
    expect(noEnd.net.stations.find((s) => s.id === 'C')!.out.some((e) => e.to === 'SINK')).toBe(true);
    // an exit is observed for steps with a continuation too: B → exit ≈ 0.9 (otherwise it would be lost — B would lead only to A)
    expect(Math.abs((noEnd.net.stations.find((s) => s.id === 'B')!.out.find((e) => e.to === 'SINK')?.prob ?? 0) - 0.9)).toBeLessThan(0.05);
  });

  it('доли типов заявок в сумме 1 (класс заявки — по её первой записи с классом); разброс по малой выборке — «условно»', () => {
    const cl = net.source.classes!;
    expect(cl.reduce((a, c) => a + c.share, 0)).toBeCloseTo(1, 9);
    const small = discoverNet(LOG.slice(0, 120), CLOCK);
    expect(small.net.params!['C.serviceCv']!.tag).toBe('assumed');
    expect(net.params!['A.serviceCv']!.tag).toBe('measured');
  });
});


describe('честность 07.11: заглушки черновика помечены «не задано»', () => {
  it('шаг без начала/конца работы: τ = 1 и cv = 1 — «не задано», не молча', () => {
    // service start and end are removed from all records of step C
    const cut = LOG.map((r) => (r.node === 'C' ? { ...r, start: undefined, end: undefined } : r));
    const d = discoverNet(cut, CLOCK);
    const c = d.net.stations.find((s) => s.id === 'C')!;
    expect(c.serviceMean).toBe(1);
    expect(d.net.params!['C.serviceMean']!.tag).toBe('gap');
    expect(d.net.params!['C.serviceCv']!.tag).toBe('gap');
    expect(d.report.warnings.some((w) => /«C».*не задано/.test(w))).toBe(true);
    // a measured step is still marked "measured"
    expect(d.net.params!['A.serviceMean']!.tag).toBe('measured');
  });

  it('шаг с одной завершённой записью: время — замер, разброс — «не задано»', () => {
    let seen = false;
    const one = LOG.map((r) => {
      if (r.node !== 'C' || r.start === undefined || r.end === undefined) return r;
      if (!seen) { seen = true; return r; }
      return { ...r, start: undefined, end: undefined };
    });
    const d = discoverNet(one, CLOCK);
    expect(d.net.params!['C.serviceMean']!.tag).toBe('measured');
    expect(d.net.params!['C.serviceCv']!.tag).toBe('gap');
  });
});

describe('ревью 4ab9b64: заглушки черновика', () => {
  it('шаг без завершённых записей: люди — «не задано», не «оценка снизу» с вилкой', () => {
    const d = discoverNet(LOG.map((r) => (r.node === 'C' ? { ...r, start: undefined, end: undefined } : r)), CLOCK);
    expect(d.net.params!['C.servers']).toEqual({ tag: 'gap', source: expect.stringMatching(/нет завершённых/) });
    expect(d.net.params!['A.servers']!.tag).toBe('assumed');
  });
  it('разброс прихода — «не задано»; при типах заявок и общий поток — «не задано»', () => {
    expect(net.params!['source.cv']!.tag).toBe('gap');
    expect(net.source.classes!.length).toBeGreaterThan(0);
    expect(net.params!['source.lambda']!.tag).toBe('gap');
  });
  it('шаг с точкой в имени — без меток (редактор их не снял бы), с предупреждением', () => {
    const d = discoverNet(LOG.map((r) => (r.node === 'C' ? { ...r, node: '1.Приёмка' } : r)), CLOCK);
    expect(Object.keys(d.net.params ?? {}).some((p) => p.startsWith('1.Приёмка.'))).toBe(false);
    expect(d.report.warnings.some((w) => /1\.Приёмка.*переименуйте/.test(w))).toBe(true);
  });
});

describe('Б1 — замер помнит своё число (ревью b873162)', () => {
  it('каждая метка с источником «журнал» несёт at = числу сети; правка числа снимает «замер»', () => {
    const logged = Object.entries(net.params ?? {}).filter(([, m]) => (m.sources ?? []).some((s) => s.kind === 'log'));
    expect(logged.length).toBeGreaterThan(0);
    for (const [p, m] of logged) expect(m.at).toBe(paramValue(net, p));
    // EVERY "measured" mark of the draft carries the "log" source and its own number, not only the first
    const measured = Object.entries(net.params ?? {}).filter(([, m]) => m.tag === 'measured');
    expect(measured.some(([p]) => p.endsWith('.serviceCv'))).toBe(true);
    for (const [p, m] of measured) {
      expect((m.sources ?? []).some((s) => s.kind === 'log')).toBe(true);
      expect(m.at).toBe(paramValue(net, p));
    }
    const [p] = logged.find(([, m]) => m.tag === 'measured')!;
    expect(originOf(net, p as never).tag).toBe('measured');
    const edited = withParam(net, p, paramValue(net, p)! * 1.5);
    const o = originOf(edited, p as never);
    expect(o.tag).toBe('assumed');
    expect(o.staleNote).toMatch(/правлено после журнала/);
  });
});
