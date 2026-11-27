/**
 * LOCKS ON FUNNEL METRICS.
 *
 * The promise: "events only, no answers". What is tested is not that `track`
 * exists but what goes INTO A FAKE `window.plausible`:
 *  - with an empty config — NOTHING (no call, no pageview);
 *  - with a filled one — exactly the step name and `{ u }` without `?` and `#`,
 *    once per page lifetime;
 *  - there are no event properties, neither in the type nor in the call.
 *
 * The vitest environment is node: `window`/`document` are stubbed by hand and
 * removed after each test. The "enabled" mode goes through `vi.doMock` of the
 * config: `config/analytics.ts` itself must stay empty in the repository.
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
 * Comment stripping — OUR OWN copy, not an import from `guard.test.ts`:
 * importing a test file registers its suites a second time (importing the
 * harness = running it).
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const ENABLED: AnalyticsConfig = {
  domain: 'diagnost.example.org',
  scriptSrc: 'https://plausible.example.org/js/script.manual.js',
};

type Call = { name: string; options: unknown; argc: number };

/** A page where the user has already ticked their troubles: `?pain=…` and an anchor in the URL. */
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

/** A fresh `track` module with the config enabled — a new "page lifetime". */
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
    // Checked by `tsc` (pnpm --filter @ops/demo typecheck): a stray
    // `@ts-expect-error` line without an error under it is itself a compile error.
    const типовыеЗамки = (): void => {
      // @ts-expect-error — an event has no properties: there is no way to pass answers
      trackModule.track('finish', { pain: 'chat-leads' });
      // @ts-expect-error — the name comes only from the list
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
   * The substitution "succeeded" without an exception, but the referrer stayed
   * the same (this is how, e.g., a Proxy with a silent trap behaves). The
   * verdict must look at what was WRITTEN, not at the absence of an error.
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
      // the regular variant itself sends location.href together with ?pain=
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
   * 🔴 TABLE OF HOSTILE VARIANTS. Every Plausible extension collects something on
   * its own, bypassing `track()`: outbound-links sends `props.url = href` of the
   * contact link, which contains `?text=<sum, symptoms, headcount>`. The earlier
   * regex "contains `.manual`" let through all lines below except the first two.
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
    // the browser itself collapses `..` and `\`, and a lock looking at the parsed path would not see them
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
 * THE CALL SITES (who calls `track` and when) are covered in
 * `ui/funnel-root.test.ts`, BEHAVIOURALLY: the `Diagnostic` root runs in a
 * mini hooks environment, the lock presses real screen handlers and reads what
 * went into the fake Plausible. The earlier locks here were regexes over code
 * shape and missed a joint defect: 'finish' was sent on mount for a link
 * recipient.
 */

/**
 * The only channel to the outside is `track.ts`. Should anyone call
 * `window.plausible` from a screen with `props`, the "no answers" promise
 * would be held only by a type that does not look there.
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
