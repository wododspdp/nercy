/**
 * Фаза 9, R8 (§12 плана): повторный импорт лога в ту же систему — экран
 * сопоставления «старый id → новый».
 *
 * Предложение строится по исходному имени узла лога (`provenance.stations[].logNode`):
 * то же имя — та же работа, даже если id поменялся (уникализация `…_2`, другая
 * обрезка). Переименованный в логе узел сам не находится — он в «без пары» с
 * обеих сторон, человек сопоставляет руками. Значения переезжают ТОЛЬКО по
 * подтверждённым парам; неподтверждённые старые цели — осиротевшие (их отсечёт
 * сверка значений с сетью, вернуть — «↶»).
 */
import type { SandboxNet } from './sandbox.js';
import type { LayerValues } from './layers/types.js';
import { layerKey } from './layers/types.js';
import { parseKeyFor } from './layers/values.js';
import { parseEdgeTargetId, edgeTargetId } from './layers/system.js';

export interface RemapProposal {
  /** по одному имени узла лога: старый id → новый */
  pairs: Array<{ from: string; to: string; logNode: string }>;
  /** в старой сети есть, в новой нет (переименован или исчез) */
  orphanOld: string[];
  /** в новой есть, в старой нет */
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
 * Перенести значения системы по ПОДТВЕРЖДЁННЫМ парам — одним проходом (обмен
 * A↔B не сливает записи). Две пары в одну цель, цель вне новой сети — громко.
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
  // ревью Ф9 (HIGH): цель ребра «откуда>куда[>ключ]» — переносятся оба конца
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
