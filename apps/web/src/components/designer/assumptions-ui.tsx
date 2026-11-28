/**
 * The assumptions list in the summary — what the model rests on but nobody named or measured. By kind
 * (placeholders, conditional, no mark, tool rules), each kind collapsed with a counter; a click on a step goes to the step.
 * Empty — and that is said ("no assumptions"): a missing list must not silently read as "everything is checked".
 */
import { useSandboxStore } from '../../sandbox-store.js';
import { assumptionsOf, assumptionCounts, ASSUMPTION_KIND_LABEL, type Assumption, type AssumptionKind } from '../../logic/assumptions.js';
import { SANDBOX_SRC } from '../../logic/sandbox.js';

const ORDER: AssumptionKind[] = ['gap', 'assumed', 'draft', 'unmarked', 'default'];
const SHORT: Record<AssumptionKind, string> = { gap: 'не задано', assumed: 'условно', draft: 'черновик', unmarked: 'без метки', default: 'правила инструмента' };

export function AssumptionsView({ list, onPick }: { list: Assumption[]; onPick: (about: string) => void }): JSX.Element {
  const counts = assumptionCounts(list);
  const total = list.length;
  return (
    <details className="panel dsec" data-sec="assumptions" open={total > 0}>
      <summary>
        <b>Список допущений</b>{' '}
        <span className="muted">{total === 0 ? 'допущений нет — каждое число подтверждено или решено, правила инструмента заменены данными' : ORDER.filter((k) => counts[k] > 0).map((k) => `${SHORT[k]} ${counts[k]}`).join(' · ')}</span>
      </summary>
      {ORDER.filter((k) => counts[k] > 0).map((k) => (
        <details key={k} className="assumptions__group" data-kind={k}>
          <summary>{ASSUMPTION_KIND_LABEL[k]} — {counts[k]}</summary>
          <ul className="claims__list">
            {list.filter((a) => a.kind === k).map((a, i) => (
              <li key={i}>
                {a.about === '*'
                  ? a.text
                  : <button type="button" className="linklike" onClick={() => onPick(a.about)}>{a.text}</button>}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {total > 0 && (
        <div className="note muted hint">
          Вывод модели держится на этих числах. Назови источник («Ввести число», «Утверждения») или задай вилку — и «Что сильнее всего влияет» покажет, насколько вывод от них зависит.
        </div>
      )}
    </details>
  );
}

export function Assumptions(): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const economics = useSandboxStore((s) => s.economics);
  const select = useSandboxStore((s) => s.select);
  return <AssumptionsView list={assumptionsOf(net, economics)} onPick={(about) => select(about === 'source' ? SANDBOX_SRC : about)} />;
}
