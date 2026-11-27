/**
 * "Back" from a reference card used to return to the designer with the tab, the bottom
 * panel and the selected edge reset — the section unmounts on leaving (App renders only the current screen), and that
 * state lived in useState. Here is a screen snapshot: written on every change, read ONLY on
 * a return by "back" (an ordinary entry is clean).
 */
export interface DesignerUi<Tab extends string, Layer extends string, Bottom extends string> {
  tab: Tab;
  extra: Layer[];
  bottom: Bottom | null;
  side: 'layers' | 'inspector' | null;
  selEdge: string | null;
}

let memo: DesignerUi<string, string, string> | null = null;

export function saveDesignerUi<T extends string, L extends string, B extends string>(ui: DesignerUi<T, L, B>): void {
  memo = { ...ui, extra: [...ui.extra] };
}

/** Snapshot for entry: only on a return by "back", otherwise null (entry with defaults). */
export function designerUiOnEnter<T extends string, L extends string, B extends string>(back: boolean): DesignerUi<T, L, B> | null {
  return back && memo !== null ? (memo as DesignerUi<T, L, B>) : null;
}

/** for tests */
export function resetDesignerUiMemo(): void { memo = null; }
