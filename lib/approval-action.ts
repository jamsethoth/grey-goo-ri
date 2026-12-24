// The await-approval Action (X1, request 3.5, ADR 0003): an Approval Request's write-ahead Actions, which end the Run
// for the Ticket, and at a later Run the Decision read from the issue's timeline, consumed write-ahead, whose value is
// the Visit's Outcome. Nothing here reads the timeline once its consumption is recorded.
import * as approval from './approval.ts';
import * as attempt from './attempt.ts';
import * as bounds from './bounds.ts';
import * as comment from './effects/comment.ts';
import * as label from './effects/label.ts';
import * as sideEffect from './effects/side-effect.ts';
import * as labels from './labels.ts';
import * as marker from './marker.ts';
import type * as model from './model.ts';
import type * as record from './record.ts';
import * as pendingReport from './pending-report.ts';
import * as procedures from './procedures.ts';
import * as commentText from './comment-text.ts';
import * as render from './render.ts';
import type { RunContext } from './run-context.ts';
import type * as visit from './visit.ts';
import * as visitScope from './visit-scope.ts';
import * as writeAhead from './write-ahead.ts';

type Running = visitScope.Running;
type PendingInstance = approval.PendingInstance;
type ReportAction = 'retire' | 'await' | 'comment' | 'consume';

// What a consumed Decision's intent saves before its label is removed, so a resume completes it without reading the
// timeline, whose unlabeled event gg itself made could no longer show it (request 3.5).
export interface Consumption extends label.Payload {
  decision: {
    instance: string;
    event: number;
    actor: string | undefined;
    time: string;
    outcome: string;
    next: string;
    reply: string | null;
  };
}
// A Decision read from the issue, with the reply its actor's comments give.
type Replied = approval.Decision & { reply: string | null };

const namesOf = (runContext: RunContext) => labels.labelsFor(runContext.labelPrefix);

// One of a request's own Actions, outside the Procedure: `<action>.<part>.<request number>`, which no
// declared Action id can name, since an id holds no "." (3.3). The number is in the name, not the Attempt: an Action's
// remote retry budget is kept by its name, and each request has its own.
const reportActionOf = ({ actionIdentity }: Running, instance: PendingInstance, part: ReportAction) => ({
  vertex: actionIdentity.vertex,
  visit: actionIdentity.visit,
  procedure: null,
  action: `${actionIdentity.action}.${part}.${instance.nonce}`,
  recovery: actionIdentity.recovery,
});

// Whether the log holds a step of one of the request's own Actions, in whichever Run.
const requestLogged = (
  executionRecord: Pick<record.ExecutionRecord, 'writeAheadLog'>,
  instance: PendingInstance,
  part: ReportAction,
  logged: writeAhead.WriteAheadEntry['step'],
) =>
  executionRecord.writeAheadLog.some(({ step, actionMarker }) => {
    const parts = marker.partsOf(actionMarker);
    return (
      step === logged &&
      parts.execution === instance.execution &&
      parts.vertex === instance.vertex &&
      parts.visit === String(instance.visit) &&
      parts.action.endsWith(`.${part}.${instance.nonce}`)
    );
  });

// Whether the request's comment has landed, in whichever Run: until it has, the request is unfinished and a reply
// posted now would come before it, where gg's reply reader does not look (#708).
export const requestCommented = (
  executionRecord: Pick<record.ExecutionRecord, 'writeAheadLog'>,
  instance: PendingInstance,
) => requestLogged(executionRecord, instance, 'comment', 'complete');

// Whether gg run has saved the Decision it took on the request, which the next one completes and never reads again.
export const requestConsumed = (
  executionRecord: Pick<record.ExecutionRecord, 'writeAheadLog'>,
  instance: PendingInstance,
) => requestLogged(executionRecord, instance, 'consume', 'intent');

// The Actions of the Procedure a Vertex runs, or none for a name the Flow lacks, such as a Terminal's.
const actionsAt = (flow: model.ResolvedFlow, vertex: string) =>
  flow.procedures.get(flow.ticket.vertices.get(vertex)?.procedure ?? '')?.actions ?? [];

// The bodies of the comments the Flow's own comment Actions posted on the Ticket since the last Decision, or since the
// start, oldest first, without their Action Markers (#709 Q1 B): an unclear reply's reason comes before the batch it
// sends back, and a batch already answered does not print again. A newer comment of the same Action replaces the older
// one, so a Ticket stopped before a Decision prints its newest batch alone (#722).
function flowComments(executionRecord: record.ExecutionRecord, flow: model.ResolvedFlow): string[] {
  const posting = new Map<string, string>();
  const bodies = new Map<string, string>();
  for (const entry of executionRecord.writeAheadLog) {
    const { vertex, action } = marker.partsOf(entry.actionMarker);
    if (entry.step === 'intent' && action.includes('.consume.')) bodies.clear();
    else if (entry.step === 'intent' && entry.effect === comment.effect.name) {
      const { target, body } = writeAhead.payloadOf(entry, comment.readPayload);
      const declared = actionsAt(flow, vertex).some(({ id, do: kind }) => id === action && kind === 'comment');
      if (declared && target.kind === 'issue') posting.set(entry.actionMarker, body);
    } else if (entry.step === 'complete' && posting.has(entry.actionMarker)) {
      const commenting = `${vertex}.${action}`;
      // Deleted first, so the newer one takes its own place in the order.
      bodies.delete(commenting);
      bodies.set(commenting, posting.get(entry.actionMarker)!.replace(/\s*<!-- gg-action [^\n]* -->\s*$/, ''));
    }
  }
  return [...bodies.values()];
}

// What gg run prints when it leaves a Ticket Pending on a request whose comment has landed, so the owner decides from
// the session: the Flow's comments, then how to answer (#709). Before the comment lands gg work approve refuses the
// request (#708), and once a Decision's consumption is saved the request is answered, so neither prints.
export function waitingText(executionRecord: record.ExecutionRecord, flow: model.ResolvedFlow): string[] {
  const instance = executionRecord.approvalRequest;
  if (!instance || !requestCommented(executionRecord, instance)) return [];
  if (requestConsumed(executionRecord, instance)) return [];
  const asking = procedures.approvalActionOf(actionsAt(flow, instance.vertex));
  const outcomes = (asking ? procedures.decisionsOf(asking) : []).join('|');
  return [
    ...flowComments(executionRecord, flow),
    `Answer with: gg work approve ${executionRecord.ticket} <${outcomes}> --reply-file <file with your reply>`,
  ];
}

// The Approval Digest's inputs as they are now: what a Decision covers (request 3.5).
const digestInput = async (runContext: RunContext): Promise<approval.DigestInput> => ({
  head: await runContext.git.headSha(runContext.record.worktree),
  body: runContext.ticket?.body ?? '',
  configHash: runContext.pinned.hash,
});

// The labels this Vertex's earlier requests left: its Await Label, and every Decide Label for it, a Decision no request
// declared included, so no stale Decision can follow a new request.
async function earlierLabels(runContext: RunContext, vertex: string): Promise<string[]> {
  const names = namesOf(runContext);
  const issue = await runContext.gh.viewIssue(runContext.record.ticket, runContext.cwd);
  return runContext.gh.labelNames(issue).filter((label) => {
    const parsed = names.parse(label);
    return (parsed?.family === 'await' || parsed?.family === 'decide') && labels.hasLabel([parsed.vertex], vertex);
  });
}

function requestBody(runContext: RunContext, running: Running, instance: PendingInstance): Promise<string> {
  const { vertex } = running.actionIdentity;
  const names = namesOf(runContext);
  return render.publicComment(
    render.engineTemplate('approval-request.md'),
    {
      vertex,
      id: instance.id,
      digest: instance.digest,
      decideLabels: procedures.decisionsOf(running.action).map((decision) => names.decide(vertex, decision)),
      replaces: Number(instance.nonce) > 1,
    },
    runContext.markerOf(reportActionOf(running, instance, 'comment')),
    { redact: runContext.publicText, keep: commentText.keepIn(runContext) },
  );
}

// Each of the request's Actions not yet complete, in order; a resume finds the ones that landed through Reconciliation.
async function finishRequest(runContext: RunContext, running: Running, instance: PendingInstance): Promise<never> {
  const { vertex } = running.actionIdentity;
  await pendingReport.labelAction(runContext, reportActionOf(running, instance, 'retire'), async () => ({
    remove: await pendingReport.keepPendingIfUnread(runContext, `The labels of request ${instance.id}`, () =>
      earlierLabels(runContext, vertex),
    ),
  }));
  await pendingReport.labelAction(runContext, reportActionOf(running, instance, 'await'), async () => ({
    add: [namesOf(runContext).await(vertex)],
  }));
  await pendingReport.commentAction(runContext, reportActionOf(running, instance, 'comment'), () =>
    requestBody(runContext, running, instance),
  );
  throw pendingReport.pending(`Vertex ${vertex} waits for a Decision on request ${instance.id}.`);
}

// A new request on the digest as it is now, its Pending Instance saved before any label moves. The nonce is the
// request's number in this Visit, which also names its Actions.
async function request(runContext: RunContext, running: Running, previous: PendingInstance | null): Promise<never> {
  const { record: executionRecord } = runContext;
  const { vertex, visit: visitNumber } = running.actionIdentity;
  const instance = approval.request({
    execution: executionRecord.execution,
    vertex,
    visit: visitNumber,
    nonce: String(Number(previous?.nonce ?? 0) + 1),
    ...(await digestInput(runContext)),
  });
  executionRecord.approvalRequest = instance;
  runContext.database.save(executionRecord);
  return finishRequest(runContext, running, instance);
}

// The record first, then the label; the Decision's value is saved as the Action's result, in one write with its
// completion and Event. A retried label write is the same intent, so the Decision stands.
function consume(
  runContext: RunContext,
  running: Running,
  instance: PendingInstance,
  found: Replied | null,
): Promise<visitScope.ActionResolution> {
  const { record: executionRecord } = runContext;
  const actionMarker = runContext.markerOf(reportActionOf(running, instance, 'consume'));
  const intended = writeAhead.findEntry(executionRecord, actionMarker, 'intent');
  const payload: Consumption = intended
    ? writeAhead.payloadOf(intended, label.readConsumption)
    : consumptionOf(runContext, running, instance, found as Replied);
  const { outcome, actor, reply } = payload.decision;
  const resolution: visit.DecisionResolution = {
    outcome,
    direction: 'stop',
    row: 'decision',
    rule: { table: 'fixed', row: 'decision' },
  };
  return attempt.run(runContext, {
    actionIdentity: running.actionIdentity,
    actionMarker,
    busy: true,
    settle: running.settle,
    resumed: () => resolution,
    work: () =>
      sideEffect.sideEffect(runContext, { actionMarker, effect: pendingReport.keptPending, payload, deferred: true }),
    outputs: () => ({ outputs: { decision: { outcome, actor, reply } } }),
    finish: () => {
      executionRecord.approvalRequest = null;
      return { resolution, fields: { decision: payload.decision } };
    },
  });
}

// What a Decision's end comment posts under its Terminal Reason (#499): the reply as the Decision saved it, never read
// again from GitHub, under its actor's login when one is saved; null when the Decision has no reply.
export function replyDetail(executionRecord: record.ExecutionRecord, actionIdentity: marker.ActionIdentity) {
  const decision = visitScope.outputOf(executionRecord, actionIdentity)?.value.decision;
  if (decision?.reply == null) return null;
  return `${decision.actor ? `Reply from ${decision.actor}:` : 'Reply:'}\n${decision.reply}`;
}

// A reply past the limit keeps its first lines, where any other detail keeps its last. Null for a Terminal Reason no
// Decision decided.
export const replyHead = (reason: record.TerminalReason | null, ticket: number): commentText.Head | null =>
  reason?.rule?.table === 'fixed' && reason.rule.row === 'decision'
    ? { labelled: true, whole: `the approver's comments on #${ticket} after gg's request hold them all` }
    : null;

function consumptionOf(
  runContext: RunContext,
  { actionIdentity }: Running,
  instance: PendingInstance,
  { event, actor, time, outcome, reply }: Replied,
): Consumption {
  const names = namesOf(runContext);
  const { vertex } = actionIdentity;
  return {
    ticket: runContext.record.ticket,
    add: [],
    remove: [names.decide(vertex, outcome), names.await(vertex)],
    decision: {
      instance: instance.id,
      event,
      actor,
      time,
      outcome,
      next: bounds.edge(runContext, outcome).next,
      reply,
    },
  };
}

// What the issue shows now. A login GitHub does not know has no permission (github.collaboratorPermission).
async function readDecision(runContext: RunContext, running: Running, instance: PendingInstance) {
  const { gh, record: executionRecord, cwd } = runContext;
  const prefix = runContext.labelPrefix;
  const timeline = await gh.issueEvents(executionRecord.ticket, cwd);
  const issueLabels = gh.labelNames(await gh.viewIssue(executionRecord.ticket, cwd));
  const permissions: Record<string, string> = {};
  for (const login of approval.decidingActors({ vertex: instance.vertex, timeline, prefix }))
    permissions[login] = await gh.collaboratorPermission(login, cwd);
  const read = approval.read({
    approvalRequest: instance,
    issueLabels,
    timeline,
    digest: approval.digest(await digestInput(runContext)),
    permissions,
    approvers: runContext.pinned.configuration.approvers,
    prefix,
    decisions: procedures.decisionsOf(running.action),
  });
  if (read.kind !== 'consume') return read;
  // Read once, here: a resumed consumption keeps the reply its intent saved.
  const requestComment = writeAhead.evidenceOf(
    executionRecord,
    runContext.markerOf(reportActionOf(running, instance, 'comment')),
  )?.evidence;
  if (!requestComment || !('id' in requestComment)) throw new Error('the Approval Request comment saved no id');
  const comments = await gh.comments(executionRecord.ticket, cwd);
  const reply = approval.reply({
    comments,
    actor: read.decision.actor,
    requestComment: requestComment.id,
    posted: comment.postedIds(executionRecord),
  });
  return { kind: read.kind, decision: { ...read.decision, reply } };
}

// A run stop ends an Execution before it starts new work (request 3.4). A request already made starts none, and ending
// the Execution would lose it, so it waits on to the next Run as it was. One not yet made is new work.
export function waitThroughStop(runContext: RunContext, running: Running, settled: unknown) {
  const stop = runContext.runState.stop;
  const given = runContext.record.approvalRequest;
  const { vertex, visit: visitNumber } = running.actionIdentity;
  if (settled || !stop || running.action.do !== 'await-approval' || given?.vertex !== vertex) return;
  if (given.visit === visitNumber)
    throw pendingReport.pending(
      `The run stopped on class ${stop.failureClass}, so request ${given.id} waits for the next Run.`,
    );
}

// Under the ticket lock, so no other Run reads or consumes this request (request 3.5): a recorded consumption finishes,
// an unfinished request finishes, and only then is the timeline read. A stale, ambiguous or missing request is retired
// and asked again without ending the Visit (X1c).
export async function awaitApproval(runContext: RunContext, running: Running): Promise<visitScope.ActionResolution> {
  const { record: executionRecord } = runContext;
  const { vertex, visit: visitNumber } = running.actionIdentity;
  const given = executionRecord.approvalRequest;
  const instance = given?.vertex === vertex && given.visit === visitNumber ? given : null;
  if (!instance) return request(runContext, running, null);
  if (
    writeAhead.findEntry(executionRecord, runContext.markerOf(reportActionOf(running, instance, 'consume')), 'intent')
  )
    return consume(runContext, running, instance, null);
  if (!attempt.complete(runContext, reportActionOf(running, instance, 'comment')))
    return finishRequest(runContext, running, instance);
  const read = await pendingReport.keepPendingIfUnread(runContext, `The Decision on request ${instance.id}`, () =>
    readDecision(runContext, running, instance),
  );
  if (read.kind === 'consume') return consume(runContext, running, instance, read.decision);
  if (read.kind === 'waiting')
    throw pendingReport.pending(`Vertex ${vertex} waits for a Decision on request ${instance.id}.`);
  runContext.log(`#${executionRecord.ticket} request ${instance.id} is ${read.kind}, so it is retired and asked again`);
  return request(runContext, running, instance);
}
