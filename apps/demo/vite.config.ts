import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { COPY } from './src/config/copy';
import { analyticsScriptTag } from './src/config/analytics';

/**
 * Share meta is taken FROM THE COPY CONFIG, not duplicated in index.html.
 * A duplicate would diverge at the first headline edit, and the link preview
 * in a messenger would describe a past version of the product.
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
 * The metrics script tag — ONLY at build time and ONLY from `src/config/analytics.ts`.
 *
 * A static tag, not an insertion from page code: with an empty config
 * index.html contains nothing, which is visible to the eye and to `curl` on
 * the deployed page; with a filled one the tag stands BEFORE the application
 * module, so `defer` executes it earlier and `window.plausible` already
 * exists by the first `trackPageview`. An invalid config (half of the fields,
 * http, not `manual`) fails the build: `analyticsScriptTag` throws.
 *
 * nginx.conf has no CSP; if one appears, the script address and its host must
 * be added to `script-src` and `connect-src`.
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
 * The public demo. Two build modes are supported FROM THE START, because
 * mounting it as a route later is already a planned use:
 *
 *  - standalone (default): `pnpm --filter @ops/demo build` → static files in dist,
 *    deployed to its own subdomain;
 *  - a sub-path of a foreign landing page: `DEMO_BASE=/diagnost/ pnpm --filter @ops/demo build` —
 *    assets get the prefix, and dist is placed into a subfolder of the landing page.
 *
 * Mounting INTO THE CODE of another application (a React route) bypasses this config:
 * see `src/index.ts` — it exports `<Diagnostic/>` and `mountDiagnostic(el)`.
 */
export default defineConfig({
  plugins: [react(), ogMeta(), analyticsTag()],
  base: process.env.DEMO_BASE ?? '/',
  server: { port: 5181 },
  build: {
    // One page, one bundle: fewer requests on a mobile connection coming from short videos.
    // The guard on client strings (`tools/verify-bundle.mjs`) is simpler too: there are few files.
    assetsInlineLimit: 4096,
  },
});
