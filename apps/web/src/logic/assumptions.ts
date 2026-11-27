/**
 * А7 «пусто = пусто, список допущений»: всё, на чём модель держится, но что никто не назвал, не измерил или не
 * подтвердил, — одним списком словами. Ничего не подставляется молча: если число стоит, а откуда оно — не сказано,
 * это видно.
 *
 * Пять видов:
 *   • gap       — «не задано»: число-заглушка, чтобы модель считалась (новый шаг, журнал не дал);
 *   • assumed   — «условно»: число принято без замера (как его видит `originOf`: поправленный замер — тоже здесь);
 *   • draft     — «черновик»: «из интервью» или «замер» без подтверждения (один источник или ни одного, не журнал);
 *   • unmarked  — у числа нет метки вовсе, или пометить его нельзя (смены, люди пула, профиль, дороги…);
 *   • default   — правило инструмента вместо данных: учебные цены, не заданная единица времени, время типа заявок
 *                 с шага, «ждёт сколько угодно», «очередь без предела», сдвиг клиента 0.
 * Числа, которые модель не читает (люди шага при пуле или сменах, λ/cv при профиле, вес класса со своим профилем),
 * в список не идут — ни с меткой, ни без.
 *
 * Волна U1 (П3): дороги, поток класса по профилю, числа агента шага и агента пула — числа меток (Б-17, Б-95, Б-141).
 *
 * Ревью 593ab26: доли переходов и сдвиг клиента — тоже числа меток; «из интервью»/«замер» без источников — черновик;
 * класс со своим числом берёт недостающее у ВХОДНОГО шага и на всех шагах; смены шага заменяют «людей».
 */
import type { SandboxNet, SandboxStation } from './sandbox.js';
import { sourceRoute } from './sandbox.js';
import { edgePath, liveMarks, markOwnerWord, paramValue, presenceMean, STATION_FIELDS } from './param-marks.js';
import { originOf, tagOf } from './origin.js';
import { DEFAULT_ECONOMICS, trainingPricesNote, type EconomicsSpec } from './economics.js';
import { timeUnit } from './system-headline.js';
import { payroll } from './payroll.js';

export type AssumptionKind = 'gap' | 'assumed' | 'draft' | 'unmarked' | 'default';

export interface Assumption {
  kind: AssumptionKind;
  /** кого касается: id шага, «source» или «*» (вся модель) — для перехода к шагу */
  about: string;
  text: string;
}

export const ASSUMPTION_KIND_LABEL: Record<AssumptionKind, string> = {
  gap: 'не задано (заглушка)',
  assumed: 'условно',
  draft: 'черновик — один источник или ни одного',
  unmarked: 'без метки — откуда число, не сказано',
  default: 'правило инструмента вместо данных',
};

const aboutOf = (p: string): string => (p.startsWith('source.') || p.startsWith('class.') ? 'source'
  : p.startsWith('person.') || p === 'costs.unitsPerWeek' ? '*' : p.slice(0, p.indexOf('.')));

/** Число, которое движок не читает: люди шага при пуле или сменах, λ/cv входа при профиле по часам. */
export function unreadNumber(net: SandboxNet, p: string): boolean {
  if (net.source.profile !== undefined && (p === 'source.lambda' || p === 'source.cv')) return true;
  // Б-17: у класса со своим профилем вес `share` не действует — интенсивность задаёт профиль (`class.<id>.lambda`)
  const cs = /^class\.([^.]+)\.share$/.exec(p);
  if (cs !== null && net.source.classes?.find((c) => c.id === cs[1])?.profile !== undefined) return true;
  const st = net.stations.find((s) => `${s.id}.servers` === p);
  return st !== undefined && (st.staffedBy === 'pool' || st.staffing !== undefined);
}

/**
 * U3-П2 (Б-701): числа, которые в модели ЕСТЬ, но движок их не читает, — с причиной. `markablePaths` их отбрасывает
 * (пометить и перебирать бессмысленно), но молчать о них нельзя: число стоит в модели и выглядит действующим.
 * Порядок: cv входа, люди шагов, доли классов (как в модели). λ входа при профиле сюда не входит: метка λ — о масштабе профиля.
 */
export function unreadPaths(net: SandboxNet): Array<{ path: string; why: string }> {
  const out: Array<{ path: string; why: string }> = [];
  if (net.source.profile !== undefined) out.push({ path: 'source.cv', why: 'поток на входе задан профилем по часам — разброс cv входа в симуляции не действует' });
  for (const st of net.stations) {
    if (st.staffedBy === 'pool') out.push({ path: `${st.id}.servers`, why: `людей шага «${st.label?.trim() || st.id}» задаёт пул (кто из людей умеет шаг) — число servers не действует` });
    else if (st.staffing !== undefined) out.push({ path: `${st.id}.servers`, why: `людей шага «${st.label?.trim() || st.id}» задают смены по часам — число servers не действует` });
  }
  for (const c of net.source.classes ?? []) {
    if (c.profile !== undefined) out.push({ path: `class.${c.id}.share`, why: `у типа «${c.id}» свой профиль по часам — интенсивность задаёт профиль, доля share не действует` });
  }
  return out.filter((x) => unreadNumber(net, x.path));
}

/** Пути чисел, которые модель читает и которые можно пометить (шаг, доли, вход, сдвиг клиента). */
export function markablePaths(net: SandboxNet): string[] {
  const out: string[] = [];
  for (const st of net.stations) {
    for (const f of STATION_FIELDS) out.push(`${st.id}.${f}`);
    const targets = st.out.map((e) => e.to);
    // единственный выход — не число (всё уходит туда); в цель с двумя рёбрами путь доли не однозначен
    if (st.out.length >= 2) for (const to of new Set(targets)) if (targets.filter((t) => t === to).length === 1) out.push(edgePath(st.id, to));
  }
  out.push('source.lambda', 'source.cv');
  if (net.source.appointment !== undefined) out.push('source.lateShift', 'source.lateScale');
  for (const c of net.source.classes ?? []) if (c.appointment !== undefined) out.push(`class.${c.id}.lateShift`, `class.${c.id}.lateScale`);
  // Б2/Б3: заданные ставки, доли и свои времена классов, единица времени — числа, о которых можно сказать, откуда они
  for (const st of net.stations) if (st.rate !== undefined && st.staffedBy !== 'pool') out.push(`${st.id}.rate`);
  for (const r of net.resources ?? []) if (r.rate !== undefined) out.push(`person.${r.id}.rate`);
  // W4b (М4): присутствие человека в смене — где расписание его задаёт (на private reference case это 92 % ожидания)
  for (const r of net.resources ?? []) if (presenceMean(r.staffing) !== undefined) out.push(`person.${r.id}.presence`);
  for (const c of net.source.classes ?? []) {
    out.push(`class.${c.id}.share`);
    if (c.serviceMean !== undefined) out.push(`class.${c.id}.serviceMean`);
  }
  if (net.costs?.unitsPerWeek !== undefined) out.push('costs.unitsPerWeek');
  // Б-17: дорога — время в пути и разброс; класс со своим профилем — поток класса (средняя профиля, метка — о масштабе)
  for (const t of net.transits ?? []) out.push(`${t.id}.meanTime`, `${t.id}.cv`);
  for (const c of net.source.classes ?? []) if (c.profile !== undefined) out.push(`class.${c.id}.lambda`);
  // Б-95: агент шага — скорость и доля переделки всегда (по умолчанию 1 и 0 — это тоже допущение: «агент не
  // ошибается»), эскалация — где есть шаг людей, цена вызова — где задана (как ставка); подзадачи — в режиме assist
  for (const st of net.stations) {
    const a = st.agent;
    if (a === undefined) continue;
    out.push(`${st.id}.agent.speed`, `${st.id}.agent.reworkShare`);
    if (a.escalateTo !== undefined) out.push(`${st.id}.agent.escalateShare`);
    if (a.costPerCall !== undefined) out.push(`${st.id}.agent.costPerCall`);
    if ((a.mode ?? 'replace') === 'assist') {
      for (const u of st.subtasks ?? []) if (u.executor === 'agent' || u.executor === 'either') out.push(`${st.id}.sub.${u.id}.fit`);
    }
  }
  // Б-141: агент пула — исход прохода и скорости по шагам (`skills`); скорости людей пула — пометить можно
  // (`person.<id>.skill.<шаг>`), но в список чисел не идут: их десятки, и о них одной строкой говорит «люди пула»
  for (const r of net.resources ?? []) {
    if (r.executorType !== 'agent') continue;
    out.push(`person.${r.id}.agent.reworkShare`);
    if (r.agent?.escalateTo !== undefined) out.push(`person.${r.id}.agent.escalateShare`);
    if (r.agent?.costPerCall !== undefined) out.push(`person.${r.id}.agent.costPerCall`);
    for (const s of Object.keys(r.skills)) out.push(`person.${r.id}.skill.${s}`);
  }
  return out.filter((p) => !unreadNumber(net, p));
}

/** Список допущений модели (порядок: заглушки, условно, черновик, без метки, правила инструмента). */
export function assumptionsOf(net: SandboxNet, economics?: EconomicsSpec): Assumption[] {
  const out: Assumption[] = [];
  const names = new Map<string, number>();
  for (const s of net.stations) { const l = s.label?.trim() || s.id; names.set(l, (names.get(l) ?? 0) + 1); }
  // ревью 593ab26 (L1): два шага с одной подписью — различаем по id
  const ownerOf = (p: string): string => {
    const { owner } = markOwnerWord(net, p);
    const id = aboutOf(p);
    return (names.get(owner) ?? 0) > 1 && id !== 'source' ? `${owner} (${id})` : owner;
  };
  const line = (p: string, withValue = true): string => {
    const v = paramValue(net, p);
    return `${ownerOf(p)} — ${markOwnerWord(net, p).word}${withValue && v !== undefined ? ` (сейчас ${v})` : ''}`;
  };
  const live = liveMarks(net).filter((p) => !unreadNumber(net, p));
  for (const p of live) if (tagOf(net, p) === 'gap') out.push({ kind: 'gap', about: aboutOf(p), text: line(p) });
  for (const p of live) if (tagOf(net, p) === 'assumed') out.push({ kind: 'assumed', about: aboutOf(p), text: line(p) });
  for (const p of live) {
    const t = tagOf(net, p);
    if ((t === 'interview' || t === 'measured') && originOf(net, p).confidence === 'draft') {
      out.push({ kind: 'draft', about: aboutOf(p), text: `${line(p)} — ${t === 'interview' ? 'из интервью' : 'замер'}, не подтверждено` });
    }
  }

  // числа, которые модель читает, но о которых не сказано ничего (метки нет ни своей, ни из журнала)
  // ревью 593ab26 (L2): число из журнала без метки — «замер» по originOf (tagOf журнал без метки не видит)
  const silent = markablePaths(net).filter((p) => originOf(net, p).tag === undefined);
  // Б2/Б3: группа — по ХОЗЯИНУ числа (переход у всех классов один — «вход», но классы разные)
  const byOwner = new Map<string, string[]>();
  for (const p of silent) {
    const key = `${aboutOf(p)}|${markOwnerWord(net, p).owner}`;
    byOwner.set(key, [...(byOwner.get(key) ?? []), p]);
  }
  for (const ps of byOwner.values()) {
    out.push({ kind: 'unmarked', about: aboutOf(ps[0]!), text: `${ownerOf(ps[0]!)} — ${ps.map((p) => markOwnerWord(net, p).word).join(', ')}` });
  }
  // числа, которые пометить нельзя (пути меток для них нет) — честно названы
  const stName = (id: string): string => net.stations.find((s) => s.id === id)?.label?.trim() || id;
  for (const st of net.stations) {
    if (st.staffing !== undefined) out.push({ kind: 'unmarked', about: st.id, text: `${stName(st.id)} — смены (сколько людей по часам): пометить нельзя` });
  }
  // Б-354: принятое допущение «очередь до смены — норма» (L004 у такого шага говорит «принятое допущение»)
  for (const st of net.stations) {
    const why = st.queueUntilShift?.trim();
    if (why !== undefined && why !== '') out.push({ kind: 'assumed', about: st.id, text: `${stName(st.id)} — в часы без людей очередь копится до смены, это норма: ${why}` });
  }
  // W4b (М4): присутствие, заданное в расписании, — число с меткой (`person.<id>.presence`); смены и скорости — нет
  const withPresence = (net.resources ?? []).some((r) => presenceMean(r.staffing) !== undefined);
  if ((net.resources ?? []).length > 0) out.push({ kind: 'unmarked', about: '*', text: `люди пула (${net.resources!.length}): ${withPresence ? 'смены (часы) — пометить нельзя; присутствие в смене — число «person.<id>.presence»' : 'смены, присутствие — пометить нельзя'}; скорости по шагам — число «person.<id>.skill.<шаг>»` });
  if (net.source.profile !== undefined) out.push({ kind: 'unmarked', about: 'source', text: `вход — поток по часам (профиль): пометить нельзя${net.params?.['source.lambda'] !== undefined ? ' (метка λ — о масштабе профиля)' : ''}` });
  const appts = [...(net.source.appointment !== undefined ? ['вход'] : []), ...(net.source.classes ?? []).filter((c) => c.appointment !== undefined).map((c) => `тип «${c.id}»`)];
  if (appts.length > 0) out.push({ kind: 'unmarked', about: 'source', text: `опоздание клиента к записи (${appts.join(', ')}): распределение пометить нельзя` });

  // правила инструмента вместо данных
  if (economics !== undefined) {
    const prices = trainingPricesNote(economics);
    if (prices !== null) out.push({ kind: 'default', about: '*', text: prices });
    // Д4: ФОТ — у кого ставки нет, тот стоит по учебной «цене прибора»; дежурство «по звонку» не оплачивается
    const pay = payroll(net, 1, economics.costPerServer);
    const training = economics.costPerServer === DEFAULT_ECONOMICS.costPerServer;
    if (pay.unknownRates > 0) out.push({ kind: 'default', about: '*', text: `ставка не задана у ${pay.unknownRates} из ${pay.lines.length} (шаги со своими людьми и люди пула) — ФОТ по ${training ? 'учебной ' : 'общей '}цене прибора ${economics.costPerServer}` });
    if (pay.externalSkipped.length > 0) out.push({ kind: 'default', about: '*', text: `внешние исполнители (${pay.externalSkipped.join(', ')}) в ФОТ не входят — их цена в договоре, в деньгах модели её нет` });
    if (pay.onCallUnpaid) out.push({ kind: 'default', about: '*', text: 'дежурство «по звонку» в ФОТ не входит — если его оплачивают, ФОТ занижен' });
  }
  if (!timeUnit(net.costs?.unitsPerWeek).known) {
    out.push({ kind: 'default', about: '*', text: 'единица времени не задана — время везде в «ед. времени» (час? минута?), ставки в час к ним не привязать' });
  }
  // ревью 593ab26 (M2): движок (toNetworkCfg) — класс без своих чисел идёт по числам КАЖДОГО шага; класс хотя бы с
  // одним своим числом — одно обслуживание НА ВСЕХ шагах, недостающее — с входного шага (нет его — 1)
  const entryId = sourceRoute(net);
  const entry = net.stations.find((s) => s.id === entryId);
  for (const c of net.source.classes ?? []) {
    if (c.serviceMean === undefined && c.serviceCv === undefined) {
      out.push({ kind: 'default', about: 'source', text: `тип заявок «${c.id}»: время и разброс — как у каждого шага (своих нет)` });
      continue;
    }
    const from = entry !== undefined ? `входного шага «${stName(entry.id)}»` : 'по умолчанию (входного шага нет)';
    const miss = [c.serviceMean === undefined ? `время ${entry?.serviceMean ?? 1}` : null, c.serviceCv === undefined ? `разброс ${entry?.serviceCv ?? 1}` : null].filter((x): x is string => x !== null);
    // ревью 192f5fe №1: форма у такого обслуживания — входного шага, и она действует на ВСЕХ шагах; шаги с другой формой — назвать
    const shapeWord = (sh: SandboxStation['shape']): string => (sh === 'gamma' ? '«как в калькуляторах очередей»' : sh === 'lognormal' ? '«длинный хвост»' : sh === 'weibull' ? '«Вейбулл»' : sh === 'quantiles' ? '«по квантилям журнала»' : '«не выбрана»');
    const otherShape = net.stations.filter((s) => s.id !== entry?.id && s.shape !== entry?.shape).map((s) => stName(s.id));
    const shapeNote = otherShape.length > 0 ? `; форма разброса — ${shapeWord(entry?.shape)} с входного шага, в том числе у шагов с другой формой (${otherShape.join(', ')})` : '';
    out.push({ kind: 'default', about: 'source', text: `тип заявок «${c.id}»: одно обслуживание на ВСЕХ шагах${miss.length > 0 ? `; ${miss.join(' и ')} — с ${from}` : ''}${shapeNote}` });
  }
  if (net.source.patienceMean === undefined && !net.stations.some((s) => (s.patienceMean ?? 0) > 0)) out.push({ kind: 'default', about: 'source', text: 'терпение не задано — клиент ждёт сколько угодно, никто не уходит из очереди' });
  // калькулятор 11.11: форма разброса — выбор модели, а не данных; по умолчанию логнормаль, и с Эрлангом она расходится
  const noShape = [
    ...(net.source.profile === undefined && net.source.cv > 0 && net.source.shape === undefined ? ['вход'] : []),
    ...net.stations.filter((s) => s.serviceCv > 0 && s.shape === undefined).map((s) => stName(s.id)),
    ...(net.transits ?? []).filter((t) => t.cv > 0 && t.shape === undefined).map((t) => t.label?.trim() || t.id),
  ];
  if (noShape.length > 0) {
    out.push({ kind: 'default', about: '*', text: `форма разброса не выбрана (${noShape.length}: ${noShape.slice(0, 4).join(', ')}${noShape.length > 4 ? '…' : ''}) — длинный хвост (логнормаль); калькуляторы очередей (Эрланг) считают иначе: ожидание в очереди расходится на 5–25% (больше при большом разбросе)` });
  }
  const unbounded = net.stations.filter((s) => s.inputCap === undefined);
  if (unbounded.length > 0) out.push({ kind: 'default', about: '*', text: `очередь без предела у ${unbounded.length} из ${net.stations.length} шагов — места в очереди не задано` });
  return out;
}

/** Сводка числом по видам. */
export function assumptionCounts(list: readonly Assumption[]): Record<AssumptionKind, number> {
  const out: Record<AssumptionKind, number> = { gap: 0, assumed: 0, draft: 0, unmarked: 0, default: 0 };
  for (const a of list) out[a.kind]++;
  return out;
}
