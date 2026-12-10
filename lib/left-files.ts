// What an Agent left in the worktree at a stop at needs-human, named in the stop's comment so the person who takes the
// Ticket over sees it. gg moves none of it (U10, #675 Q3). lib/terminal-report.ts and admission's corrupt-record hold
// import it.
import * as effectErrors from './effect-errors.ts';
import * as labels from './labels.ts';

export interface LeftFilesContext {
  git: {
    statusPaths(worktree: string): Promise<{ untracked: string[]; changed: string[] }>;
    hiddenEdits(worktree: string): Promise<string[]>;
  };
  publicText: (text: string) => string;
  log: (line: string) => void;
}

// A path as a code span, its fence longer than any run of backticks in it, since CommonMark ends a span at a run as
// long as its fence and git allows a backtick in a path.
const code = (text: string) => {
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  return fence.length === 1 ? `\`${text}\`` : `${fence} ${text} ${fence}`;
};

// A stop with no worktree yet, such as an admission hold, has nothing to read, so a failed read names nothing, and
// each read fails alone, so the other's names stay. git status trusts a file an index flag marks, so an edit
// assume-unchanged or skip-worktree hides, which gg work resume's cleanliness check refuses, is read apart from it.
async function leftFilesSection(context: LeftFilesContext, worktree: string, ticket: number): Promise<string> {
  const read = async <Paths>(paths: () => Promise<Paths>, none: Paths) => {
    try {
      return await paths();
    } catch (err) {
      if (effectErrors.fatal(err)) throw err;
      context.log(`#${ticket} worktree not read for its stop: ${effectErrors.errorText(err)}`);
      return none;
    }
  };
  const { untracked, changed } = await read(() => context.git.statusPaths(worktree), { untracked: [], changed: [] });
  const hidden = await read(() => context.git.hiddenEdits(worktree), []);
  const lines = [
    ...untracked.map((path) => `- ${code(context.publicText(path))}, untracked`),
    ...[...new Set([...changed, ...hidden])].map(
      (path) => `- ${code(context.publicText(path))}, changed and not committed`,
    ),
  ];
  return lines.length ? `**Left in the worktree**, which gg moved none of:\n\n${lines.join('\n')}` : '';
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
