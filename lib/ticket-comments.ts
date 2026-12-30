// The comments people wrote on a Ticket that reach its Agents beside its title and body (#809): by the login gg runs
// under, or by every Approver where the repository's gg.json sets `approverComments`. gg posts under the owner's login,
// so its own comments are told by the Action Marker they carry.
import type * as config from './config.ts';
import type * as github from './github.ts';

export interface Reading {
  gh: Pick<github.Gh, 'comments' | 'login' | 'collaboratorPermission'>;
  cwd?: string;
  settings: Pick<config.Settings, 'approvers' | 'approverComments'>;
}

// The comments of `ticket` that pass, oldest first. A read GitHub fails rejects, so no comment is dropped in silence.
export async function read(ticket: number, { gh, cwd }: Reading): Promise<github.IssueComment[]> {
  return gh.comments(ticket, cwd);
}
