/**
 * П1 шаг 1.1: проверка ФОРМЫ «Пакета модели» по контракту `contract/package.schema.json` (JSON Schema 2020-12).
 * Смысл (доли, достижимость, загрузка, параметр без источника…) — дело линтера (шаг 1.3), не схемы.
 *
 * Схема — единственный источник: агент получает тот же файл, что проверяет движок, расхождение невозможно.
 * Вывод — машинный: путь (JSON Pointer), ключевое слово схемы, текст; никакой прозы, которую надо парсить.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import schema from '../../../../contract/package.schema.json';

export const CONTRACT_VERSION = '1.0.0';

export interface ContractError {
  /** JSON Pointer к узлу пакета, напр. `/parameters/S2.serviceCv/status` */
  path: string;
  /** ключевое слово схемы, нарушенное узлом (`required`, `const`, `enum`, `type`, …) */
  keyword: string;
  /** для `required` — какого поля нет; для `additionalProperties` — лишнее поле */
  field?: string;
  text: string;
}

export type ContractCheck = { ok: true } | { ok: false; errors: ContractError[] };

/** ISO 8601 дата-время с зоной (как пишет `toISOString`); ajv без ajv-formats формат не проверяет. */
const DATE_TIME = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

let compiled: ValidateFunction | null = null;
function validator(): ValidateFunction {
  if (compiled) return compiled;
  // strictRequired выключен: условные `required` в if/then ссылаются на поля, описанные уровнем выше, — законный приём
  // схемы; остальная строгость (неизвестные ключевые слова, типы) включена
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  ajv.addFormat('date-time', DATE_TIME);
  compiled = ajv.compile(schema);
  return compiled;
}

function toError(e: ErrorObject): ContractError {
  const p = e.params as { missingProperty?: string; additionalProperty?: string };
  const field = p.missingProperty ?? p.additionalProperty;
  return {
    path: e.instancePath === '' ? '/' : e.instancePath,
    keyword: e.keyword,
    ...(field !== undefined ? { field } : {}),
    text: e.message ?? e.keyword,
  };
}

/** Проверка формы пакета. Порядок ошибок — как у схемы (детерминирован). */
export function checkPackageShape(pkg: unknown): ContractCheck {
  const v = validator();
  if (v(pkg)) return { ok: true };
  return { ok: false, errors: (v.errors ?? []).map(toError) };
}
