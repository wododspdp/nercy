/**
 * U3-П2: прогоны сторожа происхождения — КАЖДАЯ команда хаба `ops` на настоящих кейсах docs/cases/* (модели кейсов,
 * журнал synthetic-log, выгрузки-синтетика import) с малым окном. Входы — от настоящих производителей: варианты —
 * `ops variant`, формы — `ops discover --fit-out`, журнал — `ops visits` / `ops import`, реестр — `ops forecast record`.
 * Модули без кейса (запасы, проекты, люди в динамике) — примеры контракта `contract/examples/modules`.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { guardDoc, newGuardResult, type GuardResult } from './provenance-guard.js';
import { WHITELIST, GUARD_EXEMPT } from './provenance-whitelist.js';
import { opsMain } from '../cli/ops-run.js';
import { loadNet } from '../cli/ops-more.js';
import { exportSandbox, SANDBOX_SINK } from '../logic/sandbox.js';
import { setMark } from '../logic/param-marks.js';
import { visitLogRep } from '../logic/org-view.js'; // U3-П2 (интеграция): журнал для ops twin — тот же производитель, что в ops-twin.test
import { eventsCsv, type JEvent } from '../logic/event-journal.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url)).replace(/[\\/]$/, '');
export const CASES_DIR = join(ROOT, 'docs', 'cases');
const MOD = join(ROOT, 'contract', 'examples', 'modules');
const FX = join(ROOT, 'apps', 'web', 'src', 'cli', '__fixtures__', 'import');
const FXD = join(ROOT, 'apps', 'web', 'src', 'cli', '__fixtures__', 'draft');
const FXA = join(ROOT, 'apps', 'web', 'src', 'cli', '__fixtures__', 'ask', 'corpus.json');
const CARDS = join(ROOT, 'docs', 'priors', 'cards');
/** U3-П2 (интеграция): команды этапов 8–10, слитые в хаб, — по одному кейсу в быстром наборе; полный — деньги и риски на всех */
export const NEW_PER_CASE: ReadonlySet<string> = new Set(['money', 'risks']);

/** набор сцен для `ops scenes` (пишется в tmp перед прогоном) */
export const SCENE_SET = { kind: 'ops-scenes', axes: [{ name: 'поток', values: { 'как есть': [], 'пик +20 %': [{ scale: 'source.lambda', by: 1.2 }] } }] };

export interface GuardRun {
  /** подпись прогона (кейс · команда) */
  label: string;
  argv: string[];
  /** куда команда пишет конверт: файл (`--out`) или stdout */
  envelopeAt: 'stdout' | string;
  /** конверт обязан быть ok (иначе сторож смотрел бы пустой отказ) */
  mustOk?: boolean;
  /** U3-П2 (интеграция): подготовка входа из вывода прошлых прогонов (ответы поля по выданному бланку) */
  before?: () => void;
  /** известное нарушение схемы выхода с Б-номером (конверт сторожем смотрится; стало по схеме — провал «снимите») */
  schemaGap?: string;
}

/** кейс → модель, рычаги для вариантов, шаг для agent-step/slow, окно (единицы кейса — часы) */
export const GUARD_CASES = [
  { name: 'clinic', model: 'model.json', levers: ['draw_evening', 'hire_ther'], warmup: 100, horizon: 1500 },
  { name: 'autoservice', model: 'model.json', levers: ['hire_mech', 'late_shift'], warmup: 100, horizon: 1500 },
  { name: 'restaurant', model: 'model.json', levers: ['cook4', 'courier3'], warmup: 100, horizon: 1500 },
  { name: 'b2b-sales', model: 'net.json', levers: ['ae4', 'sdr3'], warmup: 336, horizon: 2000 },
  { name: 'manufacturing', model: 'net.json', levers: ['asm5', 'cut_fast'], warmup: 168, horizon: 1000 },
  { name: 'warehouse-delivery', model: 'net.json', levers: ['night3'], warmup: 72, horizon: 400 },
] as const;

/**
 * Тяжёлые команды (перебор вилок, сочетания, VOI, страница собственника) — минуты на ресторане и складе; в быстром
 * наборе они идут на `HEAVY_ON` кейсах, в полном (`full: true`, provenance-guard.slow.test.ts) — на всех.
 */
export const HEAVY_CMDS: ReadonlySet<string> = new Set(['explain', 'report', 'report --vs', 'report --onepager', 'readiness --voi', 'run --full', 'readiness --voi-interior']);
export const HEAVY_ON: ReadonlySet<string> = new Set(['autoservice', 'b2b-sales', 'manufacturing']);

export function guardRuns(tmp: string, opts: { full?: boolean } = {}): GuardRun[] {
  const runs: GuardRun[] = [];
  const o = (f: string) => join(tmp, f);
  for (const c of GUARD_CASES) {
    const m = join(CASES_DIR, c.name, c.model);
    const W = ['--R', '2', '--seed', '1', '--warmup', String(c.warmup), '--horizon', String(c.horizon)];
    const v = c.levers.map((l) => o(`${c.name}-v-${l}.json`));
    const add = (cmd: string, argv: string[], out: string | 'stdout' = o(`${c.name}-${cmd}.json`)) => {
      if (HEAVY_CMDS.has(cmd) && opts.full !== true && !HEAVY_ON.has(c.name)) return;
      runs.push({ label: `${c.name} · ${cmd}`, argv, envelopeAt: out, mustOk: true });
    };
    add('validate', ['validate', m, '--out', o(`${c.name}-validate.json`)]);
    add('readiness', ['readiness', m, '--out', o(`${c.name}-readiness.json`)]);
    add('run', ['run', m, '--out', o(`${c.name}-run.json`), ...W]);
    // ревью U3-П2 (п.2): ветки, которые включаются флагами, тоже под сторожем
    add('run --full', ['run', m, '--full', '--out', o(`${c.name}-run --full.json`), ...W]);
    add('run --sweep', ['run', m, '--sweep', '--out', o(`${c.name}-run --sweep.json`), ...W]);
    add('explain', ['explain', m, '--out', o(`${c.name}-explain.json`), ...W]);
    add('report', ['report', m, '--out', o(`${c.name}-report.json`), '--date', '25.11.2026', ...W]);
    c.levers.forEach((l, i) => add(`variant ${l}`, ['variant', m, '--levers', l, '--out', v[i]!], 'stdout'));
    add('compare', ['compare', m, ...v, '--metric', 'leadP95', '--out', o(`${c.name}-compare.json`), ...W]);
    add('report --vs', ['report', m, '--vs', v[0]!, '--out', o(`${c.name}-report --vs.json`), ...W]);
    add('report --onepager', ['report', m, '--onepager', '--vs', v[0]!, '--out', o(`${c.name}-onepager.json`), ...W], o(`${c.name}-onepager.json`));
    add('readiness --voi', ['readiness', m, v[0]!, '--voi', '--metric', 'leadP95', '--out', o(`${c.name}-voi.json`), ...W], o(`${c.name}-voi.json`));
    if (c.name === 'autoservice' || (opts.full === true && HEAVY_ON.has(c.name))) add('readiness --voi-interior', ['readiness', m, v[0]!, '--voi', '--voi-interior', '1', '--metric', 'leadP95', '--out', o(`${c.name}-voi-int.json`), ...W], o(`${c.name}-voi-int.json`));
    // U3-П2 (интеграция): ops money / ops risks — на кейсе; в быстром наборе — на одном
    if (opts.full === true || c.name === 'autoservice') add('money', ['money', m, '--out', o(`${c.name}-money.json`), '--R', '2', '--seed', '1', '--warmup', String(c.warmup), '--horizon', String(c.horizon)], o(`${c.name}-money.json`));
    if (opts.full === true || c.name === 'clinic') add('risks', ['risks', m, '--R', '2', '--samples', '2', '--seed', '1', '--warmup', String(c.warmup), '--horizon', String(c.horizon), '--out', o(`${c.name}-risks.json`)], o(`${c.name}-risks.json`));
    add('diff', ['diff', m, v[0]!, '--out', o(`${c.name}-diff.json`)]);
    add('optimize', ['optimize', m, '--out', o(`${c.name}-optimize.json`), ...W]);
    add('visits', ['visits', m, '--out', o(`${c.name}-visits.csv`), ...W], 'stdout');
    // журнал модели (настоящий производитель — ops visits, один повтор) → калибровка по журналу и сверка с прошлым
    add('visits --rep', ['visits', m, '--rep', '1', '--out', o(`${c.name}-journal.csv`), ...W], 'stdout');
    add('calibrate --log', ['calibrate', o(`${c.name}-fork.json`), '--log', o(`${c.name}-journal.csv`), '--holdout', '0.25', '--budget', '4', '--out', o(`${c.name}-cal.json`), ...W], o(`${c.name}-cal.json`));
    // Б-927: backtest пакет 1.0 не читает (ждёт sandbox-net) — сеть кейса, выгруженная как sandbox-net
    add('backtest', ['backtest', o(`${c.name}-net.json`), '--log', o(`${c.name}-journal.csv`), '--out', o(`${c.name}-backtest.json`), '--unit', 'hour', ...W.slice(0, 6)], o(`${c.name}-backtest.json`));
  }
  // журнал: synthetic-log (известные параметры) — log / discover / backtest / calibrate --log / calibrate-journal / forecast
  const S = join(CASES_DIR, 'synthetic-log');
  const ev = join(S, 'events.csv');
  const net = join(S, 'net.json');
  const WS = ['--R', '2', '--seed', '1', '--warmup', '24'];
  const add = (label: string, argv: string[], out: string | 'stdout') => runs.push({ label: `synthetic-log · ${label}`, argv, envelopeAt: out, mustOk: true });
  add('log', ['log', ev, '--template', net, '--out', o('sl-log.json'), '--holdout'], o('sl-log.json'));
  add('discover', ['discover', ev, '--out', o('sl-discover.json'), '--fit-out', o('sl-fits.json'), '--holdout'], o('sl-discover.json'));
  add('apply-fit', ['apply-fit', o('sl-log.json'), '--fits', o('sl-fits.json'), '--out', o('sl-applyfit.json')], 'stdout');
  add('backtest', ['backtest', o('sl-log.json'), '--log', ev, '--out', o('sl-backtest.json'), '--holdout', ...WS], o('sl-backtest.json'));
  // набор сцен — вход пользователя (формат logic/scenes.ts): ось «поток» × два значения
  add('scenes', ['scenes', o('sl-scenes.json'), '--template', o('sl-log.json'), '--out', o('sl-scenes-out.json'), ...WS, '--horizon', '700'], o('sl-scenes-out.json'));
  add('calibrate-journal', ['calibrate-journal', ev, '--model', o('sl-log.json'), '--out', o('sl-cj.json')], o('sl-cj.json'));
  add('forecast record', ['forecast', 'record', o('sl-log.json'), '--metric', 'wait>1h@GATE', '--horizon-days', '7', '--forecasts', o('sl-fc.jsonl'), '--at', '2026-01-05T00:00:00Z', '--R', '2', '--warmup', '24', '--horizon', '1000'], 'stdout');
  add('forecast check', ['forecast', 'check', o('sl-fc.jsonl'), ev], 'stdout');
  // кейсовый шаг для агента/медленного — клиника (шаг регистратуры REG, как в тесте agent-step)
  const clinic = join(CASES_DIR, 'clinic', 'model.json');
  add('agent-step (clinic)', ['agent-step', clinic, '--step', 'REG', '--speed', '3', '--escalate', '0.25', '--cost', '15', '--out', o('as.json'), '--R', '2', '--seed', '1', '--warmup', '100', '--horizon', '1500'], o('as.json'));
  add('slow (clinic)', ['slow', clinic, '--step', 'THER', '--person', 'ther1', '--to', '1.5', '--out', o('slow.json')], 'stdout');
  // сырые выгрузки (синтетика той же формы) → журнал
  add('import rentprog', ['import', join(FX, 'rentprog-bookings.synth.json'), '--adapter', 'rentprog', '--tz', '+04:00', '--out', o('rp.csv')], 'stdout');
  add('import csv', ['import', join(FX, 'clinic-visits.synth.csv'), '--adapter', 'csv', '--map', join(FX, 'clinic-visits.map.json'), '--out', o('cv.csv')], 'stdout');
  // направления «люди / агенты / смешанно» — нужен агент в пуле; в docs/cases такого нет — клиника + бот в регистратуре
  add('directions', ['directions', o('clinic-bot.json'), '--out', o('dir.json'), '--R', '2', '--seed', '1', '--warmup', '100', '--horizon', '1500'], o('dir.json'));
  // модули
  add('funnel (b2b)', ['funnel', join(CASES_DIR, 'b2b-sales', 'funnel.json'), '--out', o('funnel.json'), '--R', '2', '--seed', '1'], o('funnel.json'));
  add('staff-dynamics', ['staff-dynamics', join(MOD, 'staff-support.json'), '--out', o('staff.json'), '--seed', '1'], o('staff.json'));
  add('inventory', ['inventory', join(MOD, 'inventory-bakery.json'), '--out', o('inv.json'), '--seed', '1', '--R', '2'], o('inv.json'));
  add('project', ['project', join(MOD, 'project-portfolio.json'), '--out', o('proj.json'), '--seed', '1', '--R', '2'], o('proj.json'));
  // U3-П2 (интеграция): команды этапов 8–10
  add('search (clinic)', ['search', clinic, '--R', '2', '--seed', '1', '--warmup', '168', '--horizon', '840', '--joint-budget', '0', '--out', o('search.json')], o('search.json'));
  add('lab (clinic)', ['lab', clinic, '--knob', 'flow=1,1.2', '--out', o('lab.html'), '--json', o('lab.json'), '--R', '2', '--seed', '1', '--warmup', '100', '--horizon', '1500'], o('lab.json'));
  add('draft (csv клиники)', ['draft', join(FXD, 'clinic-4w.synth.csv'), '--adapter', 'csv', '--map', join(FX, 'clinic-visits.map.json'), '--dir', o('draft'), '--R', '3', ...(opts.full === true ? [] : ['--no-voi'])], 'stdout');
  add('priors build', ['priors', 'build', ...['autoservice', 'b2b-sales', 'clinic', 'manufacturing', 'restaurant', 'warehouse-delivery'].map((x) => join(CARDS, `${x}.json`)), '--store', o('priors.json')], 'stdout');
  // гейт отрасли честно отказывает (кейсов < 3, синтетика не засчитана): сторож смотрит конверт отказа (числа гейта, items)
  runs.push({ label: 'synthetic-log · priors apply (отказ гейта)', argv: ['priors', 'apply', clinic, '--card', join(CARDS, 'clinic.json'), '--store', o('priors.json'), '--allow-synthetic', '--out', o('clinic-priors.json')], envelopeAt: 'stdout', mustOk: false });
  add('priors status', ['priors', 'status', '--store', o('priors.json'), '--industry', 'clinic', '--allow-synthetic'], 'stdout');
  add('twin (clinic)', ['twin', o('twin-net.json'), o('twin.csv'), '--window-days', '1', '--warmup', '200', '--R', '3', '--seed', '1', '--out', o('twin.json')], o('twin.json'));
  add('ask --plan-only (заглушка LLM)', ['ask', ASK_UTT, '--model', join(CASES_DIR, 'autoservice', 'model.json'), '--plan-only', '--provider', 'stub', '--stub', o('ask-stub.json'), '--out', o('ask.json')], o('ask.json'));
  // U3-П6: вопросы для поля по конверту readiness --voi автосервиса → ответы исполнителя по выданному бланку
  const auto = join(CASES_DIR, 'autoservice', 'model.json');
  add('field-questions (autoservice)', ['field-questions', auto, '--voi', o('autoservice-voi.json'), '--form', o('field-form.csv'), '--out', o('field-q.json')], o('field-q.json'));
  runs.push({ label: 'synthetic-log · field-answers (autoservice)', argv: ['field-answers', auto, '--questions', o('field-q.json'), '--answers', o('field-answers.csv'), '--net-out', o('field-net.json'), '--out', o('field-a.json')], envelopeAt: o('field-a.json'), mustOk: true, before: () => writeFileSync(o('field-answers.csv'), fieldAnswersCsv(readFileSync(o('field-q.json'), 'utf8'))) });
  // 0.x → package: the sales-team case network (sandbox-net)
  add('migrate', ['migrate', join(CASES_DIR, 'sales-team', 'net.json'), '--out', o('sales-pkg.json'), '--no-meta'], 'stdout');
  return runs;
}

/**
 * Входы, которых в кейсах нет, — правкой модели кейса, как сделал бы пользователь:
 *   · `<кейс>-fork.json` — первое время шага помечено «условно» с вилкой ±20 % (калибровке есть что подгонять);
 *   · `<кейс>-net.json` — модель кейса выгрузкой sandbox-net (backtest пакет не читает, Б-927);
 *   · `clinic-bot.json` — клиника + агент в пуле регистратуры (для ops directions);
 *   · `sl-scenes.json` — набор сцен.
 */
export function prepareGuardInputs(tmp: string): void {
  writeFileSync(join(tmp, 'sl-scenes.json'), JSON.stringify(SCENE_SET));
  // U3-П2 (интеграция): ops ask — записанный план LLM из корпуса (заглушка), ops twin — журнал прогоном движка
  const corpus = JSON.parse(readFileSync(FXA, 'utf8')) as { cases: Array<{ utterance: string; plan: unknown }> };
  const ac = corpus.cases.find((x) => x.utterance === ASK_UTT)!;
  writeFileSync(join(tmp, 'ask-stub.json'), JSON.stringify([{ utterance: ac.utterance, plan: JSON.stringify(ac.plan) }]));
  writeFileSync(join(tmp, 'twin-net.json'), exportSandbox(TWIN_NET));
  writeFileSync(join(tmp, 'twin.csv'), twinJournal());
  mkdirSync(join(tmp, 'draft'), { recursive: true });
  for (const c of GUARD_CASES) {
    const l = loadNet(readFileSync(join(CASES_DIR, c.name, c.model), 'utf8'));
    if (Array.isArray(l)) throw new Error(`кейс ${c.name} не загружен: ${l.map((x) => x.text).join('; ')}`);
    writeFileSync(join(tmp, `${c.name}-net.json`), exportSandbox(l.net));
    const st = l.net.stations.find((x) => x.serviceMean > 0)!;
    const v = st.serviceMean;
    writeFileSync(join(tmp, `${c.name}-fork.json`), exportSandbox(setMark(l.net, `${st.id}.serviceMean`, { tag: 'assumed', lo: v * 0.8, hi: v * 1.2 })));
    if (c.name === 'clinic') {
      const reg = l.net.stations.find((x) => x.id === 'REG')!;
      const bot = { id: 'bot', skills: { [reg.id]: 3 }, executorType: 'agent' as const, agent: {} };
      writeFileSync(join(tmp, 'clinic-bot.json'), exportSandbox({ ...l.net, resources: [...(l.net.resources ?? []), bot] }));
    }
  }
}

/** Прогнать все команды сторожа; конверт — по схеме output.schema.json; числа — в `acc`. */
export async function runGuard(full: boolean): Promise<{ acc: GuardResult; tools: Set<string>; bad: string[] }> {
  const tmp = mkdtempSync(join(tmpdir(), 'ops-prov-'));
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  const check = ajv.compile(JSON.parse(readFileSync(join(ROOT, 'contract', 'output.schema.json'), 'utf8')) as object);
  const acc = newGuardResult();
  const tools = new Set<string>();
  const bad: string[] = [];
  try {
    prepareGuardInputs(tmp);
    for (const r of guardRuns(tmp, { full })) {
      let so = '';
      r.before?.();
      const code = await opsMain(r.argv, () => {}, (s) => { so += s; });
      let doc: { status?: string; errors?: unknown; meta?: { tool?: string } } | undefined;
      try { doc = JSON.parse(r.envelopeAt === 'stdout' ? so : readFileSync(r.envelopeAt, 'utf8')) as typeof doc; } catch { doc = undefined; }
      // команды, что пишут в --out не конверт (сеть, журнал), отдают конверт в stdout
      if (doc?.status === undefined) { try { doc = JSON.parse(so) as typeof doc; } catch { doc = undefined; } }
      if (doc === undefined) { bad.push(`${r.label}: конверта нет (код ${code})`); continue; }
      if (r.mustOk === true && doc.status !== 'ok') { bad.push(`${r.label}: ${doc.status} ${JSON.stringify(doc.errors).slice(0, 300)}`); continue; }
      const okSchema = check(doc);
      if (!okSchema && r.schemaGap === undefined) bad.push(`${r.label}: конверт не по схеме ${JSON.stringify(check.errors?.slice(0, 2))}`);
      if (okSchema && r.schemaGap !== undefined) bad.push(`${r.label}: конверт теперь по схеме — ${r.schemaGap} закрыт, снимите schemaGap`);
      const tool = String(doc.meta?.tool ?? '').replace(/^ops /, '');
      tools.add(tool);
      guardDoc(tool, doc, WHITELIST, acc);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { acc, tools, bad };
}

/** команды хаба (`meta.tool` без «ops ») — каждая обязана пройти через сторож или стоять в GUARD_EXEMPT с причиной */
export const HUB_TOOLS = ['validate', 'readiness', 'run', 'scenes', 'log', 'calibrate', 'optimize', 'backtest', 'discover', 'explain', 'compare', 'diff', 'report', 'directions', 'visits', 'variant', 'migrate', 'funnel', 'staff-dynamics', 'inventory', 'project', 'calibrate-journal', 'forecast record', 'forecast check', 'apply-fit', 'report --onepager', 'import', 'agent-step', 'slow', 'money', 'risks', 'draft', 'search', 'twin', 'priors build', 'priors apply', 'priors status', 'lab', 'ask', 'field-questions', 'field-answers'];  // U3-П2 (интеграция): этапы 8–10

/** Всё, из-за чего сторож красный, — строками (пусто — зелёный). */
export function guardProblems(acc: GuardResult, tools: Set<string>, bad: string[]): string[] {
  const out: string[] = [];
  if (bad.length > 0) out.push(`прогоны не дали годного конверта:\n${bad.join('\n')}`);
  const missing = HUB_TOOLS.filter((t) => !tools.has(t) && !(t in GUARD_EXEMPT));
  if (missing.length > 0) out.push(`команды без прогона сторожа: ${missing.join(', ')}`);
  const list = acc.uncovered.map((u) => `${u.cmd}  ${u.path}  (пример ${u.sample})`);
  if (list.length > 0) out.push(`числа-выводы без интервала/источника и вне белого списка (provenance-whitelist.ts):\n${list.join('\n')}`);
  const closed = [...acc.closedGaps].map((i) => `${WHITELIST[i]!.cmd} ${WHITELIST[i]!.path} (${WHITELIST[i]!.b})`);
  if (closed.length > 0) out.push(`дыры закрыты — у числа теперь есть интервал; снимите строки gap из белого списка:\n${closed.join('\n')}`);
  return out;
}

/* ── U3-П2 (интеграция): входы ops ask / ops twin ── */
export const ASK_UTT = 'Что будет, если второго мастера поставить на вечер?';
/** простая сеть двух шагов (как в ops-twin.test): журнал ей — прогон движка с журналом визитов */
const TWIN_NET = {
  source: { lambda: 1.2, cv: 1 },
  stations: [
    { id: 'A', label: 'Приёмка', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  costs: { unitsPerWeek: 168 },
} as unknown as Parameters<typeof exportSandbox>[0];
function twinJournal(): string {
  const EPOCH = Date.UTC(2026, 11, 7) / 1000; const warm = 200; const len = 14 * 24;
  const rep = visitLogRep(TWIN_NET, { seed: 5011, warmup: warm, horizon: warm + len + 48 }, 0);
  const sec = (t: number) => EPOCH + (t - warm) * 3600;
  const evs: JEvent[] = [];
  for (const v of rep.eventLog ?? []) if (v.arrival >= warm && v.arrival < warm + len) evs.push({ case: `c${v.id}`, step: v.node, arrival: sec(v.arrival), start: sec(v.start), end: sec(v.end) });
  evs.sort((x, y) => x.arrival - y.arrival);
  return eventsCsv(evs);
}

/**
 * Ответы исполнителя на выданный бланк ops field-questions — синтетика той же формы, что в ops-field.test (`fill`):
 * значение в единице ответа, по `asked` строк на вопрос. Реальных ответов клиентов здесь нет.
 */
function fieldAnswersCsv(qDoc: string): string {
  type Q = { id: string; kind: string; asked: number; paths: string[]; was: Record<string, number>; k?: number; unit: string; options?: Array<{ n: number }> };
  const plan = (JSON.parse(qDoc) as { result: { plan: { blank: string; questions: Q[] } } }).result.plan;
  const rows: string[] = ['бланк;вопрос;№;значение;единица;дата;заметка'];
  for (const q of plan.questions) {
    for (let i = 1; i <= q.asked; i++) {
      const main = q.was[q.paths[0]!]!;
      const wob = 1 + (i % 2 === 0 ? 0.1 : -0.1) * (i % 3 === 0 ? 0 : 1);
      let value: string;
      switch (q.kind) {
        case 'duration': value = String(+(main * 1.2 / q.k! * wob).toFixed(4)).replace('.', ','); break;
        case 'flow': value = String(Math.max(1, Math.round(main * 1.2 / q.k! * wob))); break;
        case 'route': case 'mix': value = String(q.options![(i - 1) % q.options!.length]!.n); break;
        case 'presence': value = i % 10 === 0 ? 'нет' : 'да'; break;
        default: value = String(Math.round(main));
      }
      rows.push([plan.blank, q.id, String(i), value, q.unit, `0${1 + (i % 9)}.11.2026`, ''].join(';'));
    }
  }
  return rows.join('\n');
}
