import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { COPY } from './src/config/copy';
import { analyticsScriptTag } from './src/config/analytics';

/**
 * Мета для расшара берётся ИЗ КОНФИГА ТЕКСТОВ, а не дублируется в index.html.
 * Дубль разошёлся бы при первой же правке заголовка, и превью ссылки в
 * мессенджере рассказывало бы про прошлую версию продукта.
 */
function ogMeta(): Plugin {
  const values: Record<string, string> = {
    OG_TITLE: COPY.og.title,
    OG_DESCRIPTION: COPY.og.description,
    OG_URL: COPY.og.siteUrl,
    OG_IMAGE: `${COPY.og.siteUrl.replace(/\/$/, '')}${COPY.og.imagePath}`,
  };
  return {
    name: 'og-meta',
    transformIndexHtml(html: string): string {
      return html.replace(/%OG_([A-Z_]+)%/g, (whole, key: string) => values[`OG_${key}`] ?? whole);
    },
  };
}

/**
 * Тег скрипта метрик — ТОЛЬКО на сборке и ТОЛЬКО из `src/config/analytics.ts`.
 *
 * Статический тег, а не вставка из кода страницы: при пустом конфиге в
 * index.html нет ничего, и это видно глазами и `curl`-ом по выкаченной
 * странице; при заполненном — тег стоит ПЕРЕД модулем приложения, поэтому
 * `defer` исполняет его раньше, и `window.plausible` уже есть к первому
 * `trackPageview`. Неверный конфиг (половина полей, http, не `manual`)
 * роняет сборку: `analyticsScriptTag` бросает.
 *
 * CSP в nginx.conf нет; если появится — адрес скрипта и его хост нужно
 * добавить в `script-src` и `connect-src`.
 */
function analyticsTag(): Plugin {
  return {
    name: 'analytics-tag',
    transformIndexHtml(html: string): string {
      const tag = analyticsScriptTag();
      return html.replace('<!--%ANALYTICS%-->', tag);
    },
  };
}

/**
 * Публичная демо-версия. Два режима сборки заложены СРАЗУ, потому что
 * «потом смонтируем роутом» — это уже принятое решение владельца:
 *
 *  - standalone (по умолчанию): `pnpm --filter @ops/demo build` → статика в dist,
 *    кладётся на свой поддомен;
 *  - под-путь чужого лендинга: `DEMO_BASE=/diagnost/ pnpm --filter @ops/demo build` —
 *    ассеты получают префикс, и dist раскладывается в подпапку лендинга.
 *
 * Монтирование В КОД чужого приложения (React-роут) идёт мимо этого конфига:
 * см. `src/index.ts` — там экспорт `<Diagnostic/>` и `mountDiagnostic(el)`.
 */
export default defineConfig({
  plugins: [react(), ogMeta(), analyticsTag()],
  base: process.env.DEMO_BASE ?? '/',
  server: { port: 5181 },
  build: {
    // Одна страница, один бандл: меньше запросов на мобильном канале из шортсов.
    // Гард на клиентские строки (`tools/verify-bundle.mjs`) тоже проще: файлов мало.
    assetsInlineLimit: 4096,
  },
});
