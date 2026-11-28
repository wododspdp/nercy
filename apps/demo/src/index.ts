/**
 * EMBEDDING ENTRY POINT. The demo lives in two ways, both supported from the start:
 *
 *  1. a standalone page — `main.tsx` + `vite build`;
 *  2. a route inside another application — import `<Diagnostic />` or call
 *     `mountDiagnostic(el)` from non-React code.
 *
 * Styles are pulled in by the component itself (`Diagnostic.tsx` imports the
 * css) and live under the `.opsdx` class, so embedding into a foreign landing
 * page does not affect its layout.
 */
export { Diagnostic } from './Diagnostic.js';

import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Diagnostic } from './Diagnostic.js';

/**
 * Mounts the demo into an arbitrary element. Returns an unmount function —
 * without it, embedding into an SPA router leaves a dangling React root.
 */
export function mountDiagnostic(el: HTMLElement): () => void {
  const root: Root = createRoot(el);
  root.render(createElement(Diagnostic));
  return () => root.unmount();
}
