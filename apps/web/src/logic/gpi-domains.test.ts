/**
 * LOCKS ON THE `branch` BOUNDARY: directions belong to the TENANT, not to the GPI default.
 *
 * Why this is a separate boundary and not cosmetics. In GPI the branch dictionary is
 * not a constant: `applyServerState` replaces it with the tenant's domains,
 * and `normalizeRoadmapBuild` substitutes `system` for any
 * unfamiliar branch — UNCONDITIONALLY, even if the tenant has no such
 * domain. The node then refers to a non-existent domain, and the domain editor
 * starts answering 409 (a domain referenced by tree nodes cannot be removed):
 * this can no longer be fixed in GPI, only by editing the nodes.
 */
import { describe, it, expect } from 'vitest';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { setBusinessInfo } from './business-info.js';
import {
  readGpiDomains, readGpiDomainsReport, branchesFor, gpiExportWarnings, domainsGpiWillDrop, tenantHasNoMap,
  mergeGpiBuilds, mergeSummary, buildGpiPatch, GPI_BRANCHES,
} from './export-gpi.js';

const net = (branch?: string): SandboxNet => {
  const base: SandboxNet = {
    source: { lambda: 0.5, cv: 1 },
    stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
  };
  const described = setBusinessInfo(base, 'S1', {
    title: 'Приём заявки', outcome: 'Заявка принята', deliverable: 'Заявка', acceptance: 'Поля заполнены',
    ...(branch !== undefined ? { branch } : {}),
  });
  return described;
};

/** A tenant export with ITS OWN domains — this is what the server's `state.json` looks like. */
const tenantExport = (ids: string[]): unknown => ({
  roadmap: [{ id: 'existing', title: 'Чужой узел' }],
  domains: ids.map((id) => ({ id, name: id.toUpperCase(), color: '#8a8f98' })),
});

describe('справочник направлений читается из выгрузки тенанта', () => {
  it('домены тенанта вычитываются, дефолт остаётся при их отсутствии', () => {
    // the colour is now read too: without it GPI discards the domain entirely
    expect(readGpiDomains(tenantExport(['sales', 'ops']))).toEqual([
      { id: 'sales', name: 'SALES', color: '#8a8f98' }, { id: 'ops', name: 'OPS', color: '#8a8f98' },
    ]);
    // an empty array = "the tenant is on the default", not "there are no domains"
    expect(readGpiDomains({ roadmap: [], domains: [] })).toBeNull();
    expect(readGpiDomains({ roadmap: [] })).toBeNull();
    expect(readGpiDomains('мусор')).toBeNull();
    // "all or nothing" → local: a broken domain (without an id) is discarded and NAMED, the valid ones are the tenant's dictionary
    // (previously the whole dictionary was silently replaced by the default one)
    expect(readGpiDomains({ domains: [{ id: 'ok', name: 'Ok' }, { name: 'без id' }] })).toEqual([{ id: 'ok', name: 'Ok' }]);
    expect(readGpiDomainsReport({ domains: [{ id: 'ok', name: 'Ok' }, { name: 'без id' }, null] }).dropped).toEqual([
      'domains[1]: нет строкового id — домен отброшен', 'domains[2]: нет строкового id — домен отброшен',
    ]);
    expect(readGpiDomainsReport({ roadmap: { branches: [{ name: 'x' }] } })).toEqual({ domains: null, dropped: ['roadmap.branches[0]: нет строкового id — домен отброшен'] });
    expect(readGpiDomainsReport({ domains: [{ id: 'a' }] }).dropped).toEqual([]);
  });

  it('branchesFor: есть домены — они, нет — дефолтная шестёрка GPI', () => {
    expect(branchesFor(null)).toBe(GPI_BRANCHES);
    expect(branchesFor(undefined)).toBe(GPI_BRANCHES);
    expect(branchesFor([{ id: 'sales', name: 'Продажи' }]).map((b) => b.id)).toEqual(['sales']);
  });
});

/**
 * FINDINGS ABOUT FOREIGN CODE (verified by measurement in GPI itself).
 */
describe('форматы выгрузок GPI и их ловушки', () => {
  /**
   * The "Export JSON" button in GPI puts the dictionary into `roadmap.branches`,
   * not into the root `domains` — that one is the server's `state.json`. We read nodes from
   * such a file but not domains: a person loaded a REAL export, saw
   * "✅ Merged", and right away — "the dictionary is the DEFAULT one". Together with the dictionary vanished
   * both the warning about a foreign branch and the ⛔ about 409.
   */
  it('🔴 домены читаются и из state.json, и из выгрузки кнопкой (roadmap.branches)', () => {
    const uiExport = {
      roadmap: {
        branches: [{ id: 'sales', name: 'Продажи', color: '#c0392b' }, { id: 'ops', name: 'Операции', color: '#2980b9' }],
        builds: [{ id: 'existing', title: 'Чужой' }],
      },
    };
    expect(readGpiDomains(uiExport)?.map((d) => d.id)).toEqual(['sales', 'ops']);
    // and warnings after such a file work the same as with state.json
    const w = gpiExportWarnings(net('client'), undefined, readGpiDomains(uiExport)).join(' ');
    expect(w).toContain('вне словаря этого тенанта');
    expect(w).toContain('НЕТ домена «system»');
  });

  /**
   * GPI takes a domain only with a non-empty `color`, and having discarded at least
   * one keeps the whole DEFAULT set of six. So our "tenant" dictionary
   * could describe a vocabulary the tenant does not have.
   */
  it('🔴 домен без цвета: сказано, что GPI отбросит справочник и вернётся к дефолту', () => {
    const noColor = readGpiDomains({ domains: [{ id: 'sales', name: 'Продажи' }] });
    expect(domainsGpiWillDrop(noColor)).toEqual(['sales']);
    expect(gpiExportWarnings(net('sales'), undefined, noColor).join(' ')).toContain('нет цвета');
    // with a colour there is no complaint
    const withColor = readGpiDomains({ domains: [{ id: 'sales', name: 'Продажи', color: '#c0392b' }] });
    expect(domainsGpiWillDrop(withColor)).toEqual([]);
    expect(gpiExportWarnings(net('sales'), undefined, withColor).join(' ')).not.toContain('нет цвета');
  });

  /**
   * For a tenant with an EMPTY map the GPI tab keeps the
   * default tree (83 nodes) in memory, and our import saves them to its server together with
   * the patch — all become orphans. The defect is foreign, but our file triggers it.
   */
  it('🔴 пустая карта тенанта распознаётся по обеим формам выгрузки', () => {
    expect(tenantHasNoMap({ roadmap: [] })).toBe(true);
    expect(tenantHasNoMap({ roadmap: { builds: [] } })).toBe(true);
    expect(tenantHasNoMap({ roadmap: [{ id: 'x' }] })).toBe(false);
    expect(tenantHasNoMap({ roadmap: { builds: [{ id: 'x' }] } })).toBe(false);
    expect(tenantHasNoMap('мусор')).toBe(false);
  });
});

describe('чужое направление названо ОТНОСИТЕЛЬНО тенанта', () => {
  it('🔴 «client» законен по дефолту, но чужой для тенанта с другими доменами', () => {
    const withClient = net('client');
    // the default: the direction is familiar, no complaints
    expect(gpiExportWarnings(withClient).join(' ')).not.toContain('направление вне');
    // a tenant with its own domains: the same value is already foreign
    const domains = readGpiDomains(tenantExport(['sales', 'ops', 'system']));
    const w = gpiExportWarnings(withClient, undefined, domains).join(' ');
    expect(w).toContain('направление вне словаря этого тенанта');
    expect(w).toContain('S1→«client»');
  });

  /**
   * THE MAIN CONSEQUENCE, not "a node in the wrong column": GPI will substitute `system`
   * even when there is no such domain, and the domain editor will break with a 409.
   */
  it('🔴 у тенанта нет домена «system» → предупреждение про 409 в редакторе доменов', () => {
    const domains = readGpiDomains(tenantExport(['sales', 'ops']));
    const w = gpiExportWarnings(net('client'), undefined, domains).join(' ');
    expect(w).toContain('НЕТ домена «system»');
    expect(w).toContain('409');
    // and if the tenant has "system" — this line is absent: nothing to warn about
    const safe = readGpiDomains(tenantExport(['sales', 'system']));
    expect(gpiExportWarnings(net('client'), undefined, safe).join(' ')).not.toContain('НЕТ домена «system»');
  });

  it('🔴 узел БЕЗ направления у такого тенанта — та же ловушка', () => {
    const domains = readGpiDomains(tenantExport(['sales', 'ops']));
    const w = gpiExportWarnings(net(), undefined, domains).join(' ');
    expect(w).toContain('без направления');
    expect(w).toContain('409');
    /*
     * With the default dictionary `system` exists, so here it is not ⛔ with a 409 but ⚠:
     * the node will still go to a separate column of the map, and this must not be passed over in silence
     * (previously the line was gated by the absence of the domain).
     */
    const dflt = gpiExportWarnings(net()).join(' ');
    expect(dflt).toContain('без направления');
    expect(dflt).toContain('отдельная колонка');
    expect(dflt).not.toContain('409');
  });

  it('направление ИЗ словаря тенанта претензий не вызывает', () => {
    const domains = readGpiDomains(tenantExport(['sales', 'ops']));
    expect(gpiExportWarnings(net('sales'), undefined, domains).join(' ')).not.toContain('направление вне');
  });
});

describe('отчёт о слиянии не обещает того, чего путь не выполняет', () => {
  /**
   * GPI will reject the "merged" file — its `importTree` requires the `nodes` array
   * before it looks at `roadmap.builds`, and never reaches the second branch. A report
   * "Merged" without this caveat is a promise the path does not keep.
   */
  it('🔴 сказано, что merged-файл интерфейс GPI не примет', () => {
    const report = mergeGpiBuilds([{ id: 'existing', title: 'Чужой' }], buildGpiPatch(net('client')));
    const text = mergeSummary(report, 1, 'merged.json');
    expect(text).toContain('импорт в интерфейсе GPI его отвергнет');
    expect(text).toContain('В файле нет массива nodes');
    expect(text).toContain('загрузить в GPI сам ПАТЧ');
  });

  /**
   * Neither `state.json` nor the UI export carries the tenant id. A cheap signal is
   * a non-empty map in which NOT A SINGLE node of ours matched.
   */
  it('🔴 непустая чужая карта без единого совпадения помечается как «возможно, другой тенант»', () => {
    const alien = mergeGpiBuilds([{ id: 'nothing-of-ours', title: 'Чужой' }], buildGpiPatch(net('client')));
    expect(mergeSummary(alien, 1, 'x.json')).toContain('ДРУГОГО тенанта');
    // and when nodes matched — there is no such line
    const ours = mergeGpiBuilds([{ id: 'S1', title: 'Наш' }], buildGpiPatch(net('client')));
    expect(mergeSummary(ours, 1, 'x.json')).not.toContain('ДРУГОГО тенанта');
  });

  it('🔴 узел без направления назван ДАЖЕ когда домен system у тенанта есть', () => {
    const withSystem = readGpiDomains({ domains: [{ id: 'sales', name: 'S', color: '#111' }, { id: 'system', name: 'Система', color: '#222' }] });
    const w = gpiExportWarnings(net(), undefined, withSystem).join(' ');
    expect(w).toContain('без направления');
    expect(w).toContain('отдельная колонка');
  });
});
