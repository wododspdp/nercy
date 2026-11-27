/**
 * КРУГ «СОХРАНИЛ → ЗАГРУЗИЛ» НИЧЕГО НЕ ТЕРЯЕТ.
 *
 * Это фундамент обмена файлами с GPI: пока собственный формат теряет части
 * сети, любой внешний обмен испорчен по построению.
 *
 * Замер до починки (найдено независимым ревью, подтверждено прогоном):
 * `exportSandbox` пишет сеть целиком, а `importSandbox` про `transits` не знал —
 * сеть с плечом доставки не загружалась вовсе и падала каскадом
 * «ребро в несуществующий узел „ROAD"» → «S2 недостижима» → «из S1 недостижим
 * SINK». Три ошибки топологии, ни одна из которых не называет причину.
 *
 * Замок проверяет РАВЕНСТВО сети до и после, а не «импорт не упал»: молча
 * пропущенное поле — тихая потеря, и в этом файле она уже дважды стоила
 * дефектов (профиль λ(t), политика повторов).
 */
import { describe, it, expect } from 'vitest';
import {
  exportSandbox, importSandbox, addStation, addBranch, removeStation, validateSandbox,
  makeParallel, unmakeParallel,
  SANDBOX_SINK, type SandboxNet,
} from './sandbox.js';

/** Сеть, задействующая ВСЕ виды узлов и надстроек разом. */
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
    // у ребра дороги НАМЕРЕННО есть класс: без него потеря `classes` при
    // импорте не проверялась бы ничем (мутация её снятия выживала)
    transits: [{ id: 'ПУТЬ', label: 'плечо', meanTime: 5, cv: 0.5, out: [{ to: 'ВЫДАЧА', prob: 1, classes: ['срочный', 'обычный'] }] }],
    resources: [{ id: 'Ч1', label: 'Аня', skills: { ВЫДАЧА: 1.5 } }],
    rules: [{ id: 'R1', watch: { kind: 'wip' }, above: 7, below: 3 }],
  };
}

describe('круг экспорт → импорт', () => {
  it('🔴 сеть со ВСЕМИ видами узлов возвращается БЕЗ ПОТЕРЬ', () => {
    const before = richNet();
    // станция «ВЫДАЧА» работает от пула — иначе навык человека объявят недействующим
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
    // движок их не исполняет; принять молча значило бы вернуть настройку без эффекта
    const raw = JSON.parse(exportSandbox(richNet(), {})) as { net: { transits: Array<{ out: Array<Record<string, unknown>> }> } };
    raw.net.transits[0]!.out[0]!['retry'] = { maxAttempts: 2 };
    expect(() => importSandbox(JSON.stringify(raw))).toThrow(/повторы на выходе дороги/);
  });
});

describe('🔴 правка сети не стирает то, что не трогали', () => {
  /*
   * Замер до починки: `addStation` возвращал сеть, где `transits` стал
   * `undefined` — любая правка конструктора (добавить станцию, ветку, человека)
   * МОЛЧА стирала плечо доставки. Заметить это можно было только по тому, что
   * время цикла вдруг падало втрое.
   *
   * Это опаснее потери при импорте: там сеть хотя бы падала с ошибкой.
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
    // иначе «скопировали» означало бы «переиспользовали тот же объект», и правка
    // в одной версии сети меняла бы историю undo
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
   * До обмена файлами это было не важно; теперь файл поедет во внешнюю систему
   * и вернётся. `exportSandbox` писал `kind`/`version`, а импорт их не читал:
   * чужой JSON разбирался бы как сеть — часть полей подошла бы, часть молча
   * пропала, и человек получил бы «загрузилось» вместо «это не тот файл».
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
    // обратная сторона: строгость не имеет права ломать существующий путь
    const raw = JSON.parse(exportSandbox(net(), {})) as Record<string, unknown>;
    delete raw['kind'];
    delete raw['version'];
    expect(() => importSandbox(JSON.stringify(raw))).not.toThrow();
  });

  it('свой собственный экспорт всегда проходит свою же проверку', () => {
    // разошедшаяся пара «пишем/проверяем» = файл, который инструмент сам записал
    // и сам же отверг
    expect(() => importSandbox(exportSandbox(net(), {}))).not.toThrow();
  });

  it('версия НЕ ЧИСЛОМ — тоже ошибка формата', () => {
    // мутация «не проверять тип version» выжила: сцены со строкой не было, а
    // строка «99» прошла бы сравнение как «не больше» и файл разобрался бы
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
     * Замер ревьюера: удаление станции за плечом давало «дорога „ПУТЬ": ребро в
     * несуществующий узел» и «из ПРИЁМ недостижим SINK», причём операция была
     * РАЗРЕШЕНА. Правила и навыки чистились ещё с Ф50 — дороги нет.
     */
    const net = full();
    net.stations.find((s) => s.id === 'ВЫДАЧА')!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    const after = removeStation(net, 'ВЫДАЧА');
    expect(after.transits![0]!.out.every((e) => e.to !== 'ВЫДАЧА')).toBe(true);
    expect(validateSandbox(after).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('🔴 удаление станции убирает её описание: призрак уехал бы в файл', () => {
    // контракт с GPI — слияние по id, осиротевшая запись удержала бы на
    // дашборде узел, которого в модели нет
    const net = full();
    net.stations.find((s) => s.id === 'ВЫДАЧА')!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    const after = removeStation(net, 'ВЫДАЧА');
    expect(after.business?.['ВЫДАЧА']).toBeUndefined();
    expect(after.business?.['ПРИЁМ']?.title).toBe('Приёмка'); // соседа не тронули
  });

  it('🔴 диагноз «autocorrelated» ПЕРЕЖИВАЕТ круг: иначе артефакт молчит о недоверии', () => {
    /*
     * Замер: до круга [autocorrelated, thin], после — [thin]. Список кодов в
     * парсере отстал от типа, и стоп-диагноз исчезал молча.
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
     * Прежний замок щупал только `meanTime` и `business.title` — мутации
     * «копировать поверхностно» его пережили. Здесь правится РАСПИСАНИЕ СМЕН
     * копии: замер ревьюера показывал, что оно менялось и в исходной сети.
     */
    const before = full();
    const after = addStation(before, null);
    after.stations[0]!.staffing!.steps[0]!.servers = 99;
    expect(before.stations[0]!.staffing!.steps[0]!.servers).toBe(2);
  });

  it('🔴 классы и профиль КОПИРУЮТСЯ, а не разделяются с оригиналом', () => {
    /*
     * Мутации «clone не копирует classes/profile» пережили замок на РАВЕНСТВО:
     * спред `{...net.source}` переносит ссылку, поэтому значения совпадают, а
     * объект общий. Ловится только правкой копии.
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
     * Замер ревьюера: цикл шёл только по станциям, поэтому новый шаг вставлялся
     * в ЧАСТЬ потока — сеть с дорогой давала «ВЫДАЧА недостижима от источника».
     * А там, где достижимость случайно уцелела, шаг молча применялся не ко всем.
     */
    const net = full();
    // сцена: ПРИЁМ → ПУТЬ → сток. Дорога ведёт ПРЯМО в сток — именно её ребро и
    // надо перехватить; лишних станций нет, чтобы ошибка не пришла из сцены
    net.stations = net.stations.filter((s) => s.id === 'ПРИЁМ');
    net.stations[0]!.out = [{ to: 'ПУТЬ', prob: 1 }];
    delete net.stations[0]!.inputCap;
    delete net.business!['ВЫДАЧА'];
    delete net.resources; // человек умел на убранной станции — это была бы ошибка СЦЕНЫ
    net.transits![0]!.out = [{ to: SANDBOX_SINK, prob: 1 }];
    const after = addStation(net, null);
    expect(after.transits![0]!.out[0]!.to).not.toBe(SANDBOX_SINK);

    // и то же для БАРЬЕРА: без этой сцены мутация «не перехватывать joins»
    // выживала — проверялись только дороги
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
     * Замер ревьюера: после `unmakeParallel` правила и навыки продолжали
     * указывать на копии («ПРИЁМ_2»), сеть становилась НЕВАЛИДНОЙ и прогон
     * блокировался — инструмент ломал модель сам.
     */
    const base = full();
    base.stations.find((s) => s.id === 'ПРИЁМ')!.out = [{ to: 'ВЫДАЧА', prob: 1 }];
    delete base.transits;
    const par = makeParallel(base, 'ПРИЁМ', 2);
    const copyId = par.stations.map((s) => s.id).find((id) => id !== 'ПРИЁМ' && id !== 'ВЫДАЧА')!;
    par.rules = [{ id: 'R2', watch: { kind: 'queue', station: copyId }, above: 5 }];
    // у человека есть навык и на ОСТАЮЩЕЙСЯ станции: иначе после чистки пул
    // опустеет и ошибка придёт из сцены, а не из проверяемого кода
    par.resources = [{ id: 'Ч2', skills: { [copyId]: 1, ВЫДАЧА: 1 } }];
    par.business = { ...par.business, [copyId]: { title: 'копия' } };
    const after = unmakeParallel(par);
    expect(JSON.stringify(after)).not.toContain(copyId);
    expect(validateSandbox(after).filter((i) => i.severity === 'error')).toEqual([]);
  });

  it('правка сети сохраняет профиль λ(t), классы и провенанс', () => {
    // мутации «clone не копирует profile/classes/provenance» выживали:
    // сцена правок не содержала ни того, ни другого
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
