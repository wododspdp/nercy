/**
 * ЗАМКИ НА МЕТРИКИ ВОРОНКИ.
 *
 * Обещание владельца: «только события, без ответов». Проверяется не то, что
 * `track` существует, а то, что уходит В ФЕЙКОВЫЙ `window.plausible`:
 *  - при пустом конфиге — НИЧЕГО (ни вызова, ни просмотра);
 *  - при заполненном — ровно имя шага и `{ u }` без `?` и `#`, раз за жизнь страницы;
 *  - свойств события нет ни в типе, ни в вызове.
 *
 * Среда vitest — node: `window`/`document` подкладываются руками и снимаются
 * после каждого теста. Режим «включено» — через `vi.doMock` конфига: сам
 * `config/analytics.ts` в репозитории обязан оставаться пустым.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { ANALYTICS, analyticsEnabled, analyticsScriptTag, type AnalyticsConfig } from '../config/analytics.js';
import * as trackModule from './track.js';
import { FUNNEL_EVENTS, scrubReferrer, type FunnelEvent } from './track.js';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..');
const appRoot = join(src, '..');

/**
 * Срез комментариев — СВОЯ копия, не импорт из `guard.test.ts`: импорт
 * тестового файла регистрирует его сюиты второй раз (импорт харнесса = запуск).
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const ENABLED: AnalyticsConfig = {
  domain: 'diagnost.example.org',
  scriptSrc: 'https://plausible.example.org/js/script.manual.js',
};

type Call = { name: string; options: unknown; argc: number };

/** Страница, где человек уже отметил беды: в адресе `?pain=…` и якорь. */
function installPage(referrer = ''): Call[] {
  const calls: Call[] = [];
  const g = globalThis as Record<string, unknown>;
  g.window = {
    plausible: (...args: unknown[]) => {
      calls.push({ name: String(args[0]), options: args[1], argc: args.length });
    },
    location: {
      origin: 'https://diagnost.example.org',
      pathname: '/',
      search: '?pain=chat-leads,owner-decides-all&utm_source=yt',
      hash: '#x',
      href: 'https://diagnost.example.org/?pain=chat-leads,owner-decides-all&utm_source=yt#x',
    },
  };
  g.document = { referrer };
  return calls;
}

function uninstallPage(): void {
  const g = globalThis as Record<string, unknown>;
  delete g.window;
  delete g.document;
}

/** Свежий модуль `track` с включённым конфигом — новая «жизнь страницы». */
async function enabledTrack(): Promise<typeof trackModule> {
  vi.resetModules();
  vi.doMock('../config/analytics.js', async (importOriginal) => {
    const orig = await importOriginal<typeof import('../config/analytics.js')>();
    return {
      ...orig,
      ANALYTICS: ENABLED,
      analyticsEnabled: (cfg: AnalyticsConfig = ENABLED) => orig.analyticsEnabled(cfg),
    };
  });
  return import('./track.js');
}

afterEach(() => {
  uninstallPage();
  vi.doUnmock('../config/analytics.js');
  vi.resetModules();
});

describe('тип события не пропускает ответы', () => {
  it('у track ровно один параметр — имя из закрытого списка', () => {
    expectTypeOf(trackModule.track).parameters.toEqualTypeOf<[FunnelEvent]>();
    expectTypeOf<FunnelEvent>().toEqualTypeOf<'received' | 'start' | 'finish' | 'contact' | 'pdf' | 'share' | 'offer'>();
    // Проверяются `tsc` (pnpm --filter @ops/demo typecheck): лишняя строка
    // `@ts-expect-error` без ошибки под ней — сама ошибка компиляции.
    const типовыеЗамки = (): void => {
      // @ts-expect-error — свойств у события нет: ответы передать нечем
      trackModule.track('finish', { pain: 'chat-leads' });
      // @ts-expect-error — имя только из списка
      trackModule.track('answer:chat-leads');
    };
    expect(typeof типовыеЗамки).toBe('function');
  });

  it('список событий — ровно семь имён воронки', () => {
    expect([...FUNNEL_EVENTS]).toEqual(['received', 'start', 'finish', 'contact', 'pdf', 'share', 'offer']);
  });
});

describe('выключенный конфиг — ноль вызовов', () => {
  beforeEach(() => trackModule.resetTrackForTests());

  it('в репозитории конфиг пустой: по умолчанию ничего не уходит', () => {
    expect(ANALYTICS).toEqual({ domain: '', scriptSrc: '' });
    expect(analyticsEnabled()).toBe(false);
  });

  it('даже при чужом window.plausible на странице — ни одного вызова', () => {
    const calls = installPage();
    trackModule.trackPageview();
    for (const e of FUNNEL_EVENTS) trackModule.track(e);
    expect(calls).toEqual([]);
  });

  it('половина конфига — это выключено, а не включено', () => {
    expect(analyticsEnabled({ domain: 'diagnost.example.org', scriptSrc: '' })).toBe(false);
    expect(analyticsEnabled({ domain: '', scriptSrc: ENABLED.scriptSrc })).toBe(false);
    expect(analyticsEnabled({ domain: '  ', scriptSrc: ' ' })).toBe(false);
    expect(analyticsEnabled(ENABLED)).toBe(true);
  });

  it('половина конфига роняет сборку с объяснением, а не случайной ошибкой', () => {
    expect(() => analyticsScriptTag({ domain: 'diagnost.example.org', scriptSrc: '' })).toThrow(/одно поле из двух/);
    expect(() => analyticsScriptTag({ domain: '', scriptSrc: ENABLED.scriptSrc })).toThrow(/одно поле из двух/);
  });

  it('пустой конфиг не ставит тег скрипта', () => {
    expect(analyticsScriptTag(ANALYTICS)).toBe('');
  });
});

describe('включённый конфиг — имена шагов и адрес без параметров', () => {
  it('события уходят с нужными именами и БЕЗ search/hash в адресе', async () => {
    const calls = installPage();
    const t = await enabledTrack();
    t.trackPageview();
    t.track('start');
    t.track('finish');
    t.track('contact');
    expect(calls.map((c) => c.name)).toEqual(['pageview', 'start', 'finish', 'contact']);
    for (const c of calls) {
      expect(c.argc, 'второй аргумент — только опции с адресом').toBe(2);
      expect(c.options, 'в опциях только u — ни props, ни meta').toEqual({ u: 'https://diagnost.example.org/' });
      const u = (c.options as { u: string }).u;
      expect(u, 'в адрес события уехали параметры — там ?pain=').not.toContain('?');
      expect(u).not.toContain('pain');
      expect(u).not.toContain('#');
    }
  });

  it('каждое событие — не чаще раза за жизнь страницы', async () => {
    const calls = installPage();
    const t = await enabledTrack();
    t.track('start');
    t.track('start');
    t.track('finish');
    t.track('finish');
    t.trackPageview();
    t.trackPageview();
    expect(calls.map((c) => c.name)).toEqual(['start', 'finish', 'pageview']);
  });

  it('лишние аргументы в обход типа не доезжают до Plausible', async () => {
    const calls = installPage();
    const t = await enabledTrack();
    (t.track as unknown as (...a: unknown[]) => void)('finish', { props: { pain: 'chat-leads' } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options).toEqual({ u: 'https://diagnost.example.org/' });
  });

  it('имя вне списка в обход типа не уходит', async () => {
    const calls = installPage();
    const t = await enabledTrack();
    t.track('pain:chat-leads' as FunnelEvent);
    expect(calls).toEqual([]);
  });

  it('скрипт не загрузился — тишина без исключения', async () => {
    installPage();
    (globalThis as { window: { plausible?: unknown } }).window.plausible = undefined;
    const t = await enabledTrack();
    expect(() => t.track('start')).not.toThrow();
  });

  it('реферер с параметрами обрезается до origin+pathname до отправки', async () => {
    const calls = installPage('https://example.com/diagnost/?pain=chat-leads#map');
    const t = await enabledTrack();
    t.track('start');
    expect(calls).toHaveLength(1);
    expect((globalThis as { document: { referrer: string } }).document.referrer).toBe('https://example.com/diagnost/');
  });

  it('реферер не удалось очистить — событие НЕ уходит', async () => {
    const calls = installPage();
    (globalThis as Record<string, unknown>).document = Object.freeze({ referrer: 'https://example.com/?pain=a' });
    const t = await enabledTrack();
    t.track('start');
    expect(calls).toEqual([]);
  });
});

describe('очистка реферера', () => {
  it('чистый реферер не трогается', () => {
    const d = { referrer: 'https://example.com/' };
    expect(scrubReferrer(d)).toBe(true);
    expect(d.referrer).toBe('https://example.com/');
  });
  /**
   * Подмена «прошла» без исключения, но реферер остался прежним (так ведёт
   * себя, например, Proxy с молчащей ловушкой). Вердикт обязан смотреть на
   * ЗАПИСАННОЕ, а не на отсутствие ошибки.
   */
  it('подмена без эффекта — вердикт «грязно», событие не уйдёт', () => {
    const d = new Proxy({ referrer: 'https://example.com/?pain=a' }, { defineProperty: () => true });
    expect(scrubReferrer(d)).toBe(false);
  });
  it('мусор вместо адреса становится пустым, а не уходит как есть', () => {
    const d = { referrer: 'не адрес?pain=a' };
    expect(scrubReferrer(d)).toBe(true);
    expect(d.referrer).toBe('');
  });
});

describe('тег скрипта в index.html', () => {
  it('заполненный конфиг даёт defer-тег с доменом и ручным скриптом', () => {
    const tag = analyticsScriptTag(ENABLED);
    expect(tag).toBe(
      '<script defer data-domain="diagnost.example.org" src="https://plausible.example.org/js/script.manual.js"></script>',
    );
  });

  it('конфиг, который выкатил бы не то, что обещано, роняет сборку', () => {
    const плохие: AnalyticsConfig[] = [
      { domain: 'diagnost.example.org', scriptSrc: '' },
      { domain: '', scriptSrc: ENABLED.scriptSrc },
      { domain: 'diagnost.example.org', scriptSrc: 'http://plausible.example.org/js/script.manual.js' },
      // обычный вариант сам шлёт location.href вместе с ?pain=
      { domain: 'diagnost.example.org', scriptSrc: 'https://plausible.example.org/js/script.js' },
      { domain: 'diagnost.example.org', scriptSrc: 'https://plausible.example.org/js/script.outbound-links.js' },
      { domain: 'diagnost.example.org', scriptSrc: 'https://plausible.example.org/js/script.manual.js?x=1' },
      { domain: 'x" onload="alert(1)', scriptSrc: ENABLED.scriptSrc },
    ];
    for (const cfg of плохие) {
      expect(() => analyticsScriptTag(cfg), JSON.stringify(cfg)).toThrow();
    }
  });

  /**
   * 🔴 ТАБЛИЦА ЗЛЫХ ВАРИАНТОВ. Каждое расширение Plausible собирает что-то
   * само, мимо `track()`: outbound-links шлёт `props.url = href` ссылки связи,
   * а в ней `?text=<сумма, симптомы, штат>`. Прежняя регулярка «содержит
   * `.manual`» пропускала все строки ниже, кроме первых двух.
   */
  const злые: readonly string[] = [
    'script.js',
    'script.outbound-links.js',
    'script.manual.outbound-links.js',
    'script.outbound-links.manual.js',
    'script.manual.file-downloads.js',
    'script.file-downloads.manual.js',
    'script.manual.tagged-events.js',
    'script.tagged-events.manual.js',
    'script.manual.pageview-props.js',
    'script.manual.hash.js',
    'script.hash.manual.js',
    'script.manual.outbound-links.file-downloads.tagged-events.js',
    'script.manual.js.js',
    'xscript.manual.js',
    'my-script.manual.js',
    'script.manual.jsx',
    'script.manual.mjs',
    'SCRIPT.MANUAL.JS',
    'pa-AbC123.js',
    'script.manual.js/',
    'script.manual.js/script.outbound-links.js',
  ];
  it.each(злые)('файл «%s» роняет сборку — разрешено ровно script.manual.js', (file) => {
    const scriptSrc = `https://plausible.example.org/js/${file}`;
    expect(() => analyticsScriptTag({ ...ENABLED, scriptSrc })).toThrow(/разрешён ровно script\.manual\.js/);
  });

  it('адрес сверяется ЦЕЛИКОМ: нормализация URL не прячет чужой файл', () => {
    // браузер сам свернёт `..` и `\`, и замок, глядящий на разобранный путь, их бы не увидел
    const хитрые = [
      'https://plausible.example.org/js/script.outbound-links.js/../script.manual.js',
      'https://plausible.example.org/js/./script.manual.js',
      'https://plausible.example.org/js\\script.manual.js',
      'https://plausible.example.org/js/%73cript.manual.js',
      'https://PLAUSIBLE.example.org/js/script.manual.js',
      'https://plausible.example.org:443/js/script.manual.js',
      'https://user:pw@plausible.example.org/js/script.manual.js',
      'https://user@plausible.example.org/js/script.manual.js',
      'https://:pw@plausible.example.org/js/script.manual.js',
    ];
    for (const scriptSrc of хитрые) {
      expect(() => analyticsScriptTag({ ...ENABLED, scriptSrc }), scriptSrc).toThrow();
    }
  });

  it('ровно script.manual.js разрешён на любом https-хосте и пути', () => {
    for (const scriptSrc of [
      'https://plausible.io/js/script.manual.js',
      'https://stats.example.org/script.manual.js',
      'https://stats.example.org/a/b/js/script.manual.js',
    ]) {
      expect(analyticsScriptTag({ ...ENABLED, scriptSrc })).toContain(`src="${scriptSrc}"`);
    }
  });

  it('метка для тега стоит в head ДО модуля приложения — defer исполнит его первым', () => {
    const html = readFileSync(join(appRoot, 'index.html'), 'utf8');
    expect(html.split('<!--%ANALYTICS%-->').length - 1).toBe(1);
    const at = html.indexOf('<!--%ANALYTICS%-->');
    expect(at).toBeLessThan(html.indexOf('</head>'));
    expect(at).toBeLessThan(html.indexOf('<script type="module"'));
  });

  it('плагин сборки ставит тег из того же конфига', () => {
    const code = stripComments(readFileSync(join(appRoot, 'vite.config.ts'), 'utf8'));
    expect(code).toMatch(/html\.replace\('<!--%ANALYTICS%-->', tag\)/);
    expect(code).toMatch(/const tag = analyticsScriptTag\(\);/);
    expect(code).toMatch(/plugins: \[[^\]]*analyticsTag\(\)/);
  });
});

/*
 * ТОЧКИ ПРИМЕНЕНИЯ (кто и когда зовёт `track`) — в `ui/funnel-root.test.ts`,
 * ПОВЕДЕНЧЕСКИ: корень `Diagnostic` крутится в мини-среде хуков, замок жмёт
 * настоящие обработчики экранов и читает, что ушло в фейковый Plausible.
 * Прежние замки здесь были регулярками по форме кода и пропустили дефект
 * стыка: 'finish' уходил у получателя ссылки при монтировании (аудит 24.09).
 */

/**
 * Единственный канал наружу — `track.ts`. Стоит кому-то позвать
 * `window.plausible` из экрана с `props` — и обещание «без ответов» держит
 * только тип, который туда не заглядывает.
 */
describe('plausible зовётся только из track.ts', () => {
  function files(dir: string): string[] {
    const out: string[] = [];
    for (const e of readdirSync(dir)) {
      const f = join(dir, e);
      if (statSync(f).isDirectory()) out.push(...files(f));
      else if (/\.(ts|tsx)$/.test(e) && !/\.test\.ts$/.test(e)) out.push(f);
    }
    return out;
  }
  it('ни в одном другом исходнике нет обращения к plausible', () => {
    const hits = files(src)
      .filter((f) => !f.endsWith(join('logic', 'track.ts')))
      .filter((f) => /\bplausible\b/i.test(stripComments(readFileSync(f, 'utf8'))));
    expect(hits).toEqual([]);
  });
});
