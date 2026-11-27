/**
 * LOCKS for the GPI patch, merge by id, and the report on what is left unsaid.
 *
 * ANTI-CIRCULARITY. `splitCycles` removes back edges by a depth-first traversal with
 * colouring — the same algorithm GPI itself uses to check for cycles.
 * So acyclicity of the result is checked here
 * by ANOTHER route: Kahn's topological sort (in-degree counters). A test of
 * "the function against itself" would miss an error in the colouring.
 */
import { describe, it, expect } from 'vitest';
import {
  buildGpiPatch, splitCycles, mergeGpiBuilds, mergeSummary, readGpiBuilds, gpiExportWarnings, idSurvivesGpi,
  GPI_PATCH_KIND, type GpiBuildLike,
} from './export-gpi.js';
import { setBusinessInfo } from './business-info.js';
import { SANDBOX_SINK, type SandboxNet } from './sandbox.js';

/** Acyclicity by an INDEPENDENT route: Kahn. Empty output = a cycle remains. */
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

/** A tandem with a return for rework: S1 → QC, QC sends 20% back to S1, 80% to the exit. */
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
    // an independent check: what went to GPI MUST be acyclic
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
   * The road used to go into the patch as a separate node with nowhere to
   * describe it — "⛔ no Outcome" became impossible to clear. Now the road is PASS-THROUGH:
   * it does not go onto the map, but the link through it must be preserved. The lock checks
   * BOTH ends — that there is no road and that the link is intact (the mutation "the road has no
   * outgoing edges" survived the first version of the test).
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
    // and this is said out loud: otherwise the road would vanish silently
    expect(gpiExportWarnings(withRoad).join(' | ')).toContain('дороги (ROAD) на карту НЕ едут');
  });

  /** The mutation "fork branches with prob 0" survived the suite: no scene had a cycle THROUGH a barrier. */
  it('🔴 возврат ЧЕРЕЗ барьер сохраняет долю потока, а не превращается в 0%', () => {
    // the return goes EXACTLY through the barrier: QC —0.2→ FK —branch→ S1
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

  /** The mutation "the source entry is ignored" survived: there were no scenes with an explicit `source.route`. */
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
   * A mutation-testing finding. The first version of the test looked only at the LIST
   * of nodes — which is built from stations and does not depend on the traversal at all, so
   * removing the second pass ("traverse the unreachable") survived.
   * The real loss is the LINK inside a detached chain: without the second pass
   * `LOST_B` leaves without a single dependency, i.e. a piece of the process arrives
   * on the map scattered.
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
   * FOUND BY A LIVE ROUND TRIP, not by a test. The first version of the patch called the node
   * list `nodes` — and the old GPI `importTree` took it for the TECHNOLOGY TREE:
   * the toast said "Imported 2 functions", and 83 functions were replaced by two operational
   * nodes. The destruction is silent and invisible to the builder's unit tests.
   *
   * The lock: there is no `nodes` key at the top level of the patch, and there must not be. With
   * a `builds` list the old GPI honestly answers "the file has no nodes array".
   */
  it('🔴 в патче НЕТ ключа nodes: у старого GPI он означает «заменить дерево функций»', () => {
    const p = buildGpiPatch(reworkNet()) as unknown as Record<string, unknown>;
    expect(Object.prototype.hasOwnProperty.call(p, 'nodes')).toBe(false);
    expect(Array.isArray(p['builds'])).toBe(true);
    // and the old import really REFUSES such a file instead of "successfully" erasing:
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
     * The text was changed deliberately: GPI substitutes the ID `system`,
     * not the display name. The name exists only in the DEFAULT dictionary — a
     * tenant with its own domains may have no `system` domain at all, and then
     * the substitution creates an orphan (409 in the GPI domain editor). Promising the default
     * display name would present someone else's default as a general rule.
     */
    expect(w).toContain('system');
    // a dictionary value does not trigger the warning
    const ok = setBusinessInfo(reworkNet(), 'S1', { branch: 'client' });
    expect(gpiExportWarnings(ok).join('\n')).not.toContain('вне словаря');
  });

  it('🔴 id, который GPI искалечит, назван отказом (он режет всё вне латиницы и цифр)', () => {
    expect(idSurvivesGpi('S1')).toBe(true);
    expect(idSurvivesGpi('')).toBe(false); // GPI rejects an empty id as "a node without an id"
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
   * FOUND BY A LIVE UPLOAD. GPI's `validateBuilds` requires
   * a non-empty `outcome` and rejects the WHOLE file: "Import failed: F84: no
   * finished outcome". The promise "a default will be substituted" was false for this
   * field, and a person would decide on a wrong picture before pressing the button.
   */
  it('🔴 отсутствие «Результата» названо ОТКАЗОМ файла, а не подстановкой умолчания', () => {
    const w = gpiExportWarnings(reworkNet()).join('\n');
    expect(w).toContain('без «Результата»');
    expect(w).toContain('ОТКЛОНИТ загрузку ЦЕЛИКОМ');
    // and when everyone has an outcome filled in, this line is absent
    let full = reworkNet();
    for (const id of ['S1', 'QC']) full = setBusinessInfo(full, id, { outcome: 'есть результат' });
    expect(gpiExportWarnings(full).join('\n')).not.toContain('без «Результата»');
  });

  /**
   * The rules by which GPI rejects a file (`validateBuilds`)
   * are carried over here as a LOCK on our side: a fully filled patch must
   * pass them. This is not a copy of foreign code for coverage — it is the contract of the interface,
   * which has already been broken silently once.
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

  /** The screen said nothing about the "deliverable" field although GPI fills it in for us from a template. */
  it('🔴 «Что сдаётся» тоже названо: подставленный шаблон неотличим от написанного человеком', () => {
    const w = gpiExportWarnings(reworkNet()).join(' | ');
    expect(w).toContain('без «Что сдаётся»');
    expect(w).toContain('Рабочая функция');
  });

  /** The quoted acceptance template was incomplete — its first line is the "Outcome" itself. */
  it('шаблон приёмки процитирован ЦЕЛИКОМ, включая свой первый источник', () => {
    const w = gpiExportWarnings(reworkNet()).join(' | ');
    expect(w).toContain('ваш «Результат»');
    expect(w).toContain('Есть инструкция и ответственный');
  });

  it('пустая строка из ЧУЖОГО файла не уезжает в патч значением', () => {
    // setBusinessInfo cannot create such a network — only import can (parseBusiness lets '' through)
    const imported: SandboxNet = {
      ...reworkNet(),
      business: { S1: { title: '', outcome: '   ', branch: '  client  ' } },
    };
    const p = buildGpiPatch(imported);
    const s1 = p.builds.find((n) => n.id === 'S1')!;
    expect(s1.title).toBeUndefined();
    expect(s1.outcome).toBeUndefined();
    expect(s1.branch).toBe('client'); // trimmed, not "outside the dictionary"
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
    // not set — the field is absent altogether (GPI's default is "visible"; forcing false is not allowed)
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
    expect(r.builds).toHaveLength(3); // S1 updated, OTHER intact, QC added
  });

  it('незаданное поле НЕ затирает заполненное у GPI', () => {
    // in the model S1 has no description at all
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
   * Stage conflicts do occur. A merge
   * exists exactly for the case of matching ids, and the `stage` of the matched node
   * stays foreign (e.g. 3); as soon as it becomes a dependency
   * of our new node (stage 0), GPI rejects the WHOLE file. The screen used to say "✅ Merged".
   */
  it('🔴 конфликт этапов назван ДО того, как файл уедет в GPI', () => {
    const existingStaged: GpiBuildLike[] = [{ id: 'S1', stage: 3, costMin: 10 }];
    const r = mergeGpiBuilds(existingStaged, buildGpiPatch(reworkNet()));
    expect(r.stageConflicts).toEqual([{ node: 'QC', requires: 'S1', nodeStage: 0, requiresStage: 3 }]);
    // the reverse order of stages is NOT a conflict
    const ok = mergeGpiBuilds([{ id: 'QC', stage: 5 }], buildGpiPatch(reworkNet()));
    expect(ok.stageConflicts).toEqual([]);
  });

  /**
   * `new Map(...)` kept the last duplicate, and a GPI node DISAPPEARED
   * from the result while the report printed "untouched". A silent loss of foreign data.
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
    // and when there is nothing to update this line is absent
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
    expect(() => readGpiBuilds({ roadmap: [{ id: 1 }] })).toThrow(/не выгрузка GPI/); // a numeric id is not our format either
    // the refusal stays (a merge overwrites the whole file), but the text names the node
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
    // (1) all dependencies exist — otherwise validateBuilds reports "dependency not found"
    for (const b of r.builds) {
      for (const req of (b['requires'] as string[])) expect(ids.has(req)).toBe(true);
    }
    // (2) ids are unique
    expect(ids.size).toBe(r.builds.length);
    // (3) acyclicity — by an independent route (Kahn), not the same DFS
    expect(isAcyclicByKahn(r.builds.map((b) => ({ id: String(b.id), requires: b['requires'] as string[] })))).toBe(true);
    // (4) ids survive the GPI sanitizer
    for (const id of ids) expect(idSurvivesGpi(id)).toBe(true);
  });

  it('splitCycles: сумма прямых и снятых рёбер равна числу рёбер между бизнес-узлами', () => {
    const { edges, back } = splitCycles(reworkNet());
    // S1→QC, QC→S1 (backward), QC→SINK does not count
    expect(edges).toHaveLength(1);
    expect(back).toHaveLength(1);
  });
});

/**
 * MUTATIONS (each was run and must fail its own test):
 *  1. `if (color.get(e.to) === GREY)` → `=== BLACK` — "the return is removed and named".
 *  2. drop `back.push(...)` — "the return is named out loud" + "acyclicity by Kahn".
 *  3. in `mergeGpiBuilds` `const target = prev ?? {id}` → `const target = {id: node.id}`
 *     (replacing the node entirely) — "price and deadlines survive".
 *  4. `if (v !== undefined) target[key] = v` → `target[key] = v` — "an unset value does not overwrite".
 *  5. `untouched` → `[]` and removing foreign nodes — "a GPI node stays untouched".
 *  6. `bizIds.has(cur.id)` → skip transits — "the road is pass-through".
 *  7. drop `for (const id of bizIds) if (WHITE) visit(id)` — "an unreachable node is in the patch".
 *  8. `readGpiBuilds` returns `[]` instead of throwing — "a foreign file is a refusal".
 */
