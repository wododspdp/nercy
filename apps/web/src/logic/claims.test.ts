/**
 * Claims — a phrase + step/number + who + when; a live feed. A claim is not the model: a number gets into the model
 * only by acceptance (`enterNumber`). Raw input is never lost (the step was deleted — the feed entry stays).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { addClaim, removeClaim, acceptClaim, claimFeed, claimProblem, parseClaims, claimSource, type Claim } from './claims.js';
import { originOf } from './origin.js';
import { exportSandbox, importSandbox, hashableNet, type SandboxNet } from './sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';
import { ClaimsEditorView, ClaimsFeedView, claimLine, pathLabel, claimFields } from '../components/designer/claims-ui.js';

const net0 = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [
    { id: 'S1', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'S2', prob: 0.8 }, { to: 'SINK', prob: 0.2 }] },
    { id: 'S2', label: 'Приёмка', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
  ],
});
const T1 = new Date('2026-11-11T10:00:00Z');
const T2 = new Date('2026-11-11T10:05:00Z');
const say = (n: SandboxNet, x: Partial<Parameters<typeof addClaim>[1]> = {}, t = T1) =>
  addClaim(n, { text: 'приёмка минут двадцать', about: 'S2', path: 'S2.serviceMean', value: 0.33, kind: 'interview', role: 'приёмщик', date: '2026-11-10', ...x }, t);

describe('А2: запись утверждения', () => {
  it('фраза, шаг, число, вид, роль, дата, время записи; id по порядку; модель не меняется', () => {
    const n = say(say(net0()), { text: 'бывает и час, если битая', value: 1, role: 'старший' }, T2);
    expect(n.claims).toEqual([
      { id: 'c1', text: 'приёмка минут двадцать', about: 'S2', path: 'S2.serviceMean', value: 0.33, kind: 'interview', role: 'приёмщик', date: '2026-11-10', at: T1.toISOString() },
      { id: 'c2', text: 'бывает и час, если битая', about: 'S2', path: 'S2.serviceMean', value: 1, kind: 'interview', role: 'старший', date: '2026-11-10', at: T2.toISOString() },
    ]);
    expect(n.stations).toEqual(net0().stations);
    expect(n.params).toBeUndefined();
  });
  it('фраза без числа и о входе — тоже утверждение; пробелы сняты, пустая роль/дата не пишутся', () => {
    const n = addClaim(net0(), { text: '  по понедельникам очередь  ', about: 'source', kind: 'observation', role: ' ', date: '', note: undefined } as never, T1);
    expect(n.claims![0]).toEqual({ id: 'c1', text: 'по понедельникам очередь', about: 'source', kind: 'observation', at: T1.toISOString() });
  });
  it('id — следующий после наибольшего (после удаления не повторяется)', () => {
    let n = say(say(say(net0()), { text: 'вторая' }), { text: 'третья' });
    n = removeClaim(n, 'c2');
    expect(say(n, { text: 'четвёртая' }).claims!.map((c) => c.id)).toEqual(['c1', 'c3', 'c4']);
  });
  it('отказы с причиной', () => {
    const n = net0();
    const no = (x: Partial<Parameters<typeof addClaim>[1]>, re: RegExp) => expect(() => say(n, x), JSON.stringify(x)).toThrow(re);
    no({ text: '  ' }, /впиши фразу/);
    no({ text: '123' }, /впиши фразу/);
    no({ text: 'а'.repeat(201) }, /до 200/);
    no({ text: 'ключ ghp_' + 'a'.repeat(36) }, /секрет/);
    no({ kind: 'log' }, /журнал/);
    no({ date: '10.11.2026' }, /ГГГГ-ММ-ДД/);
    no({ about: '' }, /к какому шагу/);
    no({ about: 'S9', path: undefined, value: undefined }, /шага «S9» нет/);
    no({ path: undefined }, /без «к какому числу»/);
    no({ path: 'S1.serviceMean' }, /не этого шага/);
    no({ value: 0 }, /> 0/);
    no({ path: 'S2.servers', value: 1.5 }, /целое/);
    no({ value: Number.NaN }, /не число/);
    no({ path: 'S2.to.S9', value: 0.5 }, /в модели нет/);
    expect(n.claims).toBeUndefined();
  });
  it('то же утверждение второй раз (двойное нажатие) — отказ; отличие хоть в одном поле — новая запись', () => {
    const n = say(net0());
    expect(() => say(n, { text: ' приёмка минут двадцать ', role: 'приёмщик ' })).toThrow(/уже записано/);
    for (const x of [{ text: 'приёмка минут 20' }, { value: 0.4 }, { role: 'старший' }, { date: '2026-11-11' }, { kind: 'observation' as const }, { path: 'S2.serviceCv', value: 0.5 }, { path: 'S2.serviceCv' }, { path: undefined, value: undefined }]) {
      expect(say(n, x).claims, JSON.stringify(x)).toHaveLength(2);
    }
  });
  it('без роли — заметкой служит фраза (источник годен)', () => {
    expect(claimProblem(net0(), { text: 'засёк сам', about: 'S1', kind: 'observation' })).toBeNull();
    expect(claimSource({ kind: 'observation', text: 'засёк сам' })).toEqual({ kind: 'observation', note: 'засёк сам' });
  });
});

describe('А2: лента', () => {
  it('новые сверху; по шагу — только его', () => {
    const n = say(addClaim(say(net0()), { text: 'выдача долго', about: 'S1', kind: 'interview', role: 'старший' }, T2), { text: 'приёмка — полчаса' }, new Date('2026-11-11T10:10:00Z'));
    expect(claimFeed(n).map((c) => c.id)).toEqual(['c3', 'c2', 'c1']);
    expect(claimFeed(n, 'S2').map((c) => c.id)).toEqual(['c3', 'c1']);
  });
});

describe('А2: принять в модель (через А1)', () => {
  it('число утверждения — в модель с этим источником; утверждение остаётся; второе от другой роли — подтверждено', () => {
    let n = say(net0());
    n = say(n, { kind: 'observation', role: 'старший', text: 'засёк: 20 минут' }, T2);
    const r1 = acceptClaim(n, 'c1');
    expect(r1.changed).toBe(true);
    expect(r1.net.stations[1]!.serviceMean).toBe(0.33);
    expect(r1.net.params!['S2.serviceMean']).toMatchObject({ tag: 'interview', sources: [{ kind: 'interview', role: 'приёмщик', date: '2026-11-10', note: 'приёмка минут двадцать' }] });
    expect(r1.net.claims).toHaveLength(2);
    const r2 = acceptClaim(r1.net, 'c2');
    expect(r2.changed).toBe(false);
    expect(r2.net.params!['S2.serviceMean']!.tag).toBe('measured');
    expect(originOf(r2.net, 'S2.serviceMean').confidence).toBe('confirmed');
    expect(() => acceptClaim(r2.net, 'c2')).toThrow(/такой уже записан/);
  });
  it('без числа и несуществующее — отказ', () => {
    const n = addClaim(net0(), { text: 'шумно', about: 'S1', kind: 'observation', role: 'старший' }, T1);
    expect(() => acceptClaim(n, 'c1')).toThrow(/нет числа/);
    expect(() => acceptClaim(n, 'c9')).toThrow(/нет/);
  });
});

describe('А2: файл сцены и копии', () => {
  it('утверждения переживают экспорт → импорт; в хэш сценария не входят', () => {
    const n = say(net0());
    const back = importSandbox(exportSandbox(n)).net;
    expect(back.claims).toEqual(n.claims);
    expect(JSON.stringify(hashableNet(n))).toBe(JSON.stringify(hashableNet(net0())));
  });
  it('битые — названы и отброшены; об удалённом шаге — сохранено', () => {
    const w: string[] = [];
    const ok: Claim = { id: 'c1', text: 'было', about: 'S7', path: 'S7.serviceMean', value: 2, kind: 'interview', role: 'склад', at: T1.toISOString() };
    const got = parseClaims([ok, { ...ok, id: 'c1' }, { ...ok, id: 'x' }, { ...ok, id: 'c3', at: 'вчера' }, { ...ok, id: 'c4', kind: 'log' }, { ...ok, id: 'c5', value: -1 }, 5], w);
    expect(got).toEqual([ok]);
    expect(w).toHaveLength(6);
    expect(w.join('\n')).toMatch(/\[1\]: id c1 повторяется/);
    expect(parseClaims({}, w)).toBeUndefined();
  });
});

describe('А2: проводка и сохранность', () => {
  it('«＋ шаг» и удаление шага не стирают утверждения (копия сети их несёт)', () => {
    useSandboxStore.setState({ net: say(net0()), challenge: null, message: '' });
    useSandboxStore.getState().addStation('S1');
    expect(useSandboxStore.getState().net.claims).toHaveLength(1);
    useSandboxStore.getState().removeStation('S2');
    expect(useSandboxStore.getState().net.claims).toEqual(say(net0()).claims);
  });
  it('окно шага ставит утверждения шага; сводка — общую ленту', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const raw = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/DesignerPanel.tsx'), 'utf8');
    const code = raw.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    expect(code).toContain('<ParamMarksEditor nodeId={selectedId} /><DesignerErrorBoundary><ClaimsEditor about={selectedId} /></DesignerErrorBoundary>');
    const summary = code.slice(code.indexOf('if (selectedId === null) {'), code.indexOf('designer-insp__head'));
    expect(summary).toContain('<ClaimsFeed />');
  });
});

describe('А2: стор', () => {
  beforeEach(() => { useSandboxStore.setState({ net: net0(), challenge: null, message: '', result: null }); });
  it('запись — прогон жив; отказ — причина; принятие другого числа — прогон снят', () => {
    const result = { fake: true } as never;
    useSandboxStore.setState({ result });
    expect(useSandboxStore.getState().addClaim({ text: 'двадцать минут', about: 'S2', path: 'S2.serviceMean', value: 0.33, kind: 'interview', role: 'приёмщик' })).toBeNull();
    expect(useSandboxStore.getState().result).toBe(result);
    expect(useSandboxStore.getState().addClaim({ text: '', about: 'S2', kind: 'interview', role: 'x' })).toMatch(/впиши фразу/);
    expect(useSandboxStore.getState().net.claims).toHaveLength(1);
    expect(useSandboxStore.getState().acceptClaim('c1')).toBeNull();
    expect(useSandboxStore.getState().net.stations[1]!.serviceMean).toBe(0.33);
    expect(useSandboxStore.getState().result).toBeNull();
    useSandboxStore.getState().removeClaim('c1');
    expect(useSandboxStore.getState().net.claims).toBeUndefined();
  });
  it('под челленджем принять число входа — отказ; записать утверждение — можно', () => {
    useSandboxStore.setState({ challenge: { title: 'Ч1' } as never });
    expect(useSandboxStore.getState().addClaim({ text: 'поток вырос', about: 'source', path: 'source.lambda', value: 0.9, kind: 'interview', role: 'диспетчер' })).toBeNull();
    expect(useSandboxStore.getState().acceptClaim('c1')).toMatch(/челлендж/);
    expect(useSandboxStore.getState().net.source.lambda).toBe(0.5);
  });
});

describe('А2: интерфейс', () => {
  it('строка ленты словами; подпись числа; поля — как у формы ввода', () => {
    const c = say(net0()).claims![0]!;
    expect(claimLine(c, 'время τ')).toBe('интервью · приёмщик · 2026-11-10 — «приёмка минут двадцать» → время τ = 0.33');
    expect(claimLine({ ...c, value: undefined } as Claim, 'время τ')).toBe('интервью · приёмщик · 2026-11-10 — «приёмка минут двадцать» → о числе «время τ»');
    expect(pathLabel(net0(), 'S1.to.S2')).toBe('доля → Приёмка');
    expect(pathLabel(net0(), 'S1.to.SINK')).toBe('доля → выход');
    expect(pathLabel(net0(), 'S1.serviceCv')).toBe('разброс cv');
    expect(claimFields(net0(), 'source').map((f) => f.path)).toEqual(['source.lambda', 'source.cv']);
    expect(claimFields(net0(), 'S2').map((f) => f.path)).toEqual(['S2.serviceMean', 'S2.serviceCv', 'S2.servers', 'S2.rate']);
  });
  it('окно шага: форма, утверждения шага, «в модель» только у утверждения с числом', () => {
    const n = addClaim(say(net0()), { text: 'шумно', about: 'S2', kind: 'observation', role: 'старший' }, T2);
    const html = renderToStaticMarkup(createElement(ClaimsEditorView, { about: 'S2', fields: claimFields(n, 'S2'), claims: claimFeed(n, 'S2'), labels: { 'S2.serviceMean': 'время τ' }, onAdd: () => null, onRemove: () => {}, onAccept: () => null }));
    expect(html).toContain('data-sec="claims"');
    expect(html).toContain('aria-label="записать утверждение"');
    expect(html).toContain('aria-label="в модель: c1"');
    expect(html).not.toContain('aria-label="в модель: c2"');
    expect(html).toContain('→ время τ = 0.33');
    expect(renderToStaticMarkup(createElement(ClaimsEditorView, { about: 'S1', fields: [], claims: [], labels: {}, onAdd: () => null, onRemove: () => {}, onAccept: () => null }))).toContain('пока ни одного');
  });
  it('общая лента: шаг словами, удалённый шаг помечен; пусто — ничего', () => {
    let n = say(net0());
    n = addClaim(n, { text: 'выдача долго', about: 'S1', kind: 'interview', role: 'старший' }, T2);
    const gone: SandboxNet = { ...n, stations: n.stations.filter((s) => s.id !== 'S2') };
    const html = renderToStaticMarkup(createElement(ClaimsFeedView, { net: gone, onPick: () => {} }));
    expect(html).toContain('>Выдача</button>');
    expect(html).toContain('S2 (шага нет)');
    expect(html).toContain('data-dead="about"');
    expect(html.indexOf('c2')).toBeLessThan(html.indexOf('c1'));
    expect(renderToStaticMarkup(createElement(ClaimsFeedView, { net: net0(), onPick: () => {} }))).toBe('');
  });
});
