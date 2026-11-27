/**
 * The `buildLeverCard` store action — guards that had no locks.
 *  • the network changed during the search — the card is discarded, the flag cleared;
 *  • seed / replications / warm-up / window changed during the search — the card is discarded (its numbers are about another run);
 *  • busy (a search or a decision artifact is already running) — a second search does not start and does not clear another's flag;
 *  • view: a card for another seed/replications/window is not shown as fresh.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';
import { ModelLeversView } from './DecisionPanel.js';

const net: SandboxNet = {
  source: { lambda: 0.9, cv: 1 },
  stations: [{ id: 'S', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  levers: [{ id: 'второй', label: 'Второй человек на выдаче', cost: 100, ops: [{ set: 'S.servers', value: 2 }] }],
  costs: { currency: '₾' },
};
const RUN = { seed: 9, replications: 2, warmup: 50, horizon: 600 };

beforeEach(() => {
  useSandboxStore.setState({ net, ...RUN, leverCard: null, decisionRunning: false, running: false, curveRunning: false });
});

describe('Б-399: перебор рычагов — гарды стора', () => {
  it('без помех — карточка на месте, с сетью и прогоном, флаг снят', async () => {
    await useSandboxStore.getState().buildLeverCard();
    const s = useSandboxStore.getState();
    expect(s.leverCard).not.toBeNull();
    expect(s.leverCard!.net).toBe(net);
    expect(s.leverCard!.run).toEqual(RUN);
    expect(s.decisionRunning).toBe(false);
  }, 60_000);

  it('сеть сменилась во время перебора — карточка отброшена, флаг снят', async () => {
    const p = useSandboxStore.getState().buildLeverCard();
    expect(useSandboxStore.getState().decisionRunning).toBe(true);
    useSandboxStore.setState({ net: { ...net } });
    await p;
    const s = useSandboxStore.getState();
    expect(s.leverCard).toBeNull();
    expect(s.message).toBe('⚠ Сеть изменилась во время перебора — карточка отброшена.');
    expect(s.decisionRunning).toBe(false);
  }, 60_000);

  for (const [k, v] of [['seed', 10], ['replications', 3], ['warmup', 60], ['horizon', 700]] as const) {
    it(`${k} сменился во время перебора — карточка отброшена`, async () => {
      const p = useSandboxStore.getState().buildLeverCard();
      useSandboxStore.setState({ [k]: v });
      await p;
      const s = useSandboxStore.getState();
      expect(s.leverCard).toBeNull();
      expect(s.message).toMatch(/^⚠ Окно прогона изменилось во время перебора/);
      expect(s.decisionRunning).toBe(false);
    }, 60_000);
  }

  it('занято: второй перебор не стартует и не снимает флаг первого; первый доходит до карточки', async () => {
    const p1 = useSandboxStore.getState().buildLeverCard();
    await useSandboxStore.getState().buildLeverCard();
    expect(useSandboxStore.getState().message).toMatch(/^⏳ Уже считается/);
    expect(useSandboxStore.getState().decisionRunning).toBe(true);
    await p1;
    expect(useSandboxStore.getState().leverCard).not.toBeNull();
    expect(useSandboxStore.getState().decisionRunning).toBe(false);
  }, 60_000);

  it('идёт артефакт решения (общий флаг) — перебор не стартует, прежняя карточка и флаг не тронуты', async () => {
    const prev = { net, run: RUN, report: {} as never, card: { title: 't', verdict: 'x', lines: [] } };
    useSandboxStore.setState({ decisionRunning: true, leverCard: prev });
    await useSandboxStore.getState().buildLeverCard();
    expect(useSandboxStore.getState().leverCard).toBe(prev);
    expect(useSandboxStore.getState().decisionRunning).toBe(true);
  });
});

describe('Б-399: вид — карточка на другом прогоне не свежая', () => {
  const card = { title: 't', verdict: 'Сделать: «Второй человек на выдаче»', lines: ['строка'] };
  const view = (run: typeof RUN, lcRun: typeof RUN): string =>
    renderToStaticMarkup(React.createElement(ModelLeversView, { net, run, leverCard: { net, run: lcRun, card }, running: false, onBuild: () => {} }));
  it('тот же прогон — карточка; другой сид / повторы / прогрев / окно — «изменились, переберите»', () => {
    expect(view(RUN, RUN)).toContain('data-testid="lever-card"');
    for (const k of ['seed', 'replications', 'warmup', 'horizon'] as const) {
      const html = view({ ...RUN, [k]: RUN[k] + 1 }, RUN);
      expect(html).not.toContain('data-testid="lever-card"');
      expect(html).toContain('Сид, повторы или окно прогона изменились после перебора');
    }
  });
});
