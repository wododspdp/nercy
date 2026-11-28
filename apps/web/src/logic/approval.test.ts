/**
 * Approval as a property of a step. Locks:
 *  1. the expansion ≡ the hand-drawn one: the same network with a hidden step built by hand gives bitwise the same numbers;
 *  2. shares (overall, by type, by mark) are split proportionally — the sums are preserved; share 1 — only through approval;
 *  3. totals: approved ≈ share × departed, time = waiting + approval, share of the path, the approver's utilization;
 *     an approver busy with their main work — longer waits;
 *  4. pre-run checks — in words; segregation of duties — a warning;
 *  5. the file, the store (removing the approver removes the approval and says so), the screen.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { simulate } from '@ops/core';
import {
  SANDBOX_SINK, toNetworkCfg, validateSandbox, exportSandbox, importSandbox, type SandboxNet, type SandboxStation,
} from './sandbox.js';
import { expandApprovals, approvalNodeId, approvalOwner, approvalSummary, approvalSummaryMean, type SandboxApproval } from './approval.js';
import { useSandboxStore } from '../sandbox-store.js';
import { ApprovalEditorView, ApprovalResultsView } from '../components/SandboxPanel.js';

const RUN = { seed: 11, warmup: 200, horizon: 10200 };

/** entry → "Booking" (pool people) → exit; the Senior is a separate person; the Manager handles the booking */
function net(approval?: Partial<SandboxApproval>, opts: { seniorDoesBooking?: boolean } = {}): SandboxNet {
  return {
    source: { lambda: 0.6, cv: 1 },
    stations: [{
      id: 'B', label: 'Бронь', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool',
      out: [{ to: SANDBOX_SINK, prob: 1 }],
      ...(approval !== undefined ? { approval: { share: 0.7, by: 'senior', mean: 0.5, ...approval } } : {}),
    }],
    resources: [
      { id: 'mgr', label: 'Менеджер', skills: { B: 1 } },
      // a Senior without work (neither a step nor an approval) is an extra person, the network is invalid: in the scene without approval they are absent
      ...(approval !== undefined || opts.seniorDoesBooking ? [{ id: 'senior', label: 'Старший', skills: opts.seniorDoesBooking ? { B: 1 } : {} }] : []),
    ],
  };
}
const errs = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'error').map((i) => i.text);
const warns = (n: SandboxNet): string[] => validateSandbox(n).filter((i) => i.severity === 'warn').map((i) => i.text);

describe('🔴 В8: развёртка ≡ согласование, нарисованное руками', () => {
  it('побитово те же времена прохода', () => {
    const viaProp = simulate(toNetworkCfg(net({})), RUN);
    const id = approvalNodeId('B', 0);
    const drawn: SandboxNet = {
      source: { lambda: 0.6, cv: 1 },
      stations: [
        { id: 'B', label: 'Бронь', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool',
          out: [{ to: SANDBOX_SINK, prob: 0.30000000000000004 }, { to: id, prob: 0.7 }] },
        { id, serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      resources: [{ id: 'mgr', label: 'Менеджер', skills: { B: 1 } }, { id: 'senior', label: 'Старший', skills: { [id]: 1 } }],
    };
    const byHand = simulate(toNetworkCfg(drawn), RUN);
    expect(viaProp.leadTimes.length).toBeGreaterThan(1000);
    expect(viaProp.leadTimes).toEqual(byHand.leadTimes);
  });

  it('без согласования — та же сеть, тот же объект', () => {
    const n = net();
    expect(expandApprovals(n)).toBe(n);
  });
});

describe('В8: доли делятся пропорционально', () => {
  it('общая, по типам, по меткам — × (1 − p) напрямую и × p через согласование; условия ребра сохранены', () => {
    const n = net({ share: 0.25 });
    n.stations[0]!.out = [
      { to: SANDBOX_SINK, prob: 0.6, probByClass: { VIP: 0.2 }, tag: 'x', probByTag: { y: 0.5 }, key: 'e1' },
      { to: SANDBOX_SINK, prob: 0.4, probByClass: { VIP: 0.8 }, probByTag: { y: 0.5 }, key: 'e2', when: { period: 24, windows: [[9, 18]] } },
    ];
    const ex = expandApprovals(n);
    const b = ex.stations.find((s) => s.id === 'B')!;
    expect(b.approval).toBeUndefined();
    expect(b.out.map((e) => [e.to, e.prob, e.probByClass?.['VIP'], e.probByTag?.['y'], e.tag ?? null, e.key ?? null])).toEqual([
      [SANDBOX_SINK, 0.6 * 0.75, 0.2 * 0.75, 0.5 * 0.75, 'x', 'e1'],
      [approvalNodeId('B', 0), 0.6 * 0.25, 0.2 * 0.25, 0.5 * 0.25, 'x', null],
      [SANDBOX_SINK, 0.4 * 0.75, 0.8 * 0.75, 0.5 * 0.75, null, 'e2'],
      [approvalNodeId('B', 1), 0.4 * 0.25, 0.8 * 0.25, 0.5 * 0.25, null, null],
    ]);
    expect(b.out[3]!.when).toEqual({ period: 24, windows: [[9, 18]] });
    expect(b.out.reduce((a, e) => a + e.prob, 0)).toBeCloseTo(1, 12);
    // after approval — to where the edge led
    expect(ex.stations.find((s) => s.id === approvalNodeId('B', 1))!.out).toEqual([{ to: SANDBOX_SINK, prob: 1 }]);
    expect(ex.resources!.find((r) => r.id === 'senior')!.skills).toEqual({ [approvalNodeId('B', 0)]: 1, [approvalNodeId('B', 1)]: 1 });
    expect(ex.resources!.find((r) => r.id === 'mgr')!.skills).toEqual({ B: 1 });
    expect(approvalOwner(approvalNodeId('B', 1))).toBe('B');
    expect(approvalOwner('B')).toBeNull();
  });

  it('доля 1 — только через согласование', () => {
    const b = expandApprovals(net({ share: 1 })).stations.find((s) => s.id === 'B')!;
    expect(b.out.map((e) => e.to)).toEqual([approvalNodeId('B', 0)]);
  });
});

describe('🔴 В8: итоги согласования', () => {
  it('согласовано ≈ доля × ушедших; время = ожидание + согласование; доля пути в (0; 1)', () => {
    const n = net({});
    const r = simulate(toNetworkCfg(n), RUN);
    const [s] = approvalSummary(n, r);
    expect(s!.approved / r.departures).toBeCloseTo(0.7, 1);
    expect(s!.timeMean).toBeCloseTo(s!.waitMean + 0.5, 12);
    expect(s!.waitMean).toBeGreaterThanOrEqual(0);
    expect(s!.leadShare).toBeGreaterThan(0.1);
    expect(s!.leadShare).toBeLessThan(1);
    expect(s!.byLabel).toBe('Старший');
    // the approver's utilization ≈ the approval flow × the approval time
    expect(s!.approverUtil).toBeCloseTo(0.6 * 0.7 * 0.5, 1);
    // the pass time grew against the network without approval
    expect(r.leadMean).toBeGreaterThan(simulate(toNetworkCfg(net()), RUN).leadMean + 0.3);
  });

  it('согласующий занят и основной работой — ждут его дольше', () => {
    const free = approvalSummary(net({}), simulate(toNetworkCfg(net({})), RUN))[0]!;
    const busyN = net({}, { seniorDoesBooking: true });
    const busy = approvalSummary(busyN, simulate(toNetworkCfg(busyN), RUN))[0]!;
    expect(busy.waitMean).toBeGreaterThan(free.waitMean);
    expect(busy.approverUtil).toBeGreaterThan(free.approverUtil);
  });

  it('среднее по репликациям; нет согласований — пусто', () => {
    const n = net({});
    const reps = [11, 12].map((seed) => simulate(toNetworkCfg(n), { ...RUN, seed }));
    const m = approvalSummaryMean(n, reps)[0]!;
    const each = reps.map((r) => approvalSummary(n, r)[0]!);
    expect(m.approved).toBeCloseTo((each[0]!.approved + each[1]!.approved) / 2, 9);
    expect(m.waitMean).toBeCloseTo((each[0]!.waitMean + each[1]!.waitMean) / 2, 9);
    expect(approvalSummaryMean(net(), reps)).toEqual([]);
  });
});

describe('В8: проверки до прогона — словами', () => {
  it.each([
    [{ share: 0 }, 'доля заявок'],
    [{ share: 1.5 }, 'доля заявок'],
    [{ mean: 0 }, 'время — число > 0'],
    [{ cv: -1 }, 'разброс — число ≥ 0'],
    [{ by: 'нет' }, 'согласует «нет», а такого человека в пуле нет'],
  ])('%j → %s', (patch, why) => {
    expect(errs(net(patch as Partial<SandboxApproval>)).join(' | ')).toContain(why);
  });
  it('повторы на выходе шага — отказ', () => {
    const n = net({});
    n.stations[0]!.out = [{ to: SANDBOX_SINK, prob: 1, retry: { maxAttempts: 2, successProb: 0.5 } } as SandboxStation['out'][number]];
    expect(errs(n).join(' | ')).toContain('повторами на выходе');
  });
  it('годное — без ошибок; разделение обязанностей — предупреждение, только когда согласующий делает шаг', () => {
    expect(errs(net({}))).toEqual([]);
    expect(warns(net({})).join(' ')).not.toContain('разделение обязанностей');
    expect(warns(net({}, { seniorDoesBooking: true })).join(' ')).toContain('разделение обязанностей: «Старший» и делает этот шаг, и согласует');
  });
});

describe('В8: файл', () => {
  it('экспорт → импорт сохраняет согласование', () => {
    const n = net({ cv: 0.4 });
    expect(importSandbox(exportSandbox(n)).net.stations[0]!.approval).toEqual({ share: 0.7, by: 'senior', mean: 0.5, cv: 0.4 });
  });
  it('битое — громкий отказ', () => {
    const text = (approval: unknown): string => JSON.stringify({ kind: 'ops-architect/sandbox-net', version: 1, net: { ...net(), stations: [{ ...net().stations[0], approval }] } });
    expect(() => importSandbox(text({ share: 'много', by: 'senior', mean: 1 }))).toThrow(/approval/);
    expect(() => importSandbox(text({ share: 0.5, by: 7, mean: 1 }))).toThrow(/approval/);
    expect(() => importSandbox(text({ share: 0.5, by: 'senior', mean: 1, cv: 'x' }))).toThrow(/approval/);
  });
});

describe('В8: стор', () => {
  beforeEach(() => useSandboxStore.getState().reset());
  it('удалили согласующего — согласование снято, и это сказано', () => {
    useSandboxStore.setState({ net: net({}) });
    useSandboxStore.getState().removeResource('senior');
    const s = useSandboxStore.getState();
    expect(s.net.stations[0]!.approval).toBeUndefined();
    expect(s.message).toContain('Снято согласование после: «Бронь»');
    expect(errs(s.net)).toEqual([]);
  });
  it('удалили другого — согласование на месте, сообщения о нём нет', () => {
    useSandboxStore.setState({ net: net({}), message: '' });
    useSandboxStore.getState().removeResource('mgr');
    expect(useSandboxStore.getState().net.stations[0]!.approval).toBeDefined();
    expect(useSandboxStore.getState().message ?? '').not.toContain('согласование');
  });
  it('правка undefined снимает согласование', () => {
    useSandboxStore.setState({ net: net({}) });
    useSandboxStore.getState().updateStation('B', { approval: undefined });
    expect('approval' in useSandboxStore.getState().net.stations[0]!).toBe(false);
  });
  it('прогон: итоги согласования в результате', async () => {
    useSandboxStore.setState({ net: net({}), replications: 2, warmup: 100, horizon: 2100 });
    await useSandboxStore.getState().run();
    const rows = useSandboxStore.getState().result!.perApproval;
    expect(rows.map((r) => r.station)).toEqual(['B']);
    expect(rows[0]!.approved).toBeGreaterThan(100);
  }, 60_000);
});

describe('В8: экран', () => {
  it('редактор: без людей — кнопка недоступна и сказано почему; с согласованием — поля и выбор человека', () => {
    const st = net().stations[0]!;
    const none = renderToStaticMarkup(createElement(ApprovalEditorView, { st, people: [], onChange: () => undefined }));
    expect(none).toContain('disabled=""');
    expect(none).toContain('Согласует человек пула');
    const on = renderToStaticMarkup(createElement(ApprovalEditorView, {
      st: net({}).stations[0]!, people: [{ id: 'mgr', label: 'Менеджер' }, { id: 'senior', label: 'Старший' }], onChange: () => undefined,
    }));
    expect(on).toContain('<option value="senior" selected="">Старший</option>');
    expect(on).toContain('доля заявок');
    expect(on).toContain('время согласования');
  });
  it('итоги: узкое место помечено при загрузке > 85 %, «не измерено» — словами', () => {
    const html = renderToStaticMarkup(createElement(ApprovalResultsView, { rows: [
      { station: 'B', label: 'Бронь', by: 'senior', byLabel: 'Старший', approved: 420, waitMean: 1.2, timeMean: 1.7, leadShare: 0.31, approverUtil: 0.9 },
      { station: 'C', label: 'Возврат', by: 'senior', byLabel: 'Старший', approved: 0, waitMean: NaN, timeMean: NaN, leadShare: NaN, approverUtil: 0.5 },
    ] }));
    expect(html).toContain('31.0%');
    expect(html).toContain('90.0% — узкое место');
    expect(html).toContain('не измерено');
    expect(html).not.toContain('50.0% — узкое место');
    expect(renderToStaticMarkup(createElement(ApprovalResultsView, { rows: [] }))).toBe('');
  });
});

describe('В8: согласующему платят', () => {
  it('все шаги со своими людьми, согласует человек пула — он в ФОТ', async () => {
    const { payroll } = await import('./payroll.js');
    const own: SandboxNet = {
      source: { lambda: 0.6, cv: 1 },
      stations: [{ id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }], approval: { share: 0.5, by: 'senior', mean: 0.5 } }],
      resources: [{ id: 'senior', label: 'Старший', skills: {}, rate: 3 }],
    };
    expect(errs(own)).toEqual([]);
    const p = payroll(own, 100, 1);
    const line = p.lines.find((l) => l.id === 'senior');
    expect(line?.cost).toBeCloseTo(300, 9);
    // and the run passes: the expansion includes the pool
    expect(simulate(toNetworkCfg(own), RUN).departures).toBeGreaterThan(1000);
  });
});

describe('В8: добивка мутаций', () => {
  it('разброс согласования доезжает; после согласования — туда, куда вело ребро (не на выход)', () => {
    const n = net({ cv: 0.3 });
    n.stations[0]!.out = [{ to: 'C', prob: 1 }];
    n.stations.push({ id: 'C', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    const hidden = expandApprovals(n).stations.find((s) => s.id === approvalNodeId('B', 0))!;
    expect(hidden.serviceCv).toBe(0.3);
    expect(hidden.serviceMean).toBe(0.5);
    expect(hidden.out).toEqual([{ to: 'C', prob: 1 }]);
    // and in the run: everything that passed approval reached C
    const r = simulate(toNetworkCfg(n), RUN);
    const c = r.stations.find((s) => s.id === 'C')!;
    expect(c.served).toBeGreaterThan(r.departures * 0.95);
  });

  it('доля пути = согласованных × время на согласовании ÷ (среднее число в системе × окно)', () => {
    const n = net({});
    const r = simulate(toNetworkCfg(n), RUN);
    const s = approvalSummary(n, r)[0]!;
    expect(s.leadShare).toBeCloseTo((s.approved * s.timeMean) / (r.Lsystem * r.windowLen), 12);
  });

  it('правка копии сети не меняет согласование оригинала (копия глубокая)', async () => {
    const { removeStation } = await import('./sandbox.js');
    const n = net({});
    n.stations[0]!.out = [{ to: 'C', prob: 1 }];
    n.stations.push({ id: 'C', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    const copy = removeStation(n, 'C');
    copy.stations.find((s) => s.id === 'B')!.approval!.share = 0.1;
    expect(n.stations[0]!.approval!.share).toBe(0.7);
  });

  it('«узкое место» — с 85 %, не раньше', () => {
    const row = (u: number) => ({ station: 'B', label: 'Бронь', by: 's', byLabel: 'Старший', approved: 1, waitMean: 1, timeMean: 1, leadShare: 0.1, approverUtil: u });
    expect(renderToStaticMarkup(createElement(ApprovalResultsView, { rows: [row(0.6)] }))).not.toContain('узкое место');
    expect(renderToStaticMarkup(createElement(ApprovalResultsView, { rows: [row(0.86)] }))).toContain('узкое место');
  });
});

describe('🔴 ревью 9d7ca8a: потребители видят развёрнутую сеть', () => {
  it('H1: формула шага не врёт — согласующий делит людей с шагом, пул общий → формула честно отказывается', async () => {
    const { analyticOverlay } = await import('./sandbox.js');
    const n = net({ share: 1, mean: 1 }, { seniorDoesBooking: true });
    n.source.lambda = 1.2;
    // without the expansion it was ρ = 0.6 and Wq = 0.60 at an engine Wq of 714: the formula for B must match the expanded one
    expect(analyticOverlay(n).stations['B']).toEqual(analyticOverlay(expandApprovals(n)).stations['B']);
    const raw = analyticOverlay({ ...n, stations: n.stations.map(({ approval: _a, ...st }) => st) }).stations['B'];
    expect(analyticOverlay(n).stations['B']).not.toEqual(raw);
  });

  it('H2/M5: план телеметрии и бюджет событий считают и скрытые шаги', async () => {
    const { sandboxTelemetryPlan, estimateEventCount } = await import('./sandbox.js');
    const n = net({ share: 1 });
    const plain = net();
    expect(estimateEventCount(n, 1000, 1)).toBeGreaterThan(estimateEventCount(plain, 1000, 1));
    expect(estimateEventCount(n, 1000, 1)).toBe(estimateEventCount(expandApprovals(n), 1000, 1));
    expect(JSON.stringify(sandboxTelemetryPlan(n))).toBe(JSON.stringify(sandboxTelemetryPlan(expandApprovals(n))));
  });

  it('H4: шаг с согласованием параллельным не делается — причина словами', async () => {
    const { makeParallelBlockReason } = await import('./sandbox.js');
    expect(makeParallelBlockReason(net({}), 'B')).toContain('у шага согласование');
    expect(makeParallelBlockReason(net(), 'B') ?? '').not.toContain('согласование');
  });

  it('H3: скрытый шаг называется по-людски', async () => {
    const { nodeTitle } = await import('./approval.js');
    expect(nodeTitle(approvalNodeId('B', 0), net({}))).toBe('согласование после «Бронь»');
    expect(nodeTitle(approvalNodeId('B', 0))).toBe('согласование после «B»');
    expect(nodeTitle('B', net({}))).toBe('Бронь');
  });

  it('M6/M7/LOW: ограничения названы; id шага с меткой скрытого — ошибка', () => {
    const multi = net({});
    multi.resources![1] = { ...multi.resources![1]!, concurrency: 3 };
    expect(warns(multi).join(' ')).toContain('несколько дел сразу');
    const sw = net({});
    sw.resources![1] = { ...sw.resources![1]!, switchCost: 0.5 };
    expect(warns(sw).join(' ')).toContain('несколько дел сразу');
    expect(warns(net({})).join(' ')).not.toContain('несколько дел сразу');
    const win = net({});
    win.stations[0]!.out = [{ to: SANDBOX_SINK, prob: 1, when: { period: 24, windows: [[9, 18]] } }];
    expect(warns(win).join(' ')).toContain('окна на выходе шага решают маршрут ДО согласования');
    expect(warns(net({})).join(' ')).not.toContain('окна на выходе');
    const bad = net();
    bad.stations[0]!.id = 'X~согласование~0';
    bad.resources![0]!.skills = { 'X~согласование~0': 1 };
    expect(errs(bad).join(' ')).toContain('не может содержать «~согласование~»');
  });
});

describe('ревью 9d7ca8a (H3): карточка решения называет затор на согласовании', () => {
  it('сырой id не печатается; сказано, что рычагов согласования в каталоге нет', async () => {
    const { buildDecision, renderDecisionMarkdown } = await import('./decision.js');
    const { candidateInterventions } = await import('./interventions.js');
    const { buildScenarios } = await import('./uncertainty.js');
    const { DEFAULT_ECONOMICS } = await import('./economics.js');
    const { replicate } = await import('@ops/core');
    const n: SandboxNet = { source: { lambda: 0.6, cv: 1, route: 'S1' }, stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const R = { seed: 7, R: 2, warmup: 50, horizon: 400 };
    const a = await buildDecision({
      net: n, spec: DEFAULT_ECONOMICS, candidates: candidateInterventions(n).slice(0, 2), scenarios: buildScenarios(n),
      run: async (x: SandboxNet) => replicate(toNetworkCfg(x), R), meta: { seed: R.seed, replications: R.R, warmup: R.warmup, horizon: R.horizon, source: 'тест' },
    } as Parameters<typeof buildDecision>[0]);
    expect(a.recommended).toBeTruthy();
    const md = renderDecisionMarkdown({ ...a, bottleneck: { node: approvalNodeId('S1', 0), migrations: 0 } });
    expect(md).toContain('Узкое место по записи прогона — согласование после «S1»: рычагов согласования в каталоге нет');
    expect(md).not.toContain('«S1~согласование~0»');
    expect(renderDecisionMarkdown({ ...a, bottleneck: { node: 'S1', migrations: 0 } })).toContain('Узкое место по записи прогона — «S1»');
  }, 120_000);
});

describe('🔴 браузерный пруф В8: экраны итогов не падают на скрытом шаге согласования', () => {
  it('«Переходный режим» и запись прогона строятся по развёрнутой сети', async () => {
    const { buildRunContext } = await import('./run-context.js');
    const { TransientTool } = await import('../components/TransientPanel.js');
    const { sceneOf } = await import('./balance.js');
    const n = net({});
    const rep = simulate(toNetworkCfg(n), { ...RUN, telemetry: { bucket: 100 } });
    expect(rep.series!.some((p) => p.node === approvalNodeId('B', 0))).toBe(true);
    const ctx = buildRunContext({ source: 'sandbox', title: 'т', net: n, reps: [rep], meta: { seed: RUN.seed, replications: 1, warmup: RUN.warmup, horizon: RUN.horizon, source: 'тест' } as never });
    // before the fix: utilizationSeries reported that the server count of B's approval node was not set — a white screen
    expect(() => renderToStaticMarkup(createElement(TransientTool, { ctx }))).not.toThrow();
    expect(sceneOf(n).serversById[approvalNodeId('B', 0)]).toBe(1);
  });
});
