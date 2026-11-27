/**
 * Выдвижная панель Проектировщика: «Знания», «Импорт».
 *
 * Накрывает холст справа и закрывается кнопкой или Esc. Содержимое
 * монтируется только открытым — тяжёлые панели (импорт лога, справочник на
 * 540 карточек) не считаются, пока их не просили.
 */
import { useEffect, useRef, type ReactNode } from 'react';

export function Drawer({ open, title, onClose, children, side = 'right' }: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** блок 2: длинное (узлы, версии, показатели) — нижняя панель, правая колонка не растягивается */
  side?: 'right' | 'bottom';
}): JSX.Element | null {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // блок 2 (ревью M2): фокус — в панель при открытии и обратно туда, откуда открыли, при закрытии
    const back = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    closeRef.current?.focus();
    const onKey = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); back?.focus?.(); };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <aside className={`drawer${side === 'bottom' ? ' drawer--bottom' : ''}`} role="dialog" aria-modal="false" aria-label={title}>
      <div className="drawer__head">
        <b>{title}</b>
        <button ref={closeRef} className="icon" title="закрыть (Esc)" onClick={onClose}>✕</button>
      </div>
      <div className="drawer__body">{children}</div>
    </aside>
  );
}
