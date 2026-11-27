#!/usr/bin/env node
/**
 * СБОРКА ДЕПЛОЙ-БАНДЛА: один самораспаковывающийся bash-скрипт со всем нужным.
 *
 * Why one script instead of copying files one by one: the deploy is a single ssh
 * session that receives a ready bundle, so a half-copied tree never reaches the
 * server and the integrity of every file is checked after unpacking.
 *
 * The script sends NOTHING by itself: running ssh is the operator's action, this
 * only prepares `deploy-bundle.sh` and prints the command.
 *
 * Запуск: node tools/pack-deploy.mjs
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..');
const out = join(app, 'deploy-bundle.sh');

/** Что уезжает на сервер. Всё остальное (dist, node_modules) собирается там. */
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
 * 🔴 КАТАЛОГАМИ, А НЕ ПОИМЁННО. `public/og.png` был вписан в список файлов —
 * и добавленные позже robots.txt, sitemap.xml, llms.txt молча остались бы на
 * локальной машине: бандл собрался бы «успешно», а на сервере краулер снова
 * получал бы index.html вместо robots. Перечисление руками устаревает тихо.
 */
const INCLUDE_DIRS = ['src', 'public'];

/** Тесты на сервер не едут: они гоняются здесь, а образ должен быть тонким. */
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
 * Файлы едут base64 — по двум причинам сразу: бинарная og.png не переживёт
 * heredoc, а `$` в любом текстовом файле не будет подставлен шеллом
 * (грабли scrypt-хэша в .env стоили отдельного расследования).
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
 * Замок на полноту: каждый файл из public обязан оказаться в бандле. Проверка
 * дешёвая, а пропуск обнаруживается только внешним аудитом уже на проде.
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
