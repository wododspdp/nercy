/**
 * РАЗБИВКА ПОТЕРЬ — леджер: строка, сумма справа, под ней сомножители.
 *
 * Ради этого экран и делался: «$1,1–2,2k/мес» без раскладки — цифра из рекламы,
 * её оспаривают первым вопросом. «100 заявок × 12–22% × 20–35% × $1,2k»
 * директор пересчитывает в голове и либо соглашается, либо поправляет
 * сомножитель — оба исхода полезны.
 *
 * Строки, поглощённые дедупликацией, не прячутся: человек отметил симптом и
 * обязан увидеть, что ответ учтён, но в сумму второй раз не пошёл.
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
  /** что уже уточнено человеком — чтобы показать выбранный вариант */
  refinements: Refinements;
  onRefine: (symptomId: string, value: Refinement | null) => void;
  /**
   * Открыт по пересланной ссылке: подписи множителей «на ваш поток», «предел
   * вашей прибыли» говорят о ЧУЖОЙ компании — показываются вариантами из
   * `COPY.received.factor` (аудит стыков: режим получателя не доходил до соседей).
   */
  received?: boolean;
}

/** Подпись множителя для экрана: у получателя — о «этой» компании, не о «вашей». */
export function factorLabel(label: string, received: boolean): string {
  if (!received) return label;
  return (COPY.received.factor as Readonly<Record<string, string>>)[label] ?? label;
}

/**
 * Варианты уточнения для канала строки. Человеку предлагаются не абстрактные
 * проценты, а формулировки, на которые у него есть ответ: «сколько заявок
 * теряется», «сколько часов в неделю», «сколько раз в год».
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
              🔴 НАЖИМАЕТСЯ ВСЯ СТРОКА, А НЕ ОДИН ЗАГОЛОВОК. Замер на живой
              странице: строка показывала курсор-палец и подсвечивалась по
              наведению на всей площади, а клик ловил 27,6% — только полоску
              «название + сумма» высотой 34 px. Клик в геометрический центр
              строки (куда человек и целится, увидев палец) не делал НИЧЕГО, и
              это читалось как «открывается после нескольких кликов».
              Поэтому сомножители и пометка о поглощении лежат ВНУТРИ кнопки:
              они не интерактивны сами по себе, вложенных кнопок здесь нет.
            */}
            <button
              type="button"
              className="lrow-head"
              aria-expanded={open}
              onClick={() => onToggle(line.symptomId)}
            >
              <span className="lrow-top">
                <span className="lrow-t">{line.title}</span>
                {/* «до $5» / «меньше $1», а не «$0–1» — см. `lineMoneyText` */}
                <span className="lrow-sum">{lineMoneyText(line.amount, currency)}</span>
                {/* признак раскрытия: без него строка ничем не сообщала, что за
                    ней есть разбор, и её просто не нажимали */}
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
                  УТОЧНЕНИЕ. Здесь типовой коэффициент заменяется на число
                  человека — и вилка вокруг него становится заметно уже.
                  Это и есть ответ на «безосновательную пугалку»: пока цифра
                  наша, спорить будут с нами; как только она его — с собой.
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
