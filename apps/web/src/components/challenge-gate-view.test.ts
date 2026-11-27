/**
 * GATE OF THE SUBMIT BUTTON — THE DECISION AND THE SCREEN.
 *
 * BASELINE: a `throw` in the body of `ChallengeSection` survived the whole suite —
 * nothing executed the panel.
 *
 * The "may submit" condition lived right in `disabled={...}` and was fixed TWICE:
 * first the button was disabled by validation for the SANDBOX window (at R=50 —
 * from a horizon of ≈25 040, although the submission fit its own budget with a
 * ×3.1 margin), then the same defect moved from the message back into
 * `disabled`. The locks stood on `submitChallenge` — but they fire AFTER the
 * click, while the defect is that one cannot click.
 *
 * Here the decision is checked in the pure `challengeGate`, and the printing of
 * its result — by rendering `ChallengeActiveView`. The numbers come from the real `CHALLENGES`.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { challengeGate } from '../logic/challenge-gate.js';
import { CHALLENGES, CHALLENGE_RUN, CHALLENGE_EVENT_BUDGET } from '../logic/sandbox-challenges.js';
import { validateSandbox, estimateEventCount, SANDBOX_EVENT_BUDGET } from '../logic/sandbox.js';
import { SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { ChallengeActiveView } from './SandboxPanel.js';
import { visibleText } from './Why.js';

const ch = CHALLENGES[0]!;

/** A network built BY the challenge rules: its demand, its roles, all stages in a row. */
function netFor(c: typeof ch): SandboxNet {
  return {
    source: { lambda: c.demand.lambda, cv: c.demand.cv },
    stations: c.roles.map((r, i) => ({
      id: `R${i + 1}`,
      serviceMean: r.mean,
      serviceCv: r.cv,
      // capacity with a margin: the scene is about the GATE, not about whether the build passes the SLO
      servers: Math.max(2, Math.ceil(c.demand.lambda * r.mean) + 1),
      out: [{ to: i + 1 < c.roles.length ? `R${i + 2}` : SANDBOX_SINK, prob: 1 }],
    })),
  };
}

const honestNet = (): SandboxNet => netFor(ch);

const render = (net: SandboxNet, opts: { running: boolean } = { running: false }): string =>
  renderToStaticMarkup(createElement(ChallengeActiveView, {
    challenge: ch,
    gate: challengeGate(net, ch, opts),
    result: null,
    onSubmit: () => undefined,
    onExit: () => undefined,
  }));

describe('🔴 гейт мерит СВОЁ окно, а не окно конструктора', () => {
  it('окно гейта — окно СДАЧИ: горизонт челленджа и его скрытые сиды', () => {
    const g = challengeGate(honestNet(), ch, { running: false });
    expect(g.gateWindow).toEqual({
      horizon: CHALLENGE_RUN.horizon,
      replications: ch.hiddenSeeds,
      // the budget is also the challenge's OWN — the gate used to measure against the sandbox budget
      eventBudget: CHALLENGE_EVENT_BUDGET,
    });
    expect(CHALLENGE_EVENT_BUDGET).toBeGreaterThan(SANDBOX_EVENT_BUDGET); // the scene is not degenerate
  });

  it('честная сборка пускается к сдаче', () => {
    const g = challengeGate(honestNet(), ch, { running: false });
    expect(g.blockers).toEqual([]);
    expect(g.canSubmit).toBe(true);
  });

  it('🔴 РЕПРО: гейт НЕ зависит от того, какое окно стоит в конструкторе', () => {
    // the function has no input for the sandbox window at all — the parameter has nowhere
    // to come from, and the earlier defect "the button is disabled by another window" is impossible
    const net = honestNet();
    const a = challengeGate(net, ch, { running: false });
    const b = challengeGate(net, ch, { running: false });
    expect(a).toEqual(b);
    expect(Object.keys(a)).not.toContain('horizon');
  });
});

describe('🔴 что действительно запирает кнопку', () => {
  it('🔴 идёт расчёт — нельзя, но это НЕ претензия к сборке', () => {
    /* "Computation in progress" used to stand in one list with errors and was painted with
       the same ⛔ and alarm colour — a normal state looked like a refusal. */
    const g = challengeGate(honestNet(), ch, { running: true });
    expect(g.canSubmit).toBe(false);
    expect(g.busy).toBe(true);
    expect(g.blockers).toEqual([]); // the build is fine, only the machine is busy
  });

  it('занятость на экране — нейтральной строкой, а не красным ⛔', () => {
    const html = render(honestNet(), { running: true });
    expect(html).toContain('ch-busy');
    expect(html).toContain('идёт расчёт');
    expect(html).not.toContain('⛔');
    expect(html).toContain('disabled');
  });

  it('🔴 узел назван в претензии, а не потерян', () => {
    // `where` used to be dropped, and the error was printed a second time unnamed
    const net = honestNet();
    net.stations[0]!.out = [{ to: 'НЕТ-ТАКОГО', prob: 1 }];
    const g = challengeGate(net, ch, { running: false });
    expect(g.blockers.some((b) => b.includes(`[${net.stations[0]!.id}]`))).toBe(true);
  });

  it('спрос подменён — нельзя, и в тексте стоят ОБА числа', () => {
    const net = honestNet();
    net.source = { lambda: ch.demand.lambda / 2, cv: ch.demand.cv };
    const g = challengeGate(net, ch, { running: false });
    expect(g.canSubmit).toBe(false);
    expect(g.blockers.join(' ')).toContain('источник залочен');
    expect(g.blockers.join(' ')).toContain(String(ch.demand.lambda));
  });

  it('этап техпроцесса можно обойти — нельзя сдавать', () => {
    /* ⚠ The scene must not be built on `ch`: the first challenge has ONE ROLE and
       there is nothing to bypass — the first version of this test was unfit, not
       the code. We take a challenge that really has several stages. */
    /* And the challenge is chosen by a MEASUREMENT, not by number: in c2 a straight build
       hits the server ceiling (λ·τ = 17.5 > 16), and an unfit scene would silently
       give "cannot" for a quite different reason. */
    const multi = CHALLENGES.find(
      (c) => c.roles.length >= 2 && challengeGate(netFor(c), c, { running: false }).canSubmit,
    )!;
    expect(multi).toBeDefined();
    expect(multi.roles.length).toBeGreaterThanOrEqual(2);
    const net = netFor(multi);
    expect(challengeGate(net, multi, { running: false }).canSubmit).toBe(true); // the scene is not degenerate
    // the first station sends everything straight to SINK: the next stage is bypassed
    net.stations[0]!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    const g = challengeGate(net, multi, { running: false });
    expect(g.canSubmit).toBe(false);
    expect(g.blockers.join(' ')).toMatch(/не покрыт|не совпадает/);
  });

  it('структурная ошибка сети — нельзя', () => {
    const net = honestNet();
    net.stations[0]!.out = [{ to: 'НЕТ-ТАКОГО', prob: 1 }];
    const g = challengeGate(net, ch, { running: false });
    expect(g.canSubmit).toBe(false);
    expect(g.blockers.length).toBeGreaterThan(0);
  });
});

describe('🔴 гейт мерит бюджет СДАЧИ, а не Конструктора', () => {
  /* The gate WINDOW had been fixed without noticing the foreign BUDGET next to it.
     Measured: three checkouts in a row → "~2 560 000 events (budget 2 000 000)",
     the button disabled, while the submission fit with a ×1.56 margin, and the
     screen advised "lower λ" — a parameter locked by the challenge. */
  it('🔴 сеть тяжелее бюджета Конструктора, но легче бюджета сдачи — пускаем', () => {
    const net = honestNet();
    // lengthen the chain with the same roles until the sandbox budget is exceeded
    let n = 1;
    let events = 0;
    while (n < 12) {
      net.stations = Array.from({ length: n }, (_, i) => ({
        id: `R${i + 1}`, serviceMean: ch.roles[0]!.mean, serviceCv: ch.roles[0]!.cv, servers: 2,
        out: [{ to: i + 1 < n ? `R${i + 2}` : SANDBOX_SINK, prob: 1 }],
      }));
      events = estimateEventCount(net, CHALLENGE_RUN.horizon, ch.hiddenSeeds);
      if (events > SANDBOX_EVENT_BUDGET && events <= CHALLENGE_EVENT_BUDGET) break;
      n += 1;
    }
    expect(events, 'сцена не найдена: нет сети между двумя бюджетами').toBeGreaterThan(SANDBOX_EVENT_BUDGET);
    expect(events).toBeLessThanOrEqual(CHALLENGE_EVENT_BUDGET);

    const g = challengeGate(net, ch, { running: false });
    expect(g.blockers.join(' ')).not.toContain('слишком тяжёлая');
    expect(g.canSubmit).toBe(true);
  });
});

describe('🔴 что НЕ должно запирать кнопку', () => {
  /* The mutation `.filter(i => i.severity === "error")` → `filter(() => true)`
     SURVIVED the suite — it had no scene with WARNINGS (and no errors).
     This is the third occurrence of a defect fixed twice before: the button is
     disabled for an unrelated reason. */
  it('🔴 предупреждения валидатора кнопку НЕ гасят — только ошибки', () => {
    const net = honestNet();
    // a finite buffer: the validator warns ("the overlay ignores losses"),
    // but submitting a build with a buffer is legitimate — the player's deliberate choice
    net.stations[0]!.inputCap = 5;
    const all = validateSandbox(net, { horizon: CHALLENGE_RUN.horizon, replications: ch.hiddenSeeds });
    const warns = all.filter((i) => i.severity !== 'error');
    const errs = all.filter((i) => i.severity === 'error');
    expect(warns.length, 'сцена вырождена: предупреждений нет').toBeGreaterThan(0);
    expect(errs.length, 'сцена вырождена: есть ошибки').toBe(0);

    const g = challengeGate(net, ch, { running: false });
    expect(g.canSubmit).toBe(true);
    for (const w of warns) expect(g.blockers).not.toContain(w.text);
  });

  it('🔴 стоимость РОВНО в бюджет — это НЕ перерасход', () => {
    /* The mutation `cost > budget` → `>=` survived the suite — it had no scene with
       exact equality, and one is reachable. */
    const net = honestNet();
    let found = false;
    for (let c = 1; c <= 16 && !found; c++) {
      for (const st of net.stations) st.servers = c;
      const g = challengeGate(net, ch, { running: false });
      if (g.cost === ch.budget) {
        found = true;
        expect(g.overBudget).toBe(false);
        expect(render(net)).not.toContain('ch-over-budget');
      }
    }
    expect(found, 'сцена «ровно в бюджет» недостижима — замок бесполезен').toBe(true);
  });
});

describe('🔴 перерасход бюджета НЕ гасит кнопку — это осознанно', () => {
  it('дорогая сборка: цена названа, кнопка жива, оговорка на экране', () => {
    const net = honestNet();
    for (const st of net.stations) st.servers = 12; // certainly over budget
    const g = challengeGate(net, ch, { running: false });
    expect(g.overBudget).toBe(true);
    expect(g.cost).toBeGreaterThan(ch.budget);
    expect(g.canSubmit).toBe(true); // submission is allowed — the verdict will say by how much it misses

    const html = render(net);
    expect(html).toContain('ch-over-budget');
    expect(html).toContain(`стоимость сети: ${g.cost} / бюджет ${ch.budget}`);
    expect(html).not.toContain('disabled');
  });

  it('сборка в бюджете: оговорки нет', () => {
    const net = honestNet();
    const g = challengeGate(net, ch, { running: false });
    expect(g.overBudget).toBe(false);
    expect(render(net)).not.toContain('ch-over-budget');
  });
});

describe('🔴 экран печатает решение модуля, а не своё', () => {
  it('можно сдавать → кнопка активна', () => {
    expect(render(honestNet())).not.toContain('disabled');
  });

  it('нельзя → кнопка погашена И причина видна на экране, а не только в подсказке', () => {
    const net = honestNet();
    net.source = { lambda: ch.demand.lambda / 2, cv: ch.demand.cv };
    const html = render(net);
    expect(html).toContain('disabled');
    const blockers = challengeGate(net, ch, { running: false }).blockers;
    /* THROUGH `visibleText`, NOT `toContain` ON THE MARKUP. Measured: the mutation "do
       not print reasons at all" SURVIVED the first version of this lock — the same
       string stands in the button's `title`, and `toContain` found it there. A
       hover hint cannot be read from a phone or a keyboard. */
    const seen = visibleText(html);
    for (const b of blockers) expect(seen).toContain(b);
    // and the button hint carries the same reason, not a generic "cannot"
    expect(html).toContain('нельзя сдать');
  });

  it('во время расчёта кнопка погашена и причина названа', () => {
    const html = render(honestNet(), { running: true });
    expect(html).toContain('disabled');
    expect(html).toContain('идёт расчёт');
    // when busy the button hint is about the computation, not "cannot submit: …"
    expect(html).not.toContain('нельзя сдать');
  });

  it('условия сдачи названы числами челленджа, а не общими словами', () => {
    const html = render(honestNet());
    expect(html).toContain(`lead p95 ≤ ${ch.sloP95}`);
    expect(html).toContain(`из ${ch.hiddenSeeds} скрытых реплик`);
    expect(html).toContain(`λ=${ch.demand.lambda}`);
  });
});
