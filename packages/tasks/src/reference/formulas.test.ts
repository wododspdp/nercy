import { describe, it, expect } from 'vitest';
import { REF_FORMULAS } from './formulas.js';
import { REF_SOURCES } from './ref-sources.js';

const byId = (id: string) => {
  const f = REF_FORMULAS.find((x) => x.id === id);
  expect(f, `формула ${id} должна существовать`).toBeTruthy();
  return f!;
};

describe('формульный лист: структура и целостность', () => {
  it('≥24 формул (раздел 2 корпуса покрыт)', () => {
    expect(REF_FORMULAS.length).toBeGreaterThanOrEqual(24);
  });

  it('id уникальны и в формате f-kebab-case', () => {
    const ids = REF_FORMULAS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^f-[a-z0-9-]+$/);
  });

  it('каждая формула валидна: en/ru/formula непустые, ≥1 переменная, ≥1 источник (пусто только при verify)', () => {
    for (const f of REF_FORMULAS) {
      expect(f.en.length, f.id).toBeGreaterThan(0);
      expect(f.ru.length, f.id).toBeGreaterThan(0);
      expect(f.formula.length, f.id).toBeGreaterThan(0);
      expect(f.variables.length, `${f.id} без переменных`).toBeGreaterThan(0);
      for (const v of f.variables) {
        expect(v.sym.length, f.id).toBeGreaterThan(0);
        expect(v.meaning.length, f.id).toBeGreaterThan(0);
      }
      if (!f.verify) expect(f.sources.length, `${f.id} без источников`).toBeGreaterThan(0);
    }
  });

  it('нет висячих ссылок: каждый sources[] резолвится в REF_SOURCES', () => {
    for (const f of REF_FORMULAS) {
      for (const sid of f.sources) expect(REF_SOURCES[sid], `${f.id} → ${sid}`).toBeTruthy();
    }
  });
});

describe('библиография: структура', () => {
  it('id ключа совпадает с полем id, label непустой', () => {
    for (const [key, s] of Object.entries(REF_SOURCES)) {
      expect(s.id, key).toBe(key);
      expect(s.label.length, key).toBeGreaterThan(0);
    }
  });

  it('url валидны (^https?:)', () => {
    for (const s of Object.values(REF_SOURCES)) {
      if (s.url) expect(s.url, s.id).toMatch(/^https?:\/\//);
    }
  });

  it('access только из допустимых значений', () => {
    for (const s of Object.values(REF_SOURCES)) {
      if (s.access) expect(['open', 'paid', 'partial'], s.id).toContain(s.access);
    }
  });
});

/**
 * The "visible string test" lesson: the formula strings SHOWN to the user are
 * checked against verbatim corpus substrings — a typo in a displayed formula
 * must fail the test (the engine "against itself" would not catch it).
 */
describe('формулы: видимые строки дословно из корпуса', () => {
  const EXPECT: Record<string, string[]> = {
    'f-little': ['L = λW', 'WIP = TH × CT'],
    'f-kingman-vut': ['(Ca² + Cs²)/2', 'ρ/(1−ρ)', 'tₑ'],
    'f-mm1': ['Pn = (1−ρ)ρⁿ', 'Lq = ρ²/(1−ρ)', 'W = 1/(μ−λ)'],
    'f-mmc-erlang-c': ['aᶜ/(c!(1−ρ))', 'Σ_{k=0}^{c−1} aᵏ/k!'],
    'f-erlang-b': ['aᶜ/c!', 'Σ_{k=0}^{c} (aᵏ/k!)'],
    'f-pollaczek-khinchine': ['λ·E[S²]', '2(1−ρ)', '(1 + Cs²)/2'],
    'f-cv-scv': ['c = σ/μ', 'c² = σ²/μ²'],
    // the anchor points at the form WITH THE NUMBER OF SERVERS — the one the engine computes
    'f-propagation-cd2': ['(ρ²/√c)·(Cs² − 1)'],
    'f-utilization-law': ['ρ = λ/(c·μ)', 'TH·tₑ/m'],
    'f-best-worst-pwc': ['W0 = rb·T0', 'CT = T0 + (WIP−1)/rb'],
    'f-eoq': ['√(2DS/H)'],
    'f-rop': ['ROP = d·L + SS'],
    'f-safety-stock': ['SS = z·σ_LT', 'z·√(L·σd² + d²·σL²)'],
    'f-newsvendor-fractile': ['cu/(cu+co)'],
    'f-mape': ['(100/n)·Σ|y−ŷ|/|y|'],
    'f-smape': ['Σ 2|y−ŷ|/(|y|+|ŷ|)'],
    'f-mase': ['(1/(T−1))·Σ|yt − yt−1|', 'mean_тест'],
    'f-ses': ['α·yt + (1−α)·ŷt'],
    'f-xmr-limits': ['2.66', '3.268', 'X̄ ±'],
    'f-dpmo-sigma': ['1 000 000'],
    'f-cod-cd3-wsjf': ['CD3 = CoD/duration', 'WSJF = CoD/job size'],
    'f-npv': ['Σ CFt/(1+r)ᵗ'],
    'f-batch-ucurve': ['(D/Q)·S', 'H·Q/2'],
    'f-error-budget': ['1 − SLO'],
    'f-availability-mtbf': ['MTBF/(MTBF + MTTR)'],
    'f-se-mean-ci': ['σ/√n', 'x̄ ± z·(σ/√n)'],
    'f-sample-size': ['n = (z·σ/E)²', 'z²·p(1−p)/E²'],
    'f-se-cv': ['CV·√(1/(2(n−1)) + CV²/n)'],

    // ── Corpus section 6. An anchor on the VISIBLE string: a typo in a formula
    //    the player reads must fail the test (the engine would not catch it).
    'f-capability-indices': ['(USL−LSL)/(6σ)', 'min[(USL−μ), (μ−LSL)]/(3σ)', 'σ_within', 'σ_overall'],
    'f-sigma-from-range': ['σ̂ = R̄/d₂', 'E2 = 3/d₂'],
    'f-arl-shewhart': ['ARL = 1/P(сигнал на точке)', '1/[1 − Φ(3−δ) + Φ(−3−δ)]'],
    'f-funnel-variance': ['Var(правило 1) = σ²', 'Var(правило 2) = 2σ²', 'Var(правило 4) = n·σ²'],
    'f-loss-function': ['L(z) = φ(z) − z·(1 − Φ(z))'],
    'f-service-levels': ['CSL = Φ(z)', 'ESC = σ_DDLT·L(z)', 'fill rate = 1 − σ_DDLT·L(z)/Q'],
    'f-sigma-ddlt': ['σ_DDLT = √(L̄·σ_D² + D̄²·σ_L²)'],
    'f-eoq-sensitivity': ['TC(Q)/TC(Q*) = ½·(Q/Q* + Q*/Q)'],
    'f-lp-canonical': ['max Z = cᵀx', 'Ax ≤ b, x ≥ 0, b ≥ 0'],
    'f-lp-duality': ['y = c_B B⁻¹', 'cᵀx* = bᵀy*', 'y_i = ∂Z*/∂b_i'],
    // the anchor was taken off a form that mixed dimensions (a component on the left, a vector on the right)
    'f-reduced-cost': ['rc = c − Aᵀy', 'c_j − Σ_i a_ij·y_i'],
    'f-complementary-slackness': ['s_i·y_i = 0', 'x_j·rc_j = 0'],
    'f-rhs-range': ['ΔZ* = y_i·δ', '[−allowableDecrease, +allowableIncrease]'],
    'f-toc-capacity': ['cap_j = (c_j·μ_j·A_j)/v_j', 'Π_{k≥j} y_k', 'TH = min(спрос'],
    'f-throughput-per-constraint-minute': ['T/CU = T_j/a_ij'],
    'f-throughput-accounting': ['T = выручка − TVC', 'NP = T − OE', 'ROI = (T − OE)/I', 'ΔT − ΔOE > 0'],
    'f-buffer-protection': ['bufferHours = bufferUnits/drumRate', 'max(0, disruptionHours − bufferHours)', 'minBufferUnits = drumRate·disruptionHours'],
    'f-migration-factor': ['migrationFactor = nextLimit/cap', 'cap·(factor − migrationFactor)'],
    'f-rope-release': ['ropeRelease = TH/Πy', 'pushRelease = спрос/Πy'],
    'f-irr': ['NPV(r) = Σ_t CF_t/(1+r)ᵗ'],
    'f-annuity-eac': ['AF(r,n) = (1 − (1+r)⁻ⁿ)/r', 'EAC = PV затрат/AF(r,n)', 'capex + opex·AF − salvage·(1+r)⁻ⁿ'],
    'f-payback': ['|cum_{t−1}|/(cum_t − cum_{t−1})', 'Σ_{k≤t} CF_k/(1+r)ᵏ'],
    'f-ccc': ['CCC = DIO + DSO − DPO', 'DIO = Запасы/COGS·дней', 'DSO = Дебиторка/Выручка·дней', 'DPO = Кредиторка/COGS·дней'],
    'f-tdabc-rate': ['ставка = затраты на ресурс/практическая мощность', '(практическая мощность − потреблённая)·ставка'],
    'f-rework-multiplier': ['= 1/(1−p)', 't·ставка·p/(1−p)'],
    'f-frozen-capital': ['WIP = λ·W', 'заморожено = v·λ·W', 'v·λ·(W_до − W_после)'],
    'f-variability-wait-ratio': ['Wq_после/Wq_до = (Ca² + Cs²_после)/(Ca² + Cs²_до)'],
    // ── Corpus section 7. Same anchor principle — a typo in the VISIBLE string
    //    fails the test, because the engine reads its own formulas, not these.
    'f-cobham-priority-wq': ['Wq_k = R / ((1 − σ_{k−1})·(1 − σ_k))', 'R = Σ_i λ_i·E[S_i²]/2'],
    'f-priority-conservation': ['Σ_k ρ_k·Wq_k = ρ·R/(1 − ρ)'],
    'f-retry-attempts-dlq': ['E[N] = (1 − p^m)/(1 − p)', 'P(DLQ) = p^m', 'ρ_эфф = λ·E[N]/(c·μ)'],
    'f-forkjoin-bounds': ['max_i W_i ≤ W_join ≤ Σ_i W_i'],
    'f-expected-max-exponential': ['E[max] = τ·H_k', 'H_k = Σ_{j=1..k} 1/j'],
    'f-markov-stationary': ['πP = π', 'Σ_i π_i = 1'],
    'f-mm1k-blocking': ['π_n = (1 − ρ)·ρ^n/(1 − ρ^(K+1))', 'TH = λ·(1 − π_K)'],
    // ── Corpus section 8 (delay node). "Wq ≡ 0" is in the VISIBLE string on
    //    purpose: replacing it with "Wq ≈ …" would give the transit a queue back.
    'f-mginf-in-transit': ['L = λ·E[S]', 'N ~ Пуассон(λ·E[S])', 'Var[N] = E[N]', 'W = E[S]', 'Wq ≡ 0'],
    // batch trip on a transit, corpus §8.8
    'f-batch-trip-wait': ['W_рейса = (N − 1) / (2λ)', 'L_ждут = (N − 1) / 2'],
    // mechanisms of the tool — corpus §9.3, §9.5, §9.8; the numbers are checked by packages/solver/src/reference-c2.test.ts
    'f-psa': ['Lq_PSA = Σ Lq_M/M/c(λ, μ, c_i) · d_i / T', 'ρ_i = λ / (c_i · μ)'],
    'f-erlang-a': ['P(уход) = θ · Lq / λ', 'поток обслуженных = λ · (1 − P(уход))'],
    'f-ps-sojourn': ['W = τ / (1 − ρ)', 'L = ρ / (1 − ρ)', 'ρ = λ · τ'],
    // process mechanics — corpus §11.1, §11.3, §11.5; the numbers are checked by core tests (service-pace, preemption-repeat, asset-failure)
    'f-service-pace-mix': ['E[S_eff] = E[S] · Σ w_i · f_i'],
    'f-preemptive-resume-wq': ['W_k = E[S_k]/(1 − σ_{k−1}) + R_k / ((1 − σ_{k−1})·(1 − σ_k))', 'R_k = Σ_{i ≤ k} λ_i·E[S_i²]/2'],
    'f-preemptive-repeat-work': ['E[T] = E[(e^{λ_H·S} − 1)/λ_H]', 'E[T] = m/(1 − λ_H·m)'],
    'f-effective-rho-availability': ['ρ_eff = ρ / A', 'A = MTBF / (MTBF + MTTR)'],
  };

  for (const [id, needles] of Object.entries(EXPECT)) {
    it(`${id}: содержит ${needles.join(' · ')}`, () => {
      const f = byId(id);
      for (const needle of needles) expect(f.formula, id).toContain(needle);
    });
  }

  it('эталонная таблица покрывает все формулы (новая формула → добавь видимую строку)', () => {
    for (const f of REF_FORMULAS) expect(EXPECT[f.id], `нет эталона видимой строки для ${f.id}`).toBeTruthy();
  });
});

describe('условия применимости (каверзы корпуса)', () => {
  it('f-little: стационарность', () => {
    expect(byId('f-little').conditions).toContain('Стационарность');
  });
  it('f-kingman-vut: приближение, взрыв при ρ→1', () => {
    const f = byId('f-kingman-vut');
    expect(f.conditions).toContain('Приближение');
    expect(f.onViolation).toContain('ρ→1');
  });
  it('f-xmr-limits: пределы на стабильном процессе, не пересчитывать под каждую точку', () => {
    const f = byId('f-xmr-limits');
    expect(f.conditions).toContain('стабильном');
    expect(f.onViolation).toContain('Не пересчитывать');
  });
  it('f-mape: взрывается у нуля', () => {
    expect(byId('f-mape').onViolation).toContain('нуля');
  });
  it('f-dpmo-sigma: 1.5σ — конвенция, а не закон (0.002 DPMO)', () => {
    const f = byId('f-dpmo-sigma');
    expect(f.conditions).toContain('1.5σ');
    expect(f.onViolation).toContain('0.002 DPMO');
  });
  it('f-mginf-in-transit: загрузка НЕ определена, при конечных приборах разбор меняется', () => {
    const f = byId('f-mginf-in-transit');
    expect(f.conditions, 'С1: ожидание ≡ 0 только без рейса и места').toContain('без партии-рейса и без вместимости места');
    // conditions must name the source of insensitivity, and onViolation both boundaries:
    // "ρ is undefined" and "a finite number of servers → this is already M/G/c with a queue".
    expect(f.conditions).toContain('приборов столько, сколько нужно');
    expect(f.onViolation).toContain('НЕ ОПРЕДЕЛЕНА');
    expect(f.onViolation).toContain('M/G/c');
    expect(f.onViolation).toContain('Кингман');
    // and the formula itself does NOT promise waiting: IDENTICALLY zero, not "zero at these λ and μ"
    expect(f.formula).toContain('Wq ≡ 0');
    expect(f.formula, 'ожидание записано как результат расчёта — у M/G/∞ его не существует').not.toContain('Wq =');
  });
  it('f-se-cv: помечена verify (корпус: [verify])', () => {
    expect(byId('f-se-cv').verify).toBe(true);
  });
  it('каверза вторичных источников: Erlang C, P–K, propagation помечены verify', () => {
    for (const id of ['f-mmc-erlang-c', 'f-pollaczek-khinchine', 'f-propagation-cd2']) {
      expect(byId(id).verify, id).toBe(true);
    }
  });
});

/**
 * THE APPLICABILITY BOUNDARY IS A MANDATORY FIELD.
 *
 * The tool sells not a formula but the knowledge of WHEN it stops working:
 * that is exactly what sets it apart from a calculator. An audit once found 11
 * formulas out of 63 bare — the player read the form with no hint of where it lies.
 *
 * So `conditions` is mandatory for EVERY formula. `onViolation` — for all but
 * those with nothing to violate: definitions and exact identities. The list of
 * exceptions is closed and named explicitly, so that "nothing to violate" does
 * not become an excuse.
 */
describe('у каждой формулы названа граница применимости', () => {
  const NO_VIOLATION_OK = new Set([
    'f-mmc-erlang-c', 'f-erlang-b', 'f-pollaczek-khinchine',
    'f-utilization-law', 'f-newsvendor-fractile', 'f-ses',
  ]);

  it('conditions есть у всех — без исключений', () => {
    const naked = REF_FORMULAS.filter((f) => !f.conditions || f.conditions.trim() === '');
    expect(naked.map((f) => f.id), `без conditions: ${naked.map((f) => f.id).join(', ')}`).toEqual([]);
  });

  it('onViolation есть у всех, кроме поимённого списка определений и тождеств', () => {
    const naked = REF_FORMULAS.filter((f) => !f.onViolation || f.onViolation.trim() === '').map((f) => f.id);
    const unexpected = naked.filter((id) => !NO_VIOLATION_OK.has(id));
    expect(unexpected, `новые формулы без onViolation: ${unexpected.join(', ')}`).toEqual([]);
    // and conversely: the exception list must not go stale
    const stale = [...NO_VIOLATION_OK].filter((id) => !naked.includes(id));
    expect(stale, `в списке исключений лишние: ${stale.join(', ')}`).toEqual([]);
  });

  it('граница — это текст про условия, а не отписка', () => {
    const tooShort = REF_FORMULAS.filter((f) => (f.conditions ?? '').length < 40);
    expect(tooShort.map((f) => `${f.id}: «${f.conditions}»`)).toEqual([]);
  });
});
