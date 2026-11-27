import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { REF_PRINCIPLES } from './principles.js';
import { REF_SOURCES } from './ref-sources.js';

/**
 * LOCK: THE CORPUS AND THE CODE DO NOT DIVERGE.
 *
 * The measurement this lock was written for. The header of `principles.ts`
 * declares: "Data STRICTLY from the corpus; quotations verbatim". The corpus
 * (docs/reference/corpus.md) is the declared SOURCE OF TRUTH. But only a human
 * compared them — and this is what happened:
 *
 *   • The Western Electric rule was fixed in `principles.ts` ("TWO of three
 *     beyond 2σ") and locked by a test. In corpus.md §4.5 the distortion "THREE
 *     of four closer to the limit than 2 sigma" lived on for a long time.
 *   • Worse: all that time corpus.md §6.1.4 claimed "a bug ALREADY CLOSED in
 *     §4.5" — the corpus testified to its own fix, which never happened.
 *   • The other side of the same gap: a comment in `principles.ts` at Ashby
 *     claimed "the corpus carries the old wording", although corpus.md §4.6 had
 *     already been fixed. The comment went stale, not the corpus.
 *
 * None of the three could be caught by any existing test: they all read ONLY
 * the TypeScript collections, and corpus.md does not exist for them. Any
 * corpus→code regeneration would have resurrected the distortion in code where
 * it had already been fixed.
 *
 * So the lock reads the REAL corpus file (as engine-coverage.test.ts does with
 * the engine sources) and holds three things:
 *   1. the corpus contains NO retired distortions (anti-pattern guard);
 *   2. the canon present in code is PHYSICALLY present in the corpus;
 *   3. the corpus does not tell of fixes it does not contain.
 *
 * Mutations that must break it: put "Три из четырёх" back into corpus.md; put
 * it back into principles.ts; fix the corpus but not the code (or vice versa);
 * put the phrase "already closed in §4.5" back into §6.1.4; bring back "30(8)".
 */

const CORPUS: string = readFileSync(
  fileURLToPath(new URL('../../../../docs/reference/corpus.md', import.meta.url)),
  'utf8',
);

const principle = (id: string): { statement: string; author: string; sources: string[] } => {
  const p = REF_PRINCIPLES.find((x) => x.id === id);
  expect(p, `нет принципа ${id}`).toBeDefined();
  return p!;
};

describe('корпус ↔ код: файл корпуса реально прочитан', () => {
  it('corpus.md найден и не пуст (иначе все проверки ниже — фикция)', () => {
    expect(CORPUS.length).toBeGreaterThan(10_000);
    expect(CORPUS).toContain('## Раздел 4. КАТАЛОГ ПРИНЦИПОВ И ЗАКОНОВ');
  });
});

describe('корпус ↔ код: правила детекции Western Electric (§4.5)', () => {
  /*
   * The distortion lived in the corpus PRECISELY because nobody compared it with
   * the code: the guard `not.toContain('Три из четырёх')` in principles.test.ts
   * protected only the TypeScript string.
   */
  it('🔴 страж: «Три из четырёх» не должно быть НИ в корпусе, НИ в коде', () => {
    /*
     * Repository convention (established in corpus §6.1.4 and principles.test.ts):
     * the retired error may be NAMED only with the upper-case "ТРИ из четырёх". The
     * capitalized form "Три из четырёх" is the form of an ASSERTION, and the guards
     * catch it. So the §4.5 text that discusses the history of the bug does not
     * fail the test, while putting the rule back into the list does.
     */
    expect(CORPUS, 'corpus.md снова несёт искажение WECO').not.toContain('Три из четырёх');
    expect(CORPUS).not.toContain('три из четырёх подряд');
    expect(principle('p-wheeler-detection-rules').statement).not.toContain('Три из четырёх');
    // and the §4.5 rule list itself does not contain the wording in any letter case
    const s45 = CORPUS.slice(CORPUS.indexOf('### 4.5 '), CORPUS.indexOf('### 4.6 '));
    expect(s45.length, 'раздел §4.5 не найден — срез пуст, проверка была бы фикцией').toBeGreaterThan(500);
    expect(s45.split('\n')[1], 'строка правил §4.5').not.toMatch(/[ТтT]ри из четырёх/);
  });

  it('канон «Две из трёх … 2 сигма» стоит и в корпусе, и в карточке', () => {
    expect(CORPUS, 'в corpus.md §4.5 нет канонической формулировки').toContain(
      'Две из трёх подряд по одну сторону и дальше 2 сигма',
    );
    expect(principle('p-wheeler-detection-rules').statement).toContain(
      'Две из трёх подряд по одну сторону и дальше 2 сигма',
    );
  });

  it('правило run — восемь точек (девять — набор Нельсона) в обоих местах', () => {
    expect(CORPUS).toContain('Восемь точек подряд по одну сторону');
    expect(principle('p-wheeler-detection-rules').statement).toContain('Восемь точек подряд по одну сторону');
    expect(principle('p-wheeler-detection-rules').statement).not.toContain('Девять точек');
  });

  it('атрибуция правил — Western Electric, и корпус называет того же автора', () => {
    const p = principle('p-wheeler-detection-rules');
    expect(p.author).toContain('Western Electric');
    expect(p.sources).toContain('western-electric-1956');
    // and corpus §4.5 names the same handbook as the source, not Understanding Variation
    expect(CORPUS).toContain('Источник: Western Electric Co., *Statistical Quality Control Handbook* (1956)');
  });

  it('🔴 корпус не рассказывает о починке, которой в нём нет', () => {
    /*
     * corpus.md long claimed "a historical corpus bug ALREADY CLOSED in §4.5"
     * without being checked against §4.5. The lock forbids exactly that construction.
     */
    expect(CORPUS, 'в корпусе снова стоит непроверенное «уже закрытый в §4.5»').not.toContain(
      'уже закрытый в §4.5',
    );
  });
});

describe('корпус ↔ код: цитата Эшби (§4.6)', () => {
  it('дословная формулировка Эшби есть и в корпусе, и в карточке', () => {
    expect(CORPUS).toContain('variety can destroy variety');
    expect(principle('p-requisite-variety').statement).toContain('variety can destroy variety');
  });

  it('страж: «absorb variety» не возвращается ни в корпус как цитата, ни в карточку', () => {
    // In the corpus the phrase is allowed ONLY with a note that it is NOT an Ashby quotation.
    expect(CORPUS).toContain('Ходовое «Only variety can absorb variety» — управленческий пересказ');
    expect(principle('p-requisite-variety').statement).not.toContain('absorb');
  });
});

describe('корпус ↔ код: Factory Physics (§4.1)', () => {
  it('закон сохранения материала: канон в обоих местах, «вход = выход + накопление» — нигде', () => {
    /*
     * The former wording put into the law exactly what the law excludes:
     * accumulation is a sign of an UNSTABLE system, while the law asserts equal rates.
     */
    expect(CORPUS).toContain('less any yield loss, plus any parts production within the system');
    expect(principle('p-law-of-conservation-of-material').statement).toContain(
      'less any yield loss, plus any parts production within the system',
    );
    expect(CORPUS).not.toContain('**Law of Conservation of Material**: в стабильной системе вход = выход + накопление');
    expect(principle('p-law-of-conservation-of-material').statement).not.toContain('вход = выход + накопление');
  });

  it('«Law of Bottlenecks»: имени закона нет ни в корпусе как закона, ни в атрибуции карточки', () => {
    const p = principle('p-law-of-bottlenecks');
    expect(p.author).not.toBe('Hopp & Spearman');
    expect(p.author).toContain('НЕ найдено');
    expect(p.sources, 'атрибуция к factory-physics должна быть снята').toEqual([]);
    expect(CORPUS).toContain('«Law of Bottlenecks» — закона с таким именем у Hopp & Spearman НЕ НАЙДЕНО');
  });

  it('закон загрузки несёт оговорку ceteris paribus (без неё он неверен)', () => {
    expect(principle('p-law-of-utilization').statement).toContain('without making any other changes');
    expect(CORPUS).toContain('without making any other changes');
  });
});

describe('корпус ↔ код: Drum-Buffer-Rope (§4.2)', () => {
  it('DBR атрибутирован «The Race» (1986), а не «The Goal» (1984)', () => {
    const p = principle('p-drum-buffer-rope');
    expect(p.sources).toContain('goldratt-fox-race-1986');
    expect(REF_SOURCES['goldratt-fox-race-1986']!.label).toContain('The Race');
    expect(CORPUS).toContain('Goldratt & Fox, *The Race*, North River Press, 1986');
  });
});

/**
 * LOCKS ON RETIRED ATTRIBUTIONS.
 *
 * These findings live only in code, not in the corpus, so there is nothing to
 * compare with corpus.md — but without a lock any later edit would silently
 * bring back "how it was". Each `it` below corresponds to one audit finding
 * and turns red exactly when it returns.
 */
describe('Ф52: приписанное не тому автору снято и не возвращается', () => {
  it('двойственность ЛП — не Дантциг (он автор симплекс-метода)', () => {
    const p = principle('p-lp-duality');
    expect(p.author, 'двойственность снова приписана Дантцигу').not.toContain('Dantzig');
    expect(p.author).toContain('von Neumann');
    expect(p.author).toContain('Gale, Kuhn & Tucker');
    expect(p.sources).toContain('gale-kuhn-tucker-1951');
  });

  it('обратный манёвр Конвея — LeRoy & Simons (2010), а не «без автора»', () => {
    const p = principle('p-reverse-conway');
    expect(p.author).toContain('LeRoy');
    expect(p.sources).toContain('leroy-simons-2010');
    expect(p.sources.length, 'источник снова потерян').toBeGreaterThan(0);
  });

  it('законы Брукса, Паркинсона и семь муда больше не висят без источника', () => {
    for (const [id, src] of [
      ['p-brooks', 'brooks-1975'],
      ['p-parkinson', 'parkinson-1955'],
      ['p-muda', 'ohno-tps'],
    ] as const) {
      expect(principle(id).sources, `${id}: источник снова снят`).toContain(src);
      expect(REF_SOURCES[src], `${src}: запись источника исчезла`).toBeTruthy();
    }
    // the eighth waste is NOT Ohno's, and the card must say so
    expect(principle('p-muda').statement).toContain('Восьмая потеря');
  });

  it('локатор Understanding Variation помечен как непригодный для правил детекции', () => {
    const s = REF_SOURCES['wheeler-uv']!;
    expect(s.note, 'снова читается как источник правил детекции').toContain('Как ЛОКАТОР правил детекции не годится');
    expect(s.verified).toBe('unverified');
  });

  it('Hillier & Lieberman: двойственность — гл. 6, чувствительность — гл. 7, а не гл. 3', () => {
    const note = REF_SOURCES['hillier-lieberman']!.note ?? '';
    expect(note).toContain('гл. 6');
    expect(note).toContain('гл. 7');
    expect(REF_SOURCES['hillier-lieberman']!.label, 'метка снова сводит книгу к гл. 3').not.toContain('(гл. 3)');
  });

  it('DORA 2024: «39 000» больше не выдаётся за выборку отчёта', () => {
    const s = REF_SOURCES['dora-2024']!;
    expect(s.label, 'снова «>39 000 респондентов»').not.toContain('>39 000 респондентов');
    expect(s.label).toContain('накопительно');
    expect(s.note).toContain('около 3 000');
  });

  it('Forbes про OTIF: «3% COGS» и «prepaid» отвязаны от статьи', () => {
    const note = REF_SOURCES['forbes-otif-2024']!.note ?? '';
    expect(note).toContain('НЕ является источником');
    expect(note).toContain('0.16%');
  });

  it('Western Electric: выдуманный локатор «§B-6» убран из метки', () => {
    expect(REF_SOURCES['western-electric-1956']!.label, 'вернулось необоснованное «§B-6»').not.toContain('§B-6');
  });

  it('❓ нечем подтвердить → карточка НЕСЁТ verify (бейдж долга), а не молчит', () => {
    /*
     * IMPORTANT: field semantics. `verify: true` in this project means "NOT
     * verified" (types.ts: an unverified corpus field; the UI draws a warning
     * [verify] badge; integrity.test requires it on cards without sources). So
     * entries whose attribution the audit could NOT confirm must HAVE the flag —
     * removing it would hide the debt, not close it.
     */
    for (const id of [
      'p-elevation-hits-migration',
      'p-subordination-buys-inventory-not-output',
      'p-buffer-needs-protective-capacity',
      'p-capability-requires-stability',
      'p-short-vs-long-sigma',
      'p-law-of-bottlenecks',
    ]) {
      const p = REF_PRINCIPLES.find((x) => x.id === id);
      expect(p?.verify, `${id}: снят флаг долга у неподтверждённой атрибуции`).toBe(true);
    }
  });
});

describe('корпус ↔ код: выпуск Luebbe & Finch — один номер во всех местах', () => {
  /*
   * An external check (Crossref, DOI 10.1080/00207549208942967) gives 30(6).
   * "30(8)" lived in four repository documents while the card carried the right
   * issue number — exactly the class of divergence this file is meant to catch.
   */
  it('в корпусе только 30(6); «30(8)» не встречается', () => {
    expect(CORPUS).toContain('IJPR 30(6):1471–1478, 1992');
    expect(CORPUS, 'в корпусе снова появился неверный номер выпуска').not.toContain('30(8)');
  });

  it('метка источника в коде даёт тот же номер выпуска', () => {
    expect(REF_SOURCES['luebbe-finch-1992']!.label).toContain('30(6):1471–1478');
    expect(REF_SOURCES['luebbe-finch-1992']!.label).not.toContain('30(8)');
  });
});

describe('корпус ↔ код: условие дороги (§8.1, §8.8; С1 06.11)', () => {
  it('«ожидание на дороге ≡ 0» везде с условием «без партии-рейса и без вместимости места»', () => {
    const COND = 'без партии-рейса и без вместимости места';
    // the condition is stated in §8.1 itself (where "Wq ≡ 0" is), not only in the §8.8 pitfalls
    const s81 = CORPUS.slice(CORPUS.indexOf('## 8.1 '), CORPUS.indexOf('## 8.2 '));
    expect(s81.length, '§8.1 не найден — срез пуст').toBeGreaterThan(500);
    expect(s81.replace(/\s+/g, ' ')).toContain(COND);
    expect(principle('p-a-road-creates-no-queue').statement).toContain('без партии-рейса и без вместимости места');
    expect(CORPUS.replace(/\s+/g, ' '), 'старое «физики партий в движке нет» вернулось').not.toContain('физики партий в движке нет');
    expect(CORPUS.replace(/\s+/g, ' ')).toContain('физики ПЕРЕНАЛАДКИ в движке нет');
    expect(CORPUS).toContain('## 8.8 Рейс и место');
  });
});

describe('корпус ↔ код: раздел 10 — ТРИЗ и методы решения задач (С3 06.11)', () => {
  const s10 = CORPUS.slice(CORPUS.indexOf('# Раздел 10. '));
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  const card = (id: string) => {
    const p = REF_PRINCIPLES.find((x) => x.id === id);
    expect(p, `нет принципа ${id}`).toBeDefined();
    return p!;
  };

  it('раздел 10 есть в корпусе (иначе срезы ниже — фикция)', () => {
    expect(CORPUS.indexOf('# Раздел 10. '), 'нет раздела 10').toBeGreaterThan(0);
    expect(s10.length).toBeGreaterThan(5000);
  });

  it('корпус первичен: КАЖДАЯ карточка problem-solving и p-pdsa названа в разделе 10 как «карточка `id`»', () => {
    const ids = [...REF_PRINCIPLES.filter((p) => p.group === 'problem-solving').map((p) => p.id), 'p-pdsa'];
    expect(ids.length).toBe(16);
    for (const id of ids) expect(s10, `${id}: карточка есть, а в корпусе §10 её нет`).toContain(`карточка \`${id}\``);
  });

  it('каверза ТРИЗ: техническое противоречие УСТРАНЯЮТ, а не взвешивают — в §10.2 и в карточке', () => {
    const s102 = s10.slice(s10.indexOf('## 10.2 '), s10.indexOf('## 10.3 '));
    expect(s102.length, '§10.2 не найден').toBeGreaterThan(500);
    expect(flat(s102)).toContain('техническое противоречие УСТРАНЯЮТ, а не взвешивают');
    expect(card('p-triz-contradictions').meaning).toContain('техническое противоречие УСТРАНЯЮТ, а не взвешивают');
  });

  it('каверза PDSA: «Деминг придумал PDCA» — неверно; Study ≠ Check — в §10.7.2 и в карточке группы Deming', () => {
    const s = flat(s10.slice(s10.indexOf('### 10.7.2 '), s10.indexOf('### 10.7.3 ')));
    expect(s.length, '§10.7.2 не найден').toBeGreaterThan(300);
    expect(s).toContain('«Деминг придумал PDCA» — неверно');
    expect(s).toContain('Study ≠ Check');
    const p = card('p-pdsa');
    expect(p.meaning).toContain('«Деминг придумал PDCA» — неверно');
    expect(p.meaning).toContain('Study ≠ Check');
    expect(p.group, 'PDSA по плану — в группе Deming').toBe('deming');
    expect(p.author).toContain('Shewhart');
  });
});

describe('ревью С1: безусловное «у дороги нет очереди» не осталось нигде в §8 и в метрике', () => {
  it('заголовок, таблица §8.2, вывод §8.3 и каверза §8.5 — с условием рейса и места', async () => {
    const { REF_METRICS } = await import('./metrics.js');
    const flat = CORPUS.replace(/\s+/g, ' ');
    expect(flat).toContain('дорога, у которой нет очереди (без рейса и без вместимости места — §8.8)');
    expect(flat).toContain('не может: мощности нет предела (место с вместимостью — может, §8.8)');
    expect(flat).toContain('дорога без рейса и без вместимости места не создаёт очереди');
    expect(flat).toContain('пока у места нет вместимости');
    const m = REF_METRICS.find((x) => x.id === 'm-in-transit')!;
    expect(m.trap).toContain('Без рейса и без вместимости места его там нет');
    expect(principle('p-spread-in-transit-is-not-waiting').statement + (REF_PRINCIPLES.find((x) => x.id === 'p-spread-in-transit-is-not-waiting')!.application ?? '')).toContain('без рейса и без вместимости места');
    const { REF_SYMPTOMS } = await import('./symptoms.js');
    expect(REF_SYMPTOMS.find((x) => x.id === 's-transit-spread-mistaken-for-queue')!.hint).toContain('без рейса и без вместимости места');
  });
});

describe('ревью С3: атрибуции ТРИЗ и PDSA', () => {
  it('противоречия: 1956 — только техническое; у карточки нет года 1956 на всю тройку', () => {
    const p = REF_PRINCIPLES.find((x) => x.id === 'p-triz-contradictions')!;
    expect(p.year).toBeUndefined();
    expect(p.author).toContain('техническое противоречие — 1956');
    expect(CORPUS.replace(/\s+/g, ' ')).toContain('В статье 1956 года есть только ТЕХНИЧЕСКОЕ противоречие');
  });
  it('PDSA: «вернул цикл Шухарта», PDSA складывался 1986–1993; след сверки — не Wikipedia PDCA', () => {
    const flat = CORPUS.replace(/\s+/g, ' ');
    expect(flat).not.toContain('Deming в 1986 и 1993 переделал цикл в PDSA');
    expect(flat).toContain('PDSA складывался с 1986 по 1993');
    expect(REF_PRINCIPLES.find((x) => x.id === 'p-pdsa')!.meaning).not.toContain('в 1986 и 1993 переделал');
    for (const id of ['shewhart-1939', 'moen-norman-2010']) {
      expect(REF_SOURCES[id]!.verifiedClaim, id).not.toContain('Сверено по вторичным: https://en.wikipedia.org/wiki/PDCA');
    }
  });
});

describe('корпус ↔ код: раздел 9 — механизмы инструмента (С2 06.11)', () => {
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  const i9 = CORPUS.indexOf('# Раздел 9. ');
  const s9 = i9 >= 0 ? CORPUS.slice(i9, CORPUS.indexOf('# Раздел 10. ')) : '';
  const sub = (a: string, b: string) => flat(s9.slice(s9.indexOf(a), s9.indexOf(b)));

  it('раздел 9 есть и стоит между разделами 8 и 10 (иначе срезы ниже — фикция)', () => {
    expect(i9, 'нет раздела 9').toBeGreaterThan(CORPUS.indexOf('# Раздел 8. '));
    expect(i9).toBeLessThan(CORPUS.indexOf('# Раздел 10. '));
    expect(s9.length).toBeGreaterThan(5000);
  });

  it('корпус первичен: КАЖДАЯ карточка механизмов (термины mechanisms, принципы tool-mechanisms, формулы §9) названа в §9', async () => {
    const { REF_TERMS } = await import('./terms.js');
    const ids = [
      ...REF_TERMS.filter((t) => t.group === 'mechanisms').map((t) => t.id),
      ...REF_PRINCIPLES.filter((p) => p.group === 'tool-mechanisms').map((p) => p.id),
      'f-psa', 'f-erlang-a', 'f-ps-sojourn',
    ];
    expect(ids.length).toBe(21); // includes t-findings-money
    for (const id of ids) expect(s9, `${id}: карточка есть, а в корпусе §9 её нет`).toContain(`\`${id}\``);
  });

  it('канон «скорость не лечит дыру в смене» — в §9.1.1 и в карточке', () => {
    const s = sub('### 9.1.1 ', '## 9.2 ');
    expect(s.length, '§9.1.1 не найден').toBeGreaterThan(300);
    expect(s).toContain('скорость не лечит дыру в смене');
    expect(principle('p-speed-does-not-cure-staffing-gap').statement).toContain('скорость не лечит дыру в смене');
  });

  it('условия PSA — одной формулировкой в §9.3 и в карточке f-psa; порог 10 — тот же, что в analytic', async () => {
    const { REF_FORMULAS } = await import('./formulas.js');
    const s = sub('## 9.3 ', '## 9.4 ');
    expect(s.length, '§9.3 не найден').toBeGreaterThan(500);
    const f = REF_FORMULAS.find((x) => x.id === 'f-psa')!;
    for (const canon of [
      'каждая ступень длиннее 10 средних обслуживаний (d_i·μ ≥ 10)',
      'ни на одной ступени нет перегрузки (ρ_i = λ/(c_i·μ) < 1)',
      'Lq_PSA = Σ Lq_M/M/c(λ, μ, c_i) · d_i / T',
    ]) {
      expect(s, `§9.3: ${canon}`).toContain(canon);
      expect(f.formula + ' ' + f.conditions, `f-psa: ${canon}`).toContain(canon);
    }
    const psaSrc = readFileSync(fileURLToPath(new URL('../../../analytic/src/staffing-psa.ts', import.meta.url)), 'utf8');
    expect(psaSrc, 'порог карточки разошёлся с PSA_MIN_STEP_SERVICES').toContain('export const PSA_MIN_STEP_SERVICES = 10;');
  });

  it('Erlang A и квантили: канон корпуса = карточке', async () => {
    const { REF_FORMULAS } = await import('./formulas.js');
    expect(sub('## 9.5 ', '## 9.6 ')).toContain('P(уход) = θ · Lq / λ');
    expect(REF_FORMULAS.find((x) => x.id === 'f-erlang-a')!.formula).toContain('P(уход) = θ · Lq / λ');
    expect(sub('## 9.4 ', '## 9.5 ')).toContain('Квантили не складываются и не усредняются');
    expect(REF_PRINCIPLES.find((x) => x.id === 'p-quantiles-dont-add')!.ru).toBe('Квантили не складываются и не усредняются');
  });

  it('симптом пика ведёт и на PSA / ловушку усреднения, а подсказка называет условия', async () => {
    const { REF_SYMPTOMS } = await import('./symptoms.js');
    const s = REF_SYMPTOMS.find((x) => x.id === 's-service-overloaded-peak')!;
    expect(s.refs).toEqual(expect.arrayContaining(['f-psa', 'p-average-capacity-hides-the-gap']));
    expect(s.hint).toContain('ρ(t) < 1 на каждой ступени и длинных ступенях');
    expect(flat(s9)).toContain('«сервис захлёбывается в пике» → кроме Erlang C и пулинга — PSA по ступеням');
  });
});

describe('С2 (06.11): каждый новый симптом §9.10 ведёт на СВОЮ карточку', () => {
  /*
   * A mutation removed the ownership principle from the symptom "assigned owners
   * — the queue grew", and the reachability lock stayed green because the same
   * principle is reachable through "people are underloaded". Reachability
   * "somewhere" does not guard that THIS symptom leads to the right card.
   */
  const MUST: Record<string, string[]> = {
    's-idle-people-waiting-clients': ['t-wait-cause', 'p-average-capacity-hides-the-gap', 'p-ownership-unpools-the-queue'],
    's-faster-step-no-gain': ['p-speed-does-not-cure-staffing-gap', 't-wait-cause'],
    's-customers-abandon': ['t-patience', 'f-erlang-a', 'm-abandonment-rate'],
    's-dedicated-queue-grew': ['p-ownership-unpools-the-queue', 't-dedicated-assignment', 't-pooling'],
    's-model-unlike-reality': ['p-backtest-before-calibration', 't-backtest', 't-calibration', 'p-connected-absence-waits-longer'],
    's-step-p95-sum-overstates': ['p-quantiles-dont-add', 't-percentile'],
    's-multitasking-slow': ['t-processor-sharing', 'f-ps-sojourn'],
  };
  it('симптом → свои карточки (а не «достижимо где-то»)', async () => {
    const { REF_SYMPTOMS } = await import('./symptoms.js');
    for (const [id, refs] of Object.entries(MUST)) {
      const s = REF_SYMPTOMS.find((x) => x.id === id);
      expect(s, `нет симптома ${id}`).toBeTruthy();
      expect(s!.refs, id).toEqual(expect.arrayContaining(refs));
    }
  });
});

describe('корпус ↔ код: раздел 11 — механики процесса П2 (22.11)', () => {
  const flat = (s: string) => s.replace(/\s+/g, ' ');
  const i11 = CORPUS.indexOf('# Раздел 11. ');
  const s11 = i11 >= 0 ? CORPUS.slice(i11) : '';
  const sub = (a: string, b: string) => flat(s11.slice(s11.indexOf(a), s11.indexOf(b)));

  it('раздел 11 есть и стоит после раздела 10 (иначе срезы ниже — фикция)', () => {
    expect(i11, 'нет раздела 11').toBeGreaterThan(CORPUS.indexOf('# Раздел 10. '));
    expect(s11.length).toBeGreaterThan(5000);
  });

  it('корпус первичен: КАЖДАЯ карточка П2 (термины process, принципы process-mechanisms, формулы §11) названа в §11', async () => {
    const { REF_TERMS } = await import('./terms.js');
    const ids = [
      ...REF_TERMS.filter((t) => t.group === 'process').map((t) => t.id),
      ...REF_PRINCIPLES.filter((p) => p.group === 'process-mechanisms').map((p) => p.id),
      'f-service-pace-mix', 'f-preemptive-resume-wq', 'f-preemptive-repeat-work', 'f-effective-rho-availability', 'f-availability-mtbf',
    ];
    expect(ids.length).toBe(19);
    for (const id of ids) expect(s11, `${id}: карточка есть, а в корпусе §11 её нет`).toContain(`\`${id}\``);
  });

  it('формулы §11 — одной строкой в корпусе и в карточке', async () => {
    const { REF_FORMULAS } = await import('./formulas.js');
    const f = (id: string) => REF_FORMULAS.find((x) => x.id === id)!.formula;
    expect(sub('## 11.1 ', '## 11.2 ')).toContain('E[S_eff] = E[S] · Σ w_i · f_i');
    expect(f('f-service-pace-mix')).toContain('E[S_eff] = E[S] · Σ w_i · f_i');
    expect(sub('## 11.3 ', '## 11.4 ')).toContain('m/(1 − λ_H·m)');
    expect(f('f-preemptive-repeat-work')).toContain('m/(1 − λ_H·m)');
    expect(sub('## 11.3 ', '## 11.4 ')).toContain('R_k = Σ_{i ≤ k} λ_i·E[S_i²]/2');
    expect(f('f-preemptive-resume-wq')).toContain('R_k = Σ_{i ≤ k} λ_i·E[S_i²]/2');
    expect(sub('## 11.5 ', '## 11.6 ')).toContain('ρ_eff = ρ/A');
    expect(sub('## 11.5 ', '## 11.6 ')).toContain('нужно ρ/A < 1');
    expect(REF_FORMULAS.find((x) => x.id === 'f-effective-rho-availability')!.conditions).toContain('ρ/A < 1, а не ρ < 1');
  });

  it('каверза календаря: праздник выбрасывает спрос, а не переносит — в §11.2 и в карточке', () => {
    expect(sub('## 11.2 ', '## 11.3 ')).toContain('ВЫБРАСЫВАЮТСЯ, а не переносятся');
    expect(principle('p-closed-day-drops-not-shifts').statement).toContain('Праздник в модели убирает спрос, а не переносит его');
  });

  it('§7.7 больше не утверждает «поломок в движке нет», а переналадку между видами работ по-прежнему не обещает', () => {
    const s77 = flat(CORPUS.slice(CORPUS.indexOf('## 7.7 '), CORPUS.indexOf('# Раздел 8. ')));
    expect(s77.length, '§7.7 не найден').toBeGreaterThan(500);
    expect(s77).not.toContain('физики в движке нет — карточку заводить не по чему');
    expect(s77).toContain('С П2.6 физика ЕСТЬ');
    expect(s77).toContain('физики ПЕРЕНАЛАДКИ в движке нет между видами работ');
  });

  it('каждый симптом §11.6 ведёт на СВОИ карточки (а не «достижимо где-то»)', async () => {
    const { REF_SYMPTOMS } = await import('./symptoms.js');
    const MUST: Record<string, string[]> = {
      's-evening-slower': ['t-service-pace', 'f-service-pace-mix'],
      's-backlog-after-holiday': ['t-closed-calendar', 't-finish-queue', 'p-closed-day-drops-not-shifts', 'p-finish-queue-is-overtime'],
      's-urgent-interrupts-routine': ['t-preemptive-repeat', 't-preemption-setup', 'f-preemptive-resume-wq', 'f-preemptive-repeat-work', 'p-repeat-costs-more-than-resume'],
      's-staff-free-no-room': ['t-shared-asset', 't-atomic-seizure', 'p-narrowest-in-set-limits'],
      's-equipment-breaks-down': ['t-asset-failure', 't-planned-maintenance', 'f-availability-mtbf', 'f-effective-rho-availability'],
    };
    for (const [id, refs] of Object.entries(MUST)) {
      const s = REF_SYMPTOMS.find((x) => x.id === id);
      expect(s, `нет симптома ${id}`).toBeTruthy();
      expect(s!.refs, id).toEqual(expect.arrayContaining(refs));
    }
  });
});
