/**
 * LOCK: FONTS ARE SELF-HOSTED — THE PAGE DOES NOT CALL GOOGLE.
 *
 * The first screen promises "nothing is sent". A link to Google Fonts made 4
 * external requests on every open (the IP and the page address went to
 * Google) even with metrics turned off. What is guarded here:
 *  - index.html and the styles contain no external font addresses and no
 *    external `<link>`/`url()`/`@import` at all;
 *  - every family from the tokens (`--face-display`, `--face-text`) is
 *    declared by `@font-face` with a local file that really exists in the
 *    repository;
 *  - `fonts.css` is connected to the page (via tokens.css) — otherwise the
 *    fonts would silently turn into the system stack;
 *  - the OFL licences lie next to the files.
 * The built dist is guarded by `tools/verify-bundle.mjs` (external font
 * hosts); rendering in the browser is checked manually (getComputedStyle +
 * document.fonts.check).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, '..');

/** Own copy of the comment stripper: importing guard.test.ts would register its suites a second time. */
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

/** @font-face blocks: family, weight, display and file address. */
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
        // woff2 starts with the wOF2 signature — an empty or text file will not pass for a font
        expect(readFileSync(file).subarray(0, 4).toString('latin1'), url).toBe('wOF2');
      }
    }
  });

  it('кириллица текста — своим файлом Inter; начертания — как в прежней ссылке Google', () => {
    const faces = fontFaces(fontsCss);
    const inter = faces.filter((f) => f.family === 'Inter');
    expect(inter.some((f) => f.urls[0].includes('cyrillic'))).toBe(true);
    expect(new Set(inter.map((f) => f.weight))).toEqual(new Set(['400 600']));
    // Space Grotesk has TWO faces, not a range: a request for 600 must resolve to 700, as with Google
    const sg = faces.filter((f) => f.family === 'Space Grotesk');
    expect(new Set(sg.map((f) => f.weight))).toEqual(new Set(['500', '700']));
  });

  it('fonts.css подключён к странице через tokens.css, а tokens.css — в Diagnostic', () => {
    expect(tokens).toMatch(/@import\s+'\.\/fonts\.css';/);
    // @import works only if it comes before any rules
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
