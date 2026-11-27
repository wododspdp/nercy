/**
 * ЗАМКИ ШАГА 5 — патч для GPI, слияние по id, отчёт о недосказанном.
 *
 * АНТИ-ЦИРКУЛЯРНОСТЬ. `splitCycles` снимает обратные дуги обходом в глубину с
 * раскраской — тем же алгоритмом, каким проверяет цикл сам GPI
 * (`server.mjs:449-463`). Поэтому здесь ацикличность результата проверяется
 * ДРУГИМ маршрутом: топологической сортировкой Кана (счётчики входящих). Тест
 * «функция против самой себя» пропустил бы ошибку в самой раскраске.
 */
import { describe, it, expect } from 'vitest';
import {
  buildGpiPatch, splitCycles, mergeGpiBuilds, mergeSummary, readGpiBuilds, gpiExportWarnings, idSurvivesGpi,
  GPI_PATCH_KIND, type GpiBuildLike,
} from './export-gpi.js';
import { setBusinessInfo } from './business-info.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

/** Ацикличность НЕЗАВИСИМЫМ маршрутом: Кан. Пусто на выходе = цикл остался. */
function isAcyclicByKahn(nodes: Array<{ id: string; requires: string[] }>): boolean {
  const ids = new Set(nodes.map((n) => n.id));
  const indeg = new Map(nodes.map((n) => [n.id, n.requires.filter((r) => ids.has(r)).length]));
  const order: string[] = [];
  const queue = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const n of nodes) {
      if (!n.requires.includes(cur)) continue;
      const left = indeg.get(n.id)! - 1;
      indeg.set(n.id, left);
      if (left === 0) queue.push(n.id);
    }
  }
  return order.length === nodes.length;
}

/** Тандем с возвратом на доработку: S1 → QC, QC 20% обратно в S1, 80% на выход. */
const reworkNet = (): SandboxNet => ({
  source: { lambda: 0.8, cv: 1 },
  stations: [
    { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'QC', prob: 1 }] },
    { id: 'QC', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'S1', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] },
  ],
});

describe('перевод маршрута в DAG постройки', () => {
  it('requires — из кого приходит поток', () => {
    const p = buildGpiPatch(reworkNet());
    expect(p.builds.map((n) => n.id)).toEqual(['S1', 'QC']);
    expect(p.builds.find((n) => n.id === 'QC')!.requires).toEqual(['S1']);
  });

  it('🔴 возврат на доработку снят из DAG и НАЗВАН вслух с долей потока', () => {
    const p = buildGpiPatch(reworkNet());
    expect(p.builds.find((n) => n.id === 'S1')!.requires).toEqual([]);
    expect(p.droppedBackEdges).toEqual([{ from: 'QC', to: 'S1', prob: 0.2 }]);
    // независимая проверка: то, что уехало в GPI, ацикличным быть ОБЯЗАНО
    expect(isAcyclicByKahn(p.builds)).toBe(true);
  });

  it('самопетля (повтор на себе) тоже снимается и попадает в отчёт', () => {
    const selfLoop: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'A', prob: 0.3 }, { to: SANDBOX_SINK, prob: 0.7 }] }],
    };
    const p = buildGpiPatch(selfLoop);
    expect(p.builds[0]!.requires).toEqual([]);
    expect(p.droppedBackEdges).toEqual([{ from: 'A', to: 'A', prob: 0.3 }]);
    expect(isAcyclicByKahn(p.builds)).toBe(true);
  });

  it('служебные узлы проходятся насквозь: барьеры не становятся функциями бизнеса', () => {
    const forked: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'FK', prob: 1 }] },
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'JN', prob: 1 }] },
        { id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'JN', prob: 1 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      forks: [{ id: 'FK', branches: ['A', 'B'] }],
      joins: [{ id: 'JN', out: [{ to: 'S2', prob: 1 }] }],
    };
    const p = buildGpiPatch(forked);
    expect(p.builds.map((n) => n.id).sort()).toEqual(['A', 'B', 'S1', 'S2']);
    expect(p.builds.find((n) => n.id === 'A')!.requires).toEqual(['S1']);
    expect(p.builds.find((n) => n.id === 'B')!.requires).toEqual(['S1']);
    expect(p.builds.find((n) => n.id === 'S2')!.requires.sort()).toEqual(['A', 'B']);
  });

  /**
   * 🔴 BLOCKER РЕВЬЮ: дорога ехала в патч отдельным узлом, а описать её было
   * негде — «⛔ без Результата» становилось неснимаемым. Теперь дорога СКВОЗНАЯ:
   * на карту не едет, но связь через неё обязана сохраниться. Замок проверяет
   * ОБА конца — и что дороги нет, и что связь цела (мутация «у дороги нет
   * исходящих» первую редакцию теста переживала).
   */
  it('🔴 дорога СКВОЗНАЯ: на карту не едет, но связь через неё цела', () => {
    const withRoad: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'ROAD', prob: 1 }] },
        { id: 'S2', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
      transits: [{ id: 'ROAD', meanTime: 2, cv: 0.4, out: [{ to: 'S2', prob: 1 }] }],
    };
    const p = buildGpiPatch(withRoad);
    expect(p.builds.map((n) => n.id)).toEqual(['S1', 'S2']);
    expect(p.builds.find((n) => n.id === 'S2')!.requires).toEqual(['S1']);
    expect(JSON.stringify(p)).not.toContain('ROAD');
    expect(JSON.stringify(p)).not.toContain('SINK');
    // и об этом сказано вслух: иначе дорога исчезнет молча
    expect(gpiExportWarnings(withRoad).join(' | ')).toContain('дороги (ROAD) на карту НЕ едут');
  });

  /** Мутация «ветви форка с prob 0» переживала набор: цикла ЧЕРЕЗ барьер не было ни в одной сцене. */
  it('🔴 возврат ЧЕРЕЗ барьер сохраняет долю потока, а не превращается в 0%', () => {
    // возврат идёт ИМЕННО через барьер: QC —0.2→ FK —ветвь→ S1
    const cycleThroughFork: SandboxNet = {
      source: { lambda: 0.4, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'QC', prob: 1 }] },
        { id: 'QC', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'FK', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] },
      ],
      forks: [{ id: 'FK', branches: ['S1'] }],
    };
    const p = buildGpiPatch(cycleThroughFork);
    expect(p.droppedBackEdges.map((e) => `${e.from}→${e.to} ${Math.round(e.prob * 100)}%`)).toEqual(['QC→S1 20%']);
    expect(isAcyclicByKahn(p.builds)).toBe(true);
  });

  /** Мутация «вход источника игнорируется» переживала: сцен с явным `source.route` не было. */
  it('🔴 вход сети задаёт, ЧТО считать возвратом: route меняет направление снятой дуги', () => {
    const twoWay = (route: string): SandboxNet => ({
      source: { lambda: 0.4, cv: 1, route },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.9 }, { to: SANDBOX_SINK, prob: 0.1 }] },
        { id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'A', prob: 0.2 }, { to: SANDBOX_SINK, prob: 0.8 }] },
      ],
    });
    expect(buildGpiPatch(twoWay('A')).droppedBackEdges).toEqual([{ from: 'B', to: 'A', prob: 0.2 }]);
    expect(buildGpiPatch(twoWay('B')).droppedBackEdges).toEqual([{ from: 'A', to: 'B', prob: 0.9 }]);
  });

  it('дубли параллельных рёбер не дают дублей в requires', () => {
    const doubled: SandboxNet = {
      source: { lambda: 0.4, cv: 1 },
      stations: [
        { id: 'A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'B', prob: 0.5 }, { to: 'B', prob: 0.5 }] },
        { id: 'B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    expect(buildGpiPatch(doubled).builds.find((n) => n.id === 'B')!.requires).toEqual(['A']);
  });

  /**
   * 🔴 Мутационная находка. Первая редакция теста смотрела только на СПИСОК
   * узлов — а он собирается из станций и не зависит от обхода вовсе, поэтому
   * снятие второго прохода («дообойти недостижимое») мутацию пережило.
   * Настоящая потеря — СВЯЗЬ внутри оторванной цепочки: без второго прохода
   * `LOST_B` уезжает без единой зависимости, то есть кусок процесса приезжает
   * на карту рассыпанным.
   */
  it('оторванная от входа цепочка едет в патч ЦЕЛИКОМ — с узлами и связями', () => {
    const orphan: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [
        { id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
        { id: 'LOST_A', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'LOST_B', prob: 1 }] },
        { id: 'LOST_B', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] },
      ],
    };
    const p = buildGpiPatch(orphan);
    expect(p.builds.map((n) => n.id)).toEqual(['S1', 'LOST_A', 'LOST_B']);
    expect(p.builds.find((n) => n.id === 'LOST_B')!.requires).toEqual(['LOST_A']);
    expect(isAcyclicByKahn(p.builds)).toBe(true);
  });

  it('одна и та же сеть даёт побайтово один и тот же патч', () => {
    expect(JSON.stringify(buildGpiPatch(reworkNet()))).toBe(JSON.stringify(buildGpiPatch(reworkNet())));
  });
});

describe('чего в патче нет — по решению владельца', () => {
  it('🔴 НИ ОДНОЙ метрики: единицы GPI реальные, время модели безразмерно', () => {
    let n = reworkNet();
    n = setBusinessInfo(n, 'S1', { title: 'Приёмка' });
    const json = JSON.stringify(buildGpiPatch(n));
    for (const key of ['"time"', '"volume"', '"lossPct"', '"manualHours"', '"cost"', '"rho"', '"wq"']) {
      expect(json).not.toContain(key);
    }
    expect(buildGpiPatch(n).metrics).toBe('not-exported');
  });

  it('НИ ОДНОГО поля, которое ведёт GPI: цена, сроки, этаж, этап, иконка, код', () => {
    const json = JSON.stringify(buildGpiPatch(reworkNet()));
    for (const key of ['costMin', 'costMax', 'duration', 'stage', 'floor', 'icon', 'code', 'monthly', 'maturityWeeks']) {
      expect(json).not.toContain(key);
    }
  });

  it('незаполненное поле отсутствует, а не приезжает пустой строкой', () => {
    const p = buildGpiPatch(setBusinessInfo(reworkNet(), 'S1', { title: 'Приёмка' }));
    const s1 = p.builds.find((n) => n.id === 'S1')!;
    expect(s1.title).toBe('Приёмка');
    expect(Object.prototype.hasOwnProperty.call(s1, 'outcome')).toBe(false);
    expect(JSON.stringify(p)).not.toContain('""');
  });

  it('файл себя называет: вид и версия', () => {
    const p = buildGpiPatch(reworkNet());
    expect(p.kind).toBe(GPI_PATCH_KIND);
    expect(p.version).toBe(1);
  });

  /**
   * 🔴 НАЙДЕНО ЖИВЫМ КРУГОМ, а не тестом. Первая редакция патча звала список
   * узлов `nodes` — и старый `importTree` GPI взял его за ДЕРЕВО ТЕХНОЛОГИЙ:
   * тост «Импортировано 2 функций», 83 функции заменены двумя операционными
   * узлами. Разрушение молчаливое, юнит-тестам конструктора невидимое.
   *
   * Замок: ключа `nodes` на верхнем уровне патча нет и быть не должно. Со
   * списком `builds` старый GPI честно отвечает «В файле нет массива nodes».
   */
  it('🔴 в патче НЕТ ключа nodes: у старого GPI он означает «заменить дерево функций»', () => {
    const p = buildGpiPatch(reworkNet()) as unknown as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(p, 'nodes')).toBe(false);
    expect(Array.isArray(p['builds'])).toBe(true);
    // и старый импорт на таком файле именно ОТКАЗЫВАЕТ, а не «успешно» стирает:
    const importedNodes = Array.isArray(p) ? p : (p['nodes'] as unknown[] | undefined);
    expect(Array.isArray(importedNodes) && importedNodes.length > 0).toBe(false);
  });
});

describe('предупреждения перед выгрузкой', () => {
  it('отсутствие названия названо: узел станет «Новая функция»', () => {
    expect(gpiExportWarnings(reworkNet()).join(' | ')).toContain('без названия');
    let named = reworkNet();
    for (const id of ['S1', 'QC']) named = setBusinessInfo(named, id, { title: `имя ${id}` });
    expect(gpiExportWarnings(named).join(' | ')).not.toContain('без названия');
  });

  it('направление вне словаря GPI названо — иначе оно молча станет «system»', () => {
    const n = setBusinessInfo(reworkNet(), 'S1', { branch: 'Логистика' });
    const w = gpiExportWarnings(n).join('\n');
    expect(w).toContain('Логистика');
    /*
     * Текст правился осознанно (шаг «граница branch»): GPI подставляет ID `system`,
     * а не название «Система». Название есть только у ДЕФОЛТНОГО справочника — у
     * тенанта со своими доменами домена `system` может не быть вовсе, и тогда
     * подстановка создаёт сироту (409 в редакторе доменов GPI). Обещать «станет
     * Система» значило бы выдавать чужое умолчание за общее правило.
     */
    expect(w).toContain('system');
    // словарное значение предупреждения не вызывает
    const ok = setBusinessInfo(reworkNet(), 'S1', { branch: 'client' });
    expect(gpiExportWarnings(ok).join('\n')).not.toContain('вне словаря');
  });

  it('🔴 id, который GPI искалечит, назван отказом (он режет всё вне латиницы и цифр)', () => {
    expect(idSurvivesGpi('S1')).toBe(true);
    expect(idSurvivesGpi('')).toBe(false); // пустой id GPI отвергает как «узел без id»
    expect(idSurvivesGpi('приёмка')).toBe(false);
    expect(idSurvivesGpi('S 1')).toBe(false);
    expect(idSurvivesGpi('x'.repeat(61))).toBe(false);
    const cyr: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'Приёмка', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] }],
    };
    expect(gpiExportWarnings(cyr).join('\n')).toContain('id не переживёт GPI');
  });

  /**
   * 🔴 НАЙДЕНО ЖИВОЙ ЗАГРУЗКОЙ. `validateBuilds` GPI (`app.js:1442`) требует
   * непустой `outcome` и отвергает ВЕСЬ файл: «Импорт не выполнен: F84: нет
   * законченного результата». Обещание «подставит умолчание» было для этого
   * поля ложным, и человек перед кнопкой принял бы решение по неверной картине.
   */
  it('🔴 отсутствие «Результата» названо ОТКАЗОМ файла, а не подстановкой умолчания', () => {
    const w = gpiExportWarnings(reworkNet()).join('\n');
    expect(w).toContain('без «Результата»');
    expect(w).toContain('ОТКЛОНИТ загрузку ЦЕЛИКОМ');
    // а когда результат заполнен у всех — этой строки нет
    let full = reworkNet();
    for (const id of ['S1', 'QC']) full = setBusinessInfo(full, id, { outcome: 'есть результат' });
    expect(gpiExportWarnings(full).join('\n')).not.toContain('без «Результата»');
  });

  /**
   * Правила, которыми GPI отвергает файл (`validateBuilds`, `app.js:1435-1450`),
   * перенесены сюда как ЗАМОК на нашу сторону: полностью заполненный патч обязан
   * их проходить. Это не копия чужого кода ради покрытия — это контракт стыка,
   * который мы уже один раз нарушили молча.
   */
  it('полностью заполненный патч проходит правила GPI (outcome/deliverable/acceptance непусты)', () => {
    let n = reworkNet();
    for (const id of ['S1', 'QC']) {
      n = setBusinessInfo(n, id, { title: `узел ${id}`, branch: 'system', outcome: 'о', deliverable: 'д', acceptance: 'п' });
    }
    const merged = mergeGpiBuilds([], buildGpiPatch(n));
    for (const b of merged.builds) {
      for (const key of ['outcome', 'deliverable', 'acceptance']) {
        expect(String(b[key] ?? '').trim(), `${b.id}.${key} пуст — GPI отвергнет весь файл`).not.toBe('');
      }
    }
  });

  /** Ревью: экран молчал про «Что сдаётся», хотя GPI подставляет его за нас шаблоном. */
  it('🔴 «Что сдаётся» тоже названо: подставленный шаблон неотличим от написанного человеком', () => {
    const w = gpiExportWarnings(reworkNet()).join(' | ');
    expect(w).toContain('без «Что сдаётся»');
    expect(w).toContain('Рабочая функция');
  });

  /** Ревью: цитата шаблона приёмки была неполной — первая его строка это сам «Результат». */
  it('шаблон приёмки процитирован ЦЕЛИКОМ, включая свой первый источник', () => {
    const w = gpiExportWarnings(reworkNet()).join(' | ');
    expect(w).toContain('ваш «Результат»');
    expect(w).toContain('Есть инструкция и ответственный');
  });

  it('пустая строка из ЧУЖОГО файла не уезжает в патч значением', () => {
    // такую сеть setBusinessInfo создать не может — только импорт (parseBusiness пропускает '')
    const imported: SandboxNet = {
      ...reworkNet(),
      business: { S1: { title: '', outcome: '   ', branch: '  client  ' } },
    };
    const p = buildGpiPatch(imported);
    const s1 = p.builds.find((n) => n.id === 'S1')!;
    expect(s1.title).toBeUndefined();
    expect(s1.outcome).toBeUndefined();
    expect(s1.branch).toBe('client'); // подрезано, а не «вне словаря»
    expect(gpiExportWarnings(imported).join(' | ')).not.toContain('вне словаря');
    expect(JSON.stringify(p)).not.toContain('""');
  });

  it('видимость клиенту доезжает до патча и до слияния — оба значения', () => {
    for (const value of [true, false]) {
      const n = setBusinessInfo(reworkNet(), 'S1', { clientVisible: value });
      const p = buildGpiPatch(n);
      expect(p.builds.find((b) => b.id === 'S1')!.clientVisible).toBe(value);
      expect(mergeGpiBuilds([], p).builds.find((b) => b.id === 'S1')!['clientVisible']).toBe(value);
    }
    // не задана — поля нет вовсе (умолчание GPI = «видит», навязывать false нельзя)
    const bare = buildGpiPatch(reworkNet()).builds.find((b) => b.id === 'S1')!;
    expect(Object.prototype.hasOwnProperty.call(bare, 'clientVisible')).toBe(false);
  });

  it('отсутствие приёмки названо ШАБЛОНОМ, а не «пустотой»', () => {
    const w = gpiExportWarnings(reworkNet()).join('\n');
    expect(w).toContain('без приёмки');
    expect(w).toContain('ШАБЛОН');
  });

  it('снятые возвраты перечислены с долей', () => {
    expect(gpiExportWarnings(reworkNet()).join('\n')).toContain('QC→S1 (20%)');
  });

  it('о невыгруженных метриках сказано ВСЕГДА, даже когда всё заполнено', () => {
    let n = reworkNet();
    for (const id of ['S1', 'QC']) {
      n = setBusinessInfo(n, id, { title: 't', branch: 'client', outcome: 'o', deliverable: 'd', acceptance: 'a' });
    }
    const w = gpiExportWarnings(n).join('\n');
    expect(w).toContain('метрики узлов НЕ выгружаются');
    expect(w).not.toContain('без приёмки');
  });
});

describe('слияние по id', () => {
  const existing = (): GpiBuildLike[] => [
    { id: 'S1', title: 'Старое имя', costMin: 1500, costMax: 3000, duration: '2–3 недели', stage: 2, floor: 'skeleton', icon: 'sync', code: 'S2-P1', complete: true, requires: [] },
    { id: 'OTHER', title: 'Чужой узел', costMin: 500, costMax: 900, stage: 1 },
  ];

  it('🔴 цена, сроки и этап ПЕРЕЖИВАЮТ загрузку — ради этого патч и заведён', () => {
    let n = reworkNet();
    n = setBusinessInfo(n, 'S1', { title: 'Приёмка заявок', branch: 'client' });
    const r = mergeGpiBuilds(existing(), buildGpiPatch(n));
    const s1 = r.builds.find((b) => b.id === 'S1')!;
    expect(s1['title']).toBe('Приёмка заявок');
    expect(s1['branch']).toBe('client');
    expect(s1['costMin']).toBe(1500);
    expect(s1['costMax']).toBe(3000);
    expect(s1['duration']).toBe('2–3 недели');
    expect(s1['stage']).toBe(2);
    expect(s1['icon']).toBe('sync');
    expect(s1['code']).toBe('S2-P1');
  });

  it('узел GPI, которого нет в модели, остаётся нетронутым', () => {
    const r = mergeGpiBuilds(existing(), buildGpiPatch(reworkNet()));
    expect(r.untouched).toEqual(['OTHER']);
    expect(r.builds.find((b) => b.id === 'OTHER')!['title']).toBe('Чужой узел');
    expect(r.builds).toHaveLength(3); // S1 обновлён, OTHER цел, QC добавлен
  });

  it('незаданное поле НЕ затирает заполненное у GPI', () => {
    // в модели у S1 описания нет вовсе
    const r = mergeGpiBuilds(existing(), buildGpiPatch(reworkNet()));
    expect(r.builds.find((b) => b.id === 'S1')!['title']).toBe('Старое имя');
  });

  it('новый узел добавляется и попадает в отчёт отдельно от обновлённых', () => {
    const r = mergeGpiBuilds(existing(), buildGpiPatch(reworkNet()));
    expect(r.updated).toEqual(['S1']);
    expect(r.added).toEqual(['QC']);
  });

  it('requires из патча перезаписывают старые: топология ведётся конструктором', () => {
    const stale: GpiBuildLike[] = [{ id: 'QC', requires: ['NOPE'], costMin: 10 }];
    const r = mergeGpiBuilds(stale, buildGpiPatch(reworkNet()));
    expect(r.builds.find((b) => b.id === 'QC')!['requires']).toEqual(['S1']);
    expect(r.builds.find((b) => b.id === 'QC')!['costMin']).toBe(10);
  });

  /**
   * 🔴 HIGH РЕВЬЮ: план утверждал «пока не встречается» — неверно. Слияние
   * существует ровно для случая совпадения id, а `stage` совпавшего узла
   * остаётся чужим (например 3), и как только он становится зависимостью
   * нашего нового (stage 0), GPI отвергает ВЕСЬ файл. Экран писал «✅ Слито».
   */
  it('🔴 конфликт этапов назван ДО того, как файл уедет в GPI', () => {
    const existingStaged: GpiBuildLike[] = [{ id: 'S1', stage: 3, costMin: 10 }];
    const r = mergeGpiBuilds(existingStaged, buildGpiPatch(reworkNet()));
    expect(r.stageConflicts).toEqual([{ node: 'QC', requires: 'S1', nodeStage: 0, requiresStage: 3 }]);
    // обратный порядок этапов конфликтом НЕ является
    const ok = mergeGpiBuilds([{ id: 'QC', stage: 5 }], buildGpiPatch(reworkNet()));
    expect(ok.stageConflicts).toEqual([]);
  });

  /**
   * 🔴 MED РЕВЬЮ: `new Map(...)` оставлял последний дубль, и узел GPI ИСЧЕЗАЛ
   * из результата, а отчёт печатал «не тронуто». Молчаливая потеря чужого.
   */
  it('🔴 дубли id в чужом файле — ОТКАЗ, а не потеря узла', () => {
    const dup: GpiBuildLike[] = [{ id: 'X', costMin: 1 }, { id: 'X', costMin: 2 }];
    expect(() => mergeGpiBuilds(dup, buildGpiPatch(reworkNet()))).toThrow(/повторяются id: X/);
  });

  it('слияние не мутирует исходный массив GPI', () => {
    const src = existing();
    const before = JSON.stringify(src);
    mergeGpiBuilds(src, buildGpiPatch(setBusinessInfo(reworkNet(), 'S1', { title: 'Новое' })));
    expect(JSON.stringify(src)).toBe(before);
  });
});

describe('отчёт о слиянии говорит то, о чём молчал экран', () => {
  it('замена requires у обновлённых узлов названа', () => {
    const r = mergeGpiBuilds([{ id: 'S1', costMin: 5, requires: ['чужая-зависимость'] }], buildGpiPatch(reworkNet()));
    const text = mergeSummary(r, 1, 'f.json');
    expect(text).toContain('requires) ЗАМЕНЕНЫ');
    // а когда обновлять нечего — этой строки нет
    expect(mergeSummary(mergeGpiBuilds([], buildGpiPatch(reworkNet())), 1, 'f.json')).not.toContain('ЗАМЕНЕНЫ');
  });

  it('конфликт этапов попадает в текст с числами', () => {
    const r = mergeGpiBuilds([{ id: 'S1', stage: 3 }], buildGpiPatch(reworkNet()));
    const text = mergeSummary(r, 1, 'f.json');
    expect(text).toContain('ОТКЛОНИТ этот файл');
    expect(text).toContain('QC (этап 0) требует S1 (этап 3)');
  });

  it('🔴 пустая исходная карта названа ЗАМЕНОЙ, а не дополнением', () => {
    const r = mergeGpiBuilds([], buildGpiPatch(reworkNet()));
    expect(mergeSummary(r, 0, 'f.json')).toContain('ЗАМЕНА карты');
    expect(mergeSummary(r, 12, 'f.json')).not.toContain('ЗАМЕНА карты');
  });
});

describe('чтение выгрузки GPI', () => {
  it('три формы, которые GPI реально отдаёт', () => {
    const arr = [{ id: 'A' }];
    expect(readGpiBuilds(arr)).toEqual(arr);
    expect(readGpiBuilds({ roadmap: arr })).toEqual(arr);
    expect(readGpiBuilds({ roadmap: { builds: arr } })).toEqual(arr);
  });

  it('🔴 чужой файл — ОТКАЗ с причиной, а не пустая карта', () => {
    expect(() => readGpiBuilds({ nodes: [{ id: 'A' }] })).toThrow(/не выгрузка GPI/);
    expect(() => readGpiBuilds({ roadmap: [{ noId: 1 }] })).toThrow(/не выгрузка GPI/);
    expect(() => readGpiBuilds({ roadmap: [{ id: 1 }] })).toThrow(/не выгрузка GPI/); // id числом — тоже не наш формат
    // 01.10: отказ оставлен (слияние перезаписывает файл целиком), но текст называет узел
    expect(() => readGpiBuilds({ roadmap: [{ id: 'A' }, { id: 'B' }, { id: 1 }] })).toThrow(/узел №3 без строкового id/);
    expect(() => readGpiBuilds({ roadmap: { builds: [{ noId: 1 }] } })).toThrow(/узел №1/);
    expect(() => readGpiBuilds('текст')).toThrow(/не выгрузка GPI/);
    expect(() => readGpiBuilds(null)).toThrow(/не выгрузка GPI/);
  });

  it('пустая карта GPI — это ЗНАЧЕНИЕ (пустой массив), а не отказ', () => {
    expect(readGpiBuilds({ roadmap: [] })).toEqual([]);
  });
});

describe('круг: модель → патч → слияние → правила GPI', () => {
  it('результат слияния проходит проверки, которыми GPI отвергает файл', () => {
    let n = reworkNet();
    n = setBusinessInfo(n, 'S1', { title: 'Приёмка', branch: 'client', acceptance: 'Заявка в системе' });
    n = setBusinessInfo(n, 'QC', { title: 'Контроль', branch: 'system' });
    const r = mergeGpiBuilds([], buildGpiPatch(n));

    const ids = new Set(r.builds.map((b) => String(b.id)));
    // (1) все зависимости существуют — иначе validateBuilds даёт «не найдена зависимость»
    for (const b of r.builds) {
      for (const req of (b['requires'] as string[])) expect(ids.has(req)).toBe(true);
    }
    // (2) id уникальны
    expect(ids.size).toBe(r.builds.length);
    // (3) ацикличность — независимым маршрутом (Кан), а не тем же DFS
    expect(isAcyclicByKahn(r.builds.map((b) => ({ id: String(b.id), requires: b['requires'] as string[] })))).toBe(true);
    // (4) id переживают санитайзер GPI
    for (const id of ids) expect(idSurvivesGpi(id)).toBe(true);
  });

  it('splitCycles: сумма прямых и снятых рёбер равна числу рёбер между бизнес-узлами', () => {
    const { edges, back } = splitCycles(reworkNet());
    // S1→QC, QC→S1 (обратное), QC→SINK не считается
    expect(edges).toHaveLength(1);
    expect(back).toHaveLength(1);
  });
});

/**
 * МУТАЦИИ (прогнаны, каждая обязана ронять свой тест):
 *  1. `if (color.get(e.to) === GREY)` → `=== BLACK` — «возврат снят и назван».
 *  2. `back.push(...)` снять — «возврат назван вслух» + «ацикличность по Кану».
 *  3. в `mergeGpiBuilds` `const target = prev ?? {id}` → `const target = {id: node.id}`
 *     (замена узла целиком) — «цена и сроки переживают».
 *  4. `if (v !== undefined) target[key] = v` → `target[key] = v` — «незаданное не затирает».
 *  5. `untouched` → `[]` и удаление чужих узлов — «узел GPI остаётся нетронутым».
 *  6. `bizIds.has(cur.id)` → пропускать транзиты — «дорога это узел карты».
 *  7. `for (const id of bizIds) if (WHITE) visit(id)` снять — «недостижимый узел в патче».
 *  8. `readGpiBuilds` возвращает `[]` вместо броска — «чужой файл это отказ».
 */
