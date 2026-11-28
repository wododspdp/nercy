import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchGenerate } from './llm-client.js';
import { CURATED } from '@ops/tasks';

/**
 * REGRESSION (found by a live run in the browser):
 * the proxy honestly computes frontier/solutionExists with the SOLVER and puts them into the task.
 * Client-side revalidation called validateTask(raw) as a whole — the barrier of the invariant
 * "the author/LLM does not compute" saw a filled frontier and CUT the response of our own
 * server. The result: fetchGenerate always returned null, the UI said "⚠ LLM unavailable",
 * and task generation was 100% dead.
 * The generator benchmark (apps/proxy/src/bench.ts) did not catch this — it hits the proxy
 * directly, bypassing the client interface.
 */

const base = CURATED.find((t) => t.tier === 1)!;
/** what the proxy really returns: the author's part + fields computed by the engine */
const asProxyReturns = () => ({
  ...base,
  id: 'gen-test-1',
  frontier: [
    { cost: 120, p95: 25.98 },
    { cost: 240, p95: 3.32 },
  ],
  solutionExists: true,
});

const mockFetch = (body: unknown, ok = true) =>
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok, json: async () => body }) as unknown as Response));

afterEach(() => vi.unstubAllGlobals());

describe('fetchGenerate — стык proxy → клиентская ревалидация', () => {
  it('НЕ режет легитимный ответ proxy с посчитанными движком frontier/solutionExists', async () => {
    mockFetch({ ok: true, task: asProxyReturns() });
    const task = await fetchGenerate({ tier: 1, weakPrinciples: ['kingman'] });
    expect(task, 'задача обязана вернуться, а не null').not.toBeNull();
    expect(task!.id).toBe('gen-test-1');
  });

  it('сохраняет поля движка (frontier/solutionExists) — их считал solver, не LLM', async () => {
    mockFetch({ ok: true, task: asProxyReturns() });
    const task = await fetchGenerate({ tier: 1, weakPrinciples: [] });
    expect(task!.frontier).toEqual([
      { cost: 120, p95: 25.98 },
      { cost: 240, p95: 3.32 },
    ]);
    expect(task!.solutionExists).toBe(true);
  });

  it('БАРЬЕР ДЕРЖИТСЯ: битая авторская часть отбраковывается даже с валидным frontier', async () => {
    const broken = { ...asProxyReturns(), narrative: 'a\nb\nc\nd\ne\nf\ng\nh' }; // > 6 lines
    mockFetch({ ok: true, task: broken });
    const task = await fetchGenerate({ tier: 1, weakPrinciples: [] });
    expect(task, 'невалидная авторская часть обязана резаться').toBeNull();
  });

  it('БАРЬЕР ДЕРЖИТСЯ: схема zod проверяется (нет станций)', async () => {
    const broken = { ...asProxyReturns(), stations: [] };
    mockFetch({ ok: true, task: broken });
    expect(await fetchGenerate({ tier: 1, weakPrinciples: [] })).toBeNull();
  });

  it('null при недоступном proxy (сетевая ошибка) — фолбэк на curated', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED'); }));
    expect(await fetchGenerate({ tier: 1, weakPrinciples: [] })).toBeNull();
  });

  it('null при ok:false от proxy', async () => {
    mockFetch({ ok: false });
    expect(await fetchGenerate({ tier: 1, weakPrinciples: [] })).toBeNull();
  });
});
