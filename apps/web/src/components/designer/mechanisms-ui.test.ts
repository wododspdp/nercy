/**
 * Mechanism editors: the views (rendered to a string) and the store actions they call.
 * Live clicks are proven in the browser (separately); here — what the view shows and that an edit changes the network.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EdgeMechanismsView, StationPeopleView, NetMechanismsView } from './mechanisms-ui.js';
import { useSandboxStore } from '../../sandbox-store.js';
import { SANDBOX_SINK, type SandboxNet } from '../../logic/sandbox.js';

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const noop = () => {};

describe('П3: виды редакторов', () => {
  it('связь: доля по каждому типу, окна времени, метка пути, последствие по известным меткам', () => {
    const h = html(React.createElement(EdgeMechanismsView, {
      from: 'GATE', to: 'SKIP', classIds: ['P', 'R'], tags: ['без акта'], onPatch: noop,
      edges: [{ index: 1, edge: { to: 'SKIP', prob: 0.2, probByClass: { P: 0.1 }, when: { period: 24, windows: [[22, 6]] }, tag: 'без акта', probByTag: { 'без акта': 0.4 } } }],
    }));
    expect(h).toContain('aria-label="доля типа P"');
    expect(h).toContain('aria-label="доля типа R"');
    expect(h).toMatch(/aria-label="доля типа P"[^>]*value="0.1"/);
    expect(h).toMatch(/aria-label="окна времени"[^>]*value="22-6"/);
    expect(h).toMatch(/aria-label="метка пути"[^>]*value="без акта"/);
    expect(h).toContain('aria-label="доля при метке без акта"');
    expect(h).toContain('20%');
  });

  it('люди шага: режим раздачи, доли «ждать своего», сводка доступности и связность каждого', () => {
    const h = html(React.createElement(StationPeopleView, {
      station: { id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [], dispatch: { mode: 'owner', shares: { A: 0.7, B: 0.3 } } },
      people: [
        { id: 'A', skills: { S: 1 }, staffing: { period: 168, steps: [{ until: 9, servers: 0 }, { until: 18, servers: 1, presence: 0.8 }, { until: 168, servers: 0 }] }, presenceBlock: 24 },
        { id: 'B', skills: { S: 1 } },
      ],
      onDispatch: noop, onShift: noop, onBlock: noop,
    }));
    expect(h).toContain('ждать своего');
    expect(h).toMatch(/aria-label="доля A"[^>]*value="0.7"/);
    expect(h).toContain('на месте 9 ч/нед (в среднем 7 ч с учётом вероятности) · решение «вышел ли» — раз в 24 ч');
    expect(h).toContain('круглосуточно на месте');
    expect(h).toContain('aria-label="смены A"');
  });

  it('схема: цели калибровки строками, цены, рычаги; итоги — деньги с причинами и время по типам', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1 }, stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      calibration: [{ metric: 'S.wq', target: 1, tol: 0.1, source: 'журнал' }],
      costs: { currency: '₾', waitPerHour: { '*': 20 }, perLost: 50, perTag: { 'без акта': 40 } },
      levers: [{ id: 'второй', cost: 100, ops: [{ set: 'S.servers', value: 2 }] }],
      optimize: { objective: 'leadP95', budget: 60 },
    };
    const h = html(React.createElement(NetMechanismsView, {
      net, onPatch: noop,
      result: { money: { currency: '₾', total: { perWeek: 2966, lo: 2796, hi: 3136 }, lines: [{ kind: 'wait', subject: 'RP', perWeek: 1741, byCause: { offShift: 1672, busy: 69 } }], notes: [] }, leadByClass: [{ id: 'P', p50: 0.4, p95: 6.5 }, { id: 'R', p50: 0.5, p95: 10.1 }] },
    }));
    expect(h).toContain('S.wq = 1 ± 0.1 (журнал)');
    expect(h).toContain('без акта = 40');
    expect(h).toMatch(/aria-label="бюджет оптимизации"[^>]*value="60"/);
    // toLocaleString('ru-RU') separates thousands with a non-breaking space
    expect(h).toMatch(/2[\s\u00a0]966 ₾\/нед/);
    expect(h).toMatch(/очередь «RP»: <b>1[\s\u00a0]741<\/b>/);
    // the cause is a link to the "cause of waiting" card, the sum is next to it
    expect(h).toMatch(/data-ref="t-wait-cause"[^>]*>нет в смене<\/button> 1[\s\u00a0]672/);
    expect(h).toContain('P 0,4 / 6,5 · R 0,5 / 10,1');
    const empty = html(React.createElement(NetMechanismsView, { net: { ...net, costs: undefined }, onPatch: noop, result: null }));
    expect(empty).toContain('нет прогона');
  });
});

describe('П3: действия хранилища, которые вызывают редакторы', () => {
  const base = (): SandboxNet => ({
    source: { lambda: 0.5, cv: 1, classes: [{ id: 'P', share: 0.5, priority: 1 }, { id: 'R', share: 0.5, priority: 1 }] },
    stations: [
      { id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [{ to: 'T', prob: 0.5 }, { to: SANDBOX_SINK, prob: 0.5 }] },
      { id: 'T', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    resources: [{ id: 'A', skills: { S: 1 } }, { id: 'B', skills: { S: 1 } }],
  });
  beforeEach(() => { useSandboxStore.getState().loadVariantNet(base(), {}, 'тест'); });

  it('цели, цены, рычаги ставятся и снимаются; правка — с откатом', () => {
    const st = useSandboxStore.getState();
    st.setNetExtras({ calibration: [{ metric: 'S.wq', target: 1 }], costs: { waitPerHour: { '*': 10 } } });
    expect(useSandboxStore.getState().net.calibration).toEqual([{ metric: 'S.wq', target: 1 }]);
    expect(useSandboxStore.getState().net.costs).toEqual({ waitPerHour: { '*': 10 } });
    useSandboxStore.getState().setNetExtras({ costs: undefined });
    expect('costs' in useSandboxStore.getState().net).toBe(false);
    // clearing prices must not erase keys absent from the edit (calibration targets)
    expect(useSandboxStore.getState().net.calibration).toEqual([{ metric: 'S.wq', target: 1 }]);
    useSandboxStore.getState().undo();
    expect(useSandboxStore.getState().net.costs).toEqual({ waitPerHour: { '*': 10 } });
  });

  it('режим раздачи и связность человека; снятие режима возвращает «любой свободный»', () => {
    useSandboxStore.getState().updateStation('S', { dispatch: { mode: 'priority', order: ['B', 'A'] } });
    expect(useSandboxStore.getState().net.stations[0]!.dispatch).toEqual({ mode: 'priority', order: ['B', 'A'] });
    useSandboxStore.getState().updateStation('S', { dispatch: undefined });
    expect('dispatch' in useSandboxStore.getState().net.stations[0]!).toBe(false);
    useSandboxStore.getState().setResourceShift('A', { period: 168, steps: [{ until: 168, servers: 1, presence: 0.8 }] });
    useSandboxStore.getState().setResourceBlock('A', 24);
    expect(useSandboxStore.getState().net.resources![0]!.presenceBlock).toBe(24);
    useSandboxStore.getState().setResourceBlock('A', undefined);
    expect('presenceBlock' in useSandboxStore.getState().net.resources![0]!).toBe(false);
  });

  it('правка связи (доля по типу, окно) — проверка схемы видит ошибку до кнопки (сумма долей типа ≠ 1)', () => {
    useSandboxStore.getState().setEdge('S', 0, { probByClass: { P: 0.9 } });
    const issues = useSandboxStore.getState().issues.map((i) => i.text).join(' | ');
    expect(issues).toMatch(/класс «P»: доли по открытым ему рёбрам в сумме 1.4000 ≠ 1/);
    useSandboxStore.getState().setEdge('S', 1, { probByClass: { P: 0.1 } });
    expect(useSandboxStore.getState().issues.filter((i) => i.severity === 'error')).toEqual([]);
    // a window on one exit is not a hole (the second is always open); a window on both, 8–20 — nowhere to go at night
    useSandboxStore.getState().setEdge('S', 0, { when: { period: 24, windows: [[8, 20]] } });
    expect(useSandboxStore.getState().issues.map((i) => i.text).join(' | ')).not.toMatch(/некуда идти/);
    useSandboxStore.getState().setEdge('S', 1, { when: { period: 24, windows: [[8, 20]] } });
    expect(useSandboxStore.getState().issues.map((i) => i.text).join(' | ')).toMatch(/некуда идти/);
  });
});
