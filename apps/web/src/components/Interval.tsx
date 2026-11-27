/**
 * An interval as a visual primitive, not as brackets in text.
 *
 * The product rests on the thesis "an estimate without an interval is an
 * invention that looks like a fact". While the interval was printed as text
 * `0.644 [0.562 … 0.736]`, it carried as much visual weight as a footnote — the
 * thesis was preached but not followed.
 *
 * Here an interval is geometry: the estimate point and whiskers on a shared
 * number axis where zero is always in frame. Interval width is encoded by THREE
 * channels — whisker length, a label and (for alarming degrees) hatching with an
 * icon. Never by colour alone: WCAG 1.4.1.
 *
 * Two DIFFERENT sources of spread are drawn with different shapes and are not mixed:
 *   • run noise (±2·SE, cured by replications) — a solid bar with ticks;
 *   • parameter uncertainty (the scenario range, cured only by new data) — a
 *     hatched band of another geometry.
 * Drawing them alike would repeat the very mistake this primitive was written to avoid.
 */
import {
  gradeInterval, relWhisker, fraction, crossesZero, REL_SPAN,
  type Domain, type GradeInfo,
} from '../logic/interval-view.js';

const PLOT_W = 156;
const PLOT_H = 26;
const MID = PLOT_H / 2;
/** The Δprofit bar is wider: variants are compared with each other on it. */
const GAIN_W = 210;

/** Hatching of an alarming interval: a second channel on top of whisker length. */
function Hatch({ id, stroke }: { id: string; stroke: string }): JSX.Element {
  return (
    <defs>
      <pattern id={id} width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1={0} y1={0} x2={0} y2={6} stroke={stroke} strokeWidth={2.4} />
      </pattern>
    </defs>
  );
}

function gradeStroke(g: GradeInfo['grade']): string {
  return g === 'wider-than-estimate' || g === 'unbounded'
    ? 'var(--crit-mark)'
    : g === 'wide'
      ? 'var(--warn-mark)'
      : 'var(--ink-2)';
}

/**
 * An estimate on a RELATIVE scale: the axis runs from −50% to +50% of the estimate
 * itself, the estimate point is exactly in the centre. So whisker length means
 * the same in every row ("by how many percent the estimate wanders"), and rows
 * become comparable: the worst measured quantity is seen at once. Interval
 * asymmetry (Garwood, bootstrap) is kept — the whiskers differ in length.
 *
 * A whisker that hits the scale edge gets an arrow: uncertainty above half of
 * the estimate is news in itself and must not be cut silently.
 */
export function Estimate({
  value, lo, hi, n, unit = '', digits = 3,
}: {
  value: number; lo: number; hi: number; n?: number; unit?: string; digits?: number;
}): JSX.Element {
  const grade = gradeInterval(value, lo, hi);
  const w = relWhisker(value, lo, hi);
  const fmt = (v: number): string => (Number.isFinite(v) ? v.toFixed(digits) : '?');
  const stroke = gradeStroke(grade.grade);
  const alarming = grade.grade !== 'narrow' && grade.grade !== 'moderate';
  const hatchId = `hx-${Math.round(w.loPos * 1e4)}-${Math.round(w.hiPos * 1e4)}`;
  const px = (p: number): number => 8 + p * (PLOT_W - 16);
  const x0 = px(w.loPos);
  const x1 = px(w.hiPos);
  const xc = px(0.5);
  const cls = grade.grade === 'wide' ? 't-warn' : alarming ? 't-crit' : 'muted';

  return (
    <span className="interval">
      <span className="num" style={{ fontWeight: 700, minWidth: 74, display: 'inline-block' }}>
        {fmt(value)}{unit}
      </span>
      <svg
        className="interval-plot"
        width={PLOT_W} height={PLOT_H} viewBox={`0 0 ${PLOT_W} ${PLOT_H}`}
        role="img"
        aria-label={`оценка ${fmt(value)}, интервал от ${fmt(lo)} до ${fmt(hi)} — ${grade.label}`}
      >
        {alarming && <Hatch id={hatchId} stroke={stroke} />}
        {/* scale: ends and quarters are recessive, they are not data */}
        <line x1={px(0)} y1={MID} x2={px(1)} y2={MID} stroke="var(--line)" strokeWidth={1} />
        {[0, 0.25, 0.75, 1].map((p) => (
          <line key={p} x1={px(p)} y1={MID - 4} x2={px(p)} y2={MID + 4} stroke="var(--line)" strokeWidth={1} />
        ))}
        {alarming ? (
          <rect x={Math.min(x0, x1)} y={MID - 6} width={Math.max(1, Math.abs(x1 - x0))} height={12} fill={`url(#${hatchId})`} />
        ) : (
          <rect x={Math.min(x0, x1)} y={MID - 2} width={Math.max(1, Math.abs(x1 - x0))} height={4} fill={stroke} opacity={0.32} />
        )}
        <line x1={x0} y1={MID - 7} x2={x0} y2={MID + 7} stroke={stroke} strokeWidth={2} />
        <line x1={x1} y1={MID - 7} x2={x1} y2={MID + 7} stroke={stroke} strokeWidth={2} />
        {/* a whisker beyond the scale edge is an arrow, not a silent cut */}
        {w.loClamped && <path d={`M${x0 - 2},${MID} l6,-5 v10 z`} fill={stroke} />}
        {w.hiClamped && <path d={`M${x1 + 2},${MID} l-6,-5 v10 z`} fill={stroke} />}
        <circle cx={xc} cy={MID} r={5} fill="var(--surface)" />
        <circle cx={xc} cy={MID} r={3.6} fill="var(--ink)" />
      </svg>
      <span className="note num muted">
        {fmt(lo)} … {fmt(hi)}{n === undefined ? '' : ` · n=${n}`}
      </span>
      {/*
        The degree label is on ALL rows, not only the alarming ones: "narrow" and
        "moderate" differed only by bar length — there was no non-numeric channel
        between them. The icon stays a privilege of the alarming degrees,
        otherwise calm rows become as noisy as they are.
      */}
      <span className={`note ${cls}`}>
        {grade.icon === '' ? '' : `${grade.icon} `}{grade.label}
      </span>
    </span>
  );
}

/** Scale legend: without it "±50%" has to be guessed from the ticks. */
export function RelScaleLegend(): JSX.Element {
  return (
    <span className="note muted">
      шкала интервала: ±{Math.round(REL_SPAN * 100)}% от оценки, точка по центру,
      деления — четверти; стрелка на конце значит «ус длиннее шкалы»
    </span>
  );
}

/**
 * A signed quantity and TWO sources of spread, drawn separately.
 *
 * The upper track is run noise: a solid ±2·SE bar. The lower one is the range
 * over scenarios: a hatched band. With no scenarios there is no lower track at
 * all, which is more honest than an empty bar: "unknown" ≠ "zero".
 */
export function GainInterval({
  value, se, scenarioLo, scenarioHi, domain, fmt,
}: {
  value: number;
  se: number;
  scenarioLo?: number;
  scenarioHi?: number;
  domain: Domain;
  fmt: (v: number) => string;
}): JSX.Element {
  const px = (v: number): number => 1 + fraction(domain, v) * (GAIN_W - 2);
  const noiseLo = value - 2 * se;
  const noiseHi = value + 2 * se;
  const hasScenarios = scenarioLo !== undefined && scenarioHi !== undefined
    && Number.isFinite(scenarioLo) && Number.isFinite(scenarioHi);
  const flips = hasScenarios && crossesZero(scenarioLo, scenarioHi);
  const noiseFlips = crossesZero(noiseLo, noiseHi);
  const H = hasScenarios ? 34 : 22;
  const yNoise = 9;
  const yScen = 25;
  const zeroX = px(0);
  const hatchId = `gh-${Math.round(value)}-${Math.round(se)}`;

  return (
    <svg
      className="interval-plot"
      width={GAIN_W}
      height={H}
      viewBox={`0 0 ${GAIN_W} ${H}`}
      role="img"
      aria-label={
        `${fmt(value)}; шум прогона от ${fmt(noiseLo)} до ${fmt(noiseHi)}`
        + (hasScenarios ? `; по сценариям от ${fmt(scenarioLo)} до ${fmt(scenarioHi)}` : '; диапазон по сценариям не построен')
      }
    >
      <Hatch id={hatchId} stroke={flips ? 'var(--crit-mark)' : 'var(--serious-mark)'} />
      {/* the base axis is recessive, it is not data */}
      <line x1={1} y1={H - 1} x2={GAIN_W - 1} y2={H - 1} stroke="var(--line)" strokeWidth={1} />
      {/* zero: beyond it a gain becomes a loss — the line must be visible and solid */}
      <line x1={zeroX} y1={1} x2={zeroX} y2={H - 1} stroke="var(--line-strong)" strokeWidth={1} />
      {/* track 1 — run noise: a solid bar with ticks */}
      <rect
        x={Math.min(px(noiseLo), px(noiseHi))} y={yNoise - 2}
        width={Math.max(1, Math.abs(px(noiseHi) - px(noiseLo)))} height={4}
        fill={noiseFlips ? 'var(--warn-mark)' : 'var(--s1)'} opacity={0.4}
      />
      <line x1={px(noiseLo)} y1={yNoise - 6} x2={px(noiseLo)} y2={yNoise + 6} stroke="var(--s1)" strokeWidth={2} />
      <line x1={px(noiseHi)} y1={yNoise - 6} x2={px(noiseHi)} y2={yNoise + 6} stroke="var(--s1)" strokeWidth={2} />
      {/*
        `fraction()` clamps the coordinate silently, and a bar that did not fit
        the domain would just look short. This is unreachable now — the domain is
        built from the same values (`signedDomain`, locked in tests) — but the
        domain comes as a parameter, and the first external domain would open a
        hole without a warning. The arrow guards that case.
      */}
      {noiseLo < domain.min && <path d={`M${px(domain.min) - 1},${yNoise} l7,-5 v10 z`} fill="var(--s1)" />}
      {noiseHi > domain.max && <path d={`M${px(domain.max) + 1},${yNoise} l-7,-5 v10 z`} fill="var(--s1)" />}
      <circle cx={px(value)} cy={yNoise} r={5} fill="var(--surface)" />
      <circle cx={px(value)} cy={yNoise} r={3.6} fill="var(--ink)" />
      {/* track 2 — scenarios: another shape, hatching. Drawn only if present. */}
      {hasScenarios && (
        <>
          <rect
            x={Math.min(px(scenarioLo), px(scenarioHi))} y={yScen - 6}
            width={Math.max(1, Math.abs(px(scenarioHi) - px(scenarioLo)))} height={12}
            fill={`url(#${hatchId})`}
          />
          <line x1={px(scenarioLo)} y1={yScen - 7} x2={px(scenarioLo)} y2={yScen + 7} stroke={flips ? 'var(--crit-mark)' : 'var(--serious-mark)'} strokeWidth={2} />
          <line x1={px(scenarioHi)} y1={yScen - 7} x2={px(scenarioHi)} y2={yScen + 7} stroke={flips ? 'var(--crit-mark)' : 'var(--serious-mark)'} strokeWidth={2} />
        </>
      )}
    </svg>
  );
}

/** Legend for the two tracks: without it the shapes read as decoration. */
export function SpreadLegend({ hasScenarios }: { hasScenarios: boolean }): JSX.Element {
  return (
    <div className="note muted" style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <svg width={30} height={12} aria-hidden="true">
          <rect x={2} y={5} width={26} height={3} fill="var(--s1)" opacity={0.4} />
          <line x1={2} y1={1} x2={2} y2={11} stroke="var(--s1)" strokeWidth={2} />
          <line x1={28} y1={1} x2={28} y2={11} stroke="var(--s1)" strokeWidth={2} />
          <circle cx={15} cy={6} r={3.4} fill="var(--ink)" />
        </svg>
        шум прогона (±2·SE) — лечится репликациями
      </span>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <svg width={30} height={12} aria-hidden="true">
          <defs>
            <pattern id="lg-hatch" width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1={0} y1={0} x2={0} y2={6} stroke="var(--serious-mark)" strokeWidth={2.4} />
            </pattern>
          </defs>
          <rect x={2} y={1} width={26} height={10} fill="url(#lg-hatch)" />
        </svg>
        {hasScenarios
          ? 'диапазон по сценариям — лечится только новыми данными'
          : 'диапазон по сценариям НЕ построен: интервалов замера у сети нет'}
      </span>
    </div>
  );
}
