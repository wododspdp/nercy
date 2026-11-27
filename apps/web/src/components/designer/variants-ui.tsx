/**
 * И7 — полоса вариантов над холстом: «Как есть» · «Вариант 1» · … · «＋ вариант» · «⇔ Сравнить».
 */
import { useVariantsStore, type Variant } from '../../variants-store.js';

export function VariantBarView({ variants, active, onAdd, onSwitch, onRemove, onCompare }: {
  variants: ReadonlyArray<Pick<Variant, 'id' | 'name'>>;
  active: string | null;
  onAdd: () => void;
  onSwitch: (id: string) => void;
  onRemove: (id: string) => void;
  onCompare: () => void;
}): JSX.Element {
  return (
    <div className="variant-bar" role="toolbar" aria-label="Варианты процесса">
      {variants.length === 0 && <span className="variant-bar__hint">Как есть</span>}
      {variants.map((v) => (
        <span key={v.id} className={`variant-chip${v.id === active ? ' variant-chip--active' : ''}${v.id === 'v0' ? ' variant-chip--base' : ''}`}>
          <button className="variant-chip__btn" aria-pressed={v.id === active} data-variant={v.id} onClick={() => onSwitch(v.id)}>{v.name}</button>
          {v.id !== 'v0' && <button className="variant-chip__x" title={`удалить «${v.name}»`} aria-label={`удалить «${v.name}»`} onClick={() => onRemove(v.id)}>×</button>}
        </span>
      ))}
      <button className="variant-bar__add" data-variant-add onClick={onAdd} title="копия текущей сети — правьте её, «Как есть» не меняется">＋ вариант</button>
      {variants.length >= 2 && (
        <button className="variant-bar__cmp" data-variant-compare onClick={onCompare} title="прогнать все варианты и сравнить риски честно (поправка на множественность)">⇔ Сравнить</button>
      )}
    </div>
  );
}

export function VariantBar({ onCompare }: { onCompare: () => void }): JSX.Element {
  const variants = useVariantsStore((s) => s.variants);
  const active = useVariantsStore((s) => s.active);
  const add = useVariantsStore((s) => s.add);
  const switchTo = useVariantsStore((s) => s.switchTo);
  const remove = useVariantsStore((s) => s.remove);
  return <VariantBarView variants={variants} active={active} onAdd={add} onSwitch={switchTo} onRemove={remove}
    onCompare={() => { useVariantsStore.getState().syncActive(); onCompare(); }} />;
}
