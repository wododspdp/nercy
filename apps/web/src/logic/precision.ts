/**
 * «Калькулятор» (владелец 11–12.11: «стабильно и безальтернативно»): одни вводные — одно число.
 *
 * Замер 12.11 (5 повторов, окно 8000): тот же сид — бит-в-бит, но СМЕНА СИДА двигала главное число мастерской
 * на 8,8% (p95 27,5…30,0 ч) — на экране был бы то один ответ, то другой. Поэтому:
 *  1. прогон сам добирает повторы, пока главные числа не перестанут зависеть от сида (точность ±1% по 95%-му
 *     интервалу) — до потолка повторов и событий; не дотянул — так и сказано;
 *  2. число печатается только теми знаками, которые держатся при смене сида (единица округления ≥ 2·полуширина).
 * Повторы добавляются с продолжением номеров (тот же сид → те же повторы), значит повтор по выгрузке (сид + число
 * повторов в шапке) даёт тот же результат.
 */
import { tCritical95 } from '@ops/analytic';
import { quantileSorted } from '@ops/core';

/**
 * М1 / Б-382: меньше стольких наблюдений ожидания на шаге за весь прогон — шаг «редкий»: «Сводка» не называет его
 * «дольше всего ждут», добор точности за ним не гонится. 20 — тот же порог, что `STATION_TAIL_MIN` у таблицы шагов
 * (ниже p95 совпадает с максимумом, среднее — горстка). Одна константа на оба места (`system-headline.ts` её
 * переэкспортирует).
 */
export const HEADLINE_WAIT_MIN_OBS = 20;

/** цель: полуширина 95%-го интервала ≤ 1% от числа */
export const PRECISION_TARGET = 0.01;
/**
 * Хвост (95 из 100) — ±2%: замер 12.11, мастерская — разброс p95 от повтора к повтору ~12%, на ±1% нужно ~530
 * повторов. Квантиль хвоста по природе точен хуже среднего; ±2% от 30 ч — это ±0,6 ч.
 */
export const PRECISION_TARGET_TAIL = 0.02;
export const targetOf = (key: string): number => (key === 'leadP95' ? PRECISION_TARGET_TAIL : PRECISION_TARGET);
/** потолок повторов, которые прогон добирает сам (и не больше PRECISION_EVENT_CAP событий) */
export const PRECISION_MAX_REPS = 200;
/**
 * Б-3/Б-75 (решение владельца 24.11): потолок повторов ЗАМКОВ точности — мастерская (p95 ±2%) и банк (±1%) за 200
 * повторов дотягивают не на всех сидах. Цель не трогаем; умолчание продукта (UI/CLI) — PRECISION_MAX_REPS.
 * В продукт не подключено: только тесты ставят его через `precisionMaxReps` стора.
 */
export const PRECISION_LOCK_MAX_REPS = 400;
/** Б-8: сколько значащих цифр числа `stableNum` пишет самое большее (при hw → 0). */
export const STABLE_MAX_SIG = 6;
/** потолок событий на весь добор (замер: ~2–4 с) — тяжёлая сеть не повесит вкладку */
export const PRECISION_EVENT_CAP = 20_000_000;
/**
 * Б-75: потолок событий ЗАМКОВ точности — в той же пропорции, что повторы (400/200). Замер 24.11: банк упирался не в
 * 400 повторов, а в 20 млн событий (~70 тыс. на повтор → 287 повторов). В продукт не подключено (стор: `precisionEventCap`).
 */
export const PRECISION_LOCK_EVENT_CAP = 40_000_000;
/**
 * Б-310 (решение владельца 24.11, вариант «а»): потолки МЕДЛЕННОГО замка точности банка — 800 повторов / 80 млн событий
 * (замер 24.11: банку нужно 429…800 повторов на сидах 1–5, ~70 тыс. событий на повтор). Тест — вне общего прогона
 * (`pnpm test:slow`, ~10 мин). В продукт не подключено (стор: `precisionMaxReps` / `precisionEventCap`).
 */
export const PRECISION_LOCK_SLOW_MAX_REPS = 800;
export const PRECISION_LOCK_SLOW_EVENT_CAP = 80_000_000;

export interface MetricPrecision {
  mean: number;
  /** полуширина 95%-го интервала среднего по повторам (абсолютная) */
  hw: number;
  /** hw / масштаб (по умолчанию |mean|) */
  rel: number;
  /** масштаб, к которому отнесена точность (ожидание — к типичному проходу); нет — |mean| */
  scale?: number;
}

export interface RunPrecision {
  reps: number;
  /** самая неточная из главных величин относительно СВОЕЙ цели (excess = rel / цель; ≤ 1 — дотянули) */
  worst: { key: string; rel: number; excess: number };
  met: boolean;
  /** почему не дотянули (потолок повторов / событий) — null, если цель достигнута */
  capped: string | null;
  byKey: Record<string, MetricPrecision>;
}

export function metricPrecision(xs: readonly number[]): MetricPrecision {
  const v = xs.filter((x) => Number.isFinite(x));
  const n = v.length;
  if (n === 0) return { mean: NaN, hw: NaN, rel: NaN };
  const m = v.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean: m, hw: Infinity, rel: Infinity };
  const s2 = v.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1);
  const hw = tCritical95(n - 1) * Math.sqrt(s2 / n);
  return { mean: m, hw, rel: m !== 0 ? hw / Math.abs(m) : hw === 0 ? 0 : Infinity };
}

/** Повтор прогона — только то, что нужно для точности главных чисел. */
export interface PrecisionRep {
  leadP50: number;
  leadP95: number;
  throughput: number;
  /** `served` — наблюдений ожидания на шаге за повтор (Б-382: порог «редкого» шага, как у «Сводки») */
  stations: ReadonlyArray<{ id: string; Wq: number; served?: number }>;
  /** времена прохода повтора — для квантиля ОБЪЕДИНЁННОЙ выборки (его печатает «Сводка») */
  leadTimes?: readonly number[];
}

/**
 * Ревью 87ba3fb №4: «Сводка» печатает квантиль ОБЪЕДИНЁННОЙ выборки, а разброс известен по квантилям повторов.
 * Точность — вокруг напечатанного числа: к полуширине среднего по повторам прибавлена разница «объединённый −
 * средний» (замер: мастерская p95 −0,43%). Оценка консервативная: она не меньше расхождения двух оценок.
 */
function pooledAround(p: MetricPrecision, pooled: number): MetricPrecision {
  if (!Number.isFinite(pooled) || !Number.isFinite(p.mean)) return p;
  const hw = p.hw + Math.abs(pooled - p.mean);
  return { mean: pooled, hw, rel: pooled !== 0 ? hw / Math.abs(pooled) : hw === 0 ? 0 : Infinity };
}

/**
 * Главные числа «Сводки»: время прохода (обычно / 95 из 100), выход, ожидание на шаге, где ждут дольше всех.
 * Шаг для ожидания выбирается по среднему всех повторов — тот же, что назовёт «Сводка».
 */
export function headlinePrecision(reps: readonly PrecisionRep[]): Record<string, MetricPrecision> {
  const out: Record<string, MetricPrecision> = {
    leadP50: metricPrecision(reps.map((r) => r.leadP50)),
    leadP95: metricPrecision(reps.map((r) => r.leadP95)),
    throughput: metricPrecision(reps.map((r) => r.throughput)),
  };
  if (reps.length > 0 && reps.every((r) => r.leadTimes !== undefined)) {
    let n = 0;
    for (const r of reps) n += r.leadTimes!.length;
    const all = new Float64Array(n);
    let k = 0;
    for (const r of reps) for (const x of r.leadTimes!) all[k++] = x;
    all.sort();
    const sorted = Array.from(all);
    if (sorted.length > 0) {
      out.leadP50 = pooledAround(out.leadP50!, quantileSorted(sorted, 0.5));
      out.leadP95 = pooledAround(out.leadP95!, quantileSorted(sorted, 0.95));
    }
  }
  const ids = reps[0]?.stations.map((s) => s.id) ?? [];
  /*
   * Б-382 (решение владельца «а», 24.11): шаг для ожидания — ТОТ ЖЕ, что назовёт «Сводка»: шаг с наблюдениями за
   * весь прогон меньше HEADLINE_WAIT_MIN_OBS — «редкий», главным не выбирается (добор гнался за шагом private reference case с 3
   * наблюдениями за повтор — число, которое «Сводка» и не печатает). Все шаги редкие или числа наблюдений нет — как
   * раньше (у «Сводки» так же: NaN < порога ложно).
   */
  let best: { id: string; p: MetricPrecision } | null = null;
  let bestThin: { id: string; p: MetricPrecision } | null = null;
  for (const id of ids) {
    const at = reps.map((r) => r.stations.find((s) => s.id === id));
    const p = metricPrecision(at.map((s) => s?.Wq ?? NaN));
    if (!(Number.isFinite(p.mean) && p.mean > 0)) continue;
    const obs = at.reduce((a, s) => a + (s?.served ?? NaN), 0);
    if (obs < HEADLINE_WAIT_MIN_OBS) { if (bestThin === null || p.mean > bestThin.p.mean) bestThin = { id, p }; }
    else if (best === null || p.mean > best.p.mean) best = { id, p };
  }
  if (best === null) best = bestThin;
  /*
   * Замер 12.11 (клиника): ожидание 0,1 ч при проходе 0,42 ч — ±1% от САМОГО ожидания не набиралось и за 100
   * повторов, хотя для ответа это сотые доли часа. Точность ожидания — от МАСШТАБА времени системы (типичный
   * проход), а не от самого ожидания: «0,1 ч ± 0,004» — уже ответ.
   */
  if (best !== null) {
    const scale = Math.max(best.p.mean, Number.isFinite(out.leadP50!.mean) ? out.leadP50!.mean : 0);
    out[`wq:${best.id}`] = { ...best.p, rel: scale > 0 ? best.p.hw / scale : best.p.rel, scale };
  }
  return out;
}

export function worstOf(byKey: Record<string, MetricPrecision>): { key: string; rel: number; excess: number } {
  let worst = { key: '', rel: 0, excess: 0 };
  for (const [key, p] of Object.entries(byKey)) {
    const rel = Number.isNaN(p.rel) ? 0 : p.rel; // NaN — величины нет вовсе (никто не дошёл): точность не про неё
    const excess = rel / targetOf(key);
    if (excess > worst.excess) worst = { key, rel, excess };
  }
  return worst;
}

/**
 * Сколько всего повторов нужно, чтобы дотянуть до цели (оценка по √R), с запасом 20%; не меньше удвоения
 * шага +5 и не больше потолка. Детерминированно: зависит только от уже посчитанных повторов.
 */
/**
 * Меньше 10 повторов — точность не объявляется: по 5 повторам сама оценка разброса гуляет ~±50% (замер 12.11: склад
 * «дотягивал» за 5, а выход у соседних сидов расходился на 2,7%).
 */
export const PRECISION_MIN_REPS = 10;

export function nextReps(current: number, excess: number, maxReps: number): number {
  if (current < PRECISION_MIN_REPS) return Math.min(maxReps, Math.max(PRECISION_MIN_REPS, excess > 1 && Number.isFinite(excess) ? Math.ceil(current * excess ** 2 * 1.2) : PRECISION_MIN_REPS));
  if (!(excess > 1)) return current;
  const need = Number.isFinite(excess) ? Math.ceil(current * excess ** 2 * 1.2) : current * 2;
  return Math.min(maxReps, Math.max(current + 5, need));
}

/** Потолок повторов по событиям: на сколько повторов хватит PRECISION_EVENT_CAP при данной цене одного. */
export function maxRepsByEvents(eventsPerRep: number, floor: number, maxReps: number = PRECISION_MAX_REPS, eventCap: number = PRECISION_EVENT_CAP): number {
  if (!(eventsPerRep > 0)) return maxReps;
  return Math.max(floor, Math.min(maxReps, Math.floor(eventCap / eventsPerRep)));
}

/**
 * Шаг округления — наименьшая степень 10, не меньше `min` (то есть от min до 10·min).
 * Владелец 16.11, дважды:
 *  1) было «ряд 1–2–5, не меньше min» — при шаге 2 p95 29,00 печаталось «28», 29,01 — «30», рядом «Подробно: 29,0»:
 *     шаг 2 или 5 печатает целое, не совпадающее с обычным округлением значения, — читается как ошибка;
 *  2) ревью `bcd579d`: «ближайшая степень 10» давала шаг МЕНЬШЕ 2·hw (до 0,63·hw) — ожидание мастерской печаталось
 *     3,9 / 4,0 / 4,1 на разных сидах. Выбор владельца: только степени 10 И шаг ≥ 2·hw (p95 29 → «30» — честнее).
 * Точные степени 10 — сами себе шаг: `Math.log10` в V8 точен на 1e-20…1e20 (проверено 16.11), поправка не нужна.
 */
export function roundingUnit(min: number): number {
  return 10 ** Math.ceil(Math.log10(min));
}

/**
 * Полуширина, по которой выбираются знаки. Замер 12.11: знаки от ФАКТИЧЕСКОЙ полуширины прыгали между сидами
 * («0,8» ↔ «0,82») — шум выбирал формат. Поэтому при достигнутой цели знаки — от ЦЕЛИ (±1% масштаба) и зависят
 * только от самого числа; не дотянули — от фактической (честно грубее).
 */
export function displayHw(p: MetricPrecision | undefined, met: boolean, key: string): number | undefined {
  if (p === undefined || !Number.isFinite(p.mean)) return undefined;
  const scale = p.scale ?? Math.abs(p.mean);
  return met ? targetOf(key) * scale : p.hw;
}

/**
 * Число теми знаками, что держатся при смене сида: шаг округления — степень 10, не меньше 2·hw.
 * Без оценки точности — как раньше (1 знак).
 */
export function stableNum(x: number, hw: number | undefined, fallbackDigits = 1): string {
  if (!Number.isFinite(x)) return '—';
  if (hw === undefined || !(hw > 0) || !Number.isFinite(hw)) {
    return x.toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : fallbackDigits, minimumFractionDigits: 0 });
  }
  let unit = roundingUnit(2 * hw);
  let digits = Math.max(0, -Math.floor(Math.log10(unit) + 1e-9));
  /*
   * Б-8: hw → 0 (повторы совпали до шума плавающей точки) давал шаг 1e-17 и десятки знаков, а hw < 5e-101 —
   * RangeError у toLocaleString (больше 100 знаков). Точность лучше STABLE_MAX_SIG значащих цифр числа не пишется:
   * шаг не мельче 10^(порядок − SIG + 1). Обычные полуширины (≥ 1e-6 от числа) этой границы не касаются.
   */
  const ax = Math.abs(x);
  const capDigits = ax > 0 ? Math.max(0, STABLE_MAX_SIG - 1 - Math.floor(Math.log10(ax))) : STABLE_MAX_SIG;
  if (digits > capDigits) { digits = capDigits; unit = 10 ** -capDigits; }
  /*
   * М1 (сквозная private reference case 24.11, решение владельца «4,3 ч, а не 0»): шум больше самого числа (шаг 10 у ожидания
   * 4,34) — округление стирало ВСЕ значащие цифры, и ненулевое печаталось «0». Шаг крупнее числа — две значащие
   * цифры: число ненадёжно, но не ноль (ненадёжность называет точность прогона).
   */
  if (ax > 0 && unit > ax) {
    unit = 10 ** (Math.floor(Math.log10(ax)) - 1);
    digits = Math.max(0, -Math.floor(Math.log10(unit) + 1e-9));
  }
  const v = Math.round(x / unit) * unit;
  // нули в конце пишутся: «0,10» и «0,09» — одна точность; «0,1» рядом с «0,09» читалось как разная
  return v.toLocaleString('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

/**
 * Итог добора: цель достигнута, только если худшая величина в пределах своей цели И повторов не меньше 10
 * (по меньшему числу сама оценка разброса ненадёжна — тяжёлая сеть, упёршаяся в потолок событий, «точной» не
 * объявляется). Не дотянули — названа причина.
 */
export function precisionVerdict(reps: number, byKey: Record<string, MetricPrecision>, cap: number, maxReps: number = PRECISION_MAX_REPS): RunPrecision {
  const worst = worstOf(byKey);
  // ревью 87ba3fb №5: никто не дошёл до выхода — времени прохода нет, «точно» над прочерками было бы ложью
  const nobody = !Number.isFinite(byKey['leadP50']?.mean ?? NaN);
  const met = !nobody && !(worst.excess > 1) && reps >= PRECISION_MIN_REPS;
  return {
    reps, worst, met, byKey,
    capped: met ? null : nobody ? 'никто не дошёл до выхода — мерить нечего'
      : cap < maxReps ? `сеть тяжёлая — потолок ${cap} повторов по событиям` : `потолок ${maxReps} повторов`,
  };
}

/** «точность ±1%» словами — для подписи прогона. */
export function precisionNote(p: RunPrecision): string {
  const pctTxt = (r: number): string => `${r < 0.001 ? '<0,1' : (Math.ceil(r * 1000) / 10).toLocaleString('ru-RU')}%`;
  if (p.met) return `точность главных чисел — в пределах цели ±1% (хвост ±2%), ${p.reps} повторов`;
  return `точность ±${pctTxt(p.worst.rel)} — цель ±${targetOf(p.worst.key) * 100}% не достигнута: ${p.capped ?? 'потолок'} (${p.reps} повторов)`;
}
