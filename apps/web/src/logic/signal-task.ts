/**
 * Ф30, М30.2 — «сигнал или шум»: различить особую причину и обычную вариацию.
 *
 * Механика, ради которой писалась вся Ф30. Воронка Деминга показывает ЦЕНУ
 * вмешательства в стабильный процесс; здесь игрок должен решить, стабилен ли
 * процесс вообще — то есть ответить на вопрос, который в жизни задают раньше
 * всех остальных и почти всегда неправильно.
 *
 * Два урока разом:
 * - реакция на шум вредна (это уже измерено в воронке);
 * - НО пропуск настоящего сдвига вреден тоже, и «никогда не трогать» — не
 *   мудрость, а вторая половина той же ошибки.
 *
 * Поэтому зачёт устроен так, что обе константные политики проваливаются.
 */
import { detectRules, arlShewhart, xmrLimits, sigmaFromMr, ALL_SPC_RULES } from '@ops/analytic';
import { mulberry32 } from '@ops/core';

export type SignalAnswer = 'stable' | 'up' | 'down';

export interface SignalSeries {
  /** значения, которые видит игрок */
  values: number[];
  /** истина (скрыта): стабилен или сдвиг с точки `shiftAt` */
  truth: SignalAnswer;
  /** индекс, с которого начался сдвиг (undefined у стабильного) */
  shiftAt?: number;
  /** величина сдвига в сигмах */
  deltaSigma?: number;
  /** параметры процесса — показываются игроку, это ИЗУЧЕННЫЙ процесс */
  center: number;
  sigma: number;
}

/** Нормальный шум из детерминированного потока: истину задаёт генератор, не формула. */
function gaussStream(seed: number): () => number {
  const rng = mulberry32(seed);
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    const u = Math.max(1e-12, rng());
    const v = rng();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
}

export interface SignalOptions {
  length?: number;
  center?: number;
  sigma?: number;
}

/**
 * Один ряд. Сдвиг ставится так, чтобы у карты был ШАНС его увидеть: хвост после
 * сдвига берётся не короче ARL(δ) — иначе задача нерешаема, и честный игрок
 * получает провал за то, чего в данных нет («ложь честному» из взлом-аудита).
 */
export function generateSignalSeries(seed: number, kind: SignalAnswer, opts: SignalOptions = {}): SignalSeries {
  const rng = mulberry32(seed * 31 + 7);
  const length = opts.length ?? 60;
  const center = opts.center ?? 100;
  const sigma = opts.sigma ?? 5;
  const next = gaussStream(seed);

  if (kind === 'stable') {
    return {
      values: Array.from({ length }, () => center + sigma * next()),
      truth: 'stable',
      center,
      sigma,
    };
  }

  const deltaSigma = 1.5 + rng() * 1.5; // 1.5…3σ — сдвиг, который карта способна поймать
  const arl = arlShewhart(deltaSigma);
  // хвоста должно хватить на обнаружение с запасом
  const minTail = Math.min(length - 10, Math.ceil(Math.max(arl * 1.5, 12)));
  const shiftAt = Math.max(8, length - minTail - Math.floor(rng() * 5));
  const sign = kind === 'up' ? 1 : -1;
  const values = Array.from({ length }, (_, i) =>
    center + (i >= shiftAt ? sign * deltaSigma * sigma : 0) + sigma * next());
  return { values, truth: kind, shiftAt, deltaSigma, center, sigma };
}

/**
 * Что увидела бы КАРТА на этом ряду — независимый маршрут, которым проверяется
 * решаемость задачи. Пределы строятся по НАЧАЛЬНОМУ участку (до сдвига карта
 * ещё не знает о нём), как это и делается на практике.
 */
export function whatChartSees(s: SignalSeries): { detected: boolean; firstSignalAt: number | null } {
  const baseline = s.values.slice(0, Math.max(8, Math.floor(s.values.length * 0.25)));
  const lim = xmrLimits(baseline);
  const sigmaWithin = sigmaFromMr(lim.mrBar);
  if (!(sigmaWithin > 0)) return { detected: false, firstSignalAt: null };
  const signals = detectRules(s.values, { center: lim.xBar, sigma: sigmaWithin }, ALL_SPC_RULES);
  const after = signals.filter((sig) => s.shiftAt === undefined || sig.index >= s.shiftAt);
  return {
    detected: after.length > 0,
    firstSignalAt: after.length > 0 ? after[0]!.index : null,
  };
}

/** Состав набора: обе константные политики обязаны провалиться. */
export const SIGNAL_SET_SIZE = 6;
export const SIGNAL_MIN_STABLE = 2;
export const SIGNAL_MIN_SHIFTED = 2;

/**
 * Набор с ГАРАНТИРОВАННЫМ составом — прямое применение урока Ф31: на одном ряду
 * «всегда стабилен» и «всегда сдвиг» неотличимы от понимания, потому что каждая
 * из них права примерно в половине случаев.
 *
 * Дополнительно каждый сдвинутый ряд проверяется на РЕШАЕМОСТЬ: если карта его
 * не видит, ряд отбраковывается. Задача, где сигнала нет в данных, наказывала бы
 * честного игрока за чужую ошибку.
 */
export function generateSignalSet(seed: number, size = SIGNAL_SET_SIZE): SignalSeries[] {
  const out: SignalSeries[] = [];
  const rng = mulberry32(seed * 977 + 11);
  let stable = 0;
  let shifted = 0;
  for (let k = 0; out.length < size && k < 3000; k++) {
    const slotsLeft = size - out.length;
    let kind: SignalAnswer;
    if (stable < SIGNAL_MIN_STABLE && slotsLeft <= SIGNAL_MIN_STABLE - stable) kind = 'stable';
    else if (shifted < SIGNAL_MIN_SHIFTED && slotsLeft <= SIGNAL_MIN_SHIFTED - shifted) kind = rng() < 0.5 ? 'up' : 'down';
    else if (rng() < 0.5) kind = 'stable';
    else kind = rng() < 0.5 ? 'up' : 'down';

    const s = generateSignalSeries(seed * 7919 + k * 104729 + 3, kind, {
      length: 55 + Math.floor(rng() * 20),
      center: 50 + Math.floor(rng() * 200),
      sigma: 2 + rng() * 6,
    });
    if (kind !== 'stable' && !whatChartSees(s).detected) continue; // нерешаемый — выбрасываем
    if (kind === 'stable') stable++;
    else shifted++;
    out.push(s);
  }
  return out;
}

export interface SignalVerdict {
  pass: boolean;
  perSeries: Array<{
    answer: SignalAnswer;
    truth: SignalAnswer;
    ok: boolean;
    /** ошибка I рода: тревога на стабильном процессе */
    falseAlarm: boolean;
    /** ошибка II рода: пропущенный сдвиг */
    missed: boolean;
    deltaSigma?: number;
  }>;
  falseAlarms: number;
  missed: number;
  wrongDirection: number;
  hint: string;
}

/**
 * Зачёт — за ВЕСЬ набор. Ошибки разделены по родам не для красоты: они лечатся
 * противоположными способами, и человек, который их путает, будет крутить порог
 * не в ту сторону.
 */
export function gradeSignalSet(set: readonly SignalSeries[], answers: readonly SignalAnswer[]): SignalVerdict {
  const perSeries = set.map((s, i) => {
    const answer = answers[i] ?? 'stable';
    const ok = answer === s.truth;
    return {
      answer,
      truth: s.truth,
      ok,
      falseAlarm: s.truth === 'stable' && answer !== 'stable',
      missed: s.truth !== 'stable' && answer === 'stable',
      ...(s.deltaSigma !== undefined ? { deltaSigma: s.deltaSigma } : {}),
    };
  });
  const falseAlarms = perSeries.filter((p) => p.falseAlarm).length;
  const missed = perSeries.filter((p) => p.missed).length;
  const wrongDirection = perSeries.filter((p) => !p.ok && !p.falseAlarm && !p.missed).length;
  const pass = perSeries.every((p) => p.ok);

  let hint: string;
  if (pass) {
    hint = 'Верно во всём наборе: и стабильные ряды не тронуты, и сдвиги замечены с правильным знаком.';
  } else if (falseAlarms > 0 && missed === 0) {
    hint =
      `Ошибок I рода: ${falseAlarms} — вмешательство в стабильный процесс. ` +
      'Это tampering: разброс от него растёт (см. «Воронка Деминга»), а причины не было вовсе.';
  } else if (missed > 0 && falseAlarms === 0) {
    hint =
      `Ошибок II рода: ${missed} — пропущенный сдвиг. ` +
      '«Никогда не вмешиваться» — не осторожность, а вторая половина той же ошибки: особая причина осталась работать.';
  } else if (falseAlarms > 0 && missed > 0) {
    hint =
      `И ложные тревоги (${falseAlarms}), и пропуски (${missed}). Это не «слишком строгий» или «слишком мягкий» порог — ` +
      'ряды различаются, и решение принимается по каждому отдельно, а не одной привычкой.';
  } else {
    hint = `Сдвиги замечены, но ${wrongDirection} раз перепутано направление — проверяйте, в какую сторону ушёл уровень.`;
  }
  return { pass, perSeries, falseAlarms, missed, wrongDirection, hint };
}
