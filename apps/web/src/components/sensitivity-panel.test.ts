/**
 * WIRING OF THE "🌪 where the uncertainty comes from" PANEL.
 *
 * THE MEASUREMENT IT ALL STARTED WITH. A `throw` was inserted into
 * the bodies of six panels and the WHOLE suite was run (158 files / 3325 tests): exactly
 * one failed — `ExperimentPanel`. `SensitivityPanel` SURVIVED the mutant: no
 * test executed the component. Tornado numbers, variance shares, verdicts about
 * run noise and the "report on another window" badge lived in JSX — i.e. could silently
 * diverge from what the engine computed, and nobody would know.
 *
 * WHAT IS LOCKED HERE:
 *  1. the `SensitivityPanel` body REALLY executes (the base `throw` mutation dies);
 *  2. the pure `SensitivityView` prints EXACTLY the numbers and texts returned by
 *     `planTornado`/`runTornado`/`decomposeVariance`/`splitUncertainty`/
 *     `staleWindowNote` — not ones recomputed on the way.
 *
 * ⚠ Nested reports are taken from REAL functions, not from literals: a fake
 * would check a fake (the same technique as in `runlength-panel.test.ts`).
 *
 * ⚠ JSX is not written here on purpose: the runner collects only `apps/*∕src/**∕*.test.ts`
 * (`vitest.config.ts`), and a `.tsx` file would simply not run — the "proof"
 * would exist without ever having executed. So only `createElement`.
 */
import { describe, it, expect, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SensitivityPanel, SensitivityView } from './SensitivityPanel.js';
import {
  planTornado, runTornado, decomposeVariance, splitUncertainty,
  tornadoCaption, tornadoRowText, divergenceVerdict, uncertaintyVerdict,
  type SensRunCfg, type TornadoReport,
} from '../logic/sensitivity.js';
import { reportStaleNote } from '../logic/sensitivity-view.js';
import { staleWindowNote } from '../logic/window-freshness.js';
import { toNetworkCfg, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { replicate } from '@ops/core';

/**
 * A small scene with PROVENANCE where the answers DIVERGE — otherwise the panel
 * has nothing to check: its whole point is that "where it is slow" and "who is the source
 * of the spread" are different nodes.
 *
 *  • `A` — THE BOTTLENECK BY LEVEL: all items pass through it at ρ=0.7,
 *    the total waiting on it is the largest (measured: 8 995 against 4 921).
 *  • `RARE` — THE SOURCE OF SPREAD: 1 item in 100 gets there but stays long
 *    (τ=50, cv=2), and it takes 73 % of the outcome variance at half the level.
 *  • `B` gives a NEGATIVE share (−4.9 %) — a node that stabilises the outcome.
 *
 * STABILITY MEASUREMENT (not "a lucky seed"): on seeds 1, 7, 11, 42, 99 the decomposition
 * gives THE SAME — the source of spread is `RARE`, the bottleneck is `A`, three significant
 * levers out of three.
 *
 * The scene is NOT degenerate from the other side either: `A` has a finite buffer (a lever exists),
 * `B` and `RARE` have buffer ∞ (the levers are blocked), and the lever limit of 3 cuts off
 * the log-measured `B.tau` — otherwise the lists "do not move" and "not everything is counted"
 * would be empty, and their checks would mean nothing.
 */
function scene(): SandboxNet {
  return {
    source: { lambda: 1, cv: 1 },
    stations: [
      {
        id: 'A', label: 'приём',
        serviceMean: 0.7, serviceCv: 1, servers: 1, inputCap: 20,
        out: [{ to: 'RARE', prob: 0.01 }, { to: 'B', prob: 0.99 }],
      },
      {
        id: 'B', label: 'разбор',
        serviceMean: 0.5, serviceCv: 1, servers: 1,
        out: [{ to: SANDBOX_SINK, prob: 1 }],
      },
      {
        id: 'RARE', label: 'редкий и длинный',
        serviceMean: 50, serviceCv: 2, servers: 1,
        out: [{ to: SANDBOX_SINK, prob: 1 }],
      },
    ],
    provenance: {
      kind: 'log-import',
      records: 200,
      window: { from: 0, to: 200 },
      stations: [
        { id: 'A', logNode: 'A', records: 100, serviceMean: { value: 0.7, ci: { lo: 0.55, hi: 0.85 }, n: 100 } },
        { id: 'B', logNode: 'B', records: 100, serviceMean: { value: 0.5, ci: { lo: 0.30, hi: 0.70 }, n: 100 } },
      ],
      assumptions: [],
      diagnoses: [],
    },
  };
}

/** The lever limit is 3 — so that the measured `B.tau` is CUT OFF and lands in "not everything is counted". */
const CFG: SensRunCfg = { seed: 42, R: 4, warmup: 200, horizon: 6_000, metric: 'leadMean', maxParams: 3 };
const NET = scene();
const PLAN = planTornado(NET, CFG);
const REP = runTornado(NET, CFG);
const VD = decomposeVariance(REP.baseReps);
const SPLIT = splitUncertainty(NET, REP);
const WINDOW = { warmup: CFG.warmup, horizon: CFG.horizon };

interface ViewOpts {
  rep?: TornadoReport | null;
  plan?: typeof PLAN;
  staleNote?: string | null;
  vd?: typeof VD | null;
  split?: typeof SPLIT | null;
  busy?: boolean;
  msg?: string;
}

/** Renders exactly as `SensitivityPanel` assembles this View. */
function view(o: ViewOpts = {}): string {
  const rep = o.rep === undefined ? REP : o.rep;
  return renderToStaticMarkup(createElement(SensitivityView, {
    plan: o.plan ?? PLAN,
    staleNote: o.staleNote ?? null,
    seed: CFG.seed,
    warmup: CFG.warmup,
    horizon: CFG.horizon,
    metric: CFG.metric,
    shiftPct: 10,
    R: CFG.R,
    busy: o.busy ?? false,
    msg: o.msg ?? '',
    rep,
    vd: o.vd === undefined ? VD : o.vd,
    split: o.split === undefined ? SPLIT : o.split,
    onMetric: () => undefined,
    onShiftPct: () => undefined,
    onR: () => undefined,
    onRun: () => undefined,
  }));
}

/**
 * The content of ONE row — so that the number and the marker are checked IN THEIR OWN row,
 * not "somewhere on screen": `toContain` on the whole markup does not tell its own cell
 * from a neighbour's.
 */
function row(html: string, testid: string, close = '</tr>'): string {
  const i = html.indexOf(`data-testid="${testid}"`);
  expect(i).toBeGreaterThanOrEqual(0);
  const end = html.indexOf(close, i);
  expect(end).toBeGreaterThan(i);
  return html.slice(i, end);
}

/* ═══════════ 0. the scene took place ═══════════ */

describe('сцена замка не вырождена (иначе проверять было бы нечего)', () => {
  it('торнадо построено, лимит что-то отрезал, буферы заблокированы', () => {
    expect(REP.refusal).toBeUndefined();
    expect(REP.entries.length).toBe(3);
    expect(PLAN.dropped.length).toBeGreaterThan(0);
    expect(PLAN.blocked.length).toBeGreaterThan(0);
    expect(VD.note).toBeUndefined();
    expect(VD.shares.length).toBeGreaterThan(2);
    // the uncertainty split was REALLY computed and knows about the cut-off part
    expect(SPLIT.counted).toBeGreaterThan(0);
    expect(SPLIT.omitted.length).toBeGreaterThan(0);
  });

  it('🔴 «где долго» и «источник разброса» — РАЗНЫЕ узлы (иначе маркеры не различить)', () => {
    expect(VD.bottleneckNodeId).toBe('A');
    expect(VD.topVarianceNodeId).toBe('RARE');
    expect(VD.topVarianceNodeId).not.toBe(VD.bottleneckNodeId);
    // and the level and the share point in DIFFERENT directions — otherwise the divergence is imaginary
    const a = VD.shares.find((s) => s.nodeId === 'A')!;
    const rare = VD.shares.find((s) => s.nodeId === 'RARE')!;
    expect(a.delayContribution).toBeGreaterThan(rare.delayContribution);
    expect(rare.share).toBeGreaterThan(a.share);
  });
});

/* ═══════════ 1. the panel executes ═══════════ */

describe('🔴 базовое: тело панели РЕАЛЬНО исполняется', () => {
  it('SensitivityPanel рендерится и печатает свой заголовок', () => {
    const html = renderToStaticMarkup(createElement(SensitivityPanel));
    expect(html).toContain('🌪 Откуда неопределённость');
  });

  /**
   * A PROBE EXPLAINING THE SHAPE OF THE FILE: the panel is collapsed (`defaultOpen={false}`), and
   * `Panel` does not render children at all. A lock "through the panel" would check an empty
   * screen — so the numbers are checked on the pure View.
   */
  it('свёрнутая панель НЕ печатает ни одного числа отчёта', () => {
    const html = renderToStaticMarkup(createElement(SensitivityPanel));
    expect(html).not.toContain('sens-cost');
    expect(html).not.toContain('sens-intro');
  });

  /**
   * STORE → View WIRING. There is nothing to expand the panel with a click here (the
   * `node` environment, no DOM), so `Panel` is replaced by a shell that ALWAYS
   * draws children. Then the one thing that cannot be checked otherwise is visible: the panel
   * gives the View the LIVE run fields from the store and the plan computed from them — not
   * neighbouring numbers.
   */
  it('🔴 панель отдаёт View живое окно прогона и план, посчитанный по нему', async () => {
    vi.resetModules();
    vi.doMock('./Panel.js', () => ({
      Panel: ({ children }: { children: unknown }) => createElement('div', null, children as never),
    }));
    try {
      const mod = await import('./SensitivityPanel.js');
      const store = await import('../sandbox-store.js');
      const s = store.useSandboxStore.getState();
      const html = renderToStaticMarkup(createElement(mod.SensitivityPanel));
      expect(html).toContain('sens-intro');
      expect(html).toContain(`seed=${s.seed} · прогрев ${s.warmup} · окно ${s.horizon}`);
      // the scene is not degenerate: warm-up and horizon are DIFFERENT numbers, swapping them is visible
      expect(s.warmup).not.toBe(s.horizon);
      // the plan — from the network and window IN THE STORE, with the same lower bound on R as the panel
      const live = planTornado(s.net, {
        seed: s.seed, R: Math.max(2, s.replications), warmup: s.warmup, horizon: s.horizon, metric: 'leadMean',
      });
      expect(html).toContain(`${live.params.length} рычагов × 2 плеча + база = ${live.runs} прогонов`);
      // no report yet: neither the "another window" badge nor the outcome metric
      expect(html).not.toContain('sens-stale');
      expect(html).toContain('Метрика итога: —.');
    } finally {
      vi.doUnmock('./Panel.js');
      vi.resetModules();
    }
  });
});

/* ═══════════ 2. the "report on ANOTHER window" badge ═══════════ */

describe('🔴 плашка «отчёт посчитан на другом окне» доезжает до разметки', () => {
  const live = { warmup: 500, horizon: 9_000 };
  /** ⚠ through `reportStaleNote`, not past it: otherwise swapping its arguments would survive the lock */
  const note = reportStaleNote(REP, WINDOW, live);

  it('окна разошлись — предупреждение с ОБОИМИ окнами числами на экране', () => {
    expect(note).not.toBeNull();
    // the report snapshot is the first argument, the live window the second, and not the other way round
    expect(note).toBe(staleWindowNote(WINDOW, live));
    const html = view({ staleNote: note });
    expect(html).toContain('sens-stale');
    // verbatim what the pure module returned — no recomputation on the way
    expect(html).toContain(note!);
    // and both windows AS NUMBERS: "recompute" without numbers does not tell what changed
    expect(html).toContain(`прогрев ${CFG.warmup}, горизонт ${CFG.horizon}`);
    expect(html).toContain('прогрев 500, горизонт 9000');
  });

  it('окна совпали — предупреждения НЕТ (плашка на пустом месте обесценивает плашку по делу)', () => {
    expect(reportStaleNote(REP, WINDOW, WINDOW)).toBeNull();
    const html = view({ staleNote: reportStaleNote(REP, WINDOW, WINDOW) });
    expect(html).not.toContain('sens-stale');
    expect(html).not.toContain('ДРУГОМ окне');
  });

  it('отчёта ещё нет — сравнивать нечего, плашки нет даже при разных окнах', () => {
    expect(reportStaleNote(null, WINDOW, live)).toBeNull();
    const html = view({ rep: null, staleNote: reportStaleNote(null, WINDOW, live), vd: null, split: null });
    expect(html).not.toContain('sens-stale');
  });

  it('живое окно прогона напечатано в шапке — под ним и стоят числа отчёта', () => {
    expect(view()).toContain(`seed=${CFG.seed} · прогрев ${CFG.warmup} · окно ${CFG.horizon}`);
  });
});

/* ═══════════ 3. the run price — AS A NUMBER before the start ═══════════ */

describe('цена названа числом ДО запуска', () => {
  it('рычаги, прогоны и события — из плана, а не «на глаз»', () => {
    const html = view();
    expect(html).toContain('data-state="ok"');
    expect(html).toContain(`${PLAN.params.length} рычагов × 2 плеча + база = ${PLAN.runs} прогонов`);
    expect(html).toContain(`~${Math.round(PLAN.events).toLocaleString('ru-RU')} событий`);
    expect(html).toContain('вкладка замрёт примерно на');
  });

  /**
   * HOW LONG THE TAB WILL FREEZE — AS A NUMBER. The engine speed on this machine by
   * the block measurement (`sensitivity.test.ts`, "budget") is ≈1.8 million events/s; here
   * it is written AS A LITERAL on purpose: if the constant in the code drifts, the seconds on
   * screen diverge from the measurement, and the lock must see it.
   */
  it('секунды считаются из событий плана — обе ветки', () => {
    // a short run: "less than a second" is not rounded to "0 s" (that would read as "instant")
    expect(PLAN.events / 1_800_000).toBeLessThan(1);
    expect(view()).toContain('&lt;1 с'); // '<' is escaped in the markup
    // a long one: horizon ×10 — the same plan, one difference
    const slow = planTornado(NET, { ...CFG, horizon: CFG.horizon * 10 });
    expect(slow.refusal).toBeUndefined();
    const secs = Math.round(slow.events / 1_800_000);
    expect(secs).toBeGreaterThanOrEqual(2);
    const html = view({ plan: slow });
    expect(html).toContain(`${secs} с`);
    expect(html).not.toContain('&lt;1 с');
  });

  it('события округляются до целого — «189 031,5 события» не бывает', () => {
    // one difference from the standard scene: a fractional λ and an odd horizon give a fractional estimate
    const odd = planTornado({ ...NET, source: { ...NET.source, lambda: 0.5 } }, { ...CFG, R: 3, horizon: 6_001 });
    expect(Number.isInteger(odd.events)).toBe(false); // the scene is not degenerate
    const html = view({ plan: odd });
    expect(html).toContain(`~${Math.round(odd.events).toLocaleString('ru-RU')} событий`);
    expect(html).not.toContain(`~${odd.events.toLocaleString('ru-RU')} событий`);
  });

  it('🔴 отказ вытесняет цену и ГАСИТ кнопку — причина названа', () => {
    const bad = planTornado(NET, { ...CFG, R: 1 });
    expect(bad.refusal).toBeDefined();
    const html = view({ plan: bad });
    expect(html).toContain('data-state="refused"');
    expect(html).toContain('⛔ Торнадо не запускается.');
    expect(html).toContain(bad.refusal!);
    expect(html).not.toContain('× 2 плеча + база');
    expect(html).toContain('disabled');
  });

  it('пока считаем — кнопка отключена и сообщение видно', () => {
    const html = view({ busy: true, msg: '76 прогонов движка — считаю, вкладка замрёт…' });
    expect(html).toContain('…считаю');
    expect(html).toContain('disabled');
    expect(html).toContain('76 прогонов движка');
    expect(view()).not.toContain('disabled');
  });

  it('заблокированные и отрезанные рычаги названы с причиной, а не выброшены в тишину', () => {
    const html = view();
    expect(html).toContain(`Не двигаются (${PLAN.blocked.length}):`);
    expect(html).toContain(PLAN.blocked[0]!.blocked!);
    expect(html).toContain(`⚠ Отрезаны лимитом рычагов (${PLAN.dropped.length}):`);
    expect(html).toContain(PLAN.dropped[0]!.label);
  });
});

/* ═══════════ 4. tornado ═══════════ */

describe('🔴 торнадо печатает ИЗМЕРЕННЫЕ числа', () => {
  const html = view();

  it('подпись — дословно из модуля (без неё рейтинг не имеет смысла)', () => {
    expect(html).toContain(tornadoCaption(REP));
    expect(html).toContain('sens-tornado');
  });

  it('у КАЖДОЙ полосы своё число эластичности и своя строка разбора', () => {
    for (const e of REP.entries) {
      expect(html).toContain(`>${e.elasticity.toFixed(2)}<`);
      expect(html).toContain(tornadoRowText(e));
    }
  });

  it('верхний рычаг занимает полуось целиком, остальные — пропорционально |E|', () => {
    const top = REP.entries[0]!;
    const max = Math.max(...REP.entries.map((e) => Math.abs(e.elasticity)));
    expect(Math.abs(top.elasticity)).toBeCloseTo(max, 12);
    expect(html).toContain('width:50.00%');
    const second = REP.entries[1]!;
    expect(html).toContain(`width:${((Math.abs(second.elasticity) / max) * 50).toFixed(2)}%`);
    // the scene is not degenerate: the bars have DIFFERENT lengths, otherwise the width check is empty
    expect(Math.abs(second.elasticity)).toBeLessThan(max);
  });

  it('заливка полосы соответствует значимости (а не наоборот)', () => {
    const sig = REP.entries.filter((e) => e.significant).length;
    expect(sig).toBeGreaterThan(0);
    expect(html.split('var(--s1)').length - 1).toBe(sig);
  });

  it('🔴 знак читается ГЕОМЕТРИЕЙ: отрицательная полоса уходит ВЛЕВО от нуля', () => {
    // a scene with ONE difference: the same report, the top lever has its sign flipped
    const flipped: TornadoReport = {
      ...REP,
      entries: REP.entries.map((e, i) => (i === 0 ? { ...e, elasticity: -e.elasticity } : e)),
    };
    expect(REP.entries.every((e) => e.elasticity > 0)).toBe(true);
    expect(html).not.toContain('right:50%');
    expect(view({ rep: flipped })).toContain('right:50%');
  });
});

/* ═══════════ 5. variance decomposition ═══════════ */

describe('🔴 разложение дисперсии: три ответа НЕ путаются', () => {
  const html = view();

  it('вердикт о расхождении — дословно из модуля', () => {
    expect(html).toContain(divergenceVerdict(VD, REP));
  });

  it('доли, уровни, суммарное ожидание и число репликаций — из разложения', () => {
    for (const s of VD.shares) {
      const r = row(html, `sens-var-${s.nodeId}`);
      expect(r).toContain(`${(s.share * 100).toFixed(1)} %`);
      expect(r).toContain(s.meanLevel.toFixed(3));
      // Σ of waiting — AS AN INTEGER: fractions of a second in a sum over the window decide nothing
      if (Number.isFinite(s.delayContribution)) expect(r).toContain(`>${s.delayContribution.toFixed(0)}<`);
    }
    expect(html).toContain(`Ковариации оценены по ${VD.R} репликациям.`);
  });

  it('🔴 маркеры стоят В СВОИХ строках: «источник разброса» ≠ «где долго»', () => {
    expect(VD.topVarianceNodeId).not.toBeNull();
    expect(VD.bottleneckNodeId).not.toBeNull();
    expect(VD.topVarianceNodeId).not.toBe(VD.bottleneckNodeId);
    expect(row(html, `sens-var-${VD.topVarianceNodeId!}`)).toContain('← источник разброса');
    expect(row(html, `sens-var-${VD.bottleneckNodeId!}`)).toContain('← где долго');
    // and NOT the other way round: a marker in another's row is exactly the substitution the panel was written against
    expect(row(html, `sens-var-${VD.topVarianceNodeId!}`)).not.toContain('← где долго');
    expect(row(html, `sens-var-${VD.bottleneckNodeId!}`)).not.toContain('← источник разброса');
    // the residual has no total-waiting identity by construction — a dash, not 0
    expect(row(html, 'sens-var-(остаток)')).toContain('>—<');
  });

  /**
   * THE SECOND CONJUNCT OF THE CONDITION. A badge instead of the table is due ONLY when
   * there are no rows at all. On a deterministic scene (D/D/1) the outcome variance is
   * zero: the `note` EXISTS, and the rows exist too — the badge must not swallow them,
   * while the cause is still named aloud by the divergence verdict.
   */
  it('дисперсия нулевая: причина названа, но строки НЕ съедены', () => {
    const flat = decomposeVariance(replicate(
      toNetworkCfg({
        source: { lambda: 1, cv: 0 },
        stations: [{ id: 'D', serviceMean: 0.5, serviceCv: 0, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      }),
      { seed: 42, R: 4, warmup: 100, horizon: 2_000 },
    ));
    expect(flat.note).toBeDefined();
    expect(flat.shares.length).toBeGreaterThan(0);
    const html2 = view({ vd: flat });
    expect(html2).toContain('sens-var-table');
    expect(html2).not.toContain('sens-var-note');
    expect(html2).toContain(divergenceVerdict(flat, REP));
    expect(html2).toContain(flat.note!);
    // ⚠ the label under the table names the NUMBER OF REPLICATIONS, not the number of rows:
    //   on the standard scene they coincide (4 and 4), here they do not (4 against 2)
    expect(flat.shares.length).not.toBe(flat.R);
    expect(html2).toContain(`Ковариации оценены по ${flat.R} репликациям.`);
  });

  it('разложения нет — на экране ПРИЧИНА, а не пустая таблица', () => {
    const none = decomposeVariance([]);
    expect(none.note).toBeDefined();
    const html2 = view({ vd: none });
    expect(html2).toContain('sens-var-note');
    expect(html2).toContain(none.note!);
    expect(html2).not.toContain('sens-var-table');
  });
});

/* ═══════════ 6. run noise against parameter uncertainty ═══════════ */

describe('🔴 разделение неопределённости доезжает до экрана целиком', () => {
  const html = view();

  it('вердикт — дословно из модуля', () => {
    expect(html).toContain(uncertaintyVerdict(SPLIT));
  });

  it('в таблице только ИЗМЕРЕННЫЕ рычаги, и у них свои три числа', () => {
    const measured = SPLIT.terms.filter((t) => Number.isFinite(t.contribution));
    expect(measured.length).toBeGreaterThan(0);
    for (const t of measured) {
      const r = row(html, `sens-term-${t.paramId}`);
      expect(r).toContain(t.elasticity.toFixed(2));
      expect(r).toContain(`${(t.relSe * 100).toFixed(1)} %`);
      expect(r).toContain(`${(t.contribution * 100).toFixed(1)} %`);
    }
    // a lever without a measurement does NOT get into the table: a row of dashes would read as "measured 0"
    const unmeasured = SPLIT.terms.filter((t) => !Number.isFinite(t.contribution));
    expect(unmeasured.length).toBeGreaterThan(0);
    for (const t of unmeasured) expect(html).not.toContain(`sens-term-${t.paramId}`);
  });

  it('🔴 отсечённое НАЗВАНО: ±X — нижняя граница, а не полный ответ', () => {
    expect(html).toContain(`⚠ Неточность известна, но в сумму НЕ вошли (${SPLIT.omitted.length}):`);
    for (const o of SPLIT.omitted) {
      const li = row(html, `sens-omit-${o.paramId}`, '</li>');
      expect(li).toContain(o.label);
      expect(li).toContain(`SE замера ${(o.relSe * 100).toFixed(1)} %`);
      expect(li).toContain(o.reason);
    }
  });

  it('отсекать было нечего — плашки «учтено не всё» НЕТ', () => {
    const clean = splitUncertainty(NET, { ...REP, dropped: [], blocked: [] });
    expect(clean.omitted.length).toBe(0);
    expect(view({ split: clean })).not.toContain('sens-omitted');
  });
});

/* ═══════════ 7. refusal and tail ═══════════ */

describe('отказ торнадо и метрика итога', () => {
  it('🔴 отказавший отчёт печатает ПРИЧИНУ и ни одной таблицы', () => {
    const refused = runTornado(NET, { ...CFG, R: 1 });
    expect(refused.refusal).toBeDefined();
    const html = view({ rep: refused, vd: null, split: null });
    expect(html).toContain('sens-refusal');
    expect(html).toContain(tornadoCaption(refused));
    expect(html).not.toContain('sens-tornado');
    expect(html).not.toContain('sens-var-table');
  });

  it('метрика итога — из отчёта; отчёта нет — прочерк, а не выдуманный ноль', () => {
    expect(view()).toContain(`Метрика итога: ${REP.baseMean.toFixed(3)}.`);
    expect(view({ rep: null, vd: null, split: null })).toContain('Метрика итога: —.');
  });
});

// numbers without a usable uncertainty — as a separate list on screen, not only in the verdict line
describe('список «неточность не посчитана»', () => {
  it('сдвиги и «на замере» без точности — на экране; без них блока нет', () => {
    expect(view()).not.toContain('data-testid="sens-gaps"');
    const html = view({ split: { ...SPLIT, shifted: [{ paramId: 'A.servers', label: 'приборы A', lo: 1, hi: 3, value: 1, inTornado: false }], unsized: [{ paramId: 'B.tau', label: 'τ B' }] } });
    expect(html).toContain('data-testid="sens-gaps"');
    expect(html).toContain('⚠ Неточность не посчитана — в сумму НЕ вошли (2):');
    expect(html).toMatch(/data-testid="sens-gap-A.servers">приборы A — число 1[.,]00, вилка 1[.,]00…3[.,]00, не в торнадо: вилка не вокруг числа/);
    expect(html).toMatch(/data-testid="sens-gap-B.tau">τ B — на замере, но точность неизвестна/);
  });
});
