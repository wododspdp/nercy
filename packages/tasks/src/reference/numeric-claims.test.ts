import { describe, it, expect } from 'vitest';
import {
  REF_NUMERIC_CLAIMS, scanNumericTokens, claimKey, isNumericToken,
} from './numeric-claims.js';
import { REF_SOURCES } from './ref-sources.js';
import { REF_FORMULAS } from './formulas.js';
import { REF_METRICS } from './metrics.js';
import { REF_PRINCIPLES } from './principles.js';
import { REF_TERMS } from './terms.js';
import { REF_SYMPTOMS } from './symptoms.js';
import { CLAIM_ROUTES } from './types.js';

/**
 * A LOCK against unverified numbers in the reference.
 *
 * The motive is direct: the project's attribution audit checked 43 claims and
 * DISPROVED 5, and the TDABC example turned out wrong by a factor of five.
 * While "a source is given" counted as "the source is verified", unverified
 * numbers piled up SILENTLY.
 *
 * How the lock works: the scanner itself finds every concrete number in the
 * cards, and EVERY hit must have a registry entry with a confirmation route.
 * A new number in a card without an entry → a red test. The `unverified` route
 * is allowed, but its count is pinned by MEASUREMENT: the debt cannot grow quietly.
 */

// ── Access to cards and fields ────────────────────────────────────────────

const CARDS = new Map<string, unknown>();
for (const coll of [REF_FORMULAS, REF_METRICS, REF_PRINCIPLES, REF_TERMS, REF_SYMPTOMS]) {
  for (const card of coll) CARDS.set(card.id, card);
}

/** Reads a field by a path like `benchmark.value` / `variables[2].meaning`. */
function readField(card: unknown, path: string): unknown {
  let cur: unknown = card;
  for (const part of path.split('.')) {
    const m = /^([A-Za-z]+)((?:\[\d+\])*)$/.exec(part);
    if (!m) return undefined;
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[m[1]!];
    for (const idx of m[2]!.match(/\d+/g) ?? []) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[Number(idx)];
    }
  }
  return cur;
}

/** A key without spaces — so that digit groups like "66 807" cannot be blamed on an invisible space. */
const normKey = (k: string): string => k.replace(/[\s\u00A0]/g, '');  // U+00A0 is written as an ESCAPE, not a literal: an invisible character in a regex gets lost during edits

const scanned = scanNumericTokens();
const scannedKeys = new Set(scanned.map(claimKey));
const registryKeys = REF_NUMERIC_CLAIMS.map(claimKey);

// ── Lock 1: the registry covers EVERY number and contains no junk ─────────

describe('Ф46 замок: каждое число карточки есть в реестре', () => {
  it('ни одного числа БЕЗ записи в реестре (иначе непроверенное копится молча)', () => {
    const known = new Set(registryKeys);
    const missing = scanned.filter((h) => !known.has(claimKey(h)))
      .map((h) => `${claimKey(h)}  ← «${h.context}»`);
    expect(
      missing,
      `числа в карточках без записи в REF_NUMERIC_CLAIMS (${missing.length}):\n${missing.join('\n')}`,
    ).toEqual([]);
  });

  it('в реестре нет записей на числа, которых в карточках уже нет', () => {
    const stale = registryKeys.filter((k) => !scannedKeys.has(k));
    expect(stale, `протухшие записи реестра: ${stale.join(', ')}`).toEqual([]);
  });

  it('ключи реестра уникальны', () => {
    expect(new Set(registryKeys).size).toBe(registryKeys.length);
  });

  it('токен КАЖДОЙ записи реально стоит в этом поле карточки (без веры сканеру)', () => {
    for (const c of REF_NUMERIC_CLAIMS) {
      const card = CARDS.get(c.cardId);
      expect(card, `${c.cardId}: карточки нет`).toBeTruthy();
      const value = readField(card, c.field);
      expect(typeof value, `${claimKey(c)}: поле ${c.field} не строка`).toBe('string');
      expect(
        (value as string).includes(c.token),
        `${claimKey(c)}: токена «${c.token}» нет в поле ${c.field}`,
      ).toBe(true);
      // and the token itself must be what the scanner catches, not an arbitrary substring.
      // The oracle is SHARED with the scanner (isNumericToken): checking only
      // NUMERIC_TOKEN_RE here would guard one of the two notations, and the entry for
      // "≥3" would have to be dropped or rewritten to fit the regex — i.e. the debt
      // would be bent to fit the lock instead of the lock acknowledging it.
      expect(
        isNumericToken(c.token),
        `${claimKey(c)}: «${c.token}» не распознаётся как число`,
      ).toBe(true);
    }
  });
});

// ── Lock 2: the confirmation route must be real ──────────────────────────

describe('Ф46 замок: маршрут подтверждения не декоративен', () => {
  it('route из CLAIM_ROUTES, evidence непустая', () => {
    for (const c of REF_NUMERIC_CLAIMS) {
      expect(CLAIM_ROUTES, `${claimKey(c)}: неизвестный маршрут`).toContain(c.route);
      expect(c.evidence.trim().length, `${claimKey(c)}: пустая evidence`).toBeGreaterThan(20);
    }
  });

  it('route primary: источник существует, помечен primary и указан в sources карточки', () => {
    for (const c of REF_NUMERIC_CLAIMS.filter((x) => x.route === 'primary')) {
      const s = c.sourceId ? REF_SOURCES[c.sourceId] : undefined;
      expect(s, `${claimKey(c)}: primary без резолвящегося sourceId`).toBeTruthy();
      expect(s!.verified, `${claimKey(c)}: источник ${c.sourceId} не помечен primary`).toBe('primary');
      const cardSources = (readField(CARDS.get(c.cardId), 'sources') ?? []) as string[];
      expect(
        cardSources.includes(c.sourceId!),
        `${claimKey(c)}: ${c.sourceId} не указан в sources карточки — атрибуция висит в воздухе`,
      ).toBe(true);
    }
  });

  it('route secondary: источник существует и указан в sources карточки', () => {
    for (const c of REF_NUMERIC_CLAIMS.filter((x) => x.route === 'secondary')) {
      expect(c.sourceId && REF_SOURCES[c.sourceId], `${claimKey(c)}: secondary без источника`).toBeTruthy();
      const cardSources = (readField(CARDS.get(c.cardId), 'sources') ?? []) as string[];
      expect(
        cardSources.includes(c.sourceId!),
        `${claimKey(c)}: ${c.sourceId} не указан в sources карточки`,
      ).toBe(true);
    }
  });

  it('route engine/arithmetic/definition: без sourceId (иначе маршрут перепутан)', () => {
    for (const c of REF_NUMERIC_CLAIMS) {
      if (c.route === 'engine' || c.route === 'arithmetic' || c.route === 'definition') {
        expect(c.sourceId, `${claimKey(c)}: у маршрута ${c.route} не должно быть sourceId`).toBeUndefined();
      }
    }
  });

  it('route engine: evidence называет функцию движка (скобки вызова)', () => {
    for (const c of REF_NUMERIC_CLAIMS.filter((x) => x.route === 'engine')) {
      expect(
        /[A-Za-z][A-Za-z0-9]*\(/.test(c.evidence),
        `${claimKey(c)}: engine-маршрут без имени функции в evidence`,
      ).toBe(true);
    }
  });

  it('route unverified: evidence объясняет, ЧТО именно не удалось подтвердить', () => {
    for (const c of REF_NUMERIC_CLAIMS.filter((x) => x.route === 'unverified')) {
      expect(
        /не подтвер|не удалось|не сверя|не зафиксирован|нет|БЕЗ источника|без источника|не открыва/i.test(c.evidence),
        `${claimKey(c)}: unverified без объяснения`,
      ).toBe(true);
    }
  });
});

// ── Lock 3: arithmetic routes are recomputed HERE ─────────────────────────

/**
 * Checkers for the `arithmetic` route: the number must come out of a
 * recomputation, not "look plausible". Keys are normalized (no spaces) so that
 * digit groups like "43 200" cannot be blamed on an invisible space.
 */
const ARITHMETIC_CHECKS: Record<string, () => void> = {
  'f-xmr-limits|variables[2].meaning|2.660': () => {
    // E2 = 3/d₂, d₂(n=2) = 1.128 → 2.65957…, which rounds to 2.660
    expect(3 / 1.128).toBeCloseTo(2.6595744680851, 10);
    expect(Number((3 / 1.128).toFixed(3))).toBe(2.66);
  },
  /*
   * This checker was REWRITTEN after an audit finding. It used to recompute
   * 0.9 × 0.95 × 0.999 = 85.4% — faithfully confirming the internal consistency
   * of a line in which ONE of the factors (Quality 99.9%) was not confirmed by
   * the source. Exactly the "reconstruction ≠ confirmation" trap: a product adds
   * up with wrong factors too. oee.com/world-class-oee (the image alt text) has
   * 90 / 95 / 99 → 84.6%.
   */
  'm-oee|benchmark.value|84.6%': () => {
    expect(0.9 * 0.95 * 0.99 * 100).toBeCloseTo(84.6, 1);
    expect(Number((0.9 * 0.95 * 0.99 * 100).toFixed(1))).toBe(84.6);
    // and a guard against the old value coming back: with Quality 99.9% the number is different
    expect(Number((0.9 * 0.95 * 0.999 * 100).toFixed(1))).not.toBe(84.6);
  },
  'm-oee|trap|84.6%': () => {
    expect(Number((0.9 * 0.95 * 0.99 * 100).toFixed(1))).toBe(84.6);
  },
  /*
   * The coefficient of the fourth term of the loss-function asymptotic series.
   * It is checked NOT by retyping it but by what it exists for: the series with
   * it reproduces the exact L(z) in the tail, and without it — noticeably worse.
   * The reference comes from an independent source (the standard library erfc),
   * not from our code.
   */
  'f-loss-function|onViolation|105': () => {
    const phi = (z: number): number => Math.exp(-(z * z) / 2) / Math.sqrt(2 * Math.PI);
    const series = (z: number, withTerm: boolean): number => {
      const i2 = 1 / (z * z);
      return phi(z) * (i2 - 3 * i2 ** 2 + 15 * i2 ** 3 - (withTerm ? 105 * i2 ** 4 : 0));
    };
    // erfc reference L(6) = 1.563570e−10 (computed outside the project)
    const exact = 1.563570e-10;
    const withTerm = Math.abs(series(6, true) / exact - 1);
    const without = Math.abs(series(6, false) / exact - 1);
    expect(withTerm).toBeLessThan(1e-3);
    // and it is not decorative: without it the error is at least four times larger
    expect(without / withTerm).toBeGreaterThan(4);
  },
  'm-teep|definition|8760': () => { expect(365 * 24).toBe(8760); },
  'm-availability|definition|43200': () => { expect(30 * 24 * 60).toBe(43_200); },
  'm-availability|definition|99.95%': () => { expect(0.0005 * 43_200).toBeCloseTo(21.6, 9); },
  'm-availability|definition|21.6': () => {
    expect(0.0005 * 43_200).toBeCloseTo(21.6, 9);
    // neighbouring cells of the same table — on the same basis (this is what exposed the "4.4" error)
    expect(0.001 * 43_200).toBeCloseTo(43.2, 9);
    expect(0.0001 * 43_200).toBeCloseTo(4.32, 9);
    expect(0.00001 * 43_200 * 60).toBeCloseTo(25.92, 6);
  },
};

describe('Ф46 замок: арифметические числа пересчитаны, а не переписаны', () => {
  it('у каждого arithmetic-утверждения есть чекер, и он проходит', () => {
    const arith = REF_NUMERIC_CLAIMS.filter((c) => c.route === 'arithmetic');
    const noCheck = arith.filter((c) => !ARITHMETIC_CHECKS[normKey(claimKey(c))]);
    expect(
      noCheck.map(claimKey),
      `arithmetic без пересчёта в тесте: ${noCheck.map(claimKey).join(', ')}`,
    ).toEqual([]);
    for (const c of arith) ARITHMETIC_CHECKS[normKey(claimKey(c))]!();
  });

  it('в наборе чекеров нет лишних ключей', () => {
    const arithKeys = new Set(
      REF_NUMERIC_CLAIMS.filter((c) => c.route === 'arithmetic').map((c) => normKey(claimKey(c))),
    );
    const extra = Object.keys(ARITHMETIC_CHECKS).filter((k) => !arithKeys.has(k));
    expect(extra, `лишние чекеры: ${extra.join(', ')}`).toEqual([]);
  });
});

// ── Measurement: distribution over routes ─────────────────────────────────

/**
 * The numbers are a MEASUREMENT, not a plan. Any change in the set of numbers
 * in the corpus fails this test and demands a DELIBERATE decision on how the
 * number is confirmed.
 *
 * After the attribution audit was applied the totals went from
 * 94 / 22-6-12-14-21-19 to 99 / 22-7-10-18-26-16. What moved and why, by route:
 *   • definition 12 → 10: the number "100%" itself left p-law-of-utilization
 *     (the canonical law has no "towards 100%" condition — it was added in a
 *     retelling), both entries were removed;
 *   • primary 14 → 18: the OEE components (90 / 95 / 99) are no longer
 *     "unconfirmed" — the audit found them in the alt text of the image on
 *     oee.com/world-class-oee; plus the page of the Ashby quote (p. 207);
 *   • arithmetic 6 → 7: 85.4% was replaced by 84.6% in two fields (benchmark + trap);
 *   • secondary 21 → 26: the OTIF thresholds (98 / 90 / 95) and Elite CFR (5%)
 *     are confirmed against the actually opened Forbes article and DORA PDF;
 *     0.16% COGS and two Goetschalckx equation numbers were added;
 *   • unverified 19 → 16: part of the debt is closed, but some numbers REMAIN
 *     and must remain — "99.9%", "85.4%", "3%", "15%", "4%" now live in the
 *     trap field as NAMED foreign figures. They could not simply be deleted:
 *     the card warns about them, and silence would put them back in circulation.
 */
describe('Ф46 замер: сколько числовых утверждений и как подтверждены', () => {
  const count = (route: string) => REF_NUMERIC_CLAIMS.filter((c) => c.route === route).length;

  /*
   * Later the totals went from 99 claims / 29 cards to 100 / 30.
   * The only addition is `m-ltv-cac|benchmark.value|≥3`, and it is NOT "one more
   * number": before that it fell through BOTH locks at once (the benchmark lock
   * let it pass via contextDependent, the scanner did not see the token at all).
   * The debt grew honestly — unverified 16 → 17 — because it was FOUND, not created.
   */
  it('всего 105 числовых утверждений в 33 карточках', () => {
    // +2: the bounds [0, 200 %] and [0, 100 %] in the sMAPE card — they are the
    // very subject of the claim "which range belongs to which form of the formula".
    expect(REF_NUMERIC_CLAIMS.length).toBe(105); // includes the 95% money range on findings (engine)
    // The 29th card is p-requisite-variety: the page of the Ashby quote was corrected from 206 to 207,
    // and the page number itself became a numeric claim under the registry.
    // The 30th is m-ltv-cac (the scanner blind spot that was found).
    expect(new Set(REF_NUMERIC_CLAIMS.map((c) => c.cardId)).size).toBe(33) /* the 33rd is t-findings-money */;
  });

  it('распределение по маршрутам: 23 движок / 8 арифметика / 13 определение / 18 первоисточник / 26 вторичный / 17 неподтверждено', () => {
    expect({
      engine: count('engine'),
      arithmetic: count('arithmetic'),
      definition: count('definition'),
      primary: count('primary'),
      secondary: count('secondary'),
      unverified: count('unverified'),
    }).toEqual({
      engine: 23, arithmetic: 8, definition: 13, primary: 18, secondary: 26, unverified: 17,
    });
  });

  /**
   * A LOCK ON THE SCANNER ITSELF. The measurement it was written for: the
   * benchmark string "often target ≥3" gave the regex an EMPTY list — and the
   * registry did not require an entry for a number the card presents as an
   * industry guide. The check hits the scanner directly, not the registry:
   * restore the old behaviour and it turns red.
   */
  it('🔴 сканер видит голую отраслевую цифру в бенчмарке («≥3»), а не только проценты', () => {
    const inBenchmarks = scanned.filter((h) => /benchmark\.value$/.test(h.field));
    expect(
      inBenchmarks.some((h) => h.cardId === 'm-ltv-cac' && h.token === '≥3'),
      'сканер снова слеп к бенчмарку без знака процента и без единицы',
    ).toBe(true);
  });

  it('добавка узкая: структура выражений («ρ < 1», «x ≥ 0») в реестр НЕ попала', () => {
    /*
     * The other side of the same lock. The broad variant of the rule gave 21
     * matches, 20 of them formula structure; accounting for them would drown the
     * registry in noise. So the rule applies only in benchmark.value, and here is
     * the proof that it stayed there.
     */
    for (const id of ['f-mm1', 'f-lp-canonical', 'f-ses', 'f-reduced-cost', 'f-payback']) {
      const bad = REF_NUMERIC_CLAIMS.filter((c) => c.cardId === id && /^[<>≥≤]/.test(c.token));
      expect(bad.map(claimKey), `${id}: в реестр протекла структура выражения`).toEqual([]);
    }
    // and the scanner itself does not return them
    expect(scanned.filter((h) => /^[<>≥≤]/.test(h.token)).map(claimKey)).toEqual(['m-ltv-cac|benchmark.value|≥3']);
  });

  it('подтверждено 62 из 105 (движок + арифметика + определение + первоисточник)', () => {
    const confirmed = REF_NUMERIC_CLAIMS.filter(
      (c) => c.route === 'engine' || c.route === 'arithmetic' || c.route === 'definition' || c.route === 'primary',
    );
    expect(confirmed.length).toBe(62);
  });
});
