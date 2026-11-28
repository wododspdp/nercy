/**
 * Variants "as is / as it could be": editing a variant does not touch "as is",
 * switching returns exactly that network, differences are marked, the comparison gets all variants.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSandboxStore } from './sandbox-store.js';
import { useVariantsStore } from './variants-store.js';
import { diffVariant } from './logic/variants.js';
import { VariantBarView } from './components/designer/variants-ui.js';
import { ScenarioCompare } from './components/ScenarioCompare.js';
import { SANDBOX_PRESETS, SANDBOX_SINK, exportSandbox, type SandboxNet } from './logic/sandbox.js';

const tandem = (): SandboxNet => SANDBOX_PRESETS.find((p) => p.id === 'preset-tandem3')!.make();
const S = () => useSandboxStore.getState();
const V = () => useVariantsStore.getState();

describe('И7: отличия варианта от «как есть»', () => {
  it('изменённая станция, новая, удалённая; подпись и ключи рёбер — не отличие', () => {
    const base = tandem();
    const cur = structuredClone(base);
    cur.stations[0]!.servers = 2;
    cur.stations[1]!.label = 'просто подпись';
    cur.stations[2]!.out = cur.stations[2]!.out.map((e) => ({ ...e, key: 'e99' }));
    cur.stations.push({ id: 'S9', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: SANDBOX_SINK, prob: 1 }] });
    const d = diffVariant(base, cur);
    expect(d.nodes).toEqual({ S1: 'changed', S9: 'new' });
    expect(d.removed).toEqual([]);
    expect(diffVariant(cur, base).removed).toEqual(['S9']);
    expect(d.source).toBe(false);
    expect(diffVariant(base, { ...base, source: { ...base.source, lambda: 9 } }).source).toBe(true);
  });
});

describe('И7: хранилище вариантов', () => {
  beforeEach(() => {
    V().clear();
    S().reset();
    S().applyPreset('preset-tandem3');
  });

  it('«＋ вариант»: появляются «Как есть» и «Вариант 1», активен новый; холст — та же сеть', () => {
    const before = JSON.stringify(S().net);
    V().add();
    expect(V().variants.map((v) => v.name)).toEqual(['Как есть', 'Вариант 1']);
    expect(V().active).toBe('v1');
    expect(JSON.stringify(S().net)).toBe(before);
  });

  it('правка варианта не трогает «Как есть»; переключение туда-обратно возвращает обе сети', () => {
    V().add();
    S().updateStation('S2', { servers: 3 });
    const edited = JSON.stringify(S().net);
    V().switchTo('v0');
    expect(S().net.stations.find((s) => s.id === 'S2')!.servers).toBe(1);
    expect(S().undoStack).toEqual([]); // switching is not written to undo
    V().switchTo('v1');
    expect(JSON.stringify(S().net)).toBe(edited);
    expect(diffVariant(V().variants[0]!.net, S().net).nodes).toEqual({ S2: 'changed' });
  });

  it('удаление варианта: «Как есть» не удаляется; удалили последний — варианты свёрнуты, на холсте база', () => {
    V().add();
    S().updateStation('S1', { servers: 4 });
    V().remove('v0');
    expect(V().variants).toHaveLength(2);
    V().remove('v1');
    expect(V().variants).toEqual([]);
    expect(S().net.stations.find((s) => s.id === 'S1')!.servers).toBe(1);
  });

  it('ревью И7 (MED): чужая сеть (пресет, сброс, импорт) не попадает в варианты — они сбрасываются', () => {
    V().add();
    S().updateStation('S2', { servers: 3 });
    S().applyPreset('preset-split-5050');
    expect(V().variants).toEqual([]);
    V().add();
    S().reset();
    expect(V().variants).toEqual([]);
    V().add();
    S().importJson(exportSandbox(tandem()));
    expect(V().variants).toEqual([]);
    // the reviewer's scenario: after a foreign network "as is" is a new base, not an overwritten old one
    V().add();
    expect(V().variants[0]!.net.stations.map((s) => s.id)).toEqual(S().net.stations.map((s) => s.id));
  });

  it('удаление активного при трёх вариантах — показана база, остаются два', () => {
    V().add(); V().add();
    expect(V().variants.map((v) => v.id)).toEqual(['v0', 'v1', 'v2']);
    V().remove('v2');
    expect(V().variants.map((v) => v.id)).toEqual(['v0', 'v1']);
    expect(V().active).toBe('v0');
  });

  it('отказ показа базы (замок диагноза) — активный вариант не удаляется', () => {
    V().add();
    const real = S().loadVariantNet;
    useSandboxStore.setState({ loadVariantNet: () => false });
    try {
      V().remove('v1');
      expect(V().variants.map((v) => v.id)).toEqual(['v0', 'v1']);
      expect(V().active).toBe('v1');
    } finally { useSandboxStore.setState({ loadVariantNet: real }); }
  });

  it('сравнение получает все варианты; первый — «Как есть» (база)', () => {
    V().add();
    S().updateStation('S2', { servers: 2 });
    V().syncActive();
    const preset = V().variants.map((v) => ({ id: v.id, label: v.name, net: v.net }));
    const html = renderToStaticMarkup(createElement(ScenarioCompare, { preset }));
    expect(html).toContain('Как есть');
    expect(html).toContain('Вариант 1');
    expect(preset[1]!.net.stations.find((s) => s.id === 'S2')!.servers).toBe(2);
  });
});

describe('И7: полоса вариантов', () => {
  it('без вариантов — «Как есть» и «＋ вариант», сравнения нет; с двумя — активный отмечен, «⇔ Сравнить», у базы нет «×»', () => {
    const none = renderToStaticMarkup(createElement(VariantBarView, { variants: [], active: null, onAdd: () => {}, onSwitch: () => {}, onRemove: () => {}, onCompare: () => {} }));
    expect(none).toContain('＋ вариант');
    expect(none).not.toContain('data-variant-compare');
    const two = renderToStaticMarkup(createElement(VariantBarView, { variants: [{ id: 'v0', name: 'Как есть' }, { id: 'v1', name: 'Вариант 1' }], active: 'v1', onAdd: () => {}, onSwitch: () => {}, onRemove: () => {}, onCompare: () => {} }));
    expect(two).toMatch(/aria-pressed="true" data-variant="v1"/);
    expect(two).toContain('data-variant-compare');
    expect(two).not.toContain('удалить «Как есть»');
    expect(two).toContain('удалить «Вариант 1»');
  });
});

describe('У2: метка в хранилище не сбрасывает прогон', () => {
  it('setParamMark — прогон жив; битая метка — сообщение, сеть та же', async () => {
    S().reset(); S().applyPreset('preset-tandem3'); S().setReplications(2);
    await S().run();
    expect(S().result).not.toBeNull();
    S().setParamMark('S1.serviceMean', { tag: 'assumed', lo: 0.5, hi: 2 });
    expect(S().result).not.toBeNull();
    expect(S().net.params).toEqual({ 'S1.serviceMean': { tag: 'assumed', lo: 0.5, hi: 2 } });
    S().setParamMark('S1.serviceMean', { tag: 'assumed', lo: 3, hi: 1 });
    expect(S().message).toMatch(/⛔/);
    expect(S().net.params!['S1.serviceMean']!.lo).toBe(0.5);
  });
});

describe('У3: причины ожидания в прогоне хранилища', () => {
  it('у станций есть доли причин (Σ = 1) и доля прибывших вне смены', async () => {
    S().reset(); S().applyPreset('preset-tandem3'); S().setReplications(2);
    await S().run();
    for (const st of S().result!.perStation) {
      const c = st.waitCause!;
      expect(c.offShift + c.busy + c.blocked + c.other).toBeCloseTo(1, 9);
      expect(st.arrivedOffShift).toBe(0); // without a schedule nobody arrives "off shift"
    }
  });
});

describe('У2: откат не теряет метки', () => {
  it('правка → метка → ↶: физика откатилась, метка осталась', () => {
    S().reset(); S().applyPreset('preset-tandem3');
    S().updateStation('S2', { servers: 3 });
    S().setParamMark('S1.serviceMean', { tag: 'assumed', lo: 0.5, hi: 2 });
    S().undo();
    expect(S().net.stations.find((s) => s.id === 'S2')!.servers).toBe(1);
    expect(S().net.params).toEqual({ 'S1.serviceMean': { tag: 'assumed', lo: 0.5, hi: 2 } });
  });
});
