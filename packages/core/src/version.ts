/**
 * Версия ФИЗИКИ движка. Поднимать при любом изменении, способном сдвинуть числа при
 * том же seed: правила маршрутизации, блокировки, порядок событий, распределения, RNG.
 *
 * Нужна для воспроизводимости выгрузок (Ф22): цифры из экспорта можно повторить только
 * зная, каким движком они посчитаны. Экспорт без версии и seed — красивый мусор.
 */
export const ENGINE_VERSION = '1.1.0';

/**
 * Канонический JSON: ключи объектов сортируются, порядок массивов сохраняется.
 * Без канонизации «разный хэш ⇒ разные эксперименты» ломалось в ОБЕ стороны:
 * физически одинаковые сети, записанные в другом порядке полей, давали разные хэши.
 */
export function canonicalJson(x: unknown): string {
  if (x === null || typeof x !== 'object') return JSON.stringify(x) ?? 'null';
  if (Array.isArray(x)) return `[${x.map(canonicalJson).join(',')}]`;
  const obj = x as Record<string, unknown>;
  const parts = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${parts.join(',')}}`;
}

/**
 * Детерминированный хэш конфигурации (FNV-1a, ДВА независимых потока → 64 бита, hex).
 * Кладётся в шапку выгрузки: два прогона с одним seed, но разным хэшем — это разные
 * эксперименты, и молча сравнивать их нельзя.
 *
 * 32 бит не хватало: перебором `serviceMean` с шагом 1e-6 (ровно тот параметрический
 * свип, ради которого хэш и нужен) коллизия находится среди 400k кандидатов, а по
 * парадоксу дней рождения 50% достигается уже на ~77k сетей.
 */
export function hashNetwork(net: unknown): string {
  const s = canonicalJson(net);
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193b; // второй поток: другое начальное значение
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
