/**
 * U3-П2 (этап 7, критерий финала 3): СТОРОЖ ПРОИСХОЖДЕНИЯ — каждая команда `ops` на настоящих кейсах docs/cases/*;
 * число-вывод без интервала/источника и вне белого списка — провал. Белый список — `provenance-whitelist.ts`
 * (у каждой строки причина; известные дыры — `gap` с Б-номером). Полная матрица (тяжёлые команды на всех кейсах) —
 * `provenance-guard.slow.test.ts`.
 *
 * Чего тест НЕ доказывает: что интервал верен, что источник назван правильно; числа внутри текста (Markdown/HTML
 * страницы собственника, строки отчёта) не разбираются.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { autoCover, guardDoc, numericLeaves, pathRe, type WhiteRow } from './provenance-guard.js';
import { WHITELIST } from './provenance-whitelist.js';
import { runGuard, guardProblems } from './provenance-runs.js';

const CONTRACT = fileURLToPath(new URL('../../../../contract/', import.meta.url));
const schema = JSON.parse(readFileSync(join(CONTRACT, 'output.schema.json'), 'utf8')) as { $defs: Record<string, unknown> };

const leaf = (doc: unknown, path: string) => numericLeaves(doc).find((l) => l.path === path)!;

describe('U3-П2: механика сторожа', () => {
  it('пути: индексы → [], ключи-словари → *, camelCase — как есть', () => {
    const doc = { result: { perStation: [{ wq: 1 }], byStation: { reg: { n: 2 } }, 'Приём': 3, R: 4, display: { value: { v0: 5 } } } };
    expect(numericLeaves(doc).map((l) => l.path)).toEqual(['.result.perStation[].wq', '.result.byStation.*.n', '.result.*', '.result.R', '.result.display.*.*']);
  });
  it('формы происхождения узнаются, похожее — нет', () => {
    const d = {
      a: { timePerPass: 1, timePerPassCi: { lo: 0.5, hi: 2 } },
      b: { perWeek: 10, lo: 8, hi: 12 },
      c: { diff: 1, ciLo: 0.2, ciHi: 1.8, mean: 50, relDiff: 0.02 },
      d: { mean: 3, sd: 0.1 },
      e: { elasticity: 0.5, elasticitySe: 0.01 },
      f: { value: 4, ci: null, source: { kind: 'journal' } },
      g: { value: 4, point: 'count', source: { kind: 'computed', from: 'журнал' } },
      h: { n: 10, lo: 1, hi: 9, width: 2 }, // гистограмма: lo/hi — границы, не интервал значения
      i: { value: 4, source: { kind: 'assumption' } }, // ни ci, ни point
      j: { leadP95: 5 },
      k: { hist: {}, mean: 3, sd: 2 }, // распределение заявок: sd — о разбросе заявок
    };
    const cov = (p: string) => autoCover(leaf(d, p));
    expect(cov('.a.timePerPass')).toMatch(/сосед/);
    expect(cov('.a.timePerPassCi.lo')).toBe('край интервала');
    expect(cov('.b.perWeek')).toBe('значение с интервалом');
    expect(cov('.b.lo')).toBe('край интервала');
    expect(cov('.c.diff')).toBe('значение с интервалом');
    expect(cov('.c.ciLo')).toBe('край интервала');
    expect(cov('.c.mean')).toBeNull(); // ДИ строки — у разности, не у среднего варианта
    expect(cov('.c.relDiff')).toBeNull();
    expect(cov('.d.mean')).toBe('значение ± разброс');
    expect(cov('.e.elasticity')).toMatch(/сосед/);
    expect(cov('.f.value')).toBe('provNum');
    expect(cov('.g.value')).toBe('provNum');
    expect(cov('.h.n')).toBeNull();
    expect(cov('.h.lo')).toBeNull();
    expect(cov('.i.value')).toBeNull();
    expect(cov('.j.leadP95')).toBeNull();
    expect(cov('.k.mean')).toBeNull();
  });
  it('шаблон пути: * — один сегмент, ** — любые', () => {
    expect(pathRe('.result.*.n').test('.result.reg.n')).toBe(true);
    expect(pathRe('.result.*.n').test('.result.a.b.n')).toBe(false);
    expect(pathRe('.result.**.n').test('.result.a[].b.n')).toBe(true);
    expect(pathRe('.result.rows[].mean').test('.result.rowsX[].mean')).toBe(false);
  });
  it('провал: число без формы и вне списка; закрытая дыра — видна', () => {
    const rows: WhiteRow[] = [{ cmd: 'run', path: '.result.leadP95', kind: 'gap', why: 'нет ДИ', b: 'Б-0' }, { cmd: 'run', path: '.result.leadP95Ci.*', kind: 'meta', why: 'тест' }];
    const r1 = guardDoc('run', { result: { leadP95: 5, throughput: 2 } }, rows);
    expect(r1.uncovered.map((u) => u.path)).toEqual(['.result.throughput']);
    expect([...r1.openGaps]).toEqual([0]);
    const r2 = guardDoc('run', { result: { leadP95: 5, leadP95Ci: { lo: 4, hi: 6 } } }, rows);
    expect(r2.uncovered).toEqual([]);
    expect([...r2.closedGaps]).toEqual([0]); // поток добавил интервал — строку белого списка пора снять
    expect(guardDoc('compare', { result: { leadP95: 5 } }, rows).uncovered).toHaveLength(1); // строка — только своей команды
  });
  it('интеграция с U3-П1: значение + noise {lo, hi} — форма; noise: null — нет (без ослабления)', () => {
    expect(autoCover(leaf({ b: { mean: 5, noise: { lo: 4, hi: 6 }, ranges: null } }, '.b.mean'))).toMatch(/noise/);
    expect(autoCover(leaf({ b: { mean: 5, noise: null } }, '.b.mean'))).toBeNull();
    expect(autoCover(leaf({ b: { count: 5, noise: { lo: 4, hi: 6 } } }, '.b.count'))).toBeNull();
  });
  it('ревью п.1: широкая строка с `only` покрывает только увиденные пути — новое число под ней названо', () => {
    const rows: WhiteRow[] = [{ cmd: 'diff', path: '.result.**', kind: 'input', why: 'тест', only: ['.result.a'] }];
    const r = guardDoc('diff', { result: { a: 1, b: 2 } }, rows);
    expect(r.uncovered.map((u) => u.path)).toEqual(['.result.b']);
    // сами широкие строки белого списка: у каждой `**`-строки дыры/точного/счёта/части — список `only`
    const wide = WHITELIST.filter((w) => w.path.includes('**') && ['gap', 'exact', 'count', 'part'].includes(w.kind) && !/\*\*\.[A-Za-z]+$/.test(w.path) && !/\.(pred|reps\[\]|timeline\[\]|hist)\.?\*\*/.test(w.path) && w.only === undefined);
    expect(wide.map((w) => `${w.cmd} ${w.path}`)).toEqual([]);
  });
  it('каноническая форма provNum — в contract/output.schema.json', () => {
    const ajv = new Ajv2020({ strict: true, strictRequired: false, allowUnionTypes: true });
    const check = ajv.compile({ $schema: 'https://json-schema.org/draft/2020-12/schema', $defs: schema.$defs, $ref: '#/$defs/provNum' } as object);
    expect(check({ value: 4, ci: { lo: 3, hi: 5 }, level: 0.95, source: { kind: 'journal', from: 'events.csv' } })).toBe(true);
    expect(check({ value: 7, point: 'count', source: { kind: 'computed', from: 'журнал' } })).toBe(true);
    expect(check({ value: 4, source: { kind: 'journal' } })).toBe(false); // ни интервала, ни причины точки
    expect(check({ value: 4, ci: null, point: 'exact', source: { kind: 'journal' } })).toBe(false); // одно из двух
    expect(check({ value: 4, ci: null, source: { kind: 'guess' } })).toBe(false);
  });
});

describe('U3-П2: белый список — у каждой строки причина', () => {
  it('причина есть; у дыры — Б-номер; строки не повторяются', () => {
    const kinds = new Set(['exact', 'count', 'input', 'meta', 'shape', 'part', 'gap']);
    const seen = new Set<string>();
    for (const r of WHITELIST) {
      expect(kinds.has(r.kind), JSON.stringify(r)).toBe(true);
      expect(r.why.trim().length, JSON.stringify(r)).toBeGreaterThan(2);
      if (r.kind === 'gap') expect(r.b, JSON.stringify(r)).toMatch(/^Б-\d+$/);
      if (r.owner !== undefined) expect(r.kind, JSON.stringify(r)).toBe('gap');
      const k = `${r.cmd} ${r.path}`;
      expect(seen.has(k), k).toBe(false);
      seen.add(k);
    }
  });
});

describe('🔴 U3-П2: сторож происхождения по всем командам на кейсах docs/cases/*', () => {
  it('каждое число вывода — с интервалом/источником или в белом списке с причиной', async () => {
    const { acc, tools, bad } = await runGuard(false);
    expect(guardProblems(acc, tools, bad).join('\n\n')).toBe('');
    // для отчёта: сколько чисел покрыто формой, сколько — списком, сколько известных дыр
    const forms = [...acc.covered.values()].filter((v) => !/^(exact|count|input|meta|shape|part|gap):/.test(v)).length;
    const gaps = [...acc.covered.values()].filter((v) => v.startsWith('gap:')).length;
    expect(forms).toBeGreaterThan(20);
    expect(gaps).toBeGreaterThan(0); // известные дыры названы, а не спрятаны
  }, 600_000);
});
