// test/helpers/ts-js-to-ts-loader.mjs — a resolve hook that lets this repo's node:test suites run the
// TS runtime sources directly (no tsc build, no node_modules in this tree): server sources import
// each other with `.js` specifiers (the tsc convention), so remap a relative `.js` specifier to the
// sibling `.ts` file when one exists. Used with Node's --experimental-transform-types (the runtime
// sources use parameter properties and other non-erasable syntax) and --experimental-sqlite.
import { existsSync } from 'node:fs';
import { dirname, resolve as pathResolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export async function resolve(specifier, context, next) {
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js')) {
    const base = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd();
    const tsPath = pathResolve(base, `${specifier.slice(0, -3)}.ts`);
    if (existsSync(tsPath)) return { url: pathToFileURL(tsPath).href, shortCircuit: true };
  }
  return next(specifier, context);
}
