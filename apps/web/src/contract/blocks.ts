/**
 * Composite blocks — a user node made of engine primitives, without code.
 *
 * The library is `pkg.blocks[]`: `{id, version, label?, entry, nodes: station[]}`. Inside a block an edge leads to a block
 * node, to SINK or to the block exit `@exit`. A use is `pkg.model.blockUses[]`: `{id, block, version, out}`; a use is
 * referenced like a step (edges of steps, forks, roads and joins, fork branches, `source.route`).
 *
 * Expansion (`expandBlocks`) happens before any checks and the run: the engine does not know blocks, it sees THE SAME primitives as
 * a manual assembly. The manual assembly rule (the bit-for-bit lock):
 *   • a block node → a step `<use>/<node>` (node fields as is), block steps go at the end of `model.stations`, in the order of uses
 *     and nodes;
 *   • an edge to `@exit` with share p → the use's `out` edges with shares p·q (one target — the shares add up);
 *   • a reference to a use → a reference to `<use>/<entry>`.
 * Marks of block step numbers are ordinary paths `<use>/<node>.serviceMean` in `parameters`.
 * After that the expanded model goes through the same checks (`validateSandbox`, the linter) — "the same checks as a manual one".
 */
import type { LintIssue } from './lint.js';
import type { ModelPackage } from './migrate.js';

export const BLOCK_EXIT = '@exit';
const SINK = 'SINK';

type Edge = { to: string; prob: number } & Record<string, unknown>;
type Node = { id: string; out: Edge[] } & Record<string, unknown>;
export interface BlockDef { id: string; version: string; label?: string; entry: string; nodes: Node[] }
export interface BlockUse { id: string; block: string; version: string; label?: string; out: Edge[] }

export type BlockCode = 'L018_BLOCK_UNKNOWN' | 'L019_BLOCK_BROKEN' | 'L020_BLOCK_ID_CLASH';
export const BLOCK_HINT: Record<BlockCode, string> = {
  L018_BLOCK_UNKNOWN: 'добавь блок с этим id и версией в blocks[] пакета или поправь ссылку вызова',
  L019_BLOCK_BROKEN: 'почини описание блока: вход среди узлов, рёбра — к узлам блока, SINK или @exit, у вызова — выходы с суммой 1',
  L020_BLOCK_ID_CLASH: 'переименуй вызов или шаг: имя шага блока «вызов/узел» уже занято',
};

const SIMPLE_EDGE = (e: Edge): boolean => Object.keys(e).every((k) => k === 'to' || k === 'prob');
const issue = (code: BlockCode, path: string, text: string): LintIssue => ({ code, level: 'error', path, text, hint: BLOCK_HINT[code] });

/** Checks a block definition (without a use): what is caught before expansion. */
function defProblems(b: BlockDef, at: string): LintIssue[] {
  const out: LintIssue[] = [];
  const ids = b.nodes.map((n) => n.id);
  const dup = ids.find((x, i) => ids.indexOf(x) !== i);
  if (dup !== undefined) out.push(issue('L019_BLOCK_BROKEN', `${at}/nodes`, `блок «${b.id}@${b.version}»: узел «${dup}» повторяется`));
  if (b.nodes.length === 0) out.push(issue('L019_BLOCK_BROKEN', `${at}/nodes`, `блок «${b.id}@${b.version}»: нет ни одного узла`));
  if (!ids.includes(b.entry)) out.push(issue('L019_BLOCK_BROKEN', `${at}/entry`, `блок «${b.id}@${b.version}»: вход «${b.entry}» — не узел блока`));
  for (const id of ids) if (id.includes('/') || id.includes('.') || id === BLOCK_EXIT || id === SINK) out.push(issue('L019_BLOCK_BROKEN', `${at}/nodes`, `блок «${b.id}@${b.version}»: имя узла «${id}» — без «/», «.», не @exit и не SINK`));
  let exits = 0;
  b.nodes.forEach((n, i) => (n.out ?? []).forEach((e, k) => {
    const p = `${at}/nodes/${i}/out/${k}`;
    if (e.to === BLOCK_EXIT) {
      exits++;
      if (!SIMPLE_EDGE(e)) out.push(issue('L019_BLOCK_BROKEN', p, `блок «${b.id}@${b.version}»: ребро на @exit — только {to, prob} (классы, метки, повторы на выходе блока в 1.0 не поддержаны)`));
    } else if (e.to !== SINK && !ids.includes(e.to)) {
      out.push(issue('L019_BLOCK_BROKEN', p, `блок «${b.id}@${b.version}»: ребро «${n.id}» → «${e.to}» ведёт вне блока (можно: узел блока, SINK, @exit)`));
    }
  }));
  if (exits === 0) out.push(issue('L019_BLOCK_BROKEN', `${at}/nodes`, `блок «${b.id}@${b.version}»: ни одного ребра на @exit — из блока не выйти дальше по процессу`));
  return out;
}

/** All ids that model edges and branches refer to (for redirecting to the block entry). */
function retarget(model: Record<string, unknown>, from: string, to: string): void {
  const fix = (e: Edge): void => { if (e.to === from) e.to = to; };
  for (const key of ['stations', 'transits', 'joins', 'forks'] as const) {
    for (const x of (model[key] as Array<{ out?: Edge[]; branches?: string[] }> | undefined) ?? []) {
      (x.out ?? []).forEach(fix);
      if (Array.isArray(x.branches)) x.branches = x.branches.map((b) => (b === from ? to : b));
    }
  }
  const src = model['source'] as { route?: string; appointment?: { measureAt?: { station?: string } }; classes?: Array<{ appointment?: { measureAt?: { station?: string } } }> } | undefined;
  if (src?.route === from) src.route = to;
  // the appointment measurement point and the rules refer to a step too — for them a block use = the block entry
  for (const a of [src?.appointment, ...(src?.classes ?? []).map((c) => c.appointment)]) if (a?.measureAt?.station === from) a.measureAt.station = to;
  for (const r of (model['rules'] as Array<{ watch?: { station?: string }; react?: { station?: string } }> | undefined) ?? []) {
    if (r.watch?.station === from) r.watch.station = to;
    if (r.react?.station === from) r.react.station = to;
  }
}

/**
 * Expands block uses. Errors — codes L018–L020 with JSON Pointer paths; on an error the package is returned as it was
 * (a broken one must not be expanded). A package without `blockUses` — the same object.
 */
export function expandBlocks(pkg: ModelPackage): { pkg: ModelPackage; issues: LintIssue[] } {
  const lib = ((pkg as { blocks?: BlockDef[] }).blocks ?? []);
  const uses = ((pkg.model as { blockUses?: BlockUse[] }).blockUses ?? []);
  const issues: LintIssue[] = [];
  const keys = lib.map((b) => `${b.id}@${b.version}`);
  keys.forEach((k, i) => { if (keys.indexOf(k) !== i) issues.push(issue('L019_BLOCK_BROKEN', `/blocks/${i}`, `блок «${k}» в библиотеке дважды`)); });
  lib.forEach((b, i) => issues.push(...defProblems(b, `/blocks/${i}`)));
  if (uses.length === 0) return { pkg, issues };
  const stations = (pkg.model['stations'] as Node[] | undefined) ?? [];
  const taken = new Set<string>([SINK, BLOCK_EXIT, ...stations.map((s) => s.id), ...['transits', 'joins', 'forks'].flatMap((k) => ((pkg.model[k] as Array<{ id: string }> | undefined) ?? []).map((x) => x.id))]);
  const useIds = uses.map((u) => u.id);
  uses.forEach((u, i) => {
    const at = `/model/blockUses/${i}`;
    if (useIds.indexOf(u.id) !== i) issues.push(issue('L020_BLOCK_ID_CLASH', `${at}/id`, `вызов «${u.id}» повторяется`));
    if (taken.has(u.id)) issues.push(issue('L020_BLOCK_ID_CLASH', `${at}/id`, `вызов «${u.id}»: имя занято (шаг или узел модели, SINK, @exit)`));
    if (u.id.includes('/') || u.id.includes('.')) issues.push(issue('L019_BLOCK_BROKEN', `${at}/id`, `вызов «${u.id}»: имя без «/» и «.»`));
    const def = lib.find((b) => b.id === u.block && b.version === u.version);
    if (def === undefined) {
      const have = lib.filter((b) => b.id === u.block).map((b) => b.version);
      issues.push(issue('L018_BLOCK_UNKNOWN', `${at}/block`, `вызов «${u.id}»: блока «${u.block}@${u.version}» нет в библиотеке${have.length > 0 ? ` (есть версии: ${have.join(', ')})` : ''}`));
      return;
    }
    for (const n of def.nodes) if (taken.has(`${u.id}/${n.id}`)) issues.push(issue('L020_BLOCK_ID_CLASH', `${at}/id`, `шаг блока «${u.id}/${n.id}» уже есть в модели`));
    if ((u.out ?? []).length === 0) issues.push(issue('L019_BLOCK_BROKEN', `${at}/out`, `вызов «${u.id}»: нет выходов (куда идёт заявка после блока)`));
    (u.out ?? []).forEach((e, k) => { if (!SIMPLE_EDGE(e)) issues.push(issue('L019_BLOCK_BROKEN', `${at}/out/${k}`, `вызов «${u.id}»: выход — только {to, prob} в 1.0`)); });
    const sum = (u.out ?? []).reduce((a, e) => a + e.prob, 0);
    if ((u.out ?? []).length > 0 && Math.abs(sum - 1) > 1e-6) issues.push(issue('L019_BLOCK_BROKEN', `${at}/out`, `вызов «${u.id}»: Σ долей выходов = ${sum}, нужно 1`));
  });
  if (issues.length > 0) return { pkg, issues };

  const model = structuredClone(pkg.model) as Record<string, unknown>;
  delete model['blockUses'];
  const added: Node[] = [];
  for (const u of uses) {
    const def = lib.find((b) => b.id === u.block && b.version === u.version)!;
    const name = (id: string): string => `${u.id}/${id}`;
    for (const n of def.nodes) {
      const node = structuredClone(n);
      node.id = name(n.id);
      const edges: Edge[] = [];
      const push = (e: Edge): void => {
        const same = edges.find((x) => x.to === e.to && SIMPLE_EDGE(x) && SIMPLE_EDGE(e));
        if (same !== undefined) same.prob += e.prob; else edges.push(e);
      };
      for (const e of n.out ?? []) {
        if (e.to === BLOCK_EXIT) for (const q of u.out) push({ to: q.to, prob: e.prob * q.prob });
        else push({ ...structuredClone(e), to: e.to === SINK ? SINK : name(e.to) });
      }
      node.out = edges;
      added.push(node);
    }
  }
  model['stations'] = [...((model['stations'] as Node[] | undefined) ?? []), ...added];
  for (const u of uses) {
    const def = lib.find((b) => b.id === u.block && b.version === u.version)!;
    retarget(model, u.id, `${u.id}/${def.entry}`);
  }
  return { pkg: { ...pkg, model: model as ModelPackage['model'] }, issues: [] };
}
