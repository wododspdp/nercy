/** The run summary in business words. The numbers come from the run; this is presentation only. */
import { describe, it, expect } from 'vitest';
import { systemHeadline, timeUnit } from './system-headline.js';

const net = { stations: [{ id: 'S1', label: 'Приём' }, { id: 'S2', label: 'Проверка' }, { id: 'S3' }] };
const base = {
  perStation: [{ id: 'S1', rho: 0.39, wq: 0.226 }, { id: 'S2', rho: 0.87, wq: 7.45 }, { id: 'S3', rho: 0.55, wq: 0.75 }],
  leadDist: { p50: 12.34, p95: 28.8 }, throughput: 0.797, dropped: 0, abandonedShare: 0, dlqShare: 0, scarce: null,
};

describe('systemHeadline', () => {
  it('затор, где дольше всего ждут, время прохода и выход — словами и с именами шагов', () => {
    const h = systemHeadline(base, { ...net, costs: { unitsPerWeek: 168 } }, 'S2');
    const by = Object.fromEntries(h.lines.map((l) => [l.key, l]));
    expect(by['bottleneck']).toMatchObject({ value: '«Проверка»', note: 'загрузка 87%', zone: 'red' });
    expect(by['longest-wait']!.value).toBe('«Проверка» — 7,5 ч');
    expect(by['lead']).toMatchObject({ value: 'обычно 12,3 ч', note: '95 из 100 дошедших — не дольше 28,8 ч' });
    expect(by['output']!.value).toBe('0,8 заявки в ч');
    expect(h.lines.some((l) => l.key === 'losses')).toBe(false);
    expect(h.unitKnown).toBe(true);
  });

  it('единица не задана — «ед. времени», часы не выдумываются', () => {
    const h = systemHeadline(base, net, 'S2');
    expect(h.unitKnown).toBe(false);
    expect(h.lines.find((l) => l.key === 'lead')!.value).toBe('обычно 12,3 ед. времени');
  });

  it('шаг без имени — id; затора нет — так и сказано; очередей нет — так и сказано', () => {
    const calm = { ...base, perStation: [{ id: 'S3', rho: 0.2, wq: 0 }] };
    const h = systemHeadline(calm, net, null);
    expect(h.lines[0]).toMatchObject({ key: 'bottleneck', value: 'не выделяется', zone: 'ok' });
    expect(h.lines[1]).toMatchObject({ key: 'longest-wait', value: 'очередей нет' });
    expect(systemHeadline(base, net, 'S3').lines[0]!.value).toBe('S3');
  });

  it('потери — три канала (ушедшие, мёртвая очередь, не принятые на вход); dropped — среднее на повтор', () => {
    const h = systemHeadline({ ...base, abandonedShare: 0.196, dlqShare: 0.3, dropped: 3 }, net, 'S2');
    expect(h.lines.find((l) => l.key === 'losses')).toMatchObject({ value: 'уходят, не дождавшись: 19,6% · гибнут после повторов: 30% · не приняты на вход: 3 в среднем за повтор прогона', zone: 'red' });
    // only a dead-letter queue — the "losses" line is still there
    expect(systemHeadline({ ...base, dlqShare: 0.3 }, net, 'S2').lines.some((l) => l.key === 'losses')).toBe(true);
  });

  it('ревью (В1): p95 — объединённой выборки (по ней вердикт SLO), не среднее p95 по повторам', () => {
    const h = systemHeadline({ ...base, leadDist: { p50: 10, p95: 40 }, leadP95: 25 } as never, net, 'S2');
    expect(h.lines.find((l) => l.key === 'lead')!.note).toBe('95 из 100 дошедших — не дольше 40 ед. времени');
  });

  it('ревью (В1): «мерить не на чем» — первой красной строкой', () => {
    const h = systemHeadline({ ...base, scarce: { observed: 101, perReplication: 2.02, threshold: 20 } }, net, 'S2');
    expect(h.lines[0]).toMatchObject({ key: 'scarce', zone: 'red', value: 'дошло 101 заявок — 2 на повтор прогона (порог 20)' });
  });

  it('граница красного затора — 0,85 включительно', () => {
    expect(systemHeadline({ ...base, perStation: [{ id: 'S2', rho: 0.85, wq: 1 }] }, net, 'S2').lines[0]!.zone).toBe('red');
    expect(systemHeadline({ ...base, perStation: [{ id: 'S2', rho: 0.849, wq: 1 }] }, net, 'S2').lines[0]!.zone).toBe('warn');
  });

  it('общий пул: загрузка шага не определена — не печатать «NaN%», а сказать, где смотреть', () => {
    const pooled = { ...base, perStation: [{ id: 'S2', rho: NaN, wq: 2, rhoUndefined: 'shared-pool' }] };
    expect(systemHeadline(pooled, net, 'S2').lines[0]).toMatchObject({ note: 'шаг ведут люди общего пула — загрузка в линзе «Люди»', zone: 'warn' });
  });

  it('единицы: 168 → ч, 10080 → мин, 7 → дн', () => {
    expect(timeUnit(168).short).toBe('ч');
    expect(timeUnit(10080).short).toBe('мин');
    expect(timeUnit(7).short).toBe('дн');
    expect(timeUnit(undefined)).toEqual({ short: 'ед. времени', known: false });
  });

  it('М1 (сквозная private reference case 24.11): шаг с горсткой наблюдений «дольше всего ждут» не называется — он в примечании', () => {
    // private reference case: the senior's separate deposit decision step — 3 observations per run, wait 4.34 h
    const geo = {
      ...base, replications: 30,
      perStation: [{ id: 'S1', rho: 0.39, wq: 0.226, served: 40 }, { id: 'S2', rho: 0.87, wq: 4.34, served: 0.1 }, { id: 'S3', rho: 0.55, wq: 0.75, served: 2 }],
    };
    const h = systemHeadline(geo, { ...net, costs: { unitsPerWeek: 168 } }, null);
    const lw = h.lines.find((l) => l.key === 'longest-wait')!;
    expect(lw.value).toBe('S3 — 0,8 ч'); // 2 × 30 = 60 observations ≥ 20
    expect(lw.note).toMatch(/дольше ждут на «Проверка» \(4,3 ч\), но там всего 3 наблюдений за прогон — по ним не судим/);
    // exactly at the threshold — already judged (20 observations)
    const edge = { ...geo, perStation: geo.perStation.map((s) => (s.id === 'S2' ? { ...s, served: 20 / 30 } : s)) };
    expect(systemHeadline(edge, net, null).lines.find((l) => l.key === 'longest-wait')!.value).toBe('«Проверка» — 4,3 ед. времени');
    // only one reliable step — it is the one named
    const one = { ...geo, perStation: geo.perStation.map((s) => (s.id === 'S1' ? { ...s, served: 0.1 } : s)) };
    expect(systemHeadline(one, net, null).lines.find((l) => l.key === 'longest-wait')!.value).toBe('S3 — 0,8 ед. времени');
    // all steps are rare — the longest is named, with a note
    const allThin = { ...geo, perStation: geo.perStation.map((s) => ({ ...s, served: 0.1 })) };
    const t = systemHeadline(allThin, net, null).lines.find((l) => l.key === 'longest-wait')!;
    expect(t.value).toBe('«Проверка» — 4,3 ед. времени');
    expect(t.note).toMatch(/всего 3 наблюдений за прогон — число ненадёжно/);
    // no observation count (an old result) — as before
    const old = { ...base, perStation: geo.perStation.map(({ served: _s, ...x }) => x) };
    expect(systemHeadline(old, net, null).lines.find((l) => l.key === 'longest-wait')).toMatchObject({ value: '«Проверка» — 4,3 ед. времени', note: 'в среднем в очереди до начала работы' });
    const asBefore = { value: '«Проверка» — 4,3 ед. времени', note: 'в среднем в очереди до начала работы' };
    expect(systemHeadline({ ...geo, replications: undefined }, net, null).lines.find((l) => l.key === 'longest-wait')).toMatchObject(asBefore);
    expect(systemHeadline({ ...old, replications: 30 }, net, null).lines.find((l) => l.key === 'longest-wait')).toMatchObject(asBefore);
  });
});
