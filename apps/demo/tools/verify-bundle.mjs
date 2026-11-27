#!/usr/bin/env node
/**
 * ГАРД НА УТЕЧКУ В СОБРАННЫЙ БАНДЛ.
 *
 * Проверка исходников (`src/guard.test.ts`) отвечает на вопрос «что мы
 * написали», эта — на вопрос «что реально уехало на публичный домен». Вопросы
 * разные: строка попадает в бандл и через зависимость, и через inline-ассет, и
 * через случайно скопированный файл в public/.
 *
 * Запуск: node tools/verify-bundle.mjs dist
 * Код возврата 1 — находка. Ставится в цепочку деплоя ПЕРЕД публикацией.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rules = JSON.parse(readFileSync(join(here, '..', 'guard', 'forbidden.json'), 'utf8'));

/**
 * Private stop-list: names of your own clients and internal projects are not kept
 * in the repository. Optional file `guard/stopwords.local.json` (ignored by git) or
 * the path in `DEMO_GUARD_STOPWORDS`; format — `guard/stopwords.example.json`.
 */
const privateList = process.env.DEMO_GUARD_STOPWORDS ?? join(here, '..', 'guard', 'stopwords.local.json');
if (existsSync(privateList)) {
  const extra = JSON.parse(readFileSync(privateList, 'utf8'));
  rules.stopwords = [...rules.stopwords, ...(extra.stopwords ?? [])];
  rules.binarySafe = [...rules.binarySafe, ...(extra.binarySafe ?? [])];
} else if (process.env.DEMO_GUARD_STOPWORDS !== undefined) {
  console.error(`✗ DEMO_GUARD_STOPWORDS points to a missing file: ${privateList}`);
  process.exit(1);
} else {
  console.warn(`⚠ private stop-list not found (${privateList}): the stop-word check covers only guard/forbidden.json`);
}

const target = resolve(process.argv[2] ?? 'dist');

// пропавший список — это не «хостов нет», а выключенная проверка: падаем
if (!Array.isArray(rules.externalHosts) || rules.externalHosts.length === 0) {
  console.error('✗ guard/forbidden.json: нет списка externalHosts — проверка внешних запросов выключена бы молча');
  process.exit(1);
}

/** Все файлы каталога рекурсивно. */
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/**
 * Поиск стоп-слов. Регистр игнорируется намеренно: «Client», «client» и
 * «CLIENT» — одна и та же утечка, а различать их значит ловить написание
 * вместо смысла.
 */
export function findStopwords(text, stopwords) {
  const hay = text.toLowerCase();
  return stopwords.filter((w) => hay.includes(w.toLowerCase()));
}

let files;
try {
  files = walk(target);
} catch {
  console.error(`✗ нет каталога ${target}: сначала собери — pnpm --filter @ops/demo build`);
  process.exit(1);
}

if (files.length === 0) {
  console.error(`✗ каталог ${target} пуст — проверять нечего, это не «всё чисто»`);
  process.exit(1);
}

/**
 * Бинарный ли файл — РЕШАЕТ ТОЛЬКО СОДЕРЖИМОЕ.
 *
 * 🔴 РАСШИРЕНИЕ БОЛЬШЕ НЕ УЧАСТВУЕТ. Ревью доказало сборкой: текстовый файл,
 * названный `brand.woff2`, объявлялся бинарным по имени, проверялся сокращённым
 * списком — и уехал в `dist` со строками клиентских имён и `import "@ops/tasks"`
 * при вердикте «✓ бандл чист». Имя файла выбирает тот, кто файл кладёт; гард,
 * который верит имени, проверяет вежливость, а не содержимое.
 *
 * Нулевой байт — признак, которого в тексте не бывает.
 */
export function isBinary(head) {
  return head.includes(0);
}

/**
 * Вытаскивает содержимое data:-URI в base64.
 *
 * 🔴 ЗАВЕДЕНО ПО ДОКАЗАННОЙ УТЕЧКЕ. Vite инлайнит мелкие ассеты (`assetsInlineLimit`)
 * прямо в JS как base64 — и подстрочный поиск по бандлу их не видит. Ревью
 * положило `src/assets/badge.svg` с именами клиентов, собрало, и оба гарда
 * ответили «чисто», хотя строка рендерится на публичной странице.
 */
export function decodeInlinedAssets(text) {
  const out = [];
  for (const m of text.matchAll(/data:[^;,\s"')]+;base64,([A-Za-z0-9+/=]{16,})/g)) {
    try {
      out.push(Buffer.from(m[1], 'base64').toString('utf8'));
    } catch {
      // битый base64 — не наша забота, пропускаем
    }
  }
  return out;
}

let found = 0;
let binaryChecked = 0;
for (const file of files) {
  const raw = readFileSync(file);
  const binary = isBinary(raw.subarray(0, 8192));
  const text = raw.toString('utf8').replace(/�/g, '');
  /**
   * 🔴 В БИНАРНИКАХ — ТОЛЬКО ДЛИННЫЕ МАРКЕРЫ. Замер: свежесобранная og.png
   * совпала с трёхбуквенным стоп-словом — три байта в сжатом потоке встречаются
   * случайно, и гард завалил публикацию чистой картинки. Ложная тревога здесь
   * опаснее пропуска: гард, который врёт, отключают целиком.
   */
  const list = binary ? rules.binarySafe : rules.stopwords;
  if (binary) binaryChecked++;
  const hits = findStopwords(text, list);
  /**
   * Инлайненные ассеты декодируются и проверяются ПОЛНЫМ списком: внутри
   * data:-URI лежит обычный текст, случайных совпадений там не бывает.
   */
  const inlined = binary ? [] : decodeInlinedAssets(text);
  for (const payload of inlined) {
    for (const w of findStopwords(payload, rules.stopwords)) {
      if (!hits.includes(w)) hits.push(`${w} (внутри инлайненного ассета)`);
    }
  }
  // запрещённые зависимости ищутся ВЕЗДЕ: имя пакета — длинная строка, ложных
  // совпадений в бинарных данных она не даёт
  const imports = rules.forbiddenImports.filter(
    (i) => text.includes(i) || inlined.some((p) => p.includes(i)),
  );
  // внешние хосты (шрифты Google) — длинные строки, ищутся везде, как зависимости
  const hosts = rules.externalHosts.filter(
    (h) => text.toLowerCase().includes(h.toLowerCase()) || inlined.some((p) => p.toLowerCase().includes(h.toLowerCase())),
  );
  if (hits.length > 0 || imports.length > 0 || hosts.length > 0) {
    found++;
    console.error(`✗ ${file}`);
    for (const h of hits) console.error(`    стоп-слово: ${h}`);
    for (const i of imports) console.error(`    запрещённая зависимость: ${i}`);
    for (const h of hosts) console.error(`    внешний хост (запрос мимо обещания «ничего не отправляется»): ${h}`);
  }
}

if (found > 0) {
  console.error(`\n✗ утечка в бандле: файлов с находками — ${found}. Публиковать нельзя.`);
  process.exit(1);
}

console.log(
  `✓ бандл чист: файлов ${files.length} (из них бинарных ${binaryChecked}), ` +
    `стоп-слов ${rules.stopwords.length}, запрещённых зависимостей ${rules.forbiddenImports.length}`,
);
if (binaryChecked > 0) {
  // ослабление проверки объявляется ВСЛУХ: молчаливое сужение читалось бы как
  // «проверено полностью»
  console.log(
    `  ⚠ бинарные файлы (${binaryChecked}) проверены сокращённым списком из ${rules.binarySafe.length} длинных маркеров — короткие слова в сжатых данных совпадают случайно`,
  );
}
