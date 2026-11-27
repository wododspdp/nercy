/**
 * The contract lock: every valid example is accepted, every invalid one is rejected for ITS OWN reason.
 * "Rejected" without a reason is a weak lock: the example could fail on another rule while its own rule is broken.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { checkPackageShape, type ContractError } from './validate.js';

const ROOT = fileURLToPath(new URL('../../../../contract/examples/', import.meta.url));
const load = (dir: string, f: string): unknown => JSON.parse(readFileSync(join(ROOT, dir, f), 'utf8'));
const files = (dir: string): string[] => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.json')).sort();

/** an invalid example → which error must be among the reasons (path + keyword [+ field]) */
const EXPECT: Record<string, Partial<ContractError>> = {
  'legacy-0x-kind.json': { path: '/kind', keyword: 'const' },
  'contract-major-2.json': { path: '/contractVersion', keyword: 'pattern' },
  'no-time-unit.json': { path: '/model', keyword: 'required', field: 'timeUnit' },
  'agent-without-agent-block.json': { path: '/model/resources/1', keyword: 'required', field: 'agent' },
  'agent-version-without-expiry.json': { path: '/parameters/A1.S2.speedup', keyword: 'required', field: 'expiresAt' },
  'vendor-promise-without-vendor.json': { path: '/parameters/A1.S2.speedup', keyword: 'required', field: 'vendor' },
  'null-value-not-gap.json': { path: '/parameters/S2.serviceCv/status', keyword: 'const' },
  'gap-with-value.json': { path: '/parameters/S2.serviceCv/value', keyword: 'type' },
  'conflict-without-statements.json': { path: '/parameters/S1.servers', keyword: 'required', field: 'statements' },
  'status-missing.json': { path: '/parameters/S2.to.S1', keyword: 'required', field: 'status' },
  'block-without-entry.json': { path: '/blocks/0', keyword: 'required', field: 'entry' },
};

describe('П1.1 контракт «Пакет модели» 1.0.0', () => {
  for (const f of files('valid')) {
    it(`валидный принят: ${f}`, () => {
      const r = checkPackageShape(load('valid', f));
      expect(r.ok ? [] : r.errors).toEqual([]);
    });
  }

  it('каждый невалидный пример описан в EXPECT, и наоборот (нет немых примеров)', () => {
    expect(files('invalid')).toEqual(Object.keys(EXPECT).sort());
  });

  for (const f of files('invalid')) {
    it(`невалидный отклонён своей причиной: ${f}`, () => {
      const r = checkPackageShape(load('invalid', f));
      expect(r.ok).toBe(false);
      const errors = r.ok ? [] : r.errors;
      expect(errors, JSON.stringify(errors, null, 1)).toContainEqual(expect.objectContaining(EXPECT[f]!));
    });
  }

  it('ошибка машиночитаема: путь — JSON Pointer, есть ключевое слово и текст', () => {
    const r = checkPackageShape({ kind: 'x' });
    expect(r.ok).toBe(false);
    for (const e of r.ok ? [] : r.errors) {
      expect(e.path).toMatch(/^\//);
      expect(e.keyword).toMatch(/^[a-zA-Z]+$/);
      expect(e.text.length).toBeGreaterThan(0);
    }
  });

  it('детерминизм: та же ошибка — тот же вывод', () => {
    const a = JSON.stringify(checkPackageShape(load('invalid', 'gap-with-value.json')));
    const b = JSON.stringify(checkPackageShape(load('invalid', 'gap-with-value.json')));
    expect(a).toBe(b);
  });
});
