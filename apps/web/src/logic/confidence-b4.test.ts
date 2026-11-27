/**
 * The confidence of a number is visible on the node, in the step window and in the decision card.
 * The rule: "decided" is set by a person; "confirmed" — by a log or by two sources of DIFFERENT kinds from DIFFERENT roles
 * (one person under two kinds is still a draft); everything else is a draft.
 */
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { confidenceOf } from './vars/values.js';
import { setMark, confidenceCounts, confidenceNote, marksNote, withDecided, type ParamMark } from './param-marks.js';
import { originOf } from './origin.js';
import { nodeParamsText, confidenceText } from './plain-words.js';
import { defaultSandboxNet, type SandboxNet } from './sandbox.js';
import { MarkSources, ParamMarksEditorView, originsFor } from '../components/designer/layers-ui.js';

const I = (role?: string) => ({ kind: 'interview' as const, ...(role !== undefined ? { role } : { note: 'разговор' }) });
const D = (role?: string) => ({ kind: 'document' as const, ...(role !== undefined ? { role } : { note: 'регламент' }) });

describe('Б4: правило уверенности — один человек не подтверждает сам себя', () => {
  it('два вида от одной роли — черновик (регистр и пробелы роли не важны)', () => {
    expect(confidenceOf([I('диспетчер'), D('диспетчер')])).toBe('draft');
    expect(confidenceOf([I(' Диспетчер '), D('диспетчер')])).toBe('draft');
  });
  it('два вида от разных ролей — подтверждено', () => {
    expect(confidenceOf([I('диспетчер'), D('бухгалтер')])).toBe('confirmed');
  });
  it('роль у одного из двух не названа — разные носители, подтверждено', () => {
    expect(confidenceOf([I('диспетчер'), D()])).toBe('confirmed');
    expect(confidenceOf([I(), D()])).toBe('confirmed');
  });
  it('третий источник другой роли спасает пару одной роли', () => {
    expect(confidenceOf([I('склад'), D('склад'), D('бухгалтер')])).toBe('confirmed');
  });
  it('один вид от разных ролей — черновик; журнал — подтверждено; решено — перекрывает', () => {
    expect(confidenceOf([I('склад'), I('бухгалтер')])).toBe('draft');
    expect(confidenceOf([{ kind: 'log' }])).toBe('confirmed');
    expect(confidenceOf([I('склад')], true)).toBe('decided');
  });
});

function net3(): SandboxNet {
  let net: SandboxNet = {
    source: { lambda: 0.8, cv: 1 },
    stations: [
      { id: 'S1', label: 'Выдача', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'S2', prob: 1 }] },
      { id: 'S2', label: 'Приёмка', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] },
    ],
  };
  const [a, b] = net.stations;
  net = setMark(net, `${a!.id}.serviceMean`, { tag: 'interview', sources: [I('склад'), D('бухгалтер')] });
  net = setMark(net, `${a!.id}.serviceCv`, { tag: 'assumed', decided: true });
  net = setMark(net, `${a!.id}.servers`, { tag: 'interview', sources: [I('склад'), D('склад')] });
  net = setMark(net, `${b!.id}.serviceMean`, { tag: 'gap' });
  return net;
}

const nm = (s: SandboxNet['stations'][number] | undefined): string => s!.label?.trim() || s!.id;

describe('Б4: уверенность на узле', () => {
  it('счётчики узла по originOf: подтверждено / решено / черновик; чужой узел не смешан', () => {
    const net = net3();
    const [a, b] = net.stations;
    expect(confidenceCounts(net, a!.id)).toEqual({ confirmed: 1, decided: 1, draft: 1 });
    expect(confidenceCounts(net, b!.id)).toEqual({ confirmed: 0, decided: 0, draft: 1 });
    const want: Record<string, string> = { serviceMean: 'confirmed', serviceCv: 'decided', servers: 'draft' };
    for (const f of Object.keys(want)) expect(originOf(net, `${a!.id}.${f}`).confidence, f).toBe(want[f]);
  });
  it('правка числа после замера снимает «решено» — на узле уже черновик', () => {
    const net = net3();
    const a = net.stations[0]!;
    const pinned = setMark(net, `${a.id}.serviceCv`, { tag: 'measured', decided: true, at: a.serviceCv, sources: [{ kind: 'log', note: 'журнал' }] });
    const edited: SandboxNet = { ...pinned, stations: pinned.stations.map((s) => (s.id === a.id ? { ...s, serviceCv: s.serviceCv + 0.5 } : s)) };
    expect(confidenceCounts(pinned, a.id).decided).toBe(1);
    expect(confidenceCounts(edited, a.id)).toEqual({ confirmed: 1, decided: 0, draft: 2 });
  });
  it('строка узла: словами по умолчанию, значками в «Эксперте», пусто без меток', () => {
    const st = { serviceMean: 2, serviceCv: 1, servers: 1 };
    const conf = { confirmed: 1, decided: 2, draft: 3 };
    expect(nodeParamsText(st, undefined, 0, 0, conf)).toMatch(/ · уверенность: подтверждено 1, решено 2, черновик 3$/);
    expect(confidenceText(conf, true)).toBe(' · ✓1 ◆2 ◐3');
    expect(confidenceText({ confirmed: 0, decided: 0, draft: 2 }, false)).toBe(' · уверенность: черновик 2');
    expect(confidenceText({ confirmed: 0, decided: 0, draft: 0 }, false)).toBe('');
    expect(nodeParamsText(st, undefined, 0, 0)).not.toMatch(/уверенность/);
  });
});

describe('Б4: уверенность в карточке решения', () => {
  it('называет каждое помеченное число по уверенности; черновик первым; без меток — null', () => {
    const net = net3();
    const [a, b] = net.stations;
    const note = confidenceNote(net)!;
    expect(note).toContain(`черновик — ${nm(a)} (люди); ${nm(b)} (время)`);
    expect(note).toContain(`подтверждено — ${nm(a)} (время)`);
    expect(note).toContain(`решено — ${nm(a)} (разброс)`);
    expect(note.indexOf('черновик')).toBeLessThan(note.indexOf('подтверждено'));
    expect(confidenceNote(defaultSandboxNet())).toBeNull();
  });
  it('marksNote после рефакторинга — та же строка', () => {
    const net = net3();
    const [a, b] = net.stations;
    expect(marksNote(net)).toBe(`Не на замере: не задано (стоит заглушка) — ${nm(b)} (время) · условно — ${nm(a)} (разброс) · из интервью — ${nm(a)} (время, люди). Вывод держится на этих числах — проверь их; задай вилку «мин–макс», и «Что сильнее всего влияет» покажет, насколько вывод от них зависит.`);
  });
});

describe('Б4: «решено» в окне шага', () => {
  it('withDecided ставит и снимает только decided; через стор-путь setMark — уверенность «решено»', () => {
    const m: ParamMark = { tag: 'interview', lo: 1, hi: 3, sources: [I('склад')] };
    expect(withDecided(m, true)).toEqual({ ...m, decided: true });
    expect(withDecided({ ...m, decided: true }, false)).toEqual(m);
    expect('decided' in withDecided({ ...m, decided: true }, false)).toBe(false);
    const net = net3();
    const p = `${net.stations[0]!.id}.servers`;
    expect(originOf(net, p).confidence).toBe('draft');
    const on = setMark(net, p, withDecided(net.params![p]!, true));
    expect(originOf(on, p).confidence).toBe('decided');
    expect(originOf(setMark(on, p, withDecided(on.params![p]!, false)), p).confidence).toBe('draft');
  });
  it('уверенность и галочка видны; отмечена только при decided', () => {
    const mark: ParamMark = { tag: 'interview', lo: 1, sources: [I('склад')] };
    const html = renderToStaticMarkup(createElement(MarkSources, { path: 'S1.serviceMean', label: 'время', mark, onMark: () => {}, confidence: 'draft' }));
    expect(html).toContain('data-confidence="draft"');
    expect(html).toContain('уверенность: <b>черновик</b>');
    expect(html).toMatch(/aria-label="решено: время"/);
    expect(html).not.toMatch(/checked/);
    const on = renderToStaticMarkup(createElement(MarkSources, { path: 'S1.serviceMean', label: 'время', mark: { ...mark, decided: true }, onMark: () => {}, confidence: 'decided' }));
    expect(on).toMatch(/checked/);
    expect(on).toContain('уверенность: <b>решено</b>');
  });
  it('у поправленного после замера — галочка выключена и не отмечена', () => {
    const html = renderToStaticMarkup(createElement(MarkSources, { path: 'S1.serviceMean', label: 'время', mark: { tag: 'measured', decided: true }, onMark: () => {}, confidence: 'draft', stale: true }));
    expect(html).toMatch(/disabled/);
    expect(html).not.toMatch(/checked/);
  });
  it('окно шага передаёт уверенность из originOf', () => {
    const net = net3();
    const a = net.stations[0]!;
    const marks = Object.fromEntries(Object.entries(net.params ?? {}).filter(([p]) => p.startsWith(`${a.id}.`)));
    const html = renderToStaticMarkup(createElement(ParamMarksEditorView, { nodeId: a.id, values: { serviceMean: a.serviceMean, serviceCv: a.serviceCv, servers: a.servers }, marks, origins: originsFor(net, Object.keys(marks)), onMark: () => {}, onRetag: () => {} }));
    expect(html).toContain('data-confidence="confirmed"');
    expect(html).toContain('data-confidence="decided"');
    expect(html).toContain('data-confidence="draft"');
  });
});

describe('Б4: ревью — «решено» не переживает правку и не рождается из «не задано»', () => {
  const edit = (net: SandboxNet, id: string, cv: number): SandboxNet => ({ ...net, stations: net.stations.map((s) => (s.id === id ? { ...s, serviceCv: cv } : s)) });
  it('HIGH-1: «условно»/«из интервью» без источников + «решено» → правка числа снимает «решено»', () => {
    for (const tag of ['assumed', 'interview'] as const) {
      const net = net3();
      const a = net.stations[0]!;
      const p = `${a.id}.serviceCv`;
      const on = setMark(net, p, { tag, decided: true });
      expect(on.params![p]!.at, tag).toBe(a.serviceCv);
      expect(originOf(on, p).confidence, tag).toBe('decided');
      const moved = edit(on, a.id, 500);
      expect(originOf(moved, p).confidence, tag).toBe('draft');
      expect(originOf(moved, p).staleNote, tag).toBeDefined();
      expect(confidenceCounts(moved, a.id).decided, tag).toBe(0);
    }
  });
  it('MED-2: «не задано» с «решено» из файла и через setMark — без «решено»; смена метки его не воскрешает', async () => {
    const { parseParams, retagMark } = await import('./param-marks.js');
    const params = parseParams({ 'S1.serviceMean': { tag: 'gap', decided: true } }, []);
    expect(params!['S1.serviceMean']).toEqual({ tag: 'gap' });
    const net = net3();
    const p = `${net.stations[0]!.id}.servers`;
    const decided = setMark(net, p, withDecided(net.params![p]!, true));
    const gap = retagMark(decided, p, 'gap');
    expect(gap.params![p]!.decided).toBeUndefined();
    expect(originOf(retagMark(gap, p, 'assumed'), p).confidence).toBe('draft');
  });
  it('LOW-3: ё/е и пробелы внутри роли — та же роль', () => {
    expect(confidenceOf([I('приёмщик'), D('приемщик')])).toBe('draft');
    expect(confidenceOf([I('старший  диспетчер'), D('Старший диспетчер')])).toBe('draft');
  });
});
