// The comments people wrote on a Ticket that reach its Agents beside its title and body (#809): by the login gg runs
// under, or by every Approver where the repository's gg.json sets `approverComments`. gg posts under the owner's login,
// so its own comments are told by the Action Marker they carry. An Execution takes them once, at its start, and keeps
// them as History entries, which every Brief that prints the Ticket's body shows under it.
import * as approval from './approval.ts';
import * as briefs from './briefs.ts';
import type * as config from './config.ts';
import * as commentEffect from './effects/comment.ts';
import type * as github from './github.ts';
import * as labels from './labels.ts';
import * as marker from './marker.ts';
import type * as record from './record.ts';
import * as render from './render.ts';
import type * as visit from './visit.ts';

export interface Reading {
  gh: Pick<github.Gh, 'comments' | 'login' | 'collaboratorPermission'>;
  cwd?: string;
  settings: Pick<config.Settings, 'approvers' | 'approverComments'>;
}

const COMMENT = 'ticket-comment';
// What a new record holds until its Ticket's comments are read, so a start that failed before then leaves the read to
// the resume, while a start that found none has still taken them.
export const UNREAD: visit.HistoryItem = { kind: 'ticket-comments-unread', text: '' };

// Those of `logins` whose every comment passes, asking GitHub once for each.
async function approversOf(logins: Set<string>, { gh, cwd, settings }: Reading): Promise<string[]> {
  const approvers: string[] = [];
  for (const login of logins) {
    const permission = await gh.collaboratorPermission(login, cwd);
    if (approval.isApprover(login, permission, settings.approvers)) approvers.push(login);
  }
  return approvers;
}

// The comments of `ticket` that pass, oldest first. A read GitHub fails rejects, so no comment is dropped in silence.
export async function read(ticket: number, reading: Reading): Promise<github.IssueComment[]> {
  const { gh, cwd, settings } = reading;
  const written = (await gh.comments(ticket, cwd)).filter(({ body }) => !marker.parseMarker(body));
  const authors = new Set(written.flatMap(({ author }) => author ?? []));
  const passing = settings.approverComments ? await approversOf(authors, reading) : [await gh.login(cwd)];
  return written.filter(({ author }) => author !== undefined && labels.hasLabel(passing, author));
}

// Takes the comments the Execution's start left unread, in the unread entry's place. A person's comments after gg's
// first in this Execution are left out: they answer gg, as a Resume Note does.
export async function take(
  executionRecord: record.ExecutionRecord,
  { database, ...reading }: Reading & { database: Pick<record.StateDatabase, 'save'> },
): Promise<void> {
  const { history, ticket } = executionRecord;
  const unread = history.findIndex(({ kind }) => kind === UNREAD.kind);
  if (unread < 0) return;
  const firstPosted = Math.min(...commentEffect.postedIds(executionRecord));
  const comments = (await read(ticket, reading)).filter(({ id }) => id < firstPosted);
  const entries = comments.map(({ author, body }) => ({ kind: COMMENT, text: `**Comment by ${author}:**\n\n${body}` }));
  history.splice(unread, 1, ...entries);
  database.save(executionRecord);
}

// The History a Brief's template prints: the Ticket's comments show under its body.
export const briefHistory = (history: visit.HistoryItem[]): visit.HistoryItem[] =>
  history.filter(({ kind }) => kind !== COMMENT && kind !== UNREAD.kind);

// The Ticket's body as a Brief prints it, with the comments taken under it; the body as it was when there was none.
export async function underBody(body: string | undefined, history: visit.HistoryItem[]): Promise<string | undefined> {
  const comments = history.filter(({ kind }) => kind === COMMENT);
  if (!comments.length) return body;
  const section = await briefs.brief(render.engineTemplate('ticket-comments.md'), { comments });
  return `${(body ?? '').trimEnd()}\n\n${section.trimEnd()}`;
}
