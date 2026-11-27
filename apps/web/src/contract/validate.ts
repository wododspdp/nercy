/**
 * Checks the SHAPE of a model package against the contract `contract/package.schema.json` (JSON Schema 2020-12).
 * Meaning (shares, reachability, load, a parameter without a source…) is the linter's job, not the schema's.
 *
 * The schema is the single source: an agent gets the same file the engine checks, a divergence is impossible.
 * The output is machine-readable: a path (JSON Pointer), the schema keyword, a text; no prose to parse.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import schema from '../../../../contract/package.schema.json';

export const CONTRACT_VERSION = '1.0.0';

export interface ContractError {
  /** JSON Pointer to the package node, e.g. `/parameters/S2.serviceCv/status` */
  path: string;
  /** the schema keyword the node violates (`required`, `const`, `enum`, `type`, …) */
  keyword: string;
  /** for `required` — which field is missing; for `additionalProperties` — the extra field */
  field?: string;
  text: string;
}

export type ContractCheck = { ok: true } | { ok: false; errors: ContractError[] };

/** ISO 8601 date-time with a zone (as `toISOString` writes it); ajv without ajv-formats does not check the format. */
const DATE_TIME = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

let compiled: ValidateFunction | null = null;
function validator(): ValidateFunction {
  if (compiled) return compiled;
  // strictRequired is off: conditional `required` in if/then refer to fields described one level up — a legitimate schema
  // technique; the rest of the strictness (unknown keywords, types) is on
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

/** Checks the package shape. The order of errors follows the schema (deterministic). */
export function checkPackageShape(pkg: unknown): ContractCheck {
  const v = validator();
  if (v(pkg)) return { ok: true };
  return { ok: false, errors: (v.errors ?? []).map(toError) };
}
