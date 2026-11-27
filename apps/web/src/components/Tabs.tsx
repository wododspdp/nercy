/**
 * ОБЩИЙ КОМПОНЕНТ ВКЛАДОК.
 *
 * Разметка та же, что уже живёт в Конструкторе (`.tabs[role=tablist] >
 * button.tab[aria-selected]`, стили `styles.css` `.tabs`/`.tab`): вкладки
 * Проектировщика выглядят и ведут себя как старые.
 *
 * TODO(слияние, Ф-П7): Конструктор (`SandboxPanel.tsx`, левая колонка и
 * `ResultsTabs`) держит свою копию этой разметки — её исходник зажат замками
 * `ui-layout.test.ts` (регулярки на литерал вкладок). Перевести на `<Tabs>`
 * при паритете, вместе с правкой замков.
 */
export interface TabItem<T extends string> {
  id: T;
  label: string;
  /** подсказка при наведении */
  title?: string;
}

export function Tabs<T extends string>({ items, value, onChange, ariaLabel }: {
  items: ReadonlyArray<TabItem<T>>;
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
}): JSX.Element {
  return (
    <div className="tabs" role="tablist" aria-label={ariaLabel}>
      {items.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          className={`tab${value === t.id ? ' tab--on' : ''}`}
          {...(t.title !== undefined ? { title: t.title } : {})}
          onClick={() => onChange(t.id)}
        >{t.label}</button>
      ))}
    </div>
  );
}
