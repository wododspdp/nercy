/**
 * The hash of computed results covers what each calculation really reads.
 *  • "Departments and motivation" read from `net.costs` only the hourly waiting price, the currency and units per week: a price edit on
 *    the money screen (`setEconomics` → `net.costs`) does not reset them; editing any of the three does;
 *  • "Report" (money depends on all prices) is reset by any price;
 *  • without extra prices the "Departments" hash equals the previous one (records saved before the change are not lost);
 *  • the whitelist is reconciled with the calculation sources: a new `costs.X` in them without an entry in `ORG_COST_KEYS` is a red test
 *    (otherwise results would read "fresh" on prices the numbers depend on).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RENTAL_LIKE } from './motivation-rental.fixture.js';
import { departmentsAndMotivation } from './report-sections.js';
import { calcModelHash, ORG_COST_KEYS } from './calc-persist.js';
import { createCalcStore } from '../calc-store.js';
import { isOrgDm, orgCalcFor, orgKey, useOrgStore, type OrgDm } from '../org-store.js';
import { isReportExtras, reportCalcFor, reportKey } from '../report-store.js';
import { useSandboxStore } from '../sandbox-store.js';
import { OrgView } from '../components/OrgPanel.js';
import { orgView } from './org-view.js';
import type { SandboxNet } from './sandbox.js';

const W = { seed: 5, warmup: 100, horizon: 2000 };
const REPS = 3;
const RES = { replications: REPS };

let dm: OrgDm;
beforeAll(() => { dm = departmentsAndMotivation(RENTAL_LIKE, { ...W, replications: REPS }); });

/** A price edit by the real producer — the money screen's action; returns the network after the edit. */
function editPrice(net: SandboxNet, patch: Parameters<ReturnType<typeof useSandboxStore.getState>['setEconomics']>[0]): SandboxNet {
  useSandboxStore.setState({ net });
  useSandboxStore.getState().setEconomics(patch);
  const nx = useSandboxStore.getState().net;
  expect(nx).not.toBe(net); // the edit is accepted (not the stop phase, the price is valid)
  return nx;
}

describe('Б-378: правка цены не сбрасывает «Отделы», но сбрасывает «Отчёт»', () => {
  it('цена экрана денег (выручка, цена прибора, штраф) — «Отделы» свежи, «Отчёт» устарел', () => {
    const org = createCalcStore<OrgDm>('t.org', isOrgDm, () => null);
    org.getState().put(RENTAL_LIKE, orgKey(RENTAL_LIKE, W, REPS), dm);
    const rep = createCalcStore('t.rep', isReportExtras, () => null);
    const x = { robust: null, robustness: { holds: ['держится'], measure: [] }, robustnessRefusal: null, dm };
    rep.getState().put(RENTAL_LIKE, reportKey(RENTAL_LIKE, { ...W, replications: REPS }, REPS), x);
    for (const patch of [{ revenuePerUnit: 77 }, { costPerServer: 3 }, { slaBreachPenalty: 9 }, { lostPenalty: 1 }]) {
      const nx = editPrice(RENTAL_LIKE, patch);
      const o = orgCalcFor(org.getState(), nx, W, RES);
      expect(o.state).toBe('fresh');
      expect(o.dm).toBe(dm);
      expect(o.net).toBe(nx);
      expect(reportCalcFor(rep.getState(), nx, { ...W, replications: REPS }, RES).state).toBe('stale');
    }
  });

  it('цены, которые «Отделы» читают (ожидание, валюта, единиц в неделе), — «устарело»', () => {
    const org = createCalcStore<OrgDm>('t.org2', isOrgDm, () => null);
    org.getState().put(RENTAL_LIKE, orgKey(RENTAL_LIKE, W, REPS), dm);
    const c = RENTAL_LIKE.costs!;
    for (const costs of <Array<NonNullable<SandboxNet['costs']>>>[
      { ...c, waitPerHour: { '*': 3 } },
      { ...c, waitPerHour: { '*': 2, vip: 5 } },
      { ...c, currency: '₽' },
      { ...c, unitsPerWeek: 40 },
    ]) {
      expect(orgCalcFor(org.getState(), { ...RENTAL_LIKE, costs }, W, RES).state).toBe('stale');
    }
    // no prices at all is another model too
    const { costs: _c, ...bare } = RENTAL_LIKE;
    expect(calcModelHash(bare as SandboxNet, 'org')).not.toBe(calcModelHash(RENTAL_LIKE, 'org'));
  });

  it('без лишних цен хэш «Отделов» = хэшу всей сети (записи до Б-378 не теряются); лишняя цена — только в «Отчёте»', () => {
    expect(calcModelHash(RENTAL_LIKE, 'org')).toBe(calcModelHash(RENTAL_LIKE));
    const nx = { ...RENTAL_LIKE, costs: { ...RENTAL_LIKE.costs!, perLost: 5 } };
    expect(calcModelHash(nx, 'org')).toBe(calcModelHash(RENTAL_LIKE, 'org'));
    expect(calcModelHash(nx)).not.toBe(calcModelHash(RENTAL_LIKE));
  });

  it('рендер «Отделов» после правки цены на экране денег — «посчитано для текущей модели», не «устарело»', () => {
    // the container reads the store (in the browser; SSR zustand returns the initial state) — here is the same wiring as in OrgPanel:
    // orgCalcFor over the store → orgView over the render network → OrgView
    const render = (net: SandboxNet): string => {
      const got = orgCalcFor(useOrgStore.getState(), net, W, RES);
      const view = got.dm == null || got.net === null ? null : orgView(got.net, got.dm.dep, got.dm.mot, { anonymize: true });
      return renderToStaticMarkup(React.createElement(OrgView, { view, state: got.state, hasDeps: true, anonymize: true, onToggle: () => {}, onCompute: () => {}, onCsv: () => {} }));
    };
    useOrgStore.setState({ live: null, saved: [] });
    useOrgStore.getState().put(RENTAL_LIKE, orgKey(RENTAL_LIKE, W, REPS), dm);
    const nx = editPrice(RENTAL_LIKE, { revenuePerUnit: 77 });
    const html = render(nx);
    expect(html).toContain('data-org-state="fresh"');
    expect(html).toContain('посчитано для текущей модели и прогона');
    expect(html).toContain('data-org-tables');
    expect(html).not.toContain('opacity');
    // while editing the hourly waiting price gives "stale"
    const html2 = render({ ...nx, costs: { ...nx.costs!, waitPerHour: { '*': 9 } } });
    expect(html2).toContain('data-org-state="stale"');
    expect(html2).toContain('модель или прогон изменились');
  });
});

describe('Б-378: белый список цен «Отделов» сверен с исходниками расчёта', () => {
  const src = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
  const FILES = ['./departments.ts', './motivation.ts', './org-view.ts', '../components/OrgPanel.tsx'];
  it('каждое `costs` в них — только ключ из ORG_COST_KEYS, и каждый ключ списка читается', () => {
    const used = new Set<string>();
    for (const f of FILES) {
      for (const m of src(f).matchAll(/\bcosts\b([?!]*\.(\w+))?/g)) {
        const k = m[2];
        if (k === undefined || !(ORG_COST_KEYS as readonly string[]).includes(k)) throw new Error(`${f}: «${m[0]}» — цена вне ORG_COST_KEYS (Б-378)`);
        used.add(k);
      }
    }
    expect([...used].sort()).toEqual([...ORG_COST_KEYS].sort());
  });
});
