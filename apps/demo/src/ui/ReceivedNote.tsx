/**
 * ПЛАШКА ПОЛУЧАТЕЛЯ: «это расчёт, который вам переслали».
 *
 * Стоит над приговором, только когда результат открыт по ссылке и человек ещё
 * ничего не поправил сам (решает `Diagnostic`). Называет ответы отправителя
 * той же строкой, что печатная шапка (`answersText`): подписи пресетов с
 * экрана вопросов — штат, заявки, чек, маржа, — чтобы получатель сразу видел,
 * ЧЬИ это цифры и чем они отличаются от его.
 *
 * 🔴 СВОЙ КЛАСС, НЕ `.gap` (аудит стыков). Плашка носила класс блока
 * расхождения и выглядела как он — серая подложка «вопроса к ответам»; кнопка
 * «Пройти самому» унаследовала `.restart` и стояла по центру отдельной строкой.
 * Теперь `.received`: тонкая акцентная линия без подложки, кнопка — ссылкой в
 * строке текста.
 *
 * 🔴 НА БУМАГЕ — ТОЛЬКО ФАКТ. Хвост «Пройти со своими цифрами — три минуты» и
 * кнопка — `no-print`: на листе нажимать нечего, а приглашение без кнопки
 * повисает в воздухе.
 *
 * Без хуков намеренно (образец — `GapFinding`, `ShareResultView`): DOM в репо
 * нет, замок вызывает компонент как функцию и проверяет, что на кнопке висит
 * именно `onStartOwn`.
 */
import { COPY } from '../config/copy.js';
import type { ScaleAnswers } from '../logic/estimate.js';
import { answersText } from '../logic/scale-answers.js';

export interface ReceivedNoteProps {
  /** тот же масштаб, с которым считается приговор: ответы отправителя, чек уже в валюте ссылки */
  scale: ScaleAnswers;
  /** «Пройти самому»: к первому экрану, адрес чистый */
  onStartOwn: () => void;
}

export function receivedText(scale: ScaleAnswers): string {
  return COPY.received.note(answersText(scale));
}

export function ReceivedNote({ scale, onStartOwn }: ReceivedNoteProps): JSX.Element {
  return (
    <section className="received" aria-label={COPY.received.label}>
      <p>
        {receivedText(scale)} <span className="no-print">{COPY.received.tail}</span>{' '}
        <button type="button" className="received-go no-print" onClick={onStartOwn}>
          {COPY.received.button}
        </button>
      </p>
    </section>
  );
}
