/** С4 (06.11): каждая ссылка окна «Схема» ведёт в существующую карточку Справочника. */
import { describe, it, expect } from 'vitest';
import { REF_TERMS } from '@ops/tasks';
import { REF_LINK, refTitle } from './ref-links.js';

describe('С4: таблица «место окна → карточка»', () => {
  it('каждый id — существующий термин, подпись — его русское имя', () => {
    for (const [k, id] of Object.entries(REF_LINK)) {
      const t = REF_TERMS.find((x) => x.id === id);
      expect(t, `${k} → ${id}: карточки нет`).toBeDefined();
      expect(refTitle(id)).toBe(t!.ru);
    }
  });
  it('механизмы ведут в карточки механизмов, а не на общий раздел; ссылки не задвоены', () => {
    expect(REF_LINK.waitCause).toBe('t-wait-cause');
    expect(REF_LINK.dispatch).toBe('t-dedicated-assignment');
    expect(REF_LINK.presenceBlock).toBe('t-presence-block');
    expect(new Set(Object.values(REF_LINK)).size).toBe(Object.keys(REF_LINK).length);
  });
  it('неизвестный id — подпись id (не пустая строка)', () => {
    expect(refTitle('t-нет-такого')).toBe('t-нет-такого');
  });
});

describe('refTitle — все коллекции справочника (Выжимка 07.11)', () => {
  it('принцип, метрика, формула, ядро — русское имя, не id', async () => {
    const { REF_PRINCIPLES, REF_METRICS, REF_FORMULAS, GLOSSARY } = await import('@ops/tasks');
    for (const e of [REF_PRINCIPLES[0]!, REF_METRICS[0]!, REF_FORMULAS[0]!]) expect(refTitle(e.id)).toBe(e.ru);
    expect(refTitle(GLOSSARY[0]!.id)).toBe(GLOSSARY[0]!.term);
  });
});
