/**
 * ССЫЛКА НА РЕЗУЛЬТАТ: «переслать партнёру, и у него откроется то же число».
 *
 * Решение владельца 24.09: результат хочется переслать директору или партнёру.
 * До этого в адрес писались только галочки (`?pain=`), и получатель открывал
 * пустой масштаб — то есть видел ДРУГОЕ число или не видел никакого.
 *
 * 🔴 В АДРЕС ИДУТ ТОЛЬКО ВЫБОРЫ. Id пресетов, код валюты и буква варианта
 * уточнения — ни сумм, ни процентов, ни текста. Число получатель пересчитывает
 * у себя в браузере тем же кодом; ссылка переносит «что нажато», а не «что
 * вышло». Замок `result-link.test.ts` проверяет это по всей сетке: в нашей
 * части адреса нет ни одной цифры и ни одного символа валюты.
 *
 * 🔴 ВСЁ ЛЕЖИТ ВО ФРАГМЕНТЕ (`#...`), А НЕ В QUERY — И ГАЛОЧКИ ТОЖЕ.
 * Фрагмент браузер не отправляет на сервер вообще: его нет ни в логах
 * Cloudflare и origin, ни в заголовке Referer. Первый экран обещает «ничего
 * не отправляется», а `contact.ts` уже однажды снял GET-параметры с расчётом
 * именно из-за логов.
 *
 * Аудит 24.09 поймал дыру в этом обещании: галочки жили в `?pain=`, и каждое
 * открытие пересланной ссылки и каждый F5 клали СПИСОК БЕД человека в логи
 * сервера. Теперь галочки пишутся во фрагмент (`#pain=a,b&employees=...`).
 *
 * `?pain=` — контракт с лендингом и роликами (`deep-link.ts`): его по-прежнему
 * ЧИТАЕМ (вход с лендинга приходит именно так), но не пишем — первая же запись
 * адреса (`locationFor`) переносит галочки во фрагмент и убирает `pain` из
 * query в любом регистре. Первый запрос с лендинга до сервера доходит — это
 * цена контракта; F5 и пересланная ссылка — уже нет.
 *
 * 🔴 ЧУЖОЕ И БИТОЕ МОЛЧА ОТБРАСЫВАЕТСЯ. Ссылка живёт в мессенджере дольше кода:
 * переименованный пресет, опечатка, обрезанный хвост — всё придёт сюда. Битое
 * значение даёт пресет по умолчанию и не открывает экран результата сразу:
 * показывать «ваш» расчёт на подставленных нами ответах было бы подменой.
 */
import { CURRENCIES, REFINE_OPTIONS } from '../config/estimates.js';
import { SCALE_DEFAULTS, SCALE_QUESTIONS, type ScaleQuestion } from '../config/scale.js';
import { mappingFor } from '../config/symptom-to-node.js';
import type { Refinement, Refinements } from './estimate.js';
import { parseLink } from './deep-link.js';
import type { PresetChoice } from './scale-answers.js';

type QuestionId = ScaleQuestion['id'];

/** Ключ галочек — тот же, что в query лендинга: slug один на оба адреса. */
const PAIN_KEY = 'pain';
/** Ключ валюты во фрагменте. Ключи вопросов — их `id` из конфига. */
const CUR_KEY = 'cur';
/** Ключ уточнений: `ref=chat-leads.b,manual-report.a`. */
const REF_KEY = 'ref';
const LIST_SEP = ',';
const PAIR_SEP = '.';

/**
 * Вариант уточнения кодируется БУКВОЙ, а не числом: `b`, а не `0.07`. Так в
 * адрес не попадает ни одной цифры, и замок «в ссылке нет денег» остаётся
 * простым и строгим — любая цифра в нашей части адреса уже дефект.
 */
const LETTERS = 'abcdefghij';

/** Все ключи, которые этот модуль считает своими во фрагменте. */
function ourKeys(): string[] {
  return [PAIN_KEY, ...SCALE_QUESTIONS.map((q) => q.id as string), CUR_KEY, REF_KEY];
}

/**
 * Варианты уточнения для симптома — В ТОМ ЖЕ ПОРЯДКЕ И ФОРМЕ, что предлагает
 * `Breakdown`: `{ share }`, `{ hoursPerWeek }`, `{ timesPerYear }`. Иначе
 * восстановленный вариант не подсветится кнопкой, хотя число посчитается.
 */
export function refineChoices(symptomId: string): Refinement[] {
  const mapping = mappingFor(symptomId);
  if (!mapping) return [];
  if (mapping.channel === 'leak') return REFINE_OPTIONS.leak.map((share) => ({ share }));
  if (mapping.channel === 'time') return REFINE_OPTIONS.time.map((hoursPerWeek) => ({ hoursPerWeek }));
  return REFINE_OPTIONS.riskPerYear.map((timesPerYear) => ({ timesPerYear }));
}

function sameRefinement(a: Refinement, b: Refinement): boolean {
  return a.share === b.share && a.hoursPerWeek === b.hoursPerWeek && a.timesPerYear === b.timesPerYear;
}

export interface ResultLink {
  /** выбор масштаба: пришедшие валидные id, остальное — пресеты по умолчанию */
  choice: PresetChoice;
  /** на какие вопросы ответ пришёл в ссылке валидным */
  given: ReadonlySet<QuestionId>;
  /** код валюты, если пришёл известный; иначе `null` */
  currency: string | null;
  refinements: Refinements;
  /** все вопросы и валюта пришли валидными — можно открывать результат сразу */
  complete: boolean;
}

function hashParams(hash: string): URLSearchParams {
  return new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
}

/** Значение первого ключа без учёта регистра (`null` — ключа нет вовсе). */
function getIgnoringCase(params: URLSearchParams, key: string): string | null {
  let found: string | null = null;
  params.forEach((v, k) => {
    if (found === null && k.trim().toLowerCase() === key) found = v.trim();
  });
  return found;
}

/** Только известные slug, без повторов — тем же `parseLink`, что у лендинга. */
function knownPains(raw: string): string[] {
  return parseLink(new URLSearchParams({ pain: raw }).toString()).pains;
}

/**
 * Галочки из фрагмента. `null` — ключа `pain` во фрагменте нет (тогда
 * действует `?pain=` лендинга). Разбор и отсев чужих slug — тот же
 * `parseLink`, чтобы у двух адресов не было двух правил.
 */
export function painsFromHash(hash: string): string[] | null {
  const raw = getIgnoringCase(hashParams(hash), PAIN_KEY);
  return raw === null ? null : knownPains(raw);
}

/**
 * Разбор фрагмента. `pains` — уже разобранные галочки: уточнение без своей
 * галочки на расчёт не влияет, и тащить его дальше незачем.
 */
export function parseResultHash(hash: string, pains: readonly string[]): ResultLink {
  const params = hashParams(hash);
  // регистр ключа не делает его чужим (тот же урок, что в `deep-link.ts`)
  const get = (key: string): string => getIgnoringCase(params, key) ?? '';

  const choice: PresetChoice = { ...SCALE_DEFAULTS };
  const given = new Set<QuestionId>();
  for (const q of SCALE_QUESTIONS) {
    const raw = get(q.id).toLowerCase();
    if (q.presets.some((p) => p.id === raw)) {
      choice[q.id] = raw;
      given.add(q.id);
    }
  }

  const code = get(CUR_KEY).toUpperCase();
  const currency = CURRENCIES.some((c) => c.code === code) ? code : null;

  const refinements: Record<string, Refinement> = {};
  for (const item of get(REF_KEY).split(LIST_SEP)) {
    const cut = item.lastIndexOf(PAIR_SEP);
    if (cut <= 0) continue;
    const id = item.slice(0, cut).trim();
    const letter = item.slice(cut + 1).trim().toLowerCase();
    if (!pains.includes(id) || letter.length !== 1) continue;
    const option = refineChoices(id)[LETTERS.indexOf(letter)];
    if (option && !(id in refinements)) refinements[id] = option;
  }

  return {
    choice,
    given,
    currency,
    refinements,
    complete: given.size === SCALE_QUESTIONS.length && currency !== null,
  };
}

/**
 * Наша часть фрагмента: `employees=small&leads=some&check=m&margin=mid&cur=USD&ref=...`.
 * Без `#`. Уточнения — только для отмеченных галочек и только из известных
 * вариантов; всё прочее в ссылку не попадает.
 */
export function resultFragment(
  choice: PresetChoice,
  currencyCode: string,
  refinements: Refinements,
  pains: readonly string[],
): string {
  const params = new URLSearchParams();
  for (const q of SCALE_QUESTIONS) {
    const id = choice[q.id];
    if (q.presets.some((p) => p.id === id)) params.set(q.id, id);
  }
  if (CURRENCIES.some((c) => c.code === currencyCode)) params.set(CUR_KEY, currencyCode);

  const refs: string[] = [];
  for (const id of pains) {
    const r = refinements[id];
    if (!r) continue;
    const index = refineChoices(id).findIndex((o) => sameRefinement(o, r));
    if (index >= 0 && index < LETTERS.length) refs.push(`${id}${PAIR_SEP}${LETTERS[index]}`);
  }
  if (refs.length > 0) params.set(REF_KEY, refs.join(LIST_SEP));

  // запятая читаема в мессенджере и разрешена во фрагменте — как в `deep-link.ts`
  return params.toString().replace(/%2C/gi, LIST_SEP);
}

/**
 * Новый фрагмент адреса: чужие пары сохраняются, наши заменяются на `ours`
 * (или снимаются, если `ours === null`). Возвращает `''` или строку с `#`.
 *
 * 🔴 НАШ КЛЮЧ УЗНАЁТСЯ В ЛЮБОМ РЕГИСТРЕ И СНИМАЕТСЯ ЦЕЛИКОМ. Разбор
 * (`parseResultHash`) читает ключи без учёта регистра и берёт ПЕРВЫЙ: оставь
 * здесь `Employees=xl` «чужим» — он встанет перед нашей свежей парой и после
 * первой же правки молча победит её, то есть у получателя откроется старый
 * ответ. Решено нормализовать, а не хранить: всё, что разбор счёл бы нашим,
 * снимается, и во фрагменте остаётся одна наша пара на ключ.
 */
export function mergeHash(currentHash: string, ours: string | null): string {
  const mine = new Set(ourKeys());
  const foreign: string[] = [];
  const raw = currentHash.startsWith('#') ? currentHash.slice(1) : currentHash;
  for (const part of raw.split('&')) {
    if (!part) continue;
    const rawKey = part.split('=')[0]!.replace(/\+/g, ' ');
    let key = rawKey;
    try {
      key = decodeURIComponent(rawKey);
    } catch {
      // битый `%` в чужом хвосте — не наш ключ и не повод ронять экран
    }
    if (!mine.has(key.trim().toLowerCase())) foreign.push(part);
  }
  const all = [...foreign, ...(ours ? [ours] : [])].join('&');
  return all ? `#${all}` : '';
}

/** Запятая в адресе — читаемой, как в `deep-link.ts`. */
export function readableQuery(qs: string): string {
  return qs.replace(/%2C/gi, LIST_SEP);
}

/**
 * С ЧЕГО НАЧИНАЕТ СТРАНИЦА, открытая по ссылке. Чистая функция: `Diagnostic`
 * только раскладывает её ответ по состояниям, а замок проверяет её напрямую.
 */
export interface StartState {
  pains: string[];
  choice: PresetChoice;
  /** вопросы, на которые ответ пришёл в ссылке, — считаются отвеченными */
  touched: Set<QuestionId>;
  currency: string;
  refinements: Refinements;
  /** полный валидный набор + хотя бы одна галочка: сразу экран результата */
  openResult: boolean;
}

export function startFromLocation(search: string, hash: string, fallbackCurrency: string): StartState {
  // фрагмент пишет сама страница — он главнее; `?pain=` — вход с лендинга
  const pains = painsFromHash(hash) ?? parseLink(search).pains;
  const link = parseResultHash(hash, pains);
  return {
    pains,
    choice: link.choice,
    touched: new Set(link.given),
    currency: link.currency ?? fallbackCurrency,
    refinements: link.refinements,
    // без галочек экрану результата нечего показывать — первый экран честнее
    openResult: link.complete && pains.length > 0,
  };
}

export interface LocationParts {
  pathname: string;
  search: string;
  hash: string;
}

/**
 * 🔴 ВЕДУЩИЕ СЛЭШИ СХЛОПЫВАЮТСЯ В ОДИН. Аудит открыл `https://host//evil.example/x`:
 * `pathname` там `//evil.example/x`, адрес без query уходил в `replaceState`
 * как есть — а `//evil.example/...` браузер читает как ДРУГОЙ ДОМЕН.
 * `replaceState` на чужой origin бросает SecurityError, React падает целиком,
 * `#root` пуст: белый экран от одной лишней косой черты в ссылке. Обратный
 * слэш браузер в пути http(s) считает прямым — схлопывается и он.
 */
export function safePathname(pathname: string): string {
  return `/${pathname.replace(/^[/\\]+/, '')}`;
}

/**
 * Адрес для `replaceState`. Галочки и выборы — во фрагменте; из query
 * снимается `pain` (в любом регистре), чужие параметры query и фрагмента — как
 * были. Выборы масштаба пишутся ТОЛЬКО когда `withResult`: ссылка,
 * скопированная с первого экрана, не должна открывать у получателя результат
 * на пресетах по умолчанию, которых никто не выбирал.
 */
export function locationFor(
  loc: LocationParts,
  state: {
    pains: readonly string[];
    choice: PresetChoice;
    currency: string;
    refinements: Refinements;
    withResult: boolean;
  },
): string {
  const params = new URLSearchParams(loc.search.startsWith('?') ? loc.search.slice(1) : loc.search);
  // `?pain=` только читается (вход с лендинга); после чтения его в адресе нет
  for (const key of [...params.keys()]) {
    if (key.trim().toLowerCase() === PAIN_KEY) params.delete(key);
  }
  const q = readableQuery(params.toString());

  const ours: string[] = [];
  const pains = knownPains(state.pains.join(LIST_SEP));
  if (pains.length > 0) ours.push(`${PAIN_KEY}=${pains.join(LIST_SEP)}`);
  if (state.withResult) {
    const frag = resultFragment(state.choice, state.currency, state.refinements, pains);
    if (frag) ours.push(frag);
  }
  const hash = mergeHash(loc.hash, ours.length > 0 ? ours.join('&') : null);
  // путь пишется всегда и уже схлопнутым (см. `safePathname`)
  return safePathname(loc.pathname) + (q ? `?${q}` : '') + hash;
}
