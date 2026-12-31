import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as changeClass from '../../lib/change-class.ts';

// The `change-class` Check's rule (#785): each path is in the heaviest class that takes it, or in `otherwise`'s, and
// the change is in the heaviest class of its paths. The classes are declared lightest first.
const DECLARED: changeClass.ChangeClass = {
  classes: [
    { name: 'docs', paths: ['docs/**', '*.md'] },
    { name: 'tests', paths: ['test/**'] },
    { name: 'ordinary', paths: [] },
    { name: 'risky', paths: ['lib/git*', 'test/support/git*'] },
  ],
  otherwise: 'ordinary',
};

const CHANGES: [string, string[], string][] = [
  ["one class's paths alone", ['docs/a.md', 'README.md'], 'docs'],
  ['a path no class takes', ['lib/flow.ts'], 'ordinary'],
  ['paths of two classes, the heavier first', ['test/a.test.ts', 'docs/a.md'], 'tests'],
  ['paths of two classes, the heavier last', ['docs/a.md', 'test/a.test.ts'], 'tests'],
  ['a path no class takes beside one of a lighter class', ['docs/a.md', 'lib/flow.ts'], 'ordinary'],
  ['a path no class takes beside one of a heavier class', ['lib/git.ts', 'lib/flow.ts'], 'risky'],
  ['a path two classes take', ['test/support/git.ts'], 'risky'],
  ['no path', [], 'docs'],
];
for (const [what, paths, expected] of CHANGES) {
  test(`a change of ${what} is ${expected}`, () => {
    assert.equal(changeClass.classOf(DECLARED, paths), expected);
  });
}
