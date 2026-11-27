/**
 * СВЯЗИ МОДЕЛИ ДЛЯ ФОРМУЛ — по ним формула «ходит»: `performer.rate`,
 * `next.step_time`, `system.fx_rate`.
 *
 * Связи выводятся из графа `SandboxNet`, а не хранятся отдельно: граф — один
 * источник правды о том, кто за кем и кто что делает.
 *
 *   узел   → performer : люди пула с навыком на этой станции (ResourceCfg.skills)
 *   узел   → next / prev : узлы ниже / выше по рёбрам
 *   узел   → out / in  : рёбра из / в узел (id ребра «откуда>куда»)
 *   ребро  → from / to : узлы концов ребра
 *   человек→ stations  : станции, где у человека есть навык
 *   любая  → system    : '@system'
 *   любая  → period    : '@period'
 */
import type { SandboxNet } from '../sandbox.js';
import { SYSTEM_TARGET, PERIOD_TARGET, edgeTargetsOf, parseEdgeTargetId } from '../layers/system.js';
import type { Relations, VarScope } from './types.js';

const edgesOf = edgeTargetsOf;

const uniq = (xs: string[]): string[] => [...new Set(xs)];

/** Имена связей по области — для подсказок редактора и сообщений об ошибке. */
export const RELATION_NAMES: Record<VarScope, string[]> = {
  node: ['performer', 'next', 'prev', 'out', 'in', 'system', 'period'],
  edge: ['from', 'to', 'system', 'period'],
  person: ['stations', 'system', 'period'],
  system: ['nodes', 'people', 'edges', 'system', 'period'],
  period: ['system', 'period'],
};

export function netRelations(net: SandboxNet): Relations {
  const edges = edgesOf(net);
  const people = net.resources ?? [];
  return {
    targets(scope, target, relation) {
      if (relation === 'system') return { scope: 'system', targets: [SYSTEM_TARGET] };
      if (relation === 'period') return { scope: 'period', targets: [PERIOD_TARGET] };
      if (scope === 'node') {
        if (relation === 'performer') {
          return { scope: 'person', targets: people.filter((r) => (r.skills[target] ?? 0) > 0).map((r) => r.id) };
        }
        if (relation === 'next') return { scope: 'node', targets: uniq(edges.filter((e) => e.from === target).map((e) => e.to)) };
        if (relation === 'prev') return { scope: 'node', targets: uniq(edges.filter((e) => e.to === target).map((e) => e.from)) };
        if (relation === 'out') return { scope: 'edge', targets: uniq(edges.filter((e) => e.from === target).map((e) => e.target)) };
        if (relation === 'in') return { scope: 'edge', targets: uniq(edges.filter((e) => e.to === target).map((e) => e.target)) };
      }
      if (scope === 'edge') {
        const e = parseEdgeTargetId(target);
        if (e !== null && relation === 'from') return { scope: 'node', targets: [e.from] };
        if (e !== null && relation === 'to') return { scope: 'node', targets: [e.to] };
      }
      // (11) из системы — ко всем узлам, людям, рёбрам: «итог по всем узлам» = sum(nodes.x)
      if (scope === 'system') {
        if (relation === 'nodes') return { scope: 'node', targets: targetsOfScope(net, 'node') };
        if (relation === 'people') return { scope: 'person', targets: targetsOfScope(net, 'person') };
        if (relation === 'edges') return { scope: 'edge', targets: targetsOfScope(net, 'edge') };
      }
      if (scope === 'person' && relation === 'stations') {
        const r = people.find((p) => p.id === target);
        return { scope: 'node', targets: r === undefined ? [] : Object.keys(r.skills).filter((k) => (r.skills[k] ?? 0) > 0) };
      }
      return null;
    },
  };
}

/** Все цели области в этой сети — где у переменной области `scope` есть экземпляр. */
export function targetsOfScope(net: SandboxNet, scope: VarScope): string[] {
  switch (scope) {
    case 'node': return [
      ...net.stations.map((s) => s.id),
      ...(net.transits ?? []).map((t) => t.id),
    ];
    case 'edge': return uniq(edgesOf(net).map((e) => e.target));
    case 'person': return (net.resources ?? []).map((r) => r.id);
    case 'system': return [SYSTEM_TARGET];
    case 'period': return [PERIOD_TARGET];
  }
}
