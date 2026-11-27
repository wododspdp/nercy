/**
 * `ops slow --mode replace` — the People flag (service) moves to the replacement, mark paths `person.<old>.…`
 * in `net.params` and in the package assumptions are rewritten (skills are dropped: the replacement has its own
 * speeds), no dangling references. The model is the same as in `ops-slow.test.ts`; the package is a real `migrate`.
 */
import { describe, it, expect } from 'vitest';
import { opsSlowApply, renamePersonPaths } from './ops-slow.js';
import { importSandbox, exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { migrate } from '../contract/migrate.js';
import { checkPackageShape } from '../contract/validate.js';

const net = (): SandboxNet => ({
  source: { lambda: 1.6, cv: 1 },
  stations: [
    { id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'T', prob: 1 }] },
    { id: 'T', serviceMean: 0.2, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  resources: [
    { id: 'A', skills: { S: 1, T: 1 } },
    { id: 'B', skills: { S: 1.2 } },
    { id: 'C', label: 'Сева', skills: { S: 0.4, T: 0.5 }, rate: 300 },
  ],
  params: {
    'person.C.skill.S': { tag: 'measured', source: 'журнал' },
    'person.C.rate': { tag: 'measured', source: 'ведомость' },
    'person.A.skill.S': { tag: 'measured', source: 'журнал' },
  },
});

describe('U3-П13 (Б-724): ops slow --mode replace — ссылки на ушедшего', () => {
  it('renamePersonPaths: навыки — снять, прочее — на нового, чужие — не трогать', () => {
    const m = renamePersonPaths(['person.C.skill.S', 'person.C.skillCv.S', 'person.C.rate', 'person.CC.rate', 'S.serviceMean'], 'C', 'C-new');
    expect([...m.entries()]).toEqual([['person.C.skill.S', null], ['person.C.skillCv.S', null], ['person.C.rate', 'person.C-new.rate']]);
  });

  it('файл модели: метки переписаны, флаг service у замены; метки коллег прежние', () => {
    const r = opsSlowApply(exportSandbox(net(), {}, { C: { service: true } }), { step: 'S', mode: 'replace' });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    const imp = importSandbox(r.text!);
    expect(Object.keys(imp.net.params!).sort()).toEqual(['person.A.skill.S', 'person.C-new.rate']);
    expect(imp.people).toEqual({ 'C-new': { service: true } });
    expect(r.warnings.join('\n')).toMatch(/метки скорости «C» \(1\) сняты/);
  });

  it('пакет: допущение только о скорости ушедшего — снято (названо); прочие пути переписаны; форма пакета по контракту', () => {
    const pkg0 = migrate(JSON.parse(exportSandbox(net(), {}, { C: { service: true } })), { packageId: 'p', createdAt: '2026-11-26T00:00:00Z' });
    const pkg = {
      ...pkg0,
      assumptions: [
        ...pkg0.assumptions,
        { id: 'old-speed', text: 'скорость Севы по журналу', paths: ['person.C.skill.S'], origin: 'human' as const },
        { id: 'old-rate', text: 'ставка Севы и скорость', paths: ['person.C.rate', 'person.C.skill.T'], origin: 'human' as const },
      ],
    };
    const r = opsSlowApply(JSON.stringify(pkg), { step: 'S', mode: 'replace' });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    const out = JSON.parse(r.text!) as { assumptions: Array<{ id: string; paths: string[] }> };
    expect(out.assumptions.find((a) => a.id === 'old-speed')).toBeUndefined();
    expect(out.assumptions.find((a) => a.id === 'old-rate')!.paths).toEqual(['person.C-new.rate']);
    expect(JSON.stringify(out)).not.toMatch(/person\.C\./);
    expect(r.warnings.join('\n')).toMatch(/допущение «old-speed» было только о скорости «C»/);
    expect(checkPackageShape(out).ok).toBe(true);
  });
});
