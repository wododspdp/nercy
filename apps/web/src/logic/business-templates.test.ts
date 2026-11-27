/**
 * Матрица «любой бизнес»: каждая бизнес-заготовка проходит путь фаундера в Проектировщике — проверка до прогона,
 * прогон стора, итог словами, допущения, оценка по формуле, вариант (сравнение), отчёт на страницу. Строка на бизнес
 * печатается; любая поломка — красный тест с именем бизнеса и шагом.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { BUSINESS_TEMPLATES } from './business-templates.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSandbox, analyticOverlay, exportSandbox, importSandbox, SANDBOX_PRESETS, type SandboxNet } from './sandbox.js';
import { assumptionsOf, assumptionCounts } from './assumptions.js';
import { systemHeadline, whyWait } from './system-headline.js';
import { onePagerFromRun } from './onepager-run.js';
import { onePagerMarkdown } from './onepager.js';
import { scenarioReport } from './scenarios.js';
import { DEFAULT_ECONOMICS } from './economics.js';
import { useSandboxStore } from '../sandbox-store.js';
import { balanceReport } from './balance.js';

const RUN = { warmup: 168, horizon: 168 * 6, replications: 3 };

/** Вариант «на одного человека / прибор больше» на самом загруженном шаге со своими людьми; у пула — человек-копия. */
function plusOne(net: SandboxNet): SandboxNet {
  const own = net.stations.filter((s) => s.staffedBy !== 'pool');
  const pool = net.resources ?? [];
  if (pool.length > 0) {
    const r = pool[0]!;
    return { ...net, resources: [...pool, { ...r, id: `${r.id}_x`, label: `${r.label ?? r.id} (ещё один)` }] };
  }
  const busiest = own.reduce((a, s) => (s.serviceMean / s.servers > a.serviceMean / a.servers ? s : a));
  return {
    ...net,
    stations: net.stations.map((s) => (s.id !== busiest.id ? s : s.staffing !== undefined
      ? { ...s, staffing: { ...s.staffing, steps: s.staffing.steps.map((x) => ({ ...x, servers: x.servers > 0 ? x.servers + 1 : 0 })) } }
      : { ...s, servers: s.servers + 1 })),
  };
}

const lines: string[] = [];

describe('🔴 матрица «любой бизнес»: путь фаундера на каждой заготовке', () => {
  beforeEach(() => useSandboxStore.getState().reset());

  for (const t of BUSINESS_TEMPLATES) {
    it(`${t.label}`, async () => {
      const net = t.make();
      // 1. проверка до прогона
      const errors = validateSandbox(net, { horizon: RUN.horizon, replications: RUN.replications }).filter((i) => i.severity === 'error').map((i) => i.text);
      expect(errors, `${t.id}: ошибки до прогона`).toEqual([]);
      // файл: экспорт → импорт — та же сеть
      expect(importSandbox(exportSandbox(net)).net.stations.length).toBe(net.stations.length);
      // 2. прогон стора
      useSandboxStore.setState({ net, ...RUN });
      await useSandboxStore.getState().run();
      const s = useSandboxStore.getState();
      expect(s.result, `${t.id}: прогон не дал результата: ${s.message}`).not.toBeNull();
      const r = s.result!;
      expect(r.ctx.reps.every((x) => x.departures > 0), `${t.id}: никто не дошёл до выхода`).toBe(true);
      // 2а. КАЛЬКУЛЯТОРНАЯ ПРОВЕРКА: законы, верные при любых вводных (поток, Литтл системы и шагов, размещение
      // незавершёнки, сохранение по классам). Ни одного 🔴; поток и Литтл системы — сработали, а не «неприменимо»
      const bal = balanceReport(net, r.ctx.reps);
      const failed = bal.all.filter((c) => c.status === 'fail').map((c) => `${c.title}: ${c.text}`);
      expect(failed, `${t.id}: нарушен закон`).toEqual([]);
      expect(bal.flow.status, `${t.id}: закон потока не сработал — ${bal.flow.text}`).not.toBe('n/a');
      expect(bal.little.status, `${t.id}: Литтл системы не сработал — ${bal.little.text}`).not.toBe('n/a');
      const lawsOk = bal.all.filter((c) => c.status === 'ok').length;
      // 3. итог словами
      const h = systemHeadline(r, net, r.agreement.bySeries ?? null);
      expect(h.unitKnown, `${t.id}: единица времени`).toBe(true);
      expect(h.lines.length).toBeGreaterThanOrEqual(3);
      const why = whyWait(r.perStation);
      // 4. допущения: числа заготовки названы примерными
      const counts = assumptionCounts(assumptionsOf(net, DEFAULT_ECONOMICS));
      expect(counts.assumed, `${t.id}: числа заготовки не помечены`).toBeGreaterThan(0);
      // 5. оценка по формуле — не падает (может честно отказаться)
      expect(() => analyticOverlay(net)).not.toThrow();
      // 6. вариант «+1»: сравнение считается
      const rep = scenarioReport(
        [{ id: 'a', label: 'Как есть', net, baseline: true }, { id: 'b', label: '+1', net: plusOne(net) }],
        { seed: 7, R: 3, ...RUN, metric: 'leadP95' },
      );
      expect(rep.rows.find((x) => x.id === 'b')!.verdict, `${t.id}: вариант не прогнан`).not.toBe('not-run');
      // 7. отчёт на страницу: без цен сумм нет, условности первыми
      const md = onePagerMarkdown(onePagerFromRun({ net, result: r, economics: DEFAULT_ECONOMICS, decision: null, run: { seed: s.seed, ...RUN }, title: t.label, date: 'д', anonymize: true }));
      expect(md).toContain('Свои цены не заданы');
      expect(md.indexOf('Что в цифрах условно')).toBeLessThan(md.indexOf('Главное'));
      const p95 = r.leadDist.p95;
      const b = rep.rows.find((x) => x.id === 'b')!;
      lines.push(`${t.label}: законы ${lawsOk}/${bal.all.length} ok (поток ${bal.flow.status}, Литтл ${bal.little.status}); p95 ${p95.toFixed(1)} ч; ${why?.value ?? 'причины ожидания не замерены'}; «+1» → ${b.verdict} (${rep.rows[0]!.mean.toFixed(1)} → ${b.mean.toFixed(1)}); допущений условно ${counts.assumed}, без метки ${counts.unmarked}`);
    }, 120_000);
  }

  it('сводка матрицы', () => {
    // eslint-disable-next-line no-console
    console.log(['', 'МАТРИЦА «ЛЮБОЙ БИЗНЕС»', ...lines].join('\n'));
    expect(lines.length).toBe(BUSINESS_TEMPLATES.length);
  });
});

describe('Ж1: заготовка загружается как пресет', () => {
  it('стор: загрузка ставит сеть заготовки, единицу «ч» и честное сообщение; черновые — не загружаются', async () => {
    const { DRAFT_TEMPLATES } = await import('./business-templates.js');
    useSandboxStore.getState().reset();
    (globalThis as { confirm?: () => boolean }).confirm = () => true;
    useSandboxStore.getState().applyPreset('biz-workshop');
    const s = useSandboxStore.getState();
    expect(s.net.stations.map((x) => x.id)).toEqual(['ORD', 'MAKE', 'QC', 'PACK']);
    expect(s.net.costs?.unitsPerWeek).toBe(168);
    expect(s.message).toContain('Заготовка «Мастерская, производство» загружена');
    expect(s.message).toContain('подмени их данными клиента');
    const before = useSandboxStore.getState().net;
    useSandboxStore.getState().applyPreset(DRAFT_TEMPLATES[0]!.id);
    expect(useSandboxStore.getState().net).toBe(before);
    // Б-322: не молча — отказ с причиной черновика (сообщение стора — в шапке UI, `appbar__status`)
    const { DRAFT_WHY } = await import('./business-templates.js');
    expect(useSandboxStore.getState().message).toBe(`⛔ Заготовка «${DRAFT_TEMPLATES[0]!.id}» — черновик, не загружена: ${DRAFT_WHY[DRAFT_TEMPLATES[0]!.id]}.`);
    useSandboxStore.getState().applyPreset('нет-такой');
    expect(useSandboxStore.getState().net).toBe(before);
    expect(useSandboxStore.getState().message).toBe('⛔ Заготовки или пресета «нет-такой» нет — ничего не загружено.');
    // учебный пресет по-прежнему грузится (отказ — только по неизвестному id)
    useSandboxStore.getState().applyPreset(SANDBOX_PRESETS[0]!.id);
    expect(useSandboxStore.getState().message).toBe(`⚙ Пресет «${SANDBOX_PRESETS[0]!.label}» загружен.`);
    const panel = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'components', 'SandboxPanel.tsx'), 'utf-8');
    expect(panel).toContain('<span className="status appbar__status">{message}</span>');
    // П8: кафе сверено по известному ответу и прошло замок точности (`business-templates-p8.test.ts`) — в проверенных; банк — с Б-320
    expect(BUSINESS_TEMPLATES.map((t) => t.id)).toEqual(['biz-clinic', 'biz-workshop', 'biz-warehouse', 'biz-cafe', 'biz-bank']);
  });
});
