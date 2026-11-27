/**
 * П1 шаг 1.7: составные блоки — пользовательский узел из примитивов движка, без кода.
 *
 * Библиотека — `pkg.blocks[]`: `{id, version, label?, entry, nodes: station[]}`. Внутри блока ребро ведёт к узлу
 * блока, в SINK или на выход блока `@exit`. Вызов — `pkg.model.blockUses[]`: `{id, block, version, out}`; на вызов
 * ссылаются, как на шаг (рёбра шагов, развилок, дорог и сборок, ветки развилок, `source.route`).
 *
 * Раскрытие (`expandBlocks`) — до любых проверок и прогона: движок блоков не знает, он видит ТЕ ЖЕ примитивы, что
 * ручная сборка. Правило ручной сборки (замок бит-в-бит):
 *   • узел блока → шаг `<вызов>/<узел>` (поля узла как есть), шаги блока — в конце `model.stations`, в порядке вызовов
 *     и узлов;
 *   • ребро на `@exit` с долей p → рёбра вызова `out` с долями p·q (одна цель — доли складываются);
 *   • ссылка на вызов → ссылка на `<вызов>/<entry>`.
 * Метки чисел шагов блока — обычные пути `<вызов>/<узел>.serviceMean` в `parameters`.
 * Дальше раскрытая модель идёт через те же проверки (`validateSandbox`, линтер) — «те же проверки, что у ручной».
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

/** Проверка описания блока (без вызова): то, что ловится до раскрытия. */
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

/** Все id, на которые ссылаются рёбра и ветки модели (для перенаправления на вход блока). */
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
  // ревью П1.7 (LOW-9): точка замера записи и правила тоже ссылаются на шаг — вызов блока для них = вход блока
  for (const a of [src?.appointment, ...(src?.classes ?? []).map((c) => c.appointment)]) if (a?.measureAt?.station === from) a.measureAt.station = to;
  for (const r of (model['rules'] as Array<{ watch?: { station?: string }; react?: { station?: string } }> | undefined) ?? []) {
    if (r.watch?.station === from) r.watch.station = to;
    if (r.react?.station === from) r.react.station = to;
  }
}

/**
 * Раскрыть вызовы блоков. Ошибки — коды L018–L020 с путями JSON Pointer; при ошибке пакет возвращается как был
 * (раскрывать битое нельзя). Пакет без `blockUses` — тот же объект.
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
