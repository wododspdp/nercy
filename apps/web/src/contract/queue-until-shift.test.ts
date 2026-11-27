/**
 * Owner decision: at the warehouse (PICK) and at the bank (MANUAL) a night queue until morning is normal.
 * It is an accepted model assumption (`stations[].queueUntilShift`):
 *  • L004 at such a step does NOT vanish — the same findings on the same paths, but with the "accepted assumption" note and the reason;
 *  • without the note L004 is the earlier one (a control: the note comes from the field, not from the template);
 *  • the assumptions list names it — "conditional";
 *  • not physics: the scenario hash is the same as without the field (engine numbers — the template locks `template-lock.*`);
 *  • a round trip through a file keeps the field; garbage instead of text is a loud refusal.
 */
import { describe, it, expect } from 'vitest';
import { lintPackage, L004_ACCEPTED_MARK } from './lint.js';
import { migrate } from './migrate.js';
import { SANDBOX_EXPORT_KIND, SANDBOX_EXPORT_VERSION, exportSandbox, importSandbox, hashableNet, type SandboxNet } from '../logic/sandbox.js';
import { BUSINESS_TEMPLATES } from '../logic/business-templates.js';
import { assumptionsOf } from '../logic/assumptions.js';

const OPTS = { packageId: 'q', createdAt: '2026-11-24T00:00:00Z' };
const pkgOf = (net: SandboxNet) => migrate({ kind: SANDBOX_EXPORT_KIND, version: SANDBOX_EXPORT_VERSION, net, positions: {} }, OPTS);
const tpl = (id: string): SandboxNet => BUSINESS_TEMPLATES.find((t) => t.id === id)!.make();
const strip = (net: SandboxNet): SandboxNet => ({ ...net, stations: net.stations.map(({ queueUntilShift: _q, ...s }) => s) });
const l004 = (net: SandboxNet) => lintPackage(pkgOf(net)).issues.filter((i) => i.code === 'L004_NO_STAFF_AT_ARRIVAL');

describe('Б-354: «очередь до утра — норма» на складе и в банке — принятое допущение', () => {
  for (const [id, step] of [['biz-warehouse', 'PICK'], ['biz-bank', 'MANUAL']] as const) {
    it(`${id}: у ${step} пометка в заготовке; L004 на месте, но «принятое допущение» с причиной`, () => {
      const net = tpl(id);
      const st = net.stations.find((s) => s.id === step)!;
      expect(st.queueUntilShift ?? '').toMatch(/\p{L}/u);
      const marked = l004(net).filter((i) => i.text.startsWith(`«${step}»`));
      const plain = l004(strip(net)).filter((i) => i.text.startsWith(`«${step}»`));
      // it did not vanish silently: the same findings on the same paths
      expect(marked.length).toBeGreaterThan(0);
      expect(marked.map((i) => [i.level, i.path])).toEqual(plain.map((i) => [i.level, i.path]));
      for (const [k, i] of marked.entries()) {
        expect(i.text).toBe(`${plain[k]!.text} — ${L004_ACCEPTED_MARK} («${st.queueUntilShift}»)`);
        expect(i.hint).toContain('queueUntilShift');
      }
      // a control: without the field — the earlier L004, without the word "assumption"
      for (const i of plain) { expect(i.text).not.toContain('допущение'); expect(i.hint).not.toContain('queueUntilShift'); }
      // the other steps of the template did not get the note
      for (const i of l004(net).filter((x) => !x.text.startsWith(`«${step}»`))) expect(i.text).not.toContain(L004_ACCEPTED_MARK);
    });

    it(`${id}: список допущений называет ${step} («условно»), без поля — нет`, () => {
      const net = tpl(id);
      const label = net.stations.find((s) => s.id === step)!.label!;
      const hit = assumptionsOf(net).filter((a) => a.about === step && a.text.includes('очередь копится до смены'));
      expect(hit).toEqual([{ kind: 'assumed', about: step, text: `${label} — в часы без людей очередь копится до смены, это норма: ${net.stations.find((s) => s.id === step)!.queueUntilShift}` }]);
      expect(assumptionsOf(strip(net)).some((a) => a.text.includes('очередь копится до смены'))).toBe(false);
    });

    it(`${id}: не физика — хэш сценария тот же, что без поля`, () => {
      const net = tpl(id);
      expect(JSON.stringify(hashableNet(net))).toBe(JSON.stringify(hashableNet(strip(net))));
    });
  }

  it('шаг со своими сменами (не пул): ступени и хвост расписания тоже с пометкой', () => {
    const net: SandboxNet = {
      source: { lambda: 0.5, cv: 1 },
      stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 2, queueUntilShift: 'ночью закрыто',
        staffing: { steps: [{ until: 8, servers: 0 }, { until: 18, servers: 2 }], period: 24 }, out: [{ to: 'SINK', prob: 1 }] }],
    };
    const marked = l004(net);
    expect(marked.map((i) => i.path)).toEqual(['/model/stations/0/staffing/steps/0', '/model/stations/0/staffing']);
    for (const i of marked) expect(i.text).toMatch(new RegExp(`${L004_ACCEPTED_MARK} \\(«ночью закрыто»\\)$`));
    for (const i of l004(strip(net))) expect(i.text).not.toContain(L004_ACCEPTED_MARK);
  });

  it('круг через файл сохраняет пометку; не строка или пусто — громкий отказ', () => {
    const net = tpl('biz-warehouse');
    const back = importSandbox(exportSandbox(net)).net;
    expect(back.stations.find((s) => s.id === 'PICK')!.queueUntilShift).toBe(net.stations.find((s) => s.id === 'PICK')!.queueUntilShift);
    for (const bad of [5, '  ', 'x'.repeat(301)]) {
      const raw = JSON.parse(exportSandbox(net)) as { net: { stations: Array<Record<string, unknown>> } };
      raw.net.stations[0]!['queueUntilShift'] = bad;
      expect(() => importSandbox(JSON.stringify(raw))).toThrow(/queueUntilShift/);
    }
  });

  it('пакет с пометкой проходит схему (нет L000), ошибок нет', () => {
    for (const id of ['biz-warehouse', 'biz-bank']) {
      const r = lintPackage(pkgOf(tpl(id)));
      expect(r.issues.filter((i) => i.level === 'error')).toEqual([]);
    }
  });
});
