/**
 * LOCKS ON THE THIRD LANGUAGE.
 *
 * Georgian is a full page language, not an experiment. A hole in the
 * dictionary does not crash or shout here: the code silently returns the
 * English word or even the node identifier — on screen it looks like stray
 * Latin text in the middle of Georgian, noticeable only to a native reader.
 * So dictionary completeness is checked by enumeration, not by sampling.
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
   * 🔴 THE SAME LOCK AS FOR ENGLISH, FOR THE SAME REASON: what is checked is not
   * that the dictionaries match but a simple fact — no Cyrillic remains in the
   * Georgian markup. Including the map itself: its texts come from the
   * diagnostic's config, which is monolingual, and the first slip looks like a
   * Russian label on a Georgian page.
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
   * The node's role lives only in the Russian tree config. Showing it on the
   * Georgian page would insert a Russian paragraph into Georgian text — the
   * line must stay a short name.
   */
  it('строка выбранного участка не тащит русскую роль в грузинский текст', () => {
    const строка = renderPicked({ ...пусто, focus: 'traffic' });
    expect(строка).toContain('om-picked');
    expect(кириллица.test(строка), `в грузинской строке кириллица: ${строка}`).toBe(false);
  });
});

describe('пропуск падает в английский, а не кричит', () => {
  /**
   * 🔴 All earlier locks caught "left in RUSSIAN", while on a dictionary hole
   * the code returns the ENGLISH word (`ZONES_KA[id] ?? ZONES_EN[id]`). Removing
   * `money` from the Georgian dictionary left 341 tests green although "Money"
   * appeared on the Georgian map. This checks what the file header promises:
   * there is no Latin script in Georgian names.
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
