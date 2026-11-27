#!/usr/bin/env node
/**
 * GUARD AGAINST LEAKS INTO THE BUILT BUNDLE.
 *
 * The source check (`src/guard.test.ts`) answers "what did we write"; this
 * one answers "what actually shipped to the public domain". The questions
 * differ: a string can get into the bundle through a dependency, through an
 * inlined asset, or through a file accidentally copied into public/.
 *
 * Run: node tools/verify-bundle.mjs dist
 * Exit code 1 — a finding. Goes into the deploy chain BEFORE publishing.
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

// a missing list is not "no hosts" but a disabled check: fail
if (!Array.isArray(rules.externalHosts) || rules.externalHosts.length === 0) {
  console.error('✗ guard/forbidden.json: нет списка externalHosts — проверка внешних запросов выключена бы молча');
  process.exit(1);
}

/** All files of a directory, recursively. */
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
 * Stop-word search. Case is ignored on purpose: "Client", "client" and
 * "CLIENT" are the same leak, and telling them apart would mean catching the
 * spelling instead of the meaning.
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
 * Whether a file is binary is DECIDED BY CONTENT ONLY.
 *
 * 🔴 THE EXTENSION NO LONGER COUNTS. Proven by a build: a text file named
 * `brand.woff2` was declared binary by its name, checked with the shortened
 * list — and shipped to `dist` with client names and `import "@ops/tasks"`
 * under the verdict "bundle is clean". The file name is chosen by whoever
 * adds the file; a guard that trusts the name checks politeness, not content.
 *
 * A zero byte is a sign that does not occur in text.
 */
export function isBinary(head) {
  return head.includes(0);
}

/**
 * Extracts the contents of base64 data: URIs.
 *
 * 🔴 INTRODUCED AFTER A PROVEN LEAK. Vite inlines small assets
 * (`assetsInlineLimit`) straight into JS as base64 — and a substring search
 * over the bundle does not see them. A `src/assets/badge.svg` with client
 * names was built in, and both guards answered "clean" although the string is
 * rendered on the public page.
 */
export function decodeInlinedAssets(text) {
  const out = [];
  for (const m of text.matchAll(/data:[^;,\s"')]+;base64,([A-Za-z0-9+/=]{16,})/g)) {
    try {
      out.push(Buffer.from(m[1], 'base64').toString('utf8'));
    } catch {
      // broken base64 is not our concern — skip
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
   * 🔴 IN BINARIES — LONG MARKERS ONLY. Measured: a freshly built og.png matched
   * a three-letter stop word — three bytes in a compressed stream occur by
   * chance, and the guard blocked publishing a clean image. A false alarm is
   * more dangerous here than a miss: a guard that lies gets disabled entirely.
   */
  const list = binary ? rules.binarySafe : rules.stopwords;
  if (binary) binaryChecked++;
  const hits = findStopwords(text, list);
  /**
   * Inlined assets are decoded and checked with the FULL list: a data: URI
   * holds ordinary text, where chance matches do not occur.
   */
  const inlined = binary ? [] : decodeInlinedAssets(text);
  for (const payload of inlined) {
    for (const w of findStopwords(payload, rules.stopwords)) {
      if (!hits.includes(w)) hits.push(`${w} (внутри инлайненного ассета)`);
    }
  }
  // forbidden dependencies are searched EVERYWHERE: a package name is a long
  // string and gives no false matches in binary data
  const imports = rules.forbiddenImports.filter(
    (i) => text.includes(i) || inlined.some((p) => p.includes(i)),
  );
  // external hosts (Google fonts) are long strings, searched everywhere like the dependencies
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
  // a relaxed check is announced OUT LOUD: a silent narrowing would read as
  // "fully checked"
  console.log(
    `  ⚠ бинарные файлы (${binaryChecked}) проверены сокращённым списком из ${rules.binarySafe.length} длинных маркеров — короткие слова в сжатых данных совпадают случайно`,
  );
}
