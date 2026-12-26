// The comment a Terminal's report posts: its Terminal Reason, a hold's advice or a fault's next step, and each long
// text behind them in a fence, for lib/comment-text.ts to cut. lib/terminal-report.ts alone imports it.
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

// A stop token's comment replaces the end comment and carries the Terminal Reason, so the Ticket gets one comment (U6);
// a token that names none posts the Terminal Reason comment.
function rendered(context: CommentContext, { name, stop, reason }: Reporting, actionMarker: string): Promise<string> {
  const { record: executionRecord, publicText: redact } = context;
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
      redact,
    );
  // A hold's advice or a fault's next step is for the human reading its comment, not part of its Terminal Reason.
  const shown = stop?.advice ? { ...reason, text: `${reason!.text}\n\n${stop.advice}` } : reason;
  return render.terminalComment({
    end: name,
    reason: shown!,
    marker: actionMarker,
    detail: stop?.detail,
    error: stop?.error,
    interrupted: stop?.interrupted,
    redact,
  });
}

export async function body(context: CommentContext, reporting: Reporting, actionMarker: string): Promise<string> {
  const { worktree, ticket } = context.record;
  const text = await rendered(context, reporting, actionMarker);
  return leftFiles.withLeftFiles(context, { name: reporting.name, worktree, ticket }, text);
}
