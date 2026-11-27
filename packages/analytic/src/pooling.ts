/**
 * Ф50-Б3 — аналитика ресурсного пула: РАМКА вместо выдуманного числа.
 *
 * Закрытой формы для skill-based маршрутизации (разные навыки, разные скорости,
 * частичное перекрытие) НЕ существует — это открытая задача теории очередей, а
 * не пробел нашей реализации. Поэтому модуль устроен так:
 *
 *  · где форма ЕСТЬ (все умеют всё, скорости равны) — отдаётся ТОЧКА (M/M/c);
 *  · где формы нет, но известен порядок — отдаётся РАМКА: пул не хуже раздельных
 *    и не лучше полного объединения;
 *  · где не выводится и рамка — `applicable: false` и НАЗВАННАЯ причина.
 *
 * Молчание здесь запрещено: пустой оверлей рядом с честным замером читается как
 * «всё хорошо» — худший вид вранья (урок Ф27, повторённый в Б2).
 *
 * ⚠ Рамка — это про ОЖИДАНИЕ Wq в стационаре, при пуассоновском входе и
 * экспоненциальном обслуживании. Разброс обслуживания рамку не сохраняет.
 */
import { mm1, mmc } from './queues.js';

export class PoolingError extends Error {}

export interface PoolingLine {
  id: string;
  /** интенсивность входа на эту линию */
  lambda: number;
  /** среднее время обслуживания при скорости 1 */
  meanService: number;
  /**
   * Ревью-Б3 (BLOCKER): КОЭФФИЦИЕНТ ВАРИАЦИИ обслуживания. Раньше входа для него
   * не было вовсе, и модуль безусловно объявлял «значение ТОЧНОЕ» — при Cv=2
   * замер DES давал Wq = 4.57 против «точных» 1.78 и ВЫХОДИЛ ЗА верхнюю границу
   * 4.00. Оговорка про экспоненциальное обслуживание жила в комментарии, а
   * защиты в коде не было: комментарий не проверяется ничем.
   *
   * Не задан — считается 1 (экспоненциальное), как и было; задан и ≠ 1 —
   * формула объявляет себя неприменимой.
   */
  serviceCv?: number;
  /** КВ межприходного интервала; ≠ 1 означает не-пуассоновский вход */
  arrivalCv?: number;
}

export interface PoolingPerson {
  id: string;
  /** линия → относительная скорость */
  skills: Record<string, number>;
}

export interface PoolingVerdict {
  /** можно ли дать хотя бы РАМКУ */
  applicable: boolean;
  /** почему нельзя, либо чем ограничена рамка — всегда заполнено */
  reason: string;
  /**
   * ТОЧНОЕ значение Wq. Не null только в одном случае: полное объединение с
   * равными скоростями, где сеть — в точности M/M/c.
   */
  exactWq: number | null;
  /** нижняя граница Wq (полное объединение всех людей на общий поток) */
  lowerWq: number;
  /** верхняя граница Wq (линии работают порознь, каждая своими людьми) */
  upperWq: number;
  /**
   * Отношение НИЖНЕЙ границы к ВЕРХНЕЙ (`lowerWq / upperWq`), то есть «какую
   * долю раздельного ожидания оставляет объединение»: 0.44 читается как
   * «пул экономит 56% ожидания». Ревью-Б3 (LOW): прежнее описание («во сколько
   * раз пул быстрее») читалось обратно значению. При бесконечной верхней
   * границе величина не определена — NaN, а не ноль.
   */
  boundRatio: number;
}

/** Проверка входа. Тихий NaN здесь превратился бы в «оценку» на экране. */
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
    // Ревью-Б3 (LOW): негодная ФОРМА входа обязана падать своим типом ошибки, а
    // не TypeError из Object.keys(null) — «падает громко» держалось на happy-path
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
 * Рамка для пула. Возвращает вердикт ВСЕГДА (кроме негодного входа — тот падает
 * громко): либо число, либо границы, либо честное «не выводится, потому что…».
 */
export function poolingBounds(lines: PoolingLine[], people: PoolingPerson[]): PoolingVerdict {
  validate(lines, people);

  const na: Omit<PoolingVerdict, 'reason'> = {
    applicable: false, exactWq: null, lowerWq: NaN, upperWq: NaN, boundRatio: NaN,
  };

  /**
   * Ревью-Б3 (BLOCKER): разброс закрывает формулу ПЕРВЫМ делом. M/M/c знает
   * только экспоненциальное обслуживание и пуассоновский вход; при Cv=2 «точное»
   * число ошибалось в 2.6 раза, причём замер выходил за верхнюю границу — то
   * есть рамка переставала быть рамкой.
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
   * Скорость ЧЕЛОВЕКА, а не навыка. Раздельная схема ставит человека на линию,
   * поэтому границу надо считать по людям: суммирование по навыкам считало бы
   * одного и того же сотрудника столько раз, на скольких линиях он умеет
   * работать, и верхняя граница уезжала бы вверх (замер ошибки: 4.33 вместо 2.17).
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
   * Ревью-Б3 (MEDIUM): ТОЧКА считается ДО проверок, которые нужны только
   * ВЕРХНЕЙ границе. Раньше модуль отказывал там, где закрытая форма есть:
   *  · 3 человека на 2 линии, все умеют всё → это в точности M/M/3 (Wq 0.1956),
   *    а ответом было «людей не делится нацело»;
   *  · линии с разной λ при полном пуле → суперпозиция пуассонов даёт M/M/2
   *    (Wq 1.7778 против замера DES 1.8099), а ответом было «линии различаются».
   * Прятать существующий якорь не лучше, чем выдумывать несуществующий: и то,
   * и другое оставляет человека без единственной проверки правдоподобия.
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
   * НИЖНЯЯ граница — полное объединение, где все работают со скоростью самого
   * быстрого. Мощность здесь заведомо завышена, поэтому ожидание заведомо не
   * больше настоящего: это корректная, хотя и не тугая граница.
   *
   * ⚠ Соблазн взять «один прибор суммарной мощности» (суперсервер) — ЛОВУШКА:
   * он выигрывает по времени В СИСТЕМЕ, но проигрывает по ОЖИДАНИЮ. Замер:
   * M/M/1 при μ=2, λ=1.6 даёт Wq = 2.00, тогда как M/M/2 при μ=1 — 1.78.
   * Такая «граница» была бы ВЫШЕ истины и молча ломала бы рамку.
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
   * ВЕРХНЯЯ граница — линии работают порознь СВОИМИ людьми и со СВОИМИ
   * скоростями (по человеку на линию при разнородном составе). Если хоть одна
   * линия в одиночку не вывозится, верхней границы нет: раздельная схема
   * взрывается, и об этом надо сказать, а не подставлять большое число.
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
    // ровно M/M/c — здесь рамка вырождается в точку, и это надо СКАЗАТЬ,
    // иначе читатель решит, что число такое же приблизительное, как соседнее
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
