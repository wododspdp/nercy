/**
 * A DISTRIBUTION INSTEAD OF THREE NUMBERS (designer screen).
 *
 * The summary panel showed `lead p50` and `lead p95`. A shape cannot be restored
 * from two numbers: a network where everyone waits about the same and a network
 * where 3 % wait twenty times longer than the rest give THE SAME p95 — and it
 * would pick the worse one.
 *
 * Here is what was missing: a histogram, the empirical CDF, P99 and the maximum,
 * the SHARE BEYOND THE SLO THRESHOLD and the tail shape. The threshold is entered
 * by a person — the engine has no right to invent it.
 *
 * ⚠ All numbers come from `@ops/core` (see `logic/dist-view.ts`); the panel only
 * lays them out on screen.
 */
import type { LeadDistribution } from '@ops/core';
import { useSandboxStore } from '../sandbox-store.js';
import { fmtMetric } from '../logic/sandbox.js';
import {
  histBars, sloVerdict, tailShapeNote, DIST_SCENES,
  DISAGREE_MIN_SHARE, DISAGREE_MIN_WORST,
} from '../logic/dist-view.js';
import { Why } from './Why.js';
import { Panel } from './Panel.js';

/** Share in percent: "3.048 %" instead of "0.03048". A dash if there is no share. */
function pct(x: number, digits = 3): string {
  if (!Number.isFinite(x)) return '—';
  return `${(x * 100).toFixed(digits)} %`;
}

function SloInput(): JSX.Element {
  const sloThreshold = useSandboxStore((s) => s.sloThreshold);
  const setSloThreshold = useSandboxStore((s) => s.setSloThreshold);
  return (
    <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
      <span className="muted">порог SLO</span>
      <input
        data-testid="dist-slo-input"
        style={{ width: 80, font: 'inherit', padding: '2px 6px', border: '1px solid var(--line-strong)', borderRadius: 6 }}
        value={sloThreshold === null ? '' : String(sloThreshold)}
        placeholder="напр. 12"
        onChange={(ev) => {
          const t = ev.target.value.trim();
          setSloThreshold(t === '' ? undefined : parseFloat(t));
        }}
      />
      <span className="muted" style={{ fontSize: 'var(--t-note)' }}>
        сколько времени прохода обещано клиенту. Порог задаёшь ты: он про обещание, а не про статистику,
        и выдумывать его инструмент не имеет права.
      </span>
    </div>
  );
}

/* ── histogram + CDF ── */

function HistChart(
  { leadDist, threshold }: { leadDist: LeadDistribution; threshold: number | null },
): JSX.Element | null {
  if (leadDist.n === 0) return null;
  const bars = histBars(leadDist.hist);
  const lo = leadDist.hist.lo;
  const hi = leadDist.hist.hi;
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
    return (
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>
        Вся выборка в одной точке ({fmtMetric(lo, 3)}) — рисовать нечего, разброса нет.
      </div>
    );
  }

  const W = 302;
  const H = 160;
  const PAD = { l: 34, r: 26, t: 12, b: 26 };
  const maxShare = bars.reduce((a, b) => Math.max(a, b.share), 0) || 1;
  const x = (v: number): number => PAD.l + ((v - lo) / (hi - lo)) * (W - PAD.l - PAD.r);
  const yShare = (s: number): number => H - PAD.b - (s / maxShare) * (H - PAD.t - PAD.b);
  const yCdf = (c: number): number => H - PAD.b - c * (H - PAD.t - PAD.b);
  const cdfPath = bars
    .map((b, i) => `${i === 0 ? 'M' : 'L'}${x(b.hi).toFixed(1)},${yCdf(b.cdf).toFixed(1)}`)
    .join(' ');
  const sloX = threshold !== null && threshold >= lo && threshold <= hi ? x(threshold) : null;

  return (
    <>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ maxWidth: '100%' }}>
        <line x1={PAD.l} y1={H - PAD.b} x2={W - PAD.r} y2={H - PAD.b} stroke="var(--line-strong)" />
        <line x1={PAD.l} y1={PAD.t} x2={PAD.l} y2={H - PAD.b} stroke="var(--line-strong)" />
        {bars.map((b) => {
          const x0 = x(b.lo);
          const x1 = x(b.hi);
          return (
            <rect
              key={b.i}
              x={x0}
              y={yShare(b.share)}
              width={Math.max(0.6, x1 - x0 - 0.5)}
              height={H - PAD.b - yShare(b.share)}
              fill="var(--s1)"
            />
          );
        })}
        <path d={cdfPath} fill="none" stroke="var(--s3)" strokeWidth={2} strokeLinejoin="round" />
        {sloX !== null && (
          <>
            <line x1={sloX} y1={PAD.t} x2={sloX} y2={H - PAD.b} stroke="var(--crit-text)" strokeWidth={1.5} strokeDasharray="4 3" />
            <text x={sloX + 3} y={PAD.t + 10} fontSize={12} fill="var(--crit-text)">SLO</text>
          </>
        )}
        {/* p95 is a BOUNDARY: drawn as a thin line so that it is visible how much lives to the right of it */}
        {leadDist.p95 >= lo && leadDist.p95 <= hi && (
          <>
            <line x1={x(leadDist.p95)} y1={PAD.t} x2={x(leadDist.p95)} y2={H - PAD.b} stroke="var(--ink-3)" strokeWidth={1} strokeDasharray="2 3" />
            <text x={x(leadDist.p95) + 3} y={H - PAD.b - 4} fontSize={12} fill="var(--ink-3)">p95</text>
          </>
        )}
        <text x={2} y={PAD.t + 5} fontSize={12} fill="var(--ink-3)">{pct(maxShare, 1)}</text>
        <text x={2} y={H - PAD.b} fontSize={12} fill="var(--ink-3)">0</text>
        <text x={W - PAD.r + 2} y={PAD.t + 5} fontSize={12} fill="var(--s3)">100%</text>
        <text x={W - PAD.r + 2} y={H - PAD.b} fontSize={12} fill="var(--s3)">CDF</text>
        <text x={PAD.l} y={H - 6} fontSize={12} fill="var(--ink-3)">{fmtMetric(lo, 1)}</text>
        <text x={W - PAD.r} y={H - 6} fontSize={12} fill="var(--ink-3)" textAnchor="end">{fmtMetric(hi, 1)}</text>
      </svg>
      {/* the bucket count is the RESOLUTION of the histogram, it stays in view */}
      <div className="muted" style={{ fontSize: 'var(--t-note)' }}>корзин: {bars.length}</div>
      <Why label="как читать эту картинку">
        Столбики — доля наблюдений в корзине ({bars.length} корзин), линия — эмпирическая CDF (0…100 %).
        Границы корзин взяты ИЗ ДАННЫХ: от минимума {fmtMetric(lo, 2)} до максимума {fmtMetric(hi, 2)} —
        обрезать хвост «для красоты» значило бы спрятать ровно то, ради чего сюда смотрят.
      </Why>
    </>
  );
}

/* ── two conclusions about one network ── */

function Verdicts(
  { leadDist, threshold }: { leadDist: LeadDistribution; threshold: number | null },
): JSX.Element {
  if (threshold === null) {
    return (
      <div className="note muted" data-testid="dist-verdict-none" style={{ fontSize: 'var(--t-note)' }}>
        Порог не задан — доли за порогом НЕТ. Это не ноль и не «всё хорошо»: пока обещание не названо числом,
        сказать, сколько клиентов его не получили, нельзя в принципе.
      </div>
    );
  }
  const v = sloVerdict(leadDist, threshold);
  if (v === null) {
    return (
      <div className="note muted" style={{ fontSize: 'var(--t-note)' }}>
        Порог изменился — доля пересчитывается по прогону; если строка не появилась, запусти ▶ Прогон.
      </div>
    );
  }
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <div
        data-testid="dist-verdict-p95"
        style={{
          fontSize: 'var(--t-note)', padding: '5px 7px', borderRadius: 6,
          background: 'var(--surface-sunken)', border: '1px solid var(--line)',
        }}
      >
        {/* THE NAME IS FULL: above this panel the run summary has ANOTHER p95
            (the mean over replications), and one word "p95" for both meant two
            different numbers under one name — see SANDBOX_P95_NOTE */}
        <b>По p95 объединённой выборки (граница):</b>{' '}
        p95 = <b data-testid="dist-p95">{fmtMetric(v.p95, 3)}</b>{' '}
        {v.p95Ok
          ? <>≤ SLO {fmtMetric(v.threshold, 3)} → «уложились», запас {pct(v.p95Slack, 1)}</>
          : <>&gt; SLO {fmtMetric(v.threshold, 3)} → «не уложились», перебор {pct(-v.p95Slack, 1)}</>}
        <div className="muted" style={{ marginTop: 2 }}>
          ⚠ p95 — ГРАНИЦА, а не мера. Он отвечает «где отсечка пяти процентов» и НИЧЕГО не говорит о самих
          этих процентах: их может быть 5 % чуть-чуть за порогом, а может 3 % в двадцать раз дальше.
        </div>
      </div>
      <div
        data-testid="dist-verdict-share"
        style={{
          fontSize: 'var(--t-note)', padding: '5px 7px', borderRadius: 6,
          background: 'var(--surface-sunken)', border: '1px solid var(--line)',
        }}
      >
        <b>По доле за порогом (решение):</b> за SLO{' '}
        <b data-testid="dist-share">{pct(v.overShare)}</b> дошедших
        {' '}({v.over} из {v.completed}) · верхняя граница с недошедшими{' '}
        <b data-testid="dist-share-worst">{pct(v.overShareWorst)}</b>
        <div className="muted" style={{ marginTop: 2 }}>
          Худший ждал <b data-testid="dist-worst-ratio">{fmtMetric(v.worstRatio, 1)}×</b> SLO
          {' '}({fmtMetric(leadDist.max, 2)}). Первое число — метрика ПО ВЫЖИВШИМ (дошедшие до стока),
          второе — верхняя граница, где каждый недошедший засчитан нарушителем; правда между ними.
        </div>
      </div>
      {v.disagree && (
        <div
          data-testid="dist-disagree"
          style={{
            fontSize: 'var(--t-note)', padding: '5px 7px', borderRadius: 6,
            background: 'var(--warn-wash)', border: '1px solid var(--warn-line)',
          }}
        >
          🔴 ВЫВОДЫ РАЗНЫЕ. По p95 SLO {fmtMetric(v.threshold, 3)} выполнен с запасом {pct(v.p95Slack, 1)},
          но за порогом стоят {v.over} наблюдений ({pct(v.overShare)}), а худший ушёл на{' '}
          {fmtMetric(v.worstRatio, 1)}× порога. Решение принимается по доле и по хвосту, а не по границе.
        </div>
      )}
      {/*
        The banner above used to fire on `p95Ok && over > 0`, i.e. almost always
        when the boundary is inside the SLO — on a UNIMODAL scene with SLO 20 it
        shouted "8 observations, 0.036 %" on 9 seeds of 10. Now it has a
        materiality threshold, and the immaterial case does not vanish from the
        screen: it is named by a quiet line with the same numbers. Staying silent
        about it would be a second lie — the opposite of the first.
      */}
      {v.disagreeMinor && (
        <div data-testid="dist-disagree-minor" className="muted" style={{ fontSize: 'var(--t-note)' }}>
          За порогом есть наблюдения ({v.over} шт., {pct(v.overShare)}), но расхождение с выводом по p95
          НЕсущественно: и доля ниже {pct(DISAGREE_MIN_SHARE, 1)}, и худший не ушёл дальше{' '}
          {DISAGREE_MIN_WORST}× порога (сейчас {fmtMetric(v.worstRatio, 1)}×). Числа приведены, чтобы
          «плашки нет» не читалось как «за порогом никого».
        </div>
      )}
    </div>
  );
}

/* ── distribution shape as numbers ── */

function ShapeTable({ d }: { d: LeadDistribution }): JSX.Element {
  const rows: Array<[string, string, string, string?]> = [
    ['наблюдений (дошло)', 'dist-n', String(d.n)],
    ['среднее', 'dist-mean', fmtMetric(d.mean, 3)],
    ['p50', 'dist-p50', fmtMetric(d.p50, 3)],
    ['p95', 'dist-p95-row', fmtMetric(d.p95, 3), 'граница, а не мера'],
    ['p99', 'dist-p99', fmtMetric(d.p99, 3)],
    ['максимум', 'dist-max', fmtMetric(d.max, 2), 'худший случай, который реально был'],
    ['асимметрия', 'dist-skew', fmtMetric(d.skewness, 3), 'насколько распределение перекошено вправо'],
    ['P99/P50', 'dist-tail', fmtMetric(d.tailRatio, 2), tailShapeNote(d)],
  ];
  return (
    <table style={{ width: '100%', fontSize: 'var(--t-note)', borderCollapse: 'collapse' }}>
      <tbody>
        {rows.map(([label, id, value, note]) => (
          <tr key={id}>
            <td className="muted" style={{ whiteSpace: 'nowrap' }}>{label}</td>
            <td data-testid={id} style={{ textAlign: 'right', fontWeight: 650, paddingLeft: 6 }}>{value}</td>
            <td className="muted" style={{ paddingLeft: 8 }}>{note ?? ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* ── comparison scenes ── */

function Scenes(): JSX.Element {
  const loadDistScene = useSandboxStore((s) => s.loadDistScene);
  return (
    <div style={{ marginTop: 6 }}>
      <div className="row" style={{ flexWrap: 'wrap', gap: 4 }}>
        {DIST_SCENES.map((s) => (
          <button key={s.id} data-testid={`dist-scene-${s.id}`} title={s.note} onClick={() => loadDistScene(s.id)}>
            {s.label}
          </button>
        ))}
      </div>
      {/*
        "The twin's is even slightly worse" held only on seed 42. Measured over
        10 seeds: the sign of the p95 difference flips on 6 of 10, the ratio
        wanders 0.914…1.054, the paired confidence interval of the difference
        covers zero. Only what is true on EVERY seed is left.
      */}
      <Why label="зачем эти две сцены">
      <div data-testid="dist-scenes-note">
        Две сети, которые p95 НЕ РАЗЛИЧАЕТ: разница границы внутри шума (замер по 10 сидам —
        от −8.6 % до +5.4 %, знак переворачивается на 6 сидах из 10). Прогони обе с одним порогом:
        доля за порогом и максимум разойдутся в десятки раз. Цена решения «по p95» в том, что
        он не отвечает на вопрос вовсе, — а не в том, что он ошибается знаком.
      </div>
      </Why>
    </div>
  );
}

/**
 * THE MARKUP IS SEPARATED FROM THE STORE ON PURPOSE — so that it can be LOCKED by a test.
 *
 * `DistributionPanel` reads zustand, which on a server render
 * (`renderToStaticMarkup`, test environment `node`) returns the INITIAL state.
 * Probe: after `run()` the store holds a real result (`leadDist.p95 = 15.7503`),
 * while `renderToStaticMarkup(DistributionPanel)` prints the "run first, no shape
 * yet" placeholder and contains neither `dist-p95` nor a single number. A lock on
 * such markup would be VACUOUS.
 *
 * The same technique as `BalanceView`: the numbers come as a parameter, and this
 * function is what gets rendered.
 */
export function DistributionView(
  { leadDist, threshold, replications }:
  { leadDist: LeadDistribution; threshold: number | null; replications: number },
): JSX.Element {
  return (
    <>
      <Verdicts leadDist={leadDist} threshold={threshold} />
      <HistChart leadDist={leadDist} threshold={threshold} />
      <ShapeTable d={leadDist} />
      {/*
        THIS CAPTION USED TO LIE. It promised "THE SAME SHAPE — in the export",
        while the export wrote strictly per replication and had not a single
        pooled number (measured: on-screen p95 7.4493 versus replications
        9.199/6.595/7.542/8.575/6.940). Now the pool is in the export — as rows
        marked `pool` — and the caption says WHERE exactly to find the on-screen numbers.
      */}
      <div className="muted" style={{ fontSize: 'var(--t-note)' }} data-testid="dist-export-note">
        Выборка объединена по всем {replications} репликациям (дошло {leadDist.n}).
        Эти же числа — в выгрузке строками <b>replication=pool</b> (`lead-dist.csv`, `lead-hist.csv`,
        `slo.csv`); строки с номерами репликаций — про отдельные прогоны и с экраном НЕ совпадают.
        Сырые ожидания станций — в `station-waits.csv`.
      </div>
    </>
  );
}

export function DistributionPanel(): JSX.Element {
  const result = useSandboxStore((s) => s.result);
  const threshold = useSandboxStore((s) => s.sloThreshold);
  if (!result) {
    return (
      <Panel title="📊 Распределение времени прохода">
        <div className="note muted">Сначала ▶ Прогон — формы пока нет.</div>
        <SloInput />
        <Scenes />
      </Panel>
    );
  }
  return (
    <Panel title="📊 Распределение времени прохода">
      <SloInput />
      <DistributionView
        leadDist={result.leadDist}
        threshold={threshold}
        replications={result.replications}
      />
      <Scenes />
    </Panel>
  );
}
