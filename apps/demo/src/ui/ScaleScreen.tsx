/**
 * Экран 2: масштаб. Три вопроса пресетами плюс валюта.
 *
 * Пресеты, а не поля ввода: ответы примерные по своей природе, и интерфейс
 * обязан говорить это формой, а не только подписью под вопросом.
 */
import { useEffect, useRef, useState } from 'react';
import { COPY } from '../config/copy.js';
import { CURRENCIES, type Currency } from '../config/estimates.js';
import { SCALE_QUESTIONS } from '../config/scale.js';
import { formatMoney } from '../logic/format.js';
// перевод чека живёт в одном месте с расчётом (`scale-answers.ts`): если экран
// показывает одно число, а оценка считает другое, весь смысл «выводимой цифры»
// исчезает — поэтому не копия, а импорт
import { checkInCurrency, type PresetChoice } from '../logic/scale-answers.js';

export type { PresetChoice };

export interface ScaleScreenProps {
  choice: PresetChoice;
  currency: Currency;
  /**
   * Показывать ли разрыв (`showsGap`: ответы расходятся и это не одиночка) —
   * подсказка, НЕ запрет: кнопка дальше открыта всегда.
   */
  gap: boolean;
  /** какой ОДИН вопрос стоит проверить (`gapCulprit`) — уже человеческими словами */
  culprit: string | null;
  /**
   * Где стоит подсказка о расхождении, и стоит ли вообще. `null` — пока
   * человек не ответил на все четыре вопроса: нельзя говорить «ответы
   * расходятся» про ответы, которых он не давал. `top` — после возврата с
   * результата кнопкой «поправить»: экран открывается сверху, и подсказка у
   * кнопок оказалась бы за краем. `bottom` — у кнопок, где взгляд после
   * последнего ответа.
   */
  notePlacement: 'top' | 'bottom' | null;
  onChoose: (question: keyof PresetChoice, presetId: string) => void;
  onCurrency: (code: string) => void;
  onBack: () => void;
  onNext: () => void;
}

/**
 * ЧТО СТОИТ НА МЕСТЕ ПОДСКАЗКИ. Чистая функция — замок проверяет её напрямую:
 * состояние «подсказка уже показывалась» живёт в хуке, а DOM для тестов в репо нет.
 *  - `gap` — ответы расходятся;
 *  - `fixed` — расходились в этом заходе на экран, а теперь сошлись: одна строка
 *    «Теперь сходится», чтобы было видно, что правка сработала;
 *  - `null` — сказать нечего.
 */
export function noteKind(gap: boolean, hadGap: boolean): 'gap' | 'fixed' | null {
  if (gap) return 'gap';
  return hadGap ? 'fixed' : null;
}

/**
 * Сколько прокрутить, чтобы низ подсказки встал над нижней панелью. 0 — уже
 * видна. Чистая функция: геометрию браузера замок подставляет сам.
 */
/**
 * ОТКЛИК У КНОПОК: дублировать ли «Теперь сходится» строкой над нижней панелью.
 *
 * 🔴 АУДИТ СТЫКОВ. После «Поправить ответы» подсказка стоит СВЕРХУ экрана, а
 * правят обычно чек или маржу — внизу. Подсказка честно менялась на «Теперь
 * сходится», но за верхним краем: человек нажимал пресет и не видел ничего
 * (замер аудита: 323/791). Подводка `revealOffset` работает только для
 * места «снизу». Поэтому при месте «сверху» отклик повторяется в нижней
 * панели — там, где палец и взгляд. При месте «снизу» подсказка и так у
 * кнопок: второй строки не нужно.
 */
export function dockEcho(kind: 'gap' | 'fixed' | null, notePlacement: 'top' | 'bottom' | null): boolean {
  return kind === 'fixed' && notePlacement === 'top';
}

export function revealOffset(noteBottom: number, viewportHeight: number, dockHeight: number, gap = 12): number {
  const limit = viewportHeight - dockHeight - gap;
  return noteBottom > limit ? noteBottom - limit : 0;
}

export function ScaleScreen({ choice, currency, gap, culprit, notePlacement, onChoose, onCurrency, onBack, onNext }: ScaleScreenProps): JSX.Element {
  /*
    Подсказка показывалась в этом заходе на экран? Производное состояние
    обновляется прямо в рендере (штатный приём React): эффект дал бы кадр,
    где строки нет, а потом она появляется, — то самое мигание.
  */
  const [hadGap, setHadGap] = useState(gap && notePlacement !== null);
  if (gap && notePlacement !== null && !hadGap) setHadGap(true);
  const kind = notePlacement === null ? null : noteKind(gap, hadGap);

  /*
    🔴 ПОДСКАЗКА ОБЯЗАНА БЫТЬ ВИДНА (UX-аудит 24.09). Снизу, после последнего
    клика, из неё было видно 54 px — остальное закрывала фиксированная нижняя
    панель. При появлении (и при смене на «Теперь сходится») низ подсказки
    подводится к верху панели; высота панели меряется, а не угадывается.

    🔴 СДВИГ МГНОВЕННЫЙ, НЕ `smooth`. Замер в браузере (390×844): плавная
    прокрутка на 41 px не доезжала и через 2,5 с — подсказка оставалась под
    панелью (видно 54 px, ровно дефект аудита); мгновенная ставит её целиком
    над панелью. Сдвиг — десятки пикселей, рывка под пальцем нет; движения,
    которое надо гасить при prefers-reduced-motion, тоже нет.
  */
  const noteRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    const el = noteRef.current;
    if (!el || typeof window === 'undefined' || kind === null || notePlacement !== 'bottom') return;
    const dock = document.querySelector<HTMLElement>('.opsdx .dock');
    const offset = revealOffset(el.getBoundingClientRect().bottom, window.innerHeight, dock?.offsetHeight ?? 0);
    if (offset <= 0) return;
    window.scrollBy({ top: offset, behavior: 'auto' });
  }, [kind, notePlacement]);

  /*
    Без aria-live намеренно: подсказка меняется на каждом клике, и диктор
    перечитывал бы её целиком. Она стоит в порядке чтения перед кнопкой —
    диктор до неё доходит сам.
  */
  const note =
    kind === 'gap' ? (
      <p className="gap-note" ref={noteRef}>
        {COPY.scale.gapNote(culprit)}
      </p>
    ) : kind === 'fixed' ? (
      <p className="gap-note gap-ok" ref={noteRef}>
        {COPY.scale.gapFixed}
      </p>
    ) : null;

  return (
    <>
      <h1 className="display">{COPY.scale.title}</h1>
      <p className="lede">{COPY.scale.hint}</p>
      {notePlacement === 'top' && note}

      <div className="field">
        <div className="field-q">{COPY.scale.currency}</div>
        <div className="seg">
          {CURRENCIES.map((c) => (
            <button
              key={c.code}
              type="button"
              className={`opt${c.code === currency.code ? ' on' : ''}`}
              aria-pressed={c.code === currency.code}
              onClick={() => onCurrency(c.code)}
            >
              {c.symbol} {c.code}
            </button>
          ))}
        </div>
      </div>

      {SCALE_QUESTIONS.map((q) => (
        <div className="field" key={q.id}>
          <div className="field-q">{q.title}</div>
          <div className="field-h">{q.hint}</div>
          <div className="seg">
            {q.presets.map((p) => {
              const on = choice[q.id] === p.id;
              const label = q.inBaseCurrency === true ? `≈${formatMoney(checkInCurrency(p.value, currency), currency)}` : p.label;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`opt${on ? ' on' : ''}`}
                  aria-pressed={on}
                  onClick={() => onChoose(q.id, p.id)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      ))}

      {notePlacement === 'bottom' && note}

      <div className="dock">
        {/* role="status": строка появляется один раз, на исправление, — диктор
            должен её прочесть, как видит её глаз */}
        {dockEcho(kind, notePlacement) && (
          <p className="dock-note" role="status">
            {COPY.scale.gapFixed}
          </p>
        )}
        <div className="dock-in">
          <button type="button" className="back" onClick={onBack}>
            {COPY.scale.back}
          </button>
          <button type="button" className="go" onClick={onNext}>
            {COPY.scale.next}
          </button>
        </div>
      </div>
    </>
  );
}
