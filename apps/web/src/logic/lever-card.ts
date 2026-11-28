/**
 * The "what to change" card built from the levers of THE MODEL ITSELF (`net.levers` —
 * edits with a weekly price), not from the general dictionary of interventions. The numbers come from the `optimize`
 * search (the same one `ops optimize` runs); this file only adds words: lever labels, the model currency, the objective
 * in words. It recomputes nothing.
 */
import type { SandboxNet } from './sandbox.js';
import type { OptReport } from './optimize.js';
import { timeUnit } from './system-headline.js';
import { COMPARE_MIN_EFFECT_PCT, materialVerdict } from './materiality.js';

export interface LeverCard {
  title: string;
  /** the main line: what to do (or "nothing to change") */
  verdict: string;
  lines: string[];
}

const n2 = (x: number): string => (Number.isFinite(x) ? x.toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 }) : '—');
/** a small shift is shown with tenths (−0.4 %, not "±0 %": Math.round(−0.4) = −0) */
const pct1 = (x: number): string => { const r = Math.round(x * 10) / 10; return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r).toLocaleString('ru-RU')} %`; };
const pct = (x: number): string => { const r = Math.round(x); return r === 0 ? pct1(x) : `${r > 0 ? '+' : '−'}${Math.abs(r)} %`; };

/** the objective in words and the unit of its numbers */
export function objectiveWords(net: SandboxNet, objective: string): { what: string; unit: string } {
  const u = timeUnit(net.costs?.unitsPerWeek).short;
  const cur = net.costs?.currency ?? '';
  if (objective === 'leadP95') return { what: 'время прохода (p95)', unit: u };
  if (objective === 'leadP50') return { what: 'время прохода (медиана)', unit: u };
  if (objective === 'money') return { what: 'потери в неделю', unit: cur };
  const m = /^(.+)\.wq$/.exec(objective);
  if (m !== null) {
    const st = net.stations.find((s) => s.id === m[1]);
    return { what: `ожидание на «${st?.label ?? m[1]}»`, unit: u };
  }
  return { what: objective, unit: '' };
}

/**
 * The card for the result of a search over the model's levers. `cur` is the model currency (the label of a lever price).
 * A shift below the materiality threshold (`--min-effect`, 5 % of the baseline by default — as in `ops compare`) is
 * reported not as "do it" but as "not material".
 */
export function leverCard(net: SandboxNet, rep: OptReport, minEffectPct: number = COMPARE_MIN_EFFECT_PCT): LeverCard {
  const cur = net.costs?.currency;
  const label = (id: string): string => `«${(net.levers ?? []).find((l) => l.id === id)?.label ?? id}»`;
  const combo = (ids: readonly string[]): string => (ids.length === 0 ? 'без изменений' : ids.map(label).join(' + '));
  const price = (x: number): string => `${n2(x)}${cur !== undefined ? ` ${cur}` : ''}/нед`;
  const o = objectiveWords(net, rep.objective);
  const val = (b: { mean: number; lo: number; hi: number }): string =>
    `${n2(b.mean)}${o.unit !== '' ? ` ${o.unit}` : ''}${Number.isFinite(b.lo) && Number.isFinite(b.hi) ? ` [95% ДИ ${n2(b.lo)}–${n2(b.hi)}]` : ''}`;
  // after a recheck the result is `final`, otherwise the best by the first runs
  const pick: { levers: string[]; cost: number; mean: number; lo: number; hi: number } | undefined = rep.recheck !== undefined ? rep.final : rep.best;
  const delta = (r: { mean: number }): number => (rep.base.mean !== 0 ? (r.mean / rep.base.mean - 1) * 100 : NaN);
  const sure = (r: { lo: number; hi: number }): boolean => Number.isFinite(r.hi) && Number.isFinite(rep.base.lo) && r.hi < rep.base.lo;
  const better = pick !== undefined && pick.levers.length > 0 && delta(pick) < 0;
  const minor = better && materialVerdict('better', pick!.mean - rep.base.mean, rep.base.mean, minEffectPct).verdict === 'immaterial';
  const verdict = !better
    ? `Менять нечего: ни один набор рычагов модели не улучшает ${o.what} (база ${val(rep.base)})`
    : minor
    ? `Не существенно: лучший набор ${combo(pick!.levers)} — ${price(pick!.cost)}; ${o.what} ${n2(rep.base.mean)} → ${n2(pick!.mean)}${o.unit !== '' ? ` ${o.unit}` : ''} (${pct1(delta(pick!))}) — меньше порога существенности ${minEffectPct.toLocaleString('ru-RU')} % от базы (--min-effect); менять ради этого не нужно`
    : `Сделать: ${combo(pick!.levers)} — ${price(pick!.cost)}; ${o.what} ${n2(rep.base.mean)} → ${n2(pick!.mean)}${o.unit !== '' ? ` ${o.unit}` : ''} (${pct(delta(pick!))})${sure(pick!) ? '' : ' — в пределах шума прогона, не доказано'}`;
  const lines: string[] = [];
  lines.push(`Цель — ${o.what}; база (без изменений): ${val(rep.base)}${rep.budget !== undefined ? `; бюджет ${price(rep.budget)}` : ''}`);
  // Pareto rows (nothing cheaper has the same or a better effect), by price
  for (const r of rep.rows.filter((x) => x.pareto && x.levers.length > 0).sort((a, b) => a.cost - b.cost)) {
    const star = pick !== undefined && r.levers.join('\u0000') === pick.levers.join('\u0000') ? '★ ' : '';
    lines.push(`${star}${combo(r.levers)}: ${price(r.cost)} → ${val(r)} (${pct(r.deltaPct)})${r.inBudget ? '' : ' — вне бюджета'}${sure(r) ? '' : '; от базы не отличить (ДИ перекрываются)'}`);
  }
  for (const c of rep.cut ?? []) lines.push(`отсечено: ${combo(c.levers)} — ${c.reason}`);
  for (const nt of rep.notes) lines.push(`⚠ ${nt}`);
  lines.push(`Метод: перебор рычагов модели (net.levers; ${rep.search}, прогонов ${rep.evals}) — те же числа, что у ops optimize; цена — из рычага, в валюте модели${cur === undefined ? ' (валюта не задана: costs.currency)' : ''}`);
  return { title: 'Что изменить — рычаги модели', verdict, lines };
}
