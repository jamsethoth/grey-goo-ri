// A person's answer to a Ticket's live Approval Request, for lib/work.ts's gg work approve alone (#708): the request
// gg's record holds, the outcomes its await-approval declares, and the reply's comment and the Decide Label, written
// under the person's own gh login (ADR 0003). gg run then reads the Decision from the label event, as it reads one a
// person adds on GitHub.
import * as approvalAction from './approval-action.ts';
import * as approval from './approval.ts';
import type * as config from './config.ts';
import * as commentEffect from './effects/comment.ts';
import type * as github from './github.ts';
import * as labels from './labels.ts';
import * as procedures from './procedures.ts';
import type * as record from './record.ts';
import * as referencePaths from './reference-paths.ts';
import * as visitScope from './visit-scope.ts';

// What an answer reaches: the State Database for the request and its pinned Flow, GitHub for the Ticket's labels and
// the writes, and the reply already read, if the person gave one (#708 Q2 A).
export interface Answer {
  ticket: number;
  outcome: string;
  reply: string | undefined;
  commonDir: string;
  cwd: string;
  labelPrefix: string;
  gh: github.Gh;
  database: Pick<record.StateDatabase, 'load' | 'loadPinnedConfiguration'>;
}

// The ids of `ids` a reply leaves out, each once in any case (#710 Q1 A). An id is named in any case, not inside a
// longer id, though a letter may follow it ("q3a" names Q3). A reply may name an id the request lacks (#710 D6 A).
// .agents/gg/apply.md, implementer.md and batch-comment.md state this rule in words for the apply Agent (#710 D7 A).
export function replyCheck(reply: string, ids: string[]): string[] {
  const once = ids.filter((id, index) => ids.findIndex((other) => other.toLowerCase() === id.toLowerCase()) === index);
  return once.filter((id) => !new RegExp(`(?<![a-z0-9])${RegExp.escape(id)}(?![0-9])`, 'iu').test(reply));
}

// The await-approval of the request the record holds, live or not, and the outcomes it declares, from the Flow the
// record pins (X2), so an edit of the Flow since the request changes nothing it accepts or checks.
function askingAction({ database, commonDir }: Answer, executionRecord: record.ExecutionRecord | null) {
  const held = executionRecord?.approvalRequest;
  if (!held) return { asking: undefined, declared: [] };
  // gg saved the Pinned Configuration under the record's Config Hash when the Run started (lib/run.ts).
  const pinned = database.loadPinnedConfiguration(
    commonDir,
    executionRecord.configHash,
  ) as config.PinnedConfiguration | null;
  const procedure = pinned?.flow.procedures[pinned.flow.ticket.vertices[held.vertex]?.procedure ?? ''];
  const asking = procedure && procedures.approvalActionOf(procedure.actions);
  return { asking, declared: asking ? procedures.decisionsOf(asking) : [] };
}

// The reply check the await-approval declares for `chosen`, run over what gg run will read as the reply (#710 Q2 A):
// the person's comments after the request, then the reply file. A refusal names each id left out.
async function checkReply(
  { ticket, cwd, gh, reply }: Answer,
  executionRecord: record.ExecutionRecord,
  request: approval.PendingInstance,
  { asking, chosen }: { asking: object | undefined; chosen: string },
) {
  const declared = (asking as { reply?: { ids: string[]; outcomes: string[] } } | undefined)?.reply;
  if (!declared?.outcomes.includes(chosen)) return;
  const scope = visitScope.visitScope(executionRecord, request);
  const ids = declared.ids.flatMap((path) => {
    const list = referencePaths.read(scope, path);
    return Array.isArray(list) ? list.flatMap((item) => (item as { id?: string } | null)?.id ?? []) : [];
  });
  // gg posts nothing while the request waits, so its last comment is the request's, as gg work resume reads it.
  const posted = commentEffect.postedIds(executionRecord);
  const commented = approval.reply({
    comments: await gh.comments(ticket, cwd),
    actor: await gh.login(cwd),
    requestComment: Math.max(...posted),
    posted,
  });
  const missing = replyCheck([commented ?? '', reply ?? ''].join('\n\n'), ids);
  if (missing.length)
    throw new Error(
      `the reply to Ticket ${ticket}'s request ${request.id} leaves out ${missing.join(', ')}, so gg work approve ` +
        'posted nothing; name each id in the reply file or in your comment on the Ticket',
    );
}

// The request gg's record holds while the Execution waits for a Decision, or why there is none.
function liveRequest(
  executionRecord: record.ExecutionRecord | null,
  ticket: number,
): approval.PendingInstance | string {
  if (!executionRecord) return 'it has no Execution Record';
  if (executionRecord.state !== 'active') return `it is ${executionRecord.state}`;
  // A decided end the last Run did not finish: the next gg run finishes it, and reads no Decision.
  if (executionRecord.terminalReason !== null) return `gg run ${ticket} has its end to finish`;
  if (!executionRecord.approvalRequest) return 'its Execution waits for no Decision';
  // A Run that stopped before the request comment: a reply now would precede it, where gg reads none (#708 review).
  if (!approvalAction.requestCommented(executionRecord, executionRecord.approvalRequest))
    return `gg run ${ticket} has not posted its request comment yet`;
  return executionRecord.approvalRequest;
}

// gg work approve's checks, then its writes: the comment first, since gg reads the reply's comments when it takes the
// label, and the Decide Label once it has landed. Every refusal comes before the first write.
export async function answer(options: Answer): Promise<string> {
  const { ticket, outcome, reply, commonDir, cwd, labelPrefix, gh, database } = options;
  const none = `Ticket ${ticket} has no live Approval Request`;
  const executionRecord = database.load(commonDir, 'ticket', ticket);
  const held = executionRecord?.approvalRequest;
  // The request the record holds, live or not, so every refusal past it names what it declares (DoD 2).
  const { asking, declared } = askingAction(options, executionRecord);
  const outcomes = declared.length ? `the outcomes ${declared.join(', ')}` : 'no outcome gg can read';
  const declares = held && `request ${held.id} at Vertex ${held.vertex} declares ${outcomes}`;
  const request = liveRequest(executionRecord, ticket);
  if (typeof request === 'string') throw new Error(`${none}: ${request}${declares ? `; its ${declares}` : ''}`);
  const { vertex } = request;
  const names = labels.labelsFor(labelPrefix);
  const issueLabels = gh.labelNames(await gh.viewIssue(ticket, cwd));
  // gg leaves only in-progress on a waiting Ticket, so a person set any other State Label and took the Ticket (#718).
  const taken = issueLabels.filter((name) => {
    const parsed = names.parse(name);
    return parsed?.family === 'state' && parsed.name !== 'in-progress';
  });
  if (taken.length)
    throw new Error(
      `a person set the ${taken.join(', ')} label on Ticket ${ticket}, so gg work approve posted nothing; ` +
        `its ${declares}`,
    );
  // Without its Await Label the request is retired, and the next gg run asks again (lib/approval.ts's read).
  if (!labels.hasLabel(issueLabels, names.await(vertex)))
    throw new Error(`${none}: the ${names.await(vertex)} label is not on it; its ${declares}`);
  // One Decision answers a request; a second would make it ambiguous (#708 Q1 A).
  const answered = issueLabels.filter((name) => {
    const parsed = names.parse(name);
    return parsed?.family === 'decide' && labels.hasLabel([parsed.vertex], vertex);
  });
  if (answered.length)
    throw new Error(`the ${answered.join(', ')} label already answers Ticket ${ticket}'s request; its ${declares}`);
  const chosen = declared.find((decision) => labels.hasLabel([decision], outcome));
  if (chosen === undefined)
    throw new Error(`${outcome} is not an outcome of Ticket ${ticket}'s request; its ${declares}`);
  // A live request is held by a record (liveRequest).
  await checkReply(options, executionRecord as record.ExecutionRecord, request, { asking, chosen });
  const decideLabel = names.decide(vertex, chosen);
  const posted = reply === undefined ? null : await gh.comment(ticket, reply, cwd);
  const failures: string[] = [];
  const report = { log: (line: string) => failures.push(line), ev: () => {} };
  if (!(await gh.setLabels(ticket, { add: [decideLabel] }, cwd, report))) {
    // Run again, approve would post the comment twice, so the person adds the label by hand (#708 Clarify).
    const kept = posted && `; the comment ${posted.url} is posted, so add ${decideLabel} on GitHub instead of a rerun`;
    throw new Error(`${failures.join('; ')}${kept ?? ''}`);
  }
  const wrote = posted ? `posted ${posted.url} and added ${decideLabel}` : `added ${decideLabel}`;
  return `gg work approve answered request ${request.id}: ${wrote} on Ticket ${ticket}; gg run ${ticket} reads it.\n`;
}
