// A failed CI run's log cut to what a fix needs (#782), for the CI gate (scripts/ci-gate.ts).
import * as publicText from '../lib/public-text.ts';

// With the gate's own lines, under the 6,000 characters a Brief quotes of an output.
const LOG_LIMIT = 5000;
// Enough for a failing test's place, its name and the first lines of its error.
const REASON_MINIMUM = 300;

// Each failing test's part of the summary node ends a run with, cut from its start, since the error comes before its
// stack and its values; the todo cases node lists there too are marked ⚠.
function reasons(lines: string[], limit: number) {
  const summary = lines.slice(lines.lastIndexOf('✖ failing tests:') + 1).join('\n');
  const failures = summary.split(/\n(?=test at )/).filter((part) => /^test at .*\n✖ /.test(part));
  const shown = failures.slice(0, Math.floor(limit / REASON_MINIMUM));
  const share = Math.floor(limit / shown.length) - 1;
  return shown.map((failure) => publicText.firstCharacters(failure.trimEnd(), share)).join('\n');
}

// Each job gets an equal share: why each failing test failed, or the end of the log of a job with none, then each job
// with as many of its failing tests as fit, last since every reader keeps an output's end.
export function failedJobs(log: string, _directories: string[]) {
  const jobs = Map.groupBy(log.split('\n').filter(Boolean), (line) => line.split('\t')[0]!);
  const share = Math.floor(LOG_LIMIT / jobs.size);
  const parts = [...jobs].map(([job, logged]) => {
    // Each line comes after its job, its step and its time, which a byte order mark precedes on a job's first line.
    const lines = logged.map((line) => line.replace(/^[^\t]*\t[^\t]*\t\ufeff?(\d[\d:.T-]*Z )?/, '').slice(0, 300));
    const tests = new Set(lines.filter((line) => line.startsWith('✖ ') && line !== '✖ failing tests:'));
    const names = publicText.firstCharacters([`failed job: ${job}`, ...tests].join('\n'), share);
    const why = reasons(lines, share - names.length);
    const end = publicText.lastLines(lines.join('\n'), share - names.length, () => '');
    return { why: why ? `failures of ${job}:\n${why}` : `end of the log of ${job}:\n${end}`, names };
  });
  return [...parts.map(({ why }) => why), ...parts.map(({ names }) => names)];
}
