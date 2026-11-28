/**
 * "The conclusion rests on a single assumption". For the main conclusion — the verdict of `ops compare` / the
 * decision of `ops report --vs` / the recommendation of `ops readiness --voi` — is there ONE unmeasured number
 * whose shift within its range flips the conclusion? Nothing is recomputed; it uses what is already computed:
 *   • compare / report --vs: verdict flip by ranges (`verdictFlips` → `Robustness.flips`, threshold by bisection);
 *   • readiness --voi / onepager: edges and the decision threshold of the value of information (`VoiItem.threshold`).
 * The result is one of: "rests on assumption X (range …)", "rests on measurement X" (only a measured number
 * flips it), "robust to all single ranges" (with a caveat on how many numbers without a range were not checked),
 * "not checked".
 */
import { numWord, verdictWord, type FlipCheck, type Robustness } from './robustness.js';
import type { VoiReport } from './voi.js';
import type { MarkSource } from '../contract/migrate.js';

export type SingleKind = 'holds-on' | 'measured' | 'robust' | 'unchecked';

export interface SingleItem {
  path: string;
  value: number;
  lo: number;
  hi: number;
  /** source of the number; `default-range` — the range was chosen by us (VOI: ±25 % for a number without a range) */
  source: MarkSource | 'default-range';
  /** where the conclusion changes: the side and the threshold value (between the last "holds" and the first "flipped") */
  side: 'lo' | 'hi';
  at: number;
  /** what the conclusion becomes beyond the threshold */
  beyond: string;
  /** which variant it is about (compare) */
  variant?: string;
  /** fraction of the way from the number to the edge over which the conclusion holds (0…1; smaller — more fragile); VOI — null */
  fragility: number | null;
}

export interface SingleAssumption {
  kind: SingleKind;
  /** unmeasured numbers, each of which flips the conclusion on its own (most fragile first) */
  items: SingleItem[];
  /** numbers with a range that were checked / not checked (no range, limit, edge refused) */
  checked: number;
  unchecked: number;
  text: string;
}

const MEASURED: ReadonlySet<string> = new Set(['measurement', 'log']);
const SRC: Record<string, string> = { measurement: 'замер', log: 'журнал', interview: 'интервью', document: 'документ', expert: 'эксперт', assumed: 'допущение', unset: 'источник не указан', 'default-range': 'вилка ±25 % — наше допущение' };

const itemText = (x: SingleItem): string => `${x.path} (вилка ${numWord(x.lo)}…${numWord(x.hi)}, сейчас ${numWord(x.value)}; ${SRC[x.source] ?? x.source}): при ${x.side === 'hi' ? '≥' : '≤'} ≈${numWord(x.at)} — ${x.beyond}`;

/** Russian plural form of the word "number" for a count (1 / 2–4 / 5+ forms) */
export const numbers = (n: number): string => {
  const d = n % 10; const h = n % 100;
  return `${n} ${d === 1 && h !== 11 ? 'число' : d >= 2 && d <= 4 && (h < 12 || h > 14) ? 'числа' : 'чисел'}`;
};

function verdictOf(items: SingleItem[], measuredOnly: SingleItem[], checked: number, unchecked: number, what: string, neuter: boolean): SingleAssumption {
  const tailUn = unchecked > 0 ? `; не проверено ${numbers(unchecked)} без вилки (или вне очереди) — о них этот вывод ничего не говорит` : '';
  if (items.length > 0) {
    const [first, ...rest] = items;
    return { kind: 'holds-on', items, checked, unchecked, text: `${what} держится на допущении ${itemText(first!)}${rest.length > 0 ? `; и ещё на ${rest.length} по одному: ${rest.slice(0, 2).map((x) => x.path).join(', ')}${rest.length > 2 ? '…' : ''}` : ''}${tailUn}` };
  }
  if (measuredOnly.length > 0) {
    return { kind: 'measured', items: [], checked, unchecked, text: `${what} держится на замере ${itemText(measuredOnly[0]!)} — неизмеренные одиночные вилки его не переворачивают${tailUn}` };
  }
  if (checked > 0) return { kind: 'robust', items: [], checked, unchecked, text: `${what} ${neuter ? 'устойчиво' : 'устойчив'} ко всем одиночным вилкам (проверено ${numbers(checked)} с вилкой, каждое на обоих краях)${tailUn}` };
  return { kind: 'unchecked', items: [], checked, unchecked, text: `${what}: «держится ли на одном допущении» не проверено — у чисел нет вилок${unchecked > 0 ? ` (${unchecked} без вилки)` : ''}; задайте вилки (мин–макс) неуверенным числам` };
}

/** compare / report --vs: verdict flip by ranges (one at a time). */
export function singleOfCompare(r: Robustness): SingleAssumption {
  const flips: FlipCheck[] = (r.flips ?? []).filter((c) => c.flips && c.threshold !== null);
  const toItem = (c: FlipCheck): SingleItem => ({
    path: c.path, value: c.base, lo: c.lo, hi: c.hi, source: c.source, side: c.threshold!.side,
    at: (c.threshold!.holdsUpTo + c.threshold!.flipsAt) / 2, beyond: `«${c.variantLabel}: ${verdictWord(c.threshold!.verdictBeyond)}» вместо «${verdictWord(c.nominal.verdict)}»`,
    variant: c.variantLabel, fragility: c.fragility,
  });
  const order = (a: SingleItem, b: SingleItem): number => (a.fragility ?? 1) - (b.fragility ?? 1) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const un = flips.filter((c) => !MEASURED.has(c.source)).map(toItem).sort(order);
  const me = flips.filter((c) => MEASURED.has(c.source)).map(toItem).sort(order);
  return verdictOf(un, me, r.checked.length, r.notChecked.length, 'Вывод', false);
}

/** readiness --voi / onepager: decision threshold of the value-of-information numbers (one at a time). */
export function singleOfVoi(v: VoiReport): SingleAssumption | null {
  if (v.decision === null) return null;
  const label = (id: string): string => v.alternatives.find((a) => a.id === id)?.label ?? id;
  const items: SingleItem[] = v.items.filter((x) => x.threshold !== null).map((x) => ({
    path: x.path, value: x.value, lo: x.lo, hi: x.hi,
    source: x.rangeBasis === 'default' ? 'default-range' as const : x.tag === 'interview' ? 'interview' as const : x.tag === 'gap' ? 'unset' as const : 'assumed' as const,
    side: x.threshold!.side, at: x.threshold!.at, beyond: `выгоднее «${label(x.threshold!.beyond)}»`, fragility: null,
  }));
  // measured numbers are not part of the value of information (excluded: measured) — "rests on a measurement" cannot happen here
  const unchecked = v.excluded.filter((e) => e.kind !== 'measured' && e.kind !== 'dead' && e.kind !== 'metric').length;
  return verdictOf(items, [], v.items.length, unchecked, `Решение «${v.decision.label}»`, true);
}
