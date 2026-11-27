/**
 * ЗАМОК НА CSS-ПЕРЕМЕННЫЕ: каждая используемая обязана быть объявлена.
 *
 * 🔴 ЗАВЕДЁН ПО ЖИВОМУ ДЕФЕКТУ. После перехода на палитру бренда токен
 * `--good-mark` исчез из `tokens.css`, но остался в разметке карты. Невалидный
 * `var()` без фолбэка схлопывает `fill` в чёрный — и на вкладке «Как может
 * быть» значки сот стали невидимы на чёрном фоне. Замер в браузере:
 * `fill: rgb(0, 0, 0)` при фоне `#0a0a0a`.
 *
 * Ни один из 115 тестов и 24 мутаций этого не поймал: они проверяют логику и
 * тексты, а опечатка в имени переменной живёт в другом слое. Браузер тоже
 * молчит — невалидный var() не ошибка, а «значение по умолчанию».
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
 * Объявления вида `--name:`.
 *
 * БЕЗ якоря на начало строки: в токенах несколько объявлений стоят в одну
 * строку (`--sp-1: 4px; --sp-2: 8px;`), и якорь видел только первое — замок
 * тут же объявил 65 живых переменных «битыми». Двоеточие после имени и так
 * отличает объявление от использования: внутри `var(--x)` дальше идёт `)` или `,`.
 */
function declaredTokens(css: string): Set<string> {
  return new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]!));
}

/** Использования вида `var(--name)`; фолбэк `var(--a, #fff)` считается безопасным. */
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
      🔴 «ОБЪЯВЛЕНА» ≠ «ОБЪЯВЛЕНА В tokens.css». Секция для лендинга (`landing/`)
      уезжает на ЧУЖУЮ страницу отдельным файлом, где никакого `tokens.css` нет,
      и обязана нести свои переменные с собой. Прежняя формулировка требовала
      тащить её палитру в общие токены диагноста — то есть смешать две системы
      ради формальности замка.

      Суть замка при этом не меняется: невалидный `var()` схлопывает цвет в
      чёрный молча, и выдуманное имя ловится по-прежнему — просто объявление
      теперь ищется и рядом, в том же файле.
    */
    const битые: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      const свои = declaredTokens(text);
      for (const { name, hasFallback } of usedTokens(text)) {
        // локальные переменные компонентов приходят инлайном из JS
        if (['--delay', '--ignite', '--sw', '--rise', '--share'].includes(name)) continue;
        if (!declared.has(name) && !свои.has(name) && !hasFallback) битые.push(`${file}: var(${name})`);
      }
    }
    expect(битые, 'невалидный var() тихо превращается в чёрный цвет').toEqual([]);
  });

  /**
   * Обратная сторона послабления: файл, который объявляет свои переменные, не
   * получает права выдумывать. Проверяется на самой секции — единственном
   * самодостаточном CSS в проекте.
   */
  it('самодостаточный файл секции объявляет всё, что использует', () => {
    const css = readFileSync(join(here, 'landing', 'ops-map.css'), 'utf8');
    const свои = declaredTokens(css);
    expect(свои.size, 'секция не объявляет ни одной переменной — проверять было бы нечего').toBeGreaterThan(3);
    for (const { name, hasFallback } of usedTokens(css)) {
      if (name === '--share') continue; // приходит инлайном из разметки расклада
      expect(свои.has(name) || declared.has(name) || hasFallback, `секция ссылается на ${name}, но его не объявляет`).toBe(true);
    }
  });

  it('замок ловит подсадку несуществующего токена', () => {
    // имя латиницей: CSS-идентификаторы в проекте только такие, и регулярка
    // сознательно не ищет кириллицу — проверять надо тот же алфавит, что в коде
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
    // именно эта переменная и утекла в разметку после ребрендинга
    expect(declared.has('--good-mark')).toBe(false);
    for (const file of files) {
      expect(readFileSync(file, 'utf8'), `${file} всё ещё ссылается на удалённый токен`).not.toContain(
        'var(--good-mark)',
      );
    }
  });
});
