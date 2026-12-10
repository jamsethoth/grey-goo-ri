// What an Agent left in the worktree at a stop at needs-human, named in the stop's comment so the person who takes the
// Ticket over sees it. gg moves none of it (U10, #675 Q3). lib/terminal-report.ts and admission's corrupt-record hold
// import it.
import * as effectErrors from './effect-errors.ts';
import * as integrity from './integrity.ts';
import * as labels from './labels.ts';

export interface LeftFilesContext {
  git: integrity.IntegrityGit;
  locks?: Parameters<typeof integrity.snapshot>[2];
  publicText: (text: string) => string;
  log: (line: string) => void;
}

// A stop with no worktree yet, such as an admission hold, has nothing to read, so a failed read names nothing. Changes
// are read against the flag-aware snapshot gg work resume's cleanliness check reads, so an edit that assume-unchanged
// or skip-worktree hides from git diff is named too.
async function leftFilesSection(context: LeftFilesContext, worktree: string, ticket: number): Promise<string> {
  const { git } = context;
  try {
    const untracked = await git.untrackedPaths(worktree);
    const { head, tree } = await integrity.snapshot(worktree, git, context.locks);
    const changed = (await git.changedPaths(worktree, head, tree)).filter((path) => !untracked.includes(path));
    const lines = [
      ...untracked.map((path) => `- \`${context.publicText(path)}\`, untracked`),
      ...changed.map((path) => `- \`${context.publicText(path)}\`, changed and not committed`),
    ];
    return lines.length ? `**Left in the worktree**, which gg moved none of:\n\n${lines.join('\n')}` : '';
  } catch (err) {
    if (effectErrors.fatal(err)) throw err;
    context.log(`#${ticket} worktree not read for its stop: ${effectErrors.errorText(err)}`);
    return '';
  }
}

// The comment `body` of the end `name`, with the section after its heading, its first line, whichever template rendered
// it.
export async function withLeftFiles(
  context: LeftFilesContext,
  { name, worktree, ticket }: { name: string; worktree: string; ticket: number },
  body: string,
): Promise<string> {
  const section = name === labels.NEEDS_HUMAN ? await leftFilesSection(context, worktree, ticket) : '';
  if (!section) return body;
  const [heading, ...rest] = body.split('\n');
  return [heading, '', section, ...rest].join('\n');
}

// A needs-human comment gg posts outside a Terminal, such as admission's corrupt-record hold, as public text.
export const needsHumanText = (
  context: LeftFilesContext & { worktree: string; ticket: number },
  body: string,
): Promise<string> => withLeftFiles(context, { ...context, name: labels.NEEDS_HUMAN }, context.publicText(body));
