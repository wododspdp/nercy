import { useEffect, type RefObject } from 'react';

/**
 * Closes a `<details>` popup on Esc, a click outside and focus leaving. Moved out of `NavMenu` (the run
 * parameters popup did not close on Esc). Why `pointerdown` with capture: the React Flow canvas (d3-zoom) cancels
 * `mousedown` through stopImmediatePropagation, and a `mousedown` listener did not see a click on the canvas.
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
      // Esc closes ONLY this popup — the bottom panel (Drawer listens on window) stays open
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
