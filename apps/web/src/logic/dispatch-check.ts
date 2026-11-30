/**
 * CHECKING THE "PICK A FREE PERSON" RULE AGAINST THE LOG. Work shares of a step's people from the log (the
 * `performers` block of the fit) against the shares produced by the rules `any` (fastest first) and `idle` (longest
 * without work) on THIS model (an engine run, by the visit log — the same `by` that `ops visits` writes). The measure
 * is the total variation distance of the shares, TVD = ½ Σ |log − model|.
 *
 * Conclusion:
 *  - `fits` — the best rule differs from the worst by more than the discrimination threshold `DISPATCH_GAP` + 1/√n
 *    (n — jobs in the log) AND its distance ≤ `DISPATCH_TVD_OK`: the log confirms this rule;
 *  - `none` — the best rule's distance > `DISPATCH_TVD_OK`: no rule reproduces the log (usually work is handed out
 *    by hand or by weights: to fit a weight use `ops calibrate --fit-weight`);
 *  - `indistinct` — the rules give almost the same shares (at this load/these speeds the log cannot tell them apart).
 * The thresholds are an assumption of the tool (not from data) and are stated as numbers in the output. The rule in
 * the model is changed only by `--performers-dispatch auto` and only on `fits`.
 */
import { visitLogRep } from './org-view.js';
import { effectiveLambda, type SandboxNet, type SandboxStation } from './sandbox.js';
import type { StepPerformers } from './performer-speeds.js';
import { personKey } from './performer-speeds.js';
import { tr } from '@ops/core';

export const DISPATCH_TVD_OK = 0.1;
export const DISPATCH_GAP = 0.03;
/** how many jobs of the step to collect in the run (the horizon follows from the step's λ) */
const SIM_VISITS = 3000;

export type DispatchRule = 'any' | 'idle';
export interface DispatchCheck {
  step: string;
  verdict: 'fits' | 'none' | 'indistinct' | 'refused';
  why: string;
  best?: DispatchRule;
  /** TVD of each rule; model shares by person (model ids) */
  rules?: Array<{ rule: DispatchRule; tvd: number; shares: Record<string, number> }>;
  /** log shares mapped to model ids */
  journal?: Record<string, number>;
}

const r3 = (x: number): string => String(+x.toFixed(3));

/**
 * The check for pool step `step` of model `net` (speeds already transferred). `nameOf` — log person → model id.
 * The model is not changed.
 */
export function checkDispatch(net: SandboxNet, step: string, pf: StepPerformers, nameOf: (journalId: string) => string | undefined, seed = 1): DispatchCheck {
  const st = net.stations.find((s) => s.id === step);
  if (st === undefined || st.staffedBy !== 'pool') return { step, verdict: 'refused', why: tr('шаг не из пула людей — правила выбора нет', 'the step is not from a people pool: there is no free-person rule') };
  const people = pf.people ?? [];
  const n = pf.base?.n ?? 0;
  const journal: Record<string, number> = {};
  for (const p of people) {
    const id = nameOf(p.id);
    if (id === undefined) return { step, verdict: 'refused', why: tr(`«${p.id}» из журнала нет в модели — доли не сравнить`, `"${p.id}" from the journal is not in the model: the shares cannot be compared`) };
    journal[id] = (journal[id] ?? 0) + p.share;
  }
  if ((pf.small ?? []).length > 0 || (pf.multitask ?? []).length > 0) {
    return { step, verdict: 'refused', why: tr('часть людей шага в оценку не вошла (мало работ или несколько дел в руках) — доли журнала неполные, сверять не по чему', 'some step people are not in the estimate (few works or several jobs at once): the journal shares are incomplete, nothing to check against') };
  }
  const lam = effectiveLambda(net)[step] ?? 0;
  if (!(lam > 0)) return { step, verdict: 'refused', why: tr('на шаг в модели не приходит поток — доли не набрать', 'no flow reaches the step in the model: the shares cannot be gathered') };
  const warmup = Math.min(200, 50 / lam);
  const horizon = warmup + Math.min(200_000, SIM_VISITS / lam);
  const rules: NonNullable<DispatchCheck['rules']> = [];
  for (const rule of ['any', 'idle'] as const) {
    const v: SandboxNet = { ...net, stations: net.stations.map((s): SandboxStation => (s.id === step ? { ...s, dispatch: { mode: rule } } : s)) };
    const rep = visitLogRep(v, { seed, warmup, horizon }, 0);
    const cnt: Record<string, number> = {};
    let tot = 0;
    for (const e of rep.eventLog ?? []) {
      if (e.node !== step || e.by === undefined) continue;
      cnt[e.by] = (cnt[e.by] ?? 0) + 1;
      tot++;
    }
    const shares: Record<string, number> = {};
    for (const [k, c] of Object.entries(cnt)) shares[k] = c / Math.max(1, tot);
    const ids = new Set([...Object.keys(shares), ...Object.keys(journal)]);
    let tvd = 0;
    for (const id of ids) tvd += Math.abs((journal[id] ?? 0) - (shares[id] ?? 0));
    rules.push({ rule, tvd: tvd / 2, shares });
  }
  const [a, b] = [...rules].sort((x, y) => x.tvd - y.tvd);
  const gap = DISPATCH_GAP + 1 / Math.sqrt(Math.max(1, n));
  const word = (r: DispatchRule): string => (r === 'any' ? tr('быстрые первыми (any)', 'the fastest first (any)') : tr('дольше всех без работы (idle)', 'idle longest (idle)'));
  const nums = rules.map((r) => `${word(r.rule)}${tr(' — расхождение долей ', ': share distance ')}${r3(r.tvd)}`).join('; ');
  if (a!.tvd > DISPATCH_TVD_OK) {
    return { step, verdict: 'none', why: tr(`ни одно правило не повторяет доли журнала (${nums}; годится ≤ ${DISPATCH_TVD_OK}) — раздача, вероятно, руками или по весам: подогнать вес — ops calibrate --fit-weight (Б-502)`, `no rule reproduces the journal shares (${nums}; fit is ≤ ${DISPATCH_TVD_OK}); the work is probably handed out by hand or by weights: to fit a weight, ops calibrate --fit-weight (Б-502)`), rules, journal };
  }
  if (b!.tvd - a!.tvd <= gap) {
    return { step, verdict: 'indistinct', why: tr(`журнал правила не различает (${nums}; различимы при разнице > ${r3(gap)} = ${DISPATCH_GAP} + 1/√${n}) — правило остаётся допущением модели`, `the journal does not tell the rules apart (${nums}; distinguishable at a difference > ${r3(gap)} = ${DISPATCH_GAP} + 1/√${n}); the rule stays a model assumption`), rules, journal };
  }
  return { step, verdict: 'fits', best: a!.rule, why: tr(`доли журнала повторяет «${word(a!.rule)}» (${nums}; порог различения ${r3(gap)})`, `the journal shares are reproduced by "${word(a!.rule)}" (${nums}; distinction threshold ${r3(gap)})`), rules, journal };
}

/** model person id by log name (id or label, ignoring case and spaces) */
export const modelPersonOf = (net: SandboxNet) => (name: string): string | undefined => {
  const k = personKey(name);
  return ((net.resources ?? []).find((r) => personKey(r.id) === k) ?? (net.resources ?? []).find((r) => r.label !== undefined && personKey(r.label) === k))?.id;
};
