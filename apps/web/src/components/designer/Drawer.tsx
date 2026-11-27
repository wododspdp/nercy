/**
 * The designer's pull-out panel (knowledge, import).
 *
 * It covers the canvas on the right and closes by a button or Esc. The content
 * is mounted only when open — heavy panels (log import, a reference of 540
 * cards) are not computed until asked for.
 */
import { useEffect, useRef, type ReactNode } from 'react';

export function Drawer({ open, title, onClose, children, side = 'right' }: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** long content (nodes, versions, indicators) — the bottom panel, the right column does not stretch */
  side?: 'right' | 'bottom';
}): JSX.Element | null {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // focus goes into the panel on opening and back to where it was opened from on closing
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
