import { test } from 'node:test';
import assert from 'node:assert/strict';

test('a name with no double quote, backslash or control character is quoted as itself (#687)', async () => {
  const codeSpan = await import('../../lib/code-span.ts');
  assert.equal(codeSpan.quote('lib/a.ts'), 'lib/a.ts');
  assert.equal(codeSpan.quote('café notes.txt'), 'café notes.txt');
  assert.equal(codeSpan.quote(' both spaces '), ' both spaces ');
  assert.equal(codeSpan.quote('*bold*_it_.txt'), '*bold*_it_.txt');
  assert.equal(codeSpan.quote('has`tick.txt'), 'has`tick.txt');
});

test('a name holding a line ending is quoted on one line, as git quotes it (#687)', async () => {
  const codeSpan = await import('../../lib/code-span.ts');
  assert.equal(codeSpan.quote('x\n# injected heading'), '"x\\n# injected heading"');
  assert.equal(codeSpan.quote('a\r\nb.txt'), '"a\\r\\nb.txt"');
});

// git's quote_c_style with core.quotePath=false: a letter for the seven named controls, three octal digits otherwise.
test("a name holding a double quote, a backslash or a control character takes git's escapes (#687)", async () => {
  const codeSpan = await import('../../lib/code-span.ts');
  assert.equal(codeSpan.quote('say "hi".txt'), '"say \\"hi\\".txt"');
  assert.equal(codeSpan.quote('back\\slash'), '"back\\\\slash"');
  assert.equal(codeSpan.quote('\x07\b\t\n\v\f\r'), '"\\a\\b\\t\\n\\v\\f\\r"');
  assert.equal(codeSpan.quote('a\x01b\x1bc\x7fd'), '"a\\001b\\033c\\177d"');
  assert.equal(codeSpan.quote('café\tnotes'), '"café\\tnotes"', 'non-ASCII stays as it is');
});

test('a plain text is a code span fenced by one backtick (#687)', async () => {
  const codeSpan = await import('../../lib/code-span.ts');
  assert.equal(codeSpan.span('lib/a.ts'), '`lib/a.ts`');
  assert.equal(codeSpan.span('*bold*_it_.txt'), '`*bold*_it_.txt`');
});

// CommonMark ends a code span at a backtick run as long as its fence.
test('a text holding backticks is one code span, its fence longer than any run in it (#687)', async () => {
  const codeSpan = await import('../../lib/code-span.ts');
  assert.equal(codeSpan.span('has`tick.txt'), '`` has`tick.txt ``');
  assert.equal(codeSpan.span('two``ticks`.txt'), '``` two``ticks`.txt ```');
  assert.equal(codeSpan.span('`edge`'), '`` `edge` ``');
});

// CommonMark strips one space from each end of a span whose text starts and ends with one.
test('a text that starts and ends with a space keeps both in its code span (#687)', async () => {
  const codeSpan = await import('../../lib/code-span.ts');
  assert.equal(codeSpan.span(' both spaces '), '`  both spaces  `');
});

// CommonMark strips no space from a span whose text is spaces only, so padding one would add two spaces to the name.
test('a text of spaces only is a code span with no padding (#687)', async () => {
  const codeSpan = await import('../../lib/code-span.ts');
  assert.equal(codeSpan.span(' '), '` `', 'a one-space name');
  assert.equal(codeSpan.span('   '), '`   `', 'a three-space name');
});
