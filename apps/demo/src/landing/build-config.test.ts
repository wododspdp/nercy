/**
 * ЗАМОК НА КОНФИГ СБОРКИ СЕКЦИИ.
 *
 * 🔴 ЗАВЕДЁН ПО РЕВЬЮ. `publicDir: false` держался на комментарии: верни флаг —
 * и в лендинг вместе с секцией уедут `robots.txt`, `sitemap.xml` и `og.png`
 * ДИАГНОСТА. Боевой `robots.txt` лендинга (правила Cloudflare content-signals)
 * молча заменится на правила лид-магнита, а `sitemap.xml`, которого на
 * example.com нет вовсе, появится и начнёт указывать не туда.
 *
 * Проверяется текст конфига, а не поведение сборки: гонять vite в юнит-тесте
 * дороже, чем защищаемое свойство.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const конфиг = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'vite.landing.config.ts'),
  'utf8',
);

describe('сборка секции', () => {
  it('не тащит public/ диагноста в чужую страницу', () => {
    expect(конфиг).toMatch(/publicDir:\s*false/);
  });

  it('собирается одним файлом без модулей — страница подключает обычным script', () => {
    expect(конфиг).toMatch(/formats:\s*\[\s*'iife'\s*\]/);
    expect(конфиг).toMatch(/fileName:.*ops-map\.js/);
  });

  it('у сборки есть свой скрипт — иначе шаг делается по памяти', () => {
    const pkg = JSON.parse(
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8'),
    );
    expect(pkg.scripts['build:landing'], 'нет npm-скрипта сборки секции').toContain('vite.landing.config.ts');
  });
});
