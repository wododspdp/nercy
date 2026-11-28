/**
 * Locks from a review: every finding of a fresh reviewer is an input on which things went wrong.
 * A name in an anonymised report · a hire without a trail · λ under a profile in foreign units ·
 * small steps erased the mark · a trail from a file bypassing the checks · a use named "SINK"/"@exit" ·
 * a block stricter than a manual assembly · rules and the appointment were not rewritten to the block entry.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, importSandbox, type SandboxNet } from '../logic/sandbox.js';
import { setMark } from '../logic/param-marks.js';
import { applyLeversMarked } from '../logic/optimize.js';
import { meaningOf } from './migrate.js';
import { lintPackage } from './lint.js';
import { expandBlocks } from './blocks.js';
import type { ModelPackage } from './migrate.js';
import { opsReport } from '../cli/ops-more.js';
import type { OpsRunArgs } from '../cli/ops-run.js';

const RUN: OpsRunArgs = { net: 'n.json', out: '-', full: false, seed: 3, replications: 2, warmup: 50, horizon: 1000 };
const tpl = (id: string): SandboxNet => BUSINESS_TEMPLATES.find((t) => t.id === id)!.make();
const MEASURED = [{ kind: 'observation' as const, note: 'хронометраж' }, { kind: 'system' as const, note: 'МИС' }];

function warehouseWithAnna(): SandboxNet {
  const n = tpl('biz-warehouse');
  const resources = n.resources!.map((r, i) => (i === 0 ? { ...r, id: 'Анна', label: 'Анна', rate: 500 } : r));
  return setMark({ ...n, resources }, 'person.Анна.rate', { tag: 'measured', sources: MEASURED });
}

describe('ревью П1.6: метки', () => {
  it('HIGH-1: обезличенный отчёт не несёт имя ни в тексте, ни в ключах labels', async () => {
    const text = exportSandbox(warehouseWithAnna());
    const anon = await opsReport(text, 'n.json', RUN);
    expect(anon.status).toBe('ok');
    expect(anon.result!.anonymized).toBe(true);
    expect(anon.result!.markdown).not.toContain('Анна');
    expect(JSON.stringify(anon.result!.labels)).not.toContain('Анна');
    expect(Object.keys(anon.result!.labels)).toContain('person.Сотрудник 1.rate');
    const named = await opsReport(text, 'n.json', { ...RUN, names: true } as OpsRunArgs);
    expect(Object.keys(named.result!.labels)).toContain('person.Анна.rate');
  }, 120_000);

  it('MED-2: нанятый по образцу — след с меткой образца', () => {
    const n = { ...warehouseWithAnna(), levers: [{ id: 'hire', cost: 50, ops: [{ hire: { id: 'new1', like: 'Анна' } }] }] } as SandboxNet;
    const v = applyLeversMarked(n, ['hire'], 'variant');
    const m = v.params!['person.new1.rate']!;
    expect(m.tag).toBe('assumed');
    expect(m.trail).toHaveLength(1);
    expect(m.trail![0]!.from).toBeNull();
    expect(m.trail![0]!.to).toBe(500);
    expect(m.trail![0]!.was.tag).toBe('measured');
    expect(m.trail![0]!.was.sources).toEqual(MEASURED);
    expect(m.trail![0]!.note).toContain('person.Анна.rate');
    // the sample's mark is untouched
    expect(v.params!['person.Анна.rate']!.tag).toBe('measured');
  });

  it('MED-3: λ при профиле — след в единицах значения метки', () => {
    const n = { ...setMark(tpl('biz-clinic'), 'source.lambda', { tag: 'measured', sources: MEASURED }), levers: [{ id: 'more', cost: 1, ops: [{ scale: 'source.lambda', by: 1.2 }] }] } as SandboxNet;
    const v = applyLeversMarked(n, ['more'], 'variant');
    const l = meaningOf(v, 'source.lambda');
    const e = l.trail![0]!;
    expect(e.from).toBe(2.5);
    expect(e.to).toBeCloseTo(3, 12);
    expect(l.value).toEqual({ kind: 'point', value: e.to });
  });

  it('MED-4: пять мелких шагов (×1.0009) — пять записей следа, источники в первой', () => {
    let n = setMark(tpl('biz-clinic'), 'DOC.serviceMean', { tag: 'measured', sources: MEASURED });
    n = { ...n, levers: [{ id: 'tiny', cost: 1, ops: [{ scale: 'DOC.serviceMean', by: 1.0009 }] }] } as SandboxNet;
    for (let i = 0; i < 5; i++) n = applyLeversMarked(n, ['tiny'], 'variant');
    const m = n.params!['DOC.serviceMean']!;
    expect(m.trail).toHaveLength(5);
    expect(m.trail![0]!.was.tag).toBe('measured');
    expect(m.trail![0]!.was.sources).toEqual(MEASURED);
    expect(m.at).toBeCloseTo(0.4 * 1.0009 ** 5, 12);
  });

  it('MED-5: битый след из файла отброшен с предупреждением', () => {
    const good = { step: 'variant', note: 'рычаг', from: 1, to: 2, was: { tag: 'measured' } };
    const cases: Array<[string, unknown]> = [
      ['секрет в источнике', { ...good, was: { tag: 'measured', source: 'ghp_' + 'a'.repeat(36) } }],
      ['битый источник', { ...good, was: { tag: 'measured', sources: [{ kind: 'zzz', note: 'x' }] } }],
      ['лишнее поле', { ...good, junk: 1 }],
      ['лишнее поле в was', { ...good, was: { tag: 'measured', junk: 1 } }],
      ['секрет в заметке', { ...good, note: 'ghp_' + 'b'.repeat(36) }],
    ];
    const base = JSON.parse(exportSandbox(tpl('biz-clinic'))) as { net: SandboxNet };
    // a valid trail is accepted — the check does not reject everything
    const ok = importSandbox(JSON.stringify({ ...base, net: { ...base.net, params: { 'DOC.serviceMean': { tag: 'assumed', trail: [good] } } } }));
    expect(ok.net.params!['DOC.serviceMean']!.trail).toHaveLength(1);
    for (const [why, entry] of cases) {
      const imp = importSandbox(JSON.stringify({ ...base, net: { ...base.net, params: { 'DOC.serviceMean': { tag: 'assumed', trail: [entry] } } } }));
      expect(imp.net.params!['DOC.serviceMean']!.trail, why).toBeUndefined();
      expect(imp.warnings.some((w) => w.includes('trail')), why).toBe(true);
    }
  });
});

const TRIAGE = fileURLToPath(new URL('../../../../contract/examples/valid/blocks-triage.json', import.meta.url));
const triage = (): ModelPackage => JSON.parse(readFileSync(TRIAGE, 'utf8')) as ModelPackage;
const errCodes = (p: ModelPackage): string[] => [...new Set(lintPackage(p).issues.filter((i) => i.level === 'error').map((i) => i.code))].sort();

describe('ревью П1.7: блоки', () => {
  it('MED-6: вызов с именем SINK или @exit — L020', () => {
    for (const name of ['SINK', '@exit']) {
      const p = triage();
      const uses = (p.model as unknown as { blockUses: Array<{ id: string }> }).blockUses;
      const old = uses[1]!.id;
      uses[1]!.id = name;
      for (const u of uses) for (const e of (u as unknown as { out: Array<{ to: string }> }).out) if (e.to === old) e.to = name;
      expect(errCodes(p), name).toEqual(['L020_BLOCK_ID_CLASH']);
    }
  });

  it('LOW-8: выходы вызова 0.3333333×3 — проходят, как у ручной станции', () => {
    const p = triage();
    (p.model as unknown as { blockUses: Array<{ out: unknown }> }).blockUses[1]!.out = [{ to: 'END', prob: 0.3333333 }, { to: 'SINK', prob: 0.3333333 }, { to: 'END', prob: 0.3333334 - 1e-7 }];
    expect(errCodes(p)).toEqual([]);
    (p.model as unknown as { blockUses: Array<{ out: unknown }> }).blockUses[1]!.out = [{ to: 'END', prob: 0.5 }, { to: 'SINK', prob: 0.4 }];
    expect(errCodes(p)).toEqual(['L019_BLOCK_BROKEN']);
  });

  it('LOW-9: правило и точка замера записи на вызов → на вход блока', () => {
    const p = triage();
    const m = p.model as unknown as Record<string, unknown> & { source: Record<string, unknown> };
    m['rules'] = [{ id: 'r1', watch: { kind: 'queue', station: 'T1' }, react: { kind: 'staff', station: 'T2', add: 1 } }];
    m.source['appointment'] = { lateness: { kind: 'deterministic', mean: 0 }, measureAt: { station: 'T2' } };
    const { pkg, issues } = expandBlocks(p);
    expect(issues).toEqual([]);
    const out = pkg.model as unknown as { rules: Array<{ watch: { station: string }; react: { station: string } }>; source: { appointment: { measureAt: { station: string } } } };
    expect(out.rules[0]!.watch.station).toBe('T1/A');
    expect(out.rules[0]!.react.station).toBe('T2/A');
    expect(out.source.appointment.measureAt.station).toBe('T2/A');
  });
});
