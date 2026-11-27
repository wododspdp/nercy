/**
 * У4 — сцены по шаблону: разбор, декартово произведение, правки, громкие ошибки.
 */
import { describe, it, expect } from 'vitest';
import { parseSceneSet, expandScenes, applyOps } from './scenes.js';
import { paramValue } from './param-marks.js';
import { SANDBOX_PRESETS, type SandboxNet } from './sandbox.js';

const tandem = (): SandboxNet => SANDBOX_PRESETS.find((p) => p.id === 'preset-tandem3')!.make();
const SET = JSON.stringify({
  kind: 'ops-scenes', version: 1,
  axes: [
    { name: 'сезон', values: { 'пик': [], 'межсезонье': [{ scale: 'source.lambda', by: 0.5 }] } },
    { name: 'вариант', values: { 'как есть': [], 'как надо': [{ set: 'S2.servers', value: 2 }, { set: 'S2.serviceMean', value: 0.8 }] } },
  ],
});

describe('У4: сцены по шаблону', () => {
  it('2 × 2 = 4 сцены, порядок — по осям; правки применены, шаблон не тронут', () => {
    const base = tandem();
    const scenes = expandScenes(base, parseSceneSet(SET));
    expect(scenes.map((s) => s.name)).toEqual(['пик · как есть', 'пик · как надо', 'межсезонье · как есть', 'межсезонье · как надо']);
    const last = scenes[3]!;
    expect(last.coords).toEqual({ 'сезон': 'межсезонье', 'вариант': 'как надо' });
    expect(paramValue(last.net, 'source.lambda')).toBeCloseTo(base.source.lambda * 0.5, 12);
    expect(paramValue(last.net, 'S2.servers')).toBe(2);
    expect(paramValue(last.net, 'S2.serviceMean')).toBe(0.8);
    expect(JSON.stringify(scenes[0]!.net)).toBe(JSON.stringify(base));
    expect(JSON.stringify(base)).toBe(JSON.stringify(tandem()));
  });

  it('опечатка в пути — громкая ошибка с местом, а не «та же» сцена', () => {
    const bad = JSON.stringify({ kind: 'ops-scenes', axes: [{ name: 'вариант', values: { 'как надо': [{ set: 'S9.servers', value: 2 }] } }] });
    expect(() => expandScenes(tandem(), parseSceneSet(bad))).toThrow(/вариант=как надо: в сети нет «S9.servers»/);
    expect(() => applyOps(tandem(), [{ set: 'S1.label', value: 1 }])).toThrow(/нет «S1.label»/);
  });

  it('разбор: не тот kind, нет осей, повтор имён, кривая правка — отказ', () => {
    expect(() => parseSceneSet('{')).toThrow(/не JSON/);
    expect(() => parseSceneSet('{"kind":"x","axes":[]}')).toThrow(/ops-scenes/);
    expect(() => parseSceneSet('{"kind":"ops-scenes","axes":[]}')).toThrow(/хотя бы одна ось/);
    expect(() => parseSceneSet(JSON.stringify({ kind: 'ops-scenes', axes: [{ name: 'a', values: { x: [] } }, { name: 'a', values: { y: [] } }] }))).toThrow(/повторяются/);
    expect(() => parseSceneSet(JSON.stringify({ kind: 'ops-scenes', axes: [{ name: 'a', values: { x: [{ scale: 'source.lambda', by: 0 }] } }] }))).toThrow(/by.*> 0/);
  });
});

describe('У4: находки ревью', () => {
  it('потолок сцен — отказ с числом, а не миллион прогонов', () => {
    const vals = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`v${i}`, []]));
    const big = JSON.stringify({ kind: 'ops-scenes', axes: [{ name: 'a', values: vals }, { name: 'b', values: vals }] });
    expect(() => expandScenes(tandem(), parseSceneSet(big))).toThrow(/900 сочетаний — больше потолка 500/);
  });

  it('совпадающие имена сцен — отказ', () => {
    const set = JSON.stringify({ kind: 'ops-scenes', axes: [
      { name: 'a', values: { 'x · y': [], 'x': [] } }, { name: 'b', values: { 'z': [], 'y · z': [] } },
    ] });
    expect(() => expandScenes(tandem(), parseSceneSet(set))).toThrow(/повторяется/);
  });
});
