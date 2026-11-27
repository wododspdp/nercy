/**
 * ЗАМКИ ГРАНИЦЫ `branch`: направления принадлежат ТЕНАНТУ, а не дефолту GPI.
 *
 * Почему это отдельная граница, а не косметика. У GPI справочник веток —
 * не константа: `applyServerState` заменяет его доменами тенанта
 * (`app.js:901-912`), а `normalizeRoadmapBuild` подставляет `system` любой
 * незнакомой ветке (`app.js:626`) — БЕЗУСЛОВНО, даже если такого домена у
 * тенанта нет. Узел тогда ссылается на несуществующий домен, и редактор доменов
 * начинает отвечать 409 «Нельзя убрать домен, на который ссылаются ноды дерева»
 * (`server.mjs:1748`): починить это в GPI уже нельзя, только правкой узлов.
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

/** Выгрузка тенанта со СВОИМИ доменами — так выглядит `state.json` сервера. */
const tenantExport = (ids: string[]): unknown => ({
  roadmap: [{ id: 'existing', title: 'Чужой узел' }],
  domains: ids.map((id) => ({ id, name: id.toUpperCase(), color: '#8a8f98' })),
});

describe('справочник направлений читается из выгрузки тенанта', () => {
  it('домены тенанта вычитываются, дефолт остаётся при их отсутствии', () => {
    // цвет теперь тоже читается: без него GPI отбрасывает домен целиком (app.js:903)
    expect(readGpiDomains(tenantExport(['sales', 'ops']))).toEqual([
      { id: 'sales', name: 'SALES', color: '#8a8f98' }, { id: 'ops', name: 'OPS', color: '#8a8f98' },
    ]);
    // пустой массив = «тенант на дефолте», а не «доменов нет»
    expect(readGpiDomains({ roadmap: [], domains: [] })).toBeNull();
    expect(readGpiDomains({ roadmap: [] })).toBeNull();
    expect(readGpiDomains('мусор')).toBeNull();
    // «всё или ничего» → локально (01.10): битый домен (без id) отброшен и НАЗВАН, годные — справочник тенанта
    // (раньше весь справочник молча подменялся дефолтным)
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
 * НАХОДКИ РЕВЬЮ ПО ЧУЖОМУ КОДУ (проверены замером в самом GPI).
 */
describe('форматы выгрузок GPI и их ловушки', () => {
  /**
   * 🔴 HIGH: кнопка «Экспорт JSON» в GPI кладёт справочник в `roadmap.branches`
   * (`app.js:5231`), а не в корневой `domains` — это `state.json` сервера. Узлы из
   * такого файла мы читали, а домены нет: человек грузил НАСТОЯЩУЮ выгрузку, видел
   * «✅ Слито», и тут же — «справочник ДЕФОЛТНЫЙ». Вместе со справочником исчезали
   * и предупреждение про чужую ветку, и ⛔ про 409.
   */
  it('🔴 домены читаются и из state.json, и из выгрузки кнопкой (roadmap.branches)', () => {
    const uiExport = {
      roadmap: {
        branches: [{ id: 'sales', name: 'Продажи', color: '#c0392b' }, { id: 'ops', name: 'Операции', color: '#2980b9' }],
        builds: [{ id: 'existing', title: 'Чужой' }],
      },
    };
    expect(readGpiDomains(uiExport)?.map((d) => d.id)).toEqual(['sales', 'ops']);
    // и предупреждения после такого файла работают так же, как со state.json
    const w = gpiExportWarnings(net('client'), undefined, readGpiDomains(uiExport)).join(' ');
    expect(w).toContain('вне словаря этого тенанта');
    expect(w).toContain('НЕТ домена «system»');
  });

  /**
   * 🔴 GPI берёт домен только с непустым `color` (`app.js:903`), а отбросив хотя бы
   * один — оставляет ДЕФОЛТНУЮ шестёрку целиком. Значит наш «тенантский» справочник
   * мог описывать словарь, которого у него нет.
   */
  it('🔴 домен без цвета: сказано, что GPI отбросит справочник и вернётся к дефолту', () => {
    const noColor = readGpiDomains({ domains: [{ id: 'sales', name: 'Продажи' }] });
    expect(domainsGpiWillDrop(noColor)).toEqual(['sales']);
    expect(gpiExportWarnings(net('sales'), undefined, noColor).join(' ')).toContain('нет цвета');
    // с цветом претензии нет
    const withColor = readGpiDomains({ domains: [{ id: 'sales', name: 'Продажи', color: '#c0392b' }] });
    expect(domainsGpiWillDrop(withColor)).toEqual([]);
    expect(gpiExportWarnings(net('sales'), undefined, withColor).join(' ')).not.toContain('нет цвета');
  });

  /**
   * 🔴 BLOCKER стыка: у тенанта с ПУСТОЙ картой вкладка GPI держит в памяти
   * дефолтное дерево (83 узла), и наш импорт сохраняет их ему на сервер вместе с
   * патчем — все становятся сиротами. Дефект чужой, но триггерит его наш файл.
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
    // дефолт: направление знакомо, претензий нет
    expect(gpiExportWarnings(withClient).join(' ')).not.toContain('направление вне');
    // тенант со своими доменами: то же значение — уже чужое
    const domains = readGpiDomains(tenantExport(['sales', 'ops', 'system']));
    const w = gpiExportWarnings(withClient, undefined, domains).join(' ');
    expect(w).toContain('направление вне словаря этого тенанта');
    expect(w).toContain('S1→«client»');
  });

  /**
   * 🔴 ГЛАВНОЕ ПОСЛЕДСТВИЕ, а не «узел не в той колонке»: GPI подставит `system`
   * даже когда такого домена нет, и редактор доменов сломается 409-й.
   */
  it('🔴 у тенанта нет домена «system» → предупреждение про 409 в редакторе доменов', () => {
    const domains = readGpiDomains(tenantExport(['sales', 'ops']));
    const w = gpiExportWarnings(net('client'), undefined, domains).join(' ');
    expect(w).toContain('НЕТ домена «system»');
    expect(w).toContain('409');
    // а если «system» у тенанта есть — этой строки нет: пугать нечем
    const safe = readGpiDomains(tenantExport(['sales', 'system']));
    expect(gpiExportWarnings(net('client'), undefined, safe).join(' ')).not.toContain('НЕТ домена «system»');
  });

  it('🔴 узел БЕЗ направления у такого тенанта — та же ловушка', () => {
    const domains = readGpiDomains(tenantExport(['sales', 'ops']));
    const w = gpiExportWarnings(net(), undefined, domains).join(' ');
    expect(w).toContain('без направления');
    expect(w).toContain('409');
    /*
     * При дефолтном справочнике `system` существует, поэтому здесь не ⛔ с 409, а ⚠:
     * узел всё равно уедет в отдельную колонку карты, и молчать об этом нельзя
     * (находка ревью — раньше строка гейтилась отсутствием домена).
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
   * 🔴 HIGH: «слитый» файл GPI отвергнет — его `importTree` требует массив `nodes`
   * раньше, чем смотрит `roadmap.builds`, и до второй ветки не доходит. Рапорт
   * «Слито» без этой оговорки — обещание, которого путь не выполняет.
   */
  it('🔴 сказано, что merged-файл интерфейс GPI не примет', () => {
    const report = mergeGpiBuilds([{ id: 'existing', title: 'Чужой' }], buildGpiPatch(net('client')));
    const text = mergeSummary(report, 1, 'merged.json');
    expect(text).toContain('импорт в интерфейсе GPI его отвергнет');
    expect(text).toContain('В файле нет массива nodes');
    expect(text).toContain('загрузить в GPI сам ПАТЧ');
  });

  /**
   * 🔴 MED: ни `state.json`, ни выгрузка из UI не несут id тенанта. Дешёвый сигнал —
   * непустая карта, в которой не совпал НИ ОДИН наш узел.
   */
  it('🔴 непустая чужая карта без единого совпадения помечается как «возможно, другой тенант»', () => {
    const alien = mergeGpiBuilds([{ id: 'nothing-of-ours', title: 'Чужой' }], buildGpiPatch(net('client')));
    expect(mergeSummary(alien, 1, 'x.json')).toContain('ДРУГОГО тенанта');
    // а когда узлы совпали — такой строки нет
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
