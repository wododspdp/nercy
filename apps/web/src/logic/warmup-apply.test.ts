/**
 * Ф51-Б2 (ревью): решение кнопки «применить прогрев».
 *
 * Ревьюер прогнал четыре мутации ПО РАЗМЕТКЕ панели, и все четыре пережили
 * полный набор из 3218 тестов — компонент не исполнялся ни одним замком:
 *   P1 кнопка не сохраняет окно наблюдения (подпись с ценой становится ложью);
 *   P2 кнопка активна, когда прогрев уже стоит;
 *   P3 кнопка рисуется при NaN-рекомендации;
 *   P4 подпись называет чужое окно наблюдения.
 * Здесь каждая закрыта на чистой функции.
 */
import { describe, it, expect } from 'vitest';
import { planWarmupApply, warmupApplyLabel } from './warmup-apply.js';
import type { WarmupDiagnosis } from './run-length.js';

/** Минимальный диагноз нужной формы: нас интересует только решение по нему. */
function diag(patch: Partial<WarmupDiagnosis>): WarmupDiagnosis {
  return {
    verdict: 'warmup-found',
    recommendedWarmup: 2_850,
    mserTime: 2_850,
    welchTime: 2_100,
    agree: true,
    lines: [],
    advice: { configured: 1_000, ratio: 2.85, text: '' },
    ...patch,
  } as WarmupDiagnosis;
}

const CURRENT = { warmup: 1_000, horizon: 8_000 };

describe('Ф51-Б2 ревью P1: окно наблюдения сохраняется, и подпись говорит правду', () => {
  it('горизонт двигается вместе с прогревом — окно то же самое', () => {
    const p = planWarmupApply(diag({}), CURRENT);
    expect(p.offered).toBe(true);
    expect(p.warmup).toBe(2_850);
    expect(p.observedWindow).toBe(7_000);
    expect(p.horizon - p.warmup).toBe(7_000);
    expect(p.horizon).toBe(9_850);
  });

  it('🔴 подпись называет ТО ЖЕ окно и ТОТ ЖЕ горизонт, что применятся', () => {
    const p = planWarmupApply(diag({}), CURRENT);
    const label = warmupApplyLabel(p, CURRENT);
    // мутация «подпись про чужое окно» переживала набор: цену никто не сверял
    expect(label).toContain(String(p.observedWindow));
    expect(label).toContain(String(p.horizon));
    expect(label).toContain(String(CURRENT.horizon));
  });

  it('на нестандартном окне цена пересчитывается, а не берётся из дефолтов', () => {
    const p = planWarmupApply(diag({ recommendedWarmup: 500 }), { warmup: 200, horizon: 1_200 });
    expect(p.observedWindow).toBe(1_000);
    expect(p.horizon).toBe(1_500);
    expect(warmupApplyLabel(p, { horizon: 1_200 })).toContain('1500');
  });
});

describe('Ф51-Б2 ревью P2: «уже стоит» — не повод рисовать рабочую кнопку', () => {
  it('рекомендация равна текущему прогреву → already', () => {
    const p = planWarmupApply(diag({ recommendedWarmup: 1_000 }), CURRENT);
    expect(p.offered).toBe(true);
    expect(p.already).toBe(true);
    expect(warmupApplyLabel(p, CURRENT)).toBe('уже стоит в прогоне');
  });

  it('округление учитывается: 1000.4 — это те же 1000', () => {
    expect(planWarmupApply(diag({ recommendedWarmup: 1_000.4 }), CURRENT).already).toBe(true);
    expect(planWarmupApply(diag({ recommendedWarmup: 1_000.6 }), CURRENT).already).toBe(false);
  });
});

describe('Ф51-Б2 ревью P3/MED-4: не предлагать то, что не измерено', () => {
  it('🔴 «на режим не вышла» — число это ДЛИНА ПИЛОТА, а не разгон', () => {
    // замер ревью: λ=1.02, пилот 24 000 → recommendedWarmup = 24 000,
    // Number.isFinite → true, и клик ставил прогрев ×24 к дефолту
    const p = planWarmupApply(diag({ verdict: 'not-reached', recommendedWarmup: 24_000 }), CURRENT);
    expect(p.offered).toBe(false);
    expect(p.warmup).toBe(CURRENT.warmup); // ничего не меняем
    expect(p.refusal).toMatch(/длина пилота|не нашла/);
  });

  it('мало данных для диагноза — тоже не предлагаем, и говорим почему', () => {
    const p = planWarmupApply(diag({ verdict: 'too-short', recommendedWarmup: NaN }), CURRENT);
    expect(p.offered).toBe(false);
    expect(p.refusal).toMatch(/не хватило/);
  });

  it('NaN-рекомендация не проходит даже при благополучном вердикте', () => {
    const p = planWarmupApply(diag({ recommendedWarmup: NaN }), CURRENT);
    expect(p.offered).toBe(false);
  });

  it('явный отказ диагностики передаётся человеку дословно', () => {
    const p = planWarmupApply(diag({ refusal: 'пилот короче разгона' }), CURRENT);
    expect(p.offered).toBe(false);
    expect(p.refusal).toBe('пилот короче разгона');
  });

  it('без диагностики кнопки нет и объяснять нечего', () => {
    const p = planWarmupApply(null, CURRENT);
    expect(p.offered).toBe(false);
    expect(p.refusal).toBeUndefined();
  });
});
