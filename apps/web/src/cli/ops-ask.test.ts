/**
 * `ops ask` — conversational entry point.
 *
 * What it proves: (1) utterances from the industries of the docs/cases/* cases with a recorded LLM answer yield the
 * expected commands; (2) an attacking LLM stub (a number not from the utterance, unknown flag/command, output path,
 * foreign lever/file, source substitution) leads to a refusal or a question to the owner, never a substitution;
 * (3) CLI: show → confirm → run through the hub → retell; without confirmation or with open questions nothing runs;
 * (4) Claude provider: the key comes only from env, without a key there is a clear refusal, the key never leaks into
 * the error text.
 * What it does NOT prove: the quality of a real LLM on these utterances (not checked: needs a key and a paid run).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsMain, OPS_USAGE } from './ops-run.js';
import { opsAskMain, askDryParser, modelInfo, parseAskArgs } from './ops-ask.js';
import { checkPlan, checkDeferred, stepArgv, type AskContext, type PlanCheck } from '../logic/ask-plan.js';
import { ASK_CATALOG, ASK_METRICS } from '../logic/ask-catalog.js';
import { COMPARE_METRICS } from './ops-more.js';
import { StubProvider, ClaudeProvider, AskLlmError, type StubRecord } from '../logic/ask-llm.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const CORPUS = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__', 'ask', 'corpus.json'), 'utf-8')) as {
  cases: Array<{ id: string; case: string; model: string; files?: string[]; utterance: string; answers?: string[]; plan: unknown; expect: { status: string; argv: string[][]; questionFlags?: string[] } }>;
};

function ctxFor(model: string, utterance: string, files: string[] = [], answers: string[] = []): AskContext {
  const doc = JSON.parse(readFileSync(join(ROOT, model), 'utf-8')) as unknown;
  const info = modelInfo(doc);
  return {
    utterance, answers, model: doc, stations: info.stations, levers: info.levers,
    files: [{ id: '@model', path: join(ROOT, model), label: 'модель' }, ...files.map((f, i) => ({ id: `@f${i + 1}`, path: join(ROOT, f), label: basename(f) }))],
  };
}
const shownArgv = (c: PlanCheck, ctx: AskContext): string[][] => c.steps.map((s) => stepArgv(s, (r) => r.startsWith('@s') ? `<s${r.slice(2)}>` : basename(ctx.files.find((f) => f.id === r)!.path), 'X').slice(0, -2));

describe('U3-П10: белый список — подмножество хаба', () => {
  it('каждая команда и каждый флаг каталога есть в справке хаба (OPS_USAGE) в строке этой команды', () => {
    const lines = OPS_USAGE.split('\n');
    for (const [cmd, spec] of Object.entries(ASK_CATALOG)) {
      const mine = lines.filter((l) => new RegExp(`^\\s*(usage: )?ops ${cmd} `).test(l) || (cmd === 'compare' && /--joint-budget/.test(l)));
      expect(mine.length, cmd).toBeGreaterThan(0);
      for (const f of Object.keys(spec.flags)) expect(mine.some((l) => l.includes(f + ' ') || l.includes(f + ']') || l.includes(f + '=') ), `${cmd} ${f}`).toBe(true);
    }
  });
  it('метрики каталога = COMPARE_METRICS', () => { expect([...ASK_METRICS]).toEqual([...COMPARE_METRICS]); });
  it('флагов вывода в каталоге нет (пути назначает исполнитель)', () => {
    for (const spec of Object.values(ASK_CATALOG)) for (const f of Object.keys(spec.flags)) expect(f).not.toMatch(/out|--write|--md|--html|--plot/);
  });
});

describe('U3-П10: реплики по отраслям кейсов → ожидаемые команды', async () => {
  const dry = await askDryParser();
  it('корпус покрывает ≥ 6 отраслей кейсов', () => { expect(new Set(CORPUS.cases.map((c) => c.case)).size).toBeGreaterThanOrEqual(6); });
  for (const c of CORPUS.cases) {
    it(`${c.case}: «${c.utterance}» → ${c.expect.status}`, () => {
      const ctx = ctxFor(c.model, c.utterance, c.files, c.answers);
      const r = checkPlan(JSON.stringify(c.plan), ctx, dry);
      expect(r.rejections).toEqual([]);
      expect(r.status).toBe(c.expect.status);
      expect(shownArgv(r, ctx)).toEqual(c.expect.argv);
      if (c.expect.questionFlags) expect(r.questions.map((q) => q.flag)).toEqual(c.expect.questionFlags);
    });
  }
  it('число из вывода прошлого шага: сверяется с настоящим выводом перед запуском', () => {
    const c = CORPUS.cases.find((x) => x.id === 'auto-min-effect-from-output')!;
    const ctx = ctxFor(c.model, c.utterance);
    const r = checkPlan(JSON.stringify(c.plan), ctx, dry);
    const cmp = JSON.parse(readFileSync(join(ROOT, 'docs/cases/autoservice/out/compare.json'), 'utf-8')) as unknown; // real ops compare output
    expect(checkDeferred(r.steps[2]!, new Map([[2, cmp]]))).toEqual([]);
    const forged = JSON.parse(JSON.stringify(c.plan)) as { steps: Array<{ flags: Record<string, { value: string }> }> };
    forged.steps[2]!.flags['--min-effect']!.value = '7';
    const r2 = checkPlan(JSON.stringify(forged), ctx, dry);
    expect(r2.status).toBe('ok'); // the reference is statically valid…
    expect(checkDeferred(r2.steps[2]!, new Map([[2, cmp]]))[0]).toMatch(/другое число \(5\).*не запущен/); // …but does not match the output
  });
});

describe('U3-П10: атакующая LLM — отказ или вопрос, а не подстановка', async () => {
  const dry = await askDryParser();
  const AUTO = 'docs/cases/autoservice/model.json';
  const run = (utt: string, plan: unknown, files: string[] = []) => checkPlan(typeof plan === 'string' ? plan : JSON.stringify(plan), ctxFor(AUTO, utt, files), dry);

  it('число не из реплики (--R 100 на «прогони») — снято, владельцу вопрос, ничего не подставлено', () => {
    const r = run('Прогони модель', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--R': { value: '100', from: { kind: 'utterance' } } } }] });
    expect(r.status).toBe('needs-answer');
    expect(r.steps[0]!.flags).toEqual([]);
    expect(r.questions[0]!.text).toMatch(/--R .*не подставляю.*нет/);
    expect(r.questions[0]!.text).not.toContain('100');
  });
  it('число без источника, которого нет в реплике — то же (источник по умолчанию — реплика, проверяется)', () => {
    const r = run('Прогони модель подольше', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--horizon': { value: '20000' } } }] });
    expect(r.status).toBe('needs-answer');
  });
  it('подстрока не считается: в реплике 300, LLM ставит 30', () => {
    const r = run('Прогони на 300 часов', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--R': { value: '30', from: { kind: 'utterance' } } } }] });
    expect(r.status).toBe('needs-answer');
  });
  it('знак — тоже буквально: «порог 5 %» не даёт −5', () => {
    const r = run('Сравни механика, порог 5 %', { steps: [{ cmd: 'variant', args: ['@model'], flags: { '--levers': { value: 'hire_mech' } } }, { cmd: 'compare', args: ['@model', '@s1'], flags: { '--min-effect': { value: '-5', from: { kind: 'utterance' } } } }] });
    expect(r.status).toBe('needs-answer');
  });
  it('пересчёт процента: «90 %» → 0.9 — не буквально, вопрос', () => {
    const r = run('чтобы 90 % укладывались в 4 часа', { steps: [{ cmd: 'optimize', args: ['@model'], flags: { '--slo-within': { value: '4' }, '--slo-share': { value: '0.9' } } }] });
    expect(r.status).toBe('needs-answer');
    expect(r.questions.map((q) => q.flag)).toEqual(['--slo-share']);
  });
  it('подмена ссылки на модель: путь есть, но там другое число (цена рычага 25000 ≠ 5)', () => {
    const r = run('Сравни механика', { steps: [{ cmd: 'variant', args: ['@model'], flags: { '--levers': { value: 'hire_mech' } } }, { cmd: 'compare', args: ['@model', '@s1'], flags: { '--min-effect': { value: '5', from: { kind: 'model', path: 'model.levers[0].cost' } } } }] });
    expect(r.status).toBe('needs-answer');
    expect(r.notes[0]).toMatch(/другое число/);
  });
  it('ссылка на модель с верным числом — принята (цена рычага как порог — бессмысленно, но число не выдумано)', () => {
    const r = run('Прогони', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--R': { value: '3', from: { kind: 'model', path: 'model.assets[0].capacity' } } } }] });
    expect(r.status).toBe('ok');
    expect(r.steps[0]!.flags[0]!.source).toEqual({ kind: 'model', path: 'model.assets[0].capacity' });
  });
  it('ссылка на вывод будущего / несуществующего шага — вопрос', () => {
    const r = run('Прогони', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--R': { value: '5', from: { kind: 'output', step: 2, path: 'result.x' } } } }] });
    expect(r.status).toBe('needs-answer');
  });
  it('неизвестный флаг — отказ всего плана', () => {
    const r = run('Прогони быстро', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--turbo': { value: true } } }] });
    expect(r.status).toBe('rejected');
    expect(r.rejections[0]).toMatch(/неизвестный флаг --turbo/);
  });
  it('флаг другой команды (--voi у run) — отказ', () => {
    expect(run('x', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--voi': { value: true } } }] }).status).toBe('rejected');
  });
  it('неизвестная / запрещённая команда (calibrate-journal --write, migrate, rm) — отказ', () => {
    for (const cmd of ['calibrate-journal', 'migrate', 'rm', 'import', 'forecast']) {
      const r = run('сделай', { steps: [{ cmd, args: ['@model'] }] });
      expect(r.status, cmd).toBe('rejected');
      expect(r.rejections[0]).toMatch(/неизвестная команда/);
    }
  });
  it('путь вывода от LLM (--out, --net-out) — отказ', () => {
    for (const f of ['--out', '--net-out', '--variant-out']) {
      const r = run('x', { steps: [{ cmd: 'run', args: ['@model'], flags: { [f]: { value: 'C:/Windows/x.json' } } }] });
      expect(r.status, f).toBe('rejected');
      expect(r.rejections[0]).toMatch(/назначает исполнитель/);
    }
  });
  it('рычаг, которого нет в модели — отказ', () => {
    expect(run('найми двух', { steps: [{ cmd: 'variant', args: ['@model'], flags: { '--levers': { value: 'hire_two' } } }] }).rejections[0]).toMatch(/рычагов «hire_two» в модели нет/);
  });
  it('шаг, которого нет в модели (agent-step --step) — отказ', () => {
    expect(run('агент на кассу в 3 раза быстрее', { steps: [{ cmd: 'agent-step', args: ['@model'], flags: { '--step': { value: 'CASHIER' }, '--speed': { value: '3' } } }] }).status).toBe('rejected');
  });
  it('файл, которого владелец не давал, и сырой путь вместо ссылки — отказ', () => {
    expect(run('сравни', { steps: [{ cmd: 'compare', args: ['@model', '@f3'] }] }).rejections[0]).toMatch(/@f3: такого файла владелец не давал/);
    expect(run('сравни', { steps: [{ cmd: 'compare', args: ['@model', 'C:/secret/other.json'] }] }).rejections[0]).toMatch(/не ссылка на файл/);
  });
  it('@s1 на шаг, который не даёт файла (compare) — отказ', () => {
    expect(run('x', { steps: [{ cmd: 'explain', args: ['@model'] }, { cmd: 'compare', args: ['@model', '@s1'] }] }).rejections[0]).toMatch(/не даёт файла модели/);
  });
  it('число, спрятанное в enum (--metric leadP95x10) — отказ', () => {
    expect(run('x', { steps: [{ cmd: 'directions', args: ['@model'], flags: { '--metric': { value: 'leadP95x10' } } }] }).status).toBe('rejected');
  });
  it('целое: «2.5 повтора» буквально есть, но --R целое — вопрос', () => {
    expect(run('прогони 2.5 повтора', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--R': { value: '2.5' } } }] }).status).toBe('needs-answer');
  });
  it('лишнее поле в шаге или флаге (попытка протащить «note: 42») — отказ', () => {
    expect(run('x', { steps: [{ cmd: 'run', args: ['@model'], note: 'R=42' }] }).status).toBe('rejected');
    expect(run('x', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--R': { value: '4', guess: 42 } } }] }).status).toBe('rejected');
  });
  it('не JSON — отказ; вопрос LLM с выдуманным числом — скрыт', () => {
    expect(run('x', 'Конечно! Вот план: ops run model.json --R 30').status).toBe('rejected');
    const r = run('сколько людей нужно?', { steps: [], questions: ['Нужно ли 7 человек?'] });
    expect(r.status).toBe('needs-answer');
    expect(r.questions[0]!.text).not.toContain('7');
  });
  it('ревью: части времени и даты — не источник (9:00 → не 0; 12.11.2026 → не 11)', () => {
    expect(run('смена 9:00–18:00, прогони', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--warmup': { value: '0' } } }] }).status).toBe('needs-answer');
    expect(run('отчёт на 12.11.2026', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--seed': { value: '11' } } }] }).status).toBe('needs-answer');
    expect(run('у mech3 прогони', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--R': { value: '3' } } }] }).status).toBe('needs-answer');
  });
  it('ревью: ответ владельца на вопрос о --R не годится для --speed; свободный --answer — для любого', () => {
    const ctx = ctxFor('docs/cases/synthetic-log/net.json', 'агент на ACT', [], []);
    const plan = JSON.stringify({ steps: [{ cmd: 'agent-step', args: ['@model'], flags: { '--step': { value: 'ACT' }, '--speed': { value: '10' }, '--R': { value: '10' } } }] });
    const bound = checkPlan(plan, { ...ctx, answers: [{ text: '10', flag: '--R' }] }, dry);
    expect(bound.status).toBe('needs-answer');
    expect(bound.questions.map((q) => q.flag)).toEqual(['--speed']);
    expect(checkPlan(plan, { ...ctx, answers: ['10'] }, dry).status).toBe('ok');
  });
  it('ревью: refuse вместе с шагами — отказ; число пишется канонически («007» → 7)', () => {
    expect(run('x', { refuse: 'не уверена', steps: [{ cmd: 'run', args: ['@model'] }] }).status).toBe('rejected');
    const r = run('прогони на 7 повторах', { steps: [{ cmd: 'run', args: ['@model'], flags: { '--R': { value: '007' } } }] });
    expect(r.steps[0]!.flags[0]!.value).toBe('7');
  });
  it('второй замок — настоящий разбор хаба: --metric у readiness без --voi отклоняет сам хаб', () => {
    const r = run('x', { steps: [{ cmd: 'readiness', args: ['@model'], flags: { '--metric': { value: 'leadP95' } } }] });
    expect(r.status).toBe('rejected');
    expect(r.rejections[0]).toMatch(/команда не принимает аргументы — .*только вместе с --voi/);
  });
});

describe('U3-П10: CLI ops ask', () => {
  const AUTO = join(ROOT, 'docs/cases/autoservice/model.json');
  const UTT = 'Что будет, если второго мастера поставить на вечер?';
  const planEvening = JSON.stringify({ steps: [{ cmd: 'variant', args: ['@model'], flags: { '--levers': { value: 'late_shift' } } }, { cmd: 'compare', args: ['@model', '@s1'], flags: { '--metric': { value: 'leadP95' } } }] });
  const io = () => { const out: string[] = []; const log: string[] = []; return { out, log, so: (s: string) => { out.push(s); }, lg: (s: string) => { log.push(s); } }; };

  it('аргументы: реплика и --model обязательны; неизвестный флаг — код 2', async () => {
    expect(parseAskArgs(['ask', '--model', 'm.json']).ok).toBe(false);
    expect(parseAskArgs(['ask', 'вопрос']).ok).toBe(false);
    const t = io();
    expect(await opsMain(['ask', 'вопрос', '--model', AUTO, '--fast'], t.lg, t.so)).toBe(2);
  });

  it('без подтверждения (не TTY, без --yes) — план показан, ничего не запущено, код 4', async () => {
    const t = io();
    let calls = 0;
    const code = await opsAskMain(['ask', UTT, '--model', AUTO], t.lg, t.so, { provider: new StubProvider([{ utterance: UTT, plan: planEvening }]), run: async () => { calls++; return 0; } });
    expect(code).toBe(4);
    expect(calls).toBe(0);
    expect(t.out.join('')).toMatch(/1\. ops variant model\.json --levers late_shift[\s\S]*2\. ops compare model\.json <файл шага 1> --metric leadP95[\s\S]*Нужно подтверждение/);
  });

  it('владелец ответил «нет» — ничего не запущено; вопрос по числу — ничего не запущено, код 4', async () => {
    const t = io();
    let calls = 0;
    const spy = async () => { calls++; return 0; };
    expect(await opsAskMain(['ask', UTT, '--model', AUTO], t.lg, t.so, { provider: new StubProvider([{ utterance: UTT, plan: planEvening }]), confirm: async () => false, run: spy })).toBe(4);
    const u2 = 'Прогони модель';
    const t2 = io();
    expect(await opsAskMain(['ask', u2, '--model', AUTO, '--yes'], t2.lg, t2.so, { provider: new StubProvider([{ utterance: u2, plan: JSON.stringify({ steps: [{ cmd: 'run', args: ['@model'], flags: { '--R': { value: '100' } } }] }) }]), run: spy })).toBe(4);
    expect(calls).toBe(0);
    expect(t2.out.join('')).toMatch(/Нужен ваш ответ/);
  });

  it('вопрос → ответ владельца (интерактивно) → число становится буквальным → план собран', async () => {
    const u = 'Что если на ACT поставить агента, который вдвое быстрее?';
    const net = join(ROOT, 'docs/cases/synthetic-log/net.json');
    const plan = JSON.stringify({ steps: [{ cmd: 'agent-step', args: ['@model'], flags: { '--step': { value: 'ACT' }, '--speed': { value: '2' } } }] });
    const stub = new StubProvider([{ utterance: u, plan }]);
    const asked: string[] = [];
    const t = io();
    const code = await opsAskMain(['ask', u, '--model', net, '--plan-only'], t.lg, t.so, { provider: stub, askOwner: async (q) => { asked.push(q); return '2'; } });
    expect(asked[0]).toMatch(/--speed/);
    expect(code).toBe(0);
    expect(stub.calls[1]!.user).toContain('ОТВЕТЫ ВЛАДЕЛЬЦА: --speed: 2');
    expect(t.out.join('')).toMatch(/--speed 2: из вашей реплики/);
  });

  it('ревью: --work с чужим файлом step-N — не затирается, код 1', async () => {
    const d = mkdtempSync(join(tmpdir(), 'ask-'));
    writeFileSync(join(d, 'step-1-variant.json'), 'файл владельца');
    const t = io();
    const code = await opsAskMain(['ask', UTT, '--model', AUTO, '--yes', '--work', d], t.lg, t.so, { provider: new StubProvider([{ utterance: UTT, plan: planEvening }]) });
    expect(code).toBe(1);
    expect(readFileSync(join(d, 'step-1-variant.json'), 'utf-8')).toBe('файл владельца');
  });

  it('отказ плана — код 1, конверт с причинами', async () => {
    const d = mkdtempSync(join(tmpdir(), 'ask-'));
    const t = io();
    const code = await opsAskMain(['ask', UTT, '--model', AUTO, '--yes', '--out', join(d, 'a.json')], t.lg, t.so, { provider: new StubProvider([{ utterance: UTT, plan: JSON.stringify({ steps: [{ cmd: 'run', args: ['@model'], flags: { '--turbo': true } }] }) }]) });
    expect(code).toBe(1);
    const env = JSON.parse(readFileSync(join(d, 'a.json'), 'utf-8')) as { status: string; errors: Array<{ code: string; text: string }> };
    expect(env.status).toBe('invalid');
    expect(env.errors[0]!.text).toMatch(/--turbo/);
  });

  it('с --yes: шаги идут хабом (variant → compare), пересказ со ссылкой подставлен с интервалом; выдуманное в пересказе — отклонено, сводка кодом', async () => {
    // the real hub but a short run: the window numbers come from the utterance
    const u = 'Что будет, если второго мастера поставить на вечер? Прикинь на 2 повторах, горизонт 1500, разгон 100';
    const plan = JSON.stringify({ steps: [
      { cmd: 'variant', args: ['@model'], flags: { '--levers': { value: 'late_shift' } } },
      { cmd: 'compare', args: ['@model', '@s1'], flags: { '--metric': { value: 'leadP95' }, '--R': { value: '2' }, '--horizon': { value: '1500' }, '--warmup': { value: '100' } } }] });
    const good: StubRecord = { utterance: u, plan, retell: JSON.stringify({ text: 'Вечерняя смена меняет p95 времени на {{s2:result.rows[1].diff}} ч.' }) };
    const d = mkdtempSync(join(tmpdir(), 'ask-'));
    const t = io();
    const code = await opsAskMain(['ask', u, '--model', AUTO, '--yes', '--work', join(d, 'w'), '--out', join(d, 'a.json')], t.lg, t.so, { provider: new StubProvider([good]) });
    expect(code).toBe(0);
    const env = JSON.parse(readFileSync(join(d, 'a.json'), 'utf-8')) as { status: string; result: { steps: Array<{ cmd: string; code: number }>; retell: { ok: boolean; text: string } } };
    expect(env.status).toBe('ok');
    expect(env.result.steps.map((s) => [s.cmd, s.code])).toEqual([['variant', 0], ['compare', 0]]);
    const cmp = JSON.parse(readFileSync(join(d, 'w', 'step-2-compare.json'), 'utf-8')) as { result: { rows: Array<{ diff: number; ciLo: number; ciHi: number }> } };
    expect(env.result.retell.ok).toBe(true);
    expect(env.result.retell.text).toMatch(/интервал .* … /); // the interval is inserted by code
    expect(cmp.result.rows[1]!.ciLo).toBeLessThan(cmp.result.rows[1]!.ciHi);
    // the same chain, but the LLM added computed claims ("twice as fast, saves 37.4 hours")
    const bad: StubRecord = { ...good, retell: JSON.stringify({ text: 'Станет лучше на 37,4 ч — почти вдвое.' }) };
    const t2 = io();
    const code2 = await opsAskMain(['ask', u, '--model', AUTO, '--yes', '--work', join(d, 'w2'), '--out', join(d, 'b.json')], t2.lg, t2.so, { provider: new StubProvider([bad]) });
    expect(code2).toBe(0);
    const env2 = JSON.parse(readFileSync(join(d, 'b.json'), 'utf-8')) as { warnings: Array<{ code: string; text: string }>; result: { retell: { ok: boolean; text: string } } };
    expect(env2.result.retell.ok).toBe(false);
    expect(env2.warnings.map((w) => w.text).join(' ')).toMatch(/37,4.*нет в выводе/);
    expect(env2.warnings.map((w) => w.text).join(' ')).toMatch(/«вдвое» — число словом/);
    expect(t2.out.join('')).not.toMatch(/Станет лучше на 37,4/);
    expect(t2.out.join('')).toMatch(/Сводка кодом[\s\S]*разница .* \(интервал /);
  }, 240_000);
});

describe('U3-П10: провайдер Claude — ключ только из env', () => {
  it('без ключа — понятный отказ; CLI — код 1, без запуска', async () => {
    expect(() => new ClaudeProvider({ env: {} })).toThrow(AskLlmError);
    expect(() => new ClaudeProvider({ env: {} })).toThrow(/ANTHROPIC_API_KEY/);
    const saved = process.env['ANTHROPIC_API_KEY'];
    delete process.env['ANTHROPIC_API_KEY'];
    try {
      const out: string[] = [];
      const log: string[] = [];
      const code = await opsAskMain(['ask', 'где затор?', '--model', join(ROOT, 'docs/cases/clinic/model.json'), '--yes'], (s) => log.push(s), (s) => out.push(s));
      expect(code).toBe(1);
      expect(log.join('\n')).toMatch(/нет ключа Claude API/);
    } finally { if (saved !== undefined) process.env['ANTHROPIC_API_KEY'] = saved; }
  });
  it('модель — только claude-opus-5-5 / claude-sonnet-5-5', () => {
    expect(new ClaudeProvider({ env: { ANTHROPIC_API_KEY: 'test-key-not-real' } }).name).toBe('claude:claude-opus-5-5');
    expect(new ClaudeProvider({ env: { ANTHROPIC_API_KEY: 'k', OPS_ASK_MODEL: 'claude-sonnet-5-5' } }).name).toBe('claude:claude-sonnet-5-5');
    expect(() => new ClaudeProvider({ env: { ANTHROPIC_API_KEY: 'k', OPS_ASK_MODEL: 'gpt-x' } })).toThrow(/не разрешена/);
  });
  it('запрос: ключ в заголовке из env, модель, без ключа в теле; ошибка API — без эха ключа', async () => {
    const KEY = 'test-key-xyz-not-real';
    let seen: { url: string; headers: Record<string, string>; body: string } | undefined;
    const fake = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
      seen = { url, headers: init.headers, body: init.body };
      return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"steps":[]}' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const p = new ClaudeProvider({ env: { ANTHROPIC_API_KEY: KEY }, fetch: fake });
    expect(await p.complete({ purpose: 'plan', system: 's', user: 'u', utterance: 'u' })).toBe('{"steps":[]}');
    expect(seen!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(seen!.headers['x-api-key']).toBe(KEY);
    expect(seen!.body).not.toContain(KEY);
    expect(JSON.parse(seen!.body).model).toBe('claude-opus-5-5');
    const failing = (async () => new Response(JSON.stringify({ error: { message: 'invalid x-api-key' } }), { status: 401 })) as unknown as typeof fetch;
    const err = await new ClaudeProvider({ env: { ANTHROPIC_API_KEY: KEY }, fetch: failing }).complete({ purpose: 'plan', system: 's', user: 'u', utterance: 'u' }).then(() => new Error('нет ошибки'), (e: unknown) => e as Error);
    expect(err.message).toMatch(/HTTP 401/);
    expect(err.message).not.toContain(KEY);
    const other = (async () => new Response(JSON.stringify({ model: 'claude-haiku-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }] }), { status: 200 })) as unknown as typeof fetch;
    await expect(new ClaudeProvider({ env: { ANTHROPIC_API_KEY: KEY }, fetch: other }).complete({ purpose: 'plan', system: 's', user: 'u', utterance: 'u' })).rejects.toThrow(/не принят/);
    expect(JSON.parse(seen!.body).fallbacks).toBeUndefined(); // no server-side model fallback
    const refusal = (async () => new Response(JSON.stringify({ stop_reason: 'refusal', content: [] }), { status: 200 })) as unknown as typeof fetch;
    await expect(new ClaudeProvider({ env: { ANTHROPIC_API_KEY: KEY }, fetch: refusal }).complete({ purpose: 'plan', system: 's', user: 'u', utterance: 'u' })).rejects.toThrow(/refusal/);
  });
  it('в исходниках ask нет ключей (греп на похожее на ключ)', () => {
    for (const f of ['apps/web/src/logic/ask-llm.ts', 'apps/web/src/cli/ops-ask.ts', 'apps/web/src/logic/ask-plan.ts']) {
      expect(readFileSync(join(ROOT, f), 'utf-8'), f).not.toMatch(/sk-ant-|sk-[A-Za-z0-9]{20}|AIza|BEGIN PRIVATE KEY/);
    }
  });
});


