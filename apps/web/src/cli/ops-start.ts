/**
 * `ops start <dir> [--title «…»] [--json]` — creates a founder workspace (docs/agent/INTERFACE.md):
 *
 *   <dir>/nercy.json   {"nercyWorkspace": 1, "model": "model.json", "createdAt": ISO}
 *   <dir>/model.json   a minimal VALID model package: one arrival, one step; every number is a gap with the question to ask
 *   <dir>/sources.md   where each number came from, in the founder's words (the agent appends)
 *   <dir>/journal.md   dated log of what the agent asked, what changed, what the picture said
 *   <dir>/data/        exports and logs the founder drops in
 *   <dir>/out/         command outputs
 *
 * Never overwrites: if any workspace file already exists in <dir> the command refuses (status `refused`, nothing written).
 * The starter numbers are placeholders the engine needs to run; their marks say "not set" (`status: gap`), so readiness,
 * the completeness score and `ops next` treat them as unknown, not as facts.
 */
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { envelope, opsMeta, issue, type OpsDoc } from './envelope.js';
import { opsValidate, toJson, writeAtomic } from './ops-run.js';

export const WORKSPACE_FILES = ['nercy.json', 'model.json', 'sources.md', 'journal.md'] as const;
export const WORKSPACE_DIRS = ['data', 'out'] as const;
export const START_USAGE = 'usage: ops start <каталог> [--title «название»] [--json]   (рабочая папка основателя: nercy.json, model.json, sources.md, journal.md, data/, out/; существующую не перезаписывает)';

export interface StartResult { dir: string; model: string; files: string[]; dirs: string[]; next: string }

const ZERO = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';
const gap = (question: string) => ({ value: null, source: 'unset', status: 'gap', confidence: 'draft', question, askWhom: 'основатель' });

/** The starter package: one arrival → one step → exit. Values are engine placeholders; every mark is a gap. */
export function starterModel(title: string, createdAt: string): Record<string, unknown> {
  return {
    kind: 'ops-architect/model-package',
    contractVersion: '1.0.0',
    manifest: { packageId: 'workspace', title, createdAt, hashes: { model: ZERO, parameters: ZERO } },
    model: {
      timeUnit: 'hour',
      source: { lambda: 1, cv: 1, route: 'STEP1' },
      stations: [{ id: 'STEP1', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
    },
    parameters: {
      'source.lambda': gap('Сколько заявок (клиентов, обращений) приходит в час в рабочее время? Есть ли выгрузка с датой и временем каждой?'),
      'source.cv': gap('Заявки идут ровно или волнами (утром, в понедельник больше)?'),
      'STEP1.serviceMean': gap('Сколько часов занимает основная работа по одной заявке — от начала до конца?'),
      'STEP1.serviceCv': gap('Бывает ли, что работа по заявке занимает в разы дольше обычного? Как часто?'),
      'STEP1.servers': gap('Сколько человек одновременно делают эту работу?'),
    },
    assumptions: [{ id: 'starter', text: 'ЗАГЛУШКА ops start: один приход и один шаг; числа модели — технические заглушки для движка, у всех метка «не задано». Заменить по ответам основателя.', origin: 'agent' }],
  };
}

const sourcesMd = (createdAt: string): string => `# Источники чисел

Где взято каждое число модели — словами основателя. Агент дописывает строку на каждое число.

| Число (путь в model.json) | Значение | Откуда (слова основателя / файл в data/) | Метка | Дата |
|---|---|---|---|---|

Создано: ${createdAt}
`;

const journalMd = (createdAt: string): string => `# Журнал

Что агент спросил, что поменялось в модели, что сказала картина (\`ops next\`). Новые записи — сверху.

## ${createdAt.slice(0, 10)}
- Создана рабочая папка (\`ops start\`): заготовка модели — один приход, один шаг, все числа «не задано».
- Дальше: \`ops next .\` — что спросить у основателя первым.
`;

export function parseStartArgs(argv: readonly string[]): { ok: true; dir: string; title: string; json: boolean } | { ok: false; error: string } {
  const rest = argv.slice(1);
  const pos: string[] = [];
  let title: string | undefined; let json = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--json') { json = true; continue; }
    if (a === '--title') {
      const v = rest[i + 1];
      if (v === undefined || v.startsWith('--')) return { ok: false, error: '--title: нет значения' };
      if (title !== undefined) return { ok: false, error: '--title указан дважды' };
      title = v; i++; continue;
    }
    if (a.startsWith('--')) return { ok: false, error: `неизвестный флаг ${a}` };
    pos.push(a);
  }
  if (pos.length !== 1) return { ok: false, error: `ops start: нужен ровно один каталог, получено ${pos.length}` };
  return { ok: true, dir: pos[0]!, title: title ?? 'Рабочая модель основателя', json };
}

/** Creates the workspace. `now` is injectable for tests. */
export function opsStart(dir: string, title: string, now: () => Date = () => new Date()): OpsDoc<StartResult> {
  const meta = opsMeta('start', { dir: basename(dir) });
  if (existsSync(dir) && !statSync(dir).isDirectory()) return envelope('refused', meta, [issue('E_WORKSPACE', `«${basename(dir)}» — файл, а не каталог`)]);
  const taken = WORKSPACE_FILES.filter((f) => existsSync(join(dir, f)));
  if (taken.length > 0) {
    return envelope('refused', meta, [issue('E_WORKSPACE_EXISTS', `в «${basename(dir)}» уже есть рабочая папка (${taken.join(', ')}) — ops start ничего не перезаписывает`, '/', `продолжайте в ней: ops next ${dir}; новую — в другом каталоге`)]);
  }
  const createdAt = now().toISOString();
  const model = starterModel(title, createdAt);
  const modelText = toJson(model);
  // the starter must pass the same check as any model — otherwise it is a bug of this command, not of the founder
  const v = opsValidate(modelText, 'model.json');
  if (v.code !== 0) return envelope('error', meta, [issue('E_STARTER', `заготовка не прошла ops validate: ${v.doc.errors.map((e) => e.text).join('; ')}`)]);
  mkdirSync(dir, { recursive: true });
  for (const d of WORKSPACE_DIRS) mkdirSync(join(dir, d), { recursive: true });
  writeAtomic(join(dir, 'model.json'), modelText);
  writeAtomic(join(dir, 'sources.md'), sourcesMd(createdAt));
  writeAtomic(join(dir, 'journal.md'), journalMd(createdAt));
  // nercy.json last: its presence means "the workspace is complete"
  writeAtomic(join(dir, 'nercy.json'), toJson({ nercyWorkspace: 1, model: 'model.json', createdAt }));
  return envelope('ok', meta, [], [], { dir: basename(dir), model: 'model.json', files: [...WORKSPACE_FILES], dirs: [...WORKSPACE_DIRS], next: `ops next ${dir}` });
}

export async function opsStartMain(argv: readonly string[], log: (s: string) => void, stdout: (s: string) => void): Promise<number> {
  const p = parseStartArgs(argv);
  if (!p.ok) {
    log(`ops: ${p.error}\n${START_USAGE}`);
    stdout(toJson(envelope('error', opsMeta('start'), [issue('E_ARGS', p.error)])));
    return 2;
  }
  let doc: OpsDoc<StartResult>;
  try { doc = opsStart(p.dir, p.title); } catch (e) {
    doc = envelope('error', opsMeta('start', { dir: basename(p.dir) }), [issue('E_WRITE', `рабочая папка не создана: ${e instanceof Error ? e.message : String(e)}`)]);
  }
  if (p.json) stdout(toJson(doc));
  if (doc.status === 'ok') {
    const lines = [
      `Рабочая папка создана: ${p.dir}`,
      '  nercy.json, model.json (заготовка: один приход, один шаг, все числа «не задано»), sources.md, journal.md, data/, out/',
      `Дальше: ops next ${p.dir} — что спросить у основателя первым.`,
    ];
    if (p.json) for (const l of lines) log(`ops: ${l}`); else stdout(lines.join('\n') + '\n');
  } else {
    const msg = doc.errors.map((e) => `${e.text}${e.hint !== undefined ? ` (${e.hint})` : ''}`).join('; ');
    log(`ops: ops start — ${doc.status}: ${msg}`);
    if (!p.json) stdout(`ops start: ${msg}\n`);
  }
  return doc.code;
}
