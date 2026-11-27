import { describe, it, expect } from 'vitest';
import { REF_PRINCIPLES } from './principles.js';
import { REF_SYMPTOMS } from './symptoms.js';
import { PRINCIPLE_GROUPS } from './types.js';
import { REF_SOURCES } from './ref-sources.js';

const byId = (id: string) => {
  const p = REF_PRINCIPLES.find((x) => x.id === id);
  expect(p, `нет записи ${id}`).toBeDefined();
  return p!;
};

describe('REF_PRINCIPLES: структура', () => {
  it('id уникальны и в формате p-kebab-case', () => {
    const ids = REF_PRINCIPLES.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^p-[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('все группы PRINCIPLE_GROUPS покрыты и каждая запись в валидной группе', () => {
    const used = new Set(REF_PRINCIPLES.map((p) => p.group));
    for (const g of PRINCIPLE_GROUPS) expect(used.has(g), `группа ${g} не покрыта`).toBe(true);
    for (const p of REF_PRINCIPLES) expect(PRINCIPLE_GROUPS).toContain(p.group);
  });

  it('statement/meaning/author непустые', () => {
    for (const p of REF_PRINCIPLES) {
      expect(p.statement.length, p.id).toBeGreaterThan(0);
      expect(p.meaning.length, p.id).toBeGreaterThan(0);
      expect(p.author.length, p.id).toBeGreaterThan(0);
    }
  });

  it('sources: формат id kebab-case; пустые sources только при verify: true', () => {
    for (const p of REF_PRINCIPLES) {
      for (const s of p.sources) expect(s, `${p.id} → source ${s}`).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      if (p.sources.length === 0) {
        expect(p.verify, `${p.id}: sources пуст, но verify не true`).toBe(true);
      }
    }
  });

  it('объём: ≈40 принципов (не меньше 35)', () => {
    expect(REF_PRINCIPLES.length).toBeGreaterThanOrEqual(35);
  });
});

describe('REF_PRINCIPLES: дословные цитаты корпуса', () => {
  it('p-goodhart — оригинал 1975', () => {
    expect(byId('p-goodhart').statement).toContain('Any observed statistical regularity');
    expect(byId('p-goodhart').statement).toContain('for control purposes');
  });

  it('p-strathern — популярная формулировка 1997', () => {
    expect(byId('p-strathern').statement).toContain('When a measure becomes a target, it ceases to be a good measure');
  });

  it('p-campbell — corruption pressures', () => {
    expect(byId('p-campbell').statement).toContain('corruption pressures');
    expect(byId('p-campbell').statement).toContain('quantitative social indicator');
  });

  it('p-conway — communication structures', () => {
    expect(byId('p-conway').statement).toContain('communication structures');
    expect(byId('p-conway').statement).toContain('Organizations which design systems');
  });

  it('p-bezos-doors — one-way doors (дословная цитата 2015)', () => {
    expect(byId('p-bezos-doors').statement).toContain('one-way doors');
    expect(byId('p-bezos-doors').statement).toContain('two-way doors');
  });

  it('p-wheeler-detection-rules — ВСЕ ЧЕТЫРЕ правила дословно', () => {
    /**
     * Раньше тест проверял только «Восемь точек» и «вне 3-сигма» — и ровно в
     * непокрытой половине жил баг: правило «две из трёх за 2 сигма» было записано
     * как «три из четырёх». Дословный тест обязан покрывать ВСЕ правила, иначе он
     * охраняет только те, где ошибиться труднее всего.
     */
    const s = byId('p-wheeler-detection-rules').statement;
    expect(s).toContain('вне 3-сигма');
    expect(s).toContain('Две из трёх подряд');
    expect(s).toContain('дальше 2 сигма');
    expect(s).toContain('Четыре из пяти подряд');
    expect(s).toContain('дальше 1 сигма');
    expect(s).toContain('Восемь точек');
    // и страж на прежнюю ошибку: «три из четырёх» — не правило Western Electric
    expect(s).not.toContain('Три из четырёх');
  });

  /*
   * Ф46-долг: тест ПЕРЕПИСАН вслед за находкой. Он пинил «Only variety can absorb
   * variety» как цитату Эшби — этой фразы в «An Introduction to Cybernetics» нет
   * (сверка по открытому PDF, §11/7 с. 206). Замок теперь двусторонний: дословная
   * формулировка первоисточника ОБЯЗАНА быть, ходовой пересказ в цитате — ЗАПРЕЩЁН.
   */
  it('p-requisite-variety — дословно по Ashby §11/7, а не ходовой пересказ', () => {
    const s = byId('p-requisite-variety').statement;
    expect(s).toContain('only variety in R can force down the variety due to D');
    expect(s).toContain('variety can destroy variety');
    expect(s).toContain('V(R) ≥ V(D)');
    // страж на возврат мифа: «absorb» — не слово Эшби
    expect(s).not.toContain('absorb');
    expect(byId('p-requisite-variety').meaning).toContain('НЕ цитата Эшби');
  });

  it('p-conant-ashby — good regulator', () => {
    expect(byId('p-conant-ashby').statement).toContain('Every good regulator of a system must be a model of that system');
  });

  it('p-reinertsen-e — E3 cost of delay', () => {
    expect(byId('p-reinertsen-e').statement).toContain('If you only quantify one thing, quantify the cost of delay');
  });

  it('p-reinertsen-q — Q3 utilization/queues', () => {
    expect(byId('p-reinertsen-q').statement).toContain('Capacity utilization increases queues exponentially');
  });

  it('p-reinertsen-ff — FF12 reduce the noise', () => {
    expect(byId('p-reinertsen-ff').statement).toContain('To detect a smaller signal, reduce the noise');
  });

  it('p-reinertsen-d — D7 alignment над local excellence', () => {
    expect(byId('p-reinertsen-d').statement).toContain('There is more value created with overall alignment than local excellence');
  });

  it('p-littles-law — WIP = TH × CT', () => {
    expect(byId('p-littles-law').statement).toContain('WIP = TH × CT');
  });
});

describe('REF_SYMPTOMS: индекс «симптом → теория»', () => {
  it('ровно 57 записей (10 базовых + 22 из §6.9 + 6 из §7 + 2 из §8 + 7 из §9.10 + 5 из §10.8 + 5 из §11.6 корпуса; С3 06.11: +5; С2 06.11: +7; П2 22.11: +5), id уникальны и в формате s-kebab-case', () => {
    expect(REF_SYMPTOMS.length).toBe(57);
    const ids = REF_SYMPTOMS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^s-[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it('id принципов и симптомов не пересекаются', () => {
    const all = [...REF_PRINCIPLES.map((p) => p.id), ...REF_SYMPTOMS.map((s) => s.id)];
    expect(new Set(all).size).toBe(all.length);
  });

  it('symptom/hint непустые, refs непустые и в kebab-case', () => {
    for (const s of REF_SYMPTOMS) {
      expect(s.symptom.length, s.id).toBeGreaterThan(0);
      expect(s.hint, `${s.id} без hint`).toBeDefined();
      expect(s.hint!.length, s.id).toBeGreaterThan(0);
      expect(s.refs.length, `${s.id} без refs`).toBeGreaterThan(0);
      for (const r of s.refs) expect(r, `${s.id} → ref ${r}`).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  it('все p-* refs симптомов резолвятся в REF_PRINCIPLES', () => {
    const pids = new Set(REF_PRINCIPLES.map((p) => p.id));
    for (const s of REF_SYMPTOMS) {
      for (const r of s.refs.filter((x) => x.startsWith('p-'))) {
        expect(pids.has(r), `${s.id} → битый принцип ${r}`).toBe(true);
      }
    }
  });
});

/*
 * С3 (06.11): раздел 10 корпуса. Атрибуции сверены ТОЛЬКО по вторичным
 * веб-источникам — значит у карточек обязан стоять бейдж долга (verify),
 * источники не смеют выдавать себя за primary, а statement — пересказ, не цитата.
 */
describe('REF_PRINCIPLES: группа problem-solving (С3)', () => {
  const ps = REF_PRINCIPLES.filter((p) => p.group === 'problem-solving');
  const all = [...ps, ...REF_PRINCIPLES.filter((p) => p.id === 'p-pdsa')];

  it('15 карточек в группе + p-pdsa в Deming', () => {
    expect(ps.length).toBe(15);
    expect(all.length).toBe(16);
  });

  it('у КАЖДОЙ verify: true (сверено только по вторичным)', () => {
    for (const p of all) expect(p.verify, `${p.id}: снят бейдж долга при вторичной сверке`).toBe(true);
  });

  it('у каждой есть application «как применить в инструменте» и непустые sources, все — secondary', () => {
    for (const p of all) {
      expect((p.application ?? '').length, `${p.id}: нет application`).toBeGreaterThan(40);
      expect(p.sources.length, `${p.id}: нет источника`).toBeGreaterThan(0);
      for (const s of p.sources) {
        if (s === 'ohno-tps' || s === 'deming-new-economics') continue; // заведены до С3
        expect(REF_SOURCES[s]?.verified, `${p.id} → ${s}: не secondary`).toBe('secondary');
        const claim = REF_SOURCES[s]?.verifiedClaim ?? '';
        expect(claim.startsWith('Сверено по вторичным'), `${s}: verifiedClaim не называет вторичную сверку`).toBe(true);
        expect(claim, `${s}: verifiedClaim не признаёт, что первоисточник не читался`).toMatch(/не открывал/);
      }
    }
  });

  it('statement — пересказ, а не выдуманная дословная цитата', () => {
    for (const p of all) expect(p.statement.startsWith('Пересказ:'), `${p.id}: statement не помечен как пересказ`).toBe(true);
  });

  it('вход в UI: каждая карточка достижима из индекса «симптом → теория»', () => {
    const reach = new Set(REF_SYMPTOMS.flatMap((s) => s.refs));
    const orphan = all.filter((p) => !reach.has(p.id)).map((p) => p.id);
    expect(orphan, 'карточки раздела 10 не подключены ни к одному симптому').toEqual([]);
  });
});
