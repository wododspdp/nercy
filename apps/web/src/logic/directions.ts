/**
 * П3б.3 — направления «только люди / только агенты / смешанно» из ОДНОЙ модели со смешанным пулом.
 *
 * Модель как есть — «смешанно». Из неё — два варианта (чистая сборка, без чисел и без LLM):
 *   • «только люди» — агентов пула нет (их правила раздачи и доли закрепления сняты);
 *   • «только агенты» — на шагах, где работает агент, людей нет (их навык там снят); на остальных шагах (куда
 *     уходит эскалация, где агента нет) люди остаются. Человек без навыков уходит из пула.
 * Сравнение — тем же `ops compare` (база — «только люди»). Посчитать вариант нельзя (шаг остался без исполнителя,
 * согласующий исчез) — отказ словами, а не тихо пустой шаг.
 */
import { validateSandbox, type SandboxNet, type SandboxResource, type SandboxStation } from './sandbox.js';
import { isPoolAgent } from './agent.js';

export type DirectionId = 'people' | 'agents' | 'mixed';
export const DIRECTION_LABEL: Record<DirectionId, string> = { people: 'только люди', agents: 'только агенты', mixed: 'смешанно' };

/** Шаги, где работает хотя бы один агент пула. */
export const agentStations = (net: SandboxNet): Set<string> => new Set(
  (net.resources ?? []).filter(isPoolAgent).flatMap((r) => Object.keys(r.skills)),
);

/** Пул без лишних людей: правила раздачи шагов приведены к оставшимся; шаг без исполнителя — отказ. */
function withPool(net: SandboxNet, resources: SandboxResource[], why: string): SandboxNet | string {
  const ids = new Set(resources.map((r) => r.id));
  const stations: SandboxStation[] = [];
  for (const st of net.stations) {
    if (st.staffedBy !== 'pool') { stations.push(st); continue; }
    if (!resources.some((r) => r.skills[st.id] !== undefined)) return `${why}: на шаге «${st.id}» не остаётся ни одного исполнителя`;
    const d = st.dispatch;
    if (d === undefined || d.mode === 'any' || d.mode === 'idle') { stations.push(st); continue; } // U2-П2: idle — без списков людей
    // в порядке и долях — только те, кто остался С НАВЫКОМ на этом шаге (человек мог остаться на другом шаге)
    const here = new Set(resources.filter((r) => r.skills[st.id] !== undefined).map((r) => r.id));
    const { dispatch: _d, ...rest } = st;
    if (d.mode === 'priority') {
      const order = d.order.filter((id) => here.has(id));
      stations.push(order.length > 0 ? { ...rest, dispatch: { mode: 'priority', order } } : rest);
    } else if (d.mode === 'weighted') {
      // Б-273: веса и порядок — только оставшихся с навыком; без положительного веса у оставшихся — розыгрыша нет.
      // Ревью калибровки п.7: розыгрыша нет, но порядок остался (все оставшиеся — в order, или у остальных вес 0) —
      // порядок A→B сохраняется как «priority» (те же «эти первыми по порядку, остальные — прежним рангом»), а не снят
      const order = (d.order ?? []).filter((id) => here.has(id));
      const weights = Object.fromEntries(Object.entries(d.weights).filter(([id]) => here.has(id)));
      const restIds = [...here].filter((id) => !order.includes(id));
      const live = restIds.some((id) => (weights[id] ?? 1) > 0);
      stations.push(live ? { ...rest, dispatch: { mode: 'weighted', weights, ...(order.length > 0 ? { order } : {}) } }
        : order.length > 0 ? { ...rest, dispatch: { mode: 'priority', order } } : rest);
    } else {
      const shares = Object.fromEntries(Object.entries(d.shares).filter(([id, v]) => here.has(id) && v > 0));
      stations.push(Object.keys(shares).length > 0 ? { ...rest, dispatch: { mode: 'owner', shares } } : rest);
    }
  }
  for (const st of net.stations) {
    const by = st.approval?.by;
    if (by !== undefined && (net.resources ?? []).some((r) => r.id === by) && !ids.has(by)) return `${why}: согласующий «${by}» шага «${st.id}» уходит из пула`;
  }
  return { ...net, stations, resources };
}

/**
 * Без агента эскалаций нет — шаг, куда поток шёл ТОЛЬКО эскалацией (L2), недостижим: его нет и в «только люди»
 * (навыки людей на нём сняты, человек без навыков уходит). Иначе проверка сети отвергла бы вариант.
 */
function dropUnreachable(net: SandboxNet): SandboxNet {
  let cur = net;
  for (;;) {
    const dead = new Set(validateSandbox(cur).filter((i) => i.severity === 'error' && i.text === 'станция недостижима от источника' && i.where !== undefined).map((i) => i.where!));
    if (dead.size === 0) return cur;
    const resources = (cur.resources ?? [])
      .map((r) => ({ ...r, skills: Object.fromEntries(Object.entries(r.skills).filter(([s]) => !dead.has(s))) }))
      .filter((r) => Object.keys(r.skills).length > 0);
    cur = { ...cur, stations: cur.stations.filter((s) => !dead.has(s.id)), resources };
  }
}

/** Три направления; модель без агента пула или без людей рядом с ним — отказ словами. */
export function directionVariants(net: SandboxNet): Record<DirectionId, SandboxNet> | string {
  const pool = net.resources ?? [];
  const agents = pool.filter(isPoolAgent);
  if (agents.length === 0) return 'в пуле нет исполнителя-агента (resources[].executorType: "agent") — сравнивать направления не с чем';
  const onAgent = agentStations(net);
  const people = pool.filter((r) => !isPoolAgent(r));
  if (!people.some((r) => Object.keys(r.skills).some((s) => onAgent.has(s)))) {
    return 'рядом с агентом нет людей (ни у кого нет навыка на шагах агента) — «только люди» посчитать нельзя: добавьте людей с навыком на этих шагах';
  }
  const onlyPeople0 = withPool(net, people, '«только люди»');
  if (typeof onlyPeople0 === 'string') return onlyPeople0;
  const onlyPeople = dropUnreachable(onlyPeople0);
  const kept: SandboxResource[] = [];
  for (const r of pool) {
    if (isPoolAgent(r)) { kept.push(r); continue; }
    const skills = Object.fromEntries(Object.entries(r.skills).filter(([s]) => !onAgent.has(s)));
    if (Object.keys(skills).length > 0) kept.push({ ...r, skills });
  }
  const onlyAgents = withPool(net, kept, '«только агенты»');
  if (typeof onlyAgents === 'string') return onlyAgents;
  return { people: onlyPeople, agents: onlyAgents, mixed: net };
}

/**
 * Вердикт направления по строкам сравнения (база — «только люди»): лучшее из различимо лучших; ни одно не лучше —
 * «агент здесь не нужен» (полноценный результат, ТЗ П3б §1).
 */
export function directionVerdict(rows: ReadonlyArray<{ direction: DirectionId; verdict: string; mean: number; statVerdict?: string }>, metric: string, lowerIsBetter: boolean): string {
  const better = rows.filter((r) => r.direction !== 'people' && r.verdict === 'better');
  // ревью п.9: различимо лучше, но меньше порога существенности — так и сказать, а не «ни одно не лучше»
  // (здесь «лучше» с порогом нет ни у кого, значит статистическое «лучше» = «не существенно»; у базы — «неразличимо»)
  const minor = rows.filter((r) => r.statVerdict === 'better');
  if (better.length === 0 && minor.length > 0) {
    return `агент здесь не нужен: ${minor.map((r) => `«${DIRECTION_LABEL[r.direction]}»`).join(' и ')} лучше «только люди» по ${metric}, но не существенно (сдвиг меньше порога --min-effect)`;
  }
  if (better.length === 0) {
    return `агент здесь не нужен: ни «только агенты», ни «смешанно» не лучше «только люди» по ${metric} (различимо при этой точности)`;
  }
  const best = [...better].sort((a, b) => (lowerIsBetter ? a.mean - b.mean : b.mean - a.mean))[0]!;
  return `лучше всего «${DIRECTION_LABEL[best.direction]}» по ${metric}${better.length > 1 ? `; лучше «только люди» также «${DIRECTION_LABEL[better.find((r) => r !== best)!.direction]}»` : ''}`;
}
