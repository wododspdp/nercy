/**
 * Б-303 (мандат владельца 24.11): посчитанное по кнопке («Показатели → Отделы», разделы панели «Отчёт») переживает
 * перезагрузку страницы. Запись — в localStorage браузера (локальный инструмент, один пользователь; как черновик
 * сети), с привязкой к модели и прогону:
 *   • модель — хэш ВСЕЙ сети (отделы, доход, подписи — всё, что читает расчёт), без служебных id (ключи рёбер и
 *     счётчики: импорт черновика выдаёт их заново, а сеть та же) + версия движка;
 *   • прогон — сид, прогрев, окно (и, у «Отчёта», поле повторов — торнадо идёт на нём);
 *   • повторы — фактически посчитанные прогоном (добор точности): после перезагрузки прогона ещё нет, и пока он не
 *     сделан, совпадение модели и прогона — «сохранено», а не «свежо».
 * Чужое не подсовывается: запись другой модели не показывается вовсе (рендерить её не на чем), а запись той же
 * модели на других повторах — «устарело».
 * Чистая часть: ключ, сверка, упаковка (NaN/∞ — явной меткой: JSON их не несёт) и список записей. Без зависимостей
 * от браузера — хранилище приходит параметром.
 */
import { ENGINE_VERSION, hashNetwork } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import type { DraftStorage } from './draft-autosave.js';

/** Сколько записей держит слот (последние; разные модели и прогоны — разные записи). */
export const CALC_SLOT_MAX = 6;

export interface CalcKey {
  /** хэш модели + версия движка */
  model: string;
  /** сид · прогрев · окно (· поле повторов) */
  run: string;
  /** фактически посчитанные повторы прогона */
  reps: number;
}

/** Вход сверки: повторов текущего прогона нет (null) — прогона ещё не было (после перезагрузки или правки). */
export interface CalcCur { model: string; run: string; reps: number | null }

export type CalcMatch = 'fresh' | 'saved' | 'stale' | 'none';

/**
 * Б-378: что расчёт «Отделов и мотивации» читает из `net.costs` (departments.ts, motivation.ts, org-view.ts,
 * OrgPanel.tsx — замок `calc-persist-scope.test.ts` сверяет с исходниками). Остальные цены (экран денег, perLost…)
 * его чисел не меняют — в хэш модели «Отделов» не входят; «Отчёт» хэширует ВСЕ цены (его деньги от них зависят).
 */
export const ORG_COST_KEYS = ['waitPerHour', 'currency', 'unitsPerWeek'] as const;

/** Чей хэш: `all` — вся сеть («Отчёт»), `org` — без цен, которых «Отделы» не читают. */
export type CalcScope = 'all' | 'org';

const hashCache: Record<CalcScope, WeakMap<SandboxNet, string>> = { all: new WeakMap(), org: new WeakMap() };

/** Сеть для хэша: без ключей рёбер и счётчиков id (служебное), всё остальное — как есть. */
function hashable(net: SandboxNet, scope: CalcScope): unknown {
  const strip = (xs: ReadonlyArray<{ out: ReadonlyArray<{ key?: string }> }> | undefined): unknown =>
    xs?.map((h) => ({ ...h, out: h.out.map(({ key: _k, ...e }) => e) }));
  const { idSeq: _i, edgeSeq: _e, personSeq: _p, ...rest } = net;
  const costs = scope === 'org' && net.costs !== undefined
    ? Object.fromEntries(Object.entries(net.costs).filter(([k]) => (ORG_COST_KEYS as readonly string[]).includes(k)))
    : net.costs;
  return {
    ...rest,
    ...(costs !== undefined ? { costs } : {}),
    stations: strip(net.stations),
    ...(net.transits !== undefined ? { transits: strip(net.transits) } : {}),
    ...(net.joins !== undefined ? { joins: strip(net.joins) } : {}),
  };
}

/** Числа, которые JSON не несёт, — меткой (иначе «буфер ∞» и «не задано» дали бы один хэш). */
function tagNonFinite(x: unknown): unknown {
  if (typeof x === 'number') return Number.isFinite(x) ? x : { '#num': String(x) };
  if (x === null || typeof x !== 'object') return x;
  if (Array.isArray(x)) return x.map(tagNonFinite);
  return Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, v]) => v !== undefined).map(([k, v]) => [k, tagNonFinite(v)]));
}

/**
 * Хэш модели для привязки посчитанного: тот же для сети после экспорта → импорта (черновик), другой после правки
 * того, что читает расчёт (`scope`: `all` — вся сеть, `org` — цены только из `ORG_COST_KEYS`, Б-378).
 */
export function calcModelHash(net: SandboxNet, scope: CalcScope = 'all'): string {
  const cache = hashCache[scope];
  const hit = cache.get(net);
  if (hit !== undefined) return hit;
  const h = `${hashNetwork(tagNonFinite(hashable(net, scope)))}@${ENGINE_VERSION}`;
  cache.set(net, h);
  return h;
}

export function calcRunKey(run: { seed: number; warmup: number; horizon: number; replications?: number }): string {
  return [run.seed, run.warmup, run.horizon, ...(run.replications !== undefined ? [`R${run.replications}`] : [])].join('·');
}

/**
 * Сверка записи с текущими моделью и прогоном: другая модель или прогон — «устарело» (none — записи нет);
 * та же — «свежо», если повторы совпали с прогоном, «устарело» — если нет, «сохранено» — если прогона ещё нет.
 */
export function matchCalc(key: CalcKey | null, cur: CalcCur): CalcMatch {
  if (key === null) return 'none';
  if (key.model !== cur.model || key.run !== cur.run) return 'stale';
  if (cur.reps === null) return 'saved';
  return key.reps === cur.reps ? 'fresh' : 'stale';
}

/** JSON с метками NaN/∞ — расчёт отделов несёт NaN («уходов в повторе нет»), JSON сделал бы из них null. */
export function packCalcData(x: unknown): string {
  return JSON.stringify(tagNonFinite(x));
}
export function unpackCalcData(s: string): unknown {
  return JSON.parse(s, (_k, v: unknown) => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      const ks = Object.keys(v);
      if (ks.length === 1 && ks[0] === '#num') return Number((v as { '#num': string })['#num']);
    }
    return v;
  });
}

export interface SavedCalc<T> { key: CalcKey; at: string; data: T }

const isKey = (k: unknown): k is CalcKey => {
  const o = k as Partial<CalcKey> | null;
  return o !== null && typeof o === 'object' && typeof o.model === 'string' && typeof o.run === 'string' && typeof o.reps === 'number' && Number.isFinite(o.reps);
};

/** Записи слота (новые первыми). Битое, чужая версия, не прошедшее проверку данных — отброшено (старт не падает). */
export function readSlot<T>(store: DraftStorage | null, slot: string, valid: (d: unknown) => d is T): Array<SavedCalc<T>> {
  if (store === null) return [];
  let raw: string | null = null;
  try { raw = store.getItem(slot); } catch { return []; }
  if (raw === null) return [];
  try {
    const o = unpackCalcData(raw) as { v?: unknown; items?: unknown };
    if (o === null || typeof o !== 'object' || o.v !== 1 || !Array.isArray(o.items)) return [];
    return (o.items as Array<Partial<SavedCalc<unknown>>>).filter((x): x is SavedCalc<T> =>
      x !== null && typeof x === 'object' && isKey(x.key) && typeof x.at === 'string' && valid(x.data));
  } catch {
    return [];
  }
}

/** Новая запись — первой; та же модель и прогон заменяются; держим `CALC_SLOT_MAX`. Квота / приватный режим — молча. */
export function writeSlot<T>(store: DraftStorage | null, slot: string, items: ReadonlyArray<SavedCalc<T>>, entry: SavedCalc<T>): Array<SavedCalc<T>> {
  const next = [entry, ...items.filter((x) => x.key.model !== entry.key.model || x.key.run !== entry.key.run)].slice(0, CALC_SLOT_MAX);
  if (store !== null) {
    try { store.setItem(slot, packCalcData({ v: 1, items: next })); } catch { /* удобство, не данные */ }
  }
  return next;
}

/** Запись для текущих модели и прогона (той же модели и прогона, повторы — любые); нет — null. */
export function pickSaved<T>(items: ReadonlyArray<SavedCalc<T>>, cur: CalcCur): SavedCalc<T> | null {
  return items.find((x) => x.key.model === cur.model && x.key.run === cur.run) ?? null;
}
