/**
 * ИНСТРУМЕНТЫ ПРОЕКТИРОВЩИКА: органы прогона (полоса сверху) и лоток «Узлы и связи» (нижняя панель).
 * Блок 2 (В2): прежняя полоса инструментов с лотками пресетов/JSON/переменных/слоя удалена — эти
 * панели живут в нижней панели `DesignerPanel`.
 */
import { useEffect, useRef } from 'react';
import { useSandboxStore } from '../../sandbox-store.js';
import { useDismissDetails } from '../use-dismiss.js';
import { NumInput, ResourcePoolEditor, RulesEditor, AutoPrecisionField } from '../SandboxPanel.js';
import { NodesPanel } from '../sandbox-tools.js';
import { MotivationEditor } from '../MotivationEditor.js';

/**
 * Органы прогона. TODO(слияние, Ф-П7): это КОПИЯ ряда `appbar__row` из
 * `SandboxPanel.tsx`. Вынести его в общий компонент нельзя без правки замков
 * `ui-layout.test.ts`: они читают исходник Конструктора и требуют, чтобы
 * «▶ Прогон схемы», «↶ (», «↺ Сброс», «⚙ Параметры» стояли литералами внутри
 * его шапки. При паритете — один компонент и перенос замков на него.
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
  // UX-аудит 07.11: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y — как в любом редакторе; в полях ввода — их собственная отмена
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const a = undoHotkey(e);
      // ревью-2 07.11: открыто модальное окно (решение, подтверждение) — история сети не трогается
      if (a === null || isTextTarget(e.target) || document.querySelector('[aria-modal="true"], dialog[open]') !== null) return;
      e.preventDefault();
      if (a === 'undo') useSandboxStore.getState().undo(); else useSandboxStore.getState().redo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const issues = useSandboxStore((s) => s.issues);
  const hasErrors = issues.some((i) => i.severity === 'error');
  // UX-аудит 06.11: Esc и клик мимо закрывают «Параметры» (раньше висели, пока не нажмёшь снова)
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
      {/* UX-аудит 07.11: счётчик «↶ (N)» был шумом — глубина ушла в подсказку; есть повтор отменённого */}
      <button className="icon" title={undoDepth === 0 ? 'отменять нечего' : `отменить последнюю правку сети (Ctrl+Z) · можно отменить ещё ${undoDepth}`} disabled={undoDepth === 0} onClick={() => undo()}>↶ Отменить</button>
      <button className="icon" title={redoDepth === 0 ? 'повторять нечего' : `вернуть отменённое (Ctrl+Shift+Z) · можно вернуть ${redoDepth}`} disabled={redoDepth === 0} onClick={() => redo()}>↷ Вернуть</button>
      <button className="icon" title="вернуть стартовую сеть" onClick={() => reset()}>↺ Сброс</button>
    </>
  );
}

/** Лоток «Узлы и связи»: список узлов, пулы людей, правила. */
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

/** UX-аудит 07.11: клавиша → действие истории. По физической клавише (`code`), чтобы работало и в русской раскладке. */
export function undoHotkey(e: { code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): 'undo' | 'redo' | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.code === 'KeyZ') return e.shiftKey ? 'redo' : 'undo';
  if (e.code === 'KeyY' && !e.shiftKey) return 'redo';
  return null;
}

/** фокус в поле ввода — Ctrl+Z принадлежит полю (отмена набранного), не сети */
export function isTextTarget(t: EventTarget | null): boolean {
  const el = t as { tagName?: string; isContentEditable?: boolean } | null;
  if (el === null || typeof el !== 'object') return false;
  const tag = (el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}
