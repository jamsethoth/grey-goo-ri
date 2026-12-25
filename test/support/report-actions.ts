// Each Action a Terminal's report may make, as docs/interfaces/events.md lists them: resolve is gg work done's, the
// rest a stop's.
import { readFileSync } from 'node:fs';

export const REPORT_ACTIONS = /^```text list:report-actions\n([\s\S]*?)^```$/m
  .exec(readFileSync(new URL('../../docs/interfaces/events.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n'))![1]!
  .split('\n')
  .filter(Boolean);
