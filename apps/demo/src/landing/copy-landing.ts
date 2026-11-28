/**
 * TEXTS OF THE LANDING SECTION — MULTILINGUAL.
 *
 * The landing page is bilingual (an RU/EN switch in the header), while the
 * diagnostic is Russian only. The section lives on the landing page, so it
 * must speak both: a Russian section on an English page reads as unfinished.
 *
 * 🔴 THE RUSSIAN SYMPTOM WORDINGS ARE NOT DUPLICATED — they are taken from
 * `config/symptoms.ts`, the only place where this text lives. A duplicate
 * would diverge from the diagnostic at the first edit, and a visitor coming
 * from the landing page would see different words about the same thing.
 *
 * ⚠ THE ENGLISH IS A DRAFT TRANSLATION, PENDING FINAL REVIEW. It is sales
 * copy, not interface labels: the meaning is preserved, the tone is still open.
 */
import { symptomById } from '../config/symptoms.js';
import { nodeById, TREE_ZONES, type FixKind } from '../config/template-tree.js';

/**
 * 🔴 THE GEORGIAN IS A DRAFT TRANSLATION, PENDING A NATIVE PROOFREAD. The
 * meaning is verified, the sales tone is not: it is sales copy, not button labels.
 */
export type Lang = 'ru' | 'en' | 'ka';

/**
 * Four symptoms for the landing page out of the fourteen in the diagnostic.
 *
 * 🔴 THESE ARE EXACTLY THE SAME FOUR PAINS THAT APPEAR AS CARDS ON THE PAGE.
 * A "Sounds familiar?" card checks its item on the map, and if the lists
 * diverge, the visitor taps a pain, the map lights up, but nothing gets
 * checked in the item list — behaviour that looks like a bug. The page defines
 * the list, but it lives here because the map takes it from here too.
 *
 * The full list of fourteen lives in the diagnostic, and the button leads to
 * it: the page must leave the feeling "this is about me", not replace the
 * full analysis.
 */
export const LANDING_SYMPTOMS: readonly string[] = [
  'chat-leads',
  'manual-report',
  'no-status',
  'bus-factor',
];

/** English wordings of the same five items. */
const SYMPTOMS_EN: Record<string, string> = {
  'chat-leads': 'Leads live in personal chats',
  'manual-report': 'The report is assembled by hand every week',
  'no-status': 'Only the person running the order knows where it is',
  'bus-factor': 'Only one person knows how this works',
  'slow-first-reply': 'Clients wait half a day for a reply',
  'owner-decides-all': 'Nothing moves without me',
  'unknown-margin': 'I see revenue, but not profit per order',
};

/** The same five items in Georgian. */
const SYMPTOMS_KA: Record<string, string> = {
  'chat-leads': 'განაცხადები მენეჯერის პირად ჩატებშია',
  'manual-report': 'ანგარიში ყოველ კვირას ხელით იკრიბება',
  'no-status': 'შეკვეთის ეტაპი მხოლოდ მის წამყვანმა იცის',
  'bus-factor': 'მხოლოდ ერთმა ადამიანმა იცის, როგორ მუშაობს ეს',
  'slow-first-reply': 'კლიენტი პასუხს ნახევარ დღეს ელოდება',
  'owner-decides-all': 'ჩემს გარეშე არაფერი მოძრაობს',
  'unknown-margin': 'ბრუნვას ვხედავ, მოგებას შეკვეთაზე — არა',
};

export function symptomTitle(id: string, lang: Lang): string {
  if (lang === 'en') return SYMPTOMS_EN[id] ?? id;
  if (lang === 'ka') return SYMPTOMS_KA[id] ?? SYMPTOMS_EN[id] ?? id;
  return symptomById(id)?.title ?? id;
}

/**
 * 🔴 THE MAP IS MULTILINGUAL TOO. Measured on the live page: chips and the
 * breakdown switched language, while zone labels and node names stayed
 * Russian — they come from the diagnostic's config, which is monolingual. The
 * Cyrillic lock missed it because it looked at the chips and the breakdown,
 * not at the map itself.
 */
const ZONES_EN: Record<string, string> = {
  attract: 'Acquisition',
  sales: 'Sales',
  deliver: 'Delivery',
  money: 'Money',
  people: 'People and rules',
  data: 'Data and records',
};

const NODES_EN: Record<string, string> = {
  traffic: 'Incoming requests',
  channels: 'Channels',
  firstreply: 'First reply',
  qualify: 'Qualification',
  offer: 'Proposal',
  deal: 'Deal',
  assign: 'Task assignment',
  progress: 'Work progress',
  accept: 'Acceptance',
  cash: 'Payments',
  debts: 'Receivables',
  margin: 'Profit per order',
  roles: 'Roles',
  rules: 'Playbooks',
  control: 'Decisions',
  base: 'Single database',
  docs: 'Documents',
  report: 'Reporting',
};

/** State levels — the same four as on the diagnostic's map. */
const PAIN_EN: readonly string[] = ['calm', 'pulled along', 'losing noticeably', 'losing the most'];

const ZONES_KA: Record<string, string> = {
  attract: 'მოზიდვა',
  sales: 'გაყიდვები',
  deliver: 'შესრულება',
  money: 'ფინანსები',
  people: 'ხალხი და წესები',
  data: 'მონაცემები და აღრიცხვა',
};

const NODES_KA: Record<string, string> = {
  traffic: 'განაცხადების ნაკადი',
  channels: 'წყაროები',
  firstreply: 'პირველი პასუხი',
  qualify: 'კვალიფიკაცია',
  offer: 'შეთავაზება',
  deal: 'გარიგება',
  assign: 'ამოცანების დასმა',
  progress: 'სამუშაოს მსვლელობა',
  accept: 'მიღება-ჩაბარება',
  cash: 'გადახდები',
  debts: 'დებიტორული დავალიანება',
  margin: 'მოგება შეკვეთაზე',
  roles: 'როლები',
  rules: 'რეგლამენტები',
  control: 'გადაწყვეტილებები',
  base: 'ერთიანი ბაზა',
  docs: 'დოკუმენტები',
  report: 'ანგარიშგება',
};

const PAIN_KA: readonly string[] = ['მშვიდად', 'გადაბმულია', 'იკარგება', 'ყველაზე მეტად იკარგება'];

export function zoneTitle(id: string, lang: Lang): string {
  if (lang === 'en') return ZONES_EN[id] ?? id;
  if (lang === 'ka') return ZONES_KA[id] ?? ZONES_EN[id] ?? id;
  return TREE_ZONES.find((z) => z.id === id)?.title ?? id;
}

export function nodeTitle(id: string, lang: Lang): string {
  if (lang === 'en') return NODES_EN[id] ?? id;
  if (lang === 'ka') return NODES_KA[id] ?? NODES_EN[id] ?? id;
  return nodeById(id)?.title ?? id;
}

export function painLabel(pain: number, lang: Lang, ruLabel: string): string {
  if (lang === 'en') return PAIN_EN[pain] ?? PAIN_EN[0]!;
  if (lang === 'ka') return PAIN_KA[pain] ?? PAIN_KA[0]!;
  return ruLabel;
}


/**
 * THE MEANING OF A PAIN AND THE ROLE OF A NODE IN THREE LANGUAGES.
 *
 * 🔴 Both texts used to be shown in Russian ONLY: below the map a Russian
 * reader saw "why this is costly", while English and Georgian readers saw the
 * bare heading they had just tapped. The interface still looked functional,
 * i.e. the page silently gave two languages out of three half of the meaning.
 *
 * The Russian texts are not duplicated — they live in the diagnostic's config
 * (`symptoms.ts`, `template-tree.ts`) and are taken from there. Only the
 * translations are here.
 */
const MEANING_SHORT: Record<Lang, Record<string, string>> = {
  ru: {},
  en: {
    'chat-leads': 'A message in a personal chat is seen only by the person it was sent to — it never reaches the shared count.',
    'manual-report': 'A hand-made report is paid hours repeated every week, and numbers that age before anyone reads them.',
    'bus-factor': 'When only one person knows how it works, the process stops the moment they are away.',
    'slow-first-reply': 'While the client waits, they are choosing someone else — the answer arrives after the decision.',
    'lost-followup': 'A client who went quiet is not a refusal, it is an order nobody came back to.',
    'no-single-base': 'When the client lives in three places at once, every question about them costs a search.',
    'manual-docs': 'Documents typed by hand are both the hours and the mistakes that surface at the worst moment.',
    'no-status': 'If the stage is known only to the person running the order, everyone else asks — and waits.',
    'rework': 'Work done twice is paid twice, and the second time nobody is glad about it.',
    'late-payments': 'Money already earned but not collected is your working capital sitting in someone else’s account.',
    'owner-decides-all': 'When nothing moves without you, the business grows only as fast as your calendar.',
    'unknown-margin': 'Revenue without profit per order means you cannot tell which work is worth taking.',
    'no-onboarding': 'A newcomer taught by asking around takes months of someone else’s time to become useful.',
    'ad-hoc-pricing': 'Pricing invented per request is a lottery: the same job costs differently depending on who quoted it.',
  },
  ka: {
    'chat-leads': 'პირად ჩატში მიღებულ შეტყობინებას მხოლოდ ის ხედავს, ვისაც მისწერეს — საერთო აღრიცხვაში ის არ ხვდება.',
    'manual-report': 'ხელით აწყობილი ანგარიში — ეს ყოველკვირეულად გამეორებული ანაზღაურებადი საათებია და ციფრები, რომლებიც წაკითხვამდე ძველდება.',
    'bus-factor': 'როცა მხოლოდ ერთმა ადამიანმა იცის, როგორ მუშაობს, პროცესი ჩერდება მისი არყოფნისთანავე.',
    'slow-first-reply': 'სანამ კლიენტი ელოდება, ის სხვას ირჩევს — პასუხი გადაწყვეტილების შემდეგ მოდის.',
    'lost-followup': 'გაჩუმებული კლიენტი უარი არ არის — ეს შეკვეთაა, რომელსაც აღარავინ დაუბრუნდა.',
    'no-single-base': 'როცა კლიენტი ერთდროულად სამ ადგილას ცხოვრობს, მასზე ყოველი კითხვა ძებნად ჯდება.',
    'manual-docs': 'ხელით აკრეფილი დოკუმენტები — ეს საათებიცაა და შეცდომებიც, რომლებიც ყველაზე ცუდ მომენტში იჩენს თავს.',
    'no-status': 'თუ ეტაპი მხოლოდ შეკვეთის წამყვანმა იცის, დანარჩენები კითხულობენ — და ელოდებიან.',
    'rework': 'ორჯერ გაკეთებული სამუშაო ორჯერ ანაზღაურდება, და მეორედ ამას აღარავინ ხარობს.',
    'late-payments': 'უკვე გამომუშავებული, მაგრამ აუღებელი ფული — ეს თქვენი საბრუნავი კაპიტალია სხვის ანგარიშზე.',
    'owner-decides-all': 'როცა თქვენ გარეშე არაფერი მოძრაობს, ბიზნესი მხოლოდ თქვენი კალენდრის სისწრაფით იზრდება.',
    'unknown-margin': 'ბრუნვა შეკვეთაზე მოგების გარეშე ნიშნავს, რომ ვერ ხვდებით, რომელი სამუშაოა აღების ღირსი.',
    'no-onboarding': 'ახალბედა, რომელსაც კითხვებით ასწავლიან, სასარგებლო რომ გახდეს, სხვისი დროის თვეებს ითხოვს.',
    'ad-hoc-pricing': 'ყოველ მოთხოვნაზე თავიდან გამოთვლილი ფასი ლატარიაა: ერთი და იგივე სამუშაო სხვადასხვა ფასად ჯდება.',
  },
};

const ROLE_TEXT: Record<Lang, Record<string, string>> = {
  ru: {},
  en: {
    'traffic': 'where enquiries land and what happens to them in the first minutes',
    'channels': 'where clients come from and what each source costs',
    'firstreply': 'how long the client waits for an answer and who answers',
    'qualify': 'separates the clients you fit from the rest',
    'offer': 'the quote, the proposal, the negotiation',
    'deal': 'the agreement, the payment, the handover into work',
    'assign': 'who does what on a given order',
    'progress': 'how the work moves and where it stands',
    'accept': 'how work is handed over and accepted',
    'cash': 'money in and money out, and when',
    'debts': 'what clients still owe you and for how long',
    'margin': 'what is actually left from an order after direct costs',
    'roles': 'who is responsible for what',
    'rules': 'how repeated work is done without asking every time',
    'control': 'who decides and how fast',
    'base': 'where client and order data actually lives',
    'docs': 'how contracts, invoices and acts get produced',
    'report': 'what the owner sees about the business and how often',
  },
  ka: {
    'traffic': 'სად ხვდება მოთხოვნები და რა ემართებათ პირველ წუთებში',
    'channels': 'საიდან მოდიან კლიენტები და რა ღირს თითოეული წყარო',
    'firstreply': 'რამდენ ხანს ელოდება კლიენტი პასუხს და ვინ პასუხობს',
    'qualify': 'გამოყოფს კლიენტებს, რომლებსაც უხდებით, დანარჩენებისგან',
    'offer': 'გათვლა, კომერციული შეთავაზება, მოლაპარაკება',
    'deal': 'შეთანხმება, გადახდა, სამუშაოში გადაცემა',
    'assign': 'ვინ რას აკეთებს კონკრეტულ შეკვეთაზე',
    'progress': 'როგორ მიდის სამუშაო და რა ეტაპზეა',
    'accept': 'როგორ ბარდება და მიიღება სამუშაო',
    'cash': 'ფულის შემოსვლა და გასვლა და როდის',
    'debts': 'რა აქვთ კლიენტებს დავალიანება და რამდენი ხანია',
    'margin': 'რა რჩება რეალურად შეკვეთიდან პირდაპირი ხარჯების შემდეგ',
    'roles': 'ვინ რაზეა პასუხისმგებელი',
    'rules': 'როგორ კეთდება განმეორებადი სამუშაო ყოველ ჯერზე კითხვის გარეშე',
    'control': 'ვინ იღებს გადაწყვეტილებას და რამდენად სწრაფად',
    'base': 'სად ინახება რეალურად კლიენტისა და შეკვეთის მონაცემები',
    'docs': 'როგორ მზადდება ხელშეკრულებები, ანგარიშ-ფაქტურები და აქტები',
    'report': 'რას ხედავს მფლობელი ბიზნესზე და რამდენად ხშირად',
  },
};

/** Short meaning of a pain: one phrase below the map. Empty means there is nothing to show. */
export function painMeaning(id: string, lang: Lang): string {
  if (lang === 'ru') return первоеПредложение(symptomById(id)?.meaning ?? '');
  return MEANING_SHORT[lang][id] ?? '';
}

/** What the node does in the business. */
export function nodeRole(id: string, lang: Lang): string {
  if (lang === 'ru') return nodeById(id)?.role ?? '';
  return ROLE_TEXT[lang][id] ?? '';
}

/** First sentence: in the config `meaning` is a paragraph, while a single line is needed below the map. */
function первоеПредложение(text: string): string {
  const конец = text.search(/[.!?](\s|$)/);
  return конец < 0 ? text : text.slice(0, конец + 1);
}

export interface FixCopy {
  title: string;
  hint: string;
}

/** Labels of the "who fixes it" levels — the reason the section is on the landing page at all. */
export const FIX_COPY: Record<Lang, Record<FixKind, FixCopy>> = {
  ru: {
    self: { title: 'Сделаете сами', hint: 'договорённость и порядок работы — инструмент не нужен' },
    setup: { title: 'Настройка', hint: 'готовые инструменты, собранные под вас' },
    build: { title: 'Нужна разработка', hint: 'готовой коробки под это нет' },
  },
  en: {
    self: { title: 'You can fix this', hint: 'an agreement and a working order — no tooling needed' },
    setup: { title: 'Setup', hint: 'off-the-shelf tools, configured for you' },
    build: { title: 'Needs engineering', hint: 'no ready-made box does this' },
  },
  ka: {
    self: { title: 'თავად გაასწორებთ', hint: 'შეთანხმება და სამუშაო წესრიგი — ინსტრუმენტი არ სჭირდება' },
    setup: { title: 'დაყენება', hint: 'მზა ინსტრუმენტები, თქვენზე მორგებული' },
    build: { title: 'საჭიროა დამუშავება', hint: 'მზა გადაწყვეტა ამისთვის არ არსებობს' },
  },
};

/**
 * PLURAL FORMS BY NUMBER. The summary below the map prints live numbers, and
 * a wrong grammatical form after a number is not a style nitpick: the line
 * sits exactly where the visitor decides whether to trust the rest. English
 * only needs an `s`, Georgian does not change the form at all.
 */
export function plural(n: number, formsRu: readonly [string, string, string]): string {
  const сто = Math.abs(n) % 100;
  const десять = сто % 10;
  if (сто > 10 && сто < 20) return formsRu[2];
  if (десять > 1 && десять < 5) return formsRu[1];
  if (десять === 1) return formsRu[0];
  return formsRu[2];
}

export interface LandingCopy {
  eyebrow: string;
  title: string;
  hint: string;
  empty: string;
  affected: (n: number, total: number) => string;
  mixTitle: string;
  ctaFull: string;
  ctaTalk: string;
  disclaimer: string;
  /** one pain: how many nodes in how many zones it affects */
  reachOne: (nodes: number, zones: number) => string;
  /** several: the running tally of the selection */
  reachMany: (pains: number, nodes: number, zones: number) => string;
  /** a whole zone — arrival via `?zone=` */
  zoneLine: (zone: string, nodes: number) => string;
  /** the button when the visitor came from a video link with one pain */
  ctaDeep: string;
  /** the button when the visitor has picked two or more */
  ctaMap: string;
  /** the collapsed tail of the legend */
  more: (n: number) => string;
}

export const LANDING_COPY: Record<Lang, LandingCopy> = {
  ru: {
    eyebrow: 'Операционная карта',
    title: 'Посмотрите, где у вас теряется',
    hint: 'Ничего не отправляется: считает ваш браузер.',
    empty: 'Отметьте пункт — карта покажет, куда это тянется',
    affected: (n, total) => `задето участков: ${n} из ${total}`,
    mixTitle: 'Кто это чинит',
    ctaFull: 'Полная диагностика',
    ctaTalk: 'Обсудить задачу',
    disclaimer: 'Оценка типовая. На разборе становится точной: у вашего бизнеса участок может оказаться проще или сложнее.',
    reachOne: (nodes, zones) =>
      `Задевает ${nodes} ${plural(nodes, ['участок', 'участка', 'участков'])} в ${zones} ${plural(zones, ['зоне', 'зонах', 'зонах'])}`,
    reachMany: (pains, nodes, zones) =>
      `выбрано ${pains} ${plural(pains, ['боль', 'боли', 'болей'])} · задето ${nodes} ${plural(nodes, ['участок', 'участка', 'участков'])} · ${zones} ${plural(zones, ['зона', 'зоны', 'зон'])}`,
    zoneLine: (zone, nodes) =>
      `Зона «${zone}» — ${nodes} ${plural(nodes, ['участок', 'участка', 'участков'])}`,
    ctaDeep: 'Проверить остальные участки — в диагносте',
    ctaMap: 'Получить карту своего бизнеса → диагност',
    more: (n) => `ещё ${n} ${plural(n, ['участок', 'участка', 'участков'])}`,
  },
  en: {
    eyebrow: 'Operations map',
    title: 'See where it leaks',
    hint: 'Nothing is sent: your browser does the maths.',
    empty: 'Tick an item — the map will show what it pulls',
    affected: (n, total) => `parts affected: ${n} of ${total}`,
    mixTitle: 'Who fixes this',
    ctaFull: 'Full diagnostic',
    ctaTalk: 'Talk to us',
    disclaimer: 'A typical estimate. It gets precise in a walkthrough: in your business a part may be simpler or harder.',
    reachOne: (nodes, zones) =>
      `Touches ${nodes} part${nodes === 1 ? '' : 's'} across ${zones} zone${zones === 1 ? '' : 's'}`,
    reachMany: (pains, nodes, zones) =>
      `${pains} pain${pains === 1 ? '' : 's'} picked · ${nodes} part${nodes === 1 ? '' : 's'} affected · ${zones} zone${zones === 1 ? '' : 's'}`,
    zoneLine: (zone, nodes) => `Zone “${zone}” — ${nodes} part${nodes === 1 ? '' : 's'}`,
    ctaDeep: 'Check the rest in the diagnostic',
    ctaMap: 'Get the map of your business → diagnostic',
    more: (n) => `${n} more part${n === 1 ? '' : 's'}`,
  },
  ka: {
    eyebrow: 'ოპერაციული რუკა',
    title: 'ნახეთ, სად იკარგება',
    hint: 'არაფერი იგზავნება: ითვლის თქვენი ბრაუზერი.',
    empty: 'მონიშნეთ პუნქტი — რუკა აჩვენებს, რას ეხება',
    affected: (n, total) => `დაზარალებული უბანი: ${n} / ${total}`,
    mixTitle: 'ვინ ასწორებს',
    ctaFull: 'სრული დიაგნოსტიკა',
    ctaTalk: 'ამოცანის განხილვა',
    disclaimer: 'შეფასება ტიპურია. განხილვისას ზუსტდება: თქვენს ბიზნესში უბანი შეიძლება უფრო მარტივი ან რთული აღმოჩნდეს.',
    reachOne: (nodes, zones) => `ეხება ${nodes} უბანს ${zones} ზონაში`,
    reachMany: (pains, nodes, zones) => `არჩეულია ${pains} · დაზარალებულია ${nodes} უბანი · ${zones} ზონა`,
    zoneLine: (zone, nodes) => `ზონა „${zone}“ — ${nodes} უბანი`,
    ctaDeep: 'შეამოწმეთ დანარჩენი — დიაგნოსტიკაში',
    ctaMap: 'მიიღეთ თქვენი ბიზნესის რუკა → დიაგნოსტიკა',
    more: (n) => `კიდევ ${n} უბანი`,
  },
};
