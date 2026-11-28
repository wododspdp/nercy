/**
 * Speed per performer adjusted for the job mix (type × person). The log is ENGINE visits
 * (the full `modelLogCsv`), each person has their own mix of types (`performer-mix-journal.ts`), read by the real
 * parser; the fit file is a real `ops discover --fit-out`; the transfer is a real `ops apply-fit`.
 * The truth is known: people's speeds are set in the model.
 */
import { describe, it, expect } from 'vitest';
import { performerSpeeds, performersLine } from './performer-speeds.js';
import { parseLog } from './import-log.js';
import { mixJournal } from './__fixtures__/performer-mix-journal.js';
import { poolNet, journalOf } from './__fixtures__/performer-journal.js';
import { opsDiscoverApply } from '../cli/ops-run.js';
import { opsApplyFitApply, parseApplyFitArgs } from '../cli/ops-apply-fit.js';
import { importSandbox, exportSandbox, SANDBOX_SINK, type SandboxNet } from './sandbox.js';

const recs = (csv: string) => parseLog(csv, { timeUnit: 'hour' }).records;
const sameSpeed = mixJournal([{ id: 'A', speed: 1, heavy: 0.15 }, { id: 'B', speed: 1, heavy: 0.85 }, { id: 'C', speed: 1, heavy: 0.5 }]);
// B is twice as fast but gets the heavy ones — the raw means are almost equal (the difference is hidden by the mix)
const hidden = mixJournal([{ id: 'A', speed: 1, heavy: 0.15 }, { id: 'B', speed: 2, heavy: 0.85 }]);
const model3: SandboxNet = {
  source: { lambda: 1, cv: 1 },
  stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', shape: 'gamma', out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  resources: ['A', 'B', 'C'].map((id) => ({ id, skills: { S: 1 } })),
};
const fitsOf = (csv: string): string => JSON.stringify(opsDiscoverApply(csv, { net: 'l.csv', out: '-', full: false, unit: 'hour', fitOut: 'f.json' }).fits!.doc);

describe('U3-П13 (Б-722): поправка скорости на состав заявок', () => {
  it('одинаковые люди, у B тяжёлые заявки: сыро B «медленный» (различимы), с поправкой — неразличимы; тяжесть состава B > 1 > A', () => {
    const [s] = performerSpeeds(recs(sameSpeed), 3600);
    expect(s!.verdict).toBe('distinct');
    const raw = Object.fromEntries(s!.people!.map((p) => [p.id, p.speed]));
    expect(raw['A']! / raw['B']!).toBeGreaterThan(1.6); // the raw one "slandered" B
    const m = s!.mix!;
    expect(m.verdict).toBe('indistinct');
    expect(m.why).toMatch(/объясняется составом заявок/);
    const adj = Object.fromEntries(m.people!.map((p) => [p.id, p]));
    for (const id of ['A', 'B', 'C']) {
      expect(adj[id]!.lo).toBeLessThanOrEqual(1);
      expect(adj[id]!.hi).toBeGreaterThanOrEqual(1);
    }
    expect(adj['B']!.load).toBeGreaterThan(1.3);
    expect(adj['A']!.load).toBeLessThan(0.75);
    expect(m.classes.map((c) => c.cls).sort()).toEqual(['лёгкая', 'тяжёлая']);
    expect(m.confounded).toBe(0);
    expect(performersLine(s!)).toMatch(/НЕ переносить: разница — состав заявок/);
  });

  it('скрытая разница: сыро почти равны, с поправкой B ≈ ×2 к A (интервал накрывает истину)', () => {
    const [s] = performerSpeeds(recs(hidden), 3600);
    const m = s!.mix!;
    expect(m.verdict).toBe('distinct');
    const adj = Object.fromEntries(m.people!.map((p) => [p.id, p]));
    const ratio = adj['B']!.speed / adj['A']!.speed;
    expect(ratio).toBeGreaterThan(1.75);
    expect(ratio).toBeLessThan(2.3);
    const raw = Object.fromEntries(s!.people!.map((p) => [p.id, p.speed]));
    expect(raw['B']! / raw['A']!).toBeLessThan(1.3);
  });

  it('тип делает один человек (A — только тяжёлые, B — только лёгкие) — отказ поправки «тип от человека не отделить»', () => {
    const [s] = performerSpeeds(recs(mixJournal([{ id: 'A', speed: 1, heavy: 0.999 }, { id: 'B', speed: 1, heavy: 0.001 }])), 3600);
    expect(s!.mix!.verdict).toBe('refused');
    expect(s!.mix!.why).toMatch(/тип от человека не отделить/);
    expect(s!.mix!.confounded).toBe(1);
  });

  it('две группы без общих типов (A, B — тяжёлые; C, D — лёгкие и вдвое медленнее) — отказ, а не «неразличимы» (ревью M4)', () => {
    const csv = mixJournal([{ id: 'A', speed: 1, heavy: 0.999 }, { id: 'B', speed: 1, heavy: 0.999 }, { id: 'C', speed: 0.5, heavy: 0.001 }, { id: 'D', speed: 0.5, heavy: 0.001 }], 1000);
    const [s] = performerSpeeds(recs(csv), 3600);
    expect(s!.mix!.confounded).toBe(0); // no type is "one person's" — the old confounding sign does not see this
    expect(s!.mix!.verdict).toBe('refused');
    expect(s!.mix!.why).toMatch(/распались на 2 группы/);
  }, 60_000);

  it('журнал без типа заявки — блока mix нет, сырые числа прежние до бита (тот же поток бутстрэпа)', () => {
    const [s] = performerSpeeds(recs(journalOf(poolNet({ A: 1, B: 2 }))), 3600);
    expect(s!.mix).toBeUndefined();
    expect(performersLine(s!)).not.toMatch(/поправка/);
  });

  it('apply-fit: «медленный на тяжёлых» — шаг не тронут (отказ с причиной); --performers-mix raw — прежний перенос с предупреждением', () => {
    const fits = fitsOf(sameSpeed);
    const model = exportSandbox(model3);
    const r = opsApplyFitApply(model, fits, 'f.json', { mode: 'none', performers: 'speed' });
    expect(r.code, r.errors.join(' | ')).toBe(0);
    expect(r.performers![0]).toMatchObject({ status: 'kept', why: expect.stringMatching(/составом заявок.*--performers-mix raw/) });
    expect(importSandbox(r.text!).net.resources).toEqual(importSandbox(model).net.resources);
    const raw = opsApplyFitApply(model, fits, 'f.json', { mode: 'none', performers: 'speed', performersMix: 'raw' });
    expect(raw.performers![0]!.status).toBe('applied');
    expect(raw.warnings.join('\n')).toMatch(/СЫРАЯ скорость/);
  });

  it('apply-fit: скрытая разница — переносится скорость С ПОПРАВКОЙ (B/A ≈ 2), допущение это называет', () => {
    const model = exportSandbox({ ...model3, resources: model3.resources!.slice(0, 2) });
    const r = opsApplyFitApply(model, fitsOf(hidden), 'f.json', { mode: 'none', performers: 'speed' });
    expect(r.performers![0]!.status).toBe('applied');
    const sk = Object.fromEntries(importSandbox(r.text!).net.resources!.map((x) => [x.id, x.skills['S']!]));
    expect(sk['B']! / sk['A']!).toBeGreaterThan(1.75);
    expect(sk['B']! / sk['A']!).toBeLessThan(2.3);
    expect(r.performers![0]!.why).toMatch(/с поправкой на тип заявки/); // an assumption — only in the bundle; in the 0.x file — a transfer line
  });

  it('apply-fit: сырая скорость НЕРАЗЛИЧИМА, с поправкой различима — переносится (решает поправка, не сырой вердикт)', () => {
    // the raw means are equal: A 0.15·2 + 0.85·0.5 = 0.725; B (×2) (h·2 + (1 − h)·0.5) ÷ 2 = 0.725 at h = 0.6333
    const eq = mixJournal([{ id: 'A', speed: 1, heavy: 0.15 }, { id: 'B', speed: 2, heavy: 0.6333 }]);
    const [s] = performerSpeeds(recs(eq), 3600);
    expect(s!.verdict).toBe('indistinct');
    expect(s!.mix!.verdict).toBe('distinct');
    const model = exportSandbox({ ...model3, resources: model3.resources!.slice(0, 2) });
    const r = opsApplyFitApply(model, fitsOf(eq), 'f.json', { mode: 'none', performers: 'speed' });
    expect(r.performers![0]!.status).toBe('applied');
    const sk = Object.fromEntries(importSandbox(r.text!).net.resources!.map((x) => [x.id, x.skills['S']!]));
    expect(sk['B']! / sk['A']!).toBeGreaterThan(1.6);
  }, 60_000);

  it('флаг: --performers-mix только с --performers и только adjust|raw', () => {
    expect(parseApplyFitArgs(['apply-fit', 'm.json', '--fits', 'f.json', '--out', 'o.json', '--performers-mix', 'raw'])).toMatchObject({ ok: false, error: expect.stringMatching(/только вместе с --performers/) });
    expect(parseApplyFitArgs(['apply-fit', 'm.json', '--fits', 'f.json', '--out', 'o.json', '--performers', 'speed', '--performers-mix', 'x'])).toMatchObject({ ok: false });
    expect(parseApplyFitArgs(['apply-fit', 'm.json', '--fits', 'f.json', '--out', 'o.json', '--performers', 'speed', '--performers-mix', 'raw'])).toMatchObject({ ok: true, performersMix: 'raw' });
  });
});

describe('U3-П13 (Б-725): блок performers без флага — цена бутстрэпа ограничена бюджетом', () => {
  it('большой журнал (> 20 тыс. работ): повторов бутстрэпа меньше потолка — max(200, ⌊2·10⁷ ÷ n⌋); модель без --performers не меняется', () => {
    const [s] = performerSpeeds(recs(journalOf(poolNet({ A: 1, B: 2, C: 0.5 }, { lambda: 1.5 }), 16_000)), 3600);
    const n = s!.base!.n;
    expect(n).toBeGreaterThan(20_000);
    expect(s!.boot).toBe(Math.max(200, Math.min(1000, Math.floor(2e7 / n))));
    expect(s!.boot).toBeLessThan(1000);
  }, 120_000);
});
