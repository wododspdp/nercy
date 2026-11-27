/**
 * БИЗНЕС-ОПИСАНИЕ УЗЛА: правка, нормализация, готовность к выгрузке в GPI.
 *
 * ЗАМЕР ПЕРЕД ПРАВКОЙ (2026-08-12, шаг 4 связки): `BusinessInfo` заведён в
 * модели шагом 3 (`sandbox.ts`, `SandboxNet.business`), круг «сохранил →
 * загрузил» его переносит, а грепом по `apps/web/src` слово `business` не
 * встречается НИ РАЗУ ни в `SandboxPanel.tsx`, ни в `sandbox-store.ts`.
 * То есть поля есть, а заполнить их нечем: «код есть» ≠ «видно».
 *
 * Почему отдельный чистый модуль, а не пара строк в сторе. Три вещи здесь
 * решаются, и каждая — про враньё экрана, а не про удобство:
 *
 *  1. ПРИЗРАК. Запись `business['S9']` для узла, которого в сети нет, не ловит
 *     ни валидация, ни импорт (`sandbox.ts:3205` — комментарий об этом стоит у
 *     `removeStation`). Контракт с GPI — СЛИЯНИЕ по id, поэтому осиротевшая
 *     запись удержит на карте узел, которого в модели нет. Правка по
 *     несуществующему id обязана быть ОТКАЗОМ, а не молчаливым созданием.
 *  2. ПУСТАЯ СТРОКА ≠ ЗНАЧЕНИЕ. `title: ''` уедет в файл и накроет собой
 *     название, которое ведётся в GPI. Стёртое поле обязано ИСЧЕЗАТЬ из
 *     объекта, иначе слияние затрёт чужое непустым «ничем».
 *  3. НЕЗАПОЛНЕННОСТЬ ВИДНА. GPI молча подставляет «Новая функция», `stage: 0`,
 *     `cost: 0` (`app.js:619 normalizeRoadmapBuild`) — карта отрисуется и будет
 *     пустой по смыслу. Инструмент обязан назвать это ДО выгрузки, поэтому
 *     готовность считается здесь и показывается на экране.
 *
 * Тексты — НЕ физика: правка описания не меняет ни одного числа и потому не
 * инвалидирует прогон (то же решение, что у `setLabel`).
 */
import type { BusinessInfo, SandboxNet } from './sandbox.js';

/** Ключи описания, которые ведёт КОНСТРУКТОР (цена и срок постройки — за GPI). */
export type BusinessTextField = 'title' | 'branch' | 'outcome' | 'deliverable' | 'acceptance';

export const BUSINESS_TEXT_FIELDS: readonly BusinessTextField[] = [
  'title',
  'branch',
  'outcome',
  'deliverable',
  'acceptance',
];

/** Подпись поля и вопрос, на который оно отвечает (экран печатает и то, и другое). */
export const BUSINESS_FIELD_LABEL: Readonly<Record<BusinessTextField, { label: string; ask: string }>> = {
  title: { label: 'Название', ask: 'как эта работа называется на языке бизнеса, а не «S1»' },
  branch: { label: 'Направление', ask: 'к какому домену относится — группировка, которой в физике нет' },
  outcome: { label: 'Результат', ask: 'что появляется на выходе этой работы' },
  deliverable: { label: 'Что сдаётся', ask: 'что именно уходит дальше по цепочке' },
  acceptance: { label: 'Приёмка', ask: 'по какому признаку видно, что работа принята (критерий, не пожелание)' },
};

/**
 * Узлы, которым описание МОЖНО ЗАДАТЬ, — станции.
 *
 * 🔴 ДОРОГИ (Ф53) ОТСЮДА УБРАНЫ ПО НАХОДКЕ РЕВЬЮ (BLOCKER). Первая редакция их
 * включала — и получался тупик: дорога попадала в патч обязательным узлом, а
 * ввести ей описание было НЕЧЕМ (инспектор ищет станцию по `selectedId` и для
 * дороги показывает «кликни ноду», а на холст дороги вообще не выводятся).
 * Итог: сцена с плечом доставки давала на экране «⛔ без «Результата»: ROAD —
 * GPI отклонит загрузку целиком», и снять это было НЕЛЬЗЯ. Экран честно
 * называл проблему, которую пользователь не может починить, — это хуже
 * молчания.
 *
 * Теперь дорога — СКВОЗНОЙ узел выгрузки: на карту GPI она не едет, а связь
 * через неё сохраняется (`S1 → ROAD → S2` даёт `S2 requires S1`). Когда у
 * дороги появится свой экран, её вернут сюда вместе с ним, а не раньше.
 *
 * Служебные узлы (`SRC`, `SINK`, `DLQ`) и барьеры сборки описания не получают:
 * это не работа бизнеса, а границы модели и механика ожидания.
 */
export function businessNodeIds(net: SandboxNet): Set<string> {
  return new Set<string>(net.stations.map((s) => s.id));
}

/**
 * Узлы, чьё описание ОСМЫСЛЕННО, даже если задать его сейчас негде.
 *
 * Отличается от `businessNodeIds` ровно дорогами. Нужно для поиска призраков:
 * описание дороги, приехавшее из чужого файла, — не мусор, а описание узла,
 * которому пока нет экрана. Считать его призраком значило бы предложить
 * человеку удалить осмысленные данные.
 */
export function describableNodeIds(net: SandboxNet): Set<string> {
  return new Set<string>([...net.stations.map((s) => s.id), ...(net.transits ?? []).map((t) => t.id)]);
}

/** Патч описания: строка — записать, пустая строка/`undefined` — стереть поле. */
export type BusinessPatch = Partial<Record<BusinessTextField, string | undefined>> & {
  clientVisible?: boolean | undefined;
  /** шаг 4: работу делают люди — от этого зависят «ручные часы» в GPI */
  manual?: boolean | undefined;
};

/**
 * Правка описания узла. Чистая: возвращает НОВУЮ сеть, исходную не трогает.
 *
 * Бросает, если узла нет. Молчаливый `return net` был бы хуже отказа: человек
 * видит поле, печатает в него, ничего не происходит — и он не знает, что
 * инструмент его не услышал (тот же класс дефекта, что «правдоподобный экран»).
 */
export function setBusinessInfo(net: SandboxNet, id: string, patch: BusinessPatch): SandboxNet {
  if (!businessNodeIds(net).has(id)) {
    throw new Error(`описание для «${id}»: такого узла в сети нет (описание задаётся станциям)`);
  }
  const prev = net.business?.[id] ?? {};
  /*
   * 🔴 `Object.create(null)`, а не `{}` (находка ревью, LOW): у литерала
   * присваивание ключа `__proto__` МЕНЯЕТ ПРОТОТИП вместо записи поля —
   * описание молча исчезало, а экшен возвращал успех.
   */
  const next: BusinessInfo = Object.assign(Object.create(null) as BusinessInfo, prev);

  for (const key of BUSINESS_TEXT_FIELDS) {
    if (!(key in patch)) continue;
    const raw = patch[key];
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    /*
     * Пустое значение СТИРАЕТ ключ, а не пишет ''. Иначе в файл уедет
     * `title: ''`, и слияние по id накроет им название, которое ведётся в GPI:
     * пустая строка — такое же «значение», как любое другое.
     */
    if (trimmed === '') delete next[key];
    else next[key] = trimmed;
  }

  if ('clientVisible' in patch) {
    if (patch.clientVisible === undefined) delete next.clientVisible;
    else next.clientVisible = patch.clientVisible;
  }

  // тот же контракт, что у `clientVisible`: снятая галочка СТИРАЕТ ключ, а не
  // пишет false. «Не сказано» и «сказано, что не вручную» — разные состояния:
  // первое оставляет метрику пустой, второе тоже, но осознанно, и различать их
  // должен файл, а не догадка читателя
  if ('manual' in patch) {
    if (patch.manual === undefined) delete next.manual;
    else next.manual = patch.manual;
  }

  // то же основание, что и выше: `business['__proto__']` на литерале уходит в прототип
  const business: Record<string, BusinessInfo> = Object.assign(
    Object.create(null) as Record<string, BusinessInfo>,
    net.business ?? {},
  );
  // Опустевшее описание убирается целиком: пустой объект в файле неотличим от
  // «описание есть», а сеть без описаний обязана оставаться сетью без поля.
  if (Object.keys(next).length === 0) delete business[id];
  else business[id] = next;

  const out: SandboxNet = { ...net };
  if (Object.keys(business).length === 0) delete out.business;
  else out.business = business;
  return out;
}

/** Готовность ОДНОГО узла: чего не хватает, чтобы карта GPI не была пустой по смыслу. */
export interface NodeReadiness {
  id: string;
  filled: BusinessTextField[];
  missing: BusinessTextField[];
  /**
   * Видимость клиенту не задана.
   *
   * ⚠ ЗАМЕР, А НЕ ДОГАДКА: `normalizeRoadmapBuild` (`app.js:640`) пишет
   * `clientVisible: build.clientVisible !== false`, то есть НЕзаданное поле
   * становится `true` — «клиент это видит». Первая редакция экрана утверждала
   * обратное («подставит false»), и это было бы ровно то враньё, против
   * которого сделан шаг: умолчание чужой системы надо ЧИТАТЬ, а не выводить
   * из здравого смысла.
   */
  clientVisibleUnset: boolean;
}

export function nodeReadiness(net: SandboxNet, id: string): NodeReadiness {
  const info = net.business?.[id];
  const filled: BusinessTextField[] = [];
  const missing: BusinessTextField[] = [];
  for (const key of BUSINESS_TEXT_FIELDS) {
    const v = info?.[key];
    if (typeof v === 'string' && v.trim() !== '') filled.push(key);
    else missing.push(key);
  }
  return { id, filled, missing, clientVisibleUnset: info?.clientVisible === undefined };
}

/** Готовность ВСЕЙ сети к выгрузке в GPI. */
export interface NetReadiness {
  nodes: NodeReadiness[];
  /** узлы, у которых не заполнено НИЧЕГО — на карте GPI станут «Новая функция» */
  emptyNodes: string[];
  /** сколько полей заполнено из скольких возможных */
  filledFields: number;
  totalFields: number;
  /**
   * Записи описания, за которыми в сети НЕТ УЗЛА ВООБЩЕ (ни станции, ни дороги).
   * Такие приезжают только чужим файлом; своя правка их создать не может.
   */
  ghosts: string[];
}

export function netReadiness(net: SandboxNet): NetReadiness {
  const ids = [...businessNodeIds(net)];
  const nodes = ids.map((id) => nodeReadiness(net, id));
  // призрак — только то, чему в сети не соответствует НИКАКОЙ узел: описание
  // дороги узлом обеспечено, ему просто пока негде показаться
  const known = describableNodeIds(net);
  return {
    nodes,
    emptyNodes: nodes.filter((n) => n.filled.length === 0).map((n) => n.id),
    filledFields: nodes.reduce((a, n) => a + n.filled.length, 0),
    totalFields: nodes.length * BUSINESS_TEXT_FIELDS.length,
    ghosts: Object.keys(net.business ?? {}).filter((id) => !known.has(id)),
  };
}

/**
 * Строка-предупреждение перед выгрузкой — или `null`, если сказать нечего.
 *
 * Не «всё хорошо/плохо», а ЧИСЛО и ИМЕНА: сколько узлов уедут безымянными и
 * какие именно. Общая фраза «заполните описания» не позволяет решить, можно ли
 * выгружать.
 */
export function readinessWarning(net: SandboxNet): string | null {
  const r = netReadiness(net);
  const parts: string[] = [];
  if (r.ghosts.length > 0) {
    /*
     * 🔴 ФОРМУЛИРОВКА ИСПРАВЛЕНА ПО РЕВЬЮ. Было: «уедет на карту узлом, которого
     * в модели нет» — ЛОЖЬ: патч строится из узлов сети, призрака в нём нет, и на
     * слияние он не влияет никак. Инструмент отговаривал жать кнопку по
     * несуществующей причине, да ещё под знаком ⛔. Правда скромнее: это мусор в
     * модели, который при выгрузке будет ПОТЕРЯН молча.
     */
    parts.push(`описание без узла в сети: ${r.ghosts.join(', ')} — в выгрузку не попадёт и будет потеряно`);
  }
  if (r.emptyNodes.length > 0) {
    parts.push(
      `без описания ${r.emptyNodes.length} из ${r.nodes.length}: ${r.emptyNodes.join(', ')} — GPI подставит «Новая функция», stage 0, cost 0`,
    );
  }
  return parts.length === 0 ? null : parts.join('; ');
}
