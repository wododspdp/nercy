/**
 * С4 (06.11): ссылка из окна «Схема» в карточку Справочника. С текстом — сам текст кликабелен
 * («нет в смене 62%» → «Причина ожидания»); без текста — значок 📖 рядом с подписью поля.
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
