/**
 * "Waiting for a place/device" (a shared resource, `needs`) reaches the summary.
 *
 * The core counts five wait causes (`sim.ts`, `WaitCause.asset`) while the replication summary copied four — the
 * shares did not sum to 1 (universality cases: car service — 42 % of diagnostics was lost, restaurant — 60 % of
 * serving), and neither `ops run`, nor `explain`, nor the money on findings could answer "are people or places short?".
 *
 * Invariant lock: on EVERY model (car service, restaurant and clinic cases, plus a workshop without `needs`) every
 * step with waiting has Σ of cause shares = 1; `explain` has Σ = 1; the money on findings has Σ of the per-cause
 * breakdown = the row total. The input is the real CLI (`ops run` / `ops explain`).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain } from './ops-run.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox } from '../logic/sandbox.js';
import { whyWait } from '../logic/system-headline.js';

const FIX = join(__dirname, '__fixtures__', 'cases');
const CASES = ['autoservice', 'restaurant', 'clinic'] as const;
type Causes = { offShift: number; busy: number; blocked: number; other: number; asset?: number };
const sum = (c: Causes): number => c.offShift + c.busy + c.blocked + c.other + (c.asset ?? 0);

async function cli(cmd: 'run' | 'explain', text: string, extra: readonly string[]): Promise<{ code: number; doc: any }> {
  const dir = mkdtempSync(join(tmpdir(), 'b680-'));
  try {
    const f = join(dir, 'model.json');
    const o = join(dir, 'out.json');
    writeFileSync(f, text);
    const code = await opsMain([cmd, f, '--out', o, ...extra], () => {}, () => {});
    return { code, doc: JSON.parse(readFileSync(o, 'utf8')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const caseText = (c: string): string => readFileSync(join(FIX, `${c}.json`), 'utf8');
const RUN = ['--R', '3', '--seed', '1', '--warmup', '500', '--horizon', '4000'];

describe('Б-680: причины ожидания сходятся к 1 (в т. ч. «ждут место/прибор»)', () => {
  for (const c of CASES) {
    it(`кейс ${c}: ops run — у каждого шага с ожиданием Σ долей = 1; деньги находок — Σ разбивки = сумме строки`, async () => {
      const { code, doc } = await cli('run', caseText(c), RUN);
      expect(code, JSON.stringify(doc.errors)).toBe(0);
      const ps = doc.result.perStation as Array<{ id: string; lq: number; waitCause?: Causes }>;
      const withWait = ps.filter((s) => s.waitCause !== undefined && s.lq > 1e-9);
      expect(withWait.length).toBeGreaterThan(0);
      for (const s of withWait) expect(sum(s.waitCause!), s.id).toBeCloseTo(1, 9);
      // the case has steps with `needs` — and some of them have non-zero place waiting (otherwise the lock guards nothing)
      expect(ps.some((s) => (s.waitCause?.asset ?? 0) > 0.01)).toBe(true);
      const lines = (doc.result.money?.lines ?? []) as Array<{ kind: string; subject: string; perWeek: number; byCause?: Record<string, number> }>;
      const waits = lines.filter((l) => l.kind === 'wait' && l.byCause !== undefined);
      expect(waits.length).toBeGreaterThan(0);
      for (const l of waits) {
        const s = Object.values(l.byCause!).reduce((a, b) => a + b, 0);
        expect(s / l.perWeek, l.subject).toBeCloseTo(1, 9);
      }
    }, 300_000);

    it(`кейс ${c}: ops explain — waitCauses Σ = 1, доля «ждут место» есть`, async () => {
      const { code, doc } = await cli('explain', caseText(c), [...RUN, '--no-levers']);
      expect(code, JSON.stringify(doc.errors)).toBe(0);
      const w = doc.result.waitCauses as Causes;
      expect(w.asset).toBeGreaterThan(0);
      expect(sum(w)).toBeCloseTo(1, 12);
    }, 300_000);
  }

  it('мастерская без `needs`: доли — прежние четыре (поля asset нет нигде), Σ = 1', async () => {
    const text = exportSandbox(BUSINESS_TEMPLATES.find((t) => t.id === 'biz-workshop')!.make());
    const run = await cli('run', text, RUN);
    expect(run.code).toBe(0);
    for (const s of run.doc.result.perStation as Array<{ lq: number; waitCause?: Causes }>) {
      expect(s.waitCause === undefined || !('asset' in s.waitCause)).toBe(true);
      if (s.waitCause !== undefined && s.lq > 1e-9) expect(sum(s.waitCause)).toBeCloseTo(1, 9);
    }
    const ex = await cli('explain', text, [...RUN, '--no-levers']);
    expect('asset' in ex.doc.result.waitCauses).toBe(false);
    expect(sum(ex.doc.result.waitCauses)).toBeCloseTo(1, 12);
  }, 300_000);
});

describe('Б-680: «Почему ждут» называет место/прибор', () => {
  const st = (lq: number, c: Causes) => ({ id: 'X', rho: 0.5, wq: 1, lq, waitCause: c });
  it('доля места ≥ 50 % → строка «ждут место или прибор», не «найм»', () => {
    const w = whyWait([st(2, { offShift: 0.1, busy: 0.2, blocked: 0, other: 0, asset: 0.7 })])!;
    expect(w.value).toBe('ждут место или прибор — 70% всего ожидания');
    expect(w.zone).toBe('warn');
  });
  it('смешанные причины: доля места в перечне; без `needs` — перечень прежний', () => {
    expect(whyWait([st(1, { offShift: 0.3, busy: 0.3, blocked: 0, other: 0, asset: 0.4 })])!.value)
      .toBe('нет в смене 30%, заняты 30%, блокировка 0%, ждут место 40%, прочее 0%');
    expect(whyWait([st(1, { offShift: 0.4, busy: 0.4, blocked: 0, other: 0.2 })])!.value)
      .toBe('нет в смене 40%, заняты 40%, блокировка 0%, прочее 20%');
  });
  it('вес — площадь очереди: место у одного шага, люди у другого', () => {
    // 3·1.0 place versus 1·1.0 busy → 75 % place
    const w = whyWait([st(3, { offShift: 0, busy: 0, blocked: 0, other: 0, asset: 1 }), st(1, { offShift: 0, busy: 1, blocked: 0, other: 0 })])!;
    expect(w.value).toBe('ждут место или прибор — 75% всего ожидания');
  });
});

describe('Б-683: печать денег находок в ops run называет «ждут место/прибор»', () => {
  it('кейс автосервиса: в строках «деньги на находках» — подпись причины, а не ключ asset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'b683-'));
    try {
      const f = join(dir, 'model.json');
      writeFileSync(f, caseText('autoservice'));
      const log: string[] = [];
      const code = await opsMain(['run', f, '--out', join(dir, 'out.json'), ...RUN], (s) => log.push(s), () => {});
      expect(code).toBe(0);
      const money = log.filter((l) => l.startsWith('ops:   ') || /деньги на находках/.test(l));
      expect(money.some((l) => /ждут место\/прибор \d/.test(l)), log.join('\n')).toBe(true);
      expect(log.some((l) => /\basset\b/.test(l)), log.join('\n')).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 300_000);
});
