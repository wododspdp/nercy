/**
 * Фаза 6 (§3в.6 плана): ПРАВИЛА — объект ядра рядом с переменной (заменяют юр-слой).
 *
 * Одно правило — один объект. Механика:
 *  • старшинство: правило с бо́льшим старшинством ПЕРЕБИВАЕТ младшее на той же
 *    цели и в том же предмете («рецептурные — своя цена поверх всех тарифов») —
 *    это не противоречие;
 *  • противоречие — только при РАВНОМ старшинстве и несовместимых требованиях;
 *  • матрица по узлу «записано × соблюдается»;
 *  • правило, выраженное числом, — ограничение на переменную (проверка по
 *    вычисленным значениям);
 *  • граница: цена соблюдения против пользы — только для внутренних правил и
 *    рекомендаций; закон и договор — ограничения, их не «взвешивают».
 *
 * Хранение (решение ночи Н20): в значениях системы, пространство `legal`, цель
 * `@system`, поле `rule:<id>` = JSON паспорта — так правила сами едут в «💾»,
 * выгрузку, снимок версии и смысловой диф.
 */
import type { SourceTag } from './vars/types.js';
import type { LayerValues } from './layers/types.js';
import { layerKey } from './layers/types.js';

export type RuleHardness = 'law' | 'internal' | 'advice';
export type RuleEnforced = 'yes' | 'partial' | 'no' | 'unknown';
export type RuleCategory =
  | 'tariff' | 'limit' | 'routing' | 'format' | 'naming' | 'rounding' | 'order' | 'calc' | 'threshold'
  | 'heuristic' | 'priority' | 'escalation' | 'sod' | 'access' | 'decision-right' | 'deadline' | 'other';

/** Где действует: узел, ребро (цель значений ребра), объект, вид случая, вся система. */
export interface RuleScope { kind: 'node' | 'edge' | 'object' | 'case-kind' | 'system'; id: string }

/** Требование: число, диапазон или текст (текст сравнить нельзя — «нужен разбор», не противоречие). */
export type RuleRequirement =
  | { kind: 'value'; value: number | string; unit?: string }
  | { kind: 'range'; min?: number; max?: number; unit?: string }
  | { kind: 'text'; text: string };

export interface CoreRule {
  id: string;
  /** как в регламенте/договоре */
  text: string;
  formal: boolean;
  hardness: RuleHardness;
  sources: SourceTag[];
  where: RuleScope[];
  owner?: string;
  reason?: string;
  /** жива ли причина; undefined — не проверяли */
  reasonAlive?: boolean;
  /**
   * Трактовка импорта (У8, владелец 29.09): что выведено НЕ из полей, а из текста правила
   * («вид случая из текста: «Косметика»»). Правило с трактовкой требует подтверждения человека.
   */
  interpretation?: string;
  /** трактовку подтвердил владелец; undefined/false — не подтверждено */
  interpretationConfirmed?: boolean;
  /** больше — старше; равное — сравниваются требования */
  precedence: number;
  /** предмет требования — ключ сравнения («цена», «срок согласования», «кто подписывает») */
  subject: string;
  requirement: RuleRequirement;
  category: RuleCategory;
  written: boolean;
  enforced: RuleEnforced;
  /** «числом — ограничение на переменную»: границы в единице паспорта переменной */
  varConstraint?: { varId: string; min?: number; max?: number };
}

/* ───────────── проверка паспорта ───────────── */

const HARDNESS: readonly RuleHardness[] = ['law', 'internal', 'advice'];
const ENFORCED: readonly RuleEnforced[] = ['yes', 'partial', 'no', 'unknown'];
const CATEGORIES: readonly RuleCategory[] = [
  'tariff', 'limit', 'routing', 'format', 'naming', 'rounding', 'order', 'calc', 'threshold',
  'heuristic', 'priority', 'escalation', 'sod', 'access', 'decision-right', 'deadline', 'other',
];
const SCOPES: readonly RuleScope['kind'][] = ['node', 'edge', 'object', 'case-kind', 'system'];

/**
 * Форма паспорта (ревью Ф6, MED): правило из файла/значений могло прийти с
 * «precedence: "5"» и молча исчезнуть из разбора, без `where` — уронить всё.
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

/* ───────────── старшинство и противоречия ───────────── */

/** Совместимы ли два требования одного предмета (оба можно выполнить разом). */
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
  /** цель «вид:id» и предмет */
  scope: string;
  subject: string;
  /** действующие (старшие) правила */
  effective: string[];
  /** перебитые старшими: id → кем */
  overridden: Array<{ id: string; by: string[] }>;
  /** противоречия: пары одного старшинства с несовместимыми требованиями */
  contradictions: Array<[string, string]>;
  /** пары, которые сравнить нельзя (текст, разные единицы) — нужен разбор человеком */
  needsReview: Array<[string, string]>;
  /**
   * Ревью У8: решение группы опирается на НЕПОДТВЕРЖДЁННУЮ трактовку (вид случая, старшинство
   * выведены из текста) — это правила группы; пусто — поля нет. Трактовку подтверждает владелец.
   */
  unconfirmed?: string[];
}

/** Подтвердить трактовку правила (владелец): до этого разбор помечает её `unconfirmed`. */
export function confirmInterpretation(r: CoreRule): CoreRule {
  return r.interpretation === undefined ? r : { ...r, interpretationConfirmed: true };
}

/**
 * Разбор по каждой паре (цель, предмет). Правила вида «вся система» действуют
 * на каждой цели, где есть хоть одно правило того же предмета.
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
  // ревью утра 29.09 (HIGH): множество предметов — ДО цикла; раньше второе системное правило
  // того же предмета находило группу «system:*», созданную первым, и молча выпадало из разбора
  // (на регламенте sales-team case — 2 из 124 правил, противоречие 15 против 20 GEL/кг не было видно)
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

/* ───────────── матрица «записано × соблюдается» ───────────── */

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

/** Цена соблюдения против пользы — только для внутренних правил и рекомендаций. */
export const costBenefitApplies = (r: CoreRule): boolean => r.hardness !== 'law';

/* ───────────── ограничения на переменные ───────────── */

export interface VarViolation { ruleId: string; instance: string; value: number; bound: 'min' | 'max'; limit: number }

/**
 * Нарушения ограничений по вычисленным значениям: `values` — экземпляр
 * «varId@цель» → число (в единице паспорта). Нет значения — не нарушение
 * (и не «соблюдено»): такие экземпляры возвращаются в `unknown`.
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
      // ревью (LOW): не-число — не «соблюдено», а неизвестно
      if (!Number.isFinite(v)) { unknown.push({ ruleId: r.id, varId: c.varId }); continue; }
      if (c.min !== undefined && v < c.min) violations.push({ ruleId: r.id, instance: k, value: v, bound: 'min', limit: c.min });
      if (c.max !== undefined && v > c.max) violations.push({ ruleId: r.id, instance: k, value: v, bound: 'max', limit: c.max });
    }
  }
  return { violations, unknown };
}

/* ───────────── хранение в значениях системы ───────────── */

export const RULE_FIELD_PREFIX = 'rule:';

/** Правила системы из значений (битый JSON — громкая ошибка с id). */
/** Строгое чтение (совместимость): первая отказанная запись — громко. Продукт — `rulesFromValuesReport`. */
export function rulesFromValues(values: LayerValues, systemId: string): CoreRule[] {
  const r = rulesFromValuesReport(values, systemId);
  if (r.rejected.length > 0) throw new Error(r.rejected[0]!.reason);
  return r.items;
}

/** «Всё или ничего» → локально (01.10): правило с дефектом — в `rejected` (ключ и причина), остальные читаются. */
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

/** Записать/удалить правило в значениях системы (новый объект значений). */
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
