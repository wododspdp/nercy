/**
 * Б-435: примеры вывода команд агента (`contract/examples/output/*-workshop.json` и два отказа) — живой вывод CLI.
 * Раньше их никто не сверял (в отличие от funnel / inventory / project), и они устарели: L014 с текстом до Б-14
 * и старой подсказкой, хотя мастерская L014 больше не даёт.
 *
 * Сверка через настоящий CLI (`opsMain`, тот же путь, что `pnpm ops …`), входы — те же, что у примеров:
 * `ws.json` — мастерская (`biz-workshop`), `ws3.json` — она же с MAKE = 3, `over.json` — перегруз (L006).
 *  · diff, readiness, оба отказа — бит-в-бит целиком (быстро, от прогона не зависят);
 *  · explain, compare, report — бит-в-бит находки (errors / warnings: коды, пути, тексты, подсказки), статус, код
 *    и meta. Результат прогона целиком не сверяем: его меняет любая правка расчёта, и замок стал бы хрупким.
 *
 * Пересобрать примеры (из каталога с ws.json / ws3.json / over.json):
 *   O="--R 3 --seed 3 --warmup 100 --horizon 3000"
 *   pnpm ops explain ws.json --out explain-workshop.json $O;  pnpm ops explain over.json --out explain-overload-invalid.json $O
 *   pnpm ops compare ws.json ws3.json --out compare-workshop.json $O;  pnpm ops diff ws.json ws3.json --out diff-workshop.json
 *   pnpm ops report ws.json --out report-workshop.json $O;  pnpm ops readiness ws.json --out readiness-workshop.json
 *   pnpm ops readiness nope.json --out readiness-unreadable-error.json
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { opsMain } from '../cli/ops-run.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const EX = fileURLToPath(new URL('../../../../contract/examples/output/', import.meta.url));
const example = (f: string): string => readFileSync(join(EX, f), 'utf8').replace(/\r\n/g, '\n');
const RUN = ['--R', '3', '--seed', '3', '--warmup', '100', '--horizon', '3000'];

let dir = '';
/** вывод CLI в stdout (--out -) */
async function cli(args: string[]): Promise<{ code: number; out: string }> {
  let out = '';
  const code = await opsMain([...args.map((a) => (a.endsWith('.json') ? join(dir, a) : a)), '--out', '-'], () => {}, (t) => { out += t; });
  return { code, out };
}
/** то, что замок сверяет у тяжёлых команд: всё, кроме результата прогона */
const findings = (text: string): unknown => {
  const d = JSON.parse(text) as Record<string, unknown>;
  return { status: d['status'], code: d['code'], meta: d['meta'], errors: d['errors'], warnings: d['warnings'] };
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'ops-examples-'));
  const workshop = (): SandboxNet => BUSINESS_TEMPLATES.find((t) => t.id === 'biz-workshop')!.make();
  const ws3 = workshop(); ws3.stations.find((s) => s.id === 'MAKE')!.servers = 3;
  const over: SandboxNet = { source: { lambda: 9, cv: 1, route: 'S1' }, stations: [{ id: 'S1', serviceMean: 0.2, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }] };
  writeFileSync(join(dir, 'ws.json'), exportSandbox(workshop()));
  writeFileSync(join(dir, 'ws3.json'), exportSandbox(ws3));
  writeFileSync(join(dir, 'over.json'), exportSandbox(over));
});
afterAll(() => { if (dir !== '') rmSync(dir, { recursive: true, force: true }); });

describe('Б-435: contract/examples/output — живой вывод CLI', () => {
  it('diff, readiness и оба отказа — бит-в-бит целиком', async () => {
    const cases: Array<[string, string[], number]> = [
      ['diff-workshop.json', ['diff', 'ws.json', 'ws3.json'], 0],
      ['readiness-workshop.json', ['readiness', 'ws.json'], 0],
      ['explain-overload-invalid.json', ['explain', 'over.json', ...RUN], 1],
      ['readiness-unreadable-error.json', ['readiness', 'nope.json'], 2],
    ];
    for (const [f, args, code] of cases) {
      const live = await cli(args);
      expect(live.code, f).toBe(code);
      expect(live.out, f).toBe(example(f));
    }
  }, 120_000);

  it('explain, compare, report — находки линтера, статус и meta бит-в-бит', async () => {
    const cases: Array<[string, string[]]> = [
      ['explain-workshop.json', ['explain', 'ws.json', ...RUN]],
      ['compare-workshop.json', ['compare', 'ws.json', 'ws3.json', ...RUN]],
      ['report-workshop.json', ['report', 'ws.json', ...RUN]],
    ];
    for (const [f, args] of cases) {
      const live = await cli(args);
      expect(live.code, f).toBe(0);
      expect(findings(live.out), f).toEqual(findings(example(f)));
    }
  }, 240_000);

  it('устаревшее не вернулось: мастерская L014 не даёт (Б-18 — перегруз ловит L006), в примерах его нет', () => {
    for (const f of ['explain-workshop.json', 'compare-workshop.json', 'report-workshop.json']) {
      expect(example(f), f).not.toContain('L014_LOAD_NOT_CHECKED');
    }
  });
});
