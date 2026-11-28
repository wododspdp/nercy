#!/usr/bin/env node
/**
 * Renders `tools/og-template.html` into `public/og.png` (1200×630) with a headless browser.
 *
 * Why not a rendering library: the demo keeps ZERO dependencies beyond react —
 * that is why it is a separate bundle. A browser is already on the machine.
 *
 * The script FAILS if no browser is found or the file did not appear. Silent
 * success with a missing image is the worst outcome: og:image leads to a 404,
 * the link looks broken in a messenger, and the build is still "green".
 */
import { existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = join(here, '..');
const template = join(here, 'og-template.html');
const outDir = join(appRoot, 'public');
const out = join(outDir, 'og.png');

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const browser = CANDIDATES.find((p) => existsSync(p));
if (!browser) {
  console.error('✗ не найден Chrome/Edge. Укажи путь: CHROME_PATH=... pnpm --filter @ops/demo og');
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
if (existsSync(out)) unlinkSync(out); // otherwise the old file would pass for a fresh render

const res = spawnSync(
  browser,
  [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--window-size=1200,630',
    `--screenshot=${out}`,
    pathToFileURL(template).href,
  ],
  { stdio: 'inherit' },
);

if (res.error) {
  console.error(`✗ браузер не запустился: ${res.error.message}`);
  process.exit(1);
}

if (!existsSync(out)) {
  console.error('✗ снимок не создан — og:image указывал бы в 404');
  process.exit(1);
}

const { size } = statSync(out);
// an empty or almost empty PNG is a sign that the page did not render
if (size < 5000) {
  console.error(`✗ снимок подозрительно мал (${size} Б): страница, похоже, не отрисовалась`);
  process.exit(1);
}

console.log(`✓ ${resolve(out)} — ${Math.round(size / 1024)} КБ, 1200×630`);
