// A person's answer to a Ticket's live Approval Request, for lib/work.ts's gg work approve alone (#708): the request
// gg's record holds, the outcomes its await-approval declares, and the reply's comment and the Decide Label, written
// under the person's own gh login (ADR 0003). gg run then reads the Decision from the label event, as it reads one a
// person adds on GitHub.
import * as approvalAction from './approval-action.ts';
import type * as approval from './approval.ts';
import type * as config from './config.ts';
import type * as github from './github.ts';
import * as labels from './labels.ts';
import * as procedures from './procedures.ts';
import type * as record from './record.ts';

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

// The ids of `ids` a reply leaves out, and the ids it names that `ids` lacks (#710 Q1 A). Stub for Red.
export function replyCheck(_reply: string, _ids: string[]): { missing: string[]; unknown: string[] } {
  return { missing: [], unknown: [] };
}

// The outcomes the request's await-approval declares, from the Flow the record pins (X2), so an edit of the Flow since
// the request changes nothing it accepts.
function declaredOutcomes({ database, commonDir }: Answer, configHash: string, vertex: string): string[] {
  // gg saved the Pinned Configuration under the record's Config Hash when the Run started (lib/run.ts).
  const pinned = database.loadPinnedConfiguration(commonDir, configHash) as config.PinnedConfiguration | null;
  const procedure = pinned?.flow.procedures[pinned.flow.ticket.vertices[vertex]?.procedure ?? ''];
  const asking = procedure && procedures.approvalActionOf(procedure.actions);
  return asking ? procedures.decisionsOf(asking) : [];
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
  const declared = held ? declaredOutcomes(options, executionRecord.configHash, held.vertex) : [];
  const outcomes = declared.length ? `the outcomes ${declared.join(', ')}` : 'no outcome gg can read';
  const declares = held && `request ${held.id} at Vertex ${held.vertex} declares ${outcomes}`;
  const request = liveRequest(executionRecord, ticket);
  if (typeof request === 'string') throw new Error(`${none}: ${request}${declares ? `; its ${declares}` : ''}`);
  const { vertex } = request;
  const names = labels.labelsFor(labelPrefix);
  const issueLabels = gh.labelNames(await gh.viewIssue(ticket, cwd));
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
