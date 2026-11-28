/**
 * LOSS BREAKDOWN — a ledger: a row, its amount on the right, the factors below.
 *
 * This is what the screen exists for: "$1.1–2.2k/mo" without a breakdown is an
 * advertising number and is the first thing people challenge. "100 leads ×
 * 12–22% × 20–35% × $1.2k" is something a director recomputes in their head and
 * either accepts or corrects a factor — both outcomes are useful.
 *
 * Rows absorbed by deduplication are not hidden: the person ticked the symptom
 * and must see that the answer was counted but not added to the total twice.
 */
import { COPY } from '../config/copy.js';
import { REFINE_OPTIONS, type Currency } from '../config/estimates.js';
import type { LossLine, Refinement, Refinements } from '../logic/estimate.js';
import { lineMoneyText } from '../logic/verdict-money.js';

export interface BreakdownProps {
  lines: readonly LossLine[];
  currency: Currency;
  openId: string | null;
  onToggle: (symptomId: string) => void;
  /** what the person has already refined — to show the chosen option */
  refinements: Refinements;
  onRefine: (symptomId: string, value: Refinement | null) => void;
  /**
   * Opened via a forwarded link: factor labels such as "for your flow" or "the
   * ceiling of your profit" would describe SOMEONE ELSE's company, so the
   * `COPY.received.factor` variants are shown instead.
   */
  received?: boolean;
}

/** Factor label for the screen: for a recipient it speaks of "this" company, not "yours". */
export function factorLabel(label: string, received: boolean): string {
  if (!received) return label;
  return (COPY.received.factor as Readonly<Record<string, string>>)[label] ?? label;
}

/**
 * Refinement options for the row's channel. The person is offered not abstract
 * percentages but wordings they can actually answer: "how many leads are
 * lost", "how many hours a week", "how many times a year".
 */
function refineOptions(line: LossLine): Array<{ label: string; value: Refinement }> {
  if (line.channel === 'leak') {
    return REFINE_OPTIONS.leak.map((share) => ({ label: `${Math.round(share * 100)}%`, value: { share } }));
  }
  if (line.channel === 'time') {
    return REFINE_OPTIONS.time.map((hoursPerWeek) => ({ label: `${hoursPerWeek} ч/нед`, value: { hoursPerWeek } }));
  }
  return REFINE_OPTIONS.riskPerYear.map((timesPerYear) => ({
    label: timesPerYear === 12 ? 'каждый месяц' : `${timesPerYear} раз в год`,
    value: { timesPerYear },
  }));
}

function refineQuestion(line: LossLine): string {
  if (line.channel === 'leak') return 'Сколько заявок теряется на этом участке?';
  if (line.channel === 'time') return 'Сколько часов в неделю это занимает?';
  return 'Как часто это случается?';
}

function isChosen(current: Refinement | undefined, option: Refinement): boolean {
  if (!current) return false;
  return (
    current.share === option.share &&
    current.hoursPerWeek === option.hoursPerWeek &&
    current.timesPerYear === option.timesPerYear
  );
}

export function Breakdown({ lines, currency, openId, onToggle, refinements, onRefine, received = false }: BreakdownProps): JSX.Element {
  return (
    <div className="ledger">
      {lines.map((line) => {
        const open = openId === line.symptomId;
        return (
          <div
            key={line.symptomId}
            className={`lrow${line.absorbed ? ' absorbed' : ''}${line.refined ? ' refined' : ''}`}
          >
            {/*
              🔴 THE WHOLE ROW IS CLICKABLE, NOT JUST THE HEADING. Measured on the live
              page: the row showed a pointer cursor and a hover highlight over its
              full area, but only 27.6% of it caught the click — the 34 px "name +
              amount" strip. A click in the geometric centre of the row (where a
              person aims after seeing the pointer) did NOTHING, which read as
              "opens after several clicks".
              So the factors and the absorbed note live INSIDE the button: they are
              not interactive on their own, and there are no nested buttons here.
            */}
            <button
              type="button"
              className="lrow-head"
              aria-expanded={open}
              onClick={() => onToggle(line.symptomId)}
            >
              <span className="lrow-top">
                <span className="lrow-t">{line.title}</span>
                {/* "up to $5" / "less than $1", not "$0–1" — see `lineMoneyText` */}
                <span className="lrow-sum">{lineMoneyText(line.amount, currency)}</span>
                {/* expand indicator: without it the row gave no hint that a
                    breakdown sits behind it, and people simply did not click it */}
                <span className="lrow-cue" aria-hidden="true">
                  {open ? '−' : '+'}
                </span>
              </span>

              <span className="formula">
                {line.factors.map((f, i) => (
                  <span key={f.label}>
                    {i > 0 && <span className="f-op">×</span>}{' '}
                    <span className="f-val">{f.value}</span> {factorLabel(f.label, received)}
                  </span>
                ))}
              </span>

              {line.absorbed && <span className="formula muted lrow-absorbed">{COPY.result.absorbed}</span>}
            </button>

            {open && (
              <div className="why">
                <p style={{ margin: '0 0 var(--sp-3)' }}>{line.evidence}</p>

                {/*
                  REFINEMENT. Here the typical coefficient is replaced by the
                  person's own number — and the range around it becomes
                  noticeably narrower. While the number is ours, people argue
                  with us; once it is theirs, they argue with themselves.
                */}
                <p className="refine-q">{refineQuestion(line)}</p>
                <div className="refine">
                  {refineOptions(line).map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      className={`opt${isChosen(refinements[line.symptomId], opt.value) ? ' on' : ''}`}
                      onClick={() => onRefine(line.symptomId, opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                  {refinements[line.symptomId] && (
                    <button type="button" className="opt ghost" onClick={() => onRefine(line.symptomId, null)}>
                      {COPY.result.refineReset}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
