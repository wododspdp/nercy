/**
 * ПЛАТНАЯ СТУПЕНЬ И PDF-КАРТА — решение владельца от 2026-09-24: «бесплатный
 * разбор + под ним полная карта за X; PDF с картой собирается прямо в браузере».
 *
 * Оба компонента БЕЗ ХУКОВ намеренно — как `GapFinding` в `ResultScreen.tsx`:
 * DOM в тестах репо нет, и замок вызывает компонент как функцию, чтобы
 * проверить не только разметку, но и то, КУДА ведёт ссылка и ЧТО зовёт кнопка.
 *
 * 🔴 PDF БЕЗ СЕРВЕРА И БЕЗ БИБЛИОТЕК. Страница обещает «ничего не отправляется
 * и не сохраняется», бэкенда у демо нет, а зависимостей — только react. Поэтому
 * PDF собирает окно печати браузера (`window.print()` + `print.css`):
 * ноль сетевых запросов, ноль новых пакетов, и в файл попадает ровно то, что
 * человек видит на экране — включая его собственные уточнённые коэффициенты.
 */
import { COPY } from '../config/copy.js';
import { OFFER, type OfferConfig } from '../config/offer.js';
import { track } from '../logic/track.js';

/** Что рисовать в строке платной ступени. `null` — не рисовать ничего. */
export interface Offer {
  text: string;
  href: string | null;
}

/**
 * РЕШЕНИЕ «РИСОВАТЬ ЛИ СТРОКУ» — ФУНКЦИЕЙ, А НЕ УСЛОВИЕМ В РАЗМЕТКЕ.
 *
 * `config` — точка подмены для тестов, как `rawHandle` у `buildContactHref`:
 * боевой конфиг пуст, и без параметра замок на ветку «цена задана» было бы
 * нечем проверить, не мутируя боевой файл.
 *
 * Пустая цена → `null`: предложение без цены хуже его отсутствия. Адрес
 * необязателен (путь к разговору уже стоит выше, в кнопке разбора), но битый
 * или не-http(s) адрес ссылкой НЕ рисуется: `javascript:` в `href` на
 * публичной странице — дыра, а строка без схемы — ссылка в никуда.
 */
export function buildOffer(config: OfferConfig = OFFER): Offer | null {
  const price = config.price.trim();
  if (price === '') return null;

  let href: string | null = null;
  const raw = config.url.trim();
  if (raw !== '') {
    try {
      const url = new URL(raw);
      if (url.protocol === 'https:' || url.protocol === 'http:') href = url.toString();
    } catch {
      href = null;
    }
  }
  return { text: COPY.offer.line(price), href };
}

export interface OfferLineProps {
  /** точка подмены для тестов; на экране — боевой `OFFER` */
  config?: OfferConfig;
}

/**
 * Одна строка под бесплатным предложением. Не кнопка и не второй красный блок:
 * красный на странице один — кнопка разбора (см. `COPY.offer.line`).
 */
export function OfferLine({ config = OFFER }: OfferLineProps): JSX.Element | null {
  const offer = buildOffer(config);
  if (offer === null) return null;
  return (
    <p className="offer">
      {offer.text}
      {offer.href !== null && (
        <>
          {' '}
          <a href={offer.href} target="_blank" rel="noopener noreferrer" onClick={() => track('offer')}>
            {COPY.offer.link}
          </a>
        </>
      )}
    </p>
  );
}

export interface PdfButtonProps {
  /** точка подмены для тестов; по умолчанию — окно печати браузера */
  onPrint?: () => void;
}

/** Окно печати. Без `window` (рендер на сервере, тесты) — молча ничего. */
export function printPage(): void {
  // событие воронки без свойств: только факт «открыл печать» (см. `logic/track.ts`)
  track('pdf');
  if (typeof window !== 'undefined' && typeof window.print === 'function') window.print();
}

/**
 * Кнопка PDF с подсказкой. На печати скрыта целиком (`print.css`, класс
 * `no-print` у ряда действий в `ResultScreen`). Стоит в одном ряду с
 * «Переслать» — две вторичные кнопки хвоста экрана.
 */
export function PdfButton({ onPrint = printPage }: PdfButtonProps): JSX.Element {
  return (
    <div className="pdf no-print">
      <button type="button" className="pdf-go" onClick={() => onPrint()}>
        {COPY.pdf.button}
      </button>
      <p className="note muted">{COPY.pdf.hint}</p>
    </div>
  );
}

/**
 * ПЕЧАТНАЯ ПОДПИСЬ — видна только на бумаге (`print-only`): в PDF,
 * пересланном партнёру, должно быть видно, откуда цифры. Живёт отдельно от
 * кнопки: кнопка уходит с печати целым рядом, подпись — наоборот, появляется.
 */
export function PrintSource(): JSX.Element {
  return <p className="print-only print-source">{COPY.pdf.source(COPY.og.siteUrl)}</p>;
}
