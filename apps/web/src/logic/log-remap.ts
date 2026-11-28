/**
 * Re-importing a log into the same system — the mapping screen
 * "old id → new id".
 *
 * The proposal is built from the original name of the log node (`provenance.stations[].logNode`):
 * the same name means the same work even if the id changed (uniquification `…_2`, different
 * truncation). A node renamed in the log is not found automatically — it is "unpaired" on
 * both sides and a human maps it by hand. Values move ONLY along
 * confirmed pairs; unconfirmed old targets become orphans (they are cut off when
 * values are reconciled with the network; undo brings them back).
 */
import type { SandboxNet } from './sandbox.js';
import type { LayerValues } from './layers/types.js';
import { layerKey } from './layers/types.js';
import { parseKeyFor } from './layers/values.js';
import { parseEdgeTargetId, edgeTargetId } from './layers/system.js';

export interface RemapProposal {
  /** by the same log node name: old id → new id */
  pairs: Array<{ from: string; to: string; logNode: string }>;
  /** present in the old network, absent from the new one (renamed or gone) */
  orphanOld: string[];
  /** present in the new one, absent from the old one */
  newOnly: string[];
}

function logNodes(net: SandboxNet): Map<string, string> {
  const p = net.provenance;
  if (p === undefined || p.kind !== 'log-import') throw new Error('сопоставление: сеть собрана не из лога — нет имён узлов лога');
  return new Map(p.stations.map((s) => [s.logNode, s.id]));
}

export function proposeRemap(oldNet: SandboxNet, newNet: SandboxNet): RemapProposal {
  const a = logNodes(oldNet);
  const b = logNodes(newNet);
  const pairs: RemapProposal['pairs'] = [];
  for (const [name, from] of a) {
    const to = b.get(name);
    if (to !== undefined) pairs.push({ from, to, logNode: name });
  }
  const pairedOld = new Set(pairs.map((p) => p.from));
  const pairedNew = new Set(pairs.map((p) => p.to));
  return {
    pairs: pairs.sort((x, y) => (x.from < y.from ? -1 : 1)),
    orphanOld: [...a.values()].filter((id) => !pairedOld.has(id)).sort(),
    newOnly: [...b.values()].filter((id) => !pairedNew.has(id)).sort(),
  };
}

/**
 * Moves the values of a system along the CONFIRMED pairs — in one pass (a swap
 * A↔B does not merge records). Two pairs into one target, or a target outside the new network — a loud error.
 */
export function applyRemap(
  values: LayerValues,
  systemId: string,
  confirmed: ReadonlyArray<{ from: string; to: string }>,
  newNet: SandboxNet,
): LayerValues {
  const map = new Map<string, string>();
  const targets = new Set<string>();
  const newIds = new Set(newNet.stations.map((s) => s.id));
  for (const { from, to } of confirmed) {
    if (map.has(from)) throw new Error(`сопоставление: «${from}» подтверждён дважды`);
    if (targets.has(to)) throw new Error(`сопоставление: в «${to}» ведут две пары — значения слились бы молча`);
    if (!newIds.has(to)) throw new Error(`сопоставление: «${to}» нет в новой сети`);
    map.set(from, to);
    targets.add(to);
  }
  // an edge target "from>to[>key]" — both ends are remapped
  const retarget = (target: string): string | undefined => {
    const direct = map.get(target);
    if (direct !== undefined) return direct;
    const e = target.includes('>') ? parseEdgeTargetId(target) : null;
    if (e === null) return undefined;
    const from = map.get(e.from) ?? e.from;
    const to = map.get(e.to) ?? e.to;
    return from === e.from && to === e.to ? undefined : edgeTargetId(from, to, e.key);
  };
  const out: LayerValues = {};
  for (const [k, v] of Object.entries(values)) {
    const p = parseKeyFor(systemId, k);
    const to = p === null ? undefined : retarget(p.targetId);
    if (p === null || to === undefined) { out[k] = v; continue; }
    out[layerKey(systemId, p.layer, to)] = v;
  }
  return out;
}
