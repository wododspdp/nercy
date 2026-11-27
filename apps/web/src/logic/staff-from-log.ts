/**
 * Ф50-Б0 — ЛЮДИ из лога: кто на скольких направлениях, сколько дел держит в руках
 * одновременно и с какой скоростью работает.
 *
 * Зачем отдельный модуль. Вся модель до сих пор описывала станции: «приборов 3».
 * Реальность владельца другая — один сотрудник сидит на нескольких направлениях,
 * ведёт пять диалогов разом и на разных этапах работает с разной скоростью.
 * Прежде чем чинить ДВИЖОК (блоки Б1–Б6), надо измерить, насколько сильно
 * сегодняшняя модель расходится с этим на ЕГО данных.
 *
 * Три правила, которые здесь соблюдаются буквально:
 *
 * 1. **Занятость — два разных числа.** Объединение интервалов (доля времени, когда
 *    человек занят хоть чем-то) и сумма длительностей (может быть больше окна).
 *    Сумма, поданная как «загрузка», даст 340% и будет выглядеть ошибкой расчёта;
 *    объединение, поданное в одиночку, спрячет многозадачность целиком. Их
 *    ОТНОШЕНИЕ и есть среднее число дел в руках — самая честная мера параллельности.
 *
 * 2. **Наблюдаемое (end − start) при многозадачности — НЕ время работы.** Это ровно
 *    тот же дефект, из-за которого в Ф40 нельзя было выдавать W за τ, только на
 *    уровне человека: если менеджер параллельно ведёт три диалога, «время
 *    обработки» каждого раздуто делением внимания. Поэтому у каждого, кто работает
 *    параллельно, стоит диагноз, а не молчаливая цифра.
 *
 * 3. **Это не рейтинг сотрудников.** Скорость смешана с загрузкой, составом задач и
 *    многозадачностью. Модуль отдаёт числа с оговорками; кадровые выводы из них
 *    делать нельзя, и это сказано на экране, а не в комментарии.
 */
import { estimateServiceTime, checkThinData, type Estimate, type DiagnosisLevel } from '@ops/analytic';
import type { LogRecord } from './import-log.js';

/** Диагнозы уровня человека. Форма совпадает с `Diagnosis` из analytic — там коды про статистику, здесь про людей. */
export interface StaffDiagnosis {
  code: 'multitask-mixed' | 'partial-window' | 'partial-measured' | 'censored'
    | 'clipped' | 'inverted' | 'name-variants' | 'thin' | 'no-service';
  level: DiagnosisLevel;
  message: string;
  /** число, на котором стоит вердикт — чтобы спорить было с чем */
  detail: number;
}

export interface StaffNodeSkill {
  node: string;
  /** сколько заявок этого узла провёл человек */
  handled: number;
  /**
   * Из них с известной длительностью. Отличать «в логе нет времени обработки» от
   * «наблюдение всего одно» обязательно: живой замер показал на экране «нет
   * длительности» там, где она была, — то есть панель врала о СВОИХ данных.
   */
  withDuration: number;
  /** τ по паре (человек, узел); есть только там, где лог даёт длительность */
  serviceMean?: Estimate;
  /**
   * Отношение τ человека к среднему τ узла по ВСЕМ исполнителям.
   * < 1 — быстрее среднего. Величина смешана с составом задач и многозадачностью,
   * поэтому идёт вместе с диагнозами, а не сама по себе.
   */
  relSpeed?: number;
  /**
   * База сравнения (средний τ узла) посчитана в том числе по людям, работавшим
   * параллельно, — значит она РАЗДУТА, и «×0.57» означает не «этот вдвое быстрее»,
   * а «остальные вели по три диалога разом». Без этой пометки число выглядит
   * оценкой человека, хотя является свойством замера.
   */
  baseMixed?: boolean;
}

export interface StaffMember {
  id: string;
  /** всего заявок в логе за этим человеком */
  handled: number;
  /** направления по убыванию объёма */
  nodes: StaffNodeSkill[];
  /** первый старт … последний конец: когда человек вообще присутствовал */
  active: { from: number; to: number };
  /** максимум одновременно открытых заявок */
  maxConcurrent: number;
  /** среднее число открытых заявок ПО ЗАНЯТОМУ времени = сумма / объединение */
  meanConcurrentBusy: number;
  /** доля окна, когда занят хоть чем-то (объединение интервалов) */
  busyShare: number;
  /** сумма длительностей / окно. Может быть > 1 — это и есть параллельная работа */
  workloadShare: number;
  /** доля ЗАНЯТОГО времени, когда открыто ≥ 2 заявок */
  multitaskShare: number;
  /** сколько раз брал заявку, уже имея открытую */
  interleavedStarts: number;
  /** заявок с известным интервалом работы (по ним и считается всё выше) */
  intervals: number;
  /** из них начатых и не закрытых: конец достроен до конца окна, а не измерен */
  openTickets: number;
  diagnoses: StaffDiagnosis[];
}

export interface StaffStats {
  window: { from: number; to: number };
  members: StaffMember[];
  /** записей без исполнителя — считаются, а не выбрасываются молча */
  withoutResource: number;
  withResource: number;
  diagnoses: StaffDiagnosis[];
}

/* ────────────────────────── занятость ────────────────────────── */

export interface Occupancy {
  /** длина объединения интервалов */
  union: number;
  /** длина времени, когда открыто ≥ 2 интервалов */
  atLeast2: number;
  /** сумма длительностей (двойной счёт пересечений — намеренно) */
  sum: number;
  /** максимум одновременных */
  max: number;
  /** сколько интервалов началось в момент, когда уже был открыт другой */
  interleavedStarts: number;
}

/**
 * Заметающая прямая по интервалам работы.
 *
 * Соглашение о совпадающих временах — как в `observedConcurrency` (Ф40): при
 * равных метках сначала освобождение, потом занятие. Иначе мгновенная передача
 * «конец одной = начало другой» насчитает лишнего работника и лишнее
 * «переключение», которых не было.
 */
export function occupancy(intervals: ReadonlyArray<{ from: number; to: number }>): Occupancy {
  const events: Array<{ t: number; delta: number }> = [];
  let sum = 0;
  for (const iv of intervals) {
    if (!(iv.to > iv.from)) {
      // нулевой или отрицательный интервал не даёт ни времени, ни одновременности,
      // но и не является ошибкой строки — мгновенная обработка бывает
      continue;
    }
    sum += iv.to - iv.from;
    events.push({ t: iv.from, delta: 1 });
    events.push({ t: iv.to, delta: -1 });
  }
  if (events.length === 0) return { union: 0, atLeast2: 0, sum: 0, max: 0, interleavedStarts: 0 };
  events.sort((a, b) => (a.t - b.t) || (a.delta - b.delta));

  let cur = 0;
  let max = 0;
  let union = 0;
  let atLeast2 = 0;
  let interleavedStarts = 0;
  let prev = events[0]!.t;
  for (const e of events) {
    const dt = e.t - prev;
    if (dt > 0) {
      if (cur >= 1) union += dt;
      if (cur >= 2) atLeast2 += dt;
    }
    prev = e.t;
    if (e.delta === 1 && cur >= 1) interleavedStarts++;
    cur += e.delta;
    if (cur > max) max = cur;
  }
  return { union, atLeast2, sum, max, interleavedStarts };
}

/* ────────────────────────── сборка по людям ────────────────────────── */

/**
 * Порог, с которого параллельная работа объявляется искажающей время обработки.
 * 1.05 = в среднем человек держит в руках больше одного дела дольше, чем 5%
 * занятого времени. Ниже этого поправка к τ меньше собственной погрешности оценки.
 */
export const MULTITASK_MIX_THRESHOLD = 1.05;

/** Ниже этой доли окна человек считается присутствовавшим лишь частично (смена/отпуск/увольнение). */
export const PARTIAL_WINDOW_THRESHOLD = 0.7;

/** Меньше этого числа наблюдений — относительную скорость по паре (человек, узел) не показываем. */
export const MIN_SKILL_OBSERVATIONS = 5;

export interface StaffOptions {
  window?: { from: number; to: number };
}

export function staffFromLog(records: readonly LogRecord[], opts: StaffOptions = {}): StaffStats {
  // границы окна — циклом: spread в Math.min падает RangeError на логах от ~120k строк
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of records) {
    if (r.arrival < lo) lo = r.arrival;
    if (r.arrival > hi) hi = r.arrival;
    if (r.end !== undefined) {
      if (r.end < lo) lo = r.end;
      if (r.end > hi) hi = r.end;
    }
  }
  const window = opts.window ?? (records.length > 0 ? { from: lo, to: hi } : { from: 0, to: 0 });
  const windowLen = window.to - window.from;

  /**
   * Ключ человека — нормализованное имя: «Аня», «аня» и «Аня  Иванова» с двойным
   * пробелом иначе стали бы тремя сотрудниками с собственной «загрузкой» у каждого.
   * Показываем при этом САМОЕ ЧАСТОЕ написание, а факт склейки объявляем.
   */
  const byMember = new Map<string, LogRecord[]>();
  const variants = new Map<string, Map<string, number>>();
  let withoutResource = 0;
  for (const r of records) {
    const raw = r.resource;
    if (raw === undefined || raw === '') { withoutResource++; continue; }
    const key = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    const list = byMember.get(key);
    if (list) list.push(r);
    else byMember.set(key, [r]);
    const v = variants.get(key) ?? new Map<string, number>();
    v.set(raw, (v.get(raw) ?? 0) + 1);
    variants.set(key, v);
  }
  /** Самое частое написание имени — им и подписываем человека. */
  const displayName = (key: string): string => {
    const v = variants.get(key);
    if (!v) return key;
    let best = key;
    let bestN = -1;
    for (const [raw, n] of v) if (n > bestN) { best = raw; bestN = n; }
    return best;
  };

  /**
   * База для относительной скорости — по ДРУГИМ исполнителям узла, не по всем.
   * Со «всеми» человек сравнивался сам с собой: единственный исполнитель получал
   * ровно ×1.00 («ровно средний по компании»), хотя сравнения не было вовсе, а
   * крупный исполнитель систематически притягивал базу к себе.
   */
  const nodeServicesByMember = new Map<string, Map<string, number[]>>();
  for (const [key, recs] of byMember) {
    for (const r of recs) {
      if (r.service === undefined) continue;
      const perNode = nodeServicesByMember.get(r.node) ?? new Map<string, number[]>();
      const list = perNode.get(key) ?? [];
      list.push(r.service);
      perNode.set(key, list);
      nodeServicesByMember.set(r.node, perNode);
    }
  }
  /** Средний τ узла БЕЗ учёта самого сравниваемого; null — сравнивать не с кем. */
  const baseWithout = (node: string, exceptKey: string): { mean: number; n: number } | null => {
    const perNode = nodeServicesByMember.get(node);
    if (!perNode) return null;
    let sum = 0;
    let n = 0;
    for (const [key, xs] of perNode) {
      if (key === exceptKey) continue;
      for (const x of xs) { sum += x; n++; }
    }
    return n > 0 ? { mean: sum / n, n } : null;
  };

  /**
   * ПРОХОД 1 — занятость каждого. Нужен раньше квалификации: чтобы сказать, что
   * база сравнения раздута многозадачностью, надо сперва знать, кто работал
   * параллельно. Считать это внутри одного прохода нельзя — на первом человеке
   * про остальных ещё ничего не известно.
   */
  interface Pass1 {
    intervals: Array<{ from: number; to: number }>;
    occ: Occupancy;
    /** начатых и не закрытых: их конец ДОСТРОЕН до конца окна, а не измерен */
    openTickets: number;
    /** интервалы, обрезанные границей окна (полностью или частично) */
    clipped: number;
    /** конец раньше начала — битая запись, выброшена, но посчитана */
    inverted: number;
  }
  const occByMember = new Map<string, Pass1>();
  for (const [key, recs] of byMember) {
    const intervals: Array<{ from: number; to: number }> = [];
    let openTickets = 0;
    let clipped = 0;
    let inverted = 0;
    for (const r of recs) {
      if (r.start === undefined) continue;
      // цензурированные (начатые и не закрытые) заняты до конца окна: выкинуть их
      // значило бы занизить одновременность именно в пик
      const rawEnd = r.end ?? window.to;
      if (rawEnd < r.start) { inverted++; continue; }
      if (r.end === undefined) openTickets++;
      /**
       * ОБРЕЗКА ПО ОКНУ. Занятость делится на длину окна, поэтому необрезанный
       * интервал даёт «доля окна 200%» — величина, определённая как доля, не может
       * быть больше единицы, и подпись становится ложной. Окно приходит снаружи
       * (в панели — от оценок узлов, дальше будут рабочие часы), а `start` в его
       * границы не входит вовсе.
       */
      const from = Math.max(r.start, window.from);
      const to = Math.min(rawEnd, window.to);
      if (to <= from) { clipped++; continue; }
      if (from > r.start || to < rawEnd) clipped++;
      intervals.push({ from, to });
    }
    occByMember.set(key, { intervals, occ: occupancy(intervals), openTickets, clipped, inverted });
  }

  /**
   * Кто именно раздувает средний τ узла своей многозадачностью. Хранится ПОИМЁННО,
   * потому что пометка «база раздута многозадачностью коллег» обязана быть правдой:
   * у единственного исполнителя коллег нет, и списывать на них собственную
   * параллельность — то же враньё, только вежливое.
   */
  const mixedByNode = new Map<string, Set<string>>();
  for (const [key, recs] of byMember) {
    const o = occByMember.get(key)!.occ;
    const mean = o.union > 0 ? o.sum / o.union : NaN;
    if (!(Number.isFinite(mean) && mean > MULTITASK_MIX_THRESHOLD)) continue;
    for (const r of recs) {
      if (r.service === undefined) continue;
      const set = mixedByNode.get(r.node) ?? new Set<string>();
      set.add(key);
      mixedByNode.set(r.node, set);
    }
  }

  const members: StaffMember[] = [];
  for (const [key, recs] of byMember) {
    const diagnoses: StaffDiagnosis[] = [];
    const id = displayName(key);

    const { intervals, occ, openTickets, clipped, inverted } = occByMember.get(key)!;

    let activeFrom = Infinity;
    let activeTo = -Infinity;
    for (const iv of intervals) {
      if (iv.from < activeFrom) activeFrom = iv.from;
      if (iv.to > activeTo) activeTo = iv.to;
    }
    const active = intervals.length > 0 ? { from: activeFrom, to: activeTo } : { from: NaN, to: NaN };

    // «нет данных» — это NaN, а не 0: ноль на месте отсутствующего замера читается
    // как «мгновенно/идеально» и является самым опасным враньём (урок Ф49)
    const meanConcurrentBusy = occ.union > 0 ? occ.sum / occ.union : NaN;
    const busyShare = windowLen > 0 && intervals.length > 0 ? occ.union / windowLen : NaN;
    const workloadShare = windowLen > 0 && intervals.length > 0 ? occ.sum / windowLen : NaN;
    const multitaskShare = occ.union > 0 ? occ.atLeast2 / occ.union : NaN;

    // направления и квалификация
    const byNode = new Map<string, LogRecord[]>();
    for (const r of recs) {
      const list = byNode.get(r.node);
      if (list) list.push(r);
      else byNode.set(r.node, [r]);
    }
    const nodes: StaffNodeSkill[] = [];
    for (const [node, nrecs] of byNode) {
      const services = nrecs.map((r) => r.service).filter((s): s is number => s !== undefined);
      const skill: StaffNodeSkill = { node, handled: nrecs.length, withDuration: services.length };
      if (services.length >= 2) {
        const est = estimateServiceTime(services);
        skill.serviceMean = est;
        const base = baseWithout(node, key);
        if (base !== null && base.mean > 0 && base.n >= MIN_SKILL_OBSERVATIONS
            && services.length >= MIN_SKILL_OBSERVATIONS) {
          skill.relSpeed = est.value / base.mean;
          const mixed = mixedByNode.get(node);
          // «коллег» — значит КРОМЕ него самого
          if (mixed && [...mixed].some((k) => k !== key)) skill.baseMixed = true;
        }
        const thin = checkThinData(est, `τ «${id}» на «${node}»`);
        if (thin) diagnoses.push({ code: 'thin', level: thin.level, message: thin.message, detail: thin.detail });
      }
      nodes.push(skill);
    }
    nodes.sort((a, b) => b.handled - a.handled);

    if (Number.isFinite(meanConcurrentBusy) && meanConcurrentBusy > MULTITASK_MIX_THRESHOLD) {
      diagnoses.push({
        code: 'multitask-mixed',
        level: 'warn',
        message:
          `«${id}» держит в руках в среднем ${meanConcurrentBusy.toFixed(2)} дела одновременно ` +
          `(до ${occ.max}). Значит наблюдаемое время обработки — НЕ время работы: в него входит ` +
          `внимание, отданное другим заявкам. Сравнивать скорость людей по этим числам нельзя.`,
        detail: meanConcurrentBusy,
      });
    }
    /**
     * ГЛАВНЫЙ ЗНАМЕНАТЕЛЬ: занятость посчитана только по заявкам с измеренным
     * интервалом. Если их меньше, чем заявок вообще, «занят 1%» относится к одной
     * заявке из ста — и без этой строки читается как «человек простаивает».
     * Причину надо называть верно: это дыра в ЗАМЕРЕ, а не отпуск.
     */
    const measuredShare = recs.length > 0 ? intervals.length / recs.length : NaN;
    if (intervals.length > 0 && intervals.length < recs.length) {
      diagnoses.push({
        code: 'partial-measured',
        level: 'warn',
        message:
          `Занятость «${id}» посчитана по ${intervals.length} заявкам из ${recs.length}: ` +
          `у остальных нет момента взятия в работу. Это дыра в ДАННЫХ, а не простой человека — ` +
          `сравнивать эту долю с чужой, посчитанной по всем заявкам, нельзя.`,
        detail: measuredShare,
      });
    }
    if (openTickets > 0) {
      diagnoses.push({
        code: 'censored',
        level: 'warn',
        message:
          `У «${id}» ${openTickets} заявок начаты и не закрыты: их конец ДОСТРОЕН до конца окна, ` +
          `а не измерен. Один забытый в CRM тикет делает человека занятым «на 100%» — ` +
          `это свойство лога, а не его работы.`,
        detail: openTickets,
      });
    }
    if (clipped > 0) {
      diagnoses.push({
        code: 'clipped',
        level: 'warn',
        message:
          `У «${id}» ${clipped} интервалов работы выходят за окно наблюдения и обрезаны по нему. ` +
          `Иначе «доля окна» вышла бы за 100% — доля, большая единицы, означала бы, что подпись врёт.`,
        detail: clipped,
      });
    }
    if (inverted > 0) {
      diagnoses.push({
        code: 'inverted',
        level: 'warn',
        message: `У «${id}» ${inverted} записей с концом раньше начала — они выброшены из расчёта, но не молча.`,
        detail: inverted,
      });
    }
    const coverage = windowLen > 0 && intervals.length > 0 ? (active.to - active.from) / windowLen : NaN;
    if (Number.isFinite(coverage) && coverage < PARTIAL_WINDOW_THRESHOLD) {
      diagnoses.push({
        code: 'partial-window',
        level: 'warn',
        message:
          `Активность «${id}» видна лишь в ${(coverage * 100).toFixed(0)}% окна наблюдения ` +
          `(по ${intervals.length} измеренным заявкам из ${recs.length}). Если человека в это время ` +
          `не было (смена, отпуск, приход/уход), делить его занятое время на всё окно нечестно.`,
        detail: coverage,
      });
    }
    if (intervals.length === 0) {
      diagnoses.push({
        code: 'no-service',
        level: 'warn',
        message:
          `У «${id}» в логе нет момента взятия в работу — известно только, что заявки за ним ` +
          `числятся. Ни занятость, ни одновременность по такому логу не считаются.`,
        detail: recs.length,
      });
    }

    members.push({
      id,
      handled: recs.length,
      nodes,
      active,
      maxConcurrent: occ.max,
      meanConcurrentBusy,
      busyShare,
      workloadShare,
      multitaskShare,
      interleavedStarts: occ.interleavedStarts,
      intervals: intervals.length,
      openTickets,
      diagnoses,
    });
  }

  members.sort((a, b) => b.handled - a.handled);

  const diagnoses: StaffDiagnosis[] = [];
  const withResource = records.length - withoutResource;
  if (withoutResource > 0 && records.length > 0) {
    const share = withoutResource / records.length;
    diagnoses.push({
      code: 'thin',
      level: share > 0.1 ? 'warn' : 'ok',
      message:
        `Без исполнителя ${withoutResource} записей из ${records.length} ` +
        `(${(share * 100).toFixed(1)}%). Они не отнесены никому — сваливать их в «неизвестного» ` +
        `нельзя: получился бы сотрудник с чудовищной многозадачностью, которого не существует.`,
      detail: share,
    });
  }
  for (const [key, v] of variants) {
    if (v.size <= 1) continue;
    diagnoses.push({
      code: 'name-variants',
      level: 'warn',
      message:
        `Написания «${[...v.keys()].join('», «')}» сведены к одному человеку («${displayName(key)}»). ` +
        `Если это разные люди — правьте лог: иначе их занятость сложилась в одну.`,
      detail: v.size,
    });
  }

  return { window, members, withoutResource, withResource, diagnoses };
}

/**
 * Сколько людей работает больше чем на одном направлении — та самая
 * нестандартизованность, которую сегодняшняя модель («приборов 3 на станции»)
 * выразить не может.
 */
export function crossDirectionCount(stats: StaffStats): number {
  return stats.members.filter((m) => m.nodes.length > 1).length;
}
