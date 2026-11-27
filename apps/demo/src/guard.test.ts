/**
 * GUARD AGAINST CLIENT-SPECIFIC CONTENT IN THE SOURCES.
 *
 * A second layer, independent of `tools/verify-bundle.mjs` — and the search is
 * implemented SEPARATELY here on purpose: two identical implementations would
 * break on the same typo. That one checks what was shipped to the domain; this
 * one checks what we wrote and catches the problem before the build.
 *
 * It also holds the main architectural ban of the demo: ZERO dependencies on
 * packages of the custom version. As soon as `@ops/tasks` appears, curated
 * tasks and cases of real companies would go into the public bundle.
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
 * ALL files except the explicitly excluded ones.
 *
 * 🔴 THERE USED TO BE A WHITELIST `.ts|.tsx|.css|.html` — a proven hole. A
 * `src/assets/badge.svg` with client names was inlined by Vite into JS as
 * base64 (`assetsInlineLimit`), and both guards answered "clean" although the
 * string was rendered on the public page. A whitelist checks what we remembered
 * to list; a blacklist checks everything that gets added.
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

/** This file quotes stop words as part of its job — it does not check itself. */
const SELF = join(here, 'guard.test.ts');

/**
 * Not only `src` is checked. Everything listed here is shipped to the server
 * by `tools/pack-deploy.mjs`, so any client string in these files would ship
 * with them — while the earlier scan did not see these files at all.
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
   * The CODE is scanned, without comments and without documentation.
   *
   * The reason is not convenience: the guard and the README must name what they
   * forbid — otherwise the rule can be neither explained nor checked. A ban on
   * "even mentioning" would force euphemisms into the documentation, and such a
   * lock ends up removed entirely. The danger is a STRING IN CODE, and that is
   * what is checked.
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
   * Lock on the technique itself: stripping comments must not become a loophole.
   * A string in CODE must be caught even if a comment next to it contains the
   * same string.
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
 * Storage and network access — by USE, not by mention.
 *
 * The first version caught the bare word `localStorage` and went red on the
 * comment "state lives in memory only: no localStorage, no cookies". A lock
 * that forbids DESCRIBING the ban forces the documentation to be mangled — and
 * sooner or later gets removed entirely. So comments are stripped, and names
 * are matched together with a call dot or a parenthesis.
 */
/**
 * Strips comments. Locks that look for a string in a source file must look at
 * the CODE: otherwise a comment explaining the requirement "fulfils" it by
 * itself. Caught twice — on `localStorage` and on `role="progressbar"`.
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

  /** A planted word is appended to the list — so the search is checked even without the private stop list. */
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
   * Lock on the relaxation for binaries. It was introduced after a false alarm
   * (a three-letter stop word in the bytes of og.png) and must stay NARROW: only
   * long markers and only for the listed extensions. If someone adds a short
   * word there, false positives return and people start disabling the guard again.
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
   * Service files must physically EXIST. The nginx SPA fallback serves index.html
   * for any unknown path, so their absence does not produce a 404 — the crawler
   * gets the page markup and reports "syntax not understood". Such an error is
   * visible only to an external audit, not to the eye.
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
   * The step indicator is `role="progressbar"`. The lock is grep-based and
   * therefore weak, but it stands exactly where the defect already happened:
   * `aria-label` on a bare `<span>` is forbidden by the spec, and only an
   * external audit could catch it.
   */
  it('индикатор шага объявляет роль, а не вешает aria-label на голый span', () => {
    /**
     * 🔴 THE CODE IS CHECKED WITHOUT COMMENTS. The first version looked for the
     * string in the whole file — and found it in the comment that explains this
     * very role. The mutation "remove role from the element" survived a green
     * test: the lock certified the documentation, not the markup. The same defect
     * as with `localStorage`.
     */
    const code = stripComments(readFileSync(join(appRoot, 'src', 'Diagnostic.tsx'), 'utf8'));
    expect(code).toContain('role="progressbar"');
    expect(code).toContain('aria-valuenow');
  });

  /**
   * The deploy bundle must be assembled BY DIRECTORIES. A list of file names
   * once left three new public files on the local machine — while the bundle
   * reported success.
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
