/**
 * Import of regulation rules (a structured `reglament.json`, from the sales-team case) into
 * core rules (`core-rules.ts`): one regulation rule — one CoreRule object.
 *
 * What is derived and how (nothing is guessed silently):
 *  • kind (`kind`) → category by the KIND table; an unknown kind is a loud error;
 *  • where it applies: `params.category` → case kind; otherwise — the whole system;
 *  • subject: a rate — "rate of section <section>, GEL/<unit>" (the tariffs of section 2.6 and the budget
 *    tariffs of section 3.3 are different subjects); other — the rule's own subject (cannot be compared — so we do not compare);
 *  • requirement: `rate_gel` — a number GEL/<unit>; `budget_gel` — a number GEL; `max_pct`,
 *    `max_share_pct` — an upper bound, %; otherwise — the rule text;
 *  • precedence: rules of kind `priority` — 100 − priority (1 outranks all); others — 0.
 *    A priority without a category is bound to ALL tariffs of the same section with a matching
 *    "rate + unit" pair (and the same quantity threshold, if any); none found — it applies to the whole
 *    system and goes to `unbound`. A priority's own category wins over the binding.
 *  • the case kind taken from the text "Section: <kind> — …number" is an interpretation; until
 *    the owner confirms it, the parser marks the group `unconfirmed`.
 */
import type { CoreRule, RuleCategory, RuleRequirement, RuleScope } from './core-rules.js';
import { ruleIssues } from './core-rules.js';
import { dedupeById, overThreshold } from './import-config.js';

const KIND: Record<string, RuleCategory> = {
  constraint: 'limit', tariff: 'tariff', routing: 'routing', format: 'format', naming: 'naming',
  rounding: 'rounding', ordering: 'order', calc: 'calc', threshold: 'threshold', heuristic: 'heuristic',
  priority: 'priority', escalation: 'escalation', device: 'other', preparation: 'other',
};

interface RegRule { id: string; kind: string; statement: string; params: Record<string, unknown>; ref: string; note?: string }

export interface ReglamentImport {
  rules: CoreRule[];
  /** priorities that could not be bound to any tariff — they apply to the whole system */
  unbound: string[];
  /** rules with an interpretation (derived from text) — for the owner to confirm */
  interpreted: string[];
  /** local rejection instead of "all or nothing": defective rules are not imported; id (or index) and reason */
  rejected: Array<{ id: string; reason: string }>;
  /** ids of rules repeated as identical entries — collapsed into one (a warning) */
  collapsed: string[];
}

/** "rate + unit" pairs of a rule: rate_gel/unit and "per piece"/"per kg" rates (a priority with two modes). */
function ratePairs(p: Record<string, unknown>): Array<[number, string]> {
  const out: Array<[number, string]> = [];
  const r = num(p['rate_gel']);
  if (r !== undefined && typeof p['unit'] === 'string') out.push([r, p['unit']]);
  const pp = num(p['per_piece_gel']);
  if (pp !== undefined) out.push([pp, 'шт']);
  const pk = num(p['per_kg_gel']);
  if (pk !== undefined) out.push([pk, 'кг']);
  return out;
}

/** "Section: <case kind> — rate…" → the case kind from the text (an interpretation). */
// any dash ("—", "–", "-"); after the dash, in the same part of the phrase, a number must follow (a rate, "minimum
// cost 30"): "Attention: the rate is under revision — see the order" is not a case kind
const CASE_FROM_TEXT = /^[^:]+:\s*(.+?)\s+[—–-]\s*[^—–\d]*?\d/;
// «по умолчанию» ("by default") — only when it is the whole kind, not "everything except what is by default"
const DEFAULT_CASE = /(?:^|\s)по умолчанию$/i;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

function regRules(list: ReadonlyArray<readonly [unknown, number]>, rejected: Array<{ id: string; reason: string }>): RegRule[] {
  // a defective rule goes to rejected, the rest are read (i — index in the original rules array)
  return list.flatMap(([r, i]) => {
    const id = isObj(r) && typeof r['id'] === 'string' && r['id'] !== '' ? r['id'] : `rules[${i}]`;
    const bad = (reason: string): RegRule[] => { rejected.push({ id, reason }); return []; };
    if (!isObj(r)) return bad(`регламент: rules[${i}] — объект`);
    for (const k of ['id', 'kind', 'statement', 'ref'] as const) {
      if (typeof r[k] !== 'string' || r[k] === '') return bad(`регламент: rules[${i}].${k} — непустая строка`);
    }
    if (!isObj(r['params'])) return bad(`регламент: правило «${String(r['id'])}» — params объект`);
    return [r as unknown as RegRule];
  });
}

const rateSubject = (ref: string, unit: string): string => `ставка п.${ref}, GEL/${unit}`;

function requirementOf(r: RegRule): RuleRequirement {
  const p = r.params;
  const rate = num(p['rate_gel']);
  if (rate !== undefined && typeof p['unit'] === 'string') return { kind: 'value', value: rate, unit: `GEL/${p['unit']}` };
  const budget = num(p['budget_gel']);
  if (budget !== undefined) return { kind: 'value', value: budget, unit: 'GEL' };
  const pct = num(p['max_pct']) ?? num(p['max_share_pct']);
  if (pct !== undefined) return { kind: 'range', max: pct, unit: '%' };
  return { kind: 'text', text: r.statement };
}

export function rulesFromReglament(json: unknown): ReglamentImport {
  const rejected: Array<{ id: string; reason: string }> = [];
  // unreadable input (no rules array) — refuse entirely
  if (!isObj(json) || !Array.isArray(json['rules'])) throw new Error('регламент: нет массива rules');
  const rawRules: unknown[] = json['rules'];
  // identical rules under one id — one (in collapsed); different ones — all versions go to rejected; more conflicts
  // than the threshold — the regulation is broken, refuse entirely. Comparison is on the ORIGINAL entry, before parsing (a version with
  // a defect is still a version; otherwise the other one would pass)
  const dd = dedupeById(rawRules, (r) => (isObj(r) && typeof r['id'] === 'string' && r['id'] !== '' ? r['id'] : undefined));
  if (overThreshold(dd.conflicts.length, rawRules.length)) {
    throw new Error(`регламент: id правила повторяется с разным содержанием у ${dd.conflicts.length} из ${rawRules.length} правил (больше порога) — регламент битый`);
  }
  for (const id of dd.conflicts) rejected.push({ id, reason: `регламент: правило «${id}» повторяется с разным содержанием — отброшены все версии` });
  const collapsed = dd.collapsed;
  const all = regRules(rawRules.map((r, i) => [r, i] as const).filter(([, i]) => dd.keep.has(i)), rejected);
  const src = all.filter((r) => {
    if (r.kind in KIND) return true;
    rejected.push({ id: r.id, reason: `регламент: правило «${r.id}» — неизвестный вид «${r.kind}»` });
    return false;
  });
  const tariffs = src.filter((r) => r.kind === 'tariff' && typeof r.params['category'] === 'string' && ratePairs(r.params).length > 0);
  const unbound: string[] = [];
  const interpreted: string[] = [];
  const build = (r: RegRule): CoreRule => {
    const p = r.params;
    let where: RuleScope[] = typeof p['category'] === 'string' ? [{ kind: 'case-kind', id: p['category'] }] : [{ kind: 'system', id: '@system' }];
    let precedence = 0;
    const interp: string[] = [];
    if (r.kind === 'priority' && typeof p['category'] === 'string') {
      // a priority's own category wins over binding by rate (it used to be lost)
      const pr = num(p['priority']);
      if (pr === undefined || !Number.isInteger(pr) || pr < 1) throw new Error(`регламент: приоритет «${r.id}» — целое ≥ 1`);
      precedence = 100 - pr;
    } else if (r.kind === 'priority') {
      const pr = num(p['priority']);
      if (pr === undefined || !Number.isInteger(pr) || pr < 1) throw new Error(`регламент: приоритет «${r.id}» — целое ≥ 1`);
      precedence = 100 - pr;
      // bind to ALL tariffs of the same section whose "rate + unit" pair matches the priority's pair
      const pairs = ratePairs(p);
      // a quantity threshold on a priority ("up to N — per piece, above N — by weight") — its modes are the tariffs
      // with THE SAME threshold; a single matching rate without a threshold is not a mode (7 GEL/kg occurs in different kinds)
      const thr = num(p['threshold_qty']);
      const same = tariffs.filter((t) => t.ref === r.ref
        && ratePairs(t.params).some(([v, u]) => pairs.some(([pv, pu]) => pv === v && pu === u))
        && (thr === undefined || num(t.params['max_qty']) === thr || num(t.params['min_qty_exclusive']) === thr));
      const cats = [...new Set(same.map((t) => t.params['category'] as string))];
      if (cats.length > 0) {
        where = cats.map((id) => ({ kind: 'case-kind' as const, id }));
        if (cats.length > 1) interp.push(`приоритет привязан по ставкам к ${cats.length} тарифам: ${cats.map((c) => `«${c}»`).join(', ')}`);
      } else unbound.push(r.id);
    } else if (r.kind === 'tariff' && typeof p['category'] !== 'string') {
      // the case kind comes from the text "Section: <kind> — …"; «по умолчанию» applies to the whole system and yields to specific ones
      const m = CASE_FROM_TEXT.exec(r.statement);
      if (m !== null) {
        const cat = m[1]!.trim();
        if (DEFAULT_CASE.test(cat) && !/кроме/i.test(cat)) {
          precedence = -1;
          interp.push(`умолчание из текста: «${cat}» — уступает любому частному тарифу`);
        } else {
          where = [{ kind: 'case-kind', id: cat }];
          interp.push(`вид случая из текста: «${cat}»`);
        }
      }
    }
    const req = requirementOf(r);
    const subject = num(p['rate_gel']) !== undefined && typeof p['unit'] === 'string' ? rateSubject(r.ref, p['unit']) : `${r.kind}: ${r.id}`;
    const rule: CoreRule = {
      id: r.id,
      text: r.statement,
      formal: true,
      hardness: 'internal',
      sources: [{ kind: 'document', note: `регламент «Консоль» п.${r.ref}` }],
      where,
      precedence,
      subject,
      requirement: req,
      category: KIND[r.kind]!,
      written: true,
      enforced: 'unknown',
      ...(interp.length > 0 ? { interpretation: interp.join('; '), interpretationConfirmed: false } : {}),
    };
    const issues = ruleIssues(rule);
    if (issues.length > 0) throw new Error(`регламент: правило «${r.id}»: ${issues.join('; ')}`);
    if (interp.length > 0) interpreted.push(r.id);
    return rule;
  };
  const rules = src.flatMap((r) => {
    try {
      return [build(r)];
    } catch (e) {
      rejected.push({ id: r.id, reason: e instanceof Error ? e.message : String(e) });
      return [];
    }
  });
  const ok = new Set(rules.map((r) => r.id));
  return { rules, unbound: unbound.filter((id) => ok.has(id)), interpreted, rejected, collapsed };
}
