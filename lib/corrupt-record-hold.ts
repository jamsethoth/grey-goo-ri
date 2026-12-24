// The comment of admission's hold on a Ticket whose Execution Record cannot be read. No Execution runs, so it has no
// Terminal and no write-ahead log. lib/admission.ts alone imports it.
import type * as admission from './admission.ts';
import * as config from './config.ts';
import * as comment from './effects/comment.ts';
import * as effects from './effects/index.ts';
import * as labels from './labels.ts';
import * as leftFiles from './left-files.ts';
import * as marker from './marker.ts';
import * as reconcile from './reconcile.ts';
import type * as record from './record.ts';

// An unreadable row holds no intent, so the marker comes from the Ticket and the row itself: a comment that landed
// before its label failed is found on the next Run, not posted again.
export async function post(admitting: admission.Admitting, corrupt: record.RecordCorruptError): Promise<void> {
  const { context, ticket, cwd } = admitting;
  const { git, gh, database } = context.deps;
  const { reason } = await reconcile.reconcile({
    corrupt,
    flow: context.flow,
    git,
    gh,
    labelPrefix: context.config.labelPrefix,
    cwd,
    database,
  });
  context.log(`#${ticket} hold: ${reason}`);
  const actionMarker = marker.formatMarker({
    execution: `${ticket}.corrupt`,
    vertex: labels.NEEDS_HUMAN,
    visit: 1,
    action: 'hold-comment',
    recovery: 0,
    run: config.sha256(corrupt.raw ?? corrupt.message).slice(0, 12),
    attempt: 1,
  });
  if ((await gh.comments(ticket, cwd)).some((posted) => effects.carries(posted.body, actionMarker))) return;
  const kept = { record: { commonDir: context.repo.gitCommonDir }, run: context.runId };
  const text = await leftFiles.needsHumanText(
    { ...kept, git, log: context.log, publicText: admitting.redact, worktree: admitting.path, ticket },
    `### gg: needs-human\n\nExecution Record ticket-${ticket} could not be read, so no agent ran and the record ` +
      `was kept. ${admitting.recovery}\n`,
  );
  const body = `${text}\n${marker.markerComment(actionMarker)}\n`;
  const payload = { target: { kind: 'issue', number: ticket }, body, bodyHash: config.sha256(body) };
  await comment.effect.perform({ ...kept, gh, cwd }, payload, { redo: false });
}
