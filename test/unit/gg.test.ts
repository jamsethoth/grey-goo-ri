import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The functions under gg run and gg work, whose work is saved, so they write their lines as they are (#720 D5 A), and
// printWhole, the one write of text kept nowhere else, which notices a write a file cut short (#740).
const MAY_WRITE = new Set(['runTickets', 'approveCommand', 'workCommand', 'printWhole']);

// Each standard-output write in `source`, as the top-level declaration holding it and its line.
function stdoutWrites(source: string) {
  let holder = '';
  return source.split('\n').flatMap((line, index) => {
    holder = /^(?:export )?(?:async )?(?:function|const) (\w+)/.exec(line)?.[1] ?? holder;
    return line.includes('process.stdout.write(') ? [`${holder}:${index + 1}`] : [];
  });
}

test('every standard-output write in bin/gg.ts is under gg run or gg work, or goes through printWhole', () => {
  const source = readFileSync(new URL('../../bin/gg.ts', import.meta.url), 'utf8');
  const writes = stdoutWrites(source);

  assert.ok(writes.length > 0, 'the writes are found');
  assert.deepEqual(
    writes.filter((write) => !MAY_WRITE.has(write.split(':')[0]!)),
    [],
  );
  assert.ok(
    writes.some((write) => write.startsWith('printWhole:')),
    'printWhole writes',
  );
});
