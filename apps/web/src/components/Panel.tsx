/**
 * Ф42 — панель с необязательным сворачиванием.
 *
 * Правая колонка Конструктора была восемью панелями встык, все одного веса:
 * инспектор, запись, графики, итоги, экономика, артефакт, выгрузка, экспорт.
 * Длинный скролл без иерархии означает, что важное и второстепенное стоят
 * рядом и весят одинаково — то есть иерархии нет вовсе.
 *
 * Сворачивается только второстепенное. Инспектор, итоги прогона и артефакт
 * решения остаются раскрытыми всегда: спрятать вывод за клик — это ровно то,
 * что запрещает правило «предупреждение, до которого надо доскроллить,
 * не предупреждение».
 */
import { useState, type ReactNode } from 'react';

export function Panel({
  title, children, collapsible = false, defaultOpen = true, right, onToggle,
}: {
  title: ReactNode;
  children: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  right?: ReactNode;
  /**
   * Сообщает владельцу о сворачивании. Нужно тем панелям, у которых есть
   * работающий процесс: `Panel` размонтирует только детей, а таймер, живущий в
   * родителе, продолжает крутиться — свёрнутая «Запись прогона» перекрашивала
   * узлы на холсте, и остановить её было нечем (ревью Ф42, LOW-5).
   */
  onToggle?: (open: boolean) => void;
}): JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  const shown = collapsible ? open : true;
  return (
    <div className="panel">
      <div className="row" style={{ justifyContent: 'space-between', margin: 0, marginBottom: shown ? 8 : 0 }}>
        {collapsible ? (
          <button
            className="navtab"
            aria-expanded={open}
            style={{ padding: '0 4px', margin: '-4px 0', fontWeight: 650, color: 'var(--ink-2)' }}
            onClick={() => setOpen((v) => { onToggle?.(!v); return !v; })}
          >
            {open ? '▾' : '▸'} {title}
          </button>
        ) : (
          <h3 className="sec-title" style={{ margin: 0 }}>{title}</h3>
        )}
        {right}
      </div>
      {shown && children}
    </div>
  );
}
