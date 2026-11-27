import { describe, it, expect } from 'vitest';
import { REF_TERMS } from './terms.js';
import { REF_METRICS } from './metrics.js';
import { REF_FORMULAS } from './formulas.js';
import { REF_PRINCIPLES } from './principles.js';
import { REF_SYMPTOMS } from './symptoms.js';
import { REF_SOURCES } from './ref-sources.js';
import { METRIC_CATEGORIES, TERM_GROUPS, PRINCIPLE_GROUPS } from './types.js';
import { GLOSSARY } from '../glossary.js';

/**
 * Кросс-коллекционная целостность справочника (Ф17).
 * Волна агентов заполняла коллекции независимо и угадывала refs/related по
 * конвенции — этот тест ЭНФОРСИТ, что ни одна ссылка не висит, id глобально
 * уникальны, а строки не заражены невидимыми символами.
 */

// ── объединённые множества id ─────────────────────────────────────────────
const termIds = REF_TERMS.map((e) => e.id);
const metricIds = REF_METRICS.map((e) => e.id);
const formulaIds = REF_FORMULAS.map((e) => e.id);
const principleIds = REF_PRINCIPLES.map((e) => e.id);
const symptomIds = REF_SYMPTOMS.map((e) => e.id);
const glossaryIds = GLOSSARY.map((e) => e.id);
const sourceKeys = Object.keys(REF_SOURCES);

/** Все id всех коллекций (включая ключи источников) — для глобальной уникальности. */
const ALL_IDS = [
  ...termIds, ...metricIds, ...formulaIds, ...principleIds, ...symptomIds,
  ...glossaryIds, ...sourceKeys,
];

/** Множество, в которое обязаны резолвиться related/refs: t-/m-/f-/p-/GLOSSARY. */
const LINKABLE = new Set([...termIds, ...metricIds, ...formulaIds, ...principleIds, ...glossaryIds]);

describe('справочник: глобальная уникальность id', () => {
  it('id уникальны по ВСЕМ коллекциям (REF_* + GLOSSARY + ключи REF_SOURCES)', () => {
    const seen = new Map<string, number>();
    for (const id of ALL_IDS) seen.set(id, (seen.get(id) ?? 0) + 1);
    const dups = [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id);
    expect(dups, `дубли id между коллекциями: ${dups.join(', ')}`).toEqual([]);
  });

  it('префиксы id соответствуют коллекциям', () => {
    for (const id of termIds) expect(id).toMatch(/^t-/);
    for (const id of metricIds) expect(id).toMatch(/^m-/);
    for (const id of formulaIds) expect(id).toMatch(/^f-/);
    for (const id of principleIds) expect(id).toMatch(/^p-/);
    for (const id of symptomIds) expect(id).toMatch(/^s-/);
  });
});

describe('справочник: все related/refs резолвятся (нет висячих ссылок)', () => {
  const collections: Array<[string, ReadonlyArray<{ id: string; related?: string[] }>]> = [
    ['REF_TERMS', REF_TERMS],
    ['REF_METRICS', REF_METRICS],
    ['REF_FORMULAS', REF_FORMULAS],
    ['REF_PRINCIPLES', REF_PRINCIPLES],
  ];

  for (const [name, coll] of collections) {
    it(`${name}: каждый related существует в t-/m-/f-/p-/GLOSSARY и не ссылается на себя`, () => {
      for (const e of coll) {
        for (const rid of e.related ?? []) {
          expect(LINKABLE.has(rid), `${name}: ${e.id} → висячая ссылка related "${rid}"`).toBe(true);
          expect(rid, `${name}: ${e.id} ссылается сам на себя`).not.toBe(e.id);
        }
      }
    });
  }

  it('REF_SYMPTOMS: каждый refs существует в t-/m-/f-/p-/GLOSSARY, refs непуст', () => {
    for (const s of REF_SYMPTOMS) {
      expect(s.refs.length, `${s.id}: пустой refs`).toBeGreaterThan(0);
      for (const rid of s.refs) {
        expect(LINKABLE.has(rid), `${s.id} → висячая ссылка refs "${rid}"`).toBe(true);
      }
    }
  });
});

describe('справочник: источники (sources → REF_SOURCES)', () => {
  const withSources: Array<[string, ReadonlyArray<{ id: string; sources: string[]; verify?: boolean }>]> = [
    ['REF_METRICS', REF_METRICS],
    ['REF_FORMULAS', REF_FORMULAS],
    ['REF_PRINCIPLES', REF_PRINCIPLES],
  ];

  for (const [name, coll] of withSources) {
    it(`${name}: каждый sources-id существует в REF_SOURCES`, () => {
      for (const e of coll) {
        for (const sid of e.sources) {
          expect(REF_SOURCES[sid], `${name}: ${e.id} → неизвестный источник "${sid}"`).toBeTruthy();
        }
      }
    });

    it(`${name}: sources пуст ТОЛЬКО при verify: true`, () => {
      for (const e of coll) {
        if (e.sources.length === 0) {
          expect(e.verify, `${name}: ${e.id} без источников и без verify`).toBe(true);
        }
      }
    });
  }
});

describe('справочник: бенчмарки метрик', () => {
  // Детальную проверку правила держит metrics.test.ts («бенчмарк: (year + sourceId)
  // ИЛИ contextDependent ИЛИ verify») — здесь короткая кросс-сверка + резолв sourceId.
  // Ф53: клауза `|| m.verify === true` снята и здесь — мутация показала, что на
  // ней не держалась ни одна метрика из 104, а смысл флага («НЕ сверено») делал
  // её приёмом «долг вместо источника». Подробности — в metrics.test.ts.
  it('benchmark: (year+sourceId) ИЛИ contextDependent; sourceId резолвится', () => {
    for (const m of REF_METRICS) {
      const b = m.benchmark;
      if (!b) continue;
      const dated = typeof b.year === 'number' && typeof b.sourceId === 'string';
      const ok = dated || b.contextDependent === true;
      expect(ok, `${m.id}: бенчмарк без (year+sourceId) и без contextDependent`).toBe(true);
      if (b.sourceId) {
        expect(REF_SOURCES[b.sourceId], `${m.id}: benchmark.sourceId "${b.sourceId}" не в REF_SOURCES`).toBeTruthy();
      }
    }
  });
});

describe('справочник: покрытие групп/категорий из types.ts', () => {
  it('каждая категория METRIC_CATEGORIES покрыта хотя бы одной метрикой', () => {
    for (const c of METRIC_CATEGORIES) {
      expect(REF_METRICS.some((m) => m.category === c), `категория метрик "${c}" пуста`).toBe(true);
    }
  });

  it('каждая группа TERM_GROUPS покрыта хотя бы одним термином', () => {
    for (const g of TERM_GROUPS) {
      expect(REF_TERMS.some((t) => t.group === g), `группа терминов "${g}" пуста`).toBe(true);
    }
  });

  it('каждая группа PRINCIPLE_GROUPS покрыта хотя бы одним принципом', () => {
    for (const g of PRINCIPLE_GROUPS) {
      expect(REF_PRINCIPLES.some((p) => p.group === g), `группа принципов "${g}" пуста`).toBe(true);
    }
  });
});

/**
 * Счётчики-якоря. Числа — ЗАМЕР, а не план: до Ф46 корпус покрывал разделы 1–5
 * (95/79/28/38/10/46), Ф46 добавила раздел 6 (SPC, запасы, ЛП, ToC-процедура,
 * финансы операций, стыки дисциплин) и довела их до чисел ниже.
 */
describe('справочник: счётчики-якоря (фактические числа корпуса)', () => {
  /*
   * Ф53 (2026-08-11): +4 термина / +1 метрика / +1 формула / +2 принципа /
   * +2 симптома / +1 источник — раздел 8 корпуса (узел-задержка). Прибавка
   * заведена не «для полноты», а по ЗАМЕРУ: грепом по этой папке до Ф53 по
   * узлу-задержке было 0 карточек всех пяти видов, при том что физика
   * (`TransitCfg`/`TransitMetrics`, `mgInfinity`) уже стояла в движке.
   */
  // С2 (06.11): +11 терминов / +3 формулы / +6 принципов / +7 симптомов / +1 источник (ops-tool) — раздел 9 корпуса (механизмы инструмента).
  // П2 (22.11): +10 терминов / +4 формулы / +4 принципа / +5 симптомов — раздел 11 корпуса (механики процесса П2).
  it('REF_TERMS === 207 (95 из §3 + 69 из §6 + 16 из §7 + 5 из §8 + 12 из §9 + 10 из §11)', () => { expect(REF_TERMS.length).toBe(207); }); // С4 (06.11): +t-findings-money
  it('REF_METRICS === 104 (79 из §1 + 24 из §6 + 1 из §8)', () => { expect(REF_METRICS.length).toBe(104); });
  it('REF_FORMULAS === 71 (28 из §2 + 27 из §6 + 7 из §7 + 2 из §8 + 3 из §9 + 4 из §11)', () => { expect(REF_FORMULAS.length).toBe(71); });
  // С3 (06.11): +16 принципов / +5 симптомов / +18 источников — раздел 10 корпуса (ТРИЗ и методы решения задач).
  it('REF_PRINCIPLES === 96 (38 из §4 + 27 из §6 + 3 из §7 + 2 из §8 + 6 из §9 + 16 из §10 + 4 из §11)', () => { expect(REF_PRINCIPLES.length).toBe(96); });
  it('REF_SYMPTOMS === 57 (10 из §«симптом→теория» + 22 из §6.9 + 6 из §7 + 2 из §8 + 7 из §9.10 + 5 из §10.8 + 5 из §11.6)', () => { expect(REF_SYMPTOMS.length).toBe(57); });
  /*
   * Ф52 п.7 (2026-08-10): +6 источников по находкам аудита атрибуций. Каждый
   * заведён не «для полноты», а потому что КОНКРЕТНАЯ карточка ссылалась не туда:
   * goldratt-fox-race-1986 (DBR приписан «The Goal»), gale-kuhn-tucker-1951
   * (двойственность ЛП приписана Дантцигу), leroy-simons-2010 (обратный манёвр
   * Конвея стоял без автора), brooks-1975 / parkinson-1955 / ohno-tps (у трёх
   * законов не было ни года, ни источника).
   */
  it('REF_SOURCES === 79 ключей (46 из §5 + 19 из §6.7 + nist-ehandbook из Ф46 + 5 из §7 + 6 из Ф52 п.7 + takacs-1962 из §8 + ops-engine из С1 + 18 из §10 + ops-tool из С2)', () => { expect(Object.keys(REF_SOURCES).length).toBe(98); });
});

/**
 * Ф46-долг: статус ПРОВЕРКИ источника ведётся явно. «Источник указан» ≠ «источник
 * проверен»: веб-сверка атрибуций 2026-07-29 опровергла 5 утверждений из 43.
 * Числа ниже — ЗАМЕР на 2026-07-30 (кто primary — см. verifiedClaim каждого).
 */
describe('справочник: статусы проверки источников (Ф46)', () => {
  it('у КАЖДОГО источника есть verified и непустой verifiedClaim', () => {
    for (const [key, s] of Object.entries(REF_SOURCES)) {
      expect(['primary', 'secondary', 'unverified'], key).toContain(s.verified);
      expect(s.verifiedClaim.trim().length, `${key}: пустой verifiedClaim`).toBeGreaterThan(20);
    }
  });

  /**
   * Ф52 добавила 5 источников §7 и НЕ улучшила статистику даром: primary +1
   * (`aws-sqs-dlq` — страница открыта, цитаты дословные), secondary +4
   * (Cobham, Kleinrock, Nelson–Tantawi — платные и НЕ читались; Brooker —
   * открыт, но псевдокод на нём картинками). Число unverified не изменилось:
   * ни одна новая карточка не заведена «по памяти» без маршрута подтверждения.
   */
  /**
   * ПЕРЕЗАМЕР 2026-08-10 (Ф52 п.7). Было 8 / 28 / 35, стало 8 / 40 / 29.
   * primary НЕ вырос ни на одну запись — и это осознанно: аудит Ф52 читал
   * веб-страницы, издательские аннотации и открытые PDF, а не бумагу, поэтому его
   * находки дают ровно `secondary`. Ставить `primary` по чужому отчёту значило бы
   * заверять чтение, которого этот прогон не делал.
   * Сдвиг unverified 35 → 29 (шесть закрытых долгов) плюс шесть НОВЫХ источников,
   * все заведены сразу как `secondary`.
   */
  /**
   * ПЕРЕЗАМЕР 2026-08-11 (Ф53, раздел 8). Было 8 / 40 / 29, стало 8 / 41 / 29.
   * Единственный новый источник `takacs-1962` заведён сразу `secondary`:
   * бумажная книга не читалась, сверена только библиографическая запись по
   * каталогу и рецензии. Ставить `primary` по каталожной карточке значило бы
   * заверять чтение, которого этот прогон не делал.
   */
  // С1 (06.11): +1 primary — `ops-engine` (внутренний: движок, сверка — тест ядра с независимым маршрутом)
  // С3 (06.11): +18 secondary — источники раздела 10 сверены ТОЛЬКО по вторичным веб-источникам (первоисточники не открывались)
  // С2 (06.11): +1 primary — `ops-tool` (внутренний: калибровка и проверка на прошлом, сверка — тесты логики приложения)
  it('замер: 10 primary / 59 secondary / 29 unverified', () => {
    const n = (v: string) => Object.values(REF_SOURCES).filter((s) => s.verified === v).length;
    expect({ primary: n('primary'), secondary: n('secondary'), unverified: n('unverified') })
      .toEqual({ primary: 10, secondary: 59, unverified: 29 });
  });

  it('primary обязан нести ЛОКАТОР (страница/раздел/уравнение/имя функции), а не «наверное верно»', () => {
    // С2 (06.11): + apps/web/src/ — локатор внутреннего источника ops-tool (код инструмента лежит в приложении, не в packages/)
    const LOCATOR = /(§|с\.\s?\d|pp?\.\s?\d|Appendix|Section|гл\.|уравн|packages\/|apps\/web\/src\/|\.htm|\.pdf|oee\.com|sre\.google)/;
    for (const s of Object.values(REF_SOURCES)) {
      if (s.verified !== 'primary') continue;
      expect(LOCATOR.test(s.verifiedClaim), `${s.id}: primary без локатора в verifiedClaim`).toBe(true);
    }
  });

  it('🔴 страж находки: цитата Эшби не должна вернуться к «absorb variety»', () => {
    // Сверка 2026-07-30 по §11/7 с. 206: у Эшби «variety can destroy variety».
    expect(REF_SOURCES['ashby-1956']!.note).toContain('variety can destroy variety');
    expect(REF_SOURCES['ashby-1956']!.verified).toBe('primary');
  });
});

describe('справочник: нет невидимых символов (U+2028/2029/200B/FEFF)', () => {
  const INVISIBLE = /[\u2028\u2029\u200B\uFEFF]/;

  /** Рекурсивно собирает все строковые значения объекта с путями. */
  const collectStrings = (obj: unknown, path: string, out: Array<[string, string]>): void => {
    if (typeof obj === 'string') { out.push([path, obj]); return; }
    if (Array.isArray(obj)) { obj.forEach((v, i) => collectStrings(v, `${path}[${i}]`, out)); return; }
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) collectStrings(v, `${path}.${k}`, out);
    }
  };

  const roots: Array<[string, unknown]> = [
    ['REF_TERMS', REF_TERMS],
    ['REF_METRICS', REF_METRICS],
    ['REF_FORMULAS', REF_FORMULAS],
    ['REF_PRINCIPLES', REF_PRINCIPLES],
    ['REF_SYMPTOMS', REF_SYMPTOMS],
    ['REF_SOURCES', REF_SOURCES],
  ];

  for (const [name, root] of roots) {
    it(`${name}: все строковые поля чисты`, () => {
      const strings: Array<[string, string]> = [];
      collectStrings(root, name, strings);
      expect(strings.length, `${name}: не собрано ни одной строки — сломан обход`).toBeGreaterThan(0);
      for (const [path, s] of strings) {
        const m = INVISIBLE.exec(s);
        expect(
          m,
          `${path}: невидимый символ U+${m?.[0]?.codePointAt(0)?.toString(16).toUpperCase()} в "${s.slice(0, 60)}"`,
        ).toBeNull();
      }
    });
  }
});
