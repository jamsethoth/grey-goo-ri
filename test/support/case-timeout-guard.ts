// Loaded by `node --import` in every suite stage that runs tests (scripts/run-suite.ts): every module that imports
// node:test gets this one instead, whose case, suite and hook functions, the test context's own and run() throw when
// handed a timeout other than CASE_TIMEOUT_MS. So the check reads the value node:test receives, however a test wrote it
// (#600, D3 B); a name it does not export fails the importing file at load, never passes it unchecked.
import { registerHooks } from 'node:module';
import * as nodeTest from 'node:test';
import { CASE_TIMEOUT_MS } from './case-timeout.ts';

const NAMES = ['test', 'it', 'describe', 'suite', 'before', 'after', 'beforeEach', 'afterEach'] as const;
type Callable = (...args: unknown[]) => unknown;

// node:test reads its options as a copy of their own enumerable keys, so the check makes that copy once, checks it and
// hands it on: what is checked is what node:test gets, even from a getter that answers differently each time.
function checked(argument: unknown): unknown {
  if (argument === null || typeof argument !== 'object') return argument;
  const options: { timeout?: unknown } = { ...argument };
  if (options.timeout !== undefined && options.timeout !== CASE_TIMEOUT_MS)
    throw new Error(`a case timeout other than the shared CASE_TIMEOUT_MS: ${String(options.timeout)}`);
  return options;
}

// A subtest or hook declared on a test context goes through the context's prototype, patched on its first body.
const patched = new WeakSet<object>();
function patchContext(context: unknown): void {
  const prototype: Record<string, unknown> | null =
    context !== null && typeof context === 'object' ? Object.getPrototypeOf(context) : null;
  if (!prototype || patched.has(prototype)) return;
  patched.add(prototype);
  for (const name of NAMES)
    if (typeof prototype[name] === 'function') prototype[name] = wrap(prototype[name] as Callable);
}

// node:test reads a body's length to tell a done callback, so the wrapper keeps it.
function wrapBody(body: unknown): unknown {
  if (typeof body !== 'function') return body;
  if (body.length >= 2)
    return function (this: unknown, t: unknown, done: unknown) {
      patchContext(t);
      return body.call(this, t, done);
    };
  return function (this: unknown, t: unknown) {
    patchContext(t);
    return body.call(this, t);
  };
}

function wrap<F>(original: F): F {
  const wrapped = function (this: unknown, ...args: unknown[]) {
    return (original as Callable).apply(
      this,
      args.map((argument) => wrapBody(checked(argument))),
    );
  };
  for (const key of ['skip', 'todo', 'only'] as const) {
    const variant = (original as Record<string, unknown>)[key];
    if (typeof variant === 'function') (wrapped as unknown as Record<string, unknown>)[key] = wrap(variant);
  }
  return wrapped as F;
}

export const test = wrap(nodeTest.test);
export const it = wrap(nodeTest.it);
export const describe = wrap(nodeTest.describe);
export const suite = wrap(nodeTest.suite);
export const before = wrap(nodeTest.before);
export const after = wrap(nodeTest.after);
export const beforeEach = wrap(nodeTest.beforeEach);
export const afterEach = wrap(nodeTest.afterEach);
export const run = wrap(nodeTest.run);
export const { mock, snapshot } = nodeTest;
Object.assign(test, { test, it, describe, suite, before, after, beforeEach, afterEach, mock });

const self = import.meta.url;
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === 'node:test' && context.parentURL !== self
      ? { url: self, shortCircuit: true }
      : nextResolve(specifier, context),
});
