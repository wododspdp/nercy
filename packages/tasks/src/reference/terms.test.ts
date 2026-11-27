import { describe, it, expect } from 'vitest';
import { REF_TERMS } from './terms.js';
import { TERM_GROUPS } from './types.js';
import type { RefTerm, TermGroup } from './types.js';

const byId = (id: string): RefTerm => {
  const t = REF_TERMS.find((e) => e.id === id);
  if (!t) throw new Error(`термин ${id} не найден`);
  return t;
};

describe('глоссарий терминов (раздел 3 корпуса): структура и целостность', () => {
  it('каждая запись валидна (id-формат, непустые en/ru/definition, группа из TERM_GROUPS)', () => {
    for (const t of REF_TERMS) {
      expect(t.id, `id ${t.id}`).toMatch(/^t-[a-z0-9-]+$/);
      expect(t.en.length, `${t.id} en пуст`).toBeGreaterThan(0);
      expect(t.ru.length, `${t.id} ru пуст`).toBeGreaterThan(0);
      expect(t.definition.length, `${t.id} definition пуст`).toBeGreaterThan(0);
      expect(TERM_GROUPS, `${t.id} group ${t.group}`).toContain(t.group);
    }
  });

  it('id уникальны', () => {
    const ids = REF_TERMS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('каждая группа TERM_GROUPS покрыта хотя бы одним термином', () => {
    for (const g of TERM_GROUPS) {
      expect(REF_TERMS.some((t) => t.group === g), `группа ${g} пуста`).toBe(true);
    }
  });

  it('related резолвятся внутри REF_TERMS и не ссылаются на себя', () => {
    const ids = new Set(REF_TERMS.map((t) => t.id));
    for (const t of REF_TERMS) {
      for (const rid of t.related ?? []) {
        expect(ids.has(rid), `${t.id} → ${rid} висячая ссылка`).toBe(true);
        expect(rid, `${t.id} ссылается сам на себя`).not.toBe(t.id);
      }
    }
  });

  it('счётчик: 95 терминов §3 + 69 терминов §6 корпуса', () => {
    // В §3 corpus.md фактически перечислено 95 строк-терминов (17+9+8+6+10+9+4+9+5+15+3).
    // Ф46 добавила §6 (новые предметы Ф30–Ф44) — 69 терминов в шести НОВЫХ группах;
    // ни один термин §3 при этом не тронут, что и пинит проверка ниже.
    // Ф52 добавила §7 (механики движка без корпуса) — 16 терминов в трёх НОВЫХ
    // группах, тем же порядком: старые группы не тронуты, что пинят проверки ниже.
    // Ф53 добавила §8 (узел-задержка) — 4 термина в ОДНОЙ новой группе `delay`,
    // тем же порядком. Замер до Ф53: по узлу-задержке 0 терминов при физике,
    // которая в движке уже есть.
    expect(REF_TERMS.length).toBe(207); // С2 (06.11): +11 — раздел 9 корпуса (механизмы инструмента); С4: +t-findings-money; П2 (22.11): +10 — раздел 11
  });

  it('распределение по группам раздела 3 НЕ изменилось (старые термины не тронуты)', () => {
    const count = (g: TermGroup) => REF_TERMS.filter((t) => t.group === g).length;
    expect(count('flow')).toBe(17);
    expect(count('cybernetics')).toBe(9);
    expect(count('decision-economics')).toBe(8);
    expect(count('people')).toBe(6);
    expect(count('org')).toBe(10);
    expect(count('process-language')).toBe(9);
    expect(count('measurement')).toBe(4);
    expect(count('process-mining')).toBe(9);
    expect(count('simulation')).toBe(5);
    expect(count('lean')).toBe(15);
    expect(count('reliability')).toBe(3);
  });

  it('распределение по группам раздела 6 корпуса (Ф46)', () => {
    const count = (g: TermGroup) => REF_TERMS.filter((t) => t.group === g).length;
    expect(count('spc')).toBe(10);
    expect(count('inventory')).toBe(12);
    expect(count('optimization')).toBe(17);
    expect(count('toc')).toBe(12);
    expect(count('finance')).toBe(12);
    expect(count('crossdisc')).toBe(6);
  });

  it('распределение по группам раздела 7 корпуса (Ф52)', () => {
    const count = (g: TermGroup) => REF_TERMS.filter((t) => t.group === g).length;
    expect(count('discipline')).toBe(9);
    expect(count('distsys')).toBe(4);
    expect(count('stochastic')).toBe(3);
  });

  it('распределение по группам раздела 8 корпуса (Ф53)', () => {
    const count = (g: TermGroup) => REF_TERMS.filter((t) => t.group === g).length;
    expect(count('delay')).toBe(5); // С1 (06.11): + рейс (t-trip-batch, §8.8)
  });

  it('распределение по группам раздела 9 корпуса (С2 06.11)', () => {
    const count = (g: TermGroup) => REF_TERMS.filter((t) => t.group === g).length;
    expect(count('mechanisms')).toBe(12); // С2 (06.11): +11 — механизмы инструмента; С4: +деньги на находках
  });

  it('распределение по группам раздела 11 корпуса (П2 22.11)', () => {
    const count = (g: TermGroup) => REF_TERMS.filter((t) => t.group === g).length;
    expect(count('process')).toBe(10); // темп, календарь (3), перезапуск и переналадка, совместные ресурсы (2), поломки и ТО
  });
});

describe('глоссарий терминов §8: узел-задержка отделён от станции (Ф53)', () => {
  it('у узла-задержки очереди нет и загрузка НЕ определена — сказано прямо', () => {
    // Это и есть находка Ф53: моделирование дороги станцией приписывало ей очередь
    // и узкое место, которых в реальности нет.
    expect(byId('t-delay-node').definition).toContain('Очереди в нём нет');
    expect(byId('t-delay-node').definition).toContain('загрузка не определена');
    expect(byId('t-delay-node').definition, 'С1: условие рейса и места').toContain('без рейса и без вместимости места');
  });

  it('число в пути названо WIP участка, а НЕ очередью', () => {
    const d = byId('t-in-transit').definition;
    expect(d).toContain('WIP участка, а не очередь');
    expect(d).toContain('линейно');
  });

  it('нечувствительность: ответ зависит ТОЛЬКО от среднего', () => {
    const d = byId('t-insensitivity').definition;
    expect(d).toContain('ТОЛЬКО от среднего');
    expect(d).toContain('не зависит от формы');
  });
});

describe('глоссарий терминов §6: выборочная сверка смысла (Ф46)', () => {
  it('SPC: допуск и контрольные пределы разведены явно', () => {
    // Самая частая ошибка чтения карты — считать границы допуска пределами процесса.
    expect(byId('t-specification-limits').definition).toContain('ИЗВНЕ процесса');
    expect(byId('t-capability-vs-performance').definition).toContain('дрейф');
    expect(byId('t-arl').group).toBe('spc');
  });

  it('запасы: цикловой сервис не зависит от партии, fill rate зависит', () => {
    expect(byId('t-cycle-service-level-term').definition).toContain('От размера партии не зависит');
    expect(byId('t-fill-rate-term').definition).toContain('зависит от размера партии');
  });

  it('ЛП: теневая цена названа производной и локальной', () => {
    const t = byId('t-shadow-price').definition;
    expect(t).toContain('производная');
    expect(t).toContain('локальна');
  });

  it('ToC: подчинение и защитная мощность записаны без обещания выпуска', () => {
    expect(byId('t-subordinate').definition).toContain('Прохода это не добавляет');
    expect(byId('t-protective-capacity').definition).toContain('одноразовым');
  });

  it('финансы: ставка TDABC считается от практической мощности', () => {
    expect(byId('t-capacity-cost-rate').definition).toContain('ПРАКТИЧЕСКУЮ мощность');
    expect(byId('t-cost-of-unused-capacity').definition).toContain('ОТДЕЛЬНОЙ строкой');
  });
});

describe('глоссарий терминов: выборочная дословная сверка с corpus.md §3', () => {
  it('физика потока — дословные строки', () => {
    expect(byId('t-bottleneck').ru).toBe('Узкое место');
    expect(byId('t-bottleneck').definition).toBe('Ресурс с наименьшей мощностью, определяющий throughput.');
    expect(byId('t-littles-law').en).toBe("Little's Law");
    expect(byId('t-littles-law').definition).toBe('WIP = throughput × cycle time.');
    expect(byId('t-starvation').definition).toBe('Простой из-за отсутствия работы.');
    expect(byId('t-blocking').definition).toBe('Простой из-за занятости следующей станции.');
    expect(byId('t-takt-time').ru).toBe('Такт');
  });

  it('кибернетика и люди — дословные строки', () => {
    expect(byId('t-tampering').definition).toBe('Реакция на шум как на сигнал (funnel experiment).');
    expect(byId('t-requisite-variety').definition).toBe('Разнообразие регулятора ≥ разнообразия возмущений.');
    expect(byId('t-goodharts-law').definition).toBe('Мера-цель перестаёт быть хорошей мерой.');
    expect(byId('t-campbells-law').ru).toBe('Закон Кэмпбелла');
  });

  it('экономика решений и организация — дословные строки', () => {
    expect(byId('t-one-way-door').definition).toBe('Необратимое решение (Type 1).');
    expect(byId('t-two-way-door').definition).toBe('Обратимое решение (Type 2).');
    expect(byId('t-conways-law').definition).toBe('Дизайн копирует структуру коммуникаций.');
    expect(byId('t-stream-aligned-team').ru).toBe('Поток-ориентированная команда');
  });

  it('процессные языки, измерение, mining — дословные строки', () => {
    expect(byId('t-gateway').definition).toBe('Точка ветвления: exclusive (XOR), parallel (AND), inclusive (OR), event-based.');
    expect(byId('t-sipoc').definition).toBe('Supplier–Input–Process–Output–Customer.');
    expect(byId('t-sli-slo-sla').definition).toBe('См. метрики надёжности/SRE (SLI/SLO/SLA)');
    expect(byId('t-sli-slo-sla').group).toBe('measurement');
    expect(byId('t-trace').definition).toBe('Последовательность событий одного кейса.');
    expect(byId('t-inductive-miner').definition).toBe('Discovery с гарантией корректной модели.');
  });

  it('lean и надёжность — дословные строки', () => {
    expect(byId('t-muda').ru).toBe('Муда');
    expect(byId('t-muda').definition).toBe('Потери.');
    expect(byId('t-mura').definition).toBe('Неравномерность.');
    expect(byId('t-muri').definition).toBe('Перегрузка.');
    expect(byId('t-smed').definition).toBe('Single-Minute Exchange of Dies — быстрая переналадка.');
    expect(byId('t-5s').definition).toBe('Sort/Set/Shine/Standardize/Sustain — организация рабочего места.');
    expect(byId('t-error-budget').definition).toBe('1 − SLO.');
    expect(byId('t-toil').definition).toBe('Ручная повторяющаяся работа без долгосрочной ценности.');
  });

  it('связки muda/mura/muri и starvation/blocking заданы взаимно', () => {
    expect(byId('t-muda').related).toEqual(expect.arrayContaining(['t-mura', 't-muri']));
    expect(byId('t-mura').related).toEqual(expect.arrayContaining(['t-muda', 't-muri']));
    expect(byId('t-muri').related).toEqual(expect.arrayContaining(['t-muda', 't-mura']));
    expect(byId('t-starvation').related).toContain('t-blocking');
    expect(byId('t-blocking').related).toContain('t-starvation');
  });
});
