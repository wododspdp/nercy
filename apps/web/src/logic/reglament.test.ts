/** Import of rate-card rules — on a fixture. */
import { describe, it, expect } from 'vitest';
import { rulesFromReglament } from './reglament.js';
import { resolveRules, confirmInterpretation } from './core-rules.js';

const T = (id: string, category: string, rate: number, unit: string, ref = '2.6') =>
  ({ id, kind: 'tariff', statement: `${category} — ${rate} GEL/${unit}`, params: { category, rate_gel: rate, unit }, ref });
const P = (id: string, rate: number | undefined, unit: string, priority: unknown, ref = '2.6') =>
  ({ id, kind: 'priority', statement: `всегда ${rate}`, params: { ...(rate !== undefined ? { rate_gel: rate } : {}), unit, priority }, ref });

describe('импорт регламента', () => {
  it('вид → категория, категория → вид случая, ставка → число с единицей, прочее — текст', () => {
    const { rules } = rulesFromReglament({ rules: [
      T('A', 'Обычные вещи', 5, 'кг'),
      { id: 'B', kind: 'ordering', statement: 'сначала трек', params: {}, ref: '1.2' },
      { id: 'C', kind: 'threshold', statement: 'доля ТНВТ ≤ 30 %', params: { max_pct: 30 }, ref: '4.1' },
      { id: 'D', kind: 'tariff', statement: 'документы — 68', params: { budget_gel: 68 }, ref: '3.3' },
      { id: 'E', kind: 'constraint', statement: 'не больше 30 GEL/кг', params: { max_share_pct: 55 }, ref: '3.3' },
    ] });
    expect(rules.map((r) => [r.id, r.category, r.where, r.subject, r.requirement, r.precedence])).toEqual([
      ['A', 'tariff', [{ kind: 'case-kind', id: 'Обычные вещи' }], 'ставка п.2.6, GEL/кг', { kind: 'value', value: 5, unit: 'GEL/кг' }, 0],
      ['B', 'order', [{ kind: 'system', id: '@system' }], 'ordering: B', { kind: 'text', text: 'сначала трек' }, 0],
      ['C', 'threshold', [{ kind: 'system', id: '@system' }], 'threshold: C', { kind: 'range', max: 30, unit: '%' }, 0],
      ['D', 'tariff', [{ kind: 'system', id: '@system' }], 'tariff: D', { kind: 'value', value: 68, unit: 'GEL' }, 0],
      ['E', 'limit', [{ kind: 'system', id: '@system' }], 'constraint: E', { kind: 'range', max: 55, unit: '%' }, 0],
    ]);
    expect(rules[0]!.sources).toEqual([{ kind: 'document', note: 'регламент «Консоль» п.2.6' }]);
    expect(rules.every((r) => r.formal && r.written && r.hardness === 'internal' && r.enforced === 'unknown')).toBe(true);
  });

  it('приоритет: старшинство 100 − priority; привязка к ЕДИНСТВЕННОМУ тарифу того же раздела', () => {
    const { rules, unbound } = rulesFromReglament({ rules: [
      T('RX', 'Рецептурные', 7, 'шт'),
      T('BZ', 'PartnerShop', 3, 'шт'),
      T('BZ33', 'PartnerShop WB/OZ', 3, 'шт', '3.3'), // another section — not a candidate
      T('KG7', 'Семена', 7, 'кг'), // the same rate, another unit — not a candidate
      P('P-RX', 7, 'шт', 1),
      P('P-BZ', 3, 'шт', 2),
      P('P-NONE', undefined, 'шт', 3),
    ] });
    const by = new Map(rules.map((r) => [r.id, r]));
    expect(by.get('P-RX')!.where).toEqual([{ kind: 'case-kind', id: 'Рецептурные' }]);
    expect(by.get('P-RX')!.precedence).toBe(99);
    expect(by.get('P-BZ')!.where).toEqual([{ kind: 'case-kind', id: 'PartnerShop' }]);
    expect(by.get('P-BZ')!.precedence).toBe(98);
    expect(by.get('P-NONE')!.where).toEqual([{ kind: 'system', id: '@system' }]);
    expect(unbound).toEqual(['P-NONE']);
    // several candidate tariffs — bound to ALL of them, marked as an "interpretation"
    const amb = rulesFromReglament({ rules: [T('X1', 'Первое', 7, 'шт'), T('X2', 'Второе', 7, 'шт'), P('P', 7, 'шт', 1)] });
    expect(amb.unbound).toEqual([]);
    expect(amb.rules[2]!.where).toEqual([{ kind: 'case-kind', id: 'Первое' }, { kind: 'case-kind', id: 'Второе' }]);
    expect(amb.rules[2]!.interpretation).toMatch(/привязан по ставкам к 2 тарифам/);
    expect(amb.interpreted).toEqual(['P']);
    // "per piece" and "per kg" pairs for a priority with two modes
    const two = rulesFromReglament({ rules: [
      { id: 'U5', kind: 'tariff', statement: 'до 5', params: { category: 'до 5 штук', rate_gel: 2, unit: 'шт', max_qty: 5 }, ref: '2.6' },
      { id: 'O5', kind: 'tariff', statement: 'свыше 5', params: { category: 'свыше 5 штук', rate_gel: 7, unit: 'кг', min_qty_exclusive: 5 }, ref: '2.6' },
      T('K7', 'Семена', 7, 'кг'), // the same rate 7 GEL/kg but without a threshold — not a priority mode
      { id: 'PR', kind: 'priority', statement: 'обычные', params: { threshold_qty: 5, per_piece_gel: 2, per_kg_gel: 7, priority: 3 }, ref: '2.6' },
    ] });
    expect(two.rules[3]!.where).toEqual([{ kind: 'case-kind', id: 'до 5 штук' }, { kind: 'case-kind', id: 'свыше 5 штук' }]);
  });

  it('У8: вид случая из текста «Раздел: <вид> — …» с меткой «трактовка»; «по умолчанию» уступает частным', () => {
    const { rules, interpreted } = rulesFromReglament({ rules: [
      { id: 'D', kind: 'tariff', statement: 'Бюджет: Бюджет по умолчанию — 15 GEL / кг.', params: { rate_gel: 15, unit: 'кг' }, ref: '3.3' },
      { id: 'C', kind: 'tariff', statement: 'Бюджет: Косметика — 20 GEL / кг.', params: { rate_gel: 20, unit: 'кг' }, ref: '3.3' },
      { id: 'N', kind: 'tariff', statement: 'Без двоеточия и тире', params: { rate_gel: 1, unit: 'литр' }, ref: '3.3' },
      T('X', 'Своя категория', 5, 'кг', '3.3'),
    ] });
    const by = new Map(rules.map((r) => [r.id, r]));
    expect(by.get('C')!.where).toEqual([{ kind: 'case-kind', id: 'Косметика' }]);
    expect(by.get('C')!.interpretation).toBe('вид случая из текста: «Косметика»');
    expect(by.get('C')!.interpretationConfirmed).toBe(false);
    expect(by.get('D')!.where).toEqual([{ kind: 'system', id: '@system' }]);
    expect(by.get('D')!.precedence).toBe(-1);
    expect(by.get('N')!.interpretation).toBeUndefined();
    expect(by.get('X')!.interpretation).toBeUndefined(); // a category from the field is not an interpretation
    expect(interpreted).toEqual(['D', 'C']);
    // the cosmetics rule overrides the default by precedence, no contradiction
    const res = resolveRules(rules).find((x) => x.scope === 'case-kind:Косметика')!;
    expect(res.effective).toEqual(['C']);
    expect(res.overridden.map((o) => o.id)).toEqual(['D']);
    expect(res.contradictions).toEqual([]);
    // an interpretation is NOT applied silently as confirmed — the group stays flagged until the owner confirms it
    expect(res.unconfirmed).toEqual(['C', 'D']);
    const ok = resolveRules(rules.map(confirmInterpretation)).find((x) => x.scope === 'case-kind:Косметика')!;
    expect(ok.unconfirmed).toBeUndefined();
  });

  it('ревью У7: своя категория у приоритета главнее привязки по ставке', () => {
    const { rules, unbound } = rulesFromReglament({ rules: [
      T('A', 'Лекарства', 7, 'шт'), T('B', 'Семена', 7, 'шт'),
      { id: 'P', kind: 'priority', statement: 'x', params: { category: 'Лекарства', rate_gel: 7, unit: 'шт', priority: 1 }, ref: '2.6' },
    ] });
    expect(rules[2]!.where).toEqual([{ kind: 'case-kind', id: 'Лекарства' }]);
    expect(rules[2]!.precedence).toBe(99);
    expect(unbound).toEqual([]);
  });

  it('ревью У8: тире любое; после тире — число; «кроме … по умолчанию» — не умолчание', () => {
    const one = (statement: string) => rulesFromReglament({ rules: [{ id: 'R', kind: 'tariff', statement, params: { rate_gel: 1, unit: 'кг' }, ref: '3.3' }] }).rules[0]!;
    expect(one('Бюджет: Косметика – 20 GEL / кг.').where).toEqual([{ kind: 'case-kind', id: 'Косметика' }]);
    expect(one('Бюджет: Косметика - 20 GEL / кг.').where).toEqual([{ kind: 'case-kind', id: 'Косметика' }]);
    expect(one('Бюджет: До 2 кг — минимальная стоимость 30 GEL.').where).toEqual([{ kind: 'case-kind', id: 'До 2 кг' }]);
    expect(one('Бюджет: Лекарства — рецептурные — 7 GEL / шт.').where).toEqual([{ kind: 'case-kind', id: 'Лекарства — рецептурные' }]);
    expect(one('Внимание: ставка пересматривается ежегодно — см. приказ').interpretation).toBeUndefined();
    const notDefault = one('Бюджет: Всё, кроме того, что идёт по умолчанию — 16 GEL / кг.');
    expect(notDefault.precedence).toBe(0);
    expect(one('Бюджет: Бюджет по умолчанию — 15 GEL / кг.').precedence).toBe(-1);
  });

  it('громко, но локально (01.10): правило с дефектом — в rejected с причиной, остальные импортируются; дубль id и нет rules — отказ целиком', () => {
    const one = (r: unknown, re: RegExp): void => {
      const x = rulesFromReglament({ rules: [T('OK', 'x', 1, 'кг'), r] });
      expect(x.rules.map((q) => q.id)).toEqual(['OK']);
      expect(x.rejected).toHaveLength(1);
      expect(x.rejected[0]!.reason).toMatch(re);
    };
    one({ id: 'A', kind: 'магия', statement: 's', params: {}, ref: '1' }, /неизвестный вид «магия»/);
    one(P('P', 7, 'шт', 0), /целое ≥ 1/);
    one(P('P', 7, 'шт', 1.5), /целое ≥ 1/);
    one(P('P', 7, 'шт', '1'), /целое ≥ 1/);
    one({ id: 'A', kind: 'tariff', statement: '', params: {}, ref: '1' }, /statement/);
    one({ id: 'A', kind: 'tariff', statement: 's', params: [], ref: '1' }, /params/);
    one({ id: 'а-кириллица', kind: 'tariff', statement: 's', params: {}, ref: '1' }, /латиница/);
    one('мусор', /rules\[1\] — объект/);
    expect(rulesFromReglament({ rules: [T('OK', 'x', 1, 'кг')] }).rejected).toEqual([]);
    // disputed (a question to the owner) — entirely
    expect(() => rulesFromReglament({ rules: [T('A', 'x', 1, 'кг'), T('A', 'y', 2, 'кг')] })).toThrow(/повторяется/);
    expect(() => rulesFromReglament({})).toThrow(/нет массива rules/);
    // a refused priority gets neither into "unbound" nor into "interpretations"
    const x = rulesFromReglament({ rules: [P('P', 7, 'шт', 0)] });
    expect([x.unbound, x.interpreted]).toEqual([[], []]);
  });
});

describe('регламент — замок выжившего мутанта (01.10)', () => {
  it('приоритет, ушедший в «непривязанные», но отказанный проверкой паспорта, — не в списке непривязанных', () => {
    const x = rulesFromReglament({ rules: [P('р-кириллица', 7, 'шт', 1)] });
    expect(x.rejected.map((r) => r.id)).toEqual(['р-кириллица']);
    expect(x.unbound).toEqual([]);
  });
});
