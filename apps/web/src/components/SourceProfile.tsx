/**
 * Ф25 в интерфейсе — редактор профиля λ(t).
 *
 * Ядро нестационарного спроса было написано, но человек до него не добирался:
 * источник в Конструкторе умел только постоянную λ, и вопрос «выдержим ли
 * утренний пик» задать было нельзя.
 *
 * Главное, что панель обязана сообщать: **средняя интенсивность прячет пик**,
 * поэтому при включённом профиле ρ перестаёт быть индикатором здоровья.
 *
 * Числа при этом СЧИТАЮТСЯ по текущей сети (`logic/peak-load.ts`), а не
 * декларируются. Два раза подряд здесь стояло зашитое утверждение о чужом
 * замере — сначала «p95 различается в 3.7–6.8 раза», потом «15.5 → 1867.7» —
 * и оба читались как факт про сеть на экране. Замеры остались в
 * `docs/plans/phase25-nonstationary.md`, где у них есть условия; на панели
 * только то, что относится к ЭТОЙ сети.
 */
import { useSandboxStore } from '../sandbox-store.js';
import { peakLoad, peakHeadroom, type PeakLoad } from '../logic/peak-load.js';
import { validateRateProfile, type RateProfile } from '@ops/core';

type Mode = 'const' | 'piecewise' | 'sinusoid';

/** Расписание «утренний пик»: спокойно → пик → спад, циклится сутками. */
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

/** Средняя λ профиля — для сверки с полем λ, которое кормит аналитику. */
function meanLambda(p: RateProfile): number {
  if (p.kind === 'sinusoid') return p.base; // среднее синуса за период = base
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
      ? profile.base + Math.abs(profile.amp) // как в peak-load: знак амплитуды не уменьшает пик
      : Math.max(...profile.steps.map((s) => s.rate));

  /*
   * Профиль сначала проверяется, и только потом диагностируется.
   *
   * 🔴 Верификатор: при amp = 9 и base = 0.8 экран одновременно показывал
   * ошибку «λ(t) уходит в минус» И диагноз «λ̄ = 0.800, на пике 9.800 (×12.25),
   * ρ на пике 9.80» — числа про систему, которой не может существовать.
   * Отказ для λ = 0 был частным случаем; проверка нужна общая, и она уже есть в
   * движке — незачем заводить вторую и расходиться с ней.
   */
  let profileError: string | null = null;
  if (profile !== undefined) {
    try {
      validateRateProfile(profile);
    } catch (e) {
      profileError = e instanceof Error ? e.message : String(e);
    }
  }

  // Режим пика считается по сети, а не декларируется текстом: при ρ на пике ≥ 1
  // это уже не «хвост подрос», а очередь, которая копится всю длительность пика.
  let diag: PeakLoad | null = null;
  let headroom = Infinity;
  try {
    if (profile !== undefined && profileError === null) {
      diag = peakLoad(net, profile);
      headroom = peakHeadroom(net);
    }
  } catch {
    /* вырожденная сеть (петля p=1) — о ней ругается валидатор Конструктора */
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
        LOW 13 (ревью): при λ = 0 диагноз рендерился с «×0.00 … поднять до ×∞» —
        текст про систему, которой нет. Валидация ловит λ > 0 отдельно, но панель
        на неё не смотрит, поэтому отказ нужен здесь же.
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
        Ф54-cls: при маршрутах по классу уравнения потока называют НЕ ТО узкое
        место (замер ревью: панель говорила FAST ρ=0.99, замер даёт FAST 0.10 и
        SLOW 0.90). Вместо вердикта — причина отказа: человек, посланный
        расшивать не тот узел, хуже человека без подсказки.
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
