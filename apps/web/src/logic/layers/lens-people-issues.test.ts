/** The "People" lens on broken layer data — a reason without numbers, like the layer summary. */
import { describe, it, expect } from 'vitest';
import { DEFAULT_LAYERS_CONFIG } from './config.js';
import { DEFAULT_ECONOMICS } from '../economics.js';
import { SANDBOX_SINK, type SandboxNet, type SandboxResource } from '../sandbox.js';
import { layerKey, type LayerInput, type LayerValues } from './types.js';
import { peopleView, peopleZone, peopleSummary } from './people.js';
import { lensView, type LensLine } from './lens.js';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { LensNodeView } from '../../components/designer/layers-ui.js';

const ids = ['S1', 'S2', 'S3', 'S4', 'S5'];
function net(resources: SandboxResource[]): SandboxNet {
  return {
    source: { lambda: 0.5, cv: 1 },
    stations: ids.map((id, i) => ({
      id, serviceMean: 1, serviceCv: 1, servers: 1,
      ...(id !== 'S5' ? { staffedBy: 'pool' as const } : {}),
      out: [{ to: ids[i + 1] ?? SANDBOX_SINK, prob: 1 }],
    })),
    resources,
  };
}
const R: SandboxResource[] = [
  { id: 'R1', skills: { S1: 1, S2: 1 } },
  { id: 'R2', skills: { S1: 1, S3: 1, S4: 1 } },
  { id: 'R3', skills: { S2: 1 } },
  { id: 'BOT', skills: { S4: 1, S3: 1 } },
];
function put(v: LayerValues, target: string, f: Record<string, unknown>): LayerValues {
  const k = layerKey('sys', 'people', target);
  return { ...v, [k]: { ...(v[k] ?? {}), ...f } } as LayerValues;
}
const base = (): LayerValues => put(put(put({}, 'BOT', { service: true }), 'S3', { family: 'документы' }), 'S4', { family: 'документы' });
const m = (id: string) => ({ id, rho: NaN, wq: 0.5, lq: 0.1 }) as unknown as NonNullable<LayerInput['stations']>[number];
const at = (over: Partial<LayerInput> = {}): LayerInput => ({
  systemId: 'sys', net: net(R), stations: ids.map(m), bottleneckId: null, window: null,
  economics: DEFAULT_ECONOMICS, values: base(), config: DEFAULT_LAYERS_CONFIG,
  resources: [{ id: 'R1', utilization: 0.7 }, { id: 'R2', utilization: 0.3 }, { id: 'R3', utilization: 0.1 }],
  ...over,
} as LayerInput);
const penalty = (t: number[]): LayerInput => at({ config: { ...DEFAULT_LAYERS_CONFIG, people: { ...DEFAULT_LAYERS_CONFIG.people, switchPenalty: t } } });

/** the lens lines contain no percentage number and no "utilization" */
const noNumbers = (lines: LensLine[]): void => {
  for (const l of lines) {
    expect(l.value).not.toMatch(/загрузка|с переключениями|\d+%|∞/);
    expect(l.label).not.toMatch(/^R\d$/);
  }
};

describe('ревью 9e39c4f LOW-4: линза «Люди» при битых данных слоя', () => {
  const cases: Array<[string, LayerInput, RegExp]> = [
    ['семья — не текст', at({ values: put(base(), 'S1', { family: 7 }) }), /семья процесса/],
    ['флаг «служебный» — не да/нет', at({ values: put(base(), 'R3', { service: 'да' }) }), /служебный — только да\/нет/],
    ['штраф отрицательный', penalty([0, -0.3]), /таблица штрафа/],
    ['штраф > 1', penalty([0, 1.5]), /таблица штрафа/],
    ['штраф NaN', penalty([0, Number.NaN]), /таблица штрафа/],
  ];
  for (const [name, inp, why] of cases) {
    it(`${name}: одна строка «⛔ данные слоя: <причина>», нейтральная, без чисел; сводка слоя — та же причина`, () => {
      const v = peopleView(inp);
      expect(v.issues.length).toBeGreaterThan(0);
      expect(peopleZone(inp, 'S2')).toBe('none');
      for (const id of ['S1', 'S2', 'S5']) {
        const lv = lensView(inp, id, 'people');
        expect(lv.accent).toBe('none');
        expect(v.issues.length).toBe(1);
        expect(lv.lines).toEqual([{ label: '⛔ данные слоя', value: expect.any(String), title: v.issues[0] }]);
        expect(lv.lines[0]!.value).toMatch(why);
        expect(v.issues[0]!.startsWith(lv.lines[0]!.value.replace(/…$/, ''))).toBe(true);
        noNumbers(lv.lines);
      }
      // consistency with the layer summary: the same reason
      expect(peopleSummary(inp)[0]!.label).toBe('⛔ Данные слоя «Люди»');
      expect(peopleSummary(inp)[0]!.value).toContain(v.issues[0]!);
    });
  }

  it('исправные данные — как раньше: «с переключениями» / «загрузка», свои исполнители, без ⛔', () => {
    const ok = at();
    expect(peopleView(ok).issues).toEqual([]);
    const s2 = lensView(ok, 'S2', 'people').lines;
    expect(s2.find((l) => l.label === 'R1')!.value).toBe('с переключениями 88%');
    expect(s2.find((l) => l.label === 'R3')!.value).toBe('загрузка 10%');
    expect(lensView(ok, 'S5', 'people').lines).toEqual([{ label: 'исполнители', value: 'свои: 1', zone: expect.any(String) }]);
    expect([...s2, ...lensView(ok, 'S5', 'people').lines].some((l) => l.label.startsWith('⛔'))).toBe(false);
  });

  it('сводная карточка при битых данных — без «с переключениями» (switchLine не сломан)', () => {
    const bad = at({ values: put(base(), 'S1', { family: 7 }) });
    expect(lensView(bad, 'S1', 'summary').lines.some((l) => l.label.startsWith('с переключениями'))).toBe(false);
    expect(lensView(at(), 'S1', 'summary').lines.find((l) => l.label.startsWith('с переключениями'))).toEqual({ label: 'с переключениями R1', value: '88%', zone: 'red' });
  });
});

describe('аудит: строка «⛔ данные слоя» — короткая на карточке, полная в подсказке', () => {
  it('MED-1: длинная причина (таблица штрафа на сотни символов) обрезана до ~60 + «…», полная — в title', () => {
    const inp = penalty([...Array.from({ length: 40 }, () => 0.123456789), -1]);
    const why = peopleView(inp).issues[0]!;
    expect(why.length).toBeGreaterThan(300);
    const [line] = lensView(inp, 'S2', 'people').lines;
    expect(line!.label).toBe('⛔ данные слоя');
    expect(line!.value.endsWith('…')).toBe(true);
    expect(line!.value.length).toBeLessThanOrEqual(61);
    expect(line!.value.length).toBeGreaterThanOrEqual(50);
    expect(why.startsWith(line!.value.slice(0, -1))).toBe(true);
    expect(line!.title).toBe(why);
  });

  it('короткая причина (≤ 60) — целиком, без «…»', () => {
    const inp = at({ values: put(base(), 'S1', { family: 7 }) });
    const [line] = lensView(inp, 'S1', 'people').lines;
    expect(line!.value).toBe('«S1»: семья процесса — текст, а записано 7');
  });

  it('LOW-3: несколько причин — первая и счётчик «(+N)»; в подсказке все', () => {
    const inp = at({ values: put(put(base(), 'S1', { family: 7 }), 'R3', { service: 'да' }) });
    const v = peopleView(inp);
    expect(v.issues.length).toBe(2);
    const [line] = lensView(inp, 'S2', 'people').lines;
    expect(line!.value).toBe(`${v.issues[0]} (+1)`);
    expect(line!.title).toBe(v.issues.join('; '));
  });

  it('MED-5: сводная карточка при битых данных — «загрузка: общий пул», без имени человека', () => {
    const bad = at({ values: put(base(), 'S1', { family: 7 }) });
    const load = lensView(bad, 'S2', 'summary').lines.filter((l) => l.label.startsWith('загрузка'));
    expect(load).toEqual([{ label: 'загрузка', value: 'общий пул' }]);
    // valid data — the person is in place
    expect(lensView(at(), 'S2', 'summary').lines.find((l) => l.label.startsWith('загрузка'))).toEqual({ label: 'загрузка R1', value: '70%' });
  });

  it('отрисовка: подсказка строки уходит в title у значения', () => {
    const view = { accent: 'none' as const, dots: [], lines: [{ label: '⛔ данные слоя', value: 'коротко…', title: 'полная причина' }] };
    for (const selected of [false, true]) {
      const html = renderToStaticMarkup(createElement(LensNodeView, { id: 'B', params: 'τ=1', view, selected }));
      expect(html).toMatch(/<dd title="полная причина">коротко…<\/dd>/);
    }
    const secs = { accent: 'none' as const, dots: [], lines: [], sections: [{ layer: 'people' as const, name: 'Люди', zone: 'none' as const, lines: [{ label: '⛔ данные слоя', value: 'коротко…', title: 'полная причина' }] }] };
    expect(renderToStaticMarkup(createElement(LensNodeView, { id: 'B', params: 'τ=1', view: secs, selected: true }))).toMatch(/<dd title="полная причина">коротко…<\/dd>/);
    // CSS: the value is cut with an ellipsis, the label does not shrink to zero
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'styles.css'), 'utf-8');
    const dd = css.match(/\.lensnode__line dd \{[^}]*\}/)![0];
    for (const p of ['min-width: 0', 'overflow: hidden', 'text-overflow: ellipsis', 'white-space: nowrap']) expect(dd).toContain(p);
    expect(css).toMatch(/\.lensnode__line dt \{ flex: 0 0 auto;/);
    // without title — as before, there is no attribute
    expect(renderToStaticMarkup(createElement(LensNodeView, { id: 'B', params: 'τ=1', view: { accent: 'none', dots: [], lines: [{ label: 'a', value: 'b' }] }, selected: false }))).toMatch(/<dd>b<\/dd>/);
  });
});
