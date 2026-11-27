/**
 * COMPACTION: WHAT WENT UNDER ⓘ AND WHAT MUST STAY IN VIEW.
 *
 * MEASURED LIVE (a 1536×914 window, the sandbox's right column after a run).
 * The column had 1386 px of collapsible prose in 15 blocks. The three most
 * expensive ones, with NO number or verdict under the prose, were collapsed:
 *
 *   • the caption about the two p95 in the run summary — 176 px, the largest block of the column;
 *   • the empty people pool — 76 px about what the network does not have;
 *   • the empty launch rules — 94 px about the same.
 *
 * Result: the column 6413 → 6193 px, the summary panel 396 → 261 px, the scroll
 * to a full view of the summary 533 → 312 px.
 *
 * THE BOUNDARY THIS FILE GUARDS. Only an EXPLANATION may be collapsed. Numbers,
 * verdicts, warnings and denominators are always in view. Here this is checked
 * with `visibleText` (markup WITHOUT `<details>` content and without
 * attributes): `toContain` on the full markup is blind to the difference by
 * construction — `<details>` keeps hidden things in the DOM, and `title` keeps
 * text a person does not see.
 *
 * Each case is locked FROM BOTH sides: what stayed visible AND what really
 * collapsed. A one-sided lock would be green both on "nothing was collapsed" and
 * on "everything was collapsed together with the numbers".
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { visibleText } from './Why.js';
import { ResultsView, PoolEmptyNote, RulesEmptyNote } from './SandboxPanel.js';
import { useSandboxStore, SANDBOX_DEFAULTS, type SandboxRunResult } from '../sandbox-store.js';
import { SANDBOX_P95_NOTE } from '../logic/dist-view.js';
import { fmtMetric } from '../logic/sandbox.js';

const S = (): ReturnType<typeof useSandboxStore.getState> => useSandboxStore.getState();

describe('итоги прогона: оба p95 с ИМЕНАМИ на виду, разбор — под ⓘ', () => {
  let full: SandboxRunResult;
  let html: string;
  let vis: string;

  beforeAll(async () => {
    S().reset();
    useSandboxStore.setState({
      warmup: SANDBOX_DEFAULTS.warmup, horizon: SANDBOX_DEFAULTS.horizon, result: null,
    });
    await S().run();
    full = S().result!;
    html = renderToStaticMarkup(createElement(ResultsView, { result: full, origin: null }));
    vis = visibleText(html);
  });

  it('сцена не вырождена: прогон реальный и два p95 РАЗОШЛИСЬ', () => {
    // if the numbers coincided, all the fuss about two names would be about nothing
    expect(full.leadDist.p95).toBeGreaterThan(0);
    expect(fmtMetric(full.leadP95, 1)).not.toBe(fmtMetric(full.leadDist.p95, 1));
  });

  it('🔴 ОБА числа и ОБА имени — на виду, без клика', () => {
    expect(vis).toContain('p95 ср.по репликациям=' + fmtMetric(full.leadP95, 1));
    expect(vis).toContain('p95 объединённой выборки=' + fmtMetric(full.leadDist.p95, 1));
  });

  /**
   * A `<summary>` LABEL IS NOT THE SCREEN. The first version of the change carried
   * this fact in the ⓘ label, and the lock failed: `visibleText` cuts `<summary>`
   * together with its content. The oracle is right — next to the triangle one reads
   * "something is collapsed here", not a screen line — so the fact is a SEPARATE visible line.
   */
  it('🔴 ФАКТ «величины разные и какая решает» — ВИДИМОЙ строкой, вне ⓘ', () => {
    // exactly this saves from "one word p95 for two different numbers"; hiding
    // THIS behind a click would bring back the defect the names were separated for
    expect(vis).toContain('РАЗНЫЕ величины');
    expect(vis).toContain('вердикт SLO');
    expect(vis).toContain('ОБЪЕДИНЁННОЙ выборке');
  });

  it('🔴 а РАЗБОР (390 символов) действительно свернулся, а не остался лежать', () => {
    expect(html).toContain('ранжировать');          // not removed from the markup — one click away
    expect(vis).not.toContain('ранжировать');       // but does not take up the screen
    expect(vis).not.toContain('квантиль всех наблюдений сразу');
    expect(vis.length).toBeLessThan(visibleText(html.replace(/<\/?details[^>]*>|<\/?summary[^>]*>/g, '')).length);
  });

  it('🔴 знаменатель R и «DES = истина» из-под ⓘ НЕ уехали', () => {
    expect(vis).toContain('DES = истина');
    expect(vis).toContain('R=' + full.replications);
  });

  it('текст подписи целиком по-прежнему приходит из SANDBOX_P95_NOTE', () => {
    // otherwise the mutation "print something else instead of the caption" survives
    expect(html).toContain(SANDBOX_P95_NOTE.slice(-40));
  });
});

describe('пустой «Пул людей»: факт на виду, обучение под ⓘ', () => {
  const html = renderToStaticMarkup(createElement(PoolEmptyNote));
  const vis = visibleText(html);

  it('🔴 ФАКТ состояния виден без клика — иначе непонятно, почему пусто', () => {
    expect(vis).toContain('Пула нет');
    expect(vis).toContain('servers');
  });

  it('🔴 обучающая проза свёрнута, но из разметки не выброшена', () => {
    expect(html).toContain('ДЕЛИТЬ исполнителей');
    expect(vis).not.toContain('ДЕЛИТЬ исполнителей');
    expect(vis).not.toContain('у каждого своя скорость');
  });

  /* The ⓘ label is deliberately checked on the FULL markup: `visibleText` cuts
     `<summary>`, and by the project rules it does not count as "visible". The
     requirement for it is different — it must exist and name the content,
     otherwise the click is made blindly. */
  it('подпись ⓘ называет, что там лежит — иначе клик наугад', () => {
    expect(html).toContain('что даст общий пул');
  });
});

describe('пустые «Правила запуска»: факт на виду, обучение под ⓘ', () => {
  const html = renderToStaticMarkup(createElement(RulesEmptyNote));
  const vis = visibleText(html);

  it('🔴 ФАКТ состояния виден без клика', () => {
    expect(vis).toContain('Правил нет');
    expect(vis).toContain('заявки входят, как только приходят');
  });

  it('🔴 обучающая проза свёрнута, но из разметки не выброшена', () => {
    expect(html).toContain('незавершёнка перестаёт расти');
    expect(vis).not.toContain('незавершёнка перестаёт расти');
    expect(vis).not.toContain('НЕ ускоряет систему');
  });

  it('подпись ⓘ называет, что там лежит', () => {
    expect(html).toContain('что даст правило запуска');
  });
});
