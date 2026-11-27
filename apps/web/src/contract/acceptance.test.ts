/**
 * П1 шаг 1.8 — приёмка П1: агент ТОЛЬКО через CLI собирает «клинику» с нуля по тексту и пакету данных.
 *
 * Вход агента — `contract/acceptance/clinic/description.md` + `data/measurements.json`. Записанный путь агента —
 * `scenario.json` (команды CLI по порядку) и пакеты `steps/*.json`, которые агент написал. Тест прогоняет каждую
 * команду через `opsMain` (тот же вход, что `pnpm ops …`) и сверяет код выхода и конверт.
 *
 * Главный замок: модель, собранная агентом из текста и замеров, — бит-в-бит встроенная заготовка «клиника»
 * (`biz-clinic`): тот же хэш конфигурации движка. Метки — из замеров (не «условно» у ядра: readiness уверен).
 *
 * Чего тест НЕ доказывает: что свежий агент без подсказок пройдёт этот путь сам — путь записан один раз (Claude в
 * роли агента, 21.11.2026). Доказано: путь существует целиком в CLI, каждый шаг даёт машинный ответ с кодом.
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
    // blind/clinic.json — пакет свежего агента, которому были доступны лишь описание, замеры, рецепты и CLI.
    // Законные отличия: явный вход = первый шаг (то же по умолчанию), точка замера ожидания записи (вопрос владельца —
    // «сколько ждут после времени записи»), слова в подписи ветки. Всё прочее — числа, шаги, смены, профиль,
    // опоздания, доли — бит-в-бит заготовка.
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
    // число модели не совпадает со значением метки — привязки нет, предупреждение остаётся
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
