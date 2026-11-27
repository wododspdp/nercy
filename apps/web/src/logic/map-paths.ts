/**
 * Фаза 9 (§6 плана): карта — магистраль, щупальца, карточки путей, статусы.
 *
 *  • тип ребра: магистраль (ребро пути магистрали) / щупальце (всё прочее);
 *  • карточка пути: где и при каком условии ответвляется, шаги, где
 *    возвращается или обрывается, причина, жива ли причина, источник;
 *  • статус щупальца: не оцифровано → прорисовано → решено (срезано / в
 *    магистраль / формализовано / оставлено ручным); назад — только явно.
 *
 * Хранение — как у правил (решение Н20): значения системы, пространство `flow`,
 * цель `@system`, поле `path:<id>` = JSON карточки — едет в «💾», выгрузку, версии.
 */
import type { SandboxNet } from './sandbox.js';
import type { LayerValues } from './layers/types.js';
import { layerKey } from './layers/types.js';
import type { SourceTag } from './vars/types.js';
import type { LogMap } from './log-map.js';
import { hashNetwork } from '@ops/core';
import { edgeTargetsOf } from './layers/system.js';

/**
 * Имя шага лога → id станции (ревью Ф9, HIGH): импорт обрезает имя до 24
 * символов и уникализирует (`…_2`) — сравнивать имена лога с id нельзя.
 * Сеть не из лога — id и есть имена.
 */
export function logNodeToId(net: SandboxNet): (name: string) => string {
  const p = net.provenance;
  const m = p?.kind === 'log-import' ? new Map(p.stations.map((s) => [s.logNode, s.id])) : new Map<string, string>();
  return (name) => m.get(name) ?? name;
}

export type PathStatus = 'raw' | 'drawn' | 'cut' | 'mainline' | 'formalized' | 'manual';
export const PATH_STATUS_LABEL: Record<PathStatus, string> = {
  raw: 'не оцифровано',
  drawn: 'прорисовано',
  cut: 'решено: срезано',
  mainline: 'решено: в магистраль',
  formalized: 'решено: формализовано',
  manual: 'решено: оставлено ручным',
};
/** Разрешённые переходы статуса (вперёд; откат к «прорисовано» — явный пересмотр решения) */
const NEXT: Record<PathStatus, PathStatus[]> = {
  raw: ['drawn'],
  drawn: ['cut', 'mainline', 'formalized', 'manual', 'raw'],
  cut: ['drawn'],
  mainline: ['drawn'],
  formalized: ['drawn'],
  manual: ['drawn'],
};

export interface PathCard {
  id: string;
  /** где ответвляется (шаг магистрали), при каком условии */
  from: string;
  condition: string;
  /** шаги щупальца по порядку */
  steps: string[];
  /** куда возвращается в магистраль; null — обрыв */
  rejoin: string | null;
  reason: string;
  reasonAlive?: boolean;
  status: PathStatus;
  /** доля случаев из лога (если путь найден в логе) */
  share?: number;
  /** ревью Ф9: после возврата случай уходит с магистрали снова — эта карточка описывает только первый уход */
  moreAfterRejoin?: boolean;
  sources: SourceTag[];
}

export function setPathStatus(card: PathCard, to: PathStatus): PathCard {
  if (!NEXT[card.status].includes(to)) {
    throw new Error(`путь «${card.id}»: «${PATH_STATUS_LABEL[card.status]}» → «${PATH_STATUS_LABEL[to]}» — такого перехода нет`);
  }
  return { ...card, status: to };
}

/**
 * Карточки из карты лога: по существенному щупальцу — точка ответвления, шаги до
 * возвращения в магистраль (первый шаг магистрали после расхождения, которого
 * ещё не было) или обрыв. Статус: «прорисовано», если все шаги есть в сети,
 * иначе «не оцифровано».
 */
export function cardsFromLog(map: LogMap, net: SandboxNet): PathCard[] {
  const nodes = new Set(net.stations.map((s) => s.id));
  const idOf = logNodeToId(net);
  const main = map.mainline;
  return map.tentacles.filter((t) => t.significant).map((t) => {
    const from = t.divergeAt === 0 ? '(вход)' : main[t.divergeAt - 1]!;
    const rest = t.route.slice(t.divergeAt);
    // возвращение — первый шаг, лежащий на магистрали (вперёд или НАЗАД — петля доработки)
    const onMain = new Set(main);
    const k = rest.findIndex((s) => onMain.has(s));
    const steps = k < 0 ? rest : rest.slice(0, k);
    const rejoin = k < 0 ? null : rest[k]!;
    // после возврата — снова щупальце? (хвост не совпадает с магистралью с точки возврата)
    const tail = k < 0 ? [] : rest.slice(k);
    const mainTail = k < 0 ? [] : main.slice(main.indexOf(rejoin!));
    const more = k >= 0 && JSON.stringify(tail) !== JSON.stringify(mainTail);
    return {
      // id из СОДЕРЖАНИЯ (ревью Ф9, HIGH): повторный разбор лога даёт тот же id — решение человека не перезапишется чужим щупальцем
      id: `p-${hashNetwork({ from, steps, rejoin }).slice(0, 12)}`,
      from,
      condition: '',
      steps,
      rejoin,
      reason: '',
      status: steps.every((s) => nodes.has(idOf(s))) ? 'drawn' : 'raw',
      share: t.share,
      ...(more ? { moreAfterRejoin: true } : {}),
      sources: [{ kind: 'log', note: `${t.count} случаев из ${map.cases}` }],
    } satisfies PathCard;
  });
}

/**
 * Тип ребра сети: на пути магистрали (соседние шаги магистрали) — магистраль,
 * иначе щупальце. Ключ — цель значений ребра (`edgeTargetsOf`: все виды узлов,
 * параллельные рёбра — по ключу); шаги магистрали — через имя узла лога.
 */
export function edgeKinds(net: SandboxNet, mainline: readonly string[]): Record<string, 'mainline' | 'tentacle'> {
  const idOf = logNodeToId(net);
  const ids = mainline.map(idOf);
  const mainEdges = new Set<string>();
  for (let i = 1; i < ids.length; i++) mainEdges.add(JSON.stringify([ids[i - 1], ids[i]]));
  const out: Record<string, 'mainline' | 'tentacle'> = {};
  for (const e of edgeTargetsOf(net)) out[e.target] = mainEdges.has(JSON.stringify([e.from, e.to])) ? 'mainline' : 'tentacle';
  return out;
}

/* ───────────── хранение ───────────── */

export const PATH_FIELD_PREFIX = 'path:';
const STATUSES = Object.keys(PATH_STATUS_LABEL) as PathStatus[];

/** Строгое чтение (совместимость): первая отказанная запись — громко. Продукт — `pathsFromValuesReport`. */
export function pathsFromValues(values: LayerValues, systemId: string): PathCard[] {
  const r = pathsFromValuesReport(values, systemId);
  if (r.rejected.length > 0) throw new Error(r.rejected[0]!.reason);
  return r.items;
}

/** «Всё или ничего» → локально (01.10): путь с дефектом — в `rejected` (ключ и причина), остальные читаются. */
export function pathsFromValuesReport(values: LayerValues, systemId: string): { items: PathCard[]; rejected: Array<{ key: string; reason: string }> } {
  const f = values[layerKey(systemId, 'flow', '@system')] ?? {};
  const rejected: Array<{ key: string; reason: string }> = [];
  const out: PathCard[] = [];
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith(PATH_FIELD_PREFIX)) continue;
    try {
      if (typeof v !== 'string') throw new Error(`путь ${k}: ожидался JSON-текст`);
      let c: PathCard;
      try { c = JSON.parse(v) as PathCard; } catch { throw new Error(`путь ${k}: битый JSON`); }
      if (c.id !== k.slice(PATH_FIELD_PREFIX.length)) throw new Error(`путь ${k}: id внутри «${c.id}» не совпадает с ключом`);
      if (!STATUSES.includes(c.status)) throw new Error(`путь «${c.id}»: статус «${String(c.status)}» неизвестен`);
      if (!Array.isArray(c.steps) || !c.steps.every((s) => typeof s === 'string')) throw new Error(`путь «${c.id}»: шаги — список строк`);
      out.push(c);
    } catch (e) {
      rejected.push({ key: k, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { rejected, items: out.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

export function putPath(values: LayerValues, systemId: string, card: PathCard | { id: string; delete: true }): LayerValues {
  const key = layerKey(systemId, 'flow', '@system');
  const fields = { ...(values[key] ?? {}) };
  const f = `${PATH_FIELD_PREFIX}${card.id}`;
  if ('delete' in card) delete fields[f];
  else {
    if (!/^[A-Za-z0-9_.-]+$/.test(card.id)) throw new Error(`путь: id «${card.id}» — латиница, цифры, _ . -`);
    // пустые шаги законны только у чистого возврата (петля назад без доп. шагов)
    if (card.steps.length === 0 && card.rejoin === null) throw new Error(`путь «${card.id}»: нет шагов и нет возврата`);
    fields[f] = JSON.stringify(card);
  }
  const next = { ...values };
  if (Object.keys(fields).length === 0) delete next[key];
  else next[key] = fields;
  return next;
}
