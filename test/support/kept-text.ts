// The text a cut comment left out, read as its reader does: from each file the comment names (#774 Q3 A).
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

// What the files `body` names under gg/runs/<run>/ hold, or '' when it names none. A comment shows an absolute path as
// `[local]`, so it names a file from the repository's own directory.
export function keptText(body: string, commonDir: string): string {
  const named = [...body.matchAll(/([^\s`]*)gg\/runs\/([\w-]+)\/([\w-]+(?:\.[\w-]+)*)/g)];
  return named
    .map(([path, before, run, file]) => {
      assert.equal(before, `${basename(commonDir)}/`, `a kept file is named from its repository's directory: ${path}`);
      const kept = join(commonDir, 'gg', 'runs', run!, file!);
      assert.ok(existsSync(kept), `the file a comment names is there: ${path}`);
      return readFileSync(kept, 'utf8');
    })
    .join('\n');
}
