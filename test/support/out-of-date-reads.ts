// GitHub answering out of date (#663): the first `stale` issue reads after gg's first label removal still show labels
// the fake no longer holds.
import * as github from '../../lib/github.ts';
import * as removalWatch from './removal-watch.ts';

type Fixture = removalWatch.Watchable & { options: { deps: { gh: github.Gh } } };

// Puts the out-of-date GitHub in the fixture's Runs and gives the watch of what gg does after the removal. The stale
// reads show the labels gg removed, or `shown` in their place when given.
export function answer(fixture: Fixture, { stale, shown }: { stale: number; shown?: string[] }) {
  const removal = { labels: [] as string[] };
  const { watched, transport } = removalWatch.watch(fixture, (removed) => (removal.labels = removed));
  fixture.options.deps.gh = github.createGh(async (args, cwd, input) => {
    const answered = await transport(args, cwd, input);
    if (!removalWatch.isIssueView(args) || watched.reads === 0 || watched.reads > stale) return answered;
    const issue = JSON.parse(answered) as { labels: { name: string }[] };
    issue.labels.push(...(shown ?? removal.labels).map((name) => ({ name })));
    return JSON.stringify(issue);
  });
  return watched;
}
