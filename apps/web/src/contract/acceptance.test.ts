/**
 * Acceptance: an agent builds the "clinic" from scratch from a text and a data package, ONLY through the CLI.
 *
 * The agent's input — `contract/acceptance/clinic/description.md` + `data/measurements.json`. The recorded agent path —
 * `scenario.json` (CLI commands in order) and the `steps/*.json` packages the agent wrote. The test runs every
 * command through `opsMain` (the same entry as `pnpm ops …`) and checks the exit code and the envelope.
 *
 * The main lock: the model the agent built from the text and measurements is bit for bit the built-in "clinic" template
 * (`biz-clinic`): the same engine config hash. Marks come from measurements (the core is not "conditional": readiness is confident).
 *
 * What the test does NOT prove: that a fresh agent without hints will walk this path by itself — the path was recorded once (Claude in
 * the agent role). Proven: the path exists entirely in the CLI, every step gives a machine answer with a code.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashNetwork } from '@ops/core';
import { importSandbox, toNetworkCfg, type SandboxNet } from '../logic/sandbox.js';
import { markedNumber, markStale } from '../logic/param-marks.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { unmigrate, type ModelPackage } from './migrate.js';
import { checkPackageShape } from './validate.js';
import { opsMain } from '../cli/ops-run.js';

const A = fileURLToPath(new URL('../../../../contract/acceptance/clinic/', import.meta.url)).replace(/[\\/]$/, '');

interface Step { why: string; argv: string[]; expect: { exit: number; status?: string; errorCodes?: string[]; confident?: boolean; bottleneck?: string; trailOn?: string } }

describe('П1.8: приёмка — клиника только через CLI', () => {
  it('пакеты агента — по схеме контракта; собранная модель = заготовка «клиника» бит-в-бит', () => {
    const fixed = JSON.parse(readFileSync(join(A, 'steps', '02-fixed.json'), 'utf8')) as ModelPackage;
    for (const f of ['01-draft.json', '02-fixed.json']) {
      const r = checkPackageShape(JSON.parse(readFileSync(join(A, 'steps', f), 'utf8')));
      expect(r.ok, `${f}: ${JSON.stringify(r)}`).toBe(true);
    }
    const tpl = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-clinic')!.make();
    expect(hashNetwork(toNetworkCfg(unmigrate(fixed).net))).toBe(hashNetwork(toNetworkCfg(tpl)));
  });

  it('СЛЕПОЙ агент (21.11, без доступа к steps/ и заготовке) собрал ту же модель: отличия — только законные', () => {
    // blind/clinic.json — the package of a fresh agent that had only the description, the measurements, the recipes and the CLI.
    // Legitimate differences: an explicit entry = the first step (the same by default), the measurement point of appointment waiting (the owner's
    // question — "how long do they wait after the appointment time"), the words in a branch label. Everything else — numbers, steps, shifts, profile,
    // lateness, shares — is the template bit for bit.
    const blind = JSON.parse(readFileSync(join(A, 'blind', 'clinic.json'), 'utf8')) as ModelPackage;
    expect(checkPackageShape(blind).ok).toBe(true);
    const norm = (n0: SandboxNet): SandboxNet => {
      const n = structuredClone(n0);
      if (n.source.route === n.stations[0]!.id) delete n.source.route;
      if (n.source.appointment !== undefined) delete n.source.appointment.measureAt;
      for (const s of n.stations) for (const e of s.out) delete e.tag;
      return n;
    };
    const b = unmigrate(blind).net;
    expect(b.source.appointment?.measureAt, 'отличие, ради которого нормализуем, на месте').toBeDefined();
    const tpl = BUSINESS_TEMPLATES.find((t) => t.id === 'biz-clinic')!.make();
    expect(hashNetwork(toNetworkCfg(norm(b)))).toBe(hashNetwork(toNetworkCfg(norm(tpl))));
  });

  it('метка пакета привязана к своему числу: без предупреждения «метки без своего числа»; λ при профиле — не устарела', () => {
    for (const f of ['steps/02-fixed.json', 'blind/clinic.json']) {
      const pkg = JSON.parse(readFileSync(join(A, f), 'utf8')) as ModelPackage;
      const imp = importSandbox(JSON.stringify(unmigrate(pkg)));
      expect(imp.warnings.filter((w) => w.includes('без своего числа')), f).toEqual([]);
      expect(imp.net.params!['source.lambda']!.at, f).toBe(markedNumber(imp.net, 'source.lambda'));
      expect(markStale(imp.net, 'source.lambda'), f).toBe(false);
    }
    // the model number does not match the mark value — no binding, the warning stays
    const bad = JSON.parse(readFileSync(join(A, 'steps', '02-fixed.json'), 'utf8')) as ModelPackage;
    (bad.parameters['DOC.serviceMean']!.value as { value: number }).value = 0.5;
    const imp = importSandbox(JSON.stringify(unmigrate(bad)));
    expect(imp.warnings.some((w) => w.includes('без своего числа') && w.includes('DOC.serviceMean'))).toBe(true);
  });

  it('сценарий: каждая команда — свой код выхода и конверт', async () => {
    const out = mkdtempSync(join(tmpdir(), 'ops-acc-'));
    try {
      const sc = JSON.parse(readFileSync(join(A, 'scenario.json'), 'utf8')) as { steps: Step[] };
      expect(sc.steps.length).toBeGreaterThanOrEqual(8);
      for (const [k, s] of sc.steps.entries()) {
        const argv = s.argv.map((x) => x.replace('{A}', A).replace('{OUT}', out));
        let stdout = '';
        const logs: string[] = [];
        const code = await opsMain(argv, (l) => logs.push(l), (t) => { stdout += t; });
        const tag = `шаг ${k + 1} (${s.argv[0]}: ${s.why})`;
        expect(code, `${tag}\n${logs.join('\n')}`).toBe(s.expect.exit);
        if (s.expect.status === undefined) continue;
        const doc = JSON.parse(stdout) as { status: string; errors: Array<{ code: string }>; result?: Record<string, unknown> };
        expect(doc.status, tag).toBe(s.expect.status);
        if (s.expect.errorCodes !== undefined) expect([...new Set(doc.errors.map((e) => e.code))].sort(), tag).toEqual(s.expect.errorCodes);
        if (s.expect.confident !== undefined) expect(doc.result!['confident'], tag).toBe(s.expect.confident);
        if (s.expect.bottleneck !== undefined) expect((doc.result!['bottleneck'] as { id: string }).id, tag).toBe(s.expect.bottleneck);
        if (s.expect.trailOn !== undefined) {
          const label = (doc.result!['labels'] as Record<string, { trail?: Array<{ step: string; from: number; to: number }> }>)[s.expect.trailOn]!;
          expect(label.trail?.map((e) => [e.step, e.from, e.to]), tag).toEqual([['variant', 0.4, 0.35]]);
        }
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 600_000);
});
