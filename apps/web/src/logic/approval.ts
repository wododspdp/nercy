/**
 * В8 — согласование как свойство шага, а не отдельный нарисованный шаг.
 *
 * У шага задаётся: какой доле заявок после него нужно согласование, КТО согласует (человек пула — со своими
 * сменами, присутствием и основной работой) и сколько оно длится. Движок не меняется: перед прогоном сеть
 * РАЗВОРАЧИВАЕТСЯ в обычную — каждое ребро шага делится на «дальше напрямую» (доля × (1 − p)) и «через
 * согласование» (доля × p) со скрытым шагом согласования, который ведёт согласующий. Доли по типам заявок и меткам
 * масштабируются так же, поэтому все суммы долей сохраняются, а маршрут после согласования — тот же, что без него.
 *
 * Ограничение названо: у ребра с повторами (retry) согласование не ставится — повтор принадлежит шагу, и его
 * перенос через согласование менял бы смысл.
 */
import type { RunResult } from '@ops/core';
import type { SandboxEdge, SandboxNet, SandboxStation } from './sandbox.js';
import { expandAgents } from './agent.js';

export interface SandboxApproval {
  /** доля заявок, которым после шага нужно согласование, (0; 1] */
  share: number;
  /** id человека пула, который согласует */
  by: string;
  /** среднее время самого согласования, ед. времени (> 0) */
  mean: number;
  /** разброс времени согласования (cv ≥ 0); по умолчанию 1 */
  cv?: number;
}

const MARK = '~согласование~';

/** id скрытого шага согласования после шага `stationId` на его `i`-м ребре */
export const approvalNodeId = (stationId: string, i: number): string => `${stationId}${MARK}${i}`;

/** это скрытый шаг согласования? → id шага, после которого он стоит */
export function approvalOwner(nodeId: string): string | null {
  const at = nodeId.indexOf(MARK);
  return at < 0 ? null : nodeId.slice(0, at);
}

export const hasApprovals = (net: SandboxNet): boolean => net.stations.some((s) => s.approval !== undefined);

const scale = (r: Record<string, number> | undefined, k: number): Record<string, number> | undefined =>
  (r === undefined ? undefined : Object.fromEntries(Object.entries(r).map(([c, v]) => [c, v * k])));

/** Ребро с теми же условиями (типы, окна, метка), но с долями × k и другим адресатом. */
function splitEdge(e: SandboxEdge, k: number, to: string, keepKey: boolean): SandboxEdge {
  const pc = scale(e.probByClass, k);
  const pt = scale(e.probByTag, k);
  return {
    to,
    prob: e.prob * k,
    ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
    ...(pc !== undefined ? { probByClass: pc } : {}),
    ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
    ...(e.tag !== undefined ? { tag: e.tag } : {}),
    ...(pt !== undefined ? { probByTag: pt } : {}),
    ...(keepKey && e.key !== undefined ? { key: e.key } : {}),
  };
}

/**
 * Развёртка: сеть без `approval` — та же сеть (тот же объект). Иначе — новая сеть со скрытыми шагами согласования
 * и навыками согласующего на них. Проверки (доля, человек, ретраи) — в `validateSandbox`; здесь — только сборка.
 */
export function expandApprovals(net: SandboxNet): SandboxNet {
  // П3а: агент на шаге разворачивается ПЕРВЫМ — все, кто видит развёрнутую сеть (движок, оценка событий, оверлей,
  // ФОТ), видят и его; без агентов — тот же объект
  net = expandAgents(net);
  if (!hasApprovals(net)) return net;
  const extra: SandboxStation[] = [];
  const skillsOf = new Map<string, string[]>();
  const stations = net.stations.map((st) => {
    const a = st.approval;
    if (a === undefined) return st;
    const { approval: _a, ...rest } = st;
    const out: SandboxEdge[] = [];
    st.out.forEach((e, i) => {
      const via = approvalNodeId(st.id, i);
      if (a.share < 1) out.push(splitEdge(e, 1 - a.share, e.to, true));
      out.push(splitEdge(e, a.share, via, false));
      extra.push({
        id: via,
        label: `Согласование после «${st.label?.trim() || st.id}»`,
        serviceMean: a.mean,
        serviceCv: a.cv ?? 1,
        // калькулятор 11.11 (ревью 192f5fe №2): форма разброса — та же, что у шага; иначе «гамма везде» молча
        // оставляла согласование логнормальным, а список допущений его не видел
        ...(st.shape !== undefined ? { shape: st.shape } : {}),
        servers: 1,
        staffedBy: 'pool',
        out: [{ to: e.to, prob: 1 }],
      });
      skillsOf.set(a.by, [...(skillsOf.get(a.by) ?? []), via]);
    });
    return { ...rest, out };
  });
  const resources = (net.resources ?? []).map((r) => {
    const add = skillsOf.get(r.id);
    if (add === undefined) return r;
    return { ...r, skills: { ...r.skills, ...Object.fromEntries(add.map((id) => [id, 1])) } };
  });
  return { ...net, stations: [...stations, ...extra], ...(net.resources !== undefined ? { resources } : {}) };
}

/** Итог согласования после одного шага (одна репликация или среднее по ним). */
export interface ApprovalSummary {
  station: string;
  label: string;
  /** кто согласует */
  by: string;
  byLabel: string;
  /** сколько заявок прошло согласование за окно */
  approved: number;
  /** среднее ожидание согласующего (до начала согласования) на согласуемую заявку */
  waitMean: number;
  /** среднее время на согласовании целиком (ожидание + само согласование) */
  timeMean: number;
  /** доля всего времени заявок в системе, съеденная этим согласованием */
  leadShare: number;
  /** загрузка согласующего (все его работы, не только согласование); NaN — не определена */
  approverUtil: number;
}

/**
 * Итоги согласований прогона. Числа — только из движка: ожидание и число согласованных — метрики скрытых шагов,
 * время самого согласования — заданное среднее (у согласующего скорость 1), загрузка — метрика человека.
 * Доля пути = Σ (согласованных × время на согласовании) ÷ (ушедших × среднее время прохода).
 */
export function approvalSummary(net: SandboxNet, r: RunResult): ApprovalSummary[] {
  const out: ApprovalSummary[] = [];
  // ревью c45d6e4 (H3, тот же класс): всё время заявок в системе за окно, а не «ушедшие × время прохода»
  const totalTime = r.Lsystem * r.windowLen;
  for (const st of net.stations) {
    const a = st.approval;
    if (a === undefined) continue;
    const nodes = st.out.map((_, i) => r.stations.find((x) => x.id === approvalNodeId(st.id, i))).filter((x) => x !== undefined);
    const approved = nodes.reduce((acc, x) => acc + x!.served, 0);
    const waitMean = approved > 0 ? nodes.reduce((acc, x) => acc + x!.served * x!.Wq, 0) / approved : NaN;
    const timeMean = Number.isFinite(waitMean) ? waitMean + a.mean : NaN;
    const who = (net.resources ?? []).find((x) => x.id === a.by);
    const util = r.resources?.find((x) => x.id === a.by)?.utilization;
    out.push({
      station: st.id,
      label: st.label?.trim() || st.id,
      by: a.by,
      byLabel: who?.label?.trim() || a.by,
      approved,
      waitMean,
      timeMean,
      leadShare: totalTime > 0 && Number.isFinite(timeMean) ? (approved * timeMean) / totalTime : NaN,
      approverUtil: util ?? NaN,
    });
  }
  return out;
}

/** Среднее итогов по репликациям (как остальные итоги прогона). */
export function approvalSummaryMean(net: SandboxNet, reps: readonly RunResult[]): ApprovalSummary[] {
  const each = reps.map((r) => approvalSummary(net, r));
  if (each.length === 0) return [];
  const avg = (i: number, f: (x: ApprovalSummary) => number): number => {
    const xs = each.map((e) => f(e[i]!)).filter((v) => Number.isFinite(v));
    return xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
  };
  return each[0]!.map((first, i) => ({
    ...first,
    approved: avg(i, (x) => x.approved),
    waitMean: avg(i, (x) => x.waitMean),
    timeMean: avg(i, (x) => x.timeMean),
    leadShare: avg(i, (x) => x.leadShare),
    approverUtil: avg(i, (x) => x.approverUtil),
  }));
}

/**
 * Ревью 9d7ca8a (H3): имя узла для людей — скрытый шаг называется «согласование после «…»», а не сырым id
 * `B~согласование~0`. Без сети — по id шага-владельца.
 */
export function nodeTitle(id: string, net?: SandboxNet): string {
  // В7: скрытая планёрка — тем же порядком
  const mAt = id.indexOf('~планёрка~');
  if (mAt >= 0) {
    const ms = net?.stations.find((s) => s.id === id.slice(0, mAt));
    return `планёрка после «${ms?.label?.trim() || id.slice(0, mAt)}»`;
  }
  const owner = approvalOwner(id);
  if (owner === null) return net?.stations.find((s) => s.id === id)?.label?.trim() || id;
  const st = net?.stations.find((s) => s.id === owner);
  return `согласование после «${st?.label?.trim() || owner}»`;
}
