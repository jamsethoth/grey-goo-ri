// What an Agent left in the worktree at a stop at needs-human, named in the stop's comment so the person who takes the
// Ticket over sees it. gg moves none of it (U10, #675 Q3). Only lib/terminal-report.ts imports it.
import * as effectErrors from './effect-errors.ts';
import * as labels from './labels.ts';
import type * as terminalReport from './terminal-report.ts';

type LeftFilesContext = Pick<terminalReport.TerminalContext, 'git' | 'record' | 'publicText' | 'log'>;

// A stop with no worktree yet, such as an admission hold, has nothing to read, so a failed read names nothing.
async function leftFilesSection(context: LeftFilesContext): Promise<string> {
  const { git, record: executionRecord } = context;
  const { worktree } = executionRecord;
  try {
    const untracked = await git.untrackedPaths(worktree);
    const changed = await git.changedSince(worktree, await git.headSha(worktree));
    const lines = [
      ...untracked.map((path) => `- \`${context.publicText(path)}\`, untracked`),
      ...changed.map((path) => `- \`${context.publicText(path)}\`, changed and not committed`),
    ];
    return lines.length ? `**Left in the worktree**, which gg moved none of:\n\n${lines.join('\n')}` : '';
  } catch (err) {
    if (effectErrors.fatal(err)) throw err;
    context.log(`#${executionRecord.ticket} worktree not read for its stop: ${effectErrors.errorText(err)}`);
    return '';
  }
}

// The comment `body` of the end `name`, with the section after its heading, its first line, whichever template rendered
// it.
export async function withLeftFiles(context: LeftFilesContext, name: string, body: string): Promise<string> {
  const section = name === labels.NEEDS_HUMAN ? await leftFilesSection(context) : '';
  if (!section) return body;
  const [heading, ...rest] = body.split('\n');
  return [heading, '', section, ...rest].join('\n');
}
