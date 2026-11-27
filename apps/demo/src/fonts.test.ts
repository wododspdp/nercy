/**
 * ЗАМОК: ШРИФТЫ СО СВОЕГО ХОСТА — СТРАНИЦА НЕ ХОДИТ К GOOGLE.
 *
 * Первый экран обещает «ничего не отправляется». Ссылка на Google Fonts
 * делала 4 внешних запроса на каждом открытии (IP и адрес страницы уходили
 * Google) даже при выключенных метриках. Здесь стережётся:
 *  - в index.html и в стилях нет внешних адресов шрифтов и вообще внешних
 *    `<link>`/`url()`/`@import`;
 *  - каждое семейство из токенов (`--face-display`, `--face-text`) объявлено
 *    `@font-face` с локальным файлом, который реально лежит в репозитории;
 *  - `fonts.css` подключён к странице (через tokens.css) — иначе шрифты
 *    молча превратились бы в системный стек;
 *  - лицензии OFL лежат рядом с файлами.
 * Собранный dist стережёт `tools/verify-bundle.mjs` (внешние хосты шрифтов),
 * рендер в браузере — отчёт ветки (getComputedStyle + document.fonts.check).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, '..');

/** Своя копия среза комментариев: импорт guard.test.ts зарегистрировал бы его сюиты второй раз. */
function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ');
}
function stripHtmlComments(source: string): string {
  return source.replace(/<!--[\s\S]*?-->/g, ' ');
}

function cssFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...cssFiles(full));
    else if (entry.endsWith('.css')) out.push(full);
  }
  return out;
}

const FONT_HOSTS = /fonts\.googleapis\.com|fonts\.gstatic\.com/i;

const html = stripHtmlComments(readFileSync(join(appRoot, 'index.html'), 'utf8'));
const fontsCssPath = join(here, 'fonts.css');
const fontsCss = stripCssComments(readFileSync(fontsCssPath, 'utf8'));
const tokens = stripCssComments(readFileSync(join(here, 'tokens.css'), 'utf8'));

/** Блоки @font-face: семейство, вес, display и адрес файла. */
function fontFaces(css: string): Array<{ family: string; weight: string; display: string; urls: string[] }> {
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => {
    const body = m[1];
    return {
      family: /font-family:\s*'([^']+)'/.exec(body)?.[1] ?? '',
      weight: /font-weight:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? '',
      display: /font-display:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? '',
      urls: [...body.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map((u) => u[1]),
    };
  });
}

describe('шрифты — со своего хоста', () => {
  it('index.html не ссылается на Google Fonts и не тянет внешних стилей/скриптов', () => {
    expect(html).not.toMatch(FONT_HOSTS);
    expect(html, 'внешний <link> — запрос мимо обещания').not.toMatch(/<link\b[^>]*\bhref\s*=\s*["']?(https?:)?\/\//i);
    expect(html, 'внешний <script src>').not.toMatch(/<script\b[^>]*\bsrc\s*=\s*["']?(https?:)?\/\//i);
  });

  it('ни в одном стиле нет внешних url() и @import', () => {
    const hits: string[] = [];
    for (const file of cssFiles(here)) {
      const css = stripCssComments(readFileSync(file, 'utf8'));
      if (FONT_HOSTS.test(css)) hits.push(`${file}: хост Google Fonts`);
      if (/url\(\s*['"]?\s*(https?:)?\/\//i.test(css)) hits.push(`${file}: внешний url()`);
      if (/@import\s+(url\()?\s*['"]?\s*(https?:)?\/\//i.test(css)) hits.push(`${file}: внешний @import`);
    }
    expect(hits).toEqual([]);
  });

  it('каждое семейство из токенов объявлено @font-face с локальным файлом, который есть на диске', () => {
    const faces = fontFaces(fontsCss);
    const families = ['--face-display', '--face-text'].map((token) => {
      const m = new RegExp(`${token}:\\s*'([^']+)'`).exec(tokens);
      expect(m, `нет первого семейства в ${token}`).not.toBeNull();
      return m![1];
    });
    expect(families).toEqual(['Space Grotesk', 'Inter']);
    for (const family of families) {
      const own = faces.filter((f) => f.family === family);
      expect(own.length, `нет @font-face для «${family}»`).toBeGreaterThan(0);
      for (const face of own) {
        expect(face.display, `${family}: без swap текст невидим, пока грузится файл`).toBe('swap');
        expect(face.urls.length).toBe(1);
        const url = face.urls[0];
        expect(url, `${family}: файл обязан быть локальным`).toMatch(/^\.\/assets\/fonts\/[a-z0-9-]+\.woff2$/);
        const file = resolve(here, url);
        expect(existsSync(file), `нет файла ${url}`).toBe(true);
        // woff2 начинается с сигнатуры wOF2 — пустой или текстовый файл шрифтом не станет
        expect(readFileSync(file).subarray(0, 4).toString('latin1'), url).toBe('wOF2');
      }
    }
  });

  it('кириллица текста — своим файлом Inter; начертания — как в прежней ссылке Google', () => {
    const faces = fontFaces(fontsCss);
    const inter = faces.filter((f) => f.family === 'Inter');
    expect(inter.some((f) => f.urls[0].includes('cyrillic'))).toBe(true);
    expect(new Set(inter.map((f) => f.weight))).toEqual(new Set(['400 600']));
    // Space Grotesk — ДВЕ грани, не диапазон: запрос 600 обязан подбираться к 700, как у Google
    const sg = faces.filter((f) => f.family === 'Space Grotesk');
    expect(new Set(sg.map((f) => f.weight))).toEqual(new Set(['500', '700']));
  });

  it('fonts.css подключён к странице через tokens.css, а tokens.css — в Diagnostic', () => {
    expect(tokens).toMatch(/@import\s+'\.\/fonts\.css';/);
    // @import работает, только если стоит до любых правил
    expect(tokens.indexOf("@import './fonts.css';")).toBeLessThan(tokens.indexOf('{'));
    const diag = readFileSync(join(here, 'Diagnostic.tsx'), 'utf8');
    expect(diag).toMatch(/^import '\.\/tokens\.css';$/m);
  });

  it('лицензии OFL лежат рядом со шрифтами', () => {
    for (const name of ['OFL-Inter.txt', 'OFL-SpaceGrotesk.txt']) {
      const text = readFileSync(join(here, 'assets', 'fonts', name), 'utf8');
      expect(text, name).toContain('SIL Open Font License, Version 1.1');
    }
  });
});
