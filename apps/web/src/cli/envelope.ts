/**
 * Shared output envelope `{status, code, meta, errors[], warnings[], result?}` (contract/output.schema.json).
 * Extracted from `ops-more.ts` so that the older commands (`ops-run.ts`) build the same envelope without an import cycle.
 *
 * `status`: ok · invalid (input rejected) · refused (input valid, cannot compute) · error (arguments, unreadable file).
 * `code` = process exit code: 0 / 1 / 1 / 2; 3 — the result was not written (no envelope).
 */
import { ENGINE_VERSION } from '@ops/core';
import { CONTRACT_VERSION } from '../contract/validate.js';
import type { OpsRunDoc } from './ops-run.js';

export type OpsStatus = 'ok' | 'invalid' | 'refused' | 'error';
/** envelope finding: the linter uses its L0xx code; everything else uses E_* (path `/` means the whole input) */
export interface OpsIssue { code: string; level: 'error' | 'warn'; path: string; text: string; hint?: string; paramId?: string }
export interface OpsDoc<R = unknown> {
  status: OpsStatus;
  code: 0 | 1 | 2 | 3;
  meta: { tool: string; engine: string; contract: string } & Record<string, unknown>;
  errors: OpsIssue[];
  warnings: OpsIssue[];
  result?: R;
}

const CODE_OF: Record<OpsStatus, 0 | 1 | 2> = { ok: 0, invalid: 1, refused: 1, error: 2 };

export function opsMeta(tool: string, extra: Record<string, unknown> = {}): OpsDoc['meta'] {
  return { tool: `ops ${tool}`, engine: ENGINE_VERSION, contract: CONTRACT_VERSION, ...extra };
}

export function envelope<R>(status: OpsStatus, meta: OpsDoc['meta'], errors: OpsIssue[], warnings: OpsIssue[] = [], result?: R): OpsDoc<R> {
  return { status, code: CODE_OF[status], meta, errors, warnings, ...(result !== undefined ? { result } : {}) };
}

export const issue = (code: string, text: string, path = '/', hint?: string): OpsIssue => ({ code, level: 'error', path, text, ...(hint !== undefined ? { hint } : {}) });
export const warnIssue = (code: string, text: string, path = '/'): OpsIssue => ({ code, level: 'warn', path, text });

/**
 * `opsRunScene` refusal → envelope. Linter findings (L005/L006, package shape) pass through as is; other error
 * strings become `E_MODEL` (schema check / import); run `args` (the store rejected R/window) become `E_ARGS`.
 */
export function fromRunRefusal(tool: string, run: { code: 0 | 1 | 2; doc: OpsRunDoc }): OpsDoc {
  const meta = opsMeta(tool, { ...run.doc.meta, tool: `ops ${tool}` });
  const warnings = (run.doc.warnings ?? []) as OpsIssue[];
  if (run.code === 2) return envelope('error', meta, (run.doc.errors ?? []).map((e) => issue('E_ARGS', e)), warnings);
  const errors: OpsIssue[] = run.doc.issues !== undefined && run.doc.issues.length > 0
    ? run.doc.issues as OpsIssue[]
    : (run.doc.errors ?? []).map((e) => issue('E_MODEL', e));
  return envelope('invalid', meta, errors, warnings);
}
