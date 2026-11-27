/**
 * FUNNEL METRICS. Edited by the site owner.
 *
 * Product decision: funnel metrics through Plausible or a cookie-less
 * equivalent; events only, no answers. We count HOW MANY people opened the
 * page, started, reached the estimate and pressed the button — and nothing
 * about WHAT they ticked.
 *
 * 🔴 OFF BY DEFAULT. While both fields are empty:
 *   - no script tag gets into index.html (the plugin in vite.config.ts);
 *   - `track()` does nothing — zero network requests;
 *   - the first screen keeps saying "nothing is sent".
 * The Plausible address (cloud or self-hosted) is the owner's choice.
 *
 * HOW TO ENABLE: fill in both fields and rebuild.
 *   domain    — the site name as registered in Plausible, e.g. `diagnost.example.com`;
 *   scriptSrc — the https address of the `manual` script VARIANT, e.g.
 *               `https://plausible.io/js/script.manual.js` or
 *               `https://<your-plausible>/js/script.manual.js`.
 *
 * 🔴 ONLY THE `manual` VARIANT — THIS IS A PROMISE, NOT A PREFERENCE. The
 * regular script sends a pageview with `location.href` by itself, and the
 * diagnostic's URL holds `?pain=…` — the list of problems the person ticked.
 * The manual variant stays silent until called, and only we call it, with a
 * URL without parameters (`logic/track.ts`). A build with any other file —
 * including `script.manual.<extension>.js` — fails (`analyticsScriptTag`)
 * instead of shipping.
 *
 * WHY A FILE AND NOT A VITE_* ENVIRONMENT VARIABLE. TWO sides read this
 * config: the build plugin (inserts the tag) and the page (the promise text
 * and `track`). The plugin runs in node, where there is no `import.meta.env`;
 * two different read points mean a day when the tag is present while the
 * screen promises "nothing is sent". One file, one source — nothing to drift.
 */
export interface AnalyticsConfig {
  readonly domain: string;
  readonly scriptSrc: string;
}

export const ANALYTICS: AnalyticsConfig = {
  domain: '',
  scriptSrc: '',
};

/**
 * Whether analytics is enabled. Half a config is NOT "enabled": the build
 * fails on it (`analyticsScriptTag`), and the page behaves as if disabled.
 */
export function analyticsEnabled(cfg: AnalyticsConfig = ANALYTICS): boolean {
  return cfg.domain.trim() !== '' && cfg.scriptSrc.trim() !== '';
}

/** Site name in Plausible: comma-separated hosts (that is how Plausible reports to several sites). */
const DOMAIN_RE = /^[a-z0-9.-]+(,[a-z0-9.-]+)*$/;

/**
 * The only allowed script file name — the WHOLE last path segment.
 *
 * 🔴 NOT A "contains `.manual`" REGEX. An earlier check accepted
 * `script.manual.outbound-links.js`, `script.outbound-links.manual.js`,
 * `.file-downloads`, `.tagged-events`, `.pageview-props`, `.hash`. Every
 * Plausible extension is its own collection that BYPASSES `track()`:
 * outbound-links itself sends `Outbound Link: Click` with `props.url = href`,
 * and the contact button leads to `t.me/…?text=<amount, symptoms, staff>` —
 * the person's whole estimate would go to Plausible although the page code
 * called nothing. An allow-list of extensions would have to be re-checked
 * against every new Plausible release; a single name needs no such check.
 *
 * The new Plausible format (`pa-<id>.js`, configured in the dashboard) does
 * not pass either: which extensions it enables is decided by the dashboard,
 * not by this file.
 */
const MANUAL_SCRIPT_FILE = 'script.manual.js';

/**
 * Script tag for index.html. An empty string means analytics is disabled.
 *
 * Throws on any config that would ship something other than what is promised:
 * half of the fields, http, a different script variant, quotes in the values.
 * A failed build is cheaper than a silent leak of a person's choices into
 * someone else's log.
 */
export function analyticsScriptTag(cfg: AnalyticsConfig = ANALYTICS): string {
  const domain = cfg.domain.trim();
  const src = cfg.scriptSrc.trim();
  if (domain === '' && src === '') return '';
  if (domain === '' || src === '') {
    throw new Error('analytics: заполнено одно поле из двух — нужны и domain, и scriptSrc (или оба пустые)');
  }
  if (!DOMAIN_RE.test(domain)) {
    throw new Error(`analytics: domain «${domain}» — ожидается имя хоста, например diagnost.example.com`);
  }
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    throw new Error(`analytics: scriptSrc «${src}» — не адрес`);
  }
  if (url.protocol !== 'https:') {
    throw new Error('analytics: scriptSrc только https');
  }
  if (url.search !== '' || url.hash !== '' || /["'<>\s]/.test(src)) {
    throw new Error('analytics: scriptSrc без параметров, якоря и кавычек');
  }
  /**
   * The ORIGINAL string is compared, not only the parsed `URL`: parsing
   * normalises the path (`/x.js/../script.manual.js`, `\`, `%2e`), and a lock
   * that looks at the normalised form would let through something that is not
   * visible in the config. The address must already be in canonical form.
   */
  if (url.href !== src || url.username !== '' || url.password !== '') {
    throw new Error(`analytics: scriptSrc «${src}» — нужен канонический адрес без логина, «..» и обратных слэшей`);
  }
  const file = url.pathname.slice(url.pathname.lastIndexOf('/') + 1);
  if (file !== MANUAL_SCRIPT_FILE) {
    throw new Error(
      `analytics: файл скрипта «${file}» — разрешён ровно ${MANUAL_SCRIPT_FILE}. Обычный шлёт location.href вместе с ?pain=, расширения (outbound-links и др.) — адреса кнопок с расчётом`,
    );
  }
  return `<script defer data-domain="${domain}" src="${src}"></script>`;
}
