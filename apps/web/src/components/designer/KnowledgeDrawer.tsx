/**
 * «Знания» — справочник как есть и входы в задачи.
 *
 * Справочник — тот же `GlossaryPanel`, без копии: контент живёт в `@ops/tasks`.
 * Задачи пока открываются в своих разделах; «задача на графе Проектировщика»
 * (через `taskToSandboxNet`) — фаза Ф-П6 плана `docs/plans/designer-layers.md`.
 */
import { useStore, type View } from '../../store.js';
import { SCREEN_META } from '../../screens-meta.js';
import { GlossaryPanel } from '../GlossaryPanel.js';

/** Разделы с задачами — куда ведут ссылки из «Знаний». */
// ревью 07.11: задачи Конструктора (T1/T2, журнал) после чистки меню были почти недостижимы — вход здесь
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

/** Блок 2: раздел навигации «Обучение» — справочник и входы в задачи (из Проектировщика убрано). */
export function LearnPanel(): JSX.Element {
  return (
    <div className="learn panel" style={{ height: '100%', overflow: 'auto' }}>
      <h2 style={{ margin: 'var(--sp-2) var(--sp-3)' }}>📚 Обучение</h2>
      <KnowledgeContent />
    </div>
  );
}
