/**
 * ANIMATION TIMINGS. Edited by the site owner — the screen is recorded on
 * video, and the rhythm is tuned for the edit, not for the code.
 *
 * All values are in milliseconds. With `prefers-reduced-motion: reduce` the
 * animation is not "sped up" but turned off: the map is shown in its final
 * state at once (motion is not the only carrier of meaning; colour and glyph
 * remain).
 */
export const MOTION = {
  /** pause before the first affected node lights up */
  cascadeStart: 400,
  /** cascade step: a node → what it drags along. Target: 0.4–0.7 s */
  cascadeStep: 550,
  /** stagger within one step, so that nodes do not light up all at once */
  cascadeStagger: 120,
  /** duration of lighting up one node */
  nodeIgnite: 420,
  /** switch between "as is" ↔ "as it could be". Target: 1–2 s */
  compareSwitch: 1200,
  /** reveal of the large number on the result screen */
  heroReveal: 700,
} as const;
