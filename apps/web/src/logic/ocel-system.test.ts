/**
 * System findings and unstable loops:
 *  1) a finding shared by the majority (≥ 50 % of objects of a type) is not dropped — it goes to system findings with a note of the detector class;
 *  2) an unstable link/loop is not a finding but a record marked "unstable" with the argument "in k of N".
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Ocel, OcelEvent, OcelImportReport } from './ocel.js';
import { indexLog, anomalyScan, anomalies, unstableLoopOut, stableLoopOut, requireIn80, SYSTEM_NOTE, DETECTOR_CATEGORIES, stepsOf, normMatch, detectorOf, UNSTABLE, NOT_IN_80, STABILITY_KEEP, STABILITY_SEED0, STABILITY_SUBSAMPLES, LITTLE_NOTE, type LoopOut } from './ocel-analysis.js';
import { examOutput } from './ocel-exam.js';
import type { CoreRule } from './core-rules.js';
import { CANDIDATE_LABEL, type LaggedLink, type LoopCandidate } from './log-loops.js';

const T0 = Date.UTC(2026, 0, 5, 8);
const at = (h: number): string => new Date(T0 + h * 3600e3).toISOString();

function mk(type: string, lives: Record<string, Array<[string, number]>>): Ocel {
  const acts = new Set<string>();
  const events: OcelEvent[] = [];
  let k = 0;
  for (const [id, steps] of Object.entries(lives)) for (const [a, h] of steps) {
    acts.add(a);
    events.push({ id: `m${String(++k).padStart(5, '0')}`, type: a, time: at(h), attributes: [], relationships: [{ objectId: id, qualifier: '' }] });
  }
  return {
    objectTypes: [{ name: type, attributes: [] }],
    eventTypes: [...acts].map((name) => ({ name, attributes: [] })),
    objects: Object.keys(lives).map((id) => ({ id, type, attributes: [], relationships: [] })),
    events,
  };
}
/** n objects of each variant; the object time is shifted, steps go in order */
function variants(spec: Array<[number, string[]]>): Record<string, Array<[string, number]>> {
  const lives: Record<string, Array<[string, number]>> = {};
  let k = 0;
  for (const [n, steps] of spec) for (let i = 0; i < n; i++) { const o = `o${String(k).padStart(3, '0')}`; lives[o] = steps.map((s, j): [string, number] => [s, k + j * 0.3]); k++; }
  return lives;
}

describe('системные находки: у большинства — не пропадает', () => {
  const repeat = (k: number) => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 25; i++) lives[`o${i}`] = i < k ? [['А', i], ['Б', i + 0.5], ['Б', i + 0.7]] : [['А', i], ['Б', i + 0.5]];
    return anomalyScan(indexLog(mk('заказ', lives)));
  };

  it('повтор у 60 % — системная «так устроен процесс» с долей и честной пометкой; в аномалиях её нет', () => {
    const r = repeat(15);
    expect(r.anomalies.some((a) => a.label === 'повтор «Б»')).toBe(false);
    const s = r.system.find((a) => a.label === 'повтор «Б»')!;
    expect(s.kind).toBe('так устроен процесс');
    expect(s.count).toBe(15);
    expect(s.object_ids).toHaveLength(15);
    expect(s.share).toBeCloseTo(0.6, 12);
    expect(s.note).toContain('у 15 из 25 объектов «заказ» (60 %)');
    expect(s.note).toContain(SYSTEM_NOTE);
  });

  it('граница 50 %: 13 из 25 — системная, 12 из 25 — аномалия; одна находка — ровно в одном разделе', () => {
    for (const [k, sys] of [[13, true], [12, false], [5, false]] as const) {
      const r = repeat(k);
      expect(r.system.some((a) => a.label === 'повтор «Б»')).toBe(sys);
      expect(r.anomalies.some((a) => a.label === 'повтор «Б»')).toBe(!sys);
    }
  });

  it('anomalies() — те же аномалии, что anomalyScan().anomalies (обёртка ничего не теряет)', () => {
    const ix = indexLog(mk('заказ', variants([[10, ['А', 'Б']], [9, ['А', 'В', 'Б']], [9, ['А', 'В', 'Г']]])));
    expect(anomalies(ix)).toEqual(anomalyScan(ix).anomalies);
  });

  it('пропуск шага ровно у 50 % без внешнего правила — системная «так устроен процесс» (владелец 01.10)', () => {
    const r = anomalyScan(indexLog(mk('заказ', variants([[20, ['А', 'Б']], [20, ['Б']]]))));
    const s = r.system.find((a) => a.label === 'пропущен «А», процесс пошёл дальше')!;
    expect(s.kind).toBe('так устроен процесс');
    expect(s.norm).toBeUndefined();
    expect(s.share).toBe(0.5);
    expect(r.anomalies.some((a) => a.label === 'пропущен «А», процесс пошёл дальше')).toBe(false); // exactly 50 % — not an anomaly
  });

  it('обёртка anomalies() передаёт служебные учётки (разделение обязанностей без робота)', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`o${i}`] = [['А', i * 3], ['Б', i * 3 + 1]];
    const m = mk('заказ', lives);
    for (const e of m.events) {
      const o = e.relationships[0]!.objectId;
      e.attributes = [{ name: 'resource', value: o === 'o7' ? 'robot' : e.type === 'А' ? 'Анна' : 'Борис' }];
    }
    const ix = indexLog(m);
    const sod = (xs: ReturnType<typeof anomalies>) => xs.filter((a) => a.label.startsWith('один исполнитель'));
    expect(sod(anomalies(ix, 'заказ', [], new Set())).flatMap((a) => a.object_ids)).toEqual(['o7']); // control
    expect(sod(anomalies(ix, 'заказ', [], new Set(), ['robot']))).toEqual([]);
  });

  it('щупальце у большинства — системная «так устроен процесс»', () => {
    const r = anomalyScan(indexLog(mk('заказ', variants([[10, ['А', 'Б']], [9, ['А', 'В', 'Б']], [9, ['А', 'В', 'Г']]]))));
    const s = r.system.find((a) => a.label === 'щупальце: «В» вне главного маршрута')!;
    expect(s.kind).toBe('так устроен процесс');
    expect(s.count).toBe(18);
    expect(r.anomalies.some((a) => a.label === 'щупальце: «Г» вне главного маршрута')).toBe(true); // 9 of 28 — an anomaly
  });

  it('не дошёл до финала у большинства — системная «так устроен процесс»', () => {
    const r = anomalyScan(indexLog(mk('заказ', variants([[10, ['А', 'Б']], [8, ['А']], [7, ['А', 'В']]]))));
    const s = r.system.find((a) => a.label === 'не дошёл до «Б»')!;
    expect(s.kind).toBe('так устроен процесс');
    expect(s.count).toBe(15);
  });

  it('3.4: долгое ожидание у большинства достижимо (много ожиданий на объект) — системная «так устроен процесс»', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 25; i++) lives[`o${i}`] = [['А', i * 20], ['Б', i * 20 + 1], ['Б', i * 20 + 2], ['Б', i * 20 + 3], ['Б', i * 20 + 13]];
    const r = anomalyScan(indexLog(mk('заказ', lives)));
    const s = r.system.find((a) => a.label.startsWith('долгое ожидание перед «Б»'))!;
    expect(s.kind).toBe('так устроен процесс');
    expect(s.count).toBe(25);
  });

  it('3.3: доля — от совокупности детектора: кратность у 8 из 100 связанных — аномалия, а не «системная 80 %»', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 30; i++) lives[`z${i}`] = [['А', i], ['Б', i + 1]];
    const m = mk('заказ', lives);
    m.objectTypes.push({ name: 'позиция', attributes: [] });
    for (let p = 0; p < 100; p++) {
      const rel = [{ objectId: `z${p % 30}`, qualifier: '' }, ...(p < 8 ? [{ objectId: `z${(p + 1) % 30}`, qualifier: '' }] : [])];
      m.objects.push({ id: `p${p}`, type: 'позиция', attributes: [], relationships: rel });
      if (p < 10) m.events.push({ id: `pe${p}`, type: 'А', time: at(p), attributes: [], relationships: [{ objectId: `p${p}`, qualifier: '' }] });
    }
    const r = anomalyScan(indexLog(m));
    const label = 'у «позиция» несколько «заказ» при норме один';
    expect(r.anomalies.find((a) => a.label === label)?.count).toBe(8);
    expect(r.system.some((a) => a.label === label)).toBe(false);
    for (const s of [...r.system, ...repeat(15).system]) expect(s.share).toBeLessThanOrEqual(1);
  });

  it('4.3: долгое ожидание — доля от объектов, у которых ожидание было: 30 из 40 дошедших — системная (а не 30 % всех)', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 100; i++) {
      const t = i * 30;
      lives[`o${String(i).padStart(3, '0')}`] = i < 40
        ? [['А', t], ['Б', t + 1], ['Б', t + 2], ['Б', t + 3], ['Б', t + (i < 30 ? 13 : 4)]]
        : [['А', t]];
    }
    const r = anomalyScan(indexLog(mk('заказ', lives)));
    const s = r.system.find((a) => a.label.startsWith('долгое ожидание перед «Б»'))!;
    expect(s.count).toBe(30);
    expect(s.share).toBeCloseTo(0.75, 12);
    expect(r.anomalies.some((a) => a.label.startsWith('долгое ожидание перед «Б»'))).toBe(false);
  });

  it('5.2: база долгого ожидания меньше 20 объектов — доля от объектов типа (4 из 100 — не «системная 50 %»)', () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 100; i++) {
      const t = i * 30;
      lives[`o${String(i).padStart(3, '0')}`] = i < 4
        ? [['А', t], ...Array.from({ length: 6 }, (_, r): [string, number] => ['Б', t + 1 + r + (i < 2 && r === 5 ? 20 : 0)])]
        : [['А', t]];
    }
    const r = anomalyScan(indexLog(mk('заказ', lives)));
    const label = (a: { label: string }) => a.label.startsWith('долгое ожидание перед «Б»');
    expect(r.system.some(label)).toBe(false);
    expect(r.anomalies.find(label)?.count).toBe(2);
  });

  it('выход: 5_system_findings с решениями — список, без решений — null', () => {
    const m = mk('заказ', variants([[10, ['А', 'Б']], [8, ['А']], [7, ['А', 'В']]]));
    const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
    const meta = { log: 'с', commit: 'x', input: 'mem' };
    const out = examOutput(m, rep, meta, { main_object_type: 'заказ' });
    expect(out['5_system_findings']!.map((a) => a.label)).toContain('не дошёл до «Б»');
    expect(out['5_anomalies']!.some((a) => a.label === 'не дошёл до «Б»')).toBe(false);
    expect(examOutput(m, rep, meta)['5_system_findings']).toBeNull();
    expect(examOutput(m, rep, meta)['8_loops_unstable']).toBeNull();
    expect(Array.isArray(out['8_loops_unstable'])).toBe(true);
  });
});

describe('нестабильные связи и петли — не находка, а пометка', () => {
  const L = (from: string, to: string): LaggedLink => ({ from, to, lag: 1, r: 0.4, p: 0.01, sign: 1, n: 100, label: CANDIDATE_LABEL, confirmed: false });
  const C = (links: LaggedLink[]): LoopCandidate => ({ id: `кандидат:${links.map((x) => x.from).join('→')}`, nodes: links.map((x) => x.from), links, type: 'balancing', label: CANDIDATE_LABEL, confirmed: false });
  const ten = (f: (i: number) => Array<{ from: string; to: string }>) => Array.from({ length: 10 }, (_, i) => f(i));

  it('связь в 7 из 10 — «нестабильно, в 7 из 10»; в 8 из 10 — находка, в нестабильных её нет', () => {
    const xy = L('x', 'y'); const yz = L('y', 'z');
    const sets = ten((i) => [...(i < 8 ? [xy] : []), ...(i < 7 ? [yz] : [])]);
    const un = unstableLoopOut({ links: [xy, yz], candidates: [] }, sets, 'заказ');
    expect(un.map((u) => u.id)).toEqual(['link:y->z']);
    expect(un[0]).toMatchObject({ kind: 'link', stability: UNSTABLE, hits: 7, of: 10, object_type: 'заказ', from: 'y', to: 'z' });
    expect(un[0]!.description).toContain(`${UNSTABLE}: в 7 из 10 подвыборок 80 % (нужно ≥ ${STABILITY_KEEP}) — не находка`);
    expect(stableLoopOut({ links: [xy, yz], candidates: [] }, sets, 'заказ').map((o) => o.id)).toEqual(['link:x->y']);
  });

  it('дубль связи в одном наборе считается один раз', () => {
    const xy = L('x', 'y');
    const un = unstableLoopOut({ links: [xy], candidates: [] }, ten((i) => (i < 4 ? [xy, xy] : [])), 'заказ');
    expect(un[0]!.hits).toBe(4);
  });

  it('петля: хоть одно звено неустойчиво — «нестабильно» по самому слабому звену; все устойчивы — в нестабильных нет', () => {
    const xy = L('x', 'y'); const yx = L('y', 'x');
    const loop = C([xy, yx]);
    const half = unstableLoopOut({ links: [xy, yx], candidates: [loop] }, ten((i) => [xy, ...(i < 5 ? [yx] : [])]), 'заказ');
    const f = half.find((u) => u.kind === 'feedback')!;
    expect(f).toMatchObject({ id: loop.id, hits: 5, of: 10, stability: UNSTABLE, from: 'x', to: 'y' });
    expect(f.description).toContain('петля-кандидат (балансирующая): x → y');
    const reinf = { ...C([xy, yx]), type: 'reinforcing' as const };
    const u2 = unstableLoopOut({ links: [xy, yx], candidates: [reinf] }, ten(() => []), 'заказ').find((x) => x.kind === 'feedback')!;
    expect(u2.description).toContain('петля-кандидат (усиливающая): x → y');
    expect(f.description).toContain('в 5 из 10');
    const full = unstableLoopOut({ links: [xy, yx], candidates: [loop] }, ten(() => [xy, yx]), 'заказ');
    expect(full).toEqual([]);
  });

  it('разбиение: каждая связь и петля — ровно в одном из двух списков', () => {
    const ls = [L('a', 'b'), L('b', 'c'), L('c', 'a'), L('a', 'c')];
    const cand = [C([ls[0]!, ls[1]!, ls[2]!])];
    for (let cut = 0; cut <= 10; cut++) {
      const sets = ten((i) => ls.filter((_, j) => i < cut + j));
      const s = stableLoopOut({ links: ls, candidates: cand }, sets, 'з').map((o) => o.id);
      const u = unstableLoopOut({ links: ls, candidates: cand }, sets, 'з').map((o) => o.id);
      expect(s.filter((id) => u.includes(id))).toEqual([]);
      expect([...s, ...u].sort()).toEqual([...ls.map((l) => `link:${l.from}->${l.to}`), cand[0]!.id].sort());
    }
  });

  it('3.2: совпадение связи — с учётом знака: обратный знак в подвыборке не засчитывается', () => {
    const pos = L('x', 'y');
    const neg = { ...L('x', 'y'), sign: -1 };
    const sets = ten((i) => [i < 5 ? pos : neg]);
    expect(unstableLoopOut({ links: [pos], candidates: [] }, sets, 'з')[0]!.hits).toBe(5);
    expect(stableLoopOut({ links: [pos], candidates: [] }, ten(() => [pos]), 'з').map((o) => o.id)).toEqual(['link:x->y']);
  });

  it('3.5: оговорки у нестабильной связи — как у находки (знак, p, механическая связь Литтла)', () => {
    const lw = L('объём', 'WIP');
    const d = unstableLoopOut({ links: [lw], candidates: [] }, ten((i) => (i < 3 ? [lw] : [])), 'з')[0]!.description;
    expect(d).toContain('знак +');
    expect(d).toContain('p = 1.0e-2');
    expect(d).toContain(LITTLE_NOTE);
  });

  it('3.1: находка обязана повториться в прогоне на 80 %: нет там — в нестабильные с доводом; повторный цикл не трогаем', () => {
    const full: LoopOut[] = [
      { id: 'link:x->y', kind: 'link', object_type: 'з', from: 'x', to: 'y', activities: [], strength: 0.4, description: 'd1', sign: 1 },
      { id: 'кандидат:x→y', kind: 'feedback', object_type: 'з', from: 'x', to: 'y', activities: [], strength: null, description: 'd2', loop_type: 'balancing' },
      { id: 'rework:з:А', kind: 'rework', object_type: 'з', from: 'А', to: 'А', activities: ['А'], strength: 0.1, description: 'd3' },
    ];
    const r = requireIn80(full, [], [full[1]!]);
    expect(r.loops.map((l) => l.id)).toEqual(['кандидат:x→y', 'rework:з:А']);
    expect(r.unstable.map((u) => u.id)).toEqual(['link:x->y']);
    expect(r.unstable[0]).toMatchObject({ stability: UNSTABLE, hits: null, of: null });
    expect(r.unstable[0]!.description).toBe(`d1; ${NOT_IN_80}`);
    expect(requireIn80(full, [], [full[0]!, full[1]!]).loops).toHaveLength(3);
  });

  it('4.2: «повторилась» — тем же знаком связи и типом петли; обратный знак / другой тип — не повтор', () => {
    const link: LoopOut = { id: 'link:x->y', kind: 'link', object_type: 'з', from: 'x', to: 'y', activities: [], strength: 0.4, description: 'd', sign: 1 };
    const loop: LoopOut = { id: 'кандидат:x→y', kind: 'feedback', object_type: 'з', from: 'x', to: 'y', activities: [], strength: null, description: 'd', loop_type: 'balancing' };
    const r = requireIn80([link, loop], [], [{ ...link, sign: -1 }, { ...loop, loop_type: 'reinforcing' }]);
    expect(r.loops).toEqual([]);
    expect(r.unstable.map((u) => u.id)).toEqual(['link:x->y', 'кандидат:x→y']);
    expect(requireIn80([link, loop], [], [{ ...link, sign: 0.3 }, loop]).loops).toHaveLength(2); // the sign, not the magnitude
  });

  it('5.1: петля с перевёрнутыми ОБОИМИ звеньями (тип тот же) — не повтор', () => {
    const loop: LoopOut = { id: 'кандидат:x→y', kind: 'feedback', object_type: 'з', from: 'x', to: 'y', activities: [], strength: null, description: 'd', loop_type: 'reinforcing', link_signs: [1, 1] };
    expect(requireIn80([loop], [], [{ ...loop, link_signs: [-1, -1] }]).loops).toEqual([]);
    expect(requireIn80([loop], [], [{ ...loop, link_signs: [0.4, 0.2] }]).loops).toHaveLength(1);
    const xy = L('x', 'y'); const yx = L('y', 'x');
    const out = stableLoopOut({ links: [xy, yx], candidates: [C([xy, yx])] }, ten(() => [xy, yx]), 'з');
    expect(out.find((o) => o.kind === 'feedback')!.link_signs).toEqual([1, 1]);
    expect(unstableLoopOut({ links: [xy, yx], candidates: [C([xy, yx])] }, ten(() => []), 'з').find((o) => o.kind === 'feedback')!.link_signs).toEqual([1, 1]);
  });

  it('4.2: у находок и нестабильных в выходе есть знак связи и тип петли', () => {
    const xy = L('x', 'y'); const yx = L('y', 'x');
    const loop = C([xy, yx]);
    const st = stableLoopOut({ links: [xy, yx], candidates: [loop] }, ten(() => [xy, yx]), 'з');
    expect(st.find((o) => o.kind === 'link')!.sign).toBe(1);
    expect(st.find((o) => o.kind === 'feedback')!.loop_type).toBe('balancing');
    const un = unstableLoopOut({ links: [xy, yx], candidates: [loop] }, ten(() => []), 'з');
    expect(un.find((o) => o.kind === 'link')!.sign).toBe(1);
    expect(un.find((o) => o.kind === 'feedback')!.loop_type).toBe('balancing');
  });

  it('4.1: подвыборки отбора — seed 11…20, не пересекаются с прогонами 7_stability (1…6)', () => {
    expect(STABILITY_SEED0).toBe(11);
    expect(Array.from({ length: STABILITY_SUBSAMPLES }, (_, i) => STABILITY_SEED0 + i).filter((s) => s <= 6)).toEqual([]);
    const strip = (x: string) => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(strip(readFileSync(new URL('./ocel-analysis.ts', import.meta.url), 'utf8'))).toMatch(/subsampleSeries\(m, main, opts, STABILITY_SEED0 \+ i\)/);
  });

  it('место применения: loopScan отдаёт нестабильные тем же наборам подвыборок; выход — 8_loops_unstable', () => {
    const strip = (x: string) => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const an = strip(readFileSync(new URL('./ocel-analysis.ts', import.meta.url), 'utf8'));
    expect(an).toMatch(/return \{ loops: \[\.\.\.out, \.\.\.stableLoopOut\(lc, sets, main\)\], unstable: unstableLoopOut\(lc, sets, main\) \};/);
    const ex = strip(readFileSync(new URL('./ocel-exam.ts', import.meta.url), 'utf8'));
    expect(ex).toMatch(/'8_loops_unstable': loopsPart\?\.final\.unstable \?\? null,/);
    expect(ex).toMatch(/return \{ final: requireIn80\(lscan\.loops, lscan\.unstable, run80\.loops\), run80 \};/);
    expect(ex).toMatch(/'8_loops': loopsPart\?\.final\.loops \?\? null,/);
    expect(ex).toMatch(/runs: \[\.\.\.SEEDS\.map\(\(s\) => runOf\(m, ix, aSvc, nonCase, s, 1, loopsPart\.final\.loops\)\.run\), loopsPart\.run80\.run\]/);
  });
});

/**
 * "A rule is not followed" — only against an external norm from the "Rules" layer
 * (regulations, contract, interview) that matches the finding by subject and by place. Otherwise — "this is how the process works".
 */
describe('системные находки: внешняя норма', () => {
  const rule = (o: Partial<CoreRule> = {}): CoreRule => ({
    id: 'r1', text: 'сначала «А», потом «Б»', formal: true, hardness: 'internal',
    sources: [{ kind: 'document', note: 'регламент п. 3' }], where: [{ kind: 'case-kind', id: 'заказ' }],
    precedence: 1, subject: 'порядок шагов', requirement: { kind: 'text', text: 'А до Б' },
    category: 'order', written: true, enforced: 'unknown', ...o,
  });
  const SKIP = 'пропущен «А», процесс пошёл дальше';
  const REP = 'повтор «Б»';
  const log = () => indexLog(mk('заказ', variants([[20, ['А', 'Б']], [20, ['Б']]])));
  const repLog = () => {
    const lives: Record<string, Array<[string, number]>> = {};
    for (let i = 0; i < 25; i++) lives[`o${i}`] = i < 15 ? [['А', i], ['Б', i + 0.5], ['Б', i + 0.7]] : [['А', i], ['Б', i + 0.5]];
    return indexLog(mk('заказ', lives));
  };
  const kindOf = (norms: CoreRule[], label = SKIP, ix = log()) => anomalyScan(ix, undefined, [], undefined, [], norms).system.find((a) => a.label === label)!;

  it('записанное правило регламента по порядку для вида случая → «правило не соблюдается» со ссылкой', () => {
    const s = kindOf([rule()]);
    expect(s.kind).toBe('правило не соблюдается');
    expect(s.norm).toEqual({ rule: 'r1', source: 'регламент п. 3' });
    expect(s.note).toContain('не соблюдается правило «сначала «А», потом «Б»» (регламент п. 3)');
    expect(s.note).toContain('у 20 из 40 объектов «заказ» (50 %)');
  });

  it('категория routing тоже сверяется с пропуском; интервью — внешний источник', () => {
    expect(kindOf([rule({ category: 'routing', sources: [{ kind: 'interview' }] })]).kind).toBe('правило не соблюдается');
    expect(kindOf([rule({ category: 'routing', sources: [{ kind: 'interview' }] })]).norm).toEqual({ rule: 'r1', source: 'interview' });
  });

  it('не по предмету: категория правила не того детектора → «так устроен процесс»', () => {
    for (const category of ['deadline', 'limit', 'sod', 'tariff'] as const) expect(kindOf([rule({ category })]).kind).toBe('так устроен процесс');
  });

  it('повтор сверяется только с limit (контроль: order не подходит)', () => {
    expect(kindOf([rule()], REP, repLog()).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ category: 'limit' })], REP, repLog()).kind).toBe('правило не соблюдается');
  });

  it('не записано или без внешнего источника → «так устроен процесс»', () => {
    expect(kindOf([rule({ written: false })]).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ sources: [] })]).kind).toBe('так устроен процесс');
    for (const kind of ['log', 'analytics', 'observation', 'system'] as const) expect(kindOf([rule({ sources: [{ kind }] })]).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ sources: [{ kind: 'log' }, { kind: 'document', note: 'договор' }] })]).kind).toBe('правило не соблюдается');
  });

  it('неподтверждённая трактовка импорта не засчитывается; подтверждённая — да', () => {
    expect(kindOf([rule({ interpretation: 'вид случая из текста' })]).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ interpretation: 'вид случая из текста', interpretationConfirmed: false })]).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ interpretation: 'вид случая из текста', interpretationConfirmed: true })]).kind).toBe('правило не соблюдается');
  });

  it('по месту: чужой вид случая, чужой шаг, ребро — мимо; шаг из находки — попадает; вся система — лишь кандидат', () => {
    expect(kindOf([rule({ where: [{ kind: 'case-kind', id: 'счёт' }] })]).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ where: [{ kind: 'node', id: 'В' }] })]).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ where: [{ kind: 'node', id: 'А»' }] })]).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ where: [{ kind: 'edge', id: 'А' }] })]).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ where: [{ kind: 'object', id: 'заказ' }] })]).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ where: [] })]).kind).toBe('так устроен процесс');
    expect(kindOf([rule({ where: [{ kind: 'node', id: 'А' }] })]).kind).toBe('правило не соблюдается');
    // a rule for the whole system does not flag by itself — a "check manually" candidate
    const sys = kindOf([rule({ where: [{ kind: 'system', id: '@system' }] })]);
    expect(sys.kind).toBe('так устроен процесс');
    expect(sys.norm).toBeUndefined();
    expect(sys.norm_candidates).toEqual([{ rule: 'r1', source: 'регламент п. 3', reason: 'вся система' }]);
    expect(sys.note).toContain('правила той же категории для ручной сверки: «сначала «А», потом «Б»» (вся система)');
    // a candidate only of its own category; with a match by place there are no candidates
    expect(kindOf([rule({ category: 'sod', where: [{ kind: 'system', id: '@system' }] })]).norm_candidates).toBeUndefined();
    const both = kindOf([rule({ id: 's', where: [{ kind: 'system', id: '@system' }] }), rule()]);
    expect(both.kind).toBe('правило не соблюдается');
    expect(both.norm_candidates).toBeUndefined();
    expect(kindOf([]).norm_candidates).toBeUndefined();
    expect(kindOf([rule({ where: [{ kind: 'node', id: 'В' }, { kind: 'case-kind', id: 'заказ' }] })]).kind).toBe('правило не соблюдается');
  });

  it('таблица «детектор → категории правил» = таблице обоснования §6', () => {
    expect(DETECTOR_CATEGORIES).toEqual({
      order: ['order'], skip: ['order', 'routing'], 'after-close': ['order'], wait: ['deadline'], multiplicity: ['limit'],
      'no-link': ['limit'], sod: ['sod'], repeat: ['limit'], tentacle: ['routing'], unfinished: ['routing'],
    });
  });

  it('первое подходящее правило; неподходящие впереди не мешают', () => {
    const s = kindOf([rule({ id: 'x', written: false }), rule({ id: 'y', category: 'sod' }), rule({ id: 'z' })]);
    expect(s.norm!.rule).toBe('z');
  });

  it('норма не меняет состав: те же аномалии и те же системные находки, меняется только пометка', () => {
    const ix = log();
    const a = anomalyScan(ix);
    const b = anomalyScan(ix, undefined, [], undefined, [], [rule()]);
    expect(b.anomalies).toEqual(a.anomalies);
    expect(b.system.map((x) => [x.label, x.object_ids])).toEqual(a.system.map((x) => [x.label, x.object_ids]));
  });

  it('экзамен: правил на входе нет — все системные находки «так устроен процесс»', () => {
    const src = readFileSync(new URL('./ocel-exam.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/anomalyScan\([^)]*,[^)]*,[^)]*,[^)]*,[^)]*,/); // the sixth argument (norms) is not passed
  });
});

describe('внешняя норма — по ревью: рекомендация, умершая причина, перебитое правило, шаги явным полем', () => {
  const rule = (o: Partial<CoreRule> = {}): CoreRule => ({
    id: 'r1', text: 'сначала «А», потом «Б»', formal: true, hardness: 'internal',
    sources: [{ kind: 'document', note: 'регламент п. 3' }], where: [{ kind: 'case-kind', id: 'заказ' }],
    precedence: 1, subject: 'порядок шагов', requirement: { kind: 'text', text: 'А до Б' },
    category: 'order', written: true, enforced: 'unknown', ...o,
  });
  const scan = (norms: CoreRule[], steps = ['А', 'Б']) => anomalyScan(indexLog(mk('заказ', variants([[20, steps], [20, [steps[1]!]]]))), undefined, [], undefined, [], norms).system[0]!;

  it('рекомендация и правило с умершей причиной — не норма; закон и внутреннее, живая или непроверенная причина — норма', () => {
    expect(scan([rule({ hardness: 'advice' })]).kind).toBe('так устроен процесс');
    expect(scan([rule({ reasonAlive: false })]).kind).toBe('так устроен процесс');
    expect(scan([rule({ hardness: 'law' })]).kind).toBe('правило не соблюдается');
    expect(scan([rule({ reasonAlive: true })]).kind).toBe('правило не соблюдается');
    expect(scan([rule({ reasonAlive: undefined })]).kind).toBe('правило не соблюдается');
  });

  it('перебитое старшим на той же цели и предмете — не норма; старший на ДРУГОЙ цели — не мешает', () => {
    const senior = (where: CoreRule['where']) => rule({ id: 'r9', precedence: 5, category: 'tariff', where, requirement: { kind: 'text', text: 'иначе' } });
    expect(scan([rule(), senior([{ kind: 'case-kind', id: 'заказ' }])]).kind).toBe('так устроен процесс');
    expect(scan([rule(), senior([{ kind: 'case-kind', id: 'счёт' }])]).kind).toBe('правило не соблюдается');
    // on a step: overridden on the first step — not credited for the step
    const onStep = rule({ where: [{ kind: 'node', id: 'А' }] });
    expect(scan([onStep, senior([{ kind: 'node', id: 'А' }])]).kind).toBe('так устроен процесс');
    expect(scan([onStep]).kind).toBe('правило не соблюдается');
  });

  it('шаг с «кавычками» в имени — сверяется по явному полю шагов (разбор подписи резал)', () => {
    const name = 'Согласовать «срочно»';
    const s = scan([rule({ where: [{ kind: 'node', id: name }] })], [name, 'Б']);
    expect(s.label).toBe(`пропущен «${name}», процесс пошёл дальше`);
    expect(s.kind).toBe('правило не соблюдается');
    expect(stepsOf(s)).toEqual([name]); // only the skipped one; the subsequent ones are adjacent
    expect(scan([rule({ where: [{ kind: 'node', id: 'Согласовать «срочно' }] })], [name, 'Б']).kind).toBe('так устроен процесс');
  });
});

describe('внешняя норма — второе ревью: места находки, старшее, перебивают только годные, кандидат', () => {
  const rule = (o: Partial<CoreRule> = {}): CoreRule => ({
    id: 'L', text: 'сначала «А», потом «Б»', formal: true, hardness: 'internal',
    sources: [{ kind: 'document', note: 'регламент п. 3' }], where: [{ kind: 'case-kind', id: 'заказ' }],
    precedence: 1, subject: 'порядок шагов', requirement: { kind: 'text', text: 'А до Б' },
    category: 'order', written: true, enforced: 'unknown', ...o,
  });
  // a skip of the first step: the finding's places are the order case kind, the first step (skipped) and the second (subsequent)
  const sys = (norms: CoreRule[]) => anomalyScan(indexLog(mk('заказ', variants([[20, ['А', 'Б']], [20, ['Б']]]))), undefined, [], undefined, [], norms).system[0]!;
  const senior = (o: Partial<CoreRule>) => rule({ id: 'H', precedence: 5, requirement: { kind: 'text', text: 'иначе' }, ...o });

  it('перебито старшим на ШАГЕ находки — не норма и через вторую цель «вид случая» (сценарий ревью)', () => {
    const L = rule({ where: [{ kind: 'case-kind', id: 'заказ' }, { kind: 'node', id: 'А' }] });
    // the senior rule is of the same category: the norm is the senior one, not the overridden L
    expect(sys([L, senior({ where: [{ kind: 'node', id: 'А' }] })]).norm?.rule).toBe('H');
    // the senior rule is of another category (not a norm for a skip): L is still not credited
    const lost = sys([L, senior({ category: 'tariff', where: [{ kind: 'node', id: 'А' }] })]);
    expect(lost.kind).toBe('так устроен процесс');
    // the trail is not lost — the overridden rule is among the candidates with a reason
    expect(lost.norm_candidates).toEqual([{ rule: 'L', source: 'регламент п. 3', reason: 'перебито «сначала «А», потом «Б»»' }]);
    // the subsequent second step is NOT a place of the finding: an override there does not block the norm by case kind
    const Lb = rule({ where: [{ kind: 'case-kind', id: 'заказ' }, { kind: 'node', id: 'Б' }] });
    expect(sys([Lb, senior({ category: 'tariff', where: [{ kind: 'node', id: 'Б' }] })]).norm?.rule).toBe('L');
    // overridden on a step OUTSIDE the finding — does not interfere
    const Lv = rule({ where: [{ kind: 'case-kind', id: 'заказ' }, { kind: 'node', id: 'В' }] });
    expect(sys([Lv, senior({ category: 'tariff', where: [{ kind: 'node', id: 'В' }] })]).norm?.rule).toBe('L');
  });

  it('среди подходящих — старшее, не первое по списку; при равном — по id', () => {
    const a = rule({ id: 'a1', subject: 'п1', precedence: 1 });
    const b = rule({ id: 'b3', subject: 'п2', precedence: 3 });
    expect(sys([a, b]).norm?.rule).toBe('b3');
    expect(sys([b, a]).norm?.rule).toBe('b3');
    expect(sys([rule({ id: 'z', subject: 'п1' }), rule({ id: 'm', subject: 'п2' })]).norm?.rule).toBe('m');
  });

  it('перебивают только годные: старшая рекомендация, незаписанное, догадка-трактовка — норму не гасят', () => {
    for (const o of [{ hardness: 'advice' as const }, { written: false }, { interpretation: 'из текста' }, { reasonAlive: false }, { sources: [{ kind: 'log' as const }] }]) {
      expect(sys([rule(), senior({ category: 'tariff', ...o })]).norm?.rule, JSON.stringify(o)).toBe('L');
    }
    expect(sys([rule(), senior({ category: 'tariff' })]).kind).toBe('так устроен процесс');
  });

  it('кандидат «на всю систему» — не перебитый на местах находки; при норме кандидатов нет (normMatch напрямую)', () => {
    const S = rule({ id: 'S', where: [{ kind: 'system', id: '@system' }] });
    expect(sys([S]).norm_candidates).toEqual([{ rule: 'S', source: 'регламент п. 3', reason: 'вся система' }]);
    // a system rule overridden at the finding's place is not lost either: an "overridden" candidate
    expect(sys([S, senior({ category: 'tariff', where: [{ kind: 'case-kind', id: 'заказ' }] })]).norm_candidates).toEqual([{ rule: 'S', source: 'регламент п. 3', reason: 'перебито «сначала «А», потом «Б»»' }]);
    const f = sys([]);
    expect(normMatch(f, 'skip', [S, rule()])).toEqual({ norm: rule(), candidates: [] });
    expect(normMatch(f, 'skip', [S]).candidates.map((c) => c.rule.id)).toEqual(['S']);
    // the system copy of a finding inherits the detector and the steps
    expect(detectorOf(f)).toBe('skip');
    expect(stepsOf(f)).toEqual(['А']);
  });
});

describe('внешняя норма — финальное ревью (§9): последующий шаг пропуска — лишь кандидат', () => {
  const rule = (o: Partial<CoreRule> = {}): CoreRule => ({
    id: 'R', text: 'закрывает только бухгалтер', formal: true, hardness: 'internal',
    sources: [{ kind: 'document', note: 'регламент п. 9' }], where: [{ kind: 'node', id: 'Б' }],
    precedence: 1, subject: 'кто закрывает', requirement: { kind: 'text', text: 'бухгалтер' },
    category: 'routing', written: true, enforced: 'unknown', ...o,
  });
  const sys = (norms: CoreRule[]) => anomalyScan(indexLog(mk('заказ', variants([[20, ['А', 'Б']], [20, ['Б']]]))), undefined, [], undefined, [], norms).system[0]!;

  it('правило на последующем шаге «Б» не делает пропуск «А» нарушением — кандидат с причиной', () => {
    const s = sys([rule()]);
    expect(s.label).toBe('пропущен «А», процесс пошёл дальше');
    expect(s.kind).toBe('так устроен процесс');
    expect(s.norm_candidates).toEqual([{ rule: 'R', source: 'регламент п. 9', reason: 'последующий шаг «Б»' }]);
    // the same rule on the skipped step itself — a norm
    expect(sys([rule({ where: [{ kind: 'node', id: 'А' }] })]).norm?.rule).toBe('R');
    // overridden on the subsequent step — not a "subsequent step" candidate
    const H = rule({ id: 'H', precedence: 5, category: 'tariff', requirement: { kind: 'text', text: 'иначе' } });
    expect(sys([rule(), H]).norm_candidates).toBeUndefined();
    // a rule on a foreign step is neither a norm nor a candidate
    expect(sys([rule({ where: [{ kind: 'node', id: 'В' }] })]).norm_candidates).toBeUndefined();
    // the system copy of a finding carries the adjacent steps: reconciliation against it sees the subsequent step
    expect(normMatch(sys([]), 'skip', [rule()]).candidates.map((c) => c.reason)).toEqual(['последующий шаг «Б»']);
  });
});

describe('нормы — владелец 01.10: кандидаты по старшинству; «последующий шаг» — все совпавшие шаги', () => {
  const rule = (o: Partial<CoreRule> = {}): CoreRule => ({
    id: 'R', text: 'закрывает только бухгалтер', formal: true, hardness: 'internal',
    sources: [{ kind: 'document', note: 'регламент п. 9' }], where: [{ kind: 'node', id: 'Б' }],
    precedence: 1, subject: 'кто закрывает', requirement: { kind: 'text', text: 'бухгалтер' },
    category: 'routing', written: true, enforced: 'unknown', ...o,
  });
  // a skip of the first step, the subsequent steps are the second and third
  const sys = (norms: CoreRule[]) => anomalyScan(indexLog(mk('заказ', variants([[20, ['А', 'Б', 'В']], [20, ['Б', 'В']]]))), undefined, [], undefined, [], norms).system[0]!;

  it('кандидаты — старшее первым, при равном — по id; порядок списка правил не важен', () => {
    const lo = rule({ id: 'a-lo', precedence: 1, subject: 'п1' });
    const hi = rule({ id: 'z-hi', precedence: 7, subject: 'п2' });
    const eq = rule({ id: 'b-eq', precedence: 1, subject: 'п3' });
    for (const order of [[lo, hi, eq], [eq, lo, hi], [hi, eq, lo]]) {
      expect(sys(order).norm_candidates!.map((c) => c.rule), JSON.stringify(order.map((r) => r.id))).toEqual(['z-hi', 'a-lo', 'b-eq']);
    }
  });

  it('правило на нескольких последующих шагах — в причине все, не только первый совпавший', () => {
    expect(sys([rule({ where: [{ kind: 'node', id: 'В' }, { kind: 'node', id: 'Б' }] })]).norm_candidates)
      .toEqual([{ rule: 'R', source: 'регламент п. 9', reason: 'последующий шаг «Б», «В»' }]);
    // overridden on one of the steps — that step is not named, the rule stays a candidate by the other
    const H = rule({ id: 'H', precedence: 5, category: 'tariff', where: [{ kind: 'node', id: 'Б' }], requirement: { kind: 'text', text: 'иначе' } });
    expect(sys([rule({ where: [{ kind: 'node', id: 'Б' }, { kind: 'node', id: 'В' }] }), H]).norm_candidates)
      .toEqual([{ rule: 'R', source: 'регламент п. 9', reason: 'последующий шаг «В»' }]);
  });
});
