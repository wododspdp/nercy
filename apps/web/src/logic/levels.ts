/**
 * Levels. Any node can be expanded into its own map
 * (company → process → subprocess → step). The engine knows nothing about the hierarchy — before
 * a run the nested map is FLATTENED into a flat graph; the ids of expanded nodes are
 * the path `parent/node` (stable).
 *
 * A nested map contains stations only; the way out is an edge to `@out` (from there — along the
 * exits of the expanded node, shares are multiplied). A nested map must not reference
 * nodes outside it — a loud error (otherwise expanding would silently change the graph
 * around it). The skeleton of levels is APQC PCF: the process code and name with a mandatory
 * reference to APQC (licence) — the `pcf` field.
 */
import type { SandboxNet, SandboxStation, SandboxEdge } from './sandbox.js';

export const LEVEL_OUT = '@out';
export const LEVEL_SEP = '/';
export const APQC_ATTRIBUTION = 'APQC Process Classification Framework® (PCF), © APQC, www.apqc.org';

export interface SubMap {
  /** entry of the nested map (a local id) */
  entry: string;
  stations: SandboxStation[];
  /** expansions one level down (by local ids) */
  subnets?: Record<string, SubMap>;
  /** APQC PCF: process code and name of this level */
  pcf?: { code: string; name: string };
}

export type LeveledNet = SandboxNet & { subnets?: Record<string, SubMap> };

function checkSub(parent: string, sub: SubMap): void {
  const ids = new Set<string>();
  for (const s of sub.stations) {
    if (s.id.includes(LEVEL_SEP)) throw new Error(`уровни: «${parent}» — id «${s.id}» с «/» (зарезервировано под путь)`);
    if (ids.has(s.id)) throw new Error(`уровни: «${parent}» — id «${s.id}» повторяется`);
    ids.add(s.id);
  }
  if (!ids.has(sub.entry)) throw new Error(`уровни: «${parent}» — вход «${sub.entry}» не среди станций`);
  for (const s of sub.stations) {
    for (const e of s.out) {
      if (e.to !== LEVEL_OUT && !ids.has(e.to)) {
        throw new Error(`уровни: «${parent}/${s.id}» ведёт в «${e.to}» — наружу только через «${LEVEL_OUT}»`);
      }
    }
  }
  for (const k of Object.keys(sub.subnets ?? {})) {
    if (!ids.has(k)) throw new Error(`уровни: «${parent}» — раскрыт «${k}», которого нет среди станций`);
  }
}

/**
 * Exits of the expanded node multiplied by the share of the edge to `@out`.
 *
 * The engine renormalizes shares over the edges OPEN to a class. If
 * the expanded node has per-class exits and a step leaves to `@out` with only part of its flow,
 * plain multiplication changes the routing of classes (measured: ½ and ½ became ⅔ and ⅓),
 * and this cannot be encoded exactly with Σ = 1 — a loud refusal. Flattened exactly:
 * exits without classes (with any share) and an exit that is the step's only edge (share 1).
 */
function exitEdges(e: SandboxEdge, parentOut: readonly SandboxEdge[], sole: boolean, where: string): SandboxEdge[] {
  if (e.retry !== undefined) {
    throw new Error('уровни: повтор на ребре в @out не поддержан — поставь повтор на выходе раскрытого узла');
  }
  if (!sole && parentOut.some((p) => p.classes !== undefined)) {
    throw new Error(
      `уровни: «${where}» выходит в @out частью потока, а у раскрытого узла выходы по классам — `
      + 'развернуть точно нельзя (доли классов исказятся). Сделай выход отдельным шагом с единственным ребром в @out',
    );
  }
  const out: SandboxEdge[] = [];
  for (const p of parentOut) {
    const cls = e.classes === undefined ? p.classes
      : p.classes === undefined ? e.classes : e.classes.filter((c) => p.classes!.includes(c));
    // the classes do not intersect — there is no such path at all (as in removeStation), not "an edge for nobody"
    if (cls !== undefined && cls.length === 0) continue;
    out.push({
      to: p.to,
      prob: e.prob * p.prob,
      ...(cls !== undefined ? { classes: [...cls] } : {}),
      ...(p.retry !== undefined ? { retry: { ...p.retry } } : {}),
    });
  }
  return out;
}

/** Expands one expanded node (recursively). Returns stations with paths. */
function expand(prefix: string, sub: SubMap, parentOut: readonly SandboxEdge[], parentStation: SandboxStation): SandboxStation[] {
  checkSub(prefix, sub);
  const path = (id: string): string => `${prefix}${LEVEL_SEP}${id}`;
  const out: SandboxStation[] = [];
  for (const s of sub.stations) {
    const edges: SandboxEdge[] = s.out.flatMap((e) => (e.to === LEVEL_OUT
      ? exitEdges(e, parentOut, s.out.length === 1, path(s.id))
      : [{ ...e, to: path(e.to), ...(e.classes ? { classes: [...e.classes] } : {}) }]));
    // edge keys of a nested map are local: in the flattened graph the key is removed (the store will assign one)
    for (const e of edges) delete e.key;
    // pool: a station of the expanded node takes people the same way the node does
    const st: SandboxStation = {
      ...s,
      id: path(s.id),
      out: edges,
      ...(parentStation.staffedBy === 'pool' && s.staffedBy === undefined ? { staffedBy: 'pool' as const } : {}),
    };
    const deeper = sub.subnets?.[s.id];
    if (deeper !== undefined) {
      // an entry into a station expanded one level down is that station's entry
      out.push(...expand(path(s.id), deeper, st.out, st));
    } else {
      out.push(st);
    }
  }
  // edges inside the level that lead into a station expanded one level down go to its entry
  const entryOf = (id: string): string => {
    let cur = id;
    let map = sub;
    let pre = prefix;
    for (;;) {
      const local = cur.slice(pre.length + 1);
      const d = map.subnets?.[local];
      if (d === undefined) return cur;
      pre = cur;
      cur = `${cur}${LEVEL_SEP}${d.entry}`;
      map = d;
    }
  };
  for (const st of out) for (const e of st.out) if (e.to.startsWith(`${prefix}${LEVEL_SEP}`)) e.to = entryOf(e.to);
  return out;
}

/**
 * The flat network for a run. A network without expansions is returned as is (the same
 * object). An entry into an expanded node leads to the entry of its map (recursively); people's
 * skills on an expanded node pass to all its steps.
 */
export function flattenLevels(net: LeveledNet): SandboxNet {
  const subs = net.subnets;
  if (subs === undefined || Object.keys(subs).length === 0) return net;
  const top = new Set(net.stations.map((s) => s.id));
  for (const k of Object.keys(subs)) if (!top.has(k)) throw new Error(`уровни: раскрыт «${k}», которого нет в сети`);
  // "/" in a top-level id would collide with the path of a flattened step
  for (const id of top) if (id.includes(LEVEL_SEP)) throw new Error(`уровни: id «${id}» с «/» — зарезервировано под путь развёрнутого шага`);
  // the "rope" rule looks at a station — an expanded node no longer has a queue
  for (const r of net.rules ?? []) {
    if (r.watch.kind === 'queue' && subs[r.watch.station] !== undefined) {
      throw new Error(`уровни: правило «${r.id}» следит за очередью раскрытого узла «${r.watch.station}» — укажи шаг его карты`);
    }
  }

  const stations: SandboxStation[] = [];
  const replaced = new Map<string, string[]>(); // expanded id → ids of its steps
  for (const s of net.stations) {
    const sub = subs[s.id];
    if (sub === undefined) { stations.push({ ...s, out: s.out.map((e) => ({ ...e })) }); continue; }
    const steps = expand(s.id, sub, s.out, s);
    replaced.set(s.id, steps.map((x) => x.id));
    stations.push(...steps);
  }
  // entry of an expanded node (recursively, down to a station without an expansion)
  const entryPath = (id: string): string => {
    let cur = id;
    let map: Record<string, SubMap> | undefined = subs;
    for (;;) {
      const local = cur.includes(LEVEL_SEP) ? cur.slice(cur.lastIndexOf(LEVEL_SEP) + 1) : cur;
      const d: SubMap | undefined = map?.[local];
      if (d === undefined) return cur;
      cur = `${cur}${LEVEL_SEP}${d.entry}`;
      map = d.subnets;
    }
  };
  for (const st of stations) for (const e of st.out) if (replaced.has(e.to)) e.to = entryPath(e.to);
  const retarget = (to: string): string => (replaced.has(to) ? entryPath(to) : to);
  const flat: SandboxNet = {
    ...net,
    source: { ...net.source, ...(net.source.route !== undefined ? { route: retarget(net.source.route) } : {}) },
    stations,
    ...(net.transits ? { transits: net.transits.map((t) => ({ ...t, out: t.out.map((e) => ({ ...e, to: retarget(e.to) })) })) } : {}),
    ...(net.joins ? { joins: net.joins.map((j) => ({ ...j, out: j.out.map((e) => ({ ...e, to: retarget(e.to) })) })) } : {}),
    ...(net.forks ? { forks: net.forks.map((f) => ({ ...f, branches: f.branches.map(retarget) })) } : {}),
    ...(net.resources ? {
      resources: net.resources.map((r) => {
        const skills: Record<string, number> = {};
        for (const [sid, k] of Object.entries(r.skills)) {
          const steps = replaced.get(sid);
          if (steps === undefined) skills[sid] = k;
          else for (const x of steps) skills[x] = k;
        }
        return { ...r, skills };
      }),
    } : {}),
  };
  delete (flat as LeveledNet).subnets;
  // the description of an expanded node is about the process, not the step; the flat network is for the engine only
  if (flat.business !== undefined) {
    const b = { ...flat.business };
    for (const id of replaced.keys()) delete b[id];
    flat.business = b;
  }
  if (flat.source.route === undefined && net.stations[0] !== undefined && replaced.has(net.stations[0].id)) {
    flat.source = { ...flat.source, route: entryPath(net.stations[0].id) };
  }
  return flat;
}
