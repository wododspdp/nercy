/**
 * Д4: ФОТ из людей и смен — ставка × оплачиваемое время каждого, за окно прогона.
 *
 *   • свои люди шага (не пул): средняя численность по сменам шага (`staffing`; без смен — `servers`) × окно × ставка
 *     шага (`station.rate` — за единицу времени одного человека);
 *   • люди пула: доля времени В СМЕНЕ × вероятность выйти (`presence`) × окно × ставка человека (`resource.rate`);
 *     дежурство «по звонку» в оплачиваемое время НЕ входит (правило инструмента — названо в разбивке);
 *   • ставки нет — берётся учебная «цена прибора» (`costPerServer`), и строка помечена «ставка не задана».
 *
 * Раньше «серверы» считались как Σ servers × costPerServer × окно: без смен (смена 8 из 24 ч стоила как сутки) и
 * с приборами шагов пула, которые движок не читает (люди пула не стоили ничего). Числа — только из модели.
 */
import type { SandboxNet } from './sandbox.js';
import { expandHidden } from './meeting.js';
import { expandBreaks } from '@ops/core';

export interface PayrollLine {
  /** id шага или человека пула */
  id: string;
  kind: 'station' | 'person';
  label: string;
  /** оплачиваемое время за окно (человеко-единицы времени) */
  paid: number;
  /** ставка за единицу времени */
  rate: number;
  /** ставка своя (true) или учебная цена прибора (false) */
  rateKnown: boolean;
  cost: number;
}

export interface Payroll {
  total: number;
  lines: PayrollLine[];
  /** сколько строк по учебной ставке */
  unknownRates: number;
  /** есть ли у людей пула дежурства «по звонку» (не оплачиваются — правило инструмента) */
  onCallUnpaid: boolean;
  /** внешние исполнители пула (не в ФОТ — их цена в договоре) */
  externalSkipped: string[];
}

type Step = { until: number; servers: number; presence?: number; onCall?: unknown };

/**
 * Ревью 340b150 (H1/M2): оплачиваемое время — интеграл расписания по РЕАЛЬНОМУ окну [from, from + window], как у
 * движка (`packages/core/src/staffing.ts`: фаза t mod period; ступень — пока фаза < until; после последней ступени
 * до конца периода — 0; БЕЗ периода расписание одноразовое — после последней ступени 0 навсегда). Средняя доля
 * за период врала на окне, не кратном периоду (до 25 %), и на одноразовой смене (платила за пустое окно).
 */
export function scheduleIntegral(steps: readonly Step[], period: number | undefined, from: number, to: number, w: (s: Step) => number): number {
  if (!(to > from) || steps.length === 0) return 0;
  // F(x) — ∫ от 0 до x в одноразовом прочтении (x ≥ 0)
  const once = (x: number): number => {
    let prev = 0;
    let acc = 0;
    for (const st of steps) {
      const hi = Math.min(st.until, x);
      if (hi > prev) acc += w(st) * (hi - prev);
      prev = st.until;
      if (prev >= x) break;
    }
    return acc;
  };
  if (period === undefined || !(period > 0)) return once(Math.max(0, to)) - once(Math.max(0, from));
  const full = once(period);
  const G = (t: number): number => {
    const k = Math.floor(t / period);
    return k * full + once(t - k * period);
  };
  return G(to) - G(from);
}

/**
 * Ревью 340b150 (M4): средняя ставка человека (взвешенная по оплачиваемому времени) — цена «прибора» в подсказке
 * об оптимальной загрузке. Ставок нет — учебная цена прибора; людей нет — тоже она.
 */
export function meanRate(net: SandboxNet, fallbackRate: number, from: number, window: number): { rate: number; known: boolean } {
  // веса — оплачиваемое время на окне прогона (смены!), не на произвольном отрезке
  const p = payroll(net, window, fallbackRate, from);
  const paid = p.lines.reduce((a, l) => a + l.paid, 0);
  if (!(paid > 0) || p.unknownRates === p.lines.length) return { rate: fallbackRate, known: false };
  return { rate: p.total / paid, known: p.unknownRates === 0 };
}

/** ФОТ за окно [from, from + window] (единицы модельного времени; from — прогрев). `fallbackRate` — учебная цена прибора. */
export function payroll(net: SandboxNet, window: number, fallbackRate: number, from = 0): Payroll {
  // В8: согласующий из пула работает и тогда, когда все шаги — со своими людьми: ФОТ по развёрнутой сети
  net = expandHidden(net);
  const lines: PayrollLine[] = [];
  const to = from + window;
  const usesPoolNet = net.stations.some((s) => s.staffedBy === 'pool');
  for (const st of net.stations) {
    if (st.staffedBy === 'pool') continue; // людей шага пула движок не читает — платим людям пула
    const paid = st.staffing === undefined || st.staffing.steps.length === 0
      ? st.servers * window
      // П2.3: перерыв (обед) — те же ступени, что движок: на обеде людей нет — и в оплате их нет
      : scheduleIntegral(expandBreaks(st.staffing).steps, st.staffing.period, from, to, (x) => Math.max(0, x.servers));
    const rateKnown = st.rate !== undefined;
    const rate = st.rate ?? fallbackRate;
    lines.push({ id: st.id, kind: 'station', label: st.label?.trim() || st.id, paid, rate, rateKnown, cost: paid * rate });
  }
  let onCallUnpaid = false;
  const externalSkipped: string[] = [];
  if (usesPoolNet) {
    for (const r of net.resources ?? []) {
      // ревью 340b150 (M3): внешний исполнитель — не наш ФОТ (его цена — договор с участником, не ставка × смены)
      if (r.external !== undefined) { externalSkipped.push(r.label?.trim() || r.id); continue; }
      const paid = r.staffing === undefined || r.staffing.steps.length === 0
        ? window
        : scheduleIntegral(expandBreaks(r.staffing).steps, r.staffing.period, from, to, (x) => (x.servers > 0 ? (x.presence ?? 1) : 0));
      if ((r.staffing?.steps ?? []).some((s) => s.servers <= 0 && s.onCall !== undefined)) onCallUnpaid = true;
      // Б-142 (решение владельца 22.11.2026): агент пула без ставки — ФОТ 0 (не человек; подписку задают ставкой rate)
      const agentFree = r.executorType === 'agent' && r.rate === undefined;
      const rateKnown = r.rate !== undefined || agentFree;
      const rate = r.rate ?? (agentFree ? 0 : fallbackRate);
      lines.push({ id: r.id, kind: 'person', label: r.label?.trim() || r.id, paid, rate, rateKnown, cost: paid * rate });
    }
  }
  return {
    total: lines.reduce((a, l) => a + l.cost, 0),
    lines,
    unknownRates: lines.filter((l) => !l.rateKnown).length,
    onCallUnpaid,
    externalSkipped,
  };
}
