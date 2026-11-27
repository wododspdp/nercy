/**
 * U3-П4 (этап 8, «слои на узле»): ЦЕНЫ СЛОЁВ в `net.costs` — неформальный обход, деньги по классам (ABC), цикл
 * денег. Здесь только типы и разбор файла (без импортов — `findings-money.ts` зовёт разбор, цикла нет).
 * Не физика: в движок и в хэш сценария не идёт (как весь `net.costs`). Нет ключей — старые прогоны бит-в-бит.
 *
 * Число или вилка `[мин, макс]`: вилка — честное «не знаем точно», в выводе даёт край интервала, а не точку.
 */

/** число или вилка [мин, макс] (мин ≤ макс) */
export type NumOrRange = number | [number, number];

/** один риск обхода: «с вероятностью p на заявку — потеря cost» (штраф, возврат, переделка за свой счёт) */
export interface BypassRisk {
  label: string;
  p: NumOrRange;
  cost: NumOrRange;
}

/**
 * Обход регламента = маршрут модели с меткой пути (`Edge.tag`): «выдал без акта», «позвонил напрямую мимо CRM»,
 * «сделал вне системы». Своё время у обхода — сам маршрут (другой шаг, пропуск шага); здесь — цена риска.
 */
export interface BypassSpec {
  label?: string;
  risks?: BypassRisk[];
  /**
   * Доля обходов, которая ОСТАНЕТСЯ при запрете — уйдёт вне системы (договорятся мимо неё; данных о ней не будет).
   * Нет поля — 0 (допущение «все подчинились» — лучший случай для запрета, сказано в выводе).
   */
  banLeak?: NumOrRange;
}

/** условия оплаты класса: доля предоплаты (при приёме), задержка оплаты после выдачи, доля неоплаты */
export interface PaymentTerms {
  /** доля выручки, полученная предоплатой в момент приёма (0..1) */
  prepay?: number;
  /** задержка оплаты остатка после выдачи, в единицах модели (дебиторка) */
  delay?: NumOrRange;
  /** доля выручки, которая не будет оплачена (безнадёжный долг, 0..1) */
  badDebt?: NumOrRange;
}

export interface MoneyLayersSpec {
  /** обходы по метке пути */
  bypass?: Record<string, BypassSpec>;
  /** выручка с одной ушедшей заявки класса (`*` — общая); сильнее `revenuePerUnit` */
  revenueByClass?: Record<string, number>;
  /** выручка заявки с меткой пути (первая метка по порядку ключей): число или по классу (`*` — общая) */
  revenueByTag?: Record<string, number | Record<string, number>>;
  /** прямые затраты на одну ушедшую заявку класса (материалы, запчасти; `*` — общая) */
  directByClass?: Record<string, number>;
  /** условия оплаты по классу (`*` — общие) */
  payment?: Record<string, PaymentTerms>;
}

export const MONEY_LAYER_KEYS = ['bypass', 'revenueByClass', 'revenueByTag', 'directByClass', 'payment'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finNonNeg = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** число ≥ 0 или вилка [мин, макс]; `max` — верхний предел (доли — 1) */
export function parseNumOrRange(v: unknown, max = Infinity): NumOrRange | undefined {
  if (finNonNeg(v)) return v <= max ? v : undefined;
  if (Array.isArray(v) && v.length === 2 && finNonNeg(v[0]) && finNonNeg(v[1]) && v[0] <= v[1] && v[1] <= max) return [v[0], v[1]];
  return undefined;
}

/** края вилки: [мин, середина, макс] */
export function rangeOf(x: NumOrRange): { lo: number; mid: number; hi: number } {
  return typeof x === 'number' ? { lo: x, mid: x, hi: x } : { lo: x[0], mid: (x[0] + x[1]) / 2, hi: x[1] };
}

function priceMap(raw: unknown, where: string, warnings: string[]): Record<string, number> | undefined {
  if (!isObj(raw)) { warnings.push(`${where} — не объект {класс: цена}, не загружено`); return undefined; }
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (finNonNeg(v)) out[k] = v;
    else warnings.push(`${where}.${k} = ${String(v)} — нужна цена ≥ 0, не загружено`);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Разбор слоёв из `net.costs`: битое названо и отброшено (как у прочих цен). */
export function parseMoneyLayers(o: Record<string, unknown>, warnings: string[]): MoneyLayersSpec {
  const out: MoneyLayersSpec = {};
  if (o['bypass'] !== undefined) {
    const raw = o['bypass'];
    if (!isObj(raw)) warnings.push('net.costs.bypass — не объект {метка: {…}}, обходы не загружены');
    else {
      const bp: Record<string, BypassSpec> = {};
      for (const [tag, v] of Object.entries(raw)) {
        const w = `net.costs.bypass.${tag}`;
        if (!isObj(v)) { warnings.push(`${w} — не объект, не загружено`); continue; }
        const s: BypassSpec = {};
        if (typeof v['label'] === 'string') s.label = v['label'].slice(0, 120);
        if (v['risks'] !== undefined) {
          if (!Array.isArray(v['risks'])) warnings.push(`${w}.risks — не список, риски не загружены`);
          else {
            const risks: BypassRisk[] = [];
            for (const [i, r] of v['risks'].entries()) {
              const p = isObj(r) ? parseNumOrRange(r['p'], 1) : undefined;
              const cost = isObj(r) ? parseNumOrRange(r['cost']) : undefined;
              if (!isObj(r) || p === undefined || cost === undefined) { warnings.push(`${w}.risks[${i}] — нужны p (доля 0..1 или [мин, макс]) и cost (≥ 0 или [мин, макс]), не загружено`); continue; }
              risks.push({ label: typeof r['label'] === 'string' ? r['label'].slice(0, 120) : `риск ${i + 1}`, p, cost });
            }
            if (risks.length > 0) s.risks = risks;
          }
        }
        if (v['banLeak'] !== undefined) {
          const b = parseNumOrRange(v['banLeak'], 1);
          if (b === undefined) warnings.push(`${w}.banLeak = ${JSON.stringify(v['banLeak'])} — нужна доля 0..1 или [мин, макс], не загружено`);
          else s.banLeak = b;
        }
        bp[tag] = s;
      }
      if (Object.keys(bp).length > 0) out.bypass = bp;
    }
  }
  if (o['revenueByClass'] !== undefined) { const m = priceMap(o['revenueByClass'], 'net.costs.revenueByClass', warnings); if (m) out.revenueByClass = m; }
  if (o['directByClass'] !== undefined) { const m = priceMap(o['directByClass'], 'net.costs.directByClass', warnings); if (m) out.directByClass = m; }
  if (o['revenueByTag'] !== undefined) {
    const raw = o['revenueByTag'];
    if (!isObj(raw)) warnings.push('net.costs.revenueByTag — не объект {метка: цена | {класс: цена}}, не загружено');
    else {
      const rt: Record<string, number | Record<string, number>> = {};
      for (const [tag, v] of Object.entries(raw)) {
        if (finNonNeg(v)) rt[tag] = v;
        else if (isObj(v)) { const m = priceMap(v, `net.costs.revenueByTag.${tag}`, warnings); if (m) rt[tag] = m; }
        else warnings.push(`net.costs.revenueByTag.${tag} = ${String(v)} — нужна цена ≥ 0 или {класс: цена}, не загружено`);
      }
      if (Object.keys(rt).length > 0) out.revenueByTag = rt;
    }
  }
  if (o['payment'] !== undefined) {
    const raw = o['payment'];
    if (!isObj(raw)) warnings.push('net.costs.payment — не объект {класс: условия}, не загружено');
    else {
      const pm: Record<string, PaymentTerms> = {};
      for (const [k, v] of Object.entries(raw)) {
        const w = `net.costs.payment.${k}`;
        if (!isObj(v)) { warnings.push(`${w} — не объект, не загружено`); continue; }
        const t: PaymentTerms = {};
        if (v['prepay'] !== undefined) {
          if (finNonNeg(v['prepay']) && v['prepay'] <= 1) t.prepay = v['prepay'];
          else warnings.push(`${w}.prepay = ${String(v['prepay'])} — нужна доля 0..1, не загружено`);
        }
        if (v['delay'] !== undefined) {
          const d = parseNumOrRange(v['delay']);
          if (d === undefined) warnings.push(`${w}.delay = ${JSON.stringify(v['delay'])} — нужна длительность ≥ 0 или [мин, макс], не загружено`);
          else t.delay = d;
        }
        if (v['badDebt'] !== undefined) {
          const d = parseNumOrRange(v['badDebt'], 1);
          if (d === undefined) warnings.push(`${w}.badDebt = ${JSON.stringify(v['badDebt'])} — нужна доля 0..1 или [мин, макс], не загружено`);
          else t.badDebt = d;
        }
        pm[k] = t;
      }
      if (Object.keys(pm).length > 0) out.payment = pm;
    }
  }
  return out;
}
