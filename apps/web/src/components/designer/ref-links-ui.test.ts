/**
 * From the diagram window — into a reference card. Views carry links to THEIR cards;
 * the store opens the reference on the card and returns back; the reference shows the opened card.
 * A live click is proven in the browser separately.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EdgeMechanismsView, StationPeopleView, NetMechanismsView } from './mechanisms-ui.js';
import { FlowSectionView } from './layers-ui.js';
import { GlossaryPanel, RefFocusView } from '../GlossaryPanel.js';
import { useStore } from '../../store.js';
import { SANDBOX_SINK, type SandboxNet } from '../../logic/sandbox.js';
import { saveDesignerUi, designerUiOnEnter, resetDesignerUiMemo } from './ui-memo.js';

const html = (el: React.ReactElement) => renderToStaticMarkup(el);
const noop = () => {};
const refs = (h: string) => [...h.matchAll(/data-ref="([^"]+)"/g)].map((m) => m[1]);

describe('С4: ссылки в окне «Схема»', () => {
  it('связь: «доля по типу» → тип заявки', () => {
    const h = html(React.createElement(EdgeMechanismsView, {
      from: 'A', to: 'B', classIds: ['P'], tags: [], onPatch: noop,
      edges: [{ index: 0, edge: { to: 'B', prob: 1 } }],
    }));
    expect(refs(h)).toContain('t-job-class');
  });

  it('люди шага: раздача, смены, «на месте», «по звонку», связность — каждая в свою карточку', () => {
    const h = html(React.createElement(StationPeopleView, {
      station: { id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool', out: [] },
      people: [{ id: 'A', skills: { S: 1 } }],
      onDispatch: noop, onShift: noop, onBlock: noop,
    }));
    for (const id of ['t-dedicated-assignment', 't-staffing-schedule', 't-presence-probability', 't-on-call', 't-presence-block']) {
      expect(refs(h), id).toContain(id);
    }
    expect(h).toMatch(/data-ref="t-on-call"[^>]*>«по звонку»<\/button>/);
    // the hints switch hides .hint — the links for shifts / "present" / "on call" live outside it
    const refsRow = h.slice(h.indexOf('data-mech="refs"'));
    for (const id of ['t-staffing-schedule', 't-presence-probability', 't-on-call']) expect(refsRow.slice(0, refsRow.indexOf('</div>')), id).toContain(`data-ref="${id}"`);
    const hintBlock = h.slice(h.indexOf('class="note muted hint"'));
    expect(hintBlock.slice(0, hintBlock.indexOf('</div>'))).not.toContain('data-ref=');
  });

  it('итоги: деньги → цена ожидания, каждая причина → «Причина ожидания», p95 → перцентиль; калибровка', () => {
    const net: SandboxNet = {
      source: { lambda: 1, cv: 1 }, stations: [{ id: 'S', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
      costs: { currency: '₾', waitPerHour: { '*': 20 } },
    };
    const h = html(React.createElement(NetMechanismsView, {
      net, onPatch: noop,
      result: { money: { currency: '₾', total: { perWeek: 10, lo: 9, hi: 11 }, lines: [{ kind: 'wait', subject: 'S', perWeek: 10, byCause: { offShift: 7, busy: 3 } }], notes: [] }, leadByClass: [{ id: 'P', p50: 1, p95: 2 }] },
    }));
    const r = refs(h);
    expect(r.filter((x) => x === 't-wait-cause')).toHaveLength(2);
    expect(h).toMatch(/>нет в смене<\/button> 7/);
    expect(h).toMatch(/>все заняты<\/button> 3/);
    for (const id of ['t-findings-money', 't-cost-of-delay', 't-loss-vs-wait', 't-percentile', 't-calibration']) expect(r, id).toContain(id);
    expect(h, 'ревью С4: «Деньги на находках» — своя карточка').toMatch(/Деньги на находках <button[^>]*data-ref="t-findings-money"/);
    // a button inside <label> would become its labelled control — a click on the label would open the reference
    for (const lab of h.match(/<label[\s\S]*?<\/label>/g) ?? []) expect(lab).not.toContain('data-ref=');
  });

  it('инспектор, поток: «ждут, потому что» — вся раскладка по убыванию, нулевые причины не показаны', () => {
    const input = {
      net: { stations: [{ id: 'S' }] }, bottleneckId: null, config: { flow: { rhoRed: 0.95, rhoWarn: 0.85 } },
      stations: [{ id: 'S', rho: 0.7, lq: 1, wq: 2, waitCause: { offShift: 0.62, busy: 0.38, blocked: 0, other: 0 } }],
    };
    const h = html(React.createElement(FlowSectionView, { input: input as never, nodeId: 'S' }));
    expect(h).toContain('data-row="wait-cause"');
    expect(h).toMatch(/>нет в смене<\/button> 62%.*>все заняты<\/button> 38%/);
    expect(h).not.toContain('заблокировано');
    // a mutation survived: in the data above the key order is already descending — here the main cause is not first by key
    const busyFirst = { ...input, stations: [{ id: 'S', rho: 0.7, lq: 1, wq: 2, waitCause: { offShift: 0.1, busy: 0.2, blocked: 0, other: 0.7 } }] };
    expect(html(React.createElement(FlowSectionView, { input: busyFirst as never, nodeId: 'S' }))).toMatch(/>прочее<\/button> 70%.*>все заняты<\/button> 20%.*>нет в смене<\/button> 10%/);
    const quiet ={ ...input, stations: [{ id: 'S', rho: 0.7, lq: 0, wq: 0, waitCause: { offShift: 0, busy: 0, blocked: 0, other: 0 } }] };
    expect(html(React.createElement(FlowSectionView, { input: quiet as never, nodeId: 'S' }))).not.toContain('data-row="wait-cause"');
    // wq > 0 but the shares are zero (a queue before the warm-up) — no empty "waiting because:" line
    const zeroShares = { ...input, stations: [{ id: 'S', rho: 0.7, lq: 1, wq: 2, waitCause: { offShift: 0, busy: 0, blocked: 0, other: 0 } }] };
    expect(html(React.createElement(FlowSectionView, { input: zeroShares as never, nodeId: 'S' }))).not.toContain('data-row="wait-cause"');
    // no cause telemetry — no line
    const noTele = { ...input, stations: [{ id: 'S', rho: 0.7, lq: 1, wq: 2 }] };
    expect(html(React.createElement(FlowSectionView, { input: noTele as never, nodeId: 'S' }))).not.toContain('data-row="wait-cause"');
    // a small share is "<1%", not "0%"
    const tiny = { ...input, stations: [{ id: 'S', rho: 0.7, lq: 1, wq: 2, waitCause: { offShift: 0.997, busy: 0.003, blocked: 0, other: 0 } }] };
    expect(html(React.createElement(FlowSectionView, { input: tiny as never, nodeId: 'S' }))).toMatch(/>все заняты<\/button> &lt;1%/);
  });
});

describe('С4: стор и Справочник', () => {
  beforeEach(() => { useStore.setState({ view: 'designer', refFocus: null, refReturn: null }); });

  it('openRef: Справочник на карточке, помнит, откуда пришли; повтор внутри Справочника не затирает', () => {
    useStore.getState().openRef('t-wait-cause');
    expect(useStore.getState()).toMatchObject({ view: 'gloss', refFocus: 't-wait-cause', refReturn: 'designer' });
    useStore.getState().openRef('t-on-call');
    expect(useStore.getState()).toMatchObject({ view: 'gloss', refFocus: 't-on-call', refReturn: 'designer' });
  });

  it('CDP-находка: «← назад» помечает возврат (Проектировщик не сбросит выбранный узел); следующая навигация флаг гасит', () => {
    useStore.getState().openRef('t-wait-cause');
    expect(useStore.getState().refBack).toBe(false);
    useStore.getState().closeRef(true);
    expect(useStore.getState()).toMatchObject({ view: 'designer', refBack: true });
    useStore.getState().setView('gloss');
    expect(useStore.getState().refBack).toBe(false);
    useStore.getState().openRef('t-on-call');
    useStore.getState().closeRef(false); // the close button — we stay in the reference, this is not a return
    expect(useStore.getState().refBack).toBe(false);
  });

  it('ревью С4: уход через меню НЕ в Справочник снимает фокус (не всплывает в «Обучении» и при новом входе)', () => {
    useStore.getState().openRef('t-calibration');
    useStore.getState().setView('gloss');
    expect(useStore.getState().refFocus, 'внутри Справочника фокус живёт').toBe('t-calibration');
    useStore.getState().setView('learn');
    expect(useStore.getState()).toMatchObject({ refFocus: null, refReturn: null });
  });

  it('ревью С4: снимок экрана Проектировщика — только при возврате «← назад»', () => {
    resetDesignerUiMemo();
    expect(designerUiOnEnter(true), 'снимка ещё нет').toBeNull();
    saveDesignerUi({ tab: 'flow', extra: ['finance'], bottom: 'mech', side: null, selEdge: 'S1->S2' });
    expect(designerUiOnEnter(false), 'обычный вход — с умолчаний (ревью M3)').toBeNull();
    expect(designerUiOnEnter(true)).toEqual({ tab: 'flow', extra: ['finance'], bottom: 'mech', side: null, selEdge: 'S1->S2' });
  });

  it('closeRef(true) возвращает назад; closeRef() остаётся в Справочнике', () => {
    useStore.getState().openRef('t-wait-cause');
    useStore.getState().closeRef(true);
    expect(useStore.getState()).toMatchObject({ view: 'designer', refFocus: null, refReturn: null });
    useStore.getState().openRef('t-wait-cause');
    useStore.getState().closeRef();
    expect(useStore.getState()).toMatchObject({ view: 'gloss', refFocus: null });
  });

  it('Справочник: открытая карточка сверху с «назад»; без фокуса блока нет', () => {
    const h = html(React.createElement(RefFocusView, { id: 't-wait-cause', canBack: true, onBack: noop, onClose: noop }));
    expect(h).toContain('data-focus="t-wait-cause"');
    expect(h).toContain('← назад');
    expect(h).toContain('Причина ожидания');
    expect(h).toContain('нет в смене');
    expect(html(React.createElement(RefFocusView, { id: 't-wait-cause', canBack: false, onBack: noop, onClose: noop }))).not.toContain('← назад');
    expect(html(React.createElement(RefFocusView, { id: 't-нет', canBack: false, onBack: noop, onClose: noop }))).toContain('в Справочнике нет');
    // the store in SSR is in its initial state (no focus): no block
    expect(html(React.createElement(GlossaryPanel))).not.toContain('data-focus');
  });
});
