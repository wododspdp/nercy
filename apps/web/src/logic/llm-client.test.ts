import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchGenerate } from './llm-client.js';
import { CURATED } from '@ops/tasks';

/**
 * РЕГРЕССИЯ (найдено 2026-07-27 живым прогоном в браузере):
 * proxy честно считает frontier/solutionExists СОЛВЕРОМ и кладёт их в задачу.
 * Клиентская ревалидация вызывала validateTask(raw) целиком — барьер инварианта
 * «автор/LLM не считает» видел заполненный frontier и РЕЗАЛ ответ собственного
 * сервера. Итог: fetchGenerate всегда возвращал null, UI писал «⚠ LLM недоступен»,
 * генерация задач была мертва на 100%.
 * Бенчмарк генератора (apps/proxy/src/bench.ts) этого не ловил — он бьёт в proxy
 * напрямую, минуя клиентский стык.
 */

const base = CURATED.find((t) => t.tier === 1)!;
/** то, что реально отдаёт proxy: авторская часть + посчитанные движком поля */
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
    const broken = { ...asProxyReturns(), narrative: 'a\nb\nc\nd\ne\nf\ng\nh' }; // > 6 строк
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
