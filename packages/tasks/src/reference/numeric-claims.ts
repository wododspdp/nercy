import type { RefNumericClaim } from './types.js';
import { REF_FORMULAS } from './formulas.js';
import { REF_METRICS } from './metrics.js';
import { REF_PRINCIPLES } from './principles.js';
import { REF_TERMS } from './terms.js';
import { REF_SYMPTOMS } from './symptoms.js';

/**
 * REGISTRY OF NUMERIC CLAIMS of the reference.
 *
 * Why: "a source is given" ≠ "the source is verified". A web check of
 * attributions covered 43 claims and DISPROVED 5 (the TDABC example was wrong
 * by a factor of five), and a check against the primary source showed that
 * "83% utilization" is a rounding of 82.657%. Until "unverified" is named, it
 * accumulates SILENTLY.
 *
 * The mechanism has two parts:
 *  1. `scanNumericTokens()` finds every CONCRETE number in the cards;
 *  2. `REF_NUMERIC_CLAIMS` must cover EVERY hit — with a confirmation route and
 *     evidence. The lock in `numeric-claims.test.ts` fails on any number without
 *     an entry, so a new number in a card demands a decision "what confirms
 *     this" rather than silence.
 *
 * Numbers derived from the engine are confirmed by CALLING an `@ops/analytic`
 * function — the reference ↔ engine suite
 * (`packages/solver/src/reference-formulas.test.ts`) keeps a checker for every
 * such claim (otherwise the test fails).
 */

// ── Number scanner ────────────────────────────────────────────────────────

/**
 * What counts as a "concrete number" of a card. We catch what carries a FACT:
 * money, percentages (incl. a range like "85–90%"), space-separated digit
 * groups ("66 807"), decimals ("1.128"), integers with ≥ 3 digits, and small
 * numbers with a time unit (e.g. "43 min", "26 s" as written in the cards).
 *
 * We deliberately do NOT catch lone 1–2-digit integers without a unit: in
 * formulas they are expression structure (`2(1−ρ)`, `Σ_{k=0}^{c−1}`, `n=2`),
 * and trying to "verify" them would drown the registry in noise. The
 * limitation is honest: a number like the 43 in "43 min/month" enters the
 * registry only thanks to the "small number + unit" rule.
 */
export const NUMERIC_TOKEN_RE = new RegExp(
  [
    '[$€₽]\\s?\\d[\\d\\u00A0 .,]*', // money
    '\\d{1,3}(?:[.,]\\d+)?[–—-]\\d{1,3}(?:[.,]\\d+)?\\s?%', // percentage range without spaces: 85–90%
    '\\d+(?:[.,]\\d+)?\\s?%', // percentages
    '\\d{1,3}(?:[\\u00A0 ]\\d{3})+', // space-separated digit groups: 66 807
    '\\d+[.,]\\d+', // decimals
    '\\d{3,}', // integers with ≥ 3 digits
    '\\d{1,2}\\s?(?:мин|сек|час|дней|дня|ч/)', // малое число с единицей времени
  ].join('|'),
  'g',
);

/**
 * A SCANNER HOLE THAT WAS FOUND. Measurement: `m-ltv-cac` carries the benchmark
 * "often target ≥3" — an industry target WITHOUT a source — and
 * `NUMERIC_TOKEN_RE` saw NOT A SINGLE token in it (repro: run the regex over
 * that benchmark string → empty array). So the registry required no entry and
 * the number lived unaccounted: no route, no evidence. The neighbouring
 * `m-flow-efficiency` with "often <10%" was accounted for — but only because
 * it happened to have a percent sign.
 *
 * Why the addition is narrow rather than "catch all integers". Running the
 * broad variant over the whole reference gave 21 matches, 20 of them
 * expression STRUCTURE ("ρ < 1", "x ≥ 0", "0 < α < 1", "rc_j ≤ 0",
 * "ΔT − ΔOE > 0"). Drowning the registry in them is exactly what the
 * `NUMERIC_TOKEN_RE` header warns against. So the rule applies ONLY in the
 * `benchmark.value` field: by definition of the field it holds no expressions —
 * only an industry figure.
 */
const BENCHMARK_CMP_RE = /[<>≥≤]\s?\d+(?:[.,]\d+)?/g;
const BENCHMARK_FIELD_RE = /(^|\.)benchmark\.value$/;

/**
 * Whether a string is recognized as a NUMERIC TOKEN of this registry. The same
 * oracle serves both the scanner and the lock "an entry's token really is a
 * number": otherwise the lock would guard the NOTATION (one of two forms), not
 * the meaning.
 */
export const isNumericToken = (token: string): boolean =>
  new RegExp(`^(?:${NUMERIC_TOKEN_RE.source})$`).test(token)
  || new RegExp(`^(?:${BENCHMARK_CMP_RE.source})$`).test(token.replace(/\s+/g, ''));

/** Years are cut off: "1956", "2024" in card text are dating, not a claim. */
const YEAR_RE = /^(?:1[89]\d\d|20\d\d)$/;

/** Fields where digits are identifiers and markup, not claims. */
const SKIP_FIELD_RE = /\.(id|en|ru|related|sources|group|category|unit)(\[|$|\.)/;

export interface NumericTokenHit {
  cardId: string;
  /** field path inside the card: `conditions`, `benchmark.value`, `variables[2].meaning` */
  field: string;
  token: string;
  /** the surroundings of the token — so that the report and a test failure are readable */
  context: string;
}

/** Claim key: card + field + verbatim token. */
export const claimKey = (c: { cardId: string; field: string; token: string }): string =>
  `${c.cardId}|${c.field}|${c.token}`;

/**
 * A full walk over all string fields of the reference cards (metrics, formulas,
 * principles, terms, symptoms) looking for concrete numbers. Duplicates of the
 * same token within one field merge into one hit.
 */
export function scanNumericTokens(): NumericTokenHit[] {
  const hits = new Map<string, NumericTokenHit>();

  const walk = (cardId: string, path: string, value: unknown): void => {
    if (typeof value === 'string') {
      if (SKIP_FIELD_RE.test(path)) return;
      const field = path.replace(/^\./, '');
      const add = (token: string, i: number): void => {
        const hit: NumericTokenHit = {
          cardId,
          field,
          token,
          context: value.slice(Math.max(0, i - 45), i + 55).replace(/\s+/g, ' '),
        };
        const key = claimKey(hit);
        if (!hits.has(key)) hits.set(key, hit);
      };

      /** Spans already covered by the main regex — to avoid duplicates. */
      const spans: Array<[number, number]> = [];
      for (const m of value.matchAll(NUMERIC_TOKEN_RE)) {
        const raw = m[0];
        const i = m.index ?? 0;
        spans.push([i, i + raw.length]);
        const token = raw.trim();
        if (YEAR_RE.test(token)) continue;
        add(token, i);
      }

      /*
       * The benchmark comparison rule (see BENCHMARK_CMP_RE above). A match is
       * accepted ONLY if it does not overlap an already found token: "<10%" and an
       * "Elite: <1 day" style value are already counted by the main regex (as the
       * percentage and the number with its unit), and a second entry for the same
       * number would be noise. What remains is exactly what used to fall through
       * both locks entirely — a bare industry figure like "≥3".
       */
      if (BENCHMARK_FIELD_RE.test(field)) {
        for (const m of value.matchAll(BENCHMARK_CMP_RE)) {
          const i = m.index ?? 0;
          const end = i + m[0].length;
          if (spans.some(([s, e]) => i < e && s < end)) continue;
          add(m[0].replace(/\s+/g, ''), i);
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(cardId, `${path}[${i}]`, v));
      return;
    }
    if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(cardId, `${path}.${k}`, v);
    }
  };

  const collections: ReadonlyArray<ReadonlyArray<{ id: string }>> = [
    REF_FORMULAS, REF_METRICS, REF_PRINCIPLES, REF_TERMS, REF_SYMPTOMS,
  ];
  for (const coll of collections) for (const card of coll) walk(card.id, '', card);
  return [...hits.values()];
}

// ── Registry ──────────────────────────────────────────────────────────────

export const REF_NUMERIC_CLAIMS: RefNumericClaim[] = [
  {
    cardId: 'f-newsvendor-fractile', field: 'conditions', token: '0.5',
    route: 'engine',
    evidence:
      'criticalFractile(5, 5) = 0.5 — при cu = co критическое отношение есть медиана; сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'f-mape', field: 'formula', token: '100',
    route: 'definition',
    evidence:
      '100 — множитель процентов в определении MAPE, а не эмпирическое число.',
  },
  {
    cardId: 'f-smape', field: 'formula', token: '100',
    route: 'definition',
    evidence:
      '100 — множитель процентов в определении sMAPE.',
  },
  {
    cardId: 'f-mase', field: 'onViolation', token: '1.0',
    route: 'definition',
    evidence:
      'MASE = 1.0 — точка отсчёта по построению: ошибка модели равна ошибке наивного прогноза на обучающей выборке. Не замер, а смысл шкалы.',
  },
  {
    cardId: 'f-loss-function', field: 'onViolation', token: '105',
    route: 'arithmetic',
    evidence:
      'Коэффициент четвёртого члена асимптотики L(z) ≈ φ(z)·(1/z² − 3/z⁴ + 15/z⁶ − 105/z⁸): получается подстановкой разложения Миллса 1−Φ(z) ≈ φ(z)·(1/z − 1/z³ + 3/z⁵ − 15/z⁷ + 105/z⁹) в L = φ − z·(1−Φ). Ряд сверен с erfc-эталоном в apps/web/src/logic/reference-vs-engine.test.ts.',
  },
  {
    cardId: 'f-smape', field: 'conditions', token: '200 %',
    route: 'definition',
    evidence:
      '200 % — ВЕРХНЯЯ ГРАНИЦА sMAPE в записи с модулями в знаменателе: 200·|y−ŷ|/(|y|+|ŷ|) достигает максимума, когда факт и прогноз противоположны по знаку, и тогда |y−ŷ| = |y|+|ŷ|. Это свойство определения, а не замер.',
  },
  {
    cardId: 'f-smape', field: 'conditions', token: '100 %',
    route: 'definition',
    evidence:
      '100 % — граница, которую карточка НЕ обещает: распространённое заблуждение «sMAPE ≤ 100 %» верно лишь для варианта с полусуммой в знаменателе. Число названо в тексте именно затем, чтобы отличить один вариант от другого.',
  },
  {
    cardId: 'f-xmr-limits', field: 'formula', token: '2.66',
    route: 'primary',
    sourceId: 'western-electric-1956',
    evidence:
      'Дословно в справочнике Western Electric (Section 1, Part B): «Control limits = X ± 2.66 MR» — сверено по PDF 2026-07-30. Независимый маршрут: 3/d₂ = 3/1.128 = 2.6596.',
  },
  {
    cardId: 'f-xmr-limits', field: 'formula', token: '3.268',
    route: 'secondary',
    sourceId: 'wheeler-uv',
    evidence:
      'D4(n = 2) = 3.268 — значение Wheeler и движка. ⚠ NIST даёт табличное 3.267, независимый вывод 1 + 3·d₃/d₂ = 3.2665 (docs/validation-discrepancies.md §4). Ни один из источников по бумаге не сверен; на положение пределов расхождение в третьем знаке не влияет.',
  },
  {
    cardId: 'f-xmr-limits', field: 'variables[2].sym', token: '2.66',
    route: 'primary',
    sourceId: 'western-electric-1956',
    evidence:
      'Дословно в справочнике Western Electric (Section 1, Part B): «Control limits = X ± 2.66 MR» — сверено по PDF 2026-07-30. Независимый маршрут: 3/d₂ = 3/1.128 = 2.6596. Поле sym дублирует тот же множитель.',
  },
  {
    cardId: 'f-xmr-limits', field: 'variables[2].meaning', token: '2.660',
    route: 'arithmetic',
    evidence:
      'E2 = 3/d₂ = 3/1.128 = 2.65957… → «2.660» после округления; пересчитано в numeric-claims.test.ts.',
  },
  {
    cardId: 'f-xmr-limits', field: 'variables[2].meaning', token: '1.128',
    route: 'primary',
    sourceId: 'nist-ehandbook',
    evidence:
      'NIST/SEMATECH e-Handbook §6.3.2.1 дословно: «1.128 is the value of d2 for n = 2» (сверено 2026-07-30). Независимый маршрут: d₂(n=2) = E|X₁−X₂|/σ = 2/√π = 1.12838.',
  },
  {
    cardId: 'f-xmr-limits', field: 'variables[3].sym', token: '3.268',
    route: 'secondary',
    sourceId: 'wheeler-uv',
    evidence:
      'D4(n = 2) = 3.268 — значение Wheeler и движка. ⚠ NIST даёт табличное 3.267, независимый вывод 1 + 3·d₃/d₂ = 3.2665 (docs/validation-discrepancies.md §4). Ни один из источников по бумаге не сверен; на положение пределов расхождение в третьем знаке не влияет. Поле sym.',
  },
  {
    cardId: 'f-xmr-limits', field: 'variables[3].meaning', token: '3.268',
    route: 'secondary',
    sourceId: 'wheeler-uv',
    evidence:
      'D4(n = 2) = 3.268 — значение Wheeler и движка. ⚠ NIST даёт табличное 3.267, независимый вывод 1 + 3·d₃/d₂ = 3.2665 (docs/validation-discrepancies.md §4). Ни один из источников по бумаге не сверен; на положение пределов расхождение в третьем знаке не влияет. Поле meaning.',
  },
  {
    cardId: 'f-xmr-limits', field: 'variables[3].meaning', token: '3.267',
    route: 'primary',
    sourceId: 'nist-ehandbook',
    evidence:
      'Табличное D4 = 3.267 для n = 2 — из главы 6 NIST/SEMATECH e-Handbook (сверено 2026-07-30). Именно оно расходится с 3.268 движка, и карточка теперь это называет.',
  },
  {
    cardId: 'f-dpmo-sigma', field: 'formula', token: '1 000 000',
    route: 'definition',
    evidence:
      '1 000 000 — множитель «на миллион возможностей» в определении DPMO.',
  },
  {
    cardId: 'f-dpmo-sigma', field: 'conditions', token: '1.5',
    route: 'secondary',
    sourceId: 'coskun-2020',
    evidence:
      'Сдвиг 1.5σ — эмпирическая конвенция Motorola, а не результат вывода; статус утверждения (конвенция, не закон) взят у Coskun & Ialongo (2020), статья не читалась.',
  },
  {
    cardId: 'f-dpmo-sigma', field: 'conditions', token: '3.4',
    route: 'engine',
    evidence:
      'dpmoFromSigma(6) ≈ 3.4. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'f-dpmo-sigma', field: 'conditions', token: '99.99966%',
    route: 'engine',
    evidence:
      '1 − dpmoFromSigma(6)/10⁶ = 99.99966%. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'f-dpmo-sigma', field: 'conditions', token: '233',
    route: 'engine',
    evidence:
      'dpmoFromSigma(5) ≈ 233. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'f-dpmo-sigma', field: 'conditions', token: '6 210',
    route: 'engine',
    evidence:
      'dpmoFromSigma(4) ≈ 6 210. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'f-dpmo-sigma', field: 'conditions', token: '66 807',
    route: 'engine',
    evidence:
      'dpmoFromSigma(3) ≈ 66 807. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'f-dpmo-sigma', field: 'onViolation', token: '1.5',
    route: 'secondary',
    sourceId: 'coskun-2020',
    evidence:
      'Сдвиг 1.5σ — эмпирическая конвенция Motorola, а не результат вывода; статус утверждения (конвенция, не закон) взят у Coskun & Ialongo (2020), статья не читалась. То же утверждение в onViolation.',
  },
  {
    cardId: 'f-dpmo-sigma', field: 'onViolation', token: '0.002',
    route: 'engine',
    evidence:
      'dpmoFromSigma(6, 0) ≈ 0.002 — «чистые» 6σ без сдвига; сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'f-dpmo-sigma', field: 'onViolation', token: '3.4',
    route: 'engine',
    evidence:
      'dpmoFromSigma(6) ≈ 3.4 (со сдвигом 1.5σ) против dpmoFromSigma(6, 0) ≈ 0.002 (без сдвига) — оба числа из движка.',
  },
  {
    cardId: 'f-service-levels', field: 'conditions', token: '95%',
    route: 'engine',
    evidence:
      'На одних и тех же данных CSL = Φ(z) и fill rate = 1 − σ_DDLT·L(z)/Q расходятся: cycleServiceLevel() и fillRate() в reference-formulas.test.ts дают заметно разные числа при одном страховом запасе.',
  },
  {
    cardId: 'm-flow-efficiency', field: 'benchmark.value', token: '10%',
    route: 'unverified',
    evidence:
      'Бенчмарк «часто <10%» приведён БЕЗ источника (sources пуст, verify: true). Подтвердить нечем.',
  },
  {
    /*
     * This entry is NOT here "for completeness": the number used to fall through
     * BOTH reference locks at once and was recorded nowhere.
     *   • the benchmark lock (metrics.test.ts) let it pass via `contextDependent: true`;
     *   • the number lock did not see the token AT ALL — "≥3" without a unit and
     *     without a percent sign was not caught by the regex (repro in the
     *     BENCHMARK_CMP_RE header).
     * Checked against the corpus: docs/reference/corpus.md §1.7 carries exactly the
     * same line (target ≥3; the benchmark is context-dependent) and cites NOBODY,
     * and REF_SOURCES has no source on LTV/CAC. So the card is true to the corpus,
     * and there is no sourceId to "plug in" — what gets fixed is the ACCOUNTING of
     * the debt.
     */
    cardId: 'm-ltv-cac', field: 'benchmark.value', token: '≥3',
    route: 'unverified',
    evidence:
      'Бенчмарк «часто целятся ≥3» приведён БЕЗ источника (sources пуст, verify: true); в corpus.md он тоже стоит без ссылки, в REF_SOURCES подходящего источника нет. Подтвердить нечем — отраслевой ли это порог или ходовая присказка, проектом НЕ проверялось.',
  },
  {
    cardId: 'm-utilization', field: 'trap', token: '85–90%',
    route: 'unverified',
    evidence:
      'Порог «85–90%» — эвристика. В указанном источнике (Kingman, 1961) его никто не искал: работа не открывалась, в метке нет даже журнала. Нелинейность роста очередей движком подтверждена, САМ ПОРОГ — нет.',
  },
  {
    cardId: 'm-oee', field: 'benchmark.value', token: '85%',
    route: 'primary',
    sourceId: 'oee-vorne',
    evidence:
      'Дословно на oee.com/world-class-oee: «It is often thought that a World-Class OEE score is 85%» (сверено 2026-07-30).',
  },
  {
    cardId: 'm-oee', field: 'benchmark.value', token: '90%',
    route: 'primary',
    sourceId: 'oee-vorne',
    evidence:
      'Компонент Availability 90%. Ф52-аудит достал компоненты из alt-текста картинки на oee.com/world-class-oee: «…based on having 90% Availability, 95% Performance, and 99% Quality». Раньше стояло unverified «компонентов в тексте нет» — теперь источник назван точно (картинка + alt).',
  },
  {
    cardId: 'm-oee', field: 'benchmark.value', token: '95%',
    route: 'primary',
    sourceId: 'oee-vorne',
    evidence:
      'Компонент Performance 95% — тот же alt-текст картинки oee.com/world-class-oee: «…90% Availability, 95% Performance, and 99% Quality».',
  },
  {
    cardId: 'm-oee', field: 'benchmark.value', token: '99%',
    route: 'primary',
    sourceId: 'oee-vorne',
    evidence:
      'Компонент Quality 99% (НЕ 99.9%) — тот же alt-текст картинки oee.com/world-class-oee. Прежний токен «99.9%» источником ОПРОВЕРГНУТ, а не «не подтверждён».',
  },
  {
    cardId: 'm-oee', field: 'benchmark.value', token: '84.6%',
    route: 'arithmetic',
    evidence:
      'Произведение компонентов источника: 0.90 × 0.95 × 0.99 = 0.84645 → 84.6%. Прежнее «85.4%» получалось из выдуманного Quality 99.9% и на источнике отсутствует.',
  },
  {
    cardId: 'm-oee', field: 'trap', token: '85%',
    route: 'primary',
    sourceId: 'oee-vorne',
    evidence:
      'Та же дословная цитата про 85% в поле trap.',
  },
  {
    cardId: 'm-oee', field: 'trap', token: '99.9%',
    route: 'unverified',
    evidence:
      'Токен «99.9%» остался в trap ТОЛЬКО как названная ошибка («ходовые 99.9% источником опровергнуты»). Подтвердить его нечем — на oee.com такого числа нет; запись держит его видимым, а не притворяется, что числа в карточке больше нет.',
  },
  {
    cardId: 'm-oee', field: 'trap', token: '84.6%',
    route: 'arithmetic',
    evidence:
      'То же произведение компонентов источника в поле trap: 0.90 × 0.95 × 0.99 = 0.84645 → 84.6%.',
  },
  {
    cardId: 'm-oee', field: 'trap', token: '85.4%',
    route: 'unverified',
    evidence:
      'Токен «85.4%» остался в trap как названная ошибка: на источнике его нет, произведение компонентов даёт 84.6%. Подтвердить нечем — и не надо: карточка предупреждает о нём, а не утверждает его.',
  },
  {
    cardId: 'm-teep', field: 'definition', token: '8 760',
    route: 'arithmetic',
    evidence:
      'Календарный год: 365 × 24 = 8 760 ч — пересчитано в numeric-claims.test.ts.',
  },
  {
    cardId: 'm-dpmo', field: 'formula', token: '1 000 000',
    route: 'definition',
    evidence:
      '1 000 000 — множитель определения DPMO.',
  },
  {
    cardId: 'm-sigma-level', field: 'definition', token: '1.5',
    route: 'secondary',
    sourceId: 'coskun-2020',
    evidence:
      'Сдвиг 1.5σ — эмпирическая конвенция Motorola, а не результат вывода; статус утверждения (конвенция, не закон) взят у Coskun & Ialongo (2020), статья не читалась. Поле definition.',
  },
  {
    cardId: 'm-sigma-level', field: 'formula', token: '1.5',
    route: 'secondary',
    sourceId: 'coskun-2020',
    evidence:
      'Сдвиг 1.5σ — эмпирическая конвенция Motorola, а не результат вывода; статус утверждения (конвенция, не закон) взят у Coskun & Ialongo (2020), статья не читалась. Поле formula.',
  },
  {
    cardId: 'm-sigma-level', field: 'formula', token: '3.4',
    route: 'engine',
    evidence:
      'dpmoFromSigma(6) ≈ 3.4. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'm-sigma-level', field: 'formula', token: '99.99966%',
    route: 'engine',
    evidence:
      '1 − dpmoFromSigma(6)/10⁶ = 99.99966%. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'm-sigma-level', field: 'formula', token: '233',
    route: 'engine',
    evidence:
      'dpmoFromSigma(5) ≈ 233. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'm-sigma-level', field: 'formula', token: '99.977%',
    route: 'engine',
    evidence:
      '1 − dpmoFromSigma(5)/10⁶ = 99.977%. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'm-sigma-level', field: 'formula', token: '6 210',
    route: 'engine',
    evidence:
      'dpmoFromSigma(4) ≈ 6 210. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'm-sigma-level', field: 'formula', token: '99.38%',
    route: 'engine',
    evidence:
      '1 − dpmoFromSigma(4)/10⁶ = 99.38%. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'm-sigma-level', field: 'formula', token: '66 807',
    route: 'engine',
    evidence:
      'dpmoFromSigma(3) ≈ 66 807. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'm-sigma-level', field: 'formula', token: '93.32%',
    route: 'engine',
    evidence:
      '1 − dpmoFromSigma(3)/10⁶ = 93.32%. Таблица DPMO↔σ воспроизводится движком dpmoFromSigma() со сдвигом 1.5σ; выходы (yield) — как 1 − DPMO/10⁶. Сверено в reference-formulas.test.ts.',
  },
  {
    cardId: 'm-sigma-level', field: 'trap', token: '1.5',
    route: 'secondary',
    sourceId: 'coskun-2020',
    evidence:
      'Сдвиг 1.5σ — эмпирическая конвенция Motorola, а не результат вывода; статус утверждения (конвенция, не закон) взят у Coskun & Ialongo (2020), статья не читалась. Поле trap.',
  },
  {
    cardId: 'm-sigma-level', field: 'trap', token: '0.002',
    route: 'engine',
    evidence:
      'dpmoFromSigma(6, 0) ≈ 0.002.',
  },
  {
    cardId: 'm-sigma-level', field: 'trap', token: '3.4',
    route: 'engine',
    evidence:
      'dpmoFromSigma(6) ≈ 3.4 (в противопоставлении 0.002).',
  },
  {
    cardId: 'm-error-budget', field: 'definition', token: '99.9%',
    route: 'primary',
    sourceId: 'google-sre',
    evidence:
      'Google SRE, Appendix A. Availability Table: 99.9% → 43.2 мин на окно 30 дней (сверено 2026-07-30).',
  },
  {
    cardId: 'm-error-budget', field: 'definition', token: '43 мин',
    route: 'primary',
    sourceId: 'google-sre',
    evidence:
      '«43 мин» — округление 43.2 мин из Appendix A. Availability Table.',
  },
  {
    cardId: 'm-availability', field: 'definition', token: '30 дней',
    route: 'definition',
    evidence:
      'Окно 30 дней — БАЗИС таблицы (у Google SRE колонка «per 30 days»). Добавлено в Ф46: без базиса числа таблицы неоднозначны, и именно на этом сидела ошибка «4.4».',
  },
  {
    cardId: 'm-availability', field: 'definition', token: '43 200',
    route: 'arithmetic',
    evidence:
      '30 × 1440 = 43 200 мин — пересчитано в numeric-claims.test.ts.',
  },
  {
    cardId: 'm-availability', field: 'definition', token: '99.9%',
    route: 'primary',
    sourceId: 'google-sre',
    evidence:
      'Appendix A. Availability Table: 99.9% → 43.2 мин на 30 дней.',
  },
  {
    cardId: 'm-availability', field: 'definition', token: '43 мин',
    route: 'primary',
    sourceId: 'google-sre',
    evidence:
      '«43 мин» — округление 43.2 мин из той же строки таблицы.',
  },
  {
    cardId: 'm-availability', field: 'definition', token: '99.95%',
    route: 'arithmetic',
    evidence:
      'Строки 99.95% в таблице Google SRE НЕТ; значение получено пересчётом: 0.0005 × 43 200 = 21.6 мин.',
  },
  {
    cardId: 'm-availability', field: 'definition', token: '21.6',
    route: 'arithmetic',
    evidence:
      '21.6 мин = 0.0005 × 43 200 (окно 30 дней) — пересчитано в numeric-claims.test.ts.',
  },
  {
    cardId: 'm-availability', field: 'definition', token: '99.99%',
    route: 'primary',
    sourceId: 'google-sre',
    evidence:
      'Appendix A. Availability Table: 99.99% → 4.32 мин на 30 дней.',
  },
  {
    cardId: 'm-availability', field: 'definition', token: '4.32',
    route: 'primary',
    sourceId: 'google-sre',
    evidence:
      '🔴 ИСПРАВЛЕНО в Ф46: карточка несла «4.4 мин». Appendix A даёт 4.32 мин, и 0.0001 × 43 200 = 4.32 — «4.4» не выводится ни из таблицы, ни из базиса 30 дней.',
  },
  {
    cardId: 'm-availability', field: 'definition', token: '99.999%',
    route: 'primary',
    sourceId: 'google-sre',
    evidence:
      'Appendix A. Availability Table: 99.999% → 25.9 с на 30 дней.',
  },
  {
    cardId: 'm-availability', field: 'definition', token: '26 сек',
    route: 'primary',
    sourceId: 'google-sre',
    evidence:
      '«26 сек» — округление 25.9 с из Appendix A.',
  },
  {
    cardId: 'm-toil', field: 'definition', token: '50%',
    route: 'secondary',
    sourceId: 'google-sre',
    evidence:
      'Цитата Google SRE про cap 50% — глава 5 книги. В проекте сверена ТОЛЬКО Appendix A (таблица доступности); сама глава не открывалась.',
  },
  {
    cardId: 'm-toil', field: 'benchmark.value', token: '50%',
    route: 'secondary',
    sourceId: 'google-sre',
    evidence:
      'Цитата Google SRE про cap 50% — глава 5 книги. В проекте сверена ТОЛЬКО Appendix A (таблица доступности); сама глава не открывалась. Поле benchmark.',
  },
  {
    cardId: 'm-toil', field: 'benchmark.value', token: '33%',
    route: 'unverified',
    evidence:
      '«Средний toil в опросах Google ≈ 33%» — источник не локализован (ни глава, ни отчёт). Подтвердить не удалось.',
  },
  {
    cardId: 'm-days-of-supply', field: 'formula', token: '365',
    route: 'definition',
    evidence:
      '365 — дней в году в определении days of supply.',
  },
  {
    cardId: 'm-otif', field: 'benchmark.value', token: '98%',
    route: 'secondary',
    sourceId: 'forbes-otif-2024',
    evidence:
      'Порог Walmart 98% с сентября 2020 ПОДТВЕРЖДЁН: Ф52-аудит открыл статью Forbes (Banker, 01.02.2024) и нашёл там это утверждение. Раньше стояло unverified «в note источника не зафиксирован».',
  },
  {
    cardId: 'm-otif', field: 'benchmark.value', token: '90%',
    route: 'secondary',
    sourceId: 'forbes-otif-2024',
    evidence:
      'Цель 90% on-time с 01.02.2024 — подтверждена по открытой статье Forbes (Steve Banker), дословно «с сегодняшнего дня 90% on-time / 95% in-full».',
  },
  {
    cardId: 'm-otif', field: 'benchmark.value', token: '95%',
    route: 'secondary',
    sourceId: 'forbes-otif-2024',
    evidence:
      'Цель 95% in-full с 01.02.2024 — там же, в открытой статье Forbes; сверено Ф52-аудитом.',
  },
  {
    cardId: 'm-otif', field: 'trap', token: '98%',
    route: 'secondary',
    sourceId: 'forbes-otif-2024',
    evidence:
      'Тот же порог 98% (с сентября 2020) в поле trap — подтверждён по открытой статье Forbes.',
  },
  {
    cardId: 'm-otif', field: 'trap', token: '3%',
    route: 'unverified',
    evidence:
      '🔴 Штраф 3% COGS источником Forbes ОПРОВЕРГНУТ: в статье стоит другое число (0.16% COGS), а «3%» идёт из отраслевых материалов 2020 г. (ziplinelogistics.com), которые в проекте не открывались. Токен оставлен в trap как названная чужая цифра, атрибуция к Forbes снята.',
  },
  {
    cardId: 'm-otif', field: 'trap', token: '0.16%',
    route: 'secondary',
    sourceId: 'forbes-otif-2024',
    evidence:
      'Дословно в статье Forbes: «Walmart suppliers are currently paying 0.16% of the cost of goods sold in fines». Это и есть число, которое статья реально даёт вместо приписанных ей 3% COGS.',
  },
  {
    cardId: 'm-otif', field: 'trap', token: '90%',
    route: 'secondary',
    sourceId: 'forbes-otif-2024',
    evidence:
      '90% on-time в trap — Forbes, подтверждено по открытой статье (Ф52-аудит).',
  },
  {
    cardId: 'm-otif', field: 'trap', token: '95%',
    route: 'secondary',
    sourceId: 'forbes-otif-2024',
    evidence:
      '95% in-full в trap — Forbes, подтверждено по открытой статье (Ф52-аудит).',
  },
  {
    cardId: 'm-smape', field: 'formula', token: '200',
    route: 'definition',
    evidence:
      '200 = 2 × 100 — множитель процентов в симметричной форме sMAPE.',
  },
  {
    cardId: 'm-service-level-cc', field: 'definition', token: '80%',
    route: 'unverified',
    evidence:
      'Конвенция «80/20» (80% за 20 сек) приведена без источника (sources пуст, verify: true).',
  },
  {
    cardId: 'm-service-level-cc', field: 'definition', token: '20 сек',
    route: 'unverified',
    evidence:
      '«20 сек» из той же конвенции 80/20 — без источника.',
  },
  {
    cardId: 'm-deployment-frequency', field: 'trap', token: '31%',
    route: 'unverified',
    evidence:
      'Доля кластера High «31% в 2023» в note источника dora-2024 не зафиксирована (там только доли 2024); отчёт не открывался — подтвердить не удалось.',
  },
  {
    cardId: 'm-deployment-frequency', field: 'trap', token: '22%',
    route: 'secondary',
    sourceId: 'dora-2024',
    evidence:
      'Доля High 22% в 2024 совпадает с note источника dora-2024 (Elite 19 / High 22 / Medium 35 / Low 25); сам отчёт не открывался.',
  },
  {
    cardId: 'm-lead-time-for-changes', field: 'benchmark.value', token: '1 дня',
    route: 'secondary',
    sourceId: 'dora-2024',
    evidence:
      'Порог Elite «<1 дня» по lead time — DORA 2024; отчёт не открывался.',
  },
  {
    cardId: 'm-lead-time-for-changes', field: 'trap', token: '31%',
    route: 'unverified',
    evidence:
      'Доля кластера High «31% в 2023» в note источника dora-2024 не зафиксирована (там только доли 2024); отчёт не открывался — подтвердить не удалось.',
  },
  {
    cardId: 'm-lead-time-for-changes', field: 'trap', token: '22%',
    route: 'secondary',
    sourceId: 'dora-2024',
    evidence:
      'Доля High 22% в 2024 совпадает с note источника dora-2024 (Elite 19 / High 22 / Medium 35 / Low 25); сам отчёт не открывался.',
  },
  {
    cardId: 'm-change-failure-rate', field: 'benchmark.value', token: '5%',
    route: 'secondary',
    sourceId: 'dora-2024',
    evidence:
      'Порог Elite по change failure rate — ровно 5%: Ф52-аудит скачал PDF отчёта и нашёл таблицу «Performance levels» на с. 13. Прежнее «~5%» убрано: приблизительности в таблице нет.',
  },
  {
    cardId: 'm-change-failure-rate', field: 'trap', token: '15%',
    route: 'unverified',
    evidence:
      '🔴 «top 15% <4%» подтвердить НЕ удалось — более того, опровергнуто: в отчёте DORA 2024 такой формулировки нет, полнотекстовый поиск по всем 120 страницам PDF по «top 15», «15% of» и «\\b4%\\b» дал ноль совпадений. Подкластер убран из бенчмарка; токен остался только в trap как названная ошибка.',
  },
  {
    cardId: 'm-change-failure-rate', field: 'trap', token: '4%',
    route: 'unverified',
    evidence:
      '🔴 «<4%» — часть той же несуществующей формулировки: в отчёте DORA 2024 её нет. Оставлено в trap как предупреждение, а не как утверждение.',
  },
  {
    cardId: 'm-change-failure-rate', field: 'trap', token: '10%',
    route: 'unverified',
    evidence:
      'Немонотонность кластеров 2024 (Medium 10% ниже High 20%) названа Ф52-аудитом по таблице отчёта, но постранично в проекте не сверялась — подтвердить нечем, кроме самого отчёта.',
  },
  {
    cardId: 'm-change-failure-rate', field: 'trap', token: '20%',
    route: 'unverified',
    evidence:
      'Второе число той же немонотонности (High 20%); подтвердить в проекте не удалось — отчёт постранично не сверялся.',
  },
  {
    cardId: 'm-change-failure-rate', field: 'trap', token: '31%',
    route: 'unverified',
    evidence:
      'Доля кластера High «31% в 2023» в note источника dora-2024 не зафиксирована (там только доли 2024); отчёт не открывался — подтвердить не удалось.',
  },
  {
    cardId: 'm-change-failure-rate', field: 'trap', token: '22%',
    route: 'secondary',
    sourceId: 'dora-2024',
    evidence:
      'Доля High 22% в 2024 совпадает с note источника dora-2024 (Elite 19 / High 22 / Medium 35 / Low 25); сам отчёт не открывался.',
  },
  {
    cardId: 'm-failed-deployment-recovery-time', field: 'benchmark.value', token: '1 час',
    route: 'secondary',
    sourceId: 'dora-2024',
    evidence:
      'Порог Elite «<1 часа» на восстановление — DORA 2024; отчёт не открывался.',
  },
  {
    cardId: 'm-failed-deployment-recovery-time', field: 'trap', token: '31%',
    route: 'unverified',
    evidence:
      'Доля кластера High «31% в 2023» в note источника dora-2024 не зафиксирована (там только доли 2024); отчёт не открывался — подтвердить не удалось.',
  },
  {
    cardId: 'm-failed-deployment-recovery-time', field: 'trap', token: '22%',
    route: 'secondary',
    sourceId: 'dora-2024',
    evidence:
      'Доля High 22% в 2024 совпадает с note источника dora-2024 (Elite 19 / High 22 / Medium 35 / Low 25); сам отчёт не открывался.',
  },
  {
    cardId: 'm-cycle-service-level', field: 'trap', token: '95%',
    route: 'engine',
    evidence:
      'На одних и тех же данных CSL = Φ(z) и fill rate = 1 − σ_DDLT·L(z)/Q расходятся: cycleServiceLevel() и fillRate() в reference-formulas.test.ts дают заметно разные числа при одном страховом запасе. Ловушка карточки ровно об этом.',
  },
  /*
   * The entries "p-law-of-utilization|statement|100%" and "|meaning|100%" were
   * REMOVED together with the number itself. The canonical law reads "If a
   * station increases utilization without making any other changes, average WIP
   * and cycle time will increase in a highly nonlinear fashion"; it has no
   * "towards 100%" condition, that was added in a retelling. The number left the
   * card — and left the registry.
   */
  {
    cardId: 'p-requisite-variety', field: 'statement', token: '207',
    route: 'primary',
    sourceId: 'ashby-1956',
    evidence:
      'Номер страницы цитаты: §11/7 открытого PDF (pespmc1.vub.ac.be/books/IntroCyb.pdf) начинается в конце с. 206, а сама фраза «only variety in R can force down the variety due to D» стоит на с. 207. Прежнее «с. 206» указывало на начало раздела, а не на цитату.',
  },
  {
    cardId: 'p-lead-time-variability-dominates', field: 'meaning', token: '5.58',
    route: 'secondary',
    sourceId: 'goetschalckx-lsd',
    evidence:
      'Номер уравнения проверенного локатора: гл. 5 конспекта Goetschalckx, ур. (5.58) — вклад вариабельности срока в страховой запас, SI = k·√(LT·CVd² + VarLT)·d. PDF открыт Ф52-аудитом; бумажной публикации у конспекта нет.',
  },
  {
    cardId: 'p-lead-time-variability-dominates', field: 'meaning', token: '5.59',
    route: 'secondary',
    sourceId: 'goetschalckx-lsd',
    evidence:
      'Парное уравнение (5.59) того же раздела конспекта Goetschalckx (пример Harvey Foods: √(0.5·35.4² + 200²·0.125²) = 35.4). Номер взят из открытого PDF, а не из памяти.',
  },
  {
    cardId: 't-nines', field: 'definition', token: '99.9%',
    route: 'definition',
    evidence:
      '99.9% — определение разряда «три девятки».',
  },
  {
    cardId: 's-utilization-100', field: 'symptom', token: '100%',
    route: 'definition',
    evidence:
      '«Загрузка 100%» в формулировке симптома = ρ → 1.',
  },
  {
    cardId: 's-utilization-100', field: 'hint', token: '100%',
    route: 'definition',
    evidence:
      'То же в подсказке симптома.',
  },
  {
    cardId: 's-service-95-but-complaints', field: 'symptom', token: '95%',
    route: 'engine',
    evidence:
      'На одних и тех же данных CSL = Φ(z) и fill rate = 1 − σ_DDLT·L(z)/Q расходятся: cycleServiceLevel() и fillRate() в reference-formulas.test.ts дают заметно разные числа при одном страховом запасе. Симптом опирается ровно на это расхождение.',
  },
  {
    cardId: 't-findings-money', field: 'definition', token: '95%',
    route: 'engine',
    evidence:
      'С4 (06.11): вилка денег на находках — confidenceIntervalT() (packages/analytic/src/stats.ts, tCritical95) по суммам репликаций в band() (apps/web/src/logic/findings-money.ts); при одной репликации lo/hi = NaN.',
  },
  {
    cardId: 's-service-95-but-complaints', field: 'hint', token: '95%',
    route: 'engine',
    evidence:
      'На одних и тех же данных CSL = Φ(z) и fill rate = 1 − σ_DDLT·L(z)/Q расходятся: cycleServiceLevel() и fillRate() в reference-formulas.test.ts дают заметно разные числа при одном страховом запасе. Подсказка симптома опирается на то же расхождение.',
  },
];

