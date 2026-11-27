/**
 * Ф51-Б1 — распределение В ДВИЖКЕ: условность полей, бит-в-бит для сетей без
 * фичи, отдельный поток ГСЧ у резервуара и ГЛАВНЫЙ ЗАМЕР ФАЗЫ — бимодальная
 * сцена, где p95 и гистограмма дают ПРОТИВОПОЛОЖНЫЕ выводы.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { simulate, type NetworkCfg, type RunCfg, type RunResult } from './sim.js';
import { replicate } from './replicate.js';
import type { DistributionCfg } from './distribution.js';
import { quantileSorted, STATION_RESERVOIR_MAX, DEFAULT_STATION_RESERVOIR } from './distribution.js';

const fp = (x: unknown): string => createHash('sha256').update(JSON.stringify(x)).digest('hex');

/* ═══════════════ сцены ═══════════════ */

/**
 * БИМОДАЛЬНОЕ ОБСЛУЖИВАНИЕ: 97 % заявок обслуживаются быстро (exp, τ=1), 3 %
 * уходят на «тяжёлую» станцию с детерминированными 25 единицами. Смесь двух
 * режимов — ровно тот случай, ради которого блок и делался.
 */
const BIMODAL: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.5 }, route: 'A' },
    {
      id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 },
      out: [{ to: 'SINK', prob: 0.97 }, { to: 'H', prob: 0.03 }],
    },
    { id: 'H', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 25 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

/**
 * ОДНОГОРБЫЙ БЛИЗНЕЦ, подобранный так, чтобы p95 у него был ТОТ ЖЕ (даже чуть
 * ХУЖЕ). M/M/1 с λ = 0.615: обычная очередь без второго режима.
 */
const UNIMODAL: NetworkCfg = {
  nodes: [
    { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.615 }, route: 'A' },
    { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
    { id: 'SINK', kind: 'sink' },
  ],
};

const LONG: RunCfg = { seed: 4242, warmup: 5000, horizon: 205_000 };
const DIST: DistributionCfg = { bins: 40, slo: [12, 15, 20, 25], stationReservoir: 1000 };

/* ═══════════════ 1. Условность: без фичи полей НЕТ ═══════════════ */

describe('Ф51-Б1 поле УСЛОВНОЕ: сеть без фичи идёт бит-в-бит как прежде', () => {
  /**
   * Отпечатки сняты С ДВИЖКА ДО БЛОКА (полный слепок шести сетей, включая
   * `leadTimes` поэлементно, серии Ф21, классы+терпение+вытеснение, fork/join и
   * пул, сверен побайтово: sha256 файла 646ad844…f556, 2 400 989 Б, до == после).
   * Здесь те же величины ЗАПИНАНЫ, чтобы регресс покраснел без ручного слепка.
   */
  it('обычная сеть без единой фичи — тот же sha256', () => {
    expect(fp(simulate(UNIMODAL, LONG)))
      .toBe('371f21d2d9aa4a718af354be7d885a65a64954872b7a125799350fa496be1d6b');
  });

  it('ни одного нового ключа в результате и в метриках станций', () => {
    const r = simulate(BIMODAL, LONG);
    expect(r.leadDist).toBeUndefined();
    expect('leadDist' in r).toBe(false);
    for (const st of r.stations) {
      expect('WqP99' in st).toBe(false);
      expect('WqMax' in st).toBe(false);
      expect('waitSample' in st).toBe(false);
    }
  });

  /**
   * 🔴 ГЛАВНЫЙ ИНВАРИАНТ БЛОКА: наблюдение НЕ ТРОГАЕТ ФИЗИКУ. Резервуар — это
   * случайность, и возьми он общий поток ГСЧ, включение гистограммы сдвинуло бы
   * КАЖДЫЙ последующий розыгрыш обслуживания и маршрутизации.
   */
  it('включение фичи не меняет НИ ОДНОГО числа физики (leadTimes поэлементно)', () => {
    const без = simulate(BIMODAL, LONG);
    const с = simulate(BIMODAL, { ...LONG, distribution: DIST });
    const { leadDist: _ld, stations: sС, ...хвостС } = с;
    const { stations: sБ, ...хвостБ } = без;
    expect(JSON.stringify(хвостС)).toBe(JSON.stringify(хвостБ)); // включая весь массив leadTimes
    expect(sС).toHaveLength(sБ.length);
    sС.forEach((st, i) => {
      const { WqP99: _a, WqMax: _b, waitSample: _c, ...чистая } = st;
      expect(JSON.stringify(чистая)).toBe(JSON.stringify(sБ[i]));
    });
  });

  it('РАЗМЕР резервуара тоже не меняет физику (свой поток, а не общий)', () => {
    const a = simulate(BIMODAL, { ...LONG, distribution: { stationReservoir: 10 } });
    const b = simulate(BIMODAL, { ...LONG, distribution: { stationReservoir: 5000 } });
    expect(JSON.stringify(a.leadTimes)).toBe(JSON.stringify(b.leadTimes));
    expect(a.throughput).toBe(b.throughput);
    expect(a.stations[0]!.Wq).toBe(b.stations[0]!.Wq);
    // а сами выборки при этом РАЗНЫЕ — иначе замок ничего не проверяет
    expect(a.stations[0]!.waitSample!.values).toHaveLength(10);
    expect(b.stations[0]!.waitSample!.values).toHaveLength(5000);
  });

  it('репликации получают настройку и каждая считает свою форму', () => {
    const rs = replicate(BIMODAL, { seed: 7, R: 3, warmup: 5000, horizon: 60_000, distribution: DIST });
    expect(rs.every((r) => r.leadDist !== undefined)).toBe(true);
    const p95 = rs.map((r) => r.leadDist!.p95);
    expect(new Set(p95).size).toBe(3); // репликации независимы, а не копии
    // без настройки — по-прежнему ни одного нового ключа
    expect(replicate(BIMODAL, { seed: 7, R: 1, warmup: 5000, horizon: 60_000 })[0]!.leadDist).toBeUndefined();
  });
});

/* ═══════════════ 2. Ожидание по станциям ═══════════════ */

describe('Ф51-Б1 хвост ожидания станции: сверка с ТОЧНОЙ формулой M/M/1', () => {
  /**
   * Независимый оракул: у M/M/1 P(Wq > t) = ρ·e^{−(μ−λ)t}, значит квантиль
   * уровня q равен ln(ρ/(1−q))/(μ−λ). Три РАЗНЫХ уровня — три РАЗНЫХ числа
   * (1.12 / 8.80 / 14.16), поэтому перестановка p50↔p95↔p99 замок не переживёт.
   */
  const λ = 0.7;
  const μ = 1;
  const mm1: NetworkCfg = {
    nodes: [
      { id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / λ }, route: 'A' },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 / μ }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  /**
   * Пять НЕЗАВИСИМЫХ репликаций и усреднение: одиночный прогон давал по p99
   * разброс до 4.6 % (замер: 14.82 против теоретических 14.16), и порог пришлось
   * бы задрать до 7 % — то есть впустить мутанта «q=0.99 → 0.995» (16.5 %).
   * Усреднение по репликациям снимает разброс, и порог 3 % встаёт МЕЖДУ честным
   * движком и ближайшей мутацией, а не «где-то рядом».
   *
   * ⚠ ПОПРАВКА ОРКЕСТРАТОРА: на пяти репликациях p50 давал 3.11 % при пороге
   * 3 % — промах на волосок. Ослаблять порог значило бы подгонять под шум и
   * впустить мутанта, поэтому поднято ЧИСЛО РЕПЛИКАЦИЙ (5 → 12): снижаем
   * разброс, а не требование.
   */
  const reps = replicate(mm1, {
    seed: 20260805, R: 12, warmup: 20_000, horizon: 220_000,
    distribution: { stationReservoir: 4000 },
  });
  const ср = (pick: (s: RunResult['stations'][number]) => number): number =>
    reps.reduce((a, r) => a + pick(r.stations[0]!), 0) / reps.length;
  const st = reps[0]!.stations[0]!;
  const теория = (q: number): number => Math.log((λ / μ) / (1 - q)) / (μ - λ);

  it('WqP50 / WqP95 / WqP99 совпадают с ln(ρ/(1−q))/(μ−λ)', () => {
    const pairs: Array<[string, number, number]> = [
      ['p50', ср((s) => s.WqP50), теория(0.5)],
      ['p95', ср((s) => s.WqP95), теория(0.95)],
      ['p99', ср((s) => s.WqP99!), теория(0.99)],
    ];
    for (const [имя, got, want] of pairs) {
      expect(Math.abs(got - want) / want, `${имя}: ${got} против ${want}`).toBeLessThan(0.03);
    }
    // и они действительно РАЗЛИЧАЮТСЯ: p99 больше p50 более чем в 10 раз
    expect(st.WqP99! / st.WqP50).toBeGreaterThan(10);
  });

  it('WqMax — худшее ожидание, оно ЗАМЕТНО дальше p99 (иначе хвост не виден)', () => {
    expect(st.WqMax!).toBeGreaterThan(st.WqP99!);
    expect(st.WqMax!).toBeGreaterThan(st.WqP99! * 1.5);
  });

  it('знаменатель выборки НАЗВАН: seen = число записанных ожиданий станции', () => {
    expect(st.waitSample!.seen).toBe(st.served);
    expect(st.waitSample!.seen).toBeGreaterThan(130_000);
    expect(st.waitSample!.values).toHaveLength(4000);
    expect(st.waitSample!.capacity).toBe(4000);
  });

  it('выборка ПРЕДСТАВИТЕЛЬНА: её медиана сходится с точной медианой станции', () => {
    // «4000 значений вместо 360 000» обязаны давать ту же середину, иначе
    // резервуар — это просто выброшенные данные
    const s = [...st.waitSample!.values].sort((a, b) => a - b);
    expect(Math.abs(quantileSorted(s, 0.5) - st.WqP50) / st.WqP50).toBeLessThan(0.06);
    expect(Math.abs(quantileSorted(s, 0.95) - st.WqP95) / st.WqP95).toBeLessThan(0.06);
    // среднее выборки ≈ Wq станции
    expect(Math.abs(s.reduce((a, b) => a + b, 0) / s.length - st.Wq) / st.Wq).toBeLessThan(0.06);
  });

  it('умолчание резервуара названо числом и применяется без явной настройки', () => {
    const d = simulate(mm1, { seed: 1, warmup: 1000, horizon: 40_000, distribution: {} }).stations[0]!;
    expect(d.waitSample!.capacity).toBe(DEFAULT_STATION_RESERVOIR);
    expect(d.waitSample!.values).toHaveLength(DEFAULT_STATION_RESERVOIR);
  });

  it('гард памяти назван числом и падает ГРОМКО ещё до прогона', () => {
    expect(() => simulate(mm1, {
      seed: 1, warmup: 1, horizon: 2, distribution: { stationReservoir: STATION_RESERVOIR_MAX + 1 },
    })).toThrow(/stationReservoir/);
    expect(() => simulate(mm1, { seed: 1, warmup: 1, horizon: 2, distribution: { bins: 0 } })).toThrow(/bins/);
  });

  it('станция без единого ожидания: NaN и пустая выборка, а не нули', () => {
    // источник молчит после t=1 ⇒ в окне [1000, 2000] обслуживаний нет
    const тихая: NetworkCfg = {
      nodes: [
        {
          id: 'SRC', kind: 'source',
          interarrival: { kind: 'nspp', profile: { kind: 'piecewise', steps: [{ until: 1, rate: 5 }], after: 'zero' } },
          route: 'A',
        },
        { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 0.1 }, out: [{ to: 'SINK', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    };
    const s = simulate(тихая, { seed: 3, warmup: 1000, horizon: 2000, distribution: { slo: [5] } }).stations[0]!;
    expect(s.served).toBe(0);
    expect(s.WqP99).toBeNaN();
    expect(s.WqMax).toBeNaN();
    expect(s.WqMax).not.toBe(0); // ноль читался бы как «ждали ноль»
    expect(s.waitSample!.values).toEqual([]);
    expect(s.waitSample!.seen).toBe(0);
  });
});

/* ═══════════════ 3. DoD: p95 против гистограммы ═══════════════ */

/**
 * 🔴 DoD БЛОКА — И ЕГО ИСПРАВЛЕННАЯ ФОРМУЛИРОВКА.
 *
 * ПРЕЖНЯЯ РЕДАКЦИЯ УТВЕРЖДАЛА: «p95 ставит близнеца ХУЖЕ (7.903 против 7.747) —
 * и по нему выбрали бы бимодальную сеть», и замок стоял ровно на этом:
 * `expect(близнец.p95).toBeGreaterThan(бимодальная.p95)`. Утверждение держалось
 * НА СИДЕ 4242. Замер на 8 сидах (прогрев 5 000, горизонт 205 000):
 *
 *   сид     p95 бимод.  p95 близнец  отношение   доля>20 бимод.  доля>20 близн.
 *   4242      7.7469      7.8141      1.0087       3.0354 %       0.0065 %
 *      1      7.6831      7.7117      1.0037       2.9803 %       0.0364 %
 *      2      7.5701      7.7573      1.0247       2.9673 %       0.0308 %
 *      3      7.7227      7.7010      0.9972 ←     2.9989 %       0.0685 %
 *     42      7.6339      7.7174      1.0109       2.9268 %       0.0853 %
 *      7      7.6257      7.6622      1.0048       2.9772 %       0.0360 %
 *    555      7.8968      7.9297      1.0042       3.0888 %       0.0545 %
 *  31337      8.0187      7.7760      0.9697 ←     3.1094 %       0.0463 %
 *
 * Знак разницы переворачивается на 2 сидах из 8 (стрелки), а сам разрыв всюду
 * меньше 2.5 % — то есть ВНУТРИ шума. Публиковать «p95 ставит близнеца хуже»
 * нельзя: это свойство сида, а не сети. То же самое подтверждено на дефолтах
 * Конструктора (`dist-view.test.ts`): там переворот на 6 сидах из 10.
 *
 * НОВАЯ ФОРМУЛИРОВКА — то, что держится на КАЖДОМ сиде:
 *   • p95 сети НЕ РАЗЛИЧАЕТ: отношение 0.9697…1.0247, знак не определён;
 *   • доля за порогом 20 различает всегда: 2.93…3.11 % против 0.0065…0.0853 %,
 *     то есть в 34…468 раз; за порогом 25 — в 216 раз и больше.
 * Это СИЛЬНЕЕ прежнего вывода: «граница отвечает не на тот вопрос» — более
 * общий урок, чем «граница ошиблась знаком на одном прогоне».
 *
 * ЧЕМ ИМЕННО ВРЁТ p95. Тяжёлый режим занимает 3 % потока, то есть ЦЕЛИКОМ
 * помещается внутри тех 5 %, о которых p95 не говорит ничего. Квантиль —
 * ГРАНИЦА, а не мера: он отвечает «где отсечка», а не «сколько там и как
 * далеко». Худший клиент бимодальной сети ждёт 115 против 29 у близнеца.
 */
describe('Ф51-Б1 DoD: p95 НЕ различает сети, а доля за порогом различает', () => {
  const бимодальная = simulate(BIMODAL, { ...LONG, distribution: DIST }).leadDist!;
  const близнец = simulate(UNIMODAL, { ...LONG, distribution: DIST }).leadDist!;
  const доля = (d: typeof бимодальная, t: number): number =>
    d.slo.find((s) => s.threshold === t)!.overAmongCompleted;

  /** Тот же замер на 8 сидах — им проверяются УСТОЙЧИВЫЕ утверждения блока. */
  const СИДЫ = [4242, 1, 2, 3, 42, 7, 555, 31337] as const;
  const свип = СИДЫ.map((seed) => ({
    seed,
    б: simulate(BIMODAL, { ...LONG, seed, distribution: DIST }).leadDist!,
    у: simulate(UNIMODAL, { ...LONG, seed, distribution: DIST }).leadDist!,
  }));

  it('сцена НЕ вырождена: обе сети живые, обе дали ≥ 100 000 наблюдений', () => {
    expect(бимодальная.n).toBeGreaterThan(100_000);
    expect(близнец.n).toBeGreaterThan(100_000);
    // и это верно на КАЖДОМ сиде свипа, иначе часть замера ни о чём
    for (const { seed, б, у } of свип) {
      expect(б.n, `сид ${seed}`).toBeGreaterThan(95_000);
      expect(у.n, `сид ${seed}`).toBeGreaterThan(95_000);
    }
  });

  /**
   * 🔴 ЗАМОК ПО ЗАМЕРУ №1: p95 НЕ РАЗЛИЧАЕТ. Два независимых свидетельства —
   * знак гуляет в обе стороны И размер разницы всюду мал. Одного знака мало
   * (он мог бы гулять при огромном разбросе), одного размера мало (он мог бы
   * быть мал и односторонен).
   */
  it('ЗНАК разницы p95 переворачивается от сида к сиду — порядка НЕТ', () => {
    const хужеБлизнец = свип.filter(({ б, у }) => у.p95 > б.p95).map((x) => x.seed);
    const хужеБимодальная = свип.filter(({ б, у }) => у.p95 <= б.p95).map((x) => x.seed);
    // замер: 6 против 2 (переворот на сидах 3 и 31337)
    expect(хужеБлизнец, 'сиды, где p95 ставит близнеца хуже').not.toHaveLength(0);
    expect(хужеБимодальная, 'сиды, где p95 ставит хуже бимодальную').not.toHaveLength(0);
  });

  it('РАЗМЕР разницы p95 всюду внутри шума: отношение не уходит от 1 и на 5 %', () => {
    for (const { seed, б, у } of свип) {
      // замер: 0.9697…1.0247, худшее отклонение 3.03 %
      expect(Math.abs(у.p95 / б.p95 - 1), `сид ${seed}: ${у.p95} против ${б.p95}`).toBeLessThan(0.05);
    }
  });

  /**
   * 🔴 ЗАМОК ПО ЗАМЕРУ №2: ДОЛЯ РАЗЛИЧАЕТ ВСЕГДА. Ни знак, ни размер здесь не
   * гуляют — на каждом из 8 сидов разрыв не меньше 34 раз. Это существо блока.
   */
  it('а ДОЛЯ ЗА ПОРОГОМ различает на КАЖДОМ сиде — в ДЕСЯТКИ И СОТНИ РАЗ', () => {
    for (const { seed, б, у } of свип) {
      // замер: доля>20 бимод. 2.9268…3.1094 %, близнец 0.0065…0.0853 %
      expect(доля(б, 20), `сид ${seed}`).toBeGreaterThan(0.025);
      expect(доля(у, 20), `сид ${seed}`).toBeLessThan(0.005);
      // кратность: замер 34.3…467.9 на пороге 20 и 215.7…∞ на пороге 25
      expect(доля(б, 20) / доля(у, 20), `сид ${seed} порог 20`).toBeGreaterThan(15);
      expect(доля(б, 25) / доля(у, 25), `сид ${seed} порог 25`).toBeGreaterThan(50);
    }
    // худшая кратность по свипу всё равно ДЕСЯТКИ, а не «чуть больше порога»
    expect(Math.min(...свип.map(({ б, у }) => доля(б, 20) / доля(у, 20)))).toBeGreaterThan(25);
  });

  it('p95 ниже SLO=12 — и всё равно 3.2 % клиентов за порогом, а худший в 9.6 раза дальше', () => {
    expect(бимодальная.p95).toBeLessThan(12);            // «SLO выполнен с запасом 36 %»
    expect(доля(бимодальная, 12)).toBeGreaterThan(0.03); // …при 3.2 % нарушений
    expect(бимодальная.max / 12).toBeGreaterThan(9);     // …и максимуме 9.6 × SLO
    expect(бимодальная.p99 / 12).toBeGreaterThan(2.5);   // p99 сам по себе выше SLO в 2.7 раза
  });

  it('форма хвоста разводит сети НА КАЖДОМ СИДЕ там, где p95 их путает', () => {
    // минимумы отношений по 8 сидам: P99/P50 3.34, асимметрия 3.02, max 3.96, p99 2.69
    for (const { seed, б, у } of свип) {
      expect(б.tailRatio / у.tailRatio, `сид ${seed} P99/P50`).toBeGreaterThan(2.5);
      expect(б.skewness / у.skewness, `сид ${seed} асимметрия`).toBeGreaterThan(2);
      expect(б.max / у.max, `сид ${seed} максимум`).toBeGreaterThan(3);
      expect(б.p99 / у.p99, `сид ${seed} p99`).toBeGreaterThan(2);
    }
  });

  /**
   * ВТОРАЯ ГОРКА — ЧИСЛОМ. Мера: наибольший подъём счёта ПОСЛЕ провала, в долях
   * от всех наблюдений. Одногорбое распределение может лишь шуметь у самого
   * хвоста, бимодальное даёт настоящий второй пик.
   * Замер: бимодальная 0.926 %, близнец 0.005 % — порог 0.2 % стоит МЕЖДУ ними.
   */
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

  /**
   * 🔴 ВТОРОЙ АРТЕФАКТ СИДА, НАЙДЕННЫЙ ТЕМ ЖЕ СВИПОМ. Прежняя редакция замка
   * требовала ПУСТУЮ корзину между горками:
   * `expect(c.slice(4, 8).some((x) => x === 0)).toBe(true)`. Замер по 8 сидам:
   * пустая корзина в этом окне есть только на сидах 4242, 42 и 7 — то есть на
   * 3 из 8. «Ровно ноль наблюдений» — свойство конкретного розыгрыша, а не
   * бимодальности: провал между горками может быть мелким, но не нулевым.
   *
   * Заперта МЕРА подъёма после провала — она устойчива. Диапазоны по 8 сидам:
   * бимодальная 0.9021…1.4530 %, близнец 0.0020…0.0081 %, отношение ≥ 111.
   */
  it('гистограмма ВИДИТ вторую горку на КАЖДОМ сиде — а у близнеца её нет', () => {
    for (const { seed, б, у } of свип) {
      const a = втораяГорка(б.hist.counts);
      const b = втораяГорка(у.hist.counts);
      expect(a, `сид ${seed}: бимодальная обязана дать второй пик`).toBeGreaterThan(0.006);
      expect(b, `сид ${seed}: одногорбая — не обязана и не даёт`).toBeLessThan(0.0003);
      expect(a / b, `сид ${seed}`).toBeGreaterThan(50);
      // после провала счёт снова растёт до сотен — валун, а не хвост шума
      // (замер: максимум корзин 8…12 в диапазоне 622…1453)
      expect(Math.max(...б.hist.counts.slice(8, 12)), `сид ${seed}`).toBeGreaterThan(500);
      // у близнеца пустых корзин в середине нет вовсе
      expect(у.hist.counts.slice(0, 30).every((x) => x > 0), `сид ${seed}`).toBe(true);
    }
  });

  it('CDF показывает ровно ту же правду: 96.8 % против 99.9 % на пороге 20', () => {
    const cdfНа = (d: typeof бимодальная, t: number): number => {
      let i = d.hist.edges.findIndex((e) => e >= t);
      if (i < 0) i = d.hist.edges.length - 1;
      return d.hist.cdf[i]!;
    };
    expect(cdfНа(бимодальная, 20)).toBeLessThan(0.98);
    expect(cdfНа(близнец, 20)).toBeGreaterThan(0.995);
    // и это согласуется с долей за SLO, посчитанной по сырью НЕЗАВИСИМО
    expect(1 - cdfНа(бимодальная, 20)).toBeGreaterThan(доля(бимодальная, 20) * 0.7);
  });
});

/* ═══════════════ 4. Доля за SLO в движке: знаменатель ═══════════════ */

describe('Ф51-Б1 доля за SLO на сети с ПОТЕРЯМИ: метрика по выжившим названа', () => {
  /**
   * Сеть с терпением: часть заявок уходит, не дождавшись, и до стока НЕ доходит.
   * Доля «по дошедшим» их не видит вовсе — и именно поэтому рядом обязан стоять
   * второй знаменатель. Пятый рецидив дефекта «метрика по выжившим» в проекте.
   */
  const сПотерями: NetworkCfg = {
    nodes: [
      {
        id: 'SRC', kind: 'source', interarrival: { kind: 'exponential', mean: 1 / 0.95 }, route: 'A',
        patience: { kind: 'exponential', mean: 3 },
      },
      { id: 'A', kind: 'station', servers: 1, service: { kind: 'exponential', mean: 1 }, out: [{ to: 'SINK', prob: 1 }] },
      { id: 'SINK', kind: 'sink' },
    ],
  };
  const r = simulate(сПотерями, { seed: 1234, warmup: 5000, horizon: 105_000, distribution: { slo: [4] } });
  const s = r.leadDist!.slo[0]!;

  it('оба знаменателя опубликованы и оба — настоящие числа прогона', () => {
    expect(s.completed).toBe(r.leadTimes.length);
    expect(s.arrived).toBe(r.arrivals);
    expect(s.notCompleted).toBe(r.arrivals - r.leadTimes.length);
    expect(r.abandoned!).toBeGreaterThan(1000); // потери реальны, сцена не вырождена
  });

  it('оценка ПО ВЫЖИВШИМ заметно оптимистичнее верхней границы', () => {
    expect(s.overAmongCompleted).toBeGreaterThan(0);
    expect(s.overAmongArrivedWorstCase).toBeGreaterThan(s.overAmongCompleted * 1.5);
  });

  it('доля «по дошедшим» — это ИМЕННО доля по leadTimes (пересчёт независимо)', () => {
    let over = 0;
    for (const lt of r.leadTimes) if (lt > 4) over++;
    expect(s.over).toBe(over);
    expect(s.overAmongCompleted).toBeCloseTo(over / r.leadTimes.length, 12);
  });
});
