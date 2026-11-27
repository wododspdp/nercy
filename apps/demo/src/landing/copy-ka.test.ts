/**
 * ЗАМКИ НА ТРЕТИЙ ЯЗЫК.
 *
 * Грузинский заведён как полноценный язык страницы, а не как «попробуем».
 * Дыра в словаре тут не падает и не кричит: код молча отдаёт английское слово
 * или вовсе идентификатор узла — на экране это выглядит как случайная латиница
 * посреди грузинского текста, и заметить её можно только глазами носителя.
 * Поэтому полнота словарей проверяется перечнем, а не выборкой.
 */
import { describe, expect, it } from 'vitest';
import { SYMPTOMS } from '../config/symptoms.js';
import { TREE_NODES, TREE_ZONES, type FixKind } from '../config/template-tree.js';
import { diagnose } from '../logic/diagnose.js';
import { FIX_ORDER } from '../logic/fix-mix.js';
import {
  FIX_COPY,
  LANDING_COPY,
  LANDING_SYMPTOMS,
  nodeTitle,
  painLabel,
  symptomTitle,
  zoneTitle,
} from './copy-landing.js';
import { renderChips, renderLegend, renderMap, renderMix, renderPicked, renderZones, type MapState } from './render.js';

const пусто: MapState = { picked: [], focus: null, lang: 'ka' };
const кириллица = /[А-Яа-яЁё]/;

describe('грузинский словарь', () => {
  it('называет каждую зону, а не отдаёт идентификатор', () => {
    for (const z of TREE_ZONES) {
      const имя = zoneTitle(z.id, 'ka');
      expect(имя, `зона ${z.id} без перевода`).not.toBe(z.id);
      expect(кириллица.test(имя), `зона ${z.id} осталась русской: ${имя}`).toBe(false);
    }
  });

  it('называет каждый участок дерева', () => {
    for (const n of TREE_NODES) {
      const имя = nodeTitle(n.id, 'ka');
      expect(имя, `участок ${n.id} без перевода`).not.toBe(n.id);
      expect(кириллица.test(имя), `участок ${n.id} остался русским: ${имя}`).toBe(false);
    }
  });

  it('называет все пункты, которые показывает секция', () => {
    for (const id of LANDING_SYMPTOMS) {
      const текст = symptomTitle(id, 'ka');
      expect(текст, `пункт ${id} без перевода`).not.toBe(id);
      expect(кириллица.test(текст), `пункт ${id} остался русским: ${текст}`).toBe(false);
    }
  });

  it('называет все четыре ступени состояния и три ступени «кто чинит»', () => {
    for (let pain = 0; pain <= 3; pain++) {
      const текст = painLabel(pain, 'ka', 'спокойно');
      expect(кириллица.test(текст), `состояние ${pain} осталось русским: ${текст}`).toBe(false);
    }
    for (const kind of FIX_ORDER as readonly FixKind[]) {
      const c = FIX_COPY.ka[kind];
      expect(c, `ступень ${kind} не переведена`).toBeTruthy();
      expect(кириллица.test(c.title + c.hint), `ступень ${kind} осталась русской`).toBe(false);
    }
  });

  it('переводит собственные тексты секции целиком', () => {
    const c = LANDING_COPY.ka;
    const строки = [c.eyebrow, c.title, c.hint, c.empty, c.mixTitle, c.ctaFull, c.ctaTalk, c.disclaimer, c.affected(2, 18)];
    for (const s of строки) {
      expect(s, 'пустая строка в словаре').toBeTruthy();
      expect(кириллица.test(s), `строка осталась русской: ${s}`).toBe(false);
    }
  });
});

describe('грузинская разметка', () => {
  /**
   * 🔴 ТОТ ЖЕ ЗАМОК, ЧТО У АНГЛИЙСКОГО, И ПО ТОЙ ЖЕ ПРИЧИНЕ: проверяется не
   * совпадение словарей, а простой факт — в грузинской разметке не остаётся
   * кириллицы. Включая саму карту: её тексты приходят из конфига диагноста,
   * который одноязычен, и первая небрежность выглядит как русская подпись на
   * грузинской странице.
   */
  it('нигде не оставляет кириллицы — включая карту и легенду', () => {
    const выбор: MapState = { picked: ['chat-leads', 'unknown-margin'], focus: 'traffic', lang: 'ka' };
    const d = diagnose(выбор.picked);
    const куски = [
      renderChips(выбор),
      renderMap(d, выбор),
      renderZones(d, выбор),
      renderLegend(d, выбор),
      renderMix(d, 'ka'),
      renderPicked(выбор),
    ];
    for (const html of куски) {
      const найдено = html.match(/[А-Яа-яЁё]+/g);
      expect(найдено, `кириллица в грузинской разметке: ${найдено?.slice(0, 5).join(', ')}`).toBeNull();
    }
  });

  it('на пустом выборе тоже говорит по-грузински', () => {
    const html = renderChips(пусто) + renderMix(diagnose([]), 'ka');
    expect(html.match(/[А-Яа-яЁё]+/g)).toBeNull();
  });

  /**
   * Роль участка живёт только в русском конфиге дерева. Показывать её на
   * грузинской странице значило бы вставить русский абзац в грузинский текст —
   * строка обязана остаться коротким именем.
   */
  it('строка выбранного участка не тащит русскую роль в грузинский текст', () => {
    const строка = renderPicked({ ...пусто, focus: 'traffic' });
    expect(строка).toContain('om-picked');
    expect(кириллица.test(строка), `в грузинской строке кириллица: ${строка}`).toBe(false);
  });
});

describe('пропуск падает в английский, а не кричит', () => {
  /**
   * 🔴 НАХОДКА РЕВЬЮ: все прежние замки ловили «осталось РУССКИМ», а код при
   * дыре в словаре отдаёт АНГЛИЙСКОЕ слово (`ZONES_KA[id] ?? ZONES_EN[id]`).
   * Ревью удалило `money` из грузинского словаря — 341 тест остался зелёным,
   * хотя на грузинской карте появилось «Money». Проверяем то, что обещает
   * шапка файла: латиницы в грузинских именах нет.
   */
  const латиница = /[A-Za-z]/;

  it('ни одна зона и ни один участок не подменены английским словом', () => {
    for (const z of TREE_ZONES) {
      const имя = zoneTitle(z.id, 'ka');
      expect(латиница.test(имя), `зона ${z.id} отдала английское «${имя}»`).toBe(false);
    }
    for (const n of TREE_NODES) {
      const имя = nodeTitle(n.id, 'ka');
      expect(латиница.test(имя), `участок ${n.id} отдал английское «${имя}»`).toBe(false);
    }
  });

  it('пункты секции тоже не подменяются английскими', () => {
    for (const id of LANDING_SYMPTOMS) {
      const текст = symptomTitle(id, 'ka');
      expect(латиница.test(текст), `пункт ${id} отдал английское «${текст}»`).toBe(false);
    }
  });

  it('ступени и состояния не подменяются английскими', () => {
    for (let pain = 0; pain <= 3; pain++) {
      expect(латиница.test(painLabel(pain, 'ka', 'спокойно')), `состояние ${pain} английское`).toBe(false);
    }
    for (const kind of FIX_ORDER as readonly FixKind[]) {
      const c = FIX_COPY.ka[kind];
      expect(латиница.test(c.title), `ступень ${kind} английская`).toBe(false);
    }
  });
});

describe('полнота против дерева', () => {
  it('в словарях столько же участков и зон, сколько в дереве', () => {
    const уникальные = new Set(TREE_NODES.map((n) => nodeTitle(n.id, 'ka')));
    expect(уникальные.size, 'два участка получили одно имя — словарь неполон').toBe(TREE_NODES.length);
    const зоны = new Set(TREE_ZONES.map((z) => zoneTitle(z.id, 'ka')));
    expect(зоны.size).toBe(TREE_ZONES.length);
  });

  it('пункты секции существуют в общем списке симптомов', () => {
    for (const id of LANDING_SYMPTOMS) {
      expect(SYMPTOMS.some((s) => s.id === id), `пункт ${id} исчез из конфига`).toBe(true);
    }
  });
});
