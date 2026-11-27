/**
 * The main type, resource types and "not a case" are the analyst's decisions.
 * The tool proposes candidates with arguments; without a confirmation the dependent parts are not computed and say so loudly;
 * with a confirmation "not a case" comes ONLY from the confirmed list, heuristics take no part.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Ocel, OcelEvent, OcelImportReport } from './ocel.js';
import { examOutput, validateAnalyst, NEEDS, importWarnings, checkInputOnly } from './ocel-exam.js';
import { cutoffOf, beforeLog, indexLog, mainTypeCandidates, nonCaseCandidates, longLived, nonCaseTypes, resourceTypes, repetitiveTypes, loopMetricsOpts } from './ocel-analysis.js';

const T0 = Date.parse('2024-01-01T00:00:00Z');
const at = (h: number): string => new Date(T0 + h * 3600e3).toISOString();
const rep: OcelImportReport = { e2o: 0, o2o: 0, e2oDangling: 0, o2oDangling: 0, missingValues: {}, danglingExamples: [], coercedValues: {}, typeMismatchValues: {}, undeclaredAttributes: {}, typeExamples: [], timesWithoutZone: 0, dropped: {}, droppedExamples: [], implicitTypes: [], caseClashTypes: [] };
const META = { log: 'синтетика', commit: 'x', input: 'mem' };

/** orders "accept → check → ship", storekeepers k1/k2 on the last two steps; an invoice per order */
function fixture(n = 30): Ocel {
  const objects: Ocel['objects'] = [
    { id: 'k1', type: 'кладовщик', attributes: [], relationships: [] },
    { id: 'k2', type: 'кладовщик', attributes: [], relationships: [] },
  ];
  const events: OcelEvent[] = [];
  let e = 0;
  const ev = (type: string, h: number, ids: string[]): void => {
    events.push({ id: `e${String(++e).padStart(4, '0')}`, type, time: at(h), attributes: [{ name: 'resource', value: type === 'принять' ? 'robot' : 'Анна' }], relationships: ids.map((objectId) => ({ objectId, qualifier: '' })) });
  };
  for (let i = 1; i <= n; i++) {
    const k = i % 2 === 0 ? 'k2' : 'k1';
    objects.push({ id: `o${i}`, type: 'заказ', attributes: [], relationships: [{ objectId: `i${i}`, qualifier: '' }] });
    objects.push({ id: `i${i}`, type: 'счёт', attributes: [], relationships: [] });
    const s = (i - 1) * 5;
    ev('принять', s, [`o${i}`]);
    ev('проверить', s + 1 + (i % 3), [`o${i}`, k]);
    if (i % 4 === 0) ev('проверить', s + 3.5, [`o${i}`, k]);
    ev('отгрузить', s + 4, [`o${i}`, k, `i${i}`]);
  }
  return {
    objectTypes: [{ name: 'заказ', attributes: [] }, { name: 'счёт', attributes: [] }, { name: 'кладовщик', attributes: [] }],
    eventTypes: ['принять', 'проверить', 'отгрузить'].map((name) => ({ name, attributes: [{ name: 'resource', type: 'string' as const }] })),
    objects, events,
  };
}

/** + a "product" catalogue p0..p24: lives the whole log, multi-use (the heuristic would call it "not a case") */
function withCatalog(): Ocel {
  const m = fixture();
  m.objectTypes.push({ name: 'товар', attributes: [] });
  m.eventTypes.push({ name: 'X', attributes: [] }, { name: 'Y', attributes: [] });
  for (let p = 0; p < 25; p++) {
    m.objects.push({ id: `p${p}`, type: 'товар', attributes: [], relationships: [] });
    for (let r = 0; r < 12; r++) m.events.push({ id: `p${p}r${r}`, type: r % 2 === 0 ? 'X' : 'Y', time: at(r * 13 + p * 0.1 + (p === 3 && r === 4 ? 0.05 : 0)), attributes: [], relationships: [{ objectId: `p${p}`, qualifier: '' }] });
    if (p < 3) m.events.push({ id: `p${p}dup`, type: 'X', time: at(p * 0.1 + 0.02), attributes: [], relationships: [{ objectId: `p${p}`, qualifier: '' }] });
  }
  return m;
}

describe('контракт входа (после ФИНАЛА-3): выход пишется всегда; ошибка отключает свой уровень, предупреждение — ничего', () => {
  const m = withCatalog();
  // [name, decisions, regex of the reason, level]
  // level: 1 — no main type; 2 — no resources/"not a case"; 's' — no service accounts; 0 — only a warning
  const cases: Array<[string, unknown, RegExp, 0 | 1 | 2 | 's']> = [
    ['не объект', null, /нужен объект/, 1],
    ['нет главного типа', {}, /main_object_type — обязательная/, 1],
    ['пустой главный тип', { main_object_type: '' }, /main_object_type — обязательная/, 1],
    ['неизвестный главный тип', { main_object_type: 'закз' }, /главный тип «закз» — в логе нет/, 1],
    ['ресурсы — не список', { main_object_type: 'заказ', resource_types: 'кладовщик' }, /resource_types — нужен список/, 2],
    ['null вместо списка', { main_object_type: 'заказ', resource_types: null }, /resource_types — нужен список.*null/, 2],
    ['пустая строка в списке', { main_object_type: 'заказ', non_case_types: [''] }, /non_case_types — нужен список/, 2],
    ['неизвестный ключ', { main_object_type: 'заказ', resources: ['кладовщик'] }, /неизвестный ключ «resources»/, 2],
    ['главный тип в ресурсах', { main_object_type: 'заказ', resource_types: ['заказ'] }, /resource_types — «заказ» это главный тип/, 2],
    ['главный тип в «не случае»', { main_object_type: 'заказ', non_case_types: ['заказ'] }, /non_case_types — «заказ» это главный тип/, 2],
    ['и ресурс, и «не случай»', { main_object_type: 'заказ', resource_types: ['товар', 'кладовщик'], non_case_types: ['товар'] }, /«товар» — одновременно ресурс и «не случай»/, 2],
    ['повтор в списке', { main_object_type: 'заказ', resource_types: ['кладовщик', 'кладовщик'] }, /resource_types — есть повторы/, 0],
    ['опечатка в ресурсах', { main_object_type: 'заказ', resource_types: ['кладовщек'] }, /resource_types — в логе нет типа «кладовщек» \(зависящее от ресурсов/, 2],
    ['опечатка в «не случае»', { main_object_type: 'заказ', non_case_types: ['тавар'] }, /non_case_types — в логе нет типа «тавар»/, 2],
    ['служебные — повтор', { main_object_type: 'заказ', service_accounts: ['robot', 'robot'] }, /service_accounts — есть повторы/, 0],
    ['служебной нет среди исполнителей', { main_object_type: 'заказ', service_accounts: ['rоbot'] }, /service_accounts — среди исполнителей лога .* нет «rоbot» \(разделы со служебными/, 's'],
    ['служебные не список', { main_object_type: 'заказ', service_accounts: 'robot' }, /service_accounts — нужен список/, 's'],
  ];
  for (const [name, a, re, lvl] of cases) {
    it(`${name}: строгая проверка бросает; выход собирается, ${lvl === 0 ? 'только предупреждение' : `отказ «${lvl}» — null с причиной`}`, () => {
      expect(() => validateAnalyst(m, a as never)).toThrow();
      const out = examOutput(m, rep, META, a as never);
      const ic = out.input_check;
      expect([...ic.errors, ...ic.warnings].some((x) => re.test(x))).toBe(true);
      expect(out['1_import']!.n_events).toBeGreaterThan(0); // level 0 is always computed
      expect(out['6_replay']).not.toBeNull();
      if (lvl === 0) {
        expect(ic.analyst_status).toBe('ok');
        expect(ic.errors).toEqual([]);
        expect(out['5_anomalies']).not.toBeNull();
        expect(out['2_map'].main_object_type).toBe('заказ');
      } else if (lvl === 's') {
        // service accounts are not confirmed: only the sections that take them into account refuse
        expect(ic.analyst_status).toBe('partial');
        expect(out['5_anomalies']).toBeNull();
        expect(out['8_loops']).toBeNull();
        expect(out['8_people']!.service_accounts).toBeNull();
        expect(out['3_params'].arrival).not.toBeNull();
        expect(out['3_params'].activities).not.toBeNull();
        expect(out['4_bottlenecks']).not.toBeNull();
        expect(out['7_stability']!.runs.every((r) => r.conclusions.loops === null)).toBe(true);
        expect(out.run.analyst!.service_accounts).toBeNull();
        expect(ic.refused.filter((r) => r.section === '5_anomalies').every((r) => /служебные учётки не подтверждены/.test(r.reason))).toBe(true);
      } else {
        expect(ic.analyst_status).toBe('partial');
        expect(out['5_anomalies']).toBeNull();
        expect(out['3_params'].arrival).toBeNull();
        expect(ic.refused.map((r) => r.section)).toContain('5_anomalies');
        if (lvl === 1) {
          expect(out['2_map'].main_object_type).toBeNull();
          expect(out['4_bottlenecks']).toBeNull();
          expect(out['7_stability']).toBeNull();
        } else {
          expect(out['2_map'].main_object_type).toBe('заказ');
          expect(out['4_bottlenecks']).not.toBeNull(); // level 1 is computed
          expect(out['7_stability']!.runs.every((r) => r.conclusions.loops === null)).toBe(true); // loops — level 2
          expect(out['7_stability']!.runs).toHaveLength(6);
          // the section's reason is its own (sets), not a concatenation of all
          expect(ic.refused.find((r) => r.section === '5_anomalies')!.reason).toMatch(/ресурсы и «не случай» не подтверждены/);
        }
      }
    });
  }

  it('корректные решения проходят как есть', () => {
    expect(validateAnalyst(m, { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'], service_accounts: ['robot'] }))
      .toEqual({ main: 'заказ', resources: ['кладовщик'], nonCase: ['товар'], service: ['robot'] });
    expect(validateAnalyst(m, { main_object_type: 'заказ' })).toEqual({ main: 'заказ', resources: [], nonCase: [], service: [] });
    const ok = examOutput(m, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'] });
    expect(ok.input_check).toEqual({ analyst_status: 'ok', errors: [], warnings: [], refused: [] });
  });

  it('служебные не список — люди считаются, а service_accounts — null с причиной', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], service_accounts: 'robot' } as never);
    expect(out['8_people']!.service_accounts).toBeNull();
    expect(out['8_people']!.resources).toEqual(['robot', 'Анна']);
    expect(out.input_check.refused.map((r) => r.section)).toContain('8_people.service_accounts');
  });

  it('внешняя ошибка входа (файл решений не прочитан) — как «решений нет», но с причиной', () => {
    const out = examOutput(m, rep, META, undefined, ['analyst.json не прочитан: битый JSON']);
    expect(out.input_check.analyst_status).toBe('partial');
    expect(out.input_check.errors).toEqual(['analyst.json не прочитан: битый JSON']);
    expect(out['4_bottlenecks']).toBeNull();
  });
});

describe('защитная обёртка раздела', () => {
  it('внутренняя ошибка обнуляет только свой раздел и записывается в причины', async () => {
    const { safeSection } = await import('./ocel-exam.js');
    const refused: Array<{ section: string; reason: string }> = [];
    expect(safeSection('X', refused, () => { throw new Error('бум'); })).toBeNull();
    expect(safeSection('Y', refused, () => 5)).toBe(5);
    expect(refused).toEqual([{ section: 'X', reason: 'внутренняя ошибка раздела: бум' }]);
  });
});

describe('В4: без решений — зависимое не считается и громко говорит об этом', () => {
  const out = examOutput(withCatalog(), rep, META);

  it('главного типа нет; разделы 3 (поступления, шаги, мощности), 4, 5, 7 и петли — null', () => {
    expect(out['2_map'].main_object_type).toBeNull();
    expect(out['3_params'].arrival).toBeNull();
    expect(out['3_params'].activities).toBeNull();
    expect(out['3_params'].capacities).toBeNull();
    expect(out['4_bottlenecks']).toBeNull();
    expect(out['5_anomalies']).toBeNull();
    expect(Object.keys(out['6_replay']!.per_type).sort()).toEqual(['заказ', 'кладовщик', 'счёт', 'товар']); // does not depend on the decisions
    expect(out['7_stability']).toBeNull();
    expect(out['8_loops']).toBeNull();
    expect(out.run.analyst).toBeNull();
  });

  it('громко: requires_confirmation — на верхнем уровне и в разделе 3, с перечнем и причиной', () => {
    const loud = out as unknown as { requires_confirmation: typeof NEEDS; '3_params': typeof NEEDS };
    expect(loud.requires_confirmation).toEqual(NEEDS);
    expect(loud['3_params'].requires_confirmation).toEqual(['main_object_type', 'resource_types', 'non_case_types']);
    expect(loud['3_params'].reason).toMatch(/до подтверждения не считается/);
  });

  it('независимое — считается: импорт, карта по всем типам, календарь, люди по атрибуту resource', () => {
    expect(out['1_import']!.n_events).toBeGreaterThan(0);
    expect(Object.keys(out['2_map'].activities_per_object_type!).sort()).toEqual(['заказ', 'кладовщик', 'счёт', 'товар']);
    expect(out['3_params'].calendar).toBeTruthy();
    expect(out['8_people']!.resources).toEqual(['robot', 'Анна']);
    expect(out['8_people']!.service_accounts).toEqual([]);
  });

  it('кандидаты — с доводами числами: главный тип, ресурсы, «не случай»', () => {
    const c = out['2_map'].main_object_type_candidates;
    expect(c[0]).toEqual({ type: 'заказ', reasons: ['3 разных шагов', `${30 * 3 + 7} событий`, '30 объектов с событиями'] });
    expect(out['8_people']!.resource_type_candidates).toEqual(['кладовщик']);
    expect(out['8_people']!.non_case_type_candidates).toEqual(['кладовщик', 'товар']); // storekeepers also live the whole log and are multi-use
  });
});

describe('В1: с решениями — «не случай» только из подтверждённого списка', () => {
  const m = withCatalog();
  const ix = indexLog(m);
  const types = (o: ReturnType<typeof examOutput>) => new Set(o['3_params'].activities!.map((a) => a.object_type));

  it('контроль: эвристика сама назвала бы «товар» «не случаем»', () => {
    expect(nonCaseTypes(ix, 'заказ').has('товар')).toBe(true);
    expect(nonCaseCandidates(ix, 'заказ')).toEqual(['кладовщик', 'товар']);
    expect(nonCaseCandidates(ix, 'товар')).toEqual(['кладовщик']); // the main type is not a candidate
  });

  it('товар НЕ подтверждён — он случай: ожидания, аномалии и петли у него считаются', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'] });
    expect(types(out).has('товар')).toBe(true);
    expect(out['5_anomalies']!.some((a) => a.object_type === 'товар')).toBe(true);
    expect(out['8_loops']!.some((l) => l.object_type === 'товар')).toBe(true);
    expect(types(out).has('кладовщик')).toBe(false); // a confirmed resource is not a case
  });

  it('товар подтверждён «не случаем» — ни ожиданий, ни аномалий, ни петель', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'] });
    expect(types(out).has('товар')).toBe(false);
    expect(out['5_anomalies']!.some((a) => a.object_type === 'товар')).toBe(false);
    expect(out['8_loops']!.some((l) => l.object_type === 'товар')).toBe(false);
    expect(out['7_stability']!.runs.every((r) => r.conclusions.loops!.every((id) => !id.includes(':товар:')))).toBe(true);
  });

  it('ресурс не подтверждён — он случай: мощностей нет, у кладовщика ожидания считаются', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'заказ', non_case_types: ['товар'] });
    expect(out['3_params'].capacities).toEqual([]);
    expect(types(out).has('кладовщик')).toBe(true);
    expect(out['8_people']!.resource_type_candidates).toEqual(['кладовщик']); // the hint stays
  });

  it('решения видны в выходе (run.analyst); requires_confirmation нет', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'], service_accounts: ['robot'] });
    expect(out.run.analyst).toEqual({ main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'], service_accounts: ['robot'] });
    expect('requires_confirmation' in out).toBe(false);
    expect(out['2_map'].main_object_type).toBe('заказ');
    expect(out['8_people']!.service_accounts).toEqual(['robot']);
    expect(out['3_params'].capacities).toEqual([{ resource: 'кладовщик', count: 2 }]);
  });

  it('главный тип — тот, что подтвердил аналитик, даже если подсказка другая', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'счёт' });
    expect(out['2_map'].main_object_type).toBe('счёт');
    expect(out['2_map'].main_object_type_candidates[0]!.type).toBe('заказ');
    expect(out['4_bottlenecks']!.every((b) => b.object_type === 'счёт')).toBe(true);
  });

  it('входящий поток: подтверждённый «не случай» не поступает, неподтверждённый — может', () => {
    // a "request" opens before the order and is linked to it by the first event; short, not long-lived
    const f = fixture();
    f.objectTypes.push({ name: 'заявка', attributes: [] });
    f.eventTypes.push({ name: 'подать', attributes: [] });
    for (let i = 1; i <= 30; i++) {
      f.objects.push({ id: `z${i}`, type: 'заявка', attributes: [], relationships: [] });
      f.events.push({ id: `z${i}a`, type: 'подать', time: at((i - 1) * 5 - 0.5), attributes: [], relationships: [{ objectId: `z${i}`, qualifier: '' }] });
      f.events.find((e) => e.type === 'принять' && e.relationships[0]!.objectId === `o${i}`)!.relationships.push({ objectId: `z${i}`, qualifier: '' });
    }
    expect(longLived(indexLog(f))).not.toContain('заявка');
    const open = examOutput(f, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'] });
    expect(open['3_params'].arrival!.object_type).toBe('заявка');
    const closed = examOutput(f, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['заявка'] });
    expect(closed['3_params'].arrival!.object_type).toBe('заказ');
  });
});

describe('В4: кандидаты главного типа — порядок и доводы', () => {
  it('больше разных шагов → выше; при равенстве — больше событий; top ограничивает', () => {
    const m = fixture();
    const ix = indexLog(m);
    expect(mainTypeCandidates(ix).map((c) => c.type)).toEqual(['заказ', 'кладовщик', 'счёт']);
    expect(mainTypeCandidates(ix, 1)).toHaveLength(1);
    const k = mainTypeCandidates(ix).find((c) => c.type === 'кладовщик')!;
    expect(k.reasons).toEqual(['2 разных шагов', `${30 * 2 + 7} событий`, '2 объектов с событиями']);
  });

  it('равенство по шагам — решают события', () => {
    const m = fixture();
    m.objectTypes.push({ name: 'посылка', attributes: [] });
    for (let i = 0; i < 40; i++) {
      m.objects.push({ id: `pk${i}`, type: 'посылка', attributes: [], relationships: [] });
      for (const t of ['принять', 'проверить', 'отгрузить']) m.events.push({ id: `pk${i}${t}`, type: t, time: at(i), attributes: [], relationships: [{ objectId: `pk${i}`, qualifier: '' }] });
    }
    expect(mainTypeCandidates(indexLog(m)).map((c) => c.type).slice(0, 2)).toEqual(['посылка', 'заказ']);
  });
});

describe('В4: CLI exam-run — решения из --analyst, без него громкое предупреждение', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const tsx = join(root, 'node_modules/.pnpm/tsx@4.23.1/node_modules/tsx/dist/cli.mjs');
  const run = (args: string[]) => spawnSync(process.execPath, [tsx, 'scripts/exam-run.ts', ...args], { cwd: root, encoding: 'utf8' });

  it('tsx на месте (иначе все отказы ниже — ложные)', () => {
    expect(existsSync(tsx)).toBe(true);
  });

  it('с --analyst (в любом месте строки) — решения применены; без — main null, requires_confirmation и предупреждение в stderr', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-cli-'));
    try {
      const log = join(dir, 'log.json');
      const a = join(dir, 'a.json');
      writeFileSync(log, JSON.stringify(withCatalog()));
      writeFileSync(a, JSON.stringify({ main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'] }));
      const r1 = run(['--analyst', a, 'синтетика', log, join(dir, 'out1.json')]);
      expect(r1.status).toBe(0);
      expect(r1.stderr).not.toContain('без --analyst');
      const o1 = JSON.parse(readFileSync(join(dir, 'out1.json'), 'utf8'));
      expect(o1.run.analyst.non_case_types).toEqual(['товар']);
      expect(o1.log).toBe('синтетика');
      expect(run(['синтетика', log, join(dir, 'out2.json'), '--analyst', a]).status).toBe(0);
      expect(JSON.parse(readFileSync(join(dir, 'out2.json'), 'utf8')).run.analyst.main_object_type).toBe('заказ');
      const r3 = run(['синтетика', log, join(dir, 'out3.json')]);
      expect(r3.status).toBe(0);
      expect(r3.stderr).toContain('⚠ без --analyst');
      const o3 = JSON.parse(readFileSync(join(dir, 'out3.json'), 'utf8'));
      expect(o3.log).toBe('синтетика');
      expect(o3['2_map'].main_object_type).toBeNull();
      expect(o3.requires_confirmation.requires_confirmation).toContain('main_object_type');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('контракт входа: файл выхода пишется ВСЕГДА — флаг без пути, нет файла решений, битый JSON, чужой флаг, «--analyst=…», повтор', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-cli-'));
    try {
      const log = join(dir, 'log.json');
      writeFileSync(log, JSON.stringify(withCatalog()));
      const good = join(dir, 'a.json');
      writeFileSync(good, JSON.stringify({ main_object_type: 'заказ', resource_types: ['кладовщик'] }));
      const bad = join(dir, 'bad.json');
      writeFileSync(bad, '{ не json');
      const outOf = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
      const cases: Array<[string, string[], (o: any) => void]> = [
        ['флаг без пути', ['--analyst'], (o) => { expect(o.input_check.errors.join(' ')).toMatch(/--analyst без пути/); expect(o['4_bottlenecks']).toBeNull(); }],
        ['нет файла решений', ['--analyst', join(dir, 'нет.json')], (o) => { expect(o.input_check.analyst_status).toBe('partial'); expect(o.input_check.errors.join(' ')).toMatch(/analyst\.json не прочитан/); }],
        ['битый JSON', ['--analyst', bad], (o) => { expect(o.input_check.errors.join(' ')).toMatch(/analyst\.json не прочитан/); expect(o['6_replay']).not.toBeNull(); }],
        ['чужой флаг', ['--seed', '--analyst', good], (o) => { expect(o.input_check.warnings.join(' ')).toMatch(/неизвестный флаг «--seed»/); expect(o['2_map'].main_object_type).toBe('заказ'); }],
        ['--analyst=…', [`--analyst=${good}`], (o) => { expect(o.run.analyst.main_object_type).toBe('заказ'); expect(o.input_check.analyst_status).toBe('ok'); }],
        ['повтор флага — взят последний', ['--analyst', bad, '--analyst', good], (o) => { expect(o.input_check.warnings.join(' ')).toMatch(/--analyst повторён/); expect(o.run.analyst.main_object_type).toBe('заказ'); }],
      ];
      cases.forEach(([name, extra, check], i) => {
        const r = run(['синтетика', log, join(dir, `o${i}.json`), ...extra]);
        expect(r.status, name).toBe(0);
        check(outOf(`o${i}.json`));
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);

  it('полный отказ — только нечитаемый лог (файл с fatal, код 1); нет пути выхода — код 2', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-cli-'));
    try {
      const r = run(['синтетика', join(dir, 'нет-лога.json'), join(dir, 'o.json')]);
      expect(r.status).toBe(1);
      const o = JSON.parse(readFileSync(join(dir, 'o.json'), 'utf8'));
      expect(o.input_check.fatal).toMatch(/лог не читается: файл не найден/);
      expect(o.input_check.fatal).not.toContain(dir); // without paths
      expect(run(['л', 'in.json']).status).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('ревью: «--seed 3» и лишний аргумент — файл пишется; пустой лог — файл пишется; каталог выхода создаётся', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-cli-'));
    try {
      const log = join(dir, 'log.json');
      writeFileSync(log, JSON.stringify(withCatalog()));
      const r1 = run(['синтетика', log, join(dir, 'o1.json'), '--seed', '3']);
      expect(r1.status).toBe(0);
      const o1 = JSON.parse(readFileSync(join(dir, 'o1.json'), 'utf8'));
      expect(o1.input_check.warnings.join(' ')).toMatch(/неизвестный флаг «--seed».*лишние позиционные аргументы пропущены: 1/);
      const empty = join(dir, 'empty.json');
      writeFileSync(empty, JSON.stringify({ objectTypes: [], eventTypes: [], objects: [], events: [] }));
      const r2 = run(['пусто', empty, join(dir, 'o2.json')]);
      expect(r2.status).toBe(0);
      const o2 = JSON.parse(readFileSync(join(dir, 'o2.json'), 'utf8'));
      expect(o2['1_import'].n_events).toBe(0);
      expect(o2['3_params'].fit_window.cutoff_utc).toBeNull();
      expect(o2.input_check.refused.map((x: { section: string }) => x.section)).toContain('3_params.fit_window');
      const deep = join(dir, 'нет', 'такого', 'o3.json');
      expect(run(['синтетика', log, deep]).status).toBe(0);
      expect(JSON.parse(readFileSync(deep, 'utf8')).log).toBe('синтетика');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);

  it('ревью: analyst.json с BOM и в UTF-16 (Блокнот, PowerShell 5.1) читается; битый — причина без содержимого', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-cli-'));
    try {
      const log = join(dir, 'log.json');
      writeFileSync(log, JSON.stringify(withCatalog()));
      const body = JSON.stringify({ main_object_type: 'заказ', resource_types: ['кладовщик'] });
      writeFileSync(join(dir, 'bom.json'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body, 'utf8')]));
      writeFileSync(join(dir, 'u16.json'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, 'utf16le')]));
      writeFileSync(join(dir, 'bad.json'), '{ "main_object_type": "секретный-текст"');
      for (const [f, o] of [['bom.json', 'ob.json'], ['u16.json', 'ou.json']]) {
        expect(run(['синтетика', log, join(dir, o!), '--analyst', join(dir, f!)]).status).toBe(0);
        const out = JSON.parse(readFileSync(join(dir, o!), 'utf8'));
        expect(out.input_check.analyst_status, f).toBe('ok');
        expect(out.run.analyst.main_object_type).toBe('заказ');
      }
      run(['синтетика', log, join(dir, 'obad.json'), '--analyst', join(dir, 'bad.json')]);
      const ob = JSON.parse(readFileSync(join(dir, 'obad.json'), 'utf8'));
      expect(ob.input_check.errors.join(' ')).toMatch(/analyst\.json не прочитан \(bad\.json\): не JSON/);
      expect(ob.input_check.errors.join(' ')).not.toContain('секретный-текст');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);
});

describe('CLI, повторное ревью: вход не затирается, значения не утекают', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const tsx = join(root, 'node_modules/.pnpm/tsx@4.23.1/node_modules/tsx/dist/cli.mjs');
  const run = (args: string[]) => spawnSync(process.execPath, [tsx, 'scripts/exam-run.ts', ...args], { cwd: root, encoding: 'utf8' });

  it('путь выхода совпадает с логом или решениями — код 2, вход цел', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-cli-'));
    try {
      const log = join(dir, 'log.json');
      const body = JSON.stringify(withCatalog());
      writeFileSync(log, body);
      expect(run(['с', log, log]).status).toBe(2);
      expect(readFileSync(log, 'utf8')).toBe(body);
      const a = join(dir, 'a.json');
      writeFileSync(a, '{"main_object_type":"заказ"}');
      expect(run(['с', log, a, '--analyst', a]).status).toBe(2);
      expect(readFileSync(a, 'utf8')).toBe('{"main_object_type":"заказ"}');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('значения чужих флагов и лишних аргументов, значения из лога — не в выход; UTF-16 BE читается', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-cli-'));
    try {
      const log = join(dir, 'log.json');
      writeFileSync(log, JSON.stringify(withCatalog()));
      run(['с', log, join(dir, 'o1.json'), '--token=abc123secret', 'лишнее-значение']);
      const o1 = readFileSync(join(dir, 'o1.json'), 'utf8');
      expect(o1).toMatch(/неизвестный флаг «--token»/);
      expect(o1).not.toContain('abc123secret');
      expect(o1).not.toContain('лишнее-значение');
      const bad = withCatalog();
      // "all or nothing": a number in a string field and a non-ISO time no longer fail the log — the leak of values is guarded on
      // the fatal class: different records under one id above the threshold (a small log: 1 conflict > 1 %)
      bad.objects[0]!.id = 'id-12345';
      bad.objects.push({ ...bad.objects[0]!, attributes: [{ name: 'note', time: '2026-01-01T00:00:00Z', value: 'id-12345 другая версия' }] });
      const blog = join(dir, 'bad.json');
      writeFileSync(blog, JSON.stringify(bad));
      expect(run(['с', blog, join(dir, 'o2.json')]).status).toBe(1);
      const o2 = readFileSync(join(dir, 'o2.json'), 'utf8');
      expect(JSON.parse(o2).input_check.fatal).toMatch(/лог не читается/);
      expect(o2).not.toContain('12345');
      const body = JSON.stringify({ main_object_type: 'заказ' });
      const be = Buffer.from(body, 'utf16le'); be.swap16();
      writeFileSync(join(dir, 'be.json'), Buffer.concat([Buffer.from([0xfe, 0xff]), be]));
      run(['с', log, join(dir, 'o3.json'), '--analyst', join(dir, 'be.json')]);
      expect(JSON.parse(readFileSync(join(dir, 'o3.json'), 'utf8')).run.analyst.main_object_type).toBe('заказ');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);
});

describe('ревью: схема analyst.json и код — одни ключи', () => {
  it('ключи схемы = ключи кода + служебные $schema/$comment; «$schema» в файле ничего не отключает', () => {
    const schema = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../docs/reference/analyst.schema.json', import.meta.url)), 'utf8'));
    expect(Object.keys(schema.properties).sort()).toEqual(['$comment', '$schema', 'main_object_type', 'non_case_types', 'resource_types', 'service_accounts']);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(['main_object_type']);
    const out = examOutput(withCatalog(), rep, META, { $schema: 'x', $comment: 'y', main_object_type: 'заказ', resource_types: ['кладовщик'] });
    expect(out.input_check.analyst_status).toBe('ok');
  });
});

describe('ревью В1/В4: подтверждённое применяется везде, опечатки не проходят молча', () => {
  const m = withCatalog();

  it('неизвестный ключ (опечатка «resources») — ошибка; массив вместо объекта — ошибка', () => {
    expect(() => validateAnalyst(m, { main_object_type: 'заказ', resources: ['кладовщик'] } as never)).toThrow(/неизвестный ключ «resources»/);
    expect(() => validateAnalyst(m, [] as never)).toThrow(/нужен объект/);
    // an explicit null is not "confirmed: none" but an error (an absent key means "none", documented)
    expect(() => validateAnalyst(m, { main_object_type: 'заказ', resource_types: null } as never)).toThrow(/resource_types — нужен список.*null/);
  });

  it('тип объявлен, но без событий — ошибка и для главного, и для списков', () => {
    const f = withCatalog();
    f.objectTypes.push({ name: 'склад', attributes: [] });
    expect(() => validateAnalyst(f, { main_object_type: 'склад' })).toThrow(/главный тип «склад» — у типа нет объектов с событиями/);
    expect(() => validateAnalyst(f, { main_object_type: 'заказ', resource_types: ['склад'] })).toThrow(/resource_types — у типа «склад» нет объектов с событиями/);
    expect(() => validateAnalyst(f, { main_object_type: 'заказ', non_case_types: ['склад'] })).toThrow(/non_case_types — у типа «склад» нет объектов с событиями/);
  });

  it('служебная учётка сверяется с исполнителями лога: опечатка (кириллическая «о») — ошибка', () => {
    expect(() => validateAnalyst(m, { main_object_type: 'заказ', service_accounts: ['rоbot'] })).toThrow(/нет «rоbot»/);
    expect(validateAnalyst(m, { main_object_type: 'заказ', service_accounts: ['robot'] }).service).toEqual(['robot']);
  });

  it('входящий поток: долгоживущий тип без подтверждения — случай и может «поступать»; подтверждённый «не случай» — нет', () => {
    // 3 framework contracts are signed before the first order, every order is accepted under one of them:
    // contracts live the whole log — and INSIDE the fitting window (the incoming flow is computed there)
    const f = fixture();
    f.objectTypes.push({ name: 'договор', attributes: [] });
    f.eventTypes.push({ name: 'подписать', attributes: [] });
    for (let d = 0; d < 3; d++) {
      f.objects.push({ id: `d${d}`, type: 'договор', attributes: [], relationships: [] });
      f.events.push({ id: `d${d}a`, type: 'подписать', time: at(-1 + d * 0.1), attributes: [], relationships: [{ objectId: `d${d}`, qualifier: '' }] });
    }
    for (let i = 1; i <= 30; i++) f.events.find((e) => e.type === 'принять' && e.relationships[0]!.objectId === `o${i}`)!.relationships.push({ objectId: `d${i % 3}`, qualifier: '' });
    const cut = cutoffOf(indexLog(f), 0.7);
    expect(longLived(indexLog(beforeLog(f, cut)))).toContain('договор'); // long-lived and in the window — the heuristic would discard it silently
    expect(examOutput(f, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'] })['3_params'].arrival!.object_type).toBe('договор');
    expect(examOutput(f, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['договор'] })['3_params'].arrival!.object_type).toBe('заказ');
  });

  it('A9: подтверждённая служебная учётка не участвует в разделении обязанностей; без подтверждения — участвует', () => {
    const f = fixture();
    for (const e of f.events) {
      const o = e.relationships[0]!.objectId;
      const who = e.type === 'принять' ? 'Вера' : o === 'o7' ? 'robot' : e.type === 'проверить' ? 'Анна' : 'Борис';
      e.attributes = [{ name: 'resource', value: who }];
    }
    const sod = (o: ReturnType<typeof examOutput>) => o['5_anomalies']!.filter((x) => x.label === 'один исполнитель на «проверить» и «отгрузить»' || x.label === 'один исполнитель на «отгрузить» и «проверить»');
    const plain = examOutput(f, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'] });
    expect(sod(plain).flatMap((x) => x.object_ids)).toEqual(['o7']);
    const svc = examOutput(f, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], service_accounts: ['robot'] });
    expect(sod(svc)).toEqual([]);
  });

  it('петли: подтверждённые служебные — не люди в рядах (настройки и место применения)', () => {
    const ix = indexLog(m);
    const o = loopMetricsOpts(ix, 'заказ', ['robot']);
    expect(o.actorAttr).toBe('resource');
    expect(o.isService!('robot')).toBe(true);
    expect(o.isService!('Анна')).toBe(false);
    const bare = fixture();
    for (const e of bare.events) e.attributes = [];
    expect(loopMetricsOpts(indexLog(bare), 'заказ', ['robot']).actorAttr).toBeUndefined();
    const strip = (x: string) => x.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const an = strip(readFileSync(new URL('./ocel-analysis.ts', import.meta.url), 'utf8'));
    expect(an).toMatch(/const opts = loopMetricsOpts\(ix, main, service\);/);
    const ex = strip(readFileSync(new URL('./ocel-exam.ts', import.meta.url), 'utf8'));
    expect(ex).toMatch(/loops\(six, a\.main, a\.resources, nonCase, a\.service\)/);
    expect(ex).toMatch(/const lscan = loopScan\(ix, aSvc\.main, aSvc\.resources, nonCase, aSvc\.service\);/);
    expect(ex).toMatch(/anomalyScan\(ix, aSvc\.main, aSvc\.resources, nonCase, aSvc\.service\)/);
  });

  it('мощности: каждый подтверждённый ресурс — в списке (молчаливого фильтра нет)', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик', 'товар'] });
    expect(out['3_params'].capacities).toEqual([{ resource: 'кладовщик', count: 2 }, { resource: 'товар', count: 25 }]);
  });

  it('без решений и без атрибута resource: люди не «пусто», а null с причиной', () => {
    const f = withCatalog();
    for (const e of f.events) e.attributes = [];
    const p = examOutput(f, rep, META)['8_people'] as unknown as Record<string, unknown>;
    expect(p.resources).toBeNull();
    expect(p.matrix).toBeNull();
    expect(p.requires_confirmation).toEqual(NEEDS.requires_confirmation);
    expect(p.resource_type_candidates).toEqual(['кладовщик']);
    // the attribute exists but is empty (or whitespace) — there are no performers by it: also null with a reason
    const blank = withCatalog();
    for (const e of blank.events) e.attributes = [{ name: 'resource', value: e.id.endsWith('1') ? ' ' : '' }];
    expect((examOutput(blank, rep, META)['8_people'] as unknown as Record<string, unknown>).resources).toBeNull();
    const withAttr = examOutput(withCatalog(), rep, META)['8_people'] as unknown as Record<string, unknown>;
    expect(withAttr.resources).toEqual(['robot', 'Анна']);
    expect('requires_confirmation' in withAttr).toBe(false);
  });

  it('подсказки ресурсов — относительно ПОДТВЕРЖДЁННОГО главного типа, не подсказанного', () => {
    const ix = indexLog(m);
    expect(resourceTypes(ix, 'товар')).not.toEqual(resourceTypes(ix, 'заказ')); // control: the scene discriminates
    const out = examOutput(m, rep, META, { main_object_type: 'товар' });
    expect(out['8_people']!.resource_type_candidates).toEqual(resourceTypes(ix, 'товар'));
    expect(out['8_people']!.non_case_type_candidates).toEqual(nonCaseCandidates(ix, 'товар'));
  });
});

describe('кандидаты «не случай»: нужны оба признака — долгая жизнь И многократность', () => {
  it('долгоживущий, но не многократный — не кандидат; многократный, но короткий — не кандидат', () => {
    const f = fixture();
    f.objectTypes.push({ name: 'договор', attributes: [] }, { name: 'смена', attributes: [] });
    f.eventTypes.push({ name: 'подписать', attributes: [] }, { name: 'закрыть', attributes: [] }, { name: 'X', attributes: [] }, { name: 'Y', attributes: [] });
    for (let i = 0; i < 20; i++) {
      f.objects.push({ id: `d${i}`, type: 'договор', attributes: [], relationships: [] });
      f.events.push({ id: `d${i}a`, type: 'подписать', time: at(-1 - i * 0.01), attributes: [], relationships: [{ objectId: `d${i}`, qualifier: '' }] });
      f.events.push({ id: `d${i}b`, type: 'закрыть', time: at(149 + i * 0.01), attributes: [], relationships: [{ objectId: `d${i}`, qualifier: '' }] });
      f.objects.push({ id: `s${i}`, type: 'смена', attributes: [], relationships: [] });
      for (let r = 0; r < 12; r++) f.events.push({ id: `s${i}r${r}`, type: r % 2 === 0 ? 'X' : 'Y', time: at(i * 7 + r * 0.1), attributes: [], relationships: [{ objectId: `s${i}`, qualifier: '' }] });
    }
    const ix = indexLog(f);
    expect(longLived(ix)).toContain('договор');
    expect(longLived(ix)).not.toContain('смена');
    expect(repetitiveTypes(ix)).toContain('смена');
    expect(repetitiveTypes(ix)).not.toContain('договор');
    const c = nonCaseCandidates(ix, 'заказ');
    expect(c).toContain('кладовщик'); // control: both signs
    expect(c).not.toContain('договор');
    expect(c).not.toContain('смена');
  });
});

describe('подвыборка 80 % (7_stability) — тоже только подтверждённое', () => {
  it('товар в заказах, не подтверждён — его повторный цикл есть и в прогоне на 80 %; подтверждён — нет нигде', () => {
    const f = fixture();
    f.objectTypes.push({ name: 'товар', attributes: [] });
    for (let p = 0; p < 5; p++) f.objects.push({ id: `p${p}`, type: 'товар', attributes: [], relationships: [] });
    for (const e of f.events) if (e.type === 'проверить') e.relationships.push({ objectId: `p${Number(e.relationships[0]!.objectId.slice(1)) % 5}`, qualifier: '' });
    expect(nonCaseTypes(indexLog(f), 'заказ').has('товар')).toBe(true); // the heuristic would discard it
    const runs = (o: ReturnType<typeof examOutput>) => o['7_stability']!.runs.map((r) => r.conclusions.loops!.includes('rework:товар:проверить'));
    expect(runs(examOutput(f, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'] }))).toEqual([true, true, true, true, true, true]);
    expect(runs(examOutput(f, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'] }))).toEqual([false, false, false, false, false, false]);
  });
});

describe('контракт входа, повторное ревью', () => {
  const m = withCatalog();

  it('checkAnalyst напрямую: проблемы → partial; главный не прочитан → наборов нет; тип без событий в ресурсах → наборов нет', async () => {
    const { checkAnalyst } = await import('./ocel-exam.js');
    expect(checkAnalyst(m, { main_object_type: 'закз', resource_types: ['кладовщик'] }).sets).toBeNull();
    expect(checkAnalyst(m, { main_object_type: 'заказ', resource_types: ['кладовщек'] }).status).toBe('partial');
    const f = withCatalog();
    f.objectTypes.push({ name: 'склад', attributes: [] });
    const c = checkAnalyst(f, { main_object_type: 'заказ', resource_types: ['склад'] });
    expect(c.sets).toBeNull();
    expect(c.warnings.join(' ')).toMatch(/у типа «склад» нет объектов с событиями/);
    expect(examOutput(f, rep, META, { main_object_type: 'заказ', resource_types: ['склад'] })['5_anomalies']).toBeNull();
  });

  it('опечатка в ключе служебных («service_acounts») — служебные не подтверждены, а не «пусто»', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], service_acounts: ['robot'] } as never);
    expect(out['8_people']!.service_accounts).toBeNull();
    expect(out.input_check.refused.map((r) => r.section)).toContain('8_people.service_accounts');
  });

  it('файл решений не прочитан — служебные не подтверждены', () => {
    const out = examOutput(m, rep, META, undefined, ['analyst.json не прочитан (a.json): не JSON']);
    expect(out['8_people']!.service_accounts).toBeNull();
  });

  it('лог без атрибута resource: служебная — объект подтверждённого типа-ресурса — законна, отказа нет', () => {
    const f = withCatalog();
    for (const e of f.events) e.attributes = [];
    const out = examOutput(f, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], service_accounts: ['k1'] });
    expect(out.input_check.analyst_status).toBe('ok');
    expect(out['5_anomalies']).not.toBeNull();
  });

  it('служебные не подтверждены — в refused и петли 7_stability, и служебные людей', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], service_accounts: ['нет-такого'] });
    const secs = out.input_check.refused.map((r) => r.section);
    for (const s of ['5_anomalies', '5_system_findings', '8_loops', '8_loops_unstable', '7_stability.loops', '8_people.service_accounts']) expect(secs, s).toContain(s);
  });
});

describe('замки по выжившим мутациям контракта', () => {
  const m = withCatalog();

  it('главный тип не прочитан — причина у разделов уровня 1 записана', () => {
    const secs = examOutput(m, rep, META, { main_object_type: 'закз' }).input_check.refused.map((r) => r.section);
    for (const s of ['2_map.main_object_type', '4_bottlenecks', '7_stability']) expect(secs).toContain(s);
  });

  it('служебные не подтверждены — петли отказывают ПО СВОЕЙ причине, без внутренних сбоев', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], service_accounts: ['нет-такого'] });
    expect(out.input_check.refused.some((r) => r.reason.startsWith('внутренняя'))).toBe(false);
    expect(out.input_check.refused.find((r) => r.section === '8_loops')!.reason).toMatch(/служебные учётки не подтверждены/);
  });

  it('причина раздела — только своя: у наборов нет текста про служебные', () => {
    const out = examOutput(m, rep, META, { main_object_type: 'заказ', resource_types: ['кладовщек'], service_accounts: 'robot' } as never);
    const r = out.input_check.refused.find((x) => x.section === '3_params.arrival')!.reason;
    expect(r).toMatch(/кладовщек/);
    expect(r).not.toMatch(/service_accounts/);
  });

  it('тип события «constructor» считается честно (счётчик без прототипа)', () => {
    const f = withCatalog();
    f.eventTypes.push({ name: 'constructor', attributes: [] });
    f.events.push({ id: 'x1', type: 'constructor', time: at(1), attributes: [], relationships: [{ objectId: 'o1', qualifier: '' }] });
    expect(examOutput(f, rep, META)['1_import']!.events_per_type['constructor']).toBe(1);
  });
});

/**
 * A lock: a log where an event attribute value is a number while the type
 * is declared string is NOT rejected by the run (the file is complete, a loud warning); --check-input is only the input check.
 */
describe('ФИНАЛ-3: значение не того типа — прогон идёт; режим --check-input', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const tsx = join(root, 'node_modules/.pnpm/tsx@4.23.1/node_modules/tsx/dist/cli.mjs');
  const run = (args: string[]) => spawnSync(process.execPath, [tsx, 'scripts/exam-run.ts', ...args], { cwd: root, encoding: 'utf8' });
  const numInString = (): Ocel => {
    const m = withCatalog();
    m.eventTypes.find((t) => t.name === 'X')!.attributes.push({ name: 'партия', type: 'string' });
    let k = 0;
    for (const e of m.events) if (e.type === 'X') e.attributes.push({ name: 'партия', value: (k++ % 3) as unknown as string });
    return m;
  };
  const OK = { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'] };

  it('число у string — код 0, файл полный, предупреждение импорта в input_check, счётчик в 1_import', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-type-'));
    try {
      const log = join(dir, 'log.json');
      const a = join(dir, 'a.json');
      writeFileSync(log, JSON.stringify(numInString()));
      writeFileSync(a, JSON.stringify(OK));
      const r = run(['синтетика', log, join(dir, 'out.json'), '--analyst', a]);
      expect(r.status).toBe(0);
      const o = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
      expect(o.input_check.fatal).toBeUndefined();
      expect(o.input_check.analyst_status).toBe('ok');
      expect(o.input_check.refused).toEqual([]);
      const nX = numInString().events.filter((e) => e.type === 'X').length;
      expect(o['1_import'].coerced_values).toEqual({ 'X.партия': nX });
      expect(o['1_import'].type_mismatch_values).toEqual({});
      expect(o.input_check.warnings.some((w: string) => w.startsWith(`импорт: ${nX} значений`) && w.includes('X.партия'))).toBe(true);
      expect(o['2_map'].main_object_type).toBe('заказ');
      expect(o['5_anomalies']).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('--check-input: прошла — код 0, в выходе только шапка и input_check (без анализа), passed, предупреждения импорта видны', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-chk-'));
    try {
      const log = join(dir, 'log.json');
      const a = join(dir, 'a.json');
      writeFileSync(log, JSON.stringify(numInString()));
      writeFileSync(a, JSON.stringify(OK));
      const r = run(['синтетика', log, join(dir, 'out.json'), '--analyst', a, '--check-input']);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('ПРОШЛА');
      const o = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
      expect(Object.keys(o).sort()).toEqual(['input_check', 'log', 'run', 'schema_version', 'tool']);
      expect(o.input_check).toMatchObject({ check_only: true, passed: true, analyst_status: 'ok', errors: [], refused: [] });
      expect(o.input_check.import_warnings.some((w: string) => w.includes('X.партия'))).toBe(true);
      expect(r.stderr).not.toContain('неизвестный флаг');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('--check-input: не прошла — код 3 (решения не совпали с логом / нет решений / битые решения); лог не читается — код 1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-chk-'));
    try {
      const log = join(dir, 'log.json');
      writeFileSync(log, JSON.stringify(withCatalog()));
      const cases: Array<[string, string | null, RegExp]> = [
        ['чужой главный тип', JSON.stringify({ main_object_type: 'закз' }), /закз/],
        ['тип-ресурс не из лога', JSON.stringify({ ...OK, resource_types: ['кладовщик', 'робот'] }), /робот/],
        ['служебной нет среди исполнителей', JSON.stringify({ ...OK, service_accounts: ['бот-7'] }), /бот-7/],
        ['не JSON', '{', /не JSON/],
        ['без --analyst', null, /./],
      ];
      for (const [name, text, re] of cases) {
        const args = ['синтетика', log, join(dir, 'out.json'), '--check-input'];
        if (text !== null) { writeFileSync(join(dir, 'a.json'), text); args.push('--analyst', join(dir, 'a.json')); }
        const r = run(args);
        expect(r.status, name).toBe(3);
        expect(r.stdout, name).toContain('НЕ ПРОШЛА');
        const o = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
        expect(o.input_check.passed, name).toBe(false);
        expect(o['1_import'], name).toBeUndefined();
        if (text !== null) expect(JSON.stringify([...o.input_check.errors, ...o.input_check.warnings]), name).toMatch(re);
      }
      writeFileSync(log, '{"objectTypes": 1}');
      writeFileSync(join(dir, 'a.json'), JSON.stringify(OK));
      const bad = run(['синтетика', log, join(dir, 'out.json'), '--analyst', join(dir, 'a.json'), '--check-input']);
      expect(bad.status).toBe(1);
      expect(JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8')).input_check.fatal).toMatch(/лог не читается/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);
});

describe('ФИНАЛ-3: предупреждения импорта и проверка входа — без CLI', () => {
  const r = (o: Partial<OcelImportReport>): OcelImportReport => ({ ...rep, ...o });
  it('каждый вид расхождения — своя громкая строка с числом и ключами; чистый импорт — тишина', () => {
    expect(importWarnings(rep)).toEqual([]);
    expect(importWarnings(r({ coercedValues: { 'A.x': 2, 'B.y': 1 } }))).toEqual(['импорт: 3 значений (число/да-нет) у атрибутов, объявленных string, взяты строкой: A.x, B.y']);
    expect(importWarnings(r({ typeMismatchValues: { 'A.z': 4 } }))).toEqual(['импорт: 4 значений не подошли к объявленному типу и отброшены: A.z']);
    expect(importWarnings(r({ undeclaredAttributes: { 'C.w': 1 } }))).toEqual(['импорт: 1 значений у атрибутов, не объявленных в типе, — оставлены: C.w']);
  });
  it('examOutput: предупреждения импорта — в input_check.warnings; checkInputOnly: предупреждения импорта не роняют passed', () => {
    const m = withCatalog();
    const bad = r({ typeMismatchValues: { 'X.p': 1 } });
    const a = { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'] };
    expect(examOutput(m, bad, META, a).input_check.warnings[0]).toMatch(/^импорт: 1 значений не подошли/);
    const ok = checkInputOnly(m, bad, a);
    expect(ok).toMatchObject({ check_only: true, passed: true, analyst_status: 'ok', errors: [], warnings: [] });
    expect(ok.import_warnings).toHaveLength(1);
    expect(checkInputOnly(m, rep, a, ['analyst.json не прочитан']).passed).toBe(false);
    expect(checkInputOnly(m, rep, undefined).passed).toBe(false);
    expect(checkInputOnly(m, rep, { ...a, service_accounts: ['бот-7'] }).passed).toBe(false);
    // repeats in the list are a harmless warning: the check passes, the warning is visible
    const dup = checkInputOnly(m, rep, { ...a, resource_types: ['кладовщик', 'кладовщик'] });
    expect(dup.passed).toBe(true);
    expect(dup.warnings.join(' ')).toMatch(/повторы/);
  });
});

describe('ревью ФИНАЛА-3: исполнитель-число в сверке служебных; опечатка флага проверки; fatal в режиме проверки', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const tsx = join(root, 'node_modules/.pnpm/tsx@4.23.1/node_modules/tsx/dist/cli.mjs');
  const run = (args: string[]) => spawnSync(process.execPath, [tsx, 'scripts/exam-run.ts', ...args], { cwd: root, encoding: 'utf8' });

  it('служебная учётка с числовым resource («7») — найдена среди исполнителей, не «нет среди исполнителей»', () => {
    const m = withCatalog();
    const e = m.events.find((x) => x.type === 'X')!;
    e.attributes = [...e.attributes, { name: 'resource', value: 7 as unknown as string }];
    const chk = checkInputOnly(m, rep, { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'], service_accounts: ['7'] });
    expect(chk.passed).toBe(true);
    expect(checkInputOnly(m, rep, { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'], service_accounts: ['8'] }).passed).toBe(false);
  });

  it('флаг, похожий на --check-input, — код 2, выход не пишется полным прогоном; fatal в режиме проверки несёт check_only и passed=false', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-flag-'));
    try {
      const log = join(dir, 'log.json');
      writeFileSync(log, JSON.stringify(withCatalog()));
      for (const f of ['--check-input=1', '--check_input', '-check-input', '--Check-Input', '\u2014check-input', '\u2013check-input', '\u2212check\u2010input']) {
        const r = run(['синтетика', log, join(dir, 'out.json'), f]);
        expect(r.status, f).toBe(2);
        expect(r.stderr, f).toContain('похож на --check-input');
        expect(existsSync(join(dir, 'out.json')), f).toBe(false);
      }
      writeFileSync(log, '{"objectTypes": 1}');
      const bad = run(['синтетика', log, join(dir, 'out.json'), '--check-input']);
      expect(bad.status).toBe(1);
      expect(JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8')).input_check).toMatchObject({ check_only: true, passed: false });
      const full = run(['синтетика', log, join(dir, 'full.json')]);
      expect(full.status).toBe(1);
      expect(JSON.parse(readFileSync(join(dir, 'full.json'), 'utf8')).input_check.check_only).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);
});

describe('повторное ревью ФИНАЛА-3: числовой resource во всех разделах; строгие аргументы проверки; время без пояса — громко', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const tsx = join(root, 'node_modules/.pnpm/tsx@4.23.1/node_modules/tsx/dist/cli.mjs');
  const run = (args: string[]) => spawnSync(process.execPath, [tsx, 'scripts/exam-run.ts', ...args], { cwd: root, encoding: 'utf8' });
  /** EVERY event has its performer REPLACED by a number (the previous string resource is removed — otherwise find takes it): "7" is the same as 7 */
  const numeric = (asString: boolean): Ocel => {
    const m = withCatalog();
    const who = (e: OcelEvent): number => (e.type === 'принять' ? 7 : e.type === 'проверить' ? 8 : e.id.length % 2 === 0 ? 8 : 9);
    m.events.forEach((e) => { e.attributes = [...e.attributes.filter((x) => x.name !== 'resource'), { name: 'resource', value: (asString ? String(who(e)) : who(e)) as unknown as string }]; });
    return m;
  };
  const A = { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'] };

  it('числовой resource даёт тот же выход, что строковый: люди, разделение обязанностей, петли', () => {
    const asNum = examOutput(numeric(false), rep, META, A);
    const asStr = examOutput(numeric(true), rep, META, A);
    for (const k of ['8_people', '5_anomalies', '5_system_findings', '8_loops', '8_loops_unstable'] as const) {
      expect(JSON.stringify(asNum[k]), k).toBe(JSON.stringify(asStr[k]));
    }
    expect(JSON.stringify(asNum['8_people'])).toContain('"7"');
    expect(asNum.input_check.refused).toEqual([]);
    // control: without performer attributes the output is DIFFERENT — the comparison above is not empty
    const none = withCatalog();
    none.events.forEach((e) => { e.attributes = e.attributes.filter((x) => x.name !== 'resource'); });
    expect(JSON.stringify(examOutput(none, rep, META, A)['8_people'])).not.toBe(JSON.stringify(asStr['8_people']));
    // without a decisions file "People" by attribute is level 0: a numeric performer is an attribute too, the section is not refused
    const noA = examOutput(numeric(false), rep, META);
    expect(noA['8_people']).not.toBeNull();
    expect(noA.input_check.refused.some((r) => r.section === '8_people')).toBe(false);
    // loop series: a numeric performer — the performer attribute exists
    expect(loopMetricsOpts(indexLog(numeric(false)), 'заказ').actorAttr).toBe('resource');
  });

  it('--check-input: неизвестный флаг или лишний позиционный — код 2; путь решений «-check-input» — код 2', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exam-strict-'));
    try {
      const log = join(dir, 'log.json');
      const a = join(dir, 'a.json');
      writeFileSync(log, JSON.stringify(withCatalog()));
      writeFileSync(a, JSON.stringify(A));
      for (const extra of [['--seed', '3'], ['--dry-run'], ['лишнее']]) {
        const r = run(['синтетика', log, join(dir, 'out.json'), '--analyst', a, '--check-input', ...extra]);
        expect(r.status, extra.join(' ')).toBe(2);
        expect(existsSync(join(dir, 'out.json')), extra.join(' ')).toBe(false);
      }
      const r2 = run(['синтетика', log, join(dir, 'out.json'), '--analyst', '-check-input']);
      expect(r2.status).toBe(2);
      // without the check — still a warning, not a refusal (the input contract)
      expect(run(['синтетика', log, join(dir, 'full.json'), '--analyst', a, '--dry-run']).status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120000);

  it('время без пояса — громкое предупреждение импорта и счётчик в 1_import', () => {
    const m = withCatalog();
    m.events[0]!.time = m.events[0]!.time.replace(/Z$/, '');
    const r = rep;
    expect(importWarnings({ ...r, timesWithoutZone: 3 })).toEqual(['импорт: 3 меток времени без пояса — прочитаны как UTC']);
    expect(examOutput(m, { ...r, timesWithoutZone: 1 }, META, A)['1_import']!.times_without_zone).toBe(1);
  });
});

describe('предупреждения импорта: отброшенное и неявные типы — громко (замок выжившего мутанта)', () => {
  it('importWarnings называет отброшенное и неявно объявленные типы', () => {
    const r = { ...rep, dropped: { 'событие с дефектом (нет id/типа/времени ISO) — отброшено': 2 }, implicitTypes: ['тип объекта «поставщик»'] };
    expect(importWarnings(r)).toEqual([
      'импорт: 2 записей/полей с дефектом отброшено или пропущено (вход принят): событие с дефектом (нет id/типа/времени ISO) — отброшено',
      'импорт: типы не объявлены в файле — объявлены неявно: тип объекта «поставщик»',
    ]);
    const out = examOutput(withCatalog(), r, META, { main_object_type: 'заказ', resource_types: ['кладовщик'], non_case_types: ['товар'] });
    expect(out['1_import']).toMatchObject({ dropped: r.dropped, implicit_types: r.implicitTypes });
  });
});
