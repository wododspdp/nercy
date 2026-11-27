import { describe, it, expect } from 'vitest';
import { generateTask, extractJson } from './generate.js';
import { LlmConfigError, type LlmFn } from './llm.js';

const VALID = JSON.stringify({
  id: 'gen-cafe', tier: 1, title: 'Кофейня', domain: 'classic',
  narrative: 'Поток стабилен.\nОдна стойка.\nЦель p95 ≤ 8.',
  source: { id: 'SRC', route: 'BAR' },
  stations: [{ id: 'BAR', serviceMean: 1.0, serviceCv: 1, out: [{ to: 'OUT', prob: 1 }], servers: { min: 1, max: 4, costPerServer: 100 } }],
  demand: { lambda: 0.8, cv: 1 },
  slo: { p95LeadTime: 8 },
  budget: 250,
  principleTags: ['little'],
});

const OPTS = { seed: 101, R: 12, warmup: 800, horizon: 6_000, verifyLimit: 12, maxEnum: 20_000 };

const mock = (out: string): LlmFn => async () => out;

describe('extractJson', () => {
  it('снимает markdown-заборы', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('текст {"a":2} хвост')).toEqual({ a: 2 });
  });
  it('устойчив к // комментариям (LLM копирует из схемы) и висячим запятым', () => {
    expect(extractJson('{"a":1, // коммент\n"b":2}')).toEqual({ a: 1, b: 2 });
    expect(extractJson('{"a":1,"b":[1,2,],}')).toEqual({ a: 1, b: [1, 2] });
  });
  it('сырой перенос строки ВНУТРИ значения (LLM narrative) → экранируется', () => {
    // реальный \n внутри строки (не \\n) — JSON.parse бы упал «Bad control character»
    expect(extractJson('{"narrative":"строка1\nстрока2","n":3}')).toEqual({ narrative: 'строка1\nстрока2', n: 3 });
    // структурные переносы между токенами не ломаются
    expect(extractJson('{\n  "a":"x\ny",\n  "b":2\n}')).toEqual({ a: 'x\ny', b: 2 });
  });
  it('string-aware ремонт: // в URL/пути НЕ режется даже когда fallback сработал (ревью HIGH)', () => {
    // сырой перенос в narrative триггерит fallback, но URL с // в другом поле цел
    const parsed = extractJson('{"url":"https://x.io/a","narrative":"l1\nl2"}') as { url: string; narrative: string };
    expect(parsed.url).toBe('https://x.io/a');
    expect(parsed.narrative).toBe('l1\nl2');
  });
  it('parse-first: валидную строку с // или ,] ВНУТРИ значения НЕ портит', () => {
    expect(extractJson('{"url":"https://x.io/a","n":1}')).toEqual({ url: 'https://x.io/a', n: 1 });
    expect(extractJson('{"t":"пик 7, [оплата]","n":2}')).toEqual({ t: 'пик 7, [оплата]', n: 2 });
  });
});

describe('generateTask (пайплайн)', () => {
  it('валидная генерация принимается, frontier посчитан движком', async () => {
    const r = await generateTask({ tier: 1, weakPrinciples: ['little'] }, { llm: mock(VALID), opts: OPTS });
    expect(r.ok).toBe(true);
    expect(r.task!.id).toBe('gen-cafe');
    expect(r.task!.frontier.length).toBeGreaterThan(0); // solver заполнил
    expect(r.task!.solutionExists).toBe(true);
  });

  it('невалидный JSON → отброшен', async () => {
    const r = await generateTask({ tier: 1, weakPrinciples: [] }, { llm: mock('не json совсем'), maxAttempts: 2, opts: OPTS });
    expect(r.ok).toBe(false);
    expect(r.rejections.length).toBe(2);
  });

  it('инвариант: LLM прислал frontier → отбраковано валидатором', async () => {
    const withFrontier = JSON.stringify({ ...JSON.parse(VALID), frontier: [{ cost: 1, p95: 1 }] });
    const r = await generateTask({ tier: 1, weakPrinciples: [] }, { llm: mock(withFrontier), maxAttempts: 1, opts: OPTS });
    expect(r.ok).toBe(false);
    expect(r.rejections[0]).toContain('frontier');
  });

  /**
   * ОТКАЗ КОНФИГУРАЦИИ НЕ МАСКИРУЕТСЯ ПОД БРАК МОДЕЛИ (аудит 15.09).
   *
   * Без ключа эндпоинт отдавал HTTP 200 и {ok:false, attempts:4} со списком
   * «#1..#4: сбой — ANTHROPIC_API_KEY не задан»: неустранимая поломка выглядела
   * как «модель четыре раза сгенерила брак», и на неё тратилось 4 попытки с
   * ретраями. Повтор не лечит отсутствие ключа.
   */
  it('нет ключа → ошибка летит наружу СРАЗУ, без повторов (server отдаст 502)', async () => {
    let calls = 0;
    const brokenConfig: LlmFn = async () => {
      calls++;
      throw new LlmConfigError('ANTHROPIC_API_KEY не задан (apps/proxy/.env)');
    };
    await expect(
      generateTask({ tier: 1, weakPrinciples: [] }, { llm: brokenConfig, maxAttempts: 4, opts: OPTS }),
    ).rejects.toThrow(LlmConfigError);
    expect(calls, 'попытка ровно одна, а не maxAttempts').toBe(1);
  });

  it('тривиальная генерация (закидывание в бюджете) отбракована скринингом', async () => {
    const trivial = JSON.stringify({ ...JSON.parse(VALID), id: 'gen-triv', budget: 100_000 });
    const r = await generateTask({ tier: 1, weakPrinciples: [] }, { llm: mock(trivial), maxAttempts: 1, opts: OPTS });
    expect(r.ok).toBe(false);
    expect(r.rejections[0]).toContain('бюджет');
  });
});
