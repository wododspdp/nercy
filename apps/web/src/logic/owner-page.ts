/**
 * U2-П6 — ОДНА СТРАНИЦА ДЛЯ СОБСТВЕННИКА бизнеса-клиента (`ops report --onepager`).
 *
 * Не путать с панельным отчётом Е5 (`onepager.ts`): тот для аналитика (сид, контуры, коды, «Откуда числа»). Здесь —
 * язык собственника, инструмент — чёрный ящик: ни формул, ни имён распределений, ни параметров, ни сидов, ни
 * внутренних кодов и названий методик. Четыре вопроса:
 *   1. Что болит — где теряются клиенты, деньги, время (числа прогона, у каждого — пределы по повторам);
 *   2. Что предлагается — варианты с честным вердиктом «различимо / существенно», пределы разницы, деньги;
 *   3. На чём держится — какие числа допущения и что замерить первым (порядок `measureFirst`: сперва числа,
 *      переворачивающие вывод, — ценность информации; дальше по размаху торнадо × вес источника);
 *   4. Что проверим — прогноз на окно (на неделю), который сверяется с журналом следующего периода.
 *
 * Числа ТОЛЬКО из прогона/сравнения (LLM не считает). Интервал — 95 % t-ДИ по повторам; где его нет — сказано.
 * Люди → роли (`roleAliases`): «Менеджер 1», «Старший смены», «ИИ-помощник», «Подрядчик», иначе «Сотрудник N».
 * Перед выдачей каждая строка проходит фильтр утечек (`ownerLeaks`): строка с внутренним идентификатором, именем
 * из модели или термином стоп-листа СНИМАЕТСЯ со страницы (и называется аналитику в конверте), а не печатается.
 */
import { confidenceIntervalT } from '@ops/analytic';
import type { RunResult } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import { approvalOwner } from './approval.js';
import { meetingOwner } from './meeting.js';
import { lostCount, lossMoneyOfRun, lossPricesOf, type EconomicsLossPriceSpec } from './losses.js';
import { extraParamOf, edgePathOf, PRICE_WORD } from './param-marks.js';
import type { Robustness } from './robustness.js';
import type { VoiReport } from './voi.js';
import type { SingleAssumption } from './single-assumption.js'; // U3-П1
import { namesMatcher, replaceNames, type NameEntry } from './owner-names.js';
import type { MarkSource } from '../contract/migrate.js';
import type { CompareMetricId, MaterialVerdict } from './scenarios.js';
import { HEADLINE_WAIT_MIN_OBS } from './precision.js';

/* ── оценка с пределами ───────────────────────────────────────────────── */

/** Среднее и 95 % пределы по повторам; `lo`/`hi` NaN — пределов нет (меньше двух повторов). */
export interface Est { mean: number; lo: number; hi: number }

export function estOf(xs: readonly number[]): Est | null {
  const v = xs.filter((x) => Number.isFinite(x));
  if (v.length === 0) return null;
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  if (v.length < 2) return { mean, lo: NaN, hi: NaN };
  const ci = confidenceIntervalT(v);
  return { mean, lo: ci.lo, hi: ci.hi };
}

/* ── роли вместо имён ─────────────────────────────────────────────────── */

const trim = (s: string | undefined): string => (s ?? '').trim();

/**
 * Псевдоним каждого человека пула — его РОЛЬ: ИИ-агент → «ИИ-помощник», внешний исполнитель → «Подрядчик», человек
 * с отделом → «сотрудник «Отдел»» (если в названии отдела нет ничьего имени), иначе «Сотрудник N». Несколько людей
 * одного отдела нумеруются («сотрудник 1 («Цех»)», «сотрудник 2 («Цех»)»), ИИ-помощники и подрядчики — тоже. Порядок — как в пуле.
 */
export function roleAliases(net: SandboxNet): Map<string, string> {
  const people = net.resources ?? [];
  const nm = personMatcher(net);
  const dept = new Map((net.departments ?? []).map((d) => [d.id, trim(d.title)] as const));
  const base = people.map((p): string => {
    if (p.executorType === 'agent' || p.agent !== undefined) return 'ИИ-помощник';
    if (p.external !== undefined) return 'Подрядчик';
    const t = p.department !== undefined ? dept.get(p.department) ?? '' : '';
    if (t !== '' && !nm.has(t)) return t;
    return 'Сотрудник';
  });
  const count = new Map<string, number>();
  for (const b of base) count.set(b, (count.get(b) ?? 0) + 1);
  const seen = new Map<string, number>();
  const out = new Map<string, string>();
  people.forEach((p, i) => {
    const b = base[i]!;
    const k = (seen.get(b) ?? 0) + 1;
    seen.set(b, k);
    // отдел — не всегда роль («Цех»): с отделом — «сотрудник 2 («Цех»)», одиночка отдела — «сотрудник «Цех»»
    const isDept = b !== 'Сотрудник' && b !== 'ИИ-помощник' && b !== 'Подрядчик';
    const many = count.get(b)! > 1;
    out.set(p.id, isDept ? (many ? `сотрудник ${k} («${b}»)` : `сотрудник «${b}»`) : many || b === 'Сотрудник' ? `${b} ${k}` : b);
  });
  return out;
}

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w: string, flags = 'gu'): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_])${esc(w)}(?![\\p{L}\\p{N}_])`, flags);

/** Подписи шагов (то, что собственник видит как названия) — имена людей, совпавшие с ними, не трогаем. */
const stepLabels = (net: SandboxNet): Set<string> => new Set(net.stations.map((s) => trim(s.label)).filter((l) => l !== ''));

/**
 * Текст → без имён: подпись и id каждого человека — его роль. Длинные подписи раньше коротких («Анна Петрова» до
 * «Анна»), целым словом. Подпись, совпавшая с названием шага, не трогается (это название, а не человек).
 */
/** Слова бизнеса, которые сами по себе не имя: юридические формы контрагентов. */
const LEGAL_FORMS = ['ООО', 'ИП', 'АО', 'ЗАО', 'ОАО', 'ПАО', 'НКО', 'LLC', 'Ltd', 'Inc', 'GmbH'];

/** Люди пула → матчер имён (подпись + контрагент подрядчика); человек, чья подпись = название шага, — не имя. */
export function personEntries(net: SandboxNet): NameEntry[] {
  const steps = stepLabels(net);
  return (net.resources ?? []).flatMap((p): NameEntry[] => {
    const l = trim(p.label);
    const party = trim(p.external?.party);
    const label = l.length >= 2 && !steps.has(l) ? l : '';
    if (label === '' && party.length < 2) return [];
    return [{ key: p.id, label: label !== '' ? label : party, ...(label !== '' && party.length >= 2 ? { extra: [party] } : {}) }];
  });
}
const commonOf = (net: SandboxNet): string[] => [...stepLabels(net), ...LEGAL_FORMS];
export function personMatcher(net: SandboxNet): ReturnType<typeof namesMatcher> {
  return namesMatcher(personEntries(net), commonOf(net));
}

/**
 * Текст → без имён: имя человека — по словам подписи (падежи, фамилия отдельно, инициалы, латиница, внутри названия;
 * `owner-names.ts`) и контрагент подрядчика → роль; id человека — целым словом. Подпись, совпавшая с названием шага,
 * не трогается (это название, а не человек).
 */
export function roleAnonymizer(net: SandboxNet): (t: string) => string {
  const alias = roleAliases(net);
  const steps = stepLabels(net);
  const nm = personMatcher(net);
  const ids: Array<[RegExp, string, number]> = [];
  for (const p of net.resources ?? []) if (p.id.length >= 2 && !steps.has(p.id)) ids.push([wordRe(p.id), alias.get(p.id)!, p.id.length]);
  ids.sort((a, b) => b[2] - a[2]);
  // ревью п.8: id, совпавший с обычным словом («мастер»), не заменяется внутри подписей бизнеса (шаги, отделы)
  const caps = [...steps, ...(net.departments ?? []).map((d) => trim(d.title))].filter((c) => c.length >= 2);
  const byIds = (s: string): string => ids.reduce((acc, [re, to]) => acc.replace(re, to), s);
  const outsideCaps = (s: string): string => {
    for (const c of caps) { const i = s.indexOf(c); if (i >= 0) return outsideCaps(s.slice(0, i)) + c + outsideCaps(s.slice(i + c.length)); }
    return byIds(s);
  };
  return (t: string): string => outsideCaps(replaceNames(t, nm.spans(t), (k) => alias.get(k)!));
}

/** Часы рычага словами: суточные отрезки «12–21»; часы недели (без `daily`, > 24) — null (словами не свести). */
function leverHours(hours: ReadonlyArray<readonly [number, number]> | undefined, daily: boolean | undefined): string | null | undefined {
  if (hours === undefined || hours.length === 0) return undefined;
  if (daily !== true && hours.some(([a, b]) => a < 0 || b > 24)) return null;
  return hours.map(([a, b]) => `${num(a)}–${num(b)}`).join(', ');
}

/**
 * U2-П6 (доделка): название варианта-рычага, когда в его подписи — человек («Механик 3 работает 12–21» → после
 * обезличивания «сотрудник 4 («Цех») работает 12–21», нечитаемо). Тогда название строится по ДЕЙСТВИЮ рычага:
 * смена → «Цех: смена 12–21», дежурство → «Цех: на вызове 12–21», найм → «Цех: ещё сотрудник 9–18»; группа — отдел
 * человека (если в названии отдела нет имён), иначе его роль. null — подпись без людей (оставить как есть) или действие
 * рычага словами не сводится (тогда — обезличенная подпись).
 */
export function leverOwnerName(lever: { label?: string; ops?: ReadonlyArray<unknown> }, net: SandboxNet): string | null {
  const label = trim(lever.label);
  if (label !== '' && roleAnonymizer(net)(label) === label) return null;
  const people = net.resources ?? [];
  const nm = personMatcher(net);
  const alias = roleAliases(net);
  const group = (id: string): string | null => {
    const p = people.find((x) => x.id === id);
    if (p === undefined) return null;
    const t = trim((net.departments ?? []).find((d) => d.id === p.department)?.title);
    if (t !== '' && !nm.has(t)) return t;
    const a = alias.get(id)!;
    return a.charAt(0).toUpperCase() + a.slice(1);
  };
  const parts: string[] = [];
  for (const op of lever.ops ?? []) {
    const o = op as { resource?: string; hours?: Array<[number, number]>; daily?: boolean; mode?: string; hire?: { like: string; hours?: Array<[number, number]>; daily?: boolean } };
    let part: string | null = null;
    if (o.hire !== undefined) {
      const g = group(o.hire.like); const h = leverHours(o.hire.hours, o.hire.daily);
      if (g !== null && h !== null) part = `${g}: ещё сотрудник${h !== undefined ? ` ${h}` : ''}`;
    } else if (o.resource !== undefined) {
      const g = group(o.resource); const h = leverHours(o.hours, o.daily);
      if (g !== null && typeof h === 'string') part = `${g}: ${o.mode === 'onCall' ? 'на вызове' : 'смена'} ${h}`;
    }
    if (part === null) return null;
    if (!parts.includes(part)) parts.push(part);
  }
  return parts.length > 0 ? parts.join('; ') : null;
}

/* ── фильтр утечек ────────────────────────────────────────────────────── */

export interface Leak { kind: 'term' | 'id' | 'name'; what: string; match: string }

/**
 * Стоп-лист «внутренней кухни»: методика, распределения, параметры прогона, статистика, коды, пути чисел.
 * Регистр не важен (кроме кодов); порядок — для сообщения.
 */
export const OWNER_STOP: ReadonlyArray<readonly [string, RegExp]> = [
  ['сид', /(?<![\p{L}])(сид(а|е|у|ом|ы|ов)?|seed)(?![\p{L}])/iu],
  ['повторы прогона', /(?<![\p{L}])(реплик\p{L}*|replicat\p{L}*|повтор\p{L}*|прогон\p{L}*)/iu],
  ['окно прогона', /(?<![\p{L}])(прогрев\p{L}*|разгон\p{L}*|горизонт\p{L}*|warmup|horizon)/iu],
  ['методика', /(?<![\p{L}])(торнадо|tornado|VOI|EVPP?I|ценност\p{L}* информац|имитац|симуляц|монте.?карло|monte.?carlo|дискретно.?событ|теори\p{L}* очеред|литтл|кингман|kingman|M\/M)/iu],
  // «распределение» само по себе — слово бизнеса («Распределение заказов»): ловим имена распределений
  ['распределение', /(?<![\p{L}\p{N}])(логнорм|lognorm|гамма[- ]распред|gamma|вейбулл|weibull|эрланг|erlang|экспонен|пуассон|poisson|нормальн\p{L}* распределени|квантил|перцентил|p(50|90|95|99)(?![\p{L}\p{N}]))/iu],
  ['статистика', /(?<![\p{L}])(ДИ|t-ДИ|SE|CV)(?![\p{L}])|(?<![\p{L}])(доверительн|уилсон|wilson|бонферрони|стандартн\p{L}* отклон|дисперси|коэффициент\p{L}* вариаци)/iu],
  ['формула', /[λρμσΣ∫√∑]|(?<![<>!=])=(?!=)/u],
  ['модель', /(?<![\p{L}])(модел[ьияюе]\p{L}*|движ(ок|ка|ке|ком)(?!\p{L})|линтер\p{L}*|ед\. времени|единиц\p{L}* времени|nethash|хэш\p{L}*|sha-?\d+)/iu],
  ['код', /(?<![\p{L}\p{N}])(L\d{3}|E_[A-Z_]+|Б-\d+|W\d|U\d|П\d+)(?![\p{L}\p{N}])/u],
  ['путь числа', /(?<![\p{L}\p{N}_])[A-Za-z_][\w-]*\.[A-Za-z_][\w-]*/u],
  ['файл', /[\p{L}\p{N}_-]+\.(json|jsonl|csv|md|html)(?![\p{L}\p{N}])/iu],
  ['идентификатор', /(?<![\p{L}\p{N}_])[a-z]+[A-Z][A-Za-z]*(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])[A-Za-z]+_[A-Za-z0-9_]+(?![\p{L}\p{N}_])/u],
];

export interface LeakCtx {
  /** имена людей и внешних исполнителей из модели */
  names: string[];
  /** внутренние id (шагов, людей, правил, узлов, отделов, рычагов, типов, ресурсов) */
  ids: string[];
  /** U2-П6 (ревью п.3): подписи бизнеса (шаги, отделы, процесс, рычаги, варианты; и их обезличенный вид) — стоп-лист их не трогает */
  shown?: string[];
  /** слова бизнеса, которые в подписях людей сами по себе не имя (названия шагов, юр. формы) */
  common?: string[];
}

/** Что считать утечкой для этих сетей (база + варианты). */
export function leakContext(nets: readonly SandboxNet[], extraShown: readonly string[] = []): LeakCtx {
  const shown = new Set<string>();
  const names = new Set<string>();
  const ids = new Set<string>();
  const bizz = new Set<string>();
  const common = new Set<string>(LEGAL_FORMS);
  for (const n of nets) {
    const A = roleAnonymizer(n);
    const add = (x: string | undefined): void => { const t = trim(x); if (t !== '') { bizz.add(t); bizz.add(A(t)); } };
    for (const s of n.stations) { if (trim(s.label) !== '') shown.add(trim(s.label)); add(s.label); if (trim(s.label) !== '') common.add(trim(s.label)); }
    for (const d of n.departments ?? []) { if (trim(d.title) !== '') shown.add(trim(d.title)); add(d.title); }
    for (const l of n.levers ?? []) add(l.label);
    for (const c of n.source.classes ?? []) add((c as { label?: string }).label);
    for (const x of extraShown) add(x);
  }
  const shownText = [...shown].join('\n');
  for (const n of nets) {
    const steps = stepLabels(n);
    for (const p of n.resources ?? []) {
      const l = trim(p.label);
      if (l.length >= 2 && !steps.has(l)) names.add(l);
      const party = trim(p.external?.party);
      if (party.length >= 2) names.add(party);
    }
    const idList: Array<{ id: string }> = [
      ...n.stations, ...(n.resources ?? []), ...(n.rules ?? []), ...(n.forks ?? []), ...(n.joins ?? []), ...(n.transits ?? []),
      ...(n.departments ?? []), ...(n.levers ?? []), ...(n.source.classes ?? []), ...((n.assets ?? []) as Array<{ id: string }>),
    ];
    for (const { id } of idList) {
      const x = trim(id);
      // число и одна буква кириллицей — не идентификатор; id, видимый в названии шага или отдела, — уже название
      if (x === '' || /^\d+$/.test(x) || /^[\p{Script=Cyrillic}]$/u.test(x)) continue;
      if (wordRe(x, 'u').test(shownText)) continue;
      ids.add(x);
    }
  }
  return { names: [...names], ids: [...ids], shown: [...bizz].sort((a, b) => b.length - a.length), common: [...common] };
}

/** Все утечки строки: термины стоп-листа, внутренние id (целым словом), имена людей из модели. */
/** Текст без подписей бизнеса (они — названия заказчика, стоп-листу не подлежат); длина и позиции сохранены. */
export function maskShown(text: string, shown: readonly string[] = []): string {
  let t = text;
  for (const x of shown) if (x.length >= 2) t = t.split(x).join(' '.repeat(x.length));
  return t;
}

const matcherCache = new WeakMap<LeakCtx, ReturnType<typeof namesMatcher>>();

/** Все утечки строки: термины стоп-листа и внутренние id (вне подписей бизнеса), имена людей (везде, по словам). */
export function ownerLeaks(text: string, ctx: LeakCtx): Leak[] {
  const out: Leak[] = [];
  const masked = maskShown(text, ctx.shown);
  for (const [what, re] of OWNER_STOP) {
    const m = re.exec(masked);
    if (m !== null) out.push({ kind: 'term', what, match: m[0] });
  }
  for (const id of ctx.ids) {
    const m = wordRe(id, 'u').exec(masked);
    if (m !== null) out.push({ kind: 'id', what: 'внутренний идентификатор', match: m[0] });
  }
  let nm = matcherCache.get(ctx);
  if (nm === undefined) { nm = namesMatcher(ctx.names.map((n) => ({ key: n, label: n })), ctx.common ?? []); matcherCache.set(ctx, nm); }
  for (const sp of nm.spans(text)) out.push({ kind: 'name', what: 'имя человека', match: text.slice(sp.start, sp.end) });
  return out;
}

/* ── слова собственника ───────────────────────────────────────────────── */

const ru = (x: number, digits: number): string => x.toLocaleString('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
/** число без хвостов: ≥ 10 — целое, ≥ 1 — десятые, меньше — сотые */
export function num(x: number): string {
  if (!Number.isFinite(x)) return 'нет данных';
  const a = Math.abs(x);
  const s = ru(a, a >= 10 ? 0 : a >= 1 ? 1 : 2);
  return x < 0 && s !== '0' ? `−${s}` : s;
}
const signed = (x: number, f: (v: number) => string): string => (x > 0 ? `+${f(x)}` : x < 0 ? `−${f(-x)}` : f(0));

/** Длительность в часах → «25 мин» / «3,5 ч» / «2,1 дн». */
export function durationH(h: number): string {
  if (!Number.isFinite(h)) return 'нет данных';
  const a = Math.abs(h);
  const s = a < 1 ? `${ru(a * 60, 0)} мин` : a < 48 ? `${ru(a, a >= 10 ? 0 : 1)} ч` : `${ru(a / 24, 1)} дн`;
  return h < 0 ? `−${s}` : s;
}
const pct = (x: number): string => `${num(x * 100)}%`;

/** «≈ 25 мин (от 20 до 31 мин)»; без пределов — «≈ 25 мин (точность не оценена)»; пределы совпали — «≈ 25 мин». */
export function estText(e: Est, f: (x: number) => string): string {
  const m = f(e.mean);
  if (!Number.isFinite(e.lo) || !Number.isFinite(e.hi)) return `≈ ${m} (точность не оценена)`;
  if (e.lo === e.hi && e.lo === e.mean) return `точно ${m}`;
  const lo = f(e.lo); const hi = f(e.hi);
  return lo === hi ? `≈ ${m} (разброс меньше точности округления)` : `≈ ${m} (от ${lo} до ${hi})`;
}

export type WaitCauseWord = 'offShift' | 'busy' | 'blocked' | 'asset';
const CAUSE_WORD: Record<WaitCauseWord, string> = {
  offShift: 'в эти часы на месте никого нет — дело в расписании, а не в нагрузке',
  busy: 'все заняты — не хватает рук в рабочие часы',
  blocked: 'готовое некуда передать — следующий участок не принимает',
  asset: 'люди свободны, не хватает места или оборудования',
};

const SOURCE_OWNER: Record<MarkSource, string> = {
  measurement: 'замер', log: 'по журналу', interview: 'со слов сотрудников', document: 'по документам',
  expert: 'оценка специалиста', assumed: 'допущение', unset: 'допущение, источник не указан',
};

/* ── данные страницы ──────────────────────────────────────────────────── */

export interface OwnerWait { where: string; wait: Est; cause: WaitCauseWord | null }

export interface OwnerOption {
  name: string;
  verdict: MaterialVerdict;
  base: number;
  diff: Est;
  /** разница прибыли в неделю (за окно, если неделя неизвестна); null — в деньгах не оценено (`moneyWhy`) */
  money: Est | null;
  moneyWhy?: string;
  /** цена изменения в неделю — оценка заказчика (рычаг), если известна */
  costPerWeek?: number;
  /** U3-П1 (ревью M1): ФОТ варианта выше базы — цена изменения уже в деньгах варианта, второй раз не вычитается */
  costInModel?: boolean;
  /** значение показателя сейчас и с изменением — с пределами по повторам (бэклог 5: ни одного числа без интервала) */
  now?: Est | null;
  after?: Est | null;
}

export interface OwnerMeasure { what: string; range: string | null; source: MarkSource; flips: boolean }

/** U2-П6 (доделка, Б-801): число, от которого зависит ВЫБОР варианта (ценность информации, `logic/voi.ts`), — словами. */
export interface OwnerVoiItem {
  what: string;
  /** нынешние пределы числа словами; null — единица неизвестна */
  range: string | null;
  /** пределов у числа нет — взяты нами (допущение) */
  assumed: boolean;
  /** где выбор переключается: «больше ≈ X» / «меньше ≈ X» и на какой вариант */
  flip: { side: 'больше' | 'меньше'; at: string | null; to: string } | null;
  /** наблюдений хватит; null — см. `nNote` */
  n: number | null;
  unit: string;
  nNote: 'too-close' | 'unknown' | null;
}

export interface OwnerVoi {
  /** что выгоднее при нынешних числах */
  decision: string;
  /** стоп: «дальше мерить не окупается» и почему; null — мерить стоит (или не доказано) */
  stop: 'nothing-changes' | 'small-loss' | 'nothing-left' | null;
  /** оговорка, если «не окупается» не доказано */
  caution: 'noisy' | 'capped' | 'joint-only' | null;
  items: OwnerVoiItem[];
}

export interface OwnerForecast { what: string; expect: string; until: string | null }

export interface OwnerData {
  title: string;
  date: string;
  /** часов в единице времени расчёта; null — неизвестно (длительности не переводятся) */
  hoursPerUnit: number | null;
  /** единиц времени в неделе; null — неизвестно */
  unitsPerWeek: number | null;
  currency: string | null;
  arrivalsPerWeek: Est | null;
  lost: { share: Est; perWeek: Est | null; abandoned: Est | null; rejected: Est | null; failed: Est | null } | null;
  lead: { p50: Est; p95: Est } | null;
  waits: OwnerWait[];
  /** общая причина ожидания по всем участкам (доля ≥ 50 %) */
  mainCause: WaitCauseWord | null;
  /** самый загруженный участок (подпись) — для гипотез, если вариантов нет */
  busiest: string | null;
  lossMoney: { perWeek: Est; waitShare: Est; perWindow: boolean } | null;
  options: { metric: CompareMetricId; minEffectPct: number; base: string; rows: OwnerOption[]; precisionMet: boolean } | null;
  robustness: { holds: boolean; items: OwnerMeasure[]; unchecked: number; about: 'options' | 'pains' } | null;
  forecasts: OwnerForecast[];
  /** прогноз на окно по этому же расчёту */
  window: { departures: Est | null; lost: Est | null; p95: Est | null; perWeek: boolean } | null;
  /** U2-П6 (Б-801): что замерить — по РЕШЕНИЮ (ценность информации); null/нет — порядок по размаху (`robustness`) */
  voi?: OwnerVoi | null;
  /** почему ценность информации не посчитана (словами собственника) — тогда честная пометка и порядок по размаху */
  voiFallback?: string;
  /** длина расчётного окна (в единицах времени расчёта) — деньги варианта «в неделю» */
  windowLen?: number;
  /** U3-П1 (этап 7): «держится на одном допущении» словами собственника (`ownerSingle`); нет — строки нет */
  single?: string;
}

/** Метрика сравнения словами собственника и формат её значения. */
export function metricOwner(m: CompareMetricId, d: Pick<OwnerData, 'hoursPerUnit' | 'unitsPerWeek' | 'currency'>, windowWeeks: number | null): { words: string; f: (x: number) => string; diffF: (x: number) => string } {
  const dur = (x: number): string => (d.hoursPerUnit === null ? `${num(x)} (в часах не выражено)` : durationH(x * d.hoursPerUnit));
  switch (m) {
    case 'leadMean': return { words: 'среднее время клиента от обращения до результата', f: dur, diffF: dur };
    case 'leadP95': return { words: 'время, за которое проходят 95 клиентов из 100', f: dur, diffF: dur };
    case 'appointment': return { words: 'ожидание сверх времени записи', f: dur, diffF: dur };
    case 'throughput': {
      const f = (x: number): string => (d.unitsPerWeek === null ? `${num(x)} за единицу времени` : `${num(x * d.unitsPerWeek)} в неделю`);
      return { words: 'сколько клиентов обслуживается', f, diffF: f };
    }
    case 'wip': return { words: 'сколько дел одновременно в работе', f: (x) => num(x), diffF: (x) => num(x) };
    case 'lossShare': return { words: 'доля потерянных клиентов', f: pct, diffF: (x) => `${num(x * 100)} п. п.` };
    case 'profit': {
      const cur = d.currency ?? '';
      const f = (x: number): string => (windowWeeks !== null && windowWeeks > 0 ? `${num(x / windowWeeks)} ${cur} в неделю` : `${num(x)} ${cur} за расчётный период`).replace(/\s+/g, ' ').trim();
      return { words: 'прибыль', f, diffF: f };
    }
  }
  // U3-П7 (Б-824): метрика по метке выхода — поток в неделю или время, как у потока/времени прохода
  if (m.startsWith('tag:') && m.endsWith(':time')) return { words: `время до выхода с меткой «${m.slice(4, -5)}»`, f: dur, diffF: dur };
  const fTag = (x: number): string => (d.unitsPerWeek === null ? `${num(x)} за единицу времени` : `${num(x * d.unitsPerWeek)} в неделю`);
  return { words: `сколько выходит с меткой «${m.slice(4)}»`, f: fTag, diffF: fTag };
}

const VERDICT_OWNER: Record<MaterialVerdict, string> = {
  better: 'лучше, чем сейчас: разница различима и существенна',
  worse: 'хуже, чем сейчас: разница различима и существенна',
  immaterial: 'разница различима, но несущественна',
  indistinguishable: 'неотличимо от того, что есть сейчас: разница в пределах случайного разброса',
  'not-run': 'оценить не удалось',
};

export interface OwnerSection { title: string; lines: string[] }

const HYPOTHESIS: Record<WaitCauseWord, (busiest: string | null) => string> = {
  offShift: () => 'сдвинуть смены под часы, когда приходят клиенты',
  busy: (b) => `добавить рук${b !== null ? ` на «${b}»` : ' на самом загруженном участке'}`,
  blocked: () => 'разгрузить участок, который не принимает готовое',
  asset: () => 'добавить место или оборудование, а не людей',
};

/** Содержание страницы: четыре вопроса собственника. Числа — из `d`; имена и утечки снимаются позже (`ownerPage`). */
export function ownerSections(d: OwnerData): OwnerSection[] {
  const S: OwnerSection[] = [];
  const dur = (h: number): string => durationH(h * (d.hoursPerUnit ?? NaN));
  const per = (perWeek: boolean): string => (perWeek ? 'в неделю' : 'за расчётный период');

  // 1. Что болит
  const pain: string[] = [];
  if (d.lost !== null) {
    if (d.lost.share.mean > 0) {
      const parts = [
        ...(d.lost.abandoned !== null && d.lost.abandoned.mean > 0 ? [`уходят, не дождавшись, — ${estText(d.lost.abandoned, pct)}`] : []),
        ...(d.lost.rejected !== null && d.lost.rejected.mean > 0 ? [`не принимаются — ${estText(d.lost.rejected, pct)}`] : []),
        ...(d.lost.failed !== null && d.lost.failed.mean > 0 ? [`срываются, исчерпав попытки, — ${estText(d.lost.failed, pct)}`] : []),
      ];
      pain.push(`Теряете ${estText(d.lost.share, pct)} обращений${d.lost.perWeek !== null ? ` — это ${estText(d.lost.perWeek, num)} клиентов в неделю` : ''}${parts.length > 0 ? `: ${parts.join('; ')}` : ''}.`);
    } else {
      pain.push('Клиенты не теряются: в расчёте все обращения дошли до конца.');
    }
  }
  if (d.lossMoney !== null) {
    pain.push(`Потери в деньгах — ${estText(d.lossMoney.perWeek, (x) => `${num(x)} ${d.currency ?? ''}`.trim())} ${per(!d.lossMoney.perWindow)}${d.lossMoney.waitShare.mean >= 0.995 && !(d.lossMoney.waitShare.lo < 0.995) ? ': всё это — ожидание клиентов' : `: ожидание клиентов — ${estText(d.lossMoney.waitShare, pct)}, остальное — потерянные клиенты`}; посчитано по вашим ценам часа ожидания и потерянного клиента.`);
  } else {
    pain.push('В деньгах потери не оценены: цены часа ожидания и потерянного клиента не заданы.');
  }
  if (d.hoursPerUnit === null) {
    pain.push('Длительности не переведены в часы: в исходных данных не сказано, в чём измеряется время.');
  } else {
    d.waits.forEach((w, i) => {
      pain.push(`${i === 0 ? 'Дольше всего ждут' : 'Дальше —'} на «${w.where}»: ${estText(w.wait, dur)}${w.cause !== null ? ` — ${CAUSE_WORD[w.cause]}` : ''}.`);
    });
    if (d.lead !== null) pain.push(`Весь путь клиента: обычно ${estText(d.lead.p50, dur)}; 95 клиентов из 100 — не дольше ${estText(d.lead.p95, dur)}.`);
  }
  if (d.waits.length === 0 && d.hoursPerUnit !== null) pain.push('Заметных очередей нет: клиенты почти не ждут.');
  S.push({ title: 'Что болит', lines: pain });

  // 2. Что предлагается
  const offer: string[] = [];
  if (d.options === null) {
    offer.push('Варианты изменений не сравнивались — оценённых предложений пока нет.');
    const hyp = d.mainCause !== null ? HYPOTHESIS[d.mainCause](d.busiest) : d.busiest !== null ? HYPOTHESIS.busy(d.busiest) : null;
    if (hyp !== null) offer.push(`С чего начать проверку (гипотеза, ещё не оценена): ${hyp}.`);
  } else {
    const mo = metricOwner(d.options.metric, d, windowWeeksOf(d));
    offer.push(`Сравнивали с тем, как сейчас, по показателю «${mo.words}»; существенной считаем разницу от ${num(d.options.minEffectPct)}% от нынешнего значения.`);
    for (const o of d.options.rows) {
      const lo = Number.isFinite(o.diff.lo) && Number.isFinite(o.diff.hi) ? ` (от ${signed(o.diff.lo, mo.diffF)} до ${signed(o.diff.hi, mo.diffF)})` : ' (точность не оценена)';
      const mf = metricOwner('profit', d, windowWeeksOf(d)).f;
      const money = o.money !== null
        ? ` Деньги: ${signed(o.money.mean, mf)}${Number.isFinite(o.money.lo) && Number.isFinite(o.money.hi) ? ` (от ${signed(o.money.lo, mf)} до ${signed(o.money.hi, mf)})` : ' (точность не оценена)'} к прибыли.`
        : ` Деньги: ${o.moneyWhy ?? 'не оценены'}.`;
      const cost = o.costPerWeek !== undefined ? ` Цена изменения — ${`${num(o.costPerWeek)} ${d.currency ?? ''}`.trim()} в неделю (ваша оценка).${paybackOwner(o, d)}` : '';
      const vals = o.now != null && o.after != null ? `Сейчас ${estText(o.now, mo.f)}, с изменением ${estText(o.after, mo.f)}: разница` : 'Разница';
      offer.push(`«${o.name}» — ${VERDICT_OWNER[o.verdict]}. ${vals} ${signed(o.diff.mean, mo.diffF)}${lo}.${money}${cost}`);
    }
    if (!d.options.precisionMet) offer.push('Оценка грубая: для уверенного вывода нужен расчёт на большем объёме.');
  }
  S.push({ title: 'Что предлагаем', lines: offer });

  // 3. На чём держится
  const hold: string[] = [];
  if (d.robustness === null) {
    hold.push('Устойчивость вывода не проверена: для проверки не хватило данных о пределах чисел.');
  } else {
    const about = d.robustness.about === 'options' ? 'Вывод о вариантах' : 'Картина потерь и ожидания';
    hold.push(d.robustness.holds
      ? `${about} не меняется, даже если допущения окажутся на краях названных пределов.`
      : `${about} зависит от допущений: часть из них в своих пределах может его изменить.`);
    if (d.single !== undefined) hold.push(d.single); // U3-П1
    const items = d.robustness.items.slice(0, 3); // при voi не печатаются (ветка ниже)
    if (d.voi != null) hold.push(...voiLines(d.voi));
    else if (items.length > 0) {
      hold.push(`Замерить первым: ${items[0]!.what}.`);
      items.forEach((m, i) => hold.push(`${i + 1}. ${m.what}${m.range !== null ? ` — сейчас от ${m.range}` : ''}; источник: ${SOURCE_OWNER[m.source]}${m.flips ? '; может изменить вывод' : ''}.`));
    } else {
      hold.push('Допущений, которые заметно двигают итог, не найдено.');
    }
    if (d.voi == null && d.voiFallback !== undefined) hold.push(`Что замерить первым — здесь по тому, насколько число двигает итог; проверить, меняет ли оно выбор варианта, не удалось: ${d.voiFallback}.`);
    if (d.robustness.unchecked > 0) hold.push(`Ещё ${num(d.robustness.unchecked)} чисел взяты без пределов — их стоит подтвердить данными.`);
  }
  S.push({ title: 'На чём держится', lines: hold });

  // 4. Что проверим
  const check: string[] = [];
  if (d.window !== null) {
    const p = per(d.window.perWeek);
    const w: string[] = [];
    if (d.window.departures !== null) w.push(`обслужим ${estText(d.window.departures, num)} клиентов`);
    if (d.window.lost !== null) w.push(`потеряем ${estText(d.window.lost, num)}`);
    if (d.window.p95 !== null && d.hoursPerUnit !== null) w.push(`95 клиентов из 100 пройдут не дольше чем за ${estText(d.window.p95, dur)}`);
    if (w.length > 0) check.push(`Прогноз ${p}: ${w.join('; ')}.`);
    check.push(`Сверим с вашим журналом за следующую ${d.window.perWeek ? 'неделю' : 'такую же продолжительность'}: если факт выйдет за эти пределы — расчёт пересматриваем.`);
  }
  for (const f of d.forecasts) check.push(`${f.what}: ожидаем ${f.expect}${f.until !== null ? `; сверка после ${f.until}` : ''}.`);
  if (check.length === 0) check.push('Прогноза на проверку нет: расчёт не дал чисел для сверки.');
  S.push({ title: 'Что проверим', lines: check });
  return S;
}

/**
 * U3-П1 (этап 7): окупаемость варианта словами — разница прибыли минус цена изменения, с пределами по повторам; цена —
 * оценка заказчика без пределов (допущение — так и сказано). Нет денег варианта или недели — строки нет.
 */
function paybackOwner(o: OwnerOption, d: OwnerData): string {
  const ww = windowWeeksOf(d);
  // деньги варианта хранятся за окно (печать `metricOwner(…).f` сама делит на недели окна) — цену в неделю × недель окна
  if (o.money === null || o.costPerWeek === undefined || ww === null) return '';
  if (o.costInModel === true) return ' Зарплата добавленных людей уже учтена в деньгах выше — цену второй раз не вычитаем.';
  const c = o.costPerWeek * ww;
  const mf = metricOwner('profit', d, ww).f;
  const net = { mean: o.money.mean - c, lo: o.money.lo - c, hi: o.money.hi - c };
  const lim = Number.isFinite(net.lo) && Number.isFinite(net.hi) ? ` (от ${signed(net.lo, mf)} до ${signed(net.hi, mf)})` : ' (точность не оценена)';
  const verdict = !(Number.isFinite(net.lo) && Number.isFinite(net.hi)) ? 'окупится ли — не оценить' : net.lo > 0 ? 'окупается в этих пределах' : net.hi < 0 ? 'не окупается в этих пределах' : 'может не окупиться: пределы захватывают ноль';
  return ` За вычетом цены: ${signed(net.mean, mf)}${lim} — ${verdict}; цена изменения — ваша оценка без пределов, это допущение.`;
}

/** длина расчётного окна в неделях — для денег варианта «в неделю» (`windowLen` хранится в данных опций) */
function windowWeeksOf(d: OwnerData): number | null {
  return d.unitsPerWeek !== null && d.windowLen !== undefined && d.windowLen > 0 ? d.windowLen / d.unitsPerWeek : null;
}

/* ── страница ─────────────────────────────────────────────────────────── */

export interface OwnerPage {
  title: string;
  sections: OwnerSection[];
  markdown: string;
  html: string;
  /** строки, снятые фильтром утечек (для аналитика; на страницу не попали) */
  dropped: Array<{ section: string; line: string; leaks: Leak[] }>;
}

/** Пометка раздела, из которого фильтр снял строку (служебные обозначения или имя). */
export const HIDDEN_LINE = 'Часть сведений в этом разделе скрыта: в них были служебные обозначения или имена.';
const FOOT = 'Расчёт по описанию процесса и данным, которые вы дали. Числа — оценки с пределами, а не гарантия. Люди названы ролями, без имён.';

const mdEsc = (t: string): string => t.replace(/[\\`*_[\]<>#|]/g, (c) => `\\${c}`);
const htmlEsc = (t: string): string => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Страница: роли вместо имён → фильтр утечек (строка с утечкой снимается) → Markdown и HTML на одну страницу A4. */
export function ownerPage(d: OwnerData, net: SandboxNet, ctx: LeakCtx): OwnerPage {
  const A = roleAnonymizer(net);
  const dropped: OwnerPage['dropped'] = [];
  const titleA = A(d.title);
  const title = ownerLeaks(titleA, ctx).length === 0 ? titleA : 'Процесс: что болит и что предлагаем';
  if (title !== titleA) dropped.push({ section: 'заголовок', line: titleA, leaks: ownerLeaks(titleA, ctx) });
  const sections = ownerSections(d).map((s) => {
    const before = dropped.length;
    const lines = s.lines.map(A).filter((l) => {
      const leaks = ownerLeaks(l, ctx);
      if (leaks.length > 0) dropped.push({ section: s.title, line: l, leaks });
      return leaks.length === 0;
    });
    // ревью п.3: снятое — не молча; раздел не остаётся пустым
    if (dropped.length > before) lines.push(HIDDEN_LINE);
    return { title: s.title, lines };
  });
  const md = [`# ${mdEsc(title)}`, '', `_${mdEsc(d.date)}_`, ''];
  for (const s of sections) {
    md.push(`## ${s.title}`, '');
    for (const l of s.lines) md.push(`- ${mdEsc(l)}`);
    md.push('');
  }
  md.push(`_${FOOT}_`, '');
  const body = sections.map((s) => `<section><h2>${htmlEsc(s.title)}</h2><ul>${s.lines.map((l) => `<li>${htmlEsc(l)}</li>`).join('')}</ul></section>`).join('\n');
  const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${htmlEsc(title)}</title>
<style>
@page { size: A4; margin: 14mm; }
:root { --ink: #1b1b1b; --muted: #666; --line: #d9d4cc; --accent: #9a4a00; --bg: #fff; }
* { box-sizing: border-box; }
body { font: 10.5pt/1.42 system-ui, sans-serif; color: var(--ink); background: var(--bg); max-width: 182mm; margin: 0 auto; padding: 8mm 16px; }
h1 { font-size: 16pt; margin: 0 0 1mm; } h2 { font-size: 11.5pt; margin: 4mm 0 1mm; color: var(--accent); border-bottom: 1px solid var(--line); padding-bottom: 0.6mm; }
.date, .foot { color: var(--muted); font-size: 9pt; } ul { margin: 0; padding-left: 5mm; } li { margin: 0.7mm 0; }
section { break-inside: avoid; }
@media print { body { padding: 0; max-width: none; } }
</style></head><body><h1>${htmlEsc(title)}</h1><div class="date">${htmlEsc(d.date)}</div>
${body}
<p class="foot">${htmlEsc(FOOT)}</p></body></html>
`;
  return { title, sections, markdown: md.join('\n'), html, dropped };
}

/** Видимый текст HTML (без стиля и тегов) — для проверки утечек в напечатанном. */
export function htmlVisibleText(html: string): string {
  return html.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

/* ── сбор данных из прогона ───────────────────────────────────────────── */

/** Название места ожидания: шаг → «подпись» (или «шаг №N»), скрытый шаг согласования/планёрки → словами. */
export function placeName(net: SandboxNet, id: string, alias: ReadonlyMap<string, string>): string | null {
  const stepName = (sid: string): string => {
    const i = net.stations.findIndex((s) => s.id === sid);
    if (i < 0) return 'одном из участков';
    const l = trim(net.stations[i]!.label);
    return l !== '' ? l : `участок №${i + 1}`;
  };
  if (net.stations.some((s) => s.id === id)) return stepName(id);
  const ap = approvalOwner(id);
  if (ap !== null) {
    const by = net.stations.find((s) => s.id === ap)?.approval?.by;
    return `согласовании после «${stepName(ap)}»${by !== undefined && alias.has(by) ? ` (согласует ${alias.get(by)})` : ''}`;
  }
  const mt = meetingOwner(id);
  if (mt !== null) return `решении планёрки после «${stepName(mt)}»`;
  return null;
}

/** Число модели словами собственника и формат его значения (`range` — пределы метки). */
export function pathOwner(net: SandboxNet, path: string, alias: ReadonlyMap<string, string>, hoursPerUnit: number | null, unitsPerWeek: number | null): { what: string; f: ((x: number) => string) | null } {
  const step = (sid: string): string => {
    if (sid === 'SINK') return 'выход';
    const i = net.stations.findIndex((s) => s.id === sid);
    const l = i < 0 ? '' : trim(net.stations[i]!.label);
    return l !== '' ? `«${l}»` : i >= 0 ? `участке №${i + 1}` : 'одном из участков';
  };
  const who = (pid: string): string => alias.get(pid) ?? 'сотрудник';
  const dur = hoursPerUnit === null ? null : (x: number): string => durationH(x * hoursPerUnit);
  const share = (x: number): string => pct(x);
  const cls = (cid: string): string => {
    const c = net.source.classes?.find((k) => k.id === cid) as { label?: string } | undefined;
    const l = trim(c?.label);
    return l !== '' ? `«${l}»` : 'одного из типов';
  };
  const x = extraParamOf(path);
  if (x !== null) {
    switch (x.kind) {
      case 'stAgent': return { what: x.field === 'speed' ? `скорость ИИ-помощника на ${step(x.id)}` : x.field === 'costPerCall' ? `цена обращения к ИИ-помощнику на ${step(x.id)}` : `как часто ИИ-помощник на ${step(x.id)} ${x.field === 'reworkShare' ? 'ошибается' : 'передаёт дело человеку'}`, f: x.field === 'reworkShare' || x.field === 'escalateShare' ? share : null };
      case 'subFit': return { what: `в какой доле случаев ИИ-помощник справляется сам на ${step(x.id)}`, f: share };
      case 'poolAgent': return { what: x.field === 'costPerCall' ? 'цена обращения к ИИ-помощнику' : `как часто ИИ-помощник ${x.field === 'reworkShare' ? 'ошибается' : 'передаёт дело человеку'}`, f: x.field === 'costPerCall' ? null : share };
      case 'skill': return { what: `скорость работы: ${who(x.id)} на ${step(x.st)}`, f: null };
      case 'transit': {
        const t = net.transits?.find((k) => k.id === x.id);
        const l = trim(t?.label);
        return { what: x.field === 'meanTime' ? `время в дороге${l !== '' ? ` «${l}»` : ''}` : `насколько непредсказуемо время в дороге${l !== '' ? ` «${l}»` : ''}`, f: x.field === 'meanTime' ? dur : null };
      }
      case 'classFlow': return { what: `сколько обращений типа ${cls(x.id)} приходит`, f: null };
      // U3-П1: цены
      case 'price': return { what: `цена: ${PRICE_WORD[x.key]}`, f: null };
      case 'waitPrice': return { what: 'цена часа ожидания клиента', f: null };
      case 'leverCost': return { what: 'цена изменения в неделю', f: null };
    }
  }
  const e = edgePathOf(path);
  if (e !== null) return { what: `какая доля с ${step(e.from)} идёт на ${step(e.to)}`, f: share };
  let m = /^person\.([^.]+)\.(rate|presence)$/.exec(path);
  if (m !== null) return m[2] === 'rate' ? { what: `ставка: ${who(m[1]!)}`, f: null } : { what: `как часто ${who(m[1]!)} выходит на смену`, f: share };
  m = /^class\.([^.]+)\.(serviceMean|share|lateShift|lateScale)$/.exec(path);
  if (m !== null) return m[2] === 'share' ? { what: `доля обращений типа ${cls(m[1]!)}`, f: share } : m[2] === 'serviceMean' ? { what: `время работы с обращением типа ${cls(m[1]!)}`, f: dur } : { what: 'насколько клиенты опаздывают к записи', f: null };
  if (path === 'source.lambda') return { what: 'сколько обращений приходит', f: unitsPerWeek === null ? null : (v) => `${num(v * unitsPerWeek)} в неделю` };
  if (path === 'source.cv') return { what: 'насколько неравномерно приходят клиенты', f: null };
  if (/^source\.late(Shift|Scale)$/.test(path)) return { what: 'насколько клиенты опаздывают к записи', f: null };
  m = /^([^.]+)\.(serviceMean|serviceCv|servers|rate)$/.exec(path);
  if (m !== null) {
    switch (m[2]) {
      case 'serviceMean': return { what: `сколько длится работа на ${step(m[1]!)}`, f: dur };
      case 'serviceCv': return { what: `насколько разное время работы на ${step(m[1]!)}`, f: null };
      case 'servers': return { what: `сколько людей или мест на ${step(m[1]!)}`, f: (v) => num(v) };
      case 'rate': return { what: `ставка на ${step(m[1]!)}`, f: null };
    }
  }
  return { what: 'одно из чисел процесса', f: null };
}

const STOP_OWNER: Record<NonNullable<OwnerVoi['stop']>, string> = {
  'nothing-changes': 'Дальше мерить не окупается: ни одно из неуверенных чисел в своих пределах этот выбор не меняет.',
  'small-loss': 'Дальше мерить не окупается: даже если числа окажутся другими, проигрыш от выбора без новых замеров меньше разницы, которую мы считаем существенной.',
  'nothing-left': 'Дальше мерить нечего: неуверенных чисел, от которых зависит выбор, не осталось.',
};
const CAUTION_OWNER: Record<NonNullable<OwnerVoi['caution']>, string> = {
  noisy: 'Выбор зависит от некоторых чисел, но разница вариантов там в пределах случайного разброса — прежде чем решать, что мерить, нужен расчёт на большем объёме.',
  capped: 'Проверены не все числа, способные изменить выбор, — вывод «мерить больше не нужно» не доказан.',
  'joint-only': 'По отдельности числа выбор не меняют, а вместе — могут: стоит уточнить те, что заметнее всего двигают итог.',
};

/** Строки «что замерить» по решению (ценность информации). */
export function voiLines(v: OwnerVoi): string[] {
  const L: string[] = [v.decision === 'как сейчас' ? 'При нынешних числах выгоднее оставить как есть.' : `При нынешних числах выгоднее «${v.decision}».`];
  if (v.stop !== null) L.push(STOP_OWNER[v.stop]);
  if (v.caution !== null) L.push(CAUTION_OWNER[v.caution]);
  const items = v.items.slice(0, 3);
  if (items.length > 0 && v.stop === null) {
    L.push(`Замерить первым: ${items[0]!.what} — от этого зависит, какой вариант выбрать.`);
    items.forEach((m, i) => {
      const flip = m.flip === null ? '' : `; если окажется ${m.flip.side}${m.flip.at !== null ? ` ≈ ${m.flip.at}` : ' нынешнего'} — выгоднее ${m.flip.to === 'как сейчас' ? 'оставить как есть' : `«${m.flip.to}»`}`;
      const n = m.n !== null && m.n > 0 ? `; хватит ≈ ${num(m.n)} ${m.unit}`
        : m.nNote === 'too-close' ? '; варианты здесь почти равноценны — замер выбор не решит, решайте по другим основаниям'
        : m.nNote === 'unknown' ? '; сколько замеров нужно, заранее не сказать — замерьте и пересчитаем' : '';
      L.push(`${i + 1}. ${m.what}${m.range !== null ? ` — сейчас от ${m.range}` : ''}${m.assumed ? ' (пределы — наше допущение)' : ''}${flip}${n}.`);
    });
  }
  return L;
}

/** Что считать одним наблюдением — словами собственника (по смыслу числа, без служебных id). */
export function voiUnitOwner(path: string): string {
  if (/\.serviceMean$/.test(path)) return 'замеров (одно выполнение — один замер, разные заявки)';
  if (/\.meanTime$/.test(path)) return 'замеров поездок';
  if (path === 'source.lambda' || /^class\.[^.]+\.lambda$/.test(path)) return 'приходов клиентов подряд, с отметкой времени';
  if (/^person\.[^.]+\.presence$/.test(path)) return 'случайных проверок «на месте ли» в разные часы';
  if (/^class\.[^.]+\.share$/.test(path)) return 'заявок (какого они типа)';
  if (/\.to\./.test(path)) return 'заявок (куда пошли дальше)';
  return 'наблюдений';
}

/** Ценность информации (`valueOfInformation`) → «что замерить» словами собственника. `nameOf` — id варианта → название. */
export function ownerVoi(v: VoiReport, net: SandboxNet, alias: ReadonlyMap<string, string>, hoursPerUnit: number | null, unitsPerWeek: number | null, nameOf: (id: string) => string): OwnerVoi {
  const changing = v.items.filter((i) => i.switchShare > 0 || i.evppi > 0);
  const items: OwnerVoiItem[] = [];
  const seen = new Set<string>();
  for (const x of changing) {
    const p = pathOwner(net, x.path, alias, hoursPerUnit, unitsPerWeek);
    if (seen.has(p.what)) continue;
    seen.add(p.what);
    const t = x.threshold;
    const s = x.sample;
    const why = s.refused ?? '';
    items.push({
      what: p.what,
      range: p.f !== null ? `${p.f(x.lo)} до ${p.f(x.hi)}` : null,
      assumed: x.rangeBasis === 'default' || x.rangeBasis === 'prior', // U3-P9 (ревью M3): вилка приора отрасли — не знание об этом бизнесе
      flip: t === null ? null : { side: t.side === 'hi' ? 'больше' : 'меньше', at: p.f !== null ? p.f(t.at) : null, to: nameOf(t.beyond) },
      n: s.n, unit: voiUnitOwner(x.path),
      nNote: s.n !== null ? null : why.startsWith('нужно больше') || why.startsWith('порог выбора совпал') ? 'too-close' : 'unknown',
    });
  }
  const anySwitch = changing.some((i) => i.switchShare > 0);
  const maxItem = Math.max(0, ...v.items.map((i) => i.evppi));
  const j = v.joint;
  const stop: OwnerVoi['stop'] = !v.stop.stop ? null : v.items.length === 0 ? 'nothing-left' : changing.length > 0 ? 'small-loss' : 'nothing-changes';
  const caution: OwnerVoi['caution'] = stop !== null ? null
    : (anySwitch && maxItem === 0) || (j !== null && j.switchShare > 0 && j.evpi === 0) ? 'noisy'
    : v.excluded.some((e) => e.kind === 'limit') ? 'capped'
    : changing.length === 0 && j !== null && j.switchShare > 0 ? 'joint-only' : null;
  return { decision: v.decision === null ? 'как сейчас' : nameOf(v.decision.id), stop, caution, items };
}

/**
 * U3-П1 (этап 7): «держится на одном допущении» словами собственника: какое число, его пределы, где вывод меняется.
 * `nameOf` — подпись варианта по метке ценности информации (там подписи — названия страницы); без него — «вывод меняется».
 */
export function ownerSingle(s: SingleAssumption, net: SandboxNet, alias: ReadonlyMap<string, string>, hoursPerUnit: number | null, unitsPerWeek: number | null): string | undefined {
  if (s.kind === 'robust') return `Ни одно неуверенное число по отдельности в своих пределах этот вывод не меняет (проверено ${num(s.checked)})${s.unchecked > 0 ? `; ещё ${num(s.unchecked)} чисел без пределов не проверены` : ''}.`;
  if (s.kind !== 'holds-on') return undefined;
  const x = s.items[0]!;
  const p = pathOwner(net, x.path, alias, hoursPerUnit, unitsPerWeek);
  const range = p.f !== null ? ` (сейчас от ${p.f(x.lo)} до ${p.f(x.hi)}${x.source === 'default-range' ? ', пределы — наше допущение' : ''})` : x.source === 'default-range' ? ' (пределы — наше допущение)' : '';
  const at = p.f !== null ? ` ≈ ${p.f(x.at)}` : ' порога';
  const to = /^выгоднее «(.+)»$/.exec(x.beyond);
  const then = to !== null ? (to[1] === 'как сейчас' ? 'выгоднее оставить как есть' : `выгоднее «${to[1]}»`) : 'вывод о вариантах меняется';
  return `Вывод держится на одном неуверенном числе — ${p.what}${range}: если окажется ${x.side === 'hi' ? 'больше' : 'меньше'}${at}, ${then}. Его стоит подтвердить первым.`;
}

/** Устойчивость → строки «на чём держится» (порядок `measureFirst`: переворот вывода, затем размах × вес источника). */
export function ownerRobustness(r: Robustness, net: SandboxNet, alias: ReadonlyMap<string, string>, hoursPerUnit: number | null, unitsPerWeek: number | null, about: 'options' | 'pains'): NonNullable<OwnerData['robustness']> {
  const ordered = [...r.measureFirst.filter((m) => m.personStep !== true), ...r.measureFirst.filter((m) => m.personStep === true)];
  const items: OwnerMeasure[] = [];
  const seen = new Set<string>();
  for (const m of ordered) {
    const p = pathOwner(net, m.path, alias, hoursPerUnit, unitsPerWeek);
    if (seen.has(p.what)) continue;
    seen.add(p.what);
    const range = p.f !== null && m.lo !== null && m.hi !== null ? `${p.f(m.lo)} до ${p.f(m.hi)}` : null;
    items.push({ what: p.what, range, source: m.source, flips: m.flips });
  }
  const holds = r.kind === 'compare' ? (r.jointHolds ?? r.holds) : r.holds;
  return { holds, items, unchecked: r.notChecked.length, about };
}

export interface OwnerRunInput {
  net: SandboxNet;
  reps: readonly RunResult[];
  /** цены экрана денег (`EconomicsSpec`) — для денег потерь, если в модели нет своих цен потерь */
  economics: EconomicsLossPriceSpec;
  /** все цены — свои (не учебные): тогда деньги в отчёте собственника допустимы */
  ownPrices: boolean;
  title: string;
  date: string;
}

/** Что болит и прогноз на окно — из повторов прогона базы. */
export function ownerDataOfRun(a: OwnerRunInput): OwnerData {
  const { net, reps } = a;
  const upw = net.costs?.unitsPerWeek;
  const unitsPerWeek = upw !== undefined && Number.isFinite(upw) && upw > 0 ? upw : null;
  const hoursPerUnit = unitsPerWeek === null ? null : 168 / unitsPerWeek;
  const perWeekOf = (count: number, r: RunResult): number => (unitsPerWeek === null ? count : (count / r.windowLen) * unitsPerWeek);
  const alias = roleAliases(net);
  const arrivalsPerWeek = unitsPerWeek === null ? null : estOf(reps.map((r) => perWeekOf(r.arrivals, r)));
  const share = estOf(reps.map((r) => (r.arrivals > 0 ? lostCount(r, 'all') / r.arrivals : NaN)));
  const sum = (f: (r: RunResult) => number): number => reps.reduce((s, r) => s + f(r), 0);
  const arr = sum((r) => r.arrivals);
  const lost = share === null ? null : {
    share,
    perWeek: unitsPerWeek === null ? null : estOf(reps.map((r) => perWeekOf(lostCount(r, 'all'), r))),
    abandoned: arr > 0 ? estOf(reps.map((r) => (r.arrivals > 0 ? (r.abandoned ?? 0) / r.arrivals : NaN))) : null,
    rejected: arr > 0 ? estOf(reps.map((r) => (r.arrivals > 0 ? r.dropped / r.arrivals : NaN))) : null,
    failed: arr > 0 ? estOf(reps.map((r) => (r.arrivals > 0 ? r.dlqCount / r.arrivals : NaN))) : null,
  };
  const p50 = estOf(reps.map((r) => r.leadP50));
  const p95 = estOf(reps.map((r) => r.leadP95));
  // где ждут: по местам (шаги и скрытые согласования/планёрки), число наблюдений — не меньше порога «Сводки»
  const byPlace = new Map<string, { wq: number[]; served: number; lq: number; cause: { offShift: number; busy: number; blocked: number; asset: number } }>();
  for (const r of reps) {
    for (const s of r.stations) {
      const name = placeName(net, s.id, alias);
      if (name === null) continue;
      const cur = byPlace.get(name) ?? { wq: [], served: 0, lq: 0, cause: { offShift: 0, busy: 0, blocked: 0, asset: 0 } };
      cur.wq.push(Number.isFinite(s.Wq) ? s.Wq : NaN);
      cur.served += Number.isFinite(s.served) ? s.served : 0;
      const lq = Number.isFinite(s.Lq) ? s.Lq : 0;
      cur.lq += lq;
      if (s.waitCause !== undefined) {
        cur.cause.offShift += lq * s.waitCause.offShift; cur.cause.busy += lq * s.waitCause.busy;
        cur.cause.blocked += lq * s.waitCause.blocked; cur.cause.asset += lq * (s.waitCause.asset ?? 0);
      }
      byPlace.set(name, cur);
    }
  }
  const dominant = (c: { offShift: number; busy: number; blocked: number; asset: number }, total: number): WaitCauseWord | null => {
    if (!(total > 0)) return null;
    for (const k of ['offShift', 'busy', 'blocked', 'asset'] as const) if (c[k] / total >= 0.5) return k;
    return null;
  };
  const waits: OwnerWait[] = [...byPlace.entries()]
    .filter(([, v]) => v.served >= HEADLINE_WAIT_MIN_OBS)
    .map(([where, v]) => ({ where, wait: estOf(v.wq), cause: dominant(v.cause, v.lq) }))
    .filter((w): w is OwnerWait => w.wait !== null && w.wait.mean > 0)
    .sort((x, y) => y.wait.mean - x.wait.mean || (x.where < y.where ? -1 : 1))
    .slice(0, 3);
  const tot = { offShift: 0, busy: 0, blocked: 0, asset: 0 };
  let lqAll = 0;
  for (const v of byPlace.values()) { lqAll += v.lq; for (const k of Object.keys(tot) as Array<keyof typeof tot>) tot[k] += v.cause[k]; }
  // самый загруженный шаг (ρ по шагам; у шагов пула ρ не определена — пропуск)
  let busiest: string | null = null; let rhoMax = -1;
  for (const st of net.stations) {
    const rho = estOf(reps.map((r) => r.stations.find((s) => s.id === st.id)?.rho ?? NaN));
    if (rho !== null && rho.mean > rhoMax) { rhoMax = rho.mean; busiest = placeName(net, st.id, alias); }
  }
  // деньги потерь: только по своим ценам (цены потерь в модели или все цены экрана заданы)
  const prices = lossPricesOf(net, a.economics);
  let lossMoney: OwnerData['lossMoney'] = null;
  let currency: string | null = null;
  if (prices.source === 'costs' || a.ownPrices) {
    const runs = reps.map((r) => lossMoneyOfRun(r, r.windowLen, prices));
    const perWindow = unitsPerWeek === null;
    const scale = (r: RunResult): number => (perWindow ? r.windowLen : unitsPerWeek!);
    const money = estOf(runs.map((m, i) => m.total * scale(reps[i]!)));
    const totalSum = runs.reduce((s, m) => s + m.total, 0);
    const waitShare = estOf(runs.map((m) => (m.total > 0 ? m.wait / m.total : NaN)));
    currency = prices.currency.trim() !== '' ? prices.currency : (net.costs?.currency ?? '').trim() || null;
    if (money !== null && totalSum > 0 && waitShare !== null) lossMoney = { perWeek: money, waitShare, perWindow };
  }
  if (currency === null) { const c = trim(net.costs?.currency); currency = c !== '' ? c : null; }
  const perWeek = unitsPerWeek !== null;
  return {
    title: a.title, date: a.date, hoursPerUnit, unitsPerWeek, currency, arrivalsPerWeek, lost,
    lead: p50 !== null && p95 !== null ? { p50, p95 } : null,
    waits, mainCause: dominant(tot, lqAll), busiest, lossMoney,
    options: null, robustness: null, forecasts: [],
    window: reps.length === 0 ? null : {
      departures: estOf(reps.map((r) => perWeekOf(r.departures, r))),
      lost: estOf(reps.map((r) => perWeekOf(lostCount(r, 'all'), r))),
      p95,
      perWeek,
    },
    ...(reps[0] !== undefined ? { windowLen: reps[0].windowLen } : {}),
  };
}
