/**
 * Циклы 07.11 (владелец: «продумать циклы — функционала будто нет»). Возврат на доработку движок считал верно, но
 * экран молчал. Здесь — какие возвраты есть и во сколько раз петля умножает проходы участка.
 *
 * Ревью шага 1: первый критерий «возврат = ребро на шаг не дальше от входа» (BFS) записывал в возвраты выходы в SINK,
 * пропуски шага и связи между параллельными ветками. Теперь возврат — ОБРАТНОЕ ребро обхода в глубину от входа по
 * рёбрам с ненулевой долей (ребро на шаг, который сейчас на пути обхода, — из него снова дойти до источника ребра).
 * Сток и мёртвая очередь — не шаги. Повтор попытки (самопетля с политикой повторов) помечен `retry` — это не доработка.
 * Один и тот же ответ берут холст (дуга «↩») и сводка.
 */
import { visitRatios, sourceRoute, hasTagRoutes, hasTimeRoutes, hasClassRoutes, SANDBOX_SINK, SANDBOX_DLQ, type SandboxNet } from './sandbox.js';

export interface LoopEdge { from: string; to: string; prob: number; self: boolean; retry: boolean }

type FlowEdge = { to: string; prob: number; retry: boolean };

/** Рёбра всех узлов сети, по которым идёт поток (доля > 0, не в сток и не в мёртвую очередь). */
function flowEdges(net: SandboxNet): Map<string, FlowEdge[]> {
  const m = new Map<string, FlowEdge[]>();
  const add = (id: string, es: ReadonlyArray<{ to: string; prob: number; retry?: unknown }>) =>
    m.set(id, es.filter((e) => e.prob > 0 && e.to !== SANDBOX_SINK && e.to !== SANDBOX_DLQ).map((e) => ({ to: e.to, prob: e.prob, retry: e.retry !== undefined })));
  for (const s of net.stations) add(s.id, s.out);
  for (const t of net.transits ?? []) add(t.id, t.out);
  for (const j of net.joins ?? []) add(j.id, j.out);
  for (const f of net.forks ?? []) m.set(f.id, f.branches.map((to) => ({ to, prob: 1, retry: false })));
  return m;
}

/** Расстояние шага от входа (число переходов по рёбрам с потоком) — для порядка целей в «↩ Возврат на доработку». */
export function distFromEntry(net: SandboxNet): Map<string, number> {
  const g = flowEdges(net);
  const dist = new Map<string, number>();
  const start = sourceRoute(net);
  dist.set(start, 0);
  const q = [start];
  while (q.length > 0) {
    const v = q.shift()!;
    for (const e of g.get(v) ?? []) if (!dist.has(e.to)) { dist.set(e.to, dist.get(v)! + 1); q.push(e.to); }
  }
  return dist;
}

/**
 * Обратные рёбра обхода в глубину от входа (итеративно — сеть 200+ узлов не переполнит стек).
 * Ревью шага 2: какое ребро цикла станет «возвратом», зависело от порядка выходов — правка рёбер переворачивала
 * ответ, и прямая связь 50% подписывалась «↩». Обход канонический: сначала шаги ближе ко входу, при равенстве — по
 * id; тогда возвратом становится ребро на шаг, к которому поток пришёл раньше.
 */
export function loopEdges(net: SandboxNet): LoopEdge[] {
  const raw = flowEdges(net);
  const dist = distFromEntry(net);
  const g = new Map<string, FlowEdge[]>();
  // повторное ревью: при равном расстоянии решал id — основная связь 100% могла получить «↩»; сначала большая доля
  for (const [k, es] of raw) g.set(k, [...es].sort((a, b) => (dist.get(a.to) ?? Infinity) - (dist.get(b.to) ?? Infinity) || b.prob - a.prob || (a.to < b.to ? -1 : a.to > b.to ? 1 : 0)));
  const out: LoopEdge[] = [];
  const state = new Map<string, 1 | 2>(); // 1 — на пути обхода, 2 — пройден
  const start = sourceRoute(net);
  const stack: Array<{ v: string; i: number }> = [{ v: start, i: 0 }];
  state.set(start, 1);
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    const es = g.get(top.v) ?? [];
    if (top.i >= es.length) { state.set(top.v, 2); stack.pop(); continue; }
    const e = es[top.i++]!;
    const st = state.get(e.to);
    if (st === 1) out.push({ from: top.v, to: e.to, prob: e.prob, self: e.to === top.v, retry: e.retry });
    else if (st === undefined) { state.set(e.to, 1); stack.push({ v: e.to, i: 0 }); }
  }
  return out;
}

/**
 * Шаги, на которые можно «вернуть» заявку с шага `id`: те, из которых `id` достижим (настоящее «назад»), и он сам.
 * Ревью шага 2: прежний список по расстоянию от входа предлагал соседнюю ветку и прятал шаг выше по потоку при
 * пропуске шага. Порядок — ближние к шагу сначала (по расстоянию от входа по убыванию), при равенстве — по id.
 */
export function reworkTargets(net: SandboxNet, id: string): string[] {
  // повторное ревью: достижимость по ВСЕМ рёбрам при уже существующей петле делала «предками» шаги ниже по потоку —
  // выбор по умолчанию переписывал основную связь. Считаем без существующих возвратов.
  const back = backEdgeKeys(net);
  const g = new Map<string, FlowEdge[]>();
  for (const [k, es] of flowEdges(net)) g.set(k, es.filter((e) => !back.has(`${k}->${e.to}`)));
  const reaches = (from: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length > 0) {
      const v = stack.pop()!;
      if (v === id) return true;
      if (seen.has(v)) continue;
      seen.add(v);
      for (const e of g.get(v) ?? []) stack.push(e.to);
    }
    return false;
  };
  const dist = distFromEntry(net);
  return net.stations.filter((s) => s.id !== id && reaches(s.id))
    .sort((a, b) => ((dist.get(b.id) ?? -1) - (dist.get(a.id) ?? -1)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((s) => s.id);
}

/** Ключи «from->to» возвратов — холст рисует их дугой «↩» (тот же ответ, что в сводке). */
export function backEdgeKeys(net: SandboxNet): Set<string> {
  return new Set(loopEdges(net).map((e) => `${e.from}->${e.to}`));
}

/** Почему число проходов здесь формулой не считается; null — считается честно. */
export function loopFormulaRefusal(net: SandboxNet): string | null {
  if ((net.forks?.length ?? 0) > 0 || (net.joins?.length ?? 0) > 0 || (net.transits?.length ?? 0) > 0) return 'в сети есть развилки, сборки или дороги';
  if (hasTimeRoutes(net)) return 'у связей есть окна времени';
  if (hasClassRoutes(net)) return 'у связей есть доли по типам заявок';
  if (hasTagRoutes(net)) return 'доли связей зависят от пути заявки';
  // ревью шага 1 (п. 5): отказы на входе и уходы по терпению режут поток — «во столько раз» перестаёт быть верным
  if (net.stations.some((s) => s.inputCap !== undefined)) return 'у шагов ограничены места ожидания — отказы режут поток';
  if ((net.source.patienceMean !== undefined && net.source.patienceMean > 0) || net.stations.some((s) => (s.patienceMean ?? 0) > 0)) return 'заявки уходят, не дождавшись — уходы режут поток'; // U2-П9: и своё терпение шага
  if (net.stations.some((s) => s.out.some((e) => e.retry !== undefined && e.to !== s.id))) return 'у связей есть повторы с уходом в мёртвую очередь';
  return null;
}

/**
 * Во сколько раз возврат умножает проходы своей цели: проходы цели С возвратом / БЕЗ него (доля возврата → 0,
 * остальные доли как были — это «первый проход»). Для одиночного возврата с долей p — ровно 1/(1 − p).
 * null — формула здесь не честна (`loopFormulaRefusal`) или уравнения не решаются (петля без выхода).
 */
export function loopMultiplier(net: SandboxNet, edge: { from: string; to: string }): number | null {
  return loopMultiplierInto(net, edge.to, [edge]);
}

/**
 * Ревью шага 2: при двух возвратах на один шаг множители рёбер «по одному» не складывались в фактические проходы.
 * Множитель ЦЕЛИ: проходы цели со всеми её возвратами / без них (все обнулены разом).
 */
export function loopMultiplierInto(net: SandboxNet, target: string, edges: ReadonlyArray<{ from: string; to: string }>): number | null {
  if (loopFormulaRefusal(net) !== null) return null;
  const cut = new Set(edges.map((e) => `${e.from}->${e.to}`));
  const without: SandboxNet = {
    ...net,
    stations: net.stations.map((s) => ({ ...s, out: s.out.map((e) => (cut.has(`${s.id}->${e.to}`) && e.retry === undefined ? { ...e, prob: 0 } : e)) })),
  };
  try {
    const a = visitRatios(net)[target];
    const b = visitRatios(without)[target];
    if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b) || !(b > 0) || !(a >= b)) return null;
    return a / b;
  } catch {
    return null;
  }
}
