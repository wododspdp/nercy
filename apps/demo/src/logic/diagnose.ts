/**
 * ДИАГНОЗ НА ДЕРЕВЕ: какие узлы горят и что они тянут за собой.
 *
 * Каскад — не украшение. Владелец отмечает симптом в одном месте («заявки в
 * личных чатах»), а останавливается у него в трёх: обращение не попало в базу,
 * значит отчёт неполон, значит решение принято по неверной картине. Список
 * этого не показывает, дерево — показывает.
 *
 * Глубина ограничена `CASCADE_DEPTH` = 2. Это и есть намеренный обрыв: третий
 * круг связей существует, но он уже методология построения карты.
 */
import { CASCADE_DEPTH, nodeById, TREE_NODES, type ZoneId } from '../config/template-tree.js';
import { mappingFor } from '../config/symptom-to-node.js';

export type Pain = 0 | 1 | 2 | 3;

export interface DiagnosedNode {
  nodeId: string;
  zone: ZoneId;
  /** 0 — зажжён симптомом; 1..CASCADE_DEPTH — подтянут каскадом */
  level: number;
  /** сила боли: 3 сильнее всего, 0 — здоров */
  pain: Pain;
  /** симптомы, которыми зажжён именно этот узел (для level 0) */
  symptomIds: string[];
  /** из какого узла подтянуто (для level ≥ 1) */
  via: string | null;
  /** порядок появления в каскаде — по нему считается задержка анимации */
  order: number;
}

export interface Diagnosis {
  nodes: DiagnosedNode[];
  byId: Map<string, DiagnosedNode>;
  /** сколько узлов из всего дерева задето */
  affected: number;
  total: number;
}

/**
 * Затухание каскада: подтянутый узел болит слабее источника, но не исчезает.
 * Без затухания вся карта краснела бы одинаково и «где болит сильнее всего»
 * перестало бы читаться — а ради этого экран и существует.
 */
function decay(pain: Pain): Pain {
  return Math.max(1, pain - 1) as Pain;
}

/** `lookup` — точка подмены для тестов, см. тот же приём в `estimate.ts`. */
export function diagnose(
  symptomIds: readonly string[],
  lookup: (id: string) => ReturnType<typeof mappingFor> = mappingFor,
): Diagnosis {
  const byId = new Map<string, DiagnosedNode>();
  let order = 0;

  // ── шаг 0: узлы, зажжённые симптомами напрямую ──────────────────────────
  for (const id of symptomIds) {
    const mapping = lookup(id);
    const node = mapping ? nodeById(mapping.nodeId) : undefined;
    if (!mapping || !node) continue;

    const existing = byId.get(node.id);
    if (existing) {
      existing.symptomIds.push(id);
      // несколько симптомов на узел: боль берётся по САМОМУ сильному, а не
      // складывается — та же логика, что у денег (max-per-node)
      existing.pain = Math.max(existing.pain, mapping.severity) as Pain;
      continue;
    }
    byId.set(node.id, {
      nodeId: node.id,
      zone: node.zone,
      level: 0,
      pain: mapping.severity,
      symptomIds: [id],
      via: null,
      order: order++,
    });
  }

  // ── шаги 1..CASCADE_DEPTH: то, что тянется следом ───────────────────────
  let frontier = [...byId.values()];
  for (let level = 1; level <= CASCADE_DEPTH; level++) {
    const next: DiagnosedNode[] = [];
    for (const from of frontier) {
      const source = nodeById(from.nodeId);
      if (!source) continue;
      for (const pulledId of source.pulls) {
        const pulled = nodeById(pulledId);
        // узел, уже горящий сам по себе, каскадом не понижается и не
        // перезажигается: свой симптом сильнее чужой тени
        if (!pulled || byId.has(pulledId)) continue;
        const node: DiagnosedNode = {
          nodeId: pulledId,
          zone: pulled.zone,
          level,
          pain: decay(from.pain),
          symptomIds: [],
          via: from.nodeId,
          order: order++,
        };
        byId.set(pulledId, node);
        next.push(node);
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }

  const nodes = [...byId.values()].sort((a, b) => a.order - b.order);
  return { nodes, byId, affected: nodes.length, total: TREE_NODES.length };
}

export interface PainStyle {
  /** CSS-переменная цвета из токенов бренда */
  color: string;
  /** не-цветовой канал (WCAG 1.4.1): значок читается и в ч/б, и на выключенном цвете */
  mark: string;
  label: string;
}

/**
 * Значки геометрические, а не эмодзи: эмодзи рисуется системным шрифтом в своих
 * цветах, то есть перестаёт быть вторым каналом того же состояния — на тёмном
 * фоне красный «⛔» светился сам по себе независимо от ступени.
 */
const PAIN_STYLES: Record<Pain, PainStyle> = {
  0: { color: 'var(--calm)', mark: '·', label: 'спокойно' },
  1: { color: 'var(--touch)', mark: '▫', label: 'задето следом' },
  2: { color: 'var(--hurt)', mark: '▲', label: 'заметно теряет' },
  3: { color: 'var(--stop)', mark: '◆', label: 'теряет больше всего' },
};

export function painStyle(pain: Pain): PainStyle {
  return PAIN_STYLES[pain];
}

/**
 * Задержка появления узла в каскаде. Считается от УРОВНЯ, а не от порядкового
 * номера: иначе десять узлов первого уровня растягивали бы волну на секунды и
 * связь «этот тянет вот этот» переставала читаться.
 */
export function cascadeDelay(
  node: DiagnosedNode,
  indexInLevel: number,
  motion: { cascadeStart: number; cascadeStep: number; cascadeStagger: number },
  countInLevel = 1,
): number {
  /**
   * Разбег внутри уровня СЖИМАЕТСЯ так, чтобы весь круг уложился в один шаг
   * каскада. Фиксированный шаг в 120 мс при восьми узлах растягивал уровень на
   * 960 мс — дольше самого шага (550 мс), и круги налезали друг на друга:
   * волна переставала читаться как «этот тянет вот этот».
   */
  const spread = Math.min(motion.cascadeStagger, (motion.cascadeStep * 0.7) / Math.max(1, countInLevel - 1));
  return motion.cascadeStart + node.level * motion.cascadeStep + indexInLevel * spread;
}

/** Сколько узлов на каждом уровне — нужно, чтобы сжать разбег под ширину шага. */
export function levelSizes(nodes: readonly DiagnosedNode[]): Map<number, number> {
  const sizes = new Map<number, number>();
  for (const n of nodes) sizes.set(n.level, (sizes.get(n.level) ?? 0) + 1);
  return sizes;
}

/** Нумерация внутри уровня — для разбега `cascadeStagger`. */
export function indexInLevel(nodes: readonly DiagnosedNode[]): Map<string, number> {
  const counters = new Map<number, number>();
  const result = new Map<string, number>();
  for (const n of nodes) {
    const i = counters.get(n.level) ?? 0;
    result.set(n.nodeId, i);
    counters.set(n.level, i + 1);
  }
  return result;
}
