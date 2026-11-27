/**
 * Editor of the λ(t) profile (non-stationary demand in the UI).
 *
 * The core for non-stationary demand existed, but a person could not reach it:
 * the source in the sandbox knew only a constant λ, and the question "will we
 * withstand the morning peak" could not be asked.
 *
 * The main thing the panel must convey: **the mean rate hides the peak**, so
 * with a profile on, ρ stops being a health indicator.
 *
 * The numbers are COMPUTED for the current network (`logic/peak-load.ts`), not
 * declared. Twice a hard-coded statement about someone else's measurement stood
 * here — first "p95 differs 3.7–6.8 times", then "15.5 → 1867.7" — and both
 * read as a fact about the network on screen. The panel shows only what
 * relates to THIS network.
 */
import { useSandboxStore } from '../sandbox-store.js';
import { peakLoad, peakHeadroom, type PeakLoad } from '../logic/peak-load.js';
import { validateRateProfile, type RateProfile } from '@ops/core';

type Mode = 'const' | 'piecewise' | 'sinusoid';

/** The "morning peak" schedule: calm → peak → decline, cycling daily. */
function morningPeak(lambdaMean: number): RateProfile {
  const low = lambdaMean * 0.5;
  const peak = lambdaMean * 2.5;
  return {
    kind: 'piecewise',
    steps: [
      { until: 3000, rate: low },
      { until: 5000, rate: peak },
      { until: 8000, rate: low },
    ],
    after: 'repeat',
  };
}

function wave(lambdaMean: number): RateProfile {
  return { kind: 'sinusoid', base: lambdaMean, amp: lambdaMean * 0.8, period: 4000 };
}

function modeOf(p: RateProfile | undefined): Mode {
  if (p === undefined) return 'const';
  return p.kind === 'piecewise' ? 'piecewise' : 'sinusoid';
}

/** Mean λ of the profile — to check against the λ field that feeds the analytics. */
function meanLambda(p: RateProfile): number {
  if (p.kind === 'sinusoid') return p.base; // the mean of a sine over a period = base
  let prev = 0;
  let area = 0;
  for (const st of p.steps) {
    area += st.rate * (st.until - prev);
    prev = st.until;
  }
  return prev > 0 ? area / prev : 0;
}

export function SourceProfile({ disabled }: { disabled: boolean }): JSX.Element {
  const net = useSandboxStore((s) => s.net);
  const setSource = useSandboxStore((s) => s.setSource);
  const profile = net.source.profile;
  const mode = modeOf(profile);

  const setMode = (m: Mode): void => {
    if (m === 'const') setSource({ profile: undefined });
    else if (m === 'piecewise') setSource({ profile: morningPeak(net.source.lambda) });
    else setSource({ profile: wave(net.source.lambda) });
  };

  const patchStep = (i: number, field: 'until' | 'rate', v: number): void => {
    if (profile === undefined || profile.kind !== 'piecewise') return;
    const steps = profile.steps.map((s, k) => (k === i ? { ...s, [field]: v } : s));
    setSource({ profile: { ...profile, steps } });
  };

  const mean = profile !== undefined ? meanLambda(profile) : net.source.lambda;
  const peak = profile === undefined
    ? net.source.lambda
    : profile.kind === 'sinusoid'
      ? profile.base + Math.abs(profile.amp) // as in peak-load: the sign of the amplitude does not reduce the peak
      : Math.max(...profile.steps.map((s) => s.rate));

  /*
   * The profile is validated first and only then diagnosed.
   *
   * With amp = 9 and base = 0.8 the screen used to show both the error "λ(t) goes
   * negative" AND the diagnosis "λ̄ = 0.800, 9.800 at the peak (×12.25), ρ at
   * the peak 9.80" — numbers about a system that cannot exist. The refusal for
   * λ = 0 was a special case; a general check is needed, and the engine already
   * has one — no reason to add a second and drift from it.
   */
  let profileError: string | null = null;
  if (profile !== undefined) {
    try {
      validateRateProfile(profile);
    } catch (e) {
      profileError = e instanceof Error ? e.message : String(e);
    }
  }

  // The peak regime is computed for the network, not declared in text: with ρ ≥ 1 at the peak
  // it is no longer "the tail grew" but a queue that builds up for the whole peak duration.
  let diag: PeakLoad | null = null;
  let headroom = Infinity;
  try {
    if (profile !== undefined && profileError === null) {
      diag = peakLoad(net, profile);
      headroom = peakHeadroom(net);
    }
  } catch {
    /* a degenerate network (a p=1 loop) — the sandbox validator reports it */
  }

  return (
    <div style={{ marginTop: 8 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <span className="note muted" style={{ width: 110 }}>поток во времени</span>
        <select disabled={disabled} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
          <option value="const">постоянный λ</option>
          <option value="piecewise">расписание (пик)</option>
          <option value="sinusoid">волна</option>
        </select>
      </div>

      {profile !== undefined && profile.kind === 'piecewise' && (
        <table className="data" style={{ marginTop: 6, maxWidth: 300 }}>
          <thead>
            <tr><th>до времени</th><th className="n">λ на отрезке</th></tr>
          </thead>
          <tbody>
            {profile.steps.map((st, i) => (
              <tr key={i}>
                <td>
                  <input
                    type="number" disabled={disabled} value={st.until} style={{ width: 90 }}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (Number.isFinite(v)) patchStep(i, 'until', v);
                    }}
                  />
                </td>
                <td className="n">
                  <input
                    type="number" step="any" disabled={disabled} value={st.rate} style={{ width: 90 }}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (Number.isFinite(v)) patchStep(i, 'rate', v);
                    }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {profile !== undefined && profile.kind === 'sinusoid' && (
        <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
          {([['base', 'середина'], ['amp', 'амплитуда'], ['period', 'период']] as const).map(([f, label]) => (
            <label key={f} className="note muted" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              {label}
              <input
                type="number" step="any" disabled={disabled} value={profile[f]} style={{ width: 80 }}
                onChange={(e) => {
                  const v = parseFloat(e.target.value);
                  if (Number.isFinite(v)) setSource({ profile: { ...profile, [f]: v } });
                }}
              />
            </label>
          ))}
        </div>
      )}

      {profileError !== null && (
        <div className="callout callout--crit" style={{ marginTop: 8 }}>
          <b className="t-crit">⛔ Такого потока не бывает</b>
          <div className="note" style={{ marginTop: 4 }}>
            {profileError}. Пока профиль невозможен, диагноз не показывается: числа считались бы
            про систему, которой не может существовать.
          </div>
        </div>
      )}

      {/*
        With λ = 0 the diagnosis used to render with "×0.00 … raise to ×∞" —
        text about a system that does not exist. Validation catches λ > 0
        separately, but the panel does not look at it, so the refusal is needed right here.
      */}
      {profile !== undefined && diag !== null && diag.mean <= 0 && (
        <div className="callout callout--warn" style={{ marginTop: 8 }}>
          <b className="t-warn">⚠ Поток нулевой</b>
          <div className="note" style={{ marginTop: 4 }}>
            При λ̄ = 0 заявок нет, поэтому ни загрузки, ни пика не существует —
            диагноз показывать не о чем. Задайте λ &gt; 0.
          </div>
        </div>
      )}

      {/*
        With routes by class the flow equations name THE WRONG bottleneck
        (measured: the panel said FAST ρ=0.99, the measurement gives FAST 0.10 and
        SLOW 0.90). Instead of a verdict — the reason for the refusal: a person sent
        to widen the wrong node is worse off than a person without a hint.
      */}
      {profile !== undefined && diag?.unavailable !== undefined && (
        <div className="callout callout--warn" style={{ marginTop: 8 }}>
          <b className="t-warn">⚠ Диагноз пика не считается.</b>
          <div className="note" style={{ marginTop: 4 }}>{diag.unavailable}</div>
        </div>
      )}
      {profile !== undefined && diag !== null && diag.unavailable === undefined && diag.mean > 0 && (
        <div className={`callout callout--${diag.regime === 'over' ? 'crit' : 'warn'}`} style={{ marginTop: 8 }}>
          <b className={diag.regime === 'over' ? 't-crit' : 't-warn'}>
            {diag.regime === 'over'
              ? '⛔ На пике мощности НЕ хватает.'
              : '⚠ Средняя загрузка больше не индикатор.'}
          </b>
          <div className="note" style={{ marginTop: 4 }}>
            λ̄ = <b className="num">{mean.toFixed(3)}</b>, на пике{' '}
            <b className="num">{peak.toFixed(3)}</b> (×{diag.ratio.toFixed(2)}). Узкое место{' '}
            <b>{diag.bottleneck ?? '—'}</b>: ρ в среднем{' '}
            <b className="num">{diag.meanRho.toFixed(2)}</b>, на пике{' '}
            <b className="num">{diag.peakRho.toFixed(2)}</b>. Поток можно поднять до{' '}
            ×<b className="num">{headroom === Infinity ? '∞' : headroom.toFixed(2)}</b> — дальше ρ=1.
          </div>
          <div className="note" style={{ marginTop: 4 }}>
            {diag.regime === 'over'
              ? 'Очередь на пике не стабилизируется: она копится всё время, пока пик держится, поэтому хвост определяется ДЛИТЕЛЬНОСТЬЮ пика, а не свойствами системы. Средняя загрузка при этом почти не меняется — смотрите p95 прогона и запись, а не ρ. Чтобы увидеть размер эффекта на своей сети, прогоните её с профилем и без него при той же λ̄.'
              : 'Пика хватает мощности, поэтому эффект целиком уходит в хвост: средняя почти не меняется, p95 растёт заметно. Сравнивайте p95 с ровным потоком при той же λ̄, а не ρ.'}
          </div>
          {Math.abs(mean - net.source.lambda) > 0.05 * Math.max(mean, 1) && (
            <div className="note t-crit" style={{ marginTop: 4 }}>
              ⛔ Поле λ ({net.source.lambda}) расходится со средней профиля ({mean.toFixed(3)}).
              Аналитический оверлей считается по полю λ — приведите их в согласие,
              иначе эталон будет про другую систему.
            </div>
          )}
          <div className="note muted" style={{ marginTop: 4 }}>
            CV межприхода при профиле не действует: у неоднородного потока разброс задаёт
            сам λ(t).
          </div>
        </div>
      )}
    </div>
  );
}
