/**
 * The object-centric event model — OCEL 2.0.
 *
 * Objects of different types (job, cargo, document, payment, consolidation, deal…),
 * object ↔ object relationships with a qualifier, events that touch several
 * objects. Three flows — work, data, money — are set by
 * the object type (`flow`). The older `material` is read as an alias of `work`.
 *
 * Here: parsing of OCEL 2.0 JSON (an allow-list, garbage is a loud error, ids are preserved),
 * lossless export (the round trip import → export → import gives the same), rollups over
 * related objects ("the consolidation's value = Σ of the values of its deals") with thresholds on two
 * levels, a route by case id (variants).
 *
 * Plus CSV import (below). Not here: links of variable formulas across
 * objects (the "object" scope in the variable engine).
 *
 * Time is compared as a MOMENT (`ms`), not as a string: "09:00+03:00" is earlier than "07:00Z".
 */

import { parseCsvReport, detectDelimiter } from './import-log.js';
import { canonicalJson, dedupeById, overThreshold } from './import-config.js';

export type OcelAttrType = 'string' | 'float' | 'integer' | 'boolean' | 'time';
export type Flow = 'work' | 'data' | 'money';

export interface OcelType { name: string; attributes: Array<{ name: string; type: OcelAttrType }>; flow?: Flow }
export interface OcelRel { objectId: string; qualifier: string }
/** `time` is optional: without it the value is "always" (the import → export round trip does not add it) */
export interface OcelObjAttr { name: string; time?: string; value: string | number | boolean }
export interface OcelObject { id: string; type: string; attributes: OcelObjAttr[]; relationships: OcelRel[] }
export interface OcelEvent {
  id: string;
  type: string;
  time: string;
  attributes: Array<{ name: string; value: string | number | boolean }>;
  relationships: OcelRel[];
}
export interface Ocel { objectTypes: OcelType[]; eventTypes: OcelType[]; objects: OcelObject[]; events: OcelEvent[] }

/* ───────────── parsing ───────────── */

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const TYPES: readonly OcelAttrType[] = ['string', 'float', 'integer', 'boolean', 'time'];
const FLOWS: readonly Flow[] = ['work', 'data', 'money'];
/** Aliases of older flow names (kept for compatibility until they can be removed). */
const FLOW_ALIAS: Readonly<Record<string, Flow>> = { material: 'work' };

function str(x: unknown, where: string): string {
  if (typeof x !== 'string' || x === '') throw new Error(`OCEL: ${where} — нужна непустая строка`);
  return x;
}
const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|z|[+-]\d{2}(?::?\d{2})?)?)?$/;
/**
 * ISO 8601 allows the zone "±hh" (Date.parse does not understand it — it is converted to "±hh:00") and a lowercase "z"
 * (which it does understand). A time WITHOUT a zone is UTC (Date.parse would take the machine's zone: the result would depend on the computer).
 */
export const hasZone = (t: string): boolean => !/[T ]\d{2}:\d{2}/.test(t) || /(Z|z|[+-]\d{2}(?::?\d{2})?)$/.test(t);
const norm = (t: string): string => (hasZone(t) ? t : `${t}Z`).replace(/([+-]\d{2})$/, (_m, h: string) => (/[T ]\d{2}:\d{2}/.test(t) ? `${h}:00` : h));

/** Strict ISO 8601 (`Date.parse` accepted "1", "Sep 1 2026", "2026-02-30"). */
export function isIsoTime(t: string): boolean {
  const m = ISO.exec(t);
  if (m === null || Number.isNaN(Date.parse(norm(t)))) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

/** A moment in time, ms — for comparison (strings with different zones cannot be compared as strings). */
export const ms = (t: string): number => Date.parse(norm(t));

/**
 * A performer from an attribute value: a string — trimmed; a number — its string
 * (an employee number is a performer too); yes/no and anything else — empty ("false" is never a performer).
 */
export function actorValue(v: string | number | boolean | undefined): string {
  if (typeof v === 'string') return v.trim();
  return typeof v === 'number' ? String(v) : '';
}

function time(x: unknown, where: string, report: OcelImportReport | null = null): string {
  const t = str(x, where);
  if (!isIsoTime(t)) throw new Error(`OCEL: ${where} — «${t}» не время ISO 8601`);
  if (report !== null && !hasZone(t)) report.timesWithoutZone++;
  return t;
}

/** allow-list of fields: an unknown field is a loud error (dropping it silently = losing it in the round trip). In "report" mode it is ignored and counted. */
function onlyKeys(o: Record<string, unknown>, allowed: readonly string[], where: string, report: OcelImportReport | null = null): void {
  for (const k of Object.keys(o)) {
    if (allowed.includes(k)) continue;
    if (report !== null) { dropped(report, `незнакомое поле «${k}» в ${where.replace(/\[\d+\]/g, '[]')} — пропущено`, `${where}.${k}`); continue; }
    throw new Error(`OCEL: ${where} — незнакомое поле «${k}» (молча не выбрасываю)`);
  }
}
/**
 * Refusals are local rather than "all or nothing": in "report" mode
 * a defect in one record drops THAT record (or field); the kind goes to `report.dropped`, examples to `droppedExamples`.
 */
function dropped(report: OcelImportReport, kind: string, example: string): void {
  report.dropped[kind] = (report.dropped[kind] ?? 0) + 1;
  if (report.droppedExamples.length < 5) report.droppedExamples.push(`${kind}: ${example.length > 120 ? `${example.slice(0, 120)}…` : example}`);
}
/** A refusal that fails the whole input even in "report" mode (a debatable class: referential integrity). */
class OcelIntegrityError extends Error {}
/** "Report" mode: a defective record is dropped (the kind goes to the report); strict mode and integrity refusals are loud. */
function lenient<T>(report: OcelImportReport | null, kind: string, fn: () => T): T | null {
  if (report === null) return fn();
  try {
    return fn();
  } catch (e) {
    if (e instanceof OcelIntegrityError) throw e;
    dropped(report, kind, e instanceof Error ? e.message.replace(/^OCEL: /, '') : String(e));
    return null;
  }
}
function val(x: unknown, where: string): string | number | boolean {
  if (typeof x === 'string' || typeof x === 'boolean') return x;
  if (typeof x === 'number' && Number.isFinite(x)) return x;
  throw new Error(`OCEL: ${where} — значение должно быть строкой, конечным числом или да/нет`);
}
/**
 * "Report" mode: the value is not recorded — `null`, or an empty string for a declared non-string
 * type. Such a value does not become an attribute and is counted in the report. In strict mode — false
 * (then `val` / the type check raise an error).
 */
function unrecorded(report: OcelImportReport | null, declared: OcelAttrType | undefined, v: unknown, key: string): boolean {
  if (report === null) return false;
  // null for an UNDECLARED attribute is also an unrecorded value, not a refusal of the whole log
  // (there is no value — it does not go to undeclaredAttributes: only kept values go there);
  // an attribute without a value key is an unrecorded value too
  if (v !== null && v !== undefined && !(declared !== undefined && v === '' && declared !== 'string')) return false;
  bump(report.missingValues, key);
  return true;
}
const bump = (r: Record<string, number>, key: string): void => { r[key] = (r[key] ?? 0) + 1; };
/** "report" mode: an array/object value fits no OCEL type — dropped and counted (strict mode — a loud error in val) */
function composite(report: OcelImportReport | null, v: unknown, key: string): boolean {
  if (report === null || typeof v !== 'object' || v === null) return false;
  bump(report.typeMismatchValues, key);
  if (report.typeExamples.length < 5) report.typeExamples.push(`${key} = ${Array.isArray(v) ? '[…]' : '{…}'} не подходит ни к одному типу — отброшено`);
  return true;
}
function rels(x: unknown, where: string, report: OcelImportReport | null = null): OcelRel[] {
  if (x === undefined) return [];
  if (!Array.isArray(x)) {
    if (report !== null) { dropped(report, 'связи записи — не массив, пропущены', where); return []; }
    throw new Error(`OCEL: ${where}.relationships — массив`);
  }
  return x.flatMap((r, i) => {
    const one = lenient(report, 'связь с дефектом — отброшена', () => {
      if (!isObj(r)) throw new Error(`OCEL: ${where}.relationships[${i}] — объект`);
      onlyKeys(r, ['objectId', 'qualifier'], `${where}.relationships[${i}]`, report);
      let q = r['qualifier'];
      if (q !== undefined && typeof q !== 'string') {
        if (report === null || !(typeof q === 'number' || typeof q === 'boolean')) throw new Error(`OCEL: ${where}.relationships[${i}].qualifier — строка`);
        dropped(report, 'квалификатор связи — не строка, взята его строка', `${where}.relationships[${i}]`);
        q = String(q);
      }
      return { objectId: str(r['objectId'], `${where}.relationships[${i}].objectId`), qualifier: (q as string | undefined) ?? '' };
    });
    return one === null ? [] : [one];
  });
}
function types(x: unknown, where: string, report: OcelImportReport | null = null): OcelType[] {
  if (!Array.isArray(x)) throw new Error(`OCEL: ${where} — массив`);
  const seen = new Map<string, string>();
  return x.flatMap((t, i) => {
    const one = lenient(report, `объявление типа (${where}) с дефектом — отброшено`, (): OcelType | null => {
      if (!isObj(t)) throw new Error(`OCEL: ${where}[${i}] — объект`);
      onlyKeys(t, ['name', 'attributes', 'flow'], `${where}[${i}]`, report);
      const name = str(t['name'], `${where}[${i}].name`);
      const prev = seen.get(name);
      if (prev !== undefined) {
        // identical declarations are collapsed; DIFFERENT ones are debatable (removing a declaration = changing the coercion
        // of values across the whole log): the whole input is refused
        if (report !== null && prev === canonicalJson(t)) { dropped(report, `дубль объявления типа (${where}) — одинаковые схлопнуты`, `«${name}»`); return null; }
        throw new OcelIntegrityError(`OCEL: ${where} — тип «${name}» повторяется`);
      }
      seen.set(name, canonicalJson(t));
      let attrs = t['attributes'] ?? [];
      if (!Array.isArray(attrs)) {
        if (report === null) throw new Error(`OCEL: ${where}[${i}].attributes — массив`);
        dropped(report, `атрибуты типа — не массив, пропущены`, `${where} «${name}»`);
        attrs = [];
      }
      const rawFlow = t['flow'];
      let flow = typeof rawFlow === 'string' ? (FLOW_ALIAS[rawFlow] ?? rawFlow) : rawFlow;
      if (flow !== undefined && !FLOWS.includes(flow as Flow)) {
        if (report === null) throw new Error(`OCEL: ${where}[${i}].flow — work | data | money`);
        dropped(report, 'поток типа неизвестен — снят', `${where} «${name}»`);
        flow = undefined;
      }
      return {
        name,
        attributes: (attrs as unknown[]).flatMap((a, j) => {
          const decl = lenient(report, 'объявление атрибута с дефектом — атрибут считается необъявленным', () => {
            if (!isObj(a)) throw new Error(`OCEL: ${where}[${i}].attributes[${j}] — объект`);
            onlyKeys(a, ['name', 'type'], `${where}[${i}].attributes[${j}]`, report);
            const ty = a['type'];
            if (!TYPES.includes(ty as OcelAttrType)) throw new Error(`OCEL: ${where}[${i}].attributes[${j}].type «${String(ty)}» — неизвестный тип`);
            return { name: str(a['name'], `${where}[${i}].attributes[${j}].name`), type: ty as OcelAttrType };
          });
          return decl === null ? [] : [decl];
        }),
        ...(flow !== undefined ? { flow: flow as Flow } : {}),
      };
    });
    return one === null ? [] : [one];
  });
}

/**
 * Duplicate object/event ids, "report" mode: identical
 * records become one, different ones — all versions are dropped (references to the id become dangling and are counted); with more
 * conflicts than the threshold the export is considered broken and refused as a whole. Strict mode is unchanged (a duplicate is a loud parsing error).
 */
function dedupeRecords(list: unknown[], what: 'объект' | 'событие', report: OcelImportReport | null): Set<number> | null {
  if (report === null) return null;
  const idOf = (x: unknown): string | undefined => (isObj(x) && typeof x['id'] === 'string' ? x['id'] : undefined);
  const { keep, collapsed, conflicts } = dedupeById(list, idOf);
  // records are counted, not ids (a conflict of 3 versions — 3 dropped; for collapsed ones — the extra copies)
  const per = new Map<string, number>();
  for (const x of list) { const id = idOf(x); if (id !== undefined) per.set(id, (per.get(id) ?? 0) + 1); }
  if (overThreshold(conflicts.length, list.length)) {
    throw new OcelIntegrityError(`OCEL: id повторяется с разными записями у ${conflicts.length} из ${list.length} ${what === 'объект' ? 'объектов' : 'событий'} (больше порога) — выгрузка битая`);
  }
  for (const id of collapsed) for (let n = 1; n < per.get(id)!; n++) dropped(report, `дубль id (${what}) — одинаковые записи схлопнуты`, `«${id}»`);
  for (const id of conflicts) for (let n = 0; n < per.get(id)!; n++) dropped(report, `дубль id (${what}) — записи различаются, отброшены все версии`, `«${id}»`);
  return keep;
}

/**
 * The import report of "report" mode: real OCEL 2.0 exports contain
 * unrecorded values (`null`, an empty string for a non-string type) and references to objects outside the file.
 * Strict mode rejected such a log as a whole; "report" mode is NOT silent — everything is counted here:
 * an unrecorded value does not become an attribute, a dangling reference does not enter the model but is counted.
 */
export interface OcelImportReport {
  /** event→object relationships in the file (including dangling ones) */
  e2o: number;
  /** object→object relationships in the file (including dangling ones) */
  o2o: number;
  e2oDangling: number;
  o2oDangling: number;
  /** "type.attribute" → how many unrecorded values were dropped */
  missingValues: Record<string, number>;
  /** the first dangling references — for the human */
  danglingExamples: string[];
  /** "type.attribute" → number/boolean values of a declared string, their string form is taken (lossless) */
  coercedValues: Record<string, number>;
  /** "type.attribute" → values that do not fit the declared type in any other way; they do not enter the model */
  typeMismatchValues: Record<string, number>;
  /** "type.attribute" → values of an attribute not declared in the type; the value is kept */
  undeclaredAttributes: Record<string, number>;
  /** the first cases of coercion/dropping — for the human */
  typeExamples: string[];
  /** timestamps without a zone (read as UTC) */
  timesWithoutZone: number;
  /** local refusals: the kind of what was dropped/skipped → count */
  dropped: Record<string, number>;
  /** the first cases — for the human */
  droppedExamples: string[];
  /** types not declared in objectTypes/eventTypes but found on records — declared implicitly (without attributes) */
  implicitTypes: string[];
  /** types that differ only in letter case — groups of names (a warning; they are not merged) */
  caseClashTypes: string[];
}

/** OCEL 2.0 JSON → model. A dangling reference, a duplicate id, an unknown type, `null` in a value — a loud error. */
export function parseOcel(text: string): Ocel {
  return parseWith(text, null);
}

/** OCEL 2.0 JSON → model + report: unrecorded values and dangling references are counted instead of failing the import. */
export function parseOcelReport(text: string): { ocel: Ocel; report: OcelImportReport } {
  const dict = (): Record<string, number> => Object.create(null) as Record<string, number>;
  const report: OcelImportReport = {
    e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: dict(), danglingExamples: [],
    coercedValues: dict(), typeMismatchValues: dict(), undeclaredAttributes: dict(), typeExamples: [], timesWithoutZone: 0,
    dropped: dict(), droppedExamples: [], implicitTypes: [], caseClashTypes: [],
  };
  const ocel = parseWith(text, report);
  return { ocel, report };
}

function parseWith(text: string, report: OcelImportReport | null): Ocel {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('OCEL: это не JSON'); }
  if (!isObj(raw)) throw new Error('OCEL: ожидался объект');
  onlyKeys(raw, ['objectTypes', 'eventTypes', 'objects', 'events'], 'корень', report);
  const objectTypes = types(raw['objectTypes'], 'objectTypes', report);
  const eventTypes = types(raw['eventTypes'], 'eventTypes', report);
  const oT = new Set(objectTypes.map((t) => t.name));
  const eT = new Set(eventTypes.map((t) => t.name));
  /** "report" mode: the record's type is not declared — declare it implicitly (without attributes) and count it */
  const implicit = (list: OcelType[], known: Set<string>, type: string, kind: string): boolean => {
    if (report === null) return false;
    known.add(type);
    list.push({ name: type, attributes: [] });
    report.implicitTypes.push(`${kind} «${type}»`);
    return true;
  };
  const oDeclRaw = new Map(objectTypes.map((t) => [t.name, new Map(t.attributes.map((a) => [a.name, a.type]))]));
  const eDeclRaw = new Map(eventTypes.map((t) => [t.name, new Map(t.attributes.map((a) => [a.name, a.type]))]));
  if (!Array.isArray(raw['objects']) || !Array.isArray(raw['events'])) throw new Error('OCEL: нужны массивы objects и events');
  const ids = new Set<string>();
  /** attributes of a record: not an array — empty; a defective attribute (no name, time not ISO, garbage in the value) is dropped */
  const attrList = (x: unknown, where: string): unknown[] => {
    if (Array.isArray(x)) return x;
    if (report === null) throw new Error(`OCEL: ${where}.attributes — массив`);
    dropped(report, 'атрибуты записи — не массив, пропущены', where);
    return [];
  };
  const keepObj = dedupeRecords(raw['objects'], 'объект', report);
  const objects: OcelObject[] = raw['objects'].flatMap((o, i) => {
    if (keepObj !== null && !keepObj.has(i)) return [];
    const one = lenient(report, 'объект с дефектом — отброшен', (): OcelObject => {
      if (!isObj(o)) throw new Error(`OCEL: objects[${i}] — объект`);
      onlyKeys(o, ['id', 'type', 'attributes', 'relationships'], `objects[${i}]`, report);
      const id = str(o['id'], `objects[${i}].id`);
      // strict mode: a duplicate id is a loud error ("report" mode resolved duplicates beforehand — dedupeRecords)
      if (ids.has(id)) throw new OcelIntegrityError(`OCEL: объект «${id}» повторяется`);
      const type = str(o['type'], `objects[${i}].type`);
      if (!oT.has(type) && !implicit(objectTypes, oT, type, 'тип объекта')) throw new Error(`OCEL: объект «${id}» — тип «${type}» не объявлен`);
      ids.add(id);
      return {
        id, type,
        attributes: attrList(o['attributes'] ?? [], `objects[${i}]`).flatMap((a, j) => {
          const one2 = lenient(report, 'атрибут объекта с дефектом — отброшен', () => {
            if (!isObj(a)) throw new Error(`OCEL: objects[${i}].attributes[${j}] — объект`);
            onlyKeys(a, ['name', 'time', 'value'], `objects[${i}].attributes[${j}]`, report);
            const t = a['time'] === undefined ? undefined : time(a['time'], `objects[${i}].attributes[${j}].time`, report);
            const name = str(a['name'], `objects[${i}].attributes[${j}].name`);
            if (unrecorded(report, oDeclRaw.get(type)?.get(name), a['value'], `${type}.${name}`)) return [];
            if (composite(report, a['value'], `${type}.${name}`)) return [];
            return [{ name, ...(t !== undefined ? { time: t } : {}), value: val(a['value'], `объект «${id}».${String(a['name'])}`) }];
          });
          return one2 ?? [];
        }),
        relationships: rels(o['relationships'], `objects[${i}]`, report),
      };
    });
    return one === null ? [] : [one];
  });
  const evIds = new Set<string>();
  const keepEv = dedupeRecords(raw['events'], 'событие', report);
  const events: OcelEvent[] = raw['events'].flatMap((e, i) => {
    if (keepEv !== null && !keepEv.has(i)) return [];
    const one = lenient(report, 'событие с дефектом (нет id/типа/времени ISO) — отброшено', (): OcelEvent => {
      if (!isObj(e)) throw new Error(`OCEL: events[${i}] — объект`);
      onlyKeys(e, ['id', 'type', 'time', 'attributes', 'relationships'], `events[${i}]`, report);
      const id = str(e['id'], `events[${i}].id`);
      // strict mode: a duplicate event id is a loud error ("report" mode — dedupeRecords)
      if (evIds.has(id)) throw new OcelIntegrityError(`OCEL: событие «${id}» повторяется`);
      const type = str(e['type'], `events[${i}].type`);
      const t = time(e['time'], `events[${i}].time`, report);
      if (!eT.has(type) && !implicit(eventTypes, eT, type, 'тип события')) throw new Error(`OCEL: событие «${id}» — тип «${type}» не объявлен`);
      evIds.add(id);
      return {
        id, type, time: t,
        attributes: attrList(e['attributes'] ?? [], `events[${i}]`).flatMap((a, j) => {
          const one2 = lenient(report, 'атрибут события с дефектом — отброшен', () => {
            if (!isObj(a)) throw new Error(`OCEL: events[${i}].attributes[${j}] — объект`);
            onlyKeys(a, ['name', 'value'], `events[${i}].attributes[${j}]`, report);
            const name = str(a['name'], `events[${i}].attributes[${j}].name`);
            if (unrecorded(report, eDeclRaw.get(type)?.get(name), a['value'], `${type}.${name}`)) return [];
            if (composite(report, a['value'], `${type}.${name}`)) return [];
            return [{ name, value: val(a['value'], `событие «${id}».${String(a['name'])}`) }];
          });
          return one2 ?? [];
        }),
        relationships: rels(e['relationships'], `events[${i}]`, report),
      };
    });
    return one === null ? [] : [one];
  });
  if (report !== null) {
    // types that differ only in letter case ("Order"/"order") — a warning, not a merge
    const clash = (list: OcelType[], kind: string): void => {
      const by = new Map<string, string[]>();
      for (const t of list) { const k = t.name.toLowerCase(); by.set(k, [...(by.get(k) ?? []), t.name]); }
      for (const names of by.values()) if (names.length > 1) report.caseClashTypes.push(`${kind}: ${names.map((n) => `«${n}»`).join(', ')}`);
    };
    clash(objectTypes, 'тип объекта');
    clash(eventTypes, 'тип события');
    // "report" mode: a dangling reference is counted and goes to the examples, but not into the model
    const keep = (from: string, list: OcelRel[], kind: 'e2o' | 'o2o'): OcelRel[] => list.filter((r) => {
      report[kind]++;
      if (ids.has(r.objectId)) return true;
      report[kind === 'e2o' ? 'e2oDangling' : 'o2oDangling']++;
      if (report.danglingExamples.length < 5) report.danglingExamples.push(`${from} → ${r.objectId}`);
      return false;
    });
    for (const o of objects) o.relationships = keep(`объект «${o.id}»`, o.relationships, 'o2o');
    for (const e of events) e.relationships = keep(`событие «${e.id}»`, e.relationships, 'e2o');
  }
  for (const o of objects) for (const r of o.relationships) {
    if (!ids.has(r.objectId)) throw new Error(`OCEL: объект «${o.id}» ссылается на несуществующий «${r.objectId}»`);
  }
  for (const e of events) for (const r of e.relationships) {
    if (!ids.has(r.objectId)) throw new Error(`OCEL: событие «${e.id}» ссылается на несуществующий объект «${r.objectId}»`);
  }
  // an attribute must be declared in the type, and the value must fit the declared type
  const declared = (list: OcelType[]): Map<string, Map<string, OcelAttrType>> =>
    new Map(list.map((t) => [t.name, new Map(t.attributes.map((a) => [a.name, a.type]))]));
  const oDecl = declared(objectTypes);
  const eDecl = declared(eventTypes);
  const fits = (ty: OcelAttrType, v: string | number | boolean): boolean => {
    if (ty === 'string') return typeof v === 'string';
    if (ty === 'boolean') return typeof v === 'boolean';
    if (ty === 'time') return typeof v === 'string' && isIsoTime(v);
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) && (ty === 'float' || Number.isInteger(n));
  };
  // in "report" mode a mismatch between a value and its declaration does not fail the log —
  // it is coerced to string when lossless, otherwise dropped; an undeclared attribute is kept; everything is counted
  const short = (v: string | number | boolean): string => { const j = JSON.stringify(v); return j.length > 40 ? `${j.slice(0, 40)}…` : j; };
  const example = (x: string): void => { if (report !== null && report.typeExamples.length < 5) report.typeExamples.push(x); };
  const settle = <A extends { name: string; value: string | number | boolean }>(decl: Map<string, OcelAttrType> | undefined, typeName: string, a: A, where: string): A[] => {
    const ty = decl?.get(a.name);
    const key = `${typeName}.${a.name}`;
    if (ty === undefined) {
      if (report === null) throw new Error(`OCEL: ${where} — атрибут «${a.name}» не объявлен в типе`);
      bump(report.undeclaredAttributes, key);
      example(`${key}: атрибут не объявлен в типе — значение оставлено`);
      return [a];
    }
    if (fits(ty, a.value)) return [a];
    if (report === null) throw new Error(`OCEL: ${where} — «${a.name}» = ${JSON.stringify(a.value)} не подходит к типу ${ty}`);
    if (ty === 'string' && (typeof a.value === 'number' || typeof a.value === 'boolean')) {
      bump(report.coercedValues, key);
      example(`${key} = ${short(a.value)} → "${String(a.value)}" (объявлен string)`);
      return [{ ...a, value: String(a.value) }];
    }
    bump(report.typeMismatchValues, key);
    example(`${key} = ${short(a.value)} не подходит к типу ${ty} — отброшено`);
    return [];
  };
  for (const o of objects) o.attributes = o.attributes.flatMap((a) => settle(oDecl.get(o.type), o.type, a, `объект «${o.id}»`));
  for (const e of events) e.attributes = e.attributes.flatMap((a) => settle(eDecl.get(e.type), e.type, a, `событие «${e.id}»`));
  return { objectTypes, eventTypes, objects, events };
}

/** Model → OCEL 2.0 JSON (the order is as in the model; ids do not change). */
export function exportOcel(m: Ocel): string {
  return JSON.stringify(m, null, 2);
}

/* ───────────── rollups over relationships ───────────── */

/** The latest (by time) value of an object's numeric attribute; none — undefined. */
export function objAttr(o: OcelObject, name: string): number | undefined {
  let best: OcelObjAttr | undefined;
  const at = (a: OcelObjAttr): number => (a.time === undefined ? -Infinity : ms(a.time));
  for (const a of o.attributes) if (a.name === name && (best === undefined || at(a) >= at(best))) best = a;
  const v = best?.value;
  // a number as a string ("12.5") is a number (the type was checked during parsing)
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

export type Agg = 'sum' | 'avg' | 'count' | 'min' | 'max';

export interface Rollup {
  /** type of the parent object (consolidation) */
  parent: string;
  /** type of the child object (deal) */
  child: string;
  /** relationship qualifier (empty — any); the relationship may point either way */
  qualifier?: string;
  attr: string;
  agg: Agg;
}

export interface RollupRow { parentId: string; value: number | null; children: string[]; missing: string[] }

/**
 * Rollup over related objects: for every parent — an aggregate of a child attribute.
 * The relationship is taken from both sides (consolidation → deals or deal → consolidation). A child
 * without the attribute goes to `missing` (loudly: a "Σ" over incomplete data is not a number but null).
 */
export function rollup(m: Ocel, r: Rollup): RollupRow[] {
  const byId = new Map(m.objects.map((o) => [o.id, o]));
  const kids = new Map<string, Set<string>>();
  const link = (p: string, c: string): void => { kids.set(p, (kids.get(p) ?? new Set()).add(c)); };
  const q = (x: OcelRel): boolean => r.qualifier === undefined || x.qualifier === r.qualifier;
  const sameType = r.parent === r.child;
  for (const o of m.objects) {
    for (const x of o.relationships) {
      if (!q(x) || x.objectId === o.id) continue; // a relationship to itself — an object is not its own child
      const other = byId.get(x.objectId)!;
      if (o.type === r.parent && other.type === r.child) link(o.id, other.id);
      // the parent and the child have the same type: the direction is only "parent → child" (as recorded)
      if (!sameType && o.type === r.child && other.type === r.parent) link(other.id, o.id);
    }
  }
  const out: RollupRow[] = [];
  for (const p of m.objects.filter((o) => o.type === r.parent)) {
    const children = [...(kids.get(p.id) ?? [])].sort();
    const vals: number[] = [];
    const missing: string[] = [];
    for (const c of children) {
      const v = objAttr(byId.get(c)!, r.attr);
      if (v === undefined) missing.push(c); else vals.push(v);
    }
    let value: number | null;
    if (r.agg === 'count') value = children.length;
    else if (children.length === 0) value = r.agg === 'sum' ? 0 : null; // Σ over an empty set = 0; mean/min/max — none
    else if (missing.length > 0 || vals.length === 0) value = null;
    else if (r.agg === 'sum') value = vals.reduce((a, b) => a + b, 0);
    else if (r.agg === 'avg') value = vals.reduce((a, b) => a + b, 0) / vals.length;
    else if (r.agg === 'min') value = Math.min(...vals);
    else value = Math.max(...vals);
    out.push({ parentId: p.id, value, children, missing });
  }
  return out;
}

export interface Threshold { max?: number; min?: number }
export type Zone = 'ok' | 'red' | 'unknown';

const zoneOf = (v: number | null | undefined, t: Threshold): Zone =>
  (v === null || v === undefined ? 'unknown'
    : (t.max !== undefined && v > t.max) || (t.min !== undefined && v < t.min) ? 'red' : 'ok');

/**
 * Thresholds on TWO levels: every deal has its own, and the consolidation has its own on the rollup.
 * The consolidation turns red independently of the deals (all deals are fine, but the sum is not).
 */
export function twoLevelZones(m: Ocel, r: Rollup, child: Threshold, parent: Threshold): {
  children: Record<string, Zone>;
  parents: Record<string, Zone>;
} {
  const children: Record<string, Zone> = {};
  for (const o of m.objects) if (o.type === r.child) children[o.id] = zoneOf(objAttr(o, r.attr), child);
  const parents: Record<string, Zone> = {};
  for (const row of rollup(m, r)) parents[row.parentId] = zoneOf(row.value, parent);
  return { children, parents };
}

/* ───────────── route by case id ───────────── */

/**
 * Route of an object: the types of the events that touched it, in time order (equal times — by
 * event id). Variants are identical routes, in descending order of the number of cases.
 */
export function routesOf(
  m: Ocel,
  objectType: string,
  isRouteEvent: (e: OcelEvent) => boolean = () => true,
): { routes: Record<string, string[]>; variants: Array<{ route: string[]; count: number; ids: string[] }> } {
  const want = new Set(m.objects.filter((o) => o.type === objectType).map((o) => o.id));
  const evs = new Map<string, OcelEvent[]>();
  for (const e of m.events) {
    if (!isRouteEvent(e)) continue;
    // an event listing the object twice (different qualifiers, "o1;o1" in CSV) appears in the route once
    for (const oid of new Set(e.relationships.map((r) => r.objectId))) {
      if (want.has(oid)) evs.set(oid, [...(evs.get(oid) ?? []), e]);
    }
  }
  const routes: Record<string, string[]> = {};
  for (const id of [...want].sort()) {
    const list = [...(evs.get(id) ?? [])].sort((a, b) => (ms(a.time) - ms(b.time)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    routes[id] = list.map((e) => e.type);
  }
  const byRoute = new Map<string, string[]>();
  for (const [id, r] of Object.entries(routes)) {
    const k = JSON.stringify(r);
    byRoute.set(k, [...(byRoute.get(k) ?? []), id]);
  }
  const variants = [...byRoute.entries()]
    .map(([k, ids]) => ({ route: JSON.parse(k) as string[], count: ids.length, ids }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : JSON.stringify(a.route) < JSON.stringify(b.route) ? -1 : 1));
  return { routes, variants };
}

/* ───────────── CSV import (a flat event log with object columns) ───────────── */


/**
 * CSV → OCEL: the columns `event_id`, `activity`, `timestamp` and one column per object
 * type `object:<type>` (ids separated by ";"). Objects are created on first
 * mention (without attributes), types — from the columns. A missing required column,
 * an empty event id, a duplicate id, a non-time — a loud error with the row.
 */
export function parseOcelCsv(text: string): Ocel {
  const r = parseOcelCsvReport(text);
  if (r.rejected.length > 0) throw new Error(r.rejected[0]!.reason);
  // strict parsing: an identical repeat of event_id is a loud error too
  if (r.warnings.length > 0) throw new Error(r.warnings[0]!);
  return r.ocel;
}

/**
 * Refusals are local rather than "all or nothing": a row with an empty event_id/activity, a non-ISO time or an object type
 * conflict goes to `rejected` (the row number and the reason), the other rows are read. Extra cells (shifted columns) still
 * refuse the whole input. A repeated event_id: identical rows become one (reported in `warnings`), different ones — all rows of that
 * id go to `rejected`; with more conflicts than the threshold the export is considered broken and refused as a whole.
 */
export function parseOcelCsvReport(text: string): { ocel: Ocel; rejected: Array<{ line: number; reason: string }>; warnings: string[]; multilineLines: number[] } {
  const rejected: Array<{ line: number; reason: string }> = [];
  const warnings: string[] = [];
  const firstLine = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const delim = detectDelimiter(firstLine);
  // object ids in a cell are separated by ";" or "|"; when the file delimiter is ";" — only "|" or quoted
  // (otherwise "o1;o2" spreads across columns — caught by the row length check below)
  const idSep = /[;|]/;
  // the row number of the FILE (after a multi-line field the record number lags behind) and the list of multi-line records
  const { rows, lines, multiline } = parseCsvReport(text, delim);
  if (rows.length < 2) throw new Error('OCEL CSV: нужна шапка и хотя бы одна строка');
  const head = rows[0]!.map((h) => h.trim());
  const col = (name: string): number => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error(`OCEL CSV: нет колонки «${name}»`);
    return i;
  };
  const iId = col('event_id');
  const iAct = col('activity');
  const iTime = col('timestamp');
  const objCols = head.map((h, i) => ({ h, i })).filter((x) => x.h.startsWith('object:'))
    .map(({ h, i }) => ({ h: `object:${h.slice('object:'.length).trim()}`, i }));
  if (objCols.length === 0) throw new Error('OCEL CSV: нет ни одной колонки «object:<тип>»');
  const colTypes = objCols.map(({ h }) => h.slice('object:'.length));
  if (colTypes.some((t) => t === '')) throw new Error('OCEL CSV: колонка «object:» без типа');
  if (new Set(colTypes).size !== colTypes.length) throw new Error('OCEL CSV: колонка типа объекта повторяется');
  const objects = new Map<string, OcelObject>();
  const events: OcelEvent[] = [];
  const acts = new Set<string>();
  // duplicate event_ids — resolved beforehand: identical rows (ignoring trailing empty cells) become one, different ones are all dropped
  const body = rows.slice(1);
  const rowKey = (r: string[]): string[] => { const t = r.map((c) => c.trim()); while (t.length > 0 && t[t.length - 1] === '') t.pop(); return t; };
  const nonEmpty = body.filter((r) => !r.every((c) => c.trim() === '')).length;
  const dd = dedupeById(body.map(rowKey), (t) => (t.every((c) => c === '') || (t[iId] ?? '') === '' ? undefined : t[iId]));
  if (overThreshold(dd.conflicts.length, nonEmpty)) {
    throw new Error(`OCEL CSV: event_id повторяется с разными строками у ${dd.conflicts.length} из ${nonEmpty} событий (больше порога) — выгрузка битая`);
  }
  const conflictIds = new Set(dd.conflicts);
  for (const id of dd.collapsed) warnings.push(`OCEL CSV: событие «${id}» повторяется одинаковыми строками — схлопнуто в одно`);
  const seen = new Set<string>();
  body.forEach((r, k) => {
    if (r.every((c) => c.trim() === '')) return;
    const line = lines[k + 1] ?? k + 2;
    if (r.length > head.length) {
      throw new Error(`OCEL CSV, строка ${line}: ячеек ${r.length} при ${head.length} колонках — `
        + `id объектов при разделителе «${delim}» пиши через «|» или бери ячейку в кавычки`);
    }
    const id = (r[iId] ?? '').trim();
    const reject = (reason: string): void => { rejected.push({ line, reason: `OCEL CSV, строка ${line}: ${reason}` }); };
    if (id === '') return reject('пустой event_id');
    if (conflictIds.has(id)) return reject(`событие «${id}» повторяется с разными строками — отброшены все версии`);
    if (!dd.keep.has(k)) return;
    if (seen.has(id)) throw new Error(`OCEL CSV, строка ${line}: событие «${id}» повторяется`);
    seen.add(id);
    const act = (r[iAct] ?? '').trim();
    if (act === '') return reject('пустая activity');
    const t = (r[iTime] ?? '').trim();
    if (!isIsoTime(t)) return reject(`«${t}» не время ISO 8601`);
    // objects of a row — check all first, then write: a rejected row leaves no objects behind
    const rowObjs: Array<{ oid: string; type: string }> = [];
    for (const { h, i } of objCols) {
      const type = h.slice('object:'.length);
      for (const oid of (r[i] ?? '').split(idSep).map((x) => x.trim()).filter(Boolean)) {
        const prevType = (objects.get(oid) ?? rowObjs.find((o) => o.oid === oid))?.type;
        if (prevType !== undefined && prevType !== type) return reject(`объект «${oid}» — тип «${type}», а раньше был «${prevType}»`);
        rowObjs.push({ oid, type });
      }
    }
    acts.add(act);
    const relationships: OcelRel[] = [];
    for (const { oid, type } of rowObjs) {
      if (!objects.has(oid)) objects.set(oid, { id: oid, type, attributes: [], relationships: [] });
      relationships.push({ objectId: oid, qualifier: '' });
    }
    events.push({ id, type: act, time: t, attributes: [], relationships });
  });
  return {
    ocel: {
      objectTypes: objCols.map(({ h }) => ({ name: h.slice('object:'.length), attributes: [] })),
      eventTypes: [...acts].sort().map((name) => ({ name, attributes: [] })),
      objects: [...objects.values()],
      events,
    },
    rejected,
    warnings,
    multilineLines: multiline.filter((x) => x > 0).map((x) => lines[x] ?? x + 1),
  };
}
