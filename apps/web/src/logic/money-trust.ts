/**
 * U3-П1 (этап 7, критерий 3 «ни одного вывода без интервала и источника»): деньги прогона — с интервалом и источником
 * каждого входного числа.
 *
 *   • Интервал по ПОВТОРАМ — 95 % t-интервал среднего по репликациям (тот же, что у остальных чисел страницы).
 *   • Интервал по ВИЛКАМ ЦЕН — цены и ставки движок не читает: деньги на краю вилки пересчитываются на ТЕХ ЖЕ
 *     повторах (без нового прогона). Деньги линейны по каждой цене отдельно (выручка = цена × доехавшие, ФОТ = ставка ×
 *     часы, …), поэтому совместные края — сумма сдвигов по одному: нижний край — Σ отрицательных сдвигов, верхний —
 *     Σ положительных (это и есть углы «все вилки сразу» для линейной функции; проверено тестом на кейсе).
 *   • Источник — из метки числа (`net.params`): замер / журнал / интервью / документ / эксперт / допущение; цены,
 *     которых нет в файле, — «учебная цена тренажёра». Неизмеренное число без вилки — «допущение без вилки»: интервал
 *     по нему не посчитан, и сумма помечается словами «держится на допущениях», а не печатается голой точкой.
 *
 * Ничего не симулирует; LLM здесь ничего не считает.
 */
import type { RunResult } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import { evaluateRunEconomics, economicsOf, DEFAULT_ECONOMICS, moneyIn, type EconomicsResult, type EconomicsSpec } from './economics.js';
import { paramValue, withParam, PRICE_WORD, markOwnerWord, type PriceKey } from './param-marks.js';
import { meaningOf, type MarkSource } from '../contract/migrate.js';
import { markablePaths } from './assumptions.js';
import { estOf, type Est } from './owner-page.js';
import { numWord } from './robustness.js';

/** Цены спеки экрана денег, которые входят в прибыль (`sloLeadTime` — обещание, не цена). */
const SPEC_PRICES = ['revenuePerUnit', 'costPerServer', 'costPerBufferSlot', 'costOfDelayPerUnitTime', 'slaBreachPenalty', 'costPerVisit', 'lostPenalty'] as const satisfies ReadonlyArray<keyof EconomicsSpec & PriceKey>;

export type MoneySource = MarkSource | 'training';

/** Источник словами — для отчёта аналитика и страницы. */
export const MONEY_SOURCE_WORD: Record<MoneySource, string> = {
  measurement: 'замер', log: 'по журналу', interview: 'со слов сотрудников', document: 'по документам', expert: 'оценка специалиста',
  assumed: 'допущение', unset: 'допущение, источник не указан', training: 'учебная цена тренажёра — не деньги бизнеса',
};

export interface MoneyInput {
  path: string;
  /** что это словами («выручка с заявки», «ставка человека «Мастер»») */
  what: string;
  value: number;
  source: MoneySource;
  /** вилка из метки; null — вилки нет */
  lo: number | null;
  hi: number | null;
  /** замер или журнал (подтверждено) — не допущение */
  measured: boolean;
}

/** Деньги, у которых считается интервал. */
export const MONEY_FIELDS = ['revenue', 'totalCost', 'payroll', 'profit', 'losses'] as const;
export type MoneyField = (typeof MONEY_FIELDS)[number];
const pick = (e: EconomicsResult, f: MoneyField): number => (f === 'payroll' ? e.serverCost : f === 'losses' ? e.losses.total : e[f]);

export interface MoneyBand {
  field: MoneyField;
  mean: number;
  /** 95 % по повторам; null — повторов < 2 */
  noise: { lo: number; hi: number } | null;
  /** края по вилкам цен (все вилки сразу, линейно); null — ни у одного входа, двигающего это число, вилки нет */
  ranges: { lo: number; hi: number } | null;
  /** пути входов, которые двигают это число (сдвиг ≠ 0 при цене 0 против своей) */
  inputs: string[];
  /** из них — неизмеренные без вилки (сумма по ним — допущение) */
  assumedNoRange: string[];
  /** из них — учебные цены */
  training: string[];
}

export interface MoneyTrust {
  currency: string;
  replications: number;
  inputs: MoneyInput[];
  bands: MoneyBand[];
  method: string;
}

interface Variant { net: SandboxNet; spec: EconomicsSpec }

/** Деньги на повторах при данном (сеть, цены) — средние полей и значения по повторам. */
function evalAll(v: Variant, reps: readonly RunResult[], warmup: number): Record<MoneyField, number[]> {
  const out = Object.fromEntries(MONEY_FIELDS.map((f) => [f, [] as number[]])) as unknown as Record<MoneyField, number[]>;
  for (const r of reps) {
    const e = evaluateRunEconomics(v.net, r, v.spec, warmup);
    for (const f of MONEY_FIELDS) out[f].push(pick(e, f));
  }
  return out;
}
const mean = (xs: readonly number[]): number => (xs.length === 0 ? NaN : xs.reduce((a, b) => a + b, 0) / xs.length);

/** Сеть и спека с числом `path` = `value` (цена спеки — и в файле, если она там своя). */
function at(net: SandboxNet, spec: EconomicsSpec, path: string, value: number): Variant {
  const k = /^costs\.(.+)$/.exec(path)?.[1] as (typeof SPEC_PRICES)[number] | undefined;
  if (k !== undefined && (SPEC_PRICES as readonly string[]).includes(k)) {
    const own = typeof net.costs?.[k] === 'number';
    return { net: own ? withParam(net, path, value) : net, spec: { ...spec, [k]: value } };
  }
  return { net: withParam(net, path, value), spec };
}

/** Входные числа денег модели: цены спеки (свои и учебные), цена потери и часа ожидания, ставки, цены вызова агента. */
export function moneyInputs(net: SandboxNet): MoneyInput[] {
  const spec = economicsOf(net);
  const out: MoneyInput[] = [];
  const own = (path: string, what: string, value: number): void => {
    const m = net.params?.[path];
    const mo = meaningOf(net, path);
    const source = mo.source;
    out.push({
      path, what, value, source,
      lo: m?.lo !== undefined && m.hi !== undefined ? Math.min(m.lo, m.hi) : null,
      hi: m?.lo !== undefined && m.hi !== undefined ? Math.max(m.lo, m.hi) : null,
      measured: source === 'measurement' || source === 'log' || mo.status === 'confirmed',
    });
  };
  for (const k of SPEC_PRICES) {
    const path = `costs.${k}`;
    if (typeof net.costs?.[k] === 'number') own(path, PRICE_WORD[k], net.costs[k]!);
    else if (spec[k] !== 0) out.push({ path, what: PRICE_WORD[k], value: DEFAULT_ECONOMICS[k], source: 'training', lo: null, hi: null, measured: false });
  }
  if (typeof net.costs?.perLost === 'number') own('costs.perLost', PRICE_WORD.perLost, net.costs.perLost);
  for (const [cls, v] of Object.entries(net.costs?.waitPerHour ?? {})) own(`costs.waitPerHour.${cls}`, cls === '*' ? 'цена часа ожидания' : `цена часа ожидания «${cls}»`, v);
  for (const p of markablePaths(net)) {
    if (!/\.(rate|costPerCall)$/.test(p)) continue;
    const v = paramValue(net, p);
    if (v === undefined || !Number.isFinite(v)) continue;
    const w = markOwnerWord(net, p);
    own(p, `${w.word} — ${w.owner}`, v);
  }
  return out;
}

/**
 * Деньги прогона с интервалами: по повторам и по вилкам входов; у каждой суммы — какие входы её двигают и какие из
 * них допущения без вилки или учебные цены.
 */
export function moneyTrust(net: SandboxNet, reps: readonly RunResult[], warmup: number): MoneyTrust {
  const spec = economicsOf(net);
  const inputs = moneyInputs(net);
  const base = evalAll({ net, spec }, reps, warmup);
  const nominal = Object.fromEntries(MONEY_FIELDS.map((f) => [f, mean(base[f])])) as Record<MoneyField, number>;
  const moves = new Map<string, Record<MoneyField, boolean>>();
  const shifts = new Map<string, { lo: Record<MoneyField, number>; hi: Record<MoneyField, number> }>();
  for (const x of inputs) {
    // двигает ли вход сумму: цена 0 против своей (деньги линейны по цене — сдвиг 0 только если вход не участвует)
    let zero: Record<MoneyField, number[]>;
    // ревью U3-П1 (M5): цена уже 0 — сравнивать с краем вилки (или 1), иначе «не двигает» и вилка теряется
    const probe = x.value !== 0 ? 0 : x.hi !== null && x.hi !== 0 ? x.hi : 1;
    try { zero = evalAll(at(net, spec, x.path, probe), reps, warmup); } catch { continue; }
    moves.set(x.path, Object.fromEntries(MONEY_FIELDS.map((f) => [f, Math.abs(mean(zero[f]) - nominal[f]) > 1e-9 * Math.max(1, Math.abs(nominal[f]))])) as Record<MoneyField, boolean>);
    if (x.lo === null || x.hi === null) continue;
    try {
      const lo = evalAll(at(net, spec, x.path, x.lo), reps, warmup);
      const hi = evalAll(at(net, spec, x.path, x.hi), reps, warmup);
      shifts.set(x.path, {
        lo: Object.fromEntries(MONEY_FIELDS.map((f) => [f, mean(lo[f]) - nominal[f]])) as Record<MoneyField, number>,
        hi: Object.fromEntries(MONEY_FIELDS.map((f) => [f, mean(hi[f]) - nominal[f]])) as Record<MoneyField, number>,
      });
    } catch { /* край не применился — вилка этого входа в интервал не идёт (входит в «без вилки») */ }
  }
  const bands: MoneyBand[] = MONEY_FIELDS.map((field) => {
    const used = inputs.filter((x) => moves.get(x.path)?.[field] === true);
    const ranged = used.filter((x) => shifts.has(x.path));
    let lo = 0; let hi = 0;
    for (const x of ranged) {
      const s = shifts.get(x.path)!;
      lo += Math.min(0, s.lo[field], s.hi[field]);
      hi += Math.max(0, s.lo[field], s.hi[field]);
    }
    const e: Est | null = estOf(base[field]);
    return {
      field, mean: nominal[field],
      noise: e !== null && Number.isFinite(e.lo) && Number.isFinite(e.hi) ? { lo: e.lo, hi: e.hi } : null,
      ranges: ranged.length === 0 ? null : { lo: nominal[field] + lo, hi: nominal[field] + hi },
      inputs: used.map((x) => x.path),
      assumedNoRange: used.filter((x) => !x.measured && x.source !== 'training' && !shifts.has(x.path)).map((x) => x.path),
      training: used.filter((x) => x.source === 'training').map((x) => x.path),
    };
  });
  const currency = net.costs?.currency !== undefined && net.costs.currency.trim() !== '' ? net.costs.currency : '$';
  return {
    currency, replications: reps.length, inputs, bands,
    method: 'интервал по повторам — 95 % (t) среднего по репликациям; по вилкам цен — деньги пересчитаны на тех же повторах на краях вилки каждой цены; совместные края — сумма сдвигов по одному (деньги линейны по каждой цене)',
  };
}

const FIELD_WORD: Record<MoneyField, string> = { revenue: 'Выручка', totalCost: 'Затраты', payroll: 'ФОТ', profit: 'Прибыль', losses: 'Потери' };

/** Строки раздела денег отчёта аналитика: сумма — интервал по повторам, по вилкам цен; источники входов. */
export function moneyTrustLines(t: MoneyTrust, fields: readonly MoneyField[] = ['revenue', 'totalCost', 'payroll', 'profit', 'losses']): string[] {
  // мелкие цены (0,2 за визит) округление до рубля превратило бы в «0» — до 4 значащих
  const m = (x: number): string => (Math.abs(x) >= 100 || x === 0 ? moneyIn(x, t.currency) : `${numWord(x)} ${t.currency}`);
  const L: string[] = [];
  for (const f of fields) {
    const b = t.bands.find((x) => x.field === f);
    if (b === undefined || (b.inputs.length === 0 && b.mean === 0)) continue;
    const noise = b.noise === null ? 'разброс по повторам неизвестен (повторов меньше 2)'
      : b.noise.lo === b.noise.hi ? `по повторам (${t.replications}) не меняется`
        : `по повторам (95 %, ${t.replications}) от ${m(b.noise.lo)} до ${m(b.noise.hi)}`;
    const rng = b.ranges !== null ? `; по вилкам цен от ${m(b.ranges.lo)} до ${m(b.ranges.hi)}` : '';
    const weak = [
      ...(b.assumedNoRange.length > 0 ? [`допущение без вилки — ${b.assumedNoRange.join(', ')}`] : []),
      ...(b.training.length > 0 ? [`учебная цена — ${b.training.join(', ')}`] : []),
    ];
    const tail = weak.length > 0 ? `; ⚠ держится на допущениях (по ним интервала нет): ${weak.join('; ')}` : '';
    L.push(`${FIELD_WORD[f]} ≈ ${m(b.mean)}: ${noise}${rng}${tail}.`);
  }
  const used = new Set(t.bands.filter((b) => fields.includes(b.field)).flatMap((b) => b.inputs));
  const src = t.inputs.filter((x) => used.has(x.path));
  if (src.length > 0) {
    L.push(`Откуда цены: ${src.map((x) => `${x.what} ${m(x.value)} (${x.path}) — ${MONEY_SOURCE_WORD[x.source]}${x.lo !== null && x.hi !== null ? `, вилка ${m(x.lo)}…${m(x.hi)}` : x.measured || x.source === 'training' ? '' : ', вилки нет'}`).join('; ')}.`);
  }
  return L;
}
