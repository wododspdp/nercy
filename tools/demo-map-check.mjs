#!/usr/bin/env node
/**
 * БРАУЗЕРНЫЙ ЗАМОК КАРТЫ-СОТ: прямоугольники в настоящем браузере, а не
 * переменные в разметке.
 *
 * Зачем отдельно от vitest. Три находки владельца (iPhone, Threads, 375 px,
 * 24.09) были видны только на экране: чёрная рамка фокуса после тапа, имя
 * участка поверх соседних сот и подписи зоны, подпись левой зоны за краем
 * карты. Разметка при этом валидна — SSR-замки в `map-state.test.ts` и оценки
 * в `honeycomb.test.ts` стерегут причину, а этот скрипт меряет СЛЕДСТВИЕ.
 *
 * Что делает, на 360/375/390 px с эмуляцией тач-устройства (touch + mobile):
 *  - тапает КАЖДУЮ из 18 сот касанием (Input.dispatchTouchEvent) и проверяет:
 *    сота выбрана, у неё нет outline (outlineStyle none или ширина 0), на
 *    карте нет строки имени участка, подпись активной зоны целиком внутри
 *    видимой области карты (svg) и экрана (clientWidth) с полем 4 px и не
 *    пересекает ни одной соты; остальная карта гаснет (класс focused);
 *  - то же для подписи каждой зоны с ШИРОКИМ шрифтом (трекинг 0.2em): на
 *    iPhone шрифт шире, чем в Chromium, и без запаса замок был бы зелёным
 *    на дефекте с экрана владельца;
 *  - повторным тапом снимает выбор — и проверяет, что выбора нет;
 *  - с клавиатуры (Tab) проверяет, что у соты в фокусе виден контур
 *    `.hx-focus` (stroke не none) и по-прежнему нет прямоугольной рамки.
 *
 * Запуск: поднять dev-сервер (`pnpm --filter @ops/demo dev -- --port 5490`),
 * затем из корня репо `node tools/demo-map-check.mjs [http://127.0.0.1:5490]`.
 *
 * Почему в корневом `tools/`, а не в `apps/demo/tools/`: гард демо
 * (`guard.test.ts`) запрещает сетевые вызовы во всём, что лежит в каталоге
 * демо, — а этому скрипту нужно спросить у локального браузера адрес отладки.
 * Это инструмент разработчика, а не код страницы; обходить гард ради него
 * было бы хуже, чем держать скрипт рядом с остальными инструментами репо.
 * Код выхода 1 — хотя бы одно нарушение; 2 — окружение (нет браузера/сервера).
 * Без зависимостей: Chrome/Edge по CDP через встроенный WebSocket Node.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BASE = process.argv[2] ?? 'http://127.0.0.1:5490';
// ответы, при которых открывается экран результата «Как есть» с 14 задетыми участками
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
 * 🔴 СВОЙ БРАУЗЕР НА КАЖДУЮ ШИРИНУ. На одном браузере второй прогон вешал
 * `Input.dispatchTouchEvent` без ответа: после смены метрик и перехода
 * эмуляция касаний не переживала прошлую ширину. Чистый запуск дороже на
 * секунду, зато ширины не делят ни состояние, ни фокус.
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
    /* соединение уже закрыто */
  }
  b.chrome.kill();
  await sleep(300);
  try {
    rmSync(b.profile, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    /* профиль держит завершающийся браузер — не повод ронять вердикт */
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
    // ответ, потерянный при смене документа, не должен вешать прогон навсегда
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

/** Замер в странице: всё, что проверяется после тапа по соте i. */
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
       * Поле у края — 4 px, а не ноль. На iPhone подпись «ЛЮДИ И ПРАВИЛА»
       * обрезалась краем, а в Chromium та же строка стояла в 1.5 px от края и
       * формально «влезала»: шрифт Chromium уже системного на iOS. Замок без
       * поля был бы зелёным на дефекте с экрана владельца.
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

/** Одна ширина в своём браузере. Нарушения копятся в `failures`. */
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
  await sleep(1200); // каскад зажигания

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
   * ШИРОКИЙ ШРИФТ. Дефект с края карты владелец видел на iPhone, где шрифт
   * подписи шире, чем в Chromium. Раскладка обязана выдерживать запас: трекинг
   * подписи зоны удваивается (0.08em → 0.2em, строка шире примерно на 15 %),
   * и по одной соте каждой зоны проверяется то же — в кадре и не на сотах.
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

  // клавиатура: от переключателя режимов Tab ведёт на первую соту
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
