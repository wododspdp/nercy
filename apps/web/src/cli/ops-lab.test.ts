/**
 * U3-П11 (этап 14) — `ops lab`: лаборатория для клиента на трёх кейсах docs/cases/* (автосервис, поликлиника,
 * ресторан). Стережёт: методика не извлекается (в HTML нет имён, id узлов, ключей модели, формул, распределений,
 * внешних запросов), каждое число — с пределами, клетки с допущением — с пометкой, скрипт — только показ таблицы
 * (node --check, размер, работает на заглушке DOM), невидимых символов нет, база сетки = тот же движок, что
 * `ops compare` (бит-в-бит), бюджет — отказ до счёта.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsLab, parseLabArgs, type LabArgs } from './ops-lab.js';
import { opsCompare, loadNet } from './ops-more.js';
import { opsMain } from './ops-run.js';
import { htmlVisibleText, leakContext, ownerLeaks } from '../logic/owner-page.js';
import { applyKnob, bindKnob, cellCount, cellNet, cellPos, labGrid, labPage, parseKnob, plainSpaces, roleWords, shiftDayEnd, LAB_INVISIBLE, LAB_SCRIPT, type KnobSpec, type LabKnob } from '../logic/lab.js';
import { totalArrivalRate, type SandboxNet } from '../logic/sandbox.js';

const CASES = fileURLToPath(new URL('../../../../docs/cases/', import.meta.url));
const W = { replications: 2, seed: 1, warmup: 100, horizon: 1500 };
const knobs = (...s: string[]): KnobSpec[] => s.map((x) => { const k = parseKnob(x); if (typeof k === 'string') throw new Error(k); return k; });
const caseText = (c: string): string => readFileSync(join(CASES, c, 'model.json'), 'utf8');
const netOf = (c: string): SandboxNet => { const l = loadNet(caseText(c)); if (Array.isArray(l)) throw new Error('модель кейса не читается'); return l.net; };

const LAB_CASES: Array<{ c: string; knobs: string[]; cells: number }> = [
  { c: 'autoservice', knobs: ['people:shop=1,4|Механики', 'hours:shop=-1,2', 'flow=0.8,1.25'], cells: 27 },
  { c: 'clinic', knobs: ['people:doctors=2,4', 'flow=1.3', 'share:запись=0.5,0.9|Доля пациентов по записи'], cells: 18 },
  { c: 'restaurant', knobs: ['people:kitchen=2,4', 'servers:EAT=30,50|Столов (мест за столами)', 'share:зал=0.6,0.9|Доля гостей в зале'], cells: 27 },
];

const run = (c: string, k: string[], extra: Partial<LabArgs> = {}) => opsLab(caseText(c), join(CASES, c, 'model.json'), { net: join(CASES, c, 'model.json'), knobs: knobs(...k), out: 'x.html', ...W, ...extra });

/** Внешний скрипт страницы (не JSON-данные). */
const scriptOf = (html: string): string => { const m = /<script>\n([\s\S]*?)\n<\/script>/.exec(html); if (m === null) throw new Error('нет скрипта'); return m[1]!; };
const dataOf = (html: string): { knobs: Array<{ label: string; levels: string[]; now: number }>; cells: Array<{ h: string; l: string[]; n: number[] }>; notes: string[] } => {
  const m = /<script type="application\/json" id="d">([\s\S]*?)<\/script>/.exec(html);
  if (m === null) throw new Error('нет данных');
  return JSON.parse(m[1]!);
};

/** Ключи и термины движка, которых на странице быть не должно ни в каком виде (даже в скрипте). */
const ENGINE_KEYS = ['serviceMean', 'serviceCv', 'lambda', 'servers', 'staffing', 'interarrival', 'skills', 'profile', 'route', 'lognormal', 'gamma', 'weibull', 'exponential', 'empirical', 'replicat', 'warmup', 'horizon', 'seed', 'percentile', 'quantile', 'simulat', 'симуля', 'Монте', 'fetch(', 'XMLHttpRequest', 'http:', 'https:', 'src=', 'import(', 'eval(', 'new Function'];

describe('U3-П11 ops lab: три кейса', () => {
  for (const L of LAB_CASES) {
    it(`${L.c}: страница без утечек, числа с пределами, пометки допущений`, () => {
      const doc = run(L.c, L.knobs, { title: 'Что будет, если…', date: '27.11.2026' });
      expect(doc.status, JSON.stringify(doc.errors)).toBe('ok');
      const r = doc.result!;
      expect(r.cells).toBe(L.cells);
      expect(r.refused).toEqual([]);
      // фильтру не пришлось снимать ни одной строки — тексты лаборатории сами по себе чистые
      expect(r.dropped).toEqual([]);
      const html = r.html;
      const net = netOf(L.c);
      const d = dataOf(html);
      expect(d.cells.length).toBe(L.cells);
      // 1) утечки в видимом тексте и во всех строках данных — тем же фильтром, что у страницы собственника
      // должность, общая для подписей ≥ 2 людей («Механик» у «Механик 1/2/3»), — не имя (roleWords); полные подписи людей — ниже, сырым поиском
      const ctx0 = leakContext([net], ['Что будет, если…', ...d.knobs.flatMap((k) => [k.label, ...k.levels])]);
      const ctx = { ...ctx0, common: [...(ctx0.common ?? []), ...roleWords(net)] };
      const strings = [...htmlVisibleText(html.replace(/<script[\s\S]*?<\/script>/g, ' ')).split('\n'), ...d.notes, ...d.cells.flatMap((c) => [c.h, ...c.l])].filter((s) => s.trim() !== '');
      for (const s of strings) expect(ownerLeaks(s, ctx), s).toEqual([]);
      // 2) по всему HTML (вместе со скриптом и данными): имена людей, id людей/шагов/отделов, ключи движка
      const word = (w: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u');
      for (const p of net.resources ?? []) {
        expect(word(p.id).test(html), `id человека ${p.id}`).toBe(false);
        if (p.label !== undefined) expect(html.includes(p.label), `подпись человека ${p.label}`).toBe(false);
      }
      for (const s of net.stations) expect(word(s.id).test(html), `id шага ${s.id}`).toBe(false);
      for (const dp of net.departments ?? []) expect(word(dp.id).test(html), `id отдела ${dp.id}`).toBe(false);
      for (const lv of net.levers ?? []) expect(word(lv.id).test(html), `id рычага ${lv.id}`).toBe(false);
      const other = [...(net.rules ?? []), ...(net.forks ?? []), ...(net.joins ?? []), ...(net.transits ?? []), ...((net.assets ?? []) as Array<{ id: string }>)];
      for (const x of other) expect(word(x.id).test(html), `id узла ${x.id}`).toBe(false);
      // id, совпавший со словом из названия шага или отдела («ТО» в «ТО на подъёмнике»), — уже название бизнеса (как leakContext)
      const ownText = [...d.knobs.flatMap((k) => [k.label, ...k.levels]), ...net.stations.map((x) => x.label ?? ''), ...(net.departments ?? []).map((x) => x.title ?? '')].join('\n');
      for (const c of net.source.classes ?? []) if (!word(c.id).test(ownText)) expect(word(c.id).test(html), `id типа обращений ${c.id}`).toBe(false);
      for (const k of ENGINE_KEYS) expect(html.includes(k), `ключ движка ${k}`).toBe(false);
      expect(/[λρμσΣ∫√∑]/u.test(html)).toBe(false);
      // 3) невидимые символы (правило владельца)
      for (const code of LAB_INVISIBLE) expect(html.includes(String.fromCharCode(code)), `U+${code.toString(16)}`).toBe(false);
      // 4) каждое «≈ число» — с пределами (или честным «точность не оценена»)
      for (const c of d.cells) for (const l of [...c.l, c.h]) {
        for (const m of l.matchAll(/≈ [^(]*\(([^)]*)\)/g)) expect(/^от .+ до .+$|точность не оценена|разброс меньше/.test(m[1]!), l).toBe(true);
        expect(/≈ [^(;.]*[.;]?$/.test(l), `число без пределов: ${l}`).toBe(false);
        expect(/теряется \d/.test(l) && !/теряется 0%/.test(l), `потери без пределов: ${l}`).toBe(false);
      }
      // 5) пометки: в «как сейчас» — ни одной пометки ручки; клетка с ручкой не на «сейчас» — допущение этой ручки
      const nowIdx = d.knobs.reduce((i, k) => i * k.levels.length + k.now, 0);
      expect(d.cells[nowIdx]!.l.some((l) => l.startsWith('Это нынешнее положение'))).toBe(true);
      expect(d.cells[nowIdx]!.n.map((i) => d.notes[i]!).filter((t) => t.includes('не как сейчас'))).toEqual([]);
      const next = (nowIdx + 1) % d.cells.length;
      expect(d.cells[next]!.n.map((i) => d.notes[i]!).some((t) => t.includes('не как сейчас') && t.includes('допущение'))).toBe(true);
      // 6) «на чём держится» — на странице
      expect(htmlVisibleText(html)).toContain('На чём держится');
    });
  }

  it('скрипт страницы: node --check, размер, только показ таблицы; на заглушке DOM двигает клетку', () => {
    const doc = run('autoservice', ['people:shop=1,4', 'flow=1.25']);
    const html = doc.result!.html;
    const js = scriptOf(html);
    expect(js).toBe(LAB_SCRIPT);
    expect(js.length).toBeLessThan(2000);
    const dir = mkdtempSync(join(tmpdir(), 'ops-lab-'));
    try {
      const f = join(dir, 'page.js');
      writeFileSync(f, js, 'utf8');
      execFileSync(process.execPath, ['--check', f]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    // заглушка DOM: элементы по id, ползунок со слушателем input
    const els = new Map<string, { textContent: string; value: string; children: string[]; on?: () => void }>();
    const el = (id: string) => { let e = els.get(id); if (e === undefined) { e = { textContent: '', value: '', children: [] }; els.set(id, e); } return e; };
    const dataText = /<script type="application\/json" id="d">([\s\S]*?)<\/script>/.exec(html)![1]!;
    el('d').textContent = dataText;
    const document = {
      getElementById: (id: string) => {
        const e = el(id);
        return {
          get textContent() { return e.textContent; }, set textContent(v: string) { e.textContent = v; if (v === '') e.children = []; },
          get value() { return e.value; }, set value(v: string) { e.value = v; },
          appendChild: (c: { textContent: string }) => { e.children.push(c.textContent); },
          addEventListener: (_t: string, f: () => void) => { e.on = f; },
        };
      },
      createElement: () => ({ textContent: '' }),
    };
    new Function('document', js)(document);
    const d = dataOf(html);
    const nowIdx = d.knobs.reduce((i, k) => i * k.levels.length + k.now, 0);
    expect(el('res').children).toEqual(d.cells[nowIdx]!.l);
    // ползунок «люди» на последний уровень → клетка (последний, «как сейчас» потока)
    el('k0').value = String(d.knobs[0]!.levels.length - 1);
    el('k0').on!();
    const idx = (d.knobs[0]!.levels.length - 1) * d.knobs[1]!.levels.length + d.knobs[1]!.now;
    expect(el('res').children).toEqual(d.cells[idx]!.l);
    expect(el('v0').textContent).toBe(d.knobs[0]!.levels.at(-1));
    expect(el('one').children.length).toBe(d.knobs[0]!.levels.length);
  });

  it('индекс клетки: скрипт страницы и сетка (cellPos) совпадают на трёх ручках', () => {
    const net = netOf('autoservice');
    const upw = net.costs!.unitsPerWeek!;
    const ks = knobs('people:shop=1,4', 'hours:shop=-1,1,2', 'flow=1.25').map((k) => bindKnob(net, k, upw) as LabKnob);
    const at = new Function('K', 'p', 'var D = { cells: Array.from({ length: 1000 }, function (_, i) { return i; }) };' + /function at\(p\) \{[^\n]*\}/.exec(LAB_SCRIPT)![0] + ' return at(p);') as (K: unknown, p: number[]) => number;
    const K = ks.map((k) => ({ levels: k.levels }));
    for (let i = 0; i < cellCount(ks); i++) expect(at(K, cellPos(i, ks))).toBe(i);
  });

  it('база сетки — тот же движок и сид, что ops compare (бит-в-бит); больше людей — не дольше при +25 % потока', async () => {
    const text = caseText('autoservice');
    const net = netOf('autoservice');
    const upw = net.costs!.unitsPerWeek!;
    const ks = knobs('people:shop=1,4', 'flow=1.25').map((k) => bindKnob(net, k, upw) as LabKnob);
    const g = labGrid(net, ks, { seed: W.seed, R: W.replications, warmup: W.warmup, horizon: W.horizon }, upw);
    const cmp = await opsCompare([{ text, file: 'a.json' }, { text, file: 'b.json' }], { net: 'a.json', out: '-', full: false, ...W, metric: 'leadP95' } as never);
    expect(cmp.status).toBe('ok');
    const base = g.cells[g.base]!;
    const mean = base.p95!.reduce((a, b) => a + b, 0) / base.p95!.length;
    expect(mean).toBe(cmp.result!.rows[0]!.mean);
    // люди: 1, 2 (сейчас — механики одной специальности), 4; поток: 1, 1,25 → клетка (1 чел, 1,25) против (4 чел, 1,25)
    const at = (p: number, f: number) => g.cells[p * 2 + f]!;
    const m = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(m(at(0, 1).p95!)).toBeGreaterThan(m(at(2, 1).p95!));
  });

  it('подпись владельца: должность из подписей людей не подменяется ролью; уникальная подпись человека — снимается', () => {
    // «Механик 1/2/3» — «Механик» общее у троих: должность; страница печатает подпись как есть (было: «сотрудник 2 («Цех»)»)
    const ok = run('autoservice', ['people:shop=1|Механики (с диагностикой)']).result!;
    expect(ok.dropped).toEqual([]);
    expect(dataOf(ok.html).knobs[0]!.label).toBe('Механики (с диагностикой)');
    expect(htmlVisibleText(ok.html)).not.toMatch(/сотрудник \d/);
    // «Мастер цеха» — подпись одного человека: в подписи ручки это имя → строка снята и названа аналитику
    const bad = run('autoservice', ['people:shop=1|Мастер цеха и механики']).result!;
    expect(bad.dropped.length).toBeGreaterThan(0);
    expect(bad.html.includes('Мастер цеха')).toBe(false);
  });

  it('страница: узкие пробелы чисел (ru-RU) — обычные; «</script>» в подписи не рвёт данные; потери в сводке — с пределами', () => {
    const sp = (c: number) => String.fromCharCode(c);
    expect(plainSpaces(`1${sp(0xa0)}234${sp(0x202f)}5${sp(0x200b)}`)).toBe('1 234 5');
    const doc = run('clinic', ['flow=0.8|Поток </script><b>x']);
    const html = doc.result!.html;
    expect(html.match(/<\/script>/g)!.length).toBe(2);
    expect(dataOf(html).knobs[0]!.label).toBe('Поток </script><b>x');
    // сводка клетки с потерями: вход — настоящая сетка, потери по повторам заданы той же формы (доля по каждому повтору)
    const net = netOf('clinic');
    const ks = knobs('flow=0.8').map((k) => bindKnob(net, k, 168) as LabKnob);
    const g = labGrid(net, ks, { seed: W.seed, R: W.replications, warmup: W.warmup, horizon: W.horizon }, 168);
    g.cells[0]!.loss = [0.1, 0.14];
    const pg = labPage(net, g, { title: 'Т', date: 'д', unitsPerWeek: 168 });
    expect(pg.data.cells[0]!.h).toMatch(/теряется ≈ 12% \(от .+ до .+\)/);
  });

  it('детерминизм: те же входы — страница бит-в-бит', () => {
    const a = run('clinic', ['flow=0.8']).result!.html;
    const b = run('clinic', ['flow=0.8']).result!.html;
    expect(a).toBe(b);
  });

  it('бюджет: объём больше потолка — отказ ДО счёта, с оценкой и подсказкой', () => {
    const doc = run('autoservice', ['people:shop=1,4', 'flow=0.8,1.25'], { budget: 1000 });
    expect(doc.status).toBe('refused');
    expect(doc.errors[0]!.code).toBe('E_BUDGET');
    expect(doc.errors[0]!.text).toMatch(/9 сочетаний × 2 повторов/);
    expect(doc.result).toBeUndefined();
  });

  it('roleWords: слово с номером в подписях ≥ 2 людей — должность; тёзки и однофамильцы — имена', () => {
    expect(roleWords(netOf('autoservice')).sort()).toEqual(['Механик']);
    expect(roleWords(netOf('clinic')).sort()).toEqual(['Администратор', 'Терапевт']);
    const au = netOf('autoservice');
    const named: SandboxNet = { ...au, resources: au.resources!.map((r, i) => (i < 2 ? { ...r, label: i === 0 ? 'Анна Петрова' : 'Анна Сидорова' } : r)) };
    expect(roleWords(named)).not.toContain('Анна');
  });

  it('ручки: применение к модели (люди, конец дня, доля), отказы с причиной', () => {
    const net = netOf('autoservice');
    const upw = net.costs!.unitsPerWeek!;
    const ppl = bindKnob(net, knobs('people:shop=1,5')[0]!, upw) as LabKnob;
    expect(ppl.levels).toEqual(['1', '2 (сейчас)', '5']);
    // в цехе ещё мастер, механик без диагностики и электрик — в группу не входят (другие навыки), подпись это говорит
    expect(ppl.label).toBe('«Цех»: сколько людей основной специальности');
    const mechs = (n: SandboxNet) => (n.resources ?? []).filter((r) => r.department === 'shop' && JSON.stringify(Object.keys(r.skills ?? {}).sort()) === JSON.stringify(['DIAG', 'LIFT_REP', 'LIFT_TO'])).length;
    expect(mechs(applyKnob(net, ppl, 5, upw))).toBe(5);
    expect(mechs(applyKnob(net, ppl, 1, upw))).toBe(1);
    expect(applyKnob(net, ppl, 2, upw)).toBe(net);
    // конец дня: +2 ч и −1 ч у суточной смены 9–18
    const s = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }], breaks: [{ from: 13, to: 14 }] };
    expect(shiftDayEnd(s, 2, 24)).toEqual({ period: 24, steps: [{ until: 9, servers: 0 }, { until: 20, servers: 1 }, { until: 24, servers: 0 }], breaks: [{ from: 13, to: 14 }] });
    expect(shiftDayEnd(s, -5, 24)).toEqual({ period: 24, steps: [{ until: 9, servers: 0 }, { until: 13, servers: 1 }, { until: 18, servers: 0 }, { until: 24, servers: 0 }] });
    // ревью п.6: за сменой — дежурство «на вызове»; раньше конец дня → снятые часы «нет на месте», а не дежурство
    const oc = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 22, servers: 0, onCall: { kind: 'deterministic', mean: 0.5 } }, { until: 24, servers: 0 }] };
    expect((shiftDayEnd(oc, -2, 24) as { steps: unknown[] }).steps).toEqual([{ until: 9, servers: 0 }, { until: 16, servers: 1 }, { until: 18, servers: 0 }, oc.steps[2], oc.steps[3]]);
    expect(shiftDayEnd(s, -9, 24)).toMatch(/исчезает/);
    expect(shiftDayEnd({ ...s, period: 168 }, 1, 24)).toMatch(/не суточное/);
    // ревью п.5: смена до полуночи — «на 3 ч позже» не молчаливая копия «как сейчас», а отказ
    expect(shiftDayEnd({ period: 24, steps: [{ until: 8, servers: 0 }, { until: 24, servers: 1 }] }, 3, 24)).toMatch(/позже конца суток/);
    expect(bindKnob(net, knobs('hours:shop=7')[0]!, upw)).toMatch(/позже конца суток/);
    // доля: остальные делят остаток в прежней пропорции, Σ = 1
    const cl = netOf('clinic');
    expect(bindKnob(cl, knobs('share:запись=0.5')[0]!, 168)).toMatch(/нет подписи/);
    const sh = bindKnob(cl, knobs('share:запись=0.5|Запись')[0]!, 168) as LabKnob;
    const after = applyKnob(cl, sh, 0.5, 168).source.classes!;
    expect(after.reduce((a, c) => a + c.share, 0)).toBeCloseTo(1, 12);
    expect(after.find((c) => c.id === 'запись')!.share).toBe(0.5);
    // ревью п.3: share — вес; веса ×4 (сумма 4) — та же доля «сейчас» и та же раскладка после ручки
    const cl4: SandboxNet = { ...cl, source: { ...cl.source, classes: cl.source.classes!.map((c) => ({ ...c, share: c.share * 4 })) } };
    const sh4 = bindKnob(cl4, knobs('share:запись=0.5|Запись')[0]!, 168) as LabKnob;
    expect(sh4.levels).toEqual(sh.levels);
    const after4 = applyKnob(cl4, sh4, 0.5, 168).source.classes!;
    after4.forEach((c, i) => expect(c.share).toBeCloseTo(after[i]!.share, 12));
    // ревью п.2: у типов свои профили — поток масштабирует и их (средний поток ×1,2)
    const prof: SandboxNet = { ...cl, source: { ...cl.source, classes: cl.source.classes!.map((c) => ({ ...c, profile: cl.source.profile! })) } };
    const fl = bindKnob(prof, knobs('flow=1.2')[0]!, 168) as LabKnob;
    expect(totalArrivalRate(applyKnob(prof, fl, 1.2, 168))).toBeCloseTo(totalArrivalRate(prof) * 1.2, 9);
    // ревью п.9: убирая людей, цель ручки не трогаем
    const byPerson = bindKnob(net, knobs('people:mech2=1')[0]!, upw) as LabKnob;
    expect((applyKnob(net, byPerson, 1, upw).resources ?? []).map((r) => r.id)).toContain('mech2');
    // ревью п.1: при «1 механик» конец дня двигается механику, а не мастеру цеха
    const hk = bindKnob(net, knobs('hours:shop=2')[0]!, upw) as LabKnob;
    const one = cellNet(net, [ppl, hk], [0, 1], upw);
    const endOf = (n: SandboxNet, id: string) => (n.resources!.find((r) => r.id === id)!.staffing as { steps: Array<{ until: number; servers: number }> }).steps.filter((x) => x.servers > 0).at(-1)!.until;
    expect(endOf(one, 'foreman')).toBe(18);
    expect(endOf(one, 'mech1')).toBe(20);
    // отказы привязки
    expect(bindKnob(net, knobs('people:nope=2')[0]!, upw)).toMatch(/ни человека, ни отдела/);
    expect(bindKnob(net, knobs('servers:LIFT_TO=2')[0]!, upw)).toMatch(/не действует/);
    expect(bindKnob(net, knobs('people:shop=2')[0]!, upw)).toMatch(/отличное от нынешнего/);
    expect(bindKnob(net, knobs('hours:shop=1')[0]!, null)).toMatch(/в чём измеряется время/);
  });

  it('одна и та же группа людей двумя ручками (отдел id и названием) — отказ', () => {
    const doc = run('autoservice', ['people:shop=1', 'people:Цех=4']);
    expect(doc.status).toBe('error');
    expect(doc.errors[0]!.text).toMatch(/одно и то же/);
  });

  it('разбор аргументов: виды, значения, число ручек, повтор, выход', () => {
    expect(parseKnob('magic=1,2')).toMatch(/вид —/);
    expect(parseKnob('people:shop=0,2')).toMatch(/целое ≥ 1/);
    expect(parseKnob('flow:x=1.2')).toMatch(/цели нет/);
    expect(parseKnob('share:a=1.5')).toMatch(/между 0 и 1/);
    expect(parseKnob('hours:shop=+1,0.3')).toMatch(/шаг 0,25/);
    expect(parseKnob('people:shop=2,4|Механики')).toEqual({ kind: 'people', target: 'shop', values: [2, 4], label: 'Механики' });
    const base = ['lab', 'm.json', '--out', 'l.html'];
    expect(parseLabArgs([...base]).ok).toBe(false);
    expect(parseLabArgs([...base, '--knob', 'flow=1.2']).ok).toBe(true);
    const six = ['people:a=2', 'hours:a=1', 'flow=1.2', 'share:b=0.5', 'servers:c=2', 'people:d=2'].flatMap((k) => ['--knob', k]);
    expect(parseLabArgs([...base, ...six])).toMatchObject({ ok: false, error: expect.stringMatching(/больше 5/) });
    expect(parseLabArgs([...base, '--knob', 'flow=1.2', '--knob', 'flow=0.8'])).toMatchObject({ ok: false, error: expect.stringMatching(/дважды/) });
    expect(parseLabArgs(['lab', 'm.json', '--knob', 'flow=1.2'])).toMatchObject({ ok: false, error: expect.stringMatching(/--out/) });
    expect(parseLabArgs([...base, '--knob', 'flow=1.2', '--budget', 'all'])).toMatchObject({ ok: true, a: { budget: Infinity } });
  });

  it('CLI: ops lab пишет страницу и конверт (без HTML в конверте)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ops-lab-cli-'));
    try {
      const out = join(dir, 'lab.html');
      const env = join(dir, 'lab.json');
      const logs: string[] = [];
      const code = await opsMain(['lab', join(CASES, 'clinic', 'model.json'), '--knob', 'flow=1.2', '--out', out, '--json', env, '--R', '2', '--seed', '1', '--warmup', '100', '--horizon', '1500'], (s) => logs.push(s), () => {});
      expect(code, logs.join('\n')).toBe(0);
      expect(existsSync(out)).toBe(true);
      const e = JSON.parse(readFileSync(env, 'utf8')) as { status: string; result: { html?: string; cells: number } };
      expect(e.status).toBe('ok');
      expect(e.result.html).toBeUndefined();
      expect(e.result.cells).toBe(2);
      expect(readFileSync(out, 'utf8').startsWith('<!doctype html>')).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
