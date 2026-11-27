/**
 * EXPORT TO GPI: a patch by id, a merge, and a report on what the patch does NOT contain.
 *
 * Three things are given by design decisions rather than chosen here:
 *
 *  1. **A patch, not a node replacement.** The cost and schedule of the BUILD
 *     are maintained in GPI and must survive loading a model. The file carries
 *     ONLY the Builder's fields; the merge by id is done either by GPI on
 *     import or by `mergeGpiBuilds` here (a fallback path if the GPI-side
 *     change has not shipped yet).
 *  2. **METRICS — ONLY WITH CALIBRATION.** GPI's units are fixed and real —
 *     min/operation, items/month, %, h/month, ₾/month — while the Builder's
 *     time is DIMENSIONLESS. So numbers are exported exactly when the user has
 *     entered a calibration ("how many minutes in a model unit", "how many
 *     hours in a month") and there is a fresh run; otherwise the field stays
 *     the string `'not-exported'`, so that the receiving side does not have to
 *     guess "zeros or empty". Everything is computed by `gpi-metrics.ts` —
 *     here the metrics are only carried.
 *  3. **GPI computes nothing.** So everything we did not hand over must stay
 *     empty on its side rather than be derived there.
 *
 * 🔴 THE MAIN DIFFICULTY — THE MODELS DIFFER. In the Builder a link is a
 * request's ROUTE, and cycles (return for rework, retry) are normal. In GPI
 * `requires` is a BUILD DAG, and a cycle is rejected with a 400 (GPI server's
 * `validateBuilds`). So the translation must remove back edges — and NAME
 * every removed one out loud (`droppedBackEdges`). Silent removal would turn
 * "20% return for rework" into "rework does not exist".
 */
import type { SandboxNet } from './sandbox.js';
import { SANDBOX_SINK, SANDBOX_SRC, SANDBOX_DLQ, sourceRoute } from './sandbox.js';
import { BUSINESS_TEXT_FIELDS, businessNodeIds, netReadiness } from './business-info.js';
import { GPI_SLOT_LABEL, type GpiMetricsPayload } from './gpi-metrics.js';
import { dedupeById } from './import-config.js';

export const GPI_PATCH_KIND = 'ops-architect/gpi-patch';
export const GPI_PATCH_VERSION = 1;

/**
 * GPI branches — a CLOSED list (defined in GPI's client code).
 *
 * Why a copy lives here. GPI's `normalizeRoadmapBuild` accepts `branch` ONLY
 * from this list and silently replaces anything else with `system`. Free text
 * such as "Логистика" (Logistics) would arrive on the map as "Система"
 * (System) — the node is there, the branch is someone else's, and nobody finds
 * out. So the direction is chosen from the dictionary, and a value outside it
 * is reported as a warning BEFORE the export.
 */
export const GPI_BRANCHES: ReadonlyArray<{ id: string; name: string }> = [
  { id: 'product', name: 'Продукт' },
  { id: 'marketing', name: 'Маркетинг' },
  { id: 'client', name: 'Клиент' },
  { id: 'system', name: 'Система' },
  { id: 'team', name: 'Команда' },
  { id: 'management', name: 'Управление' },
];

/** A patch node: only the fields the Builder maintains. A missing field = "do not touch". */
export interface GpiPatchNode {
  id: string;
  title?: string;
  branch?: string;
  outcome?: string;
  deliverable?: string;
  acceptance?: string;
  clientVisible?: boolean;
  /** Build DAG: who the flow comes from. Back edges are removed and listed in the patch. */
  requires: string[];
}

export interface GpiBackEdge {
  from: string;
  to: string;
  /** share of the flow along this edge — so that "20% for rework" is not lost as a fact */
  prob: number;
}

export interface GpiPatch {
  kind: typeof GPI_PATCH_KIND;
  version: typeof GPI_PATCH_VERSION;
  /**
   * Either node measurements with provenance, or the string `'not-exported'`.
   *
   * A string, not a missing field and not an empty object: "no metrics" must
   * read unambiguously, otherwise the receiving side guesses between "zeros" and
   * "empty". An old GPI ignores the field, a new one tells the types apart.
   */
  metrics: 'not-exported' | GpiMetricsPayload;
  /** what the patch was built with and from — provenance without measurement numbers */
  source: {
    tool: 'ops-architect';
    /** which model nodes went into the patch (stations; transits and service nodes are pass-through) */
    nodeKinds: ReadonlyArray<'station'>;
  };
  /**
   * 🔴 THE FIELD IS CALLED `builds`, NOT `nodes` — FOUND BY A LIVE ROUND TRIP.
   *
   * GPI's `importTree` takes `payload.nodes` for the TECHNOLOGY TREE and replaces
   * the whole tree with it. It silently accepted a patch with the key `nodes`
   * and reported "Импортировано 2 функций" (2 functions imported): two
   * operational nodes erased 83 functions. No unit test could catch this — the
   * defect lives AT THE JOINT, in someone else's code. With `builds` an old GPI
   * honestly answers "В файле нет массива nodes" (the file has no nodes array).
   */
  builds: GpiPatchNode[];
  /**
   * Route cycles removed for the sake of GPI's DAG. NOT garbage: this is physics
   * that has no place on the build map, and it must stay in the file as a fact.
   */
  droppedBackEdges: GpiBackEdge[];
}

/**
 * THE DIRECTION DICTIONARY OF A PARTICULAR TENANT — from a GPI export.
 *
 * 🔴 MEASURED, NOT GUESSED. The six branches above are GPI's DEFAULT, and it is
 * right only until the first tenant with its own domains: GPI's
 * `applyServerState` replaces the dictionary entirely, and
 * `normalizeRoadmapBuild` substitutes `system` for any unknown branch.
 *
 * The price of a mistake is not "a node in the wrong column" but a locked
 * domain editor: `system` is substituted EVEN IF the tenant has no such
 * domain, and then the node refers to a non-existent domain. The server
 * answers 409 "Нельзя убрать домен, на который ссылаются ноды дерева" (cannot
 * remove a domain referenced by tree nodes) — and, as measured, to ANY save of
 * domains, even when they were not changed.
 *
 * ⚠ An earlier wording claimed "this can no longer be fixed in GPI, only by
 * editing the nodes" — REFUTED by measurement: for a NEW row of the domain
 * editor the id field is editable (`readonly` applies only to existing ones),
 * so adding a `system` domain unlocks saving. The price is different: the
 * customer gets a "Система" domain forever, one their business does not have.
 */
export interface GpiDomain { id: string; name: string; color?: string }

/**
 * The tenant's domains from ANY of its exports.
 *
 * 🔴 Only the root `domains` used to be read — that is the format of the
 * server's `state.json`. But the "Экспорт JSON" button in GPI itself puts the
 * dictionary into `roadmap.branches`, and its file is exactly what a person
 * downloads by hand. The result: the nodes from the file are read
 * (`readGpiBuilds` knows this format), the user sees "✅ Слито" (merged), and
 * the dictionary silently stays the default — and with it both the warning
 * about a foreign branch and the ⛔ about the 409 disappear.
 */
export function readGpiDomains(raw: unknown): GpiDomain[] | null {
  return readGpiDomainsReport(raw).domains;
}

/**
 * Local failure instead of "all or nothing": one domain without an id used to give `null` for ALL — and the
 * default dictionary was taken SILENTLY. Now a broken domain is dropped and named (`dropped` — record numbers),
 * and the valid ones form the tenant's dictionary.
 */
export function readGpiDomainsReport(raw: unknown): { domains: GpiDomain[] | null; dropped: string[] } {
  const dropped: string[] = [];
  const pick = (v: unknown, where: string): GpiDomain[] | null => {
    if (!Array.isArray(v) || v.length === 0) return null;
    const out: GpiDomain[] = [];
    v.forEach((d, i) => {
      const id = d !== null && typeof d === 'object' ? (d as { id?: unknown }).id : undefined;
      if (typeof id !== 'string' || id === '') { dropped.push(`${where}[${i}]: нет строкового id — домен отброшен`); return; }
      const { name, color } = d as { name?: unknown; color?: unknown };
      out.push({
        id,
        name: typeof name === 'string' && name !== '' ? name : id,
        ...(typeof color === 'string' && color !== '' ? { color } : {}),
      });
    });
    return out.length > 0 ? out : null;
  };
  if (raw === null || typeof raw !== 'object') return { domains: null, dropped };
  const obj = raw as Record<string, unknown>;
  // 1) the server's state.json: domains at the root (an empty array = "the tenant is on the default")
  const fromState = pick(obj['domains'], 'domains');
  if (fromState !== null) return { domains: fromState, dropped };
  // 2) an export by the button in the GPI UI: the same domains are in roadmap.branches
  const rm = obj['roadmap'];
  const fromExport = rm !== null && typeof rm === 'object' ? pick((rm as Record<string, unknown>)['branches'], 'roadmap.branches') : null;
  return { domains: fromExport, dropped };
}

/**
 * Domains that GPI will DROP: it takes only records with non-empty `id`, `name`
 * and `color`. Our parsing is softer — so the dictionary we consider the
 * tenant's may not be applied on its side at all, and the warnings would
 * describe a dictionary that does not exist.
 */
export function domainsGpiWillDrop(domains: GpiDomain[] | null | undefined): string[] {
  return (domains ?? []).filter((d) => d.color === undefined || d.color === '').map((d) => d.id);
}

/**
 * 🔴 THE EMPTY-MAP TRAP (a blocker at the joint).
 *
 * In GPI the map also lives in the browser's localStorage, and `hydrateRoadmap`
 * takes the DEFAULT tree (83 nodes) when there is none of its own. If the
 * tenant's map on the server is empty, `applyServerState` does not override it
 * — and our very first import saves to the server EVERYTHING that was in the
 * tab's memory: our nodes PLUS the foreign 83. For a tenant with its own
 * domains they instantly become orphans (`branch: system`), locking the domain editor.
 *
 * The defect is not ours, but our file triggers it — so the warning is on us.
 * The sign is visible right in the export: an empty `roadmap`.
 */
export function tenantHasNoMap(raw: unknown): boolean {
  if (raw === null || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  const direct = obj['roadmap'];
  if (Array.isArray(direct)) return direct.length === 0;
  if (direct !== null && typeof direct === 'object') {
    const builds = (direct as Record<string, unknown>)['builds'];
    if (Array.isArray(builds)) return builds.length === 0;
  }
  return false;
}

/** The branches in force for THIS export: the tenant's domains if present, otherwise GPI's default. */
export function branchesFor(domains: GpiDomain[] | null | undefined): ReadonlyArray<GpiDomain> {
  return domains ?? GPI_BRANCHES;
}

/** An id that GPI will store unchanged: its server strips everything outside `[A-Za-z0-9_-]` and truncates to 60. */
export function idSurvivesGpi(id: string): boolean {
  return id.length > 0 && id.length <= 60 && /^[A-Za-z0-9_-]+$/.test(id);
}

/** Direct successors of a node in the route graph — service nodes are "passed through". */
function businessSuccessors(net: SandboxNet, bizIds: Set<string>): Map<string, Array<{ to: string; prob: number }>> {
  const outOf = (id: string): Array<{ to: string; prob: number }> => {
    if (id === SANDBOX_SRC) return [{ to: sourceRoute(net), prob: 1 }];
    const st = net.stations.find((s) => s.id === id);
    if (st) return st.out.map((e) => ({ to: e.to, prob: e.prob }));
    const tr = (net.transits ?? []).find((t) => t.id === id);
    if (tr) return tr.out.map((e) => ({ to: e.to, prob: e.prob }));
    const jn = (net.joins ?? []).find((j) => j.id === id);
    if (jn) return jn.out.map((e) => ({ to: e.to, prob: e.prob }));
    const fk = (net.forks ?? []).find((f) => f.id === id);
    // at a fork barrier the branches are equal: a request goes to ALL of them (AND), not to one
    if (fk) return fk.branches.map((b) => ({ to: b, prob: 1 }));
    return [];
  };

  /** from a node to the nearest BUSINESS nodes, passing through service ones */
  const reach = (from: string): Array<{ to: string; prob: number }> => {
    const acc: Array<{ to: string; prob: number }> = [];
    const seen = new Set<string>([from]);
    const stack: Array<{ id: string; prob: number }> = outOf(from).map((e) => ({ id: e.to, prob: e.prob }));
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur.id === SANDBOX_SINK || cur.id === SANDBOX_DLQ) continue;
      if (bizIds.has(cur.id)) {
        acc.push({ to: cur.id, prob: cur.prob });
        continue;
      }
      // a service node: go on, but visit each one once — otherwise a cycle
      // made of barriers alone would spin the traversal forever
      if (seen.has(cur.id)) continue;
      seen.add(cur.id);
      for (const e of outOf(cur.id)) stack.push({ id: e.to, prob: cur.prob * e.prob });
    }
    return acc;
  };

  const map = new Map<string, Array<{ to: string; prob: number }>>();
  for (const id of [SANDBOX_SRC, ...bizIds]) map.set(id, reach(id));
  return map;
}

/**
 * Decompose the route graph into a DAG + removed back edges.
 *
 * A depth-first traversal from the network entry; an edge into a GREY node
 * (one currently on the stack) is a back edge: it is what closes a cycle. The
 * traversal order is determined by the order of stations in the model,
 * otherwise the same file would be exported differently.
 */
export function splitCycles(net: SandboxNet): { edges: Array<{ from: string; to: string; prob: number }>; back: GpiBackEdge[] } {
  const bizIds = businessNodeIds(net);
  const succ = businessSuccessors(net, bizIds);
  const entry = succ.get(SANDBOX_SRC) ?? [];

  const WHITE = 0, GREY = 1, BLACK = 2;
  const color = new Map<string, number>([...bizIds].map((id) => [id, WHITE]));
  const edges: Array<{ from: string; to: string; prob: number }> = [];
  const back: GpiBackEdge[] = [];

  const visit = (id: string): void => {
    color.set(id, GREY);
    for (const e of succ.get(id) ?? []) {
      if (!bizIds.has(e.to)) continue;
      if (color.get(e.to) === GREY) {
        back.push({ from: id, to: e.to, prob: e.prob });
        continue;
      }
      edges.push({ from: id, to: e.to, prob: e.prob });
      if (color.get(e.to) === WHITE) visit(e.to);
    }
    color.set(id, BLACK);
  };

  for (const e of entry) if (bizIds.has(e.to) && color.get(e.to) === WHITE) visit(e.to);
  // nodes the flow does not reach (a separate branch, a forgotten piece) also go into
  // the patch: the map must show them, not lose them
  for (const id of bizIds) if (color.get(id) === WHITE) visit(id);
  return { edges, back };
}

/**
 * Build the patch. A pure function: the same network — the same file.
 *
 * `metrics` arrives READY (`buildGpiMetrics`) or does not arrive at all:
 * computing numbers here would mean two places where one quantity is born.
 */
export function buildGpiPatch(net: SandboxNet, metrics?: GpiMetricsPayload): GpiPatch {
  const { edges, back } = splitCycles(net);
  // stations only: a transit is a pass-through node (see `businessNodeIds`); its link
  // is kept by collapsing `S1 → ROAD → S2` into `S2 requires S1`
  const ids = net.stations.map((s) => s.id);

  const nodes: GpiPatchNode[] = ids.map((id) => {
    const info = net.business?.[id];
    const requires = [...new Set(edges.filter((e) => e.to === id).map((e) => e.from))];
    const node: GpiPatchNode = { id, requires };
    for (const key of BUSINESS_TEXT_FIELDS) {
      const v = info?.[key];
      /*
       * `trim()` ON OUTPUT, not only on input. Our own edits are trimmed by
       * `setBusinessInfo`, but a description also arrives in someone else's file:
       * `parseBusiness` accepts `'  client  '` and `''` as is. Without trimming
       * here an empty string would go into the file as a value, and "  client  "
       * would trigger a false "direction outside the dictionary" warning.
       */
      if (typeof v !== 'string') continue;
      const t = v.trim();
      if (t !== '') node[key] = t;
    }
    if (info?.clientVisible !== undefined) node.clientVisible = info.clientVisible;
    return node;
  });

  return {
    kind: GPI_PATCH_KIND,
    version: GPI_PATCH_VERSION,
    metrics: metrics ?? 'not-exported',
    source: { tool: 'ops-architect', nodeKinds: ['station'] },
    builds: nodes,
    droppedBackEdges: back,
  };
}

/**
 * What the receiving side will NOT learn from the patch and what it will substitute itself.
 *
 * A list of strings is returned, not "ok / not ok": a human decision is needed
 * before the export, and a decision is made on names and numbers, not on a traffic light.
 */
export function gpiExportWarnings(net: SandboxNet, metrics?: GpiMetricsPayload, domains?: GpiDomain[] | null): string[] {
  const out: string[] = [];
  const r = netReadiness(net);
  const patch = buildGpiPatch(net, metrics);

  if (r.ghosts.length > 0) {
    out.push(`⛔ описание без узла в сети: ${r.ghosts.join(', ')} — уедет на карту узлом, которого в модели нет`);
  }
  if (r.emptyNodes.length > 0) {
    out.push(
      `⚠ без единого описания ${r.emptyNodes.length} из ${r.nodes.length}: ${r.emptyNodes.join(', ')} — GPI подставит «Новая функция», stage 0, стоимость 0`,
    );
  }
  /*
   * 🔴 MEASURED BY A LIVE ROUND TRIP, not guessed. The first version promised
   * that GPI would "substitute a default" for what is not filled in. Loading a
   * real patch answered "Импорт не выполнен: F84: нет законченного результата"
   * (import failed: no finished result): GPI's `validateBuilds` requires a
   * NON-EMPTY `outcome` and rejects the WHOLE file, not one node. The difference
   * is fundamental: "the node will arrive pale" and "nothing will arrive" are
   * different decisions for the person at the button.
   */
  const noOutcome = patch.builds.filter((n) => n.outcome === undefined).map((n) => n.id);
  if (noOutcome.length > 0) {
    out.push(
      `⛔ без «Результата»: ${noOutcome.join(', ')} — GPI ОТКЛОНИТ загрузку ЦЕЛИКОМ («нет законченного результата»), а не подставит умолчание`,
    );
  }
  const noTitle = patch.builds.filter((n) => n.title === undefined).map((n) => n.id);
  if (noTitle.length > 0) {
    out.push(`⚠ без названия: ${noTitle.join(', ')} — на карте станут «Новая функция»`);
  }
  const noAcceptance = patch.builds.filter((n) => n.acceptance === undefined).map((n) => n.id);
  if (noAcceptance.length > 0) {
    out.push(
      `⚠ без приёмки: ${noAcceptance.join(', ')} — GPI подставит ШАБЛОН (ваш «Результат» + «Пройден рабочий сценарий без ручных обходов» + «Есть инструкция и ответственный»), и он будет выглядеть как ваш критерий`,
    );
  }
  // the screen used not to name "Что сдаётся" (the deliverable) at all — yet GPI substitutes
  // it for us too, and the substituted value is indistinguishable from one a person wrote
  const noDeliverable = patch.builds.filter((n) => n.deliverable === undefined).map((n) => n.id);
  if (noDeliverable.length > 0) {
    out.push(
      `⚠ без «Что сдаётся»: ${noDeliverable.join(', ')} — GPI подставит ШАБЛОН («Рабочая функция «…» с документацией и передачей ответственному»)`,
    );
  }
  const roads = (net.transits ?? []).map((t) => t.id);
  if (roads.length > 0) {
    out.push(
      `ℹ дороги (${roads.join(', ')}) на карту НЕ едут: описать их пока негде, поэтому они схлопнуты — связь через дорогу сохранена в зависимостях соседей`,
    );
  }
  /*
   * The direction dictionary is taken from the TENANT if its export is loaded: the
   * six default branches are right only for a tenant without its own domains.
   */
  const branches = branchesFor(domains);
  const known = new Set(branches.map((b) => b.id));
  const scope = domains === null || domains === undefined ? 'дефолтного словаря GPI' : 'словаря этого тенанта';
  const alien = patch.builds.filter((n) => n.branch !== undefined && !known.has(n.branch));
  if (alien.length > 0) {
    out.push(
      `⚠ направление вне ${scope} у ${alien.map((n) => `${n.id}→«${n.branch!}»`).join(', ')} — GPI молча заменит его на «system»`,
    );
    /*
     * 🔴 AND THIS IS NOT COSMETIC. The substitution goes to `system` UNCONDITIONALLY
     * — even if the tenant has no such domain. Then the node refers to a
     * non-existent domain, and the domain editor in GPI starts answering 409
     * "Нельзя убрать домен, на который ссылаются ноды дерева": the fix would then
     * have to happen on that side.
     */
    if (!known.has('system')) {
      out.push(
        `⛔ у этого тенанта НЕТ домена «system», а GPI подставит именно его — узлы станут ссылаться на несуществующее направление, и редактор доменов начнёт отвечать 409 «нельзя убрать домен, на который ссылаются ноды» ПРИ ЛЮБОМ сохранении, даже без правок. Разблокировать можно в самом GPI: добавить домен с id «system» — ценой лишнего направления у клиента`,
      );
    }
  }
  const noBranch = patch.builds.filter((n) => n.branch === undefined).map((n) => n.id);
  if (noBranch.length > 0) {
    /*
     * 🔴 The line used to be printed ONLY when the tenant has no `system`. But even
     * when it has one, a node without a direction goes to "Система" SILENTLY — on
     * the business's map that is someone else's column, and the user learned about
     * it only from the inspector, if they opened that very node.
     */
    out.push(
      known.has('system')
        ? `⚠ без направления: ${noBranch.join(', ')} — GPI отправит их в «system»; на карте бизнеса это отдельная колонка, а не «не задано»`
        : `⛔ без направления: ${noBranch.join(', ')} — GPI подставит «system», которого у этого тенанта нет (тот же 409 в редакторе доменов)`,
    );
  }
  /*
   * 🔴 Domains that GPI will DROP. It requires a non-empty `color`; having dropped
   * even one, it keeps the DEFAULT six entirely. Then all the warnings above
   * would describe a dictionary it does not have.
   */
  const dropped = domainsGpiWillDrop(domains);
  if (dropped.length > 0) {
    out.push(
      `⛔ у направлений ${dropped.join(', ')} в файле нет цвета — GPI такие записи отбрасывает и работает с ДЕФОЛТНЫМИ шестью ветками; проверять выгрузку тенанта надо заново`,
    );
  }
  const badIds = patch.builds.filter((n) => !idSurvivesGpi(n.id)).map((n) => n.id);
  if (badIds.length > 0) {
    out.push(`⛔ id не переживёт GPI (он режет всё, кроме латиницы, цифр, «_» и «-»): ${badIds.join(', ')}`);
    /*
     * 🔴 MEASURED IN THE OTHER CODEBASE, not a general worry. A GPI map node itself
     * is stored with ANY id (`normalizeRoadmapBuild` does not strip it), but the
     * metrics endpoint does strip: the GPI server sanitises the id to
     * `[A-Za-z0-9_-]` and truncates to 60. So node "S 1" lands as "S 1" while its
     * NUMBERS go to "S1" — either into someone else's node or into a 404 "узел не
     * найден в матрице" (node not found in the matrix). Without metrics this cost
     * an ugly id; with metrics it means silently mixed-up numbers on a manager's map.
     */
    if (typeof patch.metrics !== 'string') {
      out.push(
        `⛔ ЧИСЛА УЕДУТ НЕ ТУДА: ручка метрик GPI режет id к латинице/цифрам/«_»/«-» (${badIds.join(', ')}), а сам узел сохраняется как есть — метрики попадут в ДРУГОЙ узел или будут отвергнуты`,
      );
    }
  }
  if (patch.droppedBackEdges.length > 0) {
    out.push(
      `ℹ снято ради DAG (у GPI циклы запрещены): ${patch.droppedBackEdges
        .map((e) => `${e.from}→${e.to} (${Math.round(e.prob * 100)}%)`)
        .join(', ')} — возвраты остались в файле фактом, но на карту постройки не попадут`,
    );
  }
  if (typeof patch.metrics === 'string') {
    out.push(
      'ℹ метрики узлов НЕ выгружаются: нужен свежий прогон и калибровка («сколько минут в единице модели», «сколько часов в месяце») — время модели безразмерно, а у GPI единицы реальные',
    );
  } else {
    const m = patch.metrics;
    out.push(
      `ℹ числа уедут в слот «${GPI_SLOT_LABEL[m.slot]}» — второй слот GPI не тронется (это «было → стало», а не два прогона одного состояния)`,
    );
    // the cap of the other side's endpoint: the 501st node with metrics is rejected with a 409
    const count = Object.keys(m.byNode).length;
    if (count > 500) {
      out.push(`⛔ узлов с метриками ${count}: GPI держит не более 500 (лишние получат отказ «достигнут лимит узлов с метриками»)`);
    }
    for (const line of m.notMeasured) out.push(`ℹ ${line}`);
  }
  return out;
}

/** A GPI map node as it is stored there (we only care about the id and our fields). */
export interface GpiBuildLike {
  id: string;
  [key: string]: unknown;
}

export interface MergeReport {
  builds: GpiBuildLike[];
  /** ids repeated in the GPI file by IDENTICAL nodes — collapsed into one (lossless) */
  collapsed: string[];
  updated: string[];
  added: string[];
  /** GPI nodes absent from the model: they STAY as they are — the patch is not the full picture */
  untouched: string[];
  /** GPI fields the patch never touches */
  preservedFields: string[];
  /**
   * 🔴 Pairs "a dependency from a LATER stage" — GPI will reject such a file
   * entirely (`validateBuilds`: `requirement.stage > build.stage`).
   *
   * This does occur in practice: our nodes arrive with `stage 0`, while a GPI
   * node matched by id keeps its own (say, 3) — and as soon as it becomes
   * someone's dependency, the file is rejected. The merge holds `existing` in
   * its hands and must say so BEFORE the user sees "✅ Слито".
   */
  stageConflicts: Array<{ node: string; requires: string; nodeStage: number; requiresStage: number }>;
  /**
   * The slot into which the patch CARRIES numbers — if it does.
   *
   * The merge here works with the node map (`roadmap`), while GPI keeps metrics
   * in ANOTHER place (`state.metrics`, the `PUT /api/node-metrics/:id` endpoint,
   * which `PUT /api/state` deliberately strips). So the fallback path "merge by
   * file here" does NOT apply the numbers, and this must not be passed over in
   * silence: the user would see "✅ Слито" and conclude the measurements arrived.
   */
  metricsSlot?: GpiMetricsPayload['slot'];
}

/** Fields the BUILDER maintains (the patch overwrites them). */
const OURS = ['title', 'branch', 'outcome', 'deliverable', 'acceptance', 'clientVisible', 'requires'] as const;

/**
 * Apply the patch to a GPI export — the fallback path for when the import
 * change in GPI has not shipped yet.
 *
 * What matters here:
 *  • foreign fields (`costMin`, `costMax`, schedule, `stage`, `floor`, `icon`, `code`,
 *    `monthly`, `maturityWeeks`, `complete`) are NOT touched at all — that is
 *    what the patch exists for;
 *  • a GPI node absent from the model is NOT deleted: the model describes a
 *    part of the business, not all of it; deleting by "absence from the patch"
 *    would erase someone else's work;
 *  • an unset patch field does not overwrite a filled one in GPI (an empty
 *    string is erased on input in `setBusinessInfo`; an "empty value" never gets here).
 */
export function mergeGpiBuilds(existing: GpiBuildLike[], patch: GpiPatch): MergeReport {
  /*
   * 🔴 DUPLICATE ids IN THE FOREIGN FILE — REFUSAL. `new Map(...)` kept the last
   * one, and the GPI node with the same id DISAPPEARED from the result while the
   * report said "untouched". Silent loss of someone else's data is not
   * acceptable, and "fixing it for the user" is not possible here: only they
   * know which of the two nodes is the real one. GPI would answer "повторяются
   * ID" (duplicate IDs) to such a file anyway.
   * IDENTICAL nodes under one id are collapsed (lossless); DIFFERENT ones — the refusal stays (an open question:
   * the merge overwrites someone else's file, and "drop all versions" would mean deleting their nodes).
   */
  const dd = dedupeById(existing, (b) => String(b.id));
  if (dd.conflicts.length > 0) {
    throw new Error(`в выгрузке GPI повторяются id: ${dd.conflicts.join(', ')} — под одним id разные узлы, слияние остановлено, чтобы не потерять узел`);
  }
  const unique = existing.filter((_, i) => dd.keep.has(i));

  const byId = new Map(unique.map((b) => [String(b.id), { ...b }]));
  const updated: string[] = [];
  const added: string[] = [];

  for (const node of patch.builds) {
    const prev = byId.get(node.id);
    const target: GpiBuildLike = prev ?? { id: node.id };
    for (const key of OURS) {
      const v = node[key];
      if (v !== undefined) target[key] = v;
    }
    byId.set(node.id, target);
    (prev ? updated : added).push(node.id);
  }

  const patched = new Set(patch.builds.map((n) => n.id));
  const builds = [...byId.values()];

  // stage conflicts are computed ON THE RESULT of the merge — by the same rules by
  // which the file will be rejected on the other side
  const stageOf = (b: GpiBuildLike | undefined): number => {
    const v = b?.['stage'];
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  };
  const resultById = new Map(builds.map((b) => [String(b.id), b]));
  const stageConflicts: MergeReport['stageConflicts'] = [];
  for (const b of builds) {
    const reqs = Array.isArray(b['requires']) ? (b['requires'] as unknown[]) : [];
    for (const r of reqs) {
      const dep = resultById.get(String(r));
      if (dep === undefined) continue;
      if (stageOf(dep) > stageOf(b)) {
        stageConflicts.push({ node: String(b.id), requires: String(r), nodeStage: stageOf(b), requiresStage: stageOf(dep) });
      }
    }
  }

  return {
    builds,
    updated,
    added,
    stageConflicts,
    ...(typeof patch.metrics === 'string' ? {} : { metricsSlot: patch.metrics.slot }),
    collapsed: dd.collapsed,
    untouched: unique.map((b) => String(b.id)).filter((id) => !patched.has(id)),
    preservedFields: ['costMin', 'costMax', 'duration', 'durationMinWeeks', 'durationMaxWeeks', 'stage', 'floor', 'icon', 'code', 'monthly', 'maturityWeeks'],
  };
}

/**
 * The merge report text — as a PURE function, not a string inside a component.
 *
 * Why it matters: three things the report must say (replacement of `requires`,
 * a stage conflict, an empty source map) used to live in JSX and were checked
 * by nothing — the panel could print "✅ Слито" over a file GPI would reject,
 * and no test would turn red.
 */
export function mergeSummary(report: MergeReport, sourceCount: number, fileName: string): string {
  const list = (xs: string[]): string => (xs.length > 0 ? xs.join(', ') : '—');
  const parts = [
    `Слито в «${fileName}»: обновлено ${report.updated.length} (${list(report.updated)}), ` +
    `добавлено ${report.added.length} (${list(report.added)}), ` +
    `не тронуто ${report.untouched.length} (${list(report.untouched)}). ` +
    `Сохранены поля GPI: ${report.preservedFields.join(', ')}.`,
  ];
  if (report.collapsed.length > 0) {
    parts.push(`⚠ В файле GPI узлы повторялись одинаковыми записями — схлопнуты в один: ${list(report.collapsed)}.`);
  }
  if (report.updated.length > 0) {
    // the only foreign field the patch OVERWRITES; this must not be passed over in silence
    parts.push('⚠ У обновлённых узлов зависимости (requires) ЗАМЕНЕНЫ нашими — прежние связи GPI не сохранятся.');
  }
  if (report.stageConflicts.length > 0) {
    parts.push(
      '⛔ GPI ОТКЛОНИТ этот файл: зависимость с более позднего этапа — ' +
      report.stageConflicts
        .map((c) => `${c.node} (этап ${c.nodeStage}) требует ${c.requires} (этап ${c.requiresStage})`)
        .join('; '),
    );
  }
  if (sourceCount === 0) {
    parts.push('⚠ В файле GPI не было НИ ОДНОГО узла: результат содержит только узлы модели — это ЗАМЕНА карты, а не дополнение.');
  }
  /*
   * 🔴 GPI will NOT ACCEPT the "merged" file. Its `importTree` first requires a
   * `nodes` array ("В файле нет массива nodes") and only then looks at
   * `roadmap.builds` — execution never reaches the second branch. So the button
   * produces a file fit for manual placement on the server, not for loading
   * through the interface, and a "Слито" report without this caveat is a promise
   * the path does not keep.
   */
  parts.push(
    '⚠ Этот файл — для РУЧНОЙ подстановки на сервер: импорт в интерфейсе GPI его отвергнет («В файле нет массива nodes»). Штатный путь — загрузить в GPI сам ПАТЧ (кнопка выше).',
  );
  /*
   * 🔴 An export of ANOTHER tenant gives no sign — neither `state.json` nor the UI
   * file carries its id. But there is a cheap signal: if the map is non-empty and
   * NOT A SINGLE model node matched, it is most likely someone else's map.
   */
  if (sourceCount > 0 && report.updated.length === 0) {
    parts.push(
      `⚠ Ни один узел модели не найден в этой карте (${sourceCount} чужих узлов, совпадений 0) — возможно, это выгрузка ДРУГОГО тенанта: тогда и справочник направлений взят у него.`,
    );
  }
  if (report.metricsSlot !== undefined) {
    parts.push(
      `⚠ ЧИСЛА НЕ СЛИТЫ: замер («${GPI_SLOT_LABEL[report.metricsSlot]}») остался в патче — метрики у GPI живут отдельно от карты узлов и применяются только импортом патча В GPI, а не слиянием здесь.`,
    );
  }
  return parts.join(' ');
}

/**
 * Get the list of map nodes from ANYTHING GPI produces: the server's
 * `state.json` (`{roadmap: [...]}`), a frontend export (`{roadmap: {builds: [...]}}`)
 * or a bare array. The format is recognised, not guessed: an unknown one is a
 * refusal with a reason, because an "empty map" after a merge is
 * indistinguishable from "the merge went through, there are just no nodes".
 */
export function readGpiBuilds(raw: unknown): GpiBuildLike[] {
  const asList = (v: unknown): GpiBuildLike[] | null => {
    if (!Array.isArray(v)) return null;
    const ok = v.every((x) => x !== null && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string');
    return ok ? (v as GpiBuildLike[]) : null;
  };
  const direct = asList(raw);
  if (direct) return direct;
  if (raw !== null && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const fromState = asList(obj['roadmap']);
    if (fromState) return fromState;
    const rm = obj['roadmap'];
    if (rm !== null && typeof rm === 'object') {
      const fromExport = asList((rm as Record<string, unknown>)['builds']);
      if (fromExport) return fromExport;
    }
  }
  // an open question: the merge overwrites the whole file — dropping a node without an id means losing it; the
  // refusal is kept, but the text names the first broken node
  const list = Array.isArray(raw) ? raw
    : raw !== null && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>)['roadmap']) ? (raw as Record<string, unknown>)['roadmap'] as unknown[]
      : raw !== null && typeof raw === 'object' && (raw as Record<string, unknown>)['roadmap'] !== null && typeof (raw as Record<string, unknown>)['roadmap'] === 'object'
        ? ((raw as Record<string, Record<string, unknown>>)['roadmap']!['builds'] as unknown[] | undefined) : undefined;
  const bad = Array.isArray(list) ? list.findIndex((x) => x === null || typeof x !== 'object' || typeof (x as { id?: unknown }).id !== 'string') : -1;
  throw new Error(`это не выгрузка GPI: нужен массив узлов карты (roadmap или roadmap.builds), где у каждого есть строковый id${bad >= 0 ? ` — узел №${bad + 1} без строкового id` : ''}`);
}
