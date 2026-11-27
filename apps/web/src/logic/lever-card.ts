/**
 * W4b (М5, сквозная проверка private reference case 24.11): карточка «что изменить» из рычагов САМОЙ МОДЕЛИ (`net.levers` —
 * правки с ценой в неделю), а не из общего словаря интервенций. Числа — из перебора `optimize` (тот же, что у
 * `ops optimize`); здесь только слова: подписи рычагов, валюта модели, цель словами. Ничего не пересчитывает.
 */
import type { SandboxNet } from './sandbox.js';
import type { OptReport } from './optimize.js';
import { timeUnit } from './system-headline.js';
import { COMPARE_MIN_EFFECT_PCT, materialVerdict } from './materiality.js';

export interface LeverCard {
  title: string;
  /** главная строка: что сделать (или «менять нечего») */
  verdict: string;
  lines: string[];
}

const n2 = (x: number): string => (Number.isFinite(x) ? x.toLocaleString('ru-RU', { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 2 }) : '—');
/** малый сдвиг — с десятыми (−0,4 %, а не «±0 %»: Math.round(−0,4) = −0) */
const pct1 = (x: number): string => { const r = Math.round(x * 10) / 10; return `${r > 0 ? '+' : r < 0 ? '−' : '±'}${Math.abs(r).toLocaleString('ru-RU')} %`; };
const pct = (x: number): string => { const r = Math.round(x); return r === 0 ? pct1(x) : `${r > 0 ? '+' : '−'}${Math.abs(r)} %`; };

/** цель словами и единица её чисел */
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
 * Карточка по результату перебора рычагов модели. `cur` — валюта модели (подпись цены рычага). Ревью слияния W4:
 * сдвиг меньше порога существенности (`--min-effect`, по умолчанию 5 % от базы — как `ops compare`) — не «Сделать»,
 * а «не существенно».
 */
export function leverCard(net: SandboxNet, rep: OptReport, minEffectPct: number = COMPARE_MIN_EFFECT_PCT): LeverCard {
  const cur = net.costs?.currency;
  const label = (id: string): string => `«${(net.levers ?? []).find((l) => l.id === id)?.label ?? id}»`;
  const combo = (ids: readonly string[]): string => (ids.length === 0 ? 'без изменений' : ids.map(label).join(' + '));
  const price = (x: number): string => `${n2(x)}${cur !== undefined ? ` ${cur}` : ''}/нед`;
  const o = objectiveWords(net, rep.objective);
  const val = (b: { mean: number; lo: number; hi: number }): string =>
    `${n2(b.mean)}${o.unit !== '' ? ` ${o.unit}` : ''}${Number.isFinite(b.lo) && Number.isFinite(b.hi) ? ` [95% ДИ ${n2(b.lo)}–${n2(b.hi)}]` : ''}`;
  // при перепроверке итог — `final` (Б-86), иначе лучший по первым прогонам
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
  // дешевле — с тем же или лучшим эффектом нет (Парето), по цене
  for (const r of rep.rows.filter((x) => x.pareto && x.levers.length > 0).sort((a, b) => a.cost - b.cost)) {
    const star = pick !== undefined && r.levers.join('\u0000') === pick.levers.join('\u0000') ? '★ ' : '';
    lines.push(`${star}${combo(r.levers)}: ${price(r.cost)} → ${val(r)} (${pct(r.deltaPct)})${r.inBudget ? '' : ' — вне бюджета'}${sure(r) ? '' : '; от базы не отличить (ДИ перекрываются)'}`);
  }
  for (const c of rep.cut ?? []) lines.push(`отсечено: ${combo(c.levers)} — ${c.reason}`);
  for (const nt of rep.notes) lines.push(`⚠ ${nt}`);
  lines.push(`Метод: перебор рычагов модели (net.levers; ${rep.search}, прогонов ${rep.evals}) — те же числа, что у ops optimize; цена — из рычага, в валюте модели${cur === undefined ? ' (валюта не задана: costs.currency)' : ''}`);
  return { title: 'Что изменить — рычаги модели', verdict, lines };
}
