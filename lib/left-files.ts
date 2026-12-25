// What an Agent left in the worktree at a stop at needs-human, named in the stop's comment so the person who takes the
// Ticket over sees it. gg moves none of it (U10, #675 Q3). lib/terminal-comment.ts and lib/corrupt-record-hold.ts
// import it.
import * as codeSpan from './code-span.ts';
import * as effectErrors from './effect-errors.ts';
import * as fence from './fence.ts';
import * as labels from './labels.ts';

export interface LeftFilesContext {
  git: {
    statusPaths(worktree: string): Promise<{ untracked: string[]; changed: string[] }>;
  };
  publicText: (text: string) => string;
  log: (line: string) => void;
}

// A stop with no worktree yet, such as an admission hold, has nothing to read, so a failed read names nothing.
async function leftFilesSection(context: LeftFilesContext, worktree: string, ticket: number): Promise<string> {
  let paths = { untracked: [] as string[], changed: [] as string[] };
  try {
    paths = await context.git.statusPaths(worktree);
  } catch (err) {
    if (effectErrors.fatal(err)) throw err;
    context.log(`#${ticket} worktree not read for its stop: ${effectErrors.errorText(err)}`);
  }
  // Quoted as git quotes it: git allows a line ending in a path.
  const shown = (path: string) => codeSpan.quote(context.publicText(fence.unsigned(path)));
  const lines = [
    ...paths.untracked.map((path) => `${shown(path)}, untracked`),
    ...paths.changed.map((path) => `${shown(path)}, changed and not committed`),
  ];
  if (!lines.length) return '';
  const list = fence.signedFenceOf(`\n${lines.join('\n')}\n`, { char: '`', ticks: 3 });
  return `**Left in the worktree**, which gg moved none of:\n\n${list}`;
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
