// What a hold Reconciliation decides advises after its reason (#499): the command that releases it, for
// `lib/reconcile.ts` alone. The advice follows the reason in the hold's comment and log line, and is never part of its
// Terminal Reason.
import * as flow from './flow.ts';
import type * as record from './record.ts';

// An interrupted reset left changes gg did not discard, which a resume would start its Visit on.
export const CLEAN_FIRST = 'Commit or discard the changes in the worktree first. ';

// The command that hands the Ticket back at the Vertex its cursor names, and the one that forgets its position. A
// cursor at an end state names no Vertex to resume at, and one at a Vertex the Flow no longer has (`vertices`, the ids
// the Flow has) names none a resume takes, so the person picks one.
export function handBack({ ticket, cursor }: record.ExecutionRecord, vertices?: Iterable<string>): string {
  const vertex = vertices || flow.isEnd(cursor.vertex) ? '<vertex>' : cursor.vertex;
  const how = vertices
    ? ` with a Vertex the Flow has: ${[...vertices].join(', ')}`
    : `, which starts a new Visit of ${vertex} from the branch as it is now`;
  return (
    `To hand the Ticket back, run \`gg work resume ${ticket} --at ${vertex}\`${how}. ` +
    `To forget its position instead, run \`gg work abandon ${ticket}\`.`
  );
}
