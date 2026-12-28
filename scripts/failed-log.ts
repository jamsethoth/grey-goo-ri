// A failed CI run's log cut to what a fix needs (#782), for the CI gate (scripts/ci-gate.ts).
import { stripVTControlCharacters } from 'node:util';
import * as publicText from '../lib/public-text.ts';

// With the gate's own lines, under the 6,000 characters a Brief quotes of an output.
const LOG_LIMIT = 5000;
// Enough for a failing test's place, its name and the first lines of its error.
const REASON_MINIMUM = 300;

// The start of a text. A line that the limit cuts ends before its first slash, so no part is left of a path in it, even
// in a directory the gate does not know (#829). The character after the limit shows whether the line is whole.
const cutBeforePath = (text: string, limit: number) =>
  text.length <= limit ? text : publicText.firstCharacters(text.slice(0, limit + 1).replace(/[\\/][^\n]*$/, ''), limit);

// Each failing test's part of the summary node ends a run with, cut from its start, since the error comes before its
// stack and its values; the todo cases node lists there too are marked ⚠.
function reasons(lines: string[], limit: number) {
  const summary = lines.slice(lines.lastIndexOf('✖ failing tests:') + 1).join('\n');
  const failures = summary.split(/\n(?=test at )/).filter((part) => /^test at .*\n✖ /.test(part));
  const shown = failures.slice(0, Math.floor(limit / REASON_MINIMUM));
  const share = Math.floor(limit / shown.length) - 1;
  return shown.map((failure) => cutBeforePath(failure.trimEnd(), share)).join('\n');
}

// Each job gets an equal share: why each failing test failed, or the end of the log of a job with none or too many to
// fit one, then each job with as many of its failing tests as fit, last since every reader keeps an output's end.
// Local directories are hidden before any cut, since redaction no longer recognises a path cut short (#829).
export function failedJobs(log: string, directories: string[]) {
  const shown = publicText.publicText(stripVTControlCharacters(log), directories);
  const jobs = Map.groupBy(shown.split(/\r?\n/).filter(Boolean), (line) => line.split('\t')[0]!);
  const share = Math.floor(LOG_LIMIT / jobs.size);
  const parts = [...jobs].map(([name, logged]) => {
    // gh ends a job's name at a tab, which can stand in a path, so the name ends before its first slash.
    // Both headings and the two newlines that join the parts come out of the share first, so a long job name is cut.
    const job = cutBeforePath(
      name.split(/[\\/]/)[0]!,
      Math.max(0, Math.floor((share - 'failed job: end of the log of :\n'.length - 2) / 2)),
    );
    const room = Math.max(0, share - `end of the log of ${job}:\n`.length - 2);
    // Each line comes after its job, its step and its time, which a byte order mark precedes on a job's first line. The
    // time shows where they end, whatever tabs their names hold.
    const lines = logged.map((line) =>
      cutBeforePath(line.replace(/^(.*?\t\ufeff?\d[\d:.T-]*Z |[^\t]*\t[^\t]*\t\ufeff?)/s, ''), 300),
    );
    const tests = new Set(lines.filter((line) => line.startsWith('✖ ') && line !== '✖ failing tests:'));
    const names = cutBeforePath([`failed job: ${job}`, ...tests].join('\n'), room);
    const left = room - names.length;
    const why = reasons(lines, left);
    const end = publicText.lastLines(lines.join('\n'), left, () => '');
    return { why: why ? `failures of ${job}:\n${why}` : `end of the log of ${job}:\n${end}`, names };
  });
  return [...parts.map(({ why }) => why), ...parts.map(({ names }) => names)];
}
