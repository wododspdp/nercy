/**
 * THE "SAVE → LOAD" ROUND TRIP LOSES NOTHING.
 *
 * This is the foundation of file exchange with external systems: while our own format loses parts
 * of the network, any external exchange is broken by construction.
 *
 * Measured before the fix:
 * `exportSandbox` writes the whole network, while `importSandbox` did not know about `transits` —
 * a network with a delivery leg did not load at all and failed with the cascade
 * "edge to a non-existent node ROAD" → "S2 is unreachable" → "SINK is unreachable
 * from S1". Three topology errors, none naming the cause.
 *
 * The lock checks EQUALITY of the network before and after, not "import did not fail": a silently
 * skipped field is a quiet loss, and in this file it has already caused
 * defects twice (the λ(t) profile, the retry policy).
 */
import { describe, it, expect } from 'vitest';
import {
  exportSandbox, importSandbox, addStation, addBranch, removeStation, validateSandbox,
  makeParallel, unmakeParallel,
  SANDBOX_SINK, type SandboxNet,
} from './sandbox.js';

/** A network using ALL kinds of nodes and add-ons at once. */
function richNet(): SandboxNet {
  return {
    source: {
      lambda: 0.8,
      cv: 1.2,
      patienceMean: 9,
      classes: [
        { id: 'срочный', share: 0.3, priority: 1 },
        { id: 'обычный', share: 0.7, priority: 2 },
      ],
    },
    stations: [
      {
        id: 'ПРИЁМ',
        label: 'приёмка',
        serviceMean: 1,
        serviceCv: 1,
        servers: 2,
        inputCap: 5,
        out: [
          { to: 'ПУТЬ', prob: 0.6, classes: ['срочный'] },
          { to: 'ПРИЁМ', prob: 0.4, retry: { maxAttempts: 3, backoff: { kind: 'const', delay: 0.5 } } },
        ],
      },
      { id: 'ВЫДАЧА', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
    ],
    // the road edge has a class ON PURPOSE: without it the loss of `classes` on
    // import would not be checked by anything (the mutation removing it survived)
    transits: [{ id: 'ПУТЬ', label: 'плечо', meanTime: 5, cv: 0.5, out: [{ to: 'ВЫДАЧА', prob: 1, classes: ['срочный', 'обычный'] }] }],
    resources: [{ id: 'Ч1', label: 'Аня', skills: { ВЫДАЧА: 1.5 } }],
    rules: [{ id: 'R1', watch: { kind: 'wip' }, above: 7, below: 3 }],
  };
}

describe('круг экспорт → импорт', () => {
  it('🔴 сеть со ВСЕМИ видами узлов возвращается БЕЗ ПОТЕРЬ', () => {
    const before = richNet();
    // the handover station is staffed from the pool — otherwise the person's skill would be reported as ineffective
    before.stations.find((s) => s.id === 'ВЫДАЧА')!.staffedBy = 'pool';
    const back = importSandbox(exportSandbox(before, { ПРИЁМ: { x: 10, y: 20 } })).net;
    expect(back).toEqual(before);
  });

  it('дорога переживает круг вместе с меткой и разбросом', () => {
    const before = richNet();
    before.stations.find((s) => s.id === 'ВЫДАЧА')!.staffedBy = 'pool';
    const road = importSandbox(exportSandbox(before, {})).net.transits?.[0];
    expect(road).toEqual({ id: 'ПУТЬ', label: 'плечо', meanTime: 5, cv: 0.5, out: [{ to: 'ВЫДАЧА', prob: 1, classes: ['срочный', 'обычный'] }] });
  });

  it('координаты узлов тоже возвращаются', () => {
    const before = richNet();
    before.stations.find((s) => s.id === 'ВЫДАЧА')!.staffedBy = 'pool';
    const { positions } = importSandbox(exportSandbox(before, { ПРИЁМ: { x: 10, y: 20 } }));
    expect(positions['ПРИЁМ']).toEqual({ x: 10, y: 20 });
  });

  it('битая дорога в файле — ГРОМКАЯ ошибка, а не тихая потеря', () => {
    const raw = JSON.parse(exportSandbox(richNet(), {})) as { net: { transits: Array<Record<string, unknown>> } };
    delete raw.net.transits[0]!['meanTime'];
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/нужны meanTime и cv/);
  });

  it('повторы на выходе дороги отклоняются и при импорте', () => {
    // the engine does not execute them; accepting them silently would mean returning a setting with no effect
    const raw = JSON.parse(exportSandbox(richNet(), {})) as { net: { transits: Array<{ out: Array<Record<string, unknown>> }> } };
    raw.net.transits[0]!.out[0]!['retry'] = { maxAttempts: 2 };
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/повторы на выходе дороги/);
  });
});

describe('🔴 правка сети не стирает то, что не трогали', () => {
  /*
   * Measured before the fix: `addStation` returned a network where `transits` became
   * `undefined` — any builder edit (adding a station, a branch, a person)
   * SILENTLY erased the delivery leg. The only way to notice was that
   * the lead time suddenly dropped threefold.
   *
   * This is more dangerous than a loss on import: there the network at least failed with an error.
   */
  const withRoad = (): SandboxNet => {
    const net = richNet();
    net.stations.find((s) => s.id === 'ВЫДАЧА')!.staffedBy = 'pool';
    net.business = { ПРИЁМ: { title: 'Приёмка заявок', acceptance: 'заявка зарегистрирована' } };
    return net;
  };

  it('добавление станции сохраняет дороги и бизнес-описание', () => {
    const after = addStation(withRoad(), null);
    expect(after.transits).toHaveLength(1);
    expect(after.transits![0]!.id).toBe('ПУТЬ');
    expect(after.business?.['ПРИЁМ']?.title).toBe('Приёмка заявок');
  });

  it('добавление ветки — тоже', () => {
    const after = addBranch(withRoad(), 'ПРИЁМ');
    expect(after.transits).toHaveLength(1);
    expect(after.business?.['ПРИЁМ']?.acceptance).toBe('заявка зарегистрирована');
  });

  it('копия НЕЗАВИСИМА: правка копии не трогает оригинал', () => {
    // otherwise "copied" would mean "reused the same object", and an edit
    // in one version of the network would change the undo history
    const before = withRoad();
    const after = addStation(before, null);
    after.transits![0]!.meanTime = 999;
    after.business!['ПРИЁМ']!.title = 'другое';
    expect(before.transits![0]!.meanTime).toBe(5);
    expect(before.business!['ПРИЁМ']!.title).toBe('Приёмка заявок');
  });

  it('бизнес-описание переживает круг экспорт → импорт', () => {
    const before = withRoad();
    const back = importSandbox(exportSandbox(before, {})).net;
    expect(back.business).toEqual(before.business);
  });

  it('битое описание в файле — громко: отброшено ОНО, с причиной (01.10: локально)', () => {
    const raw = JSON.parse(exportSandbox(withRoad(), {})) as { net: { business: Record<string, unknown> } };
    raw.net.business['ПРИЁМ'] = { title: 42 };
    const r = importSandbox(JSON.stringify(raw));
    expect(r.net.business?.['ПРИЁМ']).toBeUndefined();
    expect(r.warnings.join(' ')).toMatch(/ожидалась строка — отброшено/);
  });
});

describe('🔴 вид и версия файла проверяются', () => {
  /*
   * Before file exchange this did not matter; now the file goes to an external system
   * and comes back. `exportSandbox` wrote `kind`/`version` while import did not read them:
   * a foreign JSON would be parsed as a network — some fields would fit, some would silently
   * vanish, and the person would get "loaded" instead of "this is the wrong file".
   */
  const net = (): SandboxNet => {
    const n = richNet();
    n.stations.find((s) => s.id === 'ВЫДАЧА')!.staffedBy = 'pool';
    return n;
  };

  it('чужой вид файла назван видом, а не каскадом ошибок топологии', () => {
    const raw = JSON.parse(exportSandbox(net(), {})) as Record<string, unknown>;
    raw['kind'] = 'gpi/roadmap';
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/это файл другого вида/);
  });

  it('файл БУДУЩЕЙ версии отвергается с причиной, а не разбирается наполовину', () => {
    const raw = JSON.parse(exportSandbox(net(), {})) as Record<string, unknown>;
    raw['version'] = 99;
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/обнови инструмент/);
  });

  it('файл БЕЗ пометки принимается: так выглядят сети, собранные руками', () => {
    // the other side: strictness must not break the existing path
    const raw = JSON.parse(exportSandbox(net(), {})) as Record<string, unknown>;
    delete raw['kind'];
    delete raw['version'];
    expect(() => importSandbox(JSON.stringify(raw))).not.toThrow();
  });

  it('свой собственный экспорт всегда проходит свою же проверку', () => {
    // a diverged "write/check" pair = a file the tool wrote itself
    // and then rejected itself
    expect(() => importSandbox(exportSandbox(net(), {}))).not.toThrow();
  });

  it('версия НЕ ЧИСЛОМ — тоже ошибка формата', () => {
    // the mutation "do not check the type of version" survived: there was no scene with a string, and
    // the string "99" would pass the "not greater" comparison and the file would be parsed
    const raw = JSON.parse(exportSandbox(net(), {})) as Record<string, unknown>;
    raw['version'] = '99';
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/version должно быть числом/);
  });

  it('не-JSON назван не-JSON', () => {
    expect(() => importSandbox('<html>')).toThrow(/это не JSON/);
  });
});

describe('🔴 находки независимого ревью обмена', () => {
  const full = (): SandboxNet => {
    const net = richNet();
    net.stations.find((s) => s.id === 'ВЫДАЧА')!.staffedBy = 'pool';
    net.stations[0]!.staffing = { steps: [{ until: 8, servers: 2 }], period: 24 };
    net.business = { ПРИЁМ: { title: 'Приёмка' }, ВЫДАЧА: { title: 'Выдача' } };
    net.source.profile = { kind: 'sinusoid', base: 1, amp: 0.5, period: 24, phase: 1.7 };
    return net;
  };

  it('🔴 удаление станции перенаправляет рёбра ДОРОГ, а не ломает сеть', () => {
    /*
     * Measured: removing the station behind the leg gave "road: edge to a
     * non-existent node" and "SINK is unreachable from the intake station", while the operation was
     * ALLOWED. Rules and skills were already cleaned up on removal — roads were not.
     */
    const net = full();
    net.stations.find((s) => s.id === 'ВЫДАЧА')!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    const after = removeStation(net, 'ВЫДАЧА');
    expect(after.transits![0]!.out.every((e) => e.to !== 'ВЫДАЧА')).toBe(true);
    expect(validateSandbox(after).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('🔴 удаление станции убирает её описание: призрак уехал бы в файл', () => {
    // the contract with the external system is a merge by id; an orphaned record would keep on the
    // dashboard a node that is not in the model
    const net = full();
    net.stations.find((s) => s.id === 'ВЫДАЧА')!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    const after = removeStation(net, 'ВЫДАЧА');
    expect(after.business?.['ВЫДАЧА']).toBeUndefined();
    expect(after.business?.['ПРИЁМ']?.title).toBe('Приёмка'); // the neighbour is untouched
  });

  it('🔴 диагноз «autocorrelated» ПЕРЕЖИВАЕТ круг: иначе артефакт молчит о недоверии', () => {
    /*
     * Measured: before the round trip [autocorrelated, thin], after — [thin]. The list of codes in
     * the parser lagged behind the type, and the stop diagnosis vanished silently.
     */
    const net = full();
    net.provenance = {
      kind: 'log-import',
      records: 100,
      window: { from: 0, to: 10 },
      stations: [],
      assumptions: [],
      diagnoses: [
        { code: 'autocorrelated', level: 'stop', message: 'соседние наблюдения связаны', detail: 0.42 },
        { code: 'thin', level: 'warn', message: 'мало данных', detail: 12 },
      ],
    };
    const back = importSandbox(exportSandbox(net, {})).net;
    expect(back.provenance?.diagnoses.map((d) => d.code)).toEqual(['autocorrelated', 'thin']);
  });

  it('битый диагноз — не молча: происхождение отброшено с причиной (01.10: локально)', () => {
    const raw = JSON.parse(exportSandbox(full(), {})) as Record<string, any>;
    raw['net']['provenance'] = {
      kind: 'log-import', records: 1, window: { from: 0, to: 1 }, stations: [], assumptions: [],
      diagnoses: [{ code: 'thin', level: 'warn', message: 42 }],
    };
    const r = importSandbox(JSON.stringify(raw));
    expect(r.net.provenance).toBeUndefined();
    expect(r.warnings.join(' ')).toMatch(/текстовым message.* — отброшено/);
  });

  it('неизвестный код диагноза назван, а не проглочен', () => {
    const raw = JSON.parse(exportSandbox(full(), {})) as Record<string, any>;
    raw['net']['provenance'] = {
      kind: 'log-import', records: 1, window: { from: 0, to: 1 }, stations: [], assumptions: [],
      diagnoses: [{ code: 'выдуманный', level: 'warn', message: 'x' }],
    };
    const r = importSandbox(JSON.stringify(raw));
    expect(r.warnings.join(' ')).toMatch(/неизвестный код.* — отброшено/);
  });

  it('🔴 ФАЗА синусоиды переживает круг: иначе пик спроса съезжает во времени', () => {
    const back = importSandbox(exportSandbox(full(), {})).net;
    expect(back.source.profile).toEqual({ kind: 'sinusoid', base: 1, amp: 0.5, period: 24, phase: 1.7 });
  });

  it('🔴 копия независима на ВЛОЖЕННЫХ объектах, а не только на скалярах', () => {
    /*
     * The earlier lock probed only `meanTime` and `business.title` — the "copy
     * shallowly" mutations survived it. Here the SHIFT SCHEDULE of the copy
     * is edited: a measurement showed it also changed in the source network.
     */
    const before = full();
    const after = addStation(before, null);
    after.stations[0]!.staffing!.steps[0]!.servers = 99;
    expect(before.stations[0]!.staffing!.steps[0]!.servers).toBe(2);
  });

  it('🔴 классы и профиль КОПИРУЮТСЯ, а не разделяются с оригиналом', () => {
    /*
     * The "clone does not copy classes/profile" mutations survived a lock on EQUALITY:
     * the spread `{...net.source}` carries the reference over, so the values match while
     * the object is shared. Only editing the copy catches it.
     */
    const before = full();
    const after = addStation(before, null);
    after.source.classes![0]!.share = 0.99;
    (after.source.profile as { amp: number }).amp = 42;
    expect(before.source.classes![0]!.share).toBe(0.3);
    expect((before.source.profile as { amp: number }).amp).toBe(0.5);
  });

  it('🔴 вставка шага «перед стоком» перехватывает и рёбра ДОРОГ', () => {
    /*
     * Measured: the loop went over stations only, so the new step was inserted
     * into PART of the flow — a network with a road gave "the handover station is unreachable from the source".
     * And where reachability survived by chance, the step was silently applied not to everything.
     */
    const net = full();
    // scene: intake → road → sink. The road leads STRAIGHT to the sink — it is its edge that
    // must be intercepted; there are no extra stations so that the error cannot come from the scene
    net.stations = net.stations.filter((s) => s.id === 'ПРИЁМ');
    net.stations[0]!.out = [{ to: 'ПУТЬ', prob: 1 }];
    delete net.stations[0]!.inputCap;
    delete net.business!['ВЫДАЧА'];
    delete net.resources; // the person had a skill on the removed station — that would be an error of the SCENE
    net.transits![0]!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    const after = addStation(net, null);
    expect(after.transits![0]!.out[0]!.to).not.toBe(SANDBOX_SINK);

    // and the same for the BARRIER: without this scene the "do not intercept joins" mutation
    // survived — only roads were checked
    const сСборкой = full();
    сСборкой.stations = сСборкой.stations.filter((s) => s.id === 'ПРИЁМ');
    сСборкой.stations[0]!.out = [{ to: 'J1', prob: 1 }];
    delete сСборкой.stations[0]!.inputCap;
    delete сСборкой.transits;
    delete сСборкой.resources;
    delete сСборкой.business!['ВЫДАЧА'];
    сСборкой.joins = [{ id: 'J1', out: [{ to: SANDBOX_SINK, prob: 1 }] }];
    const послеСборки = addStation(сСборкой, null);
    expect(послеСборки.joins![0]!.out[0]!.to).not.toBe(SANDBOX_SINK);
    expect(validateSandbox(after).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('🔴 разбор сборки убирает ссылки на исчезнувшие ветви', () => {
    /*
     * Measured: after `unmakeParallel` rules and skills kept
     * pointing to the copies (ids with the `_2` suffix), the network became INVALID and the run
     * was blocked — the tool broke the model by itself.
     */
    const base = full();
    base.stations.find((s) => s.id === 'ПРИЁМ')!.out = [{ to: 'ВЫДАЧА', prob: 1 }];
    delete base.transits;
    const par = makeParallel(base, 'ПРИЁМ', 2);
    const copyId = par.stations.map((s) => s.id).find((id) => id !== 'ПРИЁМ' && id !== 'ВЫДАЧА')!;
    par.rules = [{ id: 'R2', watch: { kind: 'queue', station: copyId }, above: 5 }];
    // the person also has a skill on the REMAINING station: otherwise after the cleanup the pool
    // would be empty and the error would come from the scene, not from the code under test
    par.resources = [{ id: 'Ч2', skills: { [copyId]: 1, ВЫДАЧА: 1 } }];
    par.business = { ...par.business, [copyId]: { title: 'копия' } };
    const after = unmakeParallel(par);
    expect(JSON.stringify(after)).not.toContain(copyId);
    expect(validateSandbox(after).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('правка сети сохраняет профиль λ(t), классы и провенанс', () => {
    // the "clone does not copy profile/classes/provenance" mutations survived:
    // the edit scene contained neither
    const before = full();
    before.provenance = {
      kind: 'log-import', records: 7, window: { from: 0, to: 5 },
      stations: [], assumptions: ['топология допущена'], diagnoses: [],
    };
    const after = addStation(before, null);
    expect(after.source.profile).toEqual(before.source.profile);
    expect(after.source.classes).toEqual(before.source.classes);
    expect(after.provenance?.records).toBe(7);
  });
});
