/**
 * ШАГ 4 СВЯЗКИ: ЧИСЛА ЗАМЕРА → МЕТРИКИ УЗЛА GPI.
 *
 * До этого шага патч объявлял `metrics: 'not-exported'` — и это было честно, но
 * означало, что карта бизнеса красива и пуста по смыслу: тексты приезжают,
 * физика остаётся в конструкторе.
 *
 * Три вещи заданы решениями владельца, а не выбраны здесь:
 *
 *  1. **ВРЕМЯ = Wq + τ** (время прохода узла), а не одно обслуживание. У GPI
 *     метрика зовётся «Время / операция, мин» — для бизнеса это «сколько ждёт
 *     заявка на этом шаге», и ожидание в очереди из него выбрасывать нельзя.
 *  2. **ДЕНЬГИ НЕ ВЫГРУЖАЮТСЯ.** У GPI единица — ₾/мес, у модели ставки
 *     условные (Ф24 считает в «$» собственной шкалы). Пересчёт «условные в
 *     лари» был бы правдоподобной цифрой ни о чём, а GPI показывает её рядом с
 *     настоящими ценами постройки.
 *  3. **РУЧНЫЕ ЧАСЫ — ТОЛЬКО ПО ФЛАГУ УЗЛА** (`BusinessInfo.manual`). Прибор
 *     в модели — это и оператор, и бот; движок различить их не может.
 *
 * 🔴 ГЛАВНОЕ, ЧЕГО ЗДЕСЬ НЕТ: КАЛИБРОВКИ ПО УМОЛЧАНИЮ. Время модели
 * БЕЗРАЗМЕРНО, и «1 единица = 1 минута» — не безобидное умолчание, а готовая
 * ложь на карте руководителя: тот же прогон при τ=6 даст «6 минут» и «36 минут»
 * при двух разных, равно правдоподобных калибровках. Поэтому без явно введённой
 * калибровки метрики НЕ СОБИРАЮТСЯ ВООБЩЕ (`buildGpiMetrics` бросает), а не
 * собираются «как есть».
 *
 * Инвариант связки: GPI НЕ СЧИТАЕТ НИЧЕГО. Всё считается здесь и уезжает
 * готовым числом вместе с провенансом (сид, окно, репликации, версия движка,
 * отпечаток сети, сама калибровка) — иначе два расчёта на разных стеках дадут
 * расхождение, неотличимое от бага.
 *
 * Пустое поле ≠ нуль. У GPI ноль — это «потерь нет», «ручного труда нет», и
 * `dir: down` покрасит его зелёным. Поэтому ненаблюдаемая метрика уезжает
 * `null`, а причина — строкой в `notMeasured`, которую видит и человек, и GPI.
 */
import { ENGINE_VERSION, hashNetwork, type RunResult } from '@ops/core';
import { toNetworkCfg, type SandboxNet } from './sandbox.js';
import { businessNodeIds } from './business-info.js';
import type { RunExportMeta } from './export-run.js';

/** Метрики GPI и их единицы — дословно из `app.js:3048` (METRIC_DEFS). */
export const GPI_METRIC_UNITS = {
  time: 'мин / операция',
  volume: 'шт / мес',
  lossPct: '%',
  manualHours: 'ч / мес',
  cost: '₾ / мес',
} as const;

/**
 * Перевод модельного времени в календарь бизнеса. Оба числа вводит человек:
 * вывести их из модели НЕЛЬЗЯ (см. шапку файла).
 */
export interface GpiCalibration {
  /** сколько РЕАЛЬНЫХ минут в одной единице модельного времени */
  minutesPerUnit: number;
  /** сколько часов в месяце РАБОТАЕТ эта система (смена × дни), а не 720 календарных */
  hoursPerMonth: number;
}

/**
 * Подсказка для экрана, а НЕ значение по умолчанию: 8 часов × 21 рабочий день.
 * Живёт здесь, чтобы число на экране и число в тесте были одним числом.
 */
export const GPI_HOURS_PER_MONTH_HINT = 168;

/** Слот GPI: «Было» (baseline) или «Стало» (current) — решение владельца, выбор в панели. */
export type GpiMetricsSlot = 'baseline' | 'current';

export const GPI_SLOT_LABEL: Readonly<Record<GpiMetricsSlot, string>> = {
  baseline: 'Было',
  current: 'Стало',
};

/** Числа ОДНОГО узла в единицах GPI. `null` — не измерено (причина в `notMeasured`). */
export interface GpiNodeMetrics {
  time: number | null;
  volume: number | null;
  lossPct: number | null;
  manualHours: number | null;
  /** всегда `null`: решение владельца — деньги ведутся в GPI */
  cost: null;
}

export interface GpiMetricsProvenance {
  tool: 'ops-architect';
  engineVersion: string;
  /**
   * Отпечаток ФИЗИКИ сети (`toNetworkCfg`), а не всей модели.
   *
   * 🔴 Первая редакция хэшировала `SandboxNet` целиком — то есть ВМЕСТЕ с
   * бизнес-описанием. Тогда правка одной буквы в названии узла меняла бы
   * «отпечаток сети, на которой получены числа», хотя ни одно число не
   * изменилось (описание намеренно не сбрасывает прогон — `setBusiness` идёт
   * мимо инвалидации). Провенанс обязан называть то, что задаёт числа, иначе
   * им нельзя пользоваться для сверки: он бы менялся сам собой.
   *
   * Побочная выгода: значение совпадает с `netHash` выгрузки прогона (Ф22) —
   * тот тоже считается по `NetworkCfg`, и два файла об одном замере теперь
   * сверяются по одному полю.
   */
  netHash: string;
  seed: number;
  replications: number;
  warmup: number;
  horizon: number;
  /** разрешение телеметрии: без него объём по ряду не повторить */
  telemetryBucket?: number;
  /** откуда прогон (задача, челлендж, конструктор) */
  source?: string;
  /** метка времени — ПЕРЕДАЁТСЯ СНАРУЖИ, модуль остаётся детерминированным */
  measuredAt?: string;
}

export interface GpiMetricsPayload {
  slot: GpiMetricsSlot;
  calibration: GpiCalibration & {
    /** сколько единиц модельного времени укладывается в месяц — множитель для «/мес» */
    unitsPerMonth: number;
  };
  provenance: GpiMetricsProvenance;
  /**
   * Готовая строка «каким прогоном получено» — той же функцией, что печатает экран конструктора.
   *
   * Зачем дублировать поля провенанса строкой: подпись под числами обязана звучать ОДИНАКОВО в
   * двух продуктах. Собери GPI её сам из полей — и у него появилась бы своя версия правды о нашем
   * замере, которая разошлась бы при первом же добавленном поле.
   */
  provenanceLine: string;
  byNode: Record<string, GpiNodeMetrics>;
  /**
   * Что НЕ измерено и почему. Уезжает в файл, а не остаётся на экране: иначе
   * принимающая сторона увидит прочерк и решит, что инструмент сломался.
   */
  notMeasured: string[];
}

export function unitsPerMonth(cal: GpiCalibration): number {
  return (cal.hoursPerMonth * 60) / cal.minutesPerUnit;
}

/** Калибровка годна, только если ОБА числа положительны и конечны. */
/**
 * Границы калибровки — не вкус, а арифметика.
 *
 * 🔴 РЕВЬЮ: «положительное и конечное» пропускало `1e308` (объём переполнялся в
 * `Infinity`, а время схлопывалось в РОВНЫЙ НОЛЬ — «операция мгновенная») и
 * `1e-320` (`unitsPerMonth = Infinity`, объём `null` без причины). Верхняя
 * граница часов — 744: больше часов в месяце не бывает даже у круглосуточной
 * системы, и число выше означает опечатку, а не режим работы.
 */
export const GPI_MINUTES_PER_UNIT_MAX = 1e6;
export const GPI_HOURS_PER_MONTH_MAX = 744;

export function calibrationError(cal: GpiCalibration): string | null {
  if (!Number.isFinite(cal.minutesPerUnit) || cal.minutesPerUnit <= 0) {
    return 'минут в единице модели: нужно положительное число (сколько реальных минут длится 1 единица времени модели)';
  }
  if (cal.minutesPerUnit > GPI_MINUTES_PER_UNIT_MAX) {
    return `минут в единице модели: ${cal.minutesPerUnit} — это больше двух лет на одну единицу; проверьте масштаб (предел ${GPI_MINUTES_PER_UNIT_MAX})`;
  }
  if (!Number.isFinite(cal.hoursPerMonth) || cal.hoursPerMonth <= 0) {
    return 'часов в месяце: нужно положительное число (сколько часов в месяце система работает)';
  }
  if (cal.hoursPerMonth > GPI_HOURS_PER_MONTH_MAX) {
    return `часов в месяце: ${cal.hoursPerMonth} — в месяце их не больше ${GPI_HOURS_PER_MONTH_MAX} даже у круглосуточной системы`;
  }
  if (!Number.isFinite(unitsPerMonth(cal))) {
    return 'калибровка даёт бесконечность единиц модели в месяце — проверьте оба числа';
  }
  return null;
}

/**
 * Строгий разбор поля калибровки. `Number('0x10')` даёт 16, `Number('1e999')` —
 * `Infinity`: обычный ввод так не выглядит, а на карту уехало бы число, которого
 * человек не вводил. Принимаем только десятичную запись.
 */
export function parseCalibrationField(raw: string): number {
  const t = raw.trim();
  if (!/^[0-9]*[.]?[0-9]+([eE][+-]?[0-9]+)?$/.test(t)) return NaN;
  const n = Number(t);
  // «1e999» проходит по виду, но даёт Infinity — на карту уехало бы число, которого нет
  return Number.isFinite(n) ? n : NaN;
}

function mean(xs: number[]): number {
  return xs.length === 0 ? NaN : xs.reduce((a, x) => a + x, 0) / xs.length;
}

/**
 * Округление до 4 значащих цифр ПЕРЕД отправкой в GPI.
 *
 * 🔴 НАЙДЕНО ЖИВЫМ КРУГОМ: карточка узла GPI печатает число КАК ЕСТЬ, в поле ввода,
 * и на карте руководителя появлялось «14.78536228110174 мин / операция». Это не
 * точность, а шум: за пределами первых значащих цифр там разброс репликаций, а не
 * знание. Хуже того, такой вид приглашает читать число как измеренное до
 * фемтоминуты — и делает подпись «сид, окно, репликаций» бессмысленной.
 *
 * Округляем ЗДЕСЬ, а не в GPI: инвариант связки — числа приезжают готовыми, и
 * решение «сколько цифр значимо» принадлежит тому, кто считал.
 */
export function roundForGpi(x: number): number {
  if (!Number.isFinite(x) || x === 0) return x;
  /*
   * 🔴 РЕВЬЮ: своя арифметика через `10 ** digits` врала в ОБЕ стороны — выше 10⁴
   * `digits` становился нулём и число уезжало со всеми семью значащими
   * («810467 шт / мес»), а ниже 5e-13 упиралось в `Math.min(digits, 12)` и
   * схлопывалось в РОВНЫЙ НОЛЬ, который у GPI читается как «потерь нет».
   * `toPrecision` считает значащие цифры по определению и обе ветки закрывает.
   */
  return Number(x.toPrecision(4));
}

const orNull = (x: number | null): number | null => (x === null ? null : roundForGpi(x));

/**
 * Пропускная способность узла — по РЕАЛЬНОМУ ВЫХОДУ из ряда телеметрии (Ф21),
 * а не по `served`.
 *
 * Почему не `served`: у него семантика «взято в обслуживание» (`sim.ts:589`,
 * там же замер, как док-комментарий врал об этом Ф35). На узле, который
 * блокируется на выходе, «взято» и «ушло» — разные числа, и объём в месяц
 * обязан считаться по ушедшим: это то, что бизнес получил.
 *
 * `null` — ряда нет (прогон без телеметрии): объём тогда НЕ выгружается.
 */
/** Минимум наблюдений на УЗЕЛ: ниже него перцентили и средние узла не значат ничего (порог проекта). */
export const GPI_NODE_MIN_OBSERVATIONS = 20;

/**
 * Наблюдаемые величины УЗЛА — все из одного источника, ряда телеметрии (Ф21).
 *
 * 🔴 ПЕРЕПИСАНО ПО ДВУМ НЕЗАВИСИМЫМ РЕВЬЮ. Первая редакция брала время как
 * `Wq + station.serviceMean`, то есть ОЖИДАНИЕ ИЗ ЗАМЕРА ПЛЮС ОБСЛУЖИВАНИЕ ИЗ
 * КОНФИГА. Замеры ревьюеров (числа их прогонов):
 *   • смесь классов (τ 0.1 и 10 пополам при `serviceMean: 1`) — 117.7 против 142
 *     честных, а сама компонента обслуживания завышена впятеро;
 *   • пул с навыком ×2 — 6.595 против 3.578 (+84 %);
 *   • многозадачность c=4 — 1.228 против 2.281 (занижение ×1.86);
 *   • блокировка на выходе — 2.085 против 2.446 (−17.3 %, блокировки в формуле нет вовсе).
 * Во всех четырёх случаях число уезжало на карту с полным провенансом замера,
 * будучи наполовину входным параметром модели.
 *
 * Теперь время считается ЗАКОНОМ ЛИТТЛА по наблюдаемому: `W = L / λ`, где
 * `L = очередь + в обслуживании + заблокированные`, а `λ` — реальный выход узла.
 * Такой счёт не знает про классы, навыки и многозадачность — и именно поэтому
 * верен при всех четырёх.
 *
 * ⚠ ГРАНИЦА, которую наследует и время: Литтл на КОНЕЧНОМ окне верен для
 * дренированной системы. При ρ→1 очередь не успевает разойтись, и `L/λ` показывает
 * реальное (растущее) время системы, а не стационарное — это честнее конфига, но
 * читать такое число как «столько будет всегда» нельзя.
 */
export interface NodeObservables {
  /** среднее число заявок В УЗЛЕ (очередь + обслуживание + блокировка), time-average */
  inNode: number;
  /** среднее число ЗАНЯТЫХ приборов, включая держащих готовую работу (блокировка) */
  busyServers: number;
  /** реальный выход узла за единицу модельного времени */
  throughput: number;
  /** сколько заявок узел выпустил за окно — знаменатель доверия к числам узла */
  departures: number;
}

export function nodeObservables(reps: RunResult[], id: string): NodeObservables | null {
  // тот же гард полноты, что у объёма: усреднять по ЧАСТИ реплик нельзя
  if (reps.length === 0 || reps.some((r) => r.series === undefined)) return null;
  const per: NodeObservables[] = [];
  for (const r of reps) {
    let dt = 0, qInt = 0, busyInt = 0, blockedInt = 0, dep = 0;
    for (const p of r.series!) {
      if (p.node !== id) continue;
      dt += p.dt;
      // qLen/busy/blocked — СРЕДНИЕ за бакет, поэтому взвешиваем длиной бакета
      qInt += p.qLen * p.dt;
      busyInt += p.busy * p.dt;
      blockedInt += p.blocked * p.dt;
      dep += p.departures;
    }
    if (!(dt > 0) || !(r.windowLen > 0)) return null;
    per.push({
      inNode: (qInt + busyInt + blockedInt) / dt,
      busyServers: (busyInt + blockedInt) / dt,
      throughput: dep / r.windowLen,
      departures: dep,
    });
  }
  return {
    inNode: mean(per.map((x) => x.inNode)),
    busyServers: mean(per.map((x) => x.busyServers)),
    throughput: mean(per.map((x) => x.throughput)),
    departures: mean(per.map((x) => x.departures)),
  };
}

/**
 * Разнороден ли набор реплик — то есть считались ли они на РАЗНОЙ физике.
 *
 * 🔴 АУДИТ (HIGH): гард полноты стоял только внутри формулы потерь, поэтому
 * `volume` и `manualHours` считались по несовместимому набору молча. Замер: сеть
 * с терпением дала объём 5883 и 97.13 ч/мес, та же без терпения — 9105 и 152.1;
 * смешанный набор (2+1) выдал 6957 и 115.5 — среднее двух разных физик, +18 % к
 * одной правде и −24 % ко второй, и НИ СЛОВА на экране.
 *
 * Признак: условное поле есть у ЧАСТИ реплик. Условия включения — ТОПОЛОГИЧЕСКИЕ
 * (терпение у источника; у `refusedIn` и `toDlq` — ещё и сама станция: цель
 * источника с конечным входом, своё ребро в мёртвую очередь, достижимый
 * предохранитель циркуляции). Ни одно из них не зависит от розыгрыша, поэтому
 * расхождение по репликам означает именно разную конфигурацию прогонов, а не
 * случайность. 🔴 Текст правился вместе с переходом флагов `refusedIn`/`toDlq` с
 * общесетевых на поштучные: оговорка, пережившая смену механизма, — это ложь на
 * ровном месте, и в этом проекте она уже стоила отдельного разбора.
 */
function repsInconsistent(reps: RunResult[]): string | null {
  if (reps.length < 2) return null;
  const keys = ['abandoned', 'refusedIn', 'toDlq'] as const;
  const ids = new Set(reps.flatMap((r) => r.stations.map((s) => s.id)));
  for (const id of ids) {
    for (const key of keys) {
      let present = 0, seen = 0;
      for (const r of reps) {
        const st = r.stations.find((s) => s.id === id);
        if (st === undefined) continue;
        seen++;
        if (st[key] !== undefined) present++;
      }
      if (seen > 0 && present > 0 && present < seen) {
        return `реплики посчитаны на РАЗНОЙ физике: у узла ${id} поле «${key}» есть в ${present} из ${seen} прогонов. Усреднять такой набор нельзя — ни время, ни объём, ни ручные часы`;
      }
    }
  }
  return null;
}

export function nodeThroughput(reps: RunResult[], id: string): number | null {
  /*
   * 🔴 НАЙДЕНО МУТАЦИЕЙ: «return null» против «continue». Первая редакция
   * отказывалась при первой же реплике без ряда, но её замок это не различал —
   * набор БЕЗ телеметрии целиком давал `null` и так и так. А вот СМЕШАННЫЙ набор
   * (часть реплик с рядом, часть без — так бывает, когда репликации собраны из
   * двух прогонов) при `continue` дал бы среднее ПО ЧАСТИ реплик под видом
   * среднего по всем. Это ровно «метрика по выжившим», восьмой рецидив в
   * проекте, поэтому знаменатель проверяется явно.
   */
  const withSeries = reps.filter((r) => r.series !== undefined);
  if (withSeries.length !== reps.length) return null;
  const per: number[] = [];
  for (const r of withSeries) {
    let dep = 0;
    for (const p of r.series!) if (p.node === id) dep += p.departures;
    if (!(r.windowLen > 0)) return null;
    per.push(dep / r.windowLen);
  }
  return per.length === 0 ? null : mean(per);
}

/**
 * Среднее по репликациям значение поля станции.
 *
 * 🔴 ГАРД ПОЛНОТЫ ЗНАМЕНАТЕЛЯ (ревью, обе оси). Раньше реплики без поля молча
 * пропускались — и в `nodeLossPct` числитель усреднялся по 2 репликам, а
 * знаменатель по 3. Замер ревьюера на таком наборе: 34.91 % против 32.96 %, и ни
 * строки об этом в файле. Тот самый дефект, который соседняя функция объявляла
 * закрытым: он жил этажом ниже. Теперь поле берётся, только если оно есть у ВСЕХ.
 */
function stationMean(reps: RunResult[], id: string, pick: (s: RunResult['stations'][number]) => number | undefined): number | null {
  if (reps.length === 0) return null;
  const xs: number[] = [];
  for (const r of reps) {
    const st = r.stations.find((s) => s.id === id);
    const v = st === undefined ? undefined : pick(st);
    /*
     * ЕДИНСТВЕННЫЙ гард полноты: реплика без величины — отказ для ВСЕГО набора.
     *
     * Проверок здесь было две, и мутационный прогон показал, что они делали друг
     * друга неощутимыми: снятие любой ничего не меняло. Заодно снята и проверка
     * `Number.isFinite`: все нынешние потребители — СЧЁТЧИКИ (`served`,
     * `abandoned`), NaN они не производят, то есть защита стерегла недостижимое.
     * Вернуть её надо ВМЕСТЕ с первым потребителем, который может дать NaN
     * (например `rho` при общем пуле людей — там она не определена).
     */
    if (v === undefined) return null;
    xs.push(v);
  }
  return mean(xs);
}

/**
 * Доля потерь НА УЗЛЕ — то, что движок относит к узлу:
 *   • уходы по нетерпению (`abandoned`, поле есть лишь при заданном терпении);
 *   • Ф54: отказ приёма «мест нет» (`refusedIn`, поле есть лишь когда конечная
 *     вместимость стоит у узла, в который целится источник).
 *
 * Оба слагаемых УСЛОВНЫЕ и независимые: сеть может иметь одно, другое, оба или
 * ничего. Поэтому отсутствие поля — это «такого рода потерь в сети нет», а не
 * «данных нет»: если нет НИ ОДНОГО из двух, узловой процент не выгружается.
 *
 * 🔴 ЧЕГО ЗДЕСЬ ПО-ПРЕЖНЕМУ НЕТ. Заявка, погибшая в DLQ, приписана узлу DLQ, а
 * не тому, с чьего ребра она ушла. Пока в прогоне есть такие потери, узловой
 * процент не выгружается вовсе (`unattributedLoss`): ноль вместо пустоты у GPI
 * идёт с `dir: 'down'` и красится ЗЕЛЁНЫМ как «потерь нет».
 */
/*
 * Слагаемое потерь, которого у сети может не быть ВОВСЕ.
 *
 * 🔴 Три исхода, а не два, и путать их нельзя:
 *   'value'  — поле есть у ВСЕХ реплик, среднее осмысленно;
 *   'absent' — поля нет НИ У ОДНОЙ: потерь такого рода в сети не бывает, и это
 *              честный ноль, а не пропуск данных;
 *   'mixed'  — есть у части: набор неполон, считать по нему НЕЛЬЗЯ.
 *
 * Первая редакция писала `stationMean(...) ?? 0` и схлопывала 'mixed' в ноль —
 * то есть занижала потери на смешанном наборе молча. Это девятый рецидив
 * «метрики по неполному знаменателю» в проекте, и поймал его существующий тест
 * «набор из реплик с полем и без — отказ», а не рассуждение.
 */
type Optional = { kind: 'value'; v: number } | { kind: 'absent' } | { kind: 'mixed' };

function optionalStationMean(
  reps: RunResult[],
  id: string,
  pick: (s: RunResult['stations'][number]) => number | undefined,
): Optional {
  let present = 0;
  for (const r of reps) {
    const st = r.stations.find((s) => s.id === id);
    if (st !== undefined && pick(st) !== undefined) present++;
  }
  if (present === 0) return { kind: 'absent' };
  if (present !== reps.length) return { kind: 'mixed' };
  const v = stationMean(reps, id, pick);
  return v === null ? { kind: 'mixed' } : { kind: 'value', v };
}

function nodeLossPct(reps: RunResult[], id: string): number | null {
  const ab = optionalStationMean(reps, id, (s) => s.abandoned);
  const refused = optionalStationMean(reps, id, (s) => s.refusedIn);
  const dlq = optionalStationMean(reps, id, (s) => s.toDlq);
  if (ab.kind === 'mixed' || refused.kind === 'mixed' || dlq.kind === 'mixed') return null;
  // ни терпения, ни конечного входа, ни мёртвой очереди — потерь этого рода нет вовсе
  if (ab.kind === 'absent' && refused.kind === 'absent' && dlq.kind === 'absent') return null;
  const served = stationMean(reps, id, (s) => s.served);
  if (served === null) return null;
  const val = (o: Optional): number => (o.kind === 'value' ? o.v : 0);
  /*
   * 🔴 ЗНАМЕНАТЕЛЬ И ЧИСЛИТЕЛЬ РАЗНЫЕ, и это не описка.
   *
   * Предложено узлу = обслуженные + ушедшие не дождавшись + не принятые.
   * Потеряно = ушедшие + не принятые + погибшие в DLQ. Погибшие в DLQ узел УЖЕ
   * обслужил — они внутри `served`; сложи их ещё и в знаменатель, и одна и та же
   * заявка сосчиталась бы дважды, а доля потерь занизилась бы тем сильнее, чем
   * больше брака узел производит.
   */
  const offered = served + val(ab) + val(refused);
  const lost = val(ab) + val(refused) + val(dlq);
  if (offered <= 0) return null;
  /*
   * 🔴 АУДИТ: доля потерь доезжала до карты значением 164.1 %. `toDlq <= served`
   * НЕ инвариант: `served` растёт в момент СТАРТА обслуживания, `toDlq` — в момент
   * гибели, и у каждого свой оконный гейт. Заявка, начатая до прогрева и погибшая
   * в окне, попадает в числитель и не попадает в знаменатель. Дефект деградирует
   * непрерывно (99.57 % в соседнем окне), то есть правдоподобные 90-99 % пошли бы
   * незаметно.
   *
   * Клэмп здесь был бы ложью: «100 %» читается как «потеряли всё», хотя на деле
   * счётчики несопоставимы. Поэтому отказ с названной причиной — как везде в файле.
   */
  if (lost > offered) return null;
  return (lost / offered) * 100;
}

/**
 * 🔴 ПОТЕРИ, КОТОРЫХ ЭТА МЕТРИКА НЕ ВИДИТ (ревью, BLOCKER).
 *
 * `abandoned` появляется у ВСЕХ станций, стоит задать терпение где угодно в сети
 * (`sim.ts`, флаг общесетевой). Значит `lossPct` считался ЧИСЛОМ и уезжал на
 * карту, а предупреждение о неполноте печаталось только когда числа НЕТ. Замер
 * ревьюера: узел с `inputCap: 3` отдал `lossPct = 0.00056 %`, тогда как «мест
 * нет» получили 18 720 из 73 391 — **25.5 % спроса**; во второй сцене 35 % ушло в
 * DLQ при `lossPct = 0` у обоих узлов. У GPI `dir: 'down'`, и такой ноль красится
 * ЗЕЛЁНЫМ как «потерь нет».
 *
 * Поэтому: если прогон знает о потерях, которых движок не разложил по узлам
 * (отказ приёма, DLQ) — узловой процент НЕ ВЫГРУЖАЕТСЯ ВОВСЕ. Пустое поле с
 * названной причиной честнее правдоподобного нуля.
 */
function unattributedLoss(reps: RunResult[]): { dropped: number; dlq: number } | null {
  if (reps.length === 0) return null;
  /*
   * Ф54: часть `dropped` теперь РАЗЛОЖЕНА по узлам (`refusedIn`), и вычитать её
   * обязательно — иначе разложенная потеря продолжала бы запирать выгрузку у
   * всех, и работа движка пропала бы впустую.
   *
   * Вычитаем ПОРЕПЛИКАЦИОННО, а не «среднее минус среднее»: набор, где часть
   * реплик без поля, дал бы отрицательный остаток и молча открыл гейт.
   * Отрицательный остаток невозможен по построению (сумма отказов по узлам —
   * часть того же счётчика), но `Math.max` оставлен: если ЭТО равенство когда-то
   * нарушится, честнее показать 0 неразложенного и упасть на замке равенства
   * в `refused-in.test.ts`, чем уйти в минус и открыть гейт отрицательным числом.
   */
  const dropped = mean(reps.map((r) => {
    const attributed = r.stations.reduce((acc, s) => acc + (s.refusedIn ?? 0), 0);
    return Math.max(0, r.dropped - attributed);
  }));
  // Ф54-Б2: то же и для мёртвой очереди — вычитаем то, что названо по узлу-источнику
  const dlq = mean(reps.map((r) => {
    const attributed = r.stations.reduce((acc, s) => acc + (s.toDlq ?? 0), 0);
    return Math.max(0, r.dlqCount - attributed);
  }));
  return dropped > 0 || dlq > 0 ? { dropped, dlq } : null;
}

/**
 * Календарь модели против календаря бизнеса.
 *
 * 🔴 РЕВЬЮ (BLOCKER, обе оси): `hoursPerMonth` документирован как «часы, когда
 * система РАБОТАЕТ», а знаменатель всех замеров — модельное окно. Если ночь и
 * выходные УЖЕ смоделированы (расписание смен Ф50-Б2 или профиль спроса), смена
 * учитывается дважды. Замеры ревьюеров совпали: занижение ×3 и ×4.286 (=720/168)
 * по объёму и по ручным часам, без единого слова на экране.
 */
function modelHasCalendar(net: SandboxNet): string[] {
  const withShift = net.stations.filter((s) => s.staffing !== undefined).map((s) => s.id);
  const reasons: string[] = [];
  if (withShift.length > 0) reasons.push(`расписание смен у ${withShift.join(', ')}`);
  if (net.source.profile !== undefined) reasons.push('профиль спроса у источника (день/ночь)');
  const pooled = (net.resources ?? []).filter((r) => r.staffing !== undefined).map((r) => r.id);
  if (pooled.length > 0) reasons.push(`расписание людей: ${pooled.join(', ')}`);
  return reasons;
}

export interface BuildGpiMetricsArgs {
  net: SandboxNet;
  /** сырые репликации ТОГО прогона, который показан на экране */
  reps: RunResult[];
  meta: RunExportMeta;
  cal: GpiCalibration;
  slot: GpiMetricsSlot;
  /** метка времени замера; передаётся снаружи ради детерминизма модуля */
  measuredAt?: string;
}

/**
 * Собрать метрики узлов для патча. Чистая функция: те же репликации и та же
 * калибровка — тот же файл (замок «бит-в-бит» в тестах).
 *
 * Бросает при негодной калибровке и при пустом наборе репликаций: «собрать
 * метрики без замера» — это и есть тот самый правдоподобный экран.
 */
export function buildGpiMetrics(args: BuildGpiMetricsArgs): GpiMetricsPayload {
  const { net, reps, meta, cal, slot } = args;
  const err = calibrationError(cal);
  if (err !== null) throw new Error(`калибровка не задана — ${err}`);
  if (reps.length === 0) throw new Error('метрики без прогона не собираются: сначала прогон, потом выгрузка чисел');

  const upm = unitsPerMonth(cal);
  const ids = [...businessNodeIds(net)];
  const byNode: Record<string, GpiNodeMetrics> = {};
  const notMeasured: string[] = [];

  // Разнородный набор реплик отравляет ВСЕ величины, а не только потери
  const inconsistent = repsInconsistent(reps);

  const noVolume: string[] = [];
  const noLoss: string[] = [];
  const notManual: string[] = [];
  const noManualData: string[] = [];
  const noTime: string[] = [];
  const tooFew: string[] = [];
  const revisited: string[] = [];

  const unattributed = unattributedLoss(reps);
  const calendar = modelHasCalendar(net);
  // системный выход = сколько ЗАЯВОК бизнес пропускает; узловой объём считает ВИЗИТЫ
  const systemThroughput = mean(reps.map((r) => r.throughput));

  for (const id of ids) {
    const obs = nodeObservables(reps, id);

    /*
     * 🔴 УЗЕЛ, ДО КОТОРОГО НЕ ДОШЛА НИ ОДНА ЗАЯВКА (ревью, BLOCKER). Прежний гард
     * был мёртвым кодом: `Wq` нетронутой станции — это `meanOf([]) = 0`, а не
     * `undefined`, поэтому «время» = 0 + τ из конфига. Замер ревьюера: узел без
     * входящих рёбер уезжал на карту как «42 мин / операция» и «0 ч/мес ручного
     * труда» — работа, которой не было ни разу, выглядела измеренной.
     *
     * Тот же порог закрывает и «редкую ветку»: 19 наблюдений — не замер, а
     * анекдот, и глобальный признак «мерить не на чем» его не видит (он смотрит
     * на поток в Sink целиком).
     */
    if (inconsistent !== null) {
      byNode[id] = { time: null, volume: null, lossPct: null, manualHours: null, cost: null };
      continue;
    }
    const served = stationMean(reps, id, (s) => s.served) ?? 0;
    const abandoned = stationMean(reps, id, (s) => s.abandoned) ?? 0;
    if (obs === null || served + abandoned < GPI_NODE_MIN_OBSERVATIONS || !(obs.throughput > 0)) {
      byNode[id] = { time: null, volume: null, lossPct: null, manualHours: null, cost: null };
      if (obs === null) noVolume.push(id);
      else tooFew.push(`${id} (${Math.round(served + abandoned)})`);
      continue;
    }

    /*
     * ВРЕМЯ = ВРЕМЯ УСПЕШНОЙ ОПЕРАЦИИ (решение владельца 2026-08-13 по итогам
     * независимого аудита). Карточка GPI называется «Время / операция, мин», и
     * отвечать она обязана именно на этот вопрос.
     *
     * Формула: ожидание дождавшихся + фактическое время на приборе (включая
     * блокировку на выходе — заявка всё ещё в узле). ОБА слагаемых из ЗАМЕРА:
     * `Wq` — ряд ожиданий, обслуживание — интеграл занятости, делённый на число
     * обслуженных. Конфига здесь нет ни в одном слагаемом: прежний дефект
     * «полузамер» (BLOCKER-1 ревью шага 4м, время наполовину из настройки) не
     * возвращается.
     *
     * 🔴 ПОЧЕМУ НЕ ЗАКОН ЛИТТЛА. Обе прежние редакции отвечали не на тот вопрос.
     * Замер (сид 4242, окно 40 000, mu=1, эталон = Wq + фактическое обслуживание):
     *
     *   лямбда/терпение | ушли  | операция | L/выход  | L/вошедшие
     *   0.9 / 0.3       | 41 %  |  1.0402  | +18.4 %  |  -30.2 %
     *   1.6 / 0.3       | 56 %  |  1.0722  | +32.7 %  |  -41.8 %
     *   2.5 / 0.2       | 68 %  |  1.0534  | +38.7 %  |  -56.2 %
     *   3.0 / 0.1       | 74 %  |  1.0213  | +26.2 %  |  -66.6 %
     *   без терпения    |  0 %  | 15.0287  |  -0.0 %  |   -0.0 %
     *
     * `L/выход` смешивал популяции (числитель — все, знаменатель — выжившие) и
     * завышал; `L/вошедшие` честен как величина, но ЗАНИЖАЛ до 66 %, то есть
     * закрашивал узкое место — ошибка в опасную сторону. Без уходов все три
     * формулы совпадают до знака.
     *
     * ГРАНИЦА, названная вслух: это метрика ПО ДОЖДАВШИМСЯ. Тот, кто ушёл не
     * дождавшись, в неё не входит, и при большом нетерпении узел выглядит
     * быстрее, чем его переживает клиент. Строка об этом — в `notMeasured`.
     */
    const wq = stationMean(reps, id, (s) => s.Wq);
    const windowLen = mean(reps.map((r) => r.windowLen));
    // фактическое обслуживание на ОДНУ обслуженную заявку; busyServers уже включает блокировку
    /*
     * 🔴 АУДИТ: у узла с `served = 0` на карту уезжало «10.3 мин / операция» —
     * среднее ожидание тех, кто УШЁЛ, ни один из которых операции не получил.
     * Порог наблюдений это пропускал: 55 ушедших — тоже наблюдения.
     */
    const svcPerServed = served > 0 ? (obs.busyServers * windowLen) / served : null;
    const time = wq === null || svcPerServed === null ? null : (wq + svcPerServed) * cal.minutesPerUnit;
    const volume = obs.throughput * upm;
    // визиты против заявок: петля возврата делает узловой объём больше системного
    if (systemThroughput > 0 && obs.throughput > systemThroughput * 1.02) revisited.push(id);

    // потери: только там, где движок относит их к узлу И нет неразложенных потерь
    const lossPct = unattributed === null ? nodeLossPct(reps, id) : null;
    if (lossPct === null) noLoss.push(id);

    let manualHours: number | null = null;
    if (net.business?.[id]?.manual === true) {
      // занятость включает БЛОКИРОВКУ: человек, держащий готовую работу перед закрытой
      // дверью, занят. Раньше «свои приборы» её теряли, а пул — нет: замер ревьюера
      // дал 105.6 против 168.0 ч/мес на одной и той же физике
      manualHours = obs.busyServers * cal.hoursPerMonth;
    } else {
      notManual.push(id);
    }

    const fin = (x: number | null): number | null => (x === null || !Number.isFinite(x) ? null : x);
    byNode[id] = {
      time: orNull(fin(time)), volume: orNull(fin(volume)), lossPct: orNull(fin(lossPct)),
      manualHours: orNull(fin(manualHours)), cost: null,
    };
    if (byNode[id]!.time === null) noTime.push(id);
  }

  if (tooFew.length > 0) {
    notMeasured.push(
      `узлы без чисел (наблюдений меньше ${GPI_NODE_MIN_OBSERVATIONS}): ${tooFew.join(', ')} — по такой горстке нельзя судить ни о времени, ни о загрузке; узел с НУЛЁМ заявок раньше получал время из настройки модели и выглядел измеренным`,
    );
  }
  if (calendar.length > 0) {
    notMeasured.push(
      `⚠ КАЛЕНДАРЬ УЖЕ В МОДЕЛИ (${calendar.join('; ')}): «часов в месяце» здесь обязано быть КАЛЕНДАРНЫМ числом (для месяца ≈720), иначе смена учтётся дважды и «/мес» занижается в разы`,
    );
  }
  if (unattributed !== null) {
    notMeasured.push(
      `потери НЕ выгружены ни у одного узла: в прогоне остались потери, которые движок не смог назвать по узлу — отказ, где отказал не узел, а развилка или дорога: ${unattributed.dropped.toFixed(1)}/репл.; гибель, ушедшая в мёртвую очередь с дороги: ${unattributed.dlq.toFixed(1)}/репл. Узловой процент показал бы «почти ноль» там, где теряется заметная доля спроса`,
    );
  }
  if (revisited.length > 0) {
    notMeasured.push(
      `объём у ${revisited.join(', ')} — это ВИЗИТЫ, а не заявки: через узел проходят повторные заходы (возврат на доработку), поэтому число больше, чем заявок у бизнеса (${roundForGpi(systemThroughput * upm)} шт/мес)`,
    );
  }
  if (inconsistent !== null) {
    notMeasured.push(`числа не выгружены НИ У ОДНОГО узла: ${inconsistent}`);
  }
  if (noTime.length > 0) {
    notMeasured.push(`время не измерено у ${noTime.join(', ')}: закон Литтла не дал конечного числа (проверьте калибровку и поток через узел)`);
  }
  if (noVolume.length > 0) {
    notMeasured.push(
      `объём не измерен у ${noVolume.join(', ')}: прогон без ряда телеметрии — объём считается по РЕАЛЬНОМУ выходу узла, а не по «взято в обслуживание»`,
    );
  }
  if (noLoss.length > 0 && unattributed === null) {
    notMeasured.push(
      `потери не измерены у ${noLoss.join(', ')}: в этой сети нет ни одного вида потерь, который движок относит к узлу (уход не дождавшись, отказ «мест нет», гибель в мёртвой очереди). Пусто здесь означает «неизвестно», а не «потерь нет»`,
    );
  }
  if (notManual.length > 0) {
    notMeasured.push(
      `ручные часы не выгружены у ${notManual.join(', ')}: не отмечено «работу делают люди» — прибор модели это и оператор, и бот, и различить их движок не может`,
    );
  }
  if (noManualData.length > 0) {
    notMeasured.push(`ручные часы не измерены у ${noManualData.join(', ')}: загрузка узла не определена (общий пул людей без данных)`);
  }
  notMeasured.push('деньги (₾/мес) не выгружаются: ставки модели условные, у GPI — настоящие лари; решение владельца');
  notMeasured.push(
    'время — это длительность УСПЕШНОЙ операции (ожидание дождавшихся + фактическое время на приборе, оба из замера). Метрика ПО ДОЖДАВШИМСЯ: тот, кто ушёл не дождавшись, в неё не входит, поэтому при большом нетерпении узел выглядит быстрее, чем его переживает клиент',
  );

  const calibration = { ...cal, unitsPerMonth: upm };
  const provenance: GpiMetricsProvenance = {
    tool: 'ops-architect',
    engineVersion: ENGINE_VERSION,
    netHash: hashNetwork(toNetworkCfg(net)),
    seed: meta.seed,
    replications: reps.length,
    warmup: meta.warmup,
    horizon: meta.horizon,
    ...(meta.telemetryBucket !== undefined ? { telemetryBucket: meta.telemetryBucket } : {}),
    ...(meta.source !== undefined ? { source: meta.source } : {}),
    ...(args.measuredAt !== undefined ? { measuredAt: args.measuredAt } : {}),
  };

  return {
    slot,
    calibration,
    provenance,
    provenanceLine: provenanceLine(provenance, calibration),
    byNode,
    notMeasured,
  };
}

/**
 * ПОЧЕМУ ЧИСЕЛ НЕ БУДЕТ — чистой функцией, а не условием внутри JSX.
 *
 * 🔴 Урок Ф52, повторённый здесь до того, как он стоил дефекта: текст отказа,
 * живущий в разметке, не проверяется ничем — панель может печатать «числа
 * поедут» над файлом без чисел, и ни один тест не покраснеет.
 *
 * Три отказа, и каждый называет ПРИЧИНУ:
 *  • прогона нет (или сеть правилась — стор ставит `result: null`): числа о
 *    другой сети хуже отсутствия чисел;
 *  • калибровка не введена или негодна (умолчания нет — см. шапку файла);
 *  • «мерить не на чем» (`scarce`): выгрузить замер, о котором инструмент сам
 *    говорит «наблюдений мало», значит отправить шум на карту руководителя —
 *    а места под такую пометку у GPI нет.
 *
 * `null` — препятствий нет, числа можно собирать.
 */
export function metricsBlockReason(args: {
  /** есть ли свежий результат прогона (у стора `result !== null`) */
  hasResult: boolean;
  /** признак «мерить не на чем» из результата прогона */
  scarce: { observed: number; perReplication: number; threshold: number } | null;
  /** сырые строки полей калибровки — пустая строка = поле не заполнено */
  raw: { minutesPerUnit: string; hoursPerMonth: string };
}): string | null {
  if (!args.hasResult) return 'прогона нет или сеть правилась после него — нажмите ▶ Прогон';
  if (args.raw.minutesPerUnit.trim() === '' || args.raw.hoursPerMonth.trim() === '') {
    return 'калибровка не задана — введите «1 ед. модели = … мин» и «часов в месяце»';
  }
  const err = calibrationError({
    minutesPerUnit: parseCalibrationField(args.raw.minutesPerUnit),
    hoursPerMonth: parseCalibrationField(args.raw.hoursPerMonth),
  });
  if (err !== null) return err;
  if (args.scarce !== null) {
    return `мерить не на чем: дошло ${args.scarce.observed} (${args.scarce.perReplication.toFixed(1)}/репл. при пороге ${args.scarce.threshold}) — увеличьте окно или репликации`;
  }
  return null;
}

/**
 * Строка провенанса для человека — ОДНА функция на экран конструктора и на
 * подпись в GPI, чтобы «каким прогоном получено» звучало одинаково в двух
 * продуктах.
 */
export function provenanceLine(p: GpiMetricsProvenance, cal: GpiMetricsPayload['calibration']): string {
  const parts = [
    `конструктор (движок ${p.engineVersion})`,
    `сид ${p.seed}`,
    `окно ${p.horizon}`,
    `прогрев ${p.warmup}`,
    `репликаций ${p.replications}`,
    `1 ед. модели = ${cal.minutesPerUnit} мин`,
    `${cal.hoursPerMonth} ч/мес`,
    `сеть ${p.netHash}`,
  ];
  if (p.measuredAt !== undefined) parts.push(`замер ${p.measuredAt}`);
  return parts.join(' · ');
}
