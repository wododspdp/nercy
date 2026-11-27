/**
 * СИСТЕМА И ЖИЗНЕННЫЙ ЦИКЛ ЗНАЧЕНИЙ СЛОЁВ (Ф-П2).
 *
 * Чистые функции для стора: какой `systemId` у текущей сети, что делать со
 * значениями удалённого узла (R2 плана — «осиротевшие», а не стёртые), как
 * значения слоёв едут в JSON-выгрузку (R6) и какие ключи переписать в Dexie.
 *
 * ⚠ Что такое «система» — открытый вопрос владельцу (план §10, вопрос 1).
 * Принято временно: черновик → 'draft', сеть задачи → 'task:<id>',
 * сохранённая сеть → 'net:<имя>'. Правится здесь, в одном месте.
 */
import { layerFieldSecret, looksLikeSecret, SECRET_GUARDED_NS } from '../secrets.js';
import type { SandboxNet } from '../sandbox.js';
import { layerKey, isSideId, VALUE_NAMESPACES, type LayerFields, type ValueNs, type LayerValues } from './types.js';
import { parseKeyFor, valuesForSystem } from './values.js';

export const DRAFT_SYSTEM = 'draft';
export const systemIdForTask = (taskId: string): string => `task:${taskId}`;
export const systemIdForNet = (name: string): string => `net:${name}`;


/** Снимок слоёв для отката: система и её значения в тот момент. */
export interface LayerSnapshot {
  systemId: string;
  values: LayerValues;
  /**
   * Снимок снят на ГРАНИЦЕ новой сети (пресет, сцена, импорт, 📂, задача):
   * текущие значения относятся к другой сети, и «↶» возвращает снимок как есть.
   * Без флага «текущие главнее» переносило цену новой сети на одноимённый узел
   * старой (третье ревью Ф-П2, Н3/Н4).
   */
  boundary: boolean;
}

/** Значения системы `from` под именем `to` (прочие системы не трогаются). */
export function rekeySystem(values: LayerValues, from: string, to: string): LayerValues {
  if (from === to) return values;
  return dropSystem(copySystem(dropSystem(values, to), from, to), from);
}

/**
 * 💾 и 🗑 переименовывают систему — и в снимках отката тоже: иначе «↶» после
 * сохранения видел «чужую» систему и выбрасывал живые правки (Н1/Н2).
 */
export function rekeySnapshots(snaps: readonly LayerSnapshot[], from: string, to: string): LayerSnapshot[] {
  return snaps.map((sn) => (sn.systemId === from ? { ...sn, systemId: to, values: rekeySystem(sn.values, from, to) } : sn));
}

/** Цели уровня системы и периода — есть у любой сети. */
export const SYSTEM_TARGET = '@system';
export const PERIOD_TARGET = '@period';

/** Id ребра «откуда>куда» — не зависит от порядка рёбер в списке (стабильные id рёбер — П2.5). */
/**
 * Экранируются ТОЛЬКО «%» и «>»: id вида «ДОРОГА1>ВЫДАЧА» остаётся как был
 * (значения рёбер, сохранённые до экранирования, совместимы — повторный аудит
 * фазы 3), а «>» внутри id узла разбор не ломает.
 */
const escEnd = (s: string): string => s.replace(/%/g, '%25').replace(/>/g, '%3E');
const unescEnd = (s: string): string => s.replace(/%3E/gi, '>').replace(/%25/g, '%');

/**
 * Ф4: у ПАРАЛЛЕЛЬНЫХ рёбер (несколько рёбер одного узла в один узел — например,
 * «срочные» и «обычные» S1→S2) пара концов неоднозначна: цель — «откуда>куда>ключ».
 * Одиночное ребро — по-прежнему «откуда>куда» (сохранённые значения совместимы).
 * Цена: ребро, ставшее параллельным (или переставшее им быть), меняет цель —
 * его значения отсекаются (`keepNetTargets`), вернуть — «↶»; молча к другому
 * ребру они не переезжают.
 */
export const edgeTargetId = (from: string, to: string, key?: string): string =>
  `${escEnd(from)}>${escEnd(to)}${key === undefined ? '' : `>${escEnd(key)}`}`;

/** Концы (и ключ параллельного ребра) из id цели. */
export function parseEdgeTargetId(id: string): { from: string; to: string; key?: string } | null {
  const parts = id.split('>');
  if (parts.length !== 2 && parts.length !== 3) return null;
  return {
    from: unescEnd(parts[0]!),
    to: unescEnd(parts[1]!),
    ...(parts.length === 3 ? { key: unescEnd(parts[2]!) } : {}),
  };
}

/** Подпись цели для экрана: ребро — «откуда → куда» (+ ключ параллельного), прочее — как есть. */
export function targetLabel(id: string): string {
  const e = id.includes('>') ? parseEdgeTargetId(id) : null;
  return e === null ? id : `${e.from} → ${e.to}${e.key === undefined ? '' : ` (${e.key})`}`;
}

/** Рёбра сети с целью значений; параллельные различаются ключом. */
export function edgeTargetsOf(net: SandboxNet): Array<{ from: string; to: string; target: string }> {
  const out: Array<{ from: string; to: string; target: string }> = [];
  const holders: Array<{ id: string; out: Array<{ to: string; key?: string }> }> = [
    ...net.stations, ...(net.transits ?? []), ...(net.joins ?? []),
    ...(net.forks ?? []).map((f) => ({ id: f.id, out: f.branches.map((b) => ({ to: b })) })),
  ];
  for (const h of holders) {
    const n = new Map<string, number>();
    for (const e of h.out) n.set(e.to, (n.get(e.to) ?? 0) + 1);
    for (const e of h.out) {
      const parallel = (n.get(e.to) ?? 0) > 1;
      out.push({ from: h.id, to: e.to, target: edgeTargetId(h.id, e.to, parallel ? e.key : undefined) });
    }
  }
  return out;
}

/**
 * Все цели, к которым в этой сети могут быть привязаны значения: узлы
 * (станции, дороги, расщепители, барьеры), рёбра, люди пула, система, период.
 * Чего здесь нет — то «пропало», и его значения отсекаются.
 */
export function nodeIds(net: SandboxNet): Set<string> {
  const ids = new Set<string>([SYSTEM_TARGET, PERIOD_TARGET]);
  for (const x of [...net.stations, ...(net.transits ?? []), ...(net.forks ?? []), ...(net.joins ?? [])]) ids.add(x.id);
  for (const e of edgeTargetsOf(net)) ids.add(e.target);
  for (const r of net.resources ?? []) ids.add(r.id);
  return ids;
}

/**
 * Значения системы — только для узлов, которые есть в сети. Узел пропал
 * (удаление, откат добавления, разборка параллели) → его значения отсекаются:
 * `freshId` выдаёт удалённый id новой станции, и чужие цены прилипли бы к ней
 * (id-stability.test.ts, блок g). Вернуть их может только откат — из снимка.
 * Ничего не отсечено → тот же объект (подписка по нему видит «без изменений»).
 */
export function keepNetTargets(values: LayerValues, systemId: string, net: SandboxNet): LayerValues {
  const ids = nodeIds(net);
  let changed = false;
  const out: LayerValues = {};
  for (const [k, v] of Object.entries(values)) {
    const p = parseKeyFor(systemId, k);
    // И5: боковой узел — сам себе цель (в сети его нет по замыслу), отсечению не подлежит
    if (p !== null && !ids.has(p.targetId) && !(p.layer === 'lenses' && isSideId(p.targetId))) { changed = true; continue; }
    out[k] = v;
  }
  return changed ? out : values;
}

/** Все значения системы — прочь (новая сеть в черновике, удалённая сохранённая сеть). */
export function dropSystem(values: LayerValues, systemId: string): LayerValues {
  return Object.fromEntries(Object.entries(values).filter(([k]) => parseKeyFor(systemId, k) === null));
}

/** Копия значений одной системы под другим id (сохранение черновика под именем). */
export function copySystem(values: LayerValues, from: string, to: string): LayerValues {
  if (from === to) return values;
  const next: LayerValues = { ...values };
  for (const [k, v] of Object.entries(valuesForSystem(values, from))) {
    const p = parseKeyFor(from, k)!;
    next[layerKey(to, p.layer, p.targetId)] = { ...v };
  }
  return next;
}

/** Выгрузка: `{ слой: { цель: поля } }` — без systemId, система задаётся при загрузке. */
export type LayersExport = Partial<Record<ValueNs, Record<string, LayerFields>>>;

export function exportLayers(values: LayerValues, systemId: string): LayersExport {
  const out: LayersExport = {};
  for (const [k, v] of Object.entries(valuesForSystem(values, systemId))) {
    const p = parseKeyFor(systemId, k)!;
    guardLayerSecrets(p.layer, v, 'экспорт остановлен');
    (out[p.layer] ??= {})[p.targetId] = { ...v };
  }
  return out;
}

/**
 * Владелец 01.10: «Реестр» и «Системы» — без секретов (модели уходят в git). Запись поля, похожего на секрет, —
 * отказ (`prefix`), в сообщении — слой, поле и вид находки, БЕЗ значения. Данные, записанные до этой проверки,
 * останавливают экспорт.
 */
export function guardLayerSecrets(layer: string, fields: LayerFields, prefix: string): void {
  if (!(SECRET_GUARDED_NS as readonly string[]).includes(layer)) return;
  for (const [f, v] of Object.entries(fields)) {
    const hit = layerFieldSecret(f, v);
    if (hit === null) continue;
    // ревью 01.10 (4-й раунд): отказ из-за самого имени — имя скрыто всегда, по тому же детектору
    const name = hit.path === '' && hit.what.startsWith('имя поля') ? '(имя скрыто)' : `«${f}»`;
    throw new Error(`${prefix} — слой «${layer}», запись ${name}${hit.path === '' ? '' : `, поле «${hit.path}»`}: ${hit.what}. Секреты не храним — уберите значение (защитный отказ, значение не показано)`);
  }
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isPrim = (x: unknown): x is number | string | boolean =>
  typeof x === 'string' || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x));

/**
 * Загрузка значений из JSON. Allow-list как у `importSandbox`: неизвестный слой
 * или не-примитив в поле — ошибка с причиной, а не тихий пропуск.
 */
/**
 * Проверки пространств при импорте (блок 3, ревью): слой регистрирует свою — импорт вызывает её на итоге и
 * отказывает ЦЕЛИКОМ. Реестр, а не прямой импорт: модуль слоя сам зависит от этого файла (цикл модулей).
 */
export const NS_CHECKS: Partial<Record<ValueNs, (values: LayerValues, systemId: string) => void>> = {};
/**
 * «Всё или ничего» → локально (решение владельца 01.10, docs/plans/rationale-local-refusals.md): очистка пространства
 * при импорте — битые записи отбрасываются, остальное принимается; защитный отказ (секрет) — по-прежнему исключение.
 */
export const NS_CLEAN: Partial<Record<ValueNs, (values: LayerValues, systemId: string) => { values: LayerValues; dropped: string[] }>> = {};
/**
 * Защитная проверка (ревью 01.10, детектор — logic/secrets.ts, без регистрации): перед ЛЮБЫМ отбрасыванием
 * проверяем отбрасываемое — похоже на секрет → отказ импорта ЦЕЛИКОМ (защитный), значение в сообщение не идёт.
 */
function guardSecret(...parts: unknown[]): void {
  for (const p of parts) {
    const t = typeof p === 'string' ? p : JSON.stringify(p) ?? '';
    if (looksLikeSecret(t) !== null) throw new Error('импорт отклонён — в отбрасываемой части значение похоже на секрет (защитный отказ, значение не показано)');
  }
}

/** Импорт слоёв: нечитаемая структура (не объект) — отказ; битое поле/узел/слой — отброшены и названы в `dropped`. */
export function importLayersReport(raw: unknown, systemId: string): { values: LayerValues; dropped: string[] } {
  if (raw === undefined) return { values: {}, dropped: [] };
  if (!isObj(raw)) throw new Error('слои: ожидался объект { слой: { узел: поля } }');
  let out: LayerValues = {};
  const dropped: string[] = [];
  for (const [layer, targets] of Object.entries(raw)) {
    if (!(VALUE_NAMESPACES as readonly string[]).includes(layer)) { guardSecret(layer, targets); dropped.push(`неизвестный слой «${layer}»`); continue; }
    if (!isObj(targets)) { guardSecret(targets); dropped.push(`слой «${layer}»: ожидался объект узлов`); continue; }
    for (const [target, fields] of Object.entries(targets)) {
      if (!isObj(fields)) { guardSecret(target, fields); dropped.push(`«${layer}/${target}»: ожидался объект полей`); continue; }
      const clean: LayerFields = {};
      for (const [f, v] of Object.entries(fields)) {
        if (!isPrim(v)) { guardSecret(target, f, v); dropped.push(`«${layer}/${target}.${f}»: значение не число/строка/да-нет`); continue; }
        clean[f] = v;
      }
      if (Object.keys(clean).length > 0) out[layerKey(systemId, layer as ValueNs, target)] = clean;
    }
  }
  for (const clean of Object.values(NS_CLEAN)) {
    if (clean === undefined) continue;
    const r = clean(out, systemId);
    out = r.values;
    dropped.push(...r.dropped);
  }
  for (const check of Object.values(NS_CHECKS)) check?.(out, systemId);
  // владелец 01.10: секрет в «Реестре»/«Системах» — отказ импорта ЦЕЛИКОМ (защитный, как кибер-слой)
  for (const [k, v] of Object.entries(out)) {
    const p = parseKeyFor(systemId, k);
    if (p !== null) guardLayerSecrets(p.layer, v, 'импорт отклонён');
  }
  return { values: out, dropped };
}

/** Импорт слоёв без отчёта (совместимость): то же, что `importLayersReport(...).values`. */
export function importLayers(raw: unknown, systemId: string): LayerValues {
  return importLayersReport(raw, systemId).values;
}

/** Какие ключи системы записать и какие удалить в Dexie после правки. */
export function diffSystem(prev: LayerValues, next: LayerValues, systemId: string): { put: string[]; del: string[] } {
  const a = valuesForSystem(prev, systemId);
  const b = valuesForSystem(next, systemId);
  const put = Object.keys(b).filter((k) => a[k] !== b[k]);
  const del = Object.keys(a).filter((k) => !(k in b));
  return { put, del };
}
