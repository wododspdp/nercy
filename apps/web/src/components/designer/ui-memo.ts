/**
 * С4, ревью: «← назад» из карточки Справочника возвращал в Проектировщик со сброшенной вкладкой, нижней
 * панелью и выбранной связью — раздел размонтируется при уходе (App рендерит только текущий экран), а это
 * состояние жило в useState. Здесь — снимок экрана: пишется на каждое изменение, читается ТОЛЬКО при
 * возврате по «назад» (обычный вход — чистый, ревью M3).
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

/** Снимок для входа: только при возврате по «назад», иначе null (вход с умолчаний). */
export function designerUiOnEnter<T extends string, L extends string, B extends string>(back: boolean): DesignerUi<T, L, B> | null {
  return back && memo !== null ? (memo as DesignerUi<T, L, B>) : null;
}

/** для тестов */
export function resetDesignerUiMemo(): void { memo = null; }
