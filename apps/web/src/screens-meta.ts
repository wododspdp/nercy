/**
 * Метаданные экранов: заголовок и место в меню. Отдельно от компонентов
 * (`screens.tsx`), чтобы экран мог сослаться на соседний по заголовку, не
 * импортируя всё приложение (иначе цикл: экран → реестр → экран).
 *
 * И1 (05.11, владелец: «сделать базово одно окно по дефолту», «задания и блоки —
 * в справочник, вправо вверх, чтобы не мешало работе»): всё, кроме рабочего окна, —
 * в меню «📖 Справочник ▾» справа.
 * И1б (06.11, владелец: «Проектировщика разве не лучше вообще убрать? какой смысл,
 * если это основное окно»): вкладки рабочего окна в шапке нет — туда ведут имя
 * продукта и «← К схеме» (App.tsx).
 */
import type { View } from './store.js';

/** Группы в меню «Справочник» справа, в порядке показа. '' — без подписи. */
// владелец 07.11 (UX-аудит, вопрос 1а): в меню — «Справочник» и «Обучение»; учебные экраны открываются из «Обучения»,
// «До слияния» (Конструктор, Данные) убрано — их функции в Проектировщике
export const MENU_GROUP_ORDER = [''] as const;
export const NAV_GROUP_ORDER = MENU_GROUP_ORDER;
export type NavGroup = (typeof NAV_GROUP_ORDER)[number];

/** Рабочее окно по умолчанию: свежий старт и мусор в сохранённом виде открывают его. */
export const DEFAULT_VIEW: View = 'designer';

export interface ScreenMeta {
  title: string;
  /** место в меню; null — в меню не показан (рабочее окно — через имя продукта и «← К схеме») */
  nav: NavGroup | null;
}

/** Порядок ключей = порядок в меню внутри группы. */
export const SCREEN_META: Record<View, ScreenMeta> = {
  designer: { title: '🧭 Схема', nav: null },
  gloss: { title: '📖 Справочник', nav: '' },
  // блок 2: обучение — отдельный раздел навигации, из Проектировщика убрано
  learn: { title: '📚 Обучение', nav: '' },
  today: { title: '📅 Сегодня', nav: null },
  pool: { title: '🎯 Пул', nav: null },
  capstone: { title: '🏥 Капстоун', nav: null },
  gates: { title: '🎓 Gates', nav: null },
  m3: { title: '🧩 M3', nav: null },
  f: { title: '📈 F', nav: null },
  m5: { title: '🗓 M5', nav: null },
  // И1: импорт лога уже есть в Проектировщике («⇅ Импорт/экспорт»); старый
  // Конструктор живёт до паритета (И2) и уходит в И3
  // Б-361 (решение владельца «а», 24.11): Конструктор — пунктом меню: там TaskDock и СТОП-фаза диагноза,
  // а до этого туда вели только кнопки «Открыть Конструктор» (Данные) и «Конструктор» (Сегодня)
  sandbox: { title: '🛠 Конструктор', nav: '' },
  import: { title: '📥 Данные', nav: null },
  // Ф49: вкладка «Тренажёр» упразднена, значение ведёт в Конструктор —
  // иначе сохранённое с прошлой сессии состояние открывало бы пустоту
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

/** Все группы меню. */
export function navGroups(): Group[] { return groupsOf(NAV_GROUP_ORDER); }
/** Меню «📖 Справочник ▾» справа. */
export function menuGroups(): Group[] { return groupsOf(MENU_GROUP_ORDER); }
