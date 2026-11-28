/**
 * Cost estimate for `ops compare` BEFORE the main work — an honest "how long to wait" on a large model.
 *
 * Measured (private reference case, 14 steps, R 200): base 33 s, comparison 53 s, flip over ranges 225 s (of which
 * combinations under the budget ≈ 70 s) — 311 s. Profile: 97 % of the time is the DES itself (`simulate`); the
 * scaffolding (reports, checks, hashes) is fractions of a percent; there are almost no duplicate runs (range edges
 * move both the base and the variant). The only way to speed it up without changing the numbers is parallel
 * replications — a separate piece of work. Hence an estimate before launch and levers to shorten it.
 *
 * The estimate is in DES events (`estimateEventCount`) and is converted to time using THIS MODEL'S OWN SPEED,
 * measured on the base run (a cafe event costs twice a bank event — a global constant would lie). It excludes the
 * comparison's precision top-up and the threshold bisection (there is none until a range flips the verdict).
 * It is rough: on the private reference case the estimate is 370 s against an actual 278 s (an edge event is cheaper
 * than a base event) — hence the "±50 %" label.
 */
import { estimateEventCount, type SandboxNet } from './sandbox.js';
import { FLIP_EDGE_R, FLIP_MAX_PARAMS, FLIP_PAIR_MAX_PARAMS, JOINT_EVENT_BUDGET, VERDICT_SAMPLES } from './robustness.js';

export interface CompareCost {
  /** numbers with a range (lo < hi) in the base that go into the flip analysis (≤ FLIP_MAX_PARAMS) */
  ranged: number;
  /** DES events: comparison of all variants at R; edges one at a time (+ "as is" at the edge R); combinations (≤ budget) */
  events: { compare: number; edges: number; joint: number };
  /** combinations will hit the budget (some will be "not checked") */
  jointCut: boolean;
}

export function compareCost(nets: readonly SandboxNet[], cfg: { horizon: number; R: number; jointBudget?: number }): CompareCost {
  const base = nets[0]!;
  const ranged = Math.min(FLIP_MAX_PARAMS, Object.values(base.params ?? {})
    .filter((m) => typeof m.lo === 'number' && typeof m.hi === 'number' && m.lo < m.hi).length);
  const at = (R: number): number => nets.reduce((t, n) => t + estimateEventCount(n, cfg.horizon, R), 0);
  const edgeR = Math.min(cfg.R, FLIP_EDGE_R);
  const perEdge = at(edgeR);
  const edges = ranged === 0 ? 0 : (1 + 2 * ranged) * perEdge;
  const p = Math.min(ranged, FLIP_PAIR_MAX_PARAMS);
  // worst case: every pair takes two corners (verdict "indistinguishable"), for every variant; plus the entry sets
  const variants = Math.max(1, nets.length - 1);
  const jointFull = ranged === 0 ? 0 : ((p * (p - 1)) / 2 * 2 * variants + VERDICT_SAMPLES) * perEdge;
  const budget = cfg.jointBudget ?? JOINT_EVENT_BUDGET;
  return { ranged, events: { compare: at(cfg.R), edges, joint: Math.min(jointFull, budget) }, jointCut: jointFull > budget };
}

const sec = (events: number, rate: number): number => Math.round(events / rate);
const human = (s: number): string => (s < 90 ? `${s} с` : `${(s / 60).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} мин`);

/** A line for the CLI log: from the base speed (events/s) — how much longer to wait and how to shorten it. */
export function compareCostLine(c: CompareCost, rate: number): string {
  if (!(rate > 0) || !Number.isFinite(rate)) return 'ops compare: оценка времени — нет (скорость базы не замерена)';
  const a = sec(c.events.compare, rate); const b = sec(c.events.edges, rate); const j = sec(c.events.joint, rate);
  const total = a + b + j;
  const parts = [`сравнение ≈ ${human(a)}`, ...(c.ranged > 0 ? [`края ${c.ranged} вилок ≈ ${human(b)}`, `сочетания ${c.jointCut ? '≤' : '≈'} ${human(j)}${c.jointCut ? ' (упрутся в бюджет — часть «не проверено»)' : ''}`] : [])];
  const cut = total > 120 ? '; сократить: --joint-budget 0 (без сочетаний), --R n (без добора точности)' : '';
  return `ops compare: оценка по скорости базы (${Math.round(rate).toLocaleString('ru-RU')} событий/с): ${parts.join(', ')} — итого ≈ ${human(total)} (грубо, ±50 %: скорость события у краёв и вариантов своя; без добора точности сравнения и бисекции порога)${cut}`;
}
