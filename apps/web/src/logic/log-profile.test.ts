/**
 * An event log → the weekly rhythm, people's presence, transition shares. The judge is a SYNTHETIC
 * log with known parameters, passed through the real CSV parsing (as a user's would be):
 *  - arrivals: weekdays 9–18 — 6/h, otherwise — 1/h; classes P 60% / R 40%;
 *  - route: GATE → ACT (P 90%, R 40%; overall 0.6·0.9+0.4·0.4 = 0.7) or SKIP;
 *  - one person runs GATE on weekdays 9–18 and shows up on 80% of days; the rest of the time — another person.
 * The tool must recover these numbers — not "similar", but within the sampling spread.
 */
import { describe, it, expect } from 'vitest';
import { parseLog } from './import-log.js';
import { synthLog, MON } from './synth-log.js';
import { applyLogToNet, arrivalProfile, caseStarts, hourOfWeek, presenceFromLog, routeShares, type WeekClock } from './log-profile.js';
import { validateSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { markedNumber } from './param-marks.js';

const parsed = parseLog(synthLog(), { timeMode: 'iso' });
const CLOCK: WeekClock = { unitSec: 3600, iso: true, originSec: parsed.originSec };
const net = (): SandboxNet => ({
  source: { lambda: 1, cv: 1, classes: [{ id: 'P', share: 0.5, priority: 1 }, { id: 'R', share: 0.5, priority: 1 }] },
  stations: [
    { id: 'GATE', serviceMean: 0.1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'ACT', prob: 0.5 }, { to: 'SKIP', prob: 0.5 }] },
    { id: 'ACT', serviceMean: 0.25, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    { id: 'SKIP', serviceMean: 0.25, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'Аня', skills: { GATE: 1 } }, { id: 'Боря', skills: { GATE: 1 } }],
});
const win = () => {
  const r = parsed.records;
  return { from: Math.min(...r.map((x) => x.arrival)), to: Math.max(...r.map((x) => x.end ?? x.arrival)) };
};

describe('У10: журнал → ритм недели, люди, переходы', () => {
  it('разбор: тип заявки и исполнитель распознаны, ни одна строка не потеряна', () => {
    expect(parsed.unrecognized).toEqual([]);
    expect(parsed.records.every((r) => r.cls === 'P' || r.cls === 'R')).toBe(true);
    expect(parsed.records.some((r) => r.resource === 'Аня')).toBe(true);
  });

  it('начало заявки — её ПЕРВОЕ событие, даже если в файле события идут не по порядку', () => {
    const s = caseStarts([
      { id: 'a', node: 'ACT', arrival: 50 * 3600, censored: false },
      { id: 'a', node: 'GATE', arrival: 1 * 3600, cls: 'R', censored: false },
      { id: 'b', node: 'GATE', arrival: 7 * 3600, censored: false },
      // in direct order: the later event comes AFTER the earlier one and must not overwrite it
      { id: 'b', node: 'ACT', arrival: 90 * 3600, censored: false },
    ]);
    expect(s).toEqual([{ id: 'a', t: 3600, cls: 'R' }, { id: 'b', t: 7 * 3600 }]);
  });

  it('ревью: неполные часы по краям окна — в знаменателе долей часа, а не выпадают', () => {
    const num: WeekClock = { unitSec: 3600, iso: false };
    // window 0…1.5 h: hour 0 was observed for 1 h (1 arrival → 1/h), hour 1 — only half an hour (1 arrival → 2/h)
    const p = arrivalProfile([{ t: 0.2 * 3600 }, { t: 1.2 * 3600 }], { from: 0, to: 1.5 * 3600 }, num);
    const steps = (p.profile as { steps: Array<{ rate: number }> }).steps;
    expect(steps[0]!.rate).toBeCloseTo(1, 9);
    expect(steps[1]!.rate).toBeCloseTo(2, 9);
  });

  it('ревью: присутствие ≤ 1 по построению — три события в одном наступлении часа = одно наблюдение', () => {
    const num: WeekClock = { unitSec: 3600, iso: false };
    const recs = [0.1, 0.4, 0.8].map((h) => ({ id: `x${h}`, node: 'A', resource: 'Аня', arrival: h * 3600, start: h * 3600, end: (h + 0.05) * 3600, censored: false }));
    const a = presenceFromLog(recs, { from: 0, to: 3600 }, num)[0]!;
    const first = a.staffing.steps[0]!;
    expect(first.servers).toBe(1);
    expect(first.presence).toBeUndefined(); // exactly 1, not 3 and not truncated
  });

  it('ревью: стык недель — активность каждое воскресенье 23:00 даёт присутствие ровно 1 (номер недели согласован с окном)', () => {
    const num: WeekClock = { unitSec: 3600, iso: false };
    const recs = [0, 1, 2, 3].map((w) => {
      const t = (w * 168 + 167.5) * 3600;
      return { id: `s${w}`, node: 'A', resource: 'Дежурный', arrival: t, start: t, end: t + 600, censored: false };
    });
    const d = presenceFromLog(recs, { from: 0, to: 4 * 168 * 3600 }, num)[0]!;
    const sun23 = d.staffing.steps.find((s) => 167.5 < s.until)!;
    expect(sun23.servers).toBe(1);
    expect(sun23.presence).toBeUndefined();
  });

  it('час недели: понедельник 00:00 UTC — 0, вторник 10:30 — 34.5', () => {
    expect(hourOfWeek(MON / 1000 - parsed.originSec, CLOCK)).toBeCloseTo(0, 9);
    expect(hourOfWeek(MON / 1000 + 34.5 * 3600 - parsed.originSec, CLOCK)).toBeCloseTo(34.5, 9);
  });

  it('профиль прихода: будни 9–18 ≈ 6/ч, ночь и выходные ≈ 1/ч', () => {
    const p = arrivalProfile(caseStarts(parsed.records), win(), CLOCK);
    expect(p.weeks).toBeGreaterThan(11.9);
    const steps = (p.profile as { steps: Array<{ rate: number }> }).steps;
    const busy: number[] = []; const quiet: number[] = [];
    steps.forEach((s, bin) => { const d = Math.floor(bin / 24); const h = bin % 24; (d < 5 && h >= 9 && h < 18 ? busy : quiet).push(s.rate); });
    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(Math.abs(avg(busy) - 6)).toBeLessThan(0.3);
    expect(Math.abs(avg(quiet) - 1)).toBeLessThan(0.1);
  });

  it('доли переходов: GATE→ACT ≈ 0.7; по классам P ≈ 0.9, R ≈ 0.4', () => {
    const rs = routeShares(parsed.records, net());
    expect(Math.abs(rs.shares['GATE']!['ACT']! - 0.7)).toBeLessThan(0.02);
    expect(Math.abs(rs.sharesByClass!['P']!['GATE']!['ACT']! - 0.9)).toBeLessThan(0.02);
    expect(Math.abs(rs.sharesByClass!['R']!['GATE']!['ACT']! - 0.4)).toBeLessThan(0.03);
    expect(rs.missingOnNet).toEqual([]);
  });

  it('присутствие: Аня в будни 10:00 — ≈ 0.8, в выходные — не в смене', () => {
    const a = presenceFromLog(parsed.records, win(), CLOCK).find((x) => x.resource === 'Аня')!;
    const at = (h: number) => a.staffing.steps.find((s) => h < s.until)!;
    const tue10 = at(24 + 10.5);
    expect(tue10.servers).toBe(1);
    expect(Math.abs((tue10.presence ?? 1) - 0.8)).toBeLessThan(0.16);
    expect(at(5 * 24 + 12).servers).toBe(0);
  });

  it('применение к схеме: доли, классы, профили и расписания — схема валидна; узлы не создаются', () => {
    const res = applyLogToNet(net(), parsed.records, CLOCK);
    expect(res.net.stations.map((s) => s.id)).toEqual(['GATE', 'ACT', 'SKIP']);
    const gate = res.net.stations[0]!;
    expect(Math.abs(gate.out.find((e) => e.to === 'ACT')!.prob - 0.7)).toBeLessThan(0.02);
    expect(Math.abs(gate.out.find((e) => e.to === 'ACT')!.probByClass!['P']! - 0.9)).toBeLessThan(0.02);
    const p = res.net.source.classes!.find((x) => x.id === 'P')!;
    expect(Math.abs(p.share - 0.6)).toBeLessThan(0.02);
    expect(p.profile).toBeDefined();
    expect(res.net.resources!.find((r) => r.id === 'Аня')!.staffing).toBeDefined();
    expect(validateSandbox(res.net).filter((i) => i.severity === 'error')).toEqual([]);
    expect(res.assumptions.join(' ')).toMatch(/оценка снизу/);
  });

  it('переход, которого нет на схеме, — в списке, а не в сети; пустой журнал — отказ, а не затирание', () => {
    const extra = [...parsed.records, { id: 'x1', node: 'ACT', arrival: 10, start: 10, end: 11, censored: false }, { id: 'x1', node: 'REWORK', arrival: 11, start: 11, end: 12, censored: false }];
    const res = applyLogToNet(net(), extra, CLOCK);
    expect(res.missingOnNet).toEqual([{ from: 'ACT', to: 'REWORK', n: 1 }]);
    expect(res.net.stations.some((s) => s.id === 'REWORK')).toBe(false);
    expect(res.warnings.join(' ')).toMatch(/ACT→REWORK ×1/);
    expect(() => applyLogToNet(net(), [], CLOCK)).toThrow(/журнал пуст/);
  });
});

describe('Б1 шаг 2: λ из журнала — метка «замер · журнал»', () => {
  it('прежняя метка λ заменена замером с числом замера; вилка о прежнем числе снята и названа', () => {
    const base = net();
    // without job types — the branch where λ is rewritten from the log
    const { classes: _c, ...src } = base.source;
    const n0: SandboxNet = { ...base, source: src, params: { 'source.lambda': { tag: 'interview', source: 'Анна', lo: 0.1, hi: 9, at: 123 } } };
    const res = applyLogToNet(n0, parsed.records, CLOCK);
    // the range: its edges are about the previous λ and do not apply to the new number
    expect(res.net.params!['source.lambda']).toEqual({
      tag: 'measured', sources: [{ kind: 'log', note: expect.stringMatching(/^журнал: \d+ заявок$/) }], at: markedNumber(res.net, 'source.lambda'),
    });
    expect(res.warnings.some((w) => /вилка λ 0\.1–9 снята: она была о прежнем числе/.test(w))).toBe(true);
    expect(n0.params!['source.lambda']!.tag).toBe('interview');
  });
  it('вилка с одним краем тоже снимается и называется', () => {
    const base = net();
    const { classes: _c, ...src } = base.source;
    const res = applyLogToNet({ ...base, source: src, params: { 'source.lambda': { tag: 'assumed', lo: 0.4 } } }, parsed.records, CLOCK);
    expect(res.net.params!['source.lambda']!.lo).toBeUndefined();
    expect(res.warnings.some((w) => w.startsWith('вилка λ 0.4–… снята'))).toBe(true);
  });
  it('без вилки — о снятии вилки не пишет', () => {
    const base = net();
    const { classes: _c, ...src } = base.source;
    const res = applyLogToNet({ ...base, source: src }, parsed.records, CLOCK);
    expect(res.net.params!['source.lambda']!.tag).toBe('measured');
    expect(res.warnings.some((w) => /вилка λ/.test(w))).toBe(false);
  });
});
