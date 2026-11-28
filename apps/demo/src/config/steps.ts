/**
 * FIRST STEPS — GENERAL, WITHOUT IMPLEMENTATION DETAILS. Edited by the site owner.
 *
 * 🔴 THE CUT-OFF IS DELIBERATE. A step names a DIRECTION ("bring all requests
 * into one inbox"), not a method: no tools, no architecture, no work order.
 * The public version shows WHAT hurts; how to fix it is the subject of the
 * work for which the person presses the button at the bottom of the screen.
 *
 * A step is tied to a ZONE, not to a symptom: the result shows the steps of
 * the two or three most expensive zones, so they do not scatter into fifteen
 * items.
 */
import type { ZoneId } from './template-tree.js';

export interface FirstStep {
  zone: ZoneId;
  title: string;
  /** one sentence: what changes once the step is done */
  outcome: string;
  /**
   * THE FIRST CONCRETE ACTION — something that can be done this week by hand,
   * without us and without tools.
   *
   * 🔴 Why it exists. The earlier steps were a table of contents: "bring all
   * requests into one inbox" tells an owner with fifteen years in business
   * nothing — they know that; what they do not know is HOW. The cut-off stays
   * deliberate, but its point was chosen wrongly: by GIVING NOTHING AWAY you
   * create no sense of debt and prove no competence. One measurable action is
   * safe to give away — it still contains no architecture, tools or
   * implementation order.
   */
  firstMove: string;
}

export const FIRST_STEPS: readonly FirstStep[] = [
  {
    zone: 'attract',
    title: 'Свести все обращения в одно окно',
    outcome: 'заявка перестаёт зависеть от того, кому лично написали',
    firstMove:
      'На этой неделе: выпишите все каналы, куда к вам может прийти клиент, и напротив каждого — фамилию человека, который отвечает за ответ. Пустые строки и есть ваша утечка.',
  },
  {
    zone: 'sales',
    title: 'Задать один путь сделки с обязательными шагами',
    outcome: 'ни один клиент не остаётся без следующего касания',
    firstMove:
      'На этой неделе: возьмите двадцать последних обращений и отметьте, у скольких есть назначенная дата следующего касания. Доля без даты — это и есть доля, которую вы теряете молча.',
  },
  {
    zone: 'deliver',
    title: 'Сделать статус заказа видимым без вопросов',
    outcome: 'срыв срока виден заранее, а не по звонку клиента',
    firstMove:
      'На этой неделе: не спрашивая исполнителей, попробуйте сами назвать статус пяти текущих заказов, потом проверьте. Сколько раз ошиблись — столько раз клиент узнаёт о срыве раньше вас.',
  },
  {
    zone: 'data',
    title: 'Определить одно место, где лежат клиенты и заказы',
    outcome: 'цифры перестают расходиться между людьми и таблицами',
    firstMove:
      'На этой неделе: попросите двух разных людей назвать число заказов за прошлый месяц. Если цифры разошлись — спорить будут не они, а ваши решения на этих цифрах.',
  },
  {
    zone: 'people',
    title: 'Описать работу так, чтобы она шла и без того, кто её придумал',
    outcome: 'отпуск ключевого человека перестаёт останавливать участок',
    firstMove:
      'На этой неделе: выпишите, что встанет, если ключевой человек уйдёт в отпуск на две недели. Список из трёх и более пунктов — это не отпуск, это остановка.',
  },
  {
    zone: 'money',
    title: 'Свести деньги к заказу: оплата, долг и прибыль по каждому',
    outcome: 'видно, какие заказы зарабатывают, а на каких вы теряете',
    firstMove:
      'На этой неделе: возьмите пять закрытых заказов и посчитайте прибыль по каждому отдельно. Если хотя бы один окажется в минусе — вы продаёте его прямо сейчас.',
  },
];

/** Maximum number of steps shown. More than three is a plan, not a diagnosis. */
export const MAX_STEPS = 3;

export function stepForZone(zone: ZoneId): FirstStep | undefined {
  return FIRST_STEPS.find((s) => s.zone === zone);
}
