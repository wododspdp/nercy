/** The "People" layer: person × process matrix, switching penalty, bus factor, service accounts shown separately. */
import { describe, it, expect } from 'vitest';
import { DEFAULT_LAYERS_CONFIG } from './config.js';
import { DEFAULT_ECONOMICS } from '../economics.js';
import { SANDBOX_SINK, type SandboxNet, type SandboxResource } from '../sandbox.js';
import { layerKey, type LayerInput, type LayerValues } from './types.js';
import { peopleView, peopleZone, peopleHasData, peopleSummary, switchPenalty, peopleMatrixFromLog, serviceCandidates } from './people.js';
import { countedLayers, keyNodes, keyThresholdAt } from './key-nodes.js';
import { buildLayerInput } from './view.js';
import type { Ocel } from '../ocel.js';

const ids = ['S1', 'S2', 'S3', 'S4', 'S5'];
function net(resources: SandboxNet['resources']): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: ids.map((id, i) => ({
      id, serviceMean: 1, serviceCv: 1, servers: 1,
      ...(id !== 'S5' ? { staffedBy: 'pool' as const } : {}), // S5 has its own servers
      out: [{ to: ids[i + 1] ?? SANDBOX_SINK, prob: 1 }],
    })),
    ...(resources !== undefined ? { resources } : {}),
  };
}
const R: SandboxResource[] = [
  { id: 'R1', skills: { S1: 1, S2: 1 } },
  { id: 'R2', skills: { S1: 1, S3: 1, S4: 1 } },
  { id: 'R3', skills: { S2: 1 } },
  { id: 'BOT', skills: { S4: 1, S3: 1 } },
];
function put(v: LayerValues, target: string, f: Record<string, string | boolean>): LayerValues {
  const k = layerKey('sys', 'people', target);
  return { ...v, [k]: { ...(v[k] ?? {}), ...f } };
}
const base = (): LayerValues => put(put(put({}, 'BOT', { service: true }), 'S3', { family: 'документы' }), 'S4', { family: 'документы' });
const input = (over: Partial<LayerInput> = {}): LayerInput => ({
  systemId: 'sys', net: net(R), stations: null, bottleneckId: null, window: null,
  economics: DEFAULT_ECONOMICS, values: base(), config: DEFAULT_LAYERS_CONFIG, ...over,
});

describe('слой «Люди»', () => {
  it('матрица человек × процесс; служебный аккаунт — отдельно, не в людях и не в автобусе', () => {
    const v = peopleView(input());
    expect(v.people.map((p) => [p.id, p.stations])).toEqual([['R1', ['S1', 'S2']], ['R2', ['S1', 'S3', 'S4']], ['R3', ['S2']]]);
    expect(v.service).toEqual(['BOT']);
    expect(v.busFactor).toEqual({ S1: ['R1', 'R2'], S2: ['R1', 'R3'], S3: ['R2'], S4: ['R2'] });
  });

  it('штраф Вайнберга из конфига; «семья» похожих процессов считается одним; switchCost в модели — не второй раз', () => {
    expect([1, 2, 3, 4, 5, 9].map((k) => switchPenalty(DEFAULT_LAYERS_CONFIG.people.switchPenalty, k))).toEqual([0, 0.2, 0.4, 0.6, 0.75, 0.75]);
    const v = peopleView(input());
    expect(v.people.map((p) => [p.id, p.processes, p.penalty])).toEqual([['R1', 2, 0.2], ['R2', 2, 0.2], ['R3', 1, 0]]);
    // without a family R2 has three processes
    expect(peopleView(input({ values: put({}, 'BOT', { service: true }) })).people[1]!.penalty).toBe(0.4);
    // the table comes from the config, not from code
    const cfg = { ...DEFAULT_LAYERS_CONFIG, people: { ...DEFAULT_LAYERS_CONFIG.people, switchPenalty: [0, 0.5] } };
    expect(peopleView(input({ config: cfg })).people[0]!.penalty).toBe(0.5);
    const withCost = net(R.map((r) => (r.id === 'R1' ? { ...r, switchCost: 0.1 } : r)));
    expect(peopleView(input({ net: withCost })).people[0]).toMatchObject({ penalty: 0, penaltyInModel: true });
  });

  it('загрузка после штрафа = загрузка / (1 − штраф); ≥ порога — красная станция', () => {
    const inp = input({ resources: [{ id: 'R1', utilization: 0.7 }, { id: 'R2', utilization: 0.5 }, { id: 'R3', utilization: 0.1 }, { id: 'BOT', utilization: 0.99 }] });
    const v = peopleView(inp);
    expect(v.people[0]!.loadAfter).toBeCloseTo(0.875, 12);
    expect(v.people[1]!.loadAfter).toBeCloseTo(0.625, 12);
    expect(ids.map((id) => peopleZone(inp, id))).toEqual(['red', 'red', 'warn', 'warn', 'none']);
    // exactly at the threshold — already red (≥); a single process — no penalty under any table
    const edge = input({ resources: [{ id: 'R1', utilization: 0.1 }, { id: 'R2', utilization: 0.1 }, { id: 'R3', utilization: 0.85 }] });
    expect(['S1', 'S2'].map((id) => peopleZone(edge, id))).toEqual(['ok', 'red']);
    const cfg = { ...DEFAULT_LAYERS_CONFIG, people: { ...DEFAULT_LAYERS_CONFIG.people, switchPenalty: [0.1, 0.5] } };
    expect(peopleView(input({ config: cfg })).people[2]!.penalty).toBe(0);
    // skill 0 is not a skill: it does not count towards the bus factor
    const zeroSkill = net(R.map((r) => (r.id === 'R3' ? { ...r, skills: { S2: 1, S3: 0 } } : r)));
    expect(peopleView(input({ net: zeroSkill })).busFactor['S3']).toEqual(['R2']);
    // the load of a service account does not colour people
    expect(peopleSummary(inp)[0]!.value).toBe('3 / 1');
    expect(peopleSummary(inp)[1]!.value).toBe('88% (R1)');
  });

  it('фактор автобуса: 1 — внимание, 1 на критичном — красное, 0 — красное; больше порога процессов — внимание', () => {
    expect(ids.map((id) => peopleZone(input(), id))).toEqual(['ok', 'ok', 'warn', 'warn', 'none']);
    expect(peopleZone(input({ values: put(base(), 'S3', { critical: true }) }), 'S3')).toBe('red');
    const nobody = net(R.map((r) => (r.id === 'R2' ? { ...r, skills: { S1: 1 } } : r)));
    expect(peopleZone(input({ net: nobody }), 'S3')).toBe('red'); // only a service account has the skill
    const busy = net([{ id: 'R1', skills: { S1: 1, S2: 1, S3: 1 } }, { id: 'R2', skills: { S1: 1, S2: 1, S3: 1, S4: 1 } }]);
    expect(peopleZone(input({ net: busy, values: {} }), 'S1')).toBe('warn'); // 3–4 processes > 2
  });

  it('без людей слой нейтрален: зона «нет», в ключевые узлы не входит', () => {
    const empty = input({ net: net(undefined), values: {} });
    expect(peopleHasData(empty)).toBe(false);
    expect(ids.map((id) => peopleZone(empty, id))).toEqual(['none', 'none', 'none', 'none', 'none']);
    const onlyBots = input({ net: net([R[3]!]) });
    expect(peopleHasData(onlyBots)).toBe(false);
    expect(countedLayers(empty, ['flow', 'people'])).toEqual(['flow']);
    expect(countedLayers(input(), ['flow', 'people'])).toEqual(['flow', 'people']);
    expect(keyNodes(empty, ['people'], ids)).toEqual([]);
  });

  it('матрица из лога: служебные — только по подтверждённому списку; имена без пробелов по краям', () => {
    const ev = (id: string, type: string, who?: unknown) => ({ id, type, time: '2026-09-01T00:00:00Z', attributes: who === undefined ? [] : [{ name: 'исполнитель', value: who }], relationships: [] });
    const m = {
      objectTypes: [], eventTypes: [], objects: [],
      events: [
        ev('1', 'шаг: А', 'Анна'), ev('2', 'шаг: Б', ' Анна '),
        ev('3', 'шаг: А', 'Борис'), ev('4', 'заметка', 'Борис'),
        ev('5', 'шаг: А', 'Робот расчёта'), ev('6', 'шаг: Б', 'API-интеграция'),
        ev('7', 'шаг: Б'), ev('8', 'шаг: А', 'Роботова Вера'), ev('9', 'шаг: ', 'Анна'), ev('10', 'шаг: А', 42),
      ],
    } as unknown as Ocel;
    const step = (e: { type: string }): string | null => (e.type.startsWith('шаг: ') ? e.type.slice('шаг: '.length) : null);
    const confirmed = new Set(['Робот расчёта', 'API-интеграция']);
    const x = peopleMatrixFromLog(m, { actorAttr: 'исполнитель', processOf: step, isService: (a) => confirmed.has(a) });
    // a numeric performer (a personnel number) is the performer "42", not "no performer"
    expect(x.people).toEqual({ 'Анна': { 'А': 1, 'Б': 1 }, 'Борис': { 'А': 1 }, 'Роботова Вера': { 'А': 1 }, '42': { 'А': 1 } });
    expect(x.service).toEqual({ 'Робот расчёта': 1, 'API-интеграция': 1 });
    expect(x.busFactor).toEqual({ 'А': ['42', 'Анна', 'Борис', 'Роботова Вера'], 'Б': ['Анна'] });
    expect(x.noActor).toBe(1);
    // candidates are a hint to the person, not a decision: a person whose surname merely resembles "robot" is suggested but not put into service accounts
    expect(serviceCandidates(['Анна', 'Робот расчёта', 'API-интеграция', 'Роботова Вера', 'Webhook CRM', 'cron', 'n8n', 'Zapier', 'noreply'])).toEqual(
      ['API-интеграция', 'cron', 'n8n', 'noreply', 'Webhook CRM', 'Zapier', 'Робот расчёта', 'Роботова Вера'].sort(),
    );
  });

  it('ревью: имя «__proto__» / «constructor» из внешнего лога не трогает прототипы и не роняет разбор', () => {
    const ev = (id: string, who: string) => ({ id, type: 'шаг', time: '2026-09-01T00:00:00Z', attributes: [{ name: 'исполнитель', value: who }], relationships: [] });
    const m = { objectTypes: [], eventTypes: [], objects: [], events: [ev('1', '__proto__'), ev('2', 'constructor'), ev('3', 'toString'), ev('4', 'hasOwnProperty')] } as unknown as Ocel;
    const x = peopleMatrixFromLog(m, { actorAttr: 'исполнитель', processOf: () => '__proto__', isService: () => false });
    expect(Object.keys(x.people).sort()).toEqual(['__proto__', 'constructor', 'hasOwnProperty', 'toString']);
    expect(x.busFactor['__proto__']).toEqual(['__proto__', 'constructor', 'hasOwnProperty', 'toString']);
    expect(({} as Record<string, unknown>)['__proto__']).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'A')).toBe(false);
  });

  it('ревью: флаги только да/нет, «семья» — текст без учёта регистра, таблица штрафа 0..1 — иначе громко и нейтрально', () => {
    const str = input({ values: put(put({}, 'BOT', { service: 'true' }), 'S3', { critical: 'true' }) });
    expect(peopleHasData(str)).toBe(false);
    expect(peopleZone(str, 'S3')).toBe('none');
    expect(peopleSummary(str)[0]!.label).toMatch(/⛔/);
    expect(peopleSummary(str)[0]!.value).toMatch(/только да\/нет/);
    const fam = input({ values: put(put(put({}, 'BOT', { service: true }), 'S3', { family: 'Документы' }), 'S4', { family: ' документы ' }) });
    expect(peopleView(fam).people[1]!.processes).toBe(2);
    const famNum = input({ values: put(base(), 'S3', { family: 7 as unknown as string }) });
    expect(peopleHasData(famNum)).toBe(false);
    expect(peopleSummary(famNum)[0]!.value).toMatch(/семья процесса — текст/);
    const bad = { ...DEFAULT_LAYERS_CONFIG, people: { ...DEFAULT_LAYERS_CONFIG.people, switchPenalty: [0, Number.NaN] } };
    expect(peopleHasData(input({ config: bad }))).toBe(false);
    expect(peopleSummary(input({ config: bad }))[0]!.value).toMatch(/таблица штрафа/);
    const neg = { ...DEFAULT_LAYERS_CONFIG, people: { ...DEFAULT_LAYERS_CONFIG.people, switchPenalty: [0, -0.3] } };
    expect(peopleHasData(input({ config: neg }))).toBe(false);
  });

  it('аудит MED-2: семья/критичность проверяются у ВСЕХ шагов, по разу, порядок сети', () => {
    // S5 is not a pool and nobody has the skill: the corruption used to pass silently
    expect(peopleView(input({ values: put(base(), 'S5', { family: 7 as unknown as string }) })).issues).toEqual(['«S5»: семья процесса — текст, а записано 7']);
    expect(peopleView(input({ values: put(base(), 'S5', { critical: 'да' }) })).issues).toEqual(['«S5»: критичный — только да/нет, а записано "да"']);
    // two people (R1, R2) have the S1 skill — one reason, not one per performer
    expect(peopleView(input({ values: put(base(), 'S1', { family: 7 as unknown as string }) })).issues).toEqual(['«S1»: семья процесса — текст, а записано 7']);
    // the order is the order of network steps, not of performers
    const two = put(put(base(), 'S4', { family: 9 as unknown as string }), 'S1', { family: 7 as unknown as string });
    expect(peopleView(input({ values: two })).issues).toEqual(['«S1»: семья процесса — текст, а записано 7', '«S4»: семья процесса — текст, а записано 9']);
  });

  it('аудит LOW-4: NaN/∞ в таблице штрафа названы, а не «null»', () => {
    const cfg = { ...DEFAULT_LAYERS_CONFIG, people: { ...DEFAULT_LAYERS_CONFIG.people, switchPenalty: [0, Number.NaN, Infinity, -Infinity] } };
    const [why] = peopleView(input({ config: cfg })).issues;
    expect(why).toBe('таблица штрафа переключения — доли 0..1, а в конфиге [0,NaN,∞,-∞]');
    expect(why).not.toContain('null');
  });

  it('загрузка людей доходит из прогона во вход слоёв; вид считается один раз на вход', () => {
    const result = {
      perStation: [], perResource: [{ id: 'R1', utilization: 0.7, served: 1, switches: 0 }], agreement: { bySeries: null },
    } as never;
    const inp = buildLayerInput({
      systemId: 'sys', net: net(R), result, warmup: 0, horizon: 100, economics: DEFAULT_ECONOMICS, layerValues: base(), layersConfig: DEFAULT_LAYERS_CONFIG,
    });
    expect(inp.resources).toEqual([{ id: 'R1', utilization: 0.7 }]);
    expect(peopleView(inp).people[0]!.loadAfter).toBeCloseTo(0.875, 12);
    expect(peopleView(inp)).toBe(peopleView(inp));
  });

  it('скорость: ключевые узлы на 300 станциях × 80 людей — не секунды (ревью: было 5 с)', () => {
    const st = Array.from({ length: 300 }, (_, i) => `P${i}`);
    const big: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: st.map((id, i) => ({ id, serviceMean: 1, serviceCv: 1, servers: 1, staffedBy: 'pool' as const, out: [{ to: st[i + 1] ?? SANDBOX_SINK, prob: 1 }] })),
      resources: Array.from({ length: 80 }, (_, k) => ({ id: `H${k}`, skills: Object.fromEntries(st.filter((_, i) => i % 80 === k || i % 7 === k % 7).map((s) => [s, 1])) })),
    };
    const inp = input({ net: big, values: {}, resources: Array.from({ length: 80 }, (_, k) => ({ id: `H${k}`, utilization: 0.5 })) });
    const t0 = performance.now();
    keyNodes(inp, ['flow', 'finance', 'systems', 'people'], st);
    const ms = performance.now() - t0;
    console.info(`[люди] keyNodes 300 × 80: ${ms.toFixed(0)} мс`);
    expect(ms).toBeLessThan(1500);
  });

  it('ревью (HIGH): станция вне пула остаётся ключевой — «Люди» не про неё и её порог не поднимают', () => {
    // S5 has its own servers: red in Flow and Finance; "People" shows "no data" on it
    const inp = input({
      stations: ids.map((id) => ({ id, rho: id === 'S5' ? 0.95 : 0.1, lq: id === 'S5' ? 5 : 0, wq: 0, served: 100 })),
      window: 100, bottleneckId: 'S5',
    });
    expect(peopleZone(inp, 'S5')).toBe('none');
    expect(countedLayers(inp, ['flow', 'finance', 'people'])).toEqual(['flow', 'finance', 'people']);
    expect(keyThresholdAt(inp, ['flow', 'finance', 'people'], 'S5')).toBe(2);
    expect(keyNodes(inp, ['flow', 'finance', 'people'], ids)).toEqual(['S5']);
    // a node to which only one of several layers applies is never a key node
    const noRun = input();
    expect(keyThresholdAt(noRun, ['flow', 'finance', 'people'], 'S3')).toBe(0);
  });
});

describe('карточка показывала загрузку выше 100 % при гораздо меньшей загрузке в прогоне', () => {
  // S1 is a pool step: the step's utilization is undefined (rho NaN), the card shows the most loaded person
  const m = (id: string) => ({ id, rho: NaN, wq: 0.5, lq: 0.1 }) as unknown as NonNullable<LayerInput['stations']>[number];
  const runInput = (): LayerInput => input({
    stations: ids.map(m),
    resources: [{ id: 'R1', utilization: 0.37 }, { id: 'R2', utilization: 0.3 }, { id: 'R3', utilization: 0.1 }],
  });
  it('сводная карточка: загрузка человека — ИЗ ПРОГОНА, без штрафа переключения', async () => {
    const { lensView } = await import('./lens.js');
    const v = lensView(runInput(), 'S1', 'summary');
    expect(v.lines.find((l) => l.label.startsWith('загрузка'))).toEqual({ label: 'загрузка R1', value: '37%' });
  });
  it('самый загруженный — по загрузке из прогона, а не после штрафа', async () => {
    const { lensView } = await import('./lens.js');
    // R1: 0.33 / (1 − 0.2) = 0.4125; R2: 0.32 / (1 − 0.4) ≈ 0.533 (without a family R2 has three processes): with switching R2 is higher, in the run — R1
    const inp = input({ values: put({}, 'BOT', { service: true }), stations: ids.map(m), resources: [{ id: 'R1', utilization: 0.33 }, { id: 'R2', utilization: 0.32 }] });
    expect(peopleView(inp).people[1]!.loadAfter!).toBeGreaterThan(peopleView(inp).people[0]!.loadAfter!);
    expect(lensView(inp, 'S1', 'summary').lines.find((l) => l.label.startsWith('загрузка'))).toEqual({ label: 'загрузка R1', value: '33%' });
  });
  it('линза «Люди»: оценка со штрафом подписана «с переключениями»; без штрафа — «загрузка»', async () => {
    const { lensView } = await import('./lens.js');
    const lines = lensView(runInput(), 'S2', 'people').lines;
    expect(lines.find((l) => l.label === 'R1')!.value).toBe('с переключениями 46%');
    expect(lines.find((l) => l.label === 'R3')!.value).toBe('загрузка 10%');
  });
});

describe('ревью 9e39c4f: цвет и подпись карточки согласованы', () => {
  const m = (id: string) => ({ id, rho: NaN, wq: 0.5, lq: 0.1 }) as unknown as NonNullable<LayerInput['stations']>[number];
  const at = (u: number, cfg = DEFAULT_LAYERS_CONFIG): LayerInput => input({ config: cfg, stations: ids.map(m), resources: [{ id: 'R1', utilization: u }, { id: 'R2', utilization: 0.1 }, { id: 'R3', utilization: 0.1 }] });
  it('красное из-за переключений при загрузке ниже порога — карточка называет причину', async () => {
    const { lensView } = await import('./lens.js');
    // R1: 0.7 / (1 − 0.2) = 0.875 ≥ 0.85 → the "People" layer is red while the run shows 70%
    expect(peopleZone(at(0.7), 'S1')).toBe('red');
    const lines = lensView(at(0.7), 'S1', 'summary').lines;
    expect(lines.find((l) => l.label.startsWith('загрузка'))!.value).toBe('70%');
    expect(lines.find((l) => l.label.startsWith('с переключениями'))).toEqual({ label: 'с переключениями R1', value: '88%', zone: 'red' });
  });
  it('без красного от переключений — лишней строки нет; загрузка в прогоне уже выше порога — тоже нет', async () => {
    const { lensView } = await import('./lens.js');
    expect(lensView(at(0.5), 'S1', 'summary').lines.some((l) => l.label.startsWith('с переключениями'))).toBe(false);
    expect(lensView(at(0.9), 'S1', 'summary').lines.some((l) => l.label.startsWith('с переключениями'))).toBe(false);
  });
  it('битые данные слоя «Люди» (слой нейтрален, не красный) — строки «с переключениями» нет', async () => {
    const { lensView } = await import('./lens.js');
    const bad: LayerInput = { ...at(0.7), values: put(base(), 'S1', { family: 7 as unknown as string }) };
    expect(peopleView(bad).issues.length).toBeGreaterThan(0);
    expect(peopleZone(bad, 'S1')).toBe('none');
    expect(lensView(bad, 'S1', 'summary').lines.some((l) => l.label.startsWith('с переключениями'))).toBe(false);
  });
  it('сводка слоя — тот же термин; штраф 1 — «∞», а не «—» (как «нет данных»)', async () => {
    const { lensView } = await import('./lens.js');
    expect(peopleSummary(at(0.7)).find((f) => f.label.startsWith('Макс. загрузка'))).toEqual({ label: 'Макс. загрузка с переключениями', value: '88% (R1)' });
    const cfg = { ...DEFAULT_LAYERS_CONFIG, people: { ...DEFAULT_LAYERS_CONFIG.people, switchPenalty: [0, 1] } };
    expect(lensView(at(0.7, cfg), 'S2', 'people').lines.find((l) => l.label === 'R1')!.value).toBe('с переключениями ∞');
  });
});
