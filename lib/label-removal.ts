// The removal of a Ticket's labels by a person's gg work verb: one label update, then the wait until GitHub shows them
// gone.
import type * as clockModule from './clock.ts';
import type * as github from './github.ts';
import * as labels from './labels.ts';

interface Where {
  gh: github.Gh;
  ticket: number;
  cwd: string;
}

// Removes `names` in one label update, or throws an error ending in `kept`.
export async function remove({ gh, ticket, cwd }: Where, names: string[], kept: string): Promise<void> {
  const failures: string[] = [];
  const report = { log: (line: string) => failures.push(line), ev: () => {} };
  if (names.length && !(await gh.setLabels(ticket, { remove: names }, cwd, report)))
    throw new Error(`${failures.join('; ')}; ${kept}`);
}

// Every State, Await and Decide Label the Ticket carries, removed in one label update, as abandon, restore and resume
// leave it: each discards the Approval Request or sets it aside, so a Decide Label left on would show a Decision where
// none stands (#698); the names it removed, or an error ending in `kept` when the update fails.
export async function takeDownStopLabels(
  { gh, ticket, cwd, labelPrefix }: Where & { labelPrefix: string },
  kept: string,
): Promise<string[]> {
  const names = labels.labelsFor(labelPrefix);
  const gone = gh
    .labelNames(await gh.viewIssue(ticket, cwd))
    .filter((name) => ['state', 'await', 'decide'].includes(names.parse(name)?.family ?? ''));
  await remove({ gh, ticket, cwd }, gone, kept);
  return gone;
}

// The waits between the reads of the issue after the removal, in ms: up to 4 reads, 7 s at most (#663 Q1 A).
const WAITS = [1000, 2000, 4000];

// Returns once GitHub shows `removed` gone (#663): a gg run on an out-of-date answer would act on a label the person
// has just had gg remove. gg cannot tell that answer from a label someone set again, so both throw an error ending in
// `then`, and gg puts no label back. Confirmed once: a later read older than the one that showed them gone is not
// covered, and admission and Reconciliation read as they always have.
export async function confirmGone(
  { gh, ticket, cwd, clock }: Where & { clock: clockModule.Clock },
  removed: string[],
  then: string,
): Promise<void> {
  const shown = async () => {
    const names = gh.labelNames(await gh.viewIssue(ticket, cwd));
    return removed.filter((name) => labels.hasLabel(names, name));
  };
  let still = await shown();
  for (const wait of WAITS) {
    if (!still.length) return;
    await clock.sleep(wait);
    still = await shown();
  }
  if (!still.length) return;
  const seconds = WAITS.reduce((sum, wait) => sum + wait, 0) / 1000;
  throw new Error(
    `GitHub still shows ${still.join(', ')} on #${ticket}, ${seconds} s after gg removed it: GitHub's answer is out ` +
      `of date, or someone set the label again; ${then}`,
  );
}
