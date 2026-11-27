/**
 * Ф51-Б5 — ПРОВОДКА: разрезы обязаны доезжать до экрана через РЕАЛЬНЫЙ прогон
 * конструктора, а не только через прямой вызов `simulate` в тесте.
 *
 * Зачем отдельный файл: «функция считает разрез» и «человек видит разрез» —
 * разные утверждения. Между ними стоит `sandbox-store.run()`, который сам решает
 * бакет и флаги телеметрии; ровно там фича и могла остаться невключённой.
 * Здесь дёргается ТА ЖЕ кнопка «▶ Прогон», что и в интерфейсе.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { useSandboxStore } from '../sandbox-store.js';
import { analyzeSeries } from './series-analysis.js';

const S = () => useSandboxStore.getState();

/** Числа приборов по узлам — так же, как это делает панель. */
function serversOf(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const st of S().net.stations) out[st.id] = st.servers;
  return out;
}

describe('Ф51-Б5: прогон конструктора доносит разрезы до панели', () => {
  beforeEach(() => {
    S().reset();
    // добор точности — не предмет файла (его стерегут precision/rep-pool/compare-auto/ops-run): с ним файл
    // 20 с вместо 0,8 с, под нагрузкой полного прогона — за порог 15 с (замер 16.11)
    useSandboxStore.setState({ autoPrecision: false });
  });

  it('обычная сеть: ряд есть, разрезов НЕТ и прогон не падает', async () => {
    await S().run();
    const rep = S().result!.ctx.reps[0]!;
    expect((rep.series?.length ?? 0)).toBeGreaterThan(0);
    expect(rep.series![0]!.qLenByClass).toBeUndefined();
    expect(rep.series![0]!.busyByResource).toBeUndefined();
    const rows = analyzeSeries(rep, serversOf());
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]!.byClass).toBeUndefined();
    // но транзиентная часть работает и без разрезов
    expect(Number.isFinite(rows[0]!.overload.share)).toBe(true);
    expect(rows[0]!.queueAcf.n).toBeGreaterThan(10);
  });

  it('добавили классы кнопкой — в ряду появился разрез по классам', async () => {
    S().addClass();
    await S().run();
    const rep = S().result!.ctx.reps[0]!;
    expect(rep.series![0]!.qLenByClass).toHaveLength(2);
    const rows = analyzeSeries(rep, serversOf());
    const cls = rows[0]!.byClass!;
    expect(cls.map((c) => c.id)).toEqual(['важный', 'обычный']);
    // доли потока сошлись с объявленными 0.3/0.7 (внешний параметр модели)
    expect(cls[0]!.arrivalShare).toBeCloseTo(0.3, 1);
    // и разрез складывается в общую очередь узла
    expect(cls.reduce((a, c) => a + c.meanQueue, 0)).toBeCloseTo(rows[0]!.meanQueue, 9);
  });

  it('добавили человека кнопкой — в ряду появился разрез по исполнителям', async () => {
    S().addResource();
    await S().run();
    const rep = S().result!.ctx.reps[0]!;
    expect(rep.series![0]!.busyByResource).toHaveLength(1);
    const rows = analyzeSeries(rep, serversOf());
    const pooled = rows.find((r) => r.byResource !== undefined)!;
    expect(pooled.byResource![0]!.id).toBe('R1');
    // ∫ по ряду = utilization человека из агрегатов — сверка ДРУГИМ маршрутом
    expect(pooled.byResource![0]!.meanBusy).toBeCloseTo(rep.resources![0]!.utilization, 9);
  });

  it('классы И люди вместе — оба разреза в одной точке ряда', async () => {
    S().addClass();
    S().addResource();
    await S().run();
    const p = S().result!.ctx.reps[0]!.series![0]!;
    expect(p.qLenByClass).toHaveLength(2);
    expect(p.busyByResource).toHaveLength(1);
    expect(p.arrivalsByClass).toHaveLength(2);
  });
});
