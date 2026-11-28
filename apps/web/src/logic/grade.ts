/** Journal grade of an episode (assigned by the engine itself). */
export type Journal = '🟢' | '🟡' | '🔴';

export interface EpisodeOutcome {
  /** number of failed visible runs before success */
  fails: number;
  /** whether the hidden check passed */
  hiddenPass: boolean;
  /** whether there was at least one wrong diagnosis */
  anyWrongDiagnosis: boolean;
}

/**
 * 🟢 pass on the first attempt; 🟡 pass after ≥2 fails;
 * 🔴 fail + wrong diagnosis (or never passed).
 */
export function gradeEpisode(o: EpisodeOutcome): Journal {
  if (!o.hiddenPass) return o.anyWrongDiagnosis ? '🔴' : '🟡';
  return o.fails === 0 ? '🟢' : '🟡';
}
