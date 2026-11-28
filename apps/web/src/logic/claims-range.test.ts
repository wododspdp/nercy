/**
 * Two or more claims about one number → a range (min–max of the extremes); a discrepancy above the threshold (20 %) is
 * a conflict, visible in the step window and in the feed. "Take the range" is a mark on the number, not physics.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { addClaim, claimSpreads, takeClaimRange, CLAIM_CONFLICT_SHARE } from './claims.js';
import { setMark } from './param-marks.js';
import type { SandboxNet } from './sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';
import { ClaimsEditorView, ClaimsFeedView, spreadLine, conflictWho } from '../components/designer/claims-ui.js';

const net0 = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [
    { id: 'S1', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'S2', prob: 0.8 }, { to: 'SINK', prob: 0.2 }] },
    { id: 'S2', label: 'Приёмка', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
  ],
});
let t = 0;
const say = (n: SandboxNet, value: number | undefined, role: string, path: string | undefined = 'S2.serviceMean', about = 'S2') =>
  addClaim(n, { text: `сказал ${role} ${value ?? ''}`, about, ...(path !== undefined ? { path } : {}), ...(value !== undefined ? { value } : {}), kind: 'interview', role }, new Date(Date.UTC(2026, 10, 11, 10, t++)));

describe('А3: вилка из утверждений', () => {
  it('два утверждения с числом → вилка крайних; одно — нет; без числа и о другом числе — не в счёт', () => {
    let n = say(net0(), 0.4, 'приёмщик');
    expect(claimSpreads(n)).toEqual([]);
    n = say(n, 0.6, 'старший');
    n = say(n, 0.45, 'мастер');
    n = say(n, undefined, 'мойщик', undefined);
    n = say(n, 2, 'старший', 'S1.serviceMean', 'S1');
    const sp = claimSpreads(n);
    expect(sp).toHaveLength(1);
    expect(sp[0]).toMatchObject({ path: 'S2.serviceMean', about: 'S2', min: 0.4, max: 0.6, model: 0.5, conflict: true });
    expect(sp[0]!.claims.map((c) => c.role)).toEqual(['приёмщик', 'старший', 'мастер']);
    expect(sp[0]!.spread).toBeCloseTo(0.2 / 0.6, 10);
    expect(claimSpreads(n, 'S1')).toEqual([]);
  });
  it('порог 20 %: ровно 20 % — не конфликт, больше — конфликт', () => {
    expect(CLAIM_CONFLICT_SHARE).toBe(0.2);
    expect(claimSpreads(say(say(net0(), 0.4, 'а'), 0.5, 'б'))[0]!.conflict).toBe(false);
    expect(claimSpreads(say(say(net0(), 0.39, 'а'), 0.5, 'б'))[0]!.conflict).toBe(true);
  });
  it('утверждения об удалённом шаге и пропавшем числе — не в вилке', () => {
    const n = say(say(net0(), 0.4, 'а'), 0.6, 'б');
    expect(claimSpreads({ ...n, stations: [{ ...n.stations[0]!, out: [{ to: 'SINK', prob: 1 }] }] })).toEqual([]);
  });
});

describe('А3: взять вилку', () => {
  it('метка числа получает мин–макс; нет метки — «условно»; прочее в метке цело', () => {
    const n = say(say(net0(), 0.4, 'а'), 0.6, 'б');
    expect(takeClaimRange(n, 'S2.serviceMean').params!['S2.serviceMean']).toEqual({ tag: 'assumed', lo: 0.4, hi: 0.6 });
    const m = setMark(n, 'S2.serviceMean', { tag: 'interview', sources: [{ kind: 'interview', role: 'а' }], lo: 0.1, hi: 9 });
    expect(takeClaimRange(m, 'S2.serviceMean').params!['S2.serviceMean']).toMatchObject({ tag: 'interview', lo: 0.4, hi: 0.6, sources: [{ kind: 'interview', role: 'а' }] });
    const g = setMark(n, 'S2.serviceMean', { tag: 'gap' });
    expect(takeClaimRange(g, 'S2.serviceMean').params!['S2.serviceMean']).toEqual({ tag: 'assumed', lo: 0.4, hi: 0.6 });
    expect(takeClaimRange(n, 'S2.serviceMean').stations).toEqual(n.stations);
  });
  it('число модели вне вилки — отказ; вилки нет — отказ', () => {
    const n = say(say(net0(), 0.6, 'а'), 0.8, 'б');
    expect(() => takeClaimRange(n, 'S2.serviceMean')).toThrow(/число модели 0.5 вне вилки утверждений 0.6–0.8 — сначала прими/);
    expect(() => takeClaimRange(say(say(net0(), 0.2, 'а'), 0.3, 'б'), 'S2.serviceMean')).toThrow(/число модели 0.5 вне вилки утверждений 0.2–0.3/);
    expect(() => takeClaimRange(say(net0(), 0.4, 'а'), 'S2.serviceMean')).toThrow(/два и больше/);
  });
  it('стор: вилка — метка, прогон жив; отказ — причина', () => {
    const result = { fake: true } as never;
    useSandboxStore.setState({ net: say(say(net0(), 0.4, 'а'), 0.6, 'б'), result, message: '', challenge: null });
    expect(useSandboxStore.getState().takeClaimRange('S2.serviceMean')).toBeNull();
    expect(useSandboxStore.getState().net.params!['S2.serviceMean']).toMatchObject({ lo: 0.4, hi: 0.6 });
    expect(useSandboxStore.getState().result).toBe(result);
    expect(useSandboxStore.getState().takeClaimRange('S1.serviceMean')).toMatch(/два и больше/);
    expect(useSandboxStore.getState().message).toMatch(/^⛔/);
  });
});

describe('А3: показ', () => {
  it('строка вилки и кто что сказал; сходятся — без ⚠', () => {
    const n = say(say(net0(), 0.4, 'приёмщик'), 0.6, 'старший');
    const sp = claimSpreads(n)[0]!;
    expect(spreadLine(sp, 'время τ')).toBe('время τ: 2 утвержд. → 0.4–0.6 · ⚠ расходятся на 33% (порог 20%) — кто-то ошибается или говорит о разных случаях');
    expect(conflictWho(sp)).toBe('приёмщик 0.4 ↔ старший 0.6');
    const ok = claimSpreads(say(say(net0(), 0.45, 'а'), 0.5, 'б'))[0]!;
    expect(spreadLine(ok, 'время τ')).toBe('время τ: 2 утвержд. → 0.45–0.5 · сходятся (разброс 10%)');
    // floating-point noise is not visible in the display (stored as is)
    const ugly = claimSpreads(say(say(net0(), 0.03, 'а'), 0.05 * 1.6, 'б'))[0]!;
    expect(ugly.max).toBe(0.08000000000000002);
    expect(spreadLine(ugly, 'время τ')).toContain('→ 0.03–0.08 ·');
    expect(conflictWho(ugly)).toBe('а 0.03 ↔ б 0.08');
  });
  it('окно шага: вилка с кнопкой «взять вилку», конфликт помечен', () => {
    const n = say(say(net0(), 0.4, 'приёмщик'), 0.6, 'старший');
    const html = renderToStaticMarkup(createElement(ClaimsEditorView, { about: 'S2', fields: [], claims: [], labels: { 'S2.serviceMean': 'время τ' }, onAdd: () => null, onRemove: () => {}, onAccept: () => null, spreads: claimSpreads(n, 'S2'), onTakeRange: () => null }));
    expect(html).toContain('data-spread="S2.serviceMean"');
    expect(html).toContain('data-conflict="yes"');
    expect(html).toContain('aria-label="взять вилку: время τ"');
    expect(html).toContain('(приёмщик 0.4 ↔ старший 0.6)');
  });
  it('лента: число расхождений в заголовке и список конфликтов со ссылкой на шаг; без конфликтов — нет', () => {
    const n = say(say(net0(), 0.4, 'приёмщик'), 0.6, 'старший');
    const html = renderToStaticMarkup(createElement(ClaimsFeedView, { net: n, onPick: () => {} }));
    expect(html).toContain('⚠ расхождений: 1');
    expect(html).toContain('data-conflict="S2.serviceMean"');
    expect(html).toContain('>Приёмка</button> · время τ: 2 утвержд.');
    const calm = renderToStaticMarkup(createElement(ClaimsFeedView, { net: say(say(net0(), 0.45, 'а'), 0.5, 'б'), onPick: () => {} }));
    expect(calm).not.toContain('расхождений');
  });
  it('окно шага в сторе передаёт вилки и действие (замок на вызов)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const raw = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/claims-ui.tsx'), 'utf8');
    expect(raw.slice(raw.indexOf('export function ClaimsEditor('))).toContain('spreads={claimSpreads(net, about)} onTakeRange={takeRange}');
  });
});

beforeEach(() => { t = 0; });
