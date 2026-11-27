/** Raw input is not lost and not attached to a foreign target; import and write are stricter. */
import { describe, it, expect, beforeEach } from 'vitest';
import { addClaim, acceptClaim, parseClaims, type Claim } from './claims.js';
import { setMark } from './param-marks.js';
import type { SandboxNet } from './sandbox.js';
import { useSandboxStore } from '../sandbox-store.js';

const net0 = (): SandboxNet => ({
  source: { lambda: 0.5, cv: 1 },
  stations: [
    { id: 'S1', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 2, out: [{ to: 'S2', prob: 0.8 }, { to: 'SINK', prob: 0.2 }] },
    { id: 'S2', label: 'Приёмка', serviceMean: 0.5, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
  ],
});
const T1 = new Date('2026-11-11T10:00:00Z');
const say = (n: SandboxNet) =>
  addClaim(n, { text: 'приёмка минут двадцать', about: 'S2', path: 'S2.serviceMean', value: 0.33, kind: 'interview', role: 'приёмщик' }, T1);

describe('А2 ревью: сырое не теряется и не приклеивается к чужому', () => {
  beforeEach(() => { useSandboxStore.setState({ net: net0(), challenge: null, message: '', result: null, undoStack: [], redoStack: [] }); });

  it('H1: ↶ правки числа не стирает утверждения, записанные после неё; ↷ — тоже', () => {
    useSandboxStore.getState().updateStation('S1', { serviceMean: 2 });
    expect(useSandboxStore.getState().addClaim({ text: 'выдача — полчаса', about: 'S1', kind: 'interview', role: 'старший' })).toBeNull();
    useSandboxStore.getState().undo();
    expect(useSandboxStore.getState().net.stations[0]!.serviceMean).toBe(1);
    expect(useSandboxStore.getState().net.claims).toHaveLength(1);
    expect(useSandboxStore.getState().addClaim({ text: 'и ещё', about: 'S1', kind: 'interview', role: 'старший' })).toBeNull();
    useSandboxStore.getState().redo();
    expect(useSandboxStore.getState().net.stations[0]!.serviceMean).toBe(2);
    expect(useSandboxStore.getState().net.claims!.map((c) => c.text)).toEqual(['выдача — полчаса', 'и ещё']);
  });

  it('H2: новый шаг не получает id удалённого шага, о котором есть утверждения (сеть без idSeq)', () => {
    const base = net0();
    const n: SandboxNet = {
      ...base,
      stations: [
        base.stations[0]!,
        { ...base.stations[1]!, out: [{ to: 'S3', prob: 1 }] },
        { id: 'S3', label: 'Мойка', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
      ],
    };
    useSandboxStore.setState({ net: n });
    expect(useSandboxStore.getState().addClaim({ text: 'мойка минут сорок', about: 'S3', path: 'S3.serviceMean', value: 0.66, kind: 'interview', role: 'мойщик' })).toBeNull();
    useSandboxStore.getState().removeStation('S3');
    expect(useSandboxStore.getState().net.stations.map((s) => s.id)).toEqual(['S1', 'S2']);
    useSandboxStore.getState().addStation('S2');
    const ids = useSandboxStore.getState().net.stations.map((s) => s.id);
    expect(ids).not.toContain('S3');
    expect(ids).toContain('S4');
    expect(useSandboxStore.getState().acceptClaim('c1')).not.toBeNull();
    expect(useSandboxStore.getState().net.claims).toHaveLength(1);
  });

  it('M1: варианты делят одну ленту; удаление показанного варианта её не теряет', async () => {
    const { useVariantsStore } = await import('../variants-store.js');
    useVariantsStore.getState().clear();
    useVariantsStore.getState().add();
    expect(useSandboxStore.getState().addClaim({ text: 'в варианте сказали', about: 'S1', kind: 'interview', role: 'старший' })).toBeNull();
    useVariantsStore.getState().switchTo('v0');
    expect(useSandboxStore.getState().net.claims).toHaveLength(1);
    useVariantsStore.getState().switchTo('v1');
    useVariantsStore.getState().remove('v1');
    expect(useSandboxStore.getState().net.claims!.map((c) => c.text)).toEqual(['в варианте сказали']);
    useVariantsStore.getState().clear();
  });

  it('M1: записал в варианте и сразу удалил его (без перехода) — запись осталась', async () => {
    const { useVariantsStore } = await import('../variants-store.js');
    useVariantsStore.getState().clear();
    useVariantsStore.getState().add();
    expect(useSandboxStore.getState().addClaim({ text: 'сказали только что', about: 'S1', kind: 'interview', role: 'старший' })).toBeNull();
    useVariantsStore.getState().remove('v1');
    expect(useSandboxStore.getState().net.claims!.map((c) => c.text)).toEqual(['сказали только что']);
    useVariantsStore.getState().clear();
  });

  it('M2: «в модель» при вилке прежней метки — отказ с подсказкой, где поправить', () => {
    const c = say(setMark(net0(), 'S2.serviceMean', { tag: 'gap', lo: 0.4, hi: 0.6 }));
    expect(() => acceptClaim(c, 'c1')).toThrow(/вне вилки 0.4–0.6 — поправь вилку в «Происхождении чисел» или введи число с новой вилкой/);
  });

  it('M3: окно входа ставит утверждения о входе; лента ведёт «вход» к окну входа', async () => {
    const { SourceMarksEditor } = await import('../components/designer/source-marks-ui.js');
    const { ClaimsEditor, pickTarget } = await import('../components/designer/claims-ui.js');
    const fake = { net: net0(), setParamMark: () => {}, retagParamMark: () => {}, enterParamNumber: () => null };
    const wrap = SourceMarksEditor({ useStore: ((sel: (s: typeof fake) => unknown) => sel(fake)) as never }) as unknown as { props: { children: Array<{ type: unknown; props: Record<string, unknown> }> } };
    const cl = wrap.props.children.find((k) => k.type === ClaimsEditor)!;
    expect(cl.props['about']).toBe('source');
    expect(pickTarget('source')).toBe('SRC');
    expect(pickTarget('S1')).toBe('S1');
    // a lock on the call (the store is not read in SSR): the feed selects through pickTarget
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const raw = readFileSync(resolve(process.cwd(), 'apps/web/src/components/designer/claims-ui.tsx'), 'utf8');
    expect(raw.slice(raw.indexOf('export function ClaimsFeed('))).toContain('onPick={(about) => select(pickTarget(about))}');
  });
});

describe('А2 ревью: импорт и запись строже', () => {
  const ok: Claim = { id: 'c1', text: 'было', about: 'S1', path: 'S1.serviceMean', value: 2, kind: 'interview', role: 'склад', at: T1.toISOString() };

  it('время записи — только ISO с датой и временем; роль/дата не текст — названы', () => {
    const w: string[] = [];
    const got = parseClaims([ok, { ...ok, id: 'c2', at: '1' }, { ...ok, id: 'c3', at: 'Nov 11 2026' }, { ...ok, id: 'c4', at: '2026-11-11' },
      { ...ok, id: 'c5', role: 123 }, { ...ok, id: 'c6', date: 5 }, { ...ok, id: 'c7', at: '2026-11-11T10:00:00+03:00' }], w);
    expect(got!.map((c) => c.id)).toEqual(['c1', 'c7']);
    expect(w.join('\n')).toMatch(/\[4\]: роль — не текст/);
    expect(w.join('\n')).toMatch(/\[5\]: дата — не текст/);
    expect(w.filter((x) => /время записи/.test(x))).toHaveLength(3);
  });

  it('путь — только число шага/входа', () => {
    const w: string[] = [];
    const got = parseClaims([{ ...ok, path: 'S1.bogus' }, { ...ok, id: 'c2', path: 'S1.to.S2', value: 0.5 },
      { ...ok, id: 'c3', about: 'source', path: 'source.lambda' }, { ...ok, id: 'c4', about: 'source', path: 'source.serviceMean' }], w);
    expect(got!.map((c) => c.id)).toEqual(['c2', 'c3']);
    expect(w).toHaveLength(2);
  });

  it('огромный список — первые 5000 и предупреждение', () => {
    const w: string[] = [];
    const many = Array.from({ length: 5002 }, (_, i) => ({ ...ok, id: `c${i + 1}` }));
    expect(parseClaims(many, w)).toHaveLength(5000);
    expect(w[0]).toMatch(/5002 записей — загружены первые 5000/);
  });

  it('число, которое здесь не вводится (единственный выход, пул), — отказ; фраза без числа — можно', () => {
    expect(() => addClaim(net0(), { text: 'всё уходит дальше', about: 'S2', path: 'S2.to.SINK', value: 1, kind: 'interview', role: 'приёмщик' }, T1)).toThrow(/здесь не вводится/);
    const n = net0();
    const pool: SandboxNet = { ...n, stations: n.stations.map((s) => (s.id === 'S1' ? { ...s, staffedBy: 'pool' as const } : s)) };
    expect(() => addClaim(pool, { text: 'трое', about: 'S1', path: 'S1.servers', value: 3, kind: 'interview', role: 'старший' }, T1)).toThrow(/здесь не вводится/);
    expect(addClaim(pool, { text: 'трое', about: 'S1', kind: 'interview', role: 'старший' }, T1).claims).toHaveLength(1);
  });
});
