/**
 * У2 — ПРОИСХОЖДЕНИЕ И ВИЛКИ ЧИСЕЛ (план universal-tools, механизм 8).
 *
 * У каждого числа сети — метка «замер / условно / из интервью», источник и вилка
 * (мин–макс). Метка — описание, не физика: в прогон не входит, прогон при правке
 * метки не сбрасывается. Импорт/экспорт переносят метки без потерь (private reference case:
 * `meta` с пометками импорт выбрасывал молча — здесь у меток своё место, `net.params`).
 *
 * Вилки питают перебор (`sweepPlan`): каждый помеченный параметр по очереди на мин и
 * макс при прочих базовых — «при каких допущениях вывод ломается». Считает движок.
 */
import type { SandboxNet } from './sandbox.js';
import { looksLikeSecret } from './secrets.js';
import { originOf, tagOf } from './origin.js';
import type { TrailEntry } from './mark-trail.js';
import type { Confidence } from './vars/types.js';
import type { SourceKind, SourceTag } from './vars/types.js';

/**
 * Честность (фокус 07.11): `gap` — «не задано». Число стоит только затем, чтобы модель считалась (новый шаг
 * 1/1/1 и т. п.), никто его не называл. Снимается, когда владелец вписывает своё число.
 */
export type ParamTag = 'measured' | 'assumed' | 'interview' | 'gap';
export const PARAM_TAGS: readonly ParamTag[] = ['measured', 'assumed', 'interview', 'gap'];
export const TAG_LABEL: Record<ParamTag, string> = { measured: 'замер', assumed: 'условно', interview: 'из интервью', gap: 'не задано' };

export interface ParamMark {
  tag: ParamTag;
  /** до Б1: свободный текст источника (вид неизвестен — в уверенность не идёт) */
  source?: string;
  lo?: number;
  hi?: number;
  /** Б1: источники в формате паспорта переменных (вид, заметка, дата, роль) — из них считается уверенность */
  sources?: SourceTag[];
  /** Б4: «решено» ставит человек */
  decided?: true;
  /** число, к которому относятся источники «журнал» (поправили число — журнал о нём больше не говорит) */
  at?: number;
  /** П1.6: след шагов цепочки (вариант / подгонка / оптимизация), менявших это число, — `mark-trail.ts` */
  trail?: TrailEntry[];
}

export const SOURCE_KINDS: readonly SourceKind[] = ['observation', 'interview', 'document', 'system', 'analytics', 'log'];
/** подписи видов источника (те же, что у переменных) */
export const SOURCE_KIND_LABEL: Record<SourceKind, string> = {
  observation: 'наблюдение', interview: 'интервью', document: 'документ', system: 'система', analytics: 'аналитика', log: 'журнал',
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Проверка одного источника: null — годен, иначе — почему нет. Текст — до 200 символов и не похож на секрет. */
export function sourceProblem(s: unknown): string | null {
  if (s === null || typeof s !== 'object' || Array.isArray(s)) return 'источник — объект {kind, note?, date?, role?}';
  const o = s as Record<string, unknown>;
  // ревью b873162: значение вида не печатаем — в нём может прийти что угодно, в том числе секрет (уходит в предупреждения)
  if (!SOURCE_KINDS.includes(o['kind'] as SourceKind)) return `вид источника неизвестен (можно: ${SOURCE_KINDS.join(', ')})`;
  for (const k of ['note', 'role'] as const) {
    const v = o[k];
    if (v === undefined) continue;
    if (typeof v !== 'string' || v.length > 200) return `${k}: строка до 200 символов`;
    const sec = looksLikeSecret(v);
    if (sec !== null) return `${k} похоже на секрет (${sec})`;
  }
  if (o['date'] !== undefined && !(typeof o['date'] === 'string' && DATE.test(o['date']))) return 'дата — ГГГГ-ММ-ДД';
  // ревью 0a9bb7b: источник без «кто / откуда» (пусто, «.», «-») поднимал бы уверенность ничем — и руками, и из файла
  const word = (v: unknown): boolean => typeof v === 'string' && /\p{L}/u.test(v);
  if (o['kind'] !== 'log' && !word(o['role']) && !word(o['note'])) return 'назови роль или заметку — без «кто / откуда» источник ничего не подтверждает';
  return null;
}

/** Б3: виды источника, которые человек ставит руками; «журнал» пишет только импорт журнала. */
export const HAND_KINDS: readonly SourceKind[] = SOURCE_KINDS.filter((k) => k !== 'log');

/**
 * Б3: источник, добавленный руками. Вид — не «журнал»; роль или заметка (с буквой) обязательны — это правило
 * `sourceProblem`, общее с файлом: источник без «кто / откуда» поднимал бы уверенность ничем. null — годен.
 */
export function handSourceProblem(s: SourceTag): string | null {
  if (!HAND_KINDS.includes(s.kind)) return 'вид «журнал» ставит импорт журнала, руками — нельзя';
  return sourceProblem(s);
}

/** Б3: метка с добавленным источником (пробелы по краям сняты, пустые поля не пишутся). Негодный — ошибка. */
export function addSource(mark: ParamMark, s: SourceTag): ParamMark {
  const t: SourceTag = {
    kind: s.kind,
    ...((s.note ?? '').trim() !== '' ? { note: s.note!.trim() } : {}),
    ...((s.date ?? '') !== '' ? { date: s.date! } : {}),
    ...((s.role ?? '').trim() !== '' ? { role: s.role!.trim() } : {}),
  };
  const why = handSourceProblem(t);
  if (why !== null) throw new Error(`источник: ${why}`);
  // А1 (браузер 11.11): повторное нажатие писало тот же источник второй раз — дубль не пишем, говорим почему
  const key = (x: SourceTag): string => JSON.stringify([x.kind, (x.role ?? '').trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' '), (x.note ?? '').trim(), x.date ?? '']);
  if ((mark.sources ?? []).some((x) => key(x) === key(t))) throw new Error('источник: такой уже записан у этого числа');
  return { ...mark, sources: [...(mark.sources ?? []), t] };
}

/** Б3: метка без источника номер `i` (номер — в `mark.sources`). Журнал так не снимается: его пишет импорт. */
export function removeSource(mark: ParamMark, i: number): ParamMark {
  const list = mark.sources ?? [];
  if (list[i] === undefined || list[i]!.kind === 'log') return mark;
  const rest = list.filter((_, k) => k !== i);
  const { sources: _o, ...base } = mark;
  return rest.length > 0 ? { ...base, sources: rest } : base;
}

/** Копия источника только с известными полями (лишнее из файла не протаскиваем). */
function cleanSource(s: SourceTag): SourceTag {
  return { kind: s.kind, ...(s.note ? { note: s.note } : {}), ...(s.date ? { date: s.date } : {}), ...(s.role ? { role: s.role } : {}) };
}

/** Какие числа можно пометить: источник (λ, cv) и станции (время, разброс, приборы). */
export const STATION_FIELDS = ['serviceMean', 'serviceCv', 'servers'] as const;
export type StationField = (typeof STATION_FIELDS)[number];
export const FIELD_LABEL: Record<StationField | 'lambda' | 'cv', string> = {
  serviceMean: 'время τ', serviceCv: 'разброс cv', servers: 'приборы c', lambda: 'поток λ', cv: 'разброс прихода cv',
};

// ревью У2: «source.servers» не путь (у источника только λ и cv); станция с id «source» не помечается
// Б2 шаг 2: доля перехода — `S1.to.S2` (три звена; у чисел шага — два, спутать нельзя; id в путях без точки)
// Пункт 1: сдвиг/растяжка клиента у прихода по записи — `source.lateShift|lateScale`, `class.<id>.lateShift|lateScale`
// (три звена, как у доли; `class.to.lateShift` — класс «to», а не доля: доля такой путь исключает)
const APPT = /^(?:source|class\.([^.]+))\.(lateShift|lateScale)$/;
// Б2/Б3 (вариант 1 владельца 11.11): ставка шага `S.rate`, ставка человека `person.P.rate`, время и доля класса
// `class.C.serviceMean|share`, единица времени `costs.unitsPerWeek`. Ставка у шага — два звена, как у чисел шага;
// у человека и класса — три (префикс), у единицы — два с префиксом `costs` (шаг «costs» помечается только ставкой и
// его числами — у шага поля unitsPerWeek нет)
const PATH = /^(source\.(lambda|cv)|(?!source\.|costs\.unitsPerWeek$)[^.]+\.(serviceMean|serviceCv|servers|rate)|(?!source\.)[^.]+\.to\.[^.]+|(?:source|class\.[^.]+)\.(?:lateShift|lateScale)|person\.[^.]+\.(?:rate|presence)|class\.[^.]+\.(?:serviceMean|share)|costs\.unitsPerWeek)$/;
const PERSON = /^person\.([^.]+)\.(rate|presence)$/;
const CLASS = /^class\.([^.]+)\.(serviceMean|share)$/;
const UNIT = 'costs.unitsPerWeek';
/** Б2/Б3: число модели вне шагов — человек, класс, единица; null — путь шага/входа/доли/сдвига. */
function modelParamOf(path: string): { kind: 'person'; id: string; field: 'rate' | 'presence' } | { kind: 'class'; id: string; field: 'serviceMean' | 'share' } | { kind: 'unit' } | null {
  const p = PERSON.exec(path);
  if (p !== null) return { kind: 'person', id: p[1]!, field: p[2] as 'rate' | 'presence' };
  const c = CLASS.exec(path);
  if (c !== null) return { kind: 'class', id: c[1]!, field: c[2] as 'serviceMean' | 'share' };
  return path === UNIT ? { kind: 'unit' } : null;
}
const EDGE = /^(?!source\.)(?!class\.[^.]+\.(?:late(?:Shift|Scale)|serviceMean|share|lambda)$)(?!person\.[^.]+\.(?:rate|presence)$)([^.]+)\.to\.([^.]+)$/;

/**
 * Б-17 / Б-95 / Б-141 / Б-26 (волна U1, П3): числа, о происхождении которых раньше сказать было нельзя.
 *   • агент шага:        `S.agent.speed|reworkShare|escalateShare|costPerCall` (три звена, середина «agent»);
 *   • подзадача агента:  `S.sub.<id>.fit` — доля случаев, где агент справляется (режим assist);
 *   • агент пула:        `person.P.agent.reworkShare|escalateShare|costPerCall`;
 *   • скорость в пуле:   `person.P.skill.S` — у агента пула это его скорость; у человека — тоже число (найм её копирует);
 *   • дорога:            `T.meanTime|cv` — время в пути и его разброс;
 *   • поток класса:      `class.C.lambda` — средняя интенсивность СВОЕГО профиля класса (метка — о масштабе профиля).
 * Значение по умолчанию (скорость 1, переделка 0, эскалация 0, пригодность 1) — то, что читает движок.
 */
export type ExtraParam =
  | { kind: 'stAgent'; id: string; field: 'speed' | 'reworkShare' | 'escalateShare' | 'costPerCall' }
  | { kind: 'subFit'; id: string; sub: string }
  | { kind: 'poolAgent'; id: string; field: 'reworkShare' | 'escalateShare' | 'costPerCall' }
  | { kind: 'skill'; id: string; st: string }
  | { kind: 'transit'; id: string; field: 'meanTime' | 'cv' }
  | { kind: 'classFlow'; id: string }
  /**
   * U2-П9 (Б-863, кейс автосервиса GAPS № 4): «4-й подъёмник» и «стоянка на 12» — рычаг и метка.
   *   • место ресурса:     `asset.<id>.capacity` — ёмкость совместного ресурса (целое ≥ 1);
   *   • место дороги:      `<дорога>.capacity` — вместимость дороги/стоянки (только если она задана);
   *   • терпение:          `<шаг>.patienceMean` (своё терпение шага) и `source.patienceMean` — только если заданы (> 0).
   */
  | { kind: 'assetCap'; id: string }
  | { kind: 'transitCap'; id: string }
  | { kind: 'patience'; id: string }
  /**
   * U3-П1 (этап 7, критерий 3): деньги — откуда цена и её вилка (мин–макс). Только СВОИ цены файла (`net.costs`):
   * учебной цены в файле нет — метить нечего. Движок их не читает (меняется только счёт денег по тем же повторам).
   *   • цена таблицы:   `costs.<ключ>` — revenuePerUnit, costPerServer, costPerBufferSlot, costOfDelayPerUnitTime,
   *                     slaBreachPenalty, costPerVisit, lostPenalty, perLost, perPreemption;
   *   • час ожидания:   `costs.waitPerHour.<класс|*>`;
   *   • цена рычага:    `lever.<id>.cost` — в неделю (оценка заказчика).
   */
  | { kind: 'price'; key: PriceKey }
  | { kind: 'waitPrice'; cls: string }
  | { kind: 'leverCost'; id: string };
/** U3-П1: цены таблицы `net.costs`, которые можно пометить (не цена — `sloLeadTime`, `unitsPerWeek`, `currency`). */
export const PRICE_KEYS = ['revenuePerUnit', 'costPerServer', 'costPerBufferSlot', 'costOfDelayPerUnitTime', 'slaBreachPenalty', 'costPerVisit', 'lostPenalty', 'perLost', 'perPreemption'] as const;
export type PriceKey = (typeof PRICE_KEYS)[number];
const X_PRICE = new RegExp(`^costs[.](${PRICE_KEYS.join('|')})$`); // U3-П1
const X_WAIT_PRICE = /^costs\.waitPerHour\.([^.]+)$/; // U3-П1
const X_LEVER_COST = /^lever\.([^.]+)\.cost$/; // U3-П1
const X_POOL = /^person\.([^.]+)\.agent\.(reworkShare|escalateShare|costPerCall)$/;
const X_SKILL = /^person\.([^.]+)\.skill\.([^.]+)$/;
const X_CLASS = /^class\.([^.]+)\.lambda$/;
const X_SUB = /^([^.]+)\.sub\.([^.]+)\.fit$/;
const X_AGENT = /^(?!source\.)([^.]+)\.agent\.(speed|reworkShare|escalateShare|costPerCall)$/;
const X_TRANSIT = /^(?!source\.)([^.]+)\.(meanTime|cv)$/;
const X_ASSET_CAP = /^asset\.([^.]+)\.capacity$/; // U2-П9 (Б-863)
const X_TRANSIT_CAP = /^(?!source\.)([^.]+)\.capacity$/; // U2-П9 (Б-863)
const X_PATIENCE = /^([^.]+)\.patienceMean$/; // U2-П9 (Б-863): `source` — терпение источника, иначе — своё у шага
/** Новое число (агент, подзадача, скорость в пуле, дорога, поток класса); null — путь из прежних. */
export function extraParamOf(path: string): ExtraParam | null {
  let m = X_POOL.exec(path);
  if (m !== null) return { kind: 'poolAgent', id: m[1]!, field: m[2] as 'reworkShare' | 'escalateShare' | 'costPerCall' };
  m = X_SKILL.exec(path);
  if (m !== null) return { kind: 'skill', id: m[1]!, st: m[2]! };
  m = X_CLASS.exec(path);
  if (m !== null) return { kind: 'classFlow', id: m[1]! };
  m = X_SUB.exec(path);
  if (m !== null) return { kind: 'subFit', id: m[1]!, sub: m[2]! };
  m = X_AGENT.exec(path);
  if (m !== null) return { kind: 'stAgent', id: m[1]!, field: m[2] as 'speed' | 'reworkShare' | 'escalateShare' | 'costPerCall' };
  m = X_TRANSIT.exec(path);
  if (m !== null) return { kind: 'transit', id: m[1]!, field: m[2] as 'meanTime' | 'cv' };
  m = X_ASSET_CAP.exec(path);
  if (m !== null) return { kind: 'assetCap', id: m[1]! };
  m = X_TRANSIT_CAP.exec(path);
  if (m !== null) return { kind: 'transitCap', id: m[1]! };
  m = X_PATIENCE.exec(path);
  if (m !== null) return { kind: 'patience', id: m[1]! };
  // U3-П1: цены и цена рычага
  m = X_PRICE.exec(path);
  if (m !== null) return { kind: 'price', key: m[1] as PriceKey };
  m = X_WAIT_PRICE.exec(path);
  if (m !== null) return { kind: 'waitPrice', cls: m[1]! };
  m = X_LEVER_COST.exec(path);
  if (m !== null) return { kind: 'leverCost', id: m[1]! };
  return null;
}
/** U3-П1: цена словами (подписи меток и источников денег). */
export const PRICE_WORD: Record<PriceKey, string> = {
  revenuePerUnit: 'выручка с заявки', costPerServer: 'цена человека без ставки', costPerBufferSlot: 'цена места в очереди',
  costOfDelayPerUnitTime: 'цена времени заявки в системе', slaBreachPenalty: 'штраф за опоздание', costPerVisit: 'цена визита на шаг',
  lostPenalty: 'штраф за потерю (сверх выручки)', perLost: 'цена потерянной заявки', perPreemption: 'цена прерывания',
};
/** Путь числа, которое можно пометить (прежние виды или новые). */
const isPath = (path: string): boolean => PATH.test(path) || extraParamOf(path) !== null;
const ownNum = (o: Record<string, number>, k: string): number | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);

function extraValue(net: SandboxNet, x: ExtraParam): number | undefined {
  switch (x.kind) {
    case 'stAgent': {
      const a = net.stations.find((s) => s.id === x.id)?.agent;
      if (a === undefined) return undefined;
      return x.field === 'speed' ? a.speed ?? 1 : x.field === 'costPerCall' ? a.costPerCall : a[x.field] ?? 0;
    }
    case 'subFit': {
      const t = net.stations.find((s) => s.id === x.id)?.subtasks?.find((u) => u.id === x.sub);
      return t === undefined ? undefined : t.fit ?? 1;
    }
    case 'poolAgent': {
      const r = net.resources?.find((p) => p.id === x.id);
      if (r === undefined || r.executorType !== 'agent') return undefined;
      return x.field === 'costPerCall' ? r.agent?.costPerCall : r.agent?.[x.field] ?? 0;
    }
    case 'skill': {
      const r = net.resources?.find((p) => p.id === x.id);
      return r === undefined ? undefined : ownNum(r.skills, x.st);
    }
    case 'transit': return net.transits?.find((t) => t.id === x.id)?.[x.field];
    case 'classFlow': {
      const pr = net.source.classes?.find((c) => c.id === x.id)?.profile;
      return pr === undefined ? undefined : profileMean(pr);
    }
    case 'assetCap': return net.assets?.find((a) => a.id === x.id)?.capacity;
    case 'transitCap': return net.transits?.find((t) => t.id === x.id)?.capacity;
    case 'patience': {
      const v = x.id === 'source' ? net.source.patienceMean : net.stations.find((st) => st.id === x.id)?.patienceMean;
      return v !== undefined && v > 0 ? v : undefined;
    }
    // U3-П1: своя цена файла (учебной в файле нет — числа нет)
    case 'price': { const v = net.costs?.[x.key]; return typeof v === 'number' ? v : undefined; }
    case 'waitPrice': { const w = net.costs?.waitPerHour; return w !== undefined && Object.prototype.hasOwnProperty.call(w, x.cls) ? w[x.cls] : undefined; }
    case 'leverCost': return net.levers?.find((l) => l.id === x.id)?.cost;
  }
}

/** Профиль с ставками × k (форма по часам та же). */
function scaleProfile(pr: NonNullable<SandboxNet['source']['profile']>, k: number): NonNullable<SandboxNet['source']['profile']> {
  return pr.kind === 'piecewise' ? { ...pr, steps: pr.steps.map((st) => ({ ...st, rate: st.rate * k })) } : { ...pr, base: pr.base * k, amp: pr.amp * k };
}

function withExtra(net: SandboxNet, path: string, x: ExtraParam, value: number): SandboxNet {
  if (!okBound(path, value)) throw new Error(`${path}: ${value} — нужно число${boundWord(path)}`);
  const outcome = (a: { reworkShare?: number; escalateShare?: number } | undefined, field: string): void => {
    if (field !== 'reworkShare' && field !== 'escalateShare') return;
    const q = field === 'reworkShare' ? value : a?.reworkShare ?? 0;
    const p = field === 'escalateShare' ? value : a?.escalateShare ?? 0;
    if (q + p >= 1) throw new Error(`${path}: ${value} — переделка + эскалация станут ≥ 100% (дальше по маршруту не уйдёт ничего)`);
  };
  switch (x.kind) {
    case 'stAgent': {
      const st = net.stations.find((s) => s.id === x.id);
      if (st?.agent === undefined) throw new Error(`${path}: у шага «${x.id}» нет агента`);
      outcome(st.agent, x.field);
      return { ...net, stations: net.stations.map((s) => (s.id === x.id ? { ...s, agent: { ...s.agent!, [x.field]: value } } : s)) };
    }
    case 'subFit': {
      const st = net.stations.find((s) => s.id === x.id);
      if (st?.subtasks?.some((u) => u.id === x.sub) !== true) throw new Error(`${path}: у шага «${x.id}» нет подзадачи «${x.sub}»`);
      return { ...net, stations: net.stations.map((s) => (s.id === x.id ? { ...s, subtasks: s.subtasks!.map((u) => (u.id === x.sub ? { ...u, fit: value } : u)) } : s)) };
    }
    case 'poolAgent': {
      const r = net.resources?.find((p) => p.id === x.id);
      if (r === undefined || r.executorType !== 'agent') throw new Error(`${path}: «${x.id}» — не агент пула (executorType: "agent")`);
      outcome(r.agent, x.field);
      return { ...net, resources: net.resources!.map((p) => (p.id === x.id ? { ...p, agent: { ...(p.agent ?? {}), [x.field]: value } } : p)) };
    }
    case 'skill': {
      const r = net.resources?.find((p) => p.id === x.id);
      if (r === undefined || ownNum(r.skills, x.st) === undefined) throw new Error(`${path}: у «${x.id}» нет навыка на «${x.st}»`);
      return { ...net, resources: net.resources!.map((p) => (p.id === x.id ? { ...p, skills: { ...p.skills, [x.st]: value } } : p)) };
    }
    case 'transit': {
      if (!(net.transits ?? []).some((t) => t.id === x.id)) throw new Error(`${path}: дороги «${x.id}» нет`);
      return { ...net, transits: net.transits!.map((t) => (t.id === x.id ? { ...t, [x.field]: value } : t)) };
    }
    case 'assetCap': {
      const a = net.assets?.find((y) => y.id === x.id);
      if (a === undefined) throw new Error(`${path}: ресурса-места «${x.id}» нет`);
      if (!Number.isInteger(value)) throw new Error(`${path}: ${value} — мест целое число`);
      // как Б-681 у смен шага: при расписании ресурса доступно по часам из ступеней, ёмкость их не меняет — отказ с причиной
      if (a.schedule !== undefined) {
        throw new Error(`${path}: не действует — у ресурса «${x.id}» расписание (schedule): доступно по часам из ступеней, а не из capacity; меняйте ступени расписания в модели`);
      }
      return { ...net, assets: net.assets!.map((y) => (y.id === x.id ? { ...y, capacity: value } : y)) };
    }
    case 'transitCap': {
      if (!(net.transits ?? []).some((t) => t.id === x.id && t.capacity !== undefined)) throw new Error(`${path}: у дороги «${x.id}» вместимость не задана`);
      if (!Number.isInteger(value)) throw new Error(`${path}: ${value} — мест целое число`);
      return { ...net, transits: net.transits!.map((t) => (t.id === x.id ? { ...t, capacity: value } : t)) };
    }
    case 'patience': {
      if (x.id === 'source') {
        if (!((net.source.patienceMean ?? 0) > 0)) throw new Error(`${path}: терпение источника не задано`);
        return { ...net, source: { ...net.source, patienceMean: value } };
      }
      if (!net.stations.some((st) => st.id === x.id && (st.patienceMean ?? 0) > 0)) throw new Error(`${path}: у шага «${x.id}» своего терпения нет`);
      return { ...net, stations: net.stations.map((st) => (st.id === x.id ? { ...st, patienceMean: value } : st)) };
    }
    case 'classFlow': {
      const c = net.source.classes?.find((y) => y.id === x.id);
      if (c?.profile === undefined) throw new Error(`${path}: у типа заявок «${x.id}» нет своего профиля прихода — масштабировать нечего`);
      const m = profileMean(c.profile);
      if (!(m > 0)) throw new Error(`${path}: средняя профиля «${x.id}» — 0, масштабировать нечего`);
      return { ...net, source: { ...net.source, classes: net.source.classes!.map((y) => (y.id === x.id ? { ...y, profile: scaleProfile(y.profile!, value / m) } : y)) } };
    }
    // U3-П1: цены — только своя цена файла (учебную двигать нельзя: её нет в файле)
    case 'price': {
      if (typeof net.costs?.[x.key] !== 'number') throw new Error(`${path}: своей цены в файле нет (учебная) — двигать нечего; задайте costs.${x.key}`);
      return { ...net, costs: { ...net.costs!, [x.key]: value } };
    }
    case 'waitPrice': {
      const w = net.costs?.waitPerHour;
      if (w === undefined || !Object.prototype.hasOwnProperty.call(w, x.cls)) throw new Error(`${path}: цены часа ожидания «${x.cls}» в файле нет`);
      return { ...net, costs: { ...net.costs!, waitPerHour: { ...w, [x.cls]: value } } };
    }
    case 'leverCost': {
      if (!(net.levers ?? []).some((l) => l.id === x.id)) throw new Error(`${path}: рычага «${x.id}» нет`);
      return { ...net, levers: net.levers!.map((l) => (l.id === x.id ? { ...l, cost: value } : l)) };
    }
  }
}

/** Путь сдвига клиента: чей приход по записи (`cls` — id класса; нет — источник) и какое поле; null — не он. */
export function lateParamOf(path: string): { cls?: string; field: 'lateShift' | 'lateScale' } | null {
  const m = APPT.exec(path);
  if (m === null) return null;
  return { ...(m[1] !== undefined ? { cls: m[1] } : {}), field: m[2] as 'lateShift' | 'lateScale' };
}
/** Путь сдвига клиента у источника (`cls` нет) или класса. */
export function latePath(field: 'lateShift' | 'lateScale', cls?: string): string { return cls === undefined ? `source.${field}` : `class.${cls}.${field}`; }

/** Приход по записи, к которому относится путь сдвига; undefined — его нет (класса нет / у него нет appointment). */
function apptAt(net: SandboxNet, a: { cls?: string }): NonNullable<SandboxNet['source']['appointment']> | undefined {
  if (a.cls === undefined) return net.source.appointment;
  return net.source.classes?.find((c) => c.id === a.cls)?.appointment;
}
const apptOwnerWord = (a: { cls?: string }): string => (a.cls === undefined ? 'у источника' : `у класса «${a.cls}»`);

/**
 * Б2 шаг 2: путь доли перехода «из шага `from` в `to`» (`to` — шаг, узел или SINK). Ребро называется концами, а не
 * ключом `e<n>`: ключа нет у сетей-литералов и старых выгрузок, а путь должен читаться в файле. Цена — у шага бывает
 * два ребра в одну цель (разные типы заявок, повтор, окна времени, метка пути: `mergeDuplicateEdges` их не склеивает);
 * такую долю путь не называет однозначно — пометить её нельзя (`edgeOf` говорит почему).
 */
export function edgePath(from: string, to: string): string { return `${from}.to.${to}`; }
/** Концы ребра из пути доли; null — путь не доля. */
export function edgePathOf(path: string): { from: string; to: string } | null {
  const m = EDGE.exec(path);
  return m === null ? null : { from: m[1]!, to: m[2]! };
}
const isShare = (path: string): boolean => EDGE.test(path);

/** Ребро по пути доли: шаг и номер ребра в `out`, или почему его нет / оно не одно. */
export function edgeOf(net: SandboxNet, path: string): { from: string; to: string; idx: number } | { why: string } {
  const e = edgePathOf(path);
  if (e === null) return { why: `«${path}» — не путь доли (нужно «шаг.to.цель»)` };
  const st = net.stations.find((s) => s.id === e.from);
  if (st === undefined) return { why: `шага ${e.from} нет` };
  const hits = st.out.flatMap((x, i) => (x.to === e.to ? [i] : []));
  if (hits.length === 0) return { why: `перехода ${e.from} → ${e.to} нет` };
  if (hits.length > 1) return { why: `из ${e.from} в ${e.to} ведут ${hits.length} ребра (разные типы заявок, повтор, окна или метка пути) — долю одного путь не называет` };
  return { from: e.from, to: e.to, idx: hits[0]! };
}

const specialShare = (from: string, to: string): string =>
  `у выходов ${from} есть доли по типам заявок, метки пути или окна времени — долю ${from} → ${to} с перенормировкой не сдвинуть`;

/**
 * Аудит 41217ee (MED-2): почему РЫЧАГ доли в торнадо нечестен (null — честен). Путь не называет одно ребро, или у
 * выходов шага доли по типам заявок / меткам пути / окна времени: выход разыгрывается по ним, а не по одному `prob`, —
 * сдвиг `prob` давал эластичность 0 и «неопределённость 0». Текст — тот же, что у отказа перебора (`shareMoveProblem`).
 * Рёбра, закрытые классам (`classes`), здесь не отказ: `prob` движок читает, а «у каждого класса один выход» торнадо
 * проверяет сам (Ф54-cls) — рычаг относительного сдвига честен, хоть абсолютную вилку к нему и не приложить.
 */
export function shareLeverProblem(net: SandboxNet, path: string): string | null {
  const e = edgeOf(net, path);
  if ('why' in e) return e.why;
  const st = net.stations.find((s) => s.id === e.from)!;
  if (st.out.some((x) => x.probByClass !== undefined || x.probByTag !== undefined || x.when !== undefined)) return specialShare(e.from, e.to);
  return null;
}

/**
 * Почему долю нельзя сдвинуть с перенормировкой (null — можно). Как у возврата и повтора (`placeEdge`): доли по
 * типам заявок / меткам пути, закрытые классам рёбра и окна времени перенормировка `prob` не учитывает — по классу
 * сумма перестала бы быть 1 или реальная доля была бы не та. Честный отказ.
 */
export function shareMoveProblem(net: SandboxNet, path: string): string | null {
  const lever = shareLeverProblem(net, path);
  if (lever !== null) return lever;
  const e = edgeOf(net, path) as { from: string; to: string };
  if (net.stations.find((s) => s.id === e.from)!.out.some((x) => x.classes !== undefined)) return specialShare(e.from, e.to);
  return null;
}

/** Допустимая граница вилки: число; λ, τ, приборы, растяжка клиента — > 0; cv — ≥ 0; доля — от 0 до 1; сдвиг клиента — любое. */
// Б2/Б3: ставка — ≥ 0 (0 — бесплатно, честно); время типа, ВЕС типа и единица — > 0. Ревью 532ba06 (M1/M2):
// «доля» типа — вес, движок нормирует веса (Σ ≠ 1 допустима), а ноль валидатор отвергает
const isUnitShare = (path: string): boolean => isShare(path);
const isNonNeg = (path: string): boolean => /\.(serviceCv|cv|rate|costPerCall)$/.test(path) || X_PRICE.test(path) || X_WAIT_PRICE.test(path) || X_LEVER_COST.test(path); // U3-П1: цены ≥ 0
// Б-95/Б-141: доли исхода агента — [0; 1) (как у валидатора: 1 — дальше не уходит ничего); пригодность подзадачи — [0; 1]
const isOutcomeShare = (path: string): boolean => /\.agent\.(reworkShare|escalateShare)$/.test(path);
const isFit = (path: string): boolean => X_SUB.test(path);
// W4b (М4): присутствие человека — вероятность «на месте» в (0; 1], как у ступени расписания (движок отвергает 0)
export const isPresence = (path: string): boolean => /^person\.[^.]+\.presence$/.test(path);
const okBound = (path: string, x: number): boolean => Number.isFinite(x)
  && (lateParamOf(path)?.field === 'lateShift' ? true
    : isPresence(path) ? x > 0 && x <= 1
      : isOutcomeShare(path) ? x >= 0 && x < 1
        : isUnitShare(path) || isFit(path) ? x >= 0 && x <= 1 : isNonNeg(path) ? x >= 0 : x > 0);
const boundWord = (path: string): string => (lateParamOf(path)?.field === 'lateShift' ? ' (конечное, часы, любой знак)'
  : isPresence(path) ? ' больше 0 и не больше 1'
    : isOutcomeShare(path) ? ' от 0 до 1 (не включая 1)'
      : isUnitShare(path) || isFit(path) ? ' от 0 до 1' : isNonNeg(path) ? ' ≥ 0' : ' > 0');

type Staffing = NonNullable<NonNullable<SandboxNet['resources']>[number]['staffing']>;

/**
 * W4b (М4, сквозная проверка private reference case 24.11): число «присутствие человека» `person.<id>.presence` — средняя вероятность
 * «на месте» по часам его смен (ступени с servers > 0, вес — длина ступени; ступень без поля — 1). Только у тех, чьё
 * расписание задаёт `presence` хоть на одной ступени: иначе присутствие в модели не описано (человек всегда на месте),
 * и числа нет. undefined — числа нет.
 */
export function presenceMean(staffing: Staffing | undefined): number | undefined {
  if (staffing === undefined || !staffing.steps.some((s) => s.presence !== undefined)) return undefined;
  let prev = 0; let w = 0; let acc = 0;
  for (const s of staffing.steps) {
    const d = Math.max(0, s.until - prev);
    prev = s.until;
    if (!(s.servers > 0)) continue;
    w += d;
    acc += d * (s.presence ?? 1);
  }
  return w > 0 ? acc / w : undefined;
}

/**
 * Расписание с другим средним присутствием `v` (форма по часам сохраняется): вниз — все вероятности × v/p̄; вверх —
 * отсутствие (1 − p) × (1 − v)/(1 − p̄). Обе ветки линейны — среднее ровно `v`, каждая вероятность остаётся в (0; 1].
 * v = p̄ — то же расписание бит-в-бит (ветка «вниз» с множителем 1). undefined — присутствия в расписании нет.
 */
export function withPresenceMean(staffing: Staffing | undefined, v: number): Staffing | undefined {
  const p = presenceMean(staffing);
  if (p === undefined || staffing === undefined) return undefined;
  if (!(Number.isFinite(v) && v > 0 && v <= 1)) throw new Error(`присутствие ${v} — нужно число больше 0 и не больше 1`);
  const k = v <= p ? v / p : (1 - v) / (1 - p);
  const next = (x: number): number => (v <= p ? x * k : 1 - (1 - x) * k);
  return {
    ...staffing,
    steps: staffing.steps.map((s) => {
      if (!(s.servers > 0)) return s;
      const x = next(s.presence ?? 1);
      // ступень без поля (на месте всегда) при подъёме так и остаётся без поля
      return s.presence === undefined && x >= 1 ? s : { ...s, presence: Math.min(1, x) };
    }),
  };
}

/** А1: годится ли число для пути (то же правило, что у краёв вилки; люди — целые). null — годится. */
export function valueProblem(path: string, x: number): string | null {
  if (!okBound(path, x)) return `${x} — нужно число${boundWord(path)}`;
  if (/\.servers$/.test(path) && !isShare(path) && !Number.isInteger(x)) return `${x} — людей целое число`;
  return null;
}

/** Значение по пути в сети; undefined — пути нет (станцию удалили; у доли — ребра нет или их в ту цель несколько). */
export function paramValue(net: SandboxNet, path: string): number | undefined {
  const x = extraParamOf(path);
  if (x !== null) return extraValue(net, x);
  if (!PATH.test(path)) return undefined;
  const late = lateParamOf(path);
  if (late !== null) {
    // пункт 1: нет поля — по умолчанию (0 / 1); нет самого прихода по записи — пути нет
    const a = apptAt(net, late);
    return a === undefined ? undefined : a[late.field] ?? (late.field === 'lateShift' ? 0 : 1);
  }
  if (isShare(path)) {
    const e = edgeOf(net, path);
    return 'why' in e ? undefined : net.stations.find((s) => s.id === e.from)!.out[e.idx]!.prob;
  }
  const mp = modelParamOf(path);
  if (mp !== null) {
    if (mp.kind === 'person') {
      const r = net.resources?.find((x) => x.id === mp.id);
      return mp.field === 'rate' ? r?.rate : r === undefined ? undefined : presenceMean(r.staffing);
    }
    if (mp.kind === 'class') return net.source.classes?.find((c) => c.id === mp.id)?.[mp.field];
    return net.costs?.unitsPerWeek;
  }
  const dot = path.lastIndexOf('.');
  const owner = path.slice(0, dot);
  const field = path.slice(dot + 1);
  if (owner === 'source') return (net.source as unknown as Record<string, number>)[field];
  const st = net.stations.find((s) => s.id === owner);
  return st === undefined ? undefined : (st as unknown as Record<string, number>)[field];
}

/** Средняя интенсивность профиля λ(t) — как `profileMeanRate` в sandbox.ts (рантайм-импорт оттуда был бы циклом). */
function profileMean(p: NonNullable<SandboxNet['source']['profile']>): number {
  if (p.kind === 'sinusoid') return p.base;
  let prev = 0; let area = 0;
  for (const s of p.steps) { area += s.rate * Math.max(0, s.until - prev); prev = s.until; }
  // 12 значащих: шум float (0.5000000000000001) в `at` и в «было … стало» не нужен
  return prev > 0 ? Number((area / prev).toPrecision(12)) : 0;
}

/**
 * ДОП (б) аудита 41217ee: число, к которому относится метка (`at`), — то, что ДЕЙСТВУЕТ. При профиле λ(t) поток
 * рождает профиль, поле `lambda` — лишь ориентир: «замер» λ — это замер средней профиля. Сравнение поля не видело
 * правку профиля (ставки ×10 оставляли «замер»). Перебор λ при профиле масштабирует профиль — средняя меняется,
 * замер честно устаревает. В файлах кейсов поле λ = средняя профиля до 4 знаков (допуск 1e-3 тот же) — прежние
 * «замеры» λ не устаревают от смены правила.
 */
export function markedNumber(net: SandboxNet, path: string): number | undefined {
  if (path === 'source.lambda' && net.source.profile !== undefined) return profileMean(net.source.profile);
  return paramValue(net, path);
}

/** Сеть с одним числом, заменённым на `value` (для перебора). Приборы — целые ≥ 1. */
export function withParam(net: SandboxNet, path: string, value: number): SandboxNet {
  const x = extraParamOf(path);
  if (x !== null) return withExtra(net, path, x, value);
  if (isShare(path)) return withShare(net, path, value);
  const mp = modelParamOf(path);
  if (mp !== null) {
    if (!okBound(path, value)) throw new Error(`${path}: ${value} — нужно число${boundWord(path)}`);
    if (mp.kind === 'person') {
      if (!(net.resources ?? []).some((r) => r.id === mp.id)) throw new Error(`${path}: человека «${mp.id}» в пуле нет`);
      if (mp.field === 'presence') {
        const r = net.resources!.find((x) => x.id === mp.id)!;
        const staffing = withPresenceMean(r.staffing, value);
        if (staffing === undefined) throw new Error(`${path}: у «${mp.id}» в расписании нет вероятности «на месте» — присутствие не задано, двигать нечего`);
        return { ...net, resources: net.resources!.map((x) => (x.id === mp.id ? { ...x, staffing } : x)) };
      }
      return { ...net, resources: net.resources!.map((r) => (r.id === mp.id ? { ...r, rate: value } : r)) };
    }
    if (mp.kind === 'class') {
      if (!(net.source.classes ?? []).some((c) => c.id === mp.id)) throw new Error(`${path}: типа заявок «${mp.id}» нет`);
      return { ...net, source: { ...net.source, classes: net.source.classes!.map((c) => (c.id === mp.id ? { ...c, [mp.field]: value } : c)) } };
    }
    return { ...net, costs: { ...(net.costs ?? {}), unitsPerWeek: value } };
  }
  const late = lateParamOf(path);
  if (late !== null) return withLate(net, path, late, value);
  const dot = path.lastIndexOf('.');
  const owner = path.slice(0, dot);
  const field = path.slice(dot + 1);
  const v = field === 'servers' ? Math.max(1, Math.round(value)) : value;
  if (owner === 'source' && field === 'lambda' && net.source.profile !== undefined) {
    /*
     * Замер на private reference case (06.11): при профиле λ(t) поле lambda — лишь ориентир, поток рождает
     * профиль; перебор λ давал разброс ровно 0. «Поток × k» — масштаб всего профиля в том же отношении.
     */
    const k = net.source.lambda > 0 ? v / net.source.lambda : 1;
    const pr = net.source.profile;
    const profile = pr.kind === 'piecewise'
      ? { ...pr, steps: pr.steps.map((st) => ({ ...st, rate: st.rate * k })) }
      : { ...pr, base: pr.base * k, amp: pr.amp * k };
    return { ...net, source: { ...net.source, lambda: v, profile } };
  }
  if (owner === 'source') return { ...net, source: { ...net.source, [field]: v } };
  return { ...net, stations: net.stations.map((s) => (s.id === owner ? { ...s, [field]: v } : s)) };
}

/**
 * Б2 шаг 2: доля ребра = `value` (0…1), остальные выходы шага делят 1 − value в ПРЕЖНЕЙ пропорции (Σ = 1) — как
 * возврат на доработку (`placeEdge`) и сдвиг доли в торнадо (`shiftParam`, вид route). В отличие от возврата, прежние
 * петли шага тоже ужимаются: перебор вилки двигает одно число, а не добавляет маршрут. Отказ — с причиной.
 */
function withShare(net: SandboxNet, path: string, value: number): SandboxNet {
  if (!(Number.isFinite(value) && value >= 0 && value <= 1)) throw new Error(`доля ${path}: ${value} — нужно число от 0 до 1`);
  const why = shareMoveProblem(net, path);
  if (why !== null) throw new Error(`доля ${path}: ${why}`);
  const e = edgeOf(net, path) as { from: string; idx: number };
  const st = net.stations.find((s) => s.id === e.from)!;
  const rest = st.out.reduce((a, x, i) => a + (i === e.idx ? 0 : x.prob), 0);
  if (value < 1 && !(rest > 0)) throw new Error(`доля ${path}: остальные выходы ${e.from} нулевые — отдать ${1 - value} некому`);
  const k = rest > 0 ? (1 - value) / rest : 0;
  const out = st.out.map((x, i) => (i === e.idx ? { ...x, prob: value } : { ...x, prob: x.prob * k }));
  return { ...net, stations: net.stations.map((s) => (s.id === e.from ? { ...s, out } : s)) };
}

/** Пункт 1: сдвиг/растяжка клиента = `value` в приходе по записи источника или класса. Отказ — с причиной. */
function withLate(net: SandboxNet, path: string, late: { cls?: string; field: 'lateShift' | 'lateScale' }, value: number): SandboxNet {
  if (!okBound(path, value)) throw new Error(`${path}: ${value} — нужно число${boundWord(path)}`);
  const a = apptAt(net, late);
  if (a === undefined) throw new Error(`${path}: ${apptOwnerWord(late)} нет прихода по записи (appointment) — сдвиг клиента не к чему приложить`);
  const next = { ...a, [late.field]: value };
  if (late.cls === undefined) return { ...net, source: { ...net.source, appointment: next } };
  return { ...net, source: { ...net.source, classes: net.source.classes!.map((c) => (c.id === late.cls ? { ...c, appointment: next } : c)) } };
}

/** Записать/снять метку (чистая функция; хранилище — `setParamMark`). */
export function setMark(net: SandboxNet, path: string, mark: ParamMark | undefined): SandboxNet {
  if (!isPath(path)) {
    // LOW аудита 41217ee: id шага с точкой путь не называет — назвать причину, а не общий отказ
    const dotted = !path.startsWith('source.') && (/^[^.]+\.[^.]+.*\.(serviceMean|serviceCv|servers)$/.test(path) || /\.to\..*\./.test(path) || /^[^.]+\..+\.to\./.test(path));
    if (/^class\..+\..+\.(lateShift|lateScale)$/.test(path)) throw new Error(`«${path}»: в id класса точка, путь его не называет — переименуй класс без точки`);
    throw new Error(`пометить можно λ/cv источника, τ/cv/c станции, долю перехода («S1.to.S2») и сдвиг клиента прихода по записи («source.lateShift|lateScale», «class.<id>.lateShift|lateScale»), присутствие человека в смене («person.<id>.presence»), числа агента («S.agent.speed», «S.sub.<id>.fit», «person.<id>.agent.reworkShare»), скорость в пуле («person.<id>.skill.<шаг>»), дорогу («T.meanTime», «T.cv») и поток класса по профилю («class.<id>.lambda»), а не «${path}»${dotted ? ' — в id шага точка, путь его не называет; переименуй шаг без точки' : ''}`);
  }
  // пункт 1: сдвиг клиента помечается только там, где есть приход по записи (иначе числа нет)
  const late = lateParamOf(path);
  if (mark !== undefined && late !== null && apptAt(net, late) === undefined) {
    throw new Error(`${path}: ${apptOwnerWord(late)} нет прихода по записи (appointment) — сдвиг клиента не к чему относить, не сохраняю`);
  }
  if (mark !== undefined) {
    if (!PARAM_TAGS.includes(mark.tag)) throw new Error(`метка «${String(mark.tag)}»: замер, условно, из интервью или не задано`);
    // Б2: доля помечается только у ребра, которое путь называет однозначно (иначе метка достанется не тому ребру)
    if (isShare(path)) { const e = edgeOf(net, path); if ('why' in e) throw new Error(`доля ${path}: ${e.why} — не сохраняю`); }
    if (mark.lo !== undefined && mark.hi !== undefined && mark.lo > mark.hi) throw new Error(`вилка ${path}: мин ${mark.lo} больше макс ${mark.hi}`);
    for (const b of [mark.lo, mark.hi]) if (b !== undefined && !okBound(path, b)) throw new Error(`вилка ${path}: ${b} — нужно число${boundWord(path)}`);
    if (mark.source !== undefined) {
      if (mark.source.length > 200) throw new Error('источник метки — до 200 символов');
      const sec = looksLikeSecret(mark.source);
      if (sec !== null) throw new Error(`источник метки похож на секрет (${sec}) — не сохраняю`);
    }
    for (const s of mark.sources ?? []) {
      const why = sourceProblem(s);
      if (why !== null) throw new Error(`источник ${path}: ${why} — не сохраняю`);
    }
  }
  const params = { ...(net.params ?? {}) };
  if (mark === undefined) delete params[path];
  else params[path] = {
    tag: mark.tag,
    ...(mark.source ? { source: mark.source } : {}),
    ...(mark.lo !== undefined ? { lo: mark.lo } : {}),
    ...(mark.hi !== undefined ? { hi: mark.hi } : {}),
    ...(mark.sources !== undefined && mark.sources.length > 0 ? { sources: mark.sources.map(cleanSource) } : {}),
    ...(mark.decided === true && mark.tag !== 'gap' ? { decided: true as const } : {}),
    ...(mark.at !== undefined && Number.isFinite(mark.at) ? { at: mark.at }
      // ревью a5061b5: «замер» без числа замера — это замер ТЕКУЩЕГО числа (иначе правку потом не увидеть)
      : pinned(mark) && markedNumber(net, path) !== undefined ? { at: markedNumber(net, path)! } : {}),
    ...(mark.trail !== undefined && mark.trail.length > 0 ? { trail: mark.trail } : {}),
  };
  const { params: _old, ...rest } = net;
  return Object.keys(params).length > 0 ? { ...rest, params } : rest;
}

const TRAIL_STEPS = ['variant', 'calibration', 'lever'];
/** П1.6: след шагов — список {step, note, from, to, was{tag}}; непустой */
function trailOk(t: unknown): boolean {
  if (!Array.isArray(t) || t.length === 0 || t.length > 20) return false;
  // ревью П1.6 (MED-5): след из файла проверяется так же строго, как сама метка — текст не секрет, источники
  // по `sourceProblem`, лишних полей нет (след уходит в отчёт и в result.labels как есть)
  const only = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
  const text = (v: unknown): boolean => typeof v === 'string' && v.length <= 300 && looksLikeSecret(v) === null;
  const fin = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);
  return t.every((e) => {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return false;
    const o = e as Record<string, unknown>;
    const w = o['was'] as Record<string, unknown> | null;
    return only(o, ['step', 'note', 'from', 'to', 'was'])
      && TRAIL_STEPS.includes(o['step'] as string) && text(o['note'])
      && (o['from'] === null || fin(o['from'])) && fin(o['to'])
      && w !== null && typeof w === 'object' && !Array.isArray(w)
      && only(w, ['tag', 'source', 'sources', 'lo', 'hi', 'decided'])
      && (w['tag'] === null || PARAM_TAGS.includes(w['tag'] as ParamTag))
      && (w['source'] === undefined || (text(w['source']) && (w['source'] as string).length <= 200))
      && (w['sources'] === undefined || (Array.isArray(w['sources']) && w['sources'].every((s) => sourceProblem(s) === null)))
      && (w['lo'] === undefined || fin(w['lo'])) && (w['hi'] === undefined || fin(w['hi']))
      && (w['decided'] === undefined || w['decided'] === true);
  });
}

/** Разбор `net.params` при импорте: битая запись отбрасывается и называется, остальные — сохраняются. */
export function parseParams(raw: unknown, warnings: string[]): Record<string, ParamMark> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) { warnings.push('net.params: ожидался объект { "S1.serviceMean": {tag, lo, hi} } — отброшено'); return undefined; }
  const out: Record<string, ParamMark> = {};
  for (const [path, v] of Object.entries(raw as Record<string, unknown>)) {
    const m = v as Record<string, unknown> | null;
    const fin = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
    if (!isPath(path) || m === null || typeof m !== 'object' || !PARAM_TAGS.includes(m['tag'] as ParamTag)) {
      warnings.push(`net.params["${path}"]: нужен путь λ/cv источника, τ/cv/c станции, доли перехода («S1.to.S2») или сдвига клиента («source.lateShift», «class.<id>.lateScale») и метка замер/условно/интервью — отброшено`);
      continue;
    }
    const lo = fin(m['lo']);
    const hi = fin(m['hi']);
    // ревью У2: битая граница — назвать, а не молча превратить в «нет границы»
    for (const [k, raw0, v] of [['lo', m['lo'], lo], ['hi', m['hi'], hi]] as const) {
      if (raw0 !== undefined && (v === undefined || !okBound(path, v))) { warnings.push(`net.params["${path}"].${k}: ${JSON.stringify(raw0)} — не годная граница, отброшена`); }
    }
    const loOk = lo !== undefined && okBound(path, lo) ? lo : undefined;
    const hiOk = hi !== undefined && okBound(path, hi) ? hi : undefined;
    const src = typeof m['source'] === 'string' && m['source'] !== '' && m['source'].length <= 200 && looksLikeSecret(m['source']) === null ? m['source'] : undefined;
    if (typeof m['source'] === 'string' && m['source'] !== '' && src === undefined) warnings.push(`net.params["${path}"].source: длиннее 200 символов или похоже на секрет — отброшено`);
    if (loOk !== undefined && hiOk !== undefined && loOk > hiOk) { warnings.push(`net.params["${path}"]: мин ${loOk} > макс ${hiOk} — отброшено`); continue; }
    // Б1: источники в формате паспорта; битый — назвать и отбросить один, остальные сохранить
    const sources: SourceTag[] = [];
    if (m['sources'] !== undefined) {
      if (!Array.isArray(m['sources'])) warnings.push(`net.params["${path}"].sources: ожидался список — отброшено`);
      else m['sources'].forEach((s, i) => {
        const why = sourceProblem(s);
        if (why === null) sources.push(cleanSource(s as SourceTag));
        else warnings.push(`net.params["${path}"].sources[${i}]: ${why} — отброшено`);
      });
    }
    out[path] = {
      tag: m['tag'] as ParamTag,
      ...(src !== undefined ? { source: src } : {}),
      ...(loOk !== undefined ? { lo: loOk } : {}),
      ...(hiOk !== undefined ? { hi: hiOk } : {}),
      ...(sources.length > 0 ? { sources } : {}),
      // ревью 90383e1 (MED-2): «не задано» решённым не бывает — иначе смена метки молча делала число «решено»
      ...(m['decided'] === true && m['tag'] !== 'gap' ? { decided: true as const } : {}),
      ...(typeof m['at'] === 'number' && Number.isFinite(m['at']) ? { at: m['at'] } : {}),
      ...(trailOk(m['trail']) ? { trail: m['trail'] as TrailEntry[] } : {}),
    };
    // П1.6: битый след — назвать (метка остаётся, след отброшен)
    if (m['trail'] !== undefined && !trailOk(m['trail'])) warnings.push(`net.params["${path}"].trail: ожидался список шагов {step, note, from, to, was} — отброшено`);
    // ревью a5061b5: битое «at» — назвать (метка станет привязана к числу файла при загрузке)
    if (m['at'] !== undefined && !(typeof m['at'] === 'number' && Number.isFinite(m['at']))) {
      warnings.push(`net.params["${path}"].at: ожидалось число замера — отброшено`);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Сколько чисел узла помечено «условно» (для метки на узле). */
export function assumedCount(net: SandboxNet, nodeId: string): number {
  // Б1 шаг 2: «замер», поправленный после замера, — уже «условно» (`tagOf`)
  // LOW аудита 41217ee: мёртвая метка (ребра нет / в ту цель их два) — не число узла
  const ids = new Set(net.stations.map((s) => s.id));
  return Object.keys(net.params ?? {}).filter((p) => p.startsWith(`${nodeId}.`) && lateParamOf(p)?.cls === undefined && markLive(net, ids, p) && tagOf(net, p) === 'assumed').length;
}

/** Сколько чисел узла «не задано» (для метки на узле). */
export function gapCount(net: SandboxNet, nodeId: string): number {
  const ids = new Set(net.stations.map((s) => s.id));
  return Object.keys(net.params ?? {}).filter((p) => p.startsWith(`${nodeId}.`) && lateParamOf(p)?.cls === undefined && markLive(net, ids, p) && tagOf(net, p) === 'gap').length;
}

/**
 * Метка о числе, которое в сети есть. Б2: метка доли живёт, пока у шага ровно одно ребро в эту цель — ребро сняли
 * (или в ту же цель появилось второе) — метка ушла бы к другому ребру, ей не место.
 */
function markLive(net: SandboxNet, ids: ReadonlySet<string>, p: string): boolean {
  // пункт 1: сдвиг клиента живёт, пока есть приход по записи его хозяина (класс удалён / поле снято — метка мусор)
  const late = lateParamOf(p);
  if (late !== null) return apptAt(net, late) !== undefined;
  // Б-17/Б-95/Б-141: новое число живёт, пока оно есть в сети (агента сняли, дорогу удалили — метка мусор)
  if (extraParamOf(p) !== null) return paramValue(net, p) !== undefined;
  if (p.startsWith('source.')) return true;
  // Б2/Б3: метка человека/класса живёт, пока он есть; единица — всегда (как у входа)
  // ревью 532ba06 (L2): ставку сняли / своё время типа убрали / единицу стёрли — числа нет, метка о нём мусор
  const mp = modelParamOf(p);
  if (mp !== null) return paramValue(net, p) !== undefined;
  if (/\.rate$/.test(p)) return ids.has(p.slice(0, p.lastIndexOf('.'))) && paramValue(net, p) !== undefined;
  // аудит a19dd77: пока к цели временно ведут ДВА ребра (добавили ребро, ↶ в такое состояние), путь неоднозначен,
  // но переход жив — метку не снимать (её хозяина решает стор; неоднозначность называет edgeMarkProblems)
  if (isShare(p)) {
    const e = edgePathOf(p);
    return e !== null && net.stations.some((s) => s.id === e.from && s.out.some((x) => x.to === e.to));
  }
  return ids.has(p.slice(0, p.lastIndexOf('.')));
}

/**
 * Ревью cba0ad1: метки шага, которого больше нет, — мусор, и опасный: номер удалённого шага достаётся новому, и
 * тот наследовал чужой «замер» с вилкой. Метки источника остаются всегда.
 */
export function pruneMarks(net: SandboxNet): SandboxNet {
  if (net.params === undefined) return net;
  const ids = new Set(net.stations.map((s) => s.id));
  const kept = Object.entries(net.params).filter(([p]) => markLive(net, ids, p));
  if (kept.length === Object.keys(net.params).length) return net;
  const { params: _old, ...rest } = net;
  return kept.length > 0 ? { ...rest, params: Object.fromEntries(kept) } : rest;
}

/**
 * Метки после ↶ / ↷ (ревью cba0ad1). Метки правятся мимо истории, поэтому берутся текущие; но если откат
 * вернул ДРУГОЕ число, вместе с ним возвращается и метка, что была у этого числа (иначе заглушка 1 после ↶
 * стояла без «не задано»). Метки исчезнувших шагов — убираются.
 */
export function restoreMarks(restored: SandboxNet, snapshot: SandboxNet['params'], cur: SandboxNet): SandboxNet {
  const params: Record<string, ParamMark> = { ...(cur.params ?? {}) };
  const paths = [
    'source.lambda', 'source.cv',
    ...restored.stations.flatMap((s) => STATION_FIELDS.map((f) => `${s.id}.${f}`)),
    // Б2: доли переходов — откат доли возвращает и её метку
    ...restored.stations.flatMap((s) => [...new Set(s.out.map((e) => e.to))].map((to) => edgePath(s.id, to))),
    // пункт 1: сдвиг клиента — откат числа возвращает и его метку
    ...(['lateShift', 'lateScale'] as const).flatMap((f) => [latePath(f), ...(restored.source.classes ?? []).map((c) => latePath(f, c.id))]),
    // Б2/Б3: классы и единица — откат числа возвращает и его метку. Ставки — нет: ставка вне истории
    // (`keepDescriptions` держит текущую), и откат метки без числа терял бы источник (ревью 532ba06, M4)
    ...(restored.source.classes ?? []).flatMap((c) => [`class.${c.id}.serviceMean`, `class.${c.id}.share`, `class.${c.id}.lambda`]),
    UNIT,
    // Б-17/Б-95/Б-141: дороги, агент шага и его подзадачи, агент пула и скорости в пуле — откат числа возвращает и метку
    ...(restored.transits ?? []).flatMap((t) => [`${t.id}.meanTime`, `${t.id}.cv`]),
    ...restored.stations.flatMap((s) => [
      ...(['speed', 'reworkShare', 'escalateShare', 'costPerCall'] as const).map((f) => `${s.id}.agent.${f}`),
      ...(s.subtasks ?? []).map((u) => `${s.id}.sub.${u.id}.fit`),
    ]),
    ...(restored.resources ?? []).flatMap((r) => [
      ...(['reworkShare', 'escalateShare', 'costPerCall'] as const).map((f) => `person.${r.id}.agent.${f}`),
      ...Object.keys(r.skills).map((s) => `person.${r.id}.skill.${s}`),
    ]),
  ];
  for (const p of paths) {
    const before = paramValue(restored, p);
    const now = paramValue(cur, p);
    if (before === now) continue;
    const m = snapshot?.[p];
    if (m === undefined) delete params[p]; else params[p] = { ...m };
  }
  const { params: _old, ...rest } = restored;
  return pruneMarks(Object.keys(params).length > 0 ? { ...rest, params } : rest);
}

const AGENT_WORD: Record<'speed' | 'reworkShare' | 'escalateShare' | 'costPerCall', string> = {
  speed: 'скорость агента', reworkShare: 'доля переделки агента', escalateShare: 'доля эскалации агента', costPerCall: 'цена вызова агента',
};
const FIELD_WORD: Record<string, string> = {
  serviceMean: 'время', serviceCv: 'разброс', servers: 'люди', lambda: 'поток', cv: 'разброс прихода',
  lateShift: 'сдвиг клиента', lateScale: 'растяжка опоздания',
  rate: 'ставка', share: 'вес типа', unitsPerWeek: 'единица времени', presence: 'присутствие в смене',
};

/** Живые метки сети (мёртвые — ребра нет, класса нет — не числа модели). */
export function liveMarks(net: SandboxNet): string[] {
  const ids = new Set(net.stations.map((s) => s.id));
  return Object.keys(net.params ?? {}).filter((p) => markLive(net, ids, p));
}

/** Метки словами по хозяину: «Выдача (время, люди); вход (поток)». */
/** А7: чьё число и какое — словами: { owner: «Выдача» | «вход» | «класс «vip»», word: «время» | «доля → Приёмка» }. */
export function markOwnerWord(net: SandboxNet, p: string): { owner: string; word: string } {
  const name = (id: string): string => (id === 'SINK' ? 'выход' : net.stations.find((s) => s.id === id)?.label?.trim() || id);
  const x = extraParamOf(p);
  if (x !== null) {
    const person = (id: string): string => net.resources?.find((r) => r.id === id)?.label?.trim() || id;
    switch (x.kind) {
      case 'stAgent': return { owner: name(x.id), word: AGENT_WORD[x.field] };
      case 'subFit': return { owner: name(x.id), word: `агент справляется с подзадачей «${net.stations.find((s) => s.id === x.id)?.subtasks?.find((u) => u.id === x.sub)?.label?.trim() || x.sub}»` };
      case 'poolAgent': return { owner: `агент «${person(x.id)}»`, word: AGENT_WORD[x.field] };
      case 'skill': {
        const agent = net.resources?.find((r) => r.id === x.id)?.executorType === 'agent';
        return { owner: `${agent ? 'агент' : 'человек'} «${person(x.id)}»`, word: `скорость на «${name(x.st)}»` };
      }
      case 'transit': return { owner: `дорога «${net.transits?.find((t) => t.id === x.id)?.label?.trim() || x.id}»`, word: x.field === 'meanTime' ? 'время в пути' : 'разброс' };
      case 'classFlow': return { owner: `класс «${x.id}»`, word: 'поток (профиль по часам)' };
      case 'assetCap': return { owner: `ресурс-место «${x.id}»`, word: 'мест (ёмкость)' };
      case 'transitCap': return { owner: `дорога «${net.transits?.find((t) => t.id === x.id)?.label?.trim() || x.id}»`, word: 'вместимость' };
      case 'patience': return { owner: x.id === 'source' ? 'вход' : name(x.id), word: 'терпение (среднее)' };
      // U3-П1
      case 'price': return { owner: 'цены', word: PRICE_WORD[x.key] };
      case 'waitPrice': return { owner: 'цены', word: x.cls === '*' ? 'час ожидания' : `час ожидания «${x.cls}»` };
      case 'leverCost': return { owner: `рычаг «${net.levers?.find((l) => l.id === x.id)?.label?.trim() || x.id}»`, word: 'цена в неделю' };
    }
  }
  const e = edgePathOf(p);
  const dot = p.lastIndexOf('.');
  const id = e !== null ? e.from : p.slice(0, dot);
  const late = lateParamOf(p);
  const mp = modelParamOf(p);
  if (mp !== null) {
    const word = FIELD_WORD[p.slice(dot + 1)] ?? p.slice(dot + 1);
    if (mp.kind === 'person') return { owner: `человек «${net.resources?.find((r) => r.id === mp.id)?.label?.trim() || mp.id}»`, word };
    if (mp.kind === 'class') return { owner: `класс «${mp.id}»`, word: mp.field === 'serviceMean' ? 'время' : word };
    return { owner: 'модель', word };
  }
  const owner = late?.cls !== undefined ? `класс «${late.cls}»` : p.startsWith('source.') ? 'вход' : name(id);
  const word = e !== null ? `доля → ${name(e.to)}` : FIELD_WORD[p.slice(dot + 1)] ?? p.slice(dot + 1);
  return { owner, word };
}

function groupMarks(net: SandboxNet, paths: readonly string[]): string[] {
  const by = new Map<string, string[]>();
  for (const p of paths) {
    const { owner, word } = markOwnerWord(net, p);
    by.set(owner, [...(by.get(owner) ?? []), word]);
  }
  return [...by].map(([o, f]) => `${o} (${f.join(', ')})`);
}

const listWords = (xs: string[]): string => (xs.length > 6 ? `${xs.slice(0, 6).join('; ')} и ещё ${xs.length - 6}` : xs.join('; '));

/** Б4: галочка «решено» — ставит или снимает только `decided`; прочее в метке (вилка, источники, число замера) цело. */
export function withDecided(mark: ParamMark, on: boolean): ParamMark {
  const { decided: _d, ...rest } = mark;
  return on ? { ...rest, decided: true } : rest;
}

export const CONFIDENCE_LABEL: Record<Confidence, string> = { draft: 'черновик', confirmed: 'подтверждено', decided: 'решено' };

export interface ConfidenceCounts { confirmed: number; decided: number; draft: number }

/**
 * Б4: уверенность помеченных чисел узла (для строки на узле) — как её видит `originOf`: «решено» ставит человек,
 * «подтверждено» — журнал или два источника разного вида от разных ролей, остальное (и «не задано») — черновик.
 * Непомеченные числа сюда не входят, как и в счётчики «условно»/«не задано».
 */
export function confidenceCounts(net: SandboxNet, nodeId: string): ConfidenceCounts {
  const out: ConfidenceCounts = { confirmed: 0, decided: 0, draft: 0 };
  for (const p of liveMarks(net)) {
    if (!p.startsWith(`${nodeId}.`) || lateParamOf(p)?.cls !== undefined) continue;
    out[originOf(net, p).confidence]++;
  }
  return out;
}

/**
 * Б4: строка для карточки решения и отчёта — уверенность каждого помеченного числа модели. null — меток нет.
 * Черновик назван первым: на нём вывод держится слабее всего.
 */
export function confidenceNote(net: SandboxNet): string | null {
  const live = liveMarks(net);
  if (live.length === 0) return null;
  const parts: string[] = [];
  for (const c of ['draft', 'confirmed', 'decided'] as const) {
    const xs = groupMarks(net, live.filter((p) => originOf(net, p).confidence === c));
    if (xs.length > 0) parts.push(`${CONFIDENCE_LABEL[c]} — ${listWords(xs)}`);
  }
  return `Уверенность чисел: ${parts.join(' · ')}. Черновик — один источник или ни одного; подтверждено — журнал или два разных вида от разных ролей; решено — принято человеком.`;
}

/**
 * Честность 07.11: «условно» и «не задано» доходят до отчёта. Строка для карточки решения — какие числа модели
 * держатся не на замере. null — таких меток нет (непомеченные числа сюда не входят: о них молчит и холст).
 */
export function marksNote(net: SandboxNet): string | null {
  const live = liveMarks(net);
  // Б1 шаг 2: метка — как её видит `originOf` (поправленный «замер» попадает в «условно»)
  const group = (tag: ParamTag): string[] => groupMarks(net, live.filter((p) => tagOf(net, p) === tag));
  const parts: string[] = [];
  const gap = group('gap');
  const assumed = group('assumed');
  const interview = group('interview');
  if (gap.length > 0) parts.push(`не задано (стоит заглушка) — ${listWords(gap)}`);
  if (assumed.length > 0) parts.push(`условно — ${listWords(assumed)}`);
  if (interview.length > 0) parts.push(`из интервью — ${listWords(interview)}`);
  if (parts.length === 0) return null;
  return `Не на замере: ${parts.join(' · ')}. Вывод держится на этих числах — проверь их; задай вилку «мин–макс», и «Что сильнее всего влияет» покажет, насколько вывод от них зависит.`;
}

/**
 * То же ли число, к которому относится метка. Как `sameNumber` в uncertainty.ts (1e-3 отн.), но ревью a5061b5:
 * люди — целые, сравниваются точно (1000 → 1001 — уже не то число); ноль равен только нулю (cv 0 → 5e-7 — правка).
 */
export function sameMarkedNumber(path: string, a: number, b: number): boolean {
  if (/\.servers$/.test(path) && !isShare(path)) return a === b;
  // пункт 1: сдвиг клиента — часы любого знака; около нуля относительный допуск бессмыслен — абсолютный 1e-3 ч (3.6 с)
  if (lateParamOf(path)?.field === 'lateShift' && Math.abs(a - b) <= 1e-3) return true;
  // Б2: доля — абсолютный допуск суммы долей валидатора (1e-6): шум перенормировки — не правка; дальше — общее правило
  if (isShare(path) && Math.abs(a - b) <= 1e-6) return true;
  const d = Math.max(Math.abs(a), Math.abs(b));
  return d < 1e-12 || Math.abs(a - b) / d <= 1e-3;
}

/** Метка записана при другом числе (его поправили после замера) — журнал/замер о новом числе не говорит. */
export function markStale(net: SandboxNet, path: string, mark: ParamMark | undefined = net.params?.[path]): boolean {
  if (mark?.at === undefined) return false;
  const v = markedNumber(net, path);
  return v === undefined || !sameMarkedNumber(path, v, mark.at);
}

/**
 * «Замер» и всё, у чего есть источник, относится к конкретному числу — его надо помнить (`at`). Ревью 0a9bb7b:
 * раньше — только журнал; «интервью · мастер» + «документ · регламент» оставались «подтверждено» и после правки
 * числа с 5 на 500.
 */
function pinned(m: ParamMark): boolean {
  // ревью 90383e1 (HIGH-1): «решено» — о конкретном числе; без `at` правка 5→500 его не снимала
  return m.tag === 'measured' || m.decided === true || (m.sources ?? []).length > 0;
}

/**
 * Метки «замер» и с источником «журнал» запоминают число, к которому относятся (`at`) — для сверки после правки.
 * Уже записанное `at` не трогается: перештамповка «узаконила» бы правку. `stamped` — какие пути получили `at`.
 */
export function stampLogMarks(net: SandboxNet, stamped?: string[]): SandboxNet {
  if (net.params === undefined) return net;
  let changed = false;
  const params: Record<string, ParamMark> = {};
  for (const [p, m] of Object.entries(net.params)) {
    const v = markedNumber(net, p);
    if (m.at === undefined && v !== undefined && pinned(m)) { params[p] = { ...m, at: v }; changed = true; stamped?.push(p); }
    else params[p] = m;
  }
  return changed ? { ...net, params } : net;
}

/**
 * Ревью a5061b5: человек выбрал метку в редакторе. Это его утверждение о ТЕКУЩЕМ числе: старое `at` снимается,
 * а если число правили после журнала — уходят и источники «журнал», их текст и «решено» (к новому числу они не
 * относятся). «Замер» затем привязывается к текущему числу.
 */
export function retagMark(net: SandboxNet, path: string, tag: ParamTag | undefined): SandboxNet {
  if (tag === undefined) return setMark(net, path, undefined);
  const m = net.params?.[path];
  const stale = markStale(net, path, m);
  const { at: _at, decided, sources, source, ...rest } = m ?? {};
  // ревью 0a9bb7b: все источники поправленного числа — о прежнем числе (не только журнал)
  const kept = stale ? [] : (sources ?? []);
  const hadLog = (sources ?? []).some((s) => s.kind === 'log');
  const next: ParamMark = {
    ...rest,
    tag,
    ...(source !== undefined && !(stale && hadLog) ? { source } : {}),
    ...(kept.length > 0 ? { sources: kept } : {}),
    ...(decided === true && !stale ? { decided: true as const } : {}),
  };
  // «замер» привязывается к текущему числу в `setMark` (старое `at` снято выше — иначе прилипло бы прежнее число)
  return setMark(net, path, next);
}

/** Пометить числа «не задано» — только те, у которых метки ещё нет (чужую метку не затираем). */
export function markGaps(net: SandboxNet, paths: readonly string[]): SandboxNet {
  let out = net;
  for (const p of paths) if (out.params?.[p] === undefined) out = setMark(out, p, { tag: 'gap' });
  return out;
}

/**
 * Владелец вписал своё число — «не задано» снимается. Вилку и источник, если их уже дали, не теряем: число
 * без названного источника при известной вилке — «условно».
 */
export function dropGaps(net: SandboxNet, paths: readonly string[]): SandboxNet {
  let out = net;
  for (const p of paths) {
    const m = out.params?.[p];
    if (m?.tag !== 'gap') continue;
    // ревью 4ab9b64: источник у «не задано» — причина заглушки («журнал: нет…»), к числу владельца он не относится
    // ревью b873162: «решено» и источники заглушки к числу владельца тоже не относятся (он число вписал, а не решил)
    const { source: _why, decided: _d, sources: _s, at: _at, ...range } = m;
    out = setMark(out, p, m.lo !== undefined || m.hi !== undefined ? { ...range, tag: 'assumed' } : undefined);
  }
  return out;
}

/**
 * Аудит 41217ee: почему вилку метки перебрать нельзя (null — можно или вилки нет). Один источник правды для
 * перебора (`sweepPlan`), торнадо (`paramRanges`), калибровки и предупреждения при импорте (`edgeMarkProblems`):
 *   • cv источника при профиле λ(t) — движок его не читает (NSPP задаёт разброс сам);
 *   • доля, которую путь не называет (ребра нет / в ту цель их два);
 *   • доля, которую не сдвинуть к краю вилки (доли по классам, окна; единственный выход / соседи нулевые).
 */
/** Ревью слияния U1 (M1): у шага с формой «по квантилям журнала» разброс задают точки — serviceCv в симуляции не действует. */
export const QUANTILES_CV_DEAD = 'форма «по квантилям журнала»: разброс задают точки (serviceQuantiles), serviceCv в симуляции не действует';

/**
 * Ревью слияния U1 (M1), как Б-681 у приборов: `<шаг>.serviceCv` у шага с `shape: 'quantiles'` — мёртвое число.
 * Двигать его (торнадо, перебор, калибровка, рычаг) значит «проверить» то, что на итог не действует. Причина или null.
 */
export function deadCvProblem(net: SandboxNet, path: string): string | null {
  const m = /^(.+)\.serviceCv$/.exec(path);
  if (m === null) return null;
  const st = net.stations.find((s) => s.id === m[1]);
  return st !== undefined && st.shape === 'quantiles' ? `«${path}» не действует: у шага «${st.id}» ${QUANTILES_CV_DEAD}` : null;
}

export function rangeProblem(net: SandboxNet, path: string, mark: ParamMark): string | null {
  if (mark.lo === undefined || mark.hi === undefined) return null;
  if (path === 'source.cv' && net.source.profile !== undefined) {
    return 'source.cv: при профиле λ(t) разброс прихода cv не действует (поток рождает профиль) — вилка не перебирается';
  }
  const deadCv = deadCvProblem(net, path);
  if (deadCv !== null) return `${deadCv} — вилка не перебирается`;
  // пункт 1: сдвиг клиента — приход по записи есть, и вид сдвига позволяет края вилки (exponential/lognormal — только 0)
  const late = lateParamOf(path);
  if (late !== null) {
    const a = apptAt(net, late);
    if (a === undefined) return `${path}: ${apptOwnerWord(late)} нет прихода по записи (appointment) — вилка не перебирается`;
    const k = a.lateness.kind;
    if (late.field === 'lateShift' && (k === 'exponential' || k === 'lognormal') && (mark.lo !== 0 || mark.hi !== 0)) {
      return `${path}: сдвиг ${k} (носитель ≥ 0) не сдвинуть — задайте lateness как empirical (точки квантилей) или deterministic; вилка не перебирается`;
    }
    return null;
  }
  if (!isShare(path)) return null;
  // ребра нет / их два в ту цель — `withParam` называет это сам («доля S1.to.S2: из S1 в S2 ведут 2 ребра…»)
  try { withParam(net, path, mark.lo); withParam(net, path, mark.hi); } catch (x) { return x instanceof Error ? x.message : String(x); }
  return null;
}

/**
 * Аудит 41217ee (MED-4): метки долей, с которыми что-то не так, — для предупреждения при импорте. Путь не называет
 * ребро (его нет / в ту цель их два: такую метку `pruneMarks` снимет), или вилку не перебрать. Чистая функция.
 */
export function edgeMarkProblems(net: SandboxNet): Array<{ path: string; why: string }> {
  const out: Array<{ path: string; why: string }> = [];
  for (const [path, mark] of Object.entries(net.params ?? {})) {
    if (!isShare(path)) continue;
    const e = edgeOf(net, path);
    if ('why' in e) { out.push({ path, why: e.why }); continue; }
    const why = rangeProblem(net, path, mark);
    if (why !== null) out.push({ path, why });
  }
  return out;
}

/**
 * План перебора: каждый параметр с вилкой — две сети (мин, макс) при прочих базовых. Доля — с перенормировкой
 * остальных выходов шага (`withParam`); долю, которую так сдвинуть нельзя, план не берёт и называет в `refused`.
 */
export function sweepPlan(net: SandboxNet, refused?: string[]): Array<{ path: string; mark: ParamMark; base: number; lo: { value: number; net: SandboxNet }; hi: { value: number; net: SandboxNet } }> {
  const out = [];
  for (const [path, mark] of Object.entries(net.params ?? {})) {
    if (mark.lo === undefined || mark.hi === undefined) continue;
    // аудит 41217ee (MED-4, ДОП а): неоднозначная доля, cv источника при профиле — отказ с причиной, не молчание
    const why = rangeProblem(net, path, mark);
    if (why !== null) { refused?.push(why); continue; }
    // U3-П1: цены и цена рычага движок не читает (прибыль сценариев — по одной спеке цен базы): край по ним в прогоне —
    // пустой пересчёт; их вилки считает `logic/money-trust.ts` по тем же повторам
    const xk = extraParamOf(path)?.kind;
    if (xk === 'price' || xk === 'waitPrice' || xk === 'leverCost') { refused?.push(`${path}: цена — прогон её не читает; вилка цены входит в интервал денег (по тем же повторам), не в перебор краёв`); continue; }
    const base = paramValue(net, path);
    if (base === undefined) continue;
    let lo: SandboxNet; let hi: SandboxNet;
    try { lo = withParam(net, path, mark.lo); hi = withParam(net, path, mark.hi); } catch (e) {
      refused?.push(e instanceof Error ? e.message : String(e));
      continue;
    }
    out.push({ path, mark, base, lo: { value: mark.lo, net: lo }, hi: { value: mark.hi, net: hi } });
  }
  return out;
}
