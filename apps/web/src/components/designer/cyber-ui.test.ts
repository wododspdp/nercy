/** The cyber layer on screen — tab, zone, summary, inspector section, tools, form, write to the store. */
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSandboxStore } from '../../sandbox-store.js';
import { buildLayerInput } from '../../logic/layers/view.js';
import { putCyber, cyberLayer, cyberFromValues, NEEDS_FAIR, SPECIALIST_NOTE, ATTACKS } from '../../logic/layers/cyber.js';
import type { LayerInput, LayerValues } from '../../logic/layers/types.js';
import { layerKey } from '../../logic/layers/types.js';
import { layerById } from '../../logic/layers/registry.js';
import { CyberSectionView, CyberToolsView, recordFromForm, FORM } from './cyber-ui.js';
import { DESIGNER_TABS } from './designer-tabs.js';
import { LAYER_TOOL_LABEL, LayerTools } from './layers-ui.js';
import { visibleText } from '../Why.js';

const flat = (el: ReturnType<typeof createElement>): string => visibleText(renderToStaticMarkup(el)).replace(/\s+/g, ' ');
const st = () => useSandboxStore.getState();
/** the tools live in <details> (visibleText cuts them out whole) — the raw markup text */
const raw = (el: ReturnType<typeof createElement>): string => renderToStaticMarkup(el).replace(/<[^>]+>/g, ' ').replace(/&gt;/g, '>').replace(/\s+/g, ' ');

function inputWith(values: LayerValues): LayerInput {
  const s = st();
  return buildLayerInput({ systemId: s.systemId, net: s.net, result: null, warmup: s.warmup, horizon: s.horizon, economics: s.economics, layerValues: values, layersConfig: s.layersConfig, bound: { finance: {}, errors: [] } } as never);
}

/** mail without MFA (red), a critical CRM with personal data on process node S1, a mail → CRM path without MFA */
function redModel(): LayerValues {
  const sys = st().systemId;
  let v: LayerValues = {};
  v = putCyber(v, sys, 'node', { id: 'mail', name: 'Почта', kind: 'entry', entry: 'mail', mail: true, mfa: false });
  v = putCyber(v, sys, 'node', { id: 'crm', name: 'CRM', kind: 'system', critical: true, valuable: ['pii'], mfa: true, mapNode: st().net.stations[0]!.id });
  v = putCyber(v, sys, 'edge', { id: 'e1', from: 'mail', to: 'crm', via: 'access', mfa: false });
  v = putCyber(v, sys, 'secret', { id: 's1', where: 'crm', holders: ['все'], shared: true, inManager: false, mfa: false, rotated: null, exposed: [] });
  return v;
}

beforeEach(() => {
  st().reset();
  useSandboxStore.setState({ layerValues: {}, systemId: 'draft', message: '' });
});

describe('слой в реестре и во вкладках', () => {
  it('«Кибер» — активный слой, узлы и рёбра, своя вкладка и инструменты', () => {
    expect(layerById('cyber')!.status).toBe('active');
    expect(layerById('cyber')!.targets).toEqual(['node', 'edge']);
    expect(DESIGNER_TABS.find((t) => t.id === 'cyber')).toMatchObject({ name: 'Кибер', layer: 'cyber' });
    expect(LAYER_TOOL_LABEL.cyber).toBe('🛡 Карта, анкета, FAIR');
  });

  it('без карты — нейтральный: зона none, «нет данных» в выбор ключевых узлов не идёт', () => {
    const inp = inputWith({});
    const id = st().net.stations[0]!.id;
    expect(cyberLayer.hasData!(inp)).toBe(false);
    expect(cyberLayer.zone(inp, id)).toBe('none');
    expect(cyberLayer.summary(inp)).toEqual([{ label: 'Карта', value: 'не описана' }]);
  });

  it('красная находка на узле карты, связанном с узлом процесса, — узел красный; сводка считает', () => {
    const inp = inputWith(redModel());
    const id = st().net.stations[0]!.id;
    expect(cyberLayer.hasData!(inp)).toBe(true);
    expect(cyberLayer.zone(inp, id)).toBe('red');
    const s = Object.fromEntries(cyberLayer.summary(inp).map((f) => [f.label, f.value]));
    expect(Number(s['Красная зона'])).toBeGreaterThanOrEqual(3); // mail without MFA, a shared password, a short path
    expect(s['Путей к ценному']).toBe('1');
  });

  it('только предупреждение на узле — зона «внимание», не красная', () => {
    const sys = st().systemId;
    let v = putCyber({}, sys, 'node', { id: 'crm', name: 'CRM', kind: 'system', mfa: true, mapNode: st().net.stations[0]!.id });
    v = putCyber(v, sys, 'answer', { id: 'sqli', answer: 'no', where: { kind: 'node', id: 'crm' } });
    expect(cyberLayer.zone(inputWith(v), st().net.stations[0]!.id)).toBe('warn');
  });

  it('битые данные не роняют экран — ошибка в сводке', () => {
    const inp = inputWith({ [`${st().systemId}|cyber|@system`]: { 'node:x': '{' } } as never);
    expect(cyberLayer.zone(inp, 'S1')).toBe('none');
  });
});

describe('секция инспектора', () => {
  it('у узла процесса — его находки с этапом, рубежом и местом на карте', () => {
    const t = flat(createElement(CyberSectionView, { input: inputWith(redModel()), nodeId: st().net.stations[0]!.id }));
    expect(t).toContain('общий пароль на критичной системе');
    expect(t).toContain('первичный доступ');
    expect(t).toContain('люди и процессы');
    expect(t).toContain('узел «CRM»');
  });

  it('без карты — подсказка, где её описать; узел без находок — так и сказано', () => {
    expect(flat(createElement(CyberSectionView, { input: inputWith({}), nodeId: 'S1' }))).toContain('Карта кибер-слоя не описана');
    expect(flat(createElement(CyberSectionView, { input: inputWith(redModel()), nodeId: 'нет-такого' }))).toContain('находок кибер-слоя не связано');
  });
});

describe('инструменты вкладки', () => {
  it('находки: матрица этап × рубеж, счётчики; без FAIR — честно «нужна оценка FAIR»', () => {
    const html = renderToStaticMarkup(createElement(CyberToolsView, { input: inputWith(redModel()), onPut: () => true }));
    const t = html.replace(/<[^>]+>/g, ' ');
    expect(html).toContain('aria-label="Находки: этап × рубеж"');
    expect(html).toMatch(/data-cell="access:people"[^>]*class="cyber-matrix__red"/);
    expect(t).toContain(NEEDS_FAIR);
    expect(t).toContain('ничего не сканирует и не атакует');
  });

  it('анкета: все 15 видов атак; у технических — «нужна проверка специалистом»', () => {
    const html = renderToStaticMarkup(createElement(CyberToolsView, { input: inputWith({}), onPut: () => true }));
    expect((html.match(/data-attack="/g) ?? []).length).toBe(ATTACKS.length);
    expect(html).toContain(SPECIALIST_NOTE);
  });

  it('пути атаки: слабейшее звено и «нужна оценка FAIR»', () => {
    const t = raw(createElement(CyberToolsView, { input: inputWith(redModel()), onPut: () => true }));
    expect(t).toContain('Почта → CRM');
    expect(t).toContain('слабейшее звено: Почта → CRM');
  });

  it('слой «Кибер» во вкладке — его инструменты', () => {
    expect(raw(createElement(LayerTools, { layer: 'cyber' }))).toContain('Анкета по видам атак');
  });
});

describe('форма записи', () => {
  it('tri: да/нет/не знаем; обязательный tri без выбора — «не знаем» (null), необязательный — не пишется', () => {
    expect(recordFromForm('edge', { id: 'e1', from: 'a', to: 'b', via: 'data' })).toEqual({ id: 'e1', from: 'a', to: 'b', via: 'data', mfa: null });
    expect(recordFromForm('node', { id: 'n', name: 'N', kind: 'system', mfa: 'no' })).toEqual({ id: 'n', name: 'N', kind: 'system', mfa: false });
    expect(recordFromForm('node', { id: 'n', name: 'N', kind: 'system' })).toEqual({ id: 'n', name: 'N', kind: 'system' });
    expect(recordFromForm('node', { id: 'n', name: 'N', kind: 'system', live: 'unknown' })).toMatchObject({ live: null });
  });

  it('даты: «ни разу» — null; у необязательной «не знаем» — не пишется; списки и множества', () => {
    expect(recordFromForm('backup', { id: 'b', system: 'crm', location: 's3', isolated: 'yes' })).not.toHaveProperty('restoreTested'); // unknown
    expect(recordFromForm('backup', { id: 'b', system: 'crm', location: 's3', isolated: 'yes', restoreTested: 'never' })).toMatchObject({ restoreTested: null, isolated: true });
    expect(recordFromForm('node', { id: 'v', name: 'V', kind: 'entry', entry: 'vendor' })).not.toHaveProperty('reviewed');
    expect(recordFromForm('node', { id: 'v', name: 'V', kind: 'entry', entry: 'vendor', reviewed: 'never' })).toMatchObject({ reviewed: null });
    expect(recordFromForm('secret', { id: 's', where: 'crm', holders: 'оператор, бухгалтер', exposed: ['git'] })).toMatchObject({ holders: ['оператор', 'бухгалтер'], exposed: ['git'], shared: null, rotated: null });
    expect(recordFromForm('ops', { incidentPlan: 'no' })).toMatchObject({ id: 'ops', incidentPlan: false, logging: null });
  });

  it('у секрета в форме нет поля для значения', () => {
    expect(FORM.secret!.map(([n]) => n)).not.toContain('value');
    expect(FORM.secret!.map(([n]) => n)).not.toContain('password');
  });
});

describe('запись в стор', () => {
  it('строка-секрет — громкий отказ сообщением, ничего не сохранено, значение секрета в сообщение не попало', () => {
    const val = ['пароль', ': ', 'Qwerty12345'].join('');
    expect(st().putCyberItem('node', { id: 'x', name: val, kind: 'system' })).toBe(false);
    expect(st().layerValues).toEqual({});
    expect(st().message).toMatch(/^⛔ .*Не сохранено/);
    expect(st().message).not.toContain('Qwerty12345');
  });

  it('корректная запись сохраняется в модели клиента (значения системы)', () => {
    expect(st().putCyberItem('node', { id: 'crm', name: 'CRM', kind: 'system', critical: true })).toBe(true);
    expect(cyberFromValues(st().layerValues, st().systemId).nodes.map((n) => n.id)).toEqual(['crm']);
  });
});

describe('ревью блока 3: экран', () => {
  it('в реестр: только с FAIR; уже заведённая находка сохраняет статус и план; без FAIR — названо в сообщении', async () => {
    const { findingsFromValues, putFinding } = await import('../../logic/registry.js');
    const r = (a: number, b: number, c: number) => ({ best: a, typical: b, worst: c });
    const sys = st().systemId;
    let v = putCyber({}, sys, 'ops', { id: 'ops', logging: true, alerts: true, incidentPlan: false, phishingTraining: null });
    v = putCyber(v, sys, 'fair', { id: 'f1', target: 'noIncidentPlan:ops', fair: { tef: r(1, 2, 4), vuln: r(0.1, 0.25, 0.5), lm: r(1200, 2400, 6000) } });
    useSandboxStore.setState({ layerValues: v });
    expect(st().sendCyberToRegistry()).toBe(1);
    const f = findingsFromValues(st().layerValues, sys);
    expect(f.map((x) => x.id)).toEqual(['cyber-noIncidentPlan_ops']);
    expect(st().message).toMatch(/В реестр: 1\. Без оценки FAIR не ушло: 1\./); // "never trained" — without FAIR
    useSandboxStore.setState({ layerValues: putFinding(st().layerValues, sys, { ...f[0]!, status: 'planned', plan: { owner: 'ИТ', control: 'план', due: '2026-10-31' } }) });
    st().sendCyberToRegistry();
    expect(findingsFromValues(st().layerValues, sys)[0]).toMatchObject({ status: 'planned', plan: { owner: 'ИТ' } });
    // a repeated send does not lose the decision cost (otherwise the priority would be zeroed)
    useSandboxStore.setState({ layerValues: putFinding(st().layerValues, sys, { ...findingsFromValues(st().layerValues, sys)[0]!, fixCost: 5000 }) });
    st().sendCyberToRegistry();
    expect(findingsFromValues(st().layerValues, sys)[0]).toMatchObject({ status: 'planned', fixCost: 5000 });
    // "all or nothing" → local: a broken finding in the registry does not fail the send — it is untouched and named
    const regKey = Object.keys(st().layerValues).find((k) => k.includes('registry'))!;
    useSandboxStore.setState({ layerValues: { ...st().layerValues, [regKey]: { ...st().layerValues[regKey], 'finding:cyber-noIncidentPlan_ops': '{' } } });
    expect(st().sendCyberToRegistry()).toBe(0);
    expect(st().layerValues[regKey]!['finding:cyber-noIncidentPlan_ops']).toBe('{');
    expect(st().message).toMatch(/🛡 В реестр: 0\..*⚠ В реестре битые находки \(не тронуты, не обновлены: cyber-noIncidentPlan_ops\): cyber-noIncidentPlan_ops — .*битый JSON/);
    // the id of a broken finding from a file that looks like a secret is hidden in the message
    const tok = ['gh', 'p_', 'M1n2B3v4C5x6Z7l8K9j0H1g2F3d4S5a6'].join('');
    useSandboxStore.setState({ layerValues: { ...st().layerValues, [regKey]: { ...st().layerValues[regKey], [`finding:${tok}`]: '{' } } });
    st().sendCyberToRegistry();
    expect(st().message).toContain('[скрыто]');
    expect(st().message).not.toContain(tok);
  });

  it('«изменить» подставляет прежние значения: запись → форма → запись без потерь', async () => {
    const { formFromRecord } = await import('./cyber-ui.js');
    const rec = { id: 'crm', name: 'CRM', kind: 'system', critical: true, valuable: ['pii'], mfa: false, mapNode: 'S2' };
    expect(recordFromForm('node', formFromRecord('node', rec))).toEqual(rec);
    const b = { id: 'b', system: 'crm', location: 's3', isolated: null, restoreTested: null };
    expect(recordFromForm('backup', formFromRecord('backup', b))).toEqual(b);
  });

  it('FAIR из формы: пустое поле — не ноль, а громкий отказ; «нет» в анкете — по умолчанию «система целиком»', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./cyber-ui.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/fair\[k\]!\.trim\(\) === '' \? NaN : Number\(fair\[k\]\)/);
    expect(src).toMatch(/if \(!vals\.every\(Number\.isFinite\)\) \{ setFairError\(/);
    expect(src).toMatch(/where: prev \?\? \{ kind: 'node', id: '@system' \}/);
  });
});

describe('замки по выжившим мутациям экрана кибер-слоя', () => {
  it('секции инспектора: у слоя «Кибер» — его находки на узле (место применения в LayerSectionsView)', async () => {
    const { LayerSectionsView } = await import('./layers-ui.js');
    const html = renderToStaticMarkup(createElement(LayerSectionsView, { input: inputWith(redModel()), nodeId: st().net.stations[0]!.id, active: 'cyber', layersOn: st().layersOn, onField: () => {}, hideSoon: true }));
    const sec = html.slice(html.indexOf('data-layer="cyber"'));
    expect(sec).toContain('общий пароль на критичной системе');
  });
});

describe('кибер-слой: экран называет отброшенные записи (замок выжившего мутанта, 01.10)', () => {
  it('битая запись — строка «⚠ Не загружено записей кибер-слоя» на экране инструментов', () => {
    const k = layerKey(st().systemId, 'cyber', '@system');
    const values = { [k]: { 'node:x': JSON.stringify({ id: 'x', name: 'x', kind: 'system' }), 'node:bad': '{' } } as LayerValues;
    const html = renderToStaticMarkup(createElement(CyberToolsView, { input: inputWith(values), onPut: () => true }));
    expect(html).toContain('⚠ Не загружено записей кибер-слоя: 1');
  });
});

describe('отправка в реестр — владелец 01.10: отброшенное кибер-слоя и расхождение с FAIR названы', () => {
  it('битая запись кибер-слоя — «не загружено, в реестр не ушли»; деньги, разошедшиеся с оценкой, — названы', async () => {
    const { findingsFromValues } = await import('../../logic/registry.js');
    const r = (a: number, b: number, c: number) => ({ best: a, typical: b, worst: c });
    const sys = st().systemId;
    let v = putCyber({}, sys, 'ops', { id: 'ops', logging: true, alerts: true, incidentPlan: false, phishingTraining: null });
    v = putCyber(v, sys, 'fair', { id: 'f1', target: 'noIncidentPlan:ops', fair: { tef: r(1, 2, 4), vuln: r(0.1, 0.25, 0.5), lm: r(1200, 2400, 6000) } });
    const ck = layerKey(sys, 'cyber', '@system');
    v = { ...v, [ck]: { ...v[ck], 'node:bad': JSON.stringify({ id: 'bad', name: 'b', kind: 'planet' }) } };
    useSandboxStore.setState({ layerValues: v });
    expect(st().sendCyberToRegistry()).toBe(1);
    expect(st().message).toMatch(/🛡 В реестр: 1\..* ⚠ Кибер-слой: не загружено записей 1 — в реестр не ушли: кибер: node «bad» — вид: entry \| system \| data\./);
    // a clean cyber layer — no line
    useSandboxStore.setState({ layerValues: { ...st().layerValues, [ck]: Object.fromEntries(Object.entries(st().layerValues[ck]!).filter(([k]) => k !== 'node:bad')) } });
    st().sendCyberToRegistry();
    expect(st().message).not.toMatch(/Кибер-слой: не загружено/);
    expect(st().message).not.toMatch(/разошлись/);
    // the money of a finding in the registry was tampered with — named on send
    const regKey = Object.keys(st().layerValues).find((k) => k.includes('registry'))!;
    const f = findingsFromValues(st().layerValues, sys)[0]!;
    useSandboxStore.setState({ layerValues: { ...st().layerValues, [regKey]: { ...st().layerValues[regKey], [`finding:${f.id}`]: JSON.stringify({ ...f, lossPerMonth: r(1, 2, 3) }) } } });
    // the one sent now is overwritten with fresh money: not named
    st().sendCyberToRegistry();
    expect(st().message).not.toMatch(/разошлись/);
    expect(findingsFromValues(st().layerValues, sys)[0]!.lossPerMonth).not.toEqual(r(1, 2, 3));
    // a finding this send will not update (not from the cyber layer) is named
    const other = { ...f, id: 'manual-1' };
    useSandboxStore.setState({ layerValues: { ...st().layerValues, [regKey]: { ...st().layerValues[regKey], 'finding:manual-1': JSON.stringify({ ...other, lossPerMonth: r(1, 2, 3) }) } } });
    st().sendCyberToRegistry();
    expect(st().message).toContain('⚠ В реестре деньги разошлись с оценкой FAIR — показано по оценке, проверьте карточку: manual-1.');
  });
});

describe('экспорт модели — владелец 01.10: секрет в «Реестре» останавливает экспорт', () => {
  it('exportJson отдаёт пусто и называет причину без значения; чисто — экспорт как прежде', () => {
    const sys = st().systemId;
    const k = layerKey(sys, 'registry', '@system');
    const tok = ['gh', 'p_', 'Z9x8C7v6B5n4M3l2K1j0H9g8F7d6S5a4'].join('');
    const finding = { id: 'f1', title: tok, kind: 'loss', channel: 'money', lossPerMonth: { best: 1, typical: 2, worst: 3 }, protocol: { observed: 'x', where: ['S1'], evidence: [{ kind: 'log', note: 'n' }] }, status: 'open' };
    useSandboxStore.setState({ layerValues: { [k]: { 'finding:f1': JSON.stringify(finding) } } });
    expect(st().exportJson()).toBe('');
    expect(st().message).toMatch(/^⛔ экспорт остановлен — слой «registry», запись «finding:f1», поле «title»: /);
    expect(st().message).not.toContain(tok);
    useSandboxStore.setState({ layerValues: { [k]: { 'finding:f1': JSON.stringify({ ...finding, title: 'Реквизиты руками' }) } } });
    expect(JSON.parse(st().exportJson()).layers.registry['@system']['finding:f1']).toContain('Реквизиты руками');
  });
});

describe('отправка в реестр — ревью 01.10 (2-й раунд): старый секрет в одной находке не валит остальные', () => {
  it('находка, чьи прежние план/решение несут секрет, не обновлена и названа; остальные ушли', async () => {
    const { findingsFromValues } = await import('../../logic/registry.js');
    const r = (a: number, b: number, c: number) => ({ best: a, typical: b, worst: c });
    const sys = st().systemId;
    let v = putCyber({}, sys, 'ops', { id: 'ops', logging: true, alerts: true, incidentPlan: false, phishingTraining: null });
    v = putCyber(v, sys, 'fair', { id: 'f1', target: 'noIncidentPlan:ops', fair: { tef: r(1, 2, 4), vuln: r(0.1, 0.25, 0.5), lm: r(1200, 2400, 6000) } });
    useSandboxStore.setState({ layerValues: v });
    expect(st().sendCyberToRegistry()).toBe(1);
    const regKey = Object.keys(st().layerValues).find((k) => k.includes('registry'))!;
    const f = findingsFromValues(st().layerValues, sys)[0]!;
    const tok = ['gh', 'p_', 'L0k9J8h7G6f5D4s3A2q1W0e9R8t7Y6u5'].join('');
    // written "before the check" — directly into the layer values
    useSandboxStore.setState({ layerValues: { ...st().layerValues, [regKey]: { ...st().layerValues[regKey], [`finding:${f.id}`]: JSON.stringify({ ...f, status: 'planned', plan: { owner: tok, control: 'к', due: '2026-10-31' } }) } } });
    expect(st().sendCyberToRegistry()).toBe(0);
    expect(st().message).toMatch(new RegExp(`⚠ Не обновлены \\(отказ записи\\): ${f.id} — реестр: находка «${f.id}» — поле «plan\\.owner»`));
    expect(st().message).not.toContain(tok);
  });
});

describe('импорт модели — замок выжившего мутанта (01.10): текст отказа — через скрытие', () => {
  it('значение из файла в тексте отказа (вид файла) — скрыто', () => {
    const tok = ['gh', 'p_', 'P0o9I8u7Y6t5R4e3W2q1A0s9D8f7G6h5'].join('');
    st().importJson(JSON.stringify({ kind: tok, net: {} }));
    expect(st().message).toMatch(/^⛔ Импорт отклонён: это файл другого вида/);
    expect(st().message).not.toContain(tok);
  });
});
