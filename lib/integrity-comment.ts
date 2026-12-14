// How a stop's comment tells a person what an Integrity Violation changed: each surface in words, never its code name,
// and each file the deciding Action's Event records (#670, #499 item 1).
import { basename } from 'node:path';
import type * as integrity from './integrity.ts';
import type * as marker from './marker.ts';
import type * as record from './record.ts';

type SurfaceName = integrity.IntegrityViolation['surface'];

const SURFACE_WORDS: Record<SurfaceName, string> = {
  head: "the branch's commit (HEAD)",
  index: 'the staged changes (the index)',
  tree: 'the files of a read-only worktree',
  protected: 'a Protected File',
  'committed tests': 'a committed test',
};

// A saved record or Event can carry a surface name this gg has no words for (another version's, or a hand edit): it
// shows as itself, never as an empty phrase or `undefined`.
const wordsOf = (surface: string): string => SURFACE_WORDS[surface as SurfaceName] ?? surface;

// The surfaces a Terminal Reason names, joined; a resolution carries them as the violations' surface names.
export const surfacesText = (surfaces: string[]): string => surfaces.map(wordsOf).join(' and ');

// The tail every stop comment's detail is cut to (publicText.publicTail's default): a list held under it keeps its
// head in whichever comment carries it, the stop's or a fault's.
const DETAIL_LIMIT = 3000;

// Where a hold's whole list is kept when its comment cuts it: the worktree, which the hold keeps (#694 Q2).
export const IN_WORKTREE = 'git status in the worktree lists them all';

// A list past DETAIL_LIMIT keeps its first whole lines, or the head of a first line too long to fit, and says how many
// it left out and `whole` keeps them all, with room kept for that last line.
export const listHead = (lines: string[], whole = IN_WORKTREE): string => {
  let kept = 0;
  for (let size = 0; kept < lines.length && size + lines[kept]!.length + 1 <= DETAIL_LIMIT - 200; kept++)
    size += lines[kept]!.length + 1;
  // A first line too long to fit keeps its head, so the comment still names a surface and the start of a path (#670).
  const shown = kept || !lines.length ? lines.slice(0, kept) : [`${lines[0]!.slice(0, DETAIL_LIMIT - 300)}...`];
  const more = lines.length - shown.length;
  if (more) shown.push(`and ${more} more; ${whole}`);
  return shown.join('\n');
};

// One line per file with its surface, and one per moved HEAD, index or tree; another worktree's surface names that
// worktree by its directory's name, since the comment redacts local paths. A hold's list ends, if cut, by pointing to
// the worktree it keeps; a stop's, to the deciding Action's Event.
export const detailText = (
  violations: integrity.IntegrityViolation[],
  worktree: string,
  whole = "the Action's Event keeps the whole list",
): string => {
  const lines = violations.flatMap(({ worktree: changed, surface, after }) => {
    const where = changed === worktree ? '' : ` (worktree ${basename(changed)})`;
    const words = wordsOf(surface);
    return Array.isArray(after) ? after.map((path) => `${words}: ${path}${where}`) : [`${words} moved${where}`];
  });
  return listHead(lines, whole);
};

// The stop's detail for an Integrity Violation, read from the deciding Action's Event: the violations are not on the
// Resolution, which the Execution Record saves. A row gg cannot read is passed over and named in the log, as a run
// stop's reader does (#350): the stop must not fail on it.
export function violationsDetail(
  context: {
    record: Pick<record.ExecutionRecord, 'commonDir' | 'execution' | 'ticket' | 'worktree'>;
    database: Pick<record.StateDatabase, 'executionEvents'>;
    log: (line: string) => void;
  },
  actionIdentity: marker.ActionIdentity,
  attempt: number | undefined,
): string | null {
  const { commonDir, execution, ticket, worktree } = context.record;
  const skipped = (err: Error) => context.log(`#${ticket} integrity violation: skipped ${err.message}`);
  const deciding = context.database
    .executionEvents(commonDir, execution, skipped)
    .findLast(
      (event) =>
        event.type === 'action' &&
        event.vertex === actionIdentity.vertex &&
        event.visit === actionIdentity.visit &&
        event.action === actionIdentity.action &&
        event.recovery === actionIdentity.recovery &&
        event.attempt === attempt,
    );
  const violations = deciding?.type === 'action' ? deciding.integrityViolations : null;
  return violations?.length ? detailText(violations, worktree) : null;
}
