/**
 * Ф31 — запасы: страховой запас, два уровня сервиса, случайный лид-тайм.
 *
 * Третий предмет инструмента (после очередей и SPC), и у него своя физика.
 * В очереди буфер — это МЕСТО, где ждут; здесь запас — это ВЕЩЬ, которая стоит
 * денег каждый день и кончается в самый неудачный момент.
 *
 * Главный концептуальный разрыв, которого в проекте не было нигде:
 * **CSL ≠ fill rate.** Одна и та же политика даёт «уровень сервиса 92.1%» и
 * «уровень сервиса 99.75%» — смотря что называть сервисом. Первое — доля циклов
 * без дефицита, второе — доля спроса, отгруженная с полки. Формулировка
 * «сервис 95%» без уточнения — неопределённая постановка, и на ней ломаются
 * реальные контракты, а не только учебные задачи.
 *
 * ЭТАЛОН: всё здесь — замкнутые формы, DES не участвует. Поэтому риск
 * расхождения с движком равен нулю по построению.
 */
import { normCdf } from './spc.js';
import { normInv } from './newsvendor.js';

/** Плотность стандартной нормали φ(z). */
export function normPdf(z: number): number {
  return Math.exp(-(z * z) / 2) / Math.sqrt(2 * Math.PI);
}

/**
 * Функция потерь стандартной нормали: `L(z) = φ(z) − z·(1−Φ(z))`.
 *
 * Смысл: ожидаемая нехватка (в единицах σ) при уровне запаса z сигм над средним.
 * Она и есть мост между «как часто не хватит» и «сколько именно не хватит» —
 * то есть между CSL и fill rate.
 *
 * Три независимых маршрута сверки (анти-циркулярность):
 * тождество `L(−z) = L(z) + z` · производная `dL/dz = −(1−Φ(z))` ·
 * закрытая форма `L(0) = 1/√(2π) = 0.398942`.
 */
export function stdNormalLoss(z: number): number {
  if (!Number.isFinite(z)) throw new Error(`stdNormalLoss: z должно быть конечным, получено ${z}`);
  /**
   * На дальнем хвосте `φ(z)` и `z·(1−Φ(z))` почти равны, и прямая разность теряет
   * все значащие цифры: замер ревью дал `L(8) = −2.77e−16` — отрицательную
   * «ожидаемую нехватку», из-за которой fill rate вылезал выше единицы. Поэтому
   * при z ≥ 6 берём асимптотику, без вычитания близких величин.
   *
   * 🔴 Аудит 15.09: здесь стоял ряд `φ(z)·(1/z − 1/z³ + 3/z⁵)` — это разложение
   * ХВОСТА `1−Φ(z)` (отношение Миллса), а не функции потерь. Проверка: при z=6
   * он давал 9.8686e−10, тогда как сам хвост `1−Φ(6)` = 9.8659e−10 — то есть
   * функция потерь возвращала хвост. Завышение ровно в ≈z раз (6.3× при z=6,
   * 12.2× при z=12) и СКАЧОК ВВЕРХ на стыке: L(5.99)=1.57e−10 → L(6)=9.87e−10,
   * хотя L обязана убывать — именно на её монотонности стоит бисекция в
   * `safetyStockForFillRate`.
   *
   * Верный ряд получается подстановкой того же разложения Миллса в L = φ − z·Q:
   * `L(z) ≈ φ(z)·(1/z² − 3/z⁴ + 15/z⁶ − 105/z⁸ + 945/z¹⁰)`.
   * 🔴 Аудит 15.09, второй круг: прежние числа этой строки («z=6 → 1.563495e−10
   * против 1.563570e−10, 0.005 %») НЕ ВОСПРОИЗВОДЯТСЯ — значения 1.563495e−10 код
   * не выдаёт ни на одной ветви. Пересчитано двумя независимыми маршрутами
   * (erfc-эталон и квадратура ∫₀^∞ u·e^(−zu−u²/2) du, сошлись в 8 знаках):
   *   z=6:  ряд 1.5637852e−10 против точного 1.5635698e−10 → +0.0138 %
   *   z=7:  ряд 1.7603806e−13 против точного 1.7603260e−13 → +0.0031 %
   *   z=8:  ряд 7.5503262e−17 против точного 7.5502624e−17 → +0.0008 %
   * То есть ряд ЗАВЫШАЕТ, и точность растёт с z — вывод прежней строки верен,
   * а её числа были не из этого кода.
   *
   * Тесты этого не ловили, потому что останавливались ровно перед веткой:
   * монотонность проверялась до z=5, таблица значений — до z=3.
   */
  if (z >= 6) {
    const iz2 = 1 / (z * z);
    return normPdf(z) * (iz2 - 3 * iz2 ** 2 + 15 * iz2 ** 3 - 105 * iz2 ** 4 + 945 * iz2 ** 5);
  }
  return normPdf(z) - z * (1 - normCdf(z));
}

/**
 * СКО спроса за время поставки при СЛУЧАЙНОМ лид-тайме:
 * `σ_DDLT = √(L̄·σ_D² + D̄²·σ_L²)`.
 *
 * Второе слагаемое — то, что забывают. При D̄=100/день, σ_D=20, L̄=9, σ_L=3 оно
 * даёт 90 000 против 3 600 у первого: игнорирование разброса СРОКА занижает
 * страховой запас в 5.1 раза. Причина видна прямо в формуле — σ_L входит
 * умноженной на средний спрос, а он обычно много больше собственного разброса.
 */
export function sigmaDDLT(leadMean: number, sigmaDemand: number, demandMean: number, sigmaLead = 0): number {
  if (!(leadMean >= 0) || !(sigmaDemand >= 0) || !(sigmaLead >= 0)) {
    throw new Error('sigmaDDLT: L̄, σ_D и σ_L должны быть ≥0');
  }
  if (!Number.isFinite(demandMean)) throw new Error('sigmaDDLT: D̄ должно быть конечным');
  return Math.sqrt(leadMean * sigmaDemand * sigmaDemand + demandMean * demandMean * sigmaLead * sigmaLead);
}

/** Страховой запас под заданный z: `SS = z·σ_DDLT`. */
export function safetyStock(z: number, sigma: number): number {
  if (!(sigma >= 0)) throw new Error('safetyStock: σ_DDLT должно быть ≥0');
  return z * sigma;
}

/**
 * Уровень сервиса ПО ЦИКЛАМ: доля циклов пополнения, прошедших без дефицита.
 * Считает СОБЫТИЯ («не хватило хотя бы раз»), а не количество.
 */
export function cycleServiceLevel(z: number): number {
  return normCdf(z);
}

/** Обратная к CSL: сколько сигм нужно, чтобы доля циклов без дефицита была `csl`. */
export function zForCycleServiceLevel(csl: number): number {
  if (!(csl > 0 && csl < 1)) throw new Error(`zForCycleServiceLevel: CSL должен быть в (0,1), получено ${csl}`);
  return normInv(csl);
}

/** Ожидаемая нехватка за цикл (в штуках): `ESC = σ_DDLT·L(z)`. */
export function expectedShortagePerCycle(ss: number, sigma: number): number {
  if (!(sigma > 0)) return Math.max(0, -ss);
  return sigma * stdNormalLoss(ss / sigma);
}

/**
 * Уровень сервиса ПО ОБЪЁМУ: доля спроса, отгруженная сразу.
 * `fill rate = 1 − σ_DDLT·L(z)/Q`.
 *
 * Он почти всегда ВЫШЕ CSL, и разрыв тем больше, чем крупнее партия Q: редкий
 * дефицит в конце длинного цикла портит «долю циклов» целиком, а «долю спроса» —
 * лишь чуть-чуть. Именно поэтому спор «у нас сервис 92 или 99.75» — не спор о
 * фактах, а спор об определении.
 */
export function fillRate(ss: number, sigma: number, orderQty: number): number {
  if (!(orderQty > 0)) throw new Error('fillRate: размер заказа Q должен быть > 0');
  return 1 - expectedShortagePerCycle(ss, sigma) / orderQty;
}

/**
 * Обратная к fill rate — бисекцией, потому что закрытой формы нет: L(z) монотонно
 * убывает, поэтому корень единственный.
 *
 * Границы поиска расширяются вниз СОЗНАТЕЛЬНО: требуемый fill rate может быть
 * достижим и при ОТРИЦАТЕЛЬНОМ страховом запасе (при большой партии дефицит
 * размазывается по большому объёму), и обрезать это нулём значило бы врать про
 * минимально необходимый запас.
 */
export function safetyStockForFillRate(target: number, sigma: number, orderQty: number): number {
  if (!(target > 0 && target < 1)) throw new Error(`safetyStockForFillRate: цель должна быть в (0,1), получено ${target}`);
  if (!(orderQty > 0)) throw new Error('safetyStockForFillRate: размер заказа Q должен быть > 0');
  if (!(sigma > 0)) return 0;
  /**
   * Границы РАСШИРЯЮТСЯ, а не фиксируются: при крупной партии требуемый fill rate
   * достигается и при сильно отрицательном запасе, и жёсткие ±10σ отдавали саму
   * границу за «минимум» (замер ревью: target=0.95, Q=200000 → возвращалось
   * −7071 при фактическом ответе ≈ −10000). Молча вернуть границу поиска — то же
   * самое, что соврать про минимально необходимый запас.
   */
  let lo = -10 * sigma;
  let hi = 10 * sigma;
  for (let k = 0; k < 60 && fillRate(lo, sigma, orderQty) >= target; k++) lo *= 2;
  for (let k = 0; k < 60 && fillRate(hi, sigma, orderQty) < target; k++) hi *= 2;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (fillRate(mid, sigma, orderQty) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * Чувствительность суммарных затрат EOQ к промаху по размеру заказа:
 * `TC(Q)/TC(Q*) = ½·(Q/Q* + Q* / Q)`.
 *
 * ⚠ Пробел в `Q* / Q` не косметика: без него получается последовательность,
 * закрывающая блочный комментарий прямо посреди формулы, и файл перестаёт
 * парситься. Тот же класс, что `*` со слэшем в CSS-комментарии.
 *
 * Урок, который эта формула несёт, противоположен интуиции: кривая ПЛОСКАЯ.
 * Ошибка вдвое (в любую сторону!) стоит 25% затрат, ошибка на 20% — 1.7%.
 * То есть точность расчёта EOQ почти никогда не является узким местом, а вот
 * точность оценки спроса и срока — является (см. `sigmaDDLT`).
 */
export function eoqCostRatio(q: number, qStar: number): number {
  if (!(q > 0) || !(qStar > 0)) throw new Error('eoqCostRatio: Q и Q* должны быть > 0');
  return 0.5 * (q / qStar + qStar / q);
}

export interface InventoryPolicy {
  /** средний спрос за период */
  demandMean: number;
  sigmaDemand: number;
  leadMean: number;
  sigmaLead: number;
  /** размер партии */
  orderQty: number;
  /** страховой запас */
  safetyStock: number;
}

export interface ServiceLevels {
  sigmaDDLT: number;
  z: number;
  /** доля циклов без дефицита */
  cycleServiceLevel: number;
  /** ожидаемая нехватка за цикл, штук */
  expectedShortage: number;
  /** доля спроса, отгруженная сразу */
  fillRate: number;
  /** точка перезаказа: спрос за время поставки + страховой запас */
  reorderPoint: number;
}

/**
 * Оба уровня сервиса из ОДНОЙ политики — центральная функция фазы.
 *
 * Возвращает их вместе намеренно: пока они считаются по отдельности, разрыв
 * между ними невидим, а он и есть предмет урока.
 */
export function serviceLevels(p: InventoryPolicy): ServiceLevels {
  const sigma = sigmaDDLT(p.leadMean, p.sigmaDemand, p.demandMean, p.sigmaLead);
  const z = sigma > 0 ? p.safetyStock / sigma : Number.POSITIVE_INFINITY;
  const esc = expectedShortagePerCycle(p.safetyStock, sigma);
  return {
    sigmaDDLT: sigma,
    z,
    cycleServiceLevel: sigma > 0 ? cycleServiceLevel(z) : 1,
    expectedShortage: esc,
    // ВЫЗОВ, а не копия формулы: дубль обходил проверку `Q > 0` и при Q=0 молча
    // отдавал −Infinity, а при Q<0 — fill rate больше единицы (ревью, MED-10)
    fillRate: fillRate(p.safetyStock, sigma, p.orderQty),
    reorderPoint: p.demandMean * p.leadMean + p.safetyStock,
  };
}
