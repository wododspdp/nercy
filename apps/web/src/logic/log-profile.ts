/**
 * У10 — ЖУРНАЛ СОБЫТИЙ → РИТМ НЕДЕЛИ, ПРИСУТСТВИЕ ЛЮДЕЙ, ДОЛИ ПЕРЕХОДОВ.
 *
 * Чего не хватало импорту Ф40: он оценивал λ одним числом на весь журнал, а реальный
 * поток «днём густо, ночью пусто, в субботу пик» — это профиль по 168 часам недели.
 * Люди «работают 9–18 в будни, но в 20% дней отсутствуют» — тоже по часам. Доли переходов
 * между шагами — из последовательности событий одной заявки.
 *
 * Границы, названные вслух (наследуются из Ф40, docs/plans/phase40-import.md §7):
 *  - ТОПОЛОГИЯ НЕ ВЫВОДИТСЯ. Доли переходов считаются только для узлов, которые человек уже
 *    нарисовал; переход, которого на схеме нет, возвращается списком «в журнале есть, на схеме
 *    нет» — в сеть он не добавляется молча.
 *  - ПРИСУТСТВИЕ — ПО АКТИВНОСТИ. «Нет событий в этот час» ≠ «человека не было»: в тихий час
 *    присутствующий человек не оставляет следа. Поэтому присутствие — оценка СНИЗУ, и это
 *    допущение возвращается в `assumptions`, а метка числа — «условно», а не «замер».
 *  - ЧАСОВОЙ ПОЯС. ISO-метки переводятся в час недели по смещению `tzOffsetH` (по умолчанию 0 =
 *    UTC); числовые метки считаются от понедельника 00:00 (смещение `weekStartH`).
 *  - СЕЗОН. Профиль — средний по окну журнала; для пика и межсезонья журнал режут по датам
 *    и строят профиль на каждом окне отдельно (сцены У4).
 */
import type { RateProfile } from '@ops/core';
import type { LogRecord } from './import-log.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { setMark } from './param-marks.js';
import { cmpCode } from './cmp.js';

export const WEEK_H = 168;

export interface WeekClock {
  /** секунд в единице времени модели (часы — 3600) */
  unitSec: number;
  /** ISO: смещение часового пояса от UTC, ч; числовые: где понедельник 00:00 (ч от нуля журнала) */
  tzOffsetH?: number;
  weekStartH?: number;
  /** метки ISO (эпоха 1970-01-01 — четверг) или числовые */
  iso: boolean;
  /**
   * разбор журнала сдвигает время к нулю журнала (`ParseLogResult.originSec`) — без возврата
   * этого сдвига час недели у ISO-меток считался бы от первой записи, а не от календаря
   */
  originSec?: number;
}

/**
 * Абсолютный час от понедельника 00:00 некой недели (без свёртки): из него и час недели, и
 * номер недели — ОДНОЙ формулой (ревью: номер недели присутствия и знаменатель профиля
 * считались по-разному, и рассогласование пряталось обрезкой доли до 1).
 */
function absHour(tSec: number, c: WeekClock): number {
  // эпоха Unix — четверг 00:00 UTC: от понедельника до четверга 72 ч
  const shift = c.iso ? 72 + (c.tzOffsetH ?? 0) : -(c.weekStartH ?? 0);
  return (tSec + (c.originSec ?? 0)) / 3600 + shift;
}
const mod = (x: number, m: number): number => ((x % m) + m) % m;

/** Час недели [0; 168) с понедельника 00:00. */
export function hourOfWeek(tSec: number, c: WeekClock): number {
  return mod(absHour(tSec, c), WEEK_H);
}

/** Не больше пяти лет почасового обхода — предохранитель от «миллисекунд, принятых за секунды». */
const MAX_WINDOW_H = 24 * 366 * 5;

/**
 * Часовое покрытие окна: сколько часов (с долями на краях) каждый час недели был в окне и
 * какие его наступления («неделя:час») наблюдались. Ревью У10: целые вхождения часа теряли
 * неполные часы по краям окна — приход в неполном часу попадал в числитель, но не в знаменатель.
 */
export function windowExposure(window: { from: number; to: number }, c: WeekClock): { hours: number[]; seen: Set<string> } {
  const hours = new Array<number>(WEEK_H).fill(0);
  const seen = new Set<string>();
  const a = absHour(window.from, c);
  const b = absHour(window.to, c);
  if (b - a > MAX_WINDOW_H) throw new Error(`окно журнала ${((b - a) / 24).toFixed(0)} сут. — больше 5 лет; проверьте единицы времени (--unit)`);
  for (let x = a; x < b;) {
    const next = Math.floor(x) + 1;
    const bin = mod(Math.floor(x), WEEK_H);
    hours[bin]! += Math.min(next, b) - x;
    seen.add(`${Math.floor(Math.floor(x) / WEEK_H)}:${bin}`);
    x = next;
  }
  return { hours, seen };
}

export interface ArrivalProfileResult {
  /** профиль λ(t) в единицах модели: 168 часовых ступеней, цикл неделя */
  profile: RateProfile;
  /** средняя интенсивность по неделе */
  mean: number;
  /** заявок в журнале (по первому событию заявки) */
  cases: number;
  /** сколько полных недель покрывает окно — меньше 2 даёт профиль на одном наблюдении часа */
  weeks: number;
  warnings: string[];
}

/** Первое событие каждой заявки (по id; без id — каждая запись своя заявка). */
export function caseStarts(records: readonly LogRecord[]): Array<{ id: string; t: number; cls?: string }> {
  const first = new Map<string, { t: number; cls?: string }>();
  records.forEach((r, i) => {
    const id = r.id ?? `#${i}`;
    const prev = first.get(id);
    if (prev === undefined || r.arrival < prev.t) first.set(id, { t: r.arrival, ...(r.cls !== undefined ? { cls: r.cls } : prev?.cls !== undefined ? { cls: prev.cls } : {}) });
    else if (prev.cls === undefined && r.cls !== undefined) prev.cls = r.cls;
  });
  return [...first.entries()].map(([id, v]) => ({ id, ...v }));
}

/**
 * Профиль прихода по часам недели: λ(час) = заявок, пришедших в этот час недели / сколько раз
 * этот час был в окне журнала. Окно — [первое событие; последнее событие] журнала (по всем
 * записям), а не по приходам: иначе хвост без приходов выпал бы из знаменателя.
 */
export function arrivalProfile(
  starts: ReadonlyArray<{ t: number }>, window: { from: number; to: number }, c: WeekClock,
): ArrivalProfileResult {
  const warnings: string[] = [];
  const counts = new Array<number>(WEEK_H).fill(0);
  for (const s of starts) counts[Math.floor(hourOfWeek(s.t, c))]!++;
  const weeks = (window.to - window.from) / (WEEK_H * 3600);
  if (weeks < 2) warnings.push(`журнал покрывает ${weeks.toFixed(1)} нед. — каждый час недели наблюдался ≤ 2 раз, профиль шумный; нужен журнал за 4+ недели (или проверьте единицы времени)`);
  const perUnit = c.unitSec / 3600; // заявок в час → в единицу модели
  const { hours } = windowExposure(window, c);
  // λ часа недели = приходы / наблюдённые часы этого часа недели (с долями на краях окна)
  const rates = counts.map((n, bin) => (hours[bin]! > 0 ? (n / hours[bin]!) * perUnit : 0));
  const hToUnit = 3600 / c.unitSec;
  const steps = rates.map((rate, bin) => ({ until: (bin + 1) * hToUnit, rate }));
  const mean = rates.reduce((a, b) => a + b, 0) / WEEK_H;
  if (!(mean > 0)) warnings.push('в окне журнала нет ни одного прихода — профиль нулевой');
  return { profile: { kind: 'piecewise', steps, after: 'repeat' }, mean, cases: starts.length, weeks, warnings };
}

export interface PresenceResult {
  resource: string;
  /** расписание человека в единицах модели: ступени по часам недели, servers 0/1, presence — доля недель */
  staffing: { period: number; steps: Array<{ until: number; servers: number; presence?: number }> };
  /** часов недели, где человек хоть раз был активен */
  activeHours: number;
}

/**
 * Присутствие по часам недели: в какую долю недель у человека была активность в этот час
 * (событие начала, завершения или поступления с его именем). Доля 0 → не в смене; доля p > 0
 * → в смене с вероятностью «на месте» p (У6). Соседние часы с той же долей склеиваются.
 */
export function presenceFromLog(
  records: readonly LogRecord[], window: { from: number; to: number }, c: WeekClock,
): PresenceResult[] {
  const { seen } = windowExposure(window, c);
  const occ = new Array<number>(WEEK_H).fill(0);
  for (const k of seen) occ[Number(k.split(':')[1])]!++;
  const byRes = new Map<string, Set<string>>(); // человек → «неделя:час» — тем же ключом, что окно
  for (const r of records) {
    if (r.resource === undefined) continue;
    const set = byRes.get(r.resource) ?? new Set<string>();
    for (const t of [r.start, r.end, r.start === undefined ? r.arrival : undefined]) {
      if (t === undefined) continue;
      const h = Math.floor(absHour(t, c));
      const key = `${Math.floor(h / WEEK_H)}:${mod(h, WEEK_H)}`;
      // событие ровно на правой границе окна — вне наблюдённых наступлений, не считается
      if (seen.has(key)) set.add(key);
    }
    byRes.set(r.resource, set);
  }
  const hToUnit = 3600 / c.unitSec;
  const out: PresenceResult[] = [];
  for (const [resource, set] of byRes) {
    const hits = new Array<number>(WEEK_H).fill(0);
    for (const k of set) hits[Number(k.split(':')[1])]!++;
    // доля ≤ 1 по построению (ключи активности ⊂ наблюдённых наступлений) — без обрезки, прятавшей бы ошибку
    const share = hits.map((n, bin) => (occ[bin]! > 0 ? n / occ[bin]! : 0));
    // округление до 0.05: оценка по ~10 неделям не имеет больше знаков, а склейка ступеней — читаемость
    const q = share.map((p) => Math.round(p * 20) / 20);
    const steps: Array<{ until: number; servers: number; presence?: number }> = [];
    for (let bin = 0; bin < WEEK_H; bin++) {
      const p = q[bin]!;
      const servers = p > 0 ? 1 : 0;
      const presence = p > 0 && p < 1 ? p : undefined;
      const last = steps[steps.length - 1];
      if (last !== undefined && last.servers === servers && last.presence === presence) last.until = (bin + 1) * hToUnit;
      else steps.push({ until: (bin + 1) * hToUnit, servers, ...(presence !== undefined ? { presence } : {}) });
    }
    out.push({ resource, staffing: { period: WEEK_H * hToUnit, steps }, activeHours: q.filter((p) => p > 0).length });
  }
  return out.sort((a, b) => cmpCode(a.resource, b.resource));
}

export interface RouteShares {
  /** узел → (следующий узел → число переходов); последний шаг заявки ведёт в SINK */
  counts: Record<string, Record<string, number>>;
  /** переходы из журнала между узлами, которых НЕТ на схеме, — не добавляются молча */
  missingOnNet: Array<{ from: string; to: string; n: number }>;
  /** доли по узлам схемы: узел → цель → доля (по рёбрам, которые на схеме есть) */
  shares: Record<string, Record<string, number>>;
  /** то же по классам заявок (если в журнале есть тип заявки) */
  sharesByClass?: Record<string, Record<string, Record<string, number>>>;
}

/** Доли переходов из последовательностей заявок, сверенные со схемой (топология — от человека). */
export function routeShares(records: readonly LogRecord[], net: SandboxNet): RouteShares {
  const byCase = new Map<string, LogRecord[]>();
  records.forEach((r, i) => {
    const id = r.id ?? `#${i}`;
    const list = byCase.get(id) ?? [];
    list.push(r);
    byCase.set(id, list);
  });
  const counts: Record<string, Record<string, number>> = {};
  const clsCounts: Record<string, Record<string, Record<string, number>>> = {};
  const bump = (m: Record<string, Record<string, number>>, a: string, b: string): void => {
    (m[a] ??= {})[b] = ((m[a] ??= {})[b] ?? 0) + 1;
  };
  for (const list of byCase.values()) {
    const seq = [...list].sort((a, b) => (a.start ?? a.arrival) - (b.start ?? b.arrival));
    const cls = seq.find((r) => r.cls !== undefined)?.cls;
    for (let k = 0; k < seq.length; k++) {
      const from = seq[k]!.node;
      const to = k + 1 < seq.length ? seq[k + 1]!.node : SANDBOX_SINK;
      // заявка без завершения последнего шага — ещё в работе: её «уход в SINK» не наблюдён
      if (k + 1 === seq.length && seq[k]!.censored) continue;
      bump(counts, from, to);
      if (cls !== undefined) bump((clsCounts[cls] ??= {}), from, to);
    }
  }
  const onNet = new Map(net.stations.map((s) => [s.id, new Set(s.out.map((e) => e.to))]));
  const missingOnNet: RouteShares['missingOnNet'] = [];
  const toShares = (m: Record<string, Record<string, number>>, report: boolean): Record<string, Record<string, number>> => {
    const res: Record<string, Record<string, number>> = {};
    for (const [from, tos] of Object.entries(m)) {
      const edges = onNet.get(from);
      if (edges === undefined) continue; // узла нет на схеме — его не трогаем
      let total = 0;
      for (const [to, n] of Object.entries(tos)) {
        if (edges.has(to)) total += n;
        else if (report) missingOnNet.push({ from, to, n });
      }
      if (total === 0) continue;
      res[from] = {};
      for (const [to, n] of Object.entries(tos)) if (edges.has(to)) res[from]![to] = n / total;
    }
    return res;
  };
  const shares = toShares(counts, true);
  const classes = Object.keys(clsCounts);
  return {
    counts,
    missingOnNet: missingOnNet.sort((a, b) => b.n - a.n),
    shares,
    ...(classes.length > 0 ? { sharesByClass: Object.fromEntries(classes.map((c) => [c, toShares(clsCounts[c]!, false)])) } : {}),
  };
}

export interface ApplyLogResult {
  net: SandboxNet;
  /** что изменено — показать человеку до применения */
  changes: string[];
  /** что ДОПУЩЕНО, а не измерено */
  assumptions: string[];
  warnings: string[];
  missingOnNet: RouteShares['missingOnNet'];
}

/**
 * Применить журнал к схеме: профиль прихода (по классам — доли и свои профили), доли рёбер
 * существующих узлов, расписания существующих людей. Ничего не создаёт и не удаляет:
 * узлы, рёбра, люди — от человека; журнал даёт только числа.
 */
export function applyLogToNet(net: SandboxNet, records: readonly LogRecord[], c: WeekClock): ApplyLogResult {
  if (records.length === 0) throw new Error('журнал пуст — применять нечего (пустая выгрузка не затирает схему)');
  const next: SandboxNet = structuredClone(net);
  const changes: string[] = [];
  const assumptions: string[] = [
    'присутствие людей — по следам в журнале: «нет событий в этот час» засчитано как «не было», это оценка снизу',
    `час недели — по ${c.iso ? `UTC${(c.tzOffsetH ?? 0) >= 0 ? '+' : ''}${c.tzOffsetH ?? 0}` : 'отсчёту от понедельника 00:00'}`,
  ];
  const warnings: string[] = [];
  const from = Math.min(...records.map((r) => r.arrival));
  const to = Math.max(...records.map((r) => Math.max(r.arrival, r.start ?? -Infinity, r.end ?? -Infinity)));
  const window = { from, to };
  /* ревью У10 (HIGH): ритм НЕДЕЛИ по журналу короче суток — не оценка, а выдумка. Типичная
     причина — единицы: часы, прочитанные как секунды, сжимают 4 недели в 11 минут, и поток
     выходит в тысячи раз больше. Отказ с подсказкой, а не схема с безумными числами. */
  if (to - from < 24 * 3600) {
    throw new Error(`журнал покрывает ${((to - from) / 3600).toFixed(2)} ч — для ритма недели нужно хотя бы неделя; если время записано числами, проверьте единицы (--unit hour|min|sec|ms)`);
  }
  const starts = caseStarts(records);

  // 1. приход: общий профиль, а при типах заявок — доли и профиль каждого класса
  const all = arrivalProfile(starts, window, c);
  warnings.push(...all.warnings);
  const known = new Set((next.source.classes ?? []).map((x) => x.id));
  const logCls = [...new Set(starts.map((s) => s.cls).filter((x): x is string => x !== undefined))];
  if (logCls.length > 0 && known.size > 0) {
    for (const k of logCls) if (!known.has(k)) warnings.push(`тип заявки «${k}» есть в журнале, но нет в схеме — его заявки не учтены в профилях классов`);
    next.source.classes = next.source.classes!.map((cl) => {
      const mine = starts.filter((s) => s.cls === cl.id);
      if (mine.length === 0) return cl;
      const p = arrivalProfile(mine, window, c);
      changes.push(`класс «${cl.id}»: свой профиль прихода по 168 ч, в среднем ${p.mean.toFixed(3)}/ед. (${mine.length} заявок)`);
      return { ...cl, share: mine.length / starts.length, profile: p.profile };
    });
  } else {
    next.source.profile = all.profile;
    next.source.lambda = all.mean;
    /*
     * Б1 шаг 2: λ теперь из журнала — метка о прежнем числе к нему не относится. «Замер · журнал» с числом замера.
     * Ревью 28b58b8 (MED): вилка — абсолютные края про ПРЕЖНЕЕ λ (0.6–0.9 при новом 2.0 перебиралась как «замер»),
     * она снимается и это названо.
     */
    const old = next.params?.['source.lambda'];
    if (old?.lo !== undefined || old?.hi !== undefined) {
      warnings.push(`вилка λ ${old.lo ?? '…'}–${old.hi ?? '…'} снята: она была о прежнем числе, λ теперь из журнала (${all.mean.toFixed(3)}/ед.) — задай вилку заново, если нужна`);
    }
    Object.assign(next, setMark(next, 'source.lambda', { tag: 'measured', sources: [{ kind: 'log', note: `журнал: ${all.cases} заявок` }] }));
    changes.push(`приход: профиль по 168 ч недели, в среднем ${all.mean.toFixed(3)}/ед. (${all.cases} заявок, ${all.weeks.toFixed(1)} нед.)`);
  }

  // 2. доли рёбер — только у рёбер, которые на схеме есть, и только если заявку можно проследить
  const withId = records.some((r) => r.id !== undefined);
  const nodesInLog = new Set(records.map((r) => r.node)).size;
  const rs = withId ? routeShares(records, next) : { counts: {}, missingOnNet: [], shares: {} } as RouteShares;
  // ревью У10 (MED): без номера заявки шаги одной заявки не связать — каждая строка выглядела бы
  // «заявкой из одного шага» с уходом в SINK, и доли рёбер стали бы 100% «выход»
  if (!withId && nodesInLog > 1) {
    warnings.push('в журнале нет номера заявки — шаги одной заявки не связать: доли переходов НЕ применены, а профиль прихода считает строки (шаги), а не заявки');
  }
  for (const st of next.stations) {
    const sh = rs.shares[st.id];
    if (sh === undefined) continue;
    st.out = st.out.map((e) => ({ ...e, prob: sh[e.to] ?? 0 }));
    changes.push(`«${st.id}»: доли выходов из журнала — ${st.out.map((e) => `${e.to} ${(e.prob * 100).toFixed(0)}%`).join(', ')}`);
    if (rs.sharesByClass !== undefined && known.size > 0) {
      /* ревью У10 (HIGH): доля класса пишется только на рёбра, ОТКРЫТЫЕ этому классу (`classes`),
         и нормируется по ним — иначе схема получала долю класса на закрытом ему ребре и сама
         себя отвергала («доля для класса R, но ребро ему закрыто»). */
      for (const [cl, m] of Object.entries(rs.sharesByClass)) {
        if (!known.has(cl) || m[st.id] === undefined) continue;
        const open = st.out.filter((e) => e.classes === undefined || e.classes.includes(cl));
        const total = open.reduce((a, e) => a + (m[st.id]![e.to] ?? 0), 0);
        const closedUse = st.out.filter((e) => !open.includes(e) && (m[st.id]![e.to] ?? 0) > 0);
        if (closedUse.length > 0) warnings.push(`«${st.id}»: в журнале класс «${cl}» шёл по ${closedUse.map((e) => `→${e.to}`).join(', ')}, а на схеме это ребро ему закрыто — эти переходы не учтены`);
        if (!(total > 0)) continue;
        for (const e of open) (e.probByClass ??= {})[cl] = (m[st.id]![e.to] ?? 0) / total;
      }
    }
  }
  if (rs.missingOnNet.length > 0) {
    warnings.push(`в журнале есть переходы, которых нет на схеме (не добавлены): ${rs.missingOnNet.slice(0, 5).map((m) => `${m.from}→${m.to} ×${m.n}`).join(', ')}${rs.missingOnNet.length > 5 ? '…' : ''}`);
  }

  // 3. люди: расписание по часам недели — только тем, кто на схеме есть
  const pres = presenceFromLog(records, window, c);
  const people = new Set((next.resources ?? []).map((r) => r.id));
  for (const p of pres) {
    if (!people.has(p.resource)) { warnings.push(`исполнитель «${p.resource}» есть в журнале, но не на схеме — его расписание не применено`); continue; }
    next.resources = next.resources!.map((r) => (r.id === p.resource ? { ...r, staffing: p.staffing } : r));
    changes.push(`«${p.resource}»: расписание по журналу — активен ${p.activeHours} ч недели`);
  }
  return { net: next, changes, assumptions, warnings, missingOnNet: rs.missingOnNet };
}
