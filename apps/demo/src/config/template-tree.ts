/**
 * TEMPLATE TREE — ANONYMISED. Edited by the site owner.
 *
 * Where the structure comes from. Two sources, both WITHOUT client data:
 *  1. the flow of the operations map in the full product: intake → reception →
 *     deal → delivery → accounting (`apps/web`, the station model);
 *  2. the closed GPI vocabulary of directions — Product / Marketing / Client /
 *     System / Team / Management (`apps/web/src/logic/export-gpi.ts`).
 *     This is the product DEFAULT, not the domains of a particular tenant.
 *
 * 🔴 MUST NOT GO HERE: node names from real maps, people's names, company
 * names, figures from someone else's business. The guard is
 * `tools/verify-bundle.mjs`: it looks for stop words in the built bundle and
 * fails the build.
 *
 * `pulls` — FIRST-ORDER LINKS: "this node drags these along".
 * The highlight cascade follows them. The display depth is limited to two
 * steps (`CASCADE_DEPTH`) — the cut-off is deliberate: a third ring exists,
 * but it is already methodology, which the public version does not show.
 */

export type ZoneId = 'attract' | 'sales' | 'deliver' | 'data' | 'people' | 'money';

export interface TreeZone {
  id: ZoneId;
  /** zone label on the map */
  title: string;
  /** direction from the GPI vocabulary — for future linking with the full map */
  branch: string;
  /**
   * Position of the zone on the circle: sector number, 0 is at the top, then
   * clockwise. There are exactly as many sectors as zones, so the number is NOT
   * limited to six — a tree of four or eight zones is laid out by the same
   * code. If not set, the zone's index in the list is used.
   */
  slot?: number;
}

/**
 * WHO FIXES THE NODE — the second axis of the map, next to pain severity.
 *
 * `self`  — fixed in-house: an agreement, a procedure, a way of working.
 *           No tool is needed, only one team conversation and discipline.
 * `setup` — ready-made tools plus configuration for the business: a single
 *           inbox, statuses, document templates. Bought and configured, not developed.
 * `build` — needs development: merge sources, compute cost per order, build
 *           end-to-end analytics. There is no off-the-shelf product for it.
 *
 * 🔴 THIS IS AN EXPERT JUDGEMENT, NOT A CONCLUSION FROM DATA — like the loss
 * coefficients. It is a typical case: in a particular business a node may turn
 * out harder (documents that pull data from a CRM are already `build`) or
 * easier. It is refined in the review; the average case is given here.
 *
 * ⚠ DRAFT: THE SCALE IS AGREED, THE VALUE OF EACH NODE IS NOT. The scale
 * itself (in-house / setup / development) is settled; the values are assigned
 * by the meaning of the nodes and await the owner's edits. Each is changed in
 * one line here.
 *
 * Why the axis is needed: it answers the first question of a person who sees
 * their map — "can I do this myself or not?". Some nodes are honestly handed
 * back ("fix this without us"), and that is exactly why the rest is believed.
 */
export type FixKind = 'self' | 'setup' | 'build';

export interface TreeNode {
  id: string;
  zone: ZoneId;
  /** node name on the map — generic, industry-neutral */
  title: string;
  /** who fixes this node: in-house / setup of ready-made tools / development */
  fix: FixKind;
  /** what this node does in the business; shown on tap */
  role: string;
  /** what the healthy state looks like — for the "as is / as it could be" comparison screen */
  healthy: string;
  /** first-order links: which nodes it drags along */
  pulls: string[];
}

export const CASCADE_DEPTH = 2;

export const TREE_ZONES: readonly TreeZone[] = [
  { id: 'attract', title: 'Привлечение', branch: 'marketing', slot: 0 },
  { id: 'sales', title: 'Продажи', branch: 'client', slot: 1 },
  { id: 'deliver', title: 'Исполнение', branch: 'product', slot: 2 },
  { id: 'money', title: 'Финансы', branch: 'management', slot: 3 },
  { id: 'people', title: 'Люди и правила', branch: 'team', slot: 4 },
  { id: 'data', title: 'Данные и учёт', branch: 'system', slot: 5 },
];

export const TREE_NODES: readonly TreeNode[] = [
  // ── Attraction ──────────────────────────────────────────────────────────
  {
    id: 'traffic',
    zone: 'attract',
    fix: 'setup',
    title: 'Поток заявок',
    role: 'куда приходят обращения и что с ними происходит в первые минуты',
    healthy: 'все обращения попадают в одно окно и видны целиком',
    pulls: ['firstreply', 'base'],
  },
  {
    id: 'channels',
    zone: 'attract',
    fix: 'setup',
    title: 'Источники',
    role: 'откуда приходят клиенты и сколько стоит каждый источник',
    healthy: 'по каждому источнику видно заявки, сделки и цену привлечения',
    pulls: ['traffic', 'report'],
  },
  {
    id: 'firstreply',
    zone: 'attract',
    fix: 'setup',
    title: 'Первый ответ',
    role: 'сколько клиент ждёт ответа и кто отвечает',
    healthy: 'ответ в оговорённое время, у каждой заявки есть владелец',
    pulls: ['qualify', 'roles'],
  },

  // ── Sales ───────────────────────────────────────────────────────────────
  {
    id: 'qualify',
    zone: 'sales',
    fix: 'setup',
    title: 'Квалификация',
    role: 'отделяет клиентов, которым вы подходите, от остальных',
    healthy: 'понятные признаки «наш / не наш», решение занимает минуты',
    pulls: ['offer', 'base'],
  },
  {
    id: 'offer',
    zone: 'sales',
    fix: 'setup',
    title: 'Предложение',
    role: 'расчёт, коммерческое предложение, переговоры',
    healthy: 'предложение собирается из готовых блоков и цен',
    pulls: ['deal', 'docs'],
  },
  {
    id: 'deal',
    zone: 'sales',
    fix: 'setup',
    title: 'Сделка',
    role: 'договорённость, оплата, передача в работу',
    healthy: 'переход в работу происходит сам, без пересказа в чате',
    pulls: ['docs', 'cash'],
  },

  // ── Delivery ────────────────────────────────────────────────────────────
  {
    id: 'assign',
    zone: 'deliver',
    fix: 'self',
    title: 'Постановка задач',
    role: 'кто и что делает по конкретному заказу',
    healthy: 'задача заводится один раз и содержит всё нужное',
    pulls: ['progress', 'roles'],
  },
  {
    id: 'progress',
    zone: 'deliver',
    fix: 'setup',
    title: 'Ход работ',
    role: 'на каком шаге заказ прямо сейчас',
    healthy: 'статус виден без вопросов исполнителю',
    pulls: ['accept', 'control'],
  },
  {
    id: 'accept',
    zone: 'deliver',
    fix: 'self',
    title: 'Приёмка',
    role: 'проверка результата до того, как его увидел клиент',
    healthy: 'дефект ловится внутри, а не у клиента',
    pulls: ['margin', 'rules'],
  },

  // ── Finance ─────────────────────────────────────────────────────────────
  {
    id: 'cash',
    zone: 'money',
    fix: 'setup',
    title: 'Деньги и платежи',
    role: 'кто заплатил, сколько и когда',
    healthy: 'оплата видна в системе в день поступления',
    pulls: ['debts', 'margin'],
  },
  {
    id: 'debts',
    zone: 'money',
    fix: 'self',
    title: 'Долги',
    role: 'просрочки и незакрытые обязательства',
    healthy: 'просрочка подсвечивается сама, напоминание уходит без человека',
    pulls: ['cash', 'control'],
  },
  {
    id: 'margin',
    zone: 'money',
    fix: 'build',
    title: 'Прибыльность',
    role: 'сколько остаётся с заказа после всех затрат',
    healthy: 'по каждому заказу видно, заработали вы на нём или нет',
    pulls: ['control', 'report'],
  },

  // ── People and rules ────────────────────────────────────────────────────
  {
    id: 'roles',
    zone: 'people',
    fix: 'self',
    title: 'Роли',
    role: 'кто за что отвечает и к кому идти с вопросом',
    healthy: 'у каждого шага есть один ответственный',
    pulls: ['rules', 'assign'],
  },
  {
    id: 'rules',
    zone: 'people',
    fix: 'self',
    title: 'Регламенты',
    role: 'как знание передаётся новому человеку',
    healthy: 'процесс записан и работает без своего автора',
    pulls: ['accept', 'control'],
  },
  {
    id: 'control',
    zone: 'people',
    fix: 'self',
    title: 'Решения',
    role: 'кто и на основании чего принимает решения',
    healthy: 'решения принимаются по цифрам и не только владельцем',
    pulls: ['margin', 'report'],
  },

  // ── Data and accounting ─────────────────────────────────────────────────
  {
    id: 'base',
    zone: 'data',
    fix: 'setup',
    title: 'Единая база',
    role: 'место, где лежат клиенты, заказы и история',
    healthy: 'клиенты и заказы лежат в одном месте, и все смотрят туда',
    pulls: ['report', 'qualify'],
  },
  {
    id: 'docs',
    zone: 'data',
    fix: 'setup',
    title: 'Документы',
    role: 'счета, договоры, акты',
    healthy: 'документ собирается из данных сделки за секунды',
    pulls: ['cash', 'accept'],
  },
  {
    id: 'report',
    zone: 'data',
    fix: 'setup',
    title: 'Отчётность',
    role: 'цифры, по которым вы понимаете, что происходит',
    healthy: 'отчёт обновляется сам, цифры не расходятся между собой',
    pulls: ['control', 'margin'],
  },
];

/** Label of the map centre. */
export const TREE_CORE = { title: 'Ваш бизнес', healthy: 'работает как одна система' };

const NODE_INDEX = new Map(TREE_NODES.map((n) => [n.id, n]));

export function nodeById(id: string): TreeNode | undefined {
  return NODE_INDEX.get(id);
}

export function zoneById(id: ZoneId): TreeZone | undefined {
  return TREE_ZONES.find((z) => z.id === id);
}
