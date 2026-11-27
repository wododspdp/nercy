/**
 * ТОЧКА ВСТРАИВАНИЯ. Демо живёт двумя способами, и оба заложены сразу:
 *
 *  1. отдельная страница — `main.tsx` + `vite build` (см. docs/deploy.md);
 *  2. роут внутри другого приложения — импорт `<Diagnostic />` или вызов
 *     `mountDiagnostic(el)` из не-React кода.
 *
 * Стили тянутся самим компонентом (`Diagnostic.tsx` импортирует css) и живут
 * под классом `.opsdx`, поэтому вставка в чужой лендинг не красит его вёрстку.
 */
export { Diagnostic } from './Diagnostic.js';

import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Diagnostic } from './Diagnostic.js';

/**
 * Монтирует демо в произвольный элемент. Возвращает функцию размонтирования —
 * без неё вставка в SPA-роутер оставляет висящий корень React.
 */
export function mountDiagnostic(el: HTMLElement): () => void {
  const root: Root = createRoot(el);
  root.render(createElement(Diagnostic));
  return () => root.unmount();
}
