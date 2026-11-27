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
 * Контекстная справка: материалы задачи показываются рядом с ней.
 * Два требования, которые нельзя нарушить:
 *  1) ни одной висячей ссылки (иначе игрок жмёт «подсказка» и видит пустоту);
 *  2) справка НЕ содержит ответа — только формула, переменные, условия.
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
  // РЕВЬЮ 63025a0 (M1): прошлая версия сканировала ТОЛЬКО f.formula и только путь
  // hintsFor({expr}) — карточки из TAG_HINTS (те, что видят ловушки) и поля
  // conditions/onViolation не проверялись вовсе. Теперь — вся поверхность.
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
    // Признак ГОТОВОГО ответа: «= <число>», после которого выражение КОНЧИЛОСЬ.
    // «W = 1/(μ−λ)» или «P0 = 1−ρ» — символьные формулы: за числом идёт
    // продолжение (оператор или переменная), это не ответ.
    const isComputed = (part: string): boolean => {
      const m = part.match(/[=≈]\s*-?\d+(?:[.,]\d+)?/);
      if (!m) return false;
      const tail = part.slice(m.index! + m[0].length);
      // выражение продолжается — переменная, оператор, степень, дробь
      if (/[a-zA-Zα-ωΑ-Ω/*+−^√Σ∑!(]/.test(tail)) return false;
      return true;
    };
    for (const { id, text } of everyShownCard()) {
      const suspicious = text.split(/[;|]/).filter(isComputed);
      expect(suspicious, `карточка ${id} показывает готовое число: ${JSON.stringify(suspicious)}`).toEqual([]);
    }
  });

  /**
   * Ф46. Прошлый гард сканировал только карточки, ПОДКЛЮЧЁННЫЕ к подсказкам.
   * Этого мало: в Ф43 карточку `f-dpmo-sigma` пришлось отключить от блока `spc`
   * ровно потому, что её `conditions` несли готовую таблицу «6σ = 3.4; 5σ = 233;
   * …» — то есть ответ. Пока карточка не подключена, гард её не видит, и утечка
   * ждёт первого, кто её подключит.
   *
   * Здесь сканируются ВСЕ карточки раздела 6 корпуса независимо от подключения,
   * по ВСЕМ текстовым полям, которые видит игрок. Плюс замок от обхода: число
   * просканированных карточек пинится, иначе новую карточку можно завести так,
   * что она в выборку не попадёт, и проверка останется зелёной на пустом месте.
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

    /** Тот же признак «готового ответа», что и в гарде выше: «= <число>», и выражение КОНЧИЛОСЬ. */
    const computedParts = (text: string): string[] =>
      text.split(/[;|]/).filter((part) => {
        const m = part.match(/[=≈]\s*-?\d+(?:[.,]\d+)?/);
        if (!m) return false;
        const tail = part.slice(m.index! + m[0].length);
        return !/[a-zA-Zα-ωΑ-Ω/*+−^√Σ∑!(]/.test(tail);
      });

    /** Все видимые игроку текстовые поля карточек раздела 6, с путями. */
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
     * Замок от обхода сканера. Пиним НЕ количество, а ПОИМЁННОЕ покрытие: счётчик
     * ломается от любой соседней правки (карточка §2.12 `f-xmr-limits` получила
     * источник §6 и попала в выборку — счётчик упал, хотя ничего не утекло), а
     * поимённый список ловит именно то, что должен: карточку §6, которая
     * ускользнула из скана. Лишние карточки в выборке — не беда, они тоже чистые.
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
      // Принципы §6 — тоже поимённо: признак «источник из §6» их не ловит целиком
      // (p-capability-requires-stability стоит на Wheeler + Montgomery, оба из §5),
      // и молчаливая недоборка выборки — ровно та дыра, которую тест обязан ловить.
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
      // Без этой проверки предыдущий тест зеленел бы и при сломанном регэкспе.
      expect(computedParts('CSL = 92.1%')).toHaveLength(1);
      expect(computedParts('ARL₀ = 370.4')).toHaveLength(1);
      expect(computedParts('Cpk = 1.58; Ppk = 0.87')).toHaveLength(2);
      expect(computedParts('теневая цена ≈ 1.5')).toHaveLength(1);
      // и не ложно-положителен на СИМВОЛЬНЫХ формулах — выражение продолжается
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
  // Прошлые тесты проверяли только непустоту и отсутствие висячих ссылок:
  // мутация «eoq → f-little» проходила незамеченной. Пинним смысл.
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
    // ревью B2: f-mm1 утверждает «при ρ≥1 стационарного режима нет», а задачи
    // с конечной ёмкостью решаемы и при ρ≥1 — подсказка толкала к «нерешаемо»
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
    // ревью H3: sim-literacy отсутствовал — 3 curated-задачи оставались без справки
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
