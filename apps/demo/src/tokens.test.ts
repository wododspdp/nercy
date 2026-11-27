/**
 * LOCK ON CSS VARIABLES: every variable in use must be declared.
 *
 * 🔴 INTRODUCED AFTER A LIVE DEFECT. After the move to the brand palette the
 * token `--good-mark` disappeared from `tokens.css` but stayed in the map
 * markup. An invalid `var()` without a fallback collapses `fill` to black —
 * and on the "As it could be" tab the cell glyphs became invisible on the
 * black background. Measured in the browser: `fill: rgb(0, 0, 0)` on a
 * `#0a0a0a` background.
 *
 * None of the 115 tests and 24 mutations caught it: they check logic and
 * texts, while a typo in a variable name lives in a different layer. The
 * browser is silent too — an invalid var() is not an error but "the default
 * value".
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx|css)$/.test(entry) && !/\.test\.ts$/.test(entry)) out.push(full);
  }
  return out;
}

/**
 * Declarations of the form `--name:`.
 *
 * WITHOUT a start-of-line anchor: the tokens file has several declarations on
 * one line (`--sp-1: 4px; --sp-2: 8px;`), and an anchor saw only the first —
 * the lock immediately declared 65 live variables "broken". The colon after
 * the name already tells a declaration from a use: inside `var(--x)` the next
 * character is `)` or `,`.
 */
function declaredTokens(css: string): Set<string> {
  return new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]!));
}

/** Uses of the form `var(--name)`; a fallback `var(--a, #fff)` counts as safe. */
function usedTokens(text: string): Array<{ name: string; hasFallback: boolean }> {
  return [...text.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(,)?/gi)].map((m) => ({
    name: m[1]!,
    hasFallback: m[2] === ',',
  }));
}

const tokensCss = readFileSync(join(here, 'tokens.css'), 'utf8');
const declared = declaredTokens(tokensCss);
const files = sourceFiles(here);

describe('CSS-переменные', () => {
  it('токены вообще объявлены — иначе замок проверял бы пустоту', () => {
    expect(declared.size).toBeGreaterThan(25);
    for (const must of ['--ground', '--ink', '--accent', '--calm', '--hurt', '--stop']) {
      expect(declared.has(must), `нет базового токена ${must}`).toBe(true);
    }
  });

  it('каждая использованная переменная объявлена — в токенах или в своём же файле', () => {
    /*
      🔴 "DECLARED" ≠ "DECLARED IN tokens.css". The landing section (`landing/`)
      ships to a FOREIGN page as a separate file, where there is no `tokens.css`,
      and must carry its variables with it. The earlier wording required dragging
      its palette into the shared tokens of the diagnostic — mixing two systems
      for the sake of the lock's formality.

      The point of the lock does not change: an invalid `var()` silently collapses
      the colour to black, and a made-up name is still caught — the declaration is
      now simply also looked for nearby, in the same file.
    */
    const битые: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const свои = declaredTokens(text);
      for (const { name, hasFallback } of usedTokens(text)) {
        // local component variables arrive inline from JS
        if (['--delay', '--ignite', '--sw', '--rise', '--share'].includes(name)) continue;
        if (!declared.has(name) && !свои.has(name) && !hasFallback) битые.push(`${file}: var(${name})`);
      }
    }
    expect(битые, 'невалидный var() тихо превращается в чёрный цвет').toEqual([]);
  });

  /**
   * The flip side of the relaxation: a file that declares its own variables does
   * not get the right to invent names. Checked on the section itself — the only
   * self-contained CSS in the project.
   */
  it('самодостаточный файл секции объявляет всё, что использует', () => {
    const css = readFileSync(join(here, 'landing', 'ops-map.css'), 'utf8');
    const свои = declaredTokens(css);
    expect(свои.size, 'секция не объявляет ни одной переменной — проверять было бы нечего').toBeGreaterThan(3);
    for (const { name, hasFallback } of usedTokens(css)) {
      if (name === '--share') continue; // arrives inline from the breakdown markup
      expect(свои.has(name) || declared.has(name) || hasFallback, `секция ссылается на ${name}, но его не объявляет`).toBe(true);
    }
  });

  it('замок ловит подсадку несуществующего токена', () => {
    // a Latin name: CSS identifiers in the project are Latin only, and the regex
    // deliberately does not match Cyrillic — the check must use the same alphabet as the code
    const [найдено] = usedTokens('color: var(--no-such-token);');
    expect(найдено?.name).toBe('--no-such-token');
    expect(найдено?.hasFallback).toBe(false);
    expect(declared.has('--no-such-token')).toBe(false);
  });

  it('var() с фолбэком не считается битым — он безопасен по построению', () => {
    const [сФолбэком] = usedTokens('color: var(--no-such-token, #fff);');
    expect(сФолбэком?.hasFallback).toBe(true);
  });

  it('удалённый токен ловится: --good-mark из светлой палитры больше не существует', () => {
    // exactly this variable leaked into the markup after the rebranding
    expect(declared.has('--good-mark')).toBe(false);
    for (const file of files) {
      expect(readFileSync(file, 'utf8'), `${file} всё ещё ссылается на удалённый токен`).not.toContain(
        'var(--good-mark)',
      );
    }
  });
});
