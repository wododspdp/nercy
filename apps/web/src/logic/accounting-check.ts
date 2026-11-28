/**
 * PILOT MODE: RECONCILING THE MODEL'S MONEY WITH ACCOUNTING. The model says "payroll 12,300 per week, revenue
 * 48,000"; accounting for the same week says 16,000 and 45,000. A gap beyond the tolerance is SPELLED OUT
 * ("the model understates payroll by 23%") rather than dissolved: it is the main signal that the model does
 * not yet match the business (not everyone is entered, rates are wrong, revenue per order differs).
 *
 * The model's money comes from the same `evaluateEconomics` as the money screen (payroll = `serverCost`,
 * revenue = `revenue`) over the run window, scaled to the period of the actuals: value / window × period.
 * The actuals are entered by a person. The LLM computes nothing.
 */
import type { RunResult } from '@ops/core';
import type { SandboxNet } from './sandbox.js';
import { evaluateEconomics, type EconomicsSpec } from './economics.js';

export interface AccountingFact {
  /** length of the actuals period in model time units (a week in hours is 168) */
  period: number;
  /** period label, e.g. "October 2026", "week 45" */
  label?: string;
  currency?: string;
  /** actual payroll for the period */
  payroll?: number;
  /** actual revenue for the period */
  revenue?: number;
  /** allowed discrepancy, as a share (default 0.1 = 10%) */
  tolerance?: number;
}

export const DEFAULT_TOLERANCE = 0.1;

/** Parses the actuals from a file: broken fields are named and dropped; no period or no amount at all means no reconciliation. */
export function parseAccounting(raw: unknown, warnings: string[]): AccountingFact | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) { warnings.push('accounting — не объект, сверка с бухгалтерией не загружена'); return undefined; }
  const o = raw as Record<string, unknown>;
  const pos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const nonneg = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  if (!pos(o['period'])) { warnings.push(`accounting.period = ${String(o['period'])} — нужна длина периода > 0 в единицах модели, сверка не загружена`); return undefined; }
  const out: AccountingFact = { period: o['period'] };
  if (typeof o['label'] === 'string') out.label = o['label'].slice(0, 60);
  if (typeof o['currency'] === 'string') out.currency = o['currency'].slice(0, 8);
  for (const key of ['payroll', 'revenue'] as const) {
    if (o[key] === undefined) continue;
    if (nonneg(o[key])) out[key] = o[key]; else warnings.push(`accounting.${key} = ${String(o[key])} — нужна сумма ≥ 0, не загружено`);
  }
  if (o['tolerance'] !== undefined) {
    if (typeof o['tolerance'] === 'number' && o['tolerance'] > 0 && o['tolerance'] < 1) out.tolerance = o['tolerance'];
    else warnings.push(`accounting.tolerance = ${String(o['tolerance'])} — нужна доля в (0; 1), взято ${DEFAULT_TOLERANCE}`);
  }
  if (out.payroll === undefined && out.revenue === undefined) { warnings.push('accounting: нет ни ФОТ, ни выручки — сверять нечего'); return undefined; }
  return out;
}

export interface ReconcileLine {
  item: 'payroll' | 'revenue';
  /** the model, scaled to the period of the actuals */
  model: number;
  fact: number;
  /** model − actual */
  diff: number;
  /** (model − actual) / actual; actual 0 with model > 0 gives Infinity */
  share: number;
  ok: boolean;
  text: string;
}

export interface Reconciliation {
  lines: ReconcileLine[];
  /** all rows are within tolerance */
  ok: boolean;
  tolerance: number;
}

const ITEM: Record<ReconcileLine['item'], string> = { payroll: 'ФОТ', revenue: 'выручка' };

function fmt(x: number, cur: string): string {
  return `${Math.round(x).toLocaleString('ru-RU')}${cur ? ` ${cur}` : ''}`;
}

/** Reconciliation: the model over the window (`window`) against the actuals for the period. */
export function reconcileWithAccounting(model: { payroll: number; revenue: number; window: number }, fact: AccountingFact): Reconciliation {
  if (!(model.window > 0)) throw new Error(`reconcileWithAccounting: окно модели должно быть > 0, получено ${model.window}`);
  const tolerance = fact.tolerance ?? DEFAULT_TOLERANCE;
  const cur = fact.currency ?? '';
  const per = fact.label ? ` за ${fact.label}` : '';
  const lines: ReconcileLine[] = [];
  for (const item of ['payroll', 'revenue'] as const) {
    const f = fact[item];
    if (f === undefined) continue;
    const m = (model[item] / model.window) * fact.period;
    const diff = m - f;
    const share = f > 0 ? diff / f : (m > 0 ? Number.POSITIVE_INFINITY : 0);
    const ok = Math.abs(share) <= tolerance;
    const head = `${ITEM[item]}${per}: модель ${fmt(m, cur)} против факта ${fmt(f, cur)}`;
    const text = ok
      ? `${head} — сходится (расхождение ${(Math.abs(share) * 100).toFixed(1)}% в допуске ${(tolerance * 100).toFixed(0)}%)`
      : !Number.isFinite(share)
        ? `${head} — РАСХОДИТСЯ: в бухгалтерии ноль, а модель считает деньги`
        : `${head} — РАСХОДИТСЯ: модель ${diff < 0 ? 'занижает' : 'завышает'} на ${(Math.abs(share) * 100).toFixed(1)}% (допуск ${(tolerance * 100).toFixed(0)}%)`;
    lines.push({ item, model: m, fact: f, diff, share, ok, text });
  }
  return { lines, ok: lines.every((l) => l.ok), tolerance };
}

/** The model's money for reconciliation — same calculation as the money screen (mean over replications, over the run window). */
export function modelMoneyForAccounting(net: SandboxNet, reps: RunResult[], spec: EconomicsSpec, warmup = 0): { payroll: number; revenue: number; window: number } {
  if (reps.length === 0) throw new Error('modelMoneyForAccounting: нет репликаций');
  const e = evaluateEconomics(net, reps, spec, warmup);
  return { payroll: e.serverCost, revenue: e.revenue, window: reps[0]!.windowLen };
}
