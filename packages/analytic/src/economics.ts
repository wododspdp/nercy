/**
 * Ф24 — юнит-экономика: замкнутые формы.
 *
 * Пока SLO был жёстким гейтом pass/fail, выигрышная стратегия была вырожденной:
 * «взять минимум серверов, лишь бы прошло». Настоящий выбор появляется, когда
 * ожидание СТОИТ денег: тогда у стоимости есть минимум, а не только граница.
 *
 * ЭТАЛОН для DES (инвариант проекта: числа — отсюда и из движка, не из LLM).
 */
import { mmc } from './queues.js';

/**
 * Множитель ожидания `ρ/(1−ρ)` — то, из-за чего «загрузим до упора» разоряет.
 * При ρ=0.5 он равен 1, при ρ=0.95 — 19: компонента задержки растёт в 19 раз,
 * а не в 1.9, как подсказывает линейная интуиция.
 */
export function waitingMultiplier(rho: number): number {
  if (!(rho >= 0)) throw new Error(`waitingMultiplier: ρ должна быть ≥0, получено ${rho}`);
  if (rho >= 1) return Number.POSITIVE_INFINITY;
  return rho / (1 - rho);
}

/**
 * Себестоимость одной заявки как функция загрузки (M/M/1-приближение):
 * `C(ρ) = k/(ρ·μ) + h·ρ/(μ·(1−ρ))`
 * — первый член: мощность, размазанная по заявкам (падает с ростом ρ),
 * — второй: цена ожидания (гипербола).
 * `k` — цена единицы мощности за единицу времени, `h` — цена ожидания заявки.
 */
export function unitCostAtUtilization(rho: number, mu: number, k: number, h: number): number {
  if (!(mu > 0)) throw new Error('unitCostAtUtilization: требуется mu>0');
  if (!(rho > 0)) throw new Error('unitCostAtUtilization: требуется rho>0');
  if (rho >= 1) return Number.POSITIVE_INFINITY;
  return k / (rho * mu) + (h * rho) / (mu * (1 - rho));
}

/**
 * Оптимальная загрузка из ЦЕН, а не из привычки: `(1−ρ*)/ρ* = √(h/k)`,
 * откуда `ρ* = 1/(1 + √(h/k))`. Дороже ожидание — ниже оптимальная загрузка.
 *
 * ⚠ В ресёрче v5 эта формула была записана с лишним `μ`; μ сокращается —
 * оптимум зависит ТОЛЬКО от отношения цен.
 */
export function optimalUtilization(h: number, k: number): number {
  if (!(k > 0)) throw new Error('optimalUtilization: требуется k>0');
  if (!(h >= 0)) throw new Error('optimalUtilization: требуется h≥0');
  return 1 / (1 + Math.sqrt(h / k));
}

/**
 * Квадратно-корневой штат: `c* ≈ R + β·√R`, где `R = λ/μ` — предложенная нагрузка
 * (Halfin & Whitt, 1981). Запас растёт как КОРЕНЬ из нагрузки — это математическая
 * форма выгоды объединения: вдвое больший поток требует не вдвое большего запаса.
 */
export function squareRootStaffing(R: number, beta: number): number {
  if (!(R > 0)) throw new Error('squareRootStaffing: требуется R>0');
  return R + beta * Math.sqrt(R);
}

/* ─────────────────── Ф41: окупаемость разового вложения ─────────────────── */

export type PaybackKind = 'immediate' | 'periods' | 'uncertain' | 'never';

export interface PaybackResult {
  kind: PaybackKind;
  /**
   * Срок окупаемости в единицах времени модели. `Infinity` — не окупается.
   * Считается по ТОЧЕЧНОЙ выгоде, поэтому в отрыве от `range` показывать его
   * нельзя: это то же самое «точка с видом факта», против которого писался блок A.
   */
  periods: number;
  /**
   * Срок на границах выгоды. `lo` соответствует БОЛЬШЕЙ выгоде (окупится быстрее),
   * `hi` — меньшей. Если на нижней границе выгода неположительна, `hi = Infinity`:
   * при таком исходе вложение не возвращается вообще.
   */
  range?: { lo: number; hi: number };
}

/**
 * Простая окупаемость: `разовая цена ÷ выгода за единицу времени`.
 *
 * СОЗНАТЕЛЬНО без дисконтирования — NPV/EAC это Ф38. Здесь ровно то, что
 * написано, и называется так же.
 *
 * Три границы, каждая из которых в наивной реализации врёт:
 * 1. Выгода ≤ 0 → срок не «отрицательный» и не «бесконечный по формуле», а
 *    отдельное состояние `never`: деление дало бы −5, и это читалось бы как
 *    «окупилось пять периодов назад».
 * 2. Нулевая цена → `immediate`, а не деление на ноль (Infinity).
 * 3. Интервал выгоды, накрывающий ноль → `uncertain`: точка ещё считается, но
 *    верхняя граница срока — бесконечность, и артефакт обязан это показать,
 *    а не усреднять.
 */
export function paybackPeriod(
  capex: number,
  gainPerPeriod: number,
  gainBounds?: { lo: number; hi: number },
): PaybackResult {
  if (!Number.isFinite(capex) || capex < 0) {
    throw new Error(`paybackPeriod: разовая цена должна быть конечной и ≥0, получено ${capex}`);
  }
  if (!Number.isFinite(gainPerPeriod)) {
    throw new Error(`paybackPeriod: выгода за период должна быть конечной, получено ${gainPerPeriod}`);
  }
  if (gainBounds && gainBounds.lo > gainBounds.hi) {
    throw new Error(`paybackPeriod: границы выгоды перепутаны (lo=${gainBounds.lo} > hi=${gainBounds.hi})`);
  }
  // порядок проверок значим: «бесплатно, но убыточно» — это НЕ «окупается сразу»
  if (gainPerPeriod <= 0) return { kind: 'never', periods: Number.POSITIVE_INFINITY };
  if (capex === 0) {
    /**
     * Возвращать нечего — но «окупается сразу» не должно стирать тот факт, что при
     * неблагоприятном исходе выгоды может не быть вовсе (ревью Ф41, M-13). Границы
     * несём дальше, чтобы отчёт мог это показать.
     */
    const uncertain = gainBounds !== undefined && gainBounds.lo <= 0;
    return {
      kind: 'immediate',
      periods: 0,
      ...(uncertain ? { range: { lo: 0, hi: Number.POSITIVE_INFINITY } } : {}),
    };
  }

  const periods = capex / gainPerPeriod;
  if (!gainBounds) return { kind: 'periods', periods };

  const lo = gainBounds.hi > 0 ? capex / gainBounds.hi : Number.POSITIVE_INFINITY;
  const hi = gainBounds.lo > 0 ? capex / gainBounds.lo : Number.POSITIVE_INFINITY;
  return {
    kind: gainBounds.lo > 0 ? 'periods' : 'uncertain',
    periods,
    range: { lo, hi },
  };
}

export interface StaffingEconomics {
  /** оптимальное число серверов по деньгам */
  servers: number;
  /** стоимость в оптимуме за единицу времени */
  cost: number;
  /** загрузка в оптимуме */
  rho: number;
  /** во сколько β√R укладывается фактический запас (сверка с Halfin–Whitt) */
  beta: number;
  /** минимальное число серверов, при котором система вообще устойчива */
  minStable: number;
}

/**
 * Экономический оптимум числа серверов ТОЧНЫМ перебором по M/M/c:
 * `cost(c) = c·costPerServer + costOfWaiting·Lq(c)`.
 *
 * Перебор, а не формула, СОЗНАТЕЛЬНО: `c* ≈ R + β√R` — асимптотика, и в ресёрче v5
 * уже был случай, когда β подбирали по трём точкам и получали не тот ответ.
 * Здесь эталон точный в рамках M/M/c, а `beta` возвращается для сверки с теорией.
 */
export function optimalStaffing(
  lambda: number,
  mu: number,
  costPerServer: number,
  costOfWaitingPerUnitTime: number,
  maxServers?: number,
): StaffingEconomics {
  if (!(lambda > 0) || !(mu > 0)) throw new Error('optimalStaffing: требуются lambda>0 и mu>0');
  // ревью Ф24 (M-3): цены не проверялись, и при costPerServer=0 функция возвращала
  // ПОТОЛОК перебора (servers=cap), выдавая границу за оптимум
  if (!(costPerServer > 0)) throw new Error('optimalStaffing: costPerServer должен быть > 0 (иначе оптимум — бесконечность серверов)');
  if (!(costOfWaitingPerUnitTime >= 0)) throw new Error('optimalStaffing: цена ожидания должна быть ≥ 0');
  const R = lambda / mu;
  const minStable = Math.floor(R) + 1;
  // потолок по умолчанию считается от нагрузки: запас сверх R растёт как √R,
  // поэтому «R + разумный запас» всегда покрывает оптимум
  const cap = maxServers ?? Math.ceil(R + 10 * Math.sqrt(R) + 20);
  let best: StaffingEconomics | null = null;
  for (let c = minStable; c <= cap; c++) {
    const m = mmc(lambda, mu, c);
    const cost = c * costPerServer + costOfWaitingPerUnitTime * m.Lq;
    if (best === null || cost < best.cost) {
      best = { servers: c, cost, rho: m.rho, beta: (c - R) / Math.sqrt(R), minStable };
    } else if (cost > best.cost) {
      break; // стоимость выпуклая по c: дальше только дороже
    }
  }
  if (best === null) throw new Error('optimalStaffing: не нашлось устойчивой конфигурации в пределах maxServers');
  return best;
}
