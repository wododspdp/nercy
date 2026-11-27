/**
 * U3-П2: ПОЛНАЯ матрица сторожа происхождения — тяжёлые команды (explain, report, report --vs, --onepager, --voi) на
 * ВСЕХ кейсах docs/cases/* (быстрый набор — provenance-guard.test.ts — гоняет их на трёх). Минуты (ресторан, склад);
 * запуск: `pnpm test:slow`. Плюс: строки белого списка, не сработавшие ни разу на полной матрице, — устаревшие.
 */
import { describe, it, expect } from 'vitest';
import { runGuard, guardProblems } from './provenance-runs.js';
import { WHITELIST } from './provenance-whitelist.js';

describe('U3-П2: сторож происхождения — полная матрица', () => {
  it('все команды × все кейсы: числа с интервалом/источником или в белом списке', async () => {
    const { acc, tools, bad } = await runGuard(true);
    expect(guardProblems(acc, tools, bad).join('\n\n')).toBe('');
    const stale = WHITELIST.map((r, i) => ({ r, i })).filter(({ r, i }) => r.cmd !== '*' && tools.has(r.cmd) && !acc.used.has(i) && !acc.closedGaps.has(i) && !acc.openGaps.has(i));
    // строка, не встреченная ни одним числом, — не вредна (ничего не покрывает), но копится мусором: печатаем
    if (stale.length > 0) console.warn(`белый список: строк без чисел на полной матрице — ${stale.length}:\n${stale.map(({ r }) => `${r.cmd} ${r.path}`).join('\n')}`);
  }, 1_800_000);
});
