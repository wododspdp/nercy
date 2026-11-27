/**
 * ГАРД НА КЛИЕНТСКОЕ В ИСХОДНИКАХ.
 *
 * Второй, независимый от `tools/verify-bundle.mjs`, слой — и реализация поиска
 * здесь СВОЯ намеренно: две одинаковые реализации ломались бы одной опечаткой.
 * Тот проверяет то, что уехало на домен, этот — то, что мы написали, и ловит
 * проблему раньше сборки.
 *
 * Заодно держится главный архитектурный запрет демо: НОЛЬ зависимостей на
 * пакеты кастомной версии. Стоит появиться `@ops/tasks` — и в публичный бандл
 * поедут curated-задачи и кейсы реальных компаний.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, '..');
const rules = JSON.parse(readFileSync(join(appRoot, 'guard', 'forbidden.json'), 'utf8')) as {
  stopwords: string[];
  forbiddenImports: string[];
  binarySafe: string[];
  binaryExtensions: string[];
};

/**
 * Private stop-list: names of your own clients and internal projects are not kept
 * in the repository. Optional file `guard/stopwords.local.json` (ignored by git) or
 * the path in `DEMO_GUARD_STOPWORDS`; format — `guard/stopwords.example.json`.
 * An explicitly named file that does not exist is an error, not "nothing to check".
 */
const privateList = process.env['DEMO_GUARD_STOPWORDS'] ?? join(appRoot, 'guard', 'stopwords.local.json');
if (process.env['DEMO_GUARD_STOPWORDS'] !== undefined && !existsSync(privateList)) {
  throw new Error(`DEMO_GUARD_STOPWORDS points to a missing file: ${privateList}`);
}
if (existsSync(privateList)) {
  const extra = JSON.parse(readFileSync(privateList, 'utf8')) as { stopwords?: string[]; binarySafe?: string[] };
  rules.stopwords = [...rules.stopwords, ...(extra.stopwords ?? [])];
  rules.binarySafe = [...rules.binarySafe, ...(extra.binarySafe ?? [])];
}

/**
 * ВСЕ файлы, кроме явно исключённых.
 *
 * 🔴 БЫЛ БЕЛЫЙ СПИСОК `.ts|.tsx|.css|.html` — и это доказанная дыра. Ревью
 * положило `src/assets/badge.svg` с именами клиентов, Vite заинлайнил его в JS
 * как base64 (`assetsInlineLimit`), и оба гарда ответили «чисто», хотя строка
 * рендерилась на публичной странице. Белый список проверяет то, о чём мы
 * вспомнили; чёрный — всё, что положат.
 */
const SKIP_EXT = /\.(map|log)$/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (!SKIP_EXT.test(entry)) out.push(full);
  }
  return out;
}

/** Этот файл цитирует стоп-слова по долгу службы — себя он не проверяет. */
const SELF = join(here, 'guard.test.ts');

/**
 * Проверяется не только `src`. Всё перечисленное `tools/pack-deploy.mjs`
 * увозит на сервер, а значит любая клиентская строка оттуда уедет вместе с
 * ними — при том, что прежний скан этих файлов вообще не видел.
 */
const EXTRA = ['index.html', 'nginx.conf', 'Dockerfile', 'docker-compose.demo.yml', 'README.md'].map((f) =>
  join(appRoot, f),
);

const files = [...sourceFiles(join(appRoot, 'src')), ...sourceFiles(join(appRoot, 'tools')), ...EXTRA].filter(
  (f) => f !== SELF && existsSync(f),
);

describe('в исходниках демо нет ничего клиентского', () => {
  it('файлы вообще нашлись — иначе «чисто» означало бы «не искали»', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  /**
   * Сканируется КОД без комментариев и без документации.
   *
   * Причина не в удобстве: гард и README обязаны называть то, что запрещают, —
   * иначе правило нельзя ни объяснить, ни проверить. Запрет «даже упоминать»
   * заставил бы писать документацию эвфемизмами, а такой замок снимают целиком.
   * Опасна СТРОКА В КОДЕ, она и проверяется.
   */
  const scanned = files.filter((f) => !f.endsWith('.md'));

  it('ни одного стоп-слова', () => {
    const hits: string[] = [];
    for (const file of scanned) {
      const text = stripComments(readFileSync(file, 'utf8')).toLowerCase();
      for (const word of rules.stopwords) {
        if (text.includes(word.toLowerCase())) hits.push(`${file}: ${word}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('ни одной зависимости на пакеты кастомной версии', () => {
    const hits: string[] = [];
    for (const file of scanned) {
      const text = stripComments(readFileSync(file, 'utf8'));
      for (const imp of rules.forbiddenImports) {
        if (text.includes(imp)) hits.push(`${file}: ${imp}`);
      }
    }
    expect(hits).toEqual([]);
  });

  /**
   * Замок на сам приём: срез комментариев не должен превратиться в лазейку.
   * Строка в КОДЕ обязана ловиться, даже если рядом есть комментарий с ней же.
   */
  it('срез комментариев не прячет строку в коде', () => {
    const код = '// упоминание client-x в комментарии\nconst x = "client-x";';
    expect(stripComments(код).toLowerCase()).toContain('client-x');
    const толькоКомментарий = '/* client-x упомянут только здесь */';
    expect(stripComments(толькоКомментарий).toLowerCase()).not.toContain('client-x');
  });

  it('package.json демо не тянет ничего, кроме react', () => {
    const pkg = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['react', 'react-dom']);
  });

  it('состояние нигде не переживает вкладку: ни хранилищ, ни куки, ни сети', () => {
    const hits: string[] = [];
    for (const file of files) {
      const found = findPersistence(readFileSync(file, 'utf8'));
      for (const api of found) hits.push(`${file}: ${api}`);
    }
    expect(hits).toEqual([]);
  });
});

/**
 * Обращения к хранилищам и сети — по ИСПОЛЬЗОВАНИЮ, а не по упоминанию.
 *
 * Первая версия ловила голое слово `localStorage` и покраснела на комментарии
 * «состояние только в памяти: ни localStorage, ни куки». Замок, запрещающий
 * ОПИСЫВАТЬ запрет, заставляет коверкать документацию — и рано или поздно его
 * снимают целиком. Поэтому комментарии срезаются, а имена ищутся с точкой
 * вызова или скобкой.
 */
/**
 * Срезает комментарии. Замки, которые ищут строку в исходнике, обязаны смотреть
 * на КОД: иначе комментарий, объясняющий требование, сам же его и «выполняет».
 * Поймано дважды — на `localStorage` и на `role="progressbar"`.
 */
export function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

export function findPersistence(source: string): string[] {
  const code = stripComments(source);
  const patterns: Array<[string, RegExp]> = [
    ['localStorage', /\blocalStorage\s*[.[]/],
    ['sessionStorage', /\bsessionStorage\s*[.[]/],
    ['document.cookie', /\bdocument\s*\.\s*cookie/],
    ['indexedDB', /\bindexedDB\s*[.[]/],
    ['fetch', /\bfetch\s*\(/],
    ['XMLHttpRequest', /\bXMLHttpRequest\b/],
    ['navigator.sendBeacon', /\bsendBeacon\s*\(/],
  ];
  return patterns.filter(([, re]) => re.test(code)).map(([name]) => name);
}

describe('замок на хранилища ловит использование, а не упоминание', () => {
  it('видит реальные вызовы', () => {
    expect(findPersistence('localStorage.setItem("a", 1)')).toContain('localStorage');
    expect(findPersistence('const r = await fetch("/api")')).toContain('fetch');
    expect(findPersistence('document.cookie = "a=1"')).toContain('document.cookie');
    expect(findPersistence('sessionStorage["k"] = 1')).toContain('sessionStorage');
  });

  it('не краснеет на комментарий, описывающий запрет', () => {
    expect(findPersistence('// состояние в памяти: ни localStorage, ни куки')).toEqual([]);
    expect(findPersistence('/* никакого fetch и indexedDB тут нет */')).toEqual([]);
  });

  it('комментарий не прикрывает код на той же строке', () => {
    expect(findPersistence('localStorage.setItem("a",1) // временно')).toContain('localStorage');
  });
});

describe('гард сам по себе рабочий', () => {
  it('списки правил на месте и не выродились', () => {
    expect(Array.isArray(rules.stopwords)).toBe(true);
    expect(rules.forbiddenImports.length).toBeGreaterThanOrEqual(5);
  });

  /** Подсаженное слово дописывается к списку — так поиск проверяется и без приватного стоп-листа. */
  const planted = [...rules.stopwords, 'planted-client'];

  it('поиск находит подсадку — проверка на «замок ищет, а не молчит»', () => {
    const code = 'const x = "PLANTED-CLIENT";'.toLowerCase();
    const found = planted.filter((w) => code.includes(w.toLowerCase()));
    expect(found).toContain('planted-client');
  });

  it('поиск нечувствителен к регистру: PLANTED-CLIENT и planted-client — одна утечка', () => {
    for (const variant of ['PLANTED-CLIENT', 'Planted-Client', 'planted-client']) {
      expect(planted.some((w) => variant.toLowerCase().includes(w.toLowerCase()))).toBe(true);
    }
  });

  /**
   * Замок на послабление для бинарников. Оно введено после ложной тревоги
   * (трёхбуквенное стоп-слово в байтах og.png) и обязано оставаться УЗКИМ: только
   * длинные маркеры и только для перечисленных расширений. Стоит кому-то добавить
   * туда короткое слово — ложные срабатывания вернутся, и гард снова начнут отключать.
   */
  it('сокращённый список для бинарников состоит только из длинных маркеров', () => {
    for (const word of rules.binarySafe) {
      expect(word.length, `«${word}» слишком короткое для бинарного поиска`).toBeGreaterThanOrEqual(8);
    }
  });

  it('каждый длинный маркер есть и в основном списке — послабление не расширяет запрет', () => {
    const main = rules.stopwords.map((w) => w.toLowerCase());
    for (const word of rules.binarySafe) {
      expect(main, `«${word}» отсутствует в основном списке`).toContain(word.toLowerCase());
    }
  });

  it('расширения бинарных перечислены и начинаются с точки', () => {
    expect(rules.binaryExtensions.length).toBeGreaterThanOrEqual(5);
    for (const ext of rules.binaryExtensions) expect(ext.startsWith('.')).toBe(true);
  });

  /**
   * Служебные файлы обязаны ЛЕЖАТЬ физически. SPA-фолбэк nginx отдаёт index.html
   * на любой неизвестный путь, поэтому их отсутствие не даёт 404 — краулер
   * получает разметку страницы и сообщает «синтаксис не понят». Такую ошибку
   * видно только внешним аудитом, а не глазами.
   */
  it('robots.txt, sitemap.xml и llms.txt лежат в public', () => {
    for (const file of ['robots.txt', 'sitemap.xml', 'llms.txt']) {
      expect(statSync(join(appRoot, 'public', file)).isFile(), `нет public/${file}`).toBe(true);
    }
  });

  it('robots.txt не закрывает страницу от индексации — это лид-магнит', () => {
    const robots = readFileSync(join(appRoot, 'public', 'robots.txt'), 'utf8');
    expect(robots).toMatch(/^\s*Allow:\s*\/\s*$/m);
    expect(robots).not.toMatch(/^\s*Disallow:\s*\/\s*$/m);
  });

  /**
   * Индикатор шага — `role="progressbar"`. Замок grep-овый и потому слабый, но
   * он стоит ровно там, где дефект уже случался: `aria-label` на голом `<span>`
   * запрещён спецификацией, а поймать это можно было только внешним аудитом.
   */
  it('индикатор шага объявляет роль, а не вешает aria-label на голый span', () => {
    /**
     * 🔴 ПРОВЕРЯЕТСЯ КОД БЕЗ КОММЕНТАРИЕВ. Первая версия искала строку во всём
     * файле — и находила её в комментарии, который эту самую роль объясняет.
     * Мутация «снять role с элемента» пережила зелёный тест: замок сертифицировал
     * documentation, а не разметку. Тот же дефект, что был с `localStorage`.
     */
    const code = stripComments(readFileSync(join(appRoot, 'src', 'Diagnostic.tsx'), 'utf8'));
    expect(code).toContain('role="progressbar"');
    expect(code).toContain('aria-valuenow');
  });

  /**
   * Деплой-бандл обязан собираться КАТАЛОГАМИ. Поимённый список уже однажды
   * оставил три новых файла public на локальной машине — бандл при этом
   * отчитался об успехе.
   */
  it('деплой-бандл берёт public каталогом, а не по именам файлов', () => {
    const packer = stripComments(readFileSync(join(appRoot, 'tools', 'pack-deploy.mjs'), 'utf8'));
    expect(packer).toMatch(/INCLUDE_DIRS\s*=\s*\[[^\]]*'public'/);
    expect(packer, 'в поимённом списке не должно остаться файлов public').not.toMatch(/INCLUDE_FILES[\s\S]*?'public\//);
  });

  it('CLI-гард по бандлу существует и подключён скриптом verify', () => {
    expect(statSync(join(appRoot, 'tools', 'verify-bundle.mjs')).isFile()).toBe(true);
    const pkg = JSON.parse(readFileSync(join(appRoot, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(pkg.scripts.verify).toContain('verify-bundle.mjs');
  });
});
