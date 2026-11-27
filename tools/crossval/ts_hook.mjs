/**
 * Резолвер для запуска исходников движка напрямую под `node --experimental-strip-types`.
 *
 * Пакеты проекта импортируют друг друга с расширением `.js` (ESM-канон для TS),
 * но физически на диске лежат `.ts`. Node сам такую подмену не делает.
 * Хук ловит ERR_MODULE_NOT_FOUND и пробует `.ts`.
 *
 * НИЧЕГО не трансформирует и не патчит: типы срезает сам Node. Движок читается
 * как есть — иначе кросс-валидация проверяла бы не тот код, что в проде.
 */
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND' && specifier.endsWith('.js')) {
      return await nextResolve(specifier.slice(0, -3) + '.ts', context);
    }
    throw err;
  }
}
