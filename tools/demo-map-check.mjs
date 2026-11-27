#!/usr/bin/env node
/**
 * BROWSER LOCK FOR THE HONEYCOMB MAP: rectangles in a real browser, not
 * variables in the markup.
 *
 * Why separate from vitest. Three defects (iPhone, in-app browser, 375 px) were
 * visible only on screen: a black focus frame after a tap, the area name on top
 * of neighbouring cells and the zone label, and the left zone label past the map
 * edge. The markup was valid all along — the SSR locks in `map-state.test.ts` and
 * the estimates in `honeycomb.test.ts` guard the cause; this script measures the EFFECT.
 *
 * What it does, at 360/375/390 px with touch-device emulation (touch + mobile):
 *  - taps EACH of the 18 cells by touch (Input.dispatchTouchEvent) and checks:
 *    the cell is selected, it has no outline (outlineStyle none or width 0), the
 *    map has no area-name line, the active zone label is entirely inside the
 *    visible area of the map (svg) and the screen (clientWidth) with a 4 px
 *    margin and overlaps no cell; the rest of the map dims (class focused);
 *  - the same for each zone label with a WIDE font (tracking 0.2em): on an
 *    iPhone the font is wider than in Chromium, and without the margin the lock
 *    would be green on a defect seen on a real device;
 *  - a second tap clears the selection — and checks that nothing is selected;
 *  - from the keyboard (Tab) checks that the focused cell shows the
 *    `.hx-focus` outline (stroke is not none) and still has no rectangular frame.
 *
 * Run: start the dev server (`pnpm --filter @ops/demo dev -- --port 5490`),
 * then from the repo root `node tools/demo-map-check.mjs [http://127.0.0.1:5490]`.
 *
 * Why in the root `tools/` and not in `apps/demo/tools/`: the demo guard
 * (`guard.test.ts`) forbids network calls in everything inside the demo
 * directory — and this script has to ask the local browser for its debug address.
 * It is a developer tool, not page code; bypassing the guard for it would be
 * worse than keeping the script next to the other repo tools.
 * Exit code 1 — at least one violation; 2 — environment (no browser/server).
 * No dependencies: Chrome/Edge over CDP through Node's built-in WebSocket.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:5490';
// answers that open the "As is" result screen with 14 affected areas
const HASH = '#pain=chat-leads,late-payments,no-onboarding,manual-report&employees=xl&leads=few&check=xs&margin=thin&cur=USD';
const WIDTHS = [360, 375, 390];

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exe = CANDIDATES.find((p) => existsSync(p));
if (!exe) {
  console.error('✗ не найден Chrome/Edge (CHROME_PATH=...)');
  process.exit(2);
}

/**
 * A SEPARATE BROWSER FOR EACH WIDTH. In a shared browser the second run hung
 * `Input.dispatchTouchEvent` with no reply: after changing metrics and navigating,
 * touch emulation did not survive the previous width. A clean start costs an extra
 * second, but the widths share neither state nor focus.
 */
async function openBrowser() {
  const profile = mkdtempSync(join(tmpdir(), 'map-check-'));
  const chrome = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], {
    stdio: 'ignore',
  });
  const file = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100; i++) {
    if (existsSync(file)) {
      const [port] = readFileSync(file, 'utf8').split(/\r?\n/);
      if (port) {
        const list = await (await fetch(`http://127.0.0.1:${port.trim()}/json/list`)).json();
        const page = list.find((t) => t.type === 'page');
        if (page) return { chrome, profile, url: page.webSocketDebuggerUrl };
      }
    }
    await sleep(100);
  }
  chrome.kill();
  throw new Error('браузер не открыл порт отладки');
}

async function closeBrowser(b) {
  try {
    ws?.close();
  } catch {
    /* the connection is already closed */
  }
  b.chrome.kill();
  await sleep(300);
  try {
    rmSync(b.profile, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    /* the profile is held by the exiting browser — no reason to fail the verdict */
  }
}

let ws;
let seq = 0;
const pending = new Map();
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, method });
    // a reply lost on a document change must not hang the run forever
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`${method}: нет ответа 10 с`));
    }, 10_000);
  });
}
async function evaluate(fn, ...args) {
  const r = await send('Runtime.evaluate', {
    expression: `(${fn})(...${JSON.stringify(args)})`,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error(`страница: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}
async function tap(x, y) {
  const pt = [{ x, y, radiusX: 4, radiusY: 4, force: 1, id: 1 }];
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt });
  await sleep(40);
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
async function key(k, code, vk, modifiers = 0) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, modifiers });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers });
}

/** In-page measurement: everything that is checked after tapping cell i. */
function measure(i) {
  const inter = (a, b) =>
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const cells = [...document.querySelectorAll('.map .hx')];
  const me = cells[i];
  const cs = getComputedStyle(me);
  const svg = document.querySelector('.map svg').getBoundingClientRect();
  const cw = document.documentElement.clientWidth;
  const r = {
    label: me.getAttribute('aria-label'),
    selected: me.classList.contains('sel'),
    focusedMap: document.querySelector('.map svg').classList.contains('focused'),
    outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 ? `${cs.outlineStyle} ${cs.outlineWidth}` : null,
    nameOnMap: [...document.querySelectorAll('.map svg text')]
      .map((t) => t.textContent.trim())
      .filter((t) => t && me.getAttribute('aria-label').startsWith(`${t}:`)),
    caps: [],
  };
  for (const cap of document.querySelectorAll('.map .zone-cap')) {
    const c = cap.getBoundingClientRect();
    r.caps.push({
      text: cap.textContent,
      left: +c.left.toFixed(1),
      right: +c.right.toFixed(1),
      /*
       * The edge margin is 4 px, not zero. On an iPhone the label «ЛЮДИ И ПРАВИЛА»
       * was cut off by the edge, while in Chromium the same line sat 1.5 px from the
       * edge and formally "fit": Chromium's font is narrower than the iOS system font.
       * A lock without a margin would be green on a defect seen on a real device.
       */
      outside:
        c.left < Math.max(svg.left, 0) + 4 ||
        c.right > Math.min(svg.right, cw) - 4 ||
        c.top < svg.top ||
        c.bottom > svg.bottom,
      hits: cells
        .map((g) => ({ g, a: inter(c, g.querySelector('.hx-ring').getBoundingClientRect()) }))
        .filter((x) => x.a > 0.5)
        .map((x) => x.g.getAttribute('aria-label').split(':')[0]),
    });
  }
  return r;
}


const failures = [];
const fail = (w, msg) => failures.push(`[${w}px] ${msg}`);

/** One width in its own browser. Violations accumulate in `failures`. */
async function checkWidth(width) {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Page.navigate', { url: `${BASE}/${HASH}` });
  let n = 0;
  for (let t = 0; t < 60 && n === 0; t++) {
    await sleep(200);
    n = await evaluate(() => document.querySelectorAll('.map .hx').length).catch(() => 0);
  }
  if (n !== 18) {
    fail(width, `на карте ${n} сот вместо 18 — экран результата не открылся`);
    return;
  }
  await sleep(1200); // the light-up cascade

  let caps = 0;
  for (let i = 0; i < n; i++) {
    const at = await evaluate((i) => {
      const g = document.querySelectorAll('.map .hx')[i];
      g.scrollIntoView({ block: 'center' });
      const r = g.querySelector('.hx-ring').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, i);
    await sleep(60);
    await tap(at.x, at.y);
    await sleep(320);
    const m = await evaluate(measure, i);
    if (!m.selected) fail(width, `тап по «${m.label}» не выбрал участок`);
    if (!m.focusedMap) fail(width, `тап по «${m.label}» не погасил остальную карту`);
    if (m.outline) fail(width, `после тапа по «${m.label}» у соты рамка фокуса: ${m.outline}`);
    if (m.nameOnMap.length) fail(width, `имя «${m.nameOnMap[0]}» строкой на карте`);
    if (m.caps.length !== 1) fail(width, `подписей зоны на карте ${m.caps.length} вместо одной («${m.label}»)`);
    for (const c of m.caps) {
      caps++;
      if (c.outside) fail(width, `подпись «${c.text}» за краем карты/экрана [${c.left}..${c.right}]`);
      if (c.hits.length) fail(width, `подпись «${c.text}» лежит на сотах: ${c.hits.join(', ')}`);
    }
    await tap(at.x, at.y);
    await sleep(250);
    const still = await evaluate(() => document.querySelectorAll('.map .hx.sel').length);
    if (still !== 0) fail(width, `повторный тап по «${m.label}» не снял выбор`);
  }

  /*
   * WIDE FONT. The map-edge defect was seen on an iPhone, where the label font is
   * wider than in Chromium. The layout must hold a margin: the zone label tracking
   * is more than doubled (0.08em → 0.2em, the line gets about 15 % wider), and one
   * cell of each zone is checked the same way — in frame and not over cells.
   */
  await evaluate(() => {
    const s = document.createElement('style');
    s.textContent = '.opsdx .zone-cap { letter-spacing: 0.2em !important; }';
    document.head.append(s);
  });
  for (let i = 0; i < n; i += 3) {
    const at = await evaluate((i) => {
      const g = document.querySelectorAll('.map .hx')[i];
      g.scrollIntoView({ block: 'center' });
      const r = g.querySelector('.hx-ring').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, i);
    await sleep(60);
    await tap(at.x, at.y);
    await sleep(320);
    const m = await evaluate(measure, i);
    for (const c of m.caps) {
      if (c.outside) fail(width, `широкий шрифт: подпись «${c.text}» за краем [${c.left}..${c.right}]`);
      if (c.hits.length) fail(width, `широкий шрифт: подпись «${c.text}» лежит на сотах: ${c.hits.join(', ')}`);
    }
    await tap(at.x, at.y);
    await sleep(250);
  }

  // keyboard: from the mode switch, Tab leads to the first cell
  await evaluate(() => {
    document.activeElement?.blur?.();
    [...document.querySelectorAll('.switch button')].pop().focus();
  });
  await key('Tab', 'Tab', 9);
  await sleep(150);
  const kb = await evaluate(() => {
    const a = document.activeElement;
    if (!a?.classList?.contains('hx')) return { onCell: false, what: a?.outerHTML?.slice(0, 80) };
    const ring = a.querySelector('.hx-focus');
    const cs = getComputedStyle(a);
    return {
      onCell: true,
      ring: ring ? getComputedStyle(ring).stroke : 'нет элемента',
      ringWidth: ring ? parseFloat(getComputedStyle(ring).strokeWidth) : 0,
      outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 ? `${cs.outlineStyle} ${cs.outlineWidth}` : null,
    };
  });
  if (!kb.onCell) fail(width, `Tab не привёл на соту: ${kb.what}`);
  else {
    if (kb.ring === 'none' || kb.ring === 'нет элемента' || !(kb.ringWidth > 0)) {
      fail(width, `фокус с клавиатуры не виден: контур ${kb.ring}`);
    }
    if (kb.outline) fail(width, `с клавиатуры у соты прямоугольная рамка: ${kb.outline}`);
  }
  console.log(`${width}px: сот ${n}, подписей зоны проверено ${caps}, клавиатура: контур ${kb.ring ?? '—'}`);
}

for (const width of WIDTHS) {
  let browser;
  try {
    browser = await openBrowser();
    ws = new WebSocket(browser.url);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      const p = msg.id && pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
      else p.resolve(msg.result);
    };
    await checkWidth(width);
  } catch (e) {
    console.error(`✗ окружение [${width}px]: ${e.message}`);
    if (browser) await closeBrowser(browser);
    process.exit(2);
  }
  await closeBrowser(browser);
}

if (failures.length) {
  console.log(`\n✗ нарушений: ${failures.length}`);
  for (const f of failures) console.log(`  ${f}`);
  process.exit(1);
}
console.log('\n✓ карта: рамки фокуса нет, имени на карте нет, подпись зоны в кадре и не на сотах — на всех ширинах');
