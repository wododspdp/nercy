/**
 * Digest guides: non-empty, free of statistics figures and anglicisms, tags only from the product's list.
 * The check of GUIDE_TAG_LABELS against TAG_LABEL (apps/web/src/logic/param-marks.ts) is held by the web test guide-tags.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { DIGEST_GUIDES, GUIDE_TAG_LABELS } from './digest-guides.js';

const texts = (g: (typeof DIGEST_GUIDES)[number]): string[] =>
  [g.title, g.intro, ...g.blocks.flatMap((b) => [b.heading, ...b.points])];
const ALL = DIGEST_GUIDES.flatMap(texts);

describe('Методички: структура', () => {
  it('ровно две: С3 «Интервью» и С5 «Правила источников»', () => {
    expect(DIGEST_GUIDES.map((g) => g.id)).toEqual(['c3-interview', 'c5-sources']);
    expect(DIGEST_GUIDES[0]!.title).toMatch(/^С3\. Интервью/);
    expect(DIGEST_GUIDES[1]!.title).toMatch(/^С5\. Правила источников/);
  });
  it('ничего пустого: заголовок, вступление, блоки, пункты', () => {
    for (const g of DIGEST_GUIDES) {
      expect(g.blocks.length, g.id).toBeGreaterThan(0);
      for (const t of texts(g)) expect(t.trim(), g.id).not.toBe('');
      for (const b of g.blocks) expect(b.points.length, `${g.id}: ${b.heading}`).toBeGreaterThan(0);
    }
  });
  it('С3 покрывает заказанное: кого, что по каждому числу, вилку, запись, ловушки, расхождение', () => {
    const h = DIGEST_GUIDES[0]!.blocks.map((b) => b.heading);
    expect(h).toEqual(['Кого спрашивать', 'Что спрашивать по каждому числу модели', 'Как спросить, чтобы получить вилку',
      'Как записать', 'Ловушки', 'Если двое сказали по-разному']);
    const t = texts(DIGEST_GUIDES[0]!).join(' ');
    for (const w of ['пик', 'обычно', 'быстро', 'долго', 'на месте', 'возвращается', 'кто решает', 'самый долгий случай']) expect(t, w).toContain(w);
  });
  it('С5 покрывает заказанное: иерархия, «не задано» vs «условно», вилка, источник, устаревание, пусто, влияние, клиент', () => {
    const h = DIGEST_GUIDES[1]!.blocks.map((b) => b.heading);
    expect(h).toEqual(['Чему верить больше', '«Не задано» и «условно» — разное', 'Вилка — у всего, что не замер',
      'Что писать в источник', 'Числа стареют', 'Пусто = пусто', 'Как числа без замера влияют на вывод', 'Что видит клиент']);
    const t = texts(DIGEST_GUIDES[1]!).join(' ');
    for (const w of ['Идти МЕРЯТЬ', 'торнадо', 'личных данных', 'похожую на ключ', 'Не вписывай ноль']) expect(t, w).toContain(w);
  });
});

describe('Методички: честность текста', () => {
  it('нет цифр, кроме лимита поля источника «до 200 символов» и кода методички в начале заголовка (С3/С5 — коды роудмапа)', () => {
    for (const t of ALL) expect(t.replace(/до 200 символов/g, '').replace(/^С[35]\. /, ''), t).not.toMatch(/\d/);
  });
  it('без англицизмов из запретного списка', () => {
    const banned = /\b(WIP|throughput|bottleneck|DLQ|batch|MTBF|capex)\b/i;
    for (const t of ALL) expect(t).not.toMatch(banned);
  });
  it('каждая метка продукта названа в С5 в кавычках', () => {
    const t = texts(DIGEST_GUIDES[1]!).join(' ').toLowerCase();
    for (const l of GUIDE_TAG_LABELS) expect(t, l).toContain(`«${l}»`);
  });
  it('метка в кавычках после слова «метка» — только из списка продукта', () => {
    const known = new Set(GUIDE_TAG_LABELS);
    for (const t of ALL) for (const m of t.matchAll(/[Мм]етка\s*(?:—\s*)?«([^»]+)»/g)) expect(known.has(m[1]!), `${m[1]} в «${t}»`).toBe(true);
  });
});
