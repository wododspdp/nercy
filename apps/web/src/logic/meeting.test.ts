/**
 * A recurring meeting as a decision window. Locks:
 *  1. the expansion ≡ a hand-drawn scheduled "road" batch: bitwise the same numbers;
 *  2. an independent reference: arrivals exactly every 1, a meeting every 24 at 10:00 → mean wait ≈ 12 + decision,
 *     ≈ 24 decisions per meeting, meetings = window ÷ 24;
 *  3. shares split proportionally; pre-run checks in words; file; store; screen; hidden node name;
 *  4. consumers see meetings too (shared `expandHidden` expansion): series, event budget, "in parallel" is forbidden.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { simulate } from '@ops/core';
import {
  SANDBOX_SINK, toNetworkCfg, validateSandbox, exportSandbox, importSandbox, makeParallelBlockReason, type SandboxNet,
} from './sandbox.js';
import { expandMeetings, expandHidden, meetingNodeId, meetingOwner, meetingSummary, meetingSummaryMean, type SandboxMeeting } from './meeting.js';
import { nodeTitle } from './approval.js';
import { useSandboxStore } from '../sandbox-store.js';
import { MeetingEditorView, MeetingResultsView } from '../components/SandboxPanel.js';

const RUN = { seed: 5, warmup: 240, horizon: 24 * 200 };
const WINDOW = RUN.horizon - RUN.warmup;

/** arrivals exactly every 1 → step B (almost instant) → exit */
function net(meeting?: Partial<SandboxMeeting>, opts: { cv?: number } = {}): SandboxNet {
  return {
    source: { lambda: 1, cv: opts.cv ?? 0 },
    stations: [{
      id: 'B', label: 'Заявка', serviceMean: 0.01, serviceCv: 0, servers: 5,
      out: [{ to: SANDBOX_SINK, prob: 1 }],
      ...(meeting !== undefined ? { meeting: { share: 1, period: 24, at: 10, mean: 0.5, ...meeting } } : {}),
    }],
  };
}
const errs = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);

describe('🔴 В7: развёртка ≡ нарисованной руками партии по расписанию', () => {
  it('побитово те же времена прохода', () => {
    const viaProp = simulate(toNetworkCfg(net({ share: 0.4 }, { cv: 1 })), RUN);
    const id = meetingNodeId('B', 0);
    const drawn: SandboxNet = {
      source: { lambda: 1, cv: 1 },
      stations: [{ id: 'B', label: 'Заявка', serviceMean: 0.01, serviceCv: 0, servers: 5, out: [{ to: SANDBOX_SINK, prob: 0.6 }, { to: id, prob: 0.4 }] }],
      transits: [{ id, meanTime: 0.5, cv: 0, batch: { period: 24, offset: 10 }, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    const byHand = simulate(toNetworkCfg(drawn), RUN);
    expect(viaProp.leadTimes.length).toBeGreaterThan(1000);
    expect(viaProp.leadTimes).toEqual(byHand.leadTimes);
  });
  it('без планёрки — тот же объект', () => {
    const n = net();
    expect(expandMeetings(n)).toBe(n);
    expect(expandHidden(n)).toBe(n);
  });
});

describe('🔴 В7: эталон ритма', () => {
  it('ждут ≈ полпериода + решение; ≈ 24 решения на планёрке; планёрок = окно ÷ 24', () => {
    const n = net({});
    const r = simulate(toNetworkCfg(n), RUN);
    const s = meetingSummary(n, r)[0]!;
    // arrivals at integer moments, step 0.01: the wait is discrete uniform → (P + 1)/2 − 0.01 + decision 0.5
    expect(s.waitMean).toBeCloseTo((24 + 1) / 2 - 0.01 + 0.5, 2);
    expect(s.meetings).toBeCloseTo(WINDOW / 24, 9);
    expect(s.perMeeting).toBeGreaterThan(23);
    expect(s.perMeeting).toBeLessThan(25);
    expect(s.leadShare).toBeGreaterThan(0.95); // the step is almost instant — the whole path is waiting for the meeting
    expect(s.leadShare).toBeLessThanOrEqual(1 + 1e-9);
    // without a meeting the lead time ≈ the step time
    expect(simulate(toNetworkCfg(net()), RUN).leadMean).toBeLessThan(0.05);
  });
  it('чаще планёрка — меньше ждут: раз в 8 → (8 + 1)/2 − 0.01 + 0.5', () => {
    const n = net({ period: 8, at: 2 });
    const s = meetingSummary(n, simulate(toNetworkCfg(n), RUN))[0]!;
    expect(s.waitMean).toBeCloseTo((8 + 1) / 2 - 0.01 + 0.5, 2);
  });
  it('доля 0.25 — через планёрку ≈ четверть', () => {
    const n = net({ share: 0.25 }, { cv: 1 });
    const r = simulate(toNetworkCfg(n), RUN);
    expect(meetingSummary(n, r)[0]!.decided / r.departures).toBeCloseTo(0.25, 1);
  });
  it('среднее по репликациям; нет планёрок — пусто', () => {
    const n = net({ share: 0.5 }, { cv: 1 });
    const reps = [5, 6].map((seed) => simulate(toNetworkCfg(n), { ...RUN, seed }));
    const each = reps.map((r) => meetingSummary(n, r)[0]!);
    expect(meetingSummaryMean(n, reps)[0]!.waitMean).toBeCloseTo((each[0]!.waitMean + each[1]!.waitMean) / 2, 9);
    expect(meetingSummaryMean(net(), reps)).toEqual([]);
  });
});

describe('В7: доли делятся пропорционально', () => {
  it('× (1 − p) напрямую и × p через планёрку; после неё — туда же, куда ребро', () => {
    const n = net({ share: 0.3 });
    n.stations[0]!.out = [{ to: 'C', prob: 1, probByClass: { VIP: 0.5 }, key: 'k' }];
    n.stations.push({ id: 'C', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    const ex = expandMeetings(n);
    const b = ex.stations.find((s) => s.id === 'B')!;
    expect(b.meeting).toBeUndefined();
    expect(b.out.map((e) => [e.to, e.prob, e.probByClass?.['VIP'], e.key ?? null])).toEqual([
      ['C', 0.7, 0.35, 'k'], [meetingNodeId('B', 0), 0.3, 0.15, null],
    ]);
    const tr = ex.transits!.find((t) => t.id === meetingNodeId('B', 0))!;
    expect(tr).toMatchObject({ meanTime: 0.5, cv: 0, batch: { period: 24, offset: 10 }, out: [{ to: 'C', prob: 1 }] });
    expect(meetingOwner(meetingNodeId('B', 0))).toBe('B');
    expect(meetingOwner('B')).toBeNull();
  });
  it('доля 1 — только через планёрку', () => {
    expect(expandMeetings(net({})).stations[0]!.out.map((e) => e.to)).toEqual([meetingNodeId('B', 0)]);
  });
});

describe('В7: проверки до прогона — словами', () => {
  it.each([
    [{ share: 0 }, 'доля заявок'],
    [{ share: 1.2 }, 'доля заявок'],
    [{ period: 0 }, 'как часто — число > 0'],
    [{ at: -1 }, 'когда первая'],
    [{ at: 24 }, 'когда первая'],
    [{ mean: 0 }, 'через сколько решение'],
  ])('%j → %s', (patch, why) => {
    expect(errs(net(patch as Partial<SandboxMeeting>)).join(' | ')).toContain(why);
  });
  it('годная — без ошибок; повторы на выходе, согласование вместе с планёркой, id с меткой — ошибки', () => {
    expect(errs(net({}))).toEqual([]);
    const rt = net({});
    rt.stations[0]!.out = [{ to: SANDBOX_SINK, prob: 1, retry: { maxAttempts: 2, successProb: 0.5 } } as never];
    expect(errs(rt).join(' ')).toContain('повторами на выходе');
    const both: SandboxNet = { ...net({}), resources: [{ id: 'p', skills: {} }] };
    both.stations[0]!.approval = { share: 0.5, by: 'p', mean: 1 };
    expect(errs(both).join(' ')).toContain('и согласование, и планёрка');
    const bad = net();
    bad.stations[0]!.id = 'X~планёрка~0';
    expect(errs(bad).join(' ')).toContain('не может содержать «~планёрка~»');
  });
  it('«параллельно» для шага с планёркой — запрет с причиной', () => {
    expect(makeParallelBlockReason(net({}), 'B')).toContain('у шага планёрка');
    expect(makeParallelBlockReason(net(), 'B') ?? '').not.toContain('планёрка');
  });
});

describe('В7: файл', () => {
  it('экспорт → импорт сохраняет планёрку; битая — громкий отказ', () => {
    expect(importSandbox(exportSandbox(net({ at: 9 }))).net.stations[0]!.meeting).toEqual({ share: 1, period: 24, at: 9, mean: 0.5 });
    const text = (meeting: unknown): string => JSON.stringify({ kind: 'ops-architect/sandbox-net', version: 1, net: { ...net(), stations: [{ ...net().stations[0], meeting }] } });
    expect(() => importSandbox(text({ share: 1, period: 'день', at: 10, mean: 1 }))).toThrow(/meeting/);
    expect(() => importSandbox(text({ share: 1, period: 24, mean: 1 }))).toThrow(/meeting/);
  });
});

describe('В7: потребители видят планёрки', () => {
  it('🔴 ревью c45d6e4 (M1): бюджет событий с планёркой БОЛЬШЕ, чем без (вход, выход, выпуски), и не меньше факта', async () => {
    const { estimateEventCount } = await import('./sandbox.js');
    const n = net({ share: 0.5 }, { cv: 1 });
    n.stations[0]!.out = [{ to: 'C', prob: 1 }];
    n.stations.push({ id: 'C', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    const plain = { ...n, stations: n.stations.map(({ meeting: _m, ...st }) => st) };
    // λ·H·(1 + ΣV) — the same; + λ·H·(share·2) — road entry/exit; + H/period × edges — releases
    expect(estimateEventCount(n, 1000, 1)).toBeCloseTo(estimateEventCount(plain, 1000, 1) + 1000 * 0.5 * 2 + 1000 / 24, 6);
  });
  it('🔴 ревью c45d6e4 (H1): формула шага ПОСЛЕ планёрки видит весь поток (ρ как без планёрки) и сказано «верь прогону»', async () => {
    const { analyticOverlay } = await import('./sandbox.js');
    const n = net({ share: 0.5 }, { cv: 1 });
    n.stations[0]!.out = [{ to: 'C', prob: 1 }];
    n.stations.push({ id: 'C', serviceMean: 0.9, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    const plain = { ...n, stations: n.stations.map(({ meeting: _m, ...st }) => st) };
    expect(analyticOverlay(n).stations['C']!.rho).toBeCloseTo(analyticOverlay(plain).stations['C']!.rho, 12);
    expect(analyticOverlay(n).stations['C']!.rho).toBeCloseTo(0.9, 6);
    expect(validateSandbox(n).filter((i) => i.severity === 'warn').map((i) => i.text).join(' ')).toContain('ожидание планёрки не учитывает — верь прогону');
  });
  it('скрытый узел называется по-людски', () => {
    expect(nodeTitle(meetingNodeId('B', 0), net({}))).toBe('планёрка после «Заявка»');
    expect(nodeTitle(meetingNodeId('B', 0))).toBe('планёрка после «B»');
  });
  it('🔴 ревью c45d6e4 (H2): первая планёрка позже конца прогона — ошибка, а не тихий «выигрыш»', () => {
    const n = net({ share: 0.3, period: 10000, at: 9000 }, { cv: 1 });
    const e = validateSandbox(n, { horizon: 8000, replications: 1 }).filter((i) => i.severity === 'error').map((i) => i.text).join(' ');
    expect(e).toContain('первая в 9000 — позже конца прогона 8000');
    expect(validateSandbox(n, { horizon: 9500, replications: 1 }).filter((i) => i.severity === 'error')).toEqual([]);
  });
  it('🔴 ревью c45d6e4 (H3): доля пути ≤ 1 и при потерях (терпение) — знаменатель всё время в системе', () => {
    const n = net({}, { cv: 1 });
    n.source.patienceMean = 0.3;
    n.stations[0]!.out = [{ to: 'C', prob: 1 }];
    n.stations.push({ id: 'C', serviceMean: 3, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    const r = simulate(toNetworkCfg(n), RUN);
    const s = meetingSummary(n, r)[0]!;
    expect(s.leadShare).toBeLessThanOrEqual(1.02);
    expect(s.leadShare).toBeCloseTo((s.decided * s.waitMean) / (r.Lsystem * r.windowLen), 12);
  });
  it('L3: id дороги с меткой планёрки — ошибка', () => {
    const n: SandboxNet = { ...net(), transits: [{ id: 'B~планёрка~0', meanTime: 1, cv: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    expect(errs(n).join(' ')).toContain('id дороги не может содержать «~планёрка~»');
  });
});

describe('В7: стор и экран', () => {
  beforeEach(() => useSandboxStore.getState().reset());
  it('правка undefined снимает планёрку; прогон несёт итоги', async () => {
    useSandboxStore.setState({ net: net({}, { cv: 1 }), replications: 2, warmup: 100, horizon: 2500 });
    await useSandboxStore.getState().run();
    const rows = useSandboxStore.getState().result!.perMeeting;
    expect(rows.map((r) => r.station)).toEqual(['B']);
    expect(rows[0]!.decided).toBeGreaterThan(1000);
    useSandboxStore.getState().updateStation('B', { meeting: undefined });
    expect('meeting' in useSandboxStore.getState().net.stations[0]!).toBe(false);
  }, 60_000);
  it('редактор: кнопка «+ планёрка»; с планёркой — поля ритма', () => {
    expect(renderToStaticMarkup(createElement(MeetingEditorView, { st: net().stations[0]!, onChange: () => undefined }))).toContain('+ планёрка');
    const on = renderToStaticMarkup(createElement(MeetingEditorView, { st: net({}).stations[0]!, onChange: () => undefined }));
    for (const w of ['как часто (период)', 'когда первая', 'решение через', 'доля заявок']) expect(on).toContain(w);
  });
  it('итоги: ритм словами, «не измерено» — словами, пусто — ничего', () => {
    const html = renderToStaticMarkup(createElement(MeetingResultsView, { rows: [
      { station: 'B', label: 'Заявка', period: 24, at: 10, decided: 4700, meetings: 196, perMeeting: 24, waitMean: 12.5, leadShare: 0.99 },
      { station: 'C', label: 'Возврат', period: 24, at: 10, decided: 0, meetings: 196, perMeeting: 0, waitMean: NaN, leadShare: NaN },
    ] }));
    expect(html).toContain('раз в 24, первая в 10');
    expect(html).toContain('99.0%');
    expect(html).toContain('не измерено');
    expect(renderToStaticMarkup(createElement(MeetingResultsView, { rows: [] }))).toBe('');
  });
});

describe('В7: добивка мутаций', () => {
  it('планёрок — все в окне, и пустые: редкие решения, частые планёрки', () => {
    const n = net({ share: 0.05, period: 1, at: 0.5 }, { cv: 1 });
    const r = simulate(toNetworkCfg(n), RUN);
    const s = meetingSummary(n, r)[0]!;
    expect(s.meetings).toBeCloseTo(WINDOW / 1, 9);
    expect(s.perMeeting).toBeLessThan(0.1);
  });
  it('ожидание — по всем рёбрам шага (взвешено), доля пути — точной формулой', () => {
    const n = net({ share: 0.5 }, { cv: 1 });
    n.stations[0]!.out = [{ to: SANDBOX_SINK, prob: 0.5 }, { to: 'C', prob: 0.5 }];
    n.stations.push({ id: 'C', serviceMean: 3, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    const r = simulate(toNetworkCfg(n), RUN);
    const s = meetingSummary(n, r)[0]!;
    const legs = [0, 1].map((i) => r.transits!.find((t) => t.id === meetingNodeId('B', i))!);
    const want = (legs[0]!.exited * legs[0]!.meanTime + legs[1]!.exited * legs[1]!.meanTime) / (legs[0]!.exited + legs[1]!.exited);
    expect(legs[0]!.meanTime).not.toBeCloseTo(legs[1]!.meanTime, 6);
    expect(s.waitMean).toBeCloseTo(want, 12);
    expect(s.leadShare).toBeCloseTo((s.decided * s.waitMean) / (r.Lsystem * r.windowLen), 12);
  });
  it('копия сети не делит планёрку с оригиналом', async () => {
    const { removeStation } = await import('./sandbox.js');
    const n = net({});
    n.stations[0]!.out = [{ to: 'C', prob: 1 }];
    n.stations.push({ id: 'C', serviceMean: 0.1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    removeStation(n, 'C').stations[0]!.meeting!.period = 7;
    expect(n.stations[0]!.meeting!.period).toBe(24);
  });
});
