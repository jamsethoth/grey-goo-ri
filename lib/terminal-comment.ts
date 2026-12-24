// The comment a Terminal's report posts: its Terminal Reason and a hold's advice whole, and an excerpt of each long
// text behind them. lib/terminal-report.ts alone imports it.
import * as approvalAction from './approval-action.ts';
import * as commentText from './comment-text.ts';
import * as config from './config.ts';
import * as leftFiles from './left-files.ts';
import type * as record from './record.ts';
import * as render from './render.ts';
import * as visitScope from './visit-scope.ts';

// The Terminal being reported: its end state, its saved stop, and its Terminal Reason as the report began.
export interface Reporting {
  name: string;
  stop: record.TerminalStop | null;
  reason: record.TerminalReason | null;
}

interface CommentContext extends leftFiles.LeftFilesContext {
  record: record.ExecutionRecord;
}

// Which lines a cut detail keeps, by the reason that decided the stop: a Decision's reply its first (#499), and so a
// list of files, which is the detail of a hold (dirty or conflicted at admission, changed while held) and of an
// Integrity Violation. Null for any other detail, which keeps its last.
function detailHead(reason: record.TerminalReason | null, ticket: number): commentText.Head | null {
  const listed = reason?.decidedBy.hold != null || reason?.rule?.row === 'integrity-violation';
  return approvalAction.replyHead(reason, ticket) ?? (listed ? { labelled: false, whole: null } : null);
}

// A stop token's comment replaces the end comment and carries the Terminal Reason, so the Ticket gets one comment (U6);
// a token that names none posts the Terminal Reason comment.
function rendered(context: CommentContext, { name, stop, reason }: Reporting, actionMarker: string): Promise<string> {
  const { record: executionRecord, publicText: redact } = context;
  const keep = commentText.keepIn(context);
  // A stop comment, the template the stop token names, reads the stopped Visit's outputs, inputs and response (audit
  // 10). Its heading is gg's Outcome, never the response's claim: a route can reach replan with a response that failed
  // validation.
  if (stop?.stopped && stop.response && stop.commentTemplate)
    return render.publicComment(
      config.namedFile(executionRecord.configurationSnapshot!.files, stop.commentTemplate),
      {
        ...visitScope.visitScope(executionRecord, stop.actionRef!),
        response: stop.response,
        end: name,
        outcome: stop.outcome,
        reason: reason?.text,
      },
      actionMarker,
      { redact, keep },
    );
  // A hold's advice is for the human reading its comment, not part of its one-sentence Terminal Reason.
  const shown = stop?.advice ? { ...reason, text: `${reason!.text}\n\n${stop.advice}` } : reason;
  return render.terminalComment({
    end: name,
    reason: shown!,
    marker: actionMarker,
    detail: stop?.detail,
    // A fault's comment carries the detail of the stop it interrupted, so that stop's reason says what the detail is.
    detailHead: detailHead(stop?.interrupted?.terminalReason ?? reason, executionRecord.ticket),
    error: stop?.error,
    interrupted: stop?.interrupted,
    redact,
    keep,
  });
}

export async function body(context: CommentContext, reporting: Reporting, actionMarker: string): Promise<string> {
  const { worktree, ticket } = context.record;
  const text = await rendered(context, reporting, actionMarker);
  return leftFiles.withLeftFiles(context, { name: reporting.name, worktree, ticket }, text);
}
