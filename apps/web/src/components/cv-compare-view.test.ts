/**
 * Ф52 п.2: ПРОВОДКА СРАВНЕНИЯ cv — ЧЕТВЁРТЫЙ ПОТРЕБИТЕЛЬ ОКНА.
 *
 * ЗАМЕР БАЗЫ: `throw new Error('МУТАНТ')` в теле `CvCompare` пережил весь набор
 * (158 файлов / 3325 тестов) — компонент не исполнялся ничем. Числа в нём
 * считает чистый `compareSourceCv`, и он своими тестами покрыт; не проверено
 * было ровно то, что панель эти числа ПЕЧАТАЕТ.
 *
 * Второй долг — свежесть окна (роадмап v6, Ф52 п.2). Отчёт живёт в локальном
 * состоянии панели, а окно она читает из стора живьём: после смены окна таблица
 * оставалась от старого прогона и молчала об этом. Три соседние панели получили
 * `window-freshness` при починке MED-7, эта была забыта.
 *
 * Все числа здесь — из НАСТОЯЩЕГО `compareSourceCv`, а не литералы.
 * JSX не пишется намеренно: раннер собирает только `*.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildCvReport, compareSourceCv, cvVerdict } from '../logic/cv-compare.js';
import { SANDBOX_SINK, fmtMetric, type SandboxNet } from '../logic/sandbox.js';
import type { RunWindow } from '../logic/window-freshness.js';
import { CvCompareView } from './SandboxPanel.js';

const net: SandboxNet = {
  source: { lambda: 0.7, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};
/** Сеть, где ρ ≥ 1: сравнивать cv там нечего, и вердикт обязан это сказать. */
const overloaded: SandboxNet = {
  source: { lambda: 1.4, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
};

const WINDOW: RunWindow = { warmup: 1_000, horizon: 30_000 };
const RUN = { seed: 20260728, replications: 6, ...WINDOW };

const cmp = compareSourceCv(net, [1, 3], RUN);
const cmpUnstable = compareSourceCv(overloaded, [1, 3], RUN);

function render(patch: Partial<Parameters<typeof CvCompareView>[0]> = {}): string {
  return renderToStaticMarkup(createElement(CvCompareView, {
    report: { cmp, window: WINDOW },
    current: WINDOW,
    busy: false,
    error: '',
    onRun: () => undefined,
    ...patch,
  }));
}

describe('сцены настоящие', () => {
  it('обычная сеть устойчива, перегруженная — нет', () => {
    expect(cmp.unstable).toBe(false);
    expect(cmpUnstable.unstable).toBe(true);
    expect(cmpUnstable.maxRho).toBeGreaterThanOrEqual(1);
  });
});

describe('🔴 числа сравнения доезжают до экрана', () => {
  it('обе строки таблицы с их cv и всеми четырьмя метриками', () => {
    const html = render();
    for (const r of cmp.rows) {
      expect(html).toContain(`<b>${r.cv}</b>`);
      expect(html).toContain(`<td>${fmtMetric(r.leadP50, 1)}</td>`);
      expect(html).toContain(`<td>${fmtMetric(r.leadP95, 1)}</td>`);
      expect(html).toContain(`<td>${fmtMetric(r.maxLq, 1)}</td>`);
      expect(html).toContain(`<td>${fmtMetric(r.throughput, 3)}</td>`);
    }
  });

  it('вердикт печатается ДОСЛОВНО тот, что вернула чистая функция', () => {
    expect(render()).toContain(cvVerdict(cmp));
  });

  it('🔴 при ρ≥1 на экране стоит отказ сравнивать, а не «во столько-то раз хуже»', () => {
    const html = render({ report: { cmp: cmpUnstable, window: WINDOW } });
    expect(html).toContain('Сравнивать нечего');
    expect(html).toContain(cmpUnstable.maxRho.toFixed(2));
    expect(html).not.toContain('Разброс прихода стоит ×');
  });

  it('пока не считали — ни таблицы, ни подписи; кнопка есть', () => {
    const html = render({ report: null });
    expect(html).toContain('сравнить cv=1 и cv=3');
    expect(html).not.toContain('cv-window');
    expect(html).not.toContain(cvVerdict(cmp));
  });

  it('ошибка счёта видна, а не уходит в консоль', () => {
    const html = render({ report: null, error: 'сеть не собирается' });
    expect(html).toContain('⛔ сеть не собирается');
  });

  it('во время счёта кнопка отключена и говорит об этом', () => {
    const html = render({ busy: true });
    expect(html).toContain('disabled');
    expect(html).toContain('считаю…');
  });
});

describe('🔴 числа и их окно нельзя рассинхронизировать', () => {
  it('окно отчёта — ровно то, которым считали, а не «текущее»', () => {
    const rep = buildCvReport(net, [1, 3], RUN);
    expect(rep.window).toEqual({ warmup: RUN.warmup, horizon: RUN.horizon });
    // числа те же, что даёт прямой вызов — обёртка ничего не подменяет
    expect(rep.cmp.rows.map((r) => r.leadP95)).toEqual(cmp.rows.map((r) => r.leadP95));
  });

  it('другое окно → И числа другие, И подпись другая (вместе, не порознь)', () => {
    const other = buildCvReport(net, [1, 3], { ...RUN, warmup: 500, horizon: 12_000 });
    expect(other.window).toEqual({ warmup: 500, horizon: 12_000 });
    expect(other.cmp.rows[0]!.leadP95).not.toBe(cmp.rows[0]!.leadP95);
  });

  it('счёт не состоялся — отчёта нет целиком, а не «числа без окна»', () => {
    // бюджет событий: сравнение гоняет вдвое больше прогонов, чем обычный прогон
    expect(() => buildCvReport(net, [1, 3], { ...RUN, horizon: 50_000_000 })).toThrow();
  });
});

describe('🔴 окно отчёта — на экране всегда, расхождение — предупреждением', () => {
  /** Текст ИМЕННО подписи окна, без соседей: плашка расхождения называет оба
   *  окна сама, и `toContain` по всей разметке находил числа в НЕЙ. */
  const windowLine = (html: string): string => {
    const i = html.indexOf('cv-window');
    expect(i, 'подписи окна нет вовсе').toBeGreaterThan(0);
    const from = html.indexOf('>', i) + 1;
    return html.slice(from, html.indexOf('</div>', from));
  };

  it('своё окно названо ЧИСЛАМИ без клика, даже когда всё свежо', () => {
    const html = render();
    expect(html).toContain('cv-window');
    expect(windowLine(html)).toContain('прогрев 1000');
    expect(windowLine(html)).toContain('горизонт 30000');
    expect(html).not.toContain('cv-stale');
  });

  it('🔴 подпись берёт окно ОТЧЁТА, а не текущее окно прогона', () => {
    /* Ревью Ф52: мутация `cmpWindow.warmup` → `current.warmup` ПЕРЕЖИЛА набор.
       Сцена «всё свежо» вырождена (окна равны, ветки неразличимы), а сцена
       расхождения проверялась `toContain` по всей разметке — и оба числа
       находились внутри плашки staleWindowNote, которая называет оба окна сама.
       Подпись, ради которой числа и окно свели в один объект, могла врать. */
    /* Числа текущего окна подобраны так, чтобы НЕ БЫТЬ подстрокой чисел отчёта:
       первая версия ассертила `not.toContain('3000')` при «горизонт 30000» —
       проверка падала на собственной подстроке, а не на дефекте. */
    const line = windowLine(render({ current: { warmup: 777, horizon: 12_345 } }));
    expect(line).toContain('прогрев 1000');    // окно, на котором считали
    expect(line).toContain('горизонт 30000');
    expect(line).not.toContain('777');         // текущее окно сюда не попадает
    expect(line).not.toContain('12345');
  });

  it('🔴 РЕПРО: окно сменили после счёта → отчёт помечен, и ОБА окна названы', () => {
    const html = render({ current: { warmup: 3_000, horizon: 10_000 } });
    expect(html).toContain('cv-stale');
    expect(html).toContain('прогрев 1000, горизонт 30000'); // на чём посчитано
    expect(html).toContain('прогрев 3000, горизонт 10000'); // что стоит сейчас
    expect(html).toContain('пересчитай');
  });

  it('сменился только прогрев — этого уже достаточно для пометки', () => {
    expect(render({ current: { warmup: 1_001, horizon: 30_000 } })).toContain('cv-stale');
  });

  it('сменился только горизонт — тоже', () => {
    expect(render({ current: { warmup: 1_000, horizon: 30_001 } })).toContain('cv-stale');
  });
});
