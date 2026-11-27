/**
 * U3-П6 (этап 9 роудмапа «доверие») — ВОПРОСЫ ДЛЯ ПОЛЯ и обратный импорт ответов.
 *
 *   • План вопросов — из ценности информации (`ops readiness --voi`, `logic/voi.ts`): что не измерено, что важнее
 *     замерить (порядок отчёта voi: числа, меняющие выбор, → не вошедшие в сетку по лимиту → двигающие только итог),
 *     сколько наблюдений (объём из voi, где он посчитан; иначе — объём по умолчанию, так и помечено у аналитика).
 *   • Документ исполнителю (полевому сотруднику) — ОТДЕЛЬНО: вопрос простыми словами, кого спросить (роль), что замерить
 *     и как, сколько раз, форма ответа. В нём нет модели, формул, чисел модели, методики, внутренних id — каждая строка
 *     проходит фильтр утечек страницы собственника (`ownerLeaks`, U2-П6); вопрос с утечкой не печатается, а уходит
 *     аналитику в «не спрошено» с причиной.
 *   • Бланк ответов — фиксированный (CSV `;` с BOM или JSON): бланк, вопрос, №, значение, единица, дата, заметка.
 *   • Импорт: бланк → привязка к числам модели через план (ключ — номер бланка + номер вопроса) → новое число и
 *     метка с интервалом (95 %) и источником «наблюдение: замер в поле, дата, N наблюдений». Набрано меньше, чем просили,
 *     — число и вилка обновляются, но метка остаётся «не замер» (ценность информации продолжает его учитывать).
 *     Непонятые строки и неполные вопросы — отдельными списками с причиной. Повторный импорт того же бланка — тот же
 *     результат (источник этого бланка и вопроса заменяется, а не дописывается).
 *
 * LLM здесь ничего не считает. Формулы интервалов — только при выполненных условиях (наблюдений ≥ минимума).
 */
import { tCritical95 } from '@ops/analytic';
import { sourceRoute, validateSandbox, type SandboxNet } from './sandbox.js';
import { paramValue, setMark, withParam, edgeOf, shareMoveProblem, deadCvProblem, type ParamMark, type ParamTag } from './param-marks.js';
import { CV_MIN_N } from './origin.js';
import { profileMean } from './peak-load.js';
import { leakContext, ownerLeaks, roleAliases, type Leak } from './owner-page.js';
import type { VoiReport } from './voi.js';
import type { SourceTag } from './vars/types.js';
import { fnv } from '../contract/migrate.js';

/* ── константы ────────────────────────────────────────────────────────── */

/** Наблюдений по умолчанию, когда объём не посчитан по решению (число не меняет выбор / формула не применима). */
export const FIELD_DEFAULT_N = { duration: 10, flow: 7, route: 30, mix: 30, presence: 20, count: 5 } as const;
/** Сколько строк бланка заполнить заранее у одного вопроса (больше — дописывают строки сами). */
export const FIELD_PREFILL_MAX = 300;
/** Вопросов в документе по умолчанию. */
export const FIELD_MAX_QUESTIONS = 12;
/** Меньше этого — интервал не строится, ответ не импортируется. */
export const FIELD_MIN_OBS = 2;
export const FORM_COLUMNS = ['бланк', 'вопрос', '№', 'значение', 'единица', 'дата', 'заметка'] as const;
export const FIELD_FORM_KIND = 'ops-field-form';
export const FIELD_SOURCE_PREFIX = 'замер в поле';
const BOM = String.fromCharCode(0xfeff);

/* ── типы ─────────────────────────────────────────────────────────────── */

export type FieldKind = 'duration' | 'flow' | 'route' | 'mix' | 'presence' | 'count';
export type FieldPriority = 1 | 2;

export interface FieldOption { n: number; label: string; /** число модели, которое этот вариант задаёт */ path: string }

export interface FieldQuestion {
  id: string;
  kind: FieldKind;
  priority: FieldPriority;
  /** узел модели (только аналитику) */
  node: { kind: 'step' | 'transit' | 'class' | 'source' | 'person'; id: string };
  /** числа модели, которые обновит ответ */
  paths: string[];
  /** значения этих чисел, когда составлялись вопросы */
  was: Record<string, number>;
  question: string;
  whom: string;
  how: string;
  answer: string;
  /** наблюдений (для потока — дней) */
  asked: number;
  /** откуда объём: из ценности информации, по умолчанию, или правило разброса (≥ CV_MIN_N) */
  askedFrom: 'decision' | 'default' | 'cv';
  /** единица ответа — фиксированная, печатается в бланке */
  unit: string;
  /** значение ответа × k → единицы модели (время, поток в день → поток модели) */
  k?: number;
  options?: FieldOption[];
  /** оговорки аналитику (не в документ) */
  caveats?: string[];
}

export interface FieldNotAsked { path: string; why: string }

export interface FieldPlan {
  kind: 'ops-field-plan';
  blank: string;
  questions: FieldQuestion[];
  notAsked: FieldNotAsked[];
  /** решение и стоп из ценности информации — аналитику */
  decision: string | null;
  stop: { stop: boolean; why: string };
  metric: string;
  /** псевдоним роли → кто это в модели (аналитику: документ имён не печатает) */
  whoIs: Record<string, string>;
  /** часов в единице времени модели на момент вопросов: импорт в модель с другой единицей — отказ (ревью U3-П6) */
  hoursPerUnit?: number | null;
}

/* ── слова ────────────────────────────────────────────────────────────── */

const trim = (s: string | undefined): string => (s ?? '').trim();
const ru = (x: number): string => x.toLocaleString('ru-RU', { maximumFractionDigits: 0 });
const sig = (x: number): number => +x.toPrecision(6);

function stepWord(net: SandboxNet, sid: string): string | null {
  const i = net.stations.findIndex((s) => s.id === sid);
  if (i < 0) return null;
  const l = trim(net.stations[i]!.label);
  return l !== '' ? `«${l}»` : `участок №${i + 1}`;
}

/** Кто работает на шаге — роль (отдел, псевдонимы людей пула), не имя. */
function stepRole(net: SandboxNet, sid: string, alias: ReadonlyMap<string, string>): string {
  const st = net.stations.find((s) => s.id === sid)!;
  const w = stepWord(net, sid)!;
  const dept = trim((net.departments ?? []).find((d) => d.id === st.department)?.title);
  if (dept !== '') return `тот, кто работает на ${w} (отдел «${dept}»)`;
  const people = (net.resources ?? []).filter((p) => p.skills?.[sid] !== undefined).map((p) => alias.get(p.id)).filter((x): x is string => x !== undefined);
  const uniq = [...new Set(people)].slice(0, 2);
  return uniq.length > 0 ? `тот, кто работает на ${w} (${uniq.join(' или ')}${people.length > 2 ? ' и др.' : ''})` : `тот, кто работает на ${w}`;
}

const INTAKE = 'тот, кто принимает обращения (администратор, диспетчер, приёмка)';

/** Единица ответа для времени: по величине числа в часах. */
function durationUnit(hours: number): { unit: string; perHour: number; word: string } {
  if (hours < 2) return { unit: 'мин', perHour: 60, word: 'минутах' };
  if (hours < 72) return { unit: 'ч', perHour: 1, word: 'часах' };
  return { unit: 'дн', perHour: 1 / 24, word: 'днях' };
}

/* ── план вопросов ────────────────────────────────────────────────────── */

export interface FieldPlanOpts {
  /** часов в единице времени модели; null — единица не задана (время и поток не спрашиваются) */
  hoursPerUnit: number | null;
  max?: number;
  /** U3-П5 ↔ П6: пробелы черновика (`ops draft`, gaps.json) — хвостом после ценности информации */
  gaps?: ReadonlyArray<{ path: string; kind: string }>;
}

/** Вид файла пробелов черновика `ops draft` (U3-П5). */
export const DRAFT_GAPS_KIND = 'ops-architect/draft-gaps';

/**
 * Пробелы черновика (gaps.json `ops draft`) → пути для вопросов: «не хватает для уверенного ответа» (missing) — раньше
 * прочих; «время восстановлено» и «не сошлось со сверкой по времени шага» — к времени шага; ожидание и сквозные метрики
 * сверки — не число модели (в «не спрошено» с причиной). Ошибка формата — строка причины.
 */
export function draftGapPaths(raw: unknown): { gaps: Array<{ path: string; kind: string }>; skipped: FieldNotAsked[] } | { error: string } {
  const o = raw as { kind?: unknown; nodes?: unknown } | null;
  if (o === null || typeof o !== 'object' || o.kind !== DRAFT_GAPS_KIND || !Array.isArray(o.nodes)) return { error: `файл пробелов — не ${DRAFT_GAPS_KIND} (нет kind или nodes[])` };
  const gaps: Array<{ path: string; kind: string }> = [];
  const skipped: FieldNotAsked[] = [];
  for (const n of o.nodes as Array<{ unknowns?: Array<{ path?: unknown; kind?: unknown }> }>) {
    for (const u of n?.unknowns ?? []) {
      if (typeof u?.path !== 'string' || typeof u.kind !== 'string') continue;
      if (u.kind === 'question') { skipped.push({ path: u.path, why: 'вопрос о чтении выгрузки — к аналитику, не к полю' }); continue; }
      const path = u.path.replace(/\.(service|restored)$/, '.serviceMean');
      if (/\.wq$|^leadP|\.leadP|^throughput$/.test(path)) { skipped.push({ path: u.path, why: 'метрика сверки (ожидание, путь, выпуск) — не число модели: спросите время шага и поток' }); continue; }
      gaps.push({ path, kind: u.kind });
    }
  }
  const rank = (k: string): number => (k === 'missing' ? 0 : k === 'mismatch' || k === 'restored' ? 1 : 2);
  return { gaps: gaps.map((g, i) => ({ g, i })).sort((a, b) => rank(a.g.kind) - rank(b.g.kind) || a.i - b.i).map((x) => x.g), skipped };
}

type DraftQ = Omit<FieldQuestion, 'id' | 'priority'>;
interface Draft { key: string; q: DraftQ; priority: FieldPriority }

/** Порядок путей по ценности информации: меняющие выбор → лимит сетки → двигающие только итог. */
export function voiOrder(v: VoiReport): Array<{ path: string; priority: FieldPriority; n: number | null }> {
  // ревью слияния U3 (M2): переключение только пробой внутри вилки (U3-П2, Б-703) — тоже «меняет выбор», как у VOI «мерить первым»
  const moves = (i: VoiReport['items'][number]): boolean => i.switchShare > 0 || i.evppi > 0 || i.interiorSwitch !== undefined;
  const changing = v.items.filter(moves);
  const quiet = v.items.filter((i) => !moves(i));
  const p1: FieldPriority = v.stop.stop ? 2 : 1;
  return [
    ...changing.map((i) => ({ path: i.path, priority: p1, n: i.sample.n !== null && i.sample.n > 0 ? i.sample.n : null })),
    ...v.excluded.filter((e) => e.kind === 'limit').map((e) => ({ path: e.path, priority: p1, n: null })),
    ...quiet.map((i) => ({ path: i.path, priority: 2 as FieldPriority, n: null })),
  ];
}

function draftFor(net: SandboxNet, path: string, n: number | null, priority: FieldPriority, o: FieldPlanOpts, alias: ReadonlyMap<string, string>): (DraftQ & { key: string }) | { why: string } {
  const hpu = o.hoursPerUnit;
  const noUnit = { why: 'единица времени модели не задана (costs.unitsPerWeek / timeUnit) — время и поток в поле не перевести в числа модели' };
  const from = (x: number | null): FieldQuestion['askedFrom'] => (x !== null ? 'decision' : 'default');
  // время шага (+ разброс)
  let m = /^([^.]+)\.(serviceMean|serviceCv)$/.exec(path);
  if (m !== null && m[1] !== 'source' && net.stations.some((s) => s.id === m![1])) {
    if (hpu === null) return noUnit;
    const sid = m[1]!;
    const st = net.stations.find((s) => s.id === sid)!;
    const u = durationUnit(st.serviceMean * hpu);
    const isCv = m[2] === 'serviceCv';
    const dead = isCv ? deadCvProblem(net, path) : null;
    if (dead !== null) return { why: dead };
    // у типов обращений своё время на шаге входа — число шага действует не на все заявки, замер «по всем» смешал бы типы
    if (sid === sourceRoute(net) && (net.source.classes ?? []).some((c) => c.serviceMean !== undefined || c.serviceCv !== undefined)) {
      return { why: 'у типов обращений своё время на этом шаге — общее время шага действует не на все заявки; замер нужен по типам (шаблона нет)' };
    }
    const caveats: string[] = [];
    if (st.staffedBy === 'pool') caveats.push('шаг ведут люди пула со своей скоростью: замер даёт время «в среднем по исполнителям», а в модели время шага делится на скорость человека');
    if (st.shape === 'quantiles') caveats.push('форма по квантилям: замер обновит среднее (точки масштабируются им), разброс задают точки');
    return {
      key: `dur:${sid}`, kind: 'duration', node: { kind: 'step', id: sid }, paths: [path], was: {},
      question: `Сколько времени занимает ${stepWord(net, sid)} на одну заявку — от начала работы до конца?`,
      whom: stepRole(net, sid, alias),
      how: 'Секундомером или по часам засеките начало и конец работы над одной заявкой. Разные заявки, в разные дни и часы, не подряд у одного человека. Время ожидания до начала работы не считайте.',
      answer: `Одна строка бланка — одно наблюдение: время в ${u.word} (число, можно с дробью, например 12,5).`,
      asked: isCv ? (priority === 1 ? CV_MIN_N : FIELD_DEFAULT_N.duration) : n ?? FIELD_DEFAULT_N.duration, askedFrom: isCv && priority === 1 ? 'cv' : from(n), unit: u.unit, k: 1 / u.perHour / hpu,
      ...(caveats.length > 0 ? { caveats } : {}),
    };
  }
  // дорога
  m = /^([^.]+)\.(meanTime|cv)$/.exec(path);
  if (m !== null && (net.transits ?? []).some((t) => t.id === m![1])) {
    if (hpu === null) return noUnit;
    const i = net.transits!.findIndex((t) => t.id === m![1]);
    const t = net.transits![i]!;
    const w = trim(t.label) !== '' ? `«${trim(t.label)}»` : `№${i + 1}`;
    const u = durationUnit(t.meanTime * hpu);
    const isCv = m[2] === 'cv';
    return {
      key: `dur:${t.id}`, kind: 'duration', node: { kind: 'transit', id: t.id }, paths: [path], was: {},
      // дорога в модели — любая задержка без людей (доставка, ожидание клиента, сушка): спрашиваем по сути, не «дорога»
      question: `Сколько времени проходит на этапе ${w}?`,
      whom: 'тот, кто ведёт заявку на этом этапе (или записи, где видно начало и конец этапа)',
      how: 'Для каждой заявки отметьте, когда она попала на этот этап и когда вышла с него (по часам или по записям в программе). Разные заявки, в разные дни.',
      answer: `Одна строка бланка — одна заявка: время в ${u.word} (число, можно с дробью).`,
      asked: isCv ? (priority === 1 ? CV_MIN_N : FIELD_DEFAULT_N.duration) : n ?? FIELD_DEFAULT_N.duration, askedFrom: isCv && priority === 1 ? 'cv' : from(n), unit: u.unit, k: 1 / u.perHour / hpu,
    };
  }
  // поток
  if (path === 'source.lambda') {
    if (hpu === null) return noUnit;
    if ((net.source.classes ?? []).some((c) => c.profile !== undefined)) return { why: 'у типов обращений свой профиль прихода — общий поток или доли типов в числа модели не перевести (поток типа задаёт его профиль)' };
    const pr = net.source.profile;
    const rate = pr !== undefined ? profileMean(pr) : net.source.lambda;
    if (!(rate > 0) || !(net.source.lambda > 0)) return { why: 'поток 0 — нечего наблюдать' };
    const perDay = rate * 24 / hpu;
    const weekly = pr !== undefined && ((pr as { period?: number }).period ?? 0) * hpu >= 168 - 1e-9;
    let days = n !== null ? Math.max(3, Math.ceil(n / perDay)) : FIELD_DEFAULT_N.flow;
    if (weekly) days = Math.max(7, Math.ceil(days / 7) * 7);
    return {
      key: 'flow:source', kind: 'flow', node: { kind: 'source', id: 'source' }, paths: [path], was: {},
      question: 'Сколько обращений (клиентов, заявок) приходит за день?',
      whom: INTAKE,
      how: `Считайте все обращения за каждый день целиком, дни подряд${weekly ? ', захватив полные недели вместе с выходными' : ''}. Если обращения записываются в программе или журнале — возьмите число оттуда за эти же дни.`,
      answer: 'Одна строка бланка — один день: сколько обращений пришло за этот день (целое число), в колонке «дата» — какой это день.',
      asked: days, askedFrom: from(n), unit: 'обращений за день',
      // новое λ = λ × (наблюдено в день ÷ ожидалось в день)
      k: net.source.lambda / perDay,
      ...(pr !== undefined ? { caveats: ['приход по профилю: замер меняет масштаб всего профиля (форма по часам — как в модели)'] } : {}),
    };
  }
  // куда дальше (доли выходов шага)
  m = /^([^.]+)\.to\.(.+)$/.exec(path);
  if (m !== null) {
    const sid = m[1]!;
    const st = net.stations.find((s) => s.id === sid);
    if (st === undefined) return { why: 'шага нет в модели' };
    const options: FieldOption[] = [];
    for (const [i, e] of st.out.entries()) {
      const p = `${sid}.to.${e.to}`;
      const eo = edgeOf(net, p);
      const why = 'why' in eo ? eo.why : shareMoveProblem(net, p);
      if (why !== null) return { why: `выход «${e.to}»: ${why}` };
      const label = e.to === 'SINK' ? 'на этом всё (заявка закрыта или клиент ушёл)' : stepWord(net, e.to);
      if (label === null) return { why: `выход «${e.to}» — не шаг и не выход из процесса: вариант ответа словами не назвать` };
      options.push({ n: i + 1, label: e.to === 'SINK' ? label : `дальше на ${label}`, path: p });
    }
    if (options.length < 2) return { why: 'у шага один выход — делить нечего' };
    return {
      key: `route:${sid}`, kind: 'route', node: { kind: 'step', id: sid }, paths: options.map((x) => x.path), was: {},
      question: `Куда идёт заявка после ${stepWord(net, sid)}?`,
      whom: stepRole(net, sid, alias),
      how: `Отметьте заявки, закончившие ${stepWord(net, sid)}, подряд за несколько дней, не выбирая, — для каждой: куда она пошла дальше.`,
      answer: 'Одна строка бланка — одна заявка: номер варианта из списка ниже.',
      asked: n ?? FIELD_DEFAULT_N.route, askedFrom: from(n), unit: 'номер варианта', options,
    };
  }
  // типы обращений
  m = /^class\.([^.]+)\.share$/.exec(path);
  if (m !== null) {
    const cls = net.source.classes ?? [];
    if (cls.length < 2) return { why: 'типов обращений меньше двух — делить нечего' };
    if ((net.source.classes ?? []).some((c) => c.profile !== undefined)) return { why: 'у типов обращений свой профиль прихода — общий поток или доли типов в числа модели не перевести (поток типа задаёт его профиль)' };
    const options: FieldOption[] = cls.map((c, i) => {
      const l = trim((c as { label?: string }).label);
      return { n: i + 1, label: l !== '' ? `«${l}»` : '', path: `class.${c.id}.share` };
    });
    if (options.some((x) => x.label === '')) return { why: 'у типов обращений нет подписей — варианты ответа исполнителю не назвать' };
    return {
      key: 'mix', kind: 'mix', node: { kind: 'class', id: '*' }, paths: options.map((x) => x.path), was: {},
      question: 'Какие обращения приходят — какого они типа?',
      whom: INTAKE,
      how: 'Отметьте обращения подряд, не выбирая, за несколько дней — для каждого: какого оно типа.',
      answer: 'Одна строка бланка — одно обращение: номер варианта из списка ниже.',
      asked: n ?? FIELD_DEFAULT_N.mix, askedFrom: from(n), unit: 'номер варианта', options,
    };
  }
  // выход на смену
  m = /^person\.([^.]+)\.presence$/.exec(path);
  if (m !== null) {
    const who = alias.get(m[1]!);
    if (who === undefined) return { why: 'человека нет в пуле' };
    return {
      key: `pres:${m[1]}`, kind: 'presence', node: { kind: 'person', id: m[1]! }, paths: [path], was: {},
      // в модели присутствие — доля времени смены на месте (средняя по часам), не явка: спрашиваем случайными проверками
      question: `Бывает ли ${who} на месте в рабочее время — или часто отходит, отсутствует?`,
      whom: 'старший смены (или тот, кто видит рабочее место)',
      how: 'В случайные моменты рабочего времени по графику — разные часы, разные дни, не по договорённости — посмотрите: на месте ли этот человек и может ли сразу взять работу.',
      answer: 'Одна строка бланка — одна проверка: «да» (на месте) или «нет».',
      asked: n ?? FIELD_DEFAULT_N.presence, askedFrom: from(n), unit: 'да/нет',
    };
  }
  // сколько людей или мест
  m = /^([^.]+)\.servers$/.exec(path);
  if (m !== null && net.stations.some((s) => s.id === m![1])) {
    const sid = m[1]!;
    return {
      key: `cnt:${sid}`, kind: 'count', node: { kind: 'step', id: sid }, paths: [path], was: {},
      question: `Сколько человек (или мест) одновременно работает на ${stepWord(net, sid)}?`,
      whom: 'старший смены',
      how: 'Пересчитайте в разные смены, в разгар работы.',
      answer: 'Одна строка бланка — одна смена: сколько человек или мест работало (целое число).',
      asked: FIELD_DEFAULT_N.count, askedFrom: 'default', unit: 'человек или мест',
    };
  }
  return { why: 'для этого числа полевой вопрос автоматически не составляется (ставка — из документа, разброс без времени шага, поток типа, числа ИИ-помощника, сдвиг записи, вместимость) — спросите отдельно' };
}

/** Строки документа одного вопроса (первая — сам вопрос). */
export function questionLines(q: Pick<FieldQuestion, 'question' | 'whom' | 'how' | 'answer' | 'asked' | 'kind' | 'options'>): string[] {
  const howMany = q.kind === 'flow' ? `${ru(q.asked)} дн. подряд` : `${ru(q.asked)} наблюдений`;
  return [
    q.question,
    `Кого спросить: ${q.whom}.`,
    `Что замерить и как: ${q.how}`,
    `Сколько: ${howMany}.`,
    `Форма ответа: ${q.answer}`,
    ...(q.options ?? []).map((o) => `Вариант ${o.n} — ${o.label}`),
  ];
}

/**
 * План вопросов по ценности информации. Порядок — `voiOrder`; числа одного узла (время шага и его разброс, доли
 * выходов шага, доли типов) — один вопрос; не составленные и с утечкой — `notAsked` с причиной.
 */
export function fieldPlan(net: SandboxNet, voi: VoiReport, o: FieldPlanOpts): FieldPlan {
  const alias = roleAliases(net);
  const ctx = leakContext([net]);
  const drafts: Draft[] = [];
  const notAsked: FieldNotAsked[] = [];
  const max = o.max ?? FIELD_MAX_QUESTIONS;
  const order = voiOrder(voi);
  const p1: FieldPriority = voi.stop.stop ? 2 : 1;
  for (const g of o.gaps ?? []) if (!order.some((x) => x.path === g.path)) order.push({ path: g.path, priority: g.kind === 'missing' ? p1 : 2, n: null });
  for (const { path, priority, n } of order) {
    const d = draftFor(net, path, n, priority, o, alias);
    if ('why' in d) { notAsked.push({ path, why: d.why }); continue; }
    const prev = drafts.find((x) => x.key === d.key);
    if (prev !== undefined) {
      for (const p of d.paths) if (!prev.q.paths.includes(p)) prev.q.paths.push(p);
      // объём поднимает только число, от которого зависит выбор (разброс «если будет время» не раздувает замер до 100)
      if (priority <= prev.priority && d.asked > prev.q.asked) { prev.q.asked = d.asked; prev.q.askedFrom = d.askedFrom; }
      continue;
    }
    const { key, ...q } = d;
    const leaks: Leak[] = questionLines(q).flatMap((l) => ownerLeaks(l, ctx));
    if (leaks.length > 0) { notAsked.push({ path, why: `в тексте вопроса служебное слово или имя (${leaks.map((x) => `${x.what}: «${x.match}»`).join(', ')}) — вопрос не напечатан` }); continue; }
    if (drafts.length >= max) { notAsked.push({ path, why: `лимит вопросов (${max}) — вопрос ниже по ценности; поднимите --max` }); continue; }
    drafts.push({ key, q, priority });
  }
  // время шага и разброс — один замер (среднее — всегда); доли выходов — все выходы шага
  for (const { q } of drafts) {
    if (q.kind === 'duration' && q.node.kind === 'step' && !q.paths.includes(`${q.node.id}.serviceMean`)) q.paths.unshift(`${q.node.id}.serviceMean`);
    if (q.kind === 'duration' && q.node.kind === 'transit' && !q.paths.includes(`${q.node.id}.meanTime`)) q.paths.unshift(`${q.node.id}.meanTime`);
    for (const p of q.paths) { const v = paramValue(net, p); if (v !== undefined) q.was[p] = v; }
  }
  const questions: FieldQuestion[] = drafts.map((d, i) => ({ id: `Q${String(i + 1).padStart(2, '0')}`, priority: d.priority, ...d.q }));
  const whoIs: Record<string, string> = {};
  for (const [id, a] of alias) whoIs[a] = id;
  const blank = fnv(questions.map((q) => [q.id, q.kind, q.paths, q.unit, q.asked, q.options?.map((x) => x.path) ?? []])).replace(/^fnv64:/, '').slice(0, 8);
  return {
    kind: 'ops-field-plan', blank, questions, notAsked,
    decision: voi.decision === null ? null : voi.decision.text, stop: voi.stop, metric: voi.metricLabel, whoIs,
    hoursPerUnit: o.hoursPerUnit,
  };
}

/* ── документ и бланк ─────────────────────────────────────────────────── */

const PRIORITY_WORD: Record<FieldPriority, string> = { 1: 'в первую очередь', 2: 'если будет время' };

/** Документ исполнителю (markdown): без модели, чисел модели, методики, id. */
export function fieldMarkdown(plan: FieldPlan, o: { title?: string; date?: string } = {}): string {
  const L: string[] = [];
  L.push(`# ${o.title ?? 'Задание: что узнать и замерить на месте'}`, '');
  if (o.date !== undefined) L.push(`Дата задания: ${o.date}`, '');
  L.push('Как работать:', '');
  L.push('- Вопросы идут по важности: начните с первых.');
  L.push('- Ответы — только в бланк (таблица, приложена к заданию): одна строка — одно наблюдение. Колонки «бланк», «вопрос», «№» и «единица» не меняйте; не хватает строк — допишите, продолжая номера.');
  L.push('- Если ответить нельзя или ответ не укладывается в форму — оставьте «значение» пустым и напишите в «заметке», что увидели.');
  L.push('- Записывайте должность, а не имя: имена не нужны.');
  L.push('- Не выбирайте «удобные» случаи: берите подряд, как идут.', '');
  if (plan.questions.length === 0) L.push('Сейчас замерять нечего.');
  for (const q of plan.questions) {
    const [head, ...rest] = questionLines(q);
    L.push(`## ${q.id}. ${head} (${PRIORITY_WORD[q.priority]})`, '');
    for (const l of rest) L.push(`- ${l}`);
    L.push('');
  }
  return L.join('\n');
}

const csvCell = (s: string): string => (/[;"\n\r,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** Бланк ответов (CSV `;`, BOM — открывается в Excel): заранее заполнены бланк, вопрос, №, единица. */
export function fieldFormCsv(plan: FieldPlan): string {
  const rows: string[] = [FORM_COLUMNS.join(';')];
  for (const q of plan.questions) {
    const k = Math.min(q.asked, FIELD_PREFILL_MAX);
    for (let i = 1; i <= k; i++) rows.push([plan.blank, q.id, String(i), '', q.unit, '', ''].map(csvCell).join(';'));
  }
  return BOM + rows.join('\r\n') + '\r\n';
}

export interface FieldFormJson {
  kind: typeof FIELD_FORM_KIND;
  blank: string;
  rows: Array<{ вопрос: string; '№': number; значение: string; единица: string; дата: string; заметка: string }>;
}

export function fieldFormJson(plan: FieldPlan): FieldFormJson {
  return {
    kind: FIELD_FORM_KIND, blank: plan.blank,
    rows: plan.questions.flatMap((q) => Array.from({ length: Math.min(q.asked, FIELD_PREFILL_MAX) }, (_, i) => ({ вопрос: q.id, '№': i + 1, значение: '', единица: q.unit, дата: '', заметка: '' }))),
  };
}

/** Все утечки документа (замок для тестов и для CLI: документ с утечкой не пишется). */
export function fieldDocLeaks(md: string, net: SandboxNet): Array<{ line: string; leaks: Leak[] }> {
  const ctx = leakContext([net]);
  return md.split('\n').map((line) => ({ line, leaks: ownerLeaks(line.replace(/^#+\s*/, '').replace(/^-\s*/, ''), ctx) })).filter((x) => x.leaks.length > 0);
}

/* ── разбор бланка ────────────────────────────────────────────────────── */

export interface FieldRow { line: number; blank: string; question: string; n: string; value: string; unit: string; date: string; note: string }

function splitCsv(text: string, sep: string): string[][] {
  const out: string[][] = [];
  let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
      continue;
    }
    if (c === '"' && cell === '') { q = true; continue; }
    if (c === sep) { row.push(cell); cell = ''; continue; }
    if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); out.push(row); row = []; cell = '';
      continue;
    }
    cell += c;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); out.push(row); }
  return out;
}

/** Бланк (CSV или JSON) → строки. Шапка не та — ошибка (формат фиксированный). */
export function parseFieldForm(text: string): { rows: FieldRow[] } | { error: string } {
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (/^\s*\{/.test(t)) {
    let j: unknown;
    try { j = JSON.parse(t); } catch (e) { return { error: `бланк — не JSON: ${e instanceof Error ? e.message : String(e)}` }; }
    const o = j as Partial<FieldFormJson> | null;
    if (o === null || o.kind !== FIELD_FORM_KIND || typeof o.blank !== 'string' || !Array.isArray(o.rows)) return { error: `бланк JSON: нужен {kind: "${FIELD_FORM_KIND}", blank, rows[]}` };
    const s = (x: unknown): string => (x === undefined || x === null ? '' : String(x)).trim();
    return { rows: o.rows.map((r, i) => { const x = (r ?? {}) as Record<string, unknown>; return { line: i + 1, blank: o.blank!, question: s(x['вопрос']), n: s(x['№']), value: s(x['значение']), unit: s(x['единица']), date: s(x['дата']), note: s(x['заметка']) }; }) };
  }
  const first = t.split(/\r?\n/, 1)[0] ?? '';
  const sep = [';', '\t', ','].find((c) => first.split(c).length === FORM_COLUMNS.length) ?? null;
  if (sep === null) return { error: `шапка бланка не та: нужны колонки ${FORM_COLUMNS.join(';')}` };
  const table = splitCsv(t, sep);
  const head = table[0]!.map((h) => h.trim().toLowerCase());
  if (FORM_COLUMNS.some((c, i) => head[i] !== c)) return { error: `шапка бланка не та: нужны колонки ${FORM_COLUMNS.join(';')}, получено ${head.join(';')}` };
  const rows: FieldRow[] = [];
  table.slice(1).forEach((r, i) => {
    if (r.every((c) => c.trim() === '')) return;
    const c = (k: number): string => (r[k] ?? '').trim();
    rows.push({ line: i + 2, blank: c(0), question: c(1), n: c(2), value: c(3), unit: c(4), date: c(5), note: c(6) });
  });
  return { rows };
}

/* ── импорт ответов ───────────────────────────────────────────────────── */

export interface FieldRejectedRow { line: number; question: string; why: string }
export interface FieldNotImported { question: string; path?: string; why: string }
export interface FieldSnap { value: number | null; tag: ParamTag | null; lo?: number; hi?: number; sources?: string[] }
export interface FieldValueChange { path: string; before: FieldSnap; after: FieldSnap }
export interface FieldApplied {
  question: string;
  node: FieldQuestion['node'];
  paths: string[];
  /** наблюдений принято (для потока — дней) */
  n: number;
  asked: number;
  /** набрано не меньше, чем просили → метка «замер» */
  full: boolean;
  /** значение каждого числа и 95 % интервал — в единицах модели */
  values: Record<string, { value: number; lo: number; hi: number }>;
  date: string | null;
}
export interface FieldImport {
  net: SandboxNet;
  applied: FieldApplied[];
  rejectedRows: FieldRejectedRow[];
  notImported: FieldNotImported[];
  /** просили больше, чем набрано (импортировано, но не «замер») */
  short: Array<{ question: string; got: number; asked: number }>;
  diff: FieldValueChange[];
}

const NUM = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)$/;
const parseNum = (s: string): number | null => (NUM.test(s) ? Number(s.replace(',', '.')) : null);
const YES = ['да', 'yes', 'вышел'];
const NO = ['нет', 'no', 'не вышел'];

/** Дата бланка → ГГГГ-ММ-ДД; null — не разобрана. */
export function fieldDate(s: string): string | null {
  let y: string; let mo: string; let d: string;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const rus = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (iso !== null) [y, mo, d] = [iso[1]!, iso[2]!, iso[3]!];
  else if (rus !== null) [y, mo, d] = [rus[3]!, rus[2]!.padStart(2, '0'), rus[1]!.padStart(2, '0')];
  else return null;
  const t = new Date(Date.UTC(+y, +mo - 1, +d));
  if (t.getUTCFullYear() !== +y || t.getUTCMonth() !== +mo - 1 || t.getUTCDate() !== +d) return null;
  return `${y}-${mo}-${d}`;
}

/** 95 % интервал Уилсона для доли k из n (n > 0). */
export function wilson95(k: number, n: number): { lo: number; hi: number } {
  const z = 1.959964; const p = k / n; const z2 = z * z;
  const c = (p + z2 / (2 * n)) / (1 + z2 / n);
  const h = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return { lo: Math.max(0, c - h), hi: Math.min(1, c + h) };
}

/** Среднее и 95 % t-интервал (n ≥ 2), стандартное отклонение. */
export function meanCi(xs: readonly number[]): { mean: number; lo: number; hi: number; sd: number } {
  const n = xs.length;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  const h = tCritical95(n - 1) * sd / Math.sqrt(n);
  return { mean, lo: mean - h, hi: mean + h, sd };
}

const markOf = (net: SandboxNet, p: string): ParamMark | undefined => net.params?.[p];
const snap = (net: SandboxNet, p: string): FieldSnap => {
  const v = paramValue(net, p); const m = markOf(net, p);
  return { value: v === undefined ? null : v, tag: m?.tag ?? null, ...(m?.lo !== undefined ? { lo: m.lo } : {}), ...(m?.hi !== undefined ? { hi: m.hi } : {}), ...(m?.sources !== undefined ? { sources: m.sources.map((x) => `${x.note ?? ''}${x.date !== undefined ? ` @${x.date}` : ''}`) } : {}) };
};

/** Источник этого бланка и вопроса (по нему повторный импорт заменяет, а не дописывает). */
const sourceKey = (blank: string, qid: string): string => `(бланк ${blank}, ${qid})`;

function fieldMark(net: SandboxNet, path: string, full: boolean, lo: number, hi: number, src: SourceTag, key: string): ParamMark {
  const old = markOf(net, path);
  const keep = (old?.sources ?? []).filter((s) => !(s.note ?? '').includes(key));
  const tag: ParamTag = full ? 'measured' : old?.tag === 'interview' ? 'interview' : 'assumed';
  // след цепочки и «решено» — как были (ревью U3-П6); `at` и старый текстовый `source` относятся к прежнему числу — не переносим
  return {
    tag, lo: sig(Math.min(lo, hi)), hi: sig(Math.max(lo, hi)), sources: [...keep, src],
    ...(old?.decided !== undefined ? { decided: old.decided } : {}), ...(old?.trail !== undefined ? { trail: old.trail } : {}),
  };
}

/**
 * Заполненный бланк → новая сеть. План — ключ (номер бланка, вопросы и их числа). Числа модели меняются только
 * у импортированных вопросов; всё прочее — как было.
 */
export function applyFieldAnswers(net0: SandboxNet, plan: FieldPlan, rows: readonly FieldRow[], o: { date?: string; hoursPerUnit?: number | null } = {}): FieldImport {
  const rejectedRows: FieldRejectedRow[] = [];
  const notImported: FieldNotImported[] = [];
  const short: FieldImport['short'] = [];
  const applied: FieldApplied[] = [];
  const byQ = new Map<string, Array<{ row: FieldRow; x: number; date: string | null }>>();
  const qOf = new Map(plan.questions.map((q) => [q.id, q]));
  for (const r of rows) {
    const rej = (why: string): void => { rejectedRows.push({ line: r.line, question: r.question, why }); };
    if (r.value === '' && r.note === '') continue; // незаполненная заготовка — не ответ
    if (r.blank !== plan.blank) { rej(`бланк «${r.blank}» — не этого набора вопросов (ждали «${plan.blank}»)`); continue; }
    const q = qOf.get(r.question);
    if (q === undefined) { rej(`вопроса «${r.question}» в наборе нет`); continue; }
    if (r.value === '') { rej(`значения нет, только заметка: «${r.note.slice(0, 120)}»`); continue; }
    if (r.unit !== '' && r.unit !== q.unit) { rej(`единица изменена: «${r.unit}», а ответ — в «${q.unit}»`); continue; }
    if (!/^\d+$/.test(r.n)) { rej(`номер наблюдения «${r.n}» — не целое число`); continue; }
    let date: string | null = null;
    if (r.date !== '') { date = fieldDate(r.date); if (date === null) { rej(`дата «${r.date}» не разобрана (нужно ДД.ММ.ГГГГ или ГГГГ-ММ-ДД)`); continue; } }
    const v = r.value.toLowerCase();
    let x: number;
    if (q.kind === 'presence') {
      if (YES.includes(v)) x = 1; else if (NO.includes(v)) x = 0;
      else { rej(`«${r.value}» — нужно «да» или «нет»`); continue; }
    } else {
      const y = parseNum(v);
      const int = y !== null && Number.isInteger(y);
      if (q.kind === 'duration' && (y === null || !(y > 0))) { rej(`«${r.value}» — нужно число больше нуля (время в «${q.unit}»)`); continue; }
      if (q.kind === 'flow' && (!int || y! < 0)) { rej(`«${r.value}» — нужно целое число ≥ 0 (обращений за день)`); continue; }
      if (q.kind === 'count' && (!int || y! < 1)) { rej(`«${r.value}» — нужно целое число ≥ 1`); continue; }
      if ((q.kind === 'route' || q.kind === 'mix') && (!int || !q.options!.some((op) => op.n === y))) { rej(`«${r.value}» — нужен номер варианта: ${q.options!.map((op) => op.n).join(', ')}`); continue; }
      x = y!;
    }
    const list = byQ.get(q.id) ?? [];
    if (list.some((e) => e.row.n === r.n)) { rej(`строка № ${r.n} у вопроса ${q.id} повторена — взята первая`); continue; }
    list.push({ row: r, x, date });
    byQ.set(q.id, list);
  }

  let net = net0;
  for (const q of plan.questions) {
    const obs = byQ.get(q.id) ?? [];
    const fail = (why: string): void => { notImported.push({ question: q.id, why }); };
    if (obs.length === 0) { fail('ответа нет (ни одной заполненной строки)'); continue; }
    if (obs.length < FIELD_MIN_OBS) { fail(`наблюдений ${obs.length} — меньше ${FIELD_MIN_OBS}: интервал не построить, ответ не перенесён`); continue; }
    const missing = q.paths.filter((p) => paramValue(net, p) === undefined);
    if (missing.length > 0) { fail(`числа ${missing.join(', ')} в модели нет (модель изменилась после вопросов)`); continue; }
    if ((q.kind === 'duration' || q.kind === 'flow') && plan.hoursPerUnit != null && o.hoursPerUnit !== undefined && o.hoursPerUnit !== plan.hoursPerUnit) {
      fail(`единица времени модели изменилась после вопросов (было ${plan.hoursPerUnit} ч, стало ${o.hoursPerUnit ?? 'не задана'}) — ответ в числа модели не перевести; составьте вопросы заново`); continue;
    }
    if (q.kind === 'route') {
      const why = q.paths.map((p) => shareMoveProblem(net, p)).find((x) => x !== null);
      if (why !== undefined && why !== null) { fail(`доли выходов: ${why}`); continue; }
    }
    const n = obs.length;
    const full = n >= q.asked;
    const wasMeasured = q.paths.filter((p) => markOf(net, p)?.tag === 'measured' && !(markOf(net, p)?.sources ?? []).some((x) => (x.note ?? '').includes(sourceKey(plan.blank, q.id))));
    if (!full && wasMeasured.length > 0) {
      fail(`наблюдений ${n} из ${q.asked}, а ${wasMeasured.join(', ')} уже замерено другим источником — неполный замер его не заменяет; доберите наблюдения`); continue;
    }
    const dates = obs.map((e) => e.date).filter((d): d is string => d !== null).sort();
    const date = dates.at(-1) ?? (o.date !== undefined ? fieldDate(o.date) : null);
    const key = sourceKey(plan.blank, q.id);
    const src: SourceTag = {
      kind: 'observation', role: q.whom.slice(0, 200),
      note: `${FIELD_SOURCE_PREFIX}: ${n} набл.${full ? '' : ` из ${q.asked}`} ${key}`,
      ...(date !== null ? { date } : {}),
    };
    const xs = obs.map((e) => e.x);
    const values: FieldApplied['values'] = {};
    const cvSkip: FieldNotImported[] = [];
    let next = net;
    try {
      if (q.kind === 'duration' || q.kind === 'flow') {
        const c = meanCi(xs);
        const k = q.k!;
        const main = q.paths[0]!;
        if (q.kind === 'flow' && !(c.mean > 0)) { fail('за все дни — ни одного обращения: поток 0 модель не принимает'); continue; }
        const value = sig(c.mean * k);
        // нижний край t-интервала ≤ 0 у положительного числа — край по наименьшему наблюдению (поток: десятая часть)
        const lo = c.lo > 0 ? c.lo * k : q.kind === 'flow' ? Math.max(Math.min(...xs) * k, value / 10) : Math.min(...xs) * k;
        values[main] = { value, lo: sig(lo), hi: sig(c.hi * k) };
        next = withParam(next, main, value);
        next = setMark(next, main, fieldMark(next, main, full, lo, c.hi * k, src, key));
        const cvPath = q.paths.find((p) => /\.(serviceCv|cv)$/.test(p) && p !== main);
        if (cvPath !== undefined) {
          const dead = deadCvProblem(next, cvPath);
          if (n < CV_MIN_N) cvSkip.push({ question: q.id, path: cvPath, why: `разброс: нужно ≥ ${CV_MIN_N} наблюдений, есть ${n} — среднее перенесено, разброс нет` });
          else if (dead !== null) cvSkip.push({ question: q.id, path: cvPath, why: dead });
          else {
            const cv = sig(c.sd / c.mean);
            // интервал cv — нормальное приближение SE(cv) ≈ cv/√(2n) (n ≥ CV_MIN_N)
            const h = 1.959964 * cv / Math.sqrt(2 * n);
            values[cvPath] = { value: cv, lo: sig(Math.max(0, cv - h)), hi: sig(cv + h) };
            next = withParam(next, cvPath, cv);
            next = setMark(next, cvPath, fieldMark(next, cvPath, full, Math.max(0, cv - h), cv + h, src, key));
          }
        }
      } else if (q.kind === 'count') {
        const p = q.paths[0]!;
        const value = Math.max(1, Math.round(xs.reduce((a, b) => a + b, 0) / n));
        values[p] = { value, lo: Math.min(...xs), hi: Math.max(...xs) };
        next = withParam(next, p, value);
        next = setMark(next, p, fieldMark(next, p, full, Math.min(...xs), Math.max(...xs), src, key));
      } else if (q.kind === 'presence') {
        const p = q.paths[0]!;
        const k = xs.filter((x) => x === 1).length;
        if (k === 0) { fail('ни одного выхода на смену — присутствие 0 модель не принимает (человека нет в процессе?)'); continue; }
        const w = wilson95(k, n);
        const value = sig(k / n);
        values[p] = { value, lo: sig(Math.max(w.lo, 1e-6)), hi: sig(w.hi) };
        next = withParam(next, p, value);
        next = setMark(next, p, fieldMark(next, p, full, Math.max(w.lo, 1e-6), w.hi, src, key));
      } else {
        // route / mix: доли всех вариантов сразу (Σ = 1)
        const opts = q.options!;
        const counts = opts.map((op) => xs.filter((x) => x === op.n).length);
        if (q.kind === 'mix' && counts.some((c) => c === 0)) { fail(`тип ${opts.filter((_, i) => counts[i] === 0).map((op) => op.label).join(', ')} не встретился ни разу — долю 0 модель не принимает; наберите больше обращений`); continue; }
        // доли без округления, последняя — остаток: сумма ровно 1 (округлённые трети давали Σ = 0,999999 — отказ проверки)
        const shares = counts.map((c) => sig(c / n));
        shares[shares.length - 1] = 1 - shares.slice(0, -1).reduce((x, y) => x + y, 0);
        if (q.kind === 'route') {
          const sid = q.node.id;
          next = { ...next, stations: next.stations.map((s) => (s.id !== sid ? s : { ...s, out: s.out.map((e) => { const i = opts.findIndex((op) => op.path === `${sid}.to.${e.to}`); return i < 0 ? e : { ...e, prob: shares[i]! }; }) })) };
        } else {
          next = { ...next, source: { ...next.source, classes: next.source.classes!.map((c) => { const i = opts.findIndex((op) => op.path === `class.${c.id}.share`); return i < 0 ? c : { ...c, share: shares[i]! }; }) } };
        }
        opts.forEach((op, i) => {
          const w = wilson95(counts[i]!, n);
          values[op.path] = { value: shares[i]!, lo: sig(w.lo), hi: sig(w.hi) };
          next = setMark(next, op.path, fieldMark(next, op.path, full, w.lo, w.hi, src, key));
        });
      }
      const bad = validateSandbox(next).filter((i) => i.severity === 'error');
      if (bad.length > 0) { fail(`с ответом модель не проходит проверку: ${bad.map((i) => i.text).join('; ')}`); continue; }
    } catch (e) { fail(`ответ не перенесён: ${e instanceof Error ? e.message : String(e)}`); continue; }
    net = next;
    notImported.push(...cvSkip);
    if (!full) short.push({ question: q.id, got: n, asked: q.asked });
    applied.push({ question: q.id, node: q.node, paths: Object.keys(values), n, asked: q.asked, full, values, date });
  }
  const paths = [...new Set(plan.questions.flatMap((q) => q.paths))];
  const diff: FieldValueChange[] = [];
  for (const p of paths) {
    const before = snap(net0, p); const after = snap(net, p);
    if (JSON.stringify(before) !== JSON.stringify(after)) diff.push({ path: p, before, after });
  }
  return { net, applied, rejectedRows, notImported, short, diff };
}
