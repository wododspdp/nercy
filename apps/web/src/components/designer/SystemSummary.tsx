/**
 * The system summary — first the main thing in business words (where the jam is, where the wait is longest, how long
 * a request takes, how many leave and are lost), and the technical run line — under "details (for checking)".
 * The numbers come from the run; the wording — from `logic/system-headline.ts`.
 */
import type { JSX, ReactNode } from 'react';
import { useSandboxStore } from '../../sandbox-store.js';
import type { HeadlineLine } from '../../logic/system-headline.js';
import { runHeadline } from '../../logic/run-headline.js';
import { useLayerInput } from './layers-ui.js';

export function SystemSummaryView({ lines, unitKnown, detail }: { lines: HeadlineLine[] | null; unitKnown: boolean; detail: ReactNode }): JSX.Element {
  if (lines === null) {
    return <div className="ssum ssum--empty muted">Нажмите <b>▶ Прогон схемы</b> — здесь появятся затор, ожидание и время прохода.</div>;
  }
  return (
    <div className="ssum" data-sec="system-summary">
      <dl className="ssum__list">
        {lines.map((l) => (
          <div key={l.key} className="ssum__row" data-key={l.key} data-zone={l.zone ?? 'none'}>
            <dt>{l.label}</dt>
            <dd><b>{l.value}</b>{l.note !== undefined && <span className="ssum__note">{l.note}</span>}</dd>
          </div>
        ))}
      </dl>
      {!unitKnown && <div className="ssum__unit muted hint">Время — в тех же единицах, в которых заданы времена шагов. Единица (час, минута) задаётся в «Цели и цены».</div>}
      <details className="ssum__detail">
        <summary>Подробно (для проверки)</summary>
        {detail}
      </details>
    </div>
  );
}

export function SystemSummary({ detail }: { detail: ReactNode }): JSX.Element {
  const result = useSandboxStore((s) => s.result);
  const net = useSandboxStore((s) => s.net);
  const input = useLayerInput();
  if (result === null) return <SystemSummaryView lines={null} unitKnown={false} detail={detail} />;
  const h = runHeadline(result, net, input.bottleneckId);
  return <SystemSummaryView lines={h.lines} unitKnown={h.unitKnown} detail={detail} />;
}
