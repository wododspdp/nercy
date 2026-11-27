import { describe, it, expect } from 'vitest';
import {
  GLOSSARY, SOURCES, APPROACHES, BUSINESS_TYPES, APPROACH_LABEL, BUSINESS_LABEL, BUSINESS_GUIDE,
} from './glossary.js';

describe('глоссарий: структура и целостность', () => {
  it('каждая запись валидна (поля, типы бизнеса, непустые источники)', () => {
    for (const e of GLOSSARY) {
      expect(e.id, `id ${e.id}`).toMatch(/^[a-z0-9-]+$/);
      expect(e.term.length, e.id).toBeGreaterThan(0);
      expect(e.definition.length, e.id).toBeGreaterThan(0);
      expect(e.principle.length, e.id).toBeGreaterThan(0);
      expect(APPROACHES).toContain(e.approach);
      expect(e.businessTypes.length, `${e.id} без типов`).toBeGreaterThan(0);
      for (const b of e.businessTypes) expect(BUSINESS_TYPES).toContain(b);
      expect(e.sources.length, `${e.id} без источников`).toBeGreaterThan(0);
    }
  });

  it('id уникальны', () => {
    const ids = GLOSSARY.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('нет висячих ссылок на источники (каждый sources[] есть в SOURCES)', () => {
    for (const e of GLOSSARY) {
      for (const sid of e.sources) expect(SOURCES[sid], `${e.id} → ${sid}`).toBeTruthy();
    }
  });

  it('нет неиспользованных источников (каждый SOURCE хотя бы раз процитирован)', () => {
    const used = new Set(GLOSSARY.flatMap((e) => e.sources));
    for (const sid of Object.keys(SOURCES)) expect(used.has(sid), `источник ${sid} не используется`).toBe(true);
  });

  it('каждый подход и каждый тип бизнеса покрыты хотя бы одной записью', () => {
    for (const a of APPROACHES) expect(GLOSSARY.some((e) => e.approach === a), `подход ${a} пуст`).toBe(true);
    for (const b of BUSINESS_TYPES) expect(GLOSSARY.some((e) => e.businessTypes.includes(b)), `тип ${b} пуст`).toBe(true);
  });

  it('лейблы и гайды есть для всех enum-значений', () => {
    for (const a of APPROACHES) expect(APPROACH_LABEL[a]).toBeTruthy();
    for (const b of BUSINESS_TYPES) { expect(BUSINESS_LABEL[b]).toBeTruthy(); expect(BUSINESS_GUIDE[b]).toBeTruthy(); }
  });

  it('источники: у книг label непустой, у ссылок url http(s)', () => {
    for (const s of Object.values(SOURCES)) {
      expect(s.label.length).toBeGreaterThan(0);
      if (s.url) expect(s.url).toMatch(/^https?:\/\//);
    }
  });
});
