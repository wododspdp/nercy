import { useEffect, type RefObject } from 'react';

/**
 * Закрытие `<details>`-всплывашки по Esc, клику мимо и уходу фокуса. Вынесено из `NavMenu` (UX-аудит 06.11:
 * «Параметры» прогона не закрывались по Esc). Почему `pointerdown` с перехватом: холст React Flow (d3-zoom) гасит
 * `mousedown` через stopImmediatePropagation, и слушатель `mousedown` клика по холсту не видел (ревью И1, CDP).
 */
export function useDismissDetails(ref: RefObject<HTMLDetailsElement>): void {
  useEffect(() => {
    const outside = (t: EventTarget | null): boolean => {
      const d = ref.current;
      return d !== null && d.open && !(t instanceof Node && d.contains(t));
    };
    const onPointer = (e: PointerEvent): void => { if (outside(e.target)) ref.current!.open = false; };
    const onKey = (e: KeyboardEvent): void => {
      const d = ref.current;
      // ревью UX (С7): Esc закрывает ТОЛЬКО эту всплывашку — нижняя панель (Drawer слушает window) остаётся открытой
      if (e.key === 'Escape' && d !== null && d.open) { d.open = false; d.querySelector('summary')?.focus(); e.stopPropagation(); }
    };
    const onFocus = (e: FocusEvent): void => { if (outside(e.target)) ref.current!.open = false; };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus, true);
    };
  }, [ref]);
}
