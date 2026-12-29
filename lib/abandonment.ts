// How a person sets a Ticket's Execution Record aside and brings it back, for lib/work.ts's gg work abandon and gg work
// restore alone (#818). A Ticket keeps one abandoned record beside its current one, and either move leaves its JSON
// untouched.
import type * as clockModule from './clock.ts';
import type * as github from './github.ts';
import * as labelRemoval from './label-removal.ts';
import * as reconcile from './reconcile.ts';
import * as record from './record.ts';

// What both verbs reach: the State Database for the records, and GitHub for the Ticket's labels.
export interface Where {
  ticket: number;
  commonDir: string;
  cwd: string;
  labelPrefix: string;
  gh: github.Gh;
  database: Pick<record.StateDatabase, 'load' | 'abandonRecord' | 'restoreRecord'>;
}

const removedText = (gone: string[]) =>
  gone.length ? ` and removed the ${gone.join(', ')} label${gone.length > 1 ? 's' : ''}` : '';

// Request 3.5's abandon: keep the worktree, set the position aside. The record stops being the Ticket's current one,
// since admission skips a record that is merely marked finished; it, its Events, worktree and branch stay, so the next
// gg run starts a new Execution on that branch. Readiness refuses a Ticket with any State Label, and an in-progress one
// with no record behind it reads as stuck, so every State Label goes first, with every Await Label, whose Approval
// Request is set aside with the record (#690), and every Decide Label (#698), and the record only once they have. One
// the reader refuses is kept the same way: the person who types abandon is the human its hold waits for (#439, Q2 A),
// and a newer gg or a repair by hand may read it later (#818, Q4 A).
export async function abandon(where: Where): Promise<string> {
  const { ticket, commonDir, database } = where;
  const { executionRecord, corrupt } = reconcile.loadExecutionRecord(commonDir, ticket, database);
  const run = `gg run ${ticket} --flow <name> starts a new Execution`;
  const back = `gg work restore ${ticket} brings this record back`;
  // What the text says it set aside and kept: the row's Flow, worktree and branch, or why it could not be read.
  const setAside = executionRecord
    ? {
        record: ` of Flow ${executionRecord.flow}`,
        kept:
          `its worktree ${executionRecord.worktree} and its branch ${executionRecord.branch} are kept. ` +
          `${run} on that branch; ${back}.`,
      }
    : corrupt && {
        record: `, which could not be read (${corrupt.reason})`,
        kept: `worktree and branch are kept. ${run}; ${back} once gg can read it.`,
      };
  if (!setAside) throw new Error(`Ticket ${ticket} has no Execution Record to abandon`);
  const gone = await labelRemoval.takeDownStopLabels(where, `Execution Record ticket-${ticket} is kept`);
  const replaced = database.abandonRecord(commonDir, ticket, '')
    ? " It replaces the Ticket's earlier abandoned record, which is gone."
    : '';
  return (
    `gg work abandon marked as abandoned Execution Record ticket-${ticket}${setAside.record}${removedText(gone)}; ` +
    `the record, its Events, ${setAside.kept}${replaced}\n`
  );
}

function abandonedRecord({ ticket, commonDir, database }: Where): record.ExecutionRecord {
  let abandoned: record.ExecutionRecord | null;
  try {
    abandoned = database.load(commonDir, 'abandoned', ticket);
  } catch (err) {
    if (!(err instanceof record.RecordCorruptError)) throw err;
    throw new Error(`the abandoned Execution Record of Ticket ${ticket} could not be read (${err.reason}); it is kept`);
  }
  if (!abandoned) throw new Error(`Ticket ${ticket} has no abandoned Execution Record to restore`);
  return abandoned;
}

// The commands that take a restored Execution on from its state, or null for a done one, which takes none.
function nextCommand({ state, ticket, flow }: record.ExecutionRecord): string | null {
  if (state === 'active') return `gg run ${ticket} --flow ${flow} continues it`;
  if (state === 'done') return null;
  return `gg work resume ${ticket} --at <vertex> hands it back, and gg work done ${ticket} resolves it`;
}

// The abandoned record made current again, at its exact position (#818, Q1 A), and a current one abandoned in its place
// (Q3 A), which may be one the reader refuses. The current one's labels go first, and the records move only once GitHub
// shows them gone (#663): the restored record did not set them, so a gg run that read its needs-human would take it for
// a person's and abandon the Ticket.
// `execution` is the id of the abandoned record to bring back; without one, it is the last abandoned (Q3 C).
// Stub for #818's red: it ignores the id.
export async function restore({
  clock,
  ...where
}: Where & { clock: clockModule.Clock; execution?: string }): Promise<string> {
  const { ticket, commonDir, database } = where;
  const abandoned = abandonedRecord(where);
  const { execution, flow, state, cursor } = abandoned;
  const back = `brought back Execution ${execution} of Flow ${flow}, ${state} at ${cursor.vertex}.`;
  const next = nextCommand(abandoned);
  const { executionRecord, corrupt } = reconcile.loadExecutionRecord(commonDir, ticket, database);
  // What the text calls the current record, and when a second restore can bring it back.
  const current = corrupt
    ? {
        record: `the current Execution Record, which could not be read (${corrupt.reason}),`,
        once: ' once gg can read the abandoned one',
      }
    : executionRecord && { record: `Execution ${executionRecord.execution}`, once: '' };
  // Stub for #818's red: the database ignores these ids.
  const ids = { restored: '', current: '' };
  if (!current) {
    database.restoreRecord(commonDir, ticket, ids);
    return `gg work restore ${back}${next ? ` ${next}.` : ''}\n`;
  }
  const kept = `Ticket ${ticket} is not restored`;
  const gone = await labelRemoval.takeDownStopLabels(where, kept);
  if (gone.length)
    await labelRemoval.confirmGone({ ...where, clock }, gone, `${kept}. Run gg work restore again to retry.`);
  database.restoreRecord(commonDir, ticket, ids);
  // With no label removed, no clause follows the comma.
  const marked = `${current.record}${removedText(gone)}`.replace(/,$/, '');
  return (
    `gg work restore marked as abandoned ${marked}; it ${back} ${next ? `${next}; ` : ''}` +
    `gg work restore ${ticket} swaps the two again${current.once}.\n`
  );
}
