/**
 * LOCK ON THE SECTION BUILD CONFIG.
 *
 * 🔴 `publicDir: false` was held only by a comment: restore the default and
 * the DIAGNOSTIC's `robots.txt`, `sitemap.xml` and `og.png` ship to the
 * landing page together with the section. The landing page's production
 * `robots.txt` would be silently replaced by the lead magnet's rules, and a
 * `sitemap.xml`, which the landing page does not have at all, would appear and
 * point to the wrong place.
 *
 * The config text is checked, not the build behaviour: running vite in a unit
 * test costs more than the property being protected.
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
