/**
 * Anonymisation of commands that run the model — shared path `anonymizeRunDoc` (`anonymizeDeep`).
 *  `ops explain --anonymize`: no person ids or labels anywhere in the envelope JSON (linter texts L026/L030/L031/L032/
 *    L040, departments, incentives, tornado levers with `person.<id>.*` paths); without the flag the output is
 *    bit-for-bit as before; numbers are unchanged.
 *  Anonymised `ops report`: number labels (`labels`: source notes, trace, `person.<id>.*` keys) and the "where the numbers come from"
 *    section carry the same substitutions as the rest of the report — both labels and ids of pool people.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsExplain, opsReport, anonymizeRunDoc } from './ops-more.js';
import { opsMain, parseOpsArgs, type OpsRunArgs } from './ops-run.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet, type SandboxStation } from '../logic/sandbox.js';
import { setMark } from '../logic/param-marks.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { RENTAL_LIKE } from '../logic/motivation-rental.fixture.js';

const RUN: Omit<OpsRunArgs, 'metric'> = { net: 'x.json', out: '-', full: false, seed: 1, replications: 2, warmup: 0, horizon: 400 };
const esc = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (t: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_])${esc(t)}(?![\\p{L}\\p{N}_])`, 'gu');
/** all strings of the envelope — both values and keys */
const strings = (x: unknown, out: string[] = []): string[] => {
  if (typeof x === 'string') out.push(x);
  else if (Array.isArray(x)) for (const v of x) strings(v, out);
  else if (x !== null && typeof x === 'object') for (const [k, v] of Object.entries(x)) { out.push(k); strings(v, out); }
  return out;
};
const leaks = (doc: unknown, net: SandboxNet): string[] => {
  const all = strings(doc);
  return (net.resources ?? []).flatMap((r) => [r.id, r.label].filter((t): t is string => t !== undefined))
    .filter((t) => all.some((s) => word(t).test(s)));
};
/** envelope numbers (strings blanked) — anonymisation does not touch them */
const numbers = (x: unknown): unknown => (typeof x === 'string' ? '' : Array.isArray(x) ? x.map(numbers)
  : x !== null && typeof x === 'object' ? Object.values(x).map(numbers) : x);

const DAY = { period: 24, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1 }, { until: 24, servers: 0 }] };
const n243 = (): SandboxNet => ({
  source: { lambda: 1 / 1.937, cv: 1, route: 'N0' },
  stations: [
    { id: 'N0', serviceMean: 0.2105, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'N1', prob: 0.3195 }, { to: SANDBOX_SINK, prob: 0.6805 }] },
    { id: 'N1', serviceMean: 0.7173, serviceCv: 1, servers: 2, inputCap: 0, out: [{ to: 'N2', prob: 0.5865 }, { to: SANDBOX_SINK, prob: 0.4135 }] },
    { id: 'N2', serviceMean: 0.7607, serviceCv: 1, servers: 1, staffedBy: 'pool', inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'olga', label: 'Ольга Петрова', skills: { N0: 1, N2: 1 } }],
});
const b171 = (): SandboxNet => ({
  source: { lambda: 1 / 0.8, cv: 1, route: 'A' },
  stations: [
    { id: 'A', serviceMean: 0.3, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'B', prob: 0.25 }, { to: SANDBOX_SINK, prob: 0.75 }] },
    { id: 'B', serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', inputCap: 0, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [{ id: 'bot', label: 'Бот Вася', skills: { A: 2 } }, { id: 'helen', skills: { A: 1, B: 1 }, staffing: DAY }],
});
const br = (id: string): SandboxStation => ({ id, serviceMean: 0.5, serviceCv: 1, servers: 1, staffedBy: 'pool', inputCap: 0, out: [{ to: 'J', prob: 1 }] });
const fork = (): SandboxNet => ({
  source: { lambda: 1 / 3, cv: 1, route: 'U' },
  stations: [{ id: 'U', serviceMean: 0.3, serviceCv: 1, servers: 1, out: [{ to: 'F', prob: 1 }] }, br('FA'), br('FB')],
  resources: [{ id: 'r0', skills: { FA: 1, FB: 1 } }],
  forks: [{ id: 'F', branches: ['FA', 'FB'] }],
  joins: [{ id: 'J', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
});
/** a rental-like model (departments, incentives): L026 with a label and with an id-name, L040 with a label */
const geo = (): SandboxNet => ({
  ...RENTAL_LIKE,
  resources: [
    { id: 'm1', label: 'Иван Петров', skills: { ISSUE: 1, RETURN: 1 } },
    { id: 'Ольга', skills: { ISSUE: 1, RETURN: 1 } },
    { id: 'm3', label: 'Менеджер В', skills: { ISSUE: 1, RETURN: 1 }, department: 'branch' },
    { id: 's1', label: 'Мария Сидорова', skills: { DEPOSIT: 1, ACT: 1, ISSUE: 0.1 }, department: 'senior', staffing: RENTAL_LIKE.resources![3]!.staffing! },
  ],
});

describe('Б-206: ops explain --anonymize — ни id, ни подписи людей в JSON конверта', () => {
  for (const [name, mk, codes, levers] of [
    ['L030 (подпись)', n243, ['L030_ZERO_BUFFER_CYCLE'], true],
    ['L031 (подпись и id без подписи)', b171, ['L031_POOL_ZERO_BUFFER_SHARED'], true],
    ['L032 (технический id r0)', fork, ['L032_FORK_ZERO_BUFFER_HANDS', 'E_DEADLOCK'], false],
    ['отделы и мотивация (L026, L040)', geo, ['L026_DEPARTMENT', 'L040_INCOME'], false],
  ] as const) {
    it(name, async () => {
      const net = mk();
      const raw = await opsExplain(exportSandbox(net), 'x.json', RUN, { levers });
      const anon = await opsExplain(exportSandbox(net), 'x.json', RUN, { levers, anonymize: true });
      expect([raw.status, anon.status]).toEqual(['ok', 'ok']);
      for (const c of codes) expect(anon.warnings.map((w) => w.code)).toContain(c);
      // the lock is not vacuous: without the flag the envelope does contain people
      expect(leaks(raw, net).length).toBeGreaterThan(0);
      expect(leaks(anon, net)).toEqual([]);
      expect(JSON.stringify(anon)).toContain('Сотрудник 1');
      expect(anon.result!.anonymized).toBe(true);
      expect('anonymized' in raw.result!).toBe(false);
      // shared path: the same envelope as the old anonymised one; numbers unchanged
      expect(anon).toEqual(anonymizeRunDoc(net, { ...raw, result: { ...raw.result!, anonymized: true } }));
      expect(numbers(anon)).toEqual(numbers({ ...raw, result: { ...raw.result!, anonymized: true } }));
    }, 120_000);
  }

  it('CLI: --anonymize только у explain, без значения; доходит до конверта', async () => {
    const ok = parseOpsArgs(['explain', 'n.json', '--anonymize']);
    expect(ok.ok && ok.args.anonymize).toBe(true);
    expect(parseOpsArgs(['explain', 'n.json']).ok && (parseOpsArgs(['explain', 'n.json']) as { args: OpsRunArgs }).args.anonymize).toBeUndefined();
    for (const argv of [['report', 'n.json', '--anonymize'], ['run', 'n.json', '--out', 'o.json', '--anonymize']]) {
      const r = parseOpsArgs(argv);
      expect([r.ok, !r.ok && r.error]).toEqual([false, 'неизвестный флаг --anonymize']);
    }
    const bad = parseOpsArgs(['explain', 'n.json', '--anonymize=1']);
    expect([bad.ok, !bad.ok && bad.error]).toEqual([false, '--anonymize не принимает значения']);
    const dir = mkdtempSync(join(tmpdir(), 'ops-anon-'));
    try {
      const f = join(dir, 'n.json');
      writeFileSync(f, exportSandbox(n243()));
      let out = '';
      const code = await opsMain(['explain', f, '--anonymize', '--no-levers', '--R', '2', '--horizon', '400', '--warmup', '0'], () => {}, (t) => { out += t; });
      expect(code).toBe(0);
      expect(out).not.toMatch(/olga|Ольга/);
      expect(out).toContain('"anonymized": true');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);
});

describe('Б-22: обезличенный ops report — метки чисел с теми же заменами (подпись и id)', () => {
  it('заметки источников, след и ключи labels, раздел «Откуда числа» и Markdown — без подписи и id человека', async () => {
    const tpl = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-warehouse')!.make();
    const resources = tpl.resources!.map((r, i) => (i === 0 ? { ...r, id: 'anna', label: 'Анна Смирнова', rate: 500 } : r));
    const net = setMark({ ...tpl, resources }, 'person.anna.rate', {
      tag: 'interview', sources: [{ kind: 'interview', note: 'со слов Анна Смирнова' }, { kind: 'document', note: 'ведомость, табель anna' }],
    });
    const named = await opsReport(exportSandbox(net), 'n.json', { ...RUN, names: true });
    const rawLabels = JSON.stringify(named.result!.labels);
    expect(rawLabels).toContain('Анна Смирнова');
    expect(rawLabels).toMatch(word('anna'));
    const anon = await opsReport(exportSandbox(net), 'n.json', RUN);
    expect(anon.result!.anonymized).toBe(true);
    expect(leaks(anon, net)).toEqual([]);
    const lab = anon.result!.labels['person.Сотрудник 1.rate']!;
    expect(lab.sources!.map((s) => s.note)).toEqual(['со слов Сотрудник 1', 'ведомость, табель Сотрудник 1']);
    const sec = anon.result!.sections.find((s) => s.title === 'Откуда числа (метки)')!;
    expect(sec.lines.some((l) => l.startsWith('person.Сотрудник 1.rate = 500') && l.includes('со слов Сотрудник 1'))).toBe(true);
    expect(anon.result!.markdown).toContain('табель Сотрудник 1');
  }, 120_000);
});
