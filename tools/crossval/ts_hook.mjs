/**
 * Resolver for running the engine sources directly under `node --experimental-strip-types`.
 *
 * Project packages import each other with the `.js` extension (the ESM convention for TS),
 * but the files on disk are `.ts`. Node does not do this substitution by itself.
 * The hook catches ERR_MODULE_NOT_FOUND and tries `.ts`.
 *
 * It transforms and patches NOTHING: Node strips the types itself. The engine is read
 * as is — otherwise the cross-validation would check different code than production runs.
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
