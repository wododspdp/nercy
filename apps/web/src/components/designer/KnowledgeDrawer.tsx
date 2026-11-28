/**
 * Knowledge — the reference as is and entries into tasks.
 *
 * The reference is the same `GlossaryPanel`, not a copy: the content lives in `@ops/tasks`.
 * Tasks open in their own sections for now; "a task on the designer graph"
 * (through `taskToSandboxNet`) is not implemented yet.
 */
import { useStore, type View } from '../../store.js';
import { SCREEN_META } from '../../screens-meta.js';
import { GlossaryPanel } from '../GlossaryPanel.js';

/** Sections with tasks — where the links from the knowledge panel lead. */
// sandbox tasks (T1/T2, the journal) were almost unreachable after the menu clean-up — the entry is here
export const TASK_VIEWS: readonly View[] = ['today', 'pool', 'capstone', 'gates', 'm3', 'f', 'm5', 'sandbox'];

export function TaskLinks({ onGo }: { onGo: (v: View) => void }): JSX.Element {
  return (
    <div className="knowledge__tasks">
      <span className="muted">Задачи:</span>
      {TASK_VIEWS.map((v) => (
        <button key={v} onClick={() => onGo(v)}>{SCREEN_META[v].title}</button>
      ))}
    </div>
  );
}

export function KnowledgeContent(): JSX.Element {
  const setView = useStore((s) => s.setView);
  return (
    <>
      <TaskLinks onGo={setView} />
      <GlossaryPanel />
    </>
  );
}

/** The learning navigation section — the reference and entries into tasks (removed from the designer). */
export function LearnPanel(): JSX.Element {
  return (
    <div className="learn panel" style={{ height: '100%', overflow: 'auto' }}>
      <h2 style={{ margin: 'var(--sp-2) var(--sp-3)' }}>📚 Обучение</h2>
      <KnowledgeContent />
    </div>
  );
}
