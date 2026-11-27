/**
 * U3-П12 (Б-845): флаг `--workers n|auto` (и `OPS_WORKERS`) — сколько потоков считают повторы. Общий для всех команд:
 * снимается с argv ДО разбора команды (`opsMain`), поэтому у команд со своим разбором аргументов он тоже работает.
 * Числа от числа потоков не зависят (`sim-pool.ts`); 1 — без пула, как было.
 */
import { resolveWorkers } from './sim-pool.js';

export type WorkersSpec = number | 'auto';

function parseSpec(v: string, from: string): WorkersSpec | string {
  if (v === 'auto') return 'auto';
  const n = Number(v);
  if (v.trim() === '' || !Number.isInteger(n) || n < 1 || n > 64) return `${from}: целое 1…64 или auto, получено «${v}»`;
  return n;
}

/**
 * Снять `--workers` с argv. Приоритет: флаг → `OPS_WORKERS` → `dflt`. Ошибка — строкой. `n` — уже разрешённое число
 * потоков (`auto` — по ядрам и свободной памяти).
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
      if (v === undefined || v.startsWith('--')) return 'у флага --workers нет значения (число потоков или auto)';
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
