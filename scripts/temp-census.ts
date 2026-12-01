// The launcher's temp census, for scripts/run-suite.ts alone: what a stage left in the temp directory its steps ran
// with (docs/testing.md, The temp census).
import { readdirSync, rmSync } from 'node:fs';

// What a stage left in its private temp directory, named, then removed with the directory. node keeps its compile cache
// there on purpose when a step enables it, as Prettier, ESLint and tsc do.
export function tempCensus(directory: string): { failed: boolean; report: string } {
  let left: string[] = [];
  try {
    left = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => !(entry.name === 'node-compile-cache' && entry.isDirectory()))
      .map((entry) => `  ${entry.name}${entry.isDirectory() ? '/' : ''}`)
      .sort();
    // A process the census just ended can hold its files for a moment on Windows.
    rmSync(directory, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
    if (!left.length) return { failed: false, report: 'temp census: nothing left' };
    const report = `temp census: this stage left ${left.length} in its temp directory, now removed;`;
    return { failed: true, report: `${report} a case removes what it makes:\n${left.join('\n')}` };
  } catch (err) {
    const named = left.length ? `\n${left.join('\n')}` : '';
    const report = `temp census: ${directory} not read or not removed: ${(err as Error).message}`;
    return { failed: true, report: `${report}${named}` };
  }
}
