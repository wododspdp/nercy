/**
 * MODEL RELATIONS FOR FORMULAS: a formula navigates along them: `performer.rate`,
 * `next.step_time`, `system.fx_rate`.
 *
 * Relations are derived from the `SandboxNet` graph rather than stored separately: the graph is
 * the single source of truth about what follows what and who does what.
 *
 *   node   → performer : pool people with a skill for this station (ResourceCfg.skills)
 *   node   → next / prev : nodes downstream / upstream along the edges
 *   node   → out / in  : edges out of / into the node (edge id is "from>to")
 *   edge   → from / to : the nodes at the ends of the edge
 *   person → stations  : stations where the person has a skill
 *   any    → system    : '@system'
 *   any    → period    : '@period'
 */
import type { SandboxNet } from '../sandbox.js';
import { SYSTEM_TARGET, PERIOD_TARGET, edgeTargetsOf, parseEdgeTargetId } from '../layers/system.js';
import type { Relations, VarScope } from './types.js';

const edgesOf = edgeTargetsOf;

const uniq = (xs: string[]): string[] => [...new Set(xs)];

/** Relation names per scope, for editor hints and error messages. */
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
      // from the system to all nodes, people and edges: "total over all nodes" = sum(nodes.x)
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

/** All targets of a scope in this net: where a variable of scope `scope` has an instance. */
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
