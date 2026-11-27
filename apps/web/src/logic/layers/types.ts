/**
 * СЛОИ ПРОЕКТИРОВЩИКА — контракт (Ф-П2, docs/plans/designer-layers.md).
 *
 * Система = граф `SandboxNet` + слои + реестр рисков. Характеристика слоя
 * хранится РЯДОМ с графом, по ключу «система + слой + id узла/ребра», а не
 * внутри узла: движок DES и его тесты о слоях не знают.
 *
 * Логика слоёв — чистые функции без DOM и стора: их тестируют без браузера,
 * а UI (кольца, карточки, секции инспектора) только читает их ответы.
 */
import type { SandboxNet } from '../sandbox.js';
import type { EconomicsSpec } from '../economics.js';

/** Фаза 10: + «Системы» (паспорта систем, интерфейсы потока данных) */
export type LayerId = 'flow' | 'finance' | 'opsec' | 'monitoring' | 'cyber' | 'legal' | 'systems' | 'people';

/**
 * Пространство значений рядом с графом: слой ИЛИ `vars` — вводы переменных
 * (logic/vars). Одно хранилище и один жизненный цикл (💾/📂, откат, черновик,
 * отсечение пропавших целей) для слоёв и переменных — без второй копии.
 */
/** Фаза 11: + «registry» — реестр находок (не слой, как и vars) */
/** + «loops» — замеры знаков петель (знак вместе с условием замера, план §5) */
/**
 * + «lenses» (И5, владелец 06.11: «у одной ноды разный набор слоёв»): в каких слоях
 * узел. Запись узла `{ слой: false }` — узел НЕ в слое; нет записи/поля — в слое
 * (как было до И5: все узлы во всех слоях).
 */
export type ValueNs = LayerId | 'vars' | 'registry' | 'loops' | 'lenses';
/** И5: id бокового узла (`side:<n>`, пространство `lenses`). Здесь — лист без импортов: system.ts не может тянуть реестр слоёв (цикл). */
export const SIDE_PREFIX = 'side:';
export const isSideId = (id: string): boolean => id.startsWith(SIDE_PREFIX);
export const VALUE_NAMESPACES: readonly ValueNs[] = ['flow', 'finance', 'opsec', 'monitoring', 'cyber', 'legal', 'systems', 'people', 'vars', 'registry', 'loops', 'lenses'];

/** На что вешается характеристика слоя. */
export type TargetKind = 'node' | 'edge';

/**
 * Состояние слоя на узле. Слои в одно число НЕ сводятся (разные единицы),
 * поэтому общим у них есть только эта шкала.
 * `none` — данных нет (нет прогона, не заполнено): это не «зелёный».
 */
export type Zone = 'none' | 'ok' | 'warn' | 'red';

/** Значения одного слоя на одном узле/ребре. Схема полей — у каждого слоя своя. */
export type LayerFields = Record<string, number | string | boolean | null>;

/**
 * Хранилище слоёв: ключ `layerKey(systemId, layerId, targetId)` → поля.
 * Плоская карта, а не вложенная: так её 1:1 кладёт Dexie (PK = key).
 */
export type LayerValues = Record<string, LayerFields>;

/**
 * Каждая часть кодируется (`encodeURIComponent`): `|` внутри имени системы или
 * id узла становится `%7C`, и ключ разбирается однозначно. Без кодирования
 * система `a` читала ключи системы `a|flow|x` как свои (находка ревью Ф-П2).
 */
export function layerKey(systemId: string, layer: ValueNs, targetId: string): string {
  return `${encodeURIComponent(systemId)}|${layer}|${encodeURIComponent(targetId)}`;
}

/** Метрики станции из прогона — ровно то, что слоям нужно (без зависимости от стора). */
export interface StationMetrics {
  id: string;
  /** У3: причины ожидания (доли площади очереди) и доля прибывших вне смены — из прогона */
  waitCause?: { offShift: number; busy: number; blocked: number; other: number; asset?: number };
  arrivedOffShift?: number;
  rho: number;
  lq: number;
  wq: number;
  served: number;
  abandoned?: number;
}

/** Всё, что слой видит. Собирается из sandbox-store одним селектором. */
export interface LayerInput {
  systemId: string;
  net: SandboxNet;
  /** null — прогона нет: зоны, зависящие от прогона, обязаны вернуть `none` */
  stations: StationMetrics[] | null;
  /** слой «Люди»: загрузка каждого человека пула из прогона; нет прогона — null/undefined */
  resources?: Array<{ id: string; utilization: number }> | null;
  /** узкое место по агрегатам (`result.agreement.byAggregate`) */
  bottleneckId: string | null;
  /** длительность окна наблюдения прогона (для перевода «в единицу времени») */
  window: number | null;
  economics: EconomicsSpec;
  values: LayerValues;
  config: LayersConfig;
  /** Фаза 10: поля слоёв из переменных (узел → поля) и ошибки привязки — громко в сводке */
  bound?: { finance: Record<string, Partial<Record<'unitCost' | 'delayCostRate' | 'failureCost', number>>>; errors: string[] };
  /**
   * UX-аудит 07.11: цены не заданы — у узлов нет своих, экономика учебная по умолчанию. Ставит Проектировщик
   * (`pricesSet`); тогда «Деньги» говорят «цены не заданы» вместо учебных сумм. Без поля — как раньше.
   */
  noPrices?: boolean;
}

/** Цифра для карточки слоя. `value` уже отформатирован — единицы у слоёв разные. */
export interface LayerFigure {
  label: string;
  value: string;
}

/**
 * Пороги — В КОНФИГЕ, не в коде функций. Красная зона — функция слоя,
 * но числа, по которым она режет, задаёт конфиг.
 */
export interface LayersConfig {
  /** режим «Все слои»: сколько слоёв в красной зоне делают узел ключевым */
  keyNodeMinRed: number;
  flow: { rhoRed: number; rhoWarn: number };
  finance: { topShare: number };
  /**
   * Слой «Люди»: `switchPenalty[k-1]` — доля времени, теряемая при k различных процессах
   * (таблица Вайнберга); `loadRed` — порог загрузки после штрафа; `maxProcesses` — сверх — «внимание».
   */
  people: { switchPenalty: number[]; loadRed: number; maxProcesses: number };
  /**
   * Фаза 10 (ревью HIGH): единица времени МОДЕЛИ (время DES безразмерно) — для
   * пересчёта переменных «деньги/ч» в цену задержки «за единицу времени модели».
   */
  modelTimeUnit?: string;
}

/** Описание слоя в реестре (логическая часть; UI-часть — в components/designer). */
export interface LayerDef {
  id: LayerId;
  name: string;
  /** цвет карточки и отметки слоя (CSS-значение) */
  color: string;
  /** этапы учебного пути (1..13, аудит §4.2) */
  stages: number[];
  /** `soon` — слот есть, но выключен и помечен «скоро» */
  status: 'active' | 'soon';
  /** на что слой вешает характеристики */
  targets: TargetKind[];
  /** 2–3 ключевые цифры для карточки */
  summary: (input: LayerInput) => LayerFigure[];
  /** состояние слоя на узле */
  zone: (input: LayerInput, targetId: string) => Zone;
  /**
   * Есть ли у слоя данные в этой модели. false — слой нейтральный: зона `none` (серый)
   * и в порог/выбор ключевых узлов не входит (решение владельца 29.09). Нет поля — данные есть.
   */
  hasData?: (input: LayerInput) => boolean;
}
