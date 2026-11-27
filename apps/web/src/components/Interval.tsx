/**
 * Ф42 — интервал как визуальный примитив, а не как скобки в тексте.
 *
 * Продукт держится на тезисе «оценка без интервала есть выдумка с видом факта».
 * Пока интервал печатался текстом `0.644 [0.562 … 0.736]`, он весил на экране
 * столько же, сколько сноска, — то есть тезис проповедовался, но не соблюдался.
 *
 * Здесь интервал — геометрия: точка оценки и усы на общей числовой оси, где
 * ноль всегда в кадре. Широта интервала кодируется ТРЕМЯ каналами — длиной уса,
 * подписью и (у тревожных степеней) штриховкой со значком. Цветом одним —
 * никогда: WCAG 1.4.1.
 *
 * Два РАЗНЫХ источника разброса рисуются разными формами и не смешиваются:
 *   • шум прогона (±2·SE, лечится репликациями) — сплошная планка с засечками;
 *   • неопределённость параметров (диапазон сценариев, лечится только новыми
 *     данными) — штрихованная полоса другой геометрии.
 * Нарисовать их одинаково значило бы повторить ровно ту ошибку, ради которой
 * писался блок A.
 */
import {
  gradeInterval, relWhisker, fraction, crossesZero, REL_SPAN,
  type Domain, type GradeInfo,
} from '../logic/interval-view.js';

const PLOT_W = 156;
const PLOT_H = 26;
const MID = PLOT_H / 2;
/** Планка Δприбыли шире: на ней сравниваются варианты между собой. */
const GAIN_W = 210;

/** Штриховка тревожного интервала: второй канал поверх длины уса. */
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
 * Оценка на ОТНОСИТЕЛЬНОЙ шкале: ось от −50% до +50% от самой оценки, точка
 * оценки строго по центру. Так длина уса значит одно и то же в каждой строке
 * («на сколько процентов гуляет оценка»), и строки становятся сравнимыми:
 * сразу видно, какая величина замерена хуже всех. Асимметрия интервала
 * (Garwood, бутстрап) сохраняется — усы разной длины.
 *
 * Ус, упёршийся в край шкалы, получает стрелку: неопределённость больше
 * половины оценки — сама по себе новость, и обрезать её молча нельзя.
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
        {/* шкала: концы и четверти — рецессивные, они не данные */}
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
        {/* ус за краем шкалы — стрелка, а не тихий обрез */}
        {w.loClamped && <path d={`M${x0 - 2},${MID} l6,-5 v10 z`} fill={stroke} />}
        {w.hiClamped && <path d={`M${x1 + 2},${MID} l-6,-5 v10 z`} fill={stroke} />}
        <circle cx={xc} cy={MID} r={5} fill="var(--surface)" />
        <circle cx={xc} cy={MID} r={3.6} fill="var(--ink)" />
      </svg>
      <span className="note num muted">
        {fmt(lo)} … {fmt(hi)}{n === undefined ? '' : ` · n=${n}`}
      </span>
      {/*
        Подпись степени стоит у ВСЕХ, а не только у тревожных: ревью Ф42 (LOW-1)
        показало, что «узкий» и «умеренный» различались одной лишь длиной планки —
        нечислового канала между ними не было. Значок остаётся привилегией
        тревожных степеней, иначе спокойные строки начинают шуметь наравне с ними.
      */}
      <span className={`note ${cls}`}>
        {grade.icon === '' ? '' : `${grade.icon} `}{grade.label}
      </span>
    </span>
  );
}

/** Легенда шкалы: без неё «±50%» приходится угадывать по делениям. */
export function RelScaleLegend(): JSX.Element {
  return (
    <span className="note muted">
      шкала интервала: ±{Math.round(REL_SPAN * 100)}% от оценки, точка по центру,
      деления — четверти; стрелка на конце значит «ус длиннее шкалы»
    </span>
  );
}

/**
 * Величина со знаком и ДВА источника разброса, нарисованные раздельно.
 *
 * Верхняя дорожка — шум прогона: сплошная планка ±2·SE. Нижняя — диапазон по
 * сценариям: штрихованная полоса. Если сценариев нет, нижней дорожки нет вовсе,
 * и это честнее пустой планки: «неизвестно» ≠ «ноль».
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
      {/* базовая ось — рецессивная, она не данные */}
      <line x1={1} y1={H - 1} x2={GAIN_W - 1} y2={H - 1} stroke="var(--line)" strokeWidth={1} />
      {/* ноль: за ним выгода становится убытком — линия обязана быть видна и сплошной */}
      <line x1={zeroX} y1={1} x2={zeroX} y2={H - 1} stroke="var(--line-strong)" strokeWidth={1} />
      {/* дорожка 1 — шум прогона: сплошная планка с засечками */}
      <rect
        x={Math.min(px(noiseLo), px(noiseHi))} y={yNoise - 2}
        width={Math.max(1, Math.abs(px(noiseHi) - px(noiseLo)))} height={4}
        fill={noiseFlips ? 'var(--warn-mark)' : 'var(--s1)'} opacity={0.4}
      />
      <line x1={px(noiseLo)} y1={yNoise - 6} x2={px(noiseLo)} y2={yNoise + 6} stroke="var(--s1)" strokeWidth={2} />
      <line x1={px(noiseHi)} y1={yNoise - 6} x2={px(noiseHi)} y2={yNoise + 6} stroke="var(--s1)" strokeWidth={2} />
      {/*
        Ревью Ф42 (LOW-3): `fraction()` зажимает координату молча, и планка,
        не поместившаяся в домен, выглядела бы просто короткой. Сейчас это
        недосягаемо — домен строится из тех же значений (`signedDomain`, замок в
        тестах), — но домен приходит параметром, и первый же внешний домен открыл
        бы дыру без предупреждения. Стрелка стоит на страже этого случая.
      */}
      {noiseLo < domain.min && <path d={`M${px(domain.min) - 1},${yNoise} l7,-5 v10 z`} fill="var(--s1)" />}
      {noiseHi > domain.max && <path d={`M${px(domain.max) + 1},${yNoise} l-7,-5 v10 z`} fill="var(--s1)" />}
      <circle cx={px(value)} cy={yNoise} r={5} fill="var(--surface)" />
      <circle cx={px(value)} cy={yNoise} r={3.6} fill="var(--ink)" />
      {/* дорожка 2 — сценарии: другая форма, штриховка. Рисуется только если есть. */}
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

/** Легенда к двум дорожкам: без неё формы читаются как украшение. */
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
