/**
 * The map: mainline, tentacles, path cards, statuses.
 *
 *  • edge type: mainline (an edge of the mainline path) / tentacle (everything else);
 *  • path card: where and under what condition it branches off, the steps, where
 *    it rejoins or breaks off, the reason, whether the reason is still alive, the source;
 *  • tentacle status: not digitized → drawn → decided (cut / moved into the
 *    mainline / formalized / left manual); going back is only explicit.
 *
 * Storage — as for rules: values of the system, namespace `flow`,
 * target `@system`, field `path:<id>` = the card JSON — it travels with save, export and versions.
 */
import type { SandboxNet } from './sandbox.js';
import type { LayerValues } from './layers/types.js';
import { layerKey } from './layers/types.js';
import type { SourceTag } from './vars/types.js';
import type { LogMap } from './log-map.js';
import { hashNetwork } from '@ops/core';
import { edgeTargetsOf } from './layers/system.js';

/**
 * Log step name → station id: the import truncates a name to 24
 * characters and makes it unique (`…_2`), so log names must not be compared with ids.
 * For a network not built from a log the ids are the names.
 */
export function logNodeToId(net: SandboxNet): (name: string) => string {
  const p = net.provenance;
  const m = p?.kind === 'log-import' ? new Map(p.stations.map((s) => [s.logNode, s.id])) : new Map<string, string>();
  return (name) => m.get(name) ?? name;
}

export type PathStatus = 'raw' | 'drawn' | 'cut' | 'mainline' | 'formalized' | 'manual';
export const PATH_STATUS_LABEL: Record<PathStatus, string> = {
  raw: 'не оцифровано',
  drawn: 'прорисовано',
  cut: 'решено: срезано',
  mainline: 'решено: в магистраль',
  formalized: 'решено: формализовано',
  manual: 'решено: оставлено ручным',
};
/** Allowed status transitions (forward; a rollback to "drawn" is an explicit revision of the decision) */
const NEXT: Record<PathStatus, PathStatus[]> = {
  raw: ['drawn'],
  drawn: ['cut', 'mainline', 'formalized', 'manual', 'raw'],
  cut: ['drawn'],
  mainline: ['drawn'],
  formalized: ['drawn'],
  manual: ['drawn'],
};

export interface PathCard {
  id: string;
  /** where it branches off (a mainline step) and under what condition */
  from: string;
  condition: string;
  /** steps of the tentacle in order */
  steps: string[];
  /** where it rejoins the mainline; null — it breaks off */
  rejoin: string | null;
  reason: string;
  reasonAlive?: boolean;
  status: PathStatus;
  /** share of cases from the log (if the path was found in the log) */
  share?: number;
  /** after rejoining, the case leaves the mainline again — this card describes only the first departure */
  moreAfterRejoin?: boolean;
  sources: SourceTag[];
}

export function setPathStatus(card: PathCard, to: PathStatus): PathCard {
  if (!NEXT[card.status].includes(to)) {
    throw new Error(`путь «${card.id}»: «${PATH_STATUS_LABEL[card.status]}» → «${PATH_STATUS_LABEL[to]}» — такого перехода нет`);
  }
  return { ...card, status: to };
}

/**
 * Cards from the log map: for each material tentacle — the branch point, the steps up to
 * rejoining the mainline (the first mainline step after the divergence that
 * has not occurred yet) or the break. Status: "drawn" if all steps exist in the network,
 * otherwise "not digitized".
 */
export function cardsFromLog(map: LogMap, net: SandboxNet): PathCard[] {
  const nodes = new Set(net.stations.map((s) => s.id));
  const idOf = logNodeToId(net);
  const main = map.mainline;
  return map.tentacles.filter((t) => t.significant).map((t) => {
    const from = t.divergeAt === 0 ? '(вход)' : main[t.divergeAt - 1]!;
    const rest = t.route.slice(t.divergeAt);
    // rejoining — the first step that lies on the mainline (forward or BACKWARD — a rework loop)
    const onMain = new Set(main);
    const k = rest.findIndex((s) => onMain.has(s));
    const steps = k < 0 ? rest : rest.slice(0, k);
    const rejoin = k < 0 ? null : rest[k]!;
    // a tentacle again after rejoining? (the tail does not match the mainline from the rejoin point)
    const tail = k < 0 ? [] : rest.slice(k);
    const mainTail = k < 0 ? [] : main.slice(main.indexOf(rejoin!));
    const more = k >= 0 && JSON.stringify(tail) !== JSON.stringify(mainTail);
    return {
      // the id is derived from the CONTENT: re-parsing the log gives the same id — a human's decision is not overwritten by another tentacle
      id: `p-${hashNetwork({ from, steps, rejoin }).slice(0, 12)}`,
      from,
      condition: '',
      steps,
      rejoin,
      reason: '',
      status: steps.every((s) => nodes.has(idOf(s))) ? 'drawn' : 'raw',
      share: t.share,
      ...(more ? { moreAfterRejoin: true } : {}),
      sources: [{ kind: 'log', note: `${t.count} случаев из ${map.cases}` }],
    } satisfies PathCard;
  });
}

/**
 * Type of a network edge: on the mainline path (neighbouring mainline steps) — mainline,
 * otherwise tentacle. The key is the edge's value target (`edgeTargetsOf`: all node kinds,
 * parallel edges — by key); mainline steps are resolved through the log node name.
 */
export function edgeKinds(net: SandboxNet, mainline: readonly string[]): Record<string, 'mainline' | 'tentacle'> {
  const idOf = logNodeToId(net);
  const ids = mainline.map(idOf);
  const mainEdges = new Set<string>();
  for (let i = 1; i < ids.length; i++) mainEdges.add(JSON.stringify([ids[i - 1], ids[i]]));
  const out: Record<string, 'mainline' | 'tentacle'> = {};
  for (const e of edgeTargetsOf(net)) out[e.target] = mainEdges.has(JSON.stringify([e.from, e.to])) ? 'mainline' : 'tentacle';
  return out;
}

/* ───────────── storage ───────────── */

export const PATH_FIELD_PREFIX = 'path:';
const STATUSES = Object.keys(PATH_STATUS_LABEL) as PathStatus[];

/** Strict read (compatibility): the first rejected record is a loud error. The product uses `pathsFromValuesReport`. */
export function pathsFromValues(values: LayerValues, systemId: string): PathCard[] {
  const r = pathsFromValuesReport(values, systemId);
  if (r.rejected.length > 0) throw new Error(r.rejected[0]!.reason);
  return r.items;
}

/** Refusals are local rather than "all or nothing": a defective path goes to `rejected` (key and reason), the rest are read. */
export function pathsFromValuesReport(values: LayerValues, systemId: string): { items: PathCard[]; rejected: Array<{ key: string; reason: string }> } {
  const f = values[layerKey(systemId, 'flow', '@system')] ?? {};
  const rejected: Array<{ key: string; reason: string }> = [];
  const out: PathCard[] = [];
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith(PATH_FIELD_PREFIX)) continue;
    try {
      if (typeof v !== 'string') throw new Error(`путь ${k}: ожидался JSON-текст`);
      let c: PathCard;
      try { c = JSON.parse(v) as PathCard; } catch { throw new Error(`путь ${k}: битый JSON`); }
      if (c.id !== k.slice(PATH_FIELD_PREFIX.length)) throw new Error(`путь ${k}: id внутри «${c.id}» не совпадает с ключом`);
      if (!STATUSES.includes(c.status)) throw new Error(`путь «${c.id}»: статус «${String(c.status)}» неизвестен`);
      if (!Array.isArray(c.steps) || !c.steps.every((s) => typeof s === 'string')) throw new Error(`путь «${c.id}»: шаги — список строк`);
      out.push(c);
    } catch (e) {
      rejected.push({ key: k, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { rejected, items: out.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

export function putPath(values: LayerValues, systemId: string, card: PathCard | { id: string; delete: true }): LayerValues {
  const key = layerKey(systemId, 'flow', '@system');
  const fields = { ...(values[key] ?? {}) };
  const f = `${PATH_FIELD_PREFIX}${card.id}`;
  if ('delete' in card) delete fields[f];
  else {
    if (!/^[A-Za-z0-9_.-]+$/.test(card.id)) throw new Error(`путь: id «${card.id}» — латиница, цифры, _ . -`);
    // empty steps are legal only for a pure return (a loop back without extra steps)
    if (card.steps.length === 0 && card.rejoin === null) throw new Error(`путь «${card.id}»: нет шагов и нет возврата`);
    fields[f] = JSON.stringify(card);
  }
  const next = { ...values };
  if (Object.keys(fields).length === 0) delete next[key];
  else next[key] = fields;
  return next;
}
