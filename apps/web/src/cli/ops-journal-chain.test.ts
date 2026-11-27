/**
 * Б-21: замок цепочки БЕЗ импорта журнала — общий журнал событий → `ops calibrate-journal --net-out` → метка
 * «замер · журнал» у числа → `ops report` показывает её в «Откуда числа». Раньше метки журнала проверялись только
 * через импорт (`ops log` / ImportPanel); путь калибровки по журналу до отчёта не был прогнан.
 * Мастерская (часы): приёмка → ремонт. Журнал — визиты ДВИЖКА истинной модели (приёмка 0,5 ч, ремонт 2 ч).
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opsMain } from './ops-run.js';
import { eventsCsv, type JEvent } from '../logic/event-journal.js';
import { visitLogRep } from '../logic/org-view.js';
import { exportSandbox, SANDBOX_SINK, type SandboxNet } from '../logic/sandbox.js';

const shop = (priem: number, remont: number): SandboxNet => ({
  source: { lambda: 0.3, cv: 1 },
  stations: [
    { id: 'priem', label: 'Приёмка', serviceMean: priem, serviceCv: 1, servers: 1, out: [{ to: 'remont', prob: 1 }] },
    { id: 'remont', label: 'Ремонт', serviceMean: remont, serviceCv: 1, servers: 2, out: [{ to: SANDBOX_SINK, prob: 1 }] },
  ],
  costs: { unitsPerWeek: 168 },
});
const T0 = Date.parse('2026-09-01T00:00:00Z') / 1000;
const label: Record<string, string> = { priem: 'Приёмка', remont: 'Ремонт' };

describe('Б-21: журнал → calibrate-journal → метка «замер · журнал» → ops report', () => {
  it('числа журнала в отчёте — «журнал», остальные — нет; правка после — метка журнала снимается', async () => {
    const rep = visitLogRep(shop(0.5, 2), { seed: 3, warmup: 20, horizon: 1520 }, 0);
    const evs: JEvent[] = (rep.eventLog ?? []).map((e) => ({ case: `z${e.id}`, step: label[e.node]!, arrival: T0 + (e.arrival - 20) * 3600, start: T0 + (e.start - 20) * 3600, end: T0 + (e.end - 20) * 3600 }));
    const d = mkdtempSync(join(tmpdir(), 'b21-'));
    writeFileSync(join(d, 'net.json'), exportSandbox(shop(1, 1)));
    writeFileSync(join(d, 'ev.csv'), eventsCsv(evs));
    expect(await opsMain(['calibrate-journal', join(d, 'ev.csv'), '--model', join(d, 'net.json'), '--out', join(d, 'cal.json'), '--net-out', join(d, 'fit.json')], () => {})).toBe(0);
    const fit = JSON.parse(readFileSync(join(d, 'fit.json'), 'utf-8')) as { net: SandboxNet };
    const remont = fit.net.stations.find((s) => s.id === 'remont')!.serviceMean;
    expect(Math.abs(remont - 2)).toBeLessThan(0.25);

    expect(await opsMain(['report', join(d, 'fit.json'), '--R', '2', '--warmup', '20', '--horizon', '400', '--out', join(d, 'r.json')], () => {})).toBe(0);
    const r = JSON.parse(readFileSync(join(d, 'r.json'), 'utf-8')) as { result: { labels: Record<string, { source: string; status: string; value: { kind: string; value?: number } | null }>; markdown: string } };
    const L = r.result.labels;
    for (const p of ['priem.serviceMean', 'remont.serviceMean', 'priem.serviceCv', 'remont.serviceCv']) expect([p, L[p]!.source]).toEqual([p, 'log']);
    expect(L['remont.serviceMean']!.value).toEqual({ kind: 'point', value: remont });
    expect(L['source.lambda']?.source).not.toBe('log'); // поток журнал здесь не ставил
    expect(r.result.markdown).toMatch(/remont\.serviceMean = [\d.]+: журнал/);

    // число поправили руками после журнала — отчёт больше не зовёт его журналом
    const edited = { ...fit, net: { ...fit.net, stations: fit.net.stations.map((s) => (s.id === 'remont' ? { ...s, serviceMean: 3 } : s)) } };
    writeFileSync(join(d, 'edit.json'), JSON.stringify(edited));
    expect(await opsMain(['report', join(d, 'edit.json'), '--R', '2', '--warmup', '20', '--horizon', '400', '--out', join(d, 'r2.json')], () => {})).toBe(0);
    const L2 = (JSON.parse(readFileSync(join(d, 'r2.json'), 'utf-8')) as typeof r).result.labels;
    expect(L2['remont.serviceMean']!.source).not.toBe('log');
    expect(L2['priem.serviceMean']!.source).toBe('log');
  }, 240_000);
});
