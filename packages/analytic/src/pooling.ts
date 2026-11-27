/**
 * Resource-pool analytics: an ENVELOPE instead of an invented number.
 *
 * There is NO closed form for skill-based routing (different skills, different
 * speeds, partial overlap) — it is an open problem of queueing theory, not a gap
 * in this implementation. So the module works as follows:
 *
 *  · where a form EXISTS (everyone can do everything, equal speeds) — it returns
 *    a POINT (M/M/c);
 *  · where there is no form but the ordering is known — it returns an ENVELOPE:
 *    the pool is no worse than separate lines and no better than full pooling;
 *  · where even the envelope cannot be derived — `applicable: false` and a NAMED reason.
 *
 * Silence is forbidden here: an empty overlay next to an honest measurement reads
 * as "all is well" — the worst kind of lie.
 *
 * Note: the envelope is about the EXPECTED Wq in steady state, with Poisson
 * arrivals and exponential service. Service variability breaks the envelope.
 */
import { mm1, mmc } from './queues.js';

export class PoolingError extends Error {}

export interface PoolingLine {
  id: string;
  /** arrival rate into this line */
  lambda: number;
  /** mean service time at speed 1 */
  meanService: number;
  /**
   * COEFFICIENT OF VARIATION of service. Without this input the module would
   * unconditionally declare "the value is EXACT" — at Cv=2 a DES measurement gave
   * Wq = 4.57 against the "exact" 1.78 and fell OUTSIDE the upper bound of 4.00.
   * A caveat about exponential service in a comment is not a guard: nothing
   * checks a comment.
   *
   * Not set — treated as 1 (exponential); set and ≠ 1 — the formula declares
   * itself not applicable.
   */
  serviceCv?: number;
  /** CV of the interarrival time; ≠ 1 means non-Poisson arrivals */
  arrivalCv?: number;
}

export interface PoolingPerson {
  id: string;
  /** line → relative speed */
  skills: Record<string, number>;
}

export interface PoolingVerdict {
  /** whether at least an ENVELOPE can be given */
  applicable: boolean;
  /** why not, or what limits the envelope — always filled in */
  reason: string;
  /**
   * EXACT value of Wq. Non-null in one case only: full pooling with equal speeds,
   * where the network is exactly M/M/c.
   */
  exactWq: number | null;
  /** lower bound on Wq (all people fully pooled on the merged flow) */
  lowerWq: number;
  /** upper bound on Wq (lines work separately, each with its own people) */
  upperWq: number;
  /**
   * Ratio of the LOWER bound to the UPPER one (`lowerWq / upperWq`), i.e. "what
   * share of the separate-lines wait remains after pooling": 0.44 reads as
   * "the pool saves 56% of the wait". Not "how many times faster the pool is" —
   * that would read opposite to the value. With an infinite upper bound the
   * quantity is undefined — NaN, not zero.
   */
  boundRatio: number;
}

/** Input validation. A silent NaN here would turn into an "estimate" on screen. */
function validate(lines: PoolingLine[], people: PoolingPerson[]): void {
  if (!Array.isArray(lines) || lines.length === 0) throw new PoolingError('пул: нет ни одной линии');
  if (!Array.isArray(people) || people.length === 0) throw new PoolingError('пул: нет ни одного человека');
  const ids = new Set<string>();
  for (const l of lines) {
    if (l === null || typeof l !== 'object') throw new PoolingError('пул: линия не объект');
    if (typeof l.id !== 'string' || l.id === '') throw new PoolingError('пул: линия без id');
    if (ids.has(l.id)) throw new PoolingError(`пул: линия «${l.id}» повторяется`);
    ids.add(l.id);
    if (!Number.isFinite(l.lambda) || l.lambda <= 0) {
      throw new PoolingError(`пул, линия «${l.id}»: λ=${l.lambda} — нужно конечное число > 0`);
    }
    if (!Number.isFinite(l.meanService) || l.meanService <= 0) {
      throw new PoolingError(`пул, линия «${l.id}»: время обслуживания ${l.meanService} — нужно конечное число > 0`);
    }
  }
  const seen = new Set<string>();
  for (const p of people) {
    // A malformed input SHAPE must fail with the module's own error type, not with
    // a TypeError from Object.keys(null) — otherwise "fails loudly" holds only on the happy path
    if (p === null || typeof p !== 'object') throw new PoolingError('пул: человек не объект');
    if (typeof p.id !== 'string' || p.id === '') throw new PoolingError('пул: человек без id');
    if (seen.has(p.id)) throw new PoolingError(`пул: человек «${p.id}» повторяется`);
    seen.add(p.id);
    if (p.skills === null || typeof p.skills !== 'object') {
      throw new PoolingError(`пул: у «${p.id}» навыки не заданы объектом`);
    }
    const ks = Object.keys(p.skills);
    if (ks.length === 0) throw new PoolingError(`пул: у «${p.id}» нет навыков`);
    for (const k of ks) {
      if (!ids.has(k)) throw new PoolingError(`пул: у «${p.id}» навык на неизвестную линию «${k}»`);
      const s = Object.prototype.hasOwnProperty.call(p.skills, k) ? p.skills[k] : undefined;
      if (!Number.isFinite(s) || (s as number) <= 0) {
        throw new PoolingError(`пул: у «${p.id}» скорость на «${k}» = ${String(s)} — нужно конечное число > 0`);
      }
    }
  }
}

/**
 * Envelope for a pool. ALWAYS returns a verdict (except for invalid input, which
 * fails loudly): a number, bounds, or an honest "cannot be derived because…".
 */
export function poolingBounds(lines: PoolingLine[], people: PoolingPerson[]): PoolingVerdict {
  validate(lines, people);

  const na: Omit<PoolingVerdict, 'reason'> = {
    applicable: false, exactWq: null, lowerWq: NaN, upperWq: NaN, boundRatio: NaN,
  };

  /**
   * Variability rules out the formula FIRST. M/M/c knows only exponential service
   * and Poisson arrivals; at Cv=2 the "exact" number was off by a factor of 2.6,
   * and the measurement fell outside the upper bound — the envelope stopped being
   * an envelope.
   */
  const cvBad = lines.filter((l) => (l.serviceCv ?? 1) !== 1 || (l.arrivalCv ?? 1) !== 1);
  if (cvBad.length > 0) {
    return {
      applicable: false,
      exactWq: null,
      lowerWq: NaN,
      upperWq: NaN,
      boundRatio: NaN,
      reason:
        `разброс не экспоненциальный (${cvBad.map((l) => `${l.id}: Cs=${l.serviceCv ?? 1}, Ca=${l.arrivalCv ?? 1}`).join('; ')}) `
        + '— M/M/c здесь неприменима и ЗАНИЖАЕТ ожидание в разы (замер: Cv=2 даёт 4.57 против «точных» 1.78). '
        + 'Судить по замеру DES.',
    };
  }

  const m = lines.length;
  const k = people.length;
  /**
   * Speed of a PERSON, not of a skill. The separate scheme puts a person on a
   * line, so the bound must be computed per person: summing over skills would
   * count the same employee once per line they can work on, and the upper bound
   * would drift upwards (measured error: 4.33 instead of 2.17).
   */
  const perPerson = people.map((p) => Object.values(p.skills));
  if (perPerson.some((ss) => ss.some((s) => s !== ss[0]))) {
    return {
      applicable: false,
      exactWq: null,
      lowerWq: NaN,
      upperWq: NaN,
      boundRatio: NaN,
      reason:
        'у кого-то скорость различается ПО ЛИНИЯМ — тогда раздельная схема зависит от того, '
        + 'кого куда поставить, и верхняя граница не определена. Судить по замеру.',
    };
  }
  const speeds = perPerson.map((ss) => ss[0]!);
  const uniform = speeds.every((s) => s === speeds[0]);
  const everyoneKnowsAll = people.every((p) => Object.keys(p.skills).length === m);
  const symmetric = lines.every((l) => l.lambda === lines[0]!.lambda && l.meanService === lines[0]!.meanService);

  /**
   * The POINT is computed BEFORE the checks that only the UPPER bound needs.
   * Otherwise the module refuses where a closed form exists:
   *  · 3 people on 2 lines, everyone can do everything → exactly M/M/3 (Wq 0.1956),
   *    not "people do not divide evenly";
   *  · lines with different λ under full pooling → the superposition of Poisson
   *    flows gives M/M/2 (Wq 1.7778 vs a DES measurement of 1.8099), not "the lines differ".
   * Hiding an existing anchor is no better than inventing a non-existent one:
   * either way the user is left without the only plausibility check.
   */
  const sameTau = lines.every((l) => l.meanService === lines[0]!.meanService);
  if (uniform && everyoneKnowsAll && sameTau) {
    const lamTotal = lines.reduce((a, l) => a + l.lambda, 0);
    const mu = speeds[0]! / lines[0]!.meanService;
    if (lamTotal / (mu * k) >= 1) {
      return {
        ...na,
        reason:
          `нестационарно: загрузка ${(lamTotal / (mu * k)).toFixed(2)} ≥ 1 даже при полном объединении — `
          + 'стационарного ожидания не существует, очередь растёт неограниченно. Смотреть замер во времени.',
      };
    }
    const exact = mmc(lamTotal, mu, k).Wq;
    const upper = symmetric && k % m === 0
      ? (k / m === 1 ? mm1(lines[0]!.lambda, mu).Wq : mmc(lines[0]!.lambda, mu, k / m).Wq)
      : Number.POSITIVE_INFINITY;
    return {
      applicable: true,
      reason:
        'все умеют всё и работают с равной скоростью — это в точности M/M/c, значение ТОЧНОЕ.'
        + (Number.isFinite(upper)
          ? ''
          : ' Верхней границы (раздельная схема) нет: людей не разделить по линиям поровну.'),
      exactWq: exact,
      lowerWq: exact,
      upperWq: upper,
      boundRatio: Number.isFinite(upper) && upper > 0 ? exact / upper : NaN,
    };
  }

  if (!symmetric) {
    return {
      ...na,
      reason:
        'линии различаются по нагрузке или времени обслуживания, и скорости/навыки не однородны — '
        + 'рамка не выводится: верхняя граница требует разбиения людей по линиям, а оно неоднозначно. '
        + 'Судить только по замеру (DES) с интервалами.',
    };
  }
  if (!everyoneKnowsAll) {
    return {
      ...na,
      reason:
        'навыки перекрываются частично (skill-based routing) — закрытой формы нет и '
        + 'верхняя граница зависит от того, кому какая линия достанется. Судить по замеру.',
    };
  }
  if (k % m !== 0) {
    return {
      ...na,
      reason:
        `людей (${k}) не делится нацело на линии (${m}) — раздельная схема не строится, `
        + 'значит и верхней границы нет. Судить по замеру.',
    };
  }

  const lam = lines[0]!.lambda;
  const tau = lines[0]!.meanService;
  const per = k / m;
  const fastest = Math.max(...speeds);

  if (!uniform && per !== 1) {
    return {
      ...na,
      reason:
        `скорости различаются, а людей на линию больше одного (${per}) — раздельная схема требует `
        + 'разбить разнородных людей по линиям, и результат зависит от разбиения. Судить по замеру.',
    };
  }

  /**
   * LOWER bound — full pooling where everyone works at the speed of the fastest.
   * Capacity is knowingly overstated here, so the wait is knowingly no larger
   * than the real one: a valid, though not tight, bound.
   *
   * The temptation to take "one server of the total capacity" (a superserver) is
   * a TRAP: it wins on time IN SYSTEM but loses on WAITING. Measured: M/M/1 with
   * μ=2, λ=1.6 gives Wq = 2.00, while M/M/2 with μ=1 gives 1.78. Such a "bound"
   * would lie ABOVE the truth and silently break the envelope.
   */
  const muPool = fastest / tau;
  const rhoPool = (m * lam) / (muPool * k);
  if (rhoPool >= 1) {
    return {
      ...na,
      reason:
        `нестационарно даже при полном объединении: загрузка ${rhoPool.toFixed(2)} ≥ 1 — стационарного `
        + 'ожидания не существует, очередь растёт неограниченно. Смотреть на замер во времени.',
    };
  }
  const lowerWq = mmc(m * lam, muPool, k).Wq;

  /**
   * UPPER bound — the lines work separately with THEIR OWN people at THEIR OWN
   * speeds (one person per line for a heterogeneous crew). If even one line cannot
   * cope on its own, there is no upper bound: the separate scheme blows up, and
   * that must be said rather than replaced by a large number.
   */
  let upperWq: number;
  if (uniform) {
    const mu = speeds[0]! / tau;
    if (lam / (mu * per) >= 1) {
      upperWq = Number.POSITIVE_INFINITY;
    } else {
      upperWq = per === 1 ? mm1(lam, mu).Wq : mmc(lam, mu, per).Wq;
    }
  } else {
    const sorted = [...speeds].sort((a, b) => b - a);
    let acc = 0;
    for (const s of sorted) {
      const mu = s / tau;
      if (lam / mu >= 1) {
        acc = Number.POSITIVE_INFINITY;
        break;
      }
      acc += mm1(lam, mu).Wq;
    }
    upperWq = acc / m;
  }

  if (!Number.isFinite(upperWq)) {
    return {
      applicable: true,
      reason:
        'верхней границы нет: в раздельной схеме хотя бы одна линия своими силами не вывозится '
        + '(загрузка ≥ 1). Рамка ОДНОСТОРОННЯЯ — снизу пул, сверху бесконечность; это само по себе '
        + 'вывод: объединение здесь не роскошь, а условие работоспособности.',
      exactWq: null,
      lowerWq,
      upperWq,
      boundRatio: NaN,   // отношение к бесконечности не определено (ревью-Б3, LOW)
    };
  }

  if (uniform && everyoneKnowsAll) {
    // exactly M/M/c — here the envelope collapses to a point, and this must be SAID,
    // otherwise the reader will assume the number is as approximate as its neighbour
    return {
      applicable: true,
      reason: 'все умеют всё и работают с равной скоростью — это в точности M/M/c, значение ТОЧНОЕ.',
      exactWq: lowerWq,
      lowerWq,
      upperWq,
      boundRatio: upperWq > 0 ? lowerWq / upperWq : NaN,
    };
  }

  return {
    applicable: true,
    reason:
      'скорости различаются — точной формулы нет. Рамка: снизу полное объединение по самому '
      + 'быстрому (мощность завышена), сверху раздельная работа своими силами. Рамка ШИРОКАЯ — '
      + 'это и есть цена отсутствия формулы, а не погрешность: решать по замеру, границы — только '
      + 'проверка правдоподобия.',
    exactWq: null,
    lowerWq,
    upperWq,
    boundRatio: upperWq > 0 ? lowerWq / upperWq : NaN,
  };
}
