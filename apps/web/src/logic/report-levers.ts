/**
 * The report section "What to change — model levers" — ONE builder for `ops report --levers` and the
 * Report panel. Numbers come from the `optimize` search (the `leverCard` card, the same search as `ops optimize` and the
 * Decision tab); here there is only the layout into a section and the refusal wording. Nothing is recomputed.
 *
 * Extracted from `cli/ops-more.ts` (`reportLeversOf`) without changing the wording: that function still lives there
 * too — an equality lock in `report-levers.test.ts` checks this section against the section of the real `ops report`.
 */
import type { LeverCard } from './lever-card.js';
import type { SandboxNet } from './sandbox.js';

export const REPORT_LEVERS_TITLE = 'Что изменить — рычаги модели';
/** the model has no levers — nothing to search (CLI: warning E_LEVERS at `/model/levers`) */
export const REPORT_NO_LEVERS = 'рычагов в модели нет — задайте net.levers (правки с ценой в неделю); перебирать нечего';

export interface ReportLevers {
  title: string;
  lines: string[];
  /** the search card — when the search took place */
  card?: LeverCard;
  /** why there is no data (without the CLI flag prefix) and where in the model — for the E_LEVERS warning */
  refusal?: { text: string; path?: string };
}

/**
 * The section for a search outcome: `got` is what the search returned (`card` or `error`); for a model without levers the search is not
 * called at all (`got` is not needed).
 */
export function reportLeversSection(net: Pick<SandboxNet, 'levers'>, got: { card?: LeverCard; error?: string } | null): ReportLevers {
  const title = REPORT_LEVERS_TITLE;
  if ((net.levers ?? []).length === 0) {
    return { title, lines: [`Нет данных: ${REPORT_NO_LEVERS}`], refusal: { text: REPORT_NO_LEVERS, path: '/model/levers' } };
  }
  if (got?.card === undefined) {
    const t = `перебор рычагов отказан: ${got?.error ?? ''}`;
    return { title, lines: [`Нет данных: ${t}`], refusal: { text: t } };
  }
  return { title: got.card.title, lines: [got.card.verdict, ...got.card.lines], card: got.card };
}
