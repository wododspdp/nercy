/**
 * The `ops agent-fit` command: the envelope, the output schema, the number-provenance guard and the LOCK on the case
 * `docs/cases/ai-placement` (a service company, the first line): the case shows all four classes; "an agent on the
 * first line" without a redesign yields "the queue moved to the senior" (overproduction); an input standard for
 * complaint handling gives the process more than an agent on the raw input; exceptions are scattered; and the price of
 * the "special client" is computed.
 * The case model is written by its own producer (`build-net.mjs`), the outputs by `run-all.sh` (the same CLI, the same
 * flags).
 * The finding-code pattern in the output schema allows `W_…` (the warnings of ask/lab/onepager/priors).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsAgentFit, parseAgentFitArgs } from './ops-agent-fit.js';
import { warnIssue } from './envelope.js';
import { guardDoc } from '../contract/provenance-guard.js';
import { WHITELIST } from '../contract/provenance-whitelist.js';
import type { AgentFitReport, StepFit } from '../logic/agent-fit.js';

const CASE = fileURLToPath(new URL('../../../../docs/cases/ai-placement/', import.meta.url));
const CONTRACT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(JSON.parse(readFileSync(join(CONTRACT, 'output.schema.json'), 'utf8')) as object);
const plain = (x: unknown): unknown => JSON.parse(JSON.stringify(x));

/** the same flags as in docs/cases/ai-placement/run-all.sh */
const ARGS = (file: string) => ({ file, out: '-', metric: 'leadMean' as const, exception: 'VIP', R: 5, seed: 1, warmup: 100, horizon: 1100 });

describe('U4-A: ops agent-fit — разбор флагов и отказы', () => {
  it('флаги: файл обязателен, R ≥ 2, метрика — только время прохода, неизвестный флаг — отказ', () => {
    expect(parseAgentFitArgs(['agent-fit', 'm.json', '--R', '4', '--exception', 'VIP'])).toMatchObject({ ok: true, args: { file: 'm.json', R: 4, exception: 'VIP', metric: 'leadMean' } });
    expect(parseAgentFitArgs(['agent-fit'])).toMatchObject({ ok: false });
    expect(parseAgentFitArgs(['agent-fit', 'm.json', '--R', '1'])).toMatchObject({ ok: false });
    expect(parseAgentFitArgs(['agent-fit', 'm.json', '--metric', 'profit'])).toMatchObject({ ok: false });
    expect(parseAgentFitArgs(['agent-fit', 'm.json', '--llm', 'x'])).toMatchObject({ ok: false });
  });
  it('битая модель — invalid; битый конфиг порогов — E_CONFIG (встроенных порогов нет)', () => {
    expect(opsAgentFit('{', ARGS('x.json')).status).toBe('invalid');
    const text = readFileSync(join(CASE, 'model.json'), 'utf8');
    const d = opsAgentFit(text, { ...ARGS('model.json'), config: 'nope.json' }, () => '{"kind":"x"}');
    expect(d.status).toBe('error');
    expect(d.errors[0]!.code).toBe('E_CONFIG');
    expect(check(plain(d)), JSON.stringify(check.errors)).toBe(true);
  });
});

describe('U4-A: кейс ai-placement — замок', () => {
  const doc = opsAgentFit(readFileSync(join(CASE, 'model.json'), 'utf8'), ARGS('model.json'));
  const r = doc.result as AgentFitReport;
  const step = (id: string): StepFit => r.steps.find((s) => s.id === id)!;

  it('конверт ok, meta.tool, схема выхода, сторож происхождения чисел', () => {
    expect(doc.status).toBe('ok');
    expect(doc.meta.tool).toBe('ops agent-fit');
    expect(check(plain(doc)), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    expect(guardDoc('agent-fit', plain(doc), WHITELIST).uncovered).toEqual([]);
  });
  it('Б-1200: конверт с предупреждением W_REPS проходит схему; выдуманный префикс и строчные буквы — нет', () => {
    const d = plain(doc) as { warnings: unknown[] };
    d.warnings.push(plain(warnIssue('W_REPS', 'повторов мало')));
    expect(check(d), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    (d.warnings[0] as { code: string }).code = 'X_REPS';
    expect(check(d)).toBe(false);
    (d.warnings[0] as { code: string }).code = 'W_reps';
    expect(check(d)).toBe(false);
  });
  it('видны ВСЕ четыре класса; порядок — по выигрышу процесса', () => {
    expect(Object.fromEntries(r.steps.map((s) => [s.id, s.class]))).toEqual({ ANSWER: 'agent-candidate', CLAIM: 'formalize-first', APPROVE: 'agent-candidate', SORT: 'rule-or-script', DOCS: 'no-gain' });
    expect(r.topConstraint).toBe('ANSWER');
    expect(r.steps[0]!.id).toBe('ANSWER');
    expect(r.steps[r.steps.length - 1]!.class).toBe('no-gain');
  });
  it('агент на первой линии: поток растёт, но очередь переехала к старшему — перепроизводство с числами и лимитом WIP', () => {
    const a = step('ANSWER').agent!;
    const v = a.variants.find((x) => x.mode === 'replace')!;
    expect(v.gain!.verdict).toBe('better');
    expect(v.gain!.throughput.lo).toBeGreaterThan(0);
    expect(v.queueMoved).toMatchObject({ step: 'APPROVE' });
    const o = a.overproduction.find((x) => x.step === 'APPROVE')!;
    expect(o.status).toBe('active');
    expect(o.capacityRatio).toBeGreaterThan(1);
    expect(o.growth.lo).toBeGreaterThan(0);
    expect(o.utilAfter.value).toBeGreaterThan(0.95);
    expect(o.staleAfter!.value).toBeGreaterThan(0.05); // did not wait for approval
    expect(o.wipLimit!.queueLimited.value).toBeLessThanOrEqual(o.wipLimit!.cap);
    expect(o.wipLimit!.queueLimited.value).toBeLessThan(o.queueAfter.value);
    expect(o.wipLimit!.gain.verdict).toBe('mixed'); // the senior's queue is shorter, but throughput and profit are worse by the interval — not "better"
    expect(o.wipLimit!.gain.throughput.hi).toBeLessThan(0);
    expect(r.text.join('\n')).toMatch(/очередь переехала на шаг «Согласование ответа старшим»/);
    expect(r.text.join('\n')).toMatch(/ПЕРЕПРОИЗВОДСТВО: агент может отдавать шагу «Согласование ответа старшим»/);
  });
  it('шаг 0: вход разбора претензий нестандартен; стандарт входа даёт процессу больше агента на сыром входе; класс — «сначала оформить», причина «вход»', () => {
    const b = r.boundaries.find((x) => x.id === 'CLAIM')!;
    expect(b).toMatchObject({ flagged: true, signs: ['input-returns'] });
    expect(b.gain!.verdict).toBe('better');
    expect(b.vsAgent!.verdict).toBe('better');
    expect(b.text).toMatch(/Стандарт входа даёт процессу БОЛЬШЕ, чем агент на сыром входе/);
    expect(r.boundaries.filter((x) => x.flagged).map((x) => x.id)).toEqual(['CLAIM']); // reply → approval is a forward step, not a return
    const c = step('CLAIM');
    expect(c).toMatchObject({ class: 'formalize-first', chaosSource: 'input' });
    expect(c.chaos).toEqual(['cv', 'input-returns', 'branching', 'bypass']);
    expect(c.agent).toBeUndefined();
    expect(c.reasons.join(' ')).toMatch(/агент НЕ рекомендуется/);
    expect(c.reasons.join(' ')).toMatch(/агент здесь НЕ кандидат — он учился бы на невидимых правилах/);
  });
  it('исключения разрозненны (3 обхода из 3 шагов, один без причины); цена «особого клиента» — без вердикта', () => {
    expect(r.exceptions).toMatchObject({ scattered: true, fromSteps: 3, noReason: 1 });
    expect(r.exceptions.routes.map((x) => x.tag)).toEqual(['messenger', 'no_ticket', 'verbal']);
    const p = r.exceptionPrice!;
    expect(p.classId).toBe('VIP');
    expect(p.throughputOthers.hi).toBeLessThan(0); // the rest of the flow loses output
    expect(p.leadOthers.lo).toBeGreaterThan(0);
    expect(p.revenue).not.toBeNull();
    expect(p.text).toMatch(/Вердикта нет — варианты/);
  });
  it('гейт: числа кейса — допущения → все классы «гипотеза» и названо, что замерить; после «замеров» четыре шага — уже вывод', () => {
    expect(r.steps.every((s) => s.hypothesis)).toBe(true);
    expect(step('ANSWER').measure.map((m) => m.path)).toEqual(['ANSWER.serviceMean', 'ANSWER.serviceCv', 'ANSWER.servers', 'source.lambda', 'ANSWER.to.APPROVE', 'ANSWER.to.SINK']);
    const m = opsAgentFit(readFileSync(join(CASE, 'model-measured.json'), 'utf8'), { ...ARGS('model-measured.json'), R: 3, horizon: 600 }).result as AgentFitReport;
    expect(Object.fromEntries(m.steps.map((s) => [s.id, s.hypothesis]))).toMatchObject({ SORT: false, DOCS: false, APPROVE: false, CLAIM: true });
  });
  it('выход кейса (out/agent-fit.json) воспроизводится бит-в-бит теми же флагами', () => {
    const saved = JSON.parse(readFileSync(join(CASE, 'out', 'agent-fit.json'), 'utf8')) as { result: unknown };
    expect(plain(doc.result)).toEqual(saved.result);
  });
});
