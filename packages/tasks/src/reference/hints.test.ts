import { describe, it, expect } from 'vitest';
import { hintsFor, EXPR_HINTS, TAG_HINTS, HINT_GAPS } from './hints.js';
import { REF_FORMULAS } from './formulas.js';
import { REF_TERMS } from './terms.js';
import { REF_PRINCIPLES } from './principles.js';
import { REF_METRICS } from './metrics.js';
import { REF_SYMPTOMS } from './symptoms.js';
import { PROBLEM_EXPRS } from '../problem.js';
import { PRINCIPLE_TAGS } from '../constants.js';

/**
 * Contextual help: a problem's materials are shown next to it.
 * Two requirements that must not be violated:
 *  1) no dangling references (otherwise the player clicks "hint" and sees nothing);
 *  2) the help does NOT contain the answer — only the formula, variables, conditions.
 */

describe('hints: ссылочная целостность', () => {
  it('покрыты ВСЕ формулы-эталоны (нет expr без записи)', () => {
    for (const expr of PROBLEM_EXPRS) {
      expect(EXPR_HINTS[expr], `expr ${expr} без записи в EXPR_HINTS`).toBeDefined();
    }
  });

  it('ни одной висячей ссылки на карточку', () => {
    const fIds = new Set(REF_FORMULAS.map((f) => f.id));
    const tIds = new Set(REF_TERMS.map((t) => t.id));
    const pIds = new Set(REF_PRINCIPLES.map((p) => p.id));
    for (const [expr, h] of Object.entries(EXPR_HINTS)) {
      for (const id of h.formulas) expect(fIds.has(id), `${expr} → нет формулы ${id}`).toBe(true);
      for (const id of h.terms) expect(tIds.has(id), `${expr} → нет термина ${id}`).toBe(true);
    }
    for (const [tag, h] of Object.entries(TAG_HINTS)) {
      for (const id of h!.formulas) expect(fIds.has(id), `${tag} → нет формулы ${id}`).toBe(true);
      for (const id of h!.terms) expect(tIds.has(id), `${tag} → нет термина ${id}`).toBe(true);
      for (const id of h!.principles) expect(pIds.has(id), `${tag} → нет принципа ${id}`).toBe(true);
    }
  });

  it('теги TAG_HINTS — только из контролируемого словаря', () => {
    for (const tag of Object.keys(TAG_HINTS)) {
      expect(PRINCIPLE_TAGS as readonly string[], `тег ${tag} вне PRINCIPLE_TAGS`).toContain(tag);
    }
  });
});

describe('hints: полезность', () => {

  it('справка по теме little даёт закон Литтла с переменными и условиями', () => {
    const h = hintsFor({ expr: 'little.L', principleTags: ['little'] });
    const little = h.formulas.find((f) => f.id === 'f-little');
    expect(little).toBeDefined();
    expect(little!.formula).toContain('λ');
    expect(little!.variables.length).toBeGreaterThan(0);
    expect(little!.conditions, 'условия применимости обязательны — в них половина смысла').toBeTruthy();
    expect(h.principles.some((p) => p.id === 'p-littles-law')).toBe(true);
  });

  it('дубли не показываются дважды (expr и тег дают одну формулу)', () => {
    const h = hintsFor({ expr: 'little.L', principleTags: ['little'] });
    const ids = h.formulas.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('без темы и формулы справка пустая, а не мусорная', () => {
    const h = hintsFor({});
    expect(h.formulas).toEqual([]);
    expect(h.terms).toEqual([]);
    expect(h.principles).toEqual([]);
  });
});

describe('ГРАНИЦА: справка не решает задачу за игрока', () => {
  // An earlier version scanned ONLY f.formula and only the hintsFor({expr}) path —
  // cards from TAG_HINTS (the ones traps see) and the conditions/onViolation
  // fields were not checked at all. Now the whole surface is covered.
  const everyShownCard = (): Array<{ id: string; text: string }> => {
    const out: Array<{ id: string; text: string }> = [];
    const push = (h: ReturnType<typeof hintsFor>) => {
      for (const f of h.formulas) out.push({ id: f.id, text: [f.formula, f.conditions, f.onViolation].filter(Boolean).join(' | ') });
      for (const p of h.principles) out.push({ id: p.id, text: p.statement });
      for (const t of h.terms) out.push({ id: t.id, text: t.definition });
    };
    for (const expr of PROBLEM_EXPRS) push(hintsFor({ expr }));
    for (const tag of Object.keys(TAG_HINTS)) push(hintsFor({ principleTags: [tag] }));
    return out;
  };

  it('ни одна показываемая карточка не содержит посчитанного результата', () => {
    // The mark of a READY answer: "= <number>" after which the expression ENDS.
    // "W = 1/(μ−λ)" or "P0 = 1−ρ" are symbolic formulas: the number is followed
    // by a continuation (an operator or a variable), so it is not an answer.
    const isComputed = (part: string): boolean => {
      const m = part.match(/[=≈]\s*-?\d+(?:[.,]\d+)?/);
      if (!m) return false;
      const tail = part.slice(m.index! + m[0].length);
      // the expression continues — a variable, operator, power, fraction
      if (/[a-zA-Zα-ωΑ-Ω/*+−^√Σ∑!(]/.test(tail)) return false;
      return true;
    };
    for (const { id, text } of everyShownCard()) {
      const suspicious = text.split(/[;|]/).filter(isComputed);
      expect(suspicious, `карточка ${id} показывает готовое число: ${JSON.stringify(suspicious)}`).toEqual([]);
    }
  });

  /**
   * The earlier guard scanned only cards WIRED into hints. That is not enough:
   * the card `f-dpmo-sigma` had to be disconnected from the `spc` block exactly
   * because its `conditions` carried a ready table "6σ = 3.4; 5σ = 233; …" —
   * i.e. the answer. While a card is not wired in, the guard does not see it, and
   * the leak waits for the first person to wire it.
   *
   * Here ALL cards of corpus section 6 are scanned regardless of wiring, across
   * ALL text fields the player sees. Plus a lock against bypassing: the set of
   * scanned cards is pinned, otherwise a new card could be added in a way that
   * keeps it out of the selection and the check would stay green on nothing.
   */
  describe('Ф46: ни одна карточка раздела 6 не несёт посчитанного ответа', () => {
    const F46_SOURCES = new Set([
      'ops-analytic', 'champ-woodall-1987', 'hillier-lieberman', 'goldratt-toc-1990',
      'corbett-1998', 'luebbe-finch-1992', 'plenert-1993', 'kaplan-anderson-wp2004',
      'richards-laughlin-1980', 'harris-1913', 'dantzig-lp', 'western-electric-1956',
      'nelson-1984', 'aiag-spc-2005', 'mit-15053', 'goetschalckx-lsd',
      'brealey-myers-allen', 'erlenkotter-1990', 'goldratt-haystack-1990',
    ]);
    const F46_TERM_GROUPS = new Set(['spc', 'inventory', 'optimization', 'toc', 'finance', 'crossdisc']);
    const isF46 = (sources: readonly string[]) => sources.some((s) => F46_SOURCES.has(s));

    /** The same "ready answer" mark as in the guard above: "= <number>", and the expression ENDS. */
    const computedParts = (text: string): string[] =>
      text.split(/[;|]/).filter((part) => {
        const m = part.match(/[=≈]\s*-?\d+(?:[.,]\d+)?/);
        if (!m) return false;
        const tail = part.slice(m.index! + m[0].length);
        return !/[a-zA-Zα-ωΑ-Ω/*+−^√Σ∑!(]/.test(tail);
      });

    /** All player-visible text fields of the section 6 cards, with paths. */
    const f46Fields = (): Array<{ id: string; field: string; text: string }> => {
      const out: Array<{ id: string; field: string; text: string }> = [];
      const push = (id: string, field: string, text?: string) => {
        if (text) out.push({ id, field, text });
      };
      for (const f of REF_FORMULAS.filter((x) => isF46(x.sources))) {
        push(f.id, 'formula', f.formula);
        push(f.id, 'conditions', f.conditions);
        push(f.id, 'onViolation', f.onViolation);
        for (const v of f.variables) push(f.id, `variables.${v.sym}`, v.meaning);
      }
      for (const m of REF_METRICS.filter((x) => isF46(x.sources))) {
        push(m.id, 'definition', m.definition);
        push(m.id, 'formula', m.formula);
        push(m.id, 'trap', m.trap);
        push(m.id, 'benchmark', m.benchmark?.value);
      }
      for (const p of REF_PRINCIPLES.filter((x) => isF46(x.sources) || F46_PRINCIPLE_IDS.includes(x.id))) {
        push(p.id, 'statement', p.statement);
        push(p.id, 'meaning', p.meaning);
        push(p.id, 'application', p.application);
      }
      for (const t of REF_TERMS.filter((x) => F46_TERM_GROUPS.has(x.group))) {
        push(t.id, 'definition', t.definition);
      }
      for (const s of REF_SYMPTOMS) push(s.id, 'hint', s.hint);
      return out;
    };

    /**
     * A lock against bypassing the scanner. What is pinned is NOT the count but
     * coverage BY NAME: a counter breaks on any neighbouring edit (the §2.12 card
     * `f-xmr-limits` got a §6 source and entered the selection — the counter failed
     * although nothing leaked), while a list by name catches exactly what it
     * should: a §6 card that slipped out of the scan. Extra cards in the selection
     * do no harm, they are clean too.
     */
    const F46_FORMULA_IDS = [
      'f-capability-indices', 'f-sigma-from-range', 'f-arl-shewhart', 'f-funnel-variance',
      'f-loss-function', 'f-service-levels', 'f-sigma-ddlt', 'f-eoq-sensitivity',
      'f-lp-canonical', 'f-lp-duality', 'f-reduced-cost', 'f-complementary-slackness', 'f-rhs-range',
      'f-toc-capacity', 'f-throughput-per-constraint-minute', 'f-throughput-accounting',
      'f-buffer-protection', 'f-migration-factor', 'f-rope-release',
      'f-irr', 'f-annuity-eac', 'f-payback', 'f-ccc', 'f-tdabc-rate', 'f-rework-multiplier',
      'f-frozen-capital', 'f-variability-wait-ratio',
    ];
    const F46_METRIC_IDS = [
      'm-pp-ppk', 'm-arl', 'm-false-alarm-rate',
      'm-cycle-service-level', 'm-expected-shortage-per-cycle', 'm-sigma-ddlt', 'm-eoq-cost-ratio',
      'm-throughput-money', 'm-operating-expense', 'm-inventory-investment', 'm-net-profit-ta',
      'm-throughput-per-constraint-minute', 'm-protective-capacity', 'm-buffer-hours',
      'm-shadow-price', 'm-reduced-cost', 'm-allowable-range', 'm-lp-heuristic-gap',
      'm-irr', 'm-payback-period', 'm-eac', 'm-capacity-cost-rate', 'm-unused-capacity-cost',
      'm-working-capital',
    ];

    const F46_PRINCIPLE_IDS = [
      'p-capability-requires-stability', 'p-short-vs-long-sigma', 'p-arl-sensitivity-tradeoff',
      'p-funnel-rules-variance', 'p-service-level-is-ambiguous', 'p-lead-time-variability-dominates',
      'p-lp-duality', 'p-shadow-price-is-local', 'p-complementary-slackness',
      'p-cheap-lever-beats-big-constraint',
      'p-toc-product-mix-ranking', 'p-toc-heuristic-equals-lp-when-single',
      'p-elevation-hits-migration', 'p-subordination-buys-inventory-not-output',
      'p-buffer-needs-protective-capacity',
      'p-rate-on-practical-capacity', 'p-idle-cost-not-smeared', 'p-absorption-vs-throughput-choice',
      'p-irr-multiple-roots', 'p-npv-over-irr-on-scale', 'p-eac-for-unequal-lives',
      'p-payback-ignores-later-flows',
      'p-variability-ratio-load-independent', 'p-buffer-converts-loss-into-wait',
      'p-bias-and-noise-need-different-cures', 'p-forecast-horizon-equals-lead-time',
      'p-capacity-releases-capital',
    ];

    it('выборка накрывает КАЖДУЮ карточку §6 поимённо (замок от обхода сканера)', () => {
      const scanned = new Set(f46Fields().map((x) => x.id));
      for (const id of F46_FORMULA_IDS) {
        expect(scanned.has(id), `формула §6 ${id} не попала в скан`).toBe(true);
      }
      for (const id of F46_METRIC_IDS) {
        expect(scanned.has(id), `метрика §6 ${id} не попала в скан`).toBe(true);
      }
      // The §6 principles are listed by name too: the "source from §6" criterion does not catch
      // them all (p-capability-requires-stability rests on Wheeler + Montgomery, both from §5),
      // and a silently incomplete selection is exactly the gap the test must catch.
      for (const id of F46_PRINCIPLE_IDS) {
        expect(scanned.has(id), `принцип §6 ${id} не попал в скан`).toBe(true);
      }
      expect(REF_TERMS.filter((x) => F46_TERM_GROUPS.has(x.group)).length, 'термины §6').toBeGreaterThanOrEqual(69);
      expect(f46Fields().length, 'полей на скане').toBeGreaterThan(400);
    });

    it('ни одно видимое поле карточки §6 не содержит посчитанного числа', () => {
      const leaks = f46Fields()
        .map((x) => ({ ...x, bad: computedParts(x.text) }))
        .filter((x) => x.bad.length > 0);
      expect(
        leaks.map((x) => `${x.id}.${x.field}: ${JSON.stringify(x.bad)}`),
        'карточка раздела 6 показывает готовый результат — числовые якоря живут в corpus.md §6 и в тестах, не в справке',
      ).toEqual([]);
    });

    it('САМ СКАНЕР рабочий: подложенная строка-ответ ловится (иначе пруф ложно-зелёный)', () => {
      // Without this check the previous test would be green even with a broken regexp.
      expect(computedParts('CSL = 92.1%')).toHaveLength(1);
      expect(computedParts('ARL₀ = 370.4')).toHaveLength(1);
      expect(computedParts('Cpk = 1.58; Ppk = 0.87')).toHaveLength(2);
      expect(computedParts('теневая цена ≈ 1.5')).toHaveLength(1);
      // and no false positives on SYMBOLIC formulas — the expression continues
      expect(computedParts('fill rate = 1 − σ·L(z)/Q')).toEqual([]);
      expect(computedParts('AF(r,n) = (1 − (1+r)⁻ⁿ)/r')).toEqual([]);
      expect(computedParts('Var(правило 2) = 2σ²')).toEqual([]);
    });
  });

  it('в справке нет поля с числом-ответом', () => {
    for (const expr of PROBLEM_EXPRS) {
      for (const f of hintsFor({ expr }).formulas) {
        expect(Object.keys(f), `формула ${f.id} несёт поле answer/value`).not.toContain('answer');
        expect(Object.keys(f)).not.toContain('value');
      }
    }
  });
});

describe('СМЫСЛОВЫЕ ЯКОРЯ (ревью H1: подмена сопоставления выживала)', () => {
  // Earlier tests checked only non-emptiness and the absence of dangling references:
  // the mutation "eoq → f-little" went unnoticed. We pin the meaning.
  const anchors: Array<[Parameters<typeof hintsFor>[0]['expr'], string]> = [
    ['mm1.L', 'f-mm1'],
    ['mm1.Lq', 'f-mm1'],
    ['little.L', 'f-little'],
    ['kingman.Wq', 'f-kingman-vut'],
    ['mmc.Wq', 'f-mmc-erlang-c'],
    ['erlangC', 'f-mmc-erlang-c'],
    ['eoq', 'f-eoq'],
    ['newsvendor.criticalFractile', 'f-newsvendor-fractile'],
    ['newsvendor.Q', 'f-newsvendor-fractile'],
    ['stats.cv', 'f-cv-scv'],
    ['sim.replications', 'f-sample-size'],
  ];
  it.each(anchors)('справка для %s содержит %s', (expr, formulaId) => {
    expect(hintsFor({ expr }).formulas.map((f) => f.id)).toContain(formulaId);
  });

  it('M/M/1/K НЕ подсказывает формулу бесконечной M/M/1', () => {
    // f-mm1 states "no steady state at ρ≥1", while finite-capacity problems
    // are solvable at ρ≥1 too — the hint pushed towards "unsolvable"
    for (const expr of ['mm1k.pK', 'mm1k.throughput'] as const) {
      expect(hintsFor({ expr }).formulas.map((f) => f.id), `${expr} тянет f-mm1`).not.toContain('f-mm1');
    }
    expect(hintsFor({ principleTags: ['buffer'] }).formulas.map((f) => f.id)).not.toContain('f-mm1');
  });
});

describe('ПРОБЕЛЫ КОРПУСА явные, а не молчаливые', () => {
  it('пустая справка допустима ТОЛЬКО для тем из HINT_GAPS', () => {
    for (const expr of PROBLEM_EXPRS) {
      const h = hintsFor({ expr });
      if (h.formulas.length > 0) continue;
      expect(HINT_GAPS[expr], `${expr}: пустая справка без записи в HINT_GAPS`).toBeDefined();
      expect(h.gap, `${expr}: пробел не сообщён игроку`).toBeTruthy();
    }
  });

  it('каждый PRINCIPLE_TAG имеет запись в TAG_HINTS (обратное покрытие)', () => {
    // sim-literacy used to be missing — 3 curated tasks were left without help
    for (const tag of PRINCIPLE_TAGS) {
      expect(TAG_HINTS[tag], `тег ${tag} без записи в TAG_HINTS`).toBeDefined();
    }
  });

  it('запись в HINT_GAPS не «прикрывает» тему, по которой материалы есть', () => {
    for (const key of Object.keys(HINT_GAPS)) {
      const h = hintsFor({ expr: key as never, principleTags: [key] });
      expect(h.formulas.length, `${key} числится пробелом, но формулы нашлись`).toBe(0);
    }
  });
});

describe('С1 (06.11): подсказка пулинга ведёт на карточку пулинга', () => {
  it('TAG_HINTS.pooling.terms содержит t-pooling', async () => {
    const { TAG_HINTS } = await import('./hints.js');
    expect(TAG_HINTS.pooling!.terms).toContain('t-pooling');
  });
});
