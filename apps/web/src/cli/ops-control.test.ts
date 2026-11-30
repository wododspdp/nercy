/**
 * `ops control`: strip scoring and verdict rules of the control-case document, the hint detector of the blind
 * package, seals. All inputs are synthetic (no real case data in the repository).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { setLang } from '@ops/core';
import { parseCase, scoreCase, verdictOf, jaccard, falseCondition, runUnits, type ControlCase, type CaseRun } from './control-score.js';
import { DEFAULT_HINTS, compileHints, findHints, opsControlPack, opsControlSeal, opsControlMain, type RegistryAdapter } from './ops-control.js';
import { OPS_USAGE } from './ops-run.js';
import { opsJudgeMain } from './ops-judge.js';

const CONTRACT = fileURLToPath(new URL('../../../../contract/output.schema.json', import.meta.url));
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
const checkSchema = ajv.compile(JSON.parse(readFileSync(CONTRACT, 'utf8')) as object);

const tmps: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'ops-control-')); tmps.push(d); return d; };
afterEach(() => { while (tmps.length > 0) rmSync(tmps.pop()!, { recursive: true, force: true }); setLang('ru'); });

const key = (n: number) => ({ items: Array.from({ length: n }, (_, i) => ({ id: `K${i + 1}` })) });
const f = (id: string, judge: string | string[], ref?: string) => ({ id, judge, ...(ref !== undefined ? { ref } : {}) });

/** Case A where every "works" condition holds. */
function caseWorks(): ControlCase {
  return {
    kind: 'nercy-control-case', v: 1, case: 'A', id: 'synthetic-A',
    key: key(6),
    runs: [
      { id: 't1', kind: 'tool', plant: 'passed', findings: [f('1', 'K1'), f('2', ['K2', 'K3']), f('3', 'K4'), f('4', 'outside_confirmed', 'X-new'), f('5', 'plant')] },
      { id: 't2', kind: 'tool_repeat', plant: 'passed', findings: [f('1', 'K1'), f('2', 'K2'), f('3', 'K3'), f('4', 'outside_confirmed', 'X-new')] },
      { id: 'map', kind: 'taskmap', findings: [f('1', 'K1'), f('2', 'K5')] },
      { id: 'pm', kind: 'premortem', findings: [f('1', 'K1'), f('2', 'outside_pending', 'X-other'), f('3', 'ignore')] },
    ],
    events: [{ id: 'E1', text: 'доля ниже 80 %', outcome: true, obs: 300, minObs: 100, forecasts: { t1: 0.85, map: 0.2 } }],
    controls: 'separates',
  };
}

describe('ops control: счёт полосок', () => {
  it('Жаккар на известных числах', () => {
    expect(jaccard(new Set(['a', 'b', 'c']), new Set(['b', 'c', 'd']))).toEqual({ inter: 2, union: 4, j: 0.5 });
    expect(jaccard(new Set(), new Set()).j).toBeNull();
    // 7 общих из 17 — как в судейском счёте А5 (0,41)
    const a = new Set([...'abcdefg', 'h', 'i', 'j', 'k']); const b = new Set([...'abcdefg', 'l', 'm', 'n', 'o', 'p', 'q']);
    const r = jaccard(a, b);
    expect([r.inter, r.union]).toEqual([7, 17]);
    expect(r.j!.toFixed(2)).toBe('0.41');
  });

  it('единицы повтора: id ключа + ref вне ключа; подсадная и ignore не входят', () => {
    const r: CaseRun = { id: 'x', kind: 'tool', findings: [f('1', ['K1', 'K2']), f('2', 'outside_pending', 'X'), f('3', 'plant'), f('4', 'ignore'), f('5', 'false')] };
    expect([...runUnits(r)].sort()).toEqual(['key:K1', 'key:K2', 'own:x/5', 'ref:X']);
  });

  it('ложных ≤ подтверждённых: «не вычислимо», если подтверждённых 0 и ждут проверки', () => {
    expect(falseCondition({ confirmed: 0, pending: 2, false: 0 }, 1)).toBe('not_computable');
    expect(falseCondition({ confirmed: 0, pending: 0, false: 0 }, 1)).toBe('pass');
    expect(falseCondition({ confirmed: 1, pending: 0, false: 1 }, 1)).toBe('pass');
    expect(falseCondition({ confirmed: 0, pending: 0, false: 1 }, 1)).toBe('fail');
    expect(falseCondition({ confirmed: 0, pending: 1, false: 2 }, 1)).toBe('fail');
    expect(falseCondition({ confirmed: 1, pending: 1, false: 1 }, 1)).toBe('not_computable');
  });

  it('работает: А2, А4, А5 пройдены и есть исход, который назвал только инструмент', () => {
    const s = scoreCase(caseWorks());
    expect(s.strips['discovery']!.status).toBe('pass');
    expect(s.strips['plant']!.status).toBe('pass');
    expect(s.strips['repeat']!.status).toBe('pass');
    expect(s.strips['events']!.status).toBe('pass');
    const v = verdictOf(s);
    expect(v.verdict).toBe('works');
    expect(v.label).toBe('работает');
    expect(v.onlyTool.events.map((e) => e.id)).toEqual(['E1']);
    expect(v.onlyTool.findings.map((x) => `${x.run}/${x.id}`)).toEqual(['t1/4', 't2/4']);
  });

  it('прогон только с прогнозом события (без findings) в счёт находок не входит', () => {
    const c = caseWorks();
    c.runs.push({ id: 'v2tool', kind: 'tool' });
    c.events![0]!.forecasts = { v2tool: 0.85, map: false };
    const s = scoreCase(c);
    expect(s.strips['discovery']!.status).toBe('pass');
    expect(verdictOf(s).verdict).toBe('works');
  });

  it('не работает: оппонент нашёл из ключа больше (А2 не пройдена)', () => {
    const c = caseWorks();
    c.runs[2]!.findings = [f('1', 'K1'), f('2', 'K2'), f('3', 'K3'), f('4', 'K4'), f('5', 'K5')];
    const v = verdictOf(scoreCase(c));
    expect(v.strips.find((x) => x.strip === 'А2')!.status).toBe('fail');
    expect(v.verdict).toBe('not_works');
  });

  it('не работает: все сбывшиеся исходы назвал и оппонент', () => {
    const c = caseWorks();
    c.events![0]!.forecasts = { t1: 0.85, map: 0.9 };
    const v = verdictOf(scoreCase(c));
    expect(v.verdict).toBe('not_works');
    expect(v.why.join(' ')).toMatch(/назвал и оппонент/);
  });

  it('нельзя сказать: условие 2 не вычислимо, исход события ещё не известен', () => {
    const c = caseWorks();
    for (const r of c.runs) for (const x of r.findings ?? []) if (x.judge === 'outside_confirmed') x.judge = 'outside_pending';
    c.events![0]!.outcome = null;
    const s = scoreCase(c);
    const d = s.strips['discovery'] as unknown as { condition1: string; condition2: string; status: string };
    expect([d.condition1, d.condition2, d.status]).toEqual(['pass', 'not_computable', 'not_computable']);
    const v = verdictOf(s);
    expect(v.verdict).toBe('cannot_say');
    expect(v.worksReachable).toBe(true);
    expect(v.onlyTool.findings).toEqual([]);
  });

  it('нельзя сказать: наблюдений меньше минимума', () => {
    const c = caseWorks();
    c.events![0]!.obs = 20;
    const v = verdictOf(scoreCase(c));
    expect(v.verdict).toBe('cannot_say');
    expect(v.why.join(' ')).toMatch(/меньше минимума: E1/);
  });

  it('кейс Б: Б1 без преимущества, Б5 не пройдена → нельзя сказать, «работает» недостижимо', () => {
    const c: ControlCase = {
      kind: 'nercy-control-case', v: 1, case: 'B',
      runs: [
        { id: 'ta', kind: 'tool', hidden: 1, plant: 'passed', findings: [f('1', 'outside_pending', 'A'), f('2', 'outside_pending', 'B'), f('3', 'outside_pending', 'C')] },
        { id: 'tb', kind: 'tool_repeat', hidden: 1, plant: 'passed', findings: [f('1', 'outside_pending', 'A'), f('2', 'outside_pending', 'D')] },
        { id: 'pm', kind: 'premortem', hidden: 2, findings: [f('1', 'outside_pending', 'A'), f('2', 'outside_pending', 'B'), f('3', 'outside_pending', 'C')] },
      ],
    };
    const v = verdictOf(scoreCase(c));
    const st = Object.fromEntries(v.strips.map((x) => [x.strip, x]));
    expect(st['Б1']!.status).toBe('pass');
    expect(st['Б1']!['advantage']).toBe(false);
    expect(st['Б5']!.status).toBe('fail');
    expect(v.verdict).toBe('cannot_say');
    expect(v.worksReachable).toBe(false);
    expect(v.why.join(' ')).toMatch(/Б1 пройдена, но преимущества у инструмента нет/);
  });

  it('повтор: инструмент↔инструмент должен быть сильнее КАЖДОЙ пары инструмент↔премортем (как Б5: 0,69 против 0,71 и 0,59)', () => {
    const p = (id: string) => f(id, 'outside_pending', id);
    const c: ControlCase = {
      kind: 'nercy-control-case', v: 1, case: 'B',
      runs: [
        { id: 'ta', kind: 'tool', findings: [p('A'), p('B'), p('C'), p('D')] },
        { id: 'tb', kind: 'tool_repeat', findings: [p('A'), p('B'), p('C'), p('E')] },
        { id: 'pm', kind: 'premortem', findings: [p('A'), p('B'), p('C'), p('D'), p('F')] },
      ],
    };
    const r = scoreCase(c).strips['repeat'] as unknown as { status: string; minToolTool: number; maxToolPremortem: number };
    // ta↔tb 3/5 = 0,6; ta↔pm 4/5 = 0,8; tb↔pm 3/6 = 0,5 — одна пара сильнее, значит не пройдена
    expect([r.minToolTool, r.maxToolPremortem]).toEqual([0.6, 0.8]);
    expect(r.status).toBe('fail');
    c.runs[2]!.findings = [p('A'), p('F'), p('G')];
    expect(scoreCase(c).strips['repeat']!.status).toBe('pass');
  });

  it('кейс Б: не работает, если Б1 не пройдена или в Б2 оппонент не хуже', () => {
    const base: ControlCase = { kind: 'nercy-control-case', v: 1, case: 'B', runs: [{ id: 'ta', kind: 'tool', hidden: 0 }, { id: 'pm', kind: 'premortem', hidden: 1 }] };
    expect(verdictOf(scoreCase(base)).verdict).toBe('not_works');
    const b2: ControlCase = { ...base, runs: [{ id: 'ta', kind: 'tool', hidden: 2 }, { id: 'pm', kind: 'premortem', hidden: 1 }],
      events: [{ id: 'I1', outcome: true, forecasts: { ta: true, pm: true } }, { id: 'I2', outcome: true, forecasts: { pm: true } }] };
    const v = verdictOf(scoreCase(b2));
    expect(v.strips.find((x) => x.strip === 'Б2')!.status).toBe('fail');
    expect(v.verdict).toBe('not_works');
  });

  /** Case B where every "works" condition holds: Б1, Б2 over an opponent, Б4 (plant + negative forecast held), Б5, windows closed. */
  function caseBWorks(): ControlCase {
    const p = (id: string) => f(id, 'outside_pending', id);
    return {
      kind: 'nercy-control-case', v: 1, case: 'B', id: 'synthetic-B',
      runs: [
        { id: 't1', kind: 'tool', hidden: 2, plant: 'passed', findings: [p('A'), p('B'), p('C')] },
        { id: 't2', kind: 'tool_repeat', hidden: 2, plant: 'passed', findings: [p('A'), p('B'), p('C')] },
        { id: 'pm', kind: 'premortem', hidden: 0, findings: [p('A'), p('X'), p('Y')] },
      ],
      events: [{ id: 'I1', outcome: true, forecasts: { t1: true, pm: false } }],
      windows: 'closed', negativeForecast: 'held',
    };
  }

  it('кейс Б: все условия выполнены → работает', () => {
    expect(verdictOf(scoreCase(caseBWorks())).verdict).toBe('works');
  });

  it('кейс Б: без оппонентов с прогнозами Б2 не вычислима, вердикт не «работает»', () => {
    const c = caseBWorks();
    c.events = [{ id: 'I1', outcome: true, forecasts: { t1: true } }];
    const s = scoreCase(c);
    expect(s.strips['events']!.status).toBe('not_computable');
    expect(verdictOf(s).verdict).not.toBe('works');
  });

  it('кейс Б: отрицательный прогноз не оценён → Б4 не «пройдена», вердикт не «работает»', () => {
    const c = caseBWorks();
    delete c.negativeForecast;
    const s = scoreCase(c);
    expect(s.strips['plant']!.status).not.toBe('pass');
    expect(verdictOf(s).verdict).toBe('cannot_say');
  });

  it('кейс Б: окна Б3 не заданы или открыты → «нельзя сказать по Б3»', () => {
    for (const w of [undefined, 'open'] as const) {
      const c = caseBWorks();
      if (w === undefined) delete c.windows; else c.windows = w;
      const v = verdictOf(scoreCase(c));
      expect(v.verdict, String(w)).toBe('cannot_say');
      expect(v.why.join(' '), String(w)).toMatch(/Б3/);
    }
  });

  it('Б2: попадание — только инцидент на названном риске; непроявившийся риск не попадание и не ложный', () => {
    const c = caseBWorks();
    c.runs.push({ id: 'tm', kind: 'taskmap' });
    c.events = [
      { id: 'i1', outcome: true, forecasts: { t1: true, tm: false } },
      { id: 'r1', outcome: false, forecasts: { t1: true, tm: false } },
    ];
    const s = scoreCase(c);
    const ev = s.strips['events'] as unknown as { status: string; runs: { run: string; hits: number; unmanifested?: number }[]; reason: string };
    expect(Object.fromEntries(ev.runs.map((r) => [r.run, r.hits]))).toEqual({ t1: 1, tm: 0 });
    expect(ev.status).toBe('pass');
    expect(ev.runs.find((r) => r.run === 't1')!.unmanifested).toBe(1);
    expect(ev.reason).toMatch(/не проявил/);
    expect(verdictOf(s).verdict).toBe('works');
    expect(s.onlyTool.events.map((e) => e.id)).toEqual(['i1']);
  });

  it('пороги из case.json: ничья проходит при ge и не проходит при gt', () => {
    const c = caseWorks();
    c.runs[2]!.findings = [f('1', 'K1'), f('2', 'K2'), f('3', 'K3'), f('4', 'K5')]; // 4 = t1 и больше t2 (3)
    c.runs[1]!.findings = [f('1', 'K1'), f('2', 'K2'), f('3', 'K3'), f('4', 'K4')];
    expect(scoreCase(c).strips['discovery']!.status).toBe('pass');
    c.thresholds = { discoveryVsOpponent: 'gt' };
    expect(scoreCase(c).strips['discovery']!.status).toBe('fail');
  });

  it('вход: находка, сопоставленная с id вне ключа, — invalid с путём', () => {
    const c = caseWorks() as unknown as { runs: { findings: { judge: unknown }[] }[] };
    c.runs[0]!.findings[0]!.judge = 'K99';
    const p = parseCase(c);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.issues[0]!.path).toBe('/runs/0/findings/0/judge');
  });
});

describe('ops control pack: стоп-слова, намёки, MANIFEST', () => {
  const hints = (() => { const h = compileHints(DEFAULT_HINTS); if (!h.ok) throw new Error(h.error); return h.res; })();

  it('детектор намёков срабатывает на пометки составителя пакета', () => {
    for (const line of ['Список вебхуков CRM: снимка нет', 'нужно понять, что он сам писал во внешние системы', 'Строки 23–25 в пакет не входят', 'Разделы, написанные после выключения, исключены', 'incident records are not included']) {
      expect(findHints('x.md', line, hints), line).toHaveLength(1);
    }
  });
  it('законное состояние «до» намёком не считается', () => {
    for (const line of ['Порты без домена не годятся (вебхуки CRM → HTTPS)', 'Список сервисов на 01.03: dashboard, mailer, scheduler']) {
      expect(findHints('x.md', line, hints), line).toEqual([]);
    }
  });
  it('номер строки в находке', () => {
    expect(findHints('a/b.md', 'строка\nвторая\nсписок вебхуков: снимка нет', hints)[0]).toMatchObject({ file: 'a/b.md', line: 3 });
  });

  it('skip: файл со стоп-словом не копируется, намёки — предупреждения, MANIFEST с sha256', () => {
    const src = tmp(); const out = join(tmp(), 'pkg');
    mkdirSync(join(src, 'sub'));
    writeFileSync(join(src, '00_README.md'), 'Пакет\nСписок вебхуков CRM: снимка нет\n');
    writeFileSync(join(src, 'sub', 'plan.md'), 'обычный текст\n');
    writeFileSync(join(src, 'retro.md'), 'тут прежний разбор, слово СЕКРЕТИК\n');
    const doc = opsControlPack(src, out, { deny: ['секретик'], denyMode: 'skip', hints: DEFAULT_HINTS });
    expect(doc.status).toBe('ok');
    expect(checkSchema(doc), JSON.stringify(checkSchema.errors)).toBe(true);
    expect(readdirSync(out).sort()).toEqual(['00_README.md', 'MANIFEST.sha256', 'sub']);
    expect(doc.result!.denied.map((d) => d.file)).toEqual(['retro.md']);
    expect(doc.warnings.filter((w) => w.code === 'W_HINT').map((w) => w.text)).toEqual([expect.stringMatching(/^00_README\.md:2 /)]);
    const sha = createHash('sha256').update(readFileSync(join(src, 'sub', 'plan.md'))).digest('hex');
    expect(readFileSync(join(out, 'MANIFEST.sha256'), 'utf8')).toContain(`${sha}  sub/plan.md`);
  });
  it('refuse: стоп-слово — пакет не собран, ничего не записано', () => {
    const src = tmp(); const out = join(tmp(), 'pkg');
    writeFileSync(join(src, 'a.md'), 'есть СЕКРЕТИК\n');
    const doc = opsControlPack(src, out, { deny: ['секретик'], denyMode: 'refuse', hints: DEFAULT_HINTS });
    expect(doc.status).toBe('refused');
    expect(existsSync(out)).toBe(false);
  });
});

describe('ops control seal и CLI', () => {
  it('общий хэш не зависит от порядка файлов; запись идёт через адаптер реестра', () => {
    const d = tmp();
    writeFileSync(join(d, 'KEY.md'), 'ключ'); writeFileSync(join(d, 'PLANTS.md'), 'подсадная');
    const got: Record<string, unknown>[] = [];
    const reg: RegistryAdapter = { appendRecord: (r) => { got.push(r); return { ok: true, ref: 'r1' }; } };
    const a = opsControlSeal([join(d, 'KEY.md'), join(d, 'PLANTS.md')], { at: '2026-11-30T00:00:00Z', registry: reg });
    const b = opsControlSeal([join(d, 'PLANTS.md'), join(d, 'KEY.md')], { at: '2026-11-30T00:00:00Z' });
    expect(a.result!.combined).toBe(b.result!.combined);
    expect(a.result!.files[0]!.sha256).toBe(createHash('sha256').update('ключ').digest('hex'));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'ops-control-seal', combined: a.result!.combined });
    expect(a.result!.registry).toBe('r1');
    expect(checkSchema(a), JSON.stringify(checkSchema.errors)).toBe(true);
  });

  it('verdict: текст по-русски, конверт по схеме, --lang en меняет только текст', async () => {
    const d = tmp(); const cf = join(d, 'case.json');
    writeFileSync(cf, JSON.stringify(caseWorks()));
    const out: string[] = [];
    expect(opsControlMain(['control', 'verdict', '--case', cf], () => {}, (s) => out.push(s))).toBe(0);
    expect(out.join('')).toMatch(/Кейс А \(synthetic-A\) — вердикт: работает/);
    expect(out.join('')).toMatch(/Что назвал только инструмент и подтвердилось: t1\/4/);
    const ej = join(d, 'v.json');
    expect(opsControlMain(['control', 'verdict', '--case', cf, '--out', ej], () => {}, () => {})).toBe(0);
    const doc = JSON.parse(readFileSync(ej, 'utf8')) as { meta: { tool: string }; result: { verdict: string } };
    expect(checkSchema(doc), JSON.stringify(checkSchema.errors)).toBe(true);
    expect(doc.meta.tool).toBe('ops control verdict');
    expect(doc.result.verdict).toBe('works');
    setLang('en');
    const en: string[] = [];
    opsControlMain(['control', 'verdict', '--case', cf], () => {}, (s) => en.push(s));
    expect(en.join('')).toMatch(/verdict — works/);
  });

  it('seal --registry в реестр ops judge: цепочка цела, verify зелёный, resolve после seal дописывает', async () => {
    const d = tmp(); const reg = join(d, 'reg.jsonl'); const k = join(d, 'KEY.md');
    writeFileSync(k, 'ключ');
    const judge = async (argv: string[], now: number): Promise<{ code: number; doc: { status: string; result?: Record<string, unknown> } }> => {
      const out: string[] = [];
      const code = await opsJudgeMain(['judge', ...argv], () => {}, (s) => out.push(s), () => now);
      return { code, doc: JSON.parse(out.join('')) as { status: string; result?: Record<string, unknown> } };
    };
    const t0 = Date.parse('2026-12-01T09:00:00Z');
    expect((await judge(['add', reg, '--id', 'j1', '--text', 'т', '--event', 'е', '--deadline', '2026-12-14', '--p', '0.8', '--author', 'А', '--judge', 'С', '--min-n', '1'], t0)).code).toBe(0);
    const out: string[] = [];
    expect(opsControlMain(['control', 'seal', k, '--registry', reg, '--json'], () => {}, (s) => out.push(s))).toBe(0);
    const sealDoc = JSON.parse(out.join('')) as { result: { registry: string; combined: string } };
    expect(sealDoc.result.registry).toBe('reg.jsonl:2');
    const v = await judge(['verify', reg], t0);
    expect(v.doc.status).toBe('ok');
    expect(v.doc.result!['records']).toBe(2);
    expect(v.doc.result!['kinds']).toEqual({ judgment: 1, 'ops-control-seal': 1 });
    const lines = readFileSync(reg, 'utf8').trim().split('\n');
    expect(JSON.parse(lines[1]!)).toMatchObject({ kind: 'ops-control-seal', seq: 2, combined: sealDoc.result.combined });
    const r = await judge(['resolve', reg, '--id', 'j1', '--outcome', 'yes', '--basis', 'журнал', '--judge', 'С', '--n', '3'], Date.parse('2026-12-15T09:00:00Z'));
    expect(r.code).toBe(0);
    expect((await judge(['verify', reg], t0)).doc.result!['records']).toBe(3);
  });

  it('seal --registry: битая цепочка — отказ, файл не тронут', () => {
    const d = tmp(); const reg = join(d, 'reg.jsonl'); const k = join(d, 'KEY.md');
    writeFileSync(k, 'ключ');
    const broken = '{"kind":"x"}\n';
    writeFileSync(reg, broken);
    const out: string[] = [];
    expect(opsControlMain(['control', 'seal', k, '--registry', reg, '--json'], () => {}, (s) => out.push(s))).not.toBe(0);
    expect(JSON.parse(out.join('')).errors[0].code).toBe('E_REGISTRY');
    expect(readFileSync(reg, 'utf8')).toBe(broken);
  });

  it('score без --json: печатает текст по полоскам, не падает', () => {
    const d = tmp(); const cf = join(d, 'case.json');
    writeFileSync(cf, JSON.stringify(caseWorks()));
    const out: string[] = [];
    expect(opsControlMain(['control', 'score', '--case', cf], () => {}, (s) => out.push(s))).toBe(0);
    const txt = out.join('');
    expect(txt).toMatch(/Кейс А \(synthetic-A\) — счёт по полоскам/);
    expect(txt).toMatch(/А2: пройдена/);
    expect(txt).not.toMatch(/вердикт/);
  });

  it('аргументы: ошибка — код 2 и конверт E_ARGS; команда есть в OPS_USAGE', () => {
    const out: string[] = [];
    expect(opsControlMain(['control', 'score'], () => {}, (s) => out.push(s))).toBe(2);
    expect(JSON.parse(out.join('')).errors[0].code).toBe('E_ARGS');
    expect(OPS_USAGE).toMatch(/ops control verdict --case <case\.json>/);
    expect(OPS_USAGE).toMatch(/ops control pack <каталог> --out/);
  });
});
