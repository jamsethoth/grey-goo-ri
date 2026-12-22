// What gg does after its first label removal from now on: each wait it sleeps on the fake clock, and how many times it
// reads the issue.
import * as fakeGh from './fake-gh.ts';
import type * as runFixture from './run-fixture.ts';

// What the watch reads of a fixture, which the golden fixture has too.
export type Watchable = Pick<runFixture.RunFixture, 'gh'> & { clock: Pick<runFixture.RunFixture['clock'], 'sleep'> };

export const isIssueView = (args: string[]) => args[0] === 'issue' && args[1] === 'view';
const isRemoval = (args: string[]) => args[0] === 'issue' && args[1] === 'edit' && args.includes('--remove-label');

// The watch and the transport that feeds it, for `github.createGh`. `afterRemoval` runs once, right after that removal
// lands, with the labels it removed.
export function watch(fixture: Watchable, afterRemoval: (removed: string[]) => void = () => {}) {
  const watched = { waits: [] as number[], reads: 0, removed: false };
  const { sleep } = fixture.clock;
  fixture.clock.sleep = (ms) => {
    watched.waits.push(ms);
    return sleep(ms);
  };
  const transport = fakeGh.ghThrough(fixture.gh, async ({ args }, next) => {
    if (watched.removed && isIssueView(args)) watched.reads += 1;
    const answered = await next();
    if (!watched.removed && isRemoval(args)) {
      watched.removed = true;
      afterRemoval(args.filter((_, index) => args[index - 1] === '--remove-label'));
    }
    return answered;
  });
  return { watched, transport };
}
