/**
 * RULES — a core object alongside the variable (they replace the legal layer).
 *
 * One rule — one object. Mechanics:
 *  • precedence: a rule with higher precedence OVERRIDES a lower one on the
 *    same target and the same subject ("prescription items have their own
 *    price above all tariffs") — this is not a contradiction;
 *  • a contradiction arises only at EQUAL precedence with incompatible requirements;
 *  • a per-node matrix "written down × followed";
 *  • a rule expressed as a number is a constraint on a variable (checked
 *    against computed values);
 *  • the boundary: cost of compliance versus benefit applies only to internal
 *    rules and recommendations; law and contract are constraints and are not
 *    "weighed".
 *
 * Storage: in the system values, namespace `legal`, target `@system`, field
 * `rule:<id>` = the passport JSON — so rules automatically travel with saving,
 * export, version snapshots and the semantic diff.
 */
import type { SourceTag } from './vars/types.js';
import type { LayerValues } from './layers/types.js';
import { layerKey } from './layers/types.js';

export type RuleHardness = 'law' | 'internal' | 'advice';
export type RuleEnforced = 'yes' | 'partial' | 'no' | 'unknown';
export type RuleCategory =
  | 'tariff' | 'limit' | 'routing' | 'format' | 'naming' | 'rounding' | 'order' | 'calc' | 'threshold'
  | 'heuristic' | 'priority' | 'escalation' | 'sod' | 'access' | 'decision-right' | 'deadline' | 'other';

/** Where it applies: a node, an edge (the target of edge values), an object, a case kind, the whole system. */
export interface RuleScope { kind: 'node' | 'edge' | 'object' | 'case-kind' | 'system'; id: string }

/** Requirement: a number, a range or text (text cannot be compared — "needs review", not a contradiction). */
export type RuleRequirement =
  | { kind: 'value'; value: number | string; unit?: string }
  | { kind: 'range'; min?: number; max?: number; unit?: string }
  | { kind: 'text'; text: string };

export interface CoreRule {
  id: string;
  /** as written in the policy/contract */
  text: string;
  formal: boolean;
  hardness: RuleHardness;
  sources: SourceTag[];
  where: RuleScope[];
  owner?: string;
  reason?: string;
  /** whether the reason still holds; undefined — not checked */
  reasonAlive?: boolean;
  /**
   * Import interpretation: what was derived NOT from fields but from the rule text
   * (e.g. "вид случая из текста: «Косметика»" — case kind taken from the text). A rule with an
   * interpretation requires human confirmation.
   */
  interpretation?: string;
  /** the interpretation was confirmed by the owner; undefined/false — not confirmed */
  interpretationConfirmed?: boolean;
  /** larger — higher precedence; equal — the requirements are compared */
  precedence: number;
  /** subject of the requirement — the comparison key ("price", "approval deadline", "who signs") */
  subject: string;
  requirement: RuleRequirement;
  category: RuleCategory;
  written: boolean;
  enforced: RuleEnforced;
  /** "as a number — a constraint on a variable": bounds in the unit of the variable's passport */
  varConstraint?: { varId: string; min?: number; max?: number };
}

/* ───────────── passport validation ───────────── */

const HARDNESS: readonly RuleHardness[] = ['law', 'internal', 'advice'];
const ENFORCED: readonly RuleEnforced[] = ['yes', 'partial', 'no', 'unknown'];
const CATEGORIES: readonly RuleCategory[] = [
  'tariff', 'limit', 'routing', 'format', 'naming', 'rounding', 'order', 'calc', 'threshold',
  'heuristic', 'priority', 'escalation', 'sod', 'access', 'decision-right', 'deadline', 'other',
];
const SCOPES: readonly RuleScope['kind'][] = ['node', 'edge', 'object', 'case-kind', 'system'];

/**
 * Passport shape: a rule from a file/values could arrive with `precedence: "5"` and
 * silently drop out of resolution, or without `where` and crash everything.
 */
function shapeIssues(r: CoreRule): string[] {
  const out: string[] = [];
  const o = r as unknown as Record<string, unknown>;
  if (typeof o['id'] !== 'string') return ['id — строка'];
  for (const k of ['text', 'subject'] as const) if (typeof o[k] !== 'string') out.push(`${k} — строка`);
  if (typeof o['formal'] !== 'boolean' || typeof o['written'] !== 'boolean') out.push('formal и written — да/нет');
  if (!HARDNESS.includes(r.hardness)) out.push(`жёсткость «${String(r.hardness)}» — law | internal | advice`);
  if (!ENFORCED.includes(r.enforced)) out.push(`соблюдается «${String(r.enforced)}» — yes | partial | no | unknown`);
  if (!CATEGORIES.includes(r.category)) out.push(`категория «${String(r.category)}» неизвестна`);
  if (typeof o['precedence'] !== 'number') out.push('старшинство — число');
  if (!Array.isArray(o['where']) || !r.where.every((w) => typeof w?.id === 'string' && SCOPES.includes(w.kind))) out.push('где действует — список {kind, id}');
  if (!Array.isArray(o['sources'])) out.push('источники — список');
  const q = r.requirement as unknown as Record<string, unknown> | undefined;
  if (q === undefined || !['value', 'range', 'text'].includes(q['kind'] as string)) out.push('требование — value | range | text');
  else if (q['kind'] === 'value' && !(typeof q['value'] === 'string' || (typeof q['value'] === 'number' && Number.isFinite(q['value'])))) out.push('требование: значение — строка или конечное число');
  else if (q['kind'] === 'range' && [q['min'], q['max']].some((x) => x !== undefined && !(typeof x === 'number' && !Number.isNaN(x)))) out.push('требование: границы — числа');
  return out;
}

export function ruleIssues(r: CoreRule): string[] {
  const shape = shapeIssues(r);
  if (shape.length > 0) return shape;
  const out: string[] = [];
  if (!/^[A-Za-z0-9_.-]+$/.test(r.id)) out.push(`id «${r.id}» — латиница, цифры, _ . -`);
  if (r.text.trim() === '') out.push('нет текста правила');
  if (r.subject.trim() === '') out.push('нет предмета — не с чем сравнивать на противоречия');
  if (!Number.isFinite(r.precedence)) out.push('старшинство — конечное число');
  if (r.where.length === 0) out.push('не указано, где действует');
  if (r.requirement.kind === 'range') {
    const { min, max } = r.requirement;
    if (min === undefined && max === undefined) out.push('диапазон без границ');
    if (min !== undefined && max !== undefined && min > max) out.push(`диапазон: min ${min} > max ${max}`);
  }
  const c = r.varConstraint;
  if (c !== undefined) {
    if (c.min === undefined && c.max === undefined) out.push('ограничение на переменную без границ');
    if (c.min !== undefined && c.max !== undefined && c.min > c.max) out.push(`ограничение: min ${c.min} > max ${c.max}`);
  }
  if (!r.written && r.formal) out.push('формальное правило обязано быть записано');
  return out;
}

/* ───────────── precedence and contradictions ───────────── */

/** Whether two requirements on one subject are compatible (both can be met at once). */
export function compatible(a: RuleRequirement, b: RuleRequirement): boolean | 'unknown' {
  if (a.kind === 'text' || b.kind === 'text') return 'unknown';
  if ((a.unit ?? '') !== (b.unit ?? '')) return 'unknown';
  const lo = (x: RuleRequirement): number =>
    (x.kind === 'range' ? (x.min ?? -Infinity) : x.kind === 'value' && typeof x.value === 'number' ? x.value : NaN);
  const hi = (x: RuleRequirement): number =>
    (x.kind === 'range' ? (x.max ?? Infinity) : x.kind === 'value' && typeof x.value === 'number' ? x.value : NaN);
  if (a.kind === 'value' && b.kind === 'value' && (typeof a.value === 'string' || typeof b.value === 'string')) {
    return a.value === b.value;
  }
  if ([lo(a), hi(a), lo(b), hi(b)].some(Number.isNaN)) return 'unknown';
  return Math.max(lo(a), lo(b)) <= Math.min(hi(a), hi(b));
}

const scopeKey = (s: RuleScope): string => `${s.kind}:${s.id}`;

export interface RuleResolution {
  /** target "kind:id" and subject */
  scope: string;
  subject: string;
  /** effective (highest-precedence) rules */
  effective: string[];
  /** overridden by higher-precedence rules: id → by which */
  overridden: Array<{ id: string; by: string[] }>;
  /** contradictions: pairs of equal precedence with incompatible requirements */
  contradictions: Array<[string, string]>;
  /** pairs that cannot be compared (text, different units) — need human review */
  needsReview: Array<[string, string]>;
  /**
   * The group's resolution relies on an UNCONFIRMED interpretation (case kind or precedence
   * derived from text) — these are the group's rules; empty — the field is absent. The owner confirms an interpretation.
   */
  unconfirmed?: string[];
}

/** Confirms a rule's interpretation (the owner): until then resolution flags it as `unconfirmed`. */
export function confirmInterpretation(r: CoreRule): CoreRule {
  return r.interpretation === undefined ? r : { ...r, interpretationConfirmed: true };
}

/**
 * Resolution per (target, subject) pair. "Whole system" rules apply on every
 * target that has at least one rule on the same subject.
 */
export function resolveRules(rules: readonly CoreRule[]): RuleResolution[] {
  const groups = new Map<string, { scope: string; subject: string; rules: CoreRule[] }>();
  const add = (scope: string, r: CoreRule): void => {
    const k = `${scope}␟${r.subject}`;
    const g = groups.get(k) ?? { scope, subject: r.subject, rules: [] };
    if (!g.rules.includes(r)) g.rules.push(r);
    groups.set(k, g);
  };
  const global = rules.filter((r) => r.where.some((s) => s.kind === 'system'));
  for (const r of rules) for (const s of r.where) if (s.kind !== 'system') add(scopeKey(s), r);
  for (const g of [...groups.values()]) for (const r of global) if (r.subject === g.subject) add(g.scope, r);
  // the set of subjects is built BEFORE the loop; otherwise a second system-wide rule on the same
  // subject would find the "system:*" group created by the first and silently drop out of resolution
  // (on the sales-team case policy — 2 of 124 rules; the contradiction 15 vs 20 GEL/kg was invisible)
  const scoped = new Set([...groups.values()].map((g) => g.subject));
  for (const r of global) if (!scoped.has(r.subject)) add('system:*', r);

  const out: RuleResolution[] = [];
  for (const g of [...groups.values()].sort((a, b) => (a.scope + a.subject < b.scope + b.subject ? -1 : 1))) {
    const top = Math.max(...g.rules.map((r) => r.precedence));
    const eff = g.rules.filter((r) => r.precedence === top).sort((a, b) => (a.id < b.id ? -1 : 1));
    const low = g.rules.filter((r) => r.precedence < top).sort((a, b) => (a.id < b.id ? -1 : 1));
    const contradictions: Array<[string, string]> = [];
    const needsReview: Array<[string, string]> = [];
    for (let i = 0; i < eff.length; i++) {
      for (let j = i + 1; j < eff.length; j++) {
        const c = compatible(eff[i]!.requirement, eff[j]!.requirement);
        if (c === false) contradictions.push([eff[i]!.id, eff[j]!.id]);
        else if (c === 'unknown') needsReview.push([eff[i]!.id, eff[j]!.id]);
      }
    }
    const pending = g.rules.filter((r) => r.interpretation !== undefined && r.interpretationConfirmed !== true).map((r) => r.id).sort();
    out.push({
      scope: g.scope,
      subject: g.subject,
      effective: eff.map((r) => r.id),
      overridden: low.map((r) => ({ id: r.id, by: eff.map((e) => e.id) })),
      contradictions,
      needsReview,
      ...(pending.length > 0 ? { unconfirmed: pending } : {}),
    });
  }
  return out;
}

/* ───────────── the "written down × followed" matrix ───────────── */

export type RuleMatrix = Record<'written' | 'unwritten', Record<RuleEnforced, string[]>>;

export function ruleMatrix(rules: readonly CoreRule[], scope?: RuleScope): RuleMatrix {
  const m: RuleMatrix = {
    written: { yes: [], partial: [], no: [], unknown: [] },
    unwritten: { yes: [], partial: [], no: [], unknown: [] },
  };
  for (const r of rules) {
    if (scope !== undefined && !r.where.some((s) => s.kind === 'system' || scopeKey(s) === scopeKey(scope))) continue;
    m[r.written ? 'written' : 'unwritten'][r.enforced].push(r.id);
  }
  return m;
}

/** Cost of compliance versus benefit — only for internal rules and recommendations. */
export const costBenefitApplies = (r: CoreRule): boolean => r.hardness !== 'law';

/* ───────────── constraints on variables ───────────── */

export interface VarViolation { ruleId: string; instance: string; value: number; bound: 'min' | 'max'; limit: number }

/**
 * Constraint violations against computed values: `values` — instance
 * "varId@target" → number (in the passport unit). A missing value is not a violation
 * (and not "satisfied" either): such instances are returned in `unknown`.
 */
export function varViolations(
  rules: readonly CoreRule[],
  values: ReadonlyMap<string, number>,
): { violations: VarViolation[]; unknown: Array<{ ruleId: string; varId: string }> } {
  const violations: VarViolation[] = [];
  const unknown: Array<{ ruleId: string; varId: string }> = [];
  for (const r of rules) {
    const c = r.varConstraint;
    if (c === undefined) continue;
    const insts = [...values.keys()].filter((k) => k.startsWith(`${c.varId}@`));
    if (insts.length === 0) { unknown.push({ ruleId: r.id, varId: c.varId }); continue; }
    for (const k of insts.sort()) {
      const v = values.get(k)!;
      // a non-number is not "satisfied" but unknown
      if (!Number.isFinite(v)) { unknown.push({ ruleId: r.id, varId: c.varId }); continue; }
      if (c.min !== undefined && v < c.min) violations.push({ ruleId: r.id, instance: k, value: v, bound: 'min', limit: c.min });
      if (c.max !== undefined && v > c.max) violations.push({ ruleId: r.id, instance: k, value: v, bound: 'max', limit: c.max });
    }
  }
  return { violations, unknown };
}

/* ───────────── storage in system values ───────────── */

export const RULE_FIELD_PREFIX = 'rule:';

/** System rules from values (broken JSON — a loud error with the id). */
/** Strict read (kept for compatibility): the first rejected record throws. The product uses `rulesFromValuesReport`. */
export function rulesFromValues(values: LayerValues, systemId: string): CoreRule[] {
  const r = rulesFromValuesReport(values, systemId);
  if (r.rejected.length > 0) throw new Error(r.rejected[0]!.reason);
  return r.items;
}

/** Local failure instead of "all or nothing": a defective rule goes to `rejected` (key and reason), the rest are read. */
export function rulesFromValuesReport(values: LayerValues, systemId: string): { items: CoreRule[]; rejected: Array<{ key: string; reason: string }> } {
  const f = values[layerKey(systemId, 'legal', '@system')] ?? {};
  const rejected: Array<{ key: string; reason: string }> = [];
  const out: CoreRule[] = [];
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith(RULE_FIELD_PREFIX)) continue;
    try {
      if (typeof v !== 'string') throw new Error(`правило ${k}: ожидался JSON-текст`);
      let r: CoreRule;
      try { r = JSON.parse(v) as CoreRule; } catch { throw new Error(`правило ${k}: битый JSON`); }
      if (r.id !== k.slice(RULE_FIELD_PREFIX.length)) throw new Error(`правило ${k}: id внутри «${r.id}» не совпадает с ключом`);
      const issues = ruleIssues(r);
      if (issues.length > 0) throw new Error(`правило «${r.id}»: ${issues.join('; ')}`);
      out.push(r);
    } catch (e) {
      rejected.push({ key: k, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { rejected, items: out.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

/** Writes/deletes a rule in the system values (returns a new values object). */
export function putRule(values: LayerValues, systemId: string, rule: CoreRule | { id: string; delete: true }): LayerValues {
  const key = layerKey(systemId, 'legal', '@system');
  const fields = { ...(values[key] ?? {}) };
  const f = `${RULE_FIELD_PREFIX}${rule.id}`;
  if ('delete' in rule) delete fields[f];
  else {
    const issues = ruleIssues(rule);
    if (issues.length > 0) throw new Error(`правило «${rule.id}»: ${issues.join('; ')}`);
    fields[f] = JSON.stringify(rule);
  }
  const next = { ...values };
  if (Object.keys(fields).length === 0) delete next[key];
  else next[key] = fields;
  return next;
}
