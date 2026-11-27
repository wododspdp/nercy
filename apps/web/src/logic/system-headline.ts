/**
 * UX-аудит 06.11: итог прогона говорил на языке статистика («поток TH=0.797 · p95 ср.по репликациям=29.0 · p95
 * объединённой выборки=28.8 ← вердикт SLO по нему») — фаундер не мог пересказать результат. Здесь — главное словами
 * бизнеса: где затор, где дольше всего ждут, сколько идёт заявка, сколько выходит и теряется. Числа — ТОЛЬКО из
 * прогона (LLM не считает); техническая строка остаётся в «Подробно».
 */

/** Единица модельного времени из `costs.unitsPerWeek`; без неё — «ед. времени» (не выдумываем часы). */
export function timeUnit(unitsPerWeek: number | undefined): { short: string; known: boolean } {
  switch (unitsPerWeek) {
    case 168: return { short: 'ч', known: true };
    case 10080: return { short: 'мин', known: true };
    case 7: return { short: 'дн', known: true };
    case 1: return { short: 'нед', known: true };
    default: return { short: 'ед. времени', known: false };
  }
}

import { pctText } from './rework.js';
import type { WaitCause } from '@ops/core';
import { stableNum, displayHw, HEADLINE_WAIT_MIN_OBS, type MetricPrecision } from './precision.js';
const num = (x: number, digits = 1): string =>
  Number.isFinite(x) ? x.toLocaleString('ru-RU', { maximumFractionDigits: x >= 100 ? 0 : digits, minimumFractionDigits: 0 }) : '—';
const pct = (x: number): string => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '—');

/** М1: порог «редкого» шага — один на «Сводку» и добор точности (Б-382), живёт в precision.ts */
export { HEADLINE_WAIT_MIN_OBS };

export interface HeadlineLine {
  key: 'bottleneck' | 'longest-wait' | 'why-wait' | 'lead' | 'output' | 'losses' | 'scarce' | 'loops' | 'main';
  label: string;
  value: string;
  note?: string;
  zone?: 'red' | 'warn' | 'ok';
}

export interface HeadlineInput {
  perStation: ReadonlyArray<{
    id: string; rho: number; wq: number; rhoUndefined?: string;
    /** сквозной прогон private reference case 11.11: площадь очереди и её причины — для строки «Почему ждут» */
    lq?: number; waitCause?: WaitCause;
    /** М1: обслужено на шаге — среднее на повтор (× `replications` = наблюдений ожидания) */
    served?: number;
  }>;
  /** М1: повторов прогона — для числа наблюдений шага (нет — порог наблюдений не применяется) */
  replications?: number;
  /**
   * Ревью UX (В1): «95 из 100 — не дольше Y» — смысл квантиля ОБЪЕДИНЁННОЙ выборки (по ней же вердикт SLO),
   * а не среднего p95 по репликациям (`leadP95`). Поэтому — `leadDist`.
   */
  leadDist: { p50: number; p95: number };
  throughput: number;
  /** калькулятор 12.11: точность главных чисел — печатаются только устойчивые знаки (нет — как раньше) */
  precision?: { met: boolean; byKey: Record<string, MetricPrecision> };
  /** среднее на повтор прогона (не сумма) */
  dropped: number;
  abandonedShare: number;
  /** доля вошедших, погибших в мёртвой очереди после исчерпания повторов */
  dlqShare: number;
  /** «мерить не на чем» — признак едет вместе с результатом */
  scarce: { observed: number; perReplication: number; threshold: number } | null;
  /**
   * U2-П7 (Б-820): дороги (среднее по повторам) — для строки «Главное»: ожидание рейса (`heldMean` у партии) и время
   * в пути / у внешнего участника (`inTransitMean`). Нет поля или дорог нет — строки нет (выход прежний бит-в-бит).
   */
  perTransit?: ReadonlyArray<{ id: string; label?: string; inTransitMean: number; heldMean?: number; blockedMean?: number }>;
  /** U2-П7 (Б-820, ревью): ждут впуска снаружи (правило «держать запуск») — среднее число по источнику */
  perHold?: ReadonlyArray<{ source: string; heldMean: number }>;
}

/**
 * Циклы: возвраты на доработку (обратные рёбра обхода; повторы попытки — отдельно) и множитель проходов каждого
 * возврата (null — формула не честна; тогда `refusal` говорит почему).
 */
export interface LoopInfo {
  edges: ReadonlyArray<{ from: string; to: string; prob: number; self: boolean; retry: boolean }>;
  /** множитель проходов шага-цели (все его возвраты разом); null — формула не честна */
  times: ReadonlyMap<string, number | null>;
  refusal: string | null;
}

/**
 * «Почему ждут»: доли причин во всём ожидании (вес — площадь очереди шага); null — причин нет (не замерялись).
 * Б-680: `asset` — «люди свободны, ждут место/прибор» (совместный ресурс `needs`); поле есть, только если в сети
 * есть шаг с `needs` (иначе выход моделей без `needs` — прежний бит-в-бит). Σ пяти долей = total.
 */
export interface WaitSums { offShift: number; busy: number; blocked: number; other: number; asset?: number; total: number }

/** П1.5: суммы причин ожидания по всем шагам (вес — площадь очереди Lq); null — причины не замерялись. Те же числа — у `ops explain`. */
export function waitSums(perStation: HeadlineInput['perStation']): WaitSums | null {
  let total = 0; let off = 0; let busy = 0; let blocked = 0; let other = 0; let asset = 0; let hasAsset = false;
  for (const s of perStation) {
    const w = s.lq;
    if (s.waitCause === undefined || w === undefined || !(w > 0)) continue;
    total += w; off += w * s.waitCause.offShift; busy += w * s.waitCause.busy; blocked += w * s.waitCause.blocked; other += w * s.waitCause.other;
    if (s.waitCause.asset !== undefined) { hasAsset = true; asset += w * s.waitCause.asset; }
  }
  return total > 0 ? { offShift: off, busy, blocked, other, ...(hasAsset ? { asset } : {}), total } : null;
}

export function whyWait(perStation: HeadlineInput['perStation']): HeadlineLine | null {
  const sums = waitSums(perStation);
  if (sums === null) return null;
  const { total, offShift: off, busy, blocked, other, asset } = sums;
  const p = (x: number): string => `${Math.round((x / total) * 100)}%`;
  if (off / total >= 0.5) {
    return { key: 'why-wait', label: 'Почему ждут', value: `никого нет в смене — ${p(off)} всего ожидания`,
      note: 'ждут не из-за нагрузки: людей хватает, но не в те часы — смотрите смены и присутствие', zone: 'red' };
  }
  if (busy / total >= 0.5) {
    return { key: 'why-wait', label: 'Почему ждут', value: `все заняты — ${p(busy)} всего ожидания`, note: 'не хватает рук в рабочие часы', zone: 'warn' };
  }
  if (blocked / total >= 0.5) {
    return { key: 'why-wait', label: 'Почему ждут', value: `готовое некуда отдать — ${p(blocked)} всего ожидания`, note: 'следующий шаг не принимает', zone: 'warn' };
  }
  // Б-680: люди свободны, а места/прибора нет — лекарство не найм, а мощность ресурса (кабинет, подъёмник, стол)
  if (asset !== undefined && asset / total >= 0.5) {
    return { key: 'why-wait', label: 'Почему ждут', value: `ждут место или прибор — ${p(asset)} всего ожидания`,
      note: 'люди свободны, не хватает совместного ресурса (кабинет, подъёмник, стол) — смотрите ресурсы, а не найм', zone: 'warn' };
  }
  return { key: 'why-wait', label: 'Почему ждут', value: `нет в смене ${p(off)}, заняты ${p(busy)}, блокировка ${p(blocked)}${asset !== undefined ? `, ждут место ${p(asset)}` : ''}, прочее ${p(other)}` };
}

/* ── U2-П7 (Б-820): «Главное» — куда уходит время заявки, откуда бы ни шло ── */

/** Подпись дороги для строки «Главное»: внешний участник по паспорту, иначе подпись или id. */
export interface HeadlineTransit { id: string; label?: string; external?: { party: string } }

/**
 * Часть времени ожидания и пути. `count` — среднее ЧИСЛО заявок в этом состоянии за окно (площадь: Lq очереди шага по
 * причине, `heldMean` ждущих рейса, `inTransitMean` в пути, `blockedMean` доехавших, которых следующий узел не принял,
 * `perHold.heldMean` ждущих впуска) — одна шкала, части не пересекаются (balance.ts: дорога = в пути + ждут рейса +
 * не приняты); `perJob` — count ÷ поток на выходе (Литтл): в среднем на ВЫШЕДШУЮ заявку, а не на прошедшую эту часть
 * (null — потока нет). Работа на шагах сюда не входит.
 */
export interface TimeShare {
  kind: 'queue' | 'trip' | 'road' | 'blocked' | 'hold';
  /** у очереди — причина (offShift | busy | blocked | asset | other | all), у дороги — id дороги */
  id: string;
  label: string;
  count: number;
  share: number;
  perJob: number | null;
}

const QUEUE_LABEL: Record<string, string> = {
  offShift: 'очереди шагов: никого нет в смене', busy: 'очереди шагов: все заняты', blocked: 'очереди шагов: готовое некуда отдать',
  asset: 'очереди шагов: ждут место или прибор', other: 'очереди шагов: прочее', all: 'очереди шагов',
};

/**
 * Б-820 (GAPS склада № 1, производства № 1): доли времени ожидания и пути — очереди шагов (по причинам, как «Почему
 * ждут»), ожидание рейса и время на дорогах — в одной шкале (среднее число заявок). null — в сети нет дорог (у таких
 * моделей «Главное» не добавляется, выход прежний) или ждать нечего.
 */
export function timeShares(r: HeadlineInput, net: { transits?: ReadonlyArray<HeadlineTransit> }): { total: number; parts: TimeShare[] } | null {
  const tr = r.perTransit ?? [];
  if (tr.length === 0 || (net.transits ?? []).length === 0) return null;
  const raw: Array<Omit<TimeShare, 'share' | 'perJob'>> = [];
  const sums = waitSums(r.perStation);
  if (sums !== null) {
    for (const k of ['offShift', 'busy', 'blocked', 'asset', 'other'] as const) {
      const v = sums[k];
      if (v !== undefined && v > 0) raw.push({ kind: 'queue', id: k, label: QUEUE_LABEL[k]!, count: v });
    }
  } else {
    const lq = r.perStation.reduce((a, s) => a + (s.lq !== undefined && s.lq > 0 ? s.lq : 0), 0);
    if (lq > 0) raw.push({ kind: 'queue', id: 'all', label: QUEUE_LABEL['all']!, count: lq });
  }
  for (const t of tr) {
    const cfg = (net.transits ?? []).find((x) => x.id === t.id);
    const name = cfg?.external?.party?.trim() || t.label?.trim() || cfg?.label?.trim() || t.id;
    if (t.heldMean !== undefined && Number.isFinite(t.heldMean) && t.heldMean > 0) raw.push({ kind: 'trip', id: t.id, label: `ждут рейса «${name}»`, count: t.heldMean });
    if (Number.isFinite(t.inTransitMean) && t.inTransitMean > 0) {
      raw.push({ kind: 'road', id: t.id, label: cfg?.external !== undefined ? `у внешнего участника «${name}»` : `в пути «${name}»`, count: t.inTransitMean });
    }
    if (t.blockedMean !== undefined && Number.isFinite(t.blockedMean) && t.blockedMean > 0) raw.push({ kind: 'blocked', id: t.id, label: `доехали, но не приняты после «${name}»`, count: t.blockedMean });
  }
  for (const h of r.perHold ?? []) {
    if (Number.isFinite(h.heldMean) && h.heldMean > 0) raw.push({ kind: 'hold', id: `hold:${h.source}`, label: 'ждут впуска (запуск придержан правилом)', count: h.heldMean });
  }
  const total = raw.reduce((a, x) => a + x.count, 0);
  if (!(total > 0)) return null;
  const parts = raw
    .map((x) => ({ ...x, share: x.count / total, perJob: r.throughput > 0 ? x.count / r.throughput : null }))
    .sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : 1));
  return { total, parts };
}

/**
 * Б-820: строка «Главное» — только когда больше всего времени уходит НЕ в очереди шагов (рейс, дорога, внешний
 * участник): «Затор» и «Почему ждут» смотрят только на очереди шагов и назвали бы не ту причину. Иначе — null.
 */
export function mainLine(r: HeadlineInput, net: { transits?: ReadonlyArray<HeadlineTransit> }, unit: string): HeadlineLine | null {
  const t = timeShares(r, net);
  if (t === null) return null;
  const top = t.parts[0]!;
  if (top.kind === 'queue') return null;
  const queue = t.parts.filter((p) => p.kind === 'queue').reduce((a, p) => a + p.share, 0);
  const per = top.perJob === null ? '' : ` (≈ ${num(top.perJob)} ${unit} в среднем на вышедшую заявку)`;
  const cure = top.kind === 'trip' ? 'лекарство — расписание и размер рейса, а не люди на шагах'
    : top.kind === 'blocked' ? 'следующий узел не принимает — смотрите его мощность и место, а не дорогу'
      : top.kind === 'hold' ? 'запуск придержан правилом — смотрите правило впуска, а не люди на шагах'
        : 'лекарство — срок дороги или внешнего участника, а не люди на шагах';
  return {
    key: 'main', label: 'Главное', value: `${top.label} — ${pct(top.share)} всего времени ожидания и пути${per}`,
    note: `очереди шагов (строки «Затор», «Почему ждут») — ${pct(queue)} этого времени; ${cure}; доли — средние числа заявок за окно, время — по закону Литтла на вышедшую заявку (работа на шагах не входит)`,
    zone: 'red',
  };
}

export function systemHeadline(
  r: HeadlineInput,
  net: { stations: ReadonlyArray<{ id: string; label?: string }>; costs?: { unitsPerWeek?: number }; transits?: ReadonlyArray<HeadlineTransit> },
  bottleneckId: string | null,
  loops?: LoopInfo,
): { lines: HeadlineLine[]; unitKnown: boolean } {
  const u = timeUnit(net.costs?.unitsPerWeek);
  const name = (id: string): string => {
    const l = net.stations.find((s) => s.id === id)?.label?.trim();
    return l !== undefined && l !== '' ? `«${l}»` : id;
  };
  const lines: HeadlineLine[] = [];
  // калькулятор 12.11: знаки — по точности (одно число при любом сиде); без оценки точности — прежний формат
  const hwOf = (key: string): number | undefined => displayHw(r.precision?.byKey[key], r.precision?.met ?? false, key);
  const sn = (x: number, key: string, digits = 1): string => (r.precision === undefined ? num(x, digits) : stableNum(x, hwOf(key), digits));

  const b = bottleneckId === null ? undefined : r.perStation.find((s) => s.id === bottleneckId);
  if (b !== undefined) {
    const shared = b.rhoUndefined !== undefined || !Number.isFinite(b.rho);
    lines.push({
      key: 'bottleneck', label: 'Затор', value: name(b.id),
      ...(shared ? { note: 'шаг ведут люди общего пула — загрузка в линзе «Люди»' } : { note: `загрузка ${pct(b.rho)}` }),
      zone: !shared && b.rho >= 0.85 ? 'red' : 'warn',
    });
  } else {
    lines.push({ key: 'bottleneck', label: 'Затор', value: 'не выделяется', zone: 'ok' });
  }

  const waiting = r.perStation.filter((s) => Number.isFinite(s.wq) && s.wq > 0);
  if (waiting.length > 0) {
    /*
     * М1 (сквозная private reference case 24.11): «дольше всего ждут» называл шаг с 3 наблюдениями за весь прогон (редкое решение
     * старшего) — среднее по горстке. Шаг с наблюдениями меньше порога главным не называется; он — в примечании.
     * Нет числа наблюдений (старый результат) или все шаги редкие — как раньше.
     */
    // нет числа наблюдений — NaN, а NaN < порога ложно: шаг не «редкий» (как раньше)
    const obs = (s: (typeof waiting)[number]): number => (s.served ?? NaN) * (r.replications ?? NaN);
    const thin = (s: (typeof waiting)[number]): boolean => obs(s) < HEADLINE_WAIT_MIN_OBS;
    const top = (xs: typeof waiting) => xs.reduce((a, c) => (c.wq > a.wq ? c : a));
    const solid = waiting.filter((s) => !thin(s));
    const w = solid.length > 0 ? top(solid) : top(waiting);
    const rare = top(waiting);
    const notes = ['в среднем в очереди до начала работы'];
    if (rare !== w) notes.push(`дольше ждут на ${name(rare.id)} (${num(rare.wq)} ${u.short}), но там всего ${num(obs(rare), 0)} наблюдений за прогон — по ним не судим`);
    else if (thin(w)) notes.push(`всего ${num(obs(w), 0)} наблюдений за прогон — число ненадёжно`);
    lines.push({ key: 'longest-wait', label: 'Дольше всего ждут', value: `${name(w.id)} — ${sn(w.wq, `wq:${w.id}`)} ${u.short}`, note: notes.join('; ') });
  } else {
    lines.push({ key: 'longest-wait', label: 'Дольше всего ждут', value: 'очередей нет', zone: 'ok' });
  }

  /*
   * Сквозной прогон private reference case (11.11): главный вывод кейса — «ждут не потому, что заняты, а потому, что никого нет в
   * смене» (91% часов ожидания) — в итоге словами не звучал: «Сводка» называла «затор» по загрузке. Причины ожидания
   * движок уже раскладывает (У3); здесь — их сумма по всем шагам, с весом по площади очереди (Lq).
   */
  const why = whyWait(r.perStation);
  if (why !== null) lines.push(why);

  // ревью UX (В1): время — по дошедшим до выхода; ушедшие, отказы и мёртвая очередь сюда не входят — сказано
  lines.push({ key: 'lead', label: 'Заявка идёт от входа до выхода', value: `обычно ${sn(r.leadDist.p50, 'leadP50')} ${u.short}`, note: `95 из 100 дошедших — не дольше ${sn(r.leadDist.p95, 'leadP95')} ${u.short}` });
  lines.push({ key: 'output', label: 'Выходит', value: `${sn(r.throughput, 'throughput', 2)} заявки в ${u.known ? u.short : 'ед. времени'}` });

  // циклы: возвраты на доработку — во сколько раз они умножают проходы шага-цели (объяснение высокой загрузки).
  // Ревью шага 2: при нескольких возвратах на один шаг множитель — на ЦЕЛЬ (все её возвраты разом).
  const rework = loops === undefined ? [] : loops.edges.filter((e) => !e.retry);
  if (rework.length > 0) {
    const byTarget = new Map<string, typeof rework>();
    for (const e of rework) byTarget.set(e.to, [...(byTarget.get(e.to) ?? []), e]);
    const part = ([to, es]: [string, typeof rework]): string => {
      // доля возврата — как ввёл человек (0,5% — не «1%»)
      const what = es.map((e) => (e.self ? `${name(e.from)} переделывает сам ${pctText(e.prob)}` : `${name(e.from)} → ${name(e.to)} ${pctText(e.prob)}`)).join(', ');
      const t = loops?.times.get(to) ?? null;
      return t === null ? what : `${what}: ${name(to)} проходится ×${num(t, 2)}`;
    };
    const groups = [...byTarget.entries()];
    const known = groups.filter(([to]) => (loops?.times.get(to) ?? null) !== null);
    lines.push({
      key: 'loops', label: 'Возвраты на доработку',
      value: groups.slice(0, 3).map(part).join(' · ') + (groups.length > 3 ? ` · ещё ${groups.length - 3}` : ''),
      note: known.length > 0
        ? 'заявка, дошедшая до шага, проходит его в среднем столько раз — во столько же раз выше нагрузка на участок, чем без возвратов'
        : `во сколько раз растут проходы, здесь формулой не посчитать${loops?.refusal ? ` (${loops.refusal})` : ''} — смотрите замер`,
      ...(known.some(([to]) => (loops?.times.get(to) ?? 0) >= 1.5) ? { zone: 'warn' as const } : {}),
    });
  }

  // ревью UX (С6): три канала потерь, как в experiment.ts `lostOf`; dropped — среднее на повтор прогона
  const lost: string[] = [];
  // малые доли потерь — с десятыми (0,8% — не «1%»)
  if (r.abandonedShare > 0) lost.push(`уходят, не дождавшись: ${pctText(r.abandonedShare)}`);
  if (r.dlqShare > 0) lost.push(`гибнут после повторов: ${pctText(r.dlqShare)}`);
  if (r.dropped > 0) lost.push(`не приняты на вход: ${num(r.dropped)} в среднем за повтор прогона`);
  if (lost.length > 0) lines.push({ key: 'losses', label: 'Теряем', value: lost.join(' · '), zone: 'red' });

  // U2-П7 (Б-820): рейс / дорога / внешний участник важнее очередей шагов — сказано ПЕРВЫМ (после «мерить не на чем»)
  const main = mainLine(r, net, u.short);
  if (main !== null) lines.unshift(main);

  // ревью UX (В1): «мерить не на чем» — в главных строках, а не только в свёрнутом «Подробно»
  if (r.scarce !== null) {
    lines.unshift({ key: 'scarce', label: 'Мерить не на чем', value: `дошло ${num(r.scarce.observed, 0)} заявок — ${num(r.scarce.perReplication)} на повтор прогона (порог ${num(r.scarce.threshold, 0)})`, note: 'числа ниже ненадёжны — увеличьте горизонт или число повторов', zone: 'red' });
  }

  return { lines, unitKnown: u.known };
}
