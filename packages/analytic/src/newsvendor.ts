/**
 * Newsvendor + EOQ (задачник, Ф9). Закрытые формы — точный чек.
 * Источник: Cachon & Terwiesch, Matching Supply with Demand.
 */

/** Критический фрактиль: Cu / (Cu + Co). */
export function criticalFractile(underageCost: number, overageCost: number): number {
  if (underageCost < 0 || overageCost < 0) throw new Error('newsvendor: cost ≥ 0');
  const denom = underageCost + overageCost;
  if (denom === 0) throw new Error('newsvendor: Cu+Co должно быть > 0');
  return underageCost / denom;
}

/** Обратная функция нормального распределения (Acklam). Для normal-newsvendor. */
export function normInv(p: number): number {
  if (p <= 0 || p >= 1) {
    if (p === 0) return -Infinity;
    if (p === 1) return Infinity;
    throw new Error('normInv: p в (0,1)');
  }
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pLow = 0.02425;
  const pHigh = 1 - pLow;
  let q: number, r: number;
  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  } else if (p <= pHigh) {
    q = p - 0.5;
    r = q * q;
    return (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q /
      (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
  } else {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
}

/** Оптимальный заказ при нормальном спросе N(mu, sigma). */
export function newsvendorNormal(mu: number, sigma: number, underageCost: number, overageCost: number): number {
  const cf = criticalFractile(underageCost, overageCost);
  return mu + sigma * normInv(cf);
}

/** EOQ: sqrt(2·D·K / h). D — годовой спрос, K — стоимость заказа, h — стоимость хранения ед./год. */
export function eoq(demand: number, orderCost: number, holdingCost: number): number {
  if (demand <= 0 || orderCost <= 0 || holdingCost <= 0) throw new Error('eoq: параметры > 0');
  return Math.sqrt((2 * demand * orderCost) / holdingCost);
}
