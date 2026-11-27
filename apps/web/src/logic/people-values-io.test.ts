/**
 * Private reference case: a step's family/critical flag and a person's service flag travel in the scene file in the `people` field and after
 * import reach the "People" layer — 8 steps of one manager's job are no longer counted as 8 processes.
 */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { exportSandbox, importSandbox, cleanPeople, SANDBOX_SINK, type SandboxNet } from './sandbox.js';
import { layerKey, type LayerInput, type LayerValues } from './layers/types.js';
import { peopleView } from './layers/people.js';
import { DEFAULT_LAYERS_CONFIG } from './layers/config.js';
import { DEFAULT_ECONOMICS } from './economics.js';
import { useSandboxStore, setReplaceConfirm, peopleForExport, peopleIntoValues } from '../sandbox-store.js';

const ids = ['S1', 'S2', 'S3', 'S4'];
const NET: SandboxNet = {
  source: { lambda: 0.5, cv: 1 },
  stations: ids.map((id, i) => ({ id, serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool' as const, out: [{ to: ids[i + 1] ?? SANDBOX_SINK, prob: 1 }] })),
  resources: [
    { id: 'M1', label: 'менеджер', skills: { S1: 1, S2: 1, S3: 1, S4: 1 } },
    { id: 'BOT', skills: { S2: 1 } },
  ],
};
const PEOPLE = { S1: { family: 'выдача', critical: true }, S2: { family: 'выдача' }, S3: { family: 'Выдача' }, S4: { family: 'выдача' }, BOT: { service: true } };

const S = () => useSandboxStore.getState();
const peopleOf = (v: LayerValues, sys: string) => Object.fromEntries(
  Object.entries(v).filter(([k]) => k.startsWith(`${encodeURIComponent(sys)}|people|`)).map(([k, f]) => [decodeURIComponent(k.split('|')[2]!), f]),
);
const viewOf = (values: LayerValues, systemId: string, net: SandboxNet) => peopleView({
  systemId, net, stations: null, bottleneckId: null, window: null, economics: DEFAULT_ECONOMICS, values, config: DEFAULT_LAYERS_CONFIG,
} as LayerInput);

describe('файл сцены: поле `people` (чистые export/import)', () => {
  it('круг экспорт → импорт сохраняет семью, критичный и служебный', () => {
    const text = exportSandbox(NET, {}, PEOPLE);
    expect(JSON.parse(text).people).toEqual(PEOPLE);
    const back = importSandbox(text);
    expect(back.people).toEqual(PEOPLE);
    expect(back.peopleWarnings).toEqual([]);
    expect(back.warnings).toEqual([]);
  });

  it('старый файл без `people` — пусто и без предупреждений; пустые «Люди» поля в файл не добавляют', () => {
    const old = JSON.parse(exportSandbox(NET));
    expect('people' in old).toBe(false);
    expect('people' in JSON.parse(exportSandbox(NET, {}, {}))).toBe(false);
    const back = importSandbox(JSON.stringify(old));
    expect(back.people).toEqual({});
    expect(back.peopleWarnings).toEqual([]);
    expect(back.warnings).toEqual([]);
  });

  it('мусор отброшен с предупреждением, годное принято, импорт не падает', () => {
    const secret = ['sk', '-', 'a1B2'.repeat(8)].join('');
    const raw = {
      S1: { family: 'выдача', critical: 'да' }, // critical is not yes/no
      S2: { family: 42 }, // family is not text
      S3: { family: 'x'.repeat(61) }, // longer than 60
      S4: { family: secret, service: true }, // a secret; service is a person's field
      BOT: { service: 1, family: 'выдача' }, // service is not yes/no; family is a step's field
      GHOST: { family: 'выдача' }, // not in the network
      M1: 'служебный', // не объект
    };
    const text = JSON.stringify({ ...JSON.parse(exportSandbox(NET)), people: raw });
    const back = importSandbox(text);
    expect(back.people).toEqual({ S1: { family: 'выдача' } });
    expect(back.peopleWarnings).toHaveLength(9);
    expect(back.peopleWarnings.join(' ')).toMatch(/S1.*critical.*да\/нет/);
    expect(back.peopleWarnings.join(' ')).toMatch(/GHOST.*нет такого/);
    expect(back.peopleWarnings.join(' ')).toMatch(/S4.*family.*секрет/);
    expect(back.peopleWarnings.join(' ')).toMatch(/S3.*длиннее 60/);
    expect(back.peopleWarnings.join(' ')).not.toContain(secret);
    // exactly 60 — accepted (the boundary)
    expect(cleanPeople({ S1: { family: 'я'.repeat(60) } }, NET).people).toEqual({ S1: { family: 'я'.repeat(60) } });
    expect(cleanPeople([1], NET).warnings).toEqual(['«Люди»: ожидался объект { id: поля } — отброшено']);
    // an empty family is not an entry; export writes only what passed validation
    expect(cleanPeople({ S1: { family: '  ' } }, NET).people).toEqual({});
    expect('people' in JSON.parse(exportSandbox(NET, {}, { GHOST: { family: 'выдача' } }))).toBe(false);
  });

  it('аудит a19dd77: снятое (false / пустая семья) — не запись: в файл не идёт, импорт его не держит', () => {
    const off = { S1: { family: '', critical: false }, BOT: { service: false } };
    expect(cleanPeople(off, NET)).toEqual({ people: {}, warnings: [] });
    expect('people' in JSON.parse(exportSandbox(NET, {}, off))).toBe(false);
    expect(cleanPeople({ S1: { family: 'выдача', critical: false } }, NET).people).toEqual({ S1: { family: 'выдача' } });
  });

  it('аудит a19dd77: длина семьи — после обрезки пробелов', () => {
    expect(cleanPeople({ S1: { family: ` ${'я'.repeat(60)}  ` } }, NET)).toEqual({ people: { S1: { family: 'я'.repeat(60) } }, warnings: [] });
    expect(cleanPeople({ S1: { family: ` ${'я'.repeat(61)} ` } }, NET).people).toEqual({});
  });

  it('аудит a19dd77: id и у шага, и у человека — отброшен с предупреждением (чьё поле — не понять)', () => {
    const both: SandboxNet = { ...NET, resources: [...NET.resources!, { id: 'S2', skills: { S2: 1 } }] };
    const r = cleanPeople({ S1: { family: 'выдача' }, S2: { family: 'выдача', service: true } }, both);
    expect(r.people).toEqual({ S1: { family: 'выдача' } });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/S2.*и шаг, и человек/);
  });
});

describe('стор: экспорт/импорт протягивают «Людей» в значения слоя текущей системы', () => {
  beforeEach(() => {
    setReplaceConfirm(() => true);
    S().reset();
    useSandboxStore.setState({ layerValues: {}, layerUndo: [], systemId: 'draft', undoStack: [] });
  });

  it('файл сцены с `people` (без `layers`, как private reference case): после импорта слой видит одну семью — процессов меньше', () => {
    const before = viewOf({}, 'draft', NET).people.find((p) => p.id === 'M1')!;
    expect(before.processes).toBe(4);
    S().importJson(exportSandbox(NET, {}, PEOPLE));
    const s = S();
    expect(s.systemId).toBe('draft');
    expect(peopleOf(s.layerValues, 'draft')).toEqual(PEOPLE);
    const v = viewOf(s.layerValues, s.systemId, s.net);
    const m1 = v.people.find((p) => p.id === 'M1')!;
    expect(m1.processes).toBe(1);
    expect(m1.penalty).toBe(0);
    expect(v.service).toEqual(['BOT']);
  });

  it('exportJson кладёт `people` из значений слоя; импорт этого текста возвращает их; мусорное поле — предупреждение в сообщении', () => {
    S().importJson(exportSandbox(NET));
    useSandboxStore.setState((st) => ({ layerValues: peopleIntoValues(st.layerValues, st.systemId, PEOPLE) }));
    const obj = JSON.parse(S().exportJson());
    expect(obj.people).toEqual(PEOPLE);
    delete obj.layers; // only the `people` field carries the values
    useSandboxStore.setState({ layerValues: {} });
    obj.people.GHOST = { family: 'x' };
    S().importJson(JSON.stringify(obj));
    expect(peopleOf(S().layerValues, 'draft')).toEqual(PEOPLE);
    expect(S().message).toMatch(/Люди: не загружено 1/);
  });

  it('MED-3: поле `people` в файле ПОЛНОСТЬЮ заменяет поля «Людей» из `layers` (стёр руками — снято)', () => {
    S().importJson(exportSandbox(NET));
    useSandboxStore.setState((st) => ({ layerValues: peopleIntoValues(st.layerValues, st.systemId, PEOPLE) }));
    const obj = JSON.parse(S().exportJson());
    expect(obj.layers.people.S1).toEqual({ family: 'выдача', critical: true }); // the double entry is in the file
    obj.people = { S2: { family: 'выдача' } };
    S().importJson(JSON.stringify(obj));
    expect(peopleOf(S().layerValues, 'draft')).toEqual({ S2: { family: 'выдача' } });
    obj.people = {};
    S().importJson(JSON.stringify(obj));
    expect(peopleOf(S().layerValues, 'draft')).toEqual({});
  });

  it('MED-3: без поля `people` — «Люди» из `layers`, как раньше; `people` не объект — предупреждение, тоже из `layers`', () => {
    S().importJson(exportSandbox(NET));
    useSandboxStore.setState((st) => ({ layerValues: peopleIntoValues(st.layerValues, st.systemId, PEOPLE) }));
    const obj = JSON.parse(S().exportJson());
    delete obj.people;
    S().importJson(JSON.stringify(obj));
    expect(peopleOf(S().layerValues, 'draft')).toEqual(PEOPLE);
    for (const bad of ['служебные', null, [{ S1: { family: 'x' } }]]) {
      obj.people = bad;
      S().importJson(JSON.stringify(obj));
      expect(peopleOf(S().layerValues, 'draft')).toEqual(PEOPLE);
      if (bad !== null) expect(S().message).toMatch(/Люди: не загружено 1/);
    }
  });

  it('MED-2: записи `layers` без цели в сети названы, даже если поле `people` что-то добавило', () => {
    const base = JSON.parse(exportSandbox(NET, {}, { S1: { family: 'x' }, S2: { family: 'y' } }));
    base.layers = { people: { GHOST1: { family: 'a' }, GHOST2: { family: 'b' } } };
    S().importJson(JSON.stringify(base));
    expect(S().message).toMatch(/2 записей значений без цели в сети не загружены/);
    expect(peopleOf(S().layerValues, 'draft')).toEqual({ S1: { family: 'x' }, S2: { family: 'y' } });
  });

  it('peopleForExport берёт только поля «Людей» своей системы', () => {
    const v: LayerValues = {
      [layerKey('a', 'people', 'S1')]: { family: 'выдача', other: 1 },
      [layerKey('a', 'people', 'BOT')]: { service: true },
      [layerKey('b', 'people', 'S2')]: { family: 'чужая' },
      [layerKey('a', 'finance', 'S3')]: { family: 'не слой «Люди»' },
    };
    expect(peopleForExport(v, 'a')).toStrictEqual({ S1: { family: 'выдача' }, BOT: { service: true } });
  });
});
