/**
 * LAYER PRICES in `net.costs` ("layers on a node"): the informal bypass, money by class (ABC), the cash
 * cycle. This file holds only the types and the file parsing (no imports — `findings-money.ts` calls the parser, so there is no cycle).
 * Not physics: none of it goes to the engine or the scenario hash (like all of `net.costs`). Without these keys old runs are bit-for-bit identical.
 *
 * A number or a range `[min, max]`: a range is an honest "we do not know exactly"; in the output it gives an interval bound, not a point.
 */

/** a number or a range [min, max] (min ≤ max) */
export type NumOrRange = number | [number, number];

/** one bypass risk: "with probability p per job — a loss of cost" (a fine, a refund, rework at one's own expense) */
export interface BypassRisk {
  label: string;
  p: NumOrRange;
  cost: NumOrRange;
}

/**
 * A bypass of the procedure = a model route with a path tag (`Edge.tag`): "handed over without the act", "called directly
 * past the CRM", "did it outside the system". The time of a bypass is the route itself (another step, a skipped step); here is the price of its risk.
 */
export interface BypassSpec {
  label?: string;
  risks?: BypassRisk[];
  /**
   * The share of bypasses that will REMAIN under a ban — it goes outside the system (people arrange it past the system; there will be no data about it).
   * Field absent — 0 (the assumption "everyone complied" — the best case for a ban; stated in the output).
   */
  banLeak?: NumOrRange;
}

/** payment terms of a class: the prepayment share (at acceptance), the payment delay after handover, the non-payment share */
export interface PaymentTerms {
  /** share of revenue received as prepayment at the moment of acceptance (0..1) */
  prepay?: number;
  /** delay of payment of the remainder after handover, in model units (receivables) */
  delay?: NumOrRange;
  /** share of revenue that will not be paid (bad debt, 0..1) */
  badDebt?: NumOrRange;
}

export interface MoneyLayersSpec {
  /** bypasses by path tag */
  bypass?: Record<string, BypassSpec>;
  /** revenue per departed job of a class (`*` — common); stronger than `revenuePerUnit` */
  revenueByClass?: Record<string, number>;
  /** revenue of a job with a path tag (the first tag in key order): a number or by class (`*` — common) */
  revenueByTag?: Record<string, number | Record<string, number>>;
  /** direct cost per departed job of a class (materials, spare parts; `*` — common) */
  directByClass?: Record<string, number>;
  /** payment terms by class (`*` — common) */
  payment?: Record<string, PaymentTerms>;
}

export const MONEY_LAYER_KEYS = ['bypass', 'revenueByClass', 'revenueByTag', 'directByClass', 'payment'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finNonNeg = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** a number ≥ 0 or a range [min, max]; `max` — the upper limit (1 for shares) */
export function parseNumOrRange(v: unknown, max = Infinity): NumOrRange | undefined {
  if (finNonNeg(v)) return v <= max ? v : undefined;
  if (Array.isArray(v) && v.length === 2 && finNonNeg(v[0]) && finNonNeg(v[1]) && v[0] <= v[1] && v[1] <= max) return [v[0], v[1]];
  return undefined;
}

/** bounds of a range: [min, middle, max] */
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

/** Parses the layers from `net.costs`: broken entries are named and dropped (as with the other prices). */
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
