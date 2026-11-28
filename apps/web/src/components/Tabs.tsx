/**
 * SHARED TABS COMPONENT.
 *
 * The markup is the same as already lives in the sandbox (`.tabs[role=tablist] >
 * button.tab[aria-selected]`, styles `.tabs`/`.tab` in `styles.css`): designer
 * tabs look and behave like the old ones.
 *
 * TODO: the sandbox (`SandboxPanel.tsx`, the left column and `ResultsTabs`)
 * keeps its own copy of this markup — its source is pinned by the locks in
 * `ui-layout.test.ts` (regexes on the tab literal). Move it to `<Tabs>` once at
 * parity, together with a change of the locks.
 */
export interface TabItem<T extends string> {
  id: T;
  label: string;
  /** hover hint */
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
