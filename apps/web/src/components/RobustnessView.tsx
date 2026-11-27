/**
 * The "what the conclusion rests on / what to measure next" block — ONE for the sensitivity tab and the decision
 * card: prints the `robustnessLines` rows (the same as in the report and in `ops report` / `ops compare`) verbatim,
 * one item per line. `basis` — which input it was computed on (the tab's tornado, input spread, scenarios of
 * measurement intervals): "what to measure" wordings from different places are read with their own input, not as a contradiction.
 */
import { robustnessLines, type Robustness } from '../logic/robustness.js';

export function RobustnessBlock({ robust, basis, testid = 'sens' }: { robust: Robustness; basis: string; testid?: string }): JSX.Element {
  const l = robustnessLines(robust);
  return (
    <div data-testid={`${testid}-robustness`} data-holds={robust.holds ? 'yes' : 'no'} style={{ marginTop: 10 }}>
      <div className={`note${robust.holds ? '' : ' t-warn'}`} style={{ fontWeight: 600 }}>На чём держится вывод</div>
      <ul className="note" style={{ margin: '2px 0 0', paddingLeft: 18 }} data-testid={`${testid}-robust-holds`}>
        {l.holds.map((x, k) => <li key={k}>{x}</li>)}
      </ul>
      <div className="note" style={{ fontWeight: 600, marginTop: 6 }}>Что измерить дальше</div>
      {l.measure.length === 0
        ? <div className="note muted" data-testid={`${testid}-robust-measure`}>измерять первым нечего</div>
        : (
          <ul className="note" style={{ margin: '2px 0 0', paddingLeft: 18 }} data-testid={`${testid}-robust-measure`}>
            {l.measure.map((x, k) => <li key={k} style={{ listStyle: 'none', marginLeft: -18 }}>{x}</li>)}
          </ul>
        )}
      <div className="note muted" style={{ marginTop: 2 }} data-testid={`${testid}-robust-basis`}>{basis}</div>
    </div>
  );
}
