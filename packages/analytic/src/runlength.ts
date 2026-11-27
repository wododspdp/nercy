/**
 * Ф51-Б2 — ДЛИНА ПРОГОНА И ВЫХОД НА РЕЖИМ: сейчас это задаётся наугад.
 *
 * ── Дыра ─────────────────────────────────────────────────────────────────────
 *
 * `warmup` и `R` вводит человек. Модель молчит о двух вещах, от которых зависит,
 * имеет ли вообще смысл напечатанное число:
 *
 *  1. ВЫШЛА ЛИ система на режим внутри окна. Пока идёт переходный процесс,
 *     среднее по окну — это среднее по РАЗГОНУ, а не по режиму. Оно смещено
 *     СИСТЕМАТИЧЕСКИ (у стартующей с пустоты очереди — вниз), и никакое число
 *     репликаций это смещение не лечит: репликации давят ШУМ, а не СМЕЩЕНИЕ.
 *  2. ХВАТИЛО ЛИ точности. Полуширина доверительного интервала может быть больше
 *     самого эффекта, который человек собрался обсуждать.
 *
 * Оба ответа тут даются СЛОВАМИ и ЧИСЛОМ, а при недостижимой точности — ОТКАЗОМ.
 *
 * ── Что здесь есть ───────────────────────────────────────────────────────────
 *
 *  · `mser` — MSER-5 (White 1997; White, Cobb & Spratt 2000): точка усечения,
 *    минимизирующая оценку дисперсии среднего. У метода НЕТ подгоняемого порога —
 *    это argmin, поэтому его нельзя «настроить до нужного ответа».
 *  · `welchTruncation` — процедура Уэлча (Welch 1983): ансамблевое среднее по
 *    репликациям → скользящее окно → правило ПЕРЕСЕЧЕНИЙ уровня (Fishman 1973).
 *    Второй, структурно ДРУГОЙ маршрут к тому же числу — они обязаны сходиться.
 *  · `batchMeans` — батч-средние для ОДНОГО длинного прогона: честный интервал
 *    там, где наблюдения автокоррелированы и наивная формула s/√n врёт.
 *  · `sequentialMean` — последовательная остановка: гнать репликации, пока
 *    полуширина не станет меньше заданной точности, и ЧЕСТНО ОТКАЗАТЬ, если за
 *    `maxR` не получилось.
 *
 * ── Чем эти замки НЕ являются ────────────────────────────────────────────────
 *
 * Ни одна функция здесь не сравнивается с числом, посчитанным ИЗ НЕЁ ЖЕ. Внешние
 * якоря, на которых стоят тесты (`runlength.test.ts`, `run-length.test.ts`):
 *
 *  · ряд, СКОНСТРУИРОВАННЫЙ с известной точкой выхода на режим
 *    (x_t = μ∞ + Δ·e^(−t/τ) + шум): правильный ответ известен ДО запуска метода;
 *  · закрытая форма M/M/1 (`queues.mm1`): оценка ПОСЛЕ усечения обязана сойтись к
 *    аналитическому стационару, а ДО — быть смещена СИСТЕМАТИЧЕСКИ и в ту сторону,
 *    которую предсказывает физика (старт с пустоты → занижение);
 *  · время релаксации M/M/1 τ = 1/(√μ − √λ)² (Morse 1955; Abate & Whitt 1988) —
 *    опубликованная формула, в этом файле НИГДЕ не используется, поэтому годится
 *    как независимая шкала «сколько вообще должен длиться разгон»;
 *  · точная дисперсия среднего AR(1) (замкнутая сумма) — против неё меряется
 *    ПОКРЫТИЕ интервала батч-средних и НЕПОКРЫТИЕ наивного.
 *
 * ── Знаменатель назван вслух ─────────────────────────────────────────────────
 *
 * Диагностика выхода на режим считается по ВРЕМЕННО́МУ СРЕДНЕМУ наблюдаемой
 * (длина очереди, число в системе), а НЕ по завершённым заявкам. Это принципиально:
 * метрика «по дождавшимся» геймится — конфигурация, которая теряет заявки, по ней
 * выглядит быстрее. Временно́е среднее считает и тех, кто ещё стоит.
 */
import { mean as meanOf, sampleSd, tCritical95, type Interval } from './stats.js';
import { lag1Autocorrelation } from './inference.js';
import { simReplications } from './markov.js';

/* ═══════════════════════ 0. общий словарь вердиктов ═══════════════════════ */

/**
 * Вердикт о выходе на режим. Строка машинная, `text` — человеческая.
 *
 * `'not-reached'` — это НЕ «warmup побольше»: это «в наблюдённом окне плато нет
 * вовсе», и увеличивать надо ГОРИЗОНТ, а не долю отрезанного.
 */
export type SteadyVerdict =
  /** переходного процесса не обнаружено: резать нечего */
  | 'steady-from-start'
  /** разгон найден и кончился внутри окна */
  | 'warmup-found'
  /** плато в окне нет — окно короче переходного процесса */
  | 'not-reached'
  /** наблюдений слишком мало, чтобы метод что-то значил */
  | 'too-short';

/* ═══════════════════════ 1. MSER-5 ═══════════════════════ */

/** Размер батча MSER-5. Пять — из оригинальной работы (White, Cobb & Spratt 2000). */
export const MSER_BATCH = 5;

/**
 * Минимум БАТЧЕЙ, ниже которого MSER не запускается.
 *
 * Порог назван числом и откалиброван замером (`runlength.test.ts`, сцена
 * «короткий ряд»): на 8 батчах чистого белого шума argmin уезжает в случайное
 * место в 40+ % прогонов из 200 сидов — то есть метод отвечает шумом. На 10 и
 * выше доля «нашёл разгон там, где его нет» падает до единиц процентов.
 */
export const MSER_MIN_BATCHES = 10;

/**
 * Максимальная доля ряда, которую MSER имеет право отрезать.
 *
 * Половина — стандартное ограничение поиска. Без него у метода есть вырожденный
 * минимум: при d = m−1 остаётся ОДИН батч, сумма квадратов равна нулю, и argmin
 * всегда садится в конец ряда, отрезая всё.
 */
export const MSER_MAX_DISCARD = 0.5;

export interface MserResult {
  /** размер батча (5 = MSER-5) */
  batchSize: number;
  /** сколько батчей получилось из ряда (хвост неполного батча отброшен) */
  batches: number;
  /** сколько НАБЛЮДЕНИЙ отрезать с начала */
  truncateAt: number;
  /** сколько батчей отрезать с начала */
  truncatedBatches: number;
  /** значение статистики MSER в минимуме */
  statistic: number;
  /** статистика при d=0 — «а стоило ли вообще резать» */
  statisticAtZero: number;
  /** среднее ПОСЛЕ усечения (это и есть оценка режима) */
  meanAfter: number;
  /** среднее ОТРЕЗАННОЙ части; NaN если не отрезано ничего */
  meanBefore: number;
  /** доля ряда, ушедшая в разгон */
  discardedFraction: number;
  /**
   * argmin упёрся в потолок `MSER_MAX_DISCARD` — плато в окне нет.
   * Это НЕ «отрежь половину и считай»: это «окно короче переходного процесса».
   */
  atCap: boolean;
  verdict: SteadyVerdict;
  text: string;
}

/**
 * MSER-d: точка усечения, минимизирующая оценку дисперсии среднего.
 *
 * По батч-средним Z_1..Z_m для каждого числа отброшенных батчей d считается
 *
 *     MSER(d) = 1/(m−d)² · Σ_{i=d+1..m} (Z_i − Z̄(d))²,
 *
 * что с точностью до множителя (m−d−1)/(m−d) есть оценка Var(Z̄) — то есть
 * КВАДРАТ полуширины интервала с точностью до константы. Минимум — компромисс
 * «смещение против дисперсии»: режешь мало — тянешь разгон, режешь много —
 * остаётся мало данных.
 *
 * У метода нет ни одного подгоняемого порога, и это его главное достоинство
 * здесь: подкрутить его «до нужного вывода» нечем.
 */
export function mser(xs: readonly number[], opts: { batchSize?: number } = {}): MserResult {
  const b = Math.max(1, Math.floor(opts.batchSize ?? MSER_BATCH));
  const n = xs.length;
  const m = Math.floor(n / b);
  const empty = (verdict: SteadyVerdict, text: string): MserResult => ({
    batchSize: b,
    batches: m,
    truncateAt: 0,
    truncatedBatches: 0,
    statistic: NaN,
    statisticAtZero: NaN,
    meanAfter: n > 0 ? meanOf(xs) : NaN,
    meanBefore: NaN,
    discardedFraction: 0,
    atCap: false,
    verdict,
    text,
  });
  if (m < MSER_MIN_BATCHES) {
    return empty(
      'too-short',
      `MSER-${b}: из ${n} наблюдений вышло ${m} батчей при минимуме ${MSER_MIN_BATCHES} — ` +
        'на таком ряду метод отвечает шумом, а не диагнозом. Нужен более длинный горизонт ' +
        'или более мелкий бакет телеметрии.',
    );
  }

  // батч-средние
  const Z: number[] = [];
  for (let i = 0; i < m; i++) {
    let s = 0;
    for (let j = 0; j < b; j++) s += xs[i * b + j]!;
    Z.push(s / b);
  }

  // суффиксные суммы: сумма и сумма квадратов хвоста Z[d..m-1]
  const suf = new Float64Array(m + 1);
  const suf2 = new Float64Array(m + 1);
  for (let d = m - 1; d >= 0; d--) {
    suf[d] = suf[d + 1]! + Z[d]!;
    suf2[d] = suf2[d + 1]! + Z[d]! * Z[d]!;
  }

  const dMax = Math.floor(m * MSER_MAX_DISCARD);
  const statAt = (d: number): number => {
    const k = m - d;
    if (k < 2) return Number.POSITIVE_INFINITY;
    const s = suf[d]!;
    const ss = suf2[d]! - (s * s) / k; // Σ(Z−Z̄)²
    return Math.max(0, ss) / (k * k);
  };

  let dStar = 0;
  let best = statAt(0);
  for (let d = 1; d <= dMax; d++) {
    const v = statAt(d);
    // строгое «<» — при равенстве побеждает МЕНЬШЕЕ усечение (меньше выбрасываем)
    if (v < best) {
      best = v;
      dStar = d;
    }
  }

  const truncateAt = dStar * b;
  const after = xs.slice(truncateAt, m * b);
  const before = xs.slice(0, truncateAt);
  const atCap = dStar === dMax && dMax > 0;
  const meanAfter = meanOf(after);
  const meanBefore = before.length > 0 ? meanOf(before) : NaN;
  const discardedFraction = n > 0 ? truncateAt / n : 0;

  let verdict: SteadyVerdict;
  let text: string;
  if (atCap) {
    verdict = 'not-reached';
    text =
      `MSER-${b}: минимум упёрся в потолок усечения (${Math.round(MSER_MAX_DISCARD * 100)} % ряда). ` +
      'Значит плато в окне НЕТ: система не вышла на режим за наблюдённое время. ' +
      'Резать сильнее бессмысленно — увеличивать надо ГОРИЗОНТ, а не прогрев.';
  } else if (dStar === 0) {
    verdict = 'steady-from-start';
    text =
      `MSER-${b}: усечение не улучшает оценку (оптимум d=0). Переходного процесса в ряду не видно — ` +
      'прогрев можно не тратить.';
  } else {
    verdict = 'warmup-found';
    const dir = meanAfter > meanBefore ? 'ниже' : 'выше';
    text =
      `MSER-${b}: разгон занимает первые ${truncateAt} наблюдений (${(discardedFraction * 100).toFixed(1)} % ряда, ` +
      `${dStar} батчей из ${m}). На отрезанном куске среднее ${meanBefore.toFixed(3)} — ` +
      `${dir} режимного ${meanAfter.toFixed(3)}; это СМЕЩЕНИЕ, репликациями оно не лечится.`;
  }

  return {
    batchSize: b,
    batches: m,
    truncateAt,
    truncatedBatches: dStar,
    statistic: best,
    statisticAtZero: statAt(0),
    meanAfter,
    meanBefore,
    discardedFraction,
    atCap,
    verdict,
    text,
  };
}

/* ═══════════════════════ 2. процедура Уэлча ═══════════════════════ */

/**
 * Ансамблевое среднее по репликациям: ȳ_i = (1/R)·Σ_r Y_{r,i}.
 *
 * Ряды РАЗНОЙ длины обрезаются по самому короткому — иначе хвост считался бы по
 * меньшему числу репликаций, чем начало, и «сходимость» в конце оказалась бы
 * артефактом падающего знаменателя.
 */
export function welchAverage(reps: readonly (readonly number[])[]): number[] {
  const R = reps.length;
  if (R === 0) return [];
  let m = Infinity;
  for (const r of reps) m = Math.min(m, r.length);
  if (!Number.isFinite(m) || m <= 0) return [];
  const out: number[] = [];
  for (let i = 0; i < m; i++) {
    let s = 0;
    for (const r of reps) s += r[i]!;
    out.push(s / R);
  }
  return out;
}

/**
 * Скользящее среднее Уэлча с окном w: симметричное окно 2w+1, у левого края окно
 * СЖИМАЕТСЯ (2i+1), а последние w точек НЕ определены и не возвращаются —
 * ровно как в оригинале. Возврат «сглаженного хвоста» из усечённого окна дал бы
 * ложный завал кривой у правого края и сдвинул бы точку пересечения.
 */
export function movingAverage(xs: readonly number[], w: number): number[] {
  const n = xs.length;
  const win = Math.max(0, Math.floor(w));
  if (n === 0) return [];
  if (win === 0) return [...xs];
  const out: number[] = [];
  const last = n - win; // индексы 0..last-1
  for (let i = 0; i < last; i++) {
    const half = Math.min(win, i);
    let s = 0;
    for (let k = -half; k <= half; k++) s += xs[i + k]!;
    out.push(s / (2 * half + 1));
  }
  return out;
}

/**
 * Минимум пересечений уровня, при котором кривую можно назвать ПЛАТО.
 *
 * Одно пересечение — это просто «доехали»; монотонный разгон, оборванный
 * горизонтом, тоже даёт одно. Плато отличается тем, что кривая уровень
 * ПЕРЕСЕКАЕТ ТУДА-СЮДА. Порог откалиброван замером (`runlength.test.ts`):
 * на чистой линейной рампе без плато среднее число пересечений 1.0, на белом
 * шуме — десятки.
 */
export const WELCH_MIN_CROSSINGS = 2;

/**
 * Полуширина ШУМОВОЙ ПОЛОСЫ вокруг режимного уровня, в SD самого плато.
 *
 * 🔴 Почему НЕ «первое пересечение уровня» (правило Фишмана в лоб). Так было
 * сделано сначала, и замер на движке это убил: на тандеме из 4 станций при
 * ρ=0.5, где переходного процесса практически нет (замер E[L(t)] на R=200:
 * первый же бакет в пределах −2 % от джексоновского L), правило первого
 * пересечения выдавало «разгон 100…2950» на пяти сидах из пяти. Причина
 * механическая: сглаженная кривая стартует случайно выше или ниже уровня, и до
 * первого пересечения проходит одна ЭКСКУРСИЯ, длина которой равна не разгону,
 * а окну сглаживания. То есть метод меряет собственное окно и называет это
 * прогревом.
 *
 * Правило ВХОДА В ПОЛОСУ такой ошибки не имеет: на плато нулевая точка уже внутри
 * ±2 SD с вероятностью ~95 %, и ответ честно равен нулю. А при настоящем разгоне
 * ответ получает правильный операционный смысл: «момент, с которого разгон
 * НЕОТЛИЧИМ ОТ ШУМА» — то есть ровно то, после чего резать дальше бессмысленно.
 *
 * Два SD, а не одно: при ±1 SD доля ложных «нашёл разгон» на чистом плато ~32 %
 * по построению нормального распределения. Замер обоих порогов —
 * `runlength.test.ts`, сцена «калибровка полосы».
 */
export const WELCH_BAND_SD = 2;

export interface WelchTruncationResult {
  /** полуокно сглаживания */
  window: number;
  /** длина исходного ансамблевого ряда */
  points: number;
  /** сглаженная кривая (длина points − window) */
  smoothed: number[];
  /** режимный уровень: среднее ВТОРОЙ половины сглаженной кривой */
  level: number;
  /** SD плато (вторая половина сглаженной) — из неё строится шумовая полоса */
  plateauSd: number;
  /** полуширина шумовой полосы: `WELCH_BAND_SD`·plateauSd */
  band: number;
  /** сколько раз сглаженная кривая пересекла уровень (признак ПЛАТО, а не склона) */
  crossings: number;
  /** сколько НАБЛЮДЕНИЙ отрезать: первый ВХОД кривой в шумовую полосу */
  truncateAt: number;
  /** среднее ансамблевого ряда после усечения */
  meanAfter: number;
  verdict: SteadyVerdict;
  text: string;
}

/**
 * Процедура Уэлча: ансамблевое среднее по репликациям → скользящее окно →
 * первый ВХОД сглаженной кривой в шумовую полосу вокруг режимного уровня.
 *
 * ⚠ Классический Уэлч — процедура ГРАФИЧЕСКАЯ: человек смотрит на кривую и тычет
 * пальцем в место, где она «легла». Автоматизируем это как «кривая вошла в
 * ±`WELCH_BAND_SD` SD от своего режимного уровня» — см. подробный разбор
 * в комментарии к `WELCH_BAND_SD`, там же сказано, почему НЕ первое пересечение.
 *
 * Это структурно ДРУГОЙ алгоритм, чем MSER (тот минимизирует оценку дисперсии
 * среднего и вообще не знает про уровень) — потому два ответа и годятся друг
 * другу в перекрёстную проверку.
 *
 * Уровень и SD берутся по ВТОРОЙ половине сглаженной кривой. Если система на
 * режим не вышла, вторая половина — тоже склон, уровень занижен, вход в полосу
 * нашёлся бы рано и вердикт был бы ложно-оптимистичным. Поэтому вторая, отдельная
 * проверка: плато обязано ПЕРЕСЕКАТЬ свой уровень туда-сюда не меньше
 * `WELCH_MIN_CROSSINGS` раз.
 */
export function welchTruncation(
  reps: readonly (readonly number[])[],
  opts: { window?: number } = {},
): WelchTruncationResult {
  const avg = welchAverage(reps);
  const n = avg.length;
  // дефолт окна: 1/20 ряда. Уэлч советует w ≤ m/4; берём заметно меньше, потому
  // что ансамбль уже сгладил шум в √R раз, а лишнее сглаживание размывает ровно
  // ту границу, которую ищем
  const w = Math.max(1, Math.floor(opts.window ?? Math.max(1, Math.floor(n / 20))));
  const empty = (verdict: SteadyVerdict, text: string): WelchTruncationResult => ({
    window: w,
    points: n,
    smoothed: [],
    level: NaN,
    plateauSd: NaN,
    band: NaN,
    crossings: 0,
    truncateAt: 0,
    meanAfter: n > 0 ? meanOf(avg) : NaN,
    verdict,
    text,
  });
  if (n < 4 * w + 4) {
    return empty(
      'too-short',
      `Уэлч: ряд из ${n} точек при полуокне ${w} — сглаживать нечего (нужно ≥ ${4 * w + 4}). ` +
        'Увеличь горизонт или уменьши бакет.',
    );
  }

  const smoothed = movingAverage(avg, w);
  const half = Math.floor(smoothed.length / 2);
  const plateau = smoothed.slice(half);
  const level = meanOf(plateau);
  const plateauSd = sampleSd(plateau);
  // вырожденный случай (детерминированный ряд): полоса нулевая, но сравнение с
  // нулём по числам с плавающей точкой ложно-отрицательно — берём машинный эпсилон
  const band = Math.max(WELCH_BAND_SD * (Number.isFinite(plateauSd) ? plateauSd : 0), 1e-12);

  // пересечения уровня — отдельная проверка «это плато, а не склон»
  let crossings = 0;
  let prev = Math.sign(smoothed[0]! - level);
  for (let i = 1; i < smoothed.length; i++) {
    const s = Math.sign(smoothed[i]! - level);
    if (s !== 0 && prev !== 0 && s !== prev) crossings++;
    if (s !== 0) prev = s;
  }

  const head = { window: w, points: n, smoothed, level, plateauSd, band, crossings };

  if (crossings < WELCH_MIN_CROSSINGS) {
    return {
      ...head,
      truncateAt: 0,
      meanAfter: meanOf(avg),
      verdict: 'not-reached',
      text:
        `Уэлч: сглаженная кривая пересекла свой уровень ${crossings} раз при минимуме ` +
        `${WELCH_MIN_CROSSINGS}. Это не плато, а склон: система не вышла на режим за окно. ` +
        'Увеличивать надо ГОРИЗОНТ.',
    };
  }

  // первый ВХОД в шумовую полосу вокруг уровня
  let enter = -1;
  for (let i = 0; i < smoothed.length; i++) {
    if (Math.abs(smoothed[i]! - level) <= band) {
      enter = i;
      break;
    }
  }
  if (enter < 0) {
    return {
      ...head,
      truncateAt: 0,
      meanAfter: meanOf(avg),
      verdict: 'not-reached',
      text:
        `Уэлч: кривая ни разу не вошла в полосу ±${band.toFixed(3)} вокруг уровня ` +
        `${level.toFixed(3)} — режима в окне нет. Увеличивать надо ГОРИЗОНТ.`,
    };
  }

  const truncateAt = enter;
  const meanAfter = meanOf(avg.slice(truncateAt));
  if (truncateAt === 0) {
    return {
      ...head,
      truncateAt: 0,
      meanAfter,
      verdict: 'steady-from-start',
      text:
        `Уэлч: кривая с первой же точки внутри шумовой полосы ±${band.toFixed(3)} вокруг уровня ` +
        `${level.toFixed(3)} (${crossings} пересечений) — разгона не видно.`,
    };
  }
  return {
    ...head,
    truncateAt,
    meanAfter,
    verdict: 'warmup-found',
    text:
      `Уэлч: ансамблевая кривая (R=${reps.length}, полуокно ${w}) входит в шумовую полосу ` +
      `±${band.toFixed(3)} вокруг уровня ${level.toFixed(3)} на ${truncateAt}-й точке из ${n}. ` +
      `До этого разгон ОТЛИЧИМ от шума, после — нет; дальше ${crossings} пересечений уровня, это плато.`,
  };
}

/* ═══════════════════════ 3. батч-средние (ОДИН длинный прогон) ═══════════════════════ */

/** Число батчей по умолчанию: 20–30 — рекомендация Law & Kelton, берём 20. */
export const BATCH_MEANS_DEFAULT_K = 20;

/** Минимум наблюдений в батче: короче — батч-средние заведомо скоррелированы. */
export const BATCH_MEANS_MIN_SIZE = 10;

/**
 * Батч обязан покрывать не меньше стольких ВРЕМЁН КОРРЕЛЯЦИИ сырого ряда.
 *
 * Зачем вторая проверка, когда есть r₁ по батч-средним: у той проверки мало
 * МОЩНОСТИ. Порог белого шума 2/√k при k=20 равен 0.45, а сама оценка r₁ по
 * двадцати числам — шум. Проверка по СЫРОМУ ряду стоит на n наблюдениях, а не на
 * k, поэтому она детерминированнее. Время корреляции оценивается приближением
 * AR(1): t_corr = (1+r₁)/(1−r₁).
 *
 * Множитель 10 откалиброван ЗАМЕРОМ ПОКРЫТИЯ, а не выбран на вкус
 * (`runlength.test.ts`, сцена «КАЛИБРОВКА порога», 300 сидов на сцену):
 *
 *   батч 11.2·t_corr → покрытие 94.7 % (номинал 95) → гард молчит  (10 % сидов)
 *   батч  0.9·t_corr → покрытие 84.7 %              → гард кричит (100 % сидов)
 *
 * На ломающей сцене одна лишь проверка по r₁ батч-средних краснела бы в 22 %
 * сидов против 100 % — ради этой разницы вторая проверка и добавлена.
 */
export const BATCH_CORR_TIME_FACTOR = 10;

export interface BatchMeansResult {
  /** число батчей */
  batches: number;
  /** наблюдений в батче */
  batchSize: number;
  /** наблюдений использовано (хвост неполного батча отброшен) */
  used: number;
  mean: number;
  /** SE среднего ПО БАТЧАМ: s_batch/√k */
  se: number;
  /** t_{0.975,k−1}·SE */
  halfWidth: number;
  ci: Interval;
  /** lag-1 автокорреляция БАТЧ-СРЕДНИХ (не сырых наблюдений) */
  lag1: number;
  /** lag-1 автокорреляция СЫРЫХ наблюдений — из неё оценивается время корреляции */
  lag1Raw: number;
  /** оценка времени корреляции сырого ряда в наблюдениях: (1+r₁)/(1−r₁) */
  corrTime: number;
  /** batchSize / corrTime — во сколько раз батч длиннее памяти процесса */
  batchesPerCorrTime: number;
  /** ОБЕ проверки пройдены: |r₁| ≤ 2/√k И батч ≥ `BATCH_CORR_TIME_FACTOR`·t_corr */
  independent: boolean;
  /** полуширина по НАИВНОЙ формуле s_raw/√n (та, что врёт на автокоррелированном ряду) */
  naiveHalfWidth: number;
  /** во сколько раз честная полуширина шире наивной */
  inflation: number;
  /** непустая строка = интервалу верить нельзя, и вот почему */
  warning?: string;
  text: string;
}

/**
 * Батч-средние: честный интервал для СРЕДНЕГО ОДНОГО длинного прогона.
 *
 * Зачем вообще: репликаций может не быть (один длинный прогон дешевле R коротких —
 * разгон оплачивается один раз). Но соседние наблюдения внутри прогона
 * АВТОКОРРЕЛИРОВАНЫ, и наивная формула s/√n даёт интервал у́же реального —
 * замер `inference.checkAutocorrelation`: при r₁=0.6 «95 %-интервал» накрывает
 * истину в 68 % случаев. Батч-средние лечат это тем, что усредняют внутри
 * длинного батча: корреляция МЕЖДУ батчами падает, и по ним уже можно считать
 * обычный t-интервал.
 *
 * Мы НЕ правим интервал молча: `inflation` печатает, ВО СКОЛЬКО РАЗ наивная
 * формула соврала бы, а `independent`/`warning` говорят, можно ли верить и этому.
 */
export function batchMeans(
  xs: readonly number[],
  opts: { batches?: number } = {},
): BatchMeansResult {
  const n = xs.length;
  const kWant = Math.max(2, Math.floor(opts.batches ?? BATCH_MEANS_DEFAULT_K));
  const size = Math.floor(n / kWant);
  const bad = (text: string): BatchMeansResult => ({
    batches: 0,
    batchSize: size,
    used: 0,
    mean: n > 0 ? meanOf(xs) : NaN,
    se: NaN,
    halfWidth: NaN,
    ci: { lo: NaN, hi: NaN },
    lag1: NaN,
    lag1Raw: NaN,
    corrTime: NaN,
    batchesPerCorrTime: NaN,
    independent: false,
    naiveHalfWidth: NaN,
    inflation: NaN,
    warning: text,
    text,
  });
  if (size < BATCH_MEANS_MIN_SIZE) {
    return bad(
      `Батч-средние: ${n} наблюдений на ${kWant} батчей — по ${size} штук при минимуме ` +
        `${BATCH_MEANS_MIN_SIZE}. Такие батчи заведомо скоррелированы, интервал по ним был бы ` +
        'таким же враньём, как наивный. Нужен более длинный прогон.',
    );
  }

  const k = kWant;
  const used = k * size;
  const Z: number[] = [];
  for (let i = 0; i < k; i++) {
    let s = 0;
    for (let j = 0; j < size; j++) s += xs[i * size + j]!;
    Z.push(s / size);
  }

  const m = meanOf(Z);
  const sdB = sampleSd(Z);
  const se = sdB / Math.sqrt(k);
  const t = tCritical95(k - 1);
  const halfWidth = t * se;
  const raw = xs.slice(0, used);
  const naiveHalfWidth = tCritical95(used - 1) * (sampleSd(raw) / Math.sqrt(used));
  const inflation = naiveHalfWidth > 0 ? halfWidth / naiveHalfWidth : NaN;
  const r1 = lag1Autocorrelation(Z);
  const thr = 2 / Math.sqrt(k);
  const batchOk = Math.abs(r1) <= thr;

  // вторая, МОЩНАЯ проверка — по сырому ряду (см. BATCH_CORR_TIME_FACTOR)
  const r1Raw = lag1Autocorrelation(raw);
  const rClamped = Math.min(Math.max(r1Raw, 0), 0.999);
  const corrTime = (1 + rClamped) / (1 - rClamped);
  const batchesPerCorrTime = corrTime > 0 ? size / corrTime : Infinity;
  const lengthOk = batchesPerCorrTime >= BATCH_CORR_TIME_FACTOR;
  const independent = batchOk && lengthOk;

  /*
   * ⚠ СТОРОНА ошибки зависит от ЗНАКА, и говорить «занижен» всегда — значит врать
   * в половине случаев (находка мутационного прогона A7). Положительная связь
   * батчей ЗАНИЖАЕТ интервал (он у́же настоящего, «95 %» на нём не 95 %),
   * отрицательная — ЗАВЫШАЕТ. Второе тоже не безобидно: слишком широкий интервал
   * прячет реальную разницу и превращает вывод в «различить нельзя» там, где
   * различить можно.
   */
  const parts: string[] = [];
  if (!lengthOk) {
    parts.push(
      `батч ${size} наблюдений против времени корреляции ${corrTime.toFixed(1)} (r₁ сырого ряда ` +
        `${r1Raw.toFixed(2)}) — это лишь ${batchesPerCorrTime.toFixed(1)}× при норме ` +
        `${BATCH_CORR_TIME_FACTOR}×. Интервал ЗАНИЖЕН: он у́же настоящего. Нужен прогон длиннее ` +
        `примерно в ${Math.max(2, Math.ceil(BATCH_CORR_TIME_FACTOR / Math.max(batchesPerCorrTime, 0.01)))} раз ` +
        `(батч должен стать ≥ ${Math.ceil(BATCH_CORR_TIME_FACTOR * corrTime)} наблюдений)`,
    );
  }
  if (!batchOk) {
    parts.push(
      r1 > 0
        ? `r₁ самих батч-средних ${r1.toFixed(2)} при пороге ${thr.toFixed(2)} — соседние батчи тянут ` +
          'в одну сторону, интервал ЗАНИЖЕН'
        : `r₁ самих батч-средних ${r1.toFixed(2)} при пороге −${thr.toFixed(2)} — батчи ЧЕРЕДУЮТСЯ: ` +
          `в ряду ЦИКЛ с периодом около двух батчей (${2 * size} наблюдений), и его размах ушёл в ` +
          'разброс. Интервал ЗАВЫШЕН — это не «ошибка в безопасную сторону»: слишком широкий ' +
          'интервал прячет реальную разницу. Цикл надо не усреднять, а моделировать явно ' +
          '(нестационарный источник), либо брать батч кратным периоду',
    );
  }
  const warning = independent ? undefined : `батчи не независимы — ${parts.join('; ')}.`;

  const text =
    `Батч-средние: ${k} батчей по ${size} наблюдений. Среднее ${m.toFixed(3)}, ` +
    `полуширина 95 % ±${halfWidth.toFixed(3)}. Наивная формула s/√n дала бы ±${naiveHalfWidth.toFixed(3)} — ` +
    `${Number.isFinite(inflation) ? `в ${inflation.toFixed(1)} раза у́же` : 'несопоставимо'}, ` +
    'и именно на эту величину она бы соврала.' +
    (warning !== undefined ? ` ⚠ ${warning}` : '');

  return {
    batches: k,
    batchSize: size,
    used,
    mean: m,
    se,
    halfWidth,
    ci: { lo: m - halfWidth, hi: m + halfWidth },
    lag1: r1,
    lag1Raw: r1Raw,
    corrTime,
    batchesPerCorrTime,
    independent,
    naiveHalfWidth,
    inflation,
    ...(warning !== undefined ? { warning } : {}),
    text,
  };
}

/* ═══════════════════════ 4. последовательная остановка ═══════════════════════ */

/** Минимум репликаций до первой проверки: на 2–4 точках оценка s сама шум. */
export const SEQ_MIN_R = 5;

/** Потолок репликаций по умолчанию. Достигли — ОТКАЗ, а не тихое среднее. */
export const SEQ_MAX_R = 200;

export interface SequentialTarget {
  kind: 'abs' | 'rel';
  value: number;
}

export interface SequentialStep {
  R: number;
  mean: number;
  halfWidth: number;
}

export interface SequentialResult {
  /** ГЛАВНОЕ ПОЛЕ: точность достигнута. false — числу верить нельзя */
  achieved: boolean;
  /** сколько репликаций реально прогнали */
  R: number;
  mean: number;
  sd: number;
  /** t_{0.975,R−1}·s/√R на момент остановки */
  halfWidth: number;
  /** halfWidth / |mean|; NaN при mean=0 */
  relative: number;
  ci: Interval;
  target: SequentialTarget;
  /** сколько репликаций понадобилось бы по формуле ⌈(z·σ/E)²⌉ при достигнутой σ */
  projectedR: number | null;
  values: number[];
  /** траектория «R → полуширина»: видно, ПАДАЕТ ли она вообще */
  history: SequentialStep[];
  /** непустая строка = точность НЕ достигнута, и вот с какими числами */
  refusal?: string;
  text: string;
}

/**
 * Последовательная остановка по достигнутой полуширине.
 *
 * Гонит репликации по одной (`next(r)` возвращает значение метрики репликации r)
 * и после каждой, начиная с `minR`, считает полуширину t-интервала. Останавливается,
 * как только полуширина стала не больше цели.
 *
 * ── Честный отказ ────────────────────────────────────────────────────────────
 *
 * Если за `maxR` цель не достигнута, функция НЕ возвращает «просто среднее»:
 * `achieved: false`, `refusal` с числами и `projectedR` — сколько репликаций
 * понадобилось бы. Молчаливое среднее в этом месте — самый дорогой из возможных
 * ответов: человек примет решение по числу, точность которого никто не проверял.
 *
 * ── Чего мы НЕ утверждаем ────────────────────────────────────────────────────
 *
 * ⚠ У последовательной процедуры фактическое покрытие интервала НИЖЕ номинального:
 * остановка происходит в момент, когда выборочная σ случайно оказалась мала.
 * Это известное свойство (Law & Kelton, гл. 9), а не дефект реализации; замер
 * покрытия на 400 повторах есть в `runlength.test.ts`. Поэтому цель по точности —
 * это про ШИРИНУ интервала, а не гарантия 95 % покрытия.
 *
 * ⚠ И это интервал вокруг СРЕДНЕГО ПО РЕПЛИКАЦИЯМ. Если каждая репликация сама
 * смещена невыпиленным разгоном, сходящийся интервал сойдётся к СМЕЩЁННОМУ числу
 * и будет уверенно врать. Точность и правильность — разные вещи; сначала MSER/Уэлч,
 * потом это.
 */
export function sequentialMean(
  next: (r: number) => number,
  cfg: {
    targetHalfWidth?: number;
    targetRelative?: number;
    minR?: number;
    maxR?: number;
  },
): SequentialResult {
  const minR = Math.max(2, Math.floor(cfg.minR ?? SEQ_MIN_R));
  const maxR = Math.max(minR, Math.floor(cfg.maxR ?? SEQ_MAX_R));
  const absTarget = cfg.targetHalfWidth;
  const relTarget = cfg.targetRelative;
  if ((absTarget === undefined) === (relTarget === undefined)) {
    throw new Error('sequentialMean: задай РОВНО одну цель — targetHalfWidth или targetRelative');
  }
  const target: SequentialTarget =
    absTarget !== undefined ? { kind: 'abs', value: absTarget } : { kind: 'rel', value: relTarget! };
  if (!(target.value > 0) || !Number.isFinite(target.value)) {
    throw new Error(`sequentialMean: цель точности должна быть конечным числом > 0, получено ${target.value}`);
  }

  const values: number[] = [];
  const history: SequentialStep[] = [];
  let achieved = false;
  let m = NaN;
  let sd = NaN;
  let half = NaN;

  for (let r = 0; r < maxR; r++) {
    values.push(next(r));
    const nR = values.length;
    if (nR < minR) continue;
    m = meanOf(values);
    sd = sampleSd(values);
    half = tCritical95(nR - 1) * (sd / Math.sqrt(nR));
    history.push({ R: nR, mean: m, halfWidth: half });
    const goal = target.kind === 'abs' ? target.value : Math.abs(m) * target.value;
    // цель «относительная» при среднем ≈0 недостижима по построению — не крутим цикл впустую
    if (target.kind === 'rel' && !(Math.abs(m) > 0)) break;
    if (Number.isFinite(half) && half <= goal) {
      achieved = true;
      break;
    }
  }

  const R = values.length;
  if (R > 0 && history.length === 0) {
    // не дошли даже до minR (maxR < minR быть не может, но R мог быть 0)
    m = meanOf(values);
    sd = R >= 2 ? sampleSd(values) : NaN;
    half = R >= 2 ? tCritical95(R - 1) * (sd / Math.sqrt(R)) : NaN;
  }
  const relative = Math.abs(m) > 0 ? half / Math.abs(m) : NaN;
  const goalAbs = target.kind === 'abs' ? target.value : Math.abs(m) * target.value;
  const projectedR =
    Number.isFinite(sd) && sd > 0 && Number.isFinite(goalAbs) && goalAbs > 0
      ? simReplications(1.959964, sd, goalAbs)
      : null;

  const ci: Interval = { lo: m - half, hi: m + half };
  const goalText =
    target.kind === 'abs'
      ? `±${target.value}`
      : `±${(target.value * 100).toFixed(1)} % от среднего (сейчас это ±${goalAbs.toFixed(3)})`;

  if (achieved) {
    return {
      achieved: true,
      R,
      mean: m,
      sd,
      halfWidth: half,
      relative,
      ci,
      target,
      projectedR,
      values,
      history,
      text:
        `Точность достигнута на R=${R} (потолок ${maxR}): среднее ${m.toFixed(3)}, ` +
        `полуширина ±${half.toFixed(3)} при цели ${goalText}. ` +
        'Дальнейшие репликации сузят интервал как 1/√R — то есть вчетверо больше прогонов ради вдвое у́же.',
    };
  }

  const refusal =
    target.kind === 'rel' && !(Math.abs(m) > 0)
      ? `ТОЧНОСТЬ НЕ ДОСТИГНУТА: относительная цель бессмысленна при среднем ${m.toFixed(3)} ≈ 0 — ` +
        'задай абсолютную полуширину.'
      : `ТОЧНОСТЬ НЕ ДОСТИГНУТА за R=${R}: полуширина ±${half.toFixed(3)} при цели ${goalText}` +
        (projectedR !== null
          ? `. По формуле ⌈(z·σ/E)²⌉ при σ=${sd.toFixed(3)} нужно ≈${projectedR} репликаций — ` +
            `это в ${(projectedR / Math.max(1, R)).toFixed(1)} раза больше потолка.`
          : '.') +
        ' Среднее показано, но решение по нему принимать нельзя: интервал шире заявленной точности.';

  return {
    achieved: false,
    R,
    mean: m,
    sd,
    halfWidth: half,
    relative,
    ci,
    target,
    projectedR,
    values,
    history,
    refusal,
    text: refusal,
  };
}

/* ═══════════════════════ 5. совет по прогреву ═══════════════════════ */

export interface WarmupAdvice {
  /** рекомендованный прогрев в тех же единицах, что и `configured` */
  recommended: number;
  /** что стоит у человека сейчас */
  configured: number;
  /** recommended / configured; Infinity при configured=0 и recommended>0 */
  ratio: number;
  /** заданного прогрева хватает */
  enough: boolean;
  verdict: SteadyVerdict;
  text: string;
}

/**
 * Сравнить рекомендацию с тем, что человек ввёл руками, и СКАЗАТЬ ЭТО СЛОВАМИ.
 *
 * Ради этой функции блок и делался: «warmup 1000» само по себе ничего не значит,
 * значение имеет ОТНОШЕНИЕ к тому, сколько нужно.
 */
export function warmupAdvice(
  recommended: number,
  configured: number,
  verdict: SteadyVerdict,
): WarmupAdvice {
  const ratio = configured > 0 ? recommended / configured : recommended > 0 ? Infinity : 1;
  const enough = verdict !== 'not-reached' && configured >= recommended;
  let text: string;
  if (verdict === 'too-short') {
    text =
      'Прогрев оценить не удалось: ряд слишком короток для диагностики. ' +
      'Число на экране получено с ЗАДАННЫМ прогревом, и никто не проверял, что его хватило.';
  } else if (verdict === 'not-reached') {
    text =
      `⛔ Система НЕ ВЫШЛА НА РЕЖИМ за окно. Прогрев ${configured} тут ни при чём: плато нет вовсе, ` +
      'резать нечего. Увеличивай ГОРИЗОНТ — иначе меряешь разгон и называешь его режимом.';
  } else if (enough) {
    text =
      `✅ Прогрева хватает: нужно ≈${fmt(recommended)}, задано ${fmt(configured)} ` +
      `(запас ${configured > 0 ? (configured / Math.max(recommended, 1e-9)).toFixed(1) : '—'}×).`;
  } else {
    text =
      `⚠ Прогрева НЕ ХВАТАЕТ: диагностика требует ≈${fmt(recommended)}, задано ${fmt(configured)} — ` +
      `это в ${Number.isFinite(ratio) ? ratio.toFixed(1) : '∞'} раза больше заданного. ` +
      'Разница уходит в СМЕЩЕНИЕ оценки, а смещение репликациями не лечится.';
  }
  return { recommended, configured, ratio, enough, verdict, text };
}

function fmt(x: number): string {
  if (!Number.isFinite(x)) return '—';
  return Math.abs(x) >= 100 ? Math.round(x).toLocaleString('ru-RU') : x.toFixed(1);
}
