/**
 * A panel with optional collapsing.
 *
 * The designer's right column was eight panels back to back, all of equal weight:
 * inspector, recording, charts, summary, economics, artefact, export, download.
 * A long scroll without hierarchy means the important and the secondary stand
 * side by side and weigh the same — there is no hierarchy at all.
 *
 * Only the secondary collapses. The inspector, the run summary and the decision
 * artefact always stay open: hiding a conclusion behind a click is exactly what
 * the rule "a warning you have to scroll to is not a warning" forbids.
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
   * Tells the owner about collapsing. Needed by panels with a running process:
   * `Panel` unmounts only the children, while a timer living in the parent keeps
   * ticking — a collapsed run recording kept recolouring nodes on the canvas and
   * there was nothing to stop it with.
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
