/**
 * Б-395 (волна 2): раздел отчёта «Что изменить — рычаги модели» — ОДНА сборка на `ops report --levers` и панель
 * «Отчёт». Числа — из перебора `optimize` (карточка `leverCard`, тот же перебор, что у `ops optimize` и вкладки
 * «Решение»); здесь только раскладка в раздел и слова отказа. Ничего не пересчитывает.
 *
 * Вынесено из `cli/ops-more.ts` (`reportLeversOf`) без изменения слов: та функция пока живёт там же (её правит
 * другой поток) — замок равенства в `report-levers.test.ts` сверяет этот раздел с разделом настоящего `ops report`.
 */
import type { LeverCard } from './lever-card.js';
import type { SandboxNet } from './sandbox.js';

export const REPORT_LEVERS_TITLE = 'Что изменить — рычаги модели';
/** рычагов в модели нет — перебирать нечего (CLI: предупреждение E_LEVERS на `/model/levers`) */
export const REPORT_NO_LEVERS = 'рычагов в модели нет — задайте net.levers (правки с ценой в неделю); перебирать нечего';

export interface ReportLevers {
  title: string;
  lines: string[];
  /** карточка перебора — когда он состоялся */
  card?: LeverCard;
  /** почему данных нет (без префикса флага CLI) и где в модели — для предупреждения E_LEVERS */
  refusal?: { text: string; path?: string };
}

/**
 * Раздел по итогу перебора: `got` — то, что вернул перебор (`card` или `error`); у модели без рычагов перебор не
 * зовут вовсе (`got` не нужен).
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
