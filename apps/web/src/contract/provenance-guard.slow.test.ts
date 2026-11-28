/**
 * The FULL matrix of the provenance guard — heavy commands (explain, report, report --vs, --onepager, --voi) on
 * ALL cases in docs/cases/* (the fast set — provenance-guard.test.ts — runs them on three). Minutes (restaurant, warehouse);
 * run with `pnpm test:slow`. Plus: whitelist rows that never fired on the full matrix are stale.
 */
import { describe, it, expect } from 'vitest';
import { runGuard, guardProblems } from './provenance-runs.js';
import { WHITELIST } from './provenance-whitelist.js';

describe('U3-П2: сторож происхождения — полная матрица', () => {
  it('все команды × все кейсы: числа с интервалом/источником или в белом списке', async () => {
    const { acc, tools, bad } = await runGuard(true);
    expect(guardProblems(acc, tools, bad).join('\n\n')).toBe('');
    const stale = WHITELIST.map((r, i) => ({ r, i })).filter(({ r, i }) => r.cmd !== '*' && tools.has(r.cmd) && !acc.used.has(i) && !acc.closedGaps.has(i) && !acc.openGaps.has(i));
    // a row met by no number is harmless (it covers nothing) but piles up as litter: print it
    if (stale.length > 0) console.warn(`белый список: строк без чисел на полной матрице — ${stale.length}:\n${stale.map(({ r }) => `${r.cmd} ${r.path}`).join('\n')}`);
  }, 1_800_000);
});
