/**
 * Б-681 (поток П5 волны U1, кейс ресторана): `set <шаг>.servers` у шага со сменами (`staffing`) физики не меняет —
 * число людей по часам ядро берёт из ступеней смены. Раньше `ops variant` писал «изменены числа: HOT.servers», а
 * `compare` давал базу бит-в-бит. Теперь — честный отказ с причиной (validate: L022, variant: invalid), как у торнадо.
 * Вход — модель кейса ресторана дословно (ветка casesA) с её же рычагом `cook4`.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain, packageAsSandboxText } from '../cli/ops-run.js';
import { leverOpProblem } from './optimize.js';
import { importSandbox } from './sandbox.js';

const text = readFileSync(join(__dirname, '..', 'cli', '__fixtures__', 'cases', 'restaurant.json'), 'utf8');
type Pkg = { model: { levers: Array<{ id: string; cost: number; ops: unknown[] }> } };

async function ops(argv: string[], file: string): Promise<{ code: number; env: any; log: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'b681-'));
  try {
    const f = join(dir, 'm.json');
    writeFileSync(f, file);
    let out = ''; let log = '';
    const code = await opsMain([argv[0]!, f, ...argv.slice(1).map((a) => a.replace('$DIR', dir))], (s) => { log += s + '\n'; }, (s) => { out += s; });
    return { code, env: out === '' ? null : JSON.parse(out), log };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Б-681: servers шага со сменами / из пула — отказ с причиной, а не «изменены числа»', () => {
  it('ресторан, рычаг cook4 (HOT.servers при сменах): validate — L022 с причиной; variant — invalid, файла нет', async () => {
    const v = await ops(['validate'], text);
    expect(v.code).toBe(1);
    const l22 = (v.env.errors as Array<{ code: string; path: string; text: string }>).filter((x) => x.code === 'L022_LEVER_BROKEN');
    expect(l22.map((x) => x.path)).toEqual(['/model/levers/0/ops/0']);
    expect(l22[0]!.text).toMatch(/«HOT\.servers» не действует: у шага «HOT» смены \(staffing\) — число людей по часам берётся из ступеней смены/);
    const r = await ops(['variant', '--levers', 'cook4', '--out', '$DIR/v.json'], text);
    expect(r.code).toBe(1);
    expect(r.log).not.toMatch(/изменены числа/);
    expect(r.env.errors[0].text).toMatch(/HOT\.servers.*не действует/);
  });

  it('прочие рычаги той же модели живы: courier3 и waiter_lunch — вариант собирается', async () => {
    const r = await ops(['variant', '--levers', 'courier3,waiter_lunch', '--out', '$DIR/v.json'], text);
    expect(r.code, r.log).toBe(0);
  });

  it('servers шага без смен и не из пула — по-прежнему число (EAT.servers: столы), вариант меняет его', async () => {
    const p = JSON.parse(text) as Pkg;
    p.model.levers = [{ id: 'tables', cost: 1, ops: [{ set: 'EAT.servers', value: 50 }] }];
    const r = await ops(['variant', '--levers', 'tables', '--out', '$DIR/v.json'], JSON.stringify(p));
    expect(r.code, r.log).toBe(0);
    expect(r.log).toMatch(/изменены числа: EAT\.servers/);
  });

  it('шаг из пула (ORDER) и scale при сменах (COLD) — та же честность', () => {
    const t = packageAsSandboxText(text);
    if ('error' in t) throw new Error(t.error);
    const net = importSandbox(t.text).net;
    expect(leverOpProblem(net, { set: 'ORDER.servers', value: 3 })).toMatch(/«ORDER\.servers» не действует: шаг «ORDER» берёт людей из пула/);
    expect(leverOpProblem(net, { scale: 'COLD.servers', by: 2 })).toMatch(/«COLD\.servers» не действует: у шага «COLD» смены/);
    expect(leverOpProblem(net, { set: 'EAT.servers', value: 41 })).toBeNull();
    expect(leverOpProblem(net, { set: 'HOT.serviceMean', value: 0.2 })).toBeNull();
  });
});
