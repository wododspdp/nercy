/** Rules — precedence, contradictions, the matrix, constraints on variables, storage. */
import { describe, it, expect } from 'vitest';
import {
  resolveRules, ruleMatrix, varViolations, rulesFromValues, putRule, ruleIssues, compatible, costBenefitApplies,
  type CoreRule,
} from './core-rules.js';
import { takeSnapshot, semanticDiff } from './versions.js';
import { SANDBOX_SINK } from './sandbox.js';

const rule = (p: Partial<CoreRule> & Pick<CoreRule, 'id' | 'subject' | 'requirement'>): CoreRule => ({
  text: p.id, formal: true, hardness: 'internal', sources: [{ kind: 'document', note: 'регламент п.1' }],
  where: [{ kind: 'node', id: 'Касса' }], precedence: 1, category: 'tariff', written: true, enforced: 'yes', ...p,
} as CoreRule);

describe('Ф6: старшинство и противоречия', () => {
  it('«рецептурные — своя цена поверх тарифов» — перебивание старшинством, НЕ противоречие', () => {
    const tariffs = [
      rule({ id: 'tariff-base', subject: 'цена', requirement: { kind: 'value', value: 100, unit: '₾' } }),
      rule({ id: 'tariff-bulk', subject: 'цена', requirement: { kind: 'value', value: 80, unit: '₾' } }),
    ];
    const recipe = rule({ id: 'recipe-own-price', subject: 'цена', precedence: 10, requirement: { kind: 'value', value: 150, unit: '₾' } });
    const [r] = resolveRules([...tariffs, recipe]);
    expect(r!.effective).toEqual(['recipe-own-price']);
    expect(r!.overridden.map((o) => o.id)).toEqual(['tariff-base', 'tariff-bulk']);
    expect(r!.contradictions).toEqual([]);
    // without a superior rule two tariffs of the same precedence are a contradiction
    const [c] = resolveRules(tariffs);
    expect(c!.contradictions).toEqual([['tariff-base', 'tariff-bulk']]);
  });

  it('совместимые диапазоны — не противоречие; непересекающиеся — противоречие; текст — «нужен разбор»', () => {
    expect(compatible({ kind: 'range', max: 3, unit: 'дн' }, { kind: 'range', min: 1, max: 5, unit: 'дн' })).toBe(true);
    expect(compatible({ kind: 'range', max: 1, unit: 'дн' }, { kind: 'value', value: 2, unit: 'дн' })).toBe(false);
    expect(compatible({ kind: 'value', value: 2, unit: 'дн' }, { kind: 'value', value: 2, unit: 'ч' })).toBe('unknown');
    const [r] = resolveRules([
      rule({ id: 'a', subject: 'кто подписывает', requirement: { kind: 'text', text: 'директор' } }),
      rule({ id: 'b', subject: 'кто подписывает', requirement: { kind: 'text', text: 'бухгалтер' } }),
    ]);
    expect(r!.contradictions).toEqual([]);
    expect(r!.needsReview).toEqual([['a', 'b']]);
  });

  it('ревью утра 29.09: два системных правила одного предмета — оба в разборе (было: второе молча выпадало)', () => {
    const sys = [{ kind: 'system' as const, id: '@system' }];
    const res = resolveRules([
      rule({ id: 'A', subject: 'ставка/кг', where: sys, requirement: { kind: 'value', value: 15, unit: 'GEL/кг' } }),
      rule({ id: 'B', subject: 'ставка/кг', where: sys, requirement: { kind: 'value', value: 20, unit: 'GEL/кг' } }),
      rule({ id: 'C', subject: 'ставка/кг', where: sys, requirement: { kind: 'value', value: 20, unit: 'GEL/кг' } }),
    ]);
    expect(res).toEqual([{ scope: 'system:*', subject: 'ставка/кг', effective: ['A', 'B', 'C'], overridden: [], contradictions: [['A', 'B'], ['A', 'C']], needsReview: [] }]);
  });

  it('правило «вся система» действует на каждой цели своего предмета', () => {
    const res = resolveRules([
      rule({ id: 'law-max', subject: 'срок', hardness: 'law', precedence: 100, where: [{ kind: 'system', id: '*' }], requirement: { kind: 'range', max: 3, unit: 'дн' } }),
      rule({ id: 'node-5', subject: 'срок', requirement: { kind: 'value', value: 5, unit: 'дн' } }),
    ]);
    expect(res.map((r) => [r.scope, r.effective, r.overridden.map((o) => o.id)])).toEqual([['node:Касса', ['law-max'], ['node-5']]]);
  });
});

describe('Ф6: матрица, граница, ограничения на переменные, паспорт', () => {
  it('матрица «записано × соблюдается» по узлу', () => {
    const rs = [
      rule({ id: 'a', subject: 's', requirement: { kind: 'text', text: '' }, written: true, enforced: 'yes' }),
      rule({ id: 'b', subject: 's', requirement: { kind: 'text', text: '' }, written: true, enforced: 'no' }),
      rule({ id: 'c', subject: 's', formal: false, requirement: { kind: 'text', text: '' }, written: false, enforced: 'yes' }),
      rule({ id: 'd', subject: 's', requirement: { kind: 'text', text: '' }, where: [{ kind: 'node', id: 'Склад' }] }),
    ];
    const m = ruleMatrix(rs, { kind: 'node', id: 'Касса' });
    expect(m.written.yes).toEqual(['a']);
    expect(m.written.no).toEqual(['b']);
    expect(m.unwritten.yes).toEqual(['c']);
    expect(Object.values(m.written).flat()).not.toContain('d');
  });

  it('цена соблюдения против пользы — не для закона', () => {
    expect(costBenefitApplies(rule({ id: 'x', subject: 's', requirement: { kind: 'text', text: '' }, hardness: 'law' }))).toBe(false);
    expect(costBenefitApplies(rule({ id: 'y', subject: 's', requirement: { kind: 'text', text: '' }, hardness: 'internal' }))).toBe(true);
  });

  it('«числом — ограничение на переменную»: нарушение по вычисленному значению; нет значения — неизвестно, а не «соблюдено»', () => {
    const r = rule({ id: 'lim', subject: 'срок', requirement: { kind: 'range', max: 48, unit: 'ч' }, varConstraint: { varId: 'lead', max: 48 } });
    const vals = new Map([['lead@S1', 30], ['lead@S2', 60]]);
    expect(varViolations([r], vals).violations).toEqual([{ ruleId: 'lim', instance: 'lead@S2', value: 60, bound: 'max', limit: 48 }]);
    expect(varViolations([r], new Map()).unknown).toEqual([{ ruleId: 'lim', varId: 'lead' }]);
  });

  it('паспорт: громкие ошибки', () => {
    expect(ruleIssues(rule({ id: 'плохой id', subject: '', requirement: { kind: 'range' }, where: [] }))).toEqual([
      'id «плохой id» — латиница, цифры, _ . -',
      'нет предмета — не с чем сравнивать на противоречия',
      'не указано, где действует',
      'диапазон без границ',
    ]);
    expect(ruleIssues(rule({ id: 'f', subject: 's', requirement: { kind: 'text', text: '' }, written: false }))).toContain('формальное правило обязано быть записано');
  });
});

describe('Ф6: правила хранятся в значениях системы — едут в снимок и диф версий', () => {
  it('запись → чтение; битый JSON — громко; изменение правила видно в дифе', () => {
    const r = rule({ id: 'recipe', subject: 'цена', precedence: 10, requirement: { kind: 'value', value: 150, unit: '₾' } });
    let v = putRule({}, 'net:A', r);
    expect(rulesFromValues(v, 'net:A')).toEqual([r]);
    expect(() => putRule(v, 'net:A', { ...r, id: 'bad id' })).toThrow(/латиница/);
    const net = { source: { lambda: 1, cv: 1 }, stations: [{ id: 'S1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
    const a = takeSnapshot({ net, variables: [], layerValues: v, systemId: 'net:A' });
    v = putRule(v, 'net:A', { ...r, precedence: 20 });
    const b = takeSnapshot({ net, variables: [], layerValues: v, systemId: 'net:A' });
    expect(semanticDiff(a, b).values.map((c) => `${c.id}.${c.field}`)).toEqual(['legal|@system.rule:recipe']);
    v = putRule(v, 'net:A', { id: 'recipe', delete: true });
    expect(rulesFromValues(v, 'net:A')).toEqual([]);
    const broken = { ...v, [Object.keys(putRule({}, 'net:A', r))[0]!]: { 'rule:recipe': '{не json' } };
    expect(() => rulesFromValues(broken, 'net:A')).toThrow(/битый JSON/);
  });
});

describe('ревью Ф6: правила из значений — форма паспорта проверяется громко', () => {
  it('старшинство строкой, нет where, неизвестное «соблюдается», NaN в требовании — ошибка с id, а не тихая потеря', () => {
    const good = rule({ id: 'r1', subject: 'цена', requirement: { kind: 'value', value: 1 } });
    const key = Object.keys(putRule({}, 'net:A', good))[0]!;
    const at = (r: unknown) => ({ [key]: { 'rule:r1': JSON.stringify(r) } });
    expect(() => rulesFromValues(at({ ...good, precedence: '5' }), 'net:A')).toThrow(/старшинство — число/);
    const { where: _w, ...noWhere } = good;
    expect(() => rulesFromValues(at(noWhere), 'net:A')).toThrow(/где действует/);
    expect(() => rulesFromValues(at({ ...good, enforced: 'maybe' }), 'net:A')).toThrow(/соблюдается/);
    expect(() => rulesFromValues(at({ ...good, requirement: { kind: 'range', min: 'x' } }), 'net:A')).toThrow(/границы/);
    expect(() => putRule({}, 'net:A', { ...good, hardness: 'строгое' as never })).toThrow(/жёсткость/);
  });

  it('NaN в значении переменной — «неизвестно», не «соблюдено»', () => {
    const r = rule({ id: 'lim', subject: 'срок', requirement: { kind: 'range', max: 48 }, varConstraint: { varId: 'lead', max: 48 } });
    expect(varViolations([r], new Map([['lead@S1', NaN]]))).toEqual({ violations: [], unknown: [{ ruleId: 'lim', varId: 'lead' }] });
  });
});

describe('правила из значений: запись с дефектом — отказ записи (01.10)', () => {
  it('битый JSON и невалидное правило — в rejected; годные читаются; строгое чтение — громко', async () => {
    const { rulesFromValuesReport, rulesFromValues, putRule } = await import('./core-rules.js');
    const { layerKey } = await import('./layers/types.js');
    const good = rulesFromValues(putRule({}, 'sys', rule({ id: 'r1', subject: 'цена', requirement: { kind: 'value', value: 1 } })), 'sys')[0]!;
    const k = layerKey('sys', 'legal', '@system');
    const v = { [k]: { [`rule:${good.id}`]: JSON.stringify(good), 'rule:x': '{', 'rule:y': JSON.stringify({ ...good, id: 'z' }) } };
    const r = rulesFromValuesReport(v, 'sys');
    expect(r.items.map((x) => x.id)).toEqual([good.id]);
    expect(r.rejected.map((x) => x.key)).toEqual(['rule:x', 'rule:y']);
    expect(() => rulesFromValues(v, 'sys')).toThrow(/битый JSON/);
  });
});
