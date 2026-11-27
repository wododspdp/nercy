/**
 * "A law that was written and never called."
 *
 * WHAT HAPPENED. `wipPlacementCheck` (78 lines) existed, was described as
 * the one "that catches phantom work in progress" — and was NOT
 * CALLED ANYWHERE: the only occurrence of the name in the whole repository was its
 * own definition. The panel was assembled without it and so did not work
 * as a detector exactly where it promised to.
 *
 * WHY THIS WAS NOT CAUGHT. The earlier "detector test" mutated the `RunResult` OBJECT
 * (`{...r, abandoned: 0}`), not the engine. It catches a corrupted counter; a corrupted
 * occupancy integral on a scene with losses — no, because at `lost > 0`
 * the full form of Little is replaced by the one-sided `L ≥ λ·W`, which is MONOTONE IN
 * THE WRONG DIRECTION: inflating `L` never violates it.
 *
 * MEASURED BY MUTATING THE ENGINE (not the object!) — scene NET_PATIENCE, seed 42, R=3,
 * mutation in `abandonEntity`: `totalInSystem--` removed.
 *
 * | | honest engine | mutant |
 * |---|---|---|
 * | `Lsystem` | 1.205 / 1.228 / 1.218 | 1380.483 / 1322.278 / 1346.537 |
 * | panel headline BEFORE the fix | "Matched 1 of 4" | "Matched 1 of 4" — 🔴 NO |
 * | panel headline AFTER | "Matched 2 of 5" | "🔴 THE MODEL CONTRADICTS ITSELF: 1 of 5" |
 * | `wip-placement` row | ✅ residual 0.00 % | 🔴 residual 99.91 % |
 *
 * The locks below hold TWO different things, and both are needed:
 *   1) WIRING — the law is in the report and reaches the screen (catches a relapse of
 *      "written but not called"; exactly this lock was missing);
 *   2) LOGIC — the law itself tells phantom WIP from a healthy scene.
 * Lock (2) distorts the result object DELIBERATELY: it checks the function and does not
 * prove the requirement. Only an engine mutation proves it; its numbers are above.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import type { RunResult } from '@ops/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { toNetworkCfg } from './sandbox.js';
import type { SandboxNet } from './sandbox.js';
import { balanceReport } from './balance.js';
import { BalancePanel, BalanceView } from '../components/BalancePanel.js';
import { useSandboxStore } from '../sandbox-store.js';

/** React escapes text — compare with the escaped form. */
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

/** patience: some jobs leave without being served — a scene WITH LOSSES, where Little is blind. */
const NET_PATIENCE: SandboxNet = {
  source: { lambda: 0.95, cv: 1, patienceMean: 2 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};

function run(net: SandboxNet, R = 3): RunResult[] {
  const cfg = toNetworkCfg(net);
  const out: RunResult[] = [];
  for (let r = 0; r < R; r++) {
    out.push(simulate(cfg, { seed: 42, replication: r, warmup: 1000, horizon: 9000 }));
  }
  return out;
}

describe('Ф51-Б4 проводка: закон размещения WIP доезжает до отчёта и до экрана', () => {
  it('входит в balanceReport — и как поле, и в общий список', () => {
    const rep = balanceReport(NET_PATIENCE, run(NET_PATIENCE));
    expect(rep.wip.id).toBe('wip-placement');
    expect(rep.all.map((c) => c.id)).toContain('wip-placement');
    // "in the list" also means "counted in the headline": 🔴/✅ are taken from `all`
    expect(rep.all.length).toBe(new Set(rep.all.map((c) => c.id)).size);
  });

  /**
   * THIS LOCK USED TO BE BLIND. It counted occurrences of the substring `rep.wip` in the panel's
   * SOURCE — both `{false && <LawRow c={rep.wip} />}` and a commented-out line
   * gave a count of 1 and GREEN. Only complete removal of the name was caught.
   *
   * Now the panel is RENDERED (`renderToStaticMarkup`; the `node` environment
   * allows it), and we check that the verdict and the denominator reach the markup
   * VERBATIM. The mutation `{false && …}` now goes red: the text is absent from the output.
   */
  it('панель РЕНДЕРИТ эту строку — вердикт и знаменатель есть в разметке', () => {
    const rep = balanceReport(NET_PATIENCE, run(NET_PATIENCE));
    expect(rep.wip.id).toBe('wip-placement');
    expect(rep.wip.text.length).toBeGreaterThan(40); // there is something that could fail to arrive

    const html = renderToStaticMarkup(createElement(BalanceView, { rep }));
    // the verdict text VERBATIM, not "the panel drew something"
    expect(html).toContain(escapeHtml(rep.wip.title));
    expect(html).toContain(escapeHtml(rep.wip.text));
    expect(html).toContain(escapeHtml(rep.wip.basis));
    // neighbouring rows are in place — so the lock does not confuse "no row" with "an empty panel"
    expect(html).toContain(escapeHtml(rep.little.title));
    expect(html).toContain(escapeHtml(rep.flow.title));
    expect(html).toContain(escapeHtml(rep.headline));
    // and the coverage andon arrives as well
    expect(html).toContain(escapeHtml(rep.andon[0]!));
  });

  /**
   * THE FIRST VERSION OF THIS LOCK SURVIVED A MUTATION. It looked for the label substrings (margin and
   * residual) in the WHOLE output — and the margin word also occurs in the verdict text
   * ("Weakened form… ✅ (margin 18.17%)"). The mutation "the panel prints the label
   * as a constant" left the test green. Now labels are taken from THE VERY
   * badge with the number and compared with each row's `gapKind` in order.
   */
  it('ярлык числа берётся из вердикта, а не зашит в разметку', () => {
    const rep = balanceReport(NET_PATIENCE, run(NET_PATIENCE));
    const html = renderToStaticMarkup(createElement(BalanceView, { rep }));
    // the scene is not degenerate: the labels on it are DIFFERENT, otherwise the lock distinguishes nothing
    const kinds = rep.all.map((c) => c.gapKind);
    expect(new Set(kinds).size).toBe(2);
    expect(rep.little.gapKind).toBe('запас');

    const плашки = [...html.matchAll(/white-space:nowrap">([^< ]+) /g)].map((m) => m[1]!);
    expect(плашки).toHaveLength(rep.all.length);
    expect(плашки).toEqual(kinds);
  });

  it('store доносит отчёт до панели: реальный прогон конструктора не падает', async () => {
    useSandboxStore.getState().reset();
    await useSandboxStore.getState().run();
    const s = useSandboxStore.getState();
    const rep = balanceReport(s.net, s.result!.reps);
    expect(rep.all.length).toBeGreaterThan(3);
    expect(rep.wip.status).not.toBe('n/a');
    expect(renderToStaticMarkup(createElement(BalancePanel)).length).toBeGreaterThan(100);
  });

  it('шапка считает ПЯТЬ проверок на этой сцене, а не четыре', () => {
    const rep = balanceReport(NET_PATIENCE, run(NET_PATIENCE));
    expect(rep.all.length).toBe(5);
    expect(rep.headline).toContain('из 5');
  });
});

describe('Ф51-Б4 логика: закон отличает фантомный WIP от здоровой сцены', () => {
  it('честный прогон со ЗНАЧИТЕЛЬНЫМИ потерями — сходится (потери его не ослепляют)', () => {
    const reps = run(NET_PATIENCE);
    const rep = balanceReport(NET_PATIENCE, reps);
    // the scene must NOT be degenerate: losses are real, otherwise the lock means nothing
    const lost = reps.reduce((a, r) => a + (r.abandoned ?? 0), 0);
    expect(lost).toBeGreaterThan(1000);
    expect(rep.wip.status).toBe('ok');
    expect(rep.wip.gap).toBeLessThan(0.03);
  });

  it('фантомный WIP: L раздут, а по местам стоять некому → 🔴 и диагноз назван', () => {
    const reps = run(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem * 1000 }));
    const rep = balanceReport(NET_PATIENCE, reps);
    expect(rep.wip.status).toBe('fail');
    expect(rep.wip.text).toContain('ФАНТОМНАЯ');
    expect(rep.headline).toContain('МОДЕЛЬ ПРОТИВОРЕЧИТ СЕБЕ');
  });

  it('обратный знак читается ИНАЧЕ: по местам больше, чем числится', () => {
    const reps = run(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem / 1000 }));
    const rep = balanceReport(NET_PATIENCE, reps);
    expect(rep.wip.status).toBe('fail');
    expect(rep.wip.text).toContain('посчитали дважды');
    expect(rep.wip.text).not.toContain('ФАНТОМНАЯ');
  });

  it('полная форма Литтла на этой сцене МОЛЧИТ — потому закон размещения и нужен', () => {
    // this is the root of the defect, pinned by a number: with losses `little`
    // goes 🟡 and inflating L does not touch it, while `wip` goes red
    const reps = run(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem * 1000 }));
    const rep = balanceReport(NET_PATIENCE, reps);
    expect(rep.little.status).not.toBe('fail');
    expect(rep.wip.status).toBe('fail');
  });
});
