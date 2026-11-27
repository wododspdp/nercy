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
 * Cross-collection integrity of the reference.
 * The collections were filled in independently, with refs/related guessed by
 * convention — this test ENFORCES that no link dangles, ids are globally
 * unique, and strings carry no invisible characters.
 */

// ── combined id sets ──────────────────────────────────────────────────────
const termIds = REF_TERMS.map((e) => e.id);
const metricIds = REF_METRICS.map((e) => e.id);
const formulaIds = REF_FORMULAS.map((e) => e.id);
const principleIds = REF_PRINCIPLES.map((e) => e.id);
const symptomIds = REF_SYMPTOMS.map((e) => e.id);
const glossaryIds = GLOSSARY.map((e) => e.id);
const sourceKeys = Object.keys(REF_SOURCES);

/** All ids of all collections (including source keys) — for global uniqueness. */
const ALL_IDS = [
  ...termIds, ...metricIds, ...formulaIds, ...principleIds, ...symptomIds,
  ...glossaryIds, ...sourceKeys,
];

/** The set that related/refs must resolve into: t-/m-/f-/p-/GLOSSARY. */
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
  // The detailed check of the rule lives in metrics.test.ts (benchmark: (year + sourceId)
  // OR contextDependent) — here is a short cross-check + sourceId resolution.
  // The `|| m.verify === true` clause is removed here as well: mutation showed that
  // not one of the 104 metrics depended on it, and since the flag means "NOT verified",
  // it let a debt stand in for a source. Details are in metrics.test.ts.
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
 * Anchor counters. The numbers are a MEASUREMENT, not a plan: the corpus first
 * covered sections 1–5 (95/79/28/38/10/46); section 6 (SPC, inventory, LP, the
 * ToC procedure, operations finance, cross-discipline joints) and later
 * sections brought them to the numbers below.
 */
describe('справочник: счётчики-якоря (фактические числа корпуса)', () => {
  /*
   * Corpus section 8 (delay node) added 4 terms / 1 metric / 1 formula /
   * 2 principles / 2 symptoms / 1 source. It was added by MEASUREMENT, not "for
   * completeness": this folder had 0 cards of all five kinds on the delay node,
   * although the physics (`TransitCfg`/`TransitMetrics`, `mgInfinity`) was
   * already in the engine.
   */
  // Corpus section 9 (tool mechanisms): +11 terms / +3 formulas / +6 principles / +7 symptoms / +1 source (ops-tool).
  // Corpus section 11 (process mechanics): +10 terms / +4 formulas / +4 principles / +5 symptoms.
  it('REF_TERMS === 207 (95 из §3 + 69 из §6 + 16 из §7 + 5 из §8 + 12 из §9 + 10 из §11)', () => { expect(REF_TERMS.length).toBe(207); }); // includes t-findings-money
  it('REF_METRICS === 104 (79 из §1 + 24 из §6 + 1 из §8)', () => { expect(REF_METRICS.length).toBe(104); });
  it('REF_FORMULAS === 71 (28 из §2 + 27 из §6 + 7 из §7 + 2 из §8 + 3 из §9 + 4 из §11)', () => { expect(REF_FORMULAS.length).toBe(71); });
  // Corpus section 10 (TRIZ and problem-solving methods): +16 principles / +5 symptoms / +18 sources.
  it('REF_PRINCIPLES === 96 (38 из §4 + 27 из §6 + 3 из §7 + 2 из §8 + 6 из §9 + 16 из §10 + 4 из §11)', () => { expect(REF_PRINCIPLES.length).toBe(96); });
  it('REF_SYMPTOMS === 57 (10 из §«симптом→теория» + 22 из §6.9 + 6 из §7 + 2 из §8 + 7 из §9.10 + 5 из §10.8 + 5 из §11.6)', () => { expect(REF_SYMPTOMS.length).toBe(57); });
  /*
   * Six sources were added from the findings of the attribution audit. Each one
   * exists not "for completeness" but because a SPECIFIC card pointed to the
   * wrong place: goldratt-fox-race-1986 (DBR was attributed to "The Goal"),
   * gale-kuhn-tucker-1951 (LP duality was attributed to Dantzig),
   * leroy-simons-2010 (Conway's inverse manoeuvre had no author),
   * brooks-1975 / parkinson-1955 / ohno-tps (three laws had neither year nor source).
   */
  it('REF_SOURCES === 79 ключей (46 из §5 + 19 из §6.7 + nist-ehandbook из Ф46 + 5 из §7 + 6 из Ф52 п.7 + takacs-1962 из §8 + ops-engine из С1 + 18 из §10 + ops-tool из С2)', () => { expect(Object.keys(REF_SOURCES).length).toBe(98); });
});

/**
 * The VERIFICATION status of a source is tracked explicitly. "A source is
 * given" ≠ "the source is verified": a web check of attributions disproved 5
 * claims out of 43. The numbers below are a MEASUREMENT (who is primary — see
 * each source's verifiedClaim).
 */
describe('справочник: статусы проверки источников (Ф46)', () => {
  it('у КАЖДОГО источника есть verified и непустой verifiedClaim', () => {
    for (const [key, s] of Object.entries(REF_SOURCES)) {
      expect(['primary', 'secondary', 'unverified'], key).toContain(s.verified);
      expect(s.verifiedClaim.trim().length, `${key}: пустой verifiedClaim`).toBeGreaterThan(20);
    }
  });

  /**
   * The five §7 sources did not improve the statistics for free: primary +1
   * (`aws-sqs-dlq` — the page was opened, the quotes are verbatim), secondary +4
   * (Cobham, Kleinrock, Nelson–Tantawi — paywalled and NOT read; Brooker — open,
   * but its pseudocode is in images). The unverified count did not change: no
   * new card was added "from memory" without a confirmation route.
   */
  /**
   * After the attribution audit the split went from 8 / 28 / 35 to 8 / 40 / 29.
   * primary did NOT grow by a single entry, deliberately: the audit read web
   * pages, publisher abstracts and open PDFs, not the printed sources, so its
   * findings yield exactly `secondary`. Marking `primary` from someone else's
   * report would certify a reading that was never done.
   * unverified went 35 → 29 (six debts closed), plus six NEW sources, all added
   * as `secondary` from the start.
   */
  /**
   * With section 8 the split went from 8 / 40 / 29 to 8 / 41 / 29.
   * The only new source, `takacs-1962`, was added as `secondary`: the printed
   * book was not read, only the bibliographic record was checked against a
   * catalogue and reviews. Marking `primary` from a catalogue card would certify
   * a reading that was never done.
   */
  // +1 primary — `ops-engine` (internal: the engine; verified by a core test with an independent route)
  // +18 secondary — section 10 sources were checked ONLY against secondary web sources (the primary sources were not opened)
  // +1 primary — `ops-tool` (internal: calibration and backtest; verified by the application logic tests)
  it('замер: 10 primary / 59 secondary / 29 unverified', () => {
    const n = (v: string) => Object.values(REF_SOURCES).filter((s) => s.verified === v).length;
    expect({ primary: n('primary'), secondary: n('secondary'), unverified: n('unverified') })
      .toEqual({ primary: 10, secondary: 59, unverified: 29 });
  });

  it('primary обязан нести ЛОКАТОР (страница/раздел/уравнение/имя функции), а не «наверное верно»', () => {
    // apps/web/src/ is the locator of the internal ops-tool source (the tool code lives in the app, not in packages/)
    const LOCATOR = /(§|с\.\s?\d|pp?\.\s?\d|Appendix|Section|гл\.|уравн|packages\/|apps\/web\/src\/|\.htm|\.pdf|oee\.com|sre\.google)/;
    for (const s of Object.values(REF_SOURCES)) {
      if (s.verified !== 'primary') continue;
      expect(LOCATOR.test(s.verifiedClaim), `${s.id}: primary без локатора в verifiedClaim`).toBe(true);
    }
  });

  it('🔴 страж находки: цитата Эшби не должна вернуться к «absorb variety»', () => {
    // Checked against §11/7 p. 206: Ashby has "variety can destroy variety".
    expect(REF_SOURCES['ashby-1956']!.note).toContain('variety can destroy variety');
    expect(REF_SOURCES['ashby-1956']!.verified).toBe('primary');
  });
});

describe('справочник: нет невидимых символов (U+2028/2029/200B/FEFF)', () => {
  const INVISIBLE = /[\u2028\u2029\u200B\uFEFF]/;

  /** Recursively collects all string values of an object with their paths. */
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
