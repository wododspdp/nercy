/**
 * THE COLLAPSE BOUNDARY. What may be hidden under "ⓘ" and what may not.
 *
 * Why the lock was needed. The compaction declared a rule: ONLY explanations are
 * collapsed, while numbers, verdicts, warnings and DENOMINATORS stay in view.
 * Nothing locked the rule, and here is how that ended:
 *
 *   • the mutation "collapse the breakdown of ANY law, including a failed one"
 *     survived the whole suite — hiding the breakdown of a mismatch means hiding the mismatch;
 *   • the series resolution (bucket), the histogram bucket count and the
 *     denominator of a green law slipped under ⓘ unnoticed.
 *
 * The cause of the blindness: `<details>` keeps its content in static markup, so
 * `toContain` is equally green for visible and hidden text. Here everything
 * is checked through `visibleMarkup` — the markup WITHOUT collapsed blocks.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { visibleMarkup, visibleText } from './Why.js';
import { BalanceView } from './BalancePanel.js';
import { balanceReport } from '../logic/balance.js';
import { simulate } from '@ops/core';
import { toNetworkCfg, defaultSandboxNet, type SandboxNet } from '../logic/sandbox.js';

/** The showcase report for an honest network (all laws agree). */
function healthyReport(): ReturnType<typeof balanceReport> {
  const net: SandboxNet = defaultSandboxNet();
  const cfg = toNetworkCfg(net);
  const reps = [0, 1].map((r) => simulate(cfg, { seed: 42, replication: r, warmup: 500, horizon: 8_000 }));
  return balanceReport(net, reps);
}

const render = (rep: ReturnType<typeof balanceReport>): string =>
  renderToStaticMarkup(createElement(BalanceView, { rep }));

describe('граница: помощник отличает видимое от свёрнутого', () => {
  it('🔴 сцена не вырождена: `toContain` НЕ различает, а visibleMarkup различает', () => {
    const html = '<div>видно</div><details><summary>ⓘ поясн</summary><div>спрятано</div></details>';
    expect(html).toContain('спрятано');            // this is why the earlier locks were blind
    expect(visibleMarkup(html)).toContain('видно');
    expect(visibleMarkup(html)).not.toContain('спрятано');
  });

  /**
   * THE SECOND BLIND SPOT: TEXT IN AN ATTRIBUTE.
   *
   * The lock "the reason for the ban is visible on screen" stayed green under the
   * mutation "do not print reasons at all": the same string stood in the button's
   * `title`. Of sixteen gate mutations exactly this one survived. A hover hint
   * cannot be read from a phone or a keyboard — it is not on-screen text.
   */
  it('🔴 текст в `title` — НЕ видимый: visibleMarkup слеп, visibleText различает', () => {
    const html = '<button title="причина запрета">Сдать</button><span>на виду</span>';
    expect(html).toContain('причина запрета');                  // the blindness of toContain
    expect(visibleMarkup(html)).toContain('причина запрета');   // and of visibleMarkup too
    expect(visibleText(html)).not.toContain('причина запрета'); // but not of this one
    expect(visibleText(html)).toContain('на виду');
    expect(visibleText(html)).toContain('Сдать');
  });

  /**
   * The visibility checking tool ITSELF used to lie on two inputs.
   * A lock on the helper must be no softer than a lock on what the helper guards.
   */
  it('🔴 ВЛОЖЕННЫЙ <details>: спрятанное под ВНЕШНИМ блоком не считается видимым', () => {
    const html = '<details><summary>внешний</summary>'
      + '<div>СПРЯТАНО-ДО</div><details><summary>внутренний</summary>ГЛУБОКО</details>'
      + '<div>СПРЯТАНО-ПОСЛЕ</div></details><span>НА-ВИДУ</span>';
    const vis = visibleText(html);
    expect(vis).toContain('НА-ВИДУ');
    expect(vis).not.toContain('СПРЯТАНО-ДО');
    expect(vis).not.toContain('ГЛУБОКО');
    expect(vis).not.toContain('СПРЯТАНО-ПОСЛЕ'); // the non-greedy replace gave up here
  });

  it('🔴 «>» ВНУТРИ значения атрибута не протекает как видимый текст', () => {
    const html = '<button title="стоимость > бюджета">Сдать</button>';
    const vis = visibleText(html);
    expect(vis).toContain('Сдать');
    expect(vis).not.toContain('бюджета');
    expect(vis).not.toContain('"');
  });

  it('🔴 МНОГО блоков: помощник не сдаётся на выдуманном потолке', () => {
    /* The loop safety limit used to be the constant 100, and on the 101st block
       the helper SILENTLY stopped cutting — the nesting fix introduced a new hole
       of exactly the kind it was fixing. */
    const many = Array.from({ length: 150 }, (_, i) =>
      `<details><summary>с${i}</summary>СПРЯТАНО${i}</details>`).join('') + '<span>НА-ВИДУ</span>';
    const vis = visibleText(many);
    expect(vis).toContain('НА-ВИДУ');
    expect(vis).not.toContain('СПРЯТАНО');
  });

  it('соседние узлы не слипаются в одно слово', () => {
    expect(visibleText('<span>раз</span><span>два</span>')).toMatch(/раз\s+два/);
  });

  it('visibleText режет и свёрнутое, и атрибуты — оба среза сразу', () => {
    const html = '<div data-testid="метка">видно</div><details><summary>ⓘ</summary>спрятано</details>';
    expect(visibleText(html)).toContain('видно');
    expect(visibleText(html)).not.toContain('спрятано');
    expect(visibleText(html)).not.toContain('метка');
    // while visibleMarkup keeps the attribute — it is needed there for checks about collapsing
    expect(visibleMarkup(html)).toContain('метка');
  });
});

describe('витрина законов: числа и знаменатели — на виду, разбор — можно свернуть', () => {
  const rep = healthyReport();
  const visible = visibleMarkup(render(rep));

  it('сцена не вырождена: законы посчитаны и среди них есть сошедшиеся', () => {
    expect(rep.all.length).toBeGreaterThan(3);
    expect(rep.all.some((c) => c.status === 'ok')).toBe(true);
  });

  it('🔴 ЗНАМЕНАТЕЛЬ каждого закона виден без клика', () => {
    // "a number is never printed here without its denominator" is the panel rule;
    // during the compaction the denominator went under ⓘ together with the breakdown
    for (const c of rep.all) {
      expect(visible, `знаменатель «${c.title}» спрятан`).toContain(c.basis);
    }
  });

  it('🔴 вердикт и число расхождения видны у КАЖДОГО закона', () => {
    expect(visible).toContain(rep.headline);
    for (const c of rep.all) {
      expect(visible, `заголовок «${c.title}» спрятан`).toContain(c.title);
    }
  });

  it('🔴 разбор ПРОВАЛИВШЕГОСЯ закона прятать нельзя', () => {
    // take an honest report and spoil the status of one law — this checks the
    // boundary ITSELF, not a particular scene
    const broken = {
      ...rep,
      all: rep.all.map((c, i) => (i === 0 ? { ...c, status: 'fail' as const } : c)),
      flow: { ...rep.flow, status: 'fail' as const },
    };
    const vis = visibleMarkup(render(broken));
    expect(vis).toContain(broken.flow.text);   // the breakdown of the mismatch is in view
    expect(vis).toContain(broken.flow.basis);
  });

  it('разбор СОШЕДШЕГОСЯ закона под ⓘ — это и есть разрешённое уплотнение', () => {
    const ok = rep.all.find((c) => c.status === 'ok');
    expect(ok).toBeDefined();
    const full = render(rep);
    expect(full).toContain(ok!.text);          // the text is in the markup
    expect(visible).not.toContain(ok!.text);   // but not in view
  });
});
