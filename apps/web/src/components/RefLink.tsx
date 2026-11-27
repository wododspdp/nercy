/**
 * A link from the diagram window to a reference card. With text — the text itself is clickable
 * (e.g. an off-shift share → the "wait cause" card); without text — a 📖 icon next to the field label.
 */
import type { JSX, ReactNode } from 'react';
import { useStore } from '../store.js';
import { refTitle } from '../logic/ref-links.js';

export function RefLinkView({ id, children, onOpen }: { id: string; children?: ReactNode; onOpen: (id: string) => void }): JSX.Element {
  const title = `в Справочник: «${refTitle(id)}»`;
  return (
    <button type="button" className={`reflink nodrag${children === undefined ? ' reflink--icon' : ''}`} data-ref={id}
      title={title} aria-label={children === undefined ? title : undefined}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onOpen(id); }}>
      {children ?? '📖'}
    </button>
  );
}

export function RefLink({ id, children }: { id: string; children?: ReactNode }): JSX.Element {
  const openRef = useStore((s) => s.openRef);
  return <RefLinkView id={id} onOpen={openRef}>{children}</RefLinkView>;
}
