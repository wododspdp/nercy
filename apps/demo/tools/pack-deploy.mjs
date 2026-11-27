#!/usr/bin/env node
/**
 * BUILDS THE DEPLOY BUNDLE: one self-extracting bash script with everything needed.
 *
 * Why one script instead of copying files one by one: the deploy is a single ssh
 * session that receives a ready bundle, so a half-copied tree never reaches the
 * server and the integrity of every file is checked after unpacking.
 *
 * The script sends NOTHING by itself: running ssh is the operator's action, this
 * only prepares `deploy-bundle.sh` and prints the command.
 *
 * Run: node tools/pack-deploy.mjs
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..');
const out = join(app, 'deploy-bundle.sh');

/** What is shipped to the server. Everything else (dist, node_modules) is built there. */
const INCLUDE_FILES = [
  'package.json',
  'index.html',
  'vite.config.ts',
  'tsconfig.json',
  'tsconfig.standalone.json',
  'nginx.conf',
  'Dockerfile',
  'docker-compose.demo.yml',
  'guard/forbidden.json',
  'tools/verify-bundle.mjs',
];
/**
 * 🔴 BY DIRECTORIES, NOT BY NAME. `public/og.png` used to be written into the
 * file list — and robots.txt, sitemap.xml, llms.txt added later would silently
 * stay on the local machine: the bundle would build "successfully", while on
 * the server a crawler would again get index.html instead of robots. A
 * hand-written list goes stale quietly.
 */
const INCLUDE_DIRS = ['src', 'public'];

/** Tests are not shipped to the server: they run here, and the image must stay thin. */
const SKIP = /\.test\.ts$/;

function walk(dir) {
  const acc = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) acc.push(...walk(full));
    else if (!SKIP.test(entry)) acc.push(full);
  }
  return acc;
}

const files = [
  ...INCLUDE_FILES.map((f) => join(app, f)),
  ...INCLUDE_DIRS.flatMap((d) => walk(join(app, d))),
];

const parts = [];
let bytes = 0;
for (const file of files) {
  const rel = relative(app, file).split('\\').join('/');
  const raw = readFileSync(file);
  bytes += raw.length;
  parts.push({ rel, b64: raw.toString('base64'), sha: createHash('sha256').update(raw).digest('hex') });
}

/**
 * Files travel as base64 — for two reasons at once: the binary og.png would
 * not survive a heredoc, and `$` in any text file will not be expanded by the
 * shell (a scrypt hash in .env once got mangled this way).
 */
const body = parts
  .map(
    (p) => `mkdir -p "$(dirname "${p.rel}")"
printf '%s' '${p.b64}' | base64 -d > "${p.rel}"
echo "${p.sha}  ${p.rel}" >> .deploy-manifest`,
  )
  .join('\n');

const script = `#!/usr/bin/env bash
# СГЕНЕРИРОВАНО tools/pack-deploy.mjs — правь исходники, не этот файл.
# Разворачивает демо в ~/diagnost и поднимает контейнер за Traefik.
set -euo pipefail

TARGET="\${DEPLOY_DIR:-$HOME/diagnost}"
mkdir -p "$TARGET"
cd "$TARGET"
rm -f .deploy-manifest

${body}

# целостность: sha256 каждого файла сверяется ПОСЛЕ распаковки, иначе «файлы
# доехали» доказывалось бы самим фактом отсутствия ошибки
sha256sum -c .deploy-manifest > /dev/null && echo "INTEGRITY OK: $(wc -l < .deploy-manifest) файлов"

# Сухой прогон: распаковка и сверка без docker. Нужен, чтобы бандл можно было
# проверить ДО выкатки на живой сервер.
if [ -n "\${DEPLOY_SKIP_DOCKER:-}" ]; then
  echo "DRY RUN: docker пропущен по DEPLOY_SKIP_DOCKER"
  exit 0
fi

sudo docker compose -f docker-compose.demo.yml up -d --build

# пруф: контейнер健 и отвечает изнутри сети
sleep 4
sudo docker compose -f docker-compose.demo.yml ps
echo "--- локальный ответ контейнера ---"
sudo docker exec diagnost wget -q -O /dev/null http://127.0.0.1/ && echo "nginx: 200"
echo "DEPLOY DONE"
`;

writeFileSync(out, script.replace(/健/g, ' жив'), 'utf8');

/**
 * Completeness lock: every file from public must end up in the bundle. The
 * check is cheap, while an omission is only discovered by an external audit
 * already in production.
 */
const packed = new Set(parts.map((p) => p.rel));
const missing = walk(join(app, 'public'))
  .map((f) => relative(app, f).split('\\').join('/'))
  .filter((rel) => !packed.has(rel));
if (missing.length > 0) {
  console.error(`✗ в бандл не попали файлы public: ${missing.join(', ')}`);
  process.exit(1);
}

const kb = Math.round(bytes / 1024);
console.log(`✓ ${out}`);
console.log(`  файлов ${parts.length}, исходников ${kb} КБ, скрипт ${Math.round(script.length / 1024)} КБ`);
console.log('');
console.log('Дальше — один заход на сервер:');
console.log("  ssh <your-server> 'bash -s' < apps/demo/deploy-bundle.sh");
console.log('');
console.log('Проверка снаружи ПОСЛЕ выкатки (с локальной машины):');
console.log('  curl -sk -o /dev/null -w "%{http_code}\\n" https://<your-domain>/');
