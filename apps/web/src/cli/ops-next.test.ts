/**
 * `ops start` / `ops next` (docs/agent/INTERFACE.md, docs/agent/next.md): the completeness formula, ranking of what is
 * missing, locked claims, "no number without a source", the output schema and the provenance guard, and that
 * `ops start` never overwrites a workspace. Inputs come from the real producers: the workspace from `ops start`, the
 * case model `docs/cases/ai-placement/model.json` (written by its build-net.mjs), the run outputs from the commands.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { opsMain } from './ops-run.js';
import { opsStart, parseStartArgs, WORKSPACE_FILES } from './ops-start.js';
import { opsNext, parseNextArgs, resolveTarget, type NextArgs } from './ops-next.js';
import { NEXT_WEIGHTS, type NextReport } from '../logic/next-report.js';
import type { OpsDoc } from './envelope.js';
import { guardDoc } from '../contract/provenance-guard.js';
import { WHITELIST } from '../contract/provenance-whitelist.js';

const CASE = fileURLToPath(new URL('../../../../docs/cases/ai-placement/', import.meta.url));
const CONTRACT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const check = ajv.compile(JSON.parse(readFileSync(join(CONTRACT, 'output.schema.json'), 'utf8')) as object);
const plain = (x: unknown): unknown => JSON.parse(JSON.stringify(x));
const FAST = { R: 2, seed: 1, warmup: 50, horizon: 300 };
const args = (target: string, extra: Partial<NextArgs> = {}): NextArgs => ({ target, json: true, voi: false, ...FAST, ...extra });

let tmp: string;
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'ops-next-')); });
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

describe('ops start — рабочая папка', () => {
  it('создаёт все файлы; заготовка проходит validate; повтор — отказ без единой записи', () => {
    const dir = join(tmp, 'ws-a');
    const d = opsStart(dir, 'Тест', () => new Date('2026-11-28T00:00:00Z'));
    expect(d.status).toBe('ok');
    expect(check(plain(d)), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    for (const f of WORKSPACE_FILES) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(statSync(join(dir, 'data')).isDirectory() && statSync(join(dir, 'out')).isDirectory()).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'nercy.json'), 'utf8'))).toEqual({ nercyWorkspace: 1, model: 'model.json', createdAt: '2026-11-28T00:00:00.000Z' });
    const before = Object.fromEntries(WORKSPACE_FILES.map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
    writeFileSync(join(dir, 'sources.md'), 'записи основателя');
    const again = opsStart(dir, 'Другое', () => new Date('2027-01-01T00:00:00Z'));
    expect(again.status).toBe('refused');
    expect(again.code).toBe(1);
    expect(again.errors[0]!.code).toBe('E_WORKSPACE_EXISTS');
    expect(check(plain(again))).toBe(true);
    expect(readFileSync(join(dir, 'sources.md'), 'utf8')).toBe('записи основателя');
    expect(readFileSync(join(dir, 'model.json'), 'utf8')).toBe(before['model.json']);
  });
  it('отказ, если есть хоть один файл рабочей папки (даже без nercy.json); пустой каталог и чужие файлы — можно; файл вместо каталога — отказ', () => {
    const one = join(tmp, 'ws-b'); mkdirSync(one); writeFileSync(join(one, 'model.json'), '{"моё":1}');
    expect(opsStart(one, 'x').status).toBe('refused');
    expect(readFileSync(join(one, 'model.json'), 'utf8')).toBe('{"моё":1}');
    expect(existsSync(join(one, 'nercy.json'))).toBe(false);
    const empty = join(tmp, 'ws-c'); mkdirSync(empty); writeFileSync(join(empty, 'выгрузка.csv'), 'a,b');
    expect(opsStart(empty, 'x').status).toBe('ok');
    const file = join(tmp, 'just-a-file'); writeFileSync(file, '');
    expect(opsStart(file, 'x').status).toBe('refused');
  });
  it('разбор флагов', () => {
    expect(parseStartArgs(['start', 'd', '--title', 'Т', '--json'])).toEqual({ ok: true, dir: 'd', title: 'Т', json: true });
    expect(parseStartArgs(['start'])).toMatchObject({ ok: false });
    expect(parseStartArgs(['start', 'd', '--force'])).toMatchObject({ ok: false });
  });
});

describe('ops next — заготовка: низкий балл, вопросы основателю, ни одного вывода из незаданных чисел', () => {
  let doc: OpsDoc<NextReport>; let r: NextReport; let dir: string;
  beforeAll(async () => {
    dir = join(tmp, 'ws-next');
    opsStart(dir, 'Тест', () => new Date('2026-11-28T00:00:00Z'));
    const t = resolveTarget(dir);
    if ('error' in t) throw new Error(t.error);
    doc = await opsNext(readFileSync(t.file, 'utf8'), t.file, args(dir));
    r = doc.result!;
  }, 120_000);

  it('конверт ok, схема, сторож происхождения', () => {
    expect(doc.status).toBe('ok');
    expect(doc.meta.tool).toBe('ops next');
    expect(check(plain(doc)), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    expect(guardDoc('next', plain(doc), WHITELIST).uncovered).toEqual([]);
  });
  it('формула: части и итог посчитаны руками (docs/agent/next.md)', () => {
    const by = Object.fromEntries(r.completeness.parts.map((p) => [p.id, p.score]));
    // boundaries: labels 0, input kind 0, exits 1 → 33; flow: arrivals 0 (gap), routing 1, steps 0 → 33; numbers 0 (all gaps);
    // exceptions 0; validation: lint 0.5 (warnings L012), backtest 0 → 25
    expect(by).toEqual({ boundaries: 33, flow: 33, numbers: 0, exceptions: 0, validation: 25 });
    // (15·1/3 + 20·1/3 + 35·0 + 10·0 + 20·0.25) / 100 = 0.1667
    expect(r.completeness.score).toBe(17);
    expect(Object.values(NEXT_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    expect(r.completeness.parts.map((p) => p.weight)).toEqual([15, 20, 35, 10, 20]);
  });
  it('поток не задан — «что торчит» пуст: из незаданных чисел выводов нет', () => {
    expect(r.sticksOut).toEqual([]);
    expect(r.text.join('\n')).toContain('картины пока нет');
  });
  it('чего не хватает: сначала поток, потом время шага; вопрос основателю — из метки пакета', () => {
    expect(r.missing[0]!.key).toBe('source.lambda');
    expect(r.missing[1]!.key).toBe('STEP1.serviceMean');
    expect(r.missing[0]!.askFounder).toContain('Сколько заявок');
    expect(r.missing.map((m) => m.key)).toEqual(expect.arrayContaining(['steps', 'exceptions', 'inputKind', 'log', 'money']));
    expect(r.missing[0]!.unlocks).toEqual(expect.arrayContaining(['answer-confident']));
  });
  it('задания: интервью первым, ≤ 3, со словами для основателя', () => {
    expect(r.quests.length).toBeGreaterThanOrEqual(1);
    expect(r.quests.length).toBeLessThanOrEqual(3);
    expect(r.quests[0]!.title).toContain('Интервью');
    expect(r.quests[0]!.steps.some((s) => s.startsWith('Спросить:'))).toBe(true);
  });
  it('no step is called an agent candidate before anything is known: fit:STEP1 is the question, with what it needs (F3)', () => {
    expect(JSON.stringify(r.locked)).not.toMatch(/кандидат на агента/);
    expect(r.locked.map((l) => l.claimId)).not.toContain('agent:STEP1');
    const f = r.locked.find((l) => l.claimId === 'fit:STEP1')!;
    expect(f.claim).toMatch(/годится ли для ИИ-агента/);
    expect(f.needs.join(' ')).toMatch(/source\.lambda.*STEP1\.serviceMean/);
  });
  it('gaps — статусы меток пакета как есть', () => {
    expect(r.gaps.map((g) => g.path)).toEqual(['source.cv', 'source.lambda', 'STEP1.serviceCv', 'STEP1.serviceMean', 'STEP1.servers'].sort());
    expect(r.gaps.every((g) => g.status === 'gap' && g.question !== undefined)).toBe(true);
  });
  it('замер потока и времени шага поднимает балл и открывает «вывод, а не оценку»', async () => {
    const m = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8')) as { parameters: Record<string, unknown> };
    for (const [p, v] of [['source.lambda', 1], ['STEP1.serviceMean', 0.5]] as const) {
      m.parameters[p] = { value: { kind: 'point', value: v }, source: 'measurement', status: 'confirmed', confidence: 'confirmed', date: '2026-11-20' };
    }
    const text = JSON.stringify(m);
    const d2 = await opsNext(text, 'model.json', args('model.json'));
    const r2 = d2.result!;
    expect(r2.completeness.score).toBeGreaterThan(r.completeness.score);
    expect(r2.completeness.parts.find((p) => p.id === 'numbers')!.score).toBeGreaterThan(0);
    expect(r.locked.map((l) => l.claimId)).toContain('answer-confident');
    expect(r2.locked.map((l) => l.claimId)).not.toContain('answer-confident');
    // the flow is set now: findings are no longer suppressed; any number shown carries an interval or a point reason, and a source
    for (const s of r2.sticksOut) for (const n of s.numbers) {
      expect(n.source.from.length, s.text).toBeGreaterThan(0);
      expect(n.ci !== undefined || n.point !== undefined, s.text).toBe(true);
    }
  }, 120_000);
});

describe('ops next — кейс ai-placement (выше балл, торчит затор и перепроизводство с источниками)', () => {
  let r: NextReport; let doc: OpsDoc<NextReport>;
  beforeAll(async () => {
    const f = join(CASE, 'model.json');
    doc = await opsNext(readFileSync(f, 'utf8'), f, args(CASE, { R: 3, warmup: 100, horizon: 600, exception: 'VIP' }));
    r = doc.result!;
  }, 180_000);

  it('схема, сторож, балл выше заготовки', () => {
    expect(doc.status).toBe('ok');
    expect(check(plain(doc)), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    expect(guardDoc('next', plain(doc), WHITELIST).uncovered).toEqual([]);
    expect(r.completeness.score).toBeGreaterThan(30);
    expect(r.completeness.parts.find((p) => p.id === 'flow')!.score).toBe(100);
  });
  it('торчит: затор первым (ANSWER — главное ограничение agent-fit), затем перепроизводство у согласующего; ≤ 5', () => {
    expect(r.sticksOut[0]).toMatchObject({ kind: 'bottleneck', step: 'ANSWER', hypothesis: true });
    expect(r.sticksOut.some((s) => s.kind === 'overproduction' && s.step === 'ANSWER')).toBe(true);
    expect(r.sticksOut.some((s) => s.kind === 'exception-cost')).toBe(true);
    expect(r.sticksOut.length).toBeLessThanOrEqual(5);
    for (const s of r.sticksOut) {
      expect(s.numbers.length, s.text).toBeGreaterThan(0);
      for (const n of s.numbers) {
        expect(n.source.from, s.text).toMatch(/ops agent-fit|модель/);
        if (n.ci !== undefined) expect(n.ci.lo <= n.value && n.value <= n.ci.hi, s.text).toBe(true);
      }
    }
  });
  it('ранжирование недостающего: поток → время затора → остальные шаги по месту в agent-fit', () => {
    expect(r.missing[0]!.key).toBe('source.lambda');
    expect(r.missing[1]!.key).toBe('ANSWER.serviceMean');
    expect(r.missing[1]!.unlocks).toEqual(expect.arrayContaining(['answer-confident', 'bottleneck:ANSWER', 'agent:ANSWER']));
  });
  it('нельзя утверждать: «агент на ANSWER» заперт до пилота и замера; цена исключения посчитана — не заперта', () => {
    const agent = r.locked.find((l) => l.claimId === 'agent:ANSWER')!;
    expect(agent.needs.some((n) => n.includes('пилот агента'))).toBe(true);
    expect(agent.needs.some((n) => n.includes('время работы на шаге'))).toBe(true);
    expect(r.locked.map((l) => l.claimId)).not.toContain('exception-cost');
    expect(r.locked.map((l) => l.claimId)).not.toContain('money'); // the case has revenuePerUnit
    expect(r.locked.every((l) => l.needs.length > 0)).toBe(true);
  });
  it('каталог без nercy.json читается, но в него ничего не пишется', () => {
    const t = resolveTarget(CASE);
    expect(t).toMatchObject({ workspace: null });
  });
});

describe('ops next — CLI', () => {
  it('флаги', () => {
    expect(parseNextArgs(['next', 'd', '--json', '--voi', '--log', 'e.csv', '--R', '3'])).toMatchObject({ ok: true, args: { target: 'd', json: true, voi: true, log: 'e.csv', R: 3 } });
    expect(parseNextArgs(['next'])).toMatchObject({ ok: false });
    expect(parseNextArgs(['next', 'd', '--R', '1'])).toMatchObject({ ok: false });
    expect(parseNextArgs(['next', 'd', '--llm', 'x'])).toMatchObject({ ok: false });
  });
  it('через хаб: рабочая папка → текст в stdout и out/next.json; нет модели — E_READ, код 2', async () => {
    const dir = join(tmp, 'ws-cli');
    let so = '';
    expect(await opsMain(['start', dir], () => {}, (s) => { so += s; })).toBe(0);
    expect(so).toContain('Рабочая папка создана');
    so = '';
    expect(await opsMain(['next', dir, '--R', '2', '--warmup', '50', '--horizon', '300'], () => {}, (s) => { so += s; })).toBe(0);
    expect(so).toMatch(/^Полнота модели «model\.json»: 17\/100/);
    expect(so).toContain('Дальше:');
    const saved = JSON.parse(readFileSync(join(dir, 'out', 'next.json'), 'utf8')) as OpsDoc<NextReport>;
    expect(saved.result!.completeness.score).toBe(17);
    // out/ removed by hand — recreated; the envelope still goes to stdout with --json
    rmSync(join(dir, 'out'), { recursive: true, force: true });
    so = '';
    expect(await opsMain(['next', dir, '--json', '--R', '2', '--warmup', '50', '--horizon', '300'], () => {}, (s) => { so += s; })).toBe(0);
    expect((JSON.parse(so) as OpsDoc<NextReport>).result!.completeness.score).toBe(17);
    expect(JSON.parse(readFileSync(join(dir, 'out', 'next.json'), 'utf8'))).toEqual(JSON.parse(so));
    // a lone model.json outside a workspace: nothing is written next to it without --out
    const lone = join(tmp, 'lone'); mkdirSync(join(lone, 'out'), { recursive: true });
    writeFileSync(join(lone, 'model.json'), readFileSync(join(dir, 'model.json'), 'utf8'));
    expect(await opsMain(['next', join(lone, 'model.json'), '--R', '2', '--warmup', '50', '--horizon', '300'], () => {}, () => {})).toBe(0);
    expect(await opsMain(['next', lone, '--R', '2', '--warmup', '50', '--horizon', '300'], () => {}, () => {})).toBe(0);
    expect(existsSync(join(lone, 'out', 'next.json'))).toBe(false);
    so = '';
    expect(await opsMain(['next', join(tmp, 'нет-такой'), '--json'], () => {}, (s) => { so += s; })).toBe(2);
    expect((JSON.parse(so) as OpsDoc).errors[0]!.code).toBe('E_READ');
  }, 120_000);
});

describe('ops next — the e2e flower-shop package (founder agent run): what the agent added is seen (F3, F10)', () => {
  // the package as the founder's agent wrote it (synthetic business): class routes, VIP priority + preemption,
  // three informal paths, a founder-vs-data conflict on the delivery time, class profiles documented in assumptions[]
  const FLOWER = readFileSync(fileURLToPath(new URL('./__fixtures__/flower-shop.model.json', import.meta.url)), 'utf8');
  const edit = (f: (p: { model: { stations: Array<Record<string, unknown>> }; informalPaths: Array<Record<string, unknown>> }) => void): string => { const p = JSON.parse(FLOWER); f(p); return JSON.stringify(p); };
  // a week of warm-up and a week of window: on the 300 h FAST window the delivery probe is not material yet
  const WEEK = { R: 3, seed: 1, warmup: 168, horizon: 1176 };
  let r: NextReport; let doc: OpsDoc<NextReport>;
  beforeAll(async () => { doc = await opsNext(FLOWER, 'model.json', args('model.json', WEEK)); r = doc.result!; }, 180_000);

  it('schema and provenance guard hold', () => {
    expect(doc.status).toBe('ok');
    expect(check(plain(doc)), JSON.stringify(check.errors?.slice(0, 3))).toBe(true);
    expect(guardDoc('next', plain(doc), WHITELIST).uncovered).toEqual([]);
  });
  it('exceptions part counts what is there (informal paths, class routes, priority, preemption) — not "no exceptions"', () => {
    const ex = r.completeness.parts.find((p) => p.id === 'exceptions')!;
    expect(JSON.stringify(ex)).not.toMatch(/исключений нет в модели/);
    const by = Object.fromEntries(ex.checks.map((c) => [c.id, c]));
    expect(by['described']!.why).toBe('неформальных путей 3, маршрутов по типу заявок 2, типов с приоритетом 1, шагов с прерыванием 1');
    expect(by['reasons']!.score).toBe(1);
    expect(ex.score).toBe(67);
  });
  it('without the informal paths the class routes, priority and preemption alone still count as described exceptions', async () => {
    const d = (await opsNext(edit((p) => { p.informalPaths = []; }), 'model.json', args('model.json'))).result!;
    const checks = Object.fromEntries(d.completeness.parts.find((p) => p.id === 'exceptions')!.checks.map((c) => [c.id, c]));
    expect(checks['described']).toMatchObject({ score: 1, why: 'маршрутов по типу заявок 2, типов с приоритетом 1, шагов с прерыванием 1' });
    expect(checks['reasons']!.score).toBe(1);
    expect(d.missing.map((m) => m.key)).not.toContain('exceptions');
  }, 180_000);
  it('a conflict mark is asked, not shown as "from interview": founder said 1 h, the data say 0,85 h — which is right?', () => {
    const m = r.missing.find((x) => x.key === 'deliver.serviceMean')!;
    expect(m.howToGet).toBe('ask');
    expect(m.askFounder).toMatch(/^Основатель говорит 1 ч; данные \(выгрузка CRM.*\) показывают 0,85 ч — что верно\?/);
    expect(r.missing[0]!.key).toBe('deliver.serviceMean');
    const deliverNeeds = r.locked.flatMap((l) => l.needs).filter((n) => /Доставка|deliver/.test(n) && /время работы/.test(n));
    expect(deliverNeeds.length).toBeGreaterThan(0);
    for (const n of deliverNeeds) { expect(n).toMatch(/противоречие/); expect(n).not.toMatch(/из интервью/); }
  });
  it('class profiles documented in assumptions[] are not "no mark" and are not asked to be exported again', () => {
    const num = r.completeness.parts.find((p) => p.id === 'numbers')!;
    expect(num.why).toMatch(/описано в assumptions\[\] 3, без метки 1/);
    expect(r.missing.map((x) => x.key).filter((k) => k.startsWith('class.'))).toEqual([]);
    const conf = r.locked.find((l) => l.claimId === 'answer-confident')!;
    const prof = conf.needs.filter((n) => /тип заявок «(standard|vip|custom)»/.test(n));
    expect(prof).toHaveLength(3);
    for (const n of prof) { expect(n).toMatch(/описан в assumptions\[\] «profile» \(log-import\)/); expect(n).not.toMatch(/без метки/); }
  });
  it('no agent-candidate claim; the courier step without a word on its kind asks for it; physical: true removes the claim', async () => {
    expect(JSON.stringify(r.locked)).not.toMatch(/кандидат на агента/);
    expect(r.locked.find((l) => l.claimId === 'fit:deliver')!.needs.join(' ')).toMatch(/nature:deliver/);
    expect(r.missing.find((x) => x.key === 'nature')!.unlocks).toContain('fit:deliver');
    // the chats' "won't pay off" rested on the placeholder reply.serviceMean: now it is a question, not a verdict (F4)
    expect(r.locked.find((l) => l.claimId === 'fit:reply')!.needs.join(' ')).toMatch(/reply\.serviceMean/);
    const phys = (await opsNext(edit((p) => { p.model.stations.find((s) => s['id'] === 'deliver')!['agentFit'] = { physical: true }; }), 'model.json', args('model.json', WEEK))).result!;
    expect(phys.locked.map((l) => l.claimId)).not.toContain('fit:deliver');
    expect(phys.locked.map((l) => l.claimId)).not.toContain('agent:deliver');
    expect(phys.missing.map((x) => x.key)).not.toContain('nature');
  }, 180_000);
  it('an undecided informal path: L044 in validation, a question to the founder, still counted as described', async () => {
    const d = await opsNext(edit((p) => { p.informalPaths[0]!['decision'] = 'undecided'; }), 'model.json', args('model.json'));
    const u = d.result!;
    expect(u.missing.find((x) => x.key === 'informal-decision')!.askFounder).toMatch(/«promise-time».*оформить как правило, отрезать или принять риск/);
    expect(u.completeness.parts.find((p) => p.id === 'exceptions')!.checks.find((c) => c.id === 'described')!.why).toMatch(/неформальных путей 3 \(без решения 1\)/);
    expect(u.quests[0]!.steps.join(' ')).toMatch(/promise-time/);
  }, 180_000);
});
