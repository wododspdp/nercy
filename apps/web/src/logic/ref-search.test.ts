import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { refMatches, searchStems } from './ref-search.js';

describe('поиск в Справочнике: словоформы (ревью С3)', () => {
  it('«противоречие» находит «противоречия», «противоречий»; «ТРИЗ» — как есть', () => {
    expect(refMatches('Противоречия: административное, техническое', 'противоречие')).toBe(true);
    expect(refMatches('устранение противоречий', 'противоречие')).toBe(true);
    expect(refMatches('ТРИЗ (Альтшуллер)', 'триз')).toBe(true);
  });
  it('все слова запроса обязаны найтись; пустой запрос — всё; ё = е', () => {
    expect(refMatches('ожидание рейса на дороге', 'рейс дорога')).toBe(true);
    expect(refMatches('ожидание рейса', 'рейс дорога')).toBe(false);
    expect(refMatches('что угодно', '   ')).toBe(true);
    expect(refMatches('Тождество', 'тождёство')).toBe(true);
    expect(refMatches('Счётчик заявок', 'счетчик')).toBe(true); // "ё" in the TEXT, "е" in the query
  });
  it('короткие слова и латиница не режутся', () => {
    expect(searchStems('PDCA рейс WIP противоречие')).toEqual(['pdca', 'рейс', 'wip', 'противореч']);
    expect(refMatches('цикл PDSA', 'pdca')).toBe(false);
  });
});

describe('ревью поиска: совпадение с начала слова, бережный срез, однобуквенные слова', () => {
  it('«отказы» → «отказ»: находит «отказов», не находит «обработка»/«короткая»', () => {
    expect(refMatches('сколько отказов у места', 'отказы')).toBe(true);
    expect(refMatches('обработка заявки короткая', 'отказы')).toBe(false);
  });
  it('только с начала слова: «рейс» ≠ «Трейс», «Lq» ≠ «DLQ», «модель» ≠ «смоделировать»', () => {
    expect(refMatches('Трейс: последовательность событий', 'рейс')).toBe(false);
    expect(refMatches('мёртвая очередь DLQ', 'Lq')).toBe(false);
    expect(refMatches('смоделировать станцией', 'модель')).toBe(false);
    expect(refMatches('ожидание рейса', 'рейс')).toBe(true);
    expect(refMatches('Lq растёт', 'Lq')).toBe(true);
  });
  it('«модель» не находит «взаимодействия»; «Деминг» не находит «академическим»', () => {
    expect(refMatches('режим взаимодействия команд', 'модель')).toBe(false);
    expect(refMatches('модели очередей', 'модель')).toBe(true);
    expect(refMatches('академическим языком', 'Деминг')).toBe(false);
  });
  it('«потоки» не находит «потому»; «дорога» не находит «дороже»', () => {
    expect(refMatches('потому что', 'потоки')).toBe(false);
    expect(refMatches('поток заявок', 'потоки')).toBe(true);
    expect(refMatches('стоит дороже', 'дорога')).toBe(false);
  });
  it('однобуквенное слово — не условие; запрос из одних таких — фраза целиком', () => {
    expect(refMatches('Erlang C (M/M/c)', 'Erlang C')).toBe(true);
    expect(refMatches('Erlang B: потери', 'Erlang C')).toBe(true); // "c" does not narrow the search — honestly
    expect(refMatches('W = (N − 1) / (2λ)', 'N − 1')).toBe(true);
    expect(refMatches('N = 5', 'N − 1')).toBe(false);
  });
});

describe('панель Справочника ищет через refMatches', () => {
  it('matchesNeedle зовёт refMatches, а не голый includes', () => {
    const src = readFileSync(fileURLToPath(new URL('../components/GlossaryPanel.tsx', import.meta.url)), 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const fn = src.slice(src.indexOf('function matchesNeedle'), src.indexOf('function matchesNeedle') + 300);
    expect(fn).toContain('refMatches(entryHaystack(a), needle)');
    expect(fn).not.toContain('.includes(needle)');
  });
  it('источники и симптомы — тоже через refMatches (ревью: «Симптомы» находили 0)', () => {
    const src = readFileSync(fileURLToPath(new URL('../components/GlossaryPanel.tsx', import.meta.url)), 'utf-8');
    expect(src).not.toContain('.toLowerCase().includes(needle)');
    expect(src).toContain("refMatches(`${s.symptom} ${s.hint ?? ''}`, needle)");
  });
});
