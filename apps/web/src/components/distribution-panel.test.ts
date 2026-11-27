/**
 * Ф51-Б1 ревью — ПРУФ ЭКРАНА: панель распределения РЕАЛЬНО печатает те числа,
 * о которых говорит, и НЕ печатает громкую плашку там, где показывать нечего.
 *
 * ⚠ ЗОНД, ОБЪЯСНЯЮЩИЙ ФОРМУ ЭТОГО ФАЙЛА. `DistributionPanel` читает zustand, а
 * на серверном рендере (`renderToStaticMarkup`, окружение тестов `node`) стор
 * отдаёт НАЧАЛЬНОЕ состояние. Замер: после `useSandboxStore.getState().run()` в
 * сторе лежит настоящий результат (`leadDist.p95 = 15.7503`), а разметка панели
 * содержит «Сначала ▶ Прогон — формы пока нет» и НИ ОДНОГО числа — ни строки
 * `dist-p95`. Поэтому рендерится чистая `DistributionView`, которой числа
 * передают параметром (тот же приём, что у `BalanceView` в Ф51-Б4).
 *
 * JSX тут не пишется намеренно: раннер собирает только `*.test.ts`
 * (`vitest.config.ts`), и файл с `.tsx` просто не запустился бы — «пруф»
 * существовал бы, ни разу не исполнившись.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { simulate, type LeadDistribution, type RunResult } from '@ops/core';
import { DistributionPanel, DistributionView } from './DistributionPanel.js';
import { toNetworkCfg, type SandboxNet } from '../logic/sandbox.js';
import {
  bimodalScene, unimodalTwinScene, distCfgFor, pooledLeadDist,
  DISAGREE_MIN_SHARE, DISAGREE_MIN_WORST,
} from '../logic/dist-view.js';
import { SANDBOX_DEFAULTS, SANDBOX_TELEMETRY_POINTS } from '../sandbox-store.js';

function reps(net: SandboxNet, threshold: number | null): RunResult[] {
  const { seed, replications, warmup, horizon } = SANDBOX_DEFAULTS;
  const cfg = toNetworkCfg(net);
  const bucket = (horizon - warmup) / SANDBOX_TELEMETRY_POINTS;
  const out: RunResult[] = [];
  for (let r = 0; r < replications; r++) {
    out.push(simulate(cfg, {
      seed, replication: r, warmup, horizon,
      telemetry: { bucket }, distribution: distCfgFor(threshold),
    }));
  }
  return out;
}
function view(d: LeadDistribution, threshold: number | null): string {
  return renderToStaticMarkup(createElement(DistributionView, {
    leadDist: d, threshold, replications: SANDBOX_DEFAULTS.replications,
  }));
}

const би = pooledLeadDist(reps(bimodalScene(), 20), distCfgFor(20));
const бли = pooledLeadDist(reps(unimodalTwinScene(), 20), distCfgFor(20));

/**
 * 🔴 САМ ЗОНД ЗАПЕРТ. Иначе будущая правка вернула бы замок на `DistributionPanel`,
 * он снова рисовал бы «Прогона нет» и снова ничего не проверял — а красный тест
 * покажет, что разметку опять нельзя запирать через стор.
 */
describe('Ф51-Б1 ревью: почему замок рендерит View, а не Panel', () => {
  it('панель на серверном рендере отдаёт НАЧАЛЬНОЕ состояние — числа туда не доезжают', () => {
    const html = renderToStaticMarkup(createElement(DistributionPanel));
    expect(html).toContain('Сначала ▶ Прогон');
    expect(html).not.toContain('dist-p95');
  });

  it('а чистая View на тех же данных числа ПЕЧАТАЕТ', () => {
    const html = view(би, 20);
    expect(html).toContain('dist-p95');
    expect(html).toContain(би.p95.toFixed(3));
  });
});

/**
 * 🔴 HIGH-2: НА ОДНОМ ЭКРАНЕ БЫЛО ДВА РАЗНЫХ p95 ПОД ОДНИМ ИМЕНЕМ.
 * Итоги прогона печатали `mean(reps.map(r => r.leadP95))` словом «p95», а эта
 * панель прямо под ними — квантиль объединённой выборки, тоже словом «p95».
 */
describe('Ф51-Б1 ревью: p95 панели НАЗВАН объединённой выборкой', () => {
  const html = view(би, 20);

  it('имя величины стоит рядом с числом, а не подразумевается', () => {
    expect(html).toContain('По p95 объединённой выборки');
    // и это ИМЕННО квантиль пула, а не среднее по репликациям
    const среднееРеплик = reps(bimodalScene(), 20).reduce((a, r) => a + r.leadP95, 0) / SANDBOX_DEFAULTS.replications;
    expect(html).toContain(би.p95.toFixed(3));
    expect(html).not.toContain(среднееРеплик.toFixed(3));
    // ⚠ сцена не вырождена: два числа РАЗЛИЧАЮТСЯ (замер: 7.7701 против 7.4493)
    expect(Math.abs(среднееРеплик - би.p95) / би.p95).toBeGreaterThan(0.02);
  });

  it('подпись говорит, ГДЕ в выгрузке искать эти числа (прежняя обещала «та же форма»)', () => {
    expect(html).toContain('replication=pool');
    expect(html).toContain('с экраном НЕ совпадают');
  });
});

/**
 * 🔴 MED-1: ПЛАШКА «ВЫВОДЫ РАЗНЫЕ» ГОРЕЛА И НА ОДНОГОРБОЙ СЦЕНЕ.
 * Живой пруф прежнего дефекта — на близнеце при SLO 20 она кричала про
 * «8 наблюдений, 0.036 %». Здесь проверяется САМА РАЗМЕТКА, а не только флаг.
 */
describe('Ф51-Б1 ревью: громкая плашка появляется только по существу', () => {
  it('на бимодальной сцене плашка ЕСТЬ и несёт числа', () => {
    const html = view(би, 20);
    expect(html).toContain('dist-disagree');
    expect(html).toContain('ВЫВОДЫ РАЗНЫЕ');
    expect(html).not.toContain('dist-disagree-minor');
    expect(би.slo[0]!.overAmongCompleted).toBeGreaterThan(DISAGREE_MIN_SHARE);
  });

  it('на одногорбой сцене плашки НЕТ — но числа с экрана не пропали', () => {
    const html = view(бли, 20);
    // прежде здесь было «ВЫВОДЫ РАЗНЫЕ» при 0.036 % за порогом
    expect(html).not.toContain('ВЫВОДЫ РАЗНЫЕ');
    // …и молчания тоже нет: тихая строка называет и число, и почему это не крик
    expect(html).toContain('dist-disagree-minor');
    expect(html).toContain('НЕсущественно');
    expect(html).toContain(`${бли.slo[0]!.over} шт.`);
    // сцена реально та самая: за порогом кто-то есть, но мало и недалеко
    expect(бли.slo[0]!.over).toBeGreaterThan(0);
    expect(бли.slo[0]!.overAmongCompleted).toBeLessThan(DISAGREE_MIN_SHARE);
    expect(бли.max / 20).toBeLessThan(DISAGREE_MIN_WORST);
  });

  it('без порога панель не выдумывает долю', () => {
    const html = view(би, null);
    expect(html).toContain('dist-verdict-none');
    expect(html).not.toContain('ВЫВОДЫ РАЗНЫЕ');
    expect(html).not.toContain('dist-disagree-minor');
  });
});
