/**
 * Ф51-Б1 (экран) — замки панели распределения и ГЛАВНЫЙ ЗАМЕР БЛОКА: на сцене,
 * которую человек загружает кнопкой, p95 и доля за порогом дают РАЗНЫЕ выводы.
 *
 * Сцены проверяются В ТОЧНОСТИ на тех настройках, с которыми их гоняет
 * Конструктор (`SANDBOX_DEFAULTS`): сцена, доказанная на другом горизонте, ничего
 * не говорит о том, что увидит человек на экране.
 */
import { describe, it, expect } from 'vitest';
import { leadDistribution, simulate, type LeadDistribution, type RunResult } from '@ops/core';
import { toNetworkCfg, validateSandbox, type SandboxNet } from './sandbox.js';
import {
  bimodalScene, unimodalTwinScene, DIST_SCENES,
  distCfgFor, normalizeThreshold, pooledLeadDist, repsWithLeadDist,
  sloVerdict, tailShapeNote, histBars, SANDBOX_HIST_BINS, SANDBOX_STATION_RESERVOIR,
  DISAGREE_MIN_SHARE, DISAGREE_MIN_WORST, SANDBOX_P95_NOTE,
} from './dist-view.js';
import { SANDBOX_DEFAULTS, SANDBOX_TELEMETRY_POINTS } from '../sandbox-store.js';

/**
 * Ровно тот прогон, который делает `useSandboxStore.run()` (см. sandbox-store).
 * `seed` подменяем только в свипе по сидам — по умолчанию он дефолтный.
 */
function runScene(net: SandboxNet, threshold: number | null, seed = SANDBOX_DEFAULTS.seed): RunResult[] {
  const { replications, warmup, horizon } = SANDBOX_DEFAULTS;
  const cfg = toNetworkCfg(net);
  const distribution = distCfgFor(threshold);
  const bucket = (horizon - warmup) / SANDBOX_TELEMETRY_POINTS;
  const reps: RunResult[] = [];
  for (let r = 0; r < replications; r++) {
    reps.push(simulate(cfg, { seed, replication: r, warmup, horizon, telemetry: { bucket }, distribution }));
  }
  return reps;
}

/* ═══════════ 1. Настройка наблюдения ═══════════ */

describe('Ф51-Б1 экран: порог приходит СНАРУЖИ, а не из движка', () => {
  it('без порога ключа slo нет вовсе — «нет порога» ≠ «пустой список»', () => {
    const cfg = distCfgFor(null);
    expect('slo' in cfg).toBe(false);
    expect(cfg.bins).toBe(SANDBOX_HIST_BINS);
    expect(cfg.stationReservoir).toBe(SANDBOX_STATION_RESERVOIR);
    expect(distCfgFor(12).slo).toEqual([12]);
  });

  it('мусорный ввод не становится порогом (иначе «0 нарушителей» на NaN)', () => {
    expect(normalizeThreshold(undefined)).toBe(null);
    expect(normalizeThreshold(Number.NaN)).toBe(null);
    expect(normalizeThreshold(Number.POSITIVE_INFINITY)).toBe(null);
    expect(normalizeThreshold(-1)).toBe(null);
    // ноль — законный порог («обещали мгновенно»), и он ОТЛИЧАЕТСЯ от «нет порога»
    expect(normalizeThreshold(0)).toBe(0);
    expect(normalizeThreshold(12.5)).toBe(12.5);
  });
});

/* ═══════════ 2. Пересчёт порога без повторного прогона ═══════════ */

describe('Ф51-Б1 экран: смена порога пересчитывает ВСЁ, а не только экран', () => {
  const reps = runScene(bimodalScene(), 12);

  it('каждая репликация получает долю по НОВОМУ порогу (независимый пересчёт)', () => {
    const changed = repsWithLeadDist(reps, distCfgFor(20));
    changed.forEach((r, i) => {
      const s = r.leadDist!.slo[0]!;
      expect(s.threshold).toBe(20);
      // независимый оракул: считаем нарушителей руками по сырью той же репликации
      let over = 0;
      for (const lt of reps[i]!.leadTimes) if (lt > 20) over++;
      expect(s.over).toBe(over);
      expect(s.completed).toBe(reps[i]!.leadTimes.length);
      expect(s.arrived).toBe(reps[i]!.arrivals);
      // порог 12 и порог 20 обязаны давать РАЗНЫЕ числа, иначе замок пуст
      expect(s.over).not.toBe(reps[i]!.leadDist!.slo[0]!.over);
    });
  });

  it('форма при смене порога НЕ меняется: от порога зависят только доли', () => {
    const a = repsWithLeadDist(reps, distCfgFor(12))[0]!.leadDist!;
    const b = repsWithLeadDist(reps, distCfgFor(20))[0]!.leadDist!;
    const { slo: _a, ...формаA } = a;
    const { slo: _b, ...формаB } = b;
    expect(JSON.stringify(формаA)).toBe(JSON.stringify(формаB));
  });

  it('объединённая выборка складывает ОБА знаменателя, а не берёт первую реплику', () => {
    const pooled = pooledLeadDist(reps, distCfgFor(12));
    expect(pooled.n).toBe(reps.reduce((a, r) => a + r.leadTimes.length, 0));
    expect(pooled.slo[0]!.arrived).toBe(reps.reduce((a, r) => a + r.arrivals, 0));
    expect(pooled.n).toBeGreaterThan(reps[0]!.leadTimes.length * 2); // это не одна реплика
    let over = 0;
    for (const r of reps) for (const lt of r.leadTimes) if (lt > 12) over++;
    expect(pooled.slo[0]!.over).toBe(over);
    // границы гистограммы объединённой выборки — от общего минимума до общего максимума
    expect(pooled.hist.hi).toBe(Math.max(...reps.map((r) => Math.max(...r.leadTimes))));
    expect(pooled.hist.counts).toHaveLength(SANDBOX_HIST_BINS);
  });

  it('histBars отдаёт ОБЕ границы корзины и долю, сходящуюся к единице', () => {
    const bars = histBars(pooledLeadDist(reps, distCfgFor(12)).hist);
    expect(bars).toHaveLength(SANDBOX_HIST_BINS);
    expect(bars[0]!.lo).toBeLessThan(bars[0]!.hi);
    for (let i = 1; i < bars.length; i++) expect(bars[i]!.lo).toBe(bars[i - 1]!.hi);
    expect(bars.reduce((a, b) => a + b.share, 0)).toBeCloseTo(1, 10);
    expect(bars[bars.length - 1]!.cdf).toBeCloseTo(1, 12);
  });
});

/* ═══════════ 3. Два вывода об одной сети ═══════════ */

describe('Ф51-Б1 экран: вердикт по границе и вердикт по доле — разные вещи', () => {
  const d = pooledLeadDist(runScene(bimodalScene(), 12), distCfgFor(12));

  it('вердикта нет, если такого порога в прогоне не считали (а не «ноль нарушителей»)', () => {
    expect(sloVerdict(d, 999)).toBe(null);
  });

  it('на бимодальной сцене граница внутри SLO, а за порогом — живые наблюдения', () => {
    const v = sloVerdict(d, 12)!;
    expect(v.p95Ok).toBe(true);
    expect(v.p95).toBeLessThan(12);
    expect(v.over).toBeGreaterThan(100);
    expect(v.overShare).toBeGreaterThan(0.03);
    expect(v.worstRatio).toBeGreaterThan(9);
    expect(v.disagree).toBe(true);
  });

  /**
   * Мутация КАЖДОГО конъюнкта `p95 ≤ порог && за порогом кто-то есть`: обе
   * половины проверяются своей сценой, иначе одна из них могла бы отсутствовать.
   */
  it('когда граница ЗА порогом, расхождения нет — предупреждение не кричит зря', () => {
    const v = sloVerdict(pooledLeadDist(runScene(bimodalScene(), 2), distCfgFor(2)), 2)!;
    expect(v.p95Ok).toBe(false);
    expect(v.over).toBeGreaterThan(0);
    expect(v.disagree).toBe(false); // p95 и доля говорят одно и то же — «не уложились»
  });

  it('когда за порогом НИКОГО, расхождения тоже нет — хотя граница внутри SLO', () => {
    const порог = Math.ceil(d.max) + 1; // правее всей выборки
    const v = sloVerdict(pooledLeadDist(runScene(bimodalScene(), порог), distCfgFor(порог)), порог)!;
    expect(v.p95Ok).toBe(true);
    expect(v.over).toBe(0);
    expect(v.overShare).toBe(0);
    expect(v.disagree).toBe(false);
  });

  it('подпись к форме хвоста привязана к ЧИСЛУ, а не к ощущению', () => {
    expect(tailShapeNote(d)).toContain('второй режим'); // P99/P50 ≈ 28
    const плоский = pooledLeadDist(runScene(unimodalTwinScene(), 12), distCfgFor(12));
    expect(плоский.tailRatio).toBeLessThan(10);
    expect(tailShapeNote(плоский)).not.toContain('второй режим');
  });

  /**
   * 🔴 РЕВЬЮ (MED-1): «ВЫВОДЫ РАЗНЫЕ» НЕ РАЗЛИЧАЛА ТЕ САМЫЕ ДВЕ СЦЕНЫ.
   *
   * Условие было `p95 ≤ порога && over > 0` — истинно почти всегда, когда
   * граница внутри SLO. Живой пруф дефекта: на ОДНОГОРБОМ близнеце при SLO 20
   * баннер горел («8 наблюдений, 0.036 %») на 9 сидах из 10. Самая громкая
   * плашка панели не несла информации: она загоралась и там, где показывать
   * нечего, и там, где 3 % клиентов ждут в шесть раз дольше обещанного.
   */
  it('плашка МОЛЧИТ, когда за порогом ничтожно мало и недалеко', () => {
    const близнец = pooledLeadDist(runScene(unimodalTwinScene(), 20), distCfgFor(20));
    const w = sloVerdict(близнец, 20)!;
    // репро прежнего дефекта: наблюдения за порогом ЕСТЬ, граница внутри SLO
    expect(w.p95Ok).toBe(true);
    expect(w.over).toBeGreaterThan(0);
    expect(w.over).toBeLessThan(20);
    // …но их 0.036 % и худший не ушёл даже в полтора раза — кричать не о чем
    expect(w.overShare).toBeLessThan(DISAGREE_MIN_SHARE);
    expect(w.worstRatio).toBeLessThan(DISAGREE_MIN_WORST);
    expect(w.disagree, 'до правки здесь было true').toBe(false);
    // и всё же НЕ МОЛЧИМ совсем: тихий признак есть, числа с экрана не пропали
    expect(w.disagreeMinor).toBe(true);
  });

  it('а на бимодальной сцене плашка ГОРИТ — оба входа проверены по отдельности', () => {
    const би = pooledLeadDist(runScene(bimodalScene(), 20), distCfgFor(20));
    const v = sloVerdict(би, 20)!;
    expect(v.overShare).toBeGreaterThan(DISAGREE_MIN_SHARE); // 3.05 % против 0.5 %
    expect(v.worstRatio).toBeGreaterThan(DISAGREE_MIN_WORST); // 5.81 против 3
    expect(v.disagree).toBe(true);
    expect(v.disagreeMinor).toBe(false);
  });

  /**
   * МУТАЦИЯ КАЖДОГО КОНЪЮНКТА нового условия. Их четыре: `p95Ok`, `over > 0`,
   * `доля ≥ порога`, `худший ≥ порога`. Последние два соединены ИЛИ — значит
   * каждый обязан УМЕТЬ зажечь плашку в одиночку, иначе один из них мёртв.
   */
  it('вход «доля» зажигает плашку в одиночку — при коротком хвосте', () => {
    // много нарушителей, но все чуть-чуть за порогом: worstRatio < 3
    const values = new Array<number>(900).fill(1).concat(new Array<number>(100).fill(11));
    const v = sloVerdict(leadDistribution(values, 1000, { slo: [10] }), 10)!;
    expect(v.p95Ok).toBe(false); // p95 = 11 > 10 — тут расхождения и не должно быть
    const v2 = sloVerdict(leadDistribution(
      new Array<number>(970).fill(1).concat(new Array<number>(30).fill(11)), 1000, { slo: [10] },
    ), 10)!;
    expect(v2.p95Ok).toBe(true);   // p95 = 1 ≤ 10
    expect(v2.overShare).toBe(0.03);
    expect(v2.worstRatio).toBe(1.1); // хвост КОРОТКИЙ — второй вход молчит
    expect(v2.worstRatio).toBeLessThan(DISAGREE_MIN_WORST);
    expect(v2.disagree, 'должна зажечься одной только долей').toBe(true);
  });

  it('вход «худший» зажигает плашку в одиночку — при ничтожной доле', () => {
    // один клиент из 10 000, но ушёл в 50 раз за порог
    const values = new Array<number>(9999).fill(1).concat([500]);
    const v = sloVerdict(leadDistribution(values, 10_000, { slo: [10] }), 10)!;
    expect(v.p95Ok).toBe(true);
    expect(v.overShare).toBe(0.0001);
    expect(v.overShare).toBeLessThan(DISAGREE_MIN_SHARE); // доля молчит
    expect(v.worstRatio).toBe(50);
    expect(v.disagree, 'должна зажечься одним только хвостом').toBe(true);
  });

  it('оба входа молчат — плашки нет, но факт не спрятан', () => {
    const values = new Array<number>(9999).fill(1).concat([12]);
    const v = sloVerdict(leadDistribution(values, 10_000, { slo: [10] }), 10)!;
    expect(v.overShare).toBeLessThan(DISAGREE_MIN_SHARE);
    expect(v.worstRatio).toBeLessThan(DISAGREE_MIN_WORST);
    expect(v.over).toBe(1);
    expect(v.disagree).toBe(false);
    expect(v.disagreeMinor).toBe(true);
  });

  /**
   * 🔴 РЕВЬЮ (LOW-4): ГРАНИЦА `p95 == порог` НЕ БЫЛА ЗАПЕРТА — мутант `<=` → `<`
   * выживал. Он объявил бы нарушителем того, кто уложился РОВНО в обещанный
   * срок, и это касается сразу двух величин: `p95Ok` и `disagree`.
   */
  it('p95 РОВНО на пороге — это «уложились»: обещание «≤ T» включает T', () => {
    // 99 значений 5 и одно 9: p95 = ровно 5 (позиция 94.05 между двумя пятёрками)
    const values = new Array<number>(99).fill(5).concat([9]);
    const d = leadDistribution(values, 100, { slo: [5] });
    expect(d.p95).toBe(5); // сцена бьёт ТОЧНО в границу, а не рядом
    const v = sloVerdict(d, 5)!;
    expect(v.p95Ok, 'мутант «<» дал бы false').toBe(true);
    expect(v.p95Slack).toBe(0); // запас ровно нулевой, и это законно
    expect(v.over).toBe(1);     // «за порогом» — строго больше, то есть только 9
    expect(v.worstRatio).toBe(1.8);
    /*
     * И от `p95Ok` зависит сама плашка: обе величины, которых касается мутант.
     * Доля здесь 1 % ≥ 0.5 %, то есть расхождение СУЩЕСТВЕННО и плашка обязана
     * гореть; у мутанта `<` было бы `p95Ok = false` ⇒ `disagree = false`.
     */
    expect(v.overShare).toBe(0.01);
    expect(v.disagree, 'мутант «<» погасил бы плашку').toBe(true);
    expect(v.disagreeMinor).toBe(false);
    // а сдвинь порог на волосок ВНИЗ — и «не уложились», то есть замок не вакуумен
    const ниже = sloVerdict(leadDistribution(values, 100, { slo: [4.999] }), 4.999)!;
    expect(ниже.p95Ok).toBe(false);
    expect(ниже.disagree).toBe(false);
    // …а на волосок ВВЕРХ — снова «уложились»: замок стоит ровно на границе
    expect(sloVerdict(leadDistribution(values, 100, { slo: [5.001] }), 5.001)!.p95Ok).toBe(true);
  });
});

/* ═══════════ 3б. Два p95 на одном экране ═══════════ */

/**
 * 🔴 HIGH-2: `SandboxRunResult.leadP95` (среднее квантилей по репликациям) и
 * `leadDist.p95` (квантиль объединённой выборки) печатались на одном экране
 * ОДНИМ СЛОВОМ «p95», одна строка над другой.
 *
 * ⚠ ЧТО ЗДЕСЬ ЗАПЕРТО, А ЧТО НЕТ. Заперты: (а) сам факт и размер расхождения,
 * (б) противоположное ранжирование, (в) подпись, объясняющая разницу. Разметка
 * панели распределения заперта рендером в `components/distribution-panel.test.ts`.
 * Шапка итогов в `SandboxPanel` рендером НЕ заперта: она читает zustand (на
 * серверном рендере это начальное состояние — зонд в том же файле), а сам файл
 * параллельно правят другие агенты, поэтому выносить из него разметку я не
 * стал. Это названо, а не спрятано.
 */
describe('Ф51-Б1 ревью: два p95 — разные величины, и это сказано вслух', () => {
  const reps = runScene(bimodalScene(), 20);
  const пул = pooledLeadDist(reps, distCfgFor(20));
  const среднееРеплик = reps.reduce((a, r) => a + r.leadP95, 0) / reps.length;

  it('они РАСХОДЯТСЯ, и не на округление (замер: 7.7701 против 7.4493, 4.31 %)', () => {
    expect(среднееРеплик).toBeCloseTo(7.7701, 3);
    expect(пул.p95).toBeCloseTo(7.4493, 3);
    expect(Math.abs(среднееРеплик - пул.p95) / пул.p95).toBeGreaterThan(0.04);
    // разброс поквантильно по репликациям и есть причина: 6.595 … 9.199
    const p95 = reps.map((r) => r.leadP95).sort((a, b) => a - b);
    expect(p95[0]!).toBeCloseTo(6.595, 3);
    expect(p95[p95.length - 1]!).toBeCloseTo(9.199, 3);
  });

  it('и РАНЖИРУЮТ СЦЕНЫ ПРОТИВОПОЛОЖНО — это не «почти одно и то же»', () => {
    const близнецReps = runScene(unimodalTwinScene(), 20);
    const близнецПул = pooledLeadDist(близнецReps, distCfgFor(20));
    const близнецСреднее = близнецReps.reduce((a, r) => a + r.leadP95, 0) / близнецReps.length;
    // по среднему реплик хуже БИМОДАЛЬНАЯ (7.7701 > 7.6299)
    expect(среднееРеплик).toBeGreaterThan(близнецСреднее);
    // по пулу хуже БЛИЗНЕЦ (7.6417 > 7.4493) — обратный порядок
    expect(близнецПул.p95).toBeGreaterThan(пул.p95);
  });

  it('при пороге между ними два определения дают ПРОТИВОПОЛОЖНЫЕ вердикты', () => {
    const порог = (среднееРеплик + пул.p95) / 2; // 7.6097
    expect(порог).toBeGreaterThan(пул.p95);
    expect(порог).toBeLessThan(среднееРеплик);
    // вердикт панели (по пулу) — «уложились»
    expect(sloVerdict(pooledLeadDist(reps, distCfgFor(порог)), порог)!.p95Ok).toBe(true);
    // а по среднему реплик — «не уложились». Ровно на этом стояла экономика
    expect(среднееРеплик <= порог).toBe(false);
  });

  it('подпись НАЗЫВАЕТ обе величины и говорит, какая идёт в вердикт SLO', () => {
    expect(SANDBOX_P95_NOTE).toContain('ср.по репликациям');
    expect(SANDBOX_P95_NOTE).toContain('объединённой выборки');
    // главное: сказано, что они могут ранжировать противоположно
    expect(SANDBOX_P95_NOTE).toContain('ПРОТИВОПОЛОЖНО');
    // и какая именно величина решает
    expect(SANDBOX_P95_NOTE).toMatch(/Вердикт SLO[^.]*объединённой выборке/);
  });
});

/* ═══════════ 4. DoD: сцена, на которой p95 и гистограмма спорят ═══════════ */

/**
 * 🔴 DoD БЛОКА НА ЭКРАНЕ — И ЕГО ИСПРАВЛЕННАЯ ФОРМУЛИРОВКА.
 *
 * ПРЕЖНЯЯ РЕДАКЦИЯ УТВЕРЖДАЛА: «ПО p95 близнец ХУЖЕ (7.642 против 7.449, +2.6 %)
 * — то есть по границе выбрали бы бимодальную сеть», и замок стоял ровно на
 * этом: `expect(бли.p95).toBeGreaterThan(би.p95)`. Утверждение держалось НА
 * СИДЕ 42. Замер по 10 сидам на тех же дефолтах Конструктора:
 *
 *   сид      p95 бимод.  p95 близнец  отношение   доля>20 бимод.  доля>20 близн.
 *      42      7.4493      7.6417      1.0258       3.0484 %       0.0362 %
 *       7      7.1896      7.2963      1.0148       3.0491 %       0.0181 %
 *      11      8.0396      8.3303      1.0362       2.8845 %       0.2580 %
 *     100      7.4305      7.8282      1.0535       3.0141 %       0.0000 %
 *       1      7.9431      7.8915      0.9935 ←     3.0801 %       0.1182 %
 *       2      8.4387      8.2157      0.9736 ←     3.2293 %       0.3214 %
 *       3      7.2636      7.1553      0.9851 ←     3.0410 %       0.1133 %
 *    2026      8.0554      8.0423      0.9984 ←     3.0016 %       0.0045 %
 *     555      8.1052      7.9520      0.9811 ←     2.9437 %       0.1239 %
 *   31337      8.7959      8.0431      0.9144 ←     3.0659 %       0.1446 %
 *
 * Знак разницы переворачивается на 6 сидах из 10 (стрелки). Заявленные «+2.6 %»
 * лежат ВНУТРИ шума: сама p95 бимодальной сцены гуляет 7.19…8.80 (±10 %).
 * Парный 95 %-доверительный интервал разности накрывает ноль: −0.031 ± 0.231.
 * В проекте это ТРЕТИЙ случай «DoD оказался артефактом сида»; утверждение,
 * ломающееся сменой сида, публиковать нельзя.
 *
 * НОВАЯ ФОРМУЛИРОВКА — то, что держится на КАЖДОМ сиде:
 *   • p95 сети НЕ РАЗЛИЧАЕТ. Отношение в 0.914…1.054, знак не определён;
 *   • доля за порогом РАЗЛИЧАЕТ на каждом сиде: 2.88…3.23 % против
 *     0.0000…0.3214 %, кратность 10.05…∞.
 * Это сильнее прежнего вывода, а не слабее: «граница отвечает не на тот вопрос»
 * — более общий урок, чем «граница ошиблась знаком на одном прогоне».
 */
describe('Ф51-Б1 DoD (экран): p95 НЕ различает сцены, а доля различает — на 10 сидах', () => {
  /** Сиды фиксированы списком: «случайные» сиды сделали бы замок невоспроизводимым. */
  const SEEDS = [42, 7, 11, 100, 1, 2, 3, 2026, 555, 31337] as const;
  const замер = SEEDS.map((seed) => {
    const би = pooledLeadDist(runScene(bimodalScene(), 20, seed), distCfgFor(20));
    const бли = pooledLeadDist(runScene(unimodalTwinScene(), 20, seed), distCfgFor(20));
    return { seed, би, бли };
  });
  const доля = (d: LeadDistribution): number => d.slo[0]!.overAmongCompleted;
  /** Дефолтный сид — то, что человек увидит, не трогая настройки. */
  const { би, бли } = замер.find((x) => x.seed === SANDBOX_DEFAULTS.seed)!;

  it('обе сцены валидны и не вырождены НА КАЖДОМ сиде (иначе замер ни о чём)', () => {
    for (const net of [bimodalScene(), unimodalTwinScene()]) {
      expect(validateSandbox(net).filter((i) => i.severity === 'error')).toEqual([]);
    }
    for (const { seed, би: b, бли: u } of замер) {
      expect(b.n, `сид ${seed}`).toBeGreaterThan(10_000);
      expect(u.n, `сид ${seed}`).toBeGreaterThan(10_000);
    }
  });

  it('обе сцены доступны кнопками панели', () => {
    expect(DIST_SCENES.map((s) => s.id)).toEqual(['bimodal', 'unimodal-twin']);
  });

  /**
   * 🔴 ГЛАВНЫЙ ЗАМОК ПО ЗАМЕРУ №1: p95 НЕ РАЗЛИЧАЕТ СЕТИ.
   * Два независимых свидетельства: (а) знак разницы гуляет в обе стороны,
   * (б) размер разницы всюду мал. Одного знака мало — он мог бы гулять при
   * огромном разбросе; одного размера мало — он мог бы быть мал и односторонен.
   */
  it('ЗНАК разницы p95 переворачивается от сида к сиду — порядка НЕТ', () => {
    const хужеБлизнец = замер.filter(({ би: b, бли: u }) => u.p95 > b.p95).map((x) => x.seed);
    const хужеБимодальная = замер.filter(({ би: b, бли: u }) => u.p95 <= b.p95).map((x) => x.seed);
    expect(хужеБлизнец, 'сиды, где p95 ставит близнеца хуже').not.toHaveLength(0);
    expect(хужеБимодальная, 'сиды, где p95 ставит хуже бимодальную').not.toHaveLength(0);
    // замер: 4 против 6. Требуем хотя бы по 3 с каждой стороны — «один
    // выбивающийся сид» не должен считаться доказательством неустойчивости
    expect(хужеБлизнец.length).toBeGreaterThanOrEqual(3);
    expect(хужеБимодальная.length).toBeGreaterThanOrEqual(3);
  });

  it('РАЗМЕР разницы p95 всюду внутри шума: отношение не уходит от 1 и на 10 %', () => {
    for (const { seed, би: b, бли: u } of замер) {
      // замер: 0.9144…1.0535, худшее отклонение 8.6 %
      expect(Math.abs(u.p95 / b.p95 - 1), `сид ${seed}: ${u.p95} против ${b.p95}`).toBeLessThan(0.10);
    }
  });

  /**
   * ДОВЕРИТЕЛЬНЫЙ ИНТЕРВАЛ, КОТОРОГО НЕ БЫЛО. Парная разность p95 по сидам:
   * среднее −0.031, sd 0.322, se 0.102 ⇒ 95 % ИНТЕРВАЛ [−0.262, 0.199]
   * (t₀.₉₇₅ при 9 степенях свободы = 2.262). Он НАКРЫВАЕТ НОЛЬ — статистически
   * различия нет. Именно поэтому «+2.6 %» нельзя было объявлять результатом.
   */
  it('парный доверительный интервал разности p95 НАКРЫВАЕТ НОЛЬ', () => {
    const d = замер.map(({ би: b, бли: u }) => u.p95 - b.p95);
    const m = d.reduce((a, x) => a + x, 0) / d.length;
    const sd = Math.sqrt(d.reduce((a, x) => a + (x - m) ** 2, 0) / (d.length - 1));
    const se = sd / Math.sqrt(d.length);
    const T = 2.262; // t₀.₉₇₅, df = 9
    expect(m - T * se, `CI = [${(m - T * se).toFixed(4)}, ${(m + T * se).toFixed(4)}]`).toBeLessThan(0);
    expect(m + T * se).toBeGreaterThan(0);
    // и интервал не бесконечен — иначе «накрывает ноль» ничего не стоит
    expect(T * se).toBeLessThan(1);
    // «+2.6 %» с сида 42 (≈0.19) лежит ВНУТРИ интервала, то есть это шум
    expect(0.19).toBeLessThan(m + T * se);
  });

  /**
   * 🔴 ГЛАВНЫЙ ЗАМОК ПО ЗАМЕРУ №2: ДОЛЯ ЗА ПОРОГОМ РАЗЛИЧАЕТ ВСЕГДА.
   * Здесь ни знак, ни размер не гуляют: на КАЖДОМ из 10 сидов бимодальная сеть
   * нарушает хотя бы в 10 раз чаще. Это и есть существо блока.
   */
  it('ДОЛЯ ЗА ПОРОГОМ различает на КАЖДОМ сиде — в 10 раз и больше', () => {
    for (const { seed, би: b, бли: u } of замер) {
      // замер: 2.8845…3.2293 % против 0.0000…0.3214 %
      expect(доля(b), `сид ${seed}`).toBeGreaterThan(0.025);
      expect(доля(u), `сид ${seed}`).toBeLessThan(0.005);
      // кратность: замер 10.05…∞ (на сиде 100 у близнеца НОЛЬ нарушителей)
      expect(доля(b) / доля(u), `сид ${seed}`).toBeGreaterThan(5);
    }
    // и разрыв не «чуть больше порога»: минимум по 10 сидам заметно выше 5
    const кратности = замер.map(({ би: b, бли: u }) => доля(b) / доля(u));
    expect(Math.min(...кратности)).toBeGreaterThan(9);
  });

  it('хвост и максимум разводят сети на КАЖДОМ сиде — там, где p95 их путает', () => {
    for (const { seed, би: b, бли: u } of замер) {
      // минимумы по 10 сидам: max 2.375, p99 2.156, P99/P50 2.840, асимметрия 1.647
      expect(b.max / u.max, `сид ${seed} max`).toBeGreaterThan(2);
      expect(b.p99 / u.p99, `сид ${seed} p99`).toBeGreaterThan(2);
      expect(b.tailRatio / u.tailRatio, `сид ${seed} P99/P50`).toBeGreaterThan(2.5);
      expect(b.skewness / u.skewness, `сид ${seed} асимметрия`).toBeGreaterThan(1.5);
    }
  });

  it('и это ВИДНО НА ЭКРАНЕ на каждом сиде: у бимодальной расхождение выводов, у близнеца — нет', () => {
    for (const { seed, би: b, бли: u } of замер) {
      const v = sloVerdict(b, 20)!;
      expect(v.p95Ok, `сид ${seed}`).toBe(true);        // граница внутри SLO
      expect(v.disagree, `сид ${seed}`).toBe(true);     // но за ней ~3 % наблюдений
      expect(v.worstRatio, `сид ${seed}`).toBeGreaterThan(4);
      const w = sloVerdict(u, 20)!;
      expect(w.p95Ok, `сид ${seed}`).toBe(true);
      // 🔴 у близнеца плашка МОЛЧИТ — до правки она кричала на 9 сидах из 10
      expect(w.disagree, `сид ${seed}: близнец не имеет права кричать`).toBe(false);
      expect(w.worstRatio, `сид ${seed}`).toBeLessThan(3);
    }
  });

  it('гистограмма ВИДИТ вторую горку на каждом сиде, а у близнеца её нет', () => {
    // мера: наибольший подъём счёта ПОСЛЕ провала, в долях от всех наблюдений
    const втораяГорка = (counts: number[]): number => {
      const n = counts.reduce((a, b) => a + b, 0);
      let пик = 0;
      for (let i = 1; i < counts.length; i++) if (counts[i]! > counts[пик]!) пик = i;
      let провал = Number.POSITIVE_INFINITY;
      let лучший = 0;
      for (let j = пик + 1; j < counts.length; j++) {
        лучший = Math.max(лучший, counts[j]! - провал);
        провал = Math.min(провал, counts[j]!);
      }
      return лучший / n;
    };
    /*
     * ПОРОГИ ВЗЯТЫ ЗАМЕРОМ ПО 18 СИДАМ (10 свипа + 8 холдаута), а не на глаз:
     *   бимодальная  0.8511 … 1.5709 %   близнец  0.0181 … 0.0917 %
     *   отношение    12.1 … 86.8
     * Порог «> 0.6 %» лежит в 1.42 раза ниже худшей бимодальной, «< 0.15 %» — в
     * 1.64 раза выше худшего близнеца, «> 8×» — в 1.51 раза ниже худшего
     * отношения. Первая редакция замка ставила «< 0.05 %» по одному сиду 42 и
     * краснела на сиде 7 (0.0815 %) — ровно тот же дефект «порог из одного
     * прогона», от которого лечится весь этот блок.
     */
    for (const { seed, би: b, бли: u } of замер) {
      const a = втораяГорка(b.hist.counts);
      const c = втораяГорка(u.hist.counts);
      expect(a, `сид ${seed}: бимодальная обязана дать второй пик`).toBeGreaterThan(0.006);
      expect(c, `сид ${seed}: одногорбая не обязана и не даёт`).toBeLessThan(0.0015);
      expect(a / c, `сид ${seed}`).toBeGreaterThan(8);
    }
  });

  it('на дефолтном сиде числа те самые, что напечатаны в доке сцены', () => {
    // подпись к сцене обязана сходиться с тем, что человек увидит, нажав кнопку
    expect(би.p95).toBeCloseTo(7.4493, 3);
    expect(бли.p95).toBeCloseTo(7.6417, 3);
    expect(доля(би)).toBeCloseTo(0.030484, 5);
    expect(доля(бли)).toBeCloseTo(0.000362, 5);
    expect(би.n).toBe(17_452);
    expect(бли.n).toBe(22_126);
  });
});

/**
 * 🔴 λ БЛИЗНЕЦА — КАЛИБРОВКА РАВЕНСТВА, А НЕ ПОДГОНКА ПОД СИД.
 *
 * Прежний комментарий в `dist-view.ts` признавался: «λ=0.63, а не 0.615 как в
 * ядре, … иначе близнец получался бы ЛУЧШЕ и по p95 тоже — сравнение перестало
 * бы быть парадоксом». Читалось это как подгонка ради нужного ЗНАКА.
 *
 * Честная постановка: λ калибрует РАВЕНСТВО средних p95 — сравнение по p95
 * должно быть ничьей, чтобы стало видно, что доля различает. Проверяется это на
 * ОТДЕЛЬНОМ наборе сидов, не участвовавшем ни в подборе λ, ни в свипе выше:
 * подгонку такой холдаут ловит, калибровку — пропускает.
 */
describe('Ф51-Б1 ревью: λ близнеца проверена на ХОЛДАУТ-сидах', () => {
  const HOLDOUT = [777, 888, 999, 12345, 54321, 2027, 313, 8080] as const;
  const пары = HOLDOUT.map((seed) => ({
    seed,
    би: pooledLeadDist(runScene(bimodalScene(), 20, seed), distCfgFor(20)),
    бли: pooledLeadDist(runScene(unimodalTwinScene(), 20, seed), distCfgFor(20)),
  }));
  const ср = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;

  it('на сидах, которых не было в свипе, средние p95 сходятся (замер: 7.997 против 8.054)', () => {
    const a = ср(пары.map((x) => x.би.p95));
    const b = ср(пары.map((x) => x.бли.p95));
    expect(Math.abs(b - a) / a, `${a.toFixed(4)} против ${b.toFixed(4)}`).toBeLessThan(0.03);
  });

  it('знак на холдауте тоже гуляет — значит p95 и там не различает', () => {
    const хужеБлизнец = пары.filter((x) => x.бли.p95 > x.би.p95).length;
    expect(хужеБлизнец).toBeGreaterThan(0);          // замер: 4
    expect(хужеБлизнец).toBeLessThan(HOLDOUT.length); // замер: 4 из 8
  });

  it('а доля различает и на холдауте — на КАЖДОМ сиде (замер: минимум 12.6×)', () => {
    for (const { seed, би, бли } of пары) {
      const b = би.slo[0]!.overAmongCompleted;
      const u = бли.slo[0]!.overAmongCompleted;
      expect(b, `сид ${seed}`).toBeGreaterThan(0.025);
      expect(u, `сид ${seed}`).toBeLessThan(0.005);
      expect(b / u, `сид ${seed}`).toBeGreaterThan(5);
    }
  });
});
