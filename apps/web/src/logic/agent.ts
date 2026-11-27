/**
 * П3а — ИИ-агент как исполнитель шага.
 *
 * Агент — СВОЙСТВО шага (как согласование В8): движок не меняется, перед прогоном сеть РАЗВОРАЧИВАЕТСЯ в обычную.
 *   • `mode: "replace"` (по умолчанию) — шаг делает агент: время шага ÷ `speed`, `servers` шага — параллельность агента;
 *   • `mode: "assist"` — шаг ведут люди, агент берёт подзадачи (`subtasks` с `executor` agent / either): время шага × m,
 *       m = b + (1 − b) · (1 − Σ timeShare · fit · (1 − 1/speed)),  b — доля обхода (`agentFit.bypassShare`).
 *     Среднее — точно; разброс и форма — как у шага (обход и «агент не справился» не дают смеси форм).
 * Исходы прохода — доли НА КАЖДЫЙ проход (попытку):
 *   • `reworkShare` — ошибка, пойманная проверкой → переделка на этом же шаге (петля; поток на шаг λ / (1 − q));
 *   • `escalateShare` → эскалация к человеку: ветка маршрута на шаг `escalateTo` (поток туда p·λ / (1 − q));
 *   • остаток 1 − q − p делят прежние выходы шага в прежней пропорции (доли по типам заявок и меткам — так же).
 * Деньги — `costPerCall` за проход (с переделками) — в `economics.ts`; слоты агента в ФОТ — по `rate` шага, без
 * ставки — 0 (агенту не платят зарплату; подписку задают ставкой слота).
 * Числа — только код (LLM не считает). Сеть без агентов — ТОТ ЖЕ объект (прогон бит-в-бит).
 */
import type { SandboxEdge, SandboxNet, SandboxStation } from './sandbox.js';

export interface SandboxAgent {
  /** replace — шаг делает агент; assist — люди, агент берёт подзадачи. Нет поля — replace */
  mode?: 'replace' | 'assist';
  /** во сколько раз агент быстрее заданного времени (шага — replace; подзадачи — assist); > 0, по умолчанию 1 */
  speed?: number;
  /** цена одного вызова (прохода шага), ≥ 0 */
  costPerCall?: number;
  /** доля проходов с ошибкой, пойманной проверкой → переделка на этом шаге, [0; 1) */
  reworkShare?: number;
  /** доля проходов, эскалированных человеку, [0; 1); нужна `escalateTo` */
  escalateShare?: number;
  /** id шага людей, куда уходит эскалация */
  escalateTo?: string;
  /** паспорт (физику не меняет) */
  vendor?: string;
  product?: string;
  version?: string;
}

export interface SandboxSubtask {
  id: string;
  label?: string;
  /** доля времени шага, [0; 1]; Σ по шагу = 1 (линтер L023) */
  timeShare: number;
  kind?: 'draft' | 'prepare' | 'search' | 'check' | 'decide' | 'other';
  /** кто может делать; нет поля — человек */
  executor?: 'human' | 'agent' | 'either';
  /** П3а: доля случаев, где агент справляется с подзадачей (иначе её делает человек), [0; 1]; по умолчанию 1 */
  fit?: number;
}

/** Пригодность шага для агента (П3б уточнит); физику сейчас меняет только `bypassShare` (в режиме assist). */
export interface SandboxAgentFit {
  inputKind?: 'digital' | 'paper' | 'voice' | 'mixed';
  errorCost?: number;
  hasRulesKb?: boolean;
  /** доля случаев, когда человек работает по-старому, без агента, [0; 1] */
  bypassShare?: number;
  bypassReason?: string;
}

/**
 * П3б (Б-90) — ИИ-агент как исполнитель ОБЩЕГО пула (`resources[]` с `executorType: "agent"`) рядом с людьми.
 * Скорость — `skills` (как у человека: время шага ÷ скорость); исход — доли НА ПРОХОД, который вёл агент:
 * `reworkShare` → снова в очередь этого шага; `escalateShare` → на шаг людей `escalateTo`; остальное — прежний
 * маршрут шага. Кому первым — `dispatch` шага (`priority`: агент первым / последним); по типу заявки — маршрут по
 * классам на два шага. `costPerCall` × взятых агентом проходов — в `agentCost`; ФОТ агента без `rate` — 0.
 */
export interface SandboxPoolAgent {
  costPerCall?: number;
  reworkShare?: number;
  escalateShare?: number;
  escalateTo?: string;
  vendor?: string;
  product?: string;
  version?: string;
}

/** Исполнитель пула — ИИ-агент. */
export const isPoolAgent = (r: { executorType?: string }): boolean => r.executorType === 'agent';

/** Исход прохода для движка (`ResourceCfg.agent`): только доли > 0; нет исхода — undefined (поле не едет). */
export function poolAgentCore(r: { executorType?: string; agent?: SandboxPoolAgent }): { reworkShare?: number; escalateShare?: number; escalateTo?: string } | undefined {
  if (!isPoolAgent(r) || r.agent === undefined) return undefined;
  const q = r.agent.reworkShare ?? 0;
  const p = r.agent.escalateShare ?? 0;
  if (!(q > 0 || p > 0)) return undefined;
  return { ...(q > 0 ? { reworkShare: q } : {}), ...(p > 0 ? { escalateShare: p, escalateTo: r.agent.escalateTo! } : {}) };
}

/** Проверки агента пула словами (текст начинается с «исполнитель-агент» — линтер даёт L025). */
export function poolAgentProblems(net: SandboxNet): string[] {
  const out: string[] = [];
  for (const r of net.resources ?? []) {
    const who = `исполнитель-агент «${r.id}»`;
    if (r.executorType !== undefined && r.executorType !== 'human' && r.executorType !== 'agent') out.push(`${who}: тип исполнителя — human или agent, а не «${String(r.executorType)}»`);
    const a = r.agent;
    if (a === undefined) continue;
    if (!isPoolAgent(r)) { out.push(`${who}: параметры агента у человека — поставьте executorType: "agent" или уберите agent`); continue; }
    if (a.costPerCall !== undefined && !(Number.isFinite(a.costPerCall) && a.costPerCall >= 0)) out.push(`${who}: цена вызова — число ≥ 0`);
    const q = a.reworkShare ?? 0;
    const p = a.escalateShare ?? 0;
    if (!(Number.isFinite(q) && q >= 0 && q < 1)) out.push(`${who}: доля переделки — от 0 до 1 (не включая 1)`);
    if (!(Number.isFinite(p) && p >= 0 && p < 1)) out.push(`${who}: доля эскалации — от 0 до 1 (не включая 1)`);
    if (q + p >= 1) out.push(`${who}: переделка + эскалация ≥ 100% — дальше по маршруту не уходит ничего`);
    if (p > 0 && a.escalateTo === undefined) out.push(`${who}: эскалация без шага людей (escalateTo) — эскалировать некуда`);
    if (a.escalateTo !== undefined) {
      if (!net.stations.some((s) => s.id === a.escalateTo)) out.push(`${who}: шаг эскалации «${a.escalateTo}» не найден`);
      else if (r.skills[a.escalateTo] !== undefined) out.push(`${who}: эскалация на шаг «${a.escalateTo}», где работает сам агент — нужен шаг, где агента нет`);
    }
  }
  return out;
}

/** Цена вызовов агентов пула за окно: Σ costPerCall × взятых проходов (`served` исполнителя). Нет цены — undefined. */
export function poolAgentCost(net: SandboxNet, served: ReadonlyArray<{ id: string; served: number }> | undefined): number | undefined {
  let acc: number | undefined;
  for (const r of net.resources ?? []) {
    const price = isPoolAgent(r) ? r.agent?.costPerCall : undefined;
    if (price === undefined) continue;
    acc = (acc ?? 0) + price * (served?.find((x) => x.id === r.id)?.served ?? 0);
  }
  return acc;
}

export const hasAgents = (net: SandboxNet): boolean => net.stations.some((s) => s.agent !== undefined);

/** Подзадачу берёт агент (в режиме assist). */
export const agentTakes = (t: SandboxSubtask): boolean => t.executor === 'agent' || t.executor === 'either';

/**
 * Множитель времени шага в режиме assist: m = b + (1 − b)·(1 − Σ share·fit·(1 − 1/speed)).
 * Без подзадач агента и без обхода — ровно 1 (x·1 === x: бит-в-бит).
 */
export function assistFactor(st: SandboxStation): number {
  const speed = st.agent?.speed ?? 1;
  let saved = 0;
  for (const t of st.subtasks ?? []) if (agentTakes(t)) saved += t.timeShare * (t.fit ?? 1) * (1 - 1 / speed);
  const m = 1 - saved;
  const b = st.agentFit?.bypassShare ?? 0;
  return b === 0 ? m : b + (1 - b) * m;
}

const scale = (r: Record<string, number> | undefined, k: number): Record<string, number> | undefined =>
  (r === undefined ? undefined : Object.fromEntries(Object.entries(r).map(([c, v]) => [c, v * k])));

/** Копия ребра с теми же условиями (типы, окна, доли по меткам), доли × k; адресат — `to`; метка и ключ — только у прежнего. */
function splitEdge(e: SandboxEdge, k: number, to: string, same: boolean): SandboxEdge {
  const pc = scale(e.probByClass, k);
  const pt = scale(e.probByTag, k);
  return {
    to,
    prob: e.prob * k,
    ...(e.classes !== undefined ? { classes: [...e.classes] } : {}),
    ...(pc !== undefined ? { probByClass: pc } : {}),
    ...(e.when !== undefined ? { when: structuredClone(e.when) } : {}),
    ...(same && e.tag !== undefined ? { tag: e.tag } : {}),
    ...(pt !== undefined ? { probByTag: pt } : {}),
    ...(same && e.key !== undefined ? { key: e.key } : {}),
  };
}

/**
 * Развёртка: сеть без агентов — тот же объект. Иначе — шаги с агентом становятся обычными: время пересчитано,
 * у выходов — доли переделки и эскалации. Поле `agent` снимается (повторная развёртка — та же сеть); слот агента
 * без ставки получает ставку 0. Проверки — в `validateSandbox` (`agentProblems`); здесь только сборка.
 */
export function expandAgents(net: SandboxNet): SandboxNet {
  if (!hasAgents(net)) return net;
  const stations = net.stations.map((st) => {
    const a = st.agent;
    if (a === undefined) return st;
    const { agent: _a, ...rest } = st;
    const mode = a.mode ?? 'replace';
    const serviceMean = mode === 'replace'
      ? (a.speed === undefined ? st.serviceMean : st.serviceMean / a.speed)
      : st.serviceMean * assistFactor(st);
    const q = a.reworkShare ?? 0;
    const p = a.escalateShare ?? 0;
    let out = st.out;
    if (q > 0 || p > 0) {
      const keep = 1 - q - p;
      // выходы без условий — одно ребро переделки и одно эскалации; с условиями (типы, окна, метки) — копия на каждое
      // ребро: так сохраняется сумма долей у каждого типа заявки и каждой метки
      const plain = st.out.every((e) => e.classes === undefined && e.probByClass === undefined && e.when === undefined && e.probByTag === undefined);
      out = st.out.map((e) => splitEdge(e, keep, e.to, true));
      if (plain) {
        if (q > 0) out.push({ to: st.id, prob: q });
        if (p > 0) out.push({ to: a.escalateTo!, prob: p });
      } else {
        for (const e of st.out) {
          if (q > 0) out.push(splitEdge(e, q, st.id, false));
          if (p > 0) out.push(splitEdge(e, p, a.escalateTo!, false));
        }
      }
    }
    return {
      ...rest,
      serviceMean,
      out,
      // ФОТ (payroll.ts): слот агента — не человек; без ставки — 0, а не учебная цена прибора
      ...(mode === 'replace' && st.rate === undefined ? { rate: 0 } : {}),
    };
  });
  return { ...net, stations };
}

/** Проверки агента на шаге — словами, до прогона (текст начинается с «агент» — линтер даёт L024). */
export function agentProblems(net: SandboxNet, st: SandboxStation): string[] {
  const out: string[] = [];
  const a = st.agent;
  if (a !== undefined) {
    const mode = a.mode ?? 'replace';
    if (mode !== 'replace' && mode !== 'assist') out.push(`агент: режим — replace или assist, а не «${String(mode)}»`);
    if (a.speed !== undefined && !(Number.isFinite(a.speed) && a.speed > 0)) out.push('агент: скорость — число > 0');
    if (a.costPerCall !== undefined && !(Number.isFinite(a.costPerCall) && a.costPerCall >= 0)) out.push('агент: цена вызова — число ≥ 0');
    const q = a.reworkShare ?? 0;
    const p = a.escalateShare ?? 0;
    if (!(Number.isFinite(q) && q >= 0 && q < 1)) out.push('агент: доля переделки — от 0 до 1 (не включая 1)');
    if (!(Number.isFinite(p) && p >= 0 && p < 1)) out.push('агент: доля эскалации — от 0 до 1 (не включая 1)');
    if (q + p >= 1) out.push('агент: переделка + эскалация ≥ 100% — дальше по маршруту не уходит ничего');
    if (p > 0 && a.escalateTo === undefined) out.push('агент: эскалация без шага людей (escalateTo) — эскалировать некуда');
    if (a.escalateTo !== undefined) {
      if (a.escalateTo === st.id) out.push('агент: эскалация на тот же шаг — нужен шаг людей');
      else if (!net.stations.some((s) => s.id === a.escalateTo)) out.push(`агент: шаг эскалации «${a.escalateTo}» не найден`);
    }
    if ((q > 0 || p > 0) && st.out.some((e) => e.retry !== undefined)) out.push('агент: переделка/эскалация у шага с повторами на ребре не поддержана — повтор принадлежит ребру');
    if (st.approval !== undefined || st.meeting !== undefined) out.push('агент вместе с согласованием или планёркой на одном шаге не поддержан — вынесите согласование на следующий шаг');
    if (mode === 'replace' && st.staffedBy === 'pool') out.push('агент на шаге из пула людей не поддержан — поставьте агента исполнителем пула (resources[]: executorType "agent", скорость — skills)');
    if (mode === 'assist' && !(st.subtasks ?? []).some(agentTakes)) out.push('агент: режим assist без подзадач для агента (executor agent / either) — время шага не изменится');
    if ((net.source.route ?? net.stations[0]?.id) === st.id && (net.source.classes ?? []).some((c) => c.serviceMean !== undefined)) {
      out.push('агент на входном шаге при своём времени у классов заявок не поддержан — скорость агента к ним не применится');
    }
  }
  const subs = st.subtasks;
  if (subs !== undefined) {
    const seen = new Set<string>();
    for (const t of subs) {
      if (seen.has(t.id)) out.push(`подзадача «${t.id}» повторяется`);
      seen.add(t.id);
      if (!(Number.isFinite(t.timeShare) && t.timeShare >= 0 && t.timeShare <= 1)) out.push(`подзадача «${t.id}»: доля времени — от 0 до 1`);
      if (t.fit !== undefined && !(Number.isFinite(t.fit) && t.fit >= 0 && t.fit <= 1)) out.push(`подзадача «${t.id}»: пригодность агента — от 0 до 1`);
    }
    const sum = subs.reduce((acc, t) => acc + (Number.isFinite(t.timeShare) ? t.timeShare : 0), 0);
    if (subs.length > 0 && Math.abs(sum - 1) > 1e-6) out.push(`подзадачи: Σ timeShare = ${sum.toFixed(4)} ≠ 1`);
  }
  const b = st.agentFit?.bypassShare;
  if (b !== undefined && !(Number.isFinite(b) && b >= 0 && b <= 1)) out.push('пригодность для агента: доля обхода — от 0 до 1');
  return out;
}
