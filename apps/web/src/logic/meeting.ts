/**
 * В7 — планёрка как окно решений: свойство шага, а не нарисованный узел.
 *
 * После шага части заявок нужно решение, которое принимают только на планёрке: она идёт с периодом `period`,
 * первая — в момент `at` (например, раз в 24 ч в 10:00), решение готово через `mean` после её начала. Всё, что
 * накопилось до планёрки, ждёт её и уходит ЦЕЛИКОМ — это и есть цена ритма «раз в день».
 *
 * ⚠ Ограничения (ревью c45d6e4): ряды и журнал событий движка пишут только шаги, поэтому ожидание планёрки не
 * видно на теплокарте, в «узком месте» и в записи прогона — оно в итогах «Планёрки»; формула шага его не знает.
 *
 * Движок не меняется: перед прогоном сеть разворачивается — каждое ребро шага делится на «дальше напрямую»
 * (доля × (1 − p)) и «через планёрку» (доля × p) со скрытой «дорогой»-партией с расписанием выпуска (фаза 8:
 * партия по расписанию уходит целиком). Доли по типам и меткам масштабируются так же, суммы сохраняются.
 */
import type { RunResult } from '@ops/core';
import type { SandboxEdge, SandboxNet, SandboxTransit } from './sandbox.js';
import { expandApprovals } from './approval.js';

export interface SandboxMeeting {
  /** доля заявок, которым после шага нужно решение планёрки, (0; 1] */
  share: number;
  /** как часто планёрка, ед. времени (> 0): 24 — раз в сутки при часах */
  period: number;
  /** когда первая планёрка (0 ≤ at < period): 10 — в 10:00 при часах */
  at: number;
  /** через сколько после начала планёрки решение готово (> 0) */
  mean: number;
}

const MARK = '~планёрка~';

export const meetingNodeId = (stationId: string, i: number): string => `${stationId}${MARK}${i}`;

export function meetingOwner(nodeId: string): string | null {
  const at = nodeId.indexOf(MARK);
  return at < 0 ? null : nodeId.slice(0, at);
}

export const hasMeetings = (net: SandboxNet): boolean => net.stations.some((s) => s.meeting !== undefined);

const scale = (r: Record<string, number> | undefined, k: number): Record<string, number> | undefined =>
  (r === undefined ? undefined : Object.fromEntries(Object.entries(r).map(([c, v]) => [c, v * k])));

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

/** Развёртка планёрок; без них — тот же объект. */
export function expandMeetings(net: SandboxNet): SandboxNet {
  if (!hasMeetings(net)) return net;
  const extra: SandboxTransit[] = [];
  const stations = net.stations.map((st) => {
    const m = st.meeting;
    if (m === undefined) return st;
    const { meeting: _m, ...rest } = st;
    const out: SandboxEdge[] = [];
    st.out.forEach((e, i) => {
      const via = meetingNodeId(st.id, i);
      if (m.share < 1) out.push(splitEdge(e, 1 - m.share, e.to, true));
      out.push(splitEdge(e, m.share, via, false));
      extra.push({
        id: via,
        label: `Планёрка после «${st.label?.trim() || st.id}»`,
        meanTime: m.mean,
        cv: 0,
        batch: { period: m.period, offset: m.at },
        out: [{ to: e.to, prob: 1 }],
      });
    });
    return { ...rest, out };
  });
  return { ...net, stations, transits: [...(net.transits ?? []), ...extra] };
}

/**
 * Все скрытые узлы разом: согласования и планёрки. Каждый, кто сверяет сеть с тем, что крутит движок (сборка,
 * оценки, ряды, ФОТ), обязан звать ЭТУ функцию — урок В8: каждый пропущенный потребитель падал или врал.
 */
export function expandHidden(net: SandboxNet): SandboxNet {
  return expandMeetings(expandApprovals(net));
}

export interface MeetingSummary {
  station: string;
  label: string;
  period: number;
  at: number;
  /** сколько решений прошло через планёрку за окно */
  decided: number;
  /** сколько планёрок было за окно (длина окна ÷ период) */
  meetings: number;
  /** в среднем решений на одной планёрке */
  perMeeting: number;
  /** среднее время от конца шага до решения (ожидание планёрки + `mean`) */
  waitMean: number;
  /** доля всего времени заявок в системе (среднее число в системе × окно), съеденная ожиданием планёрки */
  leadShare: number;
}

/** Итоги планёрок прогона — только из движка (метрики скрытых партий). */
export function meetingSummary(net: SandboxNet, r: RunResult): MeetingSummary[] {
  const out: MeetingSummary[] = [];
  // ревью c45d6e4 (H3): знаменатель — всё время заявок в системе за окно (среднее число в системе × окно), а не
  // «ушедшие × время прохода»: при потерях и застревании прежний давал 972 %
  const totalTime = r.Lsystem * r.windowLen;
  for (const st of net.stations) {
    const m = st.meeting;
    if (m === undefined) continue;
    const nodes = st.out.map((_, i) => r.transits?.find((x) => x.id === meetingNodeId(st.id, i))).filter((x) => x !== undefined);
    const decided = nodes.reduce((a, x) => a + x!.exited, 0);
    // все планёрки окна (и пустые): длина окна ÷ период — счёт по партиям видел бы только планёрки с решениями
    const meetings = r.windowLen / m.period;
    const waitMean = decided > 0 ? nodes.reduce((a, x) => a + x!.exited * x!.meanTime, 0) / decided : NaN;
    out.push({
      station: st.id,
      label: st.label?.trim() || st.id,
      period: m.period,
      at: m.at,
      decided,
      meetings,
      perMeeting: meetings > 0 ? decided / meetings : NaN,
      waitMean,
      leadShare: totalTime > 0 && Number.isFinite(waitMean) ? (decided * waitMean) / totalTime : NaN,
    });
  }
  return out;
}

export function meetingSummaryMean(net: SandboxNet, reps: readonly RunResult[]): MeetingSummary[] {
  const each = reps.map((r) => meetingSummary(net, r));
  if (each.length === 0) return [];
  const avg = (i: number, f: (x: MeetingSummary) => number): number => {
    const xs = each.map((e) => f(e[i]!)).filter((v) => Number.isFinite(v));
    return xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length;
  };
  return each[0]!.map((first, i) => ({
    ...first,
    decided: avg(i, (x) => x.decided),
    meetings: avg(i, (x) => x.meetings),
    perMeeting: avg(i, (x) => x.perMeeting),
    waitMean: avg(i, (x) => x.waitMean),
    leadShare: avg(i, (x) => x.leadShare),
  }));
}
