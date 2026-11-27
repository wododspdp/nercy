/**
 * Screen metadata: the title and the place in the menu. Kept apart from the components
 * (`screens.tsx`) so that a screen can refer to a neighbour by title without
 * importing the whole app (otherwise a cycle: screen → registry → screen).
 *
 * Owner decision: one window by default, tasks and theory blocks go into
 * the reference, top right, so as not to get in the way of work — so everything except the work window is
 * in the "📖 Reference ▾" menu on the right.
 * A second owner decision: a tab for the work window makes no sense when it is the main
 * window, so the header has none — the product name and
 * "← to the diagram" lead there (App.tsx).
 */
import type { View } from './store.js';

/** Groups in the reference menu on the right, in display order. '' — without a label. */
// the menu holds the Reference and Learning; training screens open from Learning,
// the old "before the merge" group (Constructor, Data) is removed — their functions are in the Designer
export const MENU_GROUP_ORDER = [''] as const;
export const NAV_GROUP_ORDER = MENU_GROUP_ORDER;
export type NavGroup = (typeof NAV_GROUP_ORDER)[number];

/** The default work window: a fresh start and garbage in the saved view open it. */
export const DEFAULT_VIEW: View = 'designer';

export interface ScreenMeta {
  title: string;
  /** the place in the menu; null — not shown in the menu (the work window — through the product name and "← to the diagram") */
  nav: NavGroup | null;
}

/** The key order = the order in the menu within a group. */
export const SCREEN_META: Record<View, ScreenMeta> = {
  designer: { title: '🧭 Схема', nav: null },
  gloss: { title: '📖 Справочник', nav: '' },
  // learning is a separate navigation section, removed from the Designer
  learn: { title: '📚 Обучение', nav: '' },
  today: { title: '📅 Сегодня', nav: null },
  pool: { title: '🎯 Пул', nav: null },
  capstone: { title: '🏥 Капстоун', nav: null },
  gates: { title: '🎓 Gates', nav: null },
  m3: { title: '🧩 M3', nav: null },
  f: { title: '📈 F', nav: null },
  m5: { title: '🗓 M5', nav: null },
  // log import already exists in the Designer ("⇅ import/export"); the old
  // Constructor lives until feature parity and goes away afterwards
  // the Constructor is a menu item: TaskDock and the STOP phase of a diagnosis live there,
  // and before that only the "open the Constructor" (Data) and "Constructor" (Today) buttons led to it
  sandbox: { title: '🛠 Конструктор', nav: '' },
  import: { title: '📥 Данные', nav: null },
  // the "trainer" tab is abolished, the value leads to the Constructor —
  // otherwise a state saved in an earlier session would open emptiness
  trainer: { title: '🛠 Конструктор', nav: null },
};

type Group = { label: NavGroup; items: Array<{ view: View; title: string }> };

function groupsOf(order: readonly NavGroup[]): Group[] {
  return order.map((label) => ({
    label,
    items: (Object.keys(SCREEN_META) as View[])
      .filter((v) => SCREEN_META[v].nav === label)
      .map((v) => ({ view: v, title: SCREEN_META[v].title })),
  })).filter((g) => g.items.length > 0);
}

/** All menu groups. */
export function navGroups(): Group[] { return groupsOf(NAV_GROUP_ORDER); }
/** The "📖 Reference ▾" menu on the right. */
export function menuGroups(): Group[] { return groupsOf(MENU_GROUP_ORDER); }
