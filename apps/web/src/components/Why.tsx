/**
 * «ⓘ зачем это» — пояснение, свёрнутое по умолчанию.
 *
 * ЗАЧЕМ. Замер живого экрана (2026-08-06): правая колонка Конструктора — 23
 * панели, **8116 px при окне 914**, то есть почти девять экранов прокрутки, и
 * 6465 символов поясняющей прозы. Проза нужна — тренажёр учит, а не только
 * считает, — но она не должна стоять между человеком и числом.
 *
 * 🔴 ГРАНИЦА, КОТОРУЮ НЕЛЬЗЯ ПЕРЕЙТИ. Сворачивать можно ТОЛЬКО объяснения:
 * «почему так считается», «откуда взялась формула», «чем это грозит вообще».
 * Числа, вердикты и предупреждения остаются на виду всегда — правило `Panel.tsx`
 * действует и здесь: «предупреждение, до которого надо доскроллить, не
 * предупреждение», а спрятанное за клик — тем более.
 */
import type { ReactNode } from 'react';

export function Why({ children, label = 'зачем это' }: {
  children: ReactNode;
  /** короткая подпись у треугольника: чем конкретнее, тем реже лишний клик */
  label?: string;
}): JSX.Element {
  return (
    <details style={{ marginTop: 4, fontSize: 'var(--t-note)' }}>
      <summary style={{ cursor: 'pointer', color: 'var(--ink-2)' }}>ⓘ {label}</summary>
      <div className="note muted" style={{ marginTop: 4 }}>{children}</div>
    </details>
  );
}

/**
 * ВИДИМАЯ часть разметки: всё, что НЕ спрятано под «ⓘ».
 *
 * 🔴 Зачем. `<details>` держит содержимое в DOM и в статическом рендере, поэтому
 * `renderToStaticMarkup(...).toContain('знаменатель')` зеленеет одинаково и
 * когда строка на виду, и когда она за кликом. Ревьюер показал это числом: из-за
 * такой слепоты под ⓘ незаметно уехали разрешение ряда, число корзин и
 * знаменатель зелёного закона, а мутация «сворачивать разбор ЛЮБОГО закона, в
 * том числе провалившегося» пережила весь набор.
 *
 * Замки, которые проверяют ВИДИМОСТЬ, обязаны смотреть на этот текст, а не на
 * полную разметку.
 */
export function visibleMarkup(html: string): string {
  /*
   * <details> вырезается целиком вместе с содержимым; summary тоже уходит — он
   * лишь подпись «ⓘ …», а не то, что мы считаем показанным.
   *
   * 🔴 Ревью Ф52: одна нежадная замена ЛОМАЕТСЯ НА ВЛОЖЕННОСТИ — `[\s\S]*?`
   * закрывается на ПЕРВОМ `</details>`, и текст, спрятанный под ВНЕШНИМ блоком,
   * объявлялся видимым (замер: `visibleText` вернул «СПРЯТАНО-СНАРУЖИ-ПОСЛЕ»).
   * Сейчас вложенности среди компонентов нет, но инструмент проверки не имеет
   * права зависеть от того, что её не появится. Режем ВНУТРЕННИЙ блок и
   * повторяем, пока есть что резать.
   */
  const inner = /<details\b[^>]*>(?:(?!<details\b)[\s\S])*?<\/details>/;
  /* 🔴 Ревью Ф52: предохранитель стоял КОНСТАНТОЙ 100, и на 101 блоке помощник
     МОЛЧА переставал резать — прежняя глобальная замена такого потолка не
     имела, то есть починка вложенности завела новую дыру. Предел берётся по
     числу самих блоков: цикл не может выполниться чаще, чем их есть, и потолок
     перестаёт быть выдуманным числом. */
  let out = html;
  const guard = (html.match(/<details\b/g)?.length ?? 0) + 1;
  for (let i = 0; i < guard && inner.test(out); i++) out = out.replace(inner, ' ');
  return out;
}

/**
 * Элементы без закрывающего тега — их нельзя класть на стек вложенности.
 */
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** Спрятан ли элемент: булев `hidden` либо `style` с `display:none` / `visibility:hidden`. */
function attrsSayHidden(attrs: string): boolean {
  // `aria-hidden` НЕ считается: такой элемент на экране виден, он спрятан от
  // скринридера. Поэтому якорь — начало атрибута, а не вхождение подстроки.
  if (/(^|\s)hidden(\s|=|$)/i.test(attrs)) return true;
  const st = /(^|\s)style\s*=\s*("([^"]*)"|'([^']*)')/i.exec(attrs);
  const css = st === null ? '' : (st[3] ?? st[4] ?? '');
  return /display\s*:\s*none/i.test(css) || /visibility\s*:\s*hidden/i.test(css);
}

/**
 * ВЫРЕЗАЕТ СПРЯТАННЫЕ ПОДДЕРЕВЬЯ (`hidden`, `display:none`, `visibility:hidden`).
 *
 * 🔴 Аудит 15.09, замер: мутация «показать интервал внутри
 * `<span hidden style={{display:'none'}}>`» пережила ВСЕ ПЯТЬ экранных тестов
 * строки вердикта. `visibleMarkup` режет только `<details>`, а срез тегов в
 * `visibleText` честно выкидывал атрибуты — и вместе с ними признак, что текст
 * не показывают. То есть инструмент «видимый текст» считал видимым текст,
 * которого на экране нет физически: это та же дыра, что и с `title`, только с
 * другой стороны.
 *
 * Разбор идёт тегами со стеком вложенности, а не регуляркой: у регулярки нет
 * способа найти ПАРНЫЙ закрывающий тег, и на `<span hidden><span>…</span>x</span>`
 * она отрезала бы не то. `>` внутри значения атрибута учтён — конец тега ищется
 * с оглядкой на кавычки (ровно та же грабля, что в `visibleText` ниже).
 */
export function stripHidden(html: string): string {
  let out = '';
  let i = 0;
  const stack: string[] = [];
  /** глубина стека, на которой началось спрятанное поддерево; null — ничего не прячем */
  let hideAt: number | null = null;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      if (hideAt === null) out += html.slice(i);
      break;
    }
    if (hideAt === null) out += html.slice(i, lt);

    let j = lt + 1;
    let quote: string | null = null;
    while (j < html.length) {
      const ch = html[j]!;
      if (quote !== null) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      j++;
    }
    const raw = html.slice(lt, Math.min(j + 1, html.length));
    const m = /^<\s*(\/?)\s*([a-zA-Z][\w:-]*)([\s\S]*?)>$/.exec(raw);
    if (m === null) {
      if (hideAt === null) out += raw;
      i = j + 1;
      continue;
    }
    const isClose = m[1] === '/';
    const name = m[2]!.toLowerCase();
    const attrs = m[3] ?? '';

    if (isClose) {
      const idx = stack.lastIndexOf(name);
      if (idx >= 0) {
        stack.length = idx;
        if (hideAt !== null && stack.length <= hideAt) {
          hideAt = null;
          i = j + 1;
          continue;
        }
      }
      if (hideAt === null) out += raw;
      i = j + 1;
      continue;
    }

    const selfClose = /\/\s*>$/.test(raw) || VOID_TAGS.has(name);
    if (hideAt === null && attrsSayHidden(attrs)) {
      if (!selfClose) {
        hideAt = stack.length;
        stack.push(name);
      }
      i = j + 1;
      continue; // сам спрятанный тег на экран тоже не попадает
    }
    if (!selfClose) stack.push(name);
    if (hideAt === null) out += raw;
    i = j + 1;
  }
  return out;
}

/**
 * ВИДИМЫЙ ТЕКСТ: `visibleMarkup` плюс срез самих тегов вместе с атрибутами.
 *
 * 🔴 Зачем понадобился ВТОРОЙ инструмент. `visibleMarkup` режет только `<details>`,
 * а текст живёт ещё и в атрибутах — `title`, `aria-label`, `data-*`. Замер Ф52:
 * замок «причина запрета видна на экране» ЗЕЛЕНЕЛ при мутации «не печатать
 * причины вовсе», потому что та же строка стояла в `title` кнопки; мутация
 * выжила единственной из шестнадцати. Подсказка при наведении — не текст на
 * экране: её не видно ни на ощупь, ни с клавиатуры, ни на телефоне.
 *
 * Замки на то, что человек ПРОЧИТАЕТ, смотрят сюда. `visibleMarkup` остаётся для
 * проверок про свёрнутость, где атрибуты как раз важны (`data-testid`).
 */
export function visibleText(html: string): string {
  /*
   * 🔴 Ревью Ф52: `replace(/<[^>]*>/g, ' ')` РВЁТСЯ НА `>` ВНУТРИ ЗНАЧЕНИЯ
   * АТРИБУТА — `<button title="стоимость > бюджета">` давал видимый текст
   * ` бюджета">Сдать `, то есть хвост подсказки протекал как надпись на экране.
   * Через React такой байт не проходит (он экранирует `>` в `&gt;`), но
   * `collapse-boundary.test.ts` кормит этот инструмент рукописной разметкой, и
   * инструмент проверки не имеет права врать ни на каком входе.
   *
   * Поэтому теги снимаются разбором с учётом кавычек, а не регуляркой.
   */
  const src = stripHidden(visibleMarkup(html));
  let out = '';
  let quote: string | null = null;
  let inTag = false;
  for (const ch of src) {
    if (!inTag) {
      if (ch === '<') { inTag = true; out += ' '; } else out += ch;
      continue;
    }
    if (quote !== null) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '>') inTag = false;
  }
  return out;
}
