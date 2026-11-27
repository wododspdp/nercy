/**
 * Слой «Финансы» (этап 2): во что узел обходится деньгами.
 *
 * Строится ПОВЕРХ `economics.ts`: у сети уже есть глобальная `EconomicsSpec`,
 * слой лишь позволяет переопределить цены на конкретном узле. Не заданное на
 * узле поле наследуется из спеки:
 *   delayCostRate ← costOfDelayPerUnitTime
 *   failureCost   ← цена одной потерянной заявки из `losses.ts` (Б-2, ревью слияния w3-money): своя цена сети
 *                   `net.costs.perLost`, иначе выручка + цена потери (одно определение с экраном денег и отчётом)
 *   unitCost      ← costPerVisit
 * approvalLimit и sod глобального аналога не имеют → null, если не заданы.
 *
 * Поля хранятся в `input.values[layerKey(systemId, 'finance', stationId)]`.
 */
import { layerKey, type LayerDef, type LayerFigure, type LayerInput, type Zone } from './types.js';
import { flowStation } from './flow.js';
import { DEFAULT_ECONOMICS } from '../economics.js';
import { lossPricesOf } from '../losses.js';
import { perUnit } from '../plain-words.js';

export interface FinanceFields {
  /** цена единицы (визита) */
  unitCost: number;
  /** цена задержки: за 1 заявку в очереди за единицу времени */
  delayCostRate: number;
  /** цена сбоя: за 1 потерянную заявку */
  failureCost: number;
  /** лимит одобрения (деньги); null — не задан */
  approvalLimit: number | null;
  /** разделение обязанностей; null — не задано */
  sod: boolean | null;
  /** какие из наследуемых полей взяты из EconomicsSpec, а не с узла */
  inherited: { unitCost: boolean; delayCostRate: boolean; failureCost: boolean };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function financeFieldsFor(input: LayerInput, id: string): FinanceFields {
  const f = input.values[layerKey(input.systemId, 'finance', id)] ?? {};
  const e = input.economics;
  // Фаза 10: переменная, привязанная к полю, главнее поля слоя (слой — «вид поверх переменных»)
  const b = input.bound?.finance[id] ?? {};
  const unit = b.unitCost ?? num(f.unitCost);
  const delay = b.delayCostRate ?? num(f.delayCostRate);
  const fail = b.failureCost ?? num(f.failureCost);
  return {
    unitCost: unit ?? e.costPerVisit,
    delayCostRate: delay ?? e.costOfDelayPerUnitTime,
    // Б-2: цена потерянной — та же, что у потерь экрана денег (losses.ts); свои цены без цены потери → 0 (не оценено)
    failureCost: fail ?? lossPricesOf(input.net, e).perLost ?? 0,
    approvalLimit: num(f.approvalLimit),
    sod: typeof f.sod === 'boolean' ? f.sod : null,
    inherited: { unitCost: unit === null, delayCostRate: delay === null, failureCost: fail === null },
  };
}

/**
 * Цена задержки узла в единицу времени: delayCostRate × Lq (по Литтлу Lq —
 * среднее число заявок в очереди, значит это деньги «за единицу времени»).
 * null — прогона нет или узел не станция прогона.
 */
export function nodeDelayCost(input: LayerInput, id: string): number | null {
  const m = flowStation(input, id);
  if (m === null) return null;
  return financeFieldsFor(input, id).delayCostRate * m.lq;
}

/**
 * Цена сбоев узла: failureCost × abandoned / window — в единицу времени.
 * Если `window` null или ≤ 0 (длительность окна неизвестна), делить не на что:
 * возвращается ПОЛНАЯ цена потерь за прогон (failureCost × abandoned) — единица
 * тогда «за прогон», а не «в единицу времени». Для ранжирования внутри одного
 * прогона это эквивалентно (окно у всех станций общее).
 * null — прогона нет или узел не станция прогона.
 */
export function nodeFailureCost(input: LayerInput, id: string): number | null {
  const m = flowStation(input, id);
  if (m === null) return null;
  const total = financeFieldsFor(input, id).failureCost * (m.abandoned ?? 0);
  const w = input.window;
  return w !== null && w > 0 ? total / w : total;
}

/** Станции сети, присутствующие в прогоне (порядок сети). */
function runStationIds(input: LayerInput): string[] {
  return input.net.stations.map((s) => s.id).filter((id) => flowStation(input, id) !== null);
}

/** Не-число (NaN, ±∞ из битого прогона) — не «самый дорогой», а «нет данных» = 0. */
const finite = (x: number | null): number => (x !== null && Number.isFinite(x) ? x : 0);

/**
 * Ранг узла по метрике (0 — самый дорогой) = сколько узлов СТРОГО дороже.
 * Ничьи делят ранг: одинаковые узлы получают одинаковую зону (ревью Ф-П2 —
 * при порядковом разрешении три одинаковые станции красились red/warn/ok).
 *
 * И5 (замер 06.11: линза «Деньги» на 300 узлах — 354 мс): цены и их убывающие
 * списки считаются ОДИН раз на вход слоёв (как `peopleView`), ранг — двоичным
 * поиском по убывающему списку: число элементов строго больше v. Прежде каждый
 * узел заново пересчитывал цены всех узлов и перебирал их.
 */
interface FinStats { ids: string[]; delay: Map<string, number>; fail: Map<string, number>; delayDesc: number[]; failDesc: number[]; refs: unknown[] }
const finCache = new WeakMap<LayerInput, FinStats>();
/**
 * Ревью И5 (LOW): вход слоёв в приложении неизменяем (buildLayerInput — новый объект на
 * каждое изменение), но тест/код мог бы подменить поле входа на месте. Кэш сверяет ссылки
 * полей, от которых считает; правка ВНУТРИ тех же объектов — нарушение контракта входа.
 */
const finRefs = (i: LayerInput): unknown[] => [i.net, i.stations, i.values, i.economics, i.config, i.bound, i.window];
function finStats(input: LayerInput): FinStats {
  const hit = finCache.get(input);
  const refs = finRefs(input);
  if (hit !== undefined && hit.refs.every((r, k) => r === refs[k])) return hit;
  const ids = runStationIds(input);
  const delay = new Map(ids.map((x) => [x, finite(nodeDelayCost(input, x))]));
  const fail = new Map(ids.map((x) => [x, finite(nodeFailureCost(input, x))]));
  const desc = (m: Map<string, number>): number[] => [...m.values()].sort((p, q) => q - p);
  const st = { ids, delay, fail, delayDesc: desc(delay), failDesc: desc(fail), refs };
  finCache.set(input, st);
  return st;
}
/** Сколько элементов убывающего списка СТРОГО больше v. */
function countGreater(desc: readonly number[], v: number): number {
  let lo = 0, hi = desc.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (desc[mid]! > v) lo = mid + 1; else hi = mid; }
  return lo;
}

export function financeZone(input: LayerInput, id: string): Zone {
  if (flowStation(input, id) === null) return 'none';
  if (input.noPrices === true) return 'none';
  const fs = finStats(input);
  const n = fs.ids.length;
  const share = input.config.finance.topShare;
  const topRed = Math.max(1, Math.ceil(share * n));
  const topWarn = Math.max(1, Math.ceil(2 * share * n));
  const d = fs.delay.get(id) ?? 0;
  const f = fs.fail.get(id) ?? 0;
  const inTop = (k: number): boolean =>
    (d > 0 && countGreater(fs.delayDesc, d) < k) || (f > 0 && countGreater(fs.failDesc, f) < k);
  if (inTop(topRed)) return 'red';
  if (inTop(topWarn)) return 'warn';
  return 'ok';
}

export const fmtMoney = (x: number): string => {
  const sign = x < 0 ? '−' : '';
  return `${sign}$${Math.abs(x).toLocaleString('ru-RU', { maximumFractionDigits: 2 })}`;
};

export function financeSummary(input: LayerInput): LayerFigure[] {
  if (input.stations === null) return [{ label: 'Финансы', value: 'нет прогона' }];
  // UX-аудит 07.11: учебные цены тренажёра показывались фаундеру как его деньги («$26,54» без единой заданной цены)
  const bindErr = input.bound?.errors ?? [];
  // ревью 07.11: ошибка привязки переменной не прячется за «не заданы» (Фаза 10 — не молча)
  const bindLine = bindErr.length > 0 ? [{ label: '⚠ Привязка переменных', value: bindErr.join('; ') }] : [];
  if (input.noPrices === true) return [{ label: 'Цены', value: 'не заданы' }, ...bindLine];
  const ids = runStationIds(input);
  let total = 0;
  let top: { id: string; v: number } | null = null;
  for (const id of ids) {
    const v = (nodeDelayCost(input, id) ?? 0) + (nodeFailureCost(input, id) ?? 0);
    total += nodeDelayCost(input, id) ?? 0;
    if (top === null || v > top.v) top = { id, v };
  }
  const red = ids.filter((id) => financeZone(input, id) === 'red').length;
  return [
    // ревью-2: та же единица, что в линзе узла («/ч» или «в ед. времени»)
    { label: `Цена задержки${perUnit(input.net.costs?.unitsPerWeek)}`, value: fmtMoney(total) },
    { label: 'Самый дорогой узел', value: top === null || top.v <= 0 ? '—' : `${top.id} (${fmtMoney(top.v)})` },
    { label: 'В красной зоне', value: String(red) },
    // Фаза 10: привязка переменной не взята — видно, почему (не молча откатились на поле слоя)
    ...bindLine,
  ];
}

export const financeLayer: LayerDef = {
  id: 'finance',
  name: 'Финансы',
  color: 'var(--layer-finance, #1f9d55)',
  stages: [2],
  status: 'active',
  targets: ['node'],
  summary: financeSummary,
  zone: financeZone,
};

/**
 * UX-аудит 07.11: заданы ли цены вообще. Без своих цен у узлов и при нетронутой учебной экономике (DEFAULT_ECONOMICS —
 * цены, подобранные под задачи тренажёра) суммы в «Деньгах» — не деньги этого бизнеса: показываем «цены не заданы».
 */
// Б-2: цена потерянной = выручка + цена потери → выручка тоже цена слоя
export const FINANCE_ECONOMICS_KEYS = ['costPerVisit', 'costOfDelayPerUnitTime', 'lostPenalty', 'revenuePerUnit'] as const;

export function pricesSet(input: LayerInput): boolean {
  const own = input.net.stations.some((s) => {
    const f = input.values[layerKey(input.systemId, 'finance', s.id)] ?? {};
    const b = input.bound?.finance[s.id] ?? {};
    return num(f.unitCost) !== null || num(f.delayCostRate) !== null || num(f.failureCost) !== null
      || b.unitCost !== undefined || b.delayCostRate !== undefined || b.failureCost !== undefined;
  });
  if (own) return true;
  // ревью 07.11: только цены, которые слой читает (financeFieldsFor); «обещание ≤», цена прибора — не они
  const e = input.economics;
  // Б-2: своя цена потерянной в таблице цен сети — тоже цена слоя
  return input.net.costs?.perLost !== undefined || FINANCE_ECONOMICS_KEYS.some((k) => e[k] !== DEFAULT_ECONOMICS[k]);
}
