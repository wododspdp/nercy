/**
 * DESIGNER TOOLS: run controls (the top strip) and the "nodes and edges" tray (the bottom panel).
 * The earlier toolbar with trays for presets/JSON/variables/layer is removed — those
 * panels live in the bottom panel of `DesignerPanel`.
 */
import { useEffect, useRef } from 'react';
import { useSandboxStore } from '../../sandbox-store.js';
import { useDismissDetails } from '../use-dismiss.js';
import { NumInput, ResourcePoolEditor, RulesEditor, AutoPrecisionField } from '../SandboxPanel.js';
import { NodesPanel } from '../sandbox-tools.js';
import { MotivationEditor } from '../MotivationEditor.js';

/**
 * Run controls. TODO: this is a COPY of the `appbar__row` row from
 * `SandboxPanel.tsx`. It cannot be moved to a shared component without changing the locks in
 * `ui-layout.test.ts`: they read the sandbox source and require the run, undo,
 * reset and parameters button labels to stand as literals inside
 * its header. At parity — one component and the locks moved onto it.
 */
export function RunControls(): JSX.Element {
  const seed = useSandboxStore((s) => s.seed);
  const setSeed = useSandboxStore((s) => s.setSeed);
  const replications = useSandboxStore((s) => s.replications);
  const setReplications = useSandboxStore((s) => s.setReplications);
  const running = useSandboxStore((s) => s.running);
  const run = useSandboxStore((s) => s.run);
  const reset = useSandboxStore((s) => s.reset);
  const undo = useSandboxStore((s) => s.undo);
  const undoDepth = useSandboxStore((s) => s.undoStack.length);
  const redo = useSandboxStore((s) => s.redo);
  const redoDepth = useSandboxStore((s) => s.redoStack.length);
  // Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y — as in any editor; input fields keep their own undo
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const a = undoHotkey(e);
      // a modal window is open (decision, confirmation) — the network history is not touched
      if (a === null || isTextTarget(e.target) || document.querySelector('[aria-modal="true"], dialog[open]') !== null) return;
      e.preventDefault();
      if (a === 'undo') useSandboxStore.getState().undo(); else useSandboxStore.getState().redo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const issues = useSandboxStore((s) => s.issues);
  const hasErrors = issues.some((i) => i.severity === 'error');
  // Esc and a click outside close the parameters popup (it used to stay until pressed again)
  const popRef = useRef<HTMLDetailsElement>(null);
  useDismissDetails(popRef);
  return (
    <>
      <details className="pop" ref={popRef}>
        <summary className="pop__btn" title="сид и число репликаций прогона схемы">⚙ Параметры</summary>
        <div className="pop__body">
          <label className="pop__field">сид
            <NumInput int width={90} value={seed} onCommit={(v) => v !== undefined && setSeed(v)} />
          </label>
          <label className="pop__field">репликаций
            <NumInput int width={60} value={replications} onCommit={(v) => v !== undefined && setReplications(v)} />
          </label>
          <AutoPrecisionField />
        </div>
      </details>
      <button className="go" disabled={running || hasErrors} onClick={() => void run()}>▶ Прогон схемы</button>
      {/* the undo counter was noise — the depth went into the tooltip; redo is available */}
      <button className="icon" title={undoDepth === 0 ? 'отменять нечего' : `отменить последнюю правку сети (Ctrl+Z) · можно отменить ещё ${undoDepth}`} disabled={undoDepth === 0} onClick={() => undo()}>↶ Отменить</button>
      <button className="icon" title={redoDepth === 0 ? 'повторять нечего' : `вернуть отменённое (Ctrl+Shift+Z) · можно вернуть ${redoDepth}`} disabled={redoDepth === 0} onClick={() => redo()}>↷ Вернуть</button>
      <button className="icon" title="вернуть стартовую сеть" onClick={() => reset()}>↺ Сброс</button>
    </>
  );
}

/** The "nodes and edges" tray: the node list, people pools, rules. */
export function NetTray(): JSX.Element {
  return (
    <div className="designer-tray panel">
      <div className="designer-tray__cols">
        <NodesPanel />
        <ResourcePoolEditor />
        <MotivationEditor />
        <RulesEditor />
      </div>
    </div>
  );
}

/** Key → history action. By the physical key (`code`), so that it works in a non-Latin layout too. */
export function undoHotkey(e: { code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.code === 'KeyZ') return e.shiftKey ? 'redo' : 'undo';
  if (e.code === 'KeyY' && !e.shiftKey) return 'redo';
  return null;
}

/** focus is in an input field — Ctrl+Z belongs to the field (undo of typing), not to the network */
export function isTextTarget(t: EventTarget | null): boolean {
  const el = t as { tagName?: string; isContentEditable?: boolean } | null;
  if (el === null || typeof el !== 'object') return false;
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}
