/**
 * SCALE QUESTIONS. Edited by the site owner.
 *
 * Three questions plus the currency is the ceiling for a three-minute flow.
 * The answers are APPROXIMATE and labelled as such: presets, not an input
 * field. A preset is also more honest than a slider because it creates no
 * illusion of precision (a person names "47 leads" from memory anyway).
 *
 * `value` is what `logic/estimate.ts` computes with: the midpoint of the
 * preset range. The average check is given in the BASE currency (USD) and
 * converted to the selected one — otherwise three sets of presets would have
 * to be kept and synchronised by hand.
 */

export interface Preset {
  id: string;
  label: string;
  value: number;
}

export interface ScaleQuestion {
  id: 'employees' | 'leads' | 'check' | 'margin';
  title: string;
  hint: string;
  /** the check is given in the base currency and converted on screen */
  inBaseCurrency?: boolean;
  presets: readonly Preset[];
}

export const SCALE_QUESTIONS: readonly ScaleQuestion[] = [
  {
    id: 'employees',
    title: 'Сколько человек работает в компании?',
    hint: 'вместе с вами и подрядчиками на постоянной основе',
    presets: [
      { id: 'solo', label: '1–2', value: 2 },
      { id: 'small', label: '3–5', value: 4 },
      { id: 'mid', label: '6–15', value: 10 },
      { id: 'large', label: '16–40', value: 25 },
      { id: 'xl', label: 'больше 40', value: 60 },
    ],
  },
  {
    id: 'leads',
    title: 'Сколько заявок приходит в месяц?',
    hint: 'все обращения: звонки, сообщения, формы — примерно',
    presets: [
      { id: 'few', label: 'до 20', value: 12 },
      { id: 'some', label: '20–50', value: 35 },
      { id: 'many', label: '50–150', value: 100 },
      { id: 'lots', label: '150–400', value: 260 },
      { id: 'flow', label: 'больше 400', value: 600 },
    ],
  },
  {
    id: 'check',
    title: 'Средний чек сделки?',
    hint: 'примерно, по большинству заказов',
    inBaseCurrency: true,
    presets: [
      { id: 'xs', label: 'до 100', value: 60 },
      { id: 's', label: '100–500', value: 300 },
      { id: 'm', label: '500–2 000', value: 1200 },
      { id: 'l', label: '2 000–10 000', value: 5000 },
      { id: 'xl', label: 'больше 10 000', value: 20000 },
    ],
  },
  /**
   * 🔴 THE FOURTH QUESTION MATTERS MORE THAN THE OTHER THREE.
   *
   * Without it the page counted lost leads BY REVENUE: a lost deal of $1 200
   * went into the losses as $1 200. A person with fifteen years in business
   * converts that into profit instantly — "so really about five thousand, and
   * you write thirty" — and stops reading. An overstatement by a factor of
   * three to ten cost more than a fourth on-screen question does.
   *
   * The question asks for the GROSS margin (after direct order costs), not the
   * net one: an owner knows the former by heart and the latter only with an
   * accountant.
   */
  {
    id: 'margin',
    title: 'Сколько остаётся с заказа после прямых затрат?',
    hint: 'товар, материалы, работа по этому заказу — без аренды и окладов',
    presets: [
      { id: 'thin', label: 'до 15%', value: 0.1 },
      { id: 'low', label: '15–30%', value: 0.22 },
      { id: 'mid', label: '30–50%', value: 0.4 },
      { id: 'high', label: '50–70%', value: 0.6 },
      { id: 'fat', label: 'больше 70%', value: 0.8 },
    ],
  },
];

/** What is selected by default — the screen opens already meaningful. */
export const SCALE_DEFAULTS: Record<'employees' | 'leads' | 'check' | 'margin', string> = {
  employees: 'small',
  leads: 'some',
  check: 'm',
  margin: 'mid',
};
