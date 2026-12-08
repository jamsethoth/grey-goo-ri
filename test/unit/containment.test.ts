import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';

const lib = new URL('../../lib/', import.meta.url);

// Whether a mention of GetLastError only prints it: kernel32.GetLastError() placed straight in a new error's message.
function printed(mention: ts.Node) {
  const call = mention.parent.parent;
  const span = call.parent;
  return (
    ts.isPropertyAccessExpression(mention.parent) &&
    ts.isCallExpression(call) &&
    ts.isTemplateSpan(span) &&
    ts.isNewExpression(span.parent.parent)
  );
}

// Each mention of GetLastError in a file's code, but its node:ffi signature, that does more than print it, as
// `path: line`.
function decisions(path: string, text: string) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const mentions = (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === 'GetLastError';
    if (mentions && !ts.isPropertyAssignment(node.parent) && !printed(node)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      found.push(`${path}: ${text.split('\n')[line]!.trim()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// The thread's error can be overwritten before gg reads it, since node:ffi reads it by a call of its own, so every
// decision rests on what the failed call itself gave (#638). A message may print it: a wrong number decides nothing.
test("no decision in lib/ rests on the thread's last error", () => {
  assert.deepEqual(decisions('sample.ts', 'const error = kernel32.GetLastError();'), [
    'sample.ts: const error = kernel32.GetLastError();',
  ]);
  assert.deepEqual(decisions('sample.ts', "if (kernel32['GetLastError']() === 5) return null;"), [
    "sample.ts: if (kernel32['GetLastError']() === 5) return null;",
  ]);
  assert.deepEqual(decisions('sample.ts', 'throw new Error(`X: win32 error ${kernel32.GetLastError()}`);'), []);
  const files = readdirSync(lib, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts'));
  assert.deepEqual(
    files.flatMap((name) => decisions(name.replaceAll('\\', '/'), readFileSync(new URL(name, lib), 'utf8'))),
    [],
  );
});
