/** Журнальная оценка эпизода (движок ставит сам). */
export type Journal = '🟢' | '🟡' | '🔴';

export interface EpisodeOutcome {
  /** число проваленных visible-прогонов до успеха */
  fails: number;
  /** прошёл ли hidden-зачёт */
  hiddenPass: boolean;
  /** был ли хоть один неверный диагноз */
  anyWrongDiagnosis: boolean;
}

/**
 * 🟢 pass с первой попытки; 🟡 pass после ≥2 фейлов;
 * 🔴 fail + неверный диагноз (или так и не сдал).
 */
export function gradeEpisode(o: EpisodeOutcome): Journal {
  if (!o.hiddenPass) return o.anyWrongDiagnosis ? '🔴' : '🟡';
  return o.fails === 0 ? '🟢' : '🟡';
}
