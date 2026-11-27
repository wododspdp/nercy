/**
 * СПРАВОЧНИК → ПЕРЕМЕННЫЕ: одна величина — одна переменная, остальное — алиасы.
 *
 * Аудит docs/audit/inventory-tabs.md §4.4 нашёл дубли по именам среди 456
 * записей справочника (REF_TERMS, REF_FORMULAS, REF_METRICS, REF_PRINCIPLES,
 * GLOSSARY). Здесь группировка воспроизводится ДЕТЕРМИНИРОВАННЫМ кодом; сам
 * справочник (@ops/tasks) только читается и не меняется.
 *
 * ── Идентификаторы ────────────────────────────────────────────────────────
 * id записей REF_* берутся как есть (t-/m-/f-/p-). Записи старого GLOSSARY
 * получают префикс `core:` (как в аудите: core:little, core:wip): их голые id
 * (`little`, `wip`) — отдельное пространство имён.
 *
 * ── Имена записи ──────────────────────────────────────────────────────────
 * REF_*: `en` и `ru`. GLOSSARY: `term` (одно имя, язык смешанный).
 *
 * ── Нормализация имени (normalizeName) ────────────────────────────────────
 *  1. NFKC, нижний регистр, ё→е;
 *  2. содержимое круглых скобок ВЫРЕЗАЕТСЯ вместе со скобками
 *     («WIP (Work in Process)» → «wip»): в скобках живут расшифровки и
 *     уточнения, а не имя;
 *  3. апострофы удаляются без пробела («Little's» → «littles»);
 *  4. любая последовательность не-букв и не-цифр → один пробел
 *     («Drum-Buffer-Rope» → «drum buffer rope», «Cp / Cpk» → «cp cpk»);
 *  5. служебные слова-артикли `the`, `a`, `an` выбрасываются;
 *  6. пустой результат — не ключ.
 *
 * ── Что склеивается ───────────────────────────────────────────────────────
 * Две записи — одна группа, если у них совпал хотя бы один нормализованный
 * ключ. Группы объединяются транзитивно (union-find): A~B по EN-имени и B~C
 * по RU-имени дают одну группу {A,B,C}.
 *
 * Два исключения (обе — против ЛОЖНОЙ склейки, обе под тестом):
 *  · GENERIC_KEYS: ключ из одного родового слова («law», «закон») не склеивает.
 *    После вырезания скобок «Law (Utilization)», «Law (Capacity)» и ещё два
 *    закона Factory Physics превращаются в голое «law» — это разные законы.
 *  · KEY_EXCLUSIONS: запись не отдаёт конкретный ключ. m-throughput-money
 *    («Throughput (T, throughput accounting)», единица `$/time`) — проход ToC в
 *    деньгах; по ключу «throughput» он склеился бы с m-throughput (TH, `units/time`).
 *    Разная единица — разные величины.
 *
 * ── Почему не 61, а меньше (см. тест) ─────────────────────────────────────
 * Аудит считал «группой» каждое РАЗЛИЧНОЕ множество записей с общим именем
 * (без транзитивного слияния): при правилах 1–6 и без исключений таких
 * множеств ровно 61. Одна и та же пара обычно совпадает и по EN, и по RU, а
 * множества разного состава (например, {t-arl, m-arl} по «arl» и
 * {t-arl, m-arl, f-arl-shewhart} по RU-имени) — это одна величина. После
 * union-find остаётся 50 групп (119 записей); исключения число групп не
 * меняют (50, 115 записей) — см. тест «ФАКТ после union-find».
 *
 * ── Каноническая запись группы ────────────────────────────────────────────
 * Приоритет вида: metric > formula > term > principle > core; при равенстве —
 * меньший id (сравнение строк по кодам, без локали).
 * Почему метрика выше формулы: переменная — это величина с ЕДИНИЦЕЙ и
 * ОПРЕДЕЛЕНИЕМ. Оба поля в справочнике есть только у метрики (RefMetric.unit,
 * RefMetric.definition). Формула (RefFormula) — отношение между несколькими
 * величинами, у неё нет ни единицы, ни определения. Термин — определение без
 * единицы; принцип — закон/эвристика; core — старый упрощённый глоссарий.
 *
 * ── variable / concept ───────────────────────────────────────────────────
 * Группа — `variable`, если в ней есть метрика или формула; иначе `concept`
 * (понятие, закон, эвристика: не величина). concept-группы в каталог
 * переменных не попадают, но их алиасы связываются (canonicalOf работает).
 */

import {
  GLOSSARY,
  REF_FORMULAS,
  REF_METRICS,
  REF_PRINCIPLES,
  REF_TERMS,
} from '@ops/tasks';
import type { VarDef } from './types.js';

/* ── записи справочника в одном виде ──────────────────────────────────── */

export type RefKind = 'metric' | 'formula' | 'term' | 'principle' | 'core';

/** Порядок = приоритет канонической записи (меньше — сильнее). */
export const KIND_PRIORITY: readonly RefKind[] = ['metric', 'formula', 'term', 'principle', 'core'];

export interface RefRecord {
  id: string;
  kind: RefKind;
  names: string[];
  /** определение КАК ЕСТЬ (метрика/термин/core), у формулы и принципа — нет */
  definition?: string;
  unit?: string;
}

function collectRecords(): RefRecord[] {
  const out: RefRecord[] = [];
  for (const m of REF_METRICS) out.push({ id: m.id, kind: 'metric', names: [m.en, m.ru], definition: m.definition, unit: m.unit });
  for (const f of REF_FORMULAS) out.push({ id: f.id, kind: 'formula', names: [f.en, f.ru] });
  for (const t of REF_TERMS) out.push({ id: t.id, kind: 'term', names: [t.en, t.ru], definition: t.definition });
  for (const p of REF_PRINCIPLES) out.push({ id: p.id, kind: 'principle', names: [p.en, p.ru] });
  for (const g of GLOSSARY) out.push({ id: `core:${g.id}`, kind: 'core', names: [g.term], definition: g.definition });
  return out;
}

export const REF_RECORDS: readonly RefRecord[] = collectRecords();
const BY_ID = new Map(REF_RECORDS.map((r) => [r.id, r]));

/* ── нормализация ─────────────────────────────────────────────────────── */

const STOP_WORDS = new Set(['the', 'a', 'an']);

export function normalizeName(name: string): string {
  let s = name.normalize('NFKC').toLowerCase().replace(/ё/g, 'е');
  s = s.replace(/\([^)]*\)/g, ' ');
  s = s.replace(/['’ʼ`]/g, '');
  s = s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return s
    .split(' ')
    .filter((w) => w !== '' && !STOP_WORDS.has(w))
    .join(' ');
}

/** Ключ из одного родового слова не идентифицирует величину. */
export const GENERIC_KEYS: ReadonlySet<string> = new Set(['law', 'закон']);

/** Запись → ключи, которые она НЕ отдаёт (с причиной). */
export const KEY_EXCLUSIONS: Readonly<Record<string, { keys: string[]; why: string }>> = {
  'm-throughput-money': {
    keys: ['throughput'],
    why: 'проход ToC в деньгах ($/time), а не поток штук TH (units/time) — разные величины',
  },
};

export interface GroupingOptions {
  /** применять GENERIC_KEYS и KEY_EXCLUSIONS (false — «как в аудите») */
  exclusions: boolean;
}

/** Нормализованный ключ → множество id записей с таким именем. */
export function collectNameKeys(opts: GroupingOptions = { exclusions: true }): Map<string, Set<string>> {
  const keys = new Map<string, Set<string>>();
  for (const r of REF_RECORDS) {
    for (const name of r.names) {
      const k = normalizeName(name);
      if (k === '') continue;
      if (opts.exclusions && GENERIC_KEYS.has(k)) continue;
      if (opts.exclusions && KEY_EXCLUSIONS[r.id]?.keys.includes(k)) continue;
      let set = keys.get(k);
      if (!set) keys.set(k, (set = new Set()));
      set.add(r.id);
    }
  }
  return keys;
}

/* ── union-find ───────────────────────────────────────────────────────── */

export class UnionFind {
  private parent = new Map<string, string>();
  find(x: string): string {
    let root = x;
    while (true) {
      const p = this.parent.get(root) ?? root;
      if (p === root) break;
      root = p;
    }
    // сжатие пути
    let cur = x;
    while (cur !== root) {
      const next = this.parent.get(cur) ?? cur;
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

/** Классы эквивалентности (только размер ≥ 2), каждый — отсортированный список id. */
export function groupIds(opts: GroupingOptions = { exclusions: true }): string[][] {
  const uf = new UnionFind();
  for (const ids of collectNameKeys(opts).values()) {
    const arr = [...ids];
    for (let i = 1; i < arr.length; i++) uf.union(arr[0]!, arr[i]!);
  }
  const byRoot = new Map<string, string[]>();
  for (const r of REF_RECORDS) {
    const root = uf.find(r.id);
    let g = byRoot.get(root);
    if (!g) byRoot.set(root, (g = []));
    g.push(r.id);
  }
  return [...byRoot.values()]
    .filter((g) => g.length > 1)
    .map((g) => g.sort(cmp))
    .sort((a, b) => cmp(a[0]!, b[0]!));
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* ── каноническая запись ──────────────────────────────────────────────── */

export function pickCanonical(ids: readonly string[]): string {
  let best = ids[0]!;
  for (const id of ids.slice(1)) {
    const pa = KIND_PRIORITY.indexOf(BY_ID.get(id)!.kind);
    const pb = KIND_PRIORITY.indexOf(BY_ID.get(best)!.kind);
    if (pa < pb || (pa === pb && id < best)) best = id;
  }
  return best;
}

/* ── экспорт групп ────────────────────────────────────────────────────── */

export interface ReferenceGroup {
  canonical: string;
  aliases: string[];
  kind: 'variable' | 'concept';
  /** исходные имена всех записей группы (без повторов, в порядке id) */
  names: string[];
}

function buildGroups(): ReferenceGroup[] {
  return groupIds().map((ids) => {
    const canonical = pickCanonical(ids);
    const hasQuantity = ids.some((id) => {
      const k = BY_ID.get(id)!.kind;
      return k === 'metric' || k === 'formula';
    });
    const names: string[] = [];
    for (const id of ids) for (const n of BY_ID.get(id)!.names) if (!names.includes(n)) names.push(n);
    return {
      canonical,
      aliases: ids.filter((id) => id !== canonical),
      kind: hasQuantity ? 'variable' : 'concept',
      names,
    };
  });
}

export const REFERENCE_GROUPS: ReferenceGroup[] = buildGroups();

const GROUP_OF = new Map<string, ReferenceGroup>();
for (const g of REFERENCE_GROUPS) for (const id of [g.canonical, ...g.aliases]) GROUP_OF.set(id, g);

/** Каноническая запись для id; вне групп — сам id. Идемпотентна. */
export function canonicalOf(id: string): string {
  return GROUP_OF.get(id)?.canonical ?? id;
}

/** Все НЕканонические записи группы, в которую входит id ([] вне групп). */
export function aliasesOf(id: string): string[] {
  return [...(GROUP_OF.get(id)?.aliases ?? [])];
}

/* ── черновые паспорта переменных ─────────────────────────────────────── */

export type ReferenceVarSeed = Pick<VarDef, 'id' | 'name' | 'meaning' | 'unit' | 'scope' | 'kind' | 'aliases'> & {
  /** запись справочника, из которой взят паспорт */
  source: string;
  /** откуда взято определение (id записи) — если не из канонической */
  meaningFrom?: string;
  /** что владельцу уточнить */
  notes: string[];
};

/** id справочника → id переменной: [a-z0-9_]. */
export function toVarId(refId: string): string {
  return refId.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function ruName(r: RefRecord): string {
  // REF_*: names = [en, ru]; core: names = [term]
  return r.kind === 'core' ? r.names[0]! : r.names[1]!;
}

/**
 * Паспорта-черновики: по одной переменной на каждую variable-группу и на каждую
 * метрику/формулу вне групп. concept-группы и одиночные термины/принципы сюда
 * не входят. Определение и единица — ДОСЛОВНО из справочника; единицы нет —
 * пустая строка и пометка. Ничего не выдумывается.
 */
export function REFERENCE_VARIABLE_SEEDS(): ReferenceVarSeed[] {
  const out: ReferenceVarSeed[] = [];
  const seen = new Set<string>();
  for (const r of REF_RECORDS) {
    if (r.kind !== 'metric' && r.kind !== 'formula') continue;
    const canonical = canonicalOf(r.id);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    const c = BY_ID.get(canonical)!;
    const group = GROUP_OF.get(canonical);
    const members = group ? [group.canonical, ...group.aliases] : [canonical];
    const notes: string[] = ['scope=system по умолчанию — уточнить'];

    let meaning = c.definition ?? '';
    let meaningFrom: string | undefined;
    if (meaning === '') {
      // у формулы определения нет — берём дословно у записи той же группы по приоритету
      const donor = members
        .filter((id) => id !== canonical && BY_ID.get(id)!.definition)
        .sort((a, b) => KIND_PRIORITY.indexOf(BY_ID.get(a)!.kind) - KIND_PRIORITY.indexOf(BY_ID.get(b)!.kind) || cmp(a, b))[0];
      if (donor) {
        meaning = BY_ID.get(donor)!.definition!;
        meaningFrom = donor;
      } else {
        notes.push('определения в справочнике нет — смысл пишет владелец');
      }
    }

    const unit = c.unit ?? '';
    if (unit === '') notes.push('единицы в справочнике нет — указать');

    out.push({
      id: toVarId(canonical),
      name: ruName(c),
      meaning,
      unit,
      scope: 'system',
      kind: 'input',
      aliases: group ? [...group.aliases] : [],
      source: canonical,
      ...(meaningFrom ? { meaningFrom } : {}),
      notes,
    });
  }
  return out;
}
