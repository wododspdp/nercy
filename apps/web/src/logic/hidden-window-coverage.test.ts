/**
 * ЗАМОК НА ОКНО ВЕРДИКТА: длина прогона против числа репликаций.
 *
 * Замер, ради которого замок написан (ревью 15.09, второй круг). Вердикт «Сдать»
 * считался по R=100 репликациям окна 1 000/8 000, и на тяжёлом хвосте он врал:
 * пер-репликационный p95 короткого прогона СМЕЩЁН ВНИЗ, а репликации смещение не
 * лечат — они давят шум. Сто коротких прогонов сужают интервал вокруг смещённой
 * точки, и покрытие ПАДАЕТ С РОСТОМ R (замер: 79 → 76 → 53 % при R=5/20/100).
 *
 * Лечится не оценщиком, а ДЛИНОЙ ОКНА, и размен бесплатен: 25 длинных прогонов
 * стоят столько же, сколько 100 коротких (604 против 685 мс на набор), а
 * покрытие возвращается в номинал.
 *
 * Замок СРАВНИТЕЛЬНЫЙ: он не сверяет покрытие с выдуманным порогом, а требует,
 * чтобы окно вердикта было ЛУЧШЕ прежнего и по смещению, и по покрытию. Порог,
 * выведенный из собственного замера, не стерёг бы ничего — а разрыв здесь
 * (53 % против 95 %) шире любого шума на этом числе наборов.
 *
 * ⚠ Чего замок НЕ доказывает: он гоняет ОДНУ сцену (одна станция, lognormal
 * cv=4, ρ=0.8) и T=20 наборов — это статистика, а не теорема. Сцена выбрана как
 * худший случай из трёх замеренных; на лёгких сценах размен тоже не вредит
 * (ρ=0.85 cv=1.5: 100 % → 95 %, экспоненциальная ρ=0.6: 85 % → 93 %).
 */
import { describe, it, expect } from 'vitest';
import { replicate, type NetworkCfg } from '@ops/core';
import { tCritical95 } from '@ops/analytic';
import { HIDDEN } from './profiles.js';

function station(lambda: number, cv: number): NetworkCfg {
  const service = cv === 1 ? { kind: 'exponential' as const, mean: 1 } : { kind: 'lognormal' as const, mean: 1, cv };
  return { nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'S' },
    { id: 'S', kind: 'station', servers: 1, service, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ] };
}
const avg = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const med = (xs: readonly number[]): number => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]!; };
const sdOf = (xs: readonly number[]): number => { const m = avg(xs); return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)); };

const NET = station(0.8, 4);
const T = 20;

/**
 * Покрытие истины, смещение точки и СРЕДНЯЯ ПОЛУШИРИНА для заданного окна.
 *
 * Сиды НЕ зависят от R (прежняя редакция подмешивала R в сид, и две ветки
 * сравнения шли на разных наборах — находка ревью). Теперь сравнение парное.
 */
function measure(R: number, warmup: number, horizon: number, truth: number): { cov: number; bias: number; half: number } {
  const pts: number[] = [];
  let covered = 0;
  let halfSum = 0;
  for (let t = 0; t < T; t++) {
    const reps = replicate(NET, { seed: 3_000 + t * 53, R, warmup, horizon });
    const perRep = reps.map((r) => r.leadP95).filter((x) => Number.isFinite(x));
    const point = avg(perRep);
    const half = tCritical95(perRep.length - 1) * sdOf(perRep) / Math.sqrt(perRep.length);
    pts.push(point); halfSum += half;
    if (point - half <= truth && truth <= point + half) covered++;
  }
  return { cov: covered / T, bias: med(pts) / truth - 1, half: halfSum / T };
}

describe('окно вердикта: длина прогона важнее числа репликаций', () => {
  it('🔴 окно HIDDEN бьёт прежнее (R=100, 1 000/8 000) и по смещению, и по покрытию', () => {
    // истина — пул наблюдений очень длинного прогона (независимый маршрут)
    const long = replicate(NET, { seed: 777, R: 3, warmup: 20_000, horizon: 400_000 });
    const all = long.flatMap((r) => r.leadTimes).sort((a, b) => a - b);
    const truth = all[Math.floor((all.length - 1) * 0.95)]!;

    const now = measure(HIDDEN.R, HIDDEN.warmup, HIDDEN.horizon, truth);
    const before = measure(100, 1_000, 8_000, truth);
    // eslint-disable-next-line no-console
    console.log(`   [окно] истина=${truth.toFixed(1)} | HIDDEN R=${HIDDEN.R} ${HIDDEN.warmup}/${HIDDEN.horizon}: смещение ${(100 * now.bias).toFixed(1)} % покрытие ${(100 * now.cov).toFixed(0)} % полуширина ${now.half.toFixed(1)} | прежнее R=100 1000/8000: смещение ${(100 * before.bias).toFixed(1)} % покрытие ${(100 * before.cov).toFixed(0)} % полуширина ${before.half.toFixed(1)} (раздутие ×${(now.half / before.half).toFixed(2)})`);

    expect(Math.abs(now.bias), 'смещение окна вердикта обязано быть меньше прежнего').toBeLessThan(Math.abs(before.bias));
    expect(now.cov, 'покрытие окна вердикта обязано быть выше прежнего').toBeGreaterThan(before.cov);

    /*
     * 🔴 ДЫРА ПЕРВОЙ РЕДАКЦИИ, найденная независимым ревью. Критерий покрытия
     * МОНОТОНЕН ПО ШИРИНЕ: интервал всегда можно «накрыть истину» раздув. Мутация
     * `R: 20 → 2` проходила этот замок с покрытием 100 % — при полуширине 465.8
     * против 22.2 у прежнего профиля. R=2 уехал бы в прод.
     * Поэтому покрытие покупается ТОЛЬКО в паре с ценой: интервал вердикта не
     * имеет права раздуваться против прежнего больше чем втрое. Замер даёт ×2.06
     * на этой сцене (и ×1.75 в среднем по банку), вырожденный R=2 — ×21: порог
     * стоит между ними, на порядок ниже вырождения.
     */
    expect(now.half / before.half, 'интервал вердикта раздулся против прежнего больше чем втрое').toBeLessThan(3);
    expect(HIDDEN.R, 't-интервал по двум точкам — не интервал; репликаций должно быть не меньше десяти').toBeGreaterThanOrEqual(10);
  }, 900_000);
});
