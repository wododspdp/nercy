/**
 * Ф51-Б5 — ПРУФ ЭКРАНА: секция реально рисуется и реально несёт числа.
 *
 * «Компонент написан» ≠ «на экране есть число». Здесь компонент ИСПОЛНЯЕТСЯ
 * (`renderToStaticMarkup`) на настоящем прогоне, и разметка проверяется на
 * конкретные величины — не на наличие заголовка.
 *
 * JSX тут не пишется намеренно: раннер собирает только `*.test.ts`
 * (`vitest.config.ts`), поэтому файл с `.tsx` просто не запустился бы —
 * и «пруф» существовал бы, ни разу не исполнившись.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { simulate, type NetworkCfg } from '@ops/core';
import { TransientTool } from './TransientPanel.js';
import { buildRunContext } from '../logic/run-context.js';
import type { SandboxNet } from '../logic/sandbox.js';

/** Прилив: средняя загрузка 0.72, но полокна выше 0.9 (см. series-analysis.test.ts). */
const tideCfg: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'nspp', profile: { kind: 'sinusoid', period: 1_440, base: 0.72, amp: 0.62 } }, route: 'A' },
    { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};
const tideNet: SandboxNet = {
  source: { lambda: 0.72, cv: 1, route: 'A' },
  stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};

function markup(net: SandboxNet, cfg: NetworkCfg, telemetry: Record<string, unknown>): string {
  const rep = simulate(cfg, { seed: 20260805, warmup: 1_440, horizon: 1_440 * 21, telemetry: telemetry as { bucket: number } });
  const ctx = buildRunContext({
    source: 'sandbox',
    title: 'тест',
    net,
    reps: [rep],
    meta: { seed: 20260805, replications: 1, warmup: 1_440, horizon: 1_440 * 21, telemetryBucket: telemetry.bucket as number, source: 'тест' },
  });
  return renderToStaticMarkup(createElement(TransientTool, { ctx }));
}

describe('Ф51-Б5: секция «Во времени» рисуется с числами', () => {
  const html = markup(tideNet, tideCfg, { bucket: 60 });

  it('заголовок и предупреждение «среднее обманывает» на месте', () => {
    expect(html).toContain('Во времени');
    expect(html).toContain('средняя занятость');
    expect(html).toMatch(/средняя\s*занятость НИЖЕ|занятость НИЖЕ/);
  });

  it('в разметке ИМЕННО те числа, что даёт разбор (0.72 и 56.0%)', () => {
    expect(html).toContain('0.72'); // средняя занятость
    expect(html).toContain('222.8'); // пик очереди
    expect(html).toContain('0.95'); // r₁ автокорреляции
    /**
     * 🔴 Мутация «печатать в ячейке долю ⇒ среднюю» ПРОШЛА первую версию этой
     * строки: `toContain('56.0%')` держалось на предупреждении СВЕРХУ, где та же
     * доля печатается второй раз. Ячейку надо считать отдельно.
     */
    expect(html.split('56.0%').length - 1).toBe(2); // предупреждение + ячейка таблицы
    // средняя занятость печатается ЧИСЛОМ, а не процентом: 72.1% в разметке быть не должно
    expect(html).not.toContain('72.1%');
  });

  it('подпись о разрешении бакета — в разметке, а не в комментарии кода', () => {
    expect(html).toContain('усредняется');
    expect(html).toContain('60.0');
  });

  it('без разрезов честно сказано, что они НЕ измерялись', () => {
    expect(html).toContain('не запрашивал');
  });
});

describe('Ф51-Б5: разрезы доезжают до разметки', () => {
  const clsCfg: NetworkCfg = {
    nodes: [
      {
        id: 'SRC', kind: 'source', route: 'A',
        interarrival: { kind: 'exponential', mean: 1 / 1.2 },
        classes: [
          { id: 'VIP', share: 0.3, priority: 0, service: { kind: 'exponential', mean: 0.6 } },
          { id: 'MASS', share: 0.7, priority: 1, service: { kind: 'exponential', mean: 1.2 } },
        ],
      },
      { id: 'A', kind: 'station', servers: 2, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  const clsNet: SandboxNet = {
    source: { lambda: 1.2, cv: 1, route: 'A' },
    stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'SINK', prob: 1 }] }],
  };
  const html = markup(clsNet, clsCfg, { bucket: 60, byClass: true });

  it('имена классов и их доли — в разметке', () => {
    expect(html).toContain('VIP');
    expect(html).toContain('MASS');
    expect(html).toContain('доля очереди');
    expect(html).not.toContain('не запрашивал'); // разрез есть — оговорка не нужна
  });
});

describe('Ф51-Б5: вырожденные входы не роняют экран', () => {
  it('прогон без телеметрии — секции нет, а не пустая рамка', () => {
    const rep = simulate(tideCfg, { seed: 1, warmup: 100, horizon: 1_000 });
    const ctx = buildRunContext({
      source: 'sandbox', title: 'т', net: tideNet, reps: [rep],
      meta: { seed: 1, replications: 1, warmup: 100, horizon: 1_000, source: 'т' },
    });
    expect(renderToStaticMarkup(createElement(TransientTool, { ctx }))).toBe('');
  });
});
