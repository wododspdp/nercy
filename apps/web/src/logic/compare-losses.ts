/**
 * U2-П7 (Б-823, GAPS B2B № 3, ресторана № 2): сравнение вариантов не должно «награждать» уход клиентов.
 *
 * Время прохода считается по тем, кто ДОЖДАЛСЯ, а ушедшие уменьшают и число в системе: вариант, где больше уходит, выглядит быстрее
 * (ресторан: терпение 20 мин — p95 «лучше» на 20 %, а уходит 29 %); вариант, где лид не уходит, — «хуже» (B2B: +52,7 ч,
 * потому что дожидаются те, кто раньше уходил). Как в жизни: ушедший клиент — потеря, а не «быстрое обслуживание».
 *
 * Что делается: рядом с метрикой — разница доли потерь с базой (та же парная разность по повторам и тот же вердикт
 * движка, что у `--metric lossShare`, на ТЕХ ЖЕ повторах — без нового прогона) и вердикт «с учётом ушедших»:
 *  - потери различимо и существенно (≥ LOSS_MATERIAL_PP) больше, а время «лучше» → `trade-off` (улучшение куплено уходом);
 *  - потери различимо и существенно меньше, а время «хуже» → `trade-off` (дольше, потому что дождались);
 *  - потери хуже / лучше, а по времени разницы нет (или несущественна) → вердикт по потерям: `worse` / `better`;
 *  - иначе — вердикт метрики как есть.
 * Поле `verdict` (по одной метрике) НЕ меняется — старые выходы те же; новое — `verdictWithLosses` и `loss`.
 * Правило — только для метрик «по дождавшимся» (время, число в системе, ожидание к записи); у потока, потерь и прибыли
 * ушедшие уже учтены самой метрикой.
 */

/** Допущение: существенная разница доли потерь — 1 п.п. вошедших (меньше — шум бизнеса, не решение). */
export const LOSS_MATERIAL_PP = 0.01;

/** метрики, которые уход клиентов делает «лучше» (время — по дождавшимся; число в системе — меньше людей ждёт) */
export const SURVIVOR_METRICS: ReadonlySet<string> = new Set(['leadMean', 'leadP95', 'wip', 'appointment']);
/** U3-П7 (Б-824): + время по метке выхода (`tag:<метка>:time`) — тоже по дождавшимся */
export const isSurvivorMetric = (m: string): boolean => SURVIVOR_METRICS.has(m) || (m.startsWith('tag:') && m.endsWith(':time'));

export type LossVerdict = 'better' | 'worse' | 'indistinguishable' | 'not-run';

export interface LossDelta {
  /** доля потерь варианта (среднее по повторам: не приняты + DLQ + ушли, от вошедших) */
  share: number;
  /** разница с базой (вариант − база), её 95 % ДИ — парные разности по повторам (те же, что у `--metric lossShare`) */
  diff: number;
  ciLo: number;
  ciHi: number;
  /** вердикт движка по потерям (better = теряет меньше) */
  verdict: LossVerdict;
  /** |diff| ≥ LOSS_MATERIAL_PP и вердикт различим */
  material: boolean;
}

export type VerdictWithLosses = 'better' | 'worse' | 'indistinguishable' | 'immaterial' | 'not-run' | 'trade-off';

/** Вердикт сравнения с учётом ушедших (правило — в шапке файла). */
export function verdictWithLosses(metric: string, verdict: string, loss: LossDelta | null): VerdictWithLosses {
  const v = verdict as VerdictWithLosses;
  if (!isSurvivorMetric(metric) || loss === null || !loss.material) return v;
  if (verdict === 'not-run') return v;
  if (loss.verdict === 'worse') return verdict === 'better' ? 'trade-off' : 'worse';
  if (loss.verdict === 'better') return verdict === 'worse' ? 'trade-off' : 'better';
  return v;
}

const WORD: Record<string, string> = {
  better: 'лучше', worse: 'хуже', indistinguishable: 'различить нельзя', immaterial: 'разница несущественна', 'not-run': 'не посчитано', 'trade-off': 'размен',
};
const word = (v: string): string => WORD[v] ?? v;
const pp = (x: number): string => `${(x * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1, signDisplay: 'exceptZero' }).replace('-', '−')} п.п.`;

/** Предупреждение сравнения, когда вердикт по метрике и вердикт с учётом ушедших расходятся; null — не расходятся. */
export function lossWarning(file: string, metricLabel: string, verdict: string, withLosses: VerdictWithLosses, loss: LossDelta | null): string | null {
  if (loss === null || withLosses === verdict) return null;
  const ci = `доля потерь ${pp(loss.diff)} к базе, 95 % ДИ ${pp(loss.ciLo)}…${pp(loss.ciHi)}`;
  if (withLosses === 'trade-off' && loss.verdict === 'worse') {
    return `${file}: «${metricLabel}» лучше, но уходит больше (${ci}) — улучшение куплено уходом клиентов: время считается по дождавшимся; с учётом ушедших — размен (trade-off), сравните по прибыли (--metric profit) или потерям (--metric lossShare)`;
  }
  if (withLosses === 'trade-off') {
    return `${file}: «${metricLabel}» хуже, но теряем меньше (${ci}) — дольше, потому что дожидаются те, кто раньше уходил: с учётом ушедших — размен (trade-off), а не «хуже»; сравните по прибыли (--metric profit) или потерям (--metric lossShare)`;
  }
  return `${file}: по «${metricLabel}» — ${word(verdict)}, но ${loss.verdict === 'worse' ? 'уходит больше' : 'теряем меньше'} (${ci}) — с учётом ушедших: ${word(withLosses)} (${withLosses})`;
}
