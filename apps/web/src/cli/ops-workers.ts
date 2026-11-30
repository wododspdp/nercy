/**
 * The `--workers n|auto` flag (and `OPS_WORKERS`) — how many threads compute replications. Shared by all commands:
 * it is taken off argv BEFORE command parsing (`opsMain`), so it also works for commands with their own argument
 * parsing. The numbers do not depend on the thread count (`sim-pool.ts`); 1 — no pool.
 */
import { tr } from '@ops/core';
import { resolveWorkers } from './sim-pool.js';

export type WorkersSpec = number | 'auto';

function parseSpec(v: string, from: string): WorkersSpec | string {
  if (v === 'auto') return 'auto';
  const n = Number(v);
  if (v.trim() === '' || !Number.isInteger(n) || n < 1 || n > 64) return tr(`${from}: целое 1…64 или auto, получено «${v}»`, `${from}: an integer 1…64 or auto, got "${v}"`);
  return n;
}

/**
 * Take `--workers` off argv. Priority: flag → `OPS_WORKERS` → `dflt`. An error is returned as a string. `n` is the
 * resolved thread count (`auto` — by cores and free memory).
 */
export function takeWorkers(
  argv: readonly string[], env: string | undefined, dflt: WorkersSpec,
  resolve: (s: WorkersSpec) => number = (s) => resolveWorkers(s),
): { argv: string[]; n: number; spec: WorkersSpec } | string {
  const out: string[] = [];
  let spec: WorkersSpec | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--workers' || a.startsWith('--workers=')) {
      const v = a === '--workers' ? argv[++i] : a.slice('--workers='.length);
      if (v === undefined || v.startsWith('--')) return tr('у флага --workers нет значения (число потоков или auto)', 'the --workers flag has no value (a thread count or auto)');
      const s = parseSpec(v, '--workers');
      if (typeof s === 'string' && s !== 'auto') return s;
      spec = s;
      continue;
    }
    out.push(a);
  }
  if (spec === undefined && env !== undefined && env !== '') {
    const s = parseSpec(env, 'OPS_WORKERS');
    if (typeof s === 'string' && s !== 'auto') return s;
    spec = s;
  }
  const sp = spec ?? dflt;
  return { argv: out, n: resolve(sp), spec: sp };
}
