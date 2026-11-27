/**
 * Ф51-Б1 ревью (LOW-7) — ГОНКА ПОРОГА SLO ВО ВРЕМЯ ЧАНКОВАННОГО ПРОГОНА.
 *
 * `run()` идёт репликациями через макротик (`await setTimeout(0)`), поэтому
 * человек успевает поменять порог прямо во время прогона. Порог снимался ОДИН
 * РАЗ до цикла, а `setSloThreshold` правил СТАРЫЙ `result`, — и в стор ложился
 * результат со СТАРЫМ порогом при новом `sloThreshold`.
 *
 * Экран деградировал честно (`sloVerdict` не находил порога и печатал «Порог
 * изменился…»), но ВЫГРУЗКА молча уносила старый порог в `meta.distribution` и
 * в `slo.csv`: «шапка врёт» — ровно то, против чего написан `metaCsv`.
 *
 * ⚠ Триггер здесь НАСТОЯЩИЙ: гоняется тот же `run()`, что и по кнопке ▶, и
 * порог меняется тем же `setSloThreshold`, что и полем ввода. Проверка «а если
 * бы поменяли» на скопированной логике ничего не доказала бы.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { useSandboxStore } from './sandbox-store.js';
import { sloCsv } from './logic/export-run.js';

const начальное = useSandboxStore.getState();

describe('Ф51-Б1 ревью: смена порога во время прогона не оставляет старый порог в выгрузке', () => {
  beforeEach(() => {
    useSandboxStore.setState({ ...начальное, result: null, sloThreshold: null }, true);
  });

  it('сцена не вырождена: обычный прогон кладёт в стор ИМЕННО заданный порог', async () => {
    useSandboxStore.getState().setSloThreshold(12);
    await useSandboxStore.getState().run();
    const r = useSandboxStore.getState().result!;
    expect(r.meta.distribution!.slo).toEqual([12]);
    expect(r.leadDist.slo[0]!.threshold).toBe(12);
    expect(r.reps[0]!.leadDist!.slo[0]!.threshold).toBe(12);
    // порог 12 и порог 20 обязаны давать РАЗНЫЕ числа, иначе замок ниже пуст
    expect(r.leadDist.slo[0]!.over).toBeGreaterThan(0);
  });

  it('🔴 порог, изменённый ПОСРЕДИ прогона, доезжает и до экрана, и до шапки, и до slo.csv', async () => {
    useSandboxStore.getState().setSloThreshold(12);
    const прогон = useSandboxStore.getState().run();
    // пропускаем макротик: часть репликаций уже посчитана со СТАРЫМ порогом
    await new Promise((resolve) => setTimeout(resolve, 0));
    useSandboxStore.getState().setSloThreshold(20);
    await прогон;

    const s = useSandboxStore.getState();
    const r = s.result!;
    expect(s.sloThreshold).toBe(20);
    // 1. ШАПКА ВЫГРУЗКИ — здесь до правки оставалось 12
    expect(r.meta.distribution!.slo, 'шапка обязана нести НОВЫЙ порог').toEqual([20]);
    // 2. ЭКРАН (объединённая выборка)
    expect(r.leadDist.slo[0]!.threshold).toBe(20);
    // 3. КАЖДАЯ РЕПЛИКАЦИЯ — из них строится slo.csv
    for (const rep of r.reps) expect(rep.leadDist!.slo[0]!.threshold).toBe(20);
    // 4. и сам файл: ни одной строки со старым порогом
    const csv = sloCsv(r.reps)!;
    const пороги = new Set(csv.trimEnd().split('\n').slice(1).map((l) => l.split(',')[1]));
    expect(пороги).toEqual(new Set(['20']));
    // 5. тот же порог виден и в ctx, который читают панели и «Выгрузки»
    expect(r.ctx.meta.distribution!.slo).toEqual([20]);
  });

  it('доля пересчитана ПО-НАСТОЯЩЕМУ, а не переименована', async () => {
    // независимый оракул: считаем нарушителей руками по сырью тех же репликаций
    useSandboxStore.getState().setSloThreshold(12);
    const прогон = useSandboxStore.getState().run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    useSandboxStore.getState().setSloThreshold(20);
    await прогон;

    const r = useSandboxStore.getState().result!;
    let over = 0;
    let всего = 0;
    for (const rep of r.reps) {
      for (const lt of rep.leadTimes) {
        if (lt > 20) over++;
        всего++;
      }
    }
    expect(r.leadDist.slo[0]!.over).toBe(over);
    expect(r.leadDist.n).toBe(всего);
    // ⚠ и это ДРУГОЕ число, чем при пороге 12 — иначе пересчёт мог и не случиться
    let over12 = 0;
    for (const rep of r.reps) for (const lt of rep.leadTimes) if (lt > 12) over12++;
    expect(over12).toBeGreaterThan(over);
  });

  it('порог, не менявшийся во время прогона, проходит прежним путём (без лишнего пересчёта)', async () => {
    useSandboxStore.getState().setSloThreshold(12);
    const прогон = useSandboxStore.getState().run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await прогон;
    const r = useSandboxStore.getState().result!;
    expect(r.meta.distribution!.slo).toEqual([12]);
    // объект настройки тот же самый, что ушёл в движок: ветка «порог не менялся»
    expect(r.meta.distribution).toBe(r.ctx.meta.distribution);
  });
});
