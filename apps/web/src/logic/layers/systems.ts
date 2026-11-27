/**
 * The "Systems" layer.
 *
 * A system passport: owner, criticality, cost, lifetime, the nodes it works
 * on. An interface is an edge of the DATA FLOW between systems with a method:
 * API / file / manual transfer / chat. A finding is a manual transfer or a chat between
 * two CRITICAL systems (a transfer error hits both). The node where
 * such a transfer is done is red.
 *
 * Storage — as for rules and path cards: values of the system, namespace
 * `systems`, target `@system`, fields `system:<id>` and `iface:<id>` = JSON.
 */
import { findSecret, ID_PATHS, redactSecrets } from '../secrets.js';
import { layerKey, type LayerDef, type LayerFigure, type LayerInput, type LayerValues, type Zone } from './types.js';

export type Criticality = 'high' | 'medium' | 'low';
export type IfaceMethod = 'api' | 'file' | 'manual' | 'chat';
export const METHOD_LABEL: Record<IfaceMethod, string> = { api: 'API', file: 'файл', manual: 'ручной перенос', chat: 'чат' };

export interface SystemPassport {
  id: string;
  name: string;
  owner: string;
  criticality: Criticality;
  /** cost of ownership per year (money) */
  costPerYear?: number;
  /** how many more years it will live */
  lifetimeYears?: number;
}

export interface SystemInterface {
  id: string;
  from: string;
  to: string;
  method: IfaceMethod;
  /** the process node where data is transferred (for manual/chat) */
  node?: string;
  /** what is transferred */
  data?: string;
}

export interface SystemFinding {
  ifaceId: string;
  node?: string;
  severity: 'red' | 'warn';
  text: string;
}

const MANUAL: readonly IfaceMethod[] = ['manual', 'chat'];

/** Findings: a manual transfer/chat between critical systems — red; between any others — a warning. */
export function systemFindings(systems: readonly SystemPassport[], ifaces: readonly SystemInterface[]): SystemFinding[] {
  const byId = new Map(systems.map((s) => [s.id, s]));
  const out: SystemFinding[] = [];
  for (const i of ifaces) {
    const a = byId.get(i.from);
    const b = byId.get(i.to);
    if (a === undefined || b === undefined) {
      throw new Error(`интерфейс «${i.id}»: система «${a === undefined ? i.from : i.to}» не описана`);
    }
    if (!MANUAL.includes(i.method)) continue;
    const both = a.criticality === 'high' && b.criticality === 'high';
    out.push({
      ifaceId: i.id,
      ...(i.node !== undefined ? { node: i.node } : {}),
      severity: both ? 'red' : 'warn',
      text: `${METHOD_LABEL[i.method]} «${a.name}» → «${b.name}»${i.data ? ` (${i.data})` : ''}`
        + (both ? ' — между двумя КРИТИЧНЫМИ системами: ошибка переноса бьёт по обеим' : ''),
    });
  }
  return out;
}

/* ───────────── storage ───────────── */

const CRIT: readonly Criticality[] = ['high', 'medium', 'low'];
const METHODS: readonly IfaceMethod[] = ['api', 'file', 'manual', 'chat'];
const ID = /^[A-Za-z0-9_.-]+$/;

function check(kind: 'system' | 'iface', x: SystemPassport | SystemInterface): void {
  if (!ID.test(x.id)) throw new Error(`${kind === 'system' ? 'система' : 'интерфейс'}: id «${x.id}» — латиница, цифры, _ . -`);
  if (kind === 'system') {
    const s = x as SystemPassport;
    if (!CRIT.includes(s.criticality)) throw new Error(`система «${s.id}»: критичность — high | medium | low`);
    if (typeof s.name !== 'string' || s.name.trim() === '') throw new Error(`система «${s.id}»: нет имени`);
  } else {
    const i = x as SystemInterface;
    if (!METHODS.includes(i.method)) throw new Error(`интерфейс «${i.id}»: способ — api | file | manual | chat`);
    if (i.from === i.to) throw new Error(`интерфейс «${i.id}»: система сама в себя`);
  }
}

export function systemsFromValues(values: LayerValues, systemId: string): { systems: SystemPassport[]; ifaces: SystemInterface[] } {
  const { systems, ifaces } = systemsFromValuesReport(values, systemId);
  return { systems, ifaces };
}

/**
 * Refusals are local rather than "all or nothing": a broken record (JSON, id, criticality, method) or an interface
 * to an undescribed system is dropped and named in `dropped`; the rest of the layer is read (one record used to disable the whole layer).
 */
export function systemsFromValuesReport(values: LayerValues, systemId: string): { systems: SystemPassport[]; ifaces: SystemInterface[]; dropped: string[] } {
  const f = values[layerKey(systemId, 'systems', '@system')] ?? {};
  const systems: SystemPassport[] = [];
  let ifaces: SystemInterface[] = [];
  const dropped: string[] = [];
  for (const [k, v] of Object.entries(f)) {
    const kind = k.startsWith('system:') ? 'system' : k.startsWith('iface:') ? 'iface' : null;
    if (kind === null) continue;
    try {
      if (typeof v !== 'string') throw new Error(`${k}: ожидался JSON-текст`);
      let x: SystemPassport | SystemInterface;
      try { x = JSON.parse(v) as SystemPassport | SystemInterface; } catch { throw new Error(`${k}: битый JSON`); }
      if (x.id !== k.slice(k.indexOf(':') + 1)) throw new Error(`${k}: id внутри «${x.id}» не совпадает с ключом`);
      check(kind, x);
      if (kind === 'system') systems.push(x as SystemPassport); else ifaces.push(x as SystemInterface);
    } catch (e) {
      dropped.push(e instanceof Error ? e.message : String(e));
    }
  }
  const known = new Set(systems.map((s) => s.id));
  ifaces = ifaces.filter((i) => {
    if (known.has(i.from) && known.has(i.to)) return true;
    dropped.push(`интерфейс «${i.id}»: система «${known.has(i.from) ? i.to : i.from}» не описана`);
    return false;
  });
  const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : 1);
  return { systems: systems.sort(byId), ifaces: ifaces.sort(byId), dropped };
}

export function putSystemsItem(values: LayerValues, systemId: string, kind: 'system' | 'iface', x: SystemPassport | SystemInterface | { id: string; delete: true }): LayerValues {
  const key = layerKey(systemId, 'systems', '@system');
  const fields = { ...(values[key] ?? {}) };
  const f = `${kind}:${x.id}`;
  if ('delete' in x) delete fields[f];
  else {
    check(kind, x);
    // no secrets are stored in "Systems" (models go to git)
    const hit = findSecret(x, ID_PATHS);
    if (hit !== null) throw new Error(`системы: ${kind === 'system' ? 'система' : 'интерфейс'} — ${hit.path === '' ? 'ключ поля' : `поле «${hit.path}»`}: ${hit.what}. Секреты не храним: только сведения о них. Не сохранено.`);
    fields[f] = JSON.stringify(x);
  }
  const next = { ...values };
  if (Object.keys(fields).length === 0) delete next[key];
  else next[key] = fields;
  return next;
}

/* ───────────── layer ───────────── */

/** broken data (an import) does not crash the screen — the error goes to the layer summary */
function safe(input: LayerInput): { systems: SystemPassport[]; findings: SystemFinding[]; error: string | null; dropped: string[] } {
  try {
    const { systems, ifaces, dropped } = systemsFromValuesReport(input.values, input.systemId);
    return { systems, findings: systemFindings(systems, ifaces), error: null, dropped };
  } catch (e) {
    return { systems: [], findings: [], error: e instanceof Error ? e.message : String(e), dropped: [] };
  }
}

/**
 * Whether the layer has data: with no described system or with broken
 * data the layer is neutral (grey, "no data") and does not take part in choosing key nodes.
 * A layer without data used to colour stations "ok" and raise the key-node threshold.
 */
export function systemsHasData(input: LayerInput): boolean {
  const s = safe(input);
  return s.error === null && s.systems.length > 0;
}

export function systemsZone(input: LayerInput, id: string): Zone {
  const s = safe(input);
  if (s.error !== null || s.systems.length === 0) return 'none';
  const f = s.findings.filter((x) => x.node === id);
  if (f.some((x) => x.severity === 'red')) return 'red';
  if (f.length > 0) return 'warn';
  if (!input.net.stations.some((st) => st.id === id)) return 'none';
  // dropped records — "ok" is not proven
  return s.dropped.length > 0 ? 'warn' : 'ok';
}

export function systemsSummary(input: LayerInput): LayerFigure[] {
  const { systems, findings: f, error, dropped } = safe(input);
  if (error !== null) return [{ label: '⛔ Данные слоя «Системы»', value: error }];
  return [
    ...(dropped.length > 0 ? [{ label: `⚠ Не загружено записей: ${dropped.length}`, value: redactSecrets(dropped.slice(0, 3).join('; ') + (dropped.length > 3 ? ' …' : '')) }] : []),
    { label: 'Систем', value: `${systems.length} (критичных ${systems.filter((s) => s.criticality === 'high').length})` },
    { label: 'Ручной перенос между критичными', value: String(f.filter((x) => x.severity === 'red').length) },
    { label: 'Прочий ручной перенос / чат', value: String(f.filter((x) => x.severity === 'warn').length) },
  ];
}

export const systemsLayer: LayerDef = {
  id: 'systems',
  name: 'Системы',
  color: 'var(--layer-systems, #0e7490)',
  stages: [7, 8],
  status: 'active',
  targets: ['node'],
  summary: systemsSummary,
  zone: systemsZone,
  hasData: systemsHasData,
};
