/**
 * Экран 1: симптомы.
 *
 * Строки во всю ширину, а не сетка плиток: человек проходит их сверху вниз как
 * чек-лист, и длина строки задаёт ритм чтения. Плитки заставляли бы прыгать
 * глазами и на телефоне выглядели бы как список товаров.
 *
 * Ни одной видимой строки текста в этом файле — всё из `symptoms.ts` и `copy.ts`.
 */
import { analyticsEnabled } from '../config/analytics.js';
import { COPY } from '../config/copy.js';
import { SYMPTOMS } from '../config/symptoms.js';

export interface SymptomsScreenProps {
  selected: readonly string[];
  onToggle: (id: string) => void;
  onNext: () => void;
  /** короткий путь назад к уже посчитанному; `null` — расчёта ещё не было */
  onResume?: (() => void) | null;
}

export function SymptomsScreen({ selected, onToggle, onNext, onResume = null }: SymptomsScreenProps): JSX.Element {
  const chosen = new Set(selected);
  const canGo = chosen.size > 0;

  return (
    <>
      <h1 className="display">{COPY.symptoms.title}</h1>
      {/*
        ОБЕЩАНИЕ НАД СПИСКОМ, А НЕ ПОД НИМ. Замер ревью на телефоне 390×844:
        строка с обещанием результата рендерилась на y=1446px — под всеми
        четырнадцатью пунктами и под кнопкой. Человек в первом экране видел
        голый чек-лист и не понимал, что получит взамен своих трёх минут.
      */}
      <p className="lede">{COPY.symptoms.lede}</p>
      <p className="promise">{COPY.symptoms.promise}</p>
      {/* обещание честно по режиму: при включённых метриках «ничего не отправляется» было бы ложью */}
      <p className="note muted">{analyticsEnabled() ? COPY.symptoms.hintCounted : COPY.symptoms.hint}</p>

      <ul className="rows">
        {SYMPTOMS.map((s) => {
          const on = chosen.has(s.id);
          return (
            <li key={s.id}>
              <button type="button" className={`row${on ? ' on' : ''}`} aria-pressed={on} onClick={() => onToggle(s.id)}>
                {/* отметка меняет форму, а не только цвет: кольцо → залитая точка */}
                <span className="dot" aria-hidden="true" />
                <span>{s.title}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className="dock">
        <div className="dock-in stacked">
          <span className="counter">{canGo ? COPY.symptoms.counter(chosen.size) : COPY.symptoms.needOne}</span>
          {/* возврат появляется только после первого расчёта: до него ему некуда вести */}
          {onResume && canGo && (
            <button type="button" className="back" onClick={onResume}>
              {COPY.symptoms.backToResult}
            </button>
          )}
          <button type="button" className="go" disabled={!canGo} onClick={onNext}>
            {COPY.symptoms.next}
          </button>
        </div>
      </div>
    </>
  );
}
