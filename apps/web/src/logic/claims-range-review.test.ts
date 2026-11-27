/** A measured range is not overwritten by words; no zero-width ranges; shares use a threshold in percentage points; one person is not a conflict. */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { addClaim, claimSpreads, takeClaimRange } from './claims.js';
import { setMark } from './param-marks.js';
import type { SandboxNet } from './sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';
import { ClaimsEditorView, spreadLine, shown } from '../components/designer/claims-ui.js';

const net0 = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [
    { id: 'S1', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'S2', prob: 0.8 }, { to: 'SINK', prob: 0.2 }] },
    { id: 'S2', label: 'Приёмка', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
  ],
});
let t = 0;
const say = (n: SandboxNet, value: number, role: string | undefined, path = 'S2.serviceMean', about = 'S2') =>
  addClaim(n, { text: `сказал ${role ?? 'кто-то'} ${value} #${t}`, about, path, value, kind: 'interview', ...(role !== undefined ? { role } : {}) }, new Date(Date.UTC(2026, 10, 11, 10, t++)));
beforeEach(() => { t = 0; });

describe('ревью d8de4bb: метка', () => {
  it('H1: «замер» — вилку словами не заменяю (вилка, журнал, «решено» целы)', () => {
    const n = setMark(say(say(net0(), 0.2, 'а'), 1, 'б'), 'S2.serviceMean', { tag: 'measured', lo: 0.45, hi: 0.55, sources: [{ kind: 'log', note: 'журнал' }], decided: true });
    expect(() => takeClaimRange(n, 'S2.serviceMean')).toThrow(/метка «замер» — вилку замера словами не заменяю/);
  });
  it('H1: устаревшая метка (число правили после замера) — не основа: «условно», без at/«решено»/источников', () => {
    let n = setMark(say(say(net0(), 0.2, 'а'), 1, 'б'), 'S2.serviceMean', { tag: 'measured', lo: 0.45, hi: 0.55, sources: [{ kind: 'log', note: 'журнал' }], decided: true });
    n = { ...n, stations: n.stations.map((s) => (s.id === 'S2' ? { ...s, serviceMean: 0.7 } : s)) };
    expect(takeClaimRange(n, 'S2.serviceMean').params!['S2.serviceMean']).toEqual({ tag: 'assumed', lo: 0.2, hi: 1 });
    const i = setMark(say(say(net0(), 0.2, 'а'), 1, 'б'), 'S2.serviceMean', { tag: 'interview', sources: [{ kind: 'interview', role: 'а' }] });
    const moved = { ...i, stations: i.stations.map((s) => (s.id === 'S2' ? { ...s, serviceMean: 0.7 } : s)) };
    expect(takeClaimRange(moved, 'S2.serviceMean').params!['S2.serviceMean']).toEqual({ tag: 'assumed', lo: 0.2, hi: 1 });
  });
  it('M1: утверждения сходятся в одно число — вилки нет, прежняя вилка цела; кнопки нет', () => {
    const n = setMark(say(say(net0(), 0.5, 'а'), 0.5, 'б'), 'S2.serviceMean', { tag: 'interview', lo: 0.2, hi: 2 });
    expect(() => takeClaimRange(n, 'S2.serviceMean')).toThrow(/сходятся в одно число 0.5 — вилки нет/);
    const html = renderToStaticMarkup(createElement(ClaimsEditorView, { about: 'S2', fields: [], claims: [], labels: {}, onAdd: () => null, onRemove: () => {}, onAccept: () => null, spreads: claimSpreads(n, 'S2'), marks: n.params! }));
    expect(html).not.toContain('взять вилку');
  });
  it('число модели ровно на краю вилки — можно (края включительно)', () => {
    expect(takeClaimRange(say(say(net0(), 0.5, 'а'), 0.9, 'б'), 'S2.serviceMean').params!['S2.serviceMean']).toMatchObject({ lo: 0.5, hi: 0.9 });
    expect(takeClaimRange(say(say(net0(), 0.2, 'а'), 0.5, 'б'), 'S2.serviceMean').params!['S2.serviceMean']).toMatchObject({ lo: 0.2, hi: 0.5 });
  });
});

describe('ревью d8de4bb: конфликт', () => {
  it('M3: доли — порог 10 п.п.: 0 и 0.1 — не конфликт, 0.1 и 0.25 — конфликт', () => {
    const a = claimSpreads(say(say(net0(), 0, 'а', 'S1.to.SINK', 'S1'), 0.1, 'б', 'S1.to.SINK', 'S1'))[0]!;
    expect(a).toMatchObject({ share: true, conflict: false });
    expect(a.spread).toBeCloseTo(0.1, 12);
    expect(spreadLine(a, 'доля → выход')).toContain('сходятся (разброс 10 п.п.)');
    const b = claimSpreads(say(say(net0(), 0.1, 'а', 'S1.to.SINK', 'S1'), 0.25, 'б', 'S1.to.SINK', 'S1'))[0]!;
    expect(b.conflict).toBe(true);
    expect(spreadLine(b, 'доля → выход')).toContain('⚠ расходятся на 15 п.п. (порог 10 п.п.)');
  });
  it('L1: один человек сказал два числа — вилка есть, конфликта нет; без роли — каждый отдельно', () => {
    const one = claimSpreads(say(say(net0(), 0.4, 'Приёмщик'), 0.6, ' приемщик '))[0]!;
    expect(one).toMatchObject({ speakers: 1, conflict: false });
    expect(spreadLine(one, 'время τ')).toContain('разброс 33% — говорил один человек, конфликта нет');
    expect(claimSpreads(say(say(net0(), 0.4, undefined), 0.6, undefined))[0]).toMatchObject({ speakers: 2, conflict: true });
  });
  it('L2: разброс чуть выше порога не показывается равным порогу; целые — как есть', () => {
    const sp = claimSpreads(say(say(net0(), 0.7996, 'а', 'S1.serviceMean', 'S1'), 1, 'б', 'S1.serviceMean', 'S1'))[0]!;
    expect(sp.conflict).toBe(true);
    expect(spreadLine(sp, 'время τ')).toContain('⚠ расходятся на >20% (порог 20%)');
    expect(shown(123456789)).toBe('123456789');
    expect(shown(0.08000000000000002)).toBe('0.08');
    expect(shown(0.10004)).toBe('0.10004');
  });
  it('M2: взятая вилка и устаревшая вилка метки видны в строке', () => {
    let n = say(say(net0(), 0.4, 'а'), 0.6, 'б');
    n = takeClaimRange(n, 'S2.serviceMean');
    const sp = claimSpreads(n)[0]!;
    expect(spreadLine(sp, 'время τ', n.params!['S2.serviceMean'])).toContain('· вилка взята в метку');
    n = say(n, 3, 'в');
    expect(spreadLine(claimSpreads(n)[0]!, 'время τ', n.params!['S2.serviceMean'])).toContain('→ 0.4–3 ·');
    expect(spreadLine(claimSpreads(n)[0]!, 'время τ', n.params!['S2.serviceMean'])).toContain('· в метке сейчас 0.4–0.6');
  });
  it('M2: уже взятую вилку снова не предлагаем; устаревшую — предлагаем; окно получает метки (замок на вызов)', async () => {
    let n = takeClaimRange(say(say(net0(), 0.4, 'а'), 0.6, 'б'), 'S2.serviceMean');
    const view = (x: SandboxNet) => renderToStaticMarkup(createElement(ClaimsEditorView, { about: 'S2', fields: [], claims: [], labels: {}, onAdd: () => null, onRemove: () => {}, onAccept: () => null, spreads: claimSpreads(x, 'S2'), marks: x.params! }));
    expect(view(n)).not.toContain('взять вилку');
    expect(view(n)).toContain('вилка взята в метку');
    n = say(n, 3, 'в');
    expect(view(n)).toContain('взять вилку');
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const raw = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/claims-ui.tsx'), 'utf8');
    expect(raw.slice(raw.indexOf('export function ClaimsEditor('))).toContain('marks={net.params ?? {}}');
  });
  it('живой шаг и живое число — каждое условие отдельно', () => {
    const n = say(say(net0(), 0.4, 'а', 'S1.to.S2', 'S1'), 0.6, 'б', 'S1.to.S2', 'S1');
    expect(claimSpreads(n)).toHaveLength(1);
    // the edge was removed, the step is alive — no number
    expect(claimSpreads({ ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, out: [{ to: 'SINK', prob: 1 }] } : s)) })).toEqual([]);
    // the step was removed (the path to its number is the same) — no step
    const m = say(say(net0(), 0.4, 'а', 'S2.serviceMean'), 0.6, 'б', 'S2.serviceMean');
    expect(claimSpreads({ ...m, stations: [{ ...m.stations[0]!, out: [{ to: 'SINK', prob: 1 }] }] })).toEqual([]);
  });
});

describe('ревью d8de4bb: стор', () => {
  beforeEach(() => { useSandboxStore.setState({ net: say(say(net0(), 0.4, 'а'), 0.6, 'б'), challenge: null, message: '', result: null, }); });
  it('замок диагноза (идёт диагностика) — отказ, метка не меняется', async () => {
    const { useStore } = await import('../store.js');
    const phase = useStore.getState().phase;
    useStore.setState({ phase: 'diagnosing' as never });
    try {
      expect(useSandboxStore.getState().takeClaimRange('S2.serviceMean')).not.toBeNull();
      expect(useSandboxStore.getState().net.params).toBeUndefined();
    } finally {
      useStore.setState({ phase });
    }
    expect(useSandboxStore.getState().takeClaimRange('S2.serviceMean')).toBeNull();
  });
  it('челлендж: вилка входа — отказ', () => {
    useSandboxStore.setState({ net: say(say(net0(), 0.4, 'а', 'source.lambda', 'source'), 0.6, 'б', 'source.lambda', 'source'), challenge: { title: 'Ч1' } as never });
    expect(useSandboxStore.getState().takeClaimRange('source.lambda')).toMatch(/челлендж/);
    expect(useSandboxStore.getState().net.params).toBeUndefined();
  });
  it('карточка решения: «Не на замере» появляется после «взять вилку»', () => {
    const decision = { marksNote: null, confidenceNote: null } as never;
    useSandboxStore.setState({ decision });
    expect(useSandboxStore.getState().takeClaimRange('S2.serviceMean')).toBeNull();
    expect(useSandboxStore.getState().decision!.marksNote).toMatch(/условно — Приёмка \(время\)/);
    expect(useSandboxStore.getState().decision!.confidenceNote).toMatch(/черновик — Приёмка \(время\)/);
  });
});
