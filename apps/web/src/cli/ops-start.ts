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
import { getLang, tr } from '@ops/core';
import { envelope, opsMeta, issue, type OpsDoc } from './envelope.js';
import { opsValidate, toJson, writeAtomic } from './ops-run.js';

export const WORKSPACE_FILES = ['nercy.json', 'model.json', 'sources.md', 'journal.md'] as const;
export const WORKSPACE_DIRS = ['data', 'out'] as const;
export const startUsage = (): string => tr(
  'usage: ops start <каталог> [--title «название»] [--json]   (рабочая папка основателя: nercy.json, model.json, sources.md, journal.md, data/, out/; существующую не перезаписывает)',
  'usage: ops start <dir> [--title "name"] [--json]   (founder workspace: nercy.json, model.json, sources.md, journal.md, data/, out/; never overwrites an existing one)',
);

export interface StartResult { dir: string; model: string; files: string[]; dirs: string[]; next: string }

const ZERO = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';
const gap = (question: string) => ({ value: null, source: 'unset', status: 'gap', confidence: 'draft', question, askWhom: tr('основатель', 'founder') });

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
      'source.lambda': gap(tr('Сколько заявок (клиентов, обращений) приходит в час в рабочее время? Есть ли выгрузка с датой и временем каждой?',
        'How many requests (customers, inquiries) come in per hour during working hours? Is there an export with the date and time of each one?')),
      'source.cv': gap(tr('Заявки идут ровно или волнами (утром, в понедельник больше)?', 'Do requests come in evenly or in waves (more in the morning, on Mondays)?')),
      'STEP1.serviceMean': gap(tr('Сколько часов занимает основная работа по одной заявке — от начала до конца?', 'How many hours does the main work on one request take, from start to finish?')),
      'STEP1.serviceCv': gap(tr('Бывает ли, что работа по заявке занимает в разы дольше обычного? Как часто?', 'Does the work on a request sometimes take several times longer than usual? How often?')),
      'STEP1.servers': gap(tr('Сколько человек одновременно делают эту работу?', 'How many people do this work at the same time?')),
    },
    assumptions: [{ id: 'starter', text: tr('ЗАГЛУШКА ops start: один приход и один шаг; числа модели — технические заглушки для движка, у всех метка «не задано». Заменить по ответам основателя.',
      'PLACEHOLDER from ops start: one arrival and one step; the model numbers are technical placeholders for the engine, all marked "not set". Replace them with the founder\'s answers.'), origin: 'agent' }],
  };
}

const sourcesMd = (createdAt: string): string => tr(`# Источники чисел

Где взято каждое число модели — словами основателя. Агент дописывает строку на каждое число.

| Число (путь в model.json) | Значение | Откуда (слова основателя / файл в data/) | Метка | Дата |
|---|---|---|---|---|

Создано: ${createdAt}
`, `# Sources of numbers

Where each number of the model came from, in the founder's words. The agent appends one row per number.

| Number (path in model.json) | Value | Where from (founder's words / file in data/) | Mark | Date |
|---|---|---|---|---|

Created: ${createdAt}
`);

const journalMd = (createdAt: string): string => tr(`# Журнал

Что агент спросил, что поменялось в модели, что сказала картина (\`ops next\`). Новые записи — сверху.

## ${createdAt.slice(0, 10)}
- Создана рабочая папка (\`ops start\`): заготовка модели — один приход, один шаг, все числа «не задано».
- Дальше: \`ops next .\` — что спросить у основателя первым.
`, `# Journal

What the agent asked, what changed in the model, what the picture said (\`ops next\`). Newest entries first.

## ${createdAt.slice(0, 10)}
- Workspace created (\`ops start\`): a starter model with one arrival and one step, every number "not set".
- Next: \`ops next .\` shows what to ask the founder first.
`);

export function parseStartArgs(argv: readonly string[]): { ok: true; dir: string; title: string; json: boolean } | { ok: false; error: string } {
  const rest = argv.slice(1);
  const pos: string[] = [];
  let title: string | undefined; let json = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--json') { json = true; continue; }
    if (a === '--title') {
      const v = rest[i + 1];
      if (v === undefined || v.startsWith('--')) return { ok: false, error: tr('--title: нет значения', '--title: missing value') };
      if (title !== undefined) return { ok: false, error: tr('--title указан дважды', '--title given twice') };
      title = v; i++; continue;
    }
    if (a.startsWith('--')) return { ok: false, error: tr(`неизвестный флаг ${a}`, `unknown flag ${a}`) };
    pos.push(a);
  }
  if (pos.length !== 1) return { ok: false, error: tr(`ops start: нужен ровно один каталог, получено ${pos.length}`, `ops start: exactly one directory expected, got ${pos.length}`) };
  return { ok: true, dir: pos[0]!, title: title ?? tr('Рабочая модель основателя', "Founder's working model"), json };
}

/** Creates the workspace. `now` is injectable for tests. */
export function opsStart(dir: string, title: string, now: () => Date = () => new Date()): OpsDoc<StartResult> {
  const meta = opsMeta('start', { dir: basename(dir) });
  if (existsSync(dir) && !statSync(dir).isDirectory()) return envelope('refused', meta, [issue('E_WORKSPACE', tr(`«${basename(dir)}» — файл, а не каталог`, `"${basename(dir)}" is a file, not a directory`))]);
  const taken = WORKSPACE_FILES.filter((f) => existsSync(join(dir, f)));
  if (taken.length > 0) {
    return envelope('refused', meta, [issue('E_WORKSPACE_EXISTS',
      tr(`в «${basename(dir)}» уже есть рабочая папка (${taken.join(', ')}) — ops start ничего не перезаписывает`, `"${basename(dir)}" already holds a workspace (${taken.join(', ')}); ops start never overwrites anything`), '/',
      tr(`продолжайте в ней: ops next ${dir}; новую — в другом каталоге`, `continue in it: ops next ${dir}; for a new one use another directory`))]);
  }
  const createdAt = now().toISOString();
  const model = starterModel(title, createdAt);
  const modelText = toJson(model);
  // the starter must pass the same check as any model — otherwise it is a bug of this command, not of the founder
  const v = opsValidate(modelText, 'model.json');
  if (v.code !== 0) return envelope('error', meta, [issue('E_STARTER', tr(`заготовка не прошла ops validate: `, `the starter model failed ops validate: `) + v.doc.errors.map((e) => e.text).join('; '))]);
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
    log(`ops: ${p.error}\n${startUsage()}`);
    stdout(toJson(envelope('error', opsMeta('start'), [issue('E_ARGS', p.error)])));
    return 2;
  }
  let doc: OpsDoc<StartResult>;
  try { doc = opsStart(p.dir, p.title); } catch (e) {
    doc = envelope('error', opsMeta('start', { dir: basename(p.dir) }), [issue('E_WRITE', tr('рабочая папка не создана: ', 'workspace not created: ') + (e instanceof Error ? e.message : String(e)))]);
  }
  if (p.json) stdout(toJson(doc));
  if (doc.status === 'ok') {
    const lines = getLang() === 'en' ? [
      `Workspace created: ${p.dir}`,
      '  nercy.json, model.json (starter: one arrival, one step, every number "not set"), sources.md, journal.md, data/, out/',
      `Next: ops next ${p.dir} shows what to ask the founder first.`,
    ] : [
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
