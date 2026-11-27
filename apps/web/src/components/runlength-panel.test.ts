/**
 * Ф51-Б2 (ревью-2, LOW-12): ПРОВОДКА ПАНЕЛИ ПРОГРЕВА.
 *
 * Ревьюер вставил `throw new Error('МУТАНТ')` в тела `RunLengthPanel`,
 * `SensitivityPanel` и `RunExportPanel` — полный набор из 3260 тестов дал ТОТ ЖЕ
 * результат и ни одного упоминания: компоненты не исполнялись ничем. Решение
 * кнопки жило в чистом `warmup-apply.ts` и было заперто мутациями, но то, что
 * панель это решение ЗОВЁТ и печатает его числа, не проверялось.
 *
 * Здесь рендерится чистая `WarmupDiagnosisView` (`renderToStaticMarkup`,
 * окружение `node`) — тот же приём, что у `BalanceView` и `DistributionView`.
 * JSX в тесте не пишется намеренно: раннер собирает только `*.test.ts`, и файл
 * с `.tsx` просто не запустился бы — «пруф» существовал бы, ни разу не
 * исполнившись.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WarmupDiagnosisView } from './RunLengthPanel.js';
import { planWarmupApply, warmupApplyLabel } from '../logic/warmup-apply.js';
import type { WarmupDiagnosis } from '../logic/run-length.js';
import { mser, welchTruncation } from '@ops/analytic';

function diag(patch: Partial<WarmupDiagnosis>): WarmupDiagnosis {
  return {
    verdict: 'warmup-found',
    recommendedWarmup: 2_850,
    mserTime: 2_850,
    welchTime: 2_100,
    agree: true,
    // вложенные отчёты методов — из НАСТОЯЩИХ функций, а не выдуманные литералы:
    // панель печатает их вердикты дословно, и подделка проверяла бы подделку
    mser: mser([]),
    welch: welchTruncation([]),
    lines: ['строка разбора один', 'строка разбора два'],
    advice: { configured: 1_000, ratio: 2.85, text: '' },
    ...patch,
  } as WarmupDiagnosis;
}

const CURRENT = { warmup: 1_000, horizon: 8_000 };

/** Рендер панели ровно так, как её собирает `RunLengthPanel`. */
function render(d: WarmupDiagnosis, current = CURRENT, running = false): string {
  const plan = planWarmupApply(d, current);
  return renderToStaticMarkup(createElement(WarmupDiagnosisView, {
    diag: d,
    warmup: current.warmup,
    plan,
    planLabel: warmupApplyLabel(plan, { horizon: current.horizon }),
    running,
    onApply: () => undefined,
  }));
}

describe('проводка: панель печатает числа ИЗ модуля решения', () => {
  it('кнопка несёт рекомендованный прогрев, а подпись — цену', () => {
    const html = render(diag({}));
    expect(html).toContain('Применить прогрев 2850');
    expect(html).toContain('окно наблюдения 7000');
    expect(html).toContain('9850'); // новый горизонт — тот же, что вернул модуль
  });

  it('🔴 «задано» берётся из ЖИВОГО прогрева, а не из снимка диагностики', () => {
    // снимок говорит «задано 1000», а в прогоне уже 2850 — экран обязан
    // показывать второе, иначе он спорит сам с собой (MED-5 круга 3)
    const html = render(diag({}), { warmup: 2_850, horizon: 9_850 });
    expect(html).toContain('задано ');
    // ⚠ подстрока «задано 1000» НЕ РАБОТАЕТ как проверка: между словом и числом
    //   стоит <span>, и такой строки нет ни в честной разметке, ни в мутантской
    //   (мутация «печатать снимок» её пережила). Проверяем ЧИСЛО В ЯЧЕЙКЕ.
    expect(html).toMatch(/>2850</);
    expect(html).not.toMatch(/>1000</); // снимок диагностики на экран не попадает
    expect(html).toContain('1.0×'); // отношение пересчитано по живому числу
  });

  it('🔴 при «на режим не вышла» кнопки НЕТ, но причина названа', () => {
    const html = render(diag({ verdict: 'not-reached', recommendedWarmup: 24_000 }));
    expect(html).not.toContain('Применить прогрев');
    expect(html).toMatch(/длина пилота|не нашла/);
  });

  it('во время прогона кнопка отключена', () => {
    expect(render(diag({}), CURRENT, true)).toContain('disabled');
    expect(render(diag({}), CURRENT, false)).not.toContain('disabled');
  });

  it('вердикт и разбор двух методов доезжают до экрана', () => {
    const html = render(diag({ mserTime: 2_850, welchTime: 2_100 }));
    expect(html).toContain('разгон найден');
    expect(html).toContain('2850');
    expect(html).toContain('2100');
    expect(html).toContain('строка разбора один');
    expect(html).toContain('два независимых метода согласны');
  });

  it('расхождение методов названо словами, а не только цветом', () => {
    const html = render(diag({ agree: false }));
    expect(html).toContain('методы расходятся');
  });
});
