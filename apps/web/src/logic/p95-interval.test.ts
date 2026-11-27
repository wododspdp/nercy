/**
 * ДОВЕРИТЕЛЬНЫЙ ИНТЕРВАЛ НА ГЛАВНОМ ЧИСЛЕ (аудит 15.09 + независимое ревью).
 *
 * ── Что здесь было не так до этой правки ─────────────────────────────────────
 *
 * Прежняя редакция файла ПЕРЕПИСЫВАЛА формулу интервала внутри теста (сама
 * считала sd, сама умножала на 2.093) и не звала ни `confidenceIntervalT`, ни
 * `summarize`. Замер ревьюера: мутация в ТОЧКЕ ПРИМЕНЕНИЯ (`summary.ts`) —
 * подмена интервала константой `p95 ± 3/√n`, вообще не смотрящей на данные, —
 * пережила 139 файлов и 2894 теста, exit 0. На сцене коммита (ρ=0.85, cv=1.5,
 * R=20) настоящая полуширина 5.59, мутантная 0.67: в 8.3 раза у́же, и ни один
 * замок этого не заметил, потому что ни один не смотрел на МАСШТАБ.
 *
 * Поэтому здесь три замка на масштаб, и все три зовут ПОСТАВЛЯЕМЫЙ код
 * (`summarize` / `p95Estimate`):
 *   · равенство полуширины независимо пересчитанной по ТЕМ ЖЕ данным;
 *   · реакция на разброс: у сцены с бо́льшим разбросом интервал шире, и ровно во
 *     столько раз, во сколько больше разброс;
 *   · ПОКРЫТИЕ, измеренное числом, а не заявленное словом.
 *
 * ── Чем этот интервал НЕ является ────────────────────────────────────────────
 *
 * Его мишень — μ_R, среднее p95 репликации ТАКОЙ ЖЕ длины, а не стационарный p95.
 * Это не формальность: на тяжёлом хвосте короткое окно систематически ЗАНИЖАЕТ
 * оценку, и покрытие по истине падает С РОСТОМ R. Собственный замер (200 наборов
 * на сцену, окно продукта warmup 1 000 / horizon 8 000, сцена cv=4 ρ=0.8):
 * 79.0 % при R=5, 76.0 % при R=20, 70.5 % при R=100 — а R=100 это боевой профиль
 * HIDDEN. У ревьюера на его оценке истины вышло жёстче (75.8 / 69.2 / 60.0 %),
 * направление и вывод те же. На сценах без тяжёлого хвоста покрытие честное:
 * экспоненциальная ρ=0.6 → 95.5 % при R=100, ρ=0.85 cv=1.5 → 94.0 %.
 * Смещение заперто отдельным замком («короткое окно занижает»), а на экране рядом
 * с интервалом стоит оговорка (замок — `p95-line-view.test.ts`).
 */
import { describe, it, expect } from 'vitest';
import { replicate, type NetworkCfg } from '@ops/core';
import { CURATED, type Task, type Config } from '@ops/tasks';
import { buildNetwork } from '@ops/solver';
import { tCritical95 } from '@ops/analytic';
import { summarize } from './summary.js';
import { p95Estimate, undecidedAgainstSlo, P95_CI_LEVEL } from './p95-interval.js';

const cfgOf = (t: Task): Config => ({
  servers: Object.fromEntries(t.stations.map((s) => [s.id, s.servers.min])),
  buffer: Object.fromEntries(t.stations.filter((s) => s.buffer).map((s) => [s.id, s.buffer!.min])),
});

const runReps = (task: Task, R: number, seed: number): ReturnType<typeof replicate> =>
  replicate(buildNetwork(task, cfgOf(task)), { seed, R, warmup: 1_000, horizon: 20_000 });

const runSummary = (task: Task, R: number, seed: number): ReturnType<typeof summarize> =>
  summarize(task, cfgOf(task), runReps(task, R, seed), 'visible');

/** Одна станция: λ задаёт ρ (mean обслуживания = 1), cv — форму хвоста. */
function station(lambda: number, cv: number): NetworkCfg {
  const service = cv === 1
    ? { kind: 'exponential' as const, mean: 1 }
    : { kind: 'lognormal' as const, mean: 1, cv };
  return {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / lambda }, route: 'S' },
      { id: 'S', kind: 'station', servers: 1, service, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
}

const avg = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const sdOf = (xs: readonly number[]): number => {
  const m = avg(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

describe('p95 приходит с доверительным интервалом', () => {
  const task = CURATED[0]!;

  it('интервал непустой, содержит само среднее, знает число прогонов и уровень', () => {
    const s = runSummary(task, 8, 42);
    expect(s.replications).toBe(8);
    expect(s.p95CiLevel).toBe(P95_CI_LEVEL);
    expect(s.p95Ci.lo).toBeLessThanOrEqual(s.p95);
    expect(s.p95Ci.hi).toBeGreaterThanOrEqual(s.p95);
    expect(s.p95Ci.hi).toBeGreaterThan(s.p95Ci.lo);
    expect(s.p95Weak).toBeUndefined(); // восьми репликаций хватает: оговорки быть не должно
  });

  it('🔴 интервал СУЖАЕТСЯ с ростом числа репликаций — иначе он декоративен', () => {
    const few = runSummary(task, 5, 7);
    const many = runSummary(task, 40, 7);
    const width = (x: { p95Ci: { lo: number; hi: number } }): number => x.p95Ci.hi - x.p95Ci.lo;
    expect(width(many)).toBeLessThan(width(few));
  });

  /*
   * ЗАМОК НА МАСШТАБ №1. Полуширина, которую отдал `summarize`, пересчитывается
   * ЗДЕСЬ по тем же самым пер-репликационным числам — через таблицу Стьюдента
   * (`tCritical95`, у неё свой внешний якорь в `textbook-tables.test.ts`), а не
   * через ту же функцию интервала. Любая подмена в точке применения — константа,
   * другой множитель, чужие данные — разводит два числа.
   */
  it('🔴 полуширина РАВНА пересчитанной по тем же данным (t·s/√n), а не «какому-то» числу', () => {
    for (const R of [6, 20]) {
      const reps = runReps(task, R, 2024);
      const s = summarize(task, cfgOf(task), reps, 'visible');
      const xs = reps.map((r) => r.leadP95);
      const half = tCritical95(xs.length - 1) * (sdOf(xs) / Math.sqrt(xs.length));
      expect(half).toBeGreaterThan(0);
      expect(s.p95Ci.hi - s.p95, `R=${R}: верхняя граница`).toBeCloseTo(half, 9);
      expect(s.p95 - s.p95Ci.lo, `R=${R}: нижняя граница`).toBeCloseTo(half, 9);
    }
  });

  /*
   * ЗАМОК НА МАСШТАБ №2. Интервал обязан РЕАГИРОВАТЬ на данные. Две сцены с
   * одинаковым R и РАЗНЫМ разбросом между репликациями: отношение полуширин
   * обязано совпасть с отношением SD. Интервал-константа даёт отношение 1 при
   * настоящем отношении в разы — и умирает именно здесь.
   */
  it('🔴 ширина интервала следует за РАЗБРОСОМ данных, а не живёт своей жизнью', () => {
    const R = 16;
    const measure = (cv: number): { half: number; sd: number } => {
      const reps = replicate(station(0.8, cv), { seed: 4242, R, warmup: 1_000, horizon: 8_000 });
      const xs = reps.map((r) => r.leadP95);
      const e = p95Estimate(xs);
      return { half: (e.ci.hi - e.ci.lo) / 2, sd: sdOf(xs) };
    };
    const calm = measure(1);
    const wild = measure(4);
    // сцены выбраны так, чтобы разброс отличался в разы — иначе замок ничего не стережёт
    expect(wild.sd / calm.sd).toBeGreaterThan(3);
    expect(wild.half / calm.half).toBeCloseTo(wild.sd / calm.sd, 6);
  });

  it('🔴 интервал НАКРЫВАЕТ истину на сцене с ЗАКРЫТОЙ ФОРМОЙ (зовётся поставляемый код)', () => {
    /*
     * Истина берётся не из нашего же прогона, а из свойства модели: у M/M/1
     * время в системе распределено экспоненциально со средним W, поэтому
     * p95 = W·ln(20). Считает интервал ПОСТАВЛЯЕМЫЙ `p95Estimate`, а не формула,
     * переписанная здесь же: иначе тест сторожил бы сам себя.
     */
    const lambda = 0.6;
    const truth = (1 / (1 - lambda)) * Math.log(20);
    let covered = 0;
    const tries = [1, 2, 3, 4, 5];
    for (const seed of tries) {
      const reps = replicate(station(lambda, 1), { seed, R: 20, warmup: 5_000, horizon: 120_000 });
      const e = p95Estimate(reps.map((r) => r.leadP95));
      if (truth >= e.ci.lo && truth <= e.ci.hi) covered++;
    }
    expect(covered, `накрыто ${covered} из ${tries.length}, истина ${truth.toFixed(3)}`).toBeGreaterThanOrEqual(4);
  });
});

/*
 * ═══ ПОКРЫТИЕ — ЧИСЛОМ, А НЕ СЛОВОМ ═════════════════════════════════════════
 *
 * Ярлык «95 %» на экране — заявление о частоте. Здесь оно проверяется частотой:
 * сцена с тяжёлым хвостом, цель (μ_R) оценивается по БОЛЬШОМУ независимому
 * набору репликаций того же окна, потом гоняются T независимых наборов по R
 * репликаций и считается доля накрытий.
 *
 * Коридор двусторонний НАРОЧНО: нижняя граница ловит сжатие интервала (мутация
 * «константа 3/√n» даёт покрытие около нуля), верхняя — раздувание (×2 по
 * ширине выводит покрытие за 96 %). Односторонний «покрытие не меньше» не ловил
 * бы вторую половину мутаций вовсе.
 */
describe('покрытие интервала измерено, а не заявлено', () => {
  const NET = station(0.8, 4); // тяжёлый хвост — худший случай для t-интервала
  const W = 500;
  const H = 5_000;

  /** μ_R: среднее p95 репликации ЭТОГО окна, по 800 независимым репликациям */
  const targetMu = (): number => {
    const xs: number[] = [];
    for (let k = 0; k < 20; k++) {
      for (const r of replicate(NET, { seed: 900_000 + k, R: 40, warmup: W, horizon: H })) {
        if (Number.isFinite(r.leadP95)) xs.push(r.leadP95);
      }
    }
    return avg(xs);
  };

  it('🔴 накрывает СВОЮ цель в названном коридоре (тяжёлый хвост, R=8)', () => {
    const mu = targetMu();
    const T = 100;
    let covered = 0;
    for (let t = 0; t < T; t++) {
      const reps = replicate(NET, { seed: 1_000 + t * 13, R: 8, warmup: W, horizon: H });
      const e = p95Estimate(reps.map((r) => r.leadP95));
      if (e.ci.lo <= mu && mu <= e.ci.hi) covered++;
    }
    const cov = covered / T;
    // eslint-disable-next-line no-console
    console.log(`   [p95ci] покрытие μ_R при R=8 на cv=4: ${(cov * 100).toFixed(1)}% (T=${T}, μ_R=${mu.toFixed(2)})`);
    /*
     * Коридор назван по ЗАМЕРУ, а не по номиналу: на тяжёлом хвосте
     * пер-репликационный p95 сильно скошен вправо, и t-интервал недобирает до 95 %
     * честно. Замеры: здесь (R=8, T=100) — 86.0 %; на окне продукта по 200 наборам —
     * 83.5 % (R=5), 84.5 % (R=20), 87.5 % (R=100). Это и есть причина, по которой на
     * экране стоит «номинальные 95 %» и оговорка, а не голое «95 %».
     */
    expect(cov).toBeGreaterThanOrEqual(0.78);
    expect(cov).toBeLessThanOrEqual(0.96);
  }, 60_000);

  /*
   * СМЕЩЕНИЕ КОРОТКОГО ОКНА — то самое, что интервал НЕ лечит и о чём написано на
   * экране. Замок держит сам ФАКТ и его порядок величины: удлинение окна в 20 раз
   * поднимает оценку заметно, то есть короткое окно систематически занижает.
   *
   * Границы коридора широкие НАРОЧНО — величина смещения на тяжёлом хвосте сама по
   * себе шумная. Замер по трём сидам (короткое R=100 против длинного R=60,
   * H=5 000 против H=60 000): −36.0 %, −34.6 %, −12.3 %. Направление одинаково у
   * всех, модуль гуляет втрое. Запирать модуль числом значило бы завести флейк;
   * запирается ЗНАК и то, что смещение не тонет в шуме.
   */
  it('🔴 короткое окно ЗАНИЖАЕТ p95 — репликациями это не лечится', () => {
    const shortRun: number[] = [];
    for (const r of replicate(NET, { seed: 31_337, R: 40, warmup: W, horizon: H })) {
      if (Number.isFinite(r.leadP95)) shortRun.push(r.leadP95);
    }
    const longRun: number[] = [];
    for (const r of replicate(NET, { seed: 31_337, R: 20, warmup: W, horizon: 100_000 })) {
      if (Number.isFinite(r.leadP95)) longRun.push(r.leadP95);
    }
    const bias = (avg(shortRun) - avg(longRun)) / avg(longRun);
    // eslint-disable-next-line no-console
    console.log(`   [p95ci] смещение короткого окна (H=${H} против H=100000): ${(bias * 100).toFixed(1)}%`);
    expect(bias).toBeLessThan(-0.05);
    expect(bias).toBeGreaterThan(-0.60);
  }, 60_000);
});

/*
 * ═══ ДЕГРАДАЦИИ ═════════════════════════════════════════════════════════════
 * Все три воспроизведены ревьюером рендером, и все три доезжали до экрана молча.
 */
describe('мало данных названо, а не подсунуто числом', () => {
  const task = CURATED[0]!;

  it('R=1: интервала НЕТ (а не «[NaN; NaN]»), и это видно по признаку', () => {
    const s = runSummary(task, 1, 5);
    expect(Number.isFinite(s.p95)).toBe(true);
    expect(Number.isFinite(s.p95Ci.lo)).toBe(false);
    expect(Number.isFinite(s.p95Ci.hi)).toBe(false);
    expect(s.p95Weak).toEqual({ usable: 1, clampedAtZero: false });
  });

  it('🔴 нижняя граница НЕ уходит в минус: времени меньше нуля не бывает', () => {
    const e = p95Estimate([1, 2, 100]); // t(2)=4.3027 · s/√3 ≫ среднего
    expect(e.ci.lo).toBe(0);
    expect(e.clampedAtZero).toBe(true);
    expect(e.ci.hi).toBeGreaterThan(e.p95);
  });

  it('🔴 репликация без выходов не превращает ВСЮ сводку в NaN', () => {
    const reps = runReps(task, 4, 11);
    const holed = reps.map((r, i) => (i === 1 ? { ...r, leadP95: NaN } : r));
    const s = summarize(task, cfgOf(task), holed, 'visible');
    expect(Number.isFinite(s.p95)).toBe(true);
    expect(Number.isFinite(s.p95Ci.lo)).toBe(true);
    expect(s.replications).toBe(4);
    expect(s.p95Weak).toEqual({ usable: 3, clampedAtZero: false });
  });

  it('вообще без годных репликаций — ни числа, ни интервала, и признак на месте', () => {
    const e = p95Estimate([NaN, NaN]);
    expect(Number.isNaN(e.p95)).toBe(true);
    expect(Number.isNaN(e.ci.lo)).toBe(true);
    expect(e.usable).toBe(0);
  });
});

/*
 * ═══ ОГОВОРКА О НЕРАЗЛИЧИМОСТИ СИММЕТРИЧНА ══════════════════════════════════
 * 🔴 Прежнее условие `hi > slo && p95 <= slo` выдавало оговорку ТОЛЬКО прошедшим.
 * Сцена «точка выше SLO, интервал накрывает SLO» молчала, хотя «не прошли» там
 * ровно так же не доказано.
 */
describe('неразличимость с SLO — с обеих сторон', () => {
  it('SLO внутри интервала → не доказано, с какой бы стороны ни лежала точка', () => {
    expect(undecidedAgainstSlo({ lo: 8.1, hi: 11.2 }, 10)).toBe(true);  // точка ниже SLO
    expect(undecidedAgainstSlo({ lo: 9.0, hi: 14.0 }, 10)).toBe(true);  // точка ВЫШЕ SLO
  });

  it('интервал целиком по одну сторону → решено, оговорки нет', () => {
    expect(undecidedAgainstSlo({ lo: 3.5, hi: 4.6 }, 10)).toBe(false);
    expect(undecidedAgainstSlo({ lo: 12.9, hi: 15.1 }, 10)).toBe(false);
  });

  it('интервала нет → и оговорки нет: сказать нечего', () => {
    expect(undecidedAgainstSlo({ lo: NaN, hi: NaN }, 10)).toBe(false);
  });
});
