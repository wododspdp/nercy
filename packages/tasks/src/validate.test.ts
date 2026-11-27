import { describe, it, expect } from 'vitest';
import { validateTask } from './validate.js';
import { CURATED } from './curated.js';

const base = {
  id: 't', tier: 1, title: 'x', domain: 'classic', narrative: 'a',
  source: { id: 'SRC', route: 'A' },
  stations: [
    { id: 'A', serviceMean: 1, out: [{ to: 'OUT', prob: 1 }], servers: { min: 1, max: 2, costPerServer: 100 } },
  ],
  demand: { lambda: 0.5, cv: 1 },
  slo: { p95LeadTime: 5 },
  budget: 300,
  principleTags: ['little'],
};

describe('валидатор TaskDSL', () => {
  it('минимальная валидная задача парсится, mode default = design', () => {
    const r = validateTask(base);
    expect(r.ok, JSON.stringify(r.issues)).toBe(true);
    expect(r.task!.mode).toBe('design'); // backward-compat: v1 без mode
    expect(r.task!.stations[0]!.serviceCv).toBe(1); // default применён
  });

  it('неизвестный principleTag → reject (контролируемый словарь)', () => {
    const r = validateTask({ ...base, principleTags: ['made-up'] });
    expect(r.ok).toBe(false);
  });

  it('неизвестный syllabusTag → reject', () => {
    const r = validateTask({ ...base, syllabusTags: ['MIT_18.05'] });
    expect(r.ok).toBe(false);
  });

  it('неизвестный ключ верхнего уровня → reject (strict)', () => {
    const r = validateTask({ ...base, answer: 42 });
    expect(r.ok).toBe(false);
  });

  it('source.route в несуществующую станцию → reject', () => {
    const r = validateTask({ ...base, source: { id: 'SRC', route: 'NOPE' } });
    expect(r.ok).toBe(false);
  });

  it('нет выхода в сток (все out.to — станции) → reject', () => {
    const r = validateTask({
      ...base,
      stations: [{ id: 'A', serviceMean: 1, out: [{ to: 'A', prob: 1 }], servers: { min: 1, max: 2, costPerServer: 100 } }],
    });
    expect(r.ok).toBe(false);
  });

  it('Σprob ≠ 1 → reject', () => {
    const r = validateTask({
      ...base,
      stations: [{ id: 'A', serviceMean: 1, out: [{ to: 'OUT', prob: 0.7 }], servers: { min: 1, max: 2, costPerServer: 100 } }],
    });
    expect(r.ok).toBe(false);
  });

  it('narrative > 6 строк → reject', () => {
    const r = validateTask({ ...base, narrative: '1\n2\n3\n4\n5\n6\n7' });
    expect(r.ok).toBe(false);
  });

  /**
   * 🔴 Ф53: текст задачи против порога, по которому судит гейт.
   *
   * Пара тестов заведена нарочно ДВОЙНАЯ («по умолчанию FAIL» + «достижимый PASS»),
   * иначе один reject-тест зеленел бы и у правила, которое запрещает вообще любой
   * порог в тексте.
   */
  it('текст обещает НЕ ТОТ порог, что судит гейт → reject с названным расхождением', () => {
    const r = validateTask({ ...base, narrative: 'Цель: p95 ≤ 18 в бюджете.' });
    expect(r.ok, 'расхождение текста и slo пропущено').toBe(false);
    const issue = r.issues.find((i) => i.path === 'narrative');
    expect(issue?.message).toContain('18');
    expect(issue?.message).toContain('5'); // slo.p95LeadTime у base
  });

  it('тот же порог в тексте — задача валидна (правило не запрещает называть цель)', () => {
    const r = validateTask({ ...base, narrative: 'Цель: p95 ≤ 5 в бюджете.' });
    expect(r.ok, JSON.stringify(r.issues)).toBe(true);
  });

  it('текста без числа правило не касается', () => {
    const r = validateTask({ ...base, narrative: 'Разберись с очередью.' });
    expect(r.ok, JSON.stringify(r.issues)).toBe(true);
  });
});

describe('curated pack', () => {
  it('ровно 15 задач, домены покрыты', () => {
    // Ф54: +3 задачи на физику, которой в банке не было (повтор с видимой
    // потерей, узел-задержка, параллельная сборка). Число держится жёстко:
    // молча выпавшая задача — это тихо потерянная тема.
    expect(CURATED).toHaveLength(15);
    const domains = new Set(CURATED.map((t) => t.domain));
    expect(domains).toEqual(new Set(['reconciliation', 'ticketing', 'agency', 'classic']));
    // Ф54: +2 задачи первого тира (повтор, дорога) и +1 второго (сборка)
    expect(CURATED.filter((t) => t.tier === 1)).toHaveLength(8);
    expect(CURATED.filter((t) => t.tier === 2)).toHaveLength(7);
  });

  /**
   * 🔴 Ф53. Тест выше НАЗЫВАЛСЯ «все валидны», но `validateTask` по банку не
   * звал НИ РАЗУ — проверялись только длина, домены и тиры. Сам гейт есть:
   * `loadPack()` в curated.ts валидирует КАЖДУЮ задачу при импорте и бросает.
   * Здесь он перепроверяется явно — с той поправкой, что валидатор судит
   * АВТОРСКУЮ форму, а `CURATED` уже несёт заполненный схемой `solutionExists`
   * (его автору задавать запрещено). Поэтому поля solver'а снимаются, иначе
   * «проверка» падала бы на собственном инварианте проекта и ничего не значила.
   */
  it('🔴 КАЖДАЯ курированная задача проходит validateTask в авторской форме', () => {
    const bad = CURATED
      .map((t) => {
        const { solutionExists: _s, frontier: _f, ...authored } = t as typeof t & { frontier?: unknown };
        return { id: t.id, r: validateTask(authored) };
      })
      .filter((x) => !x.r.ok)
      .map((x) => `${x.id}: ${x.r.issues.map((i) => `${i.path} — ${i.message}`).join('; ')}`);
    expect(bad, 'курированный банк не проходит собственный валидатор').toEqual([]);
  });

  /**
   * Второй, НЕЗАВИСИМЫЙ от валидатора маршрут к тому же факту: сверка идёт не
   * через код правила, а прямым сравнением видимого текста с полем slo. Если
   * кто-то ослабит регэксп в validate.ts, этот замок всё равно покраснеет.
   * ЗАМЕР на 2026-08-11: порог назван в 11 задачах из 12.
   */
  it('🔴 порог из текста задачи совпадает с slo.p95LeadTime (прямое сравнение)', () => {
    const withThreshold = CURATED
      .map((t) => ({ t, m: /p95\s*≤\s*(\d+(?:[.,]\d+)?)/.exec(t.narrative) }))
      .filter((x): x is { t: (typeof CURATED)[number]; m: RegExpExecArray } => x.m !== null);
    // Ф54: 11 → 14, каждая из трёх новых задач называет порог в тексте
    expect(withThreshold.length, 'порог перестали называть в тексте — сверять стало нечего').toBe(14);
    const mismatched = withThreshold
      .filter((x) => Number(x.m[1]!.replace(',', '.')) !== x.t.slo.p95LeadTime)
      .map((x) => `${x.t.id}: текст ${x.m[1]} ≠ slo ${x.t.slo.p95LeadTime}`);
    expect(mismatched, 'игрок видит в одной панели два разных порога').toEqual([]);
  });
});

describe('хуки v3 (§1): зарезервированные точки расширения (non-breaking)', () => {
  it('mLevel и capstone — опциональны, парсятся', () => {
    const r = validateTask({ ...base, mLevel: 3, capstone: true });
    expect(r.ok, JSON.stringify(r.issues)).toBe(true);
    expect(r.task!.mLevel).toBe(3);
    expect(r.task!.capstone).toBe(true);
  });

  it('backward-compat: задача без mLevel/capstone валидна (поля undefined)', () => {
    const r = validateTask(base);
    expect(r.ok).toBe(true);
    expect(r.task!.mLevel).toBeUndefined();
    expect(r.task!.capstone).toBeUndefined();
  });

  it('mLevel вне 1..5 → reject (контролируемый диапазон)', () => {
    expect(validateTask({ ...base, mLevel: 6 }).ok).toBe(false);
    expect(validateTask({ ...base, mLevel: 0 }).ok).toBe(false);
  });

  it('demand пока СТАЦИОНАРНЫЙ: DemandSpec-форма в demand отвергается (union — в Ф11)', () => {
    const r = validateTask({ ...base, demand: { kind: 'spec', trend: { base: 1, slope: 0.1 } } });
    expect(r.ok).toBe(false); // demand=StationaryDemandSchema до Ф11
  });
})

import { DemandSpecSchema } from './dsl.js';
describe('DemandSpecSchema (зарезервирована, Ф11): валидна как отдельная схема', () => {
  it('парсит кусочно-постоянную λ + тренд + сезонность + всплески', () => {
    const spec = {
      kind: 'spec',
      segments: [{ from: 0, lambda: 0.5 }, { from: 100, lambda: 0.9 }],
      trend: { base: 0.5, slope: 0.01 },
      seasonal: { weekly: [1, 1.2, 0.8], sinAmp: 0.3, sinPeriod: 168 },
      spikes: [{ at: 50, magnitude: 2, label: 'промо' }],
    };
    expect(DemandSpecSchema.safeParse(spec).success).toBe(true);
  });
  it('cv default = 1', () => {
    const p = DemandSpecSchema.safeParse({ kind: 'spec' });
    expect(p.success).toBe(true);
    if (p.success) expect(p.data.cv).toBe(1);
  });
})
