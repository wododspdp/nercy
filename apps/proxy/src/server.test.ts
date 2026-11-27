/**
 * ЗАМОК НА ГРАНИЦУ ПРОКСИ (аудит 15.09).
 *
 * На эндпоинтах, каждый вызов которых стоит денег и идёт под ключом владельца,
 * стояло `Access-Control-Allow-Origin: *`. Прокси слушает 127.0.0.1 — это
 * защищает от СЕТИ, но не от вкладки на той же машине: любая открытая страница
 * могла слать сюда POST и жечь ключ.
 *
 * Проверяем не функцию-предикат, а ОТВЕТ сервера: заголовок выдаётся своим и не
 * выдаётся чужим. Проверка одного `isLocalOrigin` осталась бы зелёной и в том
 * случае, если бы хук перестал её звать.
 */
import { describe, it, expect } from 'vitest';
import { buildServer, isLocalOrigin } from './server.js';

const app = buildServer();

const health = (origin?: string): Promise<{ statusCode: number; headers: Record<string, unknown> }> =>
  app.inject({
    method: 'GET',
    url: '/health',
    ...(origin !== undefined ? { headers: { origin } } : {}),
  }) as unknown as Promise<{ statusCode: number; headers: Record<string, unknown> }>;

describe('CORS: пускаем только локальные origin', () => {
  it('свой origin (vite dev) получает разрешение именно на себя, а не «*»', async () => {
    const r = await health('http://localhost:5180');
    expect(r.statusCode).toBe(200);
    expect(r.headers['access-control-allow-origin']).toBe('http://localhost:5180');
    expect(r.headers['vary']).toContain('Origin');
  });

  it('127.0.0.1 с другим портом (preview) — тоже свой', async () => {
    const r = await health('http://127.0.0.1:4173');
    expect(r.headers['access-control-allow-origin']).toBe('http://127.0.0.1:4173');
  });

  it('🔴 чужой сайт разрешения НЕ получает', async () => {
    const r = await health('https://evil.example.com');
    expect(r.statusCode).toBe(200); // сам ответ отдаём, но браузер его чужому не покажет
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('🔴 «*» не выдаётся никому и никогда', async () => {
    for (const o of ['http://localhost:5180', 'https://evil.example.com', undefined]) {
      const r = await health(o);
      expect(r.headers['access-control-allow-origin'], `origin=${String(o)}`).not.toBe('*');
    }
  });

  it('origin-двойник не проходит: localhost как поддомен чужого домена', () => {
    // суффиксное сравнение пропустило бы это — сравнение идёт по ХОСТУ целиком
    expect(isLocalOrigin('http://localhost.evil.com')).toBe(false);
    expect(isLocalOrigin('http://127.0.0.1.evil.com')).toBe(false);
    expect(isLocalOrigin('http://evil.com/?x=localhost')).toBe(false);
  });

  it('null-origin (file:// и расширения) — отказ', () => {
    expect(isLocalOrigin('null')).toBe(false);
    expect(isLocalOrigin('file:///C:/tmp/page.html')).toBe(false);
  });

  it('не-браузерный вызов (curl, тесты) не считается CORS-случаем', async () => {
    const r = await health();
    expect(r.statusCode).toBe(200);
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('/health не выдаёт ключ', () => {
  it('в теле только факт наличия, без значения', async () => {
    const r = await app.inject({ method: 'GET', url: '/health' });
    const body = r.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['hasKey', 'model', 'ok']);
    expect(typeof body['hasKey']).toBe('boolean');
  });
});
