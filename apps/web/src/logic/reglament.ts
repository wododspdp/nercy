/**
 * Импорт правил регламента (структурированный `reglament.json`, срез sales-team case «Консоль») в
 * правила ядра (`core-rules.ts`): одно правило регламента — один объект CoreRule.
 *
 * Что выводится и как (ничего не угадывается молча):
 *  • вид (`kind`) → категория по таблице KIND; незнакомый вид — громкая ошибка;
 *  • где действует: `params.category` → вид случая; иначе — вся система;
 *  • предмет: ставка — «ставка п.<раздел>, GEL/<ед.>» (тарифы ТНВТ п.2.6 и бюджета п.3.3 —
 *    разные предметы); прочее — собственный предмет правила (сравнить нельзя — не сравниваем);
 *  • требование: `rate_gel` — число GEL/<ед.>; `budget_gel` — число GEL; `max_pct`,
 *    `max_share_pct` — верхняя граница, %; иначе — текст правила;
 *  • старшинство: правила вида `priority` — 100 − priority (1 — старше всех); прочие — 0.
 *    Приоритет без категории привязывается ко ВСЕМ тарифам того же раздела с совпавшей парой
 *    «ставка + единица» (и тем же порогом количества, если он есть) — У7; ни одного — на всю
 *    систему и в `unbound`. Своя категория у приоритета — главнее привязки.
 *  • У8: вид случая из текста «Раздел: <вид> — …число» — трактовка (interpretation), до
 *    подтверждения владельцем разбор помечает группу `unconfirmed`.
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
  /** приоритеты, которые не удалось привязать ни к одному тарифу — действуют на всю систему */
  unbound: string[];
  /** правила с трактовкой (выведено из текста) — на подтверждение владельцу */
  interpreted: string[];
  /** «всё или ничего» → локально (01.10): правила с дефектом — не импортированы, id (или номер) и причина */
  rejected: Array<{ id: string; reason: string }>;
  /** владелец 01.10: id правил, повторённых одинаковыми записями, — схлопнуты в одно (предупреждение) */
  collapsed: string[];
}

/** Пары «ставка + единица» правила: rate_gel/unit и ставки «за шт»/«за кг» (приоритет с двумя режимами). */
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

/** «Раздел: <вид случая> — ставка…» → вид случая из текста (трактовка). */
// тире любое («—», «–», «-»); после тире в той же части фразы — число (ставка, «минимальная
// стоимость 30»): «Внимание: ставка пересматривается — см. приказ» — не вид случая (ревью)
const CASE_FROM_TEXT = /^[^:]+:\s*(.+?)\s+[—–-]\s*[^—–\d]*?\d/;
// «по умолчанию» — только весь вид целиком, не «всё, кроме того, что по умолчанию»
const DEFAULT_CASE = /(?:^|\s)по умолчанию$/i;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);

function regRules(list: ReadonlyArray<readonly [unknown, number]>, rejected: Array<{ id: string; reason: string }>): RegRule[] {
  // правило с дефектом — в rejected, остальные читаются (i — индекс в исходном массиве rules)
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
  // нечитаемый вход (нет массива rules) — отказ целиком
  if (!isObj(json) || !Array.isArray(json['rules'])) throw new Error('регламент: нет массива rules');
  const rawRules: unknown[] = json['rules'];
  // владелец 01.10: одинаковые правила под одним id — одно (в collapsed), разные — все версии в rejected; конфликтов
  // больше порога — регламент битый, отказ целиком. Сравнение — по ИСХОДНОЙ записи, до разбора (ревью 01.10: версия с
  // дефектом — тоже версия; иначе проходила другая)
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
      // своя категория у приоритета — главнее привязки по ставке (ревью: терялась)
      const pr = num(p['priority']);
      if (pr === undefined || !Number.isInteger(pr) || pr < 1) throw new Error(`регламент: приоритет «${r.id}» — целое ≥ 1`);
      precedence = 100 - pr;
    } else if (r.kind === 'priority') {
      const pr = num(p['priority']);
      if (pr === undefined || !Number.isInteger(pr) || pr < 1) throw new Error(`регламент: приоритет «${r.id}» — целое ≥ 1`);
      precedence = 100 - pr;
      // У7: ко ВСЕМ тарифам того же раздела, чья пара «ставка + единица» совпала с парой приоритета
      const pairs = ratePairs(p);
      // порог количества у приоритета («до N — поштучно, свыше N — по весу») — его режимы это тарифы
      // с ТЕМ ЖЕ порогом; одна совпавшая ставка без порога — не режим (7 GEL/кг бывает у разных видов)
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
      // У8: вид случая — из текста «Раздел: <вид> — …»; «по умолчанию» — на всю систему, уступает частным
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
